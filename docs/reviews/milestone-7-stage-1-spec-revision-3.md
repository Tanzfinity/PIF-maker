# Milestone 7, Stage 7.1: specification Revision 3 (R5 concurrency finding)

- **Status:** Specification — Awaiting Owner Approval. **Nothing here is implemented.**
- **Date:** 2026-12-16
- **Current revision:** 3.3 (Revision 3 with amendments 3.1, 3.2 and 3.3; §1)
- **Branch:** `claude/trusting-newton-z6kose`
- **Base:** `9dfe336` (validation stopped at the R5 finding)
- **Revises:** `docs/reviews/milestone-7-stage-1-legacy-migration-spec.md` (Revision 2.3 with Correction 2.3-A). This document is part of that specification. Where the two differ, this document applies. §13 lists every superseded section.
- **Owner decision:** Option 2 of the R5 finding report. The architecture revision is authorised; implementation is not.
- **Owner decisions on Revision 3 (2026-12-16):**
  - **D-R3-2:** conditionally approved. This approves the four-trigger direction, not its implementation.
  - **D-R3-1:** approved. `LOT_DRIFT` protection is enabled in the design (§4.5).
  - **D-R3-3:** Option A approved (Revision 3.2): a genuine `LOT_DRIFT` is an integrity incident and may stop batch processing for every organisation. Option C is not implemented.
  - **D-R3-4:** performance thresholds approved (Revision 3.2): at most +25 % **and** at most +5 ms at p95; both must pass.
  - **D-R3-5 (open, Revision 3.3):** an incident recovery specification (§11.1.6a), required before hosted use (S11).
  - Revision 3 remains subject to final technical review and explicit implementation authorisation.

**Evidence that this revision keeps unchanged:**

- `docs/reviews/milestone-7-stage-1-r5-finding.md` (the finding report);
- `docs/reviews/evidence/milestone-7-stage-1-r5-smoke-200.json` and `-r5-inflight.json` (the original R5 evidence);
- the approved R1, R1b, R1c, R1d, R1e, R2, R3 and R4 evidence (`-r1c.json`, `-r1d-r1e.json`, `-r3.json` and the results recorded in the specification).

None of these files is changed by this revision. Results under Revision 3 will be written to **new** files (§9.3).

---

## 1. Revision history entry

**Revision 3 (2026-12-16): R5 concurrency finding, owner decision Option 2 [C-11].**

During R5, credit operations that began before migration 3100 took its locks waited, as specified, and then completed after its commit. Some of them left the legacy balances and the new lots inconsistent (§2).

Revision 3 moves **every** write to `credit_grants` out of the credit functions and into four row triggers on the tables those functions already write: `subscription_allowances`, `credit_transactions` (two triggers) and `credit_reservations`. Migration 3100 then replaces **no** credit-writing function. A body that started before the commit is identical to the body that would start after it, and the lots are maintained by triggers that fire on every statement executed after the commit, whichever body issued it.

- **Superseded:** §2.4, §5.2 steps 9–10, §6 (concurrency row), §7, §10.4 (R3 F4, R4, R5), §11.1, §11.3, §12.1, §12.3 and §12.5 of the base specification. §13 gives the detail.
- **Unchanged:** the lot model (base §2.1–2.3, §2.5), preconditions P1–P6, snapshot S, postconditions Q1–Q8 and Q6b, the refusal fixtures, M1, M2 and ADR 0006 §4.

**Revision 3.1 (2026-12-16): LOT_DRIFT definition and verification [C-12].** Following D-R3-1 (approved) and D-R3-2 (conditionally approved):

- the optional assertion becomes the exact `LOT_DRIFT` specification (§4.5);
- a proof that legitimate operations, concurrent or not, cannot raise it (§5.1);
- a point-by-point verification of the four-trigger design (§5.2);
- a new postcondition Q10: every credit-writing function definition is unchanged by 3100 (§7);
- the mandatory proof and test requirements 1–12 (§8.4–8.9) and the acceptance criteria that follow from them (§9.4);
- two new owner decisions: D-R3-3, the cross-organisation effect of a genuine drift on batch functions (§4.5.9), and D-R3-4, performance thresholds (§8.7);
- uncertainties U23–U27.

The trigger design of Revision 3 is otherwise unchanged.

**Revision 3.2 (2026-12-16): owner decisions D-R3-3 and D-R3-4 [C-13].**
- **D-R3-3:** Option A approved.
  - §4.5.9 records the decision. The batch functions (reservation sweep, lease reapers) are **not** changed.
  - New §11.1 gives the `LOT_DRIFT` incident procedure: identification, organisation-scoped investigation, comparisons, cause, owner-only authorisation of recovery, safe resumption and evidence retention.
  - New safeguard S10: alerting on `PL001` before any hosted use.
- **D-R3-4:** thresholds approved. §8.7 sets the measurement conditions and requires both thresholds to pass.
- Acceptance criteria (§9.4), safeguards (§11), uncertainties and decisions (§12) updated. The decision register (`docs/decisions/0001-open-decisions.md`) records D-R3-1 to D-R3-4.
- All other approved decisions and test requirements are unchanged.

**Revision 3.3 (2026-12-16): corrections from the owner's technical review [C-14].** Documentation only. Decisions D-R3-1 to D-R3-4, Option A, the thresholds and the four-trigger architecture are unchanged.

| # | Correction | Rationale | Where |
|---|---|---|---|
| 1 | C-h no longer claims a chronological reconstruction from `(created_at, id)`. It becomes a set-based chain-consistency check: a necessary condition that does not depend on order. It states what can and cannot establish a sequence | `created_at` defaults to `now()`, which is the **transaction start** time, not execution or commit order. A transaction can start earlier, wait for the balance lock and insert later. Rows of one transaction share one `created_at`, and `id` is a random UUID. Commit timestamps are not enabled | §11.1.4, §11.1.5 |
| 2 | M-R2 (lot re-derivation) is **deferred** to a separately reviewed, owner-approved recovery specification, with the requirements that specification must meet. M-R1 is limited to incidents where reconciliation is clean | No complete, safe mechanism can be specified here without new design. `credit_grants_guard` refuses a decrease of a pool lot's `granted` and any change to a subscription lot's `granted`; bypassing it is forbidden. The rollback script's own precondition (§10 step 2) refuses to run while drift exists, which Revision 3.2 did not reconcile with M-R1 | §11.1.6, §11.1.7, S11, U30, D-R3-5 |
| 3 | The §11.1.2 reference to the global checks corrected to §11.1.3 step 4. Global output restricted to organisation id and discrepancy count. All §11.1 cross-references checked and given the `§` form | Wrong reference; isolation of the global step made explicit | §11.1.2, §11.1 |
| 4 | §9.4 renumbered 1–12 in sequence; the performance criterion is spelt out per operation type and load condition | The incident-readiness criterion was numbered 12 between 7 and 8. Nothing removed, weakened or merged | §9.4 |
| 5 | S10 split into specification (S10a), implementation and configuration (S10b) and verified delivery (S10c). D47 stays open | To separate what is specified from what is built and proved | §11.1.1, §11, §12 U28 |

---

## 2. The R5 finding

### 2.1 What was observed

The finding report gives the full evidence. In summary:

- **Smoke run at 200 organisations:**
  - 20 load operations were blocked, one per session, each for at most about 2.1 s;
  - 0 failed;
  - after the commit, `reconcile_balances` v2 reported 12 organisations whose pool lot was 1 below the ledger.
- **Deterministic reproduction** (`tests/migration/r5-inflight.test.ts`):

  | Call made while the migration held its locks | Balance after | Lot after | Result |
  |---|---|---|---|
  | `grant_purchased_credits` | 6 | 5 | drift |
  | `refund_purchase` | 24 | 25 | drift |
  | `request_generation` | 24, held 1 | 24, held 1 | consistent |

### 2.2 Why it happens: the mechanism

There are three PostgreSQL facts, and the third was confirmed empirically during R5.

1. **A PL/pgSQL call keeps the body it started with.** A function frame that is already executing does not switch to a newer definition. It keeps its own compiled body until it returns.
2. **A function called by name resolves when it is called.** `CREATE OR REPLACE FUNCTION` keeps the OID and changes the `pg_proc` row, and PL/pgSQL recompiles on the next call once that change is visible.
3. **A statement that acquires a lock after the DDL commits sees the new catalogue.** Lock acquisition processes the shared invalidation queue, so the statement is replanned against new columns, new triggers and new function definitions.

   R5 confirmed this: the 3000 body of `refund_purchase`, blocked by the migration and resumed after it, called the **3100** `app.write_ledger`, which stamped the new `grant_id` column.

A call blocked by 3100 therefore resumes with a mix of bodies. Its outermost frames, the entry function and any function already on the stack, run the 3000 bodies. Every function they call afterwards runs its 3100 body.

Under Revision 2.3, the lot writes (`app.lot_apply`, `app.pool_lot`, `app.allowance_lot`) were **added inside** the replaced function bodies. Two cases follow:

- **A 3000 frame that wrote lot-relevant state inline** updated `credit_balances` or `subscription_allowances` with no lot write. It then called the 3100 `write_ledger`, which recorded the row against the lot.
  - Effect: the ledger and balance moved; the lot did not.
- **A 3000 frame that delegated the write to a helper called by name** reached the 3100 helper, which updated the lot.
  - Effect: consistent. This is why generation passed: `request_generation_impl` calls `app.hold_credit` by name.

### 2.3 Why three reproduced functions are not the full exposure

Section 3 traces the complete call graph. Under Revision 2.3, four 3000 bodies make lot-relevant writes inline after their first conflicting lock, so all four are exposed:

- `public.grant_purchased_credits`
- `public.refund_purchase`
- `public.admin_adjust_credits`
- `public.void_allowance_for_refund`

`void_allowance_for_refund` shows why a helper called by name cannot be the whole answer. For an allowance with nothing unused, its body:

- changes the allowance **status** to `voided`;
- writes **no** ledger row;
- calls only `app.refresh_allowance_cache`, which touches `credit_balances` and knows nothing about the allowance.

No existing helper on that path receives the information the lot needs. The 3000 body would have to call a lot helper by name, and it does not. The same applies to the inline `credit_balances` writes in the other three bodies: the only helper they call afterwards is `app.write_ledger`.

**Conclusion of the investigation.** Option 2 as worded in the finding report is "move every lot update into a function the old bodies also call by name". It works only for writes that already pass through such a function. It cannot cover an inline write followed by no suitable call. The mechanism that every old body reaches with certainty is the **table write itself**. Revision 3 therefore attaches the shared lot update to the tables, as row triggers. A trigger is a shared function invoked by the database on every qualifying row write, whoever issues it. This keeps the owner's objective: no call is rejected, and no in-flight transaction needs changing.

---

## 3. Investigation

### 3.1 Sources inspected

| Source | What was read |
|---|---|
| `supabase/migrations/20261216003100_credit_lots.sql` | All steps, in particular steps 0–1 (lines 18–43), 4 (256–351), 5–8 (352–420), 9 (421–1081: every replaced body), 10 (1082–1264), 11–12 |
| `supabase/rollback/20261216003100_credit_lots.down.sql` | Lock block (line 23), the 15 restored functions (47–666), the drops (668–691) |
| M4–M6 credit engine as installed at 3000 | Every function body, extracted read-only from the catalogue of the local `m7_base` database (`pg_get_functiondef`; database built from migrations 0100–3000). The defining migrations were matched by name: 0006 (= `…0600`), 0017 (1700), 0018 (1800), 0019 (1900), 0027 (2700), 0028 (2800), 0030 (3000) |
| Call graph | Every function in `public` and `app` whose body contains `insert`, `update` or `for update` on `credit_balances`, `credit_transactions`, `subscription_allowances`, `credit_reservations` or `payments`, closed under callers until no new function appears. **43 functions** |
| Application | `lib/` and `app/`: credit operations go only through PostgREST RPC (`supabase.rpc(…)`). There is no direct `pg` client, so every operation is exactly one RPC and one transaction |
| Body diff 3000 → 3100 (Revision 2.3) | Normalised text comparison of each replaced function (§3.4) |

Only read-only catalogue queries were run on the existing local `m7_base` database. Nothing was created, migrated, applied or tested.

### 3.2 Credit-writing function inventory (complete, at 3000)

Key: **B** `credit_balances`, **L** `credit_transactions` (ledger), **A** `subscription_allowances`, **R** `credit_reservations`, **P** `payments`. U = update, I = insert, X = row lock (`for update`).

