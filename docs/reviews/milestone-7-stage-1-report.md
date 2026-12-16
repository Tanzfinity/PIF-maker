# Milestone 7, Stage 7.1: implementation report (Revision 3.3)

**Date:** 2026-12-16
**Specification:** `docs/reviews/milestone-7-stage-1-spec-revision-3.md` (Revision 3.3, approved), amending `docs/reviews/milestone-7-stage-1-legacy-migration-spec.md`.
**Scope:** the owner's "Controlled Implementation — Approved Revision 3.3" instruction: replace the superseded Revision 2.3 migration with the four-trigger architecture and run the minimum test set A–E. Nothing was applied to a hosted database. Stage 7.2 was not started.

**Status:** implemented and validated locally for the owner's minimum test set. **Not yet accepted.** Several §9.4 criteria were not run under the narrowed test instruction (§10). CI did not pass (§8).

---

## 1. Implementation summary

- **No credit-writing function is replaced.**
  - The Revision 2.3 rewrites of 13 functions and `app.lot_apply` are removed from 3100.
  - All 45 functions (the 44 of spec §3.2 plus `app.credit_available`) keep their 3000 definitions. Postcondition **Q10** proves this inside the migration transaction.
- **Lots are written only by four triggers**, which are created after the backfill:

  | Trigger | Function | Table and timing |
  |---|---|---|
  | `credit_lot_sync_allowance` (T-A) | `app.lot_sync_allowance()` | `subscription_allowances` AFTER INSERT OR UPDATE: inserts the lot, then makes an absolute copy of `consumed`, `held`, `expired`, `restricted` and `status` |
  | `credit_lot_stamp_ledger` (T-L1) | `app.lot_stamp_ledger()` | `credit_transactions` BEFORE INSERT: sets `grant_id`, or validates a supplied one |
  | `credit_lot_apply_ledger` (T-L2) | `app.lot_apply_ledger()` | `credit_transactions` AFTER INSERT WHEN `source = 'purchased'`: runs the identity, shape and LOT_DRIFT checks, then writes the pool lot |
  | `credit_lot_stamp_reservation` (T-R) | `app.lot_stamp_reservation()` | `credit_reservations` BEFORE INSERT: sets `grant_id`, or validates a supplied one |

- **LOT_DRIFT** is implemented exactly as §4.5:
  - check order: identity, then shape, then D1, D2, D3, then the computation, then D5, D6, D7, then the write;
  - SQLSTATE `PL001`;
  - the exact message, DETAIL format and HINT;
  - no repair, no audit row and no ledger row.

  `LOT_MISSING`, `LOT_OWNERSHIP_MISMATCH` and `LOT_UNMAPPED_TYPE` use `P0001`.
- **Option A is unchanged:** the sweep and lease-reaper bodies are untouched.
- **No application change was needed.**
  - `LOT_*` messages map to `UNEXPECTED`; a new unit test checks this.
  - No pricing, Stripe, AI, PDF-generation or landing-page change was made.

## 2. Files

**Modified**

- `supabase/migrations/20261216003100_credit_lots.sql`:
  - new header;
  - Q10 snapshot in step 3;
  - step 9 rewritten (helpers and the four triggers);
  - step 11 adds Q9 and Q10; the global-totals check was renamed from "Q9" to "Q8c", because spec §7 assigns Q9 to the catalogue check;
  - step 12 revokes the new functions.
- `supabase/rollback/20261216003100_credit_lots.down.sql`: rewritten per spec §10.
- `tests/unit/migration-3100-static.test.ts`: Revision 3 static checks (§3).
- `tests/migration/r3.test.ts`: F4 moved to "after step 9, before step 10" (§9.3).
- `tests/unit/credit-errors.test.ts`: the `LOT_*` → `UNEXPECTED` mapping (§8.6 item 7).
- `tests/unit/deadline.test.ts`: a pre-existing Stage 4 timing defect that failed CI (§8). The assertion was corrected; its intent was not weakened.
- `CLAUDE.md`: status line.

**Created**

