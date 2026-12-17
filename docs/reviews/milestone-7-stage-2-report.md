# Milestone 7, Stage 7.2: implementation report (subscription rollover and signup credits)

- **Status:** Implemented — Awaiting Implementation Audit. Not accepted. Do not start Stage 7.3.
- **Date:** 2026-12-16/17
- **Specification:** `docs/reviews/milestone-7-stage-2-specification.md` (decisions D59, D60, D62, D63, B1, B2).
- **Starting point:** Stage 7.1, commit `879d8d8` (accepted).
- **Switches:** `credit_rollover` and `signup_credits` are **OFF**: inserted `false` by migration 3300, never set by any migration, job, function or UI. There is no setter function. The migration refuses to run if either is on.
- **Not done (restrictions):** no hosted Supabase operation, no Vercel or production deployment, no live Stripe, no real AI call, no paid service, final PDF generation stays off (D37), no price change, no Stage 7.3 work, no Admin Console.

---

## 1. Implementation summary

| Area | What was built |
|---|---|
| Rollover (D59, D60) | `subscription_allowances.expires_at`: immutable, set once at allocation. It is the period end, or the end of the following period when `credit_rollover` is on (the switch is read only there). Backfilled to `period_end` for every existing allowance, so with the switch off nothing changes. A guard rejects any change to `expires_at`, `period_start`, `period_end` or `period_index`. |
| Consumption order | `hold_credit` takes the soonest-expiring candidate across active subscription allowances and the signup lot, ordered by `(expires_at, granted_at, id)`. Purchased credits come last, as before. `credit_available` gives the same answer. |
| Expiry | `expire_allowances` uses `expires_at`. The new `expire_signup_grants` works the same way. A credit released after its lot's expiry expires at once (`subscription_expiry` or `grant_expiry`, key suffix `:expire`). |
| Signup credits (D62, D63, B1, B2) | New inventory `signup_credit_grants`: 3 credits, 12 months, unique per organisation **and** per creator. It is granted lazily inside `ensure_allowance_locked`, under the balance lock, only when the switch is on, the organisation's `created_by` is known, that user's e-mail is confirmed and the profile is not deleted. No plan condition (B2). It writes ledger `signup_grant` +3 (key `signup:{org}`) and audit `credit.signup_granted`. |
| Creator (B1) | `organisations.created_by`: set by `create_organisation_with_owner`. Existing organisations are backfilled only from the single membership row created with the organisation; otherwise it stays null and no grant is ever made. A guard rejects every change to it. |
| Lots | Still written only by triggers. T-A (re-created; lot expiry from `expires_at`), T-L1, T-L2 (**unchanged**), T-R, and the new **T-S** (`credit_lot_sync_signup`), which mirrors `signup_credit_grants` into a `credit_grants` lot of source `signup`. T-L1 and T-R stamp signup rows and reservations with the signup lot. |
| Reconciliation | `reconcile_lots` covers the signup lot (`lot_vs_signup`, `lot_missing:signup`) and the allowance `expires_at`. `reconcile_balances` adds `signup_available` and `signup_held` scopes. |
| Switch audit | AFTER UPDATE trigger on `app.feature_flags`: every change to any switch writes an `audit_logs` row (`feature_flag.changed`). |
| Summaries | `ensure_current_allowance` adds `signup_available` and `signup_expires_at`; `get_credit_summary` adds `subscription_lots`. These are additive keys: 0, null and `[]` while unused. |
| App | `CreditSummary` type (additive fields); the dashboard card shows "Free signup credits: n (expire on date)" when n > 0, and each subscription lot's expiry when more than one is active; the credits page labels the `signup_grant` and `grant_expiry` ledger types and the `signup` source. No marketing, landing-page or price change. |

## 2. Deviations from the specification (all narrower or equal; none changes a decision)

1. **`created_by` guard:** rejects *any* change, including null → value. The specification said "non-null value cannot change". Stricter, so no later owner can become the creator by an update (B1).
2. **`service_role` table privileges on `signup_credit_grants`:** left as for every other credit table (`subscription_allowances`, `credit_grants`, `credit_balances`: full table privileges from the default ACL). §3.6 lists no change here. The "no role can write" check in T12 covers `anon` and `authenticated`. Revoking `service_role` writes on all credit tables would be a separate decision.
3. **3100 static test:** amended to allow writes in T-A **and** T-S bodies in 3300. The specification named only T-S, but 3300 also re-creates T-A (`lot_sync_allowance`), whose body writes the lot exactly as in 3100.
4. **Rollback file name:** as in specification §7.2, `supabase/rollback/20261216003300_rollover_signup.down.sql`.