| # | Function [defining migration] | Writes directly | Calls (credit-relevant) | Category (§3.3) |
|---|---|---|---|---|
| 1 | `app.lock_balance` [0600] | B X | – | 6 (lock entry) |
| 2 | `app.write_ledger` [0600] | L I | – | 2 |
| 3 | `app.refresh_allowance_cache` [1800] | B U | – | 1 |
| 4 | `app.allocate_current_allowance` [0600] | A I | `write_ledger` | 2, 3 |
| 5 | `app.expire_allowances` [0600] | A U/X | `write_ledger` | 2, 3 |
| 6 | `app.ensure_allowance_locked` [0600] | – | 4, 5, 3 | 4 |
| 7 | `app.hold_credit` [1800] | B U, A U/X, R I | 3, 2 | 1, 2, 3 |
| 8 | `app.consume_reservation_locked` [0600] | B U, A U/X, R U/X | 3, 2 | 1, 2, 3 |
| 9 | `app.release_reservation_locked` [0600] | B U, A U/X, R U/X | 3, 2 | 1, 2, 3 |
| 10 | `app.dispute_hold` [1800] | B U, A U/X, P U/X | 3, 2 | 1, 2, 3 |
| 11 | `app.dispute_release` [1800] | B U, A U/X, P U/X | 3, 2 | 1, 2, 3 |
| 12 | `app.upsert_payment` [0600] | P I | – | none (no lot effect) |
| 13 | `app.on_job_dead` [2800] | – | 9 | 4 |
| 14 | `app.fail_job_internal` [0700] | – | 13 | 4 |
| 15 | `app.reap_expired_leases_bounded` [2700] | – | 14 | 4 |
| 16 | `app.request_generation_impl` [1900] | – | 6, 7 | 4 |
| 17 | `app.requeue_job_impl` [2700] | – | 6, 7 | 4 |
| 18 | `app.preview_generation_impl` [0800] | – | `ensure_current_allowance` | 4 |
| 19 | `app.lock_job_ordered` [2700] | – (B X via 1) | 1 | 6 |
| 20 | `app.create_credit_balance` (trigger) [0400] | B I | – | 1 (zero row) |
| 21 | `public.grant_purchased_credits` [0600] | B U, P U | 12, 2 | **1, 2 inline** |
| 22 | `public.refund_purchase` [1800] | B U, P U/X | 2 | **1, 2 inline** |
| 23 | `public.admin_adjust_credits` [0600] | B U | 2 | **1, 2 inline** |
| 24 | `public.void_allowance_for_refund` [0600] | A U/X, P U | 3, 2 | **3 inline (status-only possible)** |
| 25 | `public.record_charge_refund` [1700] | P U/X | 22, 24 | 4 |
| 26 | `public.record_dispute` [1800] | P U/X | 10, 11 | 4 |
| 27 | `public.record_invoice_paid` [1700] | P U | 6, 12, `ensure_current_allowance` | 4 |
| 28 | `public.sync_subscription` [0600] | – | 6 | 4 |
| 29 | `public.ensure_current_allowance` [0600] | – | 6 | 4 |
| 30 | `public.get_credit_summary` [1800] | – | 29 | 4 |
| 31 | `public.preview_generation` [0800] | – | 18 | 4 |
| 32 | `public.request_generation` [1900] | – | 16 | 4 |
| 33 | `public.requeue_job` [0800] | – | 17 | 4 |
| 34 | `public.commit_generation` [2700] | – | 8 | 4 |
| 35 | `public.release_reservation` [2700] | – | 9 | 4 |
| 36 | `public.fail_job` [2700] | – | 14 | 4 |
| 37 | `public.cancel_job` [2700] | – | 13 | 4 |
| 38 | `public.reap_expired_leases` [2700] | – | 14 | 4 |
| 39 | `public.claim_jobs` [3000] | – | 15 | 4 |
| 40 | `public.sweep_expired_reservations` [2700] | B X, R X | 9 | 4 |
| 41 | `public.record_pack_payment_pending` [1700] | – | 12 | none |
| 42 | `public.record_pack_payment_failed` [1700] | P U | 12 | none |
| 43 | `public.record_payment_failed` [0600] | – | 12 | none |
| 44 | `public.link_payment_charge` [1700] | P U | – | none |

Rows 1, 19 and 20 are not in the 43-function closure of writers to the five tables. They are listed because they decide lock entry (1, 19) or create the zero balance row (20).

### 3.3 Classification (the owner's seven questions)

1. **Directly modify balances** (`credit_balances` U/I): 3, 7, 8, 9, 10, 11, 20, 21, 22, 23.
2. **Write ledger entries:** only `app.write_ledger` (2) inserts into `credit_transactions`. Callers: 4, 5, 7, 8, 9, 10, 11, 21, 22, 23, 24.
3. **Update or create lots, under Revision 2.3:** the 3100 bodies of 2, 4, 5, 7, 8, 9, 10, 11, 21, 22, 23, 24 (through `lot_apply`, `pool_lot`, `allowance_lot`).
   - **Under Revision 3: none.** Only the four triggers write lots (§4).
4. **Call others that do 1–3:** 6, 13–18, 25–40.
5. **Could still be executing a 3000 body after 3100 commits.** Only the frames on a call's stack at the moment it blocks. Every credit-writing entry point takes its first lock that conflicts with the migration through `app.lock_balance` (directly, through `lock_job_ordered`, or inline in `sweep_expired_reservations`). Anything earlier is a plain read (ACCESS SHARE, which does not conflict with EXCLUSIVE). So at resume the 3000 frames are:
   - the entry function (21–44);
   - any `*_impl` or `lock_job_ordered` frame above `app.lock_balance`;
   - `app.lock_balance` itself.

   Every function those frames call after resuming is resolved anew.
6. **Dynamic versus embedded:**
   - **Resolved dynamically at resume:** every helper called after `lock_balance`, which is 2–11 and 13–15.
   - **Embedded in the old frame:** the writes inside the entry bodies themselves. These are the inline writes of 21, 22, 23 and 24, and the payments writes of 25, 26, 27 and 42 (no lot effect).
7. **Whether a shared helper called by name protects every path:** **no** (§2.3). Paths 21–24 write inline and then call only `write_ledger` or `refresh_allowance_cache`. Path 24 can change lot-relevant state (status) with no ledger row at all. A shared mechanism must therefore be attached to the table writes (§4).

### 3.4 Body diff, 3000 → 3100 (Revision 2.3)

Normalised comparison of every replaced function:

- Apart from the cases below, every difference is the **addition** of `lot_apply`, `pool_lot` or `allowance_lot` calls and `grant_id` arguments. No legacy write (balances, allowances, reservations, ledger columns) changed.
- `app.write_ledger`: adds `grant_id` stamping and `LOT_MISSING`.
- `app.allocate_current_allowance`: adds the lot insert.
- `app.hold_credit`:
  - **selection changed**: lots ordered by `expires_at, granted_at, id`, where 3000 orders allowances by `period_end … limit 1` and then takes the pooled balance;
  - adds `grant_id` and `lot_apply`.
- `app.credit_available`: reads lots instead of the columns.
- `public.reconcile_balances` v2, `public.record_reconciliation`: read-only; add lot scopes.

Revision 3 can therefore drop every 3100 replacement of a credit-writing function without losing any legacy behaviour. The only behavioural difference, `hold_credit`'s selection order, reverts to the M4–M6 order (§12, U19).

---

## 4. Revised architecture: triggers as the single lot writer

### 4.1 Principle

- `credit_grants` rows are written **only** by four trigger functions, plus the migration's own backfill (steps 5–7).
- No function body writes `credit_grants`.
- Migration 3100 **replaces no credit-writing function**. The Revision 2.3 bodies of `app.write_ledger`, `allocate_current_allowance`, `expire_allowances`, `hold_credit`, `consume_reservation_locked`, `release_reservation_locked`, `dispute_hold`, `dispute_release`, `grant_purchased_credits`, `refund_purchase`, `void_allowance_for_refund`, `admin_adjust_credits` and `credit_available` are **withdrawn**. The 3000 definitions stay in force.
- `app.lot_apply` is withdrawn. `app.lot_remaining`, `app.pool_lot` and `app.allowance_lot` are kept, for use by the triggers and by reconciliation.

The lots are derived state with the same formulas the migration's backfill uses (base specification §2.2, steps 5–7). The triggers are those formulas in incremental form (§5, L4).

### 4.2 The four triggers: responsibility and interface

All four trigger functions are:

- `language plpgsql security definer set search_path = ''`;
- owned by the migration role;
- `revoke execute … from public, anon, authenticated` (trigger functions cannot be called directly in any case).

They take no arguments and use only `NEW` (and `TG_OP`). The names below are proposed.

**T-A `app.lot_sync_allowance()`: `AFTER INSERT OR UPDATE ON public.subscription_allowances FOR EACH ROW`.**

- **Responsibility:** the subscription lot is an exact copy of its allowance.
- **On INSERT:** insert the lot, with the same values as step 5 of 3100:
  - `organisation_id`, `subscription_id` and `allowance_id = NEW.id`;
  - `source 'subscription'`;
  - `granted_at = NEW.created_at`, `expires_at = NEW.period_end`;
  - `granted, consumed, held, expired, restricted` from `NEW`;
  - `revoked = 0`;
  - `status = NEW.status::text`;
  - `on conflict (allowance_id) do nothing` (the step-5 backfill created lots for existing rows before the trigger existed).
- **On UPDATE:**

  ```sql
  update public.credit_grants
     set consumed = NEW.consumed, held = NEW.held, expired = NEW.expired,
         restricted = NEW.restricted, status = NEW.status::text
   where allowance_id = NEW.id
  ```

  If no row is found, raise `LOT_MISSING` (impossible after the backfill; fail-closed).
- **Absolute copy, not deltas.** The copy is idempotent, independent of statement order, and covers status-only changes such as a void with nothing unused or an expiry with nothing left. Q2 (lot = allowance) then holds after every statement by construction.
- `granted`, `period_end` and identity are copied once at insert. The allowance's `granted` never changes in M4–M6, and the `credit_grants_guard` trigger would refuse a change to a subscription lot's `granted`.

**T-L1 `app.lot_stamp_ledger()`: `BEFORE INSERT ON public.credit_transactions FOR EACH ROW`.**

- **Responsibility:** every new ledger row names its lot.
- If `NEW.grant_id` is null:
  - `source = 'subscription'` → `app.allowance_lot(NEW.allowance_id)`;
  - `source = 'purchased'` → `app.pool_lot(NEW.organisation_id)`, which creates an empty `exhausted` pool lot on first use, as in 3100.
- If supplied (no 3000 body supplies it, but later stages may), validate it:
  - the organisation matches;
  - for subscription rows, `allowance_id` matches;
  - otherwise raise `LOT_OWNERSHIP_MISMATCH`.
- Modifies only `NEW.grant_id` **before** the row exists. No stored ledger row is ever updated, so the append-only rule (`app.reject_mutation`) is untouched.
- The result equals `app.ledger_grant_id(NEW)`, the derivation used for historical rows.

**T-L2 `app.lot_apply_ledger()`: `AFTER INSERT ON public.credit_transactions FOR EACH ROW WHEN (NEW.source = 'purchased')`.**

- **Responsibility:** the pool lot changes by exactly the row's contribution to the step-6 aggregate.
- With `Δheld = NEW.held_after − NEW.held_before` and `q = NEW.quantity`:

  | `NEW.type` | granted | consumed | held | restricted | revoked |
  |---|---|---|---|---|---|
  | `purchase_allocation` | +q | | +Δheld (0) | | |
  | `admin_adjustment`, q > 0 | +q | | +Δheld (0) | | |
  | `admin_adjustment`, q < 0 | | | +Δheld (0) | | +(−q) |
  | `refund` | | | +Δheld (0) | | +(−q) |
  | `reservation`, `release` | | | +Δheld | | |
  | `pif_generation` | | +(−Δheld) | +Δheld | | |
  | `dispute_hold`, `dispute_release` | | | +Δheld (0) | +(−q) | |
  | any other type | raise `LOT_UNMAPPED_TYPE` | | | | |

- Status is recomputed as in step 6: `exhausted` iff remaining = 0, held = 0 and restricted = 0, else `active`.
- These are exactly the per-row terms of step 6's sums (`g`, `c`, `h`, `r`, `v`). In every row, the change in remaining (`granted − consumed − held − expired − restricted − revoked`) equals `q`, which is `available_after − available_before`.
- **LOT_DRIFT protection (D-R3-1, approved).** Before the pool lot is written, T-L2 checks it against the authoritative purchased balance, and it rejects the operation on any discrepancy. It never repairs. §4.5 gives the exact definition, and §5.1 the proof that legitimate operations cannot trigger it.
- Subscription rows need no T-L2: their lot follows the allowance (T-A). Every 3000 subscription-ledger write is paired with an allowance update in the same transaction.

**T-R `app.lot_stamp_reservation()`: `BEFORE INSERT ON public.credit_reservations FOR EACH ROW`.**

- **Responsibility:** every new reservation names its lot. This is required, because step 7 makes `credit_reservations.grant_id` `NOT NULL`, and the 3000 `hold_credit` insert names its columns and does not set it.
- If null, assign:
  - `source = 'subscription'` → `allowance_lot(NEW.allowance_id)`;
  - otherwise → `pool_lot(NEW.organisation_id)`.

  This is the same formula as the step-7 backfill.
- If supplied, validate as T-L1.
- `NOT NULL` is checked after BEFORE triggers, so the 3000 insert succeeds.

### 4.3 How old function versions reach the mechanism

- They need no call. Each write statement a 3000 body executes on `subscription_allowances`, `credit_transactions` or `credit_reservations` fires the triggers present **when that statement runs**.
- Section 5 (L3) shows that every such statement inside a call that overlaps the migration runs after the commit, so the triggers are present.
- No function body changes in 3100. "Old" and "new" bodies are therefore the same text: the 3000 definitions.

### 4.4 Path coverage by concern

