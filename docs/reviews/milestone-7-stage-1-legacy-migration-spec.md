# Milestone 7, Stage 7.1: legacy credit data migration specification

- **Status:** specification, awaiting owner approval. **Nothing here is implemented.**
- **Date:** 2026-12-16
- **Branch:** `claude/trusting-newton-z6kose`
- **Base:** `612289e`

**Owner position recorded (Stage 7.0, conditional approval):**

- The credit-lot architecture is approved in principle.
- The revised Stage 7.1 scope, including the refund, dispute and reconciliation rewrites, is approved in principle.
- Implementation authorisation depends on this specification.
- ADR 0006 stays **Proposed — Awaiting Owner Approval**.

**Evidence base.** Every table, column and function named here was read at `612289e`. The migration numbers are given in brackets.

- Migrations: 0100, 0400, 0500, 0600, 1700, 1800, 2700, 2900.
- Test files that read the balance columns.

The local database was not running and was **not** started. No query was run against any database (§10.1).

**Not done:** no migration was created or applied, and no schema, source, test, balance, Stripe object, Supabase project or Vercel project was touched.

---

## 0. Two findings that change the Stage 7.0 plan

### M1: purchased credits are fungible today; per-payment lots would change behaviour

| Function | What it does with purchased credits (verified) |
|---|---|
| `public.grant_purchased_credits` [0600] | Adds to the pooled `credit_balances.purchased_available` |
| `app.hold_credit` [1800] | Reserves from that pool. A reservation records **no payment** |
| `app.consume_reservation_locked` [0600] | Writes `pif_generation` rows with **no payment** |
| `public.refund_purchase` [1800] | Removes `least(requested, payment refundable, b.purchased_available)`: up to the pack's refundable amount, **from whatever purchased credits remain in the pool** |
| `app.dispute_hold` [1800] | Holds `least(payment unused, b.purchased_available)` from the pool |
| `public.admin_adjust_credits` [0600] | Writes to the pool, with no payment |

**Consequence.** History never recorded which pack's credits were used. Splitting today's pool into one lot per payment would require **inventing** an attribution, such as first-in-first-out. For new purchases after 7.1, one lot per payment would also change refund and dispute outcomes in this case:

- an organisation buys packs A (5) and B (5) and uses 5;
- refunding A today removes 5 from the pool, leaving 0;
- with per-payment lots and FIFO, A's lot is empty, so the refund removes 0, records a shortfall of 5, and B keeps 5.

**Correction to Stage 7.0** (ADR 0006 §4 and report §6 said "one lot per payment"): Stage 7.1 uses **one pooled purchased lot per organisation** (source `purchased_pool`). This reproduces today's behaviour exactly.

- Per-payment purchase lots become new decision **D77**, for a later stage. They are a behaviour change to how D6 and D8 are applied.
- The M4 wording in `docs/billing/stripe.md` §6 ("the rest is not taken from other packs") is ambiguous about this case. It is recorded here and not changed.
- ADR 0006 §4 needs this amendment before acceptance (§12.4). The ADR is **not** edited by this specification.

### M2: no opening ledger rows

Stage 7.0 §6 proposed one zero-quantity "opening" ledger row per lot. This specification **withdraws** that idea.

- Every existing ledger row already maps to exactly one lot by a deterministic rule (§2.3), so opening rows add nothing.
- Writing them would put rows into the financial history that record no real event.
- **The migration writes no ledger rows at all.**

---

## 1. Existing tables, columns and records in scope

### 1.1 Tables that are read and remain authoritative

| Table [migration] | Columns used | Role during and after 7.1 |
|---|---|---|
| `credit_balances` [0400, 1800] | `organisation_id` PK, `purchased_available`, `purchased_held`, `purchased_restricted`, `allowance_available`, `updated_at` | Lock row per organisation (`app.lock_balance`). Columns are **dual-written** in the same transaction as the lots, so they stay exact. About 130 test assertions read them (`tests/integration/db/*.ts`, `tests/integration/jobs/*`, `tests/chaos/invariants.ts`, soaks) |
| `subscription_allowances` [0400, 1800] | `id`, `organisation_id`, `subscription_id`, `period_index`, `period_start`, `period_end`, `granted`, `consumed`, `held`, `expired`, `restricted`, `status` (`active`/`expired`/`voided`), `created_at` | Kept as the period record and dual-written. One subscription lot per row |
| `credit_reservations` [0400] | `id`, `organisation_id`, `source`, `allowance_id`, `pif_version_id`, `status`, `expires_at`, `idempotency_key`, `created_by`, `settled_at` | Gains `grant_id`, backfilled for **every** row |
| `credit_transactions` [0400, 1800] | `id`, `organisation_id`, `actor_user_id`, `type`, `source`, `quantity`, `available_before/after`, `held_before/after`, `allowance_id`, `reservation_id`, `payment_id`, `pif_version_id`, `stripe_object_id`, `idempotency_key`, `reason`, `metadata`, `created_at` | **Never updated** (trigger `credit_transactions_append_only`). Gains a nullable `grant_id`, filled only for rows written after the migration |
| `payments` [0400, 1800] | `credits_granted`, `credits_clawed_back`, `refund_shortfall`, `credits_restricted`, `kind`, `status` | Read only. Per-payment refund and dispute bookkeeping is unchanged |