## 3. Migrations created

| File | Content |
|---|---|
| `supabase/migrations/20261216003200_credit_rollover_signup_enums.sql` | Four enum values only: `credit_source` and `credit_grant_source` `signup`; `ledger_type` `signup_grant` and `grant_expiry`. Kept separate because a new enum value cannot be used in the transaction that adds it. |
| `supabase/migrations/20261216003300_credit_rollover_signup.sql` | One implicit CLI transaction. Timeouts and the 3100 lock set; preconditions (`M7_2_PRECONDITION`): lots present, enum present, switches off, both reconciliations clean; definition snapshot; steps 3–10 (§1); postconditions S1–S8 (reconciliations clean, `expires_at` = `period_end` = lot expiry, no signup data, switches present and off, exactly five lot triggers with exact `tgtype`/WHEN, user triggers re-enabled, every other function definition unchanged by hash). |
| `supabase/rollback/20261216003300_rollover_signup.down.sql` | Pre-activation only. Refuses (`M7_2_ROLLBACK_CHECK_FAILED`) unless reconciliations are clean, switches off, and there is no signup grant, ledger row, reservation or lot and no rolled-over allowance. It then restores the exact earlier definitions (3100 for lot functions and reconciliation, 0600/1800 for credit functions, 0200 for `create_organisation_with_owner`), drops every 3300 object, keeps `organisations.created_by` (data) and the enum values, and checks the reconciliations again. |

## 4. Functions and triggers changed

- **Replaced (19).**
  - Credit functions (§4.1): `app.expire_allowances`, `app.allocate_current_allowance`, `app.ensure_allowance_locked`, `app.hold_credit`, `app.release_reservation_locked`, `app.consume_reservation_locked`, `app.credit_available`, `public.ensure_current_allowance`, `public.get_credit_summary`.
  - Lot functions (§4.3): `app.credit_grants_guard`, `app.credit_grants_ownership`, `app.lot_sync_allowance` (T-A), `app.lot_stamp_ledger` (T-L1), `app.lot_stamp_reservation` (T-R), `app.lot_check_supplied`, `app.ledger_grant_id`.
  - Reconciliation: `public.reconcile_lots`, `public.reconcile_balances`.
  - Tenancy: `app.create_organisation_with_owner`.
- **New functions (10):** `app.signup_eligible`, `app.grant_signup_credits_locked`, `app.expire_signup_grants`, `app.signup_available`, `app.signup_lot`, `app.lot_sync_signup` (T-S), `app.signup_credit_grants_guard`, `app.allowance_period_guard`, `app.organisations_creator_guard`, `app.feature_flag_audit`. All are `SECURITY DEFINER` with `search_path=''`, revoked from `public`, `anon` and `authenticated`.
- **Unchanged:** T-L2 (`app.lot_apply_ledger`, trigger `credit_lot_apply_ledger`, `WHEN new.source = 'purchased'`), `app.lot_drift` (LOT_DRIFT `PL001`), `app.pool_lot`, `app.lot_remaining`, `app.write_ledger` and every other function. The migration's own S8 hash check verified this, and so did the T14 comparison and the static test.
- **New triggers:**
  - `credit_lot_sync_signup` (T-S, AFTER INSERT OR UPDATE on `signup_credit_grants`);
  - `signup_credit_grants_integrity` (no delete; identity immutable) and `signup_credit_grants_updated_at`;
  - `subscription_allowances_period_guard`;
  - `organisations_creator_guard`;
  - `feature_flags_audit`.
- **New table:** `public.signup_credit_grants`:
  - RLS on;
  - `authenticated` SELECT only, policy `has_org_role(organisation_id, 'viewer')`;
  - no client write.

## 5. Targeted tests T1–T14 (executed locally, `tests/migration/stage72.test.ts`)

Run: `M7_MIGRATION=1 npx vitest run --project migration tests/migration/stage72.test.ts` against the local stack.

- Every database is a throwaway clone of `m7_base` (3000), with 3100, 3200 and 3300 applied by the Supabase CLI.
- Switches were toggled only inside those test databases, with direct SQL.
- **Result: 17 of 17 tests passed.** The first run had 16 of 17: my T12 assertion expected the word `created_by` in the guard's message, which is "IMMUTABLE: organisation creator cannot change". I corrected the assertion's text; the behaviour under test was unchanged.