- `tests/migration/rev3-triggers.test.ts`: trigger, LOT_DRIFT, injected-failure and rollback tests (§4–§6).
- `tests/migration/perf-rev3.test.ts`: D-R3-4 measurement (§7).
- `docs/operations/credit-lots.md`: operations entry point for §11.1.
- `docs/reviews/evidence/milestone-7-stage-1-{r5-inflight,r1c,r1d-r1e,r3}-rev3.json`, `…-rev3-triggers.json` and `…-perf-rev3.json`.
- This report.

**Unchanged**

- `tests/migration/r5-inflight.test.ts`.
- The R1–R5 evidence files and the finding report from `9dfe336`.

## 3. Migration and rollback design

**Migration:** one transaction, run by the Supabase CLI.

| Step | Content |
|---|---|
| 0–1 | Timeouts (5 s lock, 120 s statement); EXCLUSIVE locks on the five tables in runtime lock order |
| 2 | C0 and P1–P6: existing data validated before any change |
| 3 | Snapshot S, plus the md5 of `pg_get_functiondef` for the 45 inventory functions. "Q10 inventory present" requires exactly 45 |
| 4–8 | Unchanged from Revision 2.3: schema, guard and ownership triggers, RLS, backfill of subscription and pool lots, reservation `grant_id` (NOT NULL), ledger `grant_id` (historical rows stay null) |
| 9 | `lot_remaining`, `pool_lot` and `allowance_lot`, plus two helpers: `app.lot_check_supplied` (validation shared by T-L1 and T-R) and `app.lot_drift` (raises the exact `PL001` error). Then the four trigger functions and triggers |
| 10 | Unchanged: `ledger_grant_id`, `reconcile_balances` v2, `reconcile_lots`, `record_reconciliation` |
| 11 | Q1–Q8, Q6b and Q8c (global totals), plus **Q9** and **Q10**. Q9 is a catalogue check that each of the four triggers exists once, on the right table, with the right `tgtype`, enabled, with no column list, and that T-L2 alone has the `purchased` WHEN clause. Q10 requires every inventory md5 to equal its step-3 value |
| 12 | Execute revoked from PUBLIC, anon and authenticated on every new function; `reconcile_lots` granted to `service_role` |

Any failed check raises and rolls the whole file back.

**Rollback:** one transaction, applied as a new forward migration.

1. The same locks, plus `credit_grants`.
2. Refuses unless `reconcile_balances` v2 and `reconcile_lots` both return 0 rows (M-R1).
3. Drops the four triggers.
4. Restores `reconcile_balances` and `record_reconciliation` verbatim from migrations 1800 and 0600, the only two functions restored.
5. Drops the trigger functions and helpers.
6. Drops the `grant_id` FKs, indexes and columns.
7. Drops the table, its guard and ownership functions, and the enum.
8. Postcondition: the restored `reconcile_balances` returns 0 rows.

It writes, changes or removes no ledger row. No alternative recovery mechanism was added: M-R2 stays deferred, and D-R3-5 and S11 stay open.

**Static checks** (unit, 23 tests in the file):
- no `create function` or `create or replace function` of any of the 45 inventory functions, in the migration or the rollback;
- the rollback replaces exactly `reconcile_balances` and `record_reconciliation`;
- `insert into` or `update` of `credit_grants` appears only in steps 5–7 and in the bodies of `pool_lot`, `lot_sync_allowance` and `lot_apply_ledger`;
- exactly the four triggers, created after step 8 and before step 10;
- `'PL001'` appears once, with the exact message and HINT;
- no later migration writes `credit_grants` (S3);
- the existing checks (transaction control, pipeline, leading DO block, no `M7_INJECTED`) still pass.

## 4. R5 regression (owner test B)

| Item | Result |
|---|---|
| `tests/migration/r5-inflight.test.ts` | **Passed, unmodified** |
| How the calls ran | A dry-run copy sleeps 3 s after its lock block. A pack grant, a pack refund and a purchased `request_generation` each waited ~2.17 s on the migration's locks, resumed after its commit with their 3000 bodies, and succeeded |
| Lots and stamps | Every resulting ledger row carries `grant_id` stamped by T-L1, so trigger firing in resumed old frames is now **observed** (U12). Pool lots equal the balances, and the held reservation is on its lot |
| Reconciliation after commit | `reconcile_balances` v2 and `reconcile_lots`: 0 rows |
| Evidence | `milestone-7-stage-1-r5-inflight-rev3.json` |

