# Milestone 7, Stage 7.2: technical specification (subscription rollover and signup credits)

- **Status:** Implemented and **accepted** (2026-12-17; accepted commit `02181d0`, CI run 49952187829). Report: `docs/reviews/milestone-7-stage-2-report.md` §0. Switches stay off; Stage 7.3 is not authorised.
- **Date:** 2026-12-16
- **Starting point:** Stage 7.1 (Revision 3.3) as accepted by the owner, commit `879d8d8` (CI run 49921275529 green).
- **Scope (as written):** documentation only. The implementation followed it; deviations are listed in the report §2.
- **Sources inspected:** the latest definition of every credit function in `supabase/migrations/` (traced file by file to the last `create or replace`), migration 3100 and its rollback, `lib/credits/index.ts`, `components/dashboard/credit-summary.tsx`, `app/(auth)/auth/confirm/`, ADR 0006, the Milestone 7 proposal (§3.3, §4), the Stage 7.0 decision report (§2, §4) and the Stage 7.1 Revision 3 specification.

---

## 1. Approved decisions (owner, 2026-12-16)

| # | Decision | Effect on this specification |
|---|---|---|
| **D59** | **Option A.** Lots are consumed soonest-expiring first. Purchased credits (no expiry) are consumed after every lot that has an expiry | `app.hold_credit` order: `expires_at` ascending, then `granted_at`, then `id`; purchased last (§4.1) |
| **D60** | **Option A.** Existing subscription lots keep their original expiry after cancellation, subscription expiry or downgrade. Expiry is never shortened, extended or reset | `expires_at` is fixed when the allowance is created and is immutable (§3.2). Turning the rollover switch off later does not change existing lots (§6) |
| **D62** | Signup credits expire **12 months after grant**. The expiry is fixed at grant time. Legal review (L-F) is required before public launch | `expires_at = granted_at + interval '12 months'` (§3.3) |
| **D63** | **Three** signup credits, **once per organisation**. The eligible recipient is the **organisation creator**. Granted on the **first eligible use after e-mail verification**. Duplicate confirmations, retries and concurrent requests never create a second grant. CAPTCHA (D12) is required before public launch but does not block development and test-mode validation | Lazy grant inside the existing credit-state step (§4.5), enforced by unique constraints (§3.3) |
| **B1** | **Approved: yes.** Organisations created before signup credits are enabled are eligible, if the original creator can be reliably identified, the creator's e-mail is verified and the organisation has no previous grant. The grant is made on the first eligible use after verification, only while the switch is on. It is never made to a later owner or administrator because they now control the organisation. Where the original creator cannot be reliably identified, there is no automatic grant | Creator backfill rule (§3.3); eligibility (§4.2) |
| **B2** | **Approved: all plans.** Signup credits apply to every organisation regardless of plan (Free and every paid plan). All other D63/D62 rules are unchanged | No plan condition in `app.signup_eligible` (§4.2) |

Rollover itself (one extra billing period; no unlimited accumulation) is the approved model in ADR 0006 §6 and the owner's Stage 7.2 instruction. ADR 0006 as a whole stays **Proposed**: D61, D64–D77 and the storage, tier and catalogue items are not approved by this decision.

---

## 2. Credit accounting model

Three categories. Each keeps its own source, grant amount, available balance, consumption history and expiry. No credit ever moves between categories, and nothing transfers credits between lots.

| | Subscription | Purchased | Signup |
|---|---|---|---|
| **Inventory (written by credit functions)** | `subscription_allowances`, one row per period (exists) | `credit_balances.purchased_*` (exists) | **New** `signup_credit_grants`, at most one row per organisation |
| **Lot (written only by triggers)** | `credit_grants` `source='subscription'`, mirrored by T-A (exists) | `credit_grants` `source='purchased_pool'`, maintained by T-L2 with `LOT_DRIFT` (exists, **unchanged**) | `credit_grants` `source='signup'`, mirrored by new trigger **T-S** (§5.2) |
| **Ledger `source`** | `subscription` | `purchased` | **New** `signup` |
| **Ledger types** | as today | as today | **New** `signup_grant`; **new** `grant_expiry`; plus `reservation`, `release`, `pif_generation` |
| **Expiry** | Period end (switch off) or end of the following period (switch on), fixed at creation | None | 12 months after grant, fixed at grant |
| **Refund / dispute** | D6/D8 per the invoice's own period, as today | D6/D8 on the pool, as today | None: no payment, not refundable, not disputable, no monetary value (terms wording L-F) |
| **Admin adjustment** | Not possible (as today) | As today | Not possible |