| Concern | Path (3000 code, unchanged) | Lot effect under Revision 3 |
|---|---|---|
| Subscription allocation (monthly, annual monthly) | `allocate_current_allowance` inserts an allowance (+ ledger) | T-A inserts the lot; T-L1 stamps the ledger row |
| Allowance expiry (period end) | `expire_allowances` updates the allowance (+ ledger if unused) | T-A copies `expired` and `status` |
| Pack grant | `grant_purchased_credits` updates B, writes the ledger | T-L1 stamps or creates the pool; T-L2 `granted += q` |
| Refund, pack | `refund_purchase` (with dispute release first if open) | T-L2 `restricted −=` then `revoked +=` |
| Refund, invoice | `void_allowance_for_refund` (ledger only if unused > 0; status always) | T-A copies `expired` and `voided`, including the status-only case |
| Dispute hold or release, pack | `dispute_hold`/`dispute_release`, purchased ledger rows | T-L2 `restricted` |
| Dispute hold or release, invoice | the same functions update the allowance's `restricted` | T-A copies |
| Admin adjustment ± | `admin_adjust_credits` (pool only) | T-L2 `granted` or `revoked` |
| Reservation | `hold_credit` inserts R, updates A or B, writes the ledger | T-R stamps R; T-A (subscription) or T-L2 (pool `held`) |
| Consumption | `consume_reservation_locked` | T-A, or T-L2 (`consumed`, `held`) |
| Release (manual, dead job, sweep, lease reaper, cancel) | `release_reservation_locked` | T-A, or T-L2 (`held`) |
| Release after period end | the same, with an extra `subscription_expiry` row | T-A copies |
| Organisation creation | `create_credit_balance` inserts the zero B row | none needed; the pool lot is created on first purchased ledger row |
| Payments-only writers (rows 12, 41–44 and the payments parts of 25–27) | `payments` only | none; `payments` has no lot trigger |

**Idempotency and the append-only ledger.**

- Every lot change happens in the same statement as the ledger insert or allowance update that causes it. A replay that the existing checks detect (unique `idempotency_key`, the audit-key check in `void_allowance_for_refund`, the `stripe_events` table) writes nothing, so it fires nothing.
- If a unique violation is raised after T-L1 ran (BEFORE triggers run before the conflict check), the statement fails. Any pool lot T-L1 created rolls back with it, or with the enclosing subtransaction.
- No historical ledger row is changed. Historical rows keep `grant_id` null, derived by `app.ledger_grant_id`, as in Revision 2.3.

**Locking and atomicity.**

- Every lot-relevant writer holds the organisation's `credit_balances` row lock first (§3.3 item 5). Every lot row belongs to exactly one organisation (`pool_lot` is keyed by organisation; the allowance lot by an allowance whose organisation the ownership trigger checks).
- All `credit_grants` row locks are therefore taken under the balance lock of the same organisation. Two transactions on one organisation serialise on the balance row, and transactions on different organisations share no lot row.
- T-A locks the lot **after** the allowance row (allowance → lot). This inverts the order "lots before allowances" in base §11.3. The inversion is safe only because of the balance-row serialisation, and base §11.3 is restated in §13.
- Each trigger runs inside the statement. A failure anywhere rolls the statement back and, unless caught, the transaction. There is no state in which a ledger row or allowance change exists without its lot change.

**Organisation isolation and RLS.**

- The triggers derive the lot from `NEW.organisation_id` and `NEW.allowance_id`. They never accept a lot from another organisation (validation in T-L1 and T-R; ownership trigger on `credit_grants`).
- `credit_grants` keeps the base §11.2 RLS: `select` for members (viewer and above) of the organisation; no insert, update or delete grants.
- The trigger functions are SECURITY DEFINER with an empty search path. They write `credit_grants` regardless of the caller, which is required, since every caller is already a SECURITY DEFINER credit function.

### 4.5 LOT_DRIFT protection (D-R3-1, approved)

**4.5.1 Purpose.** A purchased-credit operation is rejected when the organisation's pooled purchased lot disagrees with its authoritative purchased balance in a way no legitimate operation explains. The trigger never repairs.
- It never changes `credit_balances`.
- It never inserts, alters or removes a ledger row.
- It never adjusts the lot to match.
- It never writes an audit row (one would be rolled back with the failed operation in any case).

**4.5.2 Authoritative values and counters compared.**

| Authoritative (balance) | Where the trigger reads it | Pool lot counter it is compared with |
|---|---|---|
| `credit_balances.purchased_available` before the row's effect | `NEW.available_before` | remaining = `granted − consumed − held − expired − restricted − revoked` |
| `credit_balances.purchased_held` before the row's effect | `NEW.held_before` | `held` |
| `credit_balances.purchased_available` after the row's effect | `NEW.available_after` | remaining after the update |
| `credit_balances.purchased_held` after the row's effect | `NEW.held_after` | `held` after the update |
| `credit_balances.purchased_restricted` | the live balance row, read inside the trigger | `restricted` after the update |
| (pool lots never expire in 7.1) | constant 0 | `expired` |

**Available-credit calculation.** The lot's available credit is its remaining quantity, `granted − consumed − held − expired − restricted − revoked`. This is the same expression as `app.lot_remaining` and postcondition Q3, so it corresponds to `purchased_available`.

**Why available and held come from the ledger row and not from the live balance row.** Every purchased ledger row records the balance exactly as the writing function read it under the organisation's balance lock (§5.1, P3). The live balance row is not usable at trigger time, because the 3000 functions write the pair in different orders:

| Order | Paths |
|---|---|
| Balance updated **before** the ledger row | the other nine paths |
| Ledger row inserted **before** the balance update | one: the `refund` row of a lost pack dispute in `app.dispute_release` |

A comparison with the live row would therefore be correct or wrong depending on statement order, and would raise false errors on a lost dispute. The ledger row's values do not depend on order.

**Held and restricted credit.**
- **Held:** compared before and after the row, as above.
- **Restricted:** credits held for a dispute. The ledger row does not record them, so the trigger reads the live `purchased_restricted` and compares it with the lot's `restricted` **after** applying the row. This is exact for every 3000 path, because every statement that changes `purchased_restricted` is immediately followed by the ledger row that records it:
  - `app.dispute_hold`;
  - `app.dispute_release` (release part);
  - `public.refund_purchase` (release part).

  For all other rows, neither side changes restricted (§5.1, P2 and A2).

**Revoked and expired.**
- `revoked` and `consumed` have no counterpart column in `credit_balances`. They are therefore not compared individually. They enter the check through remaining.
- `granted`, `consumed` and `revoked` are also verified individually against the ledger aggregate by `reconcile_lots` (§2.2 formula F), after the apply (S2) and in the daily sweep. The trigger does not recompute the aggregate, which would cost O(history) per operation.
- `expired` must be 0 on a pool lot.

**4.5.3 Execution order inside T-L2.** All checks run before the lot is written. The first failure raises, and nothing after it runs.

1. **Scope:** `WHEN (NEW.source = 'purchased')`. Subscription rows are never checked here, because their lot is an exact copy of the allowance (T-A).
2. **Lot identity:** `select … from credit_grants where id = NEW.grant_id for update`. The lot must exist, be `purchased_pool`, and belong to `NEW.organisation_id`. Otherwise raise `LOT_MISSING` or `LOT_OWNERSHIP_MISMATCH`.
3. **Row shape:** the type must be one of the seven mapped types. Its quantity sign and Δheld must match the type:

   | Type | Quantity | Δheld |
   |---|---|---|
   | `purchase_allocation` | q > 0 | 0 |
   | `admin_adjustment` | q ≠ 0 | 0 |
   | `refund` | q ≤ 0 | 0 |
   | `dispute_hold` | q < 0 | 0 |
   | `dispute_release` | q > 0 | 0 |
   | `reservation` | q = −1 | +1 |
   | `release` | q = +1 | −1 |
   | `pif_generation` | q = 0 | −1 |

   Otherwise raise `LOT_UNMAPPED_TYPE`. Every 3000 writer satisfies these rules (§5.1, P2).
4. **D1:** `expired = 0`.
5. **D2:** remaining = `NEW.available_before`.
6. **D3:** `held = NEW.held_before`.
7. Compute the new counters with the §4.2 mapping, and the new status.
8. **D5:** new remaining = `NEW.available_after`.
9. **D6:** new held = `NEW.held_after`.
10. **D7:** new restricted = `credit_balances.purchased_restricted` of `NEW.organisation_id`, read in the same transaction.
11. Write the lot. The table's CHECK constraints and the `credit_grants_guard` trigger still apply.

What D5 and D6 mean:
- Given D2, D3 and a correct mapping, they always hold.
- They exist to catch a defect in the mapping itself (proved by the mutation test, §8.6 P-LD5).
- D2, D3, D7 and D1 detect pre-existing drift in the data.

**4.5.4 Exact error.**
- `SQLSTATE` **`PL001`**: a dedicated code, so that `LOT_DRIFT` can be monitored and, if D-R3-3 option C is chosen, caught narrowly. No other error uses it.
- `MESSAGE`: exactly `LOT_DRIFT: purchased credit lot does not match the credit balance`
- `DETAIL`: `check=<D1|D2|D3|D5|D6|D7> organisation=<uuid> grant=<uuid> ledger_key=<idempotency key> type=<ledger type> expected=<integer> found=<integer>`
- `HINT`: `Do not repair manually. Run public.reconcile_lots and report to the owner.`

The error carries identifiers and counts only: no customer, payment-card or document content.

The application maps database messages by prefix (`lib/credits/errors.ts`). `LOT_DRIFT` is not in `CREDIT_ERROR_CODES`, so a customer sees the existing `UNEXPECTED` text ("Something went wrong. Please try again."). No application change is needed in 7.1.

The other trigger errors (`LOT_MISSING`, `LOT_OWNERSHIP_MISMATCH`, `LOT_UNMAPPED_TYPE`) use the house convention, `P0001` with the code as the message prefix.

**4.5.5 Transaction rollback.**
- T-L2 is an AFTER ROW trigger, so raising aborts the `INSERT` into `credit_transactions`.
- None of the 44 inventory functions has an exception handler: the 3000 catalogue contains no `exception when` clause in any of them. The error therefore propagates to the RPC, and the whole transaction rolls back:
  - balance updates;
  - payment updates;
  - every earlier ledger row of the same call;
  - reservations and allowance changes;
  - audit rows;
  - lot changes, including a pool lot created by T-L1 in the same call.
- Nothing persists. A webhook-driven call leaves its Stripe event unfinished, and Stripe retries it (test mode only).

**4.5.6 How a detection is evidenced without being written in the database.**
- D1–D3 and D7 compare state that **precedes** the failed operation. The drift is therefore still in the committed data after the rollback, and `reconcile_balances` v2, `reconcile_lots` and the daily integrity sweep report it independently.
- D5 and D6 indicate a trigger defect. Their only evidence is the PostgreSQL server log (ERROR with DETAIL) and the application error report. The mutation test proves that they fire (§8.6).

**4.5.7 Concurrent operations.**
- Every function that writes a purchased ledger row holds the organisation's balance row lock first. The pool lot is written only by T-L2, under that lock.
- So, for one organisation, the balance, the lot and the purchased ledger change in one transaction at a time, and each transaction sees everything committed before it.
- Different organisations share neither row.

§5.1 turns this into the proof that no legitimate concurrent operation can raise `LOT_DRIFT`. Concurrent operations do not delay each other more than they do today. The pool lot row is locked only while the balance row is already held.

**4.5.8 Refunds, disputes and administrative adjustments.**

| Path | Rows checked | Why the checks pass on consistent data |
|---|---|---|
| Pack refund, no dispute | `refund` (q = −removed, possibly 0) | Before values from the locked balance. A zero-quantity refund row (all of it a shortfall) is still checked, which verifies consistency even when nothing is removed |
| Pack refund while a dispute is open | `dispute_release` then `refund` | `refund_purchase` re-reads the balance after the release, so the second row's before values include the first row's effect, exactly as the lot does |
| Dispute opened on a pack | `dispute_hold` (only if something was held) | Balance updated first, then the row: D7 sees the new restricted |
| Dispute won (pack) | `dispute_release` | As above |
| Dispute lost (pack) | `dispute_release`, then `refund`, whose ledger row precedes the balance update | The `refund` row's before value is `b + n`, the balance after the release. D2 and D3 use the row, not the live balance. D7: restricted already reduced on both sides |
| Invoice refund or dispute | subscription rows only | Not checked by T-L2; the allowance lot is a copy (T-A) |
| Admin adjustment + / − | `admin_adjustment` | `granted` or `revoked`. A refused adjustment (`INSUFFICIENT_CREDITS`) raises before any write, so no row is checked |

An administrative adjustment **cannot** be used to correct drift: it is itself rejected while drift exists. Corrections remain outside the credit functions and need the owner's decision (base §4, §7).

**4.5.9 Effect of a genuine drift (D-R3-3, owner decision).**

While organisation X has drift, every purchased-source operation of X fails:
- pack grants (Stripe retries);
- pack refunds and disputes;
- administrative adjustments;
- purchased holds, and consumption or release of purchased reservations.

Subscription-source operations of X continue. Single-organisation calls of other organisations are unaffected.

Three functions process **several organisations in one transaction**:
- `public.sweep_expired_reservations`;
- `app.reap_expired_leases_bounded`, called at the start of every `public.claim_jobs`;
- `public.reap_expired_leases`.

If one of them releases a purchased reservation of X, `LOT_DRIFT` aborts the whole call:
- **sweep:** no expired reservation of any organisation is swept while X's expired purchased reservation remains;
- **claim:** once a generation job of X holding a purchased reservation dies by lease expiry, every `claim_jobs` call fails. The job queue (all job kinds, all organisations) stops until the drift is resolved. The reaper takes the oldest expired leases first, so the failing job stays at the front.