**First run, reported in full.** The first run of this test failed its timing precondition: "the grant waited for the migration" measured 250 ms, against more than 1,000 ms required.

- **Cause:** the CLI was cold after the Docker daemon restart. Its apply took 8.7 s, against 3.8 s in the committed evidence, so it had not yet taken its locks at the test's fixed 1.5 s point, and the calls ran before the migration. Reconciliation was still 0 rows.
- **Check:** after a warm-start check (`supabase --version`: about 0.5 s), the test was run once more and passed as above.
- **Changes:** none, to the test or to the migration.

## 5. LOT_DRIFT validation (owner test C)

**Trigger behaviour**

- **T-L1 and T-L2, purchased paths, one new organisation.** After every step, the pool lot equals the step-6 aggregate F, the balance, and its status rule, and both reconciliations are empty for the organisation. The steps were:
  - first purchase, which creates the lot (N-LD1);
  - admin +2, admin −1, and admin −100 refused with `INSUFFICIENT_CREDITS` (no row);
  - hold then consume; hold then dead-job release;
  - partial refund;
  - dispute hold, then refund during the open dispute: two rows in one call (N-LD4);
  - dispute won;
  - dispute lost: refund row before the balance update (N-LD8);
  - zero-removal shortfall refund (N-LD3).

  That is 22 purchased ledger rows in all.
- **N-LD9, exactly once.** A test-only counter trigger on the lot recorded 10 lot updates for 10 purchased ledger rows.
- **T-A and T-R, subscription paths.** The lot equals its allowance on every compared column after each of: allocation by invoice, subscription hold, consume, release, and invoice refund (`void_allowance_for_refund`: allowance and lot both `voided`).
- **N-LD11.** The next hold falls back to the pool. Every ledger row and reservation names the lot the derivation rule gives.
- **Supplied lots.** A ledger row or reservation supplied with another organisation's lot is refused with `LOT_OWNERSHIP_MISMATCH`.

**Positive LOT_DRIFT tests (§8.6)**

Every positive test raised `PL001` with the exact message and HINT, and a DETAIL naming the expected check. Fingerprints of all 9 relevant tables were **byte-identical** before and after the failed call: ledger (with `grant_id`), reservations, lots, balances, allowances, payments, audit logs, `generation_jobs` and `jobs`. The drift stayed reported, and nothing was repaired. Subscription operations of the same organisation and other organisations' operations succeeded.

| Test | Corruption | Call | Result |
|---|---|---|---|
| P-LD1 | balance `purchased_available` + 1 | pack grant | D2 |
| P-LD2 | lot `held` + 1 and `granted` + 1 | purchased hold | D3 |
| P-LD2b | lot `held` + 1 alone | purchased hold | D2 |
| P-LD3 | balance `purchased_restricted` + 1 | pack grant | D7 |
| P-LD4 | lot `expired` = 1 | admin adjustment | D1 |
| P-LD5 | mutation: a test-only T-L2 copy that maps `refund` to nothing | `refund_purchase` | D5 |
| P-LD6 | direct purchased `subscription_expiry` row | – | `LOT_UNMAPPED_TYPE` (`P0001`), nothing written |
| P-LD7 | expired purchased reservations in two organisations, one drifted | `sweep_expired_reservations` | D2. **The whole batch rolled back**: the clean organisation was not swept either (Option A). After the test-only undo, the sweep released both |

**Spec note on P-LD2.** The §8.6 table expects D3 for "lot held + 1". Because `held` is part of remaining, and D2 runs before D3 (§4.5.3), that corruption alone fires D2 (P-LD2b). D3 alone is shown by keeping remaining constant (P-LD2). The behaviour follows §4.5.3; only the table's example is imprecise.

**Injected trigger failures (§8.5)**

These ran in the test database only; the production file contains no injection.