**Why signup credits get their own inventory table, not columns in `credit_balances`:**

- The purchased pool's `LOT_DRIFT` trigger (T-L2) fires only for `source='purchased'`, and its checks D1–D7 compare the pool lot with `credit_balances.purchased_*`. Signup rows never enter that trigger, the pool or those columns, so purchased isolation and `LOT_DRIFT` stay exactly as accepted in 7.1. The alternative (signup columns in `credit_balances` handled by T-L2) would change T-L2's type map and drift checks.
- Signup credits expire. The allowance pattern (an inventory row with `consumed / held / expired / status`, mirrored to a lot by a row trigger) already handles expiry, release-after-expiry and reconciliation. The pool pattern assumes `expired = 0` (check D1).
- It keeps D-R3-2: functions write inventory, and triggers are the only writers of `credit_grants`.

**Ledger history.** No existing ledger row, allowance, reservation or lot is rewritten. No opening, balancing or artificial ledger row is created. The only data change to existing rows is the backfill of the new column `subscription_allowances.expires_at = period_end` (§7.1, step 4), which leaves every counter unchanged.

---

## 3. Exact database changes

### 3.1 Enum values (migration `20261216003200`, on its own)

```sql
alter type public.credit_source       add value 'signup';
alter type public.credit_grant_source add value 'signup';
alter type public.ledger_type         add value 'signup_grant';
alter type public.ledger_type         add value 'grant_expiry';
```

A new enum value cannot be used in the transaction that adds it. These values therefore get their own migration, applied and committed before 3300. On their own they change no behaviour. Enum values cannot be dropped, so they stay after a rollback (as for the 1800 values).

### 3.2 Subscription allowances (migration `20261216003300`)

- `subscription_allowances.expires_at timestamptz`:
  - backfilled to `period_end` for every existing row;
  - then `not null`;
  - `check (expires_at >= period_end)`.
- A new guard trigger (BEFORE UPDATE on `subscription_allowances`) rejects any change to `expires_at`, `period_start`, `period_end` or `period_index` with `IMMUTABLE: allowance period cannot change` (`P0001`). It enforces D60: the expiry cannot be reset.
- New partial index `subscription_allowances (organisation_id, expires_at) where status = 'active'` for the hold query.

### 3.3 Signup credits (migration `20261216003300`)

**New table `public.signup_credit_grants`:**

| Column | Rule |
|---|---|
| `id` | uuid PK |
| `organisation_id` | FK `organisations` `on delete restrict`; **`unique`** (once per organisation) |
| `creator_user_id` | uuid, not null, **`unique`** (once per creator). No FK, like ledger actor ids, so a later account deletion does not delete financial history |
| `granted` | int, `check (granted = 3)` (D63; a different amount needs a new decision) |
| `consumed`, `held`, `expired` | int ≥ 0; `check (consumed + held + expired <= granted)` |
| `status` | `public.allowance_status` (`active`, `expired`, `voided`) |
| `granted_at` | timestamptz, `app.now()` at grant |
| `expires_at` | timestamptz, `check (expires_at = granted_at + interval '12 months')` (D62) |
| `created_at`, `updated_at` | as other tables (`app.set_updated_at`) |

- **Guard trigger:** no DELETE; `organisation_id`, `creator_user_id`, `granted`, `granted_at` and `expires_at` immutable.
- **RLS:** enabled. `SELECT` for members of the organisation (same policy shape as `subscription_allowances`). No `INSERT`, `UPDATE` or `DELETE` grant to `anon` or `authenticated`. The Stage 2 permission matrix gets an entry, or CI fails.

**Organisation creator:**

- `organisations.created_by uuid` (nullable, no FK).
- Set by `app.create_organisation_with_owner` (the only creation path; called by `app.handle_new_user`).
- Backfill for existing organisations (B1, approved): `created_by` is set only where the original creator can be reliably identified. That is the `user_id` of the **single** membership row created in the organisation's creating transaction (`created_at` equal to the organisation's, which is how `create_organisation_with_owner` writes both rows), whatever that member's current role.
- It is left `null`, and the organisation gets no automatic grant, when no such row exists (for example, the creator left the organisation) or more than one does.
- The current owner or administrator is never used as a substitute: a later owner's membership row is created after the organisation, so it can never match.
- `created_by` is never changed after it is set: a new BEFORE UPDATE trigger on `organisations` rejects any change to a non-null `created_by` (`IMMUTABLE`, `P0001`).

### 3.4 Credit lots (migration `20261216003300`)