The Stage 4 queue-health checks (`job_queue_health`) and the reconciliation detect this.

| Option | Effect | Cost |
|---|---|---|
| **A. Accept: APPROVED 2026-12-16 (D-R3-3)** | Genuine drift stops the line, consistent with the owner's stop rule. §5.1 shows it cannot arise from legitimate operations, only from a defect or a prohibited manual write | Cross-organisation outage of the job queue and the sweep until the owner decides. Incident procedure §11.1 |
| B. Do not reject `release` rows (check and log only) | Cleanup paths never fail | Weakens D-R3-1: a release would proceed on drifted data. **Not adopted** |
| C. Per-item isolation in the three batch functions: catch **only** SQLSTATE `PL001` per item in a subtransaction, skip the item, and order skipped items last so they cannot starve the bounded reaper | Other organisations continue; X's item stays unprocessed and visible | Replaces three function bodies in 3100. They write no lots, so the in-flight analysis of §5 still holds, but they need their own design, the S4 proof and tests. Larger 7.1 scope. **Not adopted: the owner directed that it not be implemented, and the sweep and lease-reaper bodies stay unchanged** |

---

## 5. Proof argument: old-function compatibility

**Setting.** A credit operation is one RPC, which is one transaction T (§3.1). Migration M is 3100 Revision 3, which runs as one transaction. Its step 1 takes `EXCLUSIVE` on `credit_balances, payments, subscription_allowances, credit_reservations, credit_transactions`, in that order, in one statement. M writes lots only in steps 5–7 and creates the triggers after step 8 (§7).

**L1 (lock partition).** For every T, exactly one of the following holds.

- **(a) T precedes M.** T held a lock conflicting with `EXCLUSIVE` on one of the five tables (ROW SHARE from `for update`, or ROW EXCLUSIVE from a write) before M requested that table. M then waits for T to end, or fails cleanly at `lock_timeout` 5 s and rolls back. All of T's writes are committed before M's snapshot for steps 2–7, so the backfill includes them.
- **(b) T follows M's commit for every write.** T requested its first conflicting lock after M did. It waits (lock queues are FIFO for conflicting modes), so every write T makes to the five tables executes after M commits (or after M rolls back, case (c)).
- **(c) M fails.** M rolls back atomically. T runs entirely on the 3000 schema, as if M had never started. A later retry of M is case (a) or (b) for later transactions.

T's plain reads before its first conflicting lock (ACCESS SHARE, for example `refund_purchase`'s read of `payments` or the impl read of `generation_jobs`) cannot make T straddle the commit in a harmful way. They take no conflicting lock and write nothing. Their results are re-read under the balance lock where it matters, as the 3000 code already does for concurrent writers.

**L1 has one way to fail: a deadlock.** T would have to hold a conflicting lock on a later table in M's list (for example `payments`) and then request an earlier one (`credit_balances`) while M holds it and waits for T. §3.2 shows that no lot-relevant writer does this: all take the balance row first.

- A payments-only writer (`link_payment_charge`, `record_pack_payment_failed`) can hold `payments` while M waits. It never requests `credit_balances`, so it commits and M proceeds.
- If an unforeseen deadlock occurs anyway, PostgreSQL aborts one side atomically. Either M rolls back (safe, retry) or T fails with SQLSTATE 40P01.
- The matrix (§8) asserts zero deadlocks.

**L2 (body identity).** M replaces no credit-writing function. Every frame of T, whether started before or after M's commit, executes a 3000 body. T's control flow is therefore the 3000 control flow. Given the same committed legacy state and arguments, T's legacy writes (balances, allowances, reservations, ledger columns other than `grant_id`), return value and error codes are the 3000 results.

- The triggers read but never change the legacy columns.
- T-L1 and T-R set only `grant_id`. T-L2's assertion can raise only on a pre-existing inconsistency.

**L3 (trigger visibility).** In case (b), each write statement S of T on one of the three trigger tables:

- acquires its relation lock after M commits;
- processes the invalidation queue at that acquisition;
- builds its executor state (including the trigger descriptor) from the refreshed relation cache.

S therefore fires T-A, T-L1, T-L2 or T-R as applicable.

- Inserts in 3000 bodies name their columns, and `returning * into` row variables handle the added `grant_id`. PL/pgSQL composite variables follow type changes since PostgreSQL 11; the local image runs 17.12. So the new columns cannot break a 3000 body.
- Fact 3 of §2.2 (new definitions seen after the lock) was confirmed by R5. Trigger firing in old frames is the same mechanism, but it is **asserted, not yet observed**: matrix rows W-* (§8) observe it (U12).

**L4 (incremental equals aggregate).** Let `F(org)` be the step-6 pool formula over all purchased ledger rows of an organisation. Let `G(allowance)` be the step-5 copy, and `H(reservation)` the step-7 assignment. Then:

- After M commits, every pool lot equals `F` over the rows at commit, every subscription lot equals `G`, and every reservation's `grant_id` equals `H`. Postconditions Q1–Q8 prove these inside M.
- Each later purchased ledger row adds exactly its own term to `F`, and T-L2 adds exactly that term (§4.2 table). By induction the pool lot equals `F` over all rows after every statement.
- T-A re-establishes `G` after every allowance write.
- T-R establishes `H` at every reservation insert. A reservation's source and allowance never change.

**L5 (conservation and reconciliation).**

- From L2, the legacy columns and ledger evolve exactly as at 3000, and the existing reconciliation (`reconcile_balances` scopes) holds as it did before.
- From L4, lots equal their derivations from the legacy columns and ledger.
- `reconcile_balances` v2 and `reconcile_lots` compare exactly these. They return zero rows after every committed transaction, including transactions that straddled M.
- No operation is lost: a T that waited completes with the 3000 result (L2). Its ledger row exists, because the same insert executes.
- No operation is duplicated: the triggers fire once per row, idempotent replays write nothing, and T-A is an absolute copy.
- No operation is misattributed: the lot is a function of the row's own organisation, source and allowance (L4, §4.4).

**Conclusion.** Under the stated assumptions, every operation that completes successfully leaves balances, ledger, reservations and lots consistent, whether it ran before, during or after the migration.

| Assumption | Status | Shown by |
|---|---|---|
| (i) Every lot-relevant writer takes the balance lock before any other conflicting lock | Verified by reading | §3.2 inventory |
| (ii) L3 | Mechanism verified for functions and columns; trigger firing pending | Matrix W-* |
| (iii) The application issues one RPC per transaction | Verified | §3.1 |

What the argument does **not** cover is listed in §12.

### 5.1 Proof: legitimate operations cannot raise LOT_DRIFT

**Invariant I(org).** At every commit point, the pool lot of the organisation and its purchased balance agree:

| Lot counter | equals | Balance column |
|---|---|---|
| remaining | = | `purchased_available` |
| `held` | = | `purchased_held` |
| `restricted` | = | `purchased_restricted` |
| `expired` | = | 0 |

An organisation with no pool lot has all three balance columns equal to 0.

**P1 (base).** At the 3100 commit, Q3 asserts I for every organisation, including those without a lot (Q3 compares through `coalesce(…, 0)`). An organisation created later starts with a zero balance row and no lot. T-L1 creates its empty lot at its first purchased ledger row, and by P2 no purchased column can change before that row.

**P2 (pairing).** The 3000 catalogue contains exactly **10** statements that change a purchased column of `credit_balances`, in 8 functions. Every one is paired with exactly one purchased ledger row of the same function, written before the function returns, and the row's deltas equal the statement's.

| # | Function | Balance change | Paired row | Order |
|---|---|---|---|---|
| 1 | `grant_purchased_credits` | available + c | `purchase_allocation` q = c | balance first |
| 2 | `refund_purchase` (release) | restricted − r, available + r | `dispute_release` q = r | balance first |
| 3 | `refund_purchase` (removal) | available − v | `refund` q = −v (v may be 0) | balance first |
| 4 | `admin_adjust_credits` | available + q | `admin_adjustment` q | balance first |
| 5 | `app.hold_credit` (pool) | available − 1, held + 1 | `reservation` q = −1, Δheld = +1 | balance first |
| 6 | `app.consume_reservation_locked` (pool) | held − 1 | `pif_generation` q = 0, Δheld = −1 | balance first |
| 7 | `app.release_reservation_locked` (pool) | available + 1, held − 1 | `release` q = +1, Δheld = −1 | balance first |
| 8 | `app.dispute_hold` (pack) | available − h, restricted + h | `dispute_hold` q = −h | balance first |
| 9 | `app.dispute_release` (pack release) | restricted − n, available + n | `dispute_release` q = n | balance first |
| 10 | `app.dispute_release` (pack, lost) | available − n | `refund` q = −n | **row first** |

So, per row:
- Δavailable = q;
- Δheld = `held_after − held_before`;
- Δrestricted = −q for dispute types, and 0 otherwise.

These are exactly the lot changes of §4.2. No other 3000 statement writes a purchased column. In particular, `app.refresh_allowance_cache` writes only subscription columns, and `app.create_credit_balance` inserts zeros.

**P3 (capture).** Each row's `available_before` and `held_before` equal the balance at the point just before the pair's effect:

| Paths | Source of the before values | Read when |
|---|---|---|
| rows 1 and 4 | `b := app.lock_balance(org)` | read under the lock |
| row 2 | `b` from `lock_balance` | before any change |
| row 3 | `b` re-selected after row 2's update, or the original `b` when there was no release | after any release |
| rows 5–7 | `b` selected just before the update | – |
| row 8 | `b` selected after `payments … for update` | – |
| row 9 | `b` before the update | – |
| row 10 | `b.purchased_available + n` (the balance after row 9) | before row 10's own update |

`held_before` always comes from the same `b`. Each `b` is read while the transaction already holds the balance row lock, so it reflects every committed transaction and every earlier statement of its own.

**P4 (exclusive access).**
- Every function in P2 runs while its transaction holds the organisation's balance row lock:
  - `app.lock_balance`, taken by every entry point;
  - `for update skip locked` in `sweep_expired_reservations` and `lock_job_ordered`, which continue only when the lock was obtained.
- The pool lot is written only by T-L2 on those rows (S3).
- So no other transaction can change the balance columns, the lot or the purchased ledger of that organisation until this one ends.
- Under READ COMMITTED, a row lock acquired after waiting returns the latest committed row version. The waiting transaction therefore starts from the state its predecessor committed.

**P5 (induction within a transaction).** Rows are processed in insertion order. Before purchased row k of a transaction:
- the lot equals I's committed state plus the effects of rows 1 … k−1 (T-L2 applied each once);
- by P2 and P3, `available_before` and `held_before` of row k equal that same state on the balance side.

Hence:
- D2 and D3 hold;
- D5 and D6 hold algebraically;
- D1 holds because pool lots are never expired;
- D7 holds because the only restricted-changing statements (rows 2, 8, 9) execute immediately before their own ledger row, and rows 3 and 10 do not change restricted on either side.

**P6 (atomic outcome).** A transaction that fails, for any reason, rolls back both sides together. I holds at every commit.

**P7 (organisations are independent).** Different organisations share no balance row, lot or purchased ledger rows. The multi-organisation batch functions handle each organisation under that organisation's own balance lock.

**P8 (migration and rollback windows).**
- By L1, every transaction either precedes the migration (included in the backfill that Q3 verifies) or makes all its writes after the commit, when I already holds.
- If the migration fails, no trigger exists.
- After the rollback script commits, no trigger exists.
- A call blocked by either resumes under one of these cases.

**P9 (replays and early errors).**
- An idempotent replay inserts no ledger row, so nothing is checked.
- A business error raised before the row is inserted (for example `INSUFFICIENT_CREDITS`) checks nothing.
- A deadlock or error after the row is inserted rolls back both sides together.

**Conclusion.** For a legitimate operation, D1–D7 cannot fail, whether it runs alone, concurrently with others on the same or other organisations, or across the migration or rollback commit. They can fail only if I was broken by something outside P2's statements, which is an **unexplained** discrepancy:
- a write to `credit_balances` or `credit_grants` that bypasses the credit functions (privileged manual SQL, which is prohibited);
- a defect in a credit function;
- a defect in T-L2 (D5, D6).

| Assumption | Basis | Re-verified by |
|---|---|---|
| A1: P2's list is complete | Every `update public.credit_balances` touching a purchased column in the 3000 catalogue was enumerated | The negative tests of §8.6; S4 for later stages |
| A2: P5's order fact for restricted | Rows 2, 8 and 9: balance update immediately followed by its ledger row | §8.6 negative tests N-LD5–N-LD8; S4 |
| A3: single writer of lots | S3 | The §7 static check |

### 5.2 Verification of the four-trigger design (owner's checklist)