| Trigger | Operation that failed |
|---|---|
| T-A | invoice allocation |
| T-L1 | pack grant |
| T-L2 | the second row of a refund during an open dispute; the first row rolled back too |
| T-R | purchased hold |

For each:
1. The call failed with the injected error.
2. All fingerprints were byte-identical.
3. No session was left `idle in transaction`.
4. Another organisation's identical operation succeeded.
5. After the real function was restored, a retry with the same key succeeded once, and a second retry was a duplicate with no extra row.

**Evidence:** `milestone-7-stage-1-rev3-triggers.json` (21 tests, all passed).

**Migration integrity and atomicity (owner test A):** `r1`, `r1b`, `r1c`, `r1d-r1e`, `r2-r4` and `r3` passed with unchanged fixtures and expectations, apart from the F4 marker. That is 6 files and **47 tests**.

| Requirement | Shown by |
|---|---|
| Succeeds on representative data | fixtures A–H |
| Balances and historical ledger preserved | Q3–Q6 fingerprints; R2 against the unmigrated copy |
| Inconsistent data refused | R1c and R1d-e preconditions |
| A failed migration leaves the database byte-identical | R3 F1–F6: schema dump, function definitions, data and history |

Evidence: `…-r1c-rev3.json`, `…-r1d-r1e-rev3.json` and `…-r3-rev3.json`.

**Rollback (owner test D)**

- **R4 (`r2-r4`):** rollback after traffic restores every function and the `public`/`app` schema exactly as at 3000, keeps the end state, and `reconcile_balances` reports nothing.
- **Refusal on drift:** with drift present, the rollback refused (`M7_ROLLBACK_CHECK_FAILED precondition reconcile`), and fingerprints, objects and history were unchanged.
- **Clean rollback:** succeeded, and credit operations ran on the 3000 schema afterwards.
- **Re-apply:** applying 3100 again re-derived **identical lots** for every organisation that existed before. The triggers then worked, and all reconciliations were empty.

## 6. Security and behaviour regression (owner test E)

**Local dev database.** It still held the superseded Revision 2.3 3100 from the earlier validation (it contained `app.lot_apply`). It was reset with `supabase db reset --local` to migrations 0100–3100 (Revision 3) and the seed. This is local synthetic data only. `m7_base` was rebuilt with `scripts/m7-template.sh`.

**Existing db tests: 10 files, 158 tests, all passed.**
- `rls.test.ts`: includes the Stage 2 permission matrix. It enumerates every public table, so it covers `credit_grants` and its RLS.
- `membership.test.ts`.
- `integrity-guards.test.ts`: append-only ledger, and no `app` function executable by PUBLIC or anon. This covers the new functions.
- `credits.test.ts`, `billing.test.ts`, `reconciliation.test.ts`.
- `generation.test.ts`, `generation-gate.test.ts`.
- `jobs/lock-order.test.ts`, `jobs/lanes-billing.test.ts`.

**Unit tests: 34 files, 395 tests, all passed** (the baseline 371 plus the 7.1 static checks and the new mapping test). ESLint: clean. `tsc --noEmit`: clean.

## 7. Performance (D-R3-4)

**Method**
- Two databases from the same template: `twin` at 3000, and `rev3` with 3100 applied by the CLI.
- Same generator, call counts and key scheme on both. Each RPC was timed client-side, one transaction per call. Preparation was not timed.
- 3 rounds, alternating the order twin/rev3. The first 10 cycles of every round and database were discarded.
- Sample sizes were fixed before the run. Single-session: 1,170 samples per operation type (2,340 for purchased holds). Concurrent: 8 sessions, 1,200 samples per type.
- **One run; nothing was re-run.** An earlier smoke run with tiny counts only validated the harness; its numbers were discarded and are not reported.

**Single-session.** Times are in ms, before → after.