### 1.2 Records in scope

| Record set | Count after migration |
|---|---|
| Every `subscription_allowances` row, whatever its status | One lot each |
| Every organisation with at least one `credit_transactions` row where `source = 'purchased'` | One pooled lot each |
| Organisations without purchased history | **No** pooled lot (none is invented). One is created lazily by the first purchase or admin adjustment after 7.1 |
| Every `credit_reservations` row (`held`, `consumed`, `released`) | `grant_id` set |
| `credit_transactions` | Untouched |

### 1.3 Out of scope

`subscriptions`, `credit_products`, `stripe_events`, `checkout_sessions`, documents and storage, and generation tables are not changed. Only functions that call the credit primitives are rewritten; their signatures are unchanged (§11).

---

## 2. Mapping into the lot architecture

### 2.1 New objects in 7.1 (minimal)

**Enum `credit_grant_source`:** `subscription` and `purchased_pool` only.

- `signup`, `purchase` (per payment, D77) and `admin_grant` are added in later stages, with `ALTER TYPE … ADD VALUE`.
- **No new `ledger_type` or `credit_source` values in 7.1.** `signup_grant` and `grant_expiry` arrive in 7.2. Expiry keeps writing `subscription_expiry`, as today.

**Table `credit_grants`:**

| Column | Type / constraint |
|---|---|
| `id` | uuid PK |
| `organisation_id` | uuid NOT NULL FK → `organisations` on delete restrict |
| `source` | `credit_grant_source` NOT NULL |
| `subscription_id`, `allowance_id` | uuid FK. `UNIQUE (allowance_id)`. Composite FK `(allowance_id, organisation_id)` is not available, so a trigger checks the organisation matches |
| `granted_at` | timestamptz NOT NULL |
| `expires_at` | timestamptz NULL (null = non-expiring). `CHECK (source <> 'subscription' or expires_at is not null)` |
| `granted`, `consumed`, `held`, `expired`, `restricted`, `revoked` | int NOT NULL, each `>= 0`. `CHECK (consumed + held + expired + restricted + revoked <= granted)` |
| `status` | `active`, `exhausted`, `expired`, `voided` |
| `created_by` | uuid NULL |
| `metadata` | jsonb NOT NULL default `'{}'` (provenance, §4) |
| `created_at`, `updated_at` | timestamptz |

**Other constraints and indexes:**

- `CHECK ((source = 'subscription') = (allowance_id is not null))`.
- Partial unique `(organisation_id) WHERE source = 'purchased_pool'`.
- Index `(organisation_id, expires_at NULLS LAST, granted_at, id) WHERE status = 'active'`.
- FK indexes on `organisation_id`, `subscription_id`, `allowance_id` (Stage 2 FK-index rule, test-enforced).

**Integrity trigger.** It refuses `DELETE` and any change to `organisation_id`, `source`, `allowance_id`, `subscription_id`, `granted_at`, `expires_at` or `granted`. Counters change only through the definer functions.

### 2.2 Lot values derived from existing data

**Subscription lot** (one per `subscription_allowances` row `a`). It copies the authoritative row, then checks it against the ledger (§8):

| Lot column | Value | Source |
|---|---|---|
| `organisation_id`, `subscription_id`, `allowance_id` | `a.organisation_id`, `a.subscription_id`, `a.id` | Allowance row |
| `granted_at` | `a.created_at` | Allowance row (same transaction as its `subscription_allocation` ledger row) |
| `expires_at` | `a.period_end` | Allowance row. Legacy lots keep the **current** no-rollover rule; nothing is extended retroactively |
| `granted`, `consumed`, `held`, `expired`, `restricted` | `a.granted`, `a.consumed`, `a.held`, `a.expired`, `a.restricted` | Allowance row |
| `revoked` | `0` | Subscription refunds and lost disputes are recorded today as `expired` (`subscription_expiry` rows: `public.void_allowance_for_refund` [0600], `app.dispute_release` [1800]) and stay so |
| `status` | `a.status`. If `active` and remaining = 0, it stays `active`, as allowances do today | Allowance row |
| `metadata` | `{"migrated_from":"subscription_allowances","migration":"3100"}` | – |

**Pooled purchased lot** (one per organisation with purchased history). The ledger rows used are `t`, where `t.organisation_id = org` and `t.source = 'purchased'`:

| Lot column | Formula over `t` | Meaning |
|---|---|---|
| `granted` | `Σ quantity` where `type = 'purchase_allocation'`, **plus** `Σ quantity` where `type = 'admin_adjustment' and quantity > 0` | Credits put into the pool |
| `revoked` | `−Σ quantity` where `type = 'refund'`, **plus** `−Σ quantity` where `type = 'admin_adjustment' and quantity < 0` | Removed by refund, lost dispute (written as `refund`), or negative admin adjustment |
| `consumed` | `Σ (held_before − held_after)` where `type = 'pif_generation'` | Credits used for generations |
| `held` | `Σ (held_after − held_before)` over all `t` | Reserved, not yet settled |
| `restricted` | `−Σ quantity` where `type in ('dispute_hold','dispute_release')` | On dispute hold (same formula as `reconcile_balances` [1800]) |
| `expired` | `0` | Purchased credits never expire |
| `granted_at` | `min(created_at)` of the rows counted in `granted` | Earliest real grant event |
| `expires_at` | `NULL` | Current rule: no expiry (D5) |
| `status` | `exhausted` if remaining = 0 and held = 0 and restricted = 0, else `active` | – |
| `metadata` | `{"migrated_from":"credit_balances","from_purchases":n1,"from_admin":n2,"payments":[ids…],"migration":"3100"}` | Provenance only. `payments` lists the payment ids found on the pool's ledger rows; it does not attribute consumption |

**Why the identity holds.** `remaining = granted − consumed − held − expired − restricted − revoked`, and this equals `Σ quantity` over `t`. The proof is by ledger type, because each row writes `available_after = available_before + quantity`:

| Ledger type | Change to `available` | Effect on the identity |
|---|---|---|
| `purchase_allocation` | +n | Counted in `granted` |
| positive `admin_adjustment` | +n | Counted in `granted` |
| `reservation` | −1 (held +1) | Counted in `held` or `consumed` |
| `release` | +1 (held −1) | Cancels its reservation |
| `pif_generation` | 0 (held −1) | Moves the credit from `held` to `consumed` |
| `dispute_hold` | −n | Counted in `restricted` |
| `dispute_release` | +n | Reduces `restricted` |
| `refund`, negative `admin_adjustment` | −n | Counted in `revoked` |

`public.reconcile_balances` [1800] already proves `Σ quantity = purchased_available`, `held = purchased_held` and `restricted = purchased_restricted` every day. The migration checks both against the stored columns (§8).

### 2.3 Mapping existing ledger rows to lots (no rewrite)

**Rule:**

- a row with `source = 'subscription'` belongs to the lot with `allowance_id = row.allowance_id` (the check constraint guarantees `allowance_id` is set);
- a row with `source = 'purchased'` belongs to its organisation's `purchased_pool` lot.

**Exposure.** The rule is exposed as a read-only function `app.ledger_grant_id(credit_transactions)`. Rows written after 7.1 carry `grant_id` directly; the function returns `coalesce(grant_id, derived)`.

**Coverage.** 100% of existing rows map, proved by the precondition query P4 (§8.1).

### 2.4 Reservations

```
update credit_reservations r set grant_id =
  case when r.source = 'subscription' then (select g.id from credit_grants g where g.allowance_id = r.allowance_id)
       else (select g.id from credit_grants g where g.organisation_id = r.organisation_id and g.source = 'purchased_pool') end
where r.grant_id is null;
```

- Deterministic. The existing check `(source = 'subscription') = (allowance_id is not null)` makes it total.
- A purchased reservation always has a pool lot, because a reservation implies a `reservation` ledger row.
- Then `ALTER COLUMN grant_id SET NOT NULL`.
- `credit_reservations` is not append-only (it has an `updated_at` trigger only), so this update is allowed and is part of the migration transaction.

---

## 3. How each kind of history is represented

| History | Representation after migration |
|---|---|
| Purchased credits (packs) | Counted in the organisation's `purchased_pool` lot (`granted`). Each pack's own facts stay on `payments` and its `purchase_allocation` ledger row |
| Subscription credits | One lot per allowance; counters copied; expiry = period end |
| Reservations: held | `grant_id` = lot; included in the lot's `held` |
| Reservations: consumed or released | `grant_id` set (history); included in `consumed` or cancelled out |
| Pack refunds (`refund` rows; `payments.credits_clawed_back`, `refund_shortfall`) | Pool lot `revoked`; payment columns unchanged |
| Subscription refunds (`void_allowance_for_refund`) | Lot `expired` and status `voided`, as on the allowance |
| Disputes, pack (`dispute_hold/release`, `payments.credits_restricted`) | Pool lot `restricted`; lost → `revoked`. Per-payment restriction stays on `payments.credits_restricted` |
| Disputes, subscription | Lot `restricted`; lost → `expired` and `voided` |
| Administrative adjustments | Pool lot: positive → `granted`, negative → `revoked`; reason stays on the ledger row; audit rows untouched |
| Expiries (`subscription_expiry`) | Lot `expired` |
| Release after expiry (`release` + `subscription_expiry`) | Lot `held −1` and `expired +1`, as on the allowance |

---

## 4. Missing source or expiry information: handled without inventing data