| # | Requirement | Confirmation | Evidence | Test |
|---|---|---|---|---|
| 1 | Allowance triggers maintain subscription lots | T-A copies every lot-relevant allowance column after **every** insert and update, which is the step-5 formula. Every 3000 change to allowance credit state is an `INSERT` (`allocate_current_allowance`) or an `UPDATE` (`expire_allowances`, `hold_credit`, `consume_reservation_locked`, `release_reservation_locked`, `dispute_hold`, `dispute_release`, `void_allowance_for_refund`) of `subscription_allowances`. Status-only changes are included | §3.2 rows 4, 5, 7–11, 24 | K5 (Q2) in every cell; property test |
| 2 | Ledger triggers assign grants correctly | T-L1 uses the same formula as `app.ledger_grant_id` (allowance lot for subscription rows, pool lot for purchased rows), and validates a supplied id against organisation and allowance | §4.2 | K3 in every cell |
| 3 | The pool lot is updated exactly once per purchased change | One AFTER ROW firing per inserted row. Ledger rows are never updated or deleted (`app.reject_mutation`), and credit code uses no `ON CONFLICT` or `COPY` on the ledger. No function writes `credit_grants` (S3). The backfill runs before the triggers exist, so historical rows are never applied again. Replays insert no row | §4.4, §7 | K2, K5; exact-once test §8.6 N-LD9 |
| 4 | Reservation triggers assign the correct lot | T-R uses the step-7 formula. The 3000 code never changes a reservation's `source`, `allowance_id` or `organisation_id` after insert (only `status` and `settled_at`), so the assignment stays valid | §4.2; 3000 bodies of consume and release | K4 |
| 5 | Every relevant credit-writing operation passes through the triggers | All lot-relevant state is in `subscription_allowances` (subscription lots), purchased ledger rows (pool lot) and `credit_reservations` (assignment). Purchased balance changes always have a ledger row (P2) | §3, §6, §5.1 P2 | §8.4 item 2: all 44 inventory functions are exercised |
| 6 | M4–M6 business rules unchanged | No function body is replaced (L2). The triggers write only `credit_grants` and the new `grant_id` columns. Selection, expiry, refund, dispute and reservation rules are the 3000 code | §4.1, §5 L2 | K1, K2, K5 against the unmigrated twin; R2; R6 with no expected value changed |
| 7 | Signatures, return values and error codes compatible | Unchanged by construction. **New postcondition Q10** (§7) proves it inside the migration. New errors (`LOT_*`) arise only on inconsistent data or a defect, and the application maps them to the existing `UNEXPECTED` | §4.5.4 | Q10; K1 |

---

## 6. Function-by-function migration coverage

`3100 body` = whether Revision 3 replaces the function: **no** for every row. `Lot maintained by` = the triggers its writes fire.

| Entry point | Old frames possible at resume | Lot-relevant writes after resume | Lot maintained by |
|---|---|---|---|
| `grant_purchased_credits` | entry | B U (inline), ledger via `write_ledger` | T-L1, T-L2 |
| `refund_purchase` | entry | B U (inline), ledger (release, refund) | T-L1, T-L2 |
| `admin_adjust_credits` | entry | B U (inline), ledger | T-L1, T-L2 |
| `void_allowance_for_refund` | entry | A U (inline: `expired`, status), ledger if unused > 0 | T-A, T-L1 |
| `record_charge_refund` | entry | via `refund_purchase` or `void_allowance_for_refund` (resolved at call) | as those |
| `record_dispute` | entry | via `dispute_hold`/`dispute_release` | T-A or T-L2, T-L1 |
| `record_invoice_paid` | entry | via `ensure_allowance_locked` → allocate, expire | T-A, T-L1 |
| `sync_subscription`, `ensure_current_allowance`, `get_credit_summary`, `preview_generation` | entry (+ impl) | via `ensure_allowance_locked` | T-A, T-L1 |
| `request_generation`, `requeue_job` | entry, impl | via `ensure_allowance_locked`, `hold_credit` | T-A, T-R, T-L1, T-L2 |
| `commit_generation` | entry | via `consume_reservation_locked` | T-A or T-L2, T-L1 |
| `release_reservation` | entry | via `release_reservation_locked` | T-A or T-L2, T-L1 |
| `fail_job`, `reap_expired_leases`, `cancel_job`, `claim_jobs` | entry, `lock_job_ordered`, `fail_job_internal`, `on_job_dead` | via `release_reservation_locked` | as release |
| `sweep_expired_reservations` | entry | via `release_reservation_locked` (incl. post-period `subscription_expiry`) | T-A or T-L2, T-L1 |
| `record_pack_payment_pending`, `record_pack_payment_failed`, `record_payment_failed`, `link_payment_charge` | entry | `payments` only | none needed |
| organisation insert (`create_credit_balance`) | trigger | zero B row | none needed |

No path exists by which a 3000 frame writes lot-relevant state without passing through one of the three trigger tables. The only lot-relevant state outside them is `credit_balances`, which the lots do not mirror directly. The pool lot follows the purchased ledger rows, which every 3000 purchased-balance change writes in the same function (verified for all seven purchased writers).

---

## 7. Revised migration sequence (replaces base §5.2 steps 9–12)

| # | Step | Change from Revision 2.3 |
|---|---|---|
| 0–8 | As base §5.2 | Unchanged |
| 9 | Create `app.lot_remaining`, `app.pool_lot`, `app.allowance_lot` and the four trigger functions; create triggers T-A, T-L1, T-L2, T-R. **No `create or replace` of any credit-writing function** | Replaces "rewritten functions" |
| 10 | `app.ledger_grant_id`; `reconcile_balances` v2; `reconcile_lots`; `record_reconciliation` (read-only reconciliation; replaced, as in Revision 2.3) | Unchanged in content |
| 11 | Postconditions Q1–Q8 and Q6b, as base §8.3, **plus** Q9: a catalogue check that the lot triggers on the three tables are exactly T-A, T-L1, T-L2 and T-R, enabled, with the timing and events of §4.2. No probe operation is run inside the migration | Adds Q9 |
| 11b | **Q10:** `md5(pg_get_functiondef(oid))` of every function in the §3.2 inventory, captured in snapshot S (step 3), equals the value at step 11. Any difference raises | New (Revision 3.1) |
| 12 | Privileges: as base, plus revoke on the trigger functions | Extended |

The triggers are created after the backfill (steps 5–7), so the backfill is not double-counted. They are created before the postconditions, so a defect in their DDL aborts the whole file.

**Static check (to be added at implementation):** the 3100 file contains no `create or replace function` of any function in the §3.2 inventory, and no `insert into`/`update` of `credit_grants` outside steps 5–7 and the trigger function bodies.

---

## 8. Proposed regression test matrix

### 8.1 Phases

Each phase is reproduced deterministically with the dry-run sleep injection already used by `r5-inflight.test.ts` (harness only; the production file stays free of `M7_INJECTED`).

| Code | Phase | How |
|---|---|---|
| **B** | Entirely before | Call commits; then M is applied |
| **H** | Started before M's locks, holding a conflicting lock | `begin; <call>` (not committed) → start M → observe M waiting (`pg_locks`) → `commit` → M proceeds |
| **W** | Issued while M holds its locks; blocked; resumed after commit | M copy sleeps after step 1 → call → observe `granted = false` → M commits → call completes |
| **A** | Entirely after | M committed → call |
| **WF** | Blocked; M then fails | As W, with an R3 injection after step 9 → M rolls back → call completes on 3000 → plain M applied later |
| **RB** | Blocked by the rollback script | As W against the rollback file |
| **RR** | Rollback and retry | B/A traffic → M → traffic → rollback → traffic → M again |

A frame that starts before M's lock request and a frame that starts while M holds the lock execute the same 3000 body (L2). W therefore covers both. H covers a call that already holds its lock.

### 8.2 Operations (rows)

| Op | Operation | Variants |
|---|---|---|
| O1 | `grant_purchased_credits` | first ever purchase (creates pool lot); existing pool |
| O2 | `refund_purchase` | partial; full; with dispute open (release + refund); shortfall |
| O3 | `record_charge_refund` | pack; invoice with unused > 0; invoice with unused = 0 (status-only void) |
| O4 | `void_allowance_for_refund` | direct; annual invoice covering several allowances |
| O5 | `record_dispute` | pack open, won, lost; invoice open, won, lost |
| O6 | `admin_adjust_credits` | +n; −n; −n refused (`INSUFFICIENT_CREDITS`) |
| O7 | `record_invoice_paid` | monthly; annual (allocation) |
| O8 | `sync_subscription`, `ensure_current_allowance`, `get_credit_summary`, `preview_generation` | allocation; expiry at period end (test clock) |
| O9 | `request_generation`, `requeue_job` | subscription; purchased; insufficient credits (null hold) |
| O10 | `commit_generation` | subscription; purchased |
| O11 | `release_reservation`, `fail_job` (dead), `cancel_job`, `reap_expired_leases`, `claim_jobs` reaper | subscription; purchased |
| O12 | `sweep_expired_reservations` | within period; after period end (`subscription_expiry`) |
| O13 | `record_pack_payment_pending`, `record_pack_payment_failed`, `record_payment_failed`, `link_payment_charge` | controls: no lot effect |
| O14 | organisation creation | zero balance; first purchase afterwards |

### 8.3 Cells and checks

**Full cross product:**

- O1–O14 (every variant) × B, H, W, A.
- O1–O12 × WF and RB (one variant each: subscription and purchased where applicable).

**Further cells:**

- **Idempotent retries (I):** the same key and arguments, with the first call in phase X and the retry in phase Y, for (B→A), (H→A), (W→A), (W→W same block), (B→RB). Run for O1, O2, O3, O5, O6, O7, O9, O10, O11.
- **Same-organisation concurrency (C):**
  - 8 sessions on one organisation, blocked together in W with mixed O1, O2, O5, O6, O9, O10 and O11;
  - repeated with 2 organisations × 8 sessions;
  - repeated in H, with 4 sessions holding and 4 blocked.
- **Rollback and retry (RR):** the sequence of §8.1, with O1–O12 traffic in each gap.
- **Property test:** 1,000 seeds. Each draws a random sequence of 20–60 operations over 3 organisations, a random point at which M starts, and a random subset of operations issued while M holds its locks. 100 seeds also run RR.
- **Scale:** R5 at 200, 5,000 and 25,000 organisations (§9).

**Twin.** Every cell runs the same operation sequence on an **unmigrated twin** database (3000 only) with the same fixtures and test clock.

**Checks for every cell:**

| # | Check |
|---|---|
| K1 | Each call succeeds or fails exactly as on the twin (same SQLSTATE and error code). Return values are equal, except generated ids, which are compared by role |
| K2 | The ledger row set equals the twin's, compared on every column except `id`, `created_at` and `grant_id`, by idempotency key. **No row is missing (lost) and none is extra (duplicated)** |
| K3 | Every new ledger row: `grant_id` is not null and equals `app.ledger_grant_id(row)`; the lot's organisation equals the row's; for subscription rows the lot's `allowance_id` equals the row's. **No misattribution** |
| K4 | Every reservation: `grant_id` equals `H(reservation)`; status equals the twin's |
| K5 | `credit_balances` and `subscription_allowances` equal the twin's (all columns except timestamps). `reconcile_balances` v2 and `reconcile_lots` return 0 rows; Q1–Q8 and Q6b re-run return 0 rows; one `billing_ledger_check` returns 0 rows |
| K6 | M committed (or, in WF, rolled back with the R3 byte-identity evidence); M's lock wait and duration are recorded |
| K7 | `pg_stat_database.deadlocks` delta = 0; no session `idle in transaction` at the end; no lock held by an ended migration backend |
| K8 | Global totals equal the twin's |

**Coverage of the owner's list:**

| Owner's item | Cells |
|---|---|
| Started before the locks | H |
| Blocked while the locks are held | W, WF, RB |
| Resumed after commit | W (checks after resume) |
| Entirely before and entirely after | B, A |
| Multiple concurrent operations on one organisation | C |
| Subscription and purchased credits | variants of O3–O12 |
| Refund and dispute paths | O2–O5 |
| Reservation and generation paths | O9–O12 |
| Idempotent retries | I |
| Rollback and retry | RB, RR |

The existing `tests/migration/r5-inflight.test.ts` (W for O1, O2 and O9) is kept **unchanged**. Under Revision 3 it is expected to pass; under Revision 2.3 it fails by design.

### 8.4 Mandatory proof and test requirements (Revision 3.1)

Each requirement is mandatory for 7.1 acceptance. "Every cell" means every cell of §8.3 and every test of §8.5–8.9.

| # | Requirement | Where it is met |
|---|---|---|
| 1 | An in-flight call blocked by the migration's locks and resumed after commit | W cells for every operation O1–O14; `r5-inflight.test.ts` passes **unchanged** |
| 2 | Every affected legacy function tested | R5a runs with `track_functions = 'all'`. It fails if any of the 44 functions of §3.2 has `pg_stat_user_functions.calls = 0` across the matrix |
| 3 | Transaction rollback when any trigger fails | §8.5 (each of the four triggers) and §8.6 positive tests (`LOT_DRIFT` itself) |
| 4 | Idempotent retries | I cells; every retry returns the duplicate result, adds no ledger row and changes no lot |
| 5 | Refund and dispute compatibility | O2–O5 in every phase, compared with the twin; §8.6 N-LD3–N-LD8 |
| 6 | Several concurrent sessions on one organisation | C cells (8 sessions; and 4 holding plus 4 blocked) |
| 7 | Several organisations operating concurrently | §8.8 and R5b |
| 8 | Deadlock testing | K7 in every cell; §8.9 |
| 9 | Migration rollback and re-application | RB and RR cells; R4 |
| 10 | `LOT_DRIFT` positive and negative tests | §8.6 |
| 11 | Trigger performance measurements | §8.7 |
| 12 | Reconciliation after every concurrency scenario | K5 in every cell. For tests that end in a failure, reconciliation also runs after the failure: drift still reported where it was induced, none elsewhere |

### 8.5 Trigger-failure rollback tests

These run in a test database only, with a dry-run copy of 3100. Each copy's trigger function raises `M7_INJECTED_TRIGGER_FAILURE_<T>` when `NEW.organisation_id` is a designated fixture organisation. The production file stays free of `M7_INJECTED`, and the existing static check enforces that.