- `credit_grants.signup_grant_id uuid unique references signup_credit_grants (id)`.
- `check ((source = 'signup') = (signup_grant_id is not null))`.
- Existing checks unchanged:
  - `source <> 'subscription' or expires_at is not null`;
  - `(source = 'subscription') = (allowance_id is not null)`.
- New check `source <> 'signup' or expires_at is not null`.

**Amendments to existing 7.1 guards:**

- `app.credit_grants_guard`:
  - `signup_grant_id` joins the immutable identity columns;
  - a signup lot's `granted` cannot change (as for subscription lots).
- `app.credit_grants_ownership`: a signup lot must name a `signup_credit_grants` row of the same organisation and carry no subscription or allowance. A pool lot must carry none of the three link columns.

### 3.5 Feature switches (migration `20261216003300`)

- Rows `('credit_rollover', false, …)` and `('signup_credits', false, …)` in the existing `app.feature_flags` table (§6).
- New audit trigger on `app.feature_flags` (§6).

### 3.6 Grants

- All new and changed functions are `SECURITY DEFINER`, `search_path=''`, revoked from `public`, `anon` and `authenticated` (SEC-L5).
- Public entry points keep their existing grants.

---

## 4. Functions requiring modification

Each row was checked against the function's actual latest definition. Functions not listed are unchanged, and the 3300 migration verifies that with a definition-hash check like 3100's Q10 (§7.1, step 9).

### 4.1 Inventory functions (current definitions in 0600 / 1800)

**`app.hold_credit` (1800)**

- **Existing:** takes the first active allowance with `period_start <= now < period_end` and available > 0, ordered by `period_end`; otherwise purchased; otherwise null.
- **New:**
  - candidates are active allowances with `period_start <= now < expires_at` and available > 0, plus the active signup row with `now < expires_at` and available > 0;
  - pick the soonest by `(expires_at, granted_at, id)`, using `created_at` for allowances, and lock it `FOR UPDATE`;
  - for a signup pick: insert a reservation with `source='signup'`, set `held + 1`, and write a `reservation` ledger row (`source='signup'`, key `reserve:{key}`);
  - otherwise purchased, as today.
- **Why:** rolled-over allowances are past `period_end` (D59, rollover); signup lots must be usable.
- **Impact:** with both switches off, `expires_at = period_end` and no signup rows exist, so the candidate set and order equal today's (§6.2). Existing reservations are not touched.
- **Regression test:** T1, T2, T5, T9.

**`app.release_reservation_locked` (0600)**

- **Existing:** subscription releases expire the credit at once if `status <> 'active' or period_end <= now`; purchased releases go back to the pool.
- **New:**
  - the subscription test uses `expires_at <= now` instead of `period_end`;
  - new signup branch: `held − 1`, a `release` row, then, if the row is not active or `expires_at <= now`, `expired + 1` with a `grant_expiry` row (key `{key}:expire`).
- **Why:** a rolled-over credit released during its rollover period must return to the lot, not expire.
- **Impact:** with rollover off, `expires_at = period_end`, so the outcome is identical. Reservations held at migration time are released by the same rule.
- **Regression test:** T6.

**`app.consume_reservation_locked` (0600)**

- **Existing:** subscription and purchased branches.
- **New:** a signup branch: `held − 1, consumed + 1`, and a `pif_generation` row (`source='signup'`, quantity 0, key `consume:{id}`).
- **Why:** signup reservations must be committed.
- **Impact:** none on existing branches.
- **Regression test:** T6.

**`app.expire_allowances` (0600)**

- **Existing:** expires active allowances with `period_end <= now`.
- **New:** `expires_at <= now`. Ledger rows and keys are unchanged (`subscription_expiry`, `expire:{allowance}`).
- **Why:** without this, rolled-over credits would expire at the end of their own period.
- **Impact:** identical while rollover is off.
- **Regression test:** T1, T3.

**`app.allocate_current_allowance` (0600)**

- **Existing:** creates the period-k allowance (`granted = credits_per_period`).
- **New:** also sets `expires_at`:
  - `(app.period_bounds(anchor, k + 1)).period_end` when `app.feature_enabled('credit_rollover')`;
  - else `period_end`.

  The switch is read once, at creation. Nothing else changes.
- **Why:** this is the single place rollover is decided (D60: fixed at grant).
- **Impact:** none on existing allowances.
- **Regression test:** T1, T4, T10.

**`app.ensure_allowance_locked` (0600)**