| # | Result | What was shown |
|---|---|---|
| T1 | pass | ADR 0006 §6.2 replayed with a 20-credit fixture product: availability 20 → 8 → 28 → 13 → 13 (M1 expires with 0) → 33 → 28 → 20 (M2 expires with 8). Checked at `expires_at` − 1 µs, at it and + 1 µs for M1 and M2. Totals: 60 granted = 32 used + 8 expired + 20 remaining. One `subscription_expiry` row (−8). Ledger, lots, summaries and both reconciliations clean at every one of 12 steps. |
| T2 | pass | 14 holds: M1 ×5, M2 ×5, signup ×3, then purchased. With a signup lot expiring earlier: signup ×3, M1 ×5, M2 ×5, then purchased. |
| T3 | pass | No use over five periods: availability 5, 10, 10, 10, 10. Never more than two active lots. Three expiry rows of −5. |
| T4 | pass | After cancellation, no new allowance is made. The rolled-over lot stays usable until its own `expires_at` (a hold and commit from it succeed) and then expires. A downgrade from 20 to 3 credits leaves the existing lot at 20 and gives the next one 3. Switching rollover off leaves the live lots' expiry unchanged; the next allowance expires at its `period_end`. |
| T5 | pass | Purchased balance and pool-lot counters are unchanged by signup and subscription operations. The pool row is byte-identical across a signup consume and a subscription consume. Purchased credits are used only when no expiring lot is available. Signup ledger rows always carry source `signup`. |
| T6 | pass | A rolled-over lot: commit; hold then release inside the rollover window (credit returns); hold, cross `expires_at`, then release (it expires at once: `subscription_expiry` −1 with suffix `:expire`). The same three cases on the signup lot (`grant_expiry`). The lots equal the inventory throughout. |
| T7 | pass | With the e-mail unconfirmed: no grant, and `request_generation` raises `INSUFFICIENT_CREDITS`. After confirmation: exactly one row, one `signup_grant` +3 (key `signup:{org}`), one lot, expiry at grant + 12 months, and an audit row whose actor is the creator. B2: a subscribed organisation is granted 3 as well as its 5 allowance credits. |
| T8 | pass | 5 summaries and 5 `request_generation` calls ran concurrently right after confirmation, followed by repeated calls, a replayed confirmation and a second organisation of the same creator. Result: 1 grant row, 1 ledger row, 1 lot, and nothing for the second organisation. 3 holds succeeded; 2 found no credit. |
| T9 | pass | Signup lot at `expires_at` − 1 µs: 3 available and `credit_available` true. At `expires_at`: 0, `signup_expires_at` null, `credit_available` false. One `grant_expiry` −3 row (key `expire:signup:{id}`), with no new row at + 1 µs. Summaries match the lots (also checked in T1, T2 and T7). |
| T10 | pass | Both switches off: `expires_at = period_end`; no signup grant even for a confirmed creator; the additive keys are 0, null and one lot; unused credits expire at `period_end` exactly as in 7.1. |
| T11 | pass | Hand-corrupted signup and allowance lots are reported by `reconcile_lots` (`lot_vs_signup`, `lot_vs_allowance`). They stay reported after `ensure` and summary calls: nothing repairs them. LOT_DRIFT P-LD1–P-LD7 rerun: §6. |
| T12 | pass | A member of B reads none of A's `signup_credit_grants` or signup lot; A's member reads 1 row. `authenticated` INSERT, UPDATE and DELETE are refused (42501). `created_by` cannot be changed, even by the table owner. Existing suites: §6. |
| T13 | pass | Two injected failures: T-S after the signup insert, and `hold_credit` after the signup `held + 1`. Grant, lot, ledger, reservation and audit counts are identical after each failed call. Retries succeed exactly once: the same key returns the same job. |
| T14 | pass | 3200 + 3300 on a 3100 database with fixtures A–G: postconditions hold, reconciliation is clean, every organisation's `created_by` is backfilled, and every `expires_at` equals `period_end`. Rollback is refused with a signup grant present and with a rolled-over allowance present (the table remains). On a clean database the rollback restores every `public`/`app` function definition identical to a 3100 + 3200 reference database, with 0 differences, leaves the ledger untouched and passes the 7.1 postconditions. Re-applying 3300 afterwards succeeds. |