| Operation | p50 | p95 | Δp95 ms | Δp95 % | p99 | Verdict |
|---|---|---|---|---|---|---|
| grant | 1.60 → 1.99 | 2.55 → 2.54 | −0.01 | −0.2 | 3.93 → 3.07 | pass |
| refund | 1.33 → 1.58 | 2.23 → 2.12 | −0.11 | −5.1 | 3.65 → 2.61 | pass |
| admin adjustment | 1.27 → 1.53 | 2.18 → 1.96 | −0.22 | −10.2 | 3.58 → 2.34 | pass |
| subscription hold | 4.32 → 4.51 | 8.64 → 5.16 | −3.48 | −40.3 | 9.69 → 5.69 | pass |
| purchased hold | 3.88 → 4.13 | 6.34 → 4.81 | −1.53 | −24.2 | 8.19 → 5.64 | pass |
| commit | 3.24 → 3.47 | 5.26 → 4.06 | −1.20 | −22.9 | 7.30 → 4.73 | pass |
| release | 1.86 → 2.11 | 3.17 → 2.64 | −0.53 | −16.8 | 4.35 → 3.19 | pass |
| allocation | 3.01 → 3.18 | 5.90 → 3.73 | −2.17 | −36.8 | 6.86 → 4.29 | pass |
| expiry | 1.94 → 2.18 | 2.36 → 2.71 | +0.35 | +14.7 | 2.69 → 3.29 | pass |
| dispute hold | 1.98 → 2.25 | 3.29 → 2.85 | −0.44 | −13.5 | 4.85 → 3.39 | pass |
| dispute release | 1.88 → 2.12 | 3.07 → 2.65 | −0.41 | −13.5 | 4.51 → 3.04 | pass |

**Concurrent, 8 sessions.** Times are in ms, before → after.

| Operation | p50 | p95 | Δp95 ms | Δp95 % | p99 | Verdict |
|---|---|---|---|---|---|---|
| grant | 3.85 → 4.46 | 7.33 → 8.30 | +0.97 | +13.2 | 9.08 → 10.50 | pass |
| refund | 3.47 → 3.86 | 6.81 → 7.60 | +0.79 | +11.6 | 9.22 → 10.51 | pass |
| admin adjustment | 3.43 → 3.87 | 6.68 → 7.66 | +0.98 | +14.7 | 8.51 → 10.45 | pass |
| subscription hold | 8.36 → 8.61 | 13.53 → 13.96 | +0.43 | +3.2 | 16.49 → 16.49 | pass |
| purchased hold | 7.27 → 7.96 | 12.30 → 13.60 | +1.30 | +10.6 | 14.77 → 16.79 | pass |
| commit | 6.00 → 6.48 | 10.34 → 11.33 | +1.00 | +9.6 | 13.01 → 14.38 | pass |
| release | 4.06 → 4.62 | 7.18 → 8.55 | +1.37 | +19.1 | 10.53 → 11.18 | pass |
| allocation | 6.17 → 6.56 | 10.55 → 11.35 | +0.80 | +7.6 | 12.98 → 13.74 | pass |
| expiry | 4.37 → 4.75 | 7.02 → 7.77 | +0.75 | +10.6 | 8.45 → 9.56 | pass |
| dispute hold | 4.18 → 4.77 | 7.89 → 8.66 | +0.76 | +9.7 | 9.95 → 11.49 | pass |
| dispute release | 4.15 → 4.70 | 7.94 → 8.74 | +0.80 | +10.1 | 10.49 → 11.08 | pass |

**Verdict:** every operation type passes both thresholds, in both load conditions.

**Reading the numbers**
- The single-session p95 tails of the twin were noisier than Revision 3's, so several single-session p95 changes are negative. They are not a speed-up.
- The trigger cost shows at p50: +0.2–0.4 ms single-session (about 5–24 %), and +0.3–0.7 ms concurrent.
- The thresholds are defined at p95 (D-R3-4), and those results are reported as measured.
- After the run, Revision 3's reconciliations were empty.

**Not measured**
- Trigger self time: `track_functions` is off locally, so `pg_stat_user_functions` was empty.
- Balance-row lock wait.
- The B12 soak and R5b load: not run, per the owner's narrowed test instruction.

Evidence: `milestone-7-stage-1-perf-rev3.json`.

## 8. CI

| Run | Commit | Result |
|---|---|---|
| 49915231583 | `c205f87` (Revision 3.3 docs) | **Failed** at "Unit tests": `tests/unit/deadline.test.ts` › "passes the signal and the deadline to the handler", `expected 40001 to be less than or equal to 40000`. All later steps were skipped, including ClamAV and the db, e2e and build steps |