- **Existing:** expire allowances, allocate the current one, refresh the cache.
- **New:** adds `app.expire_signup_grants(org)` and `app.grant_signup_credits_locked(org)` (§4.5), both under the caller's balance lock, before the cache refresh.
- **Why:** this is the one step every credit operation, balance read and webhook already runs (`ensure_current_allowance`, `request_generation_impl`, `requeue_job_impl`, `sync_subscription`, `record_invoice_paid`), so the grant is "first eligible use" and correctness does not depend on cron.
- **Impact:** none when `signup_credits` is off and no signup rows exist.
- **Regression test:** T7, T8.

**`app.credit_available` (1800)**

- **Existing:** true when a current allowance has credit, or `purchased_available > 0`.
- **New:** the allowance test uses `expires_at`, and an active, unexpired signup row with available > 0 also counts.
- **Why:** the availability answer must match `hold_credit`.
- **Impact:** identical with switches off.
- **Regression test:** T9.

**`public.ensure_current_allowance` (0600)**

- **Existing:** returns `organisation_id`, `subscribed`, `allowance_available`, `purchased_available`, `purchased_held`.
- **New:** adds `signup_available` and `signup_expires_at`. Existing keys and their meaning are unchanged; `allowance_available` already sums all active allowances (`refresh_allowance_cache`, 1800), which includes rolled-over credits.
- **Why:** summaries and previews (`preview_generation` returns these balances).
- **Impact:** additive JSON keys.
- **Regression test:** T9.

**`public.get_credit_summary` (1800)**

- **Existing:** summary plus `current_allowance_ends` (`max(period_end)` of active allowances).
- **New:**
  - adds `signup_available`, `signup_expires_at` and `subscription_lots` (an array of `{available, expires_at}` for active allowances, soonest first);
  - `current_allowance_ends` keeps its current definition.
- **Why:** the customer must see what expires when (ADR 0006 §6, disclosure L3).
- **Impact:** additive.
- **Regression test:** T9.

**Unchanged, verified against the code:**

- **`app.refresh_allowance_cache` (1800):** already sums every active allowance.
- **`void_allowance_for_refund`, `app.dispute_hold`, `app.dispute_release`:** they select allowances by the refunded or disputed invoice's own period window, so only that period's lot is affected (D6, D8). With rollover on, refunding a period's invoice also voids that period's rolled-over remainder. That is the same lot, consistent with ADR 0006 §6.3 ("that period's lot only; the earlier rolled-over lot is untouched"). `dispute_release`'s expire-on-release test (`status <> 'active'`) stays correct because `expire_allowances` now sets `expired` at the lot's own expiry.
- **Others:** `sync_subscription`, `record_invoice_paid`, `grant_purchased_credits`, `refund_purchase`, `record_dispute`, `record_charge_refund` and `admin_adjust_credits` stay as they are. So do `sweep_expired_reservations`, `on_job_dead`, `reap_expired_leases*`, `request_generation_impl`, `requeue_job_impl`, `commit_generation` and `preview_generation`. These reach the changed functions only through `ensure_allowance_locked`, `hold_credit`, `consume_*` and `release_*`.
- **Cancellation and downgrade (D60):** they need no code. `sync_subscription` never touches existing allowances, and `hold_credit` does not require an entitled subscription for an allowance that is still unexpired. A downgrade affects only the next allowance (`credits_per_period` at creation).

### 4.2 New functions (migration 3300)

| Function | Behaviour |
|---|---|
| `app.signup_eligible(org) returns boolean` | All of:<br>• `app.feature_enabled('signup_credits')`;<br>• `organisations.created_by` is not null;<br>• the creator's `auth.users.email_confirmed_at` is not null;<br>• the creator's profile is not deleted (`deleted_at is null`);<br>• no `signup_credit_grants` row exists for the organisation or for the creator.<br>No plan or subscription condition (B2). The recipient is always `created_by`, never the current owner (B1).<br>Read-only |
| `app.grant_signup_credits_locked(org)` | Caller holds `app.lock_balance(org)`. If eligible:<br>• insert the `signup_credit_grants` row (`on conflict do nothing` on both unique keys);<br>• only if a row was inserted, write one `signup_grant` ledger row (`source='signup'`, +3, key `signup:{org}`) and an audit row `credit.signup_granted`.<br>Otherwise do nothing |
| `app.expire_signup_grants(org)` | Like `expire_allowances`: for the active row with `expires_at <= now`:<br>• `expired += available`;<br>• `status='expired'`;<br>• one `grant_expiry` row (key `expire:signup:{id}`) when available > 0 |
| `app.signup_lot(org)` | Returns the organisation's signup lot id, or raises `LOT_MISSING` (`P0001`) |