| Gap | Handling |
|---|---|
| Which pack a used credit came from | **Not recorded historically.** Not inferred. The pooled lot keeps the fungible semantics that produced the history (M1) |
| Expiry of purchased credits | No expiry is the current rule (D5, `credit-engine.md` §8), so `expires_at` is null. This records the existing rule; it is not a new fact |
| Expiry of legacy subscription credits | `period_end`, recorded on the allowance |
| Grant timestamp | `subscription_allowances.created_at` and the pooled lot's earliest grant row: both recorded |
| Actor of a grant | `created_by` null for system and Stripe grants (as on the ledger, `actor_user_id` null). Admin actors stay on their ledger and audit rows |
| `grant_id` on historic ledger rows | Not written (append-only). Derived by §2.3 |
| Provenance | `metadata.migrated_from` and the migration number on every migrated lot |
| Any precondition failure (drift, unmapped row, inconsistent reservation) | **The migration aborts.** Nothing is guessed. The cause is reported. Any correction goes through existing audited functions (`admin_adjust_credits` with a reason) **after owner approval**, never inside the migration |

---

## 5. Migration sequence and transaction boundaries

There is one migration file: `supabase/migrations/20261216003100_credit_lots.sql`, plus its rollback script `supabase/rollback/20261216003100_credit_lots.down.sql`. Its body is atomic.

**Not verified here:** whether the Supabase CLI wraps each migration file in a transaction. If it does not, the file must open and commit its own. The dry-run proves atomicity with a deliberately failing post-check (§10, run R3).

| # | Step | Purpose |
|---|---|---|
| 0 | `set local lock_timeout = '5s'; set local statement_timeout = '120s'` | Fail fast instead of queueing behind live traffic |
| 1 | `lock table public.credit_balances in exclusive mode`, then `payments`, `subscription_allowances`, `credit_reservations`, `credit_transactions`, each `in exclusive mode`, in that order | `EXCLUSIVE` conflicts with `ROW SHARE`/`ROW EXCLUSIVE`. That blocks every `FOR UPDATE` on balances (all credit paths start with `app.lock_balance`) and every ledger insert, while still allowing plain reads. The balance table comes first, matching the runtime lock order |
| 2 | Preconditions P1–P6 (§8.1); `raise exception` on failure | Refuse to migrate inconsistent data |
| 3 | Snapshot S (§8.2) into a temporary table | The before state |
| 4 | Create the enum, `credit_grants`, indexes, integrity trigger, RLS policy and grants | Schema |
| 5 | Insert subscription lots (`… on conflict (allowance_id) do nothing`) | Data |
| 6 | Insert pooled lots (`… on conflict do nothing` on the partial unique index) | Data |
| 7 | Add `credit_reservations.grant_id`; backfill (§2.4); `set not null`; FK and index | Data |
| 8 | Add `credit_transactions.grant_id` (nullable, FK, index). `ADD COLUMN` without a default rewrites no row and fires no row trigger | Schema |
| 9 | `create or replace` the rewritten functions (§11), same signatures | Behaviour |
| 10 | `app.ledger_grant_id`; `reconcile_balances` v2 | Reconciliation |
| 11 | Postconditions Q1–Q8 (§8.3) compared with S; `raise exception` on any difference | Prove conservation |
| 12 | Privileges: revoke from `public, anon, authenticated` on new functions; grant `select` on `credit_grants` to `authenticated` under the RLS policy | Security |

**Commit or roll back as a unit.** Steps 1–12 all happen or none do. No customer operation can interleave, because of step 1.

At current scale this runs in seconds. B12's 5,000 organisations are measured in the dry-run (R5). There is no hosted database today. If one exists before 7.1 is applied there, the window and backups (D42) need separate owner approval.

---

## 6. Idempotency and safe retry

| Situation | Behaviour |
|---|---|
| The migration tracker has already applied 3100 | Not run again (Supabase migration history) |
| Failure at any step, including a lock timeout | Whole transaction rolls back; the database is exactly as before; rerun is safe |
| Re-execution against a database that somehow has partial objects | Inserts are `on conflict do nothing`; the backfill only touches `grant_id is null`. Postconditions Q1–Q8 still must pass, so a partial or duplicate state cannot be accepted silently |
| Concurrent credit operation during the migration | Waits on the table lock (or the migration times out and rolls back). No operation can see half-migrated data |
| Rewritten runtime functions | Keep the existing idempotency keys and checks (`credit_transactions.idempotency_key` unique; `credit_reservations.idempotency_key` unique; `stripe_events`); a replay returns the original result |

---

## 7. Rollback and recovery

**Rollback script** (`…3100_credit_lots.down.sql`, house rule since Stage 2), in one transaction:

1. Take the same table locks as §5 step 1.
2. Precondition: `reconcile_balances` v2 returns no drift, so the dual-written columns are exact.
3. `create or replace` every rewritten function with its **previous** definition, copied verbatim from its latest migration (1800, 2700, 0600, as listed in §11).
4. Drop `app.ledger_grant_id`.
5. Drop the `grant_id` FKs and columns on `credit_reservations` and `credit_transactions`.
6. Drop `credit_grants` and the enum.
7. Run `reconcile_balances()` (the restored version) and require zero rows.

**Why rollback is lossless:**

- Throughout 7.1, `credit_balances` and `subscription_allowances` are written in the same transaction as the lots. After rollback the old functions find exactly current values.
- Lots in 7.1 are either one per allowance or one pool per organisation, so a dropped `grant_id` is fully re-derivable by §2.3.
- `DROP COLUMN` on the ledger fires no row trigger and does not alter any other column of a row.