| Trigger | Operations that fire it in the test |
|---|---|
| T-A | `record_invoice_paid` (allocation); `request_generation` on subscription credit; `record_charge_refund` on an invoice with nothing unused (status-only void) |
| T-L1, T-L2 | `grant_purchased_credits`; `refund_purchase` during an open dispute (two rows: failure on the second) |
| T-R | `request_generation` on purchased credit |

For each:

1. The call fails with the injected error.
2. SHA-256 fingerprints (as R3) of the following are byte-identical before and after, for **all** organisations:
   - `credit_balances`, `subscription_allowances`, `credit_reservations`, `payments`;
   - `credit_transactions`, `audit_logs`, `credit_grants`;
   - `generation_jobs`, `jobs`.
3. No lock remains, and no session is `idle in transaction`.
4. The same operation on another organisation succeeds.
5. After the real trigger function is restored in that test database, a retry with the same idempotency key succeeds exactly once (K1–K5).

One further case runs `sweep_expired_reservations` with the failure on one organisation's item. It shows that the whole batch rolls back for every organisation, which is the D-R3-3 option A behaviour.

### 8.6 LOT_DRIFT tests

**Negative (must never fire).** Every cell of §8.3, the property test and R5b assert zero `PL001` errors. In addition, each of the following runs alone, in W, and with 8 concurrent sessions on one organisation:

| # | Scenario |
|---|---|
| N-LD1 | First purchase of an organisation that had none (T-L1 creates the lot); organisation created after the migration, then its first purchase |
| N-LD2 | Purchased hold → consume; hold → release; hold → dead-job release; hold → expiry sweep; hold → lease-reaper release |
| N-LD3 | Pack refund: partial, full, zero removal (all shortfall), shortfall |
| N-LD4 | Pack refund while a dispute is open (two rows in one transaction) |
| N-LD5 | Dispute opened on a pack (balance before row; D7) |
| N-LD6 | Dispute opened with nothing available (no row) |
| N-LD7 | Dispute won |
| N-LD8 | Dispute lost: the ledger row comes before the balance update (row 10 of §5.1) |
| N-LD9 | **Exactly once:** for a sequence of all purchased row types, the number of `credit_grants` updates on the pool lot (the `n_tup_upd` delta on a database used only by that test) equals the number of purchased ledger rows |
| N-LD10 | Admin adjustment +n, −n, and −n refused (`INSUFFICIENT_CREDITS`, no row) |
| N-LD11 | Mixed subscription and purchased rows in one transaction (a subscription hold falling back to the pool when the allowance is used up) |

**Positive (must fire).** These run in a test database only. The state is corrupted with direct privileged SQL, which the credit functions can never produce, and then a credit call is made:

| # | Corruption | Next call | Expected check |
|---|---|---|---|
| P-LD1 | `purchased_available + 1` on the balance | `grant_purchased_credits` | D2 |
| P-LD2 | lot `held + 1` | purchased `request_generation` | D3 |
| P-LD3 | `purchased_restricted + 1` on the balance | `grant_purchased_credits` | D7 |
| P-LD4 | lot `expired = 1` | `admin_adjust_credits` | D1 |
| P-LD5 | (mutation test) a test-only T-L2 copy that maps `refund` to nothing | `refund_purchase` | D5 |
| P-LD6 | a direct purchased ledger insert with type `subscription_expiry` | – | `LOT_UNMAPPED_TYPE` |
| P-LD7 | as P-LD1, for an organisation with an expired purchased reservation | `sweep_expired_reservations` and a `claim_jobs` reaping its dead job | D2; whole batch rolled back (D-R3-3, option A) |

For each positive test:

1. Exact `SQLSTATE` `PL001` (P-LD6: `P0001`), exact message, and a DETAIL naming the expected check.
2. The whole transaction is rolled back (fingerprints as §8.5).
3. No ledger, audit or balance row was written by the failed call.
4. The drift is still present and is reported by `reconcile_balances` v2 and `reconcile_lots`; nothing was repaired.
5. Subscription-source operations of the same organisation still succeed.
6. Other organisations' single-organisation operations still succeed.
7. A unit test shows `toCreditError` maps the exact message to `UNEXPECTED`.

### 8.7 Trigger performance measurements

- **Per operation type:** grant, refund, admin adjustment, subscription hold, purchased hold, commit, release, allocation, expiry, dispute hold and release. Each runs 2,000 times on the unmigrated twin and on Revision 3.
- **Reported for each:**
  - p50, p95 and p99 latency;
  - rows written per call;
  - `pg_stat_user_functions` self time of the four trigger functions;
  - lock wait on the balance row.
- **Under load:** the Stage 4 B12 soak and R5b, on both. Throughput, latency and lock waits are compared.
- **D-R3-4: approved thresholds.** For every credit operation type measured, at p95:
  - the relative slowdown is at most **25 %**, **and**
  - the absolute additional latency is at most **5 ms**.

  **Both** conditions must pass. If either fails for any operation type, or an existing B12 threshold is missed, Stage 7.1 **does not pass performance acceptance**. The result is reported, and the owner decides.
- **Conditions that make a measurement valid:**
  - **Equivalent workloads:** the same fixture data (same generator and seed), operation mix, call count, test clock and idempotency-key scheme before and after the migration.
  - **Equivalent environments:** the same machine, PostgreSQL image and configuration, and Supabase CLI version. Warm-up runs are discarded. The pre- and post-migration runs alternate in at least 3 rounds, so that drift in the machine affects both equally. No other workload runs.
  - **Representative concurrent traffic:** besides the single-session runs, each operation type is also measured under the R5b load (20 sessions with the mixed operations) and under the §8.8 multi-organisation load.
- **Reported for every operation type, single-session and under load:**
  - absolute p50, p95 and p99 before and after;
  - the absolute difference and the percentage change of each;
  - the pass/fail verdict for both thresholds at p95.

### 8.8 Several organisations concurrently

- 20 organisations × 4 sessions, with mixed O1–O12, in phases W and A.
- During W, the multi-organisation functions (`sweep_expired_reservations`, `claim_jobs` with expired leases from several organisations, `reap_expired_leases`) also run.
- K1–K8 apply per organisation and globally.

### 8.9 Deadlock tests

- `tests/integration/jobs/lock-order.test.ts`, extended with the triggers present: 200 iterations of concurrent refund, dispute, generation, admin adjustment, sweep and reaper on one organisation.
- 50 repetitions of the migration under load (W, 20 sessions) and 20 repetitions of the rollback under load (RB).
- Required: the `pg_stat_database.deadlocks` delta is 0, and no call ends with SQLSTATE `40P01`.

---

## 9. Revised R5 acceptance criteria (replace base §10.4 R5)

### 9.1 R5a: in-flight matrix (new, gating)

Every cell of §8.3 passes K1–K8. The existing `r5-inflight.test.ts` passes without modification. A single failing cell stops 7.1, under the owner's stop rule.

### 9.2 R5b: scale and locks (base criteria kept, two amended)

The base R5 procedure and evidence apply in full:

- 5,000 organisations, plus an informational run at 25,000;
- 20 load sessions;
- lock observer;
- `pg_stat_statements` per step;
- probes (i) `55P03` and (ii) `57014`;
- counts against the generator;
- before and after reconciliation;
- 30 s per-statement threshold.

**Amended criteria:**

1. **After the apply, with the load still running and again after it stops:** `reconcile_balances` v2, `reconcile_lots` and Q1–Q8 return 0 rows.
2. **Load accounting:**
   - the number of ledger rows written by load sessions equals the number of successful load calls that write one, checked by idempotency key;
   - every load-written ledger row passes K3;
   - every blocked load call completes with success or a legitimate business error (for example `INSUFFICIENT_CREDITS`), with the same distribution of error codes as the same load on the twin;
   - 0 deadlocks.

Load also includes `record_dispute` and `void_allowance_for_refund` (via `record_charge_refund`), so that every lot-relevant inline path of §3.3 item 6 is exercised at scale.

### 9.3 Re-runs required and evidence files

Revision 3 changes the migration file, so evidence gathered under Revision 2.3 does not prove Revision 3. After implementation is authorised, the following are re-run:

- **R1, R1b, R1c, R1d, R1e:** unchanged fixtures and expectations.
- **R2:** unchanged.
- **R3:** F4 is redefined as "after the triggers are created (step 9), before step 10".
- **R3-0:** only if the CLI changes.
- **R4:** as §10.
- **R5a, R5b, R6.**

Evidence is written to new files with the suffix `-rev3` (for example `milestone-7-stage-1-r1d-r1e-rev3.json`). The existing evidence files and the finding report stay byte-for-byte as committed in `9dfe336`.

### 9.4 Additional acceptance criteria (Revision 3.1)

All criteria are mandatory. A single failure stops 7.1 under the owner's stop rule. (Revision 3.3 renumbered this list in sequence; no criterion was removed, weakened or merged.)

1. Every requirement of §8.4 is met, with its evidence written to `-rev3` files.
2. `tests/migration/r5-inflight.test.ts` passes without modification.
3. Inventory coverage: all 44 functions of §3.2 are exercised (§8.4 item 2).
4. `LOT_DRIFT`:
   - zero occurrences in every negative scenario, the property test and R5b;
   - every positive test raises the exact error, rolls back fully and leaves the drift reported, not repaired.
5. Trigger-failure tests: fingerprints byte-identical; retry succeeds exactly once.
6. Q10: no inventory function definition changed by 3100.
7. **Performance (D-R3-4, approved)**, measured under the §8.7 conditions. For **every** credit operation type measured, in **both** the single-session and the concurrent-load measurement:
   - p95 relative slowdown ≤ 25 %;
   - p95 additional latency ≤ 5 ms;
   - **both** conditions must pass;
   - absolute p50, p95 and p99 before and after are reported, with the absolute difference and the percentage change;
   - a failed measurement is reported as failed and is **not** selectively re-run until it passes.

   If either threshold fails for any operation type or load condition, 7.1 does not pass performance acceptance.
8. `LOT_DRIFT` incident readiness: the §11.1 procedure is part of the 7.1 operations documentation (`docs/operations/`). Its comparisons C-a to C-h and the order findings of §11.1.4a are exercised read-only against the §8.6 positive-test databases.
9. Deadlocks: 0 (§8.9).
10. **R5b at the full 5,000 organisations is mandatory.** 25,000 remains informational.
11. **R6 (full regression) is mandatory:** the baseline counts (db 444, unit 371, e2e 28, plus new tests), with no expected value edited.
12. CI is green **including** the ClamAV security workflow. CI that is blocked or did not run is reported as blocked, not passed.

---

## 10. Rollback design (replaces base §7 steps and functions)

**Rollback script** (one transaction, applied as a forward migration, base §5.1 rules and static checks):

1. Leading `DO` block: timeouts as §5.2 step 0; `lock table public.credit_balances, payments, subscription_allowances, credit_reservations, credit_transactions, credit_grants in exclusive mode`. This is the same order as M, with `credit_grants` last.
2. **Precondition:** `reconcile_balances` v2 and `reconcile_lots` return 0 rows; otherwise raise (stop rule).
3. Drop triggers T-A, T-L1, T-L2 and T-R.
4. Restore `public.reconcile_balances` and `public.record_reconciliation` with their 3000 definitions, verbatim from migration 1800.
5. Drop the trigger functions, `public.reconcile_lots`, `app.ledger_grant_id`, `app.pool_lot`, `app.allowance_lot` and `app.lot_remaining`.
6. Drop the `grant_id` FKs, indexes and columns on `credit_reservations` and `credit_transactions`.
7. Drop `credit_grants`, its guard and ownership functions, and the enum.
8. `reconcile_balances()` (the 3000 version) returns 0 rows.

**What the rollback no longer needs.** The Revision 2.3 script restores 13 credit-writing functions. Revision 3 never replaces them, so the rollback restores only the two read-only reconciliation functions. That removes the old and new body mix from the rollback window too.

**In-flight calls during rollback.** L1–L3 apply symmetrically:

- A call blocked by the rollback's locks resumes after its commit.
- It executes 3000 bodies, which are unchanged throughout.
- Its statements see no triggers and no `grant_id` columns, and no 3000 body references them.
- The legacy columns are exact, because L5 held up to the rollback.

**Rollback limitations:**

- A **read-only** call of `reconcile_balances` v2 or `reconcile_lots` in progress across the rollback can fail when it next touches a dropped object. It writes nothing and is retried (U21).

**Lossless and repeatable:**

- Lots are derived state, so dropping them loses nothing that the ledger and legacy columns do not hold.
- Re-applying 3100 re-derives every lot from the aggregates, including ledger rows written while 3100 was installed (their `grant_id` was dropped with the column; `app.ledger_grant_id` derives the same value).
- R4 and RR verify this.

**Recovery scenarios.** The base §7 table applies unchanged, with one amendment: "Defect in a rewritten function" becomes **"Defect in a lot trigger"**, with the same detection (reconciliation v2 and `reconcile_lots`) and the same action (rollback script; no automatic repair).

---

## 11. Operational safeguards