### 4.3 Lot trigger functions from 7.1 (§5)

These are modified:

- `app.lot_sync_allowance`;
- `app.lot_stamp_ledger`;
- `app.lot_stamp_reservation`;
- `app.lot_check_supplied`;
- `app.ledger_grant_id`;
- `public.reconcile_lots`;
- `public.reconcile_balances`;
- `app.credit_grants_guard`;
- `app.credit_grants_ownership`.

`app.lot_apply_ledger` (T-L2), `app.lot_drift`, `app.pool_lot` and `app.lot_remaining` are **unchanged**.

### 4.4 Application (TypeScript)

- **`lib/credits/index.ts`:** `CreditSummary` gains `signup_available`, `signup_expires_at` and `subscription_lots` (additive).
- **`components/dashboard/credit-summary.tsx`:**
  - shows "Free signup credits: n (expire on date)" when `signup_available > 0`;
  - shows each subscription lot's expiry when more than one is active.

  No marketing or landing-page change; no price change.
- **Credit-source label:** a generation result may report `credit_source = 'signup'`. Any label mapping handles it.

### 4.5 Signup grant: where verification is checked

- E-mail confirmation is completed by Supabase Auth (`/auth/confirm` → `verifyOtp`). It sets `auth.users.email_confirmed_at`.
- No trigger is added on `auth.users`, and there is no confirmation event handler to make idempotent. The database instead checks the confirmation state at the first credit operation or balance read after it (D63, "first eligible use").
- **Why this is safe against duplicates:**
  - **Concurrent requests for one organisation** serialise on `app.lock_balance`, and the second sees the row.
  - **Two organisations of one creator** are stopped by the creator unique key, even without a shared lock.
  - **Repeated confirmations and retries** find the row and do nothing.
  - **A ledger replay** is rejected by the unique `idempotency_key` `signup:{org}`.
- An organisation's grant is never created merely because it exists: `created_by` must be a user with a confirmed e-mail.

---

## 5. Trigger and LOT_DRIFT changes

### 5.1 Existing 7.1 triggers

| Trigger | Change |
|---|---|
| **T-A** `credit_lot_sync_allowance` | Insert: the lot's `expires_at` = `new.expires_at` (was `new.period_end`). Update path unchanged (the lot's `expires_at` is immutable, and the allowance's is now immutable too) |
| **T-L1** `credit_lot_stamp_ledger` | Adds `source = 'signup'` → `app.signup_lot(org)`. **Without this, signup rows would fall into the `else` branch and be stamped with (and could create) the purchased pool.** Supplied ids are checked by `lot_check_supplied` |
| **T-L2** `credit_lot_apply_ledger` | **No change.** Its `WHEN (new.source = 'purchased')` clause keeps every signup and subscription row out. Checks D1–D7 and `PL001` are exactly as accepted |
| **T-R** `credit_lot_stamp_reservation` | Adds `source = 'signup'` → `app.signup_lot(org)` |
| `app.lot_check_supplied` | Adds the signup case: a supplied lot must be the organisation's signup lot |

### 5.2 New trigger T-S

`credit_lot_sync_signup`, AFTER INSERT OR UPDATE on `signup_credit_grants`, FOR EACH ROW. It mirrors T-A exactly:

- **Insert:** creates the lot (`source='signup'`, `signup_grant_id`, `granted_at`, `expires_at`, the counters, `status`) with `on conflict (signup_grant_id) do nothing`.
- **Update:** copies `consumed`, `held`, `expired` and `status`, and raises `LOT_MISSING` if no lot exists.

### 5.3 LOT_DRIFT

- `LOT_DRIFT` (`PL001`) stays a purchased-pool control, unchanged.
- Signup lots follow the subscription model: inventory row, then mirror, then reconciliation. A mismatch is reported by `reconcile_lots` and by the daily `billing_ledger_check`, never repaired (Option A, D-R3-1 unchanged).
- **Purchased isolation is proved by test T11:** no signup or subscription operation changes the pool lot or `credit_balances.purchased_*`, and T-L2 never fires for them.

### 5.4 Reconciliation

**`app.ledger_grant_id`:** maps `source = 'signup'` to the organisation's signup lot. Today any non-subscription row maps to the pool, which would count signup quantities against the purchased lot.

**`public.reconcile_lots`:**

- compares the subscription lot's `expires_at` with the allowance's `expires_at` (was `period_end`);
- adds `lot_vs_signup` (counters, status, expiry, organisation) and `lot_missing:signup`;
- `ledger_grant_mismatch` and `reservation_lot` handle `signup`.