**Recovery scenarios:**

| Scenario | Detection | Action |
|---|---|---|
| Migration fails | Error from step 2 or 11 or a timeout | Nothing changed. Read the message, fix the cause through approved means, rerun |
| Defect in a rewritten function after go-live (test or CI) | Tests, daily `billing_ledger_check`, `reconcile_balances` v2 | Apply the rollback script, which restores the M4–M6 functions; balances are intact |
| Drift between lots and columns | `reconcile_balances` v2 scope `lot_*` | Never auto-repaired (existing rule). Investigate; roll back if the cause is code |
| Hosted environment | – | None exists. Before any hosted use: D42 backup and point-in-time recovery, owner approval |

---

## 8. Reconciliation queries (before and after)

### 8.1 Preconditions (all must return zero rows or true)

```sql
-- P1: no existing drift
select * from public.reconcile_balances();

-- P2: every subscription ledger row points at an allowance of the same organisation
select t.id from public.credit_transactions t
left join public.subscription_allowances a on a.id = t.allowance_id
where t.source = 'subscription' and (a.id is null or a.organisation_id <> t.organisation_id);

-- P3: allowance counters agree with the ledger
select a.id from public.subscription_allowances a
left join public.credit_transactions t on t.allowance_id = a.id
group by a.id
having a.granted  <> coalesce(sum(t.quantity) filter (where t.type = 'subscription_allocation'), 0)
    or a.consumed <> coalesce(sum(t.held_before - t.held_after) filter (where t.type = 'pif_generation'), 0)
    or a.expired  <> coalesce(-sum(t.quantity) filter (where t.type = 'subscription_expiry'), 0);

-- P4: every ledger row maps to exactly one future lot (purchased rows: org has a balance row)
select t.id from public.credit_transactions t
left join public.credit_balances b on b.organisation_id = t.organisation_id
where t.source = 'purchased' and b.organisation_id is null;

-- P5: reservations are consistent with their source and lot counters
select r.id from public.credit_reservations r
left join public.subscription_allowances a on a.id = r.allowance_id
where (r.source = 'subscription' and (a.id is null or a.organisation_id <> r.organisation_id));

-- P6: held reservations equal held counters
select b.organisation_id from public.credit_balances b
where b.purchased_held <> (select count(*) from public.credit_reservations r
                           where r.organisation_id = b.organisation_id and r.source = 'purchased' and r.status = 'held')
union all
select a.organisation_id from public.subscription_allowances a
where a.held <> (select count(*) from public.credit_reservations r where r.allowance_id = a.id and r.status = 'held');
```

### 8.2 Snapshot S (before)

```sql
create temp table m7_pre on commit drop as
select o.id as organisation_id,
       b.purchased_available, b.purchased_held, b.purchased_restricted, b.allowance_available,
       coalesce((select sum(granted) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_granted,
       coalesce((select sum(consumed) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_consumed,
       coalesce((select sum(held) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_held,
       coalesce((select sum(expired) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_expired,
       coalesce((select sum(restricted) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_restricted,
       (select count(*) from public.subscription_allowances a where a.organisation_id = o.id) as alw_rows,
       (select count(*) from public.credit_transactions t where t.organisation_id = o.id) as ledger_rows,
       (select md5(coalesce(string_agg(t.id::text || ':' || t.quantity || ':' || t.held_after, ',' order by t.id), ''))
          from public.credit_transactions t where t.organisation_id = o.id) as ledger_digest,
       (select count(*) from public.credit_reservations r where r.organisation_id = o.id) as res_rows
from public.organisations o join public.credit_balances b on b.organisation_id = o.id;
```

### 8.3 Postconditions (each must return zero rows)

