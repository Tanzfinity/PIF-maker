# Milestone 7, Stage 7.1: specification Revision 3 (R5 concurrency finding)

- **Status:** Specification — Awaiting Owner Approval. **Nothing here is implemented.**
- **Date:** 2026-12-16
- **Branch:** `claude/trusting-newton-z6kose`
- **Base:** `9dfe336` (validation stopped at the R5 finding)
- **Revises:** `docs/reviews/milestone-7-stage-1-legacy-migration-spec.md` (Revision 2.3 with Correction 2.3-A). This document is part of that specification. Where the two differ, this document applies. §13 lists every superseded section.
- **Owner decision:** Option 2 of the R5 finding report. The architecture revision is authorised; implementation is not.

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
- **Unchanged:** the lot model (§2.1–2.3, §2.5), preconditions P1–P6, snapshot S, postconditions Q1–Q8 and Q6b, the refusal fixtures, M1, M2 and ADR 0006 §4.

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
- **Optional fail-closed assertion (owner decision D-R3-1, §12):** after the update, require pool remaining = `NEW.available_after` and pool held = `NEW.held_after`, or raise `LOT_DRIFT`.
  - These hold in every consistent state, because purchased ledger rows carry `purchased_available` and `purchased_held` (verified in all seven 3000 writers).
  - A failure means pre-existing inconsistency, and the owner's rule is to stop on any discrepancy.
  - **Recommendation:** enable it.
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
- T-A locks the lot **after** the allowance row (allowance → lot). This inverts the order "lots before allowances" in base §11.3. The inversion is safe only because of the balance-row serialisation, and §11.3 is restated in §13.
- Each trigger runs inside the statement. A failure anywhere rolls the statement back and, unless caught, the transaction. There is no state in which a ledger row or allowance change exists without its lot change.

**Organisation isolation and RLS.**

- The triggers derive the lot from `NEW.organisation_id` and `NEW.allowance_id`. They never accept a lot from another organisation (validation in T-L1 and T-R; ownership trigger on `credit_grants`).
- `credit_grants` keeps the base §11.2 RLS: `select` for members (viewer and above) of the organisation; no insert, update or delete grants.
- The trigger functions are SECURITY DEFINER with an empty search path. They write `credit_grants` regardless of the caller, which is required, since every caller is already a SECURITY DEFINER credit function.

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
| S5 | Fail-closed `LOT_DRIFT` assertion in T-L2 (D-R3-1) | Owner decision |
| S6 | `lock_timeout` 5 s is unchanged. Under heavy load the apply may time out and roll back cleanly (probe (i)). The runbook says to retry in a quieter moment | Existing |
| S7 | Monitor `pg_stat_database.deadlocks` and the daily integrity sweep after go-live | Existing tools |
| S8 | The committed 3100 and rollback files (`05ab8e6`, `f35b5ba`) implement **Revision 2.3** and must not be applied to any shared or hosted database. They will be replaced when implementation of Revision 3 is authorised | Required |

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
| D-R3-1 | Enable the `LOT_DRIFT` assertion in T-L2 | **Recommend: enable.** It converts a silent divergence into a refused operation, matching the stop rule. It never fires on consistent data | Owner decision |
| D-R3-2 | Approve this revision (triggers as the single lot writer; no function replacement in 3100) | Recommend: approve | – |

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
| §12.5 | §12 | Adds U12–U22, D-R3-1 and D-R3-2 |

The rest of the base specification stands, including preconditions, snapshot, postconditions, fixtures, the dispute and refund accounting of §2.5, M1, M2 and the ADR 0006 amendments.

---

## 14. Not done

- No implementation: migration 3100, the rollback script, application source, database functions or schema, tests, harnesses, CI workflows, Supabase and Vercel configuration are unchanged.
- No migration test was run, and the existing R5 results were not altered.
- The only database activity in preparing this revision was read-only catalogue queries (`pg_proc`, `pg_get_functiondef`) against the existing local test database `m7_base`, to extract the 3000 function bodies for the investigation (§3.1). Nothing was created, applied or written in any database.
- No hosted or production environment was touched.
- Stage 7.2 has not started.
- Stripe stays in test mode; AI and final PDF generation stay disabled.