**`public.reconcile_balances`:** adds a `signup` CTE (ledger `source='signup'` per row versus `signup_credit_grants` available and held). The purchased CTE already filters `source = 'purchased'`, so it is unaffected.

---

## 6. Feature-switch behaviour

### 6.1 Switches and enforcement

| Switch | Default | Read by | Effect |
|---|---|---|---|
| `credit_rollover` | **false** | `app.allocate_current_allowance`, once per new allowance | On: the new allowance expires at the end of the following period. Off: at its own period end |
| `signup_credits` | **false** | `app.signup_eligible` | Off: no new signup grant |

**Database-level enforcement:**

- Both are read in SQL inside `SECURITY DEFINER` functions. No frontend or API value can affect them.
- `app.feature_flags` has no grants to `anon`, `authenticated` or `service_role` (`revoke all … from public`).
- There is no setter function. A switch can be changed only by an owner-approved migration or direct owner SQL, as for `pdf_generation` (D37).

**No silent change:**

- The 3300 migration inserts both rows `false` with `on conflict (key) do nothing`, then refuses (`M7_2_PRECONDITION`) if either exists and is `true`.
- A new AFTER UPDATE trigger on `app.feature_flags` writes an `audit_logs` row (`actor_type 'system'`, action `feature_flag.changed`, old and new value) for every change to any switch.
- No job, migration step or default turns either switch on.

**Turning a switch off after use:**

- Off stops **new** effects only.
- Existing rolled-over allowances keep their expiry (D60), and existing signup lots stay usable until their 12-month expiry (D62).
- Nothing is shortened, voided or revoked.

### 6.2 Both switches off equals Stage 7.1 behaviour

- **Rollover off:** every allowance has `expires_at = period_end`. So `period_start <= now < expires_at` is the old window, the old and new orders agree, `expire_allowances` and the release-after-expiry rule fire at the same instant, and `credit_available` gives the same answer.
- **Signup off:** no `signup_credit_grants` row can exist. The signup branches are unreachable, the new candidate is always absent, and the new summary keys are 0 and null.
- **Only difference:** ties between two current allowances (possible only with two subscriptions overlapping a period) are now broken deterministically by `(created_at, id)`. Before, `order by period_end` left them unordered.
- **Proof obligation:** the existing database suites run with no expected-value edits (T12).
- **In-flight calls during migration:** the R5 lesson is that a call already blocked on a lock runs the old function body. Because both switches are off when 3300 commits, no rolled-over allowance and no signup row exists, so the old bodies of `hold_credit`, `release_*`, `expire_allowances` and `credit_available` give the same result as the new ones. The migration takes the 3100 locks (§7.1), so in-flight credit transactions finish before it, or wait behind it.

---

## 7. Migration and rollback

### 7.1 Migration 3300 sequence (one transaction; any failure rolls back everything)

0. **Preconditions:**
   - local or test only;
   - 3100 and 3200 applied;
   - `reconcile_balances()` and `reconcile_lots()` return nothing (else abort `M7_2_PRECONDITION reconcile`);
   - neither switch row is true.
1. **Locks and timeouts:** the same as 3100: `lock_timeout`, `statement_timeout`, and `LOCK … IN SHARE ROW EXCLUSIVE MODE` on `credit_balances`, `subscription_allowances`, `credit_transactions`, `credit_reservations`, `credit_grants` and `organisations`, in that order. This is the lock order of the credit functions (balance first). Active reservations are not modified. They are read only to verify `lot_held_reservations` afterwards.
2. **Snapshot:** record the definition hashes of the 45-function 7.1 inventory, the 7.1 trigger functions and the functions in §4.
3. **Switch rows:** insert both switch rows `false`; add the feature-flag audit trigger.
4. **Subscription allowances:**
   - add `subscription_allowances.expires_at`;
   - backfill `= period_end`, which fires T-A updates with unchanged counters;
   - then `not null`, the CHECK, the period guard trigger and the index.
5. **Organisation creator:** add `organisations.created_by` and backfill it (§3.3); replace `app.create_organisation_with_owner`.
6. **Signup table:** create `signup_credit_grants` with constraints, guard, RLS and policies.
7. **Lot changes:**
   - add `credit_grants.signup_grant_id` and its checks;
   - replace the guard, ownership, T-A, T-L1, T-R, `lot_check_supplied` and `ledger_grant_id` functions;
   - create `signup_lot` and T-S.