```sql
-- Q1: one lot per allowance, no extra subscription lots
select a.id from public.subscription_allowances a
left join public.credit_grants g on g.allowance_id = a.id where g.id is null
union all
select g.id from public.credit_grants g where g.source = 'subscription'
  and not exists (select 1 from public.subscription_allowances a where a.id = g.allowance_id);

-- Q2: subscription lot counters equal their allowance
select g.id from public.credit_grants g join public.subscription_allowances a on a.id = g.allowance_id
where (g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked, g.expires_at)
   is distinct from (a.granted, a.consumed, a.held, a.expired, a.restricted, 0, a.period_end);

-- Q3: pooled lot equals the pre-migration purchased columns
select p.organisation_id from m7_pre p
left join public.credit_grants g on g.organisation_id = p.organisation_id and g.source = 'purchased_pool'
where coalesce(g.granted - g.consumed - g.held - g.expired - g.restricted - g.revoked, 0) <> p.purchased_available
   or coalesce(g.held, 0) <> p.purchased_held
   or coalesce(g.restricted, 0) <> p.purchased_restricted;

-- Q4: at most one pool per organisation, and none without purchased history
select organisation_id from public.credit_grants where source = 'purchased_pool'
group by organisation_id having count(*) > 1
union all
select g.organisation_id from public.credit_grants g where g.source = 'purchased_pool'
  and not exists (select 1 from public.credit_transactions t where t.organisation_id = g.organisation_id and t.source = 'purchased');

-- Q5: allowance totals unchanged per organisation
select p.organisation_id from m7_pre p
where (p.alw_granted, p.alw_consumed, p.alw_held, p.alw_expired, p.alw_restricted, p.alw_rows) is distinct from (
  select coalesce(sum(granted),0), coalesce(sum(consumed),0), coalesce(sum(held),0),
         coalesce(sum(expired),0), coalesce(sum(restricted),0), count(*)
  from public.credit_grants g where g.organisation_id = p.organisation_id and g.source = 'subscription');

-- Q6: ledger untouched (row count and digest per organisation)
select p.organisation_id from m7_pre p
where p.ledger_rows <> (select count(*) from public.credit_transactions t where t.organisation_id = p.organisation_id)
   or p.ledger_digest <> (select md5(coalesce(string_agg(t.id::text || ':' || t.quantity || ':' || t.held_after, ',' order by t.id), ''))
                          from public.credit_transactions t where t.organisation_id = p.organisation_id);

-- Q7: every reservation has a lot of its own organisation; held counts match lot.held
select r.id from public.credit_reservations r left join public.credit_grants g on g.id = r.grant_id
where g.id is null or g.organisation_id <> r.organisation_id
union all
select g.id::uuid from public.credit_grants g
where g.held <> (select count(*) from public.credit_reservations r where r.grant_id = g.id and r.status = 'held');

-- Q8: per-lot ledger conservation, plus the existing cache checks
select * from public.reconcile_balances();   -- v2: existing scopes + lot_available/lot_held/lot_restricted per lot
```

### 8.4 `reconcile_balances` v2

**Unchanged:**

- the return type: `organisation_id, scope, ledger_value, stored_value`;
- every existing scope and its formula.

**Added scopes:**

- `lot_available:<id>`, `lot_held:<id>` and `lot_restricted:<id>`, computed over `app.ledger_grant_id`;
- `lot_vs_cache` for the pool lot against the `credit_balances` purchased columns.

**Why the existing tests are unaffected.** A test that corrupts a cache column (`tests/integration/db/reconciliation.test.ts`) still gets its existing scope row. The new lot scopes compare lots with the ledger, which were not corrupted, so they add no rows. `lot_vs_cache` would add a row, so it is reported only by `billing_ledger_check`, through a separate function `public.reconcile_lots()`, not by `reconcile_balances`. The existing test's expected result therefore does not change.

---

## 9. Proof that no credits are created, lost or duplicated

| Claim | Proved by |
|---|---|
| No credit created or lost in the purchased pool | Q3: lot remaining, held and restricted equal the pre-migration columns exactly |
| No subscription credit created or lost | Q2 and Q5: per-allowance and per-organisation equality |
| No duplicate lots | Q1 and Q4, plus `UNIQUE (allowance_id)` and the partial unique pool index |
| No ledger history changed or added | Q6: row count and content digest per organisation identical; the migration writes no ledger rows |
| Conservation per lot | `CHECK (consumed + held + expired + restricted + revoked <= granted)`; Q8 ledger vs lot |
| No reservation lost or misattributed | Q7, and `grant_id NOT NULL` |
| Global totals | `Σ over orgs` of S equals `Σ` over lots of the same quantities; asserted in step 11 |
| After go-live | Daily `billing_ledger_check` (2900 fan-out) runs v2 and `reconcile_lots`; drift is audited, never repaired |

---

## 10. Representative database dry-run

### 10.1 What was and was not run

No dry-run was executed in this step. It would require creating the migration, which is not authorised. The local database was not running and was not started.

The dry-run below is the **first task of Stage 7.1**. Its results are reported before any other 7.1 work is accepted.

### 10.2 Environment

- A throwaway local Supabase database (`supabase db reset`) at migration 3000 (`10f9128` schema), in the CI container or locally.
- Synthetic fixtures only.
- No Stripe calls: fixtures are written through the existing SQL functions with synthetic ids, exactly as `tests/integration/db/billing.test.ts` does.

### 10.3 Fixtures and expected results