**B1 (pre-existing organisations), in the same file:**
- Setup on the 3000 schema before migration: one organisation with an identifiable creator; one with no single creator membership; one where a later owner Y was added while creator X stayed a member; one whose creator left after owner Z was added.
- Backfill: the creator, null, X and null respectively.
- With every owner confirmed and X not: only the identified creator's organisation is granted. Confirming X then grants X's organisation. Y and Z never receive a grant.

**Static checks.**
- `tests/unit/migration-3300-static.test.ts` checks:
  - 3200 holds exactly four enum values;
  - 3300 replaces exactly the 19 functions and creates exactly the 10;
  - T-L2, `lot_drift`, `pool_lot` and `lot_remaining` are untouched, and PL001 does not appear in the code;
  - `credit_grants` is written only in the T-A and T-S bodies;
  - the switches are inserted false and never set;
  - none of the three files has transaction control or a top-level LOCK/SET;
  - RLS and grants on the new table;
  - the rollback refusals and drops, keeping `created_by` and the enum values.
- `tests/unit/migration-3100-static.test.ts` is amended as in §2.3.
- **Both static test files: 31 of 31 passed.**

## 6. Regression results (executed)

| Suite | Schema | Result |
|---|---|---|
| `rls`, `membership`, `integrity-guards`, `credits`, `billing`, `reconciliation`, `generation`, `generation-gate`, `jobs/lock-order`, `jobs/lanes-billing` | local database at 3300, switches off | First run: 156 of 158 passed. The 2 failures were the `rls` table inventory counts (39 ≠ 38 public tables; 31 ≠ 30 organisation-owned tables). A diff of `pg_tables` against `m7_base` showed that the one new table is `signup_credit_grants`. The counts were updated to 39 and 31 with a comment, as every table-adding milestone did (M3, M4, M5, 7.1). The permission-matrix row for `signup_credit_grants` (`---- ---- r--- r--- r--- r---`) was added, with a real signup grant for organisation A in the fixture. `rls` rerun: **22 of 22 passed**. No behavioural expected value was changed. |
| 7.1 `rev3-triggers`, unchanged | 3100 (as accepted) | **21 of 21 passed** |
| 7.1 `rev3-triggers` cases on the 7.2 schema (`M7_WITH_72=1`; the setup applies 3200 + 3300; no test body or expected value changed) | 3100 + 3200 + 3300 | **17 of 17 passed**: T-L1/T-L2, N-LD9, T-A/T-R, cross-organisation refusal, **P-LD1, P-LD2, P-LD2b, P-LD3, P-LD4, P-LD5, P-LD6, P-LD7** (exact SQLSTATE `PL001`, message, DETAIL, HINT; nothing persisted; drift kept), the four injected trigger failures, and a final reconciliation. Excluded: "the four triggers exist" (by design there are five; covered by S6 and the static test) and the 3100 rollback block (tests 3100's own rollback). |
| Unit | — | **403 of 403 passed** (35 files) |
| ESLint, `tsc --noEmit`, Prettier `--check .` | — | all clean (exit 0) |
| Production build (`npm run build`) | — | succeeded |

## 7. Performance (D-R3-4): one run, **fails the relative threshold for 6 of 22 measurements**

**Method.**
- The existing 7.1 harness `tests/migration/perf-rev3.test.ts`, run once with `M7_WITH_72=1`.
- The twin database is at **3000**; the measured database has 3100 + 3200 + 3300, so the comparison is **cumulative: 7.1 plus 7.2**.
- Default counts: 3 rounds, 100 cycles, 10 warm-up. That gives **270 samples per operation type**, against 1,170 in the 7.1 run, so the tails are noisier.
- Nothing was re-run. The reconciliations were empty after the run.
- Evidence: `docs/reviews/evidence/milestone-7-stage-2-perf.json`.

**Results at p95.** Threshold: ≤ 25 % slower **and** ≤ 5 ms added.

| Load | Operation | p50 ms | p95 ms | Δp95 | p99 ms | Verdict |
|---|---|---|---|---|---|---|
| single | admin adjustment | 1.60 → 2.02 | 3.10 → 4.42 | +1.32 ms, +42 % | 5.63 → 8.01 | **fail** (relative) |
| single | grant | 1.94 → 2.57 | 3.09 → 4.57 | +1.48 ms, +48 % | 7.69 → 7.41 | **fail** (relative) |
| single | dispute hold | 2.41 → 2.89 | 3.77 → 4.99 | +1.21 ms, +32 % | 6.95 → 7.02 | **fail** (relative) |
| single | subscription hold | 4.99 → 6.24 | 7.83 → 10.47 | +2.64 ms, +34 % | 21.14 → 14.54 | **fail** (relative) |
| concurrent | allocation | 6.72 → 8.73 | 11.32 → 15.05 | +3.72 ms, +33 % | 13.29 → 17.05 | **fail** (relative) |
| concurrent | expiry | 4.37 → 6.12 | 7.40 → 9.64 | +2.25 ms, +30 % | 8.67 → 12.84 | **fail** (relative) |
| single | allocation, commit, dispute release, expiry, purchased hold, refund, release | | +0.4 to +1.3 ms or faster | ≤ 22 % | | pass |
| concurrent | the other 9 types | | −2.5 to +1.8 ms | ≤ 11 % | | pass |

**Reading.**
- Every failure is on the **relative** criterion. The added p95 latency is ≤ 3.72 ms everywhere, so the absolute criterion (≤ 5 ms) passes for all 22 measurements.
- The operations that slowed include purchased-only paths (grant, admin adjustment, dispute hold). The likely cause is the two calls that 3300 adds to `ensure_allowance_locked`, which every credit operation runs under the balance lock:
  - `expire_signup_grants`, an indexed lookup;
  - `grant_signup_credits_locked`. Its `signup_eligible` SQL may evaluate the `auth.users`, `profiles` and `signup_credit_grants` lookups even when the switch is off, because SQL `AND` does not guarantee short-circuiting.
- This was **not** measured separately: `track_functions` is off locally.
- **Not done:** no optimisation and no re-run, consistent with the one-run rule.
- **A possible remedy, for the owner to decide:** an early `if not app.feature_enabled('signup_credits') then return false` in `grant_signup_credits_locked`, plus a measurement against a 3100 twin instead of 3000.

## 8. CI

The commit with this report was pushed and CI ran once; the result is in the completion message and §10. CI's `test:db` applies every migration, including 3200 and 3300, to a fresh local stack and runs all database suites. The migration-harness tests (`tests/migration/`) are local-only (`M7_MIGRATION=1`), as in 7.1.

## 9. Integrity areas required by the owner

| Area | Evidence |
|---|---|
| Signup credits never enter purchased accounting | T5, T11; static: T-L2 unchanged with `WHEN source = 'purchased'` |
| T-L2 never processes signup credits | T5 (signup rows have source `signup`; pool row byte-identical); P-LD rerun |
| All five triggers work | S6 postcondition; T1–T13; rev3 cases on 7.2 |
| Rollover across periods; soonest-expiring first | T1, T2, T3 |
| Reservations through expiry and rollover | T6, T4 |
| `created_by` immutable | guard; T12; B1 |
| No duplicate signup grants | T8; unique keys on the organisation and the creator |
| Caches and reconciliation accurate | `clean()` (both reconciliations, `record_reconciliation`, Σ ledger = lot remaining, held counts, lot = inventory) after every scenario |
| No change to historical ledger rows | No `update` of `credit_transactions` in 3300 or the rollback (append-only table; T14 ledger count unchanged) |
| RLS and isolation | `rls` 22/22 with the new matrix row; T12 |
| LOT_DRIFT and rollback on drift | P-LD1–P-LD7 on 7.2; T13 |
| No trigger bypass or manual repair | Lots written only in T-A/T-S (static test); corrupt lots stay reported (T11) |

## 10. Remaining genuine blockers and open items

1. **Performance (§7):** the D-R3-4 relative threshold fails for 6 of 22 measurements, cumulative against 3000 and with 270 samples. Owner decision needed before activation: accept as measured, or authorise the early switch check plus one re-measurement against a 3100 twin.
2. **B3 recovery after activation:** D-R3-5 / M-R2 remain open. The rollback is pre-activation only, by design.
3. **B4 launch items before turning `signup_credits` on:** CAPTCHA (D12), L-D, L-F, T10 and L3.
4. **B5 downgrade fixture:** covered with a test-only product (`plan_m7_lite`). No real downgrade product exists.
5. **`service_role` write privileges on credit tables (§2.2):** existing posture, unchanged; recorded for a possible later decision.
6. **ADR 0006 stays Proposed.** Both switches stay off. Activation needs a separate owner decision.