| # | Safeguard | Status |
|---|---|---|
| S1 | Correctness no longer depends on traffic being stopped. The apply still runs in a low-traffic window, and the owner may additionally pause webhooks and workers (finding Option 1) as defence in depth. This is not required by R5 | Recommendation |
| S2 | Immediately after the apply: `reconcile_balances` v2, `reconcile_lots` and `billing_ledger_check`. Any row → stop, report, owner decides on rollback. No automatic repair | Required |
| S3 | **New invariant:** lot rows are written only by the four triggers (and the 3100 backfill). Enforced by the static check of §7 and, for later migrations, by a static check over all migrations ≥ 3100 | Required at implementation |
| S4 | **Rule for later stages:** a migration that replaces any credit-writing function body while credit traffic can run must either (a) keep behaviour identical between the old and new bodies for in-flight calls, proved by the §8 matrix for its changed functions, or (b) run under S1's pause with owner approval. This applies to 7.2+ (signup lots, rollover), which will need lot-ordered selection in `hold_credit` | Required |
| S5 | Fail-closed `LOT_DRIFT` protection in T-L2 (§4.5) | **Approved (D-R3-1)** |
| S6 | `lock_timeout` 5 s is unchanged. Under heavy load the apply may time out and roll back cleanly (probe (i)). The runbook says to retry in a quieter moment | Existing |
| S7 | Monitor `pg_stat_database.deadlocks` and the daily integrity sweep after go-live | Existing tools |
| S8 | The committed 3100 and rollback files (`05ab8e6`, `f35b5ba`) implement **Revision 2.3** and must not be applied to any shared or hosted database. They will be replaced when implementation of Revision 3 is authorised | Required |
| S9 | **`LOT_DRIFT` incident procedure:** §11.1 (D-R3-3, Option A) | Required at implementation |
| S10 | **Alerting before any hosted use** (§11.1.1): S10a specified; S10b (implementation and configuration, D47 open) not started; S10c (verified delivery) not done | Precondition for hosted use; **not implemented** |
| S11 | **Recovery specification before any hosted use:** D-R3-5 approved (§11.1.6a) | Precondition for hosted use; **open** |

### 11.1 LOT_DRIFT incident procedure (D-R3-3, Option A, approved)

A genuine `LOT_DRIFT` is an **integrity incident**. Under Option A, it may temporarily stop the reservation sweep and the job queue for every organisation (§4.5.9). The procedure below is required before any hosted use. Its steps are ordered, and recovery never starts before §11.1.5 is complete.

**Absolute rules for every step:**
- No automatic repair of balances or lots.
- No artificial ledger entries.
- No bypass of `LOT_DRIFT` to resume processing. Each of the following is forbidden:
  - disabling the trigger;
  - `session_replication_role = replica`;
  - editing a lot or balance so that the check passes;
  - using `admin_adjust_credits` to compensate (it is itself rejected while drift exists).
- Transaction rollback and organisation isolation are preserved throughout.

#### 11.1.1 Identification and surfacing

A detection surfaces in five ways:

| Channel | What it shows | Exists today? |
|---|---|---|
| PostgreSQL server log | `ERROR` with SQLSTATE `PL001`, the exact message and the DETAIL (check, organisation id, lot id, ledger key, type, expected, found) | Yes, for every detection |
| Application error reporting | The calling route logs the database error. The worker's job tick logs a claim or sweep failure | Yes (server logs). No paid alerting: D47 is open |
| `public.job_queue_health` | Expired leases not reaped, a growing queue, repeated claim failures (the Option A effect) | Yes (Stage 4) |
| Reconciliation | `reconcile_balances` v2 and `reconcile_lots` report the drifted organisation independently of the failed call (§4.5.6). The daily integrity sweep and `record_reconciliation` record it | Yes, after 7.1 |
| Customer | The generic `UNEXPECTED` message on purchased-credit actions | – |

**Precondition for any hosted use (S10).** It has three parts, and all three must be complete:

| Part | Content | State |
|---|---|---|
| S10a: requirement (specification) | An alert reaches the owner on (a) any server-log error with SQLSTATE `PL001`, and (b) any non-empty `reconcile_lots` or `reconcile_balances` v2 run | **Specified here.** Nothing more |
| S10b: implementation and configuration | Choose the alerting service, approve its cost (if any), configure the log and reconciliation sources, and route the alert to the owner | **Not started.** Depends on D47, which stays **open** until the owner approves the service and its cost |
| S10c: verified delivery | A test alert for each of (a) and (b), raised in a non-production environment, is received by the owner. The evidence (time sent, time received, channel) is recorded | **Not done.** Only possible after S10b |

Until S10 is complete, detection depends on the manual checks of `docs/operations/jobs.md` and the daily reconciliation output. Alerting is **not** implemented or resolved.

#### 11.1.2 Identifying the affected organisation without exposing another's data

- The DETAIL names exactly one organisation: the one whose lot was checked. It contains ids and counts only, and no names, e-mail addresses, payment details or document content.
- A batch failure (sweep or claim) still names only the organisation whose item failed. The other organisations in the aborted batch appear nowhere in the error.
- All investigation queries are scoped to that organisation:
  - `public.reconcile_balances(p_org)`;
  - `public.reconcile_lots(p_org)`;
  - read-only selects filtered by `organisation_id`.
- No query of another organisation's rows is part of the procedure. The global check (§11.1.3, step 4) is run in aggregated form only: `select organisation_id, count(*) … group by organisation_id` over `reconcile_balances()` v2 and `reconcile_lots()`. It reports only organisation ids and the number of discrepancies per organisation, never another organisation's quantities or rows. If another organisation is affected, it becomes its own incident, investigated under its own scope.
- The error never reaches a browser. Credit RPCs run from server code, and the application maps the message to `UNEXPECTED` (§4.5.4).
- The investigator is the platform owner, or a platform administrator acting for the owner with `aal2` (as Stage 1 requires for admin access). Until the Platform Admin Console exists (N10), only the owner investigates.

**Communication:**
- The affected organisation is told only about its own account: purchased-credit actions are temporarily unavailable, and nothing was charged twice.
- Other organisations, if the job queue stopped, are told only of a temporary processing delay. The affected organisation is never named to them.

#### 11.1.3 Investigation

All steps are read-only. They run in one `begin transaction isolation level repeatable read read only` session, so every query sees the same snapshot.

1. Record the detection: time, DETAIL lines and the calling path.
2. Export the affected organisation's rows to the incident record (§11.1.8):
   - `credit_balances`, `credit_grants`, `credit_transactions`, `credit_reservations`, `subscription_allowances`;
   - `payments`, with amounts and statuses only; no card data is stored there in any case;
   - the related `audit_logs`.

   Each export carries its SHA-256 fingerprint, computed as in R3.
3. Run the comparisons of §11.1.4, and record the order findings of §11.1.4a.
4. Check whether other organisations are affected: global `reconcile_balances` v2 and `reconcile_lots`, aggregated to organisation id and discrepancy count only (§11.1.2).
5. Check whether any job, webhook or sweep is blocked (`job_queue_health`; unfinished Stripe events), to size the effect.

#### 11.1.4 Comparing ledger, balances, reservations and lots

The ledger is the authoritative history, the balance columns are the authoritative current state, and the lots are derived. All comparisons are for the affected organisation:

| # | Comparison | Expected |
|---|---|---|
| C-a | `purchased_available` against the sum of purchased ledger quantities | Equal (existing M4 rule) |
| C-b | `purchased_held` against the count of `held` purchased reservations, and against the sum of Δheld over purchased rows | Equal |
| C-c | `purchased_restricted` against the sum of `credits_restricted` over the organisation's pack payments, and against the negated sum of dispute-type purchased quantities | Equal |
| C-d | Pool lot counters against formula F (§2.2 step 6) over all purchased ledger rows | Equal (`reconcile_lots`) |
| C-e | Pool lot remaining, held and restricted against C-a to C-c | Equal (Q3 rule) |
| C-f | Each subscription lot against its allowance | Exact copy (Q2 rule) |
| C-g | Each reservation's `grant_id` against formula H | Equal |
| C-h | **Chain consistency (order-independent), §11.1.4a.** Each purchased row is treated as a step from state (`available_before`, `held_before`) to state (`available_after`, `held_after`). A consistent history needs an ordering of **all** the rows that starts at (0, 0), ends at the current (`purchased_available`, `purchased_held`), and joins each row's after-state to the next row's before-state | Such an ordering exists. If it does not, the states where steps are unbalanced point to missing or extra rows. This **does not** identify when the divergence entered |

#### 11.1.4a What can and cannot establish the order of ledger rows

**What the ledger cannot tell.** The ledger cannot always say in which order rows were written, because:
- `credit_transactions.created_at` defaults to `now()`, which is the **start time of the writing transaction**. It is not the time the row was inserted and not the commit time.
- A transaction that started earlier can wait for the organisation's balance lock and insert its row **after** a transaction that started later. Its `created_at` is then earlier, although its row came later.
- All rows written by one transaction share the same `created_at`.
- `id` is a random UUID (`gen_random_uuid()`) and carries no order.
- Commit timestamps (`track_commit_timestamp`) are not enabled: `supabase/config.toml` does not set them, and the PostgreSQL default is off. No commit order is recorded.
- Row transaction ids (`xmin`) reflect when a transaction first wrote anything, not commit order, and are not kept reliably over time. They are not used as evidence.

`(created_at, id)` order is therefore **not** treated as execution or commit order. The ledger is not altered and no column is added.

**What can be relied on:**

| Evidence | What it establishes | Limits |
|---|---|---|
| Within one organisation, every purchased ledger writer holds that organisation's balance row lock (§5.1 P4) | Purchased rows of one organisation were written **one transaction at a time**. The true order is some chain in which each row's before-state equals its predecessor's after-state | The values alone do not always select one chain |
| C-h (chain consistency, above) | Whether **any** consistent order exists. If none exists, the unbalanced states locate the discrepancy by value: a missing or extra step from state X to state Y | When several consistent orders exist (for example, the balance returns to the same value several times), the true one cannot be chosen from the ledger |
| Order within one transaction | Fixed by the writing function's code and visible in the idempotency key suffixes. Examples: `refund_purchase` writes `<key>:release` before `<key>`; the lost-dispute path writes `:release:` before `:remove:` | Only for rows of the same call |
| `created_at` as a **partial** order | If row A's `created_at` is earlier than row B's, A's transaction **started** before B's. Only if A had committed before B started would A be first, and the ledger does not show that | It can never prove the order of overlapping transactions. It is used only as a hint |
| Corroborating records, each with the same start-time caveat for database timestamps: payments (`paid_at`), Stripe event ids and Stripe's own event times, `audit_logs`, `generation_jobs` and `jobs` timestamps, and server logs (statement timestamps, if logged) | May narrow the window | Each source has its own clock and semantics, and none records commit order |

**Consequence for the incident procedure.** The incident record states:
- whether a consistent chain exists;
- if not, which states are unbalanced and which rows are candidates;
- whether the order is uniquely determined, or which alternative orders remain.

A cause is never attributed to a specific time or transaction on the basis of `created_at` alone. If the order cannot be established, the record says so.

#### 11.1.5 Establishing the cause before recovery

The cause is classified, and supported by evidence:

| Class | Evidence sought | Typical sign |
|---|---|---|
| K1: out-of-band write (privileged SQL bypassing the credit functions) | C-h finds no consistent order, or there is a C-a to C-e mismatch with no matching ledger row; database role activity and logs; migration history | Balance or lot changed with no paired row |
| K2: credit-function defect | C-h unbalanced states or a C-a to C-c mismatch traceable to rows of one function type (by type and idempotency-key pattern, not by time). Reproduce it in a test database from the exported rows | Pair deltas disagree (§5.1 P2) |
| K3: trigger defect | D5 or D6 in the DETAIL; C-d mismatch while C-a to C-c hold | Lot wrong, ledger and balance consistent |
| K4: inconsistent restore | Backup or restore history (D42) | Several organisations; a point in time |

Recovery is **not** proposed until the class is established and either reproduced or explained in writing. If the cause cannot be established, processing stays stopped for the affected purchased-credit paths, and the owner decides.

#### 11.1.6 Who authorises recovery, and the methods allowed

- **Only the owner** authorises recovery, in writing, in the incident record. The authorisation names the class, the method and the exact script.
- A platform administrator may investigate but never authorises.
- No method is pre-approved.

| Method | Allowed when | What it does | What it never does |
|---|---|---|---|
| M-R1: rollback script (§10) | Only when the **global** `reconcile_balances` v2 and `reconcile_lots` return 0 rows, because §10 step 2 makes that a precondition and the script refuses otherwise. In practice: K3 detected by D5 or D6, where every failing call rolled back and no drift persists | Removes the lots and triggers; the 3000 credit engine continues on the authoritative ledger and balances | Change a balance or a ledger row; run while drift persists; weaken its own precondition |
| M-R2: lot re-derivation from the authoritative ledger | **Deferred.** Not available in 7.1. It requires a separately reviewed, owner-approved recovery specification (§11.1.6a, D-R3-5) | – | – |
| M-R3: no recovery in 7.1 | Every other case: drift persists (D1–D3 or D7), or the ledger and balance disagree (C-a to C-c or C-h fail) | Processing stays stopped for the affected purchased-credit paths, and, under Option A, for the batch functions. Evidence is preserved (§11.1.8). The owner decides | Fabricate a ledger row; alter a balance or lot; bypass `LOT_DRIFT` |

**Consequence (stated plainly).** Under 7.1 as specified, persistent data drift has **no** approved recovery method. Under Option A the shared stop then lasts until the D-R3-5 recovery specification is approved and applied. Safeguard S11 therefore makes that specification a precondition for hosted use, alongside S10.

#### 11.1.6a Why M-R2 is deferred, and what its specification must settle