8. **Credit functions:**
   - replace the functions in §4.1;
   - create those in §4.2;
   - replace `reconcile_lots` and `reconcile_balances`;
   - grants per §3.6.
9. **Postconditions (abort on any failure):**
   - both reconciliations return nothing;
   - every allowance has `expires_at = period_end`, and its lot's `expires_at` is equal;
   - no `signup_credit_grants` rows and no ledger rows with `source='signup'`;
   - both switches false;
   - the T-L2 definition hash and `WHEN` clause are unchanged;
   - functions outside §4 have unchanged hashes (the Q10 method);
   - the five lot triggers are present and enabled with the expected `tgtype`.

**Idempotency:**

- The CLI records the migration once.
- Every grant and expiry has a unique key (`signup:{org}`, `expire:signup:{id}`, the existing `alloc:`, `expire:` and `reserve:` keys).
- `on conflict do nothing` on both signup unique keys and on the lot links.

### 7.2 Rollback (`supabase/rollback/20261216003300_rollover_signup.down.sql`, one transaction)

The rollback is a **pre-activation rollback**. It refuses (`M7_2_ROLLBACK_CHECK_FAILED`), changing nothing, unless all of these hold:

- both reconciliations are clean;
- both switches are false;
- no `signup_credit_grants` rows and no ledger rows or reservations with `source='signup'` exist;
- every allowance has `expires_at = period_end`.

**Why it refuses after activation:** with signup credits or rolled-over lots present, the 7.1 functions would map signup rows to the purchased pool and expire rolled-over credits at period end. That would shorten lots (D60) and create drift. Recovery after activation is a forward fix through an owner-approved migration. No new recovery mechanism is introduced; M-R2 and D-R3-5 stay deferred and open.

**When the preconditions hold, it:**

1. drops T-S and `signup_lot`;
2. restores the exact 3100 definitions of T-A, T-L1, T-R, `lot_check_supplied`, `ledger_grant_id`, `reconcile_lots`, `reconcile_balances`, the guard and ownership functions;
3. restores the exact 0600/1800 definitions of the §4.1 functions;
4. drops `app.signup_eligible`, `app.grant_signup_credits_locked` and `app.expire_signup_grants`;
5. drops `credit_grants.signup_grant_id`, the `signup_credit_grants` table (empty, by precondition), and the allowance guard, index and `expires_at` column;
6. deletes the two switch rows (false, by precondition) and drops the flag audit trigger;
7. postcondition: both 7.1 reconciliations return nothing.

**It keeps:** `organisations.created_by`, the restored `create_organisation_with_owner` (a harmless unused column; data is not deleted), the enum values from 3200, and every ledger, audit and allowance row. Re-applying 3300 afterwards is supported, using `add column if not exists` for `created_by`.

---

## 8. Minimum necessary test plan

All tests use throwaway databases cloned from the local template (as in 7.1). No campaign, load test, randomised run or unrelated suite. `M7_*` tests use the test clock (`app.now()`).