| Org | History created through existing functions | Expected stored state before | Expected lots after |
|---|---|---|---|
| **A** (subscriber + packs + admin + refund + dispute) | Purchased: pack 10, pack 5, admin +2, 5 reservations, 3 consumed, 1 released, admin −1, refund of pack 5 for 3 credits, dispute opened on pack 10. Subscription: P0 granted 5, consumed 2, expired 3; P1 granted 5, consumed 1, held 1 | `purchased_available 0`, `purchased_held 1`, `purchased_restricted 9`, `allowance_available 3`; pack 10 `credits_restricted 9`; pack 5 `credits_clawed_back 3`; 15 purchased ledger rows | Pool: granted 17 (15 + 2), consumed 3, held 1, restricted 9, revoked 4 (3 + 1), expired 0, remaining **0**. P0: 5/2/0/3/0, status expired, remaining 0. P1: 5/1/1/0/0, remaining **3**. Reservations: 1 held → pool, 1 held → P1 |
| **B** (free; pack refunded before use) | Pack 1; full refund | All 0; payment `refunded` | Pool: granted 1, revoked 1, remaining 0, status `exhausted` |
| **C** (no billing) | Nothing | All 0 | **No lots** |
| **D** (annual subscriber, 4 periods) | Allowances k0–k3: consumed 5, 4, 0, 0; k0–k2 expired | k3 active with 5 available | 4 lots; k0 expired 0, k1 expired 1, k2 expired 5, k3 remaining 5; each `expires_at = period_end` (no retroactive rollover) |
| **E** (subscription dispute lost) | P0 granted 5, consumed 1, dispute opened (restricted 4), lost | Allowance voided, expired 4 | Lot status `voided`, consumed 1, expired 4, restricted 0 |
| **F** (release after expiry) | P0 granted 5, consumed 3, 1 held across `period_end`, expiry, then release | Expired 2, held 0 | Lot consumed 3, expired 2, held 0 |
| **G** (admin grant only) | Admin +2 | `purchased_available 2` | Pool granted 2 (`metadata.from_admin 2`, `payments []`), remaining 2 |

Arithmetic check for **A**'s pool:

| Ledger row | Quantity | Running `available` | Running `held` |
|---|---:|---:|---:|
| Pack 10 | +10 | 10 | 0 |
| Pack 5 | +5 | 15 | 0 |
| Admin | +2 | 17 | 0 |
| 5 reservations | −5 | 12 | 5 |
| 3 consumed | 0 | 12 | 2 |
| 1 released | +1 | 13 | 1 |
| Admin | −1 | 12 | 1 |
| Refund (`least(3, 5, 12)`) | −3 | 9 | 1 |
| Dispute hold (`least(10, 9)`) | −9 | 0 | 1 |

The lot gives `17 − 3 − 1 − 0 − 9 − 4 = 0`. ✔

### 10.4 Runs and acceptance evidence

| Run | Procedure | Acceptance evidence |
|---|---|---|
| R1: forward | Fixtures A–G → apply 3100 | P1–P6 pass; Q1–Q8 return 0 rows; lots exactly as in §10.3 (11 lots: A 3, B 1, C 0, D 4, E 1, F 1, G 1); ledger digest identical |
| R2: behaviour after | On the migrated data: commit A's held purchased reservation; release A's held P1 reservation; refund pack 10 with the dispute open; generate with D's k3; expire D's k3 by advancing the test clock | Each result equals the same operation on an **unmigrated** copy (run side by side): same return values, ledger rows (except `grant_id`), and balance columns |
| R3: atomicity | Fixture **H**: corrupt `purchased_available` by +1 → apply 3100 | Migration aborts at P1; schema and data byte-identical to before (`pg_dump --schema-only` and data digest equal) |
| R4: rollback | After R1/R2, apply the rollback script | Functions identical to 3000 (`pg_get_functiondef` diff empty); `reconcile_balances()` 0 rows; balances equal the R2 end state |
| R5: scale | Generate 5,000 organisations (B12 harness) with mixed histories; apply 3100 | Completes within the 120 s statement timeout; Q1–Q8 0 rows; duration recorded |
| R6: full suite | `npm run test:db`, unit, e2e, chaos and lock-order tests on the migrated schema | Same pass count as the baseline (db 444, unit 371, e2e 28) with **no expected value edited** |

---

## 11. Compatibility

### 11.1 Functions

| Function [current migration] | 7.1 change | Signature / return / error codes |
|---|---|---|
| `app.hold_credit` [1800] | Chooses a lot: subscription lots by `expires_at` (= period end, so the current allowance), then the pool. Dual-writes allowance and pool columns | Unchanged; returns `credit_reservations` or null |
| `app.consume_reservation_locked` [0600] | Updates the reservation's lot and the old columns | Unchanged |
| `app.release_reservation_locked` [0600, called by `public.release_reservation` 2700] | Same; release after expiry → lot `expired` | Unchanged. `RESERVATION_NOT_HELD`, `RESERVATION_IN_USE` (D56) kept |
| `app.expire_allowances`, `app.ensure_allowance_locked`, `app.allocate_current_allowance` [0600] | Allocation inserts the lot with the allowance | Unchanged. `ensure_current_allowance` public signature unchanged |
| `public.grant_purchased_credits` [0600] | Adds to the pool lot (created on first use) | Unchanged. `UNKNOWN_PRODUCT`, `AMOUNT_MISMATCH` |
| `public.refund_purchase` [1800] | Same arithmetic; pool lot `revoked` | Unchanged. `NOT_FOUND` |
| `app.dispute_hold`, `app.dispute_release` [1800]; `public.record_dispute` [1800] | Same arithmetic per lot | Unchanged |
| `public.void_allowance_for_refund` [0600] | Lot `expired`/`voided` with the allowance | Unchanged |
| `public.admin_adjust_credits` [0600] | Pool lot `granted` / `revoked` | Unchanged. `FORBIDDEN`, `REASON_REQUIRED`, `INVALID_QUANTITY`, `INSUFFICIENT_CREDITS`. N10 is **not** fixed in 7.1 (Stage 7.9) |
| `public.reconcile_balances` [1800] | v2 (§8.4) | Return type unchanged |
| `app.credit_available` [1800] | Reads lots | Unchanged |
| `public.get_credit_summary` [1800] | **Unchanged** in 7.1 (lots appear in the UI in 7.8) | Unchanged |
| `public.request_generation` [1900], `public.commit_generation` [2700], `public.release_reservation` [2700] | **Not modified**; they call the primitives above | Unchanged. `INSUFFICIENT_CREDITS`, `GENERATION_UNAVAILABLE`, `NOT_ELIGIBLE`, `CLASSIFICATION_CHANGED`, `INVALID_DOCUMENTS`, `LEASE_EXPIRED`, `STALE_LEASE` |