**Cause of the failure**
- The runner sets the handler deadline to `claimedAt + 40 000 ms`, with `claimedAt = Date.now()` taken inside `drainJobs`.
- The test bounded it by a `t0` taken before the call, so it failed whenever the clock ticked between `t0` and the claim.
- This is a pre-existing Stage 4 test defect, unrelated to 7.1.

**Correction:** the assertion is now bounded by the call window, `t0 + 40 000 ≤ deadline ≤ t1 + 40 000`. Its lower bound is tighter than before (39 000), so the test is not weakened.

**`efef5ce` (run 49920773274): failed** at "Lint, format, typecheck". `prettier --check` reported the six new `*-rev3` evidence JSON files as not formatted (they were written by the tests, not by Prettier). All later steps were skipped, so this run does not count as evidence for unit, database or end-to-end tests. Correction: the six files were reformatted with Prettier. A sorted `jq` comparison before and after shows the data is identical; only whitespace changed.

**The follow-up commit:** the result is recorded in the completion message. Blocked or failed is reported as such, never as passed. ClamAV's Docker Hub pull failed on `9dfe336` (429 / authentication). If it fails again, CI is **blocked**: ClamAV is not disabled or bypassed, and the run is not retried repeatedly.

## 9. Commit

Implementation: `efef5ce`. Evidence-formatting fix: the follow-up commit, recorded in the completion message.

## 10. Blockers, limitations and spec criteria not run

**Run here** (the owner's minimum set A–E):
- R1, R1b, R1c, R1d-e, R2–R4, R3;
- `r5-inflight` (unmodified);
- the trigger, LOT_DRIFT, failure-injection and rollback tests;
- the relevant db and unit regression;
- the D-R3-4 measurement.

**Not run**

The owner's instruction narrowed testing ("Do not run unnecessary 1,000-run randomised campaigns, repeated 5,000-organisation load tests or unrelated test suites"). The following §9.4 items were therefore **not run**. 7.1 cannot be declared accepted against §9.4 until the owner decides on them.

| §9.4 | Item | Status |
|---|---|---|
| 1 | Full §8.3 matrix: H, W for every O1–O14, WF, RB, I and C cells, and the 1,000-seed property test | Covered only by the scenarios above |
| 3 | 44-function coverage with `track_functions = 'all'` | Not measured. The tests above exercise most entry points, but `record_pack_payment_pending`, `record_pack_payment_failed`, `record_payment_failed`, `cancel_job`, `reap_expired_leases`, `requeue_job` and `preview_generation`'s standalone path were not asserted by call counts |
| 7 | Performance under the R5b load and the Stage 4 B12 soak | Only the 8-session load above |
| 8 | C-a to C-h and the §11.1.4a order findings, exercised read-only | Not done. The procedure page exists (`docs/operations/credit-lots.md`) |
| 9 | §8.9 deadlock tests: 200 iterations, 50 migration and 20 rollback repetitions | Not run. No call in any run ended with `40P01`, but `pg_stat_database.deadlocks` was not sampled |
| 10 | R5b at 5,000 organisations | Not run |
| 11 | R6 full regression (e2e 28, all db suites) | Only the relevant subset above |
| 12 | CI green including ClamAV | See §8 |

**Other limitations**
- The §8.5 T-A injection used invoice allocation. The other §8.5 T-A operations (subscription hold, status-only void) were exercised in the passing trigger tests, not under injection. P-LD7 used the sweep only, not the `claim_jobs` lease reaper.
- Two helper functions not named in the spec were added: `app.lot_check_supplied` and `app.lot_drift`. They write nothing, are revoked from client roles, and are dropped by the rollback.
- Still open: D-R3-5 (M-R2), S11, S10 alerting (D47), and the qualified review of commercial and regulatory items.

**Restrictions kept:** no hosted Supabase operation, no deployment, no live Stripe, no real AI call, no customer data, no paid service, final PDF generation still off, pricing unchanged, no Stage 7.2, no Admin Console, no landing-page change.