| # | Demonstrates | Test |
|---|---|---|
| T1 | Rollover across two billing periods | Switch on; 20-credit fixture product (test database only). Replay ADR 0006 §6.2 exactly: grant 20, use 12, grant 20, use 15 (8 from M1, 7 from M2), M1 expires with 0, grant M3 → 33; continuation to M3 expiry with 8 expired. Check the boundaries at `expires_at` − 1 µs, at it and + 1 µs. Ledger, lots and `reconcile_*` are clean at each step |
| T2 | Soonest-expiring first | Subscription lots M1 and M2, a signup lot and purchased credits: holds take M1, then M2, then signup (or signup before M2 when its expiry is earlier), then purchased last |
| T3 | No unlimited accumulation | Switch on, no use over four periods: at most two subscription lots active, available ≤ 2 × credits per period at every step |
| T4 | Cancellation and downgrade (D60) | Rolled-over lot, then cancel (`sync_subscription` canceled): the lot stays usable until its original `expires_at`, no new allowance. Downgrade (fixture product with fewer credits): existing lots unchanged, the next allowance uses the new amount. Switch turned off with live rolled-over lots: their expiry unchanged |
| T5 | Purchased credits unaffected | Purchased balance, pool lot and `LOT_DRIFT` behaviour identical before and after rollover and signup operations; purchased never consumed before an available expiring lot |
| T6 | Reservations, commit and release | Hold from a rolled-over lot, then commit; hold, then release inside the rollover period (returns to the lot); hold, cross `expires_at`, then release (expires at once, `subscription_expiry`, or `grant_expiry` for signup). Same for a signup lot |
| T7 | Signup after verified e-mail; none before | `signup_credits` on. A new user's organisation with `email_confirmed_at` null: summary and request give no grant. Set `email_confirmed_at`: the next summary call grants exactly 3 (one `signup_grant` row, one lot, `expires_at` = grant + 12 months). B1: a pre-existing organisation with a derivable creator is granted after the creator confirms; one whose creator cannot be identified, or whose current owner is not the creator, gets no grant even when the owner is confirmed. B2: a subscribed organisation is granted like a Free one |
| T8 | No duplicate signup grants | 10 concurrent `get_credit_summary` / `request_generation` calls on a just-confirmed organisation, plus repeated calls and a replayed confirmation: exactly one row, one ledger row, one lot. A second organisation with the same creator (fixture): no grant |
| T9 | Correct 12-month expiry and summaries | Signup lot at `granted_at + 12 months` − 1 µs usable, at it and + 1 µs expired with one `grant_expiry` row. `get_credit_summary` and `ensure_current_allowance` values match the lots in T1, T2 and T7 |
| T10 | Switches off = 7.1 | Both off: no rollover (`expires_at = period_end`), no signup grant even for a confirmed creator, summaries unchanged apart from the additive keys at 0 and null |
| T11 | Separation and LOT_DRIFT | Signup and subscription operations never fire T-L2 or change the pool lot or `purchased_*`. Rerun the 7.1 LOT_DRIFT positive cases P-LD1 to P-LD7 unchanged. Hand-corrupt the signup and allowance lots: `reconcile_lots` reports them and nothing repairs them |
| T12 | Existing behaviour and isolation | Existing suites unchanged, with no expected-value edits: `rls` (with the permission matrix, including the new table), `membership`, `integrity-guards`, `credits`, `billing`, `reconciliation`, `generation`, `generation-gate`, `jobs/lock-order`, `jobs/lanes-billing`, and the 7.1 `rev3-triggers` suite. New RLS case: a member of organisation B cannot read organisation A's `signup_credit_grants` or lots, and no role can write them |
| T13 | No partial changes | Fault injection (`patchFunction`, as 7.1): fail T-S after the signup insert, and fail `hold_credit` after the signup `held + 1`. Everything rolls back; a retry with the same key succeeds once |
| T14 | Migration and rollback | Apply 3200 + 3300 to a 3100 fixture database: postconditions hold, `reconcile_*` clean. Rollback when clean: restores 3100 definitions (hash-compared) with clean reconciliation. Rollback refused with a signup grant present, and with a rolled-over allowance present. Re-apply after rollback succeeds |

**Static checks:**

- `tests/unit/migration-3300-static.test.ts`:
  - 3300 replaces exactly the functions in §4;
  - T-L2, `lot_drift` and `pool_lot` are untouched;
  - `credit_grants` is written only in the T-A, T-S and `pool_lot` bodies;
  - the switch rows are inserted false.
- The 7.1 static test "later migrations never write `credit_grants`" is amended to allow exactly T-S.

**Also run:** ESLint, `tsc`, unit tests, the production build and CI.

**Performance:** one run of the existing 7.1 performance harness (`hold_credit` gains a candidate query). It is reported against D-R3-4 with p50, p95 and p99. No load campaign.

---

## 9. Remaining genuine blockers and open items

| # | Item | Blocks |
|---|---|---|
| B1 | **Resolved 2026-12-16 (approved: yes).** Pre-existing organisations are eligible where the original creator is reliably identified (§3.3) | Nothing |
| B2 | **Resolved 2026-12-16 (approved: all plans).** No plan condition | Nothing |
| B3 | **Recovery after activation.** The rollback is pre-activation only (§7.2). After activation, recovery is a forward-fix migration with owner approval. D-R3-5 / M-R2 stay open and are a precondition for hosted use (S11) | Hosted use, not implementation |
| B4 | **Before public launch, not before implementation or test mode:**<br>• CAPTCHA (D12);<br>• legal review of expiry and rollover wording (L-D, L-F) and of "no monetary value, not refundable";<br>• revenue recognition (T10, L-K);<br>• customer disclosure text (L3) | Launch |
| B5 | **Downgrade amounts.** Only 5-credit products exist until Stage 7.3 (tiers, D64). T4 uses a test-only fixture product in the throwaway database, and no catalogue change is made | Nothing for 7.2 |

**Not in scope (unchanged):**

- tiers and the catalogue (7.3), upgrade top-up lots, per-payment lots (D77), storage, the Admin Console and the landing page;
- pricing, final PDF generation (D37 off), AI, live Stripe and hosted operations.