### 11.2 RLS and privileges

- `credit_grants`: `grant select to authenticated` with the policy `credit_grants_select … using (app.has_org_role(organisation_id, 'viewer'))`, the same pattern as the billing loop in migration 0500.
- No insert, update or delete grants.
- New functions: revoked from `public, anon, authenticated`; executable by `service_role` only (SEC-L5, 2200).
- The Stage 2 permission-matrix test gains entries for `credit_grants` and the new columns. A missing entry fails CI.

### 11.3 Lock order

**Runtime order** (outer to inner):

1. `credit_balances` (`app.lock_balance`)
2. `payments` (dispute and refund paths, verified in `record_dispute` and `void_allowance_for_refund`)
3. `credit_grants`
4. `subscription_allowances`
5. `credit_reservations`
6. `generation_jobs`
7. `jobs`

Every credit path already starts with the balance row, so all lot locks are taken under it. Two transactions for one organisation cannot interleave lot locks, and different organisations share no rows. The Stage 4.4 order "balance → generation job → job" [2700] is preserved.

**Tests:** `tests/integration/jobs/lock-order.test.ts` is rerun unchanged (200 iterations), plus one new test with concurrent refund, dispute and generation on one organisation.

### 11.4 Tests

No existing test changes its expected values. The `credit_balances` columns those tests assert on stay exact through dual-writing (§1.1).

---

## 12. Final revised Stage 7.1 scope and acceptance criteria

### 12.1 In scope

- The dry-run (§10) first, reported.
- Migration 3100 and its rollback script, as specified.
- Rewritten primitives (§11.1), dual-writing lots and the existing columns.
- `reconcile_balances` v2, `reconcile_lots`, `app.ledger_grant_id`.
- Tests:
  - lot invariants;
  - a property test (10,000 random operation sequences comparing lot state with the old-model state);
  - a 20-way race on 1 credit;
  - a concurrent refund, dispute and generation lock-order test;
  - migration tests R1–R5 as automated tests;
  - a permission-matrix entry.
- Documentation: `credit-engine.md` (lots, pooled purchased lot), `schema.md`, the 7.1 report.

### 12.2 Out of scope (explicit)

- Rollover.
- Signup credits.
- New ledger types.
- Per-payment purchase lots (D77).
- Tiers, catalogue, Stripe.
- Storage.
- UI and `get_credit_summary` changes.
- Admin functions and N10.
- Any change to prices, credits, D6/D8 outcomes or D37.
- No Stripe, hosted Supabase or Vercel activity.

### 12.3 Acceptance criteria

1. Dry-run R1–R6 pass with the evidence in §10.4.
2. The full local gate passes:
   - lint, format, typecheck;
   - unit ≥ 371;
   - db ≥ 444 plus the new tests;
   - build, no-faults, audit 0;
   - e2e 28.
3. **No existing test has an expected value changed.** Any mechanical test change is listed with its reason in the 7.1 report, and none is allowed in `billing.test.ts`, `credits.test.ts` or `reconciliation.test.ts`.
4. Q1–Q8 return 0 rows on CI's migrated database.
5. The rollback script restores 3000 function definitions exactly (R4).
6. Lock-order test: 0 deadlocks in 200 iterations.
7. CI green on the 7.1 commit.
8. The 7.1 report is accepted by you before 7.2 begins.

### 12.4 Owner approvals needed before 7.1 starts

| Item | Recommendation | Why it is needed |
|---|---|---|
| This specification | Approve | Your stated precondition |
| **M1:** one pooled purchased lot in 7.1; per-payment lots deferred as **D77** | Approve the deferral | Per-payment lots would change D6/D8 outcomes and need invented history (M1) |
| **M2:** no opening ledger rows | Approve | Avoids synthetic financial history |
| Amendment of ADR 0006 §4 and Stage 7.0 report §6 to "pooled purchased lot in 7.1; per-payment lots per D77" | Approve the amendment, to be made in the ADR before acceptance | Keeps the ADR accurate. **Not edited by this specification** |
| D77 (later): per-payment purchase lots with FIFO attribution for **new** purchases only | Decide before Stage 7.7 | Behaviour change to D6/D8 application; the M4 wording is ambiguous |

**Not done:** no implementation, migration, schema change, balance change, source or test change, Stripe call, Supabase change (hosted or local) or Vercel change.