A complete and safe re-derivation cannot be specified here without new technical design, and an unverified mechanism is not proposed. These questions are open:

| Concern | Why it is not settled by this document |
|---|---|
| `credit_grants_guard` | It refuses any decrease of a pool lot's `granted` and any change of a subscription lot's `granted`. A lot whose `granted` is too high cannot be corrected without either a new, reviewed guard exception (for example, a narrowly scoped and audited recovery path) or a different correction model. Disabling the guard is forbidden |
| Organisation-level locking | A per-organisation recovery must hold `app.lock_balance(org)`, the same lock every credit writer takes first (§5.1 P4), and then lock the lot row. Whether the recovery runs as a function under that lock or as a migration with table locks (which stops every organisation) needs a decision and a lock-order proof |
| Concurrent operations | Under the balance lock, concurrent operations of the same organisation wait and then see the corrected lot. That must be proved like §5.1, including calls already waiting when the recovery starts |
| Transaction boundaries and atomicity | Pre-checks, the correction, post-checks and the audit record must be one transaction. Its interaction with the CLI or an RPC path needs the same treatment as base §5.1 |
| Trigger interaction (T-A, T-L1, T-L2, T-R) | A correction that writes no ledger, allowance or reservation row fires none of them. A subscription lot, however, can only follow its allowance through T-A, and causing T-A to fire would mean writing to an authoritative table. Neither path is designed |
| Pre- and post-recovery reconciliation | Pre: C-a to C-c and C-h must hold for the organisation (ledger and balance consistent), so the correction is a recomputation from authoritative records. Post: Q2 or Q3 for that organisation, then a global aggregated check |
| Audit evidence | One append-only `audit_logs` row citing the incident, with before and after lot values. Its schema and wording need approval |
| Failure behaviour | Any failed check raises and rolls back everything, leaving the incident open (§11.1.7 step 5) |

**Invariant constraints that the recovery specification must keep:**
- `LOT_DRIFT` is never disabled.
- No trigger is bypassed, and replica mode is never used.
- No ledger row is fabricated, and no authoritative balance is altered.
- No other organisation is touched.
- It runs only on the owner's written authorisation per incident.

#### 11.1.7 Resuming normal processing safely

1. The only recovery available in 7.1 is M-R1 (§11.1.6). It commits as one transaction, and its precondition and final check are part of it, so a failure leaves nothing changed. Under M-R3 there is nothing to resume until a method approved under D-R3-5 has been applied.
2. Before anything is resumed: global `reconcile_balances` v2, `reconcile_lots` and `billing_ledger_check` return 0 rows (or, after M-R1, the restored 3000 `reconcile_balances` returns 0 rows).
3. Processing resumes **through the normal paths only**. `LOT_DRIFT` stays enabled throughout:
   - the next `claim_jobs` reaps the blocked lease;
   - the next sweep releases expired reservations;
   - Stripe retries the unfinished webhooks. Events outside Stripe's retry window are recovered through the existing M4 payment reconciliation, never by hand;
   - customers retry their own actions.

   Idempotency keys make every retry safe. Nothing is replayed by hand.
4. `job_queue_health` returns to normal. Reconciliation is repeated 1 hour and 24 hours later.
5. If `LOT_DRIFT` recurs, the incident reopens at §11.1.3. A recurrence is never treated as a reason to disable the check.

#### 11.1.8 Retaining incident and recovery evidence

The incident record is kept in the owner's private operations records, not in the code repository, because it contains organisation ids and billing data. It holds:
- the detection data (§11.1.1);
- the scoped exports and fingerprints (§11.1.3);
- the comparison results and order findings (§11.1.4, §11.1.4a);
- the cause analysis (§11.1.5);
- the owner's written authorisation (§11.1.6);
- the exact recovery script, its output and post-checks;
- the resumption checks (§11.1.7).

**What stays in the database:**
- the ledger rows (append-only);
- the recovery's `audit_logs` row, citing the incident;
- under M-R1, the migration history row of the rollback.

The record is kept at least as long as the billing records it concerns. The exact period follows the retention policy that is still under legal review (CLAUDE.md §14); until it is decided, nothing in the record is deleted.

Server-log retention on a hosted platform is limited, so the DETAIL lines are copied into the record at detection (§11.1.3, step 1).

---

## 12. Remaining risks, uncertainties and owner decisions

| # | Item | Resolution | If it fails |
|---|---|---|---|
| U12 | L3 for triggers: that a statement in a frame that started before the commit fires triggers created by the commit. The mechanism (invalidation at lock acquisition) is the one R5 confirmed for function lookup and columns, but trigger firing in such frames is not yet observed | Matrix W, H and C cells (R5a) | 7.1 stops; Option 1 (maintenance pause) remains |
| U13 | PL/pgSQL row variables of `credit_reservations` and `credit_transactions` type in cached 3000 functions across `ADD COLUMN` | R5a (every O9–O11 cell) | As U12 |
| U14 | Firing order with existing triggers on the three tables (alphabetical within timing). The trigger functions must not depend on another trigger's effect except NOT NULL, which is checked after BEFORE triggers | Implementation lists `pg_trigger` for the three tables; Q9 | Rename triggers to fix the order |
| U15 | Per-row trigger cost on hot paths (one extra `credit_grants` update per ledger or allowance write) | R5b timing; the existing B12 soak | Owner decision; no correctness impact |
| U16 | A ledger type unknown to T-L2 on a purchased row raises `LOT_UNMAPPED_TYPE`. None exists at 3000 | Later stages that add types (7.2 `signup_grant`, `grant_expiry`) extend T-L2 in the same migration (S4) | Fail-closed by design |
| U17 | Deadlock freedom rests on assumption (i) of §5. The allowance → lot lock order inside T-A is safe only under the balance lock | §3.2 inventory; the lock-order test (base §11.3); K7 in every cell | 7.1 stops |
| U18 | Direct SQL writes by `service_role` outside the functions now also move lots. This is consistent with the derivation, but changes the effect of any manual correction. Manual balance edits are already prohibited | Documented | – |
| U19 | `hold_credit` keeps the M4–M6 selection (the current allowance by `period_end`, then the pool). Revision 2.3's lot-ordered selection with an id tie-break is withdrawn from 7.1. With one active current allowance per subscription, the choice is the same. Multiple concurrent subscriptions per organisation are prevented by `live_subscription_conflict` | R2 and R6 (expected values unchanged) | – |
| U20 | T-L1 may create an empty pool lot in a statement that then fails. It rolls back with the statement or subtransaction | By construction; K2 | – |
| U21 | A read-only reconciliation in progress across the rollback may fail | Documented; retry | – |
| U22 | The proof covers PostgREST RPC callers (one RPC = one transaction). A future multi-statement client transaction could straddle the commit between two calls, each consistent on its own. This is still correct per L4, but outside what R5a exercises | Documented; any new direct-SQL client is reviewed | – |
| U23 | D7 relies on the 3000 order fact that each statement changing `purchased_restricted` is immediately followed by its ledger row (§5.1 A2). A later function that separates them would raise a false `LOT_DRIFT` | Fail-closed, not silent. N-LD4–N-LD8; S4 for later stages | 7.1 stops |
| U24 | D2 and D3 trust the before values that the writing function records. A future function that recorded wrong before values would be rejected, a false positive in the safe direction, and it would already break the existing ledger checks | S4; §8.6 | – |
| U25 | Genuine drift in one organisation stops the sweep and the job queue for every organisation (§4.5.9) | **Accepted by the owner (D-R3-3, Option A).** Handled as an integrity incident (§11.1) | – |
| U28 | No automatic alerting exists today and no Platform Admin Console (N10). Detection depends on logs, `job_queue_health` and the daily reconciliation. D47 is **open**. S10a is specified; S10b and S10c are not done | S10 (all three parts) before any hosted use | – |
| U29 | Hosted server-log retention is limited. Evidence depends on copying the DETAIL into the incident record at detection | §11.1.8 | – |
| U30 | Persistent data drift has no approved recovery method in 7.1: M-R2 is deferred, and M-R1 requires clean reconciliation. Under Option A the shared stop would last until a recovery method is approved | D-R3-5; S11 before any hosted use | – |
| U32 | The ledger cannot always establish the order of rows: `created_at` is the transaction start time, and commit order is not recorded (§11.1.4a) | Order findings are reported as determined or not determined; no column is added | – |
| U31 | Performance comparisons on a local machine have measurement noise near the 5 ms bound | Alternating rounds and the reported p99 (§8.7) | A failed threshold is reported, never re-run selectively until it passes |
| U26 | `PL001` is a project-defined SQLSTATE. PostgREST returns it as an error with HTTP status 400, and the application maps by message prefix, so its use is internal (monitoring; D-R3-3 option C) | §8.6 unit test of the mapping | Use `P0001` instead; mapping unchanged |
| U27 | The trigger cannot persist its own detection, because the rollback removes everything. Evidence is the server log and, for data drift, reconciliation (§4.5.6) | Documented | – |
| D-R3-1 | Enable `LOT_DRIFT` in T-L2 | **Approved 2026-12-16.** Specified in §4.5 | – |
| D-R3-2 | Four-trigger architecture; no credit-writing function replaced in 3100 | **Conditionally approved 2026-12-16** (direction only; subject to final technical review and implementation authorisation) | – |
| D-R3-3 | Effect of a genuine drift on the multi-organisation batch functions (§4.5.9) | **Option A approved 2026-12-16.** Integrity incident; shared stop accepted; Option C not implemented; batch function bodies unchanged; procedure §11.1 | – |
| D-R3-5 | Incident recovery specification: lot re-derivation (M-R2), and whether an incident-time rollback variant is needed | **Open.** It needs a separately reviewed, owner-approved specification meeting §11.1.6a. It is a precondition for hosted use (S11) | Owner decision |
| D-R3-4 | Performance thresholds (§8.7) | **Approved 2026-12-16:** at p95, ≤ 25 % relative **and** ≤ 5 ms absolute; both must pass; equivalent workloads, environments and concurrent traffic | – |

Base uncertainties U1–U11 are unchanged. U3 (duration at scale) is re-measured under R5b.

---

## 13. Superseded sections of the base specification

| Base section | Superseded by | Nature |
|---|---|---|
| §2.1, last bullet ("the rewritten `app.hold_credit` set `credit_reservations.grant_id`") | §4.2 T-R | Mechanism only; same rule |
| §2.4 (assignment of new reservations) | §4.2 T-R | Mechanism only; backfill unchanged |
| §5.2 steps 9–12 | §7 | Rewritten |
| §6, row "Concurrent credit operation during the migration" | §5 (L1–L5) and §8 | Corrected: operations wait and complete consistently by the trigger mechanism. The earlier claim "no operation can see half-migrated data" was incomplete: it held for data, not for code (§2.2) |
| §6, row "Rewritten runtime functions" | §4.4 (idempotency) | No runtime function is rewritten |
| §7 (rollback steps 3–7, "why lossless") | §10 | Rewritten |
| §10.4 R3 F4 | §9.3 | Redefined |
| §10.4 R4 ("functions identical to 3000") | §10 | Now holds trivially for credit-writing functions; checked for the two reconciliation functions |
| §10.4 R5 | §9 | Extended (R5a) and amended (R5b) |
| §11.1 (function table) | §4.1, §6 | No credit-writing function changes. Only `reconcile_balances` (v2) and `record_reconciliation` are replaced; `reconcile_lots`, `app.ledger_grant_id`, the three lot helpers and four trigger functions are new |
| §11.3 (lock order) | §4.4 | Restated: balance row → payments → allowance → its lot → reservations → generation job → job. The pool lot is taken under the balance row. Lot order is per organisation, under the balance lock |
| §12.1 ("rewritten primitives, dual-writing") | §4 | Triggers replace dual-writing in functions |
| §12.3 (acceptance criteria) | §9 | Adds R5a and the re-runs. Item 5 reads "restores the 3000 reconciliation functions and leaves every credit-writing function at its 3000 definition" |
| §12.5 | §12 | Adds U12–U32 and D-R3-1 to D-R3-5 |

The rest of the base specification stands, including preconditions, snapshot, postconditions, fixtures, the dispute and refund accounting of base §2.5, M1, M2 and the ADR 0006 amendments.

---

## 14. Not done

- No implementation: migration 3100, the rollback script, application source, database functions or schema, tests, harnesses, CI workflows, Supabase and Vercel configuration are unchanged.
- No migration test was run, and the existing R5 results were not altered.
- The only database activity in preparing this revision was read-only catalogue queries (`pg_proc`, `pg_get_functiondef`) against the existing local test database `m7_base`, to extract the 3000 function bodies for the investigation (§3.1). Nothing was created, applied or written in any database.
- No hosted or production environment was touched.
- Stage 7.2 has not started.
- Revision 3.1 (`LOT_DRIFT` and verification) is documentation only. It used the function bodies already extracted for Revision 3 and read `lib/credits/errors.ts`. No database query, migration, test or deployment was run for it.
- Revision 3.2 (owner decisions D-R3-3 and D-R3-4, incident procedure) is documentation only. No database, test or hosted system was accessed.
- Revision 3.3 (review corrections) is documentation only. No migration, test or hosted system was used. During its preparation one read-only `SHOW track_commit_timestamp` was attempted against the local test database. It returned no output and its result was not used; the fact rests on `supabase/config.toml` and the PostgreSQL default.
- Stripe stays in test mode; AI and final PDF generation stay disabled.
