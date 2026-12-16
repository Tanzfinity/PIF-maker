# Milestone 7, Stage 7.1: legacy credit data migration specification

- **Status:** Specification — Awaiting Owner Approval. **Nothing here is implemented.**
- **Date:** 2026-12-16
- **Branch:** `claude/trusting-newton-z6kose`
- **Base:** `612289e` (revision 1, `4a8eef3`)
- **Revision 2 (2026-12-16):** the owner's seven corrections. Each is marked **[C-n]** where it is applied:

| # | Correction | Where |
|---|---|---|
| C-1 | Ledger fingerprint over every column | §8.2, §8.3 Q6, §9 |
| C-2 | Independent held and restricted checks per allowance; voided allowances and dispute outcomes | §8.1 P3 |
| C-3 | Purchased reservations: purchased history and exactly one future pool; missing-balance and missing-history cases | §8.1 P4, P5; §2.4 |
| C-4 | Dispute, refund and adjustment accounting traced against the M4 code | new §2.5 |
| C-5 | Lot trigger checks organisation **and** subscription against the allowance | §2.1 |
| C-6 | Atomicity: failure injection at four points; rollback verification; Supabase CLI transaction behaviour established from source | §5, §10.4 R3 |
| C-7 | Scale evidence: duration, locks, counts, timeouts, before/after reconciliation | §10.4 R5 |

ADR 0006 §4 is amended in the same change (M1 and M2), and the Stage 7.0 report has a second addendum.

- **Revision 2.1 (2026-12-16): clarification of P3c (iii) only** **[C-8]**. The voided-allowance check is tightened so its audit evidence must match this allowance's own organisation, payment, subscription, period and timing (§8.1). A corroborating ledger check (iv) and a negative fixture N10 (§10.3) are added. Nothing else in the design changes.
- **Revision 2.2 (2026-12-16): P3c (iii) timestamp boundary only** **[C-9]**. The `l.created_at >= a.created_at` condition is replaced. Transaction-start timestamps cannot order these rows reliably in either direction (§8.1, "Timestamp boundary review"). The check now accepts either (α) the voiding function's own expiry ledger row for this allowance, which needs no timestamp ordering, or (β) when no such row exists, a **strictly** earlier allowance timestamp. Fixture N10f and runs L7 and L8 are added. Nothing else changes.
- **Revision 2.3 (2026-12-16): condition (α) integrity review** **[C-10]**. Timestamp equality is reclassified as a consistency condition, **not** proof of transaction identity. The provenance of (α) rests on the UNIQUE idempotency key, the row type, the payment and the allowance. Both key expressions were verified character by character. One remaining false-positive path was found and narrowed: an allowance that was **expired, not voided** can still match the event evidence. An order-independent check (v) is added, and the rest is documented as U11. Fixtures N10g and N10h are added. Nothing else changes.
- **Correction 2.3-A (2026-12-16, owner decision Option A, during Stage 7.1 R1c): §10.3 expected first-failing checks only.** The R1c dry-run showed that six refusal fixtures (N2, N3, N4, N8, N10c, N10f) are refused by an **earlier** check in execution order than the one the table named. The refusal behaviour, the SQL, the check order and the fixtures are unchanged; only the description of which check fails first is corrected (§10.3, "R1c results and correction"). §2.4 also records that the reservation backfill refreshes `credit_reservations.updated_at`. Nothing else changes.
- **Revision 3 (2026-12-16): R5 concurrency finding, owner decision Option 2** **[C-11]**. Credit calls blocked by migration 3100 resumed after its commit with their 3000 bodies, and some left balances and lots inconsistent (`docs/reviews/milestone-7-stage-1-r5-finding.md`). Revision 3 makes four row triggers the only writers of `credit_grants`, and migration 3100 replaces no credit-writing function. The full revision, with the function inventory, the proof argument, the test matrix and the revised R5 criteria, is `docs/reviews/milestone-7-stage-1-spec-revision-3.md`. It supersedes §2.4 (mechanism), §5.2 steps 9–12, part of §6, §7, §10.4 R3 F4, R4 and R5, §11.1, §11.3, §12.1, §12.3 and §12.5. Each of these sections is marked below. The original R5 evidence, the finding report and the R1–R4 evidence are kept unchanged.
- **Revision 3.1 (2026-12-16): LOT_DRIFT and verification** **[C-12]**. D-R3-1 is approved and D-R3-2 conditionally approved. The revision adds the exact `LOT_DRIFT` definition, the proof that legitimate operations cannot raise it, the verification of the four triggers, postcondition Q10, the mandatory test requirements 1–12 and new owner decisions D-R3-3 and D-R3-4 (`docs/reviews/milestone-7-stage-1-spec-revision-3.md` §4.5, §5.1, §5.2, §8.4–8.9, §9.4). Implementation is not authorised.
- **Revision 3.2 (2026-12-16): owner decisions D-R3-3 and D-R3-4** **[C-13]**. D-R3-3 Option A is approved: a genuine `LOT_DRIFT` is an integrity incident and may stop batch processing for every organisation; the batch functions are not changed. The performance thresholds are approved: at p95, ≤ 25 % and ≤ 5 ms, and both must pass. The revision adds the incident procedure (`docs/reviews/milestone-7-stage-1-spec-revision-3.md` §11.1) and updates §8.7, §9.4 and §12 there. Implementation is not authorised.

**Owner position recorded (Stage 7.0, conditional approval):**

- The credit-lot architecture is approved in principle.
- The revised Stage 7.1 scope, including the refund, dispute and reconciliation rewrites, is approved in principle.
- Implementation authorisation depends on this specification.
- ADR 0006 stays **Proposed — Awaiting Owner Approval**.

**Evidence base.** Every table, column and function named here was read at `612289e`. The migration numbers are given in brackets. Revision 2 re-read them at `4a8eef3`: they are unchanged.

- Migrations: 0100, 0400, 0500, 0600, 1700, 1800, 2700, 2900.
- Test files that read the balance columns.
- Revision 2 also read the Supabase CLI source at the exact version locked in `package-lock.json` (`supabase` **3.6.0**, tag `v3.6.0`, commit `24b49f2`):
  - `apps/cli/src/command-internal/migration-apply.ts`;
  - `db-connection.service.ts`;
  - `migration-apply.unit.test.ts`.

  §5.1 gives the findings.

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
- ADR 0006 §4 needs this amendment before acceptance (§12.4). **Revision 2:** the amendment has now been made in the ADR, which stays Proposed.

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
| `subscription_id`, `allowance_id` | uuid FK (`subscription_id` → `subscriptions`, `allowance_id` → `subscription_allowances`). `UNIQUE (allowance_id)`. A composite FK to the allowance is not available, so the ownership trigger below checks it **[C-5]** |
| `granted_at` | timestamptz NOT NULL |
| `expires_at` | timestamptz NULL (null = non-expiring). `CHECK (source <> 'subscription' or expires_at is not null)` |
| `granted`, `consumed`, `held`, `expired`, `restricted`, `revoked` | int NOT NULL, each `>= 0`. `CHECK (consumed + held + expired + restricted + revoked <= granted)` |
| `status` | `active`, `exhausted`, `expired`, `voided` |
| `created_by` | uuid NULL |
| `metadata` | jsonb NOT NULL default `'{}'` (provenance, §4) |
| `created_at`, `updated_at` | timestamptz |

**Other constraints and indexes:**

- `CHECK ((source = 'subscription') = (allowance_id is not null))`.
- `CHECK ((subscription_id is null) = (allowance_id is null))` **[C-5]**. A pool lot has neither; a subscription lot has both.
- Partial unique `(organisation_id) WHERE source = 'purchased_pool'`.
- Index `(organisation_id, expires_at NULLS LAST, granted_at, id) WHERE status = 'active'`.
- FK indexes on `organisation_id`, `subscription_id`, `allowance_id` (Stage 2 FK-index rule, test-enforced).

**Integrity trigger.** It refuses:

- `DELETE`;
- any change to `organisation_id`, `source`, `allowance_id`, `subscription_id`, `granted_at` or `expires_at`;
- any change to `granted` on a subscription lot;
- any **decrease** of `granted` on a pool lot.

A pool lot's `granted` grows with each later pack purchase or positive adjustment, exactly as `purchased_available` grows today. Revision 2 corrects revision 1, whose trigger forbade any change to `granted` and so would have refused the second purchase. Counters change only through the definer functions.

**Ownership trigger [C-5].** `BEFORE INSERT OR UPDATE`. Identity columns cannot change after insert, so in practice this runs on insert.

- **Subscription lot:** it reads the allowance `a` with `id = NEW.allowance_id` and raises `LOT_OWNERSHIP_MISMATCH` unless **both** hold:
  - `a.organisation_id = NEW.organisation_id`;
  - `a.subscription_id = NEW.subscription_id`.

  The subscription's own organisation then also matches. `subscription_allowances` already has the composite FK `(subscription_id, organisation_id) → subscriptions(id, organisation_id)` [0400], so `a`'s subscription belongs to `a`'s organisation, and therefore to `NEW.organisation_id`.
- **Pool lot:** it requires `subscription_id is null and allowance_id is null` (also enforced by the checks above).
- **Tests (7.1):**
  - a lot naming another organisation's allowance is rejected;
  - a lot naming the right allowance but a different subscription of the **same** organisation is rejected;
  - a pool lot with a subscription is rejected.
- **Same rule for reservations.** The backfill (§2.4) and the rewritten `app.hold_credit` set `credit_reservations.grant_id`. Q7 checks that the lot has the reservation's organisation and, for subscription reservations, the reservation's `allowance_id`.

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

> **Revision 3:** new reservations get their lot from trigger T-R (§4.2 there), not from a rewritten `app.hold_credit`. The backfill below is unchanged. See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

```
update credit_reservations r set grant_id =
  case when r.source = 'subscription' then (select g.id from credit_grants g where g.allowance_id = r.allowance_id)
       else (select g.id from credit_grants g where g.organisation_id = r.organisation_id and g.source = 'purchased_pool') end
where r.grant_id is null;
```

- Deterministic. The existing check `(source = 'subscription') = (allowance_id is not null)` makes it total.
- A purchased reservation has a pool lot only if its organisation has purchased ledger history (§1.2). Revision 1 asserted this. Revision 2 **proves it before any write** with precondition P5 (§8.1) **[C-3]**: every purchased reservation needs its own `reservation` ledger row with `source = 'purchased'`, and its organisation needs a `credit_balances` row. Exactly one pool lot then follows from the partial unique index and Q4. A missing balance row or missing history aborts the migration, and nothing is guessed.
- Then `ALTER COLUMN grant_id SET NOT NULL`.
- `credit_reservations` is not append-only (it has an `updated_at` trigger only), so this update is allowed and is part of the migration transaction.
- **Expected side effect (recorded in Stage 7.1, Correction 2.3-A).** Because the backfill is an `UPDATE`, the existing `credit_reservations_updated_at` trigger (`app.set_updated_at`) sets `updated_at` to the migration's transaction time on **every** reservation row. The trigger is not disabled or bypassed. R1 verifies this: all 23 fixture reservations carry the migration timestamp, and a fingerprint of every other reservation column (excluding only `grant_id` and `updated_at`) is identical before and after. For the refusal and failure runs (R1c, R3), the full fingerprint including `updated_at` must be unchanged, because the backfill never commits.

### 2.5 Dispute, refund and adjustment accounting: traced against M4 [C-4]

**Sources read in full** (revision 2):

- `public.record_dispute`, `app.dispute_hold`, `app.dispute_release` and `public.refund_purchase` [1800];
- `public.void_allowance_for_refund`, `app.expire_allowances`, `public.admin_adjust_credits`, `app.release_reservation_locked`, `app.consume_reservation_locked` and `app.allocate_current_allowance` [0600];
- `app.hold_credit` [1800].

A search of every `app.write_ledger` call confirms that each one passes a literal type and source. The only pairs written are:

| Source | Types written |
|---|---|
| `purchased` | `purchase_allocation`, `admin_adjustment`, `reservation`, `release`, `pif_generation`, `dispute_hold`, `dispute_release`, `refund` |
| `subscription` | `subscription_allocation`, `reservation`, `release`, `pif_generation`, `subscription_expiry`, `dispute_hold`, `dispute_release` |

P4 and P3 abort if any other pair exists.

**Pool lot formulas** (§2.2), over the organisation's `purchased` rows:

- `G = Σ+ purchase_allocation + Σ admin_adjustment where quantity > 0`;
- `V = −Σ refund − Σ admin_adjustment where quantity < 0`;
- `C = #pif_generation`;
- `H = Σ (held_after − held_before)`;
- `R = −Σ quantity` over `dispute_hold` and `dispute_release`;
- `rem = G − C − H − R − V`.

**General proof that `rem = Σ quantity`.**

1. `held_after = held_before` on every row except `reservation` (+1), `release` (−1) and `pif_generation` (−1). This was verified in each function above: the dispute, refund, admin and purchase rows pass the same held value twice.
2. Step 1 gives `H = #reservation − #release − #pif_generation`, so `C + H = #reservation − #release`.
3. `Σ quantity = Σ purchase_allocation + Σ admin_adjustment − #reservation + #release + 0·#pif_generation + Σ dispute_hold + Σ dispute_release + Σ refund`.
4. `G − V = Σ purchase_allocation + Σ admin_adjustment + Σ refund`.
5. `−R = Σ dispute_hold + Σ dispute_release`.
6. Combining 2–5 gives `Σ quantity = G − V − (C + H) − R = rem`. ∎

The `subscription` rows work the same way, with `expired = −Σ subscription_expiry` and `granted = Σ subscription_allocation`.

**Why the outcomes are identical, not only the totals.** Every M4 decision reads these inputs:

- `credit_balances.purchased_available`;
- the payment's `credits_granted`, `credits_clawed_back`, `refund_shortfall` and `credits_restricted`;
- `app.allowance_available(a)`.

In 7.1:

- the payment columns are not changed;
- `purchased_available` is still written, under the same balance lock, and always equals the pool lot's `rem` (Q3 at migration time; `reconcile_lots` and the property test afterwards);
- `allowance_available(a)` equals the subscription lot's `rem` (Q2).

So every `least(…)` and `greatest(…)` in `dispute_hold`, `dispute_release`, `refund_purchase` and `admin_adjust_credits` computes the same number, and writes the same ledger rows: same type, quantity, before and after values, key, `payment_id` and `stripe_object_id`. The only addition is `grant_id`. **The lot is a second record of the same deltas.**

**Dual-write rule for 7.1** (each rewritten function, in the same statement order and under the same locks):

| Existing change | Pool lot change | Subscription lot change |
|---|---|---|
| `purchased_available += n` (purchase, positive admin) | `granted += n` | – |
| `purchased_available −= n` (refund, dispute-lost removal, negative admin) | `revoked += n` | – |
| `purchased_available −= 1; purchased_held += 1` (reservation) | `held += 1` | allowance `held += 1` → lot `held += 1` |
| release | `held −= 1` | `held −= 1`, plus `expired += 1` if the allowance is not active or the period ended |
| consume | `held −= 1; consumed += 1` | same |
| `purchased_restricted ± n` / allowance `restricted ± n` | `restricted ± n` | `restricted ± n` |
| allowance `expired += n`, `status` | – | `expired += n`, same `status` |

Pool `status` is derived on every write: `exhausted` if `rem = held = restricted = 0`, otherwise `active`.

**Traced cases (pack credits).**

- Start state for D1, D6, D9 and D10: packs P (10) and Q (5), 3 credits used. Pool `G 15, C 3, H 0, R 0, V 0, rem 12`.
- Start state for D2, D4, D5, D7 and D8: 11 credits used, so `rem 4`.
- Each "after" column was computed from the function bodies above. The last column checks `rem` against the running `Σ quantity`.

| # | Event (function path) | Ledger rows written by M4 (type, quantity, key) | Payment columns after | Pool lot after (G/C/H/R/V → rem) | `rem = Σ quantity` |
|---|---|---|---|---|---|
| D1 | Dispute opened on Q, enough balance (`record_dispute` → `dispute_hold`): `unused = 5`, `hold = least(5, 12) = 5` | `dispute_hold −5`, `dispute_hold:{d}:{Q}` | Q `credits_restricted 5` | 15/3/0/5/0 → 7 | 12 − 5 = 7 ✔ |
| D2 | Dispute opened on P, not enough balance: `unused 10`, `hold = least(10, 4) = 4`, `not_held 6` (**audit row only**) | `dispute_hold −4` | P `credits_restricted 4` | 15/11/0/4/0 → 0 | 4 − 4 = 0 ✔ |
| D2′ | Same, but `rem 0`: `hold 0` | **No ledger row**; audit `held 0`, `used_or_reserved_not_held 10` | P `credits_restricted 0` | Unchanged | ✔ (no row, no change) |
| D3 | D2 then won (`dispute_release`, remove false): `n = 4` | `dispute_release +4`, `dispute_won:{d}:release:{P}` | P `credits_restricted 0` | 15/11/0/0/0 → 4 | 0 + 4 = 4 ✔ |
| D4 | D2 then lost (`dispute_release`, remove true): `n = 4`; `used = greatest(10 − 0 − 0 − 4, 0) = 6` | `dispute_release +4`, `…:release:{P}`; `refund −4`, `dispute_lost:{d}:remove:{P}` | P `clawed_back 4`, `refund_shortfall 6`, `credits_restricted 0`; audit `credit.refund_shortfall 6` | 15/11/0/0/4 → 0 | 0 + 4 − 4 = 0 ✔. The shortfall is **payment bookkeeping only** and does not touch the lot, as today |
| D5 | Lost with no prior open (`record_dispute`: `v_prev` null and state lost → `dispute_hold`, then `dispute_release(remove)`) | `dispute_hold −4`, `dispute_release +4`, `refund −4` | As D4 | As D4 | 4 − 4 + 4 − 4 = 0 ✔ |
| D6 | D1, then refund of Q for 5 credits while the dispute is open (`refund_purchase`): `release = least(5, 5) = 5`; `refundable = 5`; `remove = least(5, 5, 12) = 5` | `dispute_release +5`, `{key}:release`; `refund −5`, `{key}` (metadata `requested 5, shortfall 0`) | Q `credits_restricted 0`, `clawed_back 5` | 15/3/0/0/5 → 7 | 7 + 5 − 5 = 7 ✔ |
| D6′ | D1, then a partial refund of Q for 2, then lost: `release 2`; `remove = least(2, 5, 9) = 2`; on lost, `n = 3`, `used = greatest(5 − 2 − 0 − 3, 0) = 0` | `dispute_release +2`, `refund −2`; then `dispute_release +3`, `refund −3` | Q `clawed_back 5`, `shortfall 0`, `restricted 0` | 15/3/0/0/5 → 7 | ✔ |
| D7 | D4, then a refund of P for 10 (`refundable = 10 − 4 − 6 = 0`) | `refund 0`, `{key}` (a **zero-quantity row is still written**, metadata `requested 10, shortfall 0`) | P amounts updated; credits unchanged | Unchanged (`V += 0`) | ✔ The zero row maps to the pool and changes nothing |
| D8 | Refund of P for 10 with `rem 4` and no dispute: `remove = least(10, 10, 4) = 4`; `shortfall 6` | `refund −4` | P `clawed_back 4`, `shortfall 6`; audit shortfall | 15/11/0/0/4 → 0 | ✔ |
| D8′ | **M1 case**: packs A (5) and B (5), 5 used, refund A for 5: `remove = least(5, 5, 5) = 5` | `refund −5` | A `clawed_back 5` | 10/5/0/0/5 → 0 | ✔ Same as today. Per-payment lots would give 0 and a shortfall of 5 (D77) |
| D9 | D1, then admin +2 (`admin_adjust_credits`) | `admin_adjustment +2` (no payment) | Q unchanged (`credits_restricted 5`) | 17/3/0/5/0 → 9 | ✔. A later outcome releases exactly Q's `credits_restricted 5`, not the admin credits |
| D10 | Admin −q: refused with `INSUFFICIENT_CREDITS` if `purchased_available − q < 0` | `admin_adjustment −q` if allowed | – | `V += q` | ✔. The check reads `purchased_available = rem`, so the outcome is the same. Held and restricted credits can never be removed by an adjustment, today or in 7.1 |
| D11 | Held reservation during a dispute | `dispute_hold` takes `least(unused, purchased_available)`, and held credits are not in `purchased_available`; a later `release +1` returns to `rem`, not to `R` | – | `H` and `R` independent | ✔ |
| D12 | Duplicate webhook or second dispute (`record_dispute` returns `duplicate` / `review`) | None | None | Unchanged | ✔ |

**Traced cases (subscription credits).** Allowance `a`: `granted 5`, `consumed 1`, `held 1`, so `available 3`. The payment is the invoice whose period covers `a.period_start`.

| # | Event | Ledger rows (all with `allowance_id = a`) | Allowance and lot after (G/C/H/E/R, status) | Check |
|---|---|---|---|---|
| S1 | Dispute opened (`dispute_hold`, active allowances in the invoice's period) | `dispute_hold −3`, `dispute_hold:{d}:{a}` | 5/1/1/0/3, active; payment `credits_restricted 3` | `available 0 = 5 − 1 − 1 − 0 − 3` ✔ |
| S2 | S1 then won, still active | `dispute_release +3` | 5/1/1/0/0, active | ✔ |
| S3 | S1, then the period ends (`expire_allowances` expires only `available = 0`, `expired += 0`, status `expired`; **`restricted` 3 stays**), then won | `dispute_release +3`, then `subscription_expiry −3`, `dispute_won:{d}:expire:{a}` (because the status is not active) | 5/1/1/3/0, expired | ✔ |
| S4 | S1 then lost, still active | `dispute_release +3`, `subscription_expiry −3`, `dispute_lost:{d}:expire:{a}` | 5/1/1/3/0, **voided**; `paid_through` pulled back | ✔ |
| S5 | S3's expiry, then lost | As S3, with the lost keys | 5/1/1/3/0, stays **expired** (voided only if active) | ✔ |
| S6 | The held reservation is released after S4 or S5 | `release +1`, `subscription_expiry −1`, `{key}:expire` | 5/1/0/4/0 | ✔ |
| S7 | Subscription refund (`void_allowance_for_refund`) with no dispute | `subscription_expiry −3`, `{key}:{a}` (written **only if** `available > 0`) | 5/1/1/3/0, voided | ✔ |
| S8 | Void or lost when `available = 0` | **No ledger row**; status still becomes `voided` | Counters unchanged | P3 therefore checks status with audit rows, not ledger rows |
| S9 | Refund while a dispute is open (S1 then S7) | S7 expires the `available 0`, so no row; `restricted 3` stays; the later outcome releases 3 and expires 3 (status not active) | 5/1/1/3/0, voided | ✔ |

**Not attributed.** In D2 and D4 the M4 code does not know which pack the 11 used credits came from. It applies the D8 rules to whatever is in the pool, and the lot model does the same. This is the behaviour that D77 would change.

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

### 5.1 Supabase CLI transaction behaviour (established from source) [C-6]

**Execution method.** All three paths run every migration file through the same function, `applyMigrationFile` → `execMigrationBatch` (`apps/cli/src/command-internal/migration-apply.ts`, CLI 3.6.0):

- CI and the dry-run use `npx supabase start -x …` (`.github/workflows/ci.yml:51`, `soak.yml:55`);
- the local script `npm run db:reset` runs `supabase db reset`;
- a future hosted apply would use `supabase db push`.

**What the source shows:**

| Behaviour | Source (CLI 3.6.0) | Consequence for 3100 |
|---|---|---|
| A file's statements are sent as **one extended-protocol batch with a single final Sync**: "Statements batch inside an implicit transaction" | `execMigrationBatch` doc comment; `DbSession.execBatch` ("one extended-protocol batch with a single final Sync") | The whole file commits or fails as one unit |
| The `supabase_migrations.schema_migrations` insert (`INSERT_MIGRATION_VERSION`) is the **last operation of the same final batch** | `flushBatch(true)` pushes it into `operations` before `execBatch` | A failed 3100 leaves **no** history row, so the next start or reset retries it |
| A file containing `BEGIN`, `COMMIT`, `END`, `ABORT`, `START TRANSACTION` or `PREPARE TRANSACTION` switches to **sequential execution**. The history insert then runs **after** the file's own `COMMIT`, outside it | `hasTransactionControl` → `executeSequentially("ROLLBACK")` | 3100 must contain **no** transaction-control statement. Otherwise a crash between the file's `COMMIT` and the history insert would leave applied-but-unrecorded state |
| A file starting `-- pg-delta: transaction=false` runs every statement on its own | `transactionMode === "none"` | 3100 must not use that header |
| `CREATE INDEX CONCURRENTLY`, `DROP INDEX CONCURRENTLY`, `REINDEX … CONCURRENTLY`, `VACUUM`, `ALTER SYSTEM` and `CLUSTER` **flush the batch** and run outside any transaction, splitting the file | `isPipelineIncompatible`, `flushBatch(false)` | 3100 must contain none of these. A plain `CREATE INDEX` is fine |
| A top-level `LOCK TABLE` fails with **SQLSTATE 25P01** ("LOCK TABLE can only be used in transaction blocks"). The CLI's own hint says "the CLI adds none" (no explicit `BEGIN`) | `formatExecBatchError` (25P01 hint); unit test "recommends an authored BEGIN/COMMIT when LOCK TABLE needs a transaction block" | Revision 1's step 1 (top-level `lock table …`) **would fail**. Corrected below |
| `RESET ALL` runs before each file | `resetConnectionState` | Settings from earlier files do not leak in |

**Consequence for `SET LOCAL`.** PostgreSQL treats this implicit transaction as outside a transaction block, as the 25P01 above shows. A top-level `SET LOCAL` therefore draws the warning "can only be used in transaction blocks". Revision 2 does not rely on it.

**Corrected steps 0–1: one leading `DO` block.**

- Inside PL/pgSQL, `LOCK TABLE` is not top-level, so the 25P01 check does not apply.
- `set_config(name, value, true)` sets a value that lasts until the implicit transaction ends.
- The locks are held until the implicit transaction commits or aborts, which covers the whole file and the history insert.

```sql
do $$
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('statement_timeout', '120s', true);
  perform set_config('TimeZone', 'UTC', true);          -- stable fingerprint text (§8.2)
  lock table public.credit_balances, public.payments, public.subscription_allowances,
             public.credit_reservations, public.credit_transactions in exclusive mode;
end $$;
```

`LOCK TABLE` with a list acquires the locks in the order given. The order matches revision 1 and the runtime order (§11.3).

**Still to be confirmed empirically.** The dry-run's first check (R3-0, §10.4) runs exactly this, through `npx supabase start` with the CI flags. It must show:

- the locks in `pg_locks`, seen from a second session while a deliberately slow statement runs;
- `current_setting('lock_timeout')` = `5s` in a later statement of the same file;
- the timeout values reverting after the file;
- a forced failure leaving no history row.

If any of these differs from the source reading, 7.1 stops and the finding is reported before any other work.

### 5.2 Steps

> **Revision 3:** steps 9–12 are replaced (§7 there). Step 9 creates four lot triggers and replaces no credit-writing function. See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

| # | Step | Purpose |
|---|---|---|
| 0 | Inside the leading `DO` block: `set_config('lock_timeout','5s',true)`, `set_config('statement_timeout','120s',true)`, `set_config('TimeZone','UTC',true)` | Fail fast instead of queueing behind live traffic. `statement_timeout` applies **per statement**, so the file's total duration is measured separately (R5) |
| 1 | Same `DO` block: `lock table public.credit_balances, payments, subscription_allowances, credit_reservations, credit_transactions in exclusive mode`, in that order | `EXCLUSIVE` conflicts with `ROW SHARE`/`ROW EXCLUSIVE`. That blocks every `FOR UPDATE` on balances (all credit paths start with `app.lock_balance`) and every ledger insert, while still allowing plain reads. The balance table comes first, matching the runtime lock order |
| 2 | Column guard C0 and preconditions P1–P6, including P3a–c, P4b and P5a–e (§8.1); `raise exception` on failure | Refuse to migrate inconsistent data |
| 3 | Snapshot S (§8.2) into temporary tables `m7_pre`, `m7_ledger_pre` and `m7_ledger_pre_global` | The before state |
| 4 | Create the enum, `credit_grants`, indexes, integrity trigger, RLS policy and grants | Schema |
| 5 | Insert subscription lots (`… on conflict (allowance_id) do nothing`) | Data |
| 6 | Insert pooled lots (`… on conflict do nothing` on the partial unique index) | Data |
| 7 | Add `credit_reservations.grant_id`; backfill (§2.4); `set not null`; FK and index | Data |
| 8 | Add `credit_transactions.grant_id` (nullable, FK, index). `ADD COLUMN` without a default rewrites no row and fires no row trigger | Schema |
| 9 | `create or replace` the rewritten functions (§11), same signatures | Behaviour |
| 10 | `app.ledger_grant_id`; `reconcile_balances` v2 | Reconciliation |
| 11 | Postconditions Q1–Q8 and Q6b (§8.3) compared with S; `raise exception` on any difference | Prove conservation |
| 12 | Privileges: revoke from `public, anon, authenticated` on new functions; grant `select` on `credit_grants` to `authenticated` under the RLS policy | Security |

**Commit or roll back as a unit.** Steps 0–12 and the CLI's history insert all happen or none do (§5.1). No customer operation can interleave, because of step 1.

**Static checks on the 3100 file (7.1 acceptance).** A test reads the file and fails if it contains:

- a transaction-control statement;
- the `pg-delta: transaction=false` header;
- any statement that `isPipelineIncompatible` matches;
- a top-level `LOCK TABLE` or `SET LOCAL`.

At current scale this runs in seconds. B12's 5,000 organisations are measured in the dry-run (R5). There is no hosted database today. If one exists before 7.1 is applied there, the window and backups (D42) need separate owner approval.

---

## 6. Idempotency and safe retry

> **Revision 3:** the row "Concurrent credit operation during the migration" was incomplete: it held for data, not for code. R5 showed in-flight calls resuming with their 3000 bodies (§2 there). The corrected argument is §5 there, and the row "Rewritten runtime functions" no longer applies (§4.4 there). See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

| Situation | Behaviour |
|---|---|
| The migration tracker has already applied 3100 | Not run again (Supabase migration history) |
| Failure at any step, including a lock timeout | Whole transaction rolls back; the database is exactly as before; rerun is safe |
| Re-execution against a database that somehow has partial objects | Inserts are `on conflict do nothing`; the backfill only touches `grant_id is null`. Postconditions Q1–Q8 still must pass, so a partial or duplicate state cannot be accepted silently |
| Concurrent credit operation during the migration | Waits on the table lock (or the migration times out and rolls back). No operation can see half-migrated data |
| Rewritten runtime functions | Keep the existing idempotency keys and checks (`credit_transactions.idempotency_key` unique; `credit_reservations.idempotency_key` unique; `stripe_events`); a replay returns the original result |

---

## 7. Rollback and recovery

> **Revision 3:** steps 3–7 and "Why rollback is lossless" are replaced (§10 there). The rollback restores only the two reconciliation functions, because no credit-writing function is replaced. See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

**Rollback script** (`…3100_credit_lots.down.sql`, house rule since Stage 2), in one transaction. Under the house convention, a rollback script is **applied as a new forward migration** (see the header of `supabase/rollback/20261216003000_claim_head_of_line.down.sql`). So it goes through the same CLI path, and §5.1 applies to it in full:

- its locks and timeouts are taken in a leading `DO` block;
- it contains no transaction-control statement;
- its body and its history row commit or fail together;
- the static checks of §5.2 run on it too.

1. Take the same table locks as §5 step 1 (in the leading `DO` block).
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

### 8.1 Preconditions (all must return zero rows)

Each query runs inside the migration after the locks (§5.2 step 2). Any row raises an exception naming the query and up to 20 offending ids, and the whole file rolls back.

```sql
-- P1: no existing drift (existing function, all existing scopes)
select * from public.reconcile_balances();

-- P2: every subscription ledger row points at an allowance of the same organisation
select t.id from public.credit_transactions t
left join public.subscription_allowances a on a.id = t.allowance_id
where t.source = 'subscription' and (a.id is null or a.organisation_id <> t.organisation_id);
```

**P3: allowance counters against the historical ledger [C-2].**

- Revision 1 checked only `granted`, `consumed` and `expired`.
- P3a now also checks `held` and `restricted` **independently**, and `available` as a fifth identity.
- P3b fixes the shape of every ledger row. The C-4 proof (§2.5) relies on it.
- P3c checks each status against the facts that can produce it.

```sql
-- P3a: each counter equals its own ledger sum; exactly one allocation row per allowance
with l as (
  select t.allowance_id,
         count(*) filter (where t.type = 'subscription_allocation')                              as alloc_rows,
         coalesce(sum(t.quantity) filter (where t.type = 'subscription_allocation'), 0)          as granted,
         coalesce(sum(t.held_before - t.held_after) filter (where t.type = 'pif_generation'), 0) as consumed,
         coalesce(sum(t.held_after - t.held_before), 0)                                          as held,
         coalesce(-sum(t.quantity) filter (where t.type = 'subscription_expiry'), 0)             as expired,
         coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0) as restricted,
         coalesce(sum(t.quantity), 0)                                                            as available
  from public.credit_transactions t
  where t.source = 'subscription'
  group by t.allowance_id)
select a.id, a.status from public.subscription_allowances a
left join l on l.allowance_id = a.id
where l.allowance_id is null
   or l.alloc_rows <> 1
   or (a.granted, a.consumed, a.held, a.expired, a.restricted)
      is distinct from (l.granted, l.consumed, l.held, l.expired, l.restricted)
   or a.granted - a.consumed - a.held - a.expired - a.restricted <> l.available;

-- P3b: ledger row shapes (both sources): known (source, type) pairs only,
--      held moves only on reservation/release/pif_generation, fixed quantities there
select t.id from public.credit_transactions t
where (t.source::text, t.type::text) not in (
        ('purchased','purchase_allocation'), ('purchased','admin_adjustment'), ('purchased','reservation'),
        ('purchased','release'), ('purchased','pif_generation'), ('purchased','dispute_hold'),
        ('purchased','dispute_release'), ('purchased','refund'),
        ('subscription','subscription_allocation'), ('subscription','reservation'), ('subscription','release'),
        ('subscription','pif_generation'), ('subscription','subscription_expiry'),
        ('subscription','dispute_hold'), ('subscription','dispute_release'))
   or t.held_after - t.held_before <> case t.type when 'reservation' then 1
                                                   when 'release' then -1
                                                   when 'pif_generation' then -1 else 0 end
   or (t.type = 'reservation'    and t.quantity <> -1)
   or (t.type = 'release'        and t.quantity <>  1)
   or (t.type = 'pif_generation' and t.quantity <>  0)
   or (t.type in ('reservation','release','pif_generation') and t.reservation_id is null);

-- P3c: status is consistent with the events that set it
--   (i) a non-active allowance has nothing available (expire, void, dispute outcome and release-after-expiry
--       all expire the remainder; restricted may still be > 0 while a dispute is open, case S3)
select a.id from public.subscription_allowances a
where a.status <> 'active' and a.granted - a.consumed - a.held - a.expired - a.restricted <> 0
union all
--   (ii) 'expired' is set only by app.expire_allowances, which requires period_end <= app.now()
select a.id from public.subscription_allowances a
where a.status = 'expired' and a.period_end > app.now()
union all
--   (iii) 'voided' needs a void event that the M4 code itself would have applied to THIS allowance [C-8]
select a.id from public.subscription_allowances a
where a.status = 'voided' and not exists (
  select 1
  from public.payments p
  join public.audit_logs l
    on  l.organisation_id = a.organisation_id
    and l.actor_type      = 'stripe'
    and l.target_table    = 'payments'
    and (   (l.action = 'credit.allowance_voided' and l.metadata ->> 'payment_id' = p.id::text)
         or (l.action = 'credit.dispute_removed'  and l.target_id = p.id::text))
  where p.kind            = 'subscription_invoice'
    and p.organisation_id = a.organisation_id
    and p.subscription_id = a.subscription_id
    and a.period_start   >= p.period_start
    and a.period_start   <  p.period_end
    and (
      -- (α) ledger-corroborated: the expiry row the voiding function writes for THIS allowance and THIS event.
      --     Provenance = UNIQUE idempotency_key + type + payment + allowance; the FK proves the allowance
      --     existed. Timestamp equality is a consistency condition only, not proof of transaction identity [C-9, C-10]
      exists (
        select 1 from public.credit_transactions t
        where t.type            = 'subscription_expiry'
          and t.allowance_id    = a.id
          and t.payment_id      = p.id
          and t.organisation_id = a.organisation_id
          and t.created_at      = l.created_at
          and t.idempotency_key = case l.action
                when 'credit.allowance_voided' then l.target_id || ':' || a.id::text
                else 'dispute_lost:' || (l.metadata ->> 'stripe_dispute_id') || ':expire:' || a.id::text
              end)
      -- (β) audit-only (nothing was available at the void, case S8): the allowance's transaction started
      --     STRICTLY before the voiding transaction; equality (same transaction) is not accepted [C-9]
      or l.created_at > a.created_at))
union all
--   (iv) corroboration: a subscription_expiry row that names a payment must name one the code could have
--        used for that allowance (same organisation, invoice kind, same subscription, period covering it)
select t.id from public.credit_transactions t
join public.subscription_allowances a on a.id = t.allowance_id
left join public.payments p on p.id = t.payment_id
where t.type = 'subscription_expiry' and t.payment_id is not null
  and (   p.id is null
       or p.kind <> 'subscription_invoice'
       or p.organisation_id <> a.organisation_id
       or p.subscription_id is distinct from a.subscription_id
       or not (a.period_start >= p.period_start and a.period_start < p.period_end))
union all
--   (v) a voided allowance was never expired by app.expire_allowances: that function selects only 'active'
--       allowances and makes them 'expired', and no code path sets a non-active allowance to 'voided' or back
--       to 'active'. Its expiry row has the deterministic key 'expire:' || a.id. Order-independent [C-10]
select a.id from public.subscription_allowances a
where a.status = 'voided'
  and exists (select 1 from public.credit_transactions t
              where t.idempotency_key = 'expire:' || a.id::text);
```

**P3c (iii): evidence and proof [C-8].** Revision 2.1 re-read every code path that can set `status = 'voided'`. A search of all migrations finds exactly two, and exactly one writer of each audit action:

| Path | Voids | Audit row written (always, even when nothing was available) | Ledger row (only if available > 0) |
|---|---|---|---|
| `public.void_allowance_for_refund(p_payment_id, p_reason, p_key)` [0600, line 496]. In production it is called only by `public.record_charge_refund` [1700] for a **full** refund of a `subscription_invoice`, with `p_key = 'refund:' \|\| charge \|\| ':' \|\| amount_refunded_total`. Tests also call it directly | Every allowance with `subscription_id = v.subscription_id`, `status = 'active'` and `period_start ∈ [v.period_start, v.period_end)`. It raises `NOT_FOUND` unless `v.kind = 'subscription_invoice'` | `app.audit(v.organisation_id, null, 'stripe', 'credit.allowance_voided', 'payments', p_key, {payment_id: v.id, voided, reason})`. **`target_id` is the refund key, not the payment id**; the payment id is in `metadata.payment_id` | `subscription_expiry`, `payment_id = v.id`, key `p_key \|\| ':' \|\| a.id` |
| `app.dispute_release(p_payment, p_dispute, p_remove = true)` [1800, line 382], called by `public.record_dispute` for a **lost** dispute (with or without an earlier `open`) | Subscription branch only (`v.kind` is not `credit_pack`, so it is `subscription_invoice`): every allowance with `subscription_id = v.subscription_id` and `period_start ∈ [v.period_start, v.period_end)` that is still `active` | `app.audit(v.organisation_id, null, 'stripe', 'credit.dispute_removed', 'payments', v.id::text, {stripe_dispute_id, released, removed, used_not_reversed})`. The **same action is also written for lost pack disputes**, with a `credit_pack` payment | `subscription_expiry`, `payment_id = v.id`, key `'dispute_lost:' \|\| p_dispute \|\| ':expire:' \|\| a.id` |

**Revision 2's query was insufficient.** It accepted evidence that the code could not have produced for this allowance:

- **G1, organisation.** It never compared the payment's or the audit row's organisation with the allowance's. `payments.subscription_id` has a single-column FK to `subscriptions(id)` [0400], so nothing in the schema stops a payment of another organisation from naming this subscription.
- **G2, payment kind.** `credit.dispute_removed` is also written for lost **pack** disputes. Revision 2 relied only on `p.subscription_id` matching, and no constraint forces a pack payment's `subscription_id` to be null.
- **G3, timing.** An event recorded **before** the allowance existed was accepted. (Revision 2.1's fix for G3 is itself revised in 2.2: see "Timestamp boundary review" below.) The functions void only allowances that exist when they run. An allowance created later in the same period would have been `active` at the event and untouched by it. In normal operation this is unlikely, because invoice recording allocates the current allowance in the same transaction (`20261215001700_billing_stripe.sql:594`), but the data does not rule it out.
- **G4, event shape.** `credit.allowance_voided` was matched on `metadata.payment_id` alone, with no `target_table` or actor check.

**Why the revised check proves the allowance was legitimately voided** (the brief's points 1–7):

1. **The audit event identifies the correct payment.** It uses the field each writer actually fills: `metadata ->> 'payment_id'` for refunds, because their `target_id` holds the refund key, and `target_id` for lost disputes. Both also require `target_table = 'payments'`, `actor_type = 'stripe'` (both writers pass `'stripe'`) and `l.organisation_id = a.organisation_id`.
2. **The payment belongs to the allowance's subscription:** `p.subscription_id = a.subscription_id`, `p.organisation_id = a.organisation_id` and `p.kind = 'subscription_invoice'`. These are the same conditions the two functions use, the last being enforced by `NOT_FOUND` in one and the branch in the other.
3. **The allowance belongs to that same subscription and organisation:** `a.subscription_id` is the join key, and the composite FK `(subscription_id, organisation_id) → subscriptions(id, organisation_id)` [0400] fixes the allowance's organisation to the subscription's.
4. **The action matches the operation that voided it.** `credit.allowance_voided` has one writer (the refund void), and `credit.dispute_removed` restricted to invoice payments has one (the lost subscription dispute). `credit.dispute_released` (won) and `billing.review_required` (partial invoice refund, which voids nothing) are not accepted.
5. **An unrelated event cannot satisfy it.**
   - The period condition is **exactly** the selection clause the two functions loop over. So any event that passes is, by the code's own rule, an event that processed this allowance: not another allowance's, and not another payment period's.
   - The allowance must have existed when the event ran. Revision 2.2 establishes this by (α), the voiding function's own ledger row, or by (β), a strictly earlier creation timestamp. Revision 2.1's inference that "an earlier transaction always has an earlier timestamp" was wrong; see the review below.
   - The audit has no allowance id, so the period rule is the strongest correlation the recorded data allows. Where a ledger row exists, (iv) adds a per-allowance link: its `payment_id` must satisfy the same correlation.
6. **Both void routes are covered:** refund (`credit.allowance_voided`) and lost dispute (`credit.dispute_removed`), including a lost dispute with no earlier `open`.
7. **Historical voids without a ledger row (S8) still pass.** Both writers create the audit row unconditionally. (iii) needs no ledger row, and (iv) constrains only rows that exist.

**Not provable from the data:** that the allowance was `active` at the event. An allowance that was already `expired` would stay `expired`, not become `voided`, so an allowance that is now `voided` was active then. The negative fixture shows the remaining risk is only a deliberately written status.

**Timestamp boundary review (revision 2.2) [C-9].** This review covers the revision 2.1 condition `l.created_at >= a.created_at`.

*Definitions read:*

- `subscription_allowances.created_at`, `audit_logs.created_at` and `credit_transactions.created_at` are all `timestamptz not null default now()` [0400 lines 55, 253, 230].
- None of the inserts sets the column:
  - `app.allocate_current_allowance` [0600:156];
  - `app.audit` [0600:17];
  - `app.write_ledger` [0600:49].
- `now()` is the **transaction start** time, with microsecond resolution. It is not the test clock (`app.now()`), and it does not depend on statement or commit order.

| Question | Finding | Evidence |
|---|---|---|
| 1. Can a legitimate voiding transaction also create the allowance? | **No.** The only allowance insert is `app.allocate_current_allowance` [0600:156]. It is reached only through `ensure_allowance_locked` and `ensure_current_allowance`, whose callers are generation request and lease paths [0700:248, 370, 538; 2700:223], invoice recording [1700:512, 594], the credit summary [1800:167] and the wrappers [0600:176–347]. The void paths are `record_charge_refund` → `void_allowance_for_refund` [1700:383] and `record_dispute` → `dispute_hold` / `dispute_release` [1800:448, 454]. The superseded 1700 `record_dispute` → `record_charge_refund` [1700:442] belongs here too. The void paths call only `payment_for_charge` (a select), `lock_balance` (a `FOR UPDATE`), `write_ledger`, `audit` and `refresh_allowance_cache` (an update of `credit_balances`). The two sets do not intersect. The server calls each as one RPC, which is one transaction (`lib/payments/webhook.ts:447`, `:488`) | Code paths listed |
| 2. Could an audit row inserted first, then an allowance in the same transaction, satisfy `>=`? | **Yes, it would satisfy `>=`**, because both get the same `now()`. No M4–M6 code path produces it, so it cannot arise from legitimate history. It can arise only from SQL written directly with service-role or owner rights, or from a corrupted or restored database. Such an allowance is not covered by the event: the functions void only rows they select, and the audit row is written **after** their loop. Revision 2.1 would therefore accept a fabricated `voided` status here. **This is a genuine false-positive path, closed in 2.2** | `void_allowance_for_refund` writes its audit after the loop [0600:501]; `dispute_release` likewise [1800:393] |
| 3. Do the timestamps reliably separate transactions? | **No, for ordering.** They separate *distinct start instants* at microsecond resolution, but the start order is not the execution order. **Concrete legitimate counter-example:** void transaction V starts at t1 and is still before `lock_balance` (it runs `payment_for_charge` first). Allocation transaction B starts at t2 > t1, takes the balance lock first, inserts allowance `a` (`created_at = t2`) and commits. V then gets the lock, and its loop `select … for update` (a new snapshot per statement in a volatile PL/pgSQL function under READ COMMITTED) **sees and voids `a`**. Its audit row has `created_at = t1 < t2`. Revision 2.1 (`>=`) would **wrongly refuse this legitimate history**. A system-clock step backwards has the same effect. Equal start instants in two different transactions are possible but negligible | Lock order: both paths take `credit_balances` first; the window is the gap between V's start and its `lock_balance` |
| 4. Would a strict `>` reject legitimate cases? | **Alone, yes:** the counter-example in 3 (and equal instants). **Used only as the fallback (β) behind (α), only when nothing was available at the void.** In the counter-example, `a` was allocated just before V with `available = granted > 0`, so V wrote its expiry row and (α) accepts it. `>` then refuses a legitimate case only if all of these hold: (a) the 3 race, **and** (b) every credit of the newly allocated allowance consumed or held between B's commit and V's lock, **or** an equal or backwards clock **and** nothing available. The result is a **fail-safe refusal**: the migration aborts and names the allowance; it never accepts bad data. It is recorded as U10 and exercised by L8 | – |
| 5. Is there a more reliable ordering record? | **Yes, for every void that wrote a ledger row.** The voiding function writes `subscription_expiry` for **this** allowance (`allowance_id = a.id`), inside its loop over selected active allowances, in the same transaction as the audit row (`t.created_at = l.created_at`). The key embeds the event (`p_key \|\| ':' \|\| a.id`, or `'dispute_lost:' \|\| dispute \|\| ':expire:' \|\| a.id`), the row carries `payment_id = v.id`, and the row is append-only. `credit_transactions.allowance_id` has a **non-deferrable** FK to `subscription_allowances` [0400:222], so the allowance existed when the row was written. That is ordering without clocks. **Rejected alternatives:** `id` (random uuid); `change_history.id` (an identity, but it does not track allowances, ledger or audit [0400:360]); `updated_at` (also `now()`, and rewritten by later releases); `xmin` (assigned at first write, not commit, and lost on freeze or dump-restore); commit timestamps (`track_commit_timestamp` is not enabled). When **nothing** was available no row exists, so (β) is the only evidence the data contains | Definitions cited |
| 6. Did N10 cover the equality case? | **No.** N10c inserts the allowance in a *later* transaction (strictly greater timestamp), which both revisions reject. Equality was untested. **N10f is added** | §10.3 |

**Revised rule.** (α) **or** (β), as in the query above.

- Every legitimate void that expired at least one credit passes (α), whatever the clock and race order.
- Legitimate voids with nothing available (S8) pass (β), because their allowance was allocated in an earlier, sequential transaction.
- Equality is refused unless (α) holds. That requires the ledger row with the UNIQUE key that only the voiding code computes for this allowance and this event. Revision 2.3: timestamp equality is a consistency condition, not proof of the same transaction, and for lost disputes (α) proves processing, not voiding (see the (α) integrity review and check (v)).

**Dry-run fixtures must commit each step separately**, as the existing tests do (one RPC per step). A fixture script that wraps allocation and void in one transaction would create the very equality that (β) refuses.

**Condition (α) integrity review (revision 2.3) [C-10].**

*Definitions and code read:*

- **Tables [0400]:**
  - `credit_transactions`: `idempotency_key text not null unique` (line 227); `allowance_id` and `payment_id` with non-deferrable FKs (lines 222, 224); `created_at timestamptz not null default now()` (line 230); the trigger `credit_transactions_append_only` is `before update or delete` only (line 237);
  - `audit_logs`: no unique constraint on `(action, target_id)`; the trigger `audit_logs_append_only` is `before update` only (line 256);
  - all `created_at` columns are `timestamptz` with **no precision modifier**, so microsecond resolution (no `timestamptz(n)` exists in any migration).
- **Grants:** `service_role` gets `grant all` on all tables [0500:14]. Migration 2200 revokes only `update`, `delete` and `truncate` [2200:53]. **`insert` remains**, and no trigger forces `created_at = now()` on insert.
- **Every `subscription_expiry` writer and its key:**

| Writer | Key | `payment_id` |
|---|---|---|
| `app.expire_allowances` [0600] | `'expire:' \|\| a.id` | none |
| Release after expiry, `app.release_reservation_locked` [0600] | `p_key \|\| ':expire'` | none |
| `public.void_allowance_for_refund` [0600:494] | `p_key \|\| ':' \|\| a.id` | `v.id` |
| `app.dispute_release`, for both lost and won, at [1800:376] | `v_key \|\| ':expire:' \|\| a.id`, where `v_key = 'dispute_' \|\| (lost or won) \|\| ':' \|\| p_dispute` | `v.id` |

**A. Transaction identity**

| # | Question | Finding |
|---|---|---|
| A1 | Precision and type | `timestamptz`, microseconds, from `now()` = transaction start |
| A2 | Can two independent transactions have the same `now()`? | **Yes.** Two backends can start in the same microsecond, and a clock step can repeat a value. PostgreSQL gives no uniqueness guarantee |
| A3 | Does timestamp equality prove the same transaction? | **No.** It is a **necessary** condition for a legitimate pair: the function writes the expiry row inside its loop and the audit row after it, in one call and one transaction, so the values are always equal, and a dump/restore keeps them. It is **not sufficient**. The spec's earlier wording ("same transaction (same `now()`)") overstated this and is corrected here |
| A4 | Is the full combination enough provenance? | **Yes, for "this function processed this allowance for this event", within the trust model.** The key is UNIQUE across the whole ledger, so at most one row can ever carry it. The only code that produces a key ending in `':' \|\| a.id` with type `subscription_expiry` and a `payment_id` is the voiding function itself (table above). The key embeds the event's own identifier: the refund key `l.target_id`, or the dispute id from `l.metadata`. The row also has to match `payment_id = p.id`, `allowance_id = a.id` and the organisation. The release-after-expiry key ends in `':expire'` with no payment; `'expire:'` keys have no payment; `dispute_won` keys cannot equal a `dispute_lost` key. None can collide |
| A5 | Could an inserted or restored row satisfy (α) without the function? | **Restored:** a faithful restore copies the legitimate row with its values, so it is still genuine evidence. A partial restore can only remove evidence, which leads to a refusal. **Inserted:** yes, by a role with `insert` (service role or owner) writing a row with the exact key, matching ids and an explicit `created_at`. To pass P3 as a whole it must also keep the allowance counters (P3a), the row shape (P3b), the per-row arithmetic check and `reconcile_balances` consistent. That is deliberate forgery, which is the existing trust boundary (U9) |
| A6 | Do constraints prevent that? | Partly. UNIQUE prevents a **second** row with the key, and the FKs prevent references to missing allowances or payments. Nothing prevents a first forged insert by a privileged role |
| A7 | Is there a stronger proof independent of the transaction? | **The deterministic UNIQUE key is the strongest available.** No transaction id, commit timestamp or per-event sequence is stored (revision 2.2 review, Q5). Rejected: matching `payments.stripe_dispute_id` to the audit's dispute id. `record_dispute` **overwrites** that column when a later, new dispute opens on the same payment after an earlier one closed (`v_prev` is null for a new id, so the update runs), so a legitimate earlier lost dispute would fail |

**B. Key expressions, verified character by character**

| Path | Code writes | (α) compares | Match |
|---|---|---|---|
| Refund void | `app.write_ledger(…, 'subscription_expiry', 'subscription', -v_unused, …, p_key \|\| ':' \|\| a.id, a.id, p_payment => v.id, …)` [0600:494], with audit `app.audit(…, 'credit.allowance_voided', 'payments', p_key, jsonb_build_object('payment_id', v.id, …))` [0600:501] | `l.target_id \|\| ':' \|\| a.id::text`, with `t.payment_id = p.id` and `l.metadata ->> 'payment_id' = p.id::text` | ✔ `target_id` = `p_key`. `uuid → text` gives the same lowercase canonical form in PL/pgSQL concatenation and in `::text` |
| Lost dispute | `v_key := 'dispute_' \|\| 'lost' \|\| ':' \|\| p_dispute`; expiry key `v_key \|\| ':expire:' \|\| a.id` with `p_payment => v.id` [1800:376]; audit `'credit.dispute_removed', 'payments', v.id::text, jsonb_build_object('stripe_dispute_id', p_dispute, …)` [1800:393–396] | `'dispute_lost:' \|\| (l.metadata ->> 'stripe_dispute_id') \|\| ':expire:' \|\| a.id::text` | ✔ |
| B3: is `stripe_dispute_id` always present? | `jsonb_build_object` always writes the key. If `p_dispute` were null, the expiry key would be null and violate `idempotency_key not null`, so the transaction would fail and no row would persist. Every persisted lost-dispute expiry therefore has a non-null id equal to the metadata value | ✔ |
| B4: lost without an earlier open | `record_dispute` [1800]: `v_prev` null and state `lost` → `dispute_hold`, then `dispute_release(…, true)` in the same call, with the same `v_key` and audit | ✔ (L4 and fixture D5) |
| Superseded 1700 `record_dispute` (lost → `record_charge_refund` → refund void) | Refund-void key and `credit.allowance_voided` audit, as above | ✔ handled by the refund branch |
| B5 and B6: payment and allowance references | Both writers pass `p_payment => v.id` (the event's payment) and `a.id` (the loop's allowance). (α) requires `t.payment_id = p.id`, `t.allowance_id = a.id`, and `p` correlated to `a` by the code's own selection rule. Another allowance's row carries a different `a.id` in both the key and the column. Another payment's row carries a different `payment_id`, and its dispute or refund key differs | ✔ |

**C. Conclusion: Option 2, narrowly.**

The provenance of (α) is sufficient to prove that **the function processed this allowance for this event**, within the trust model, and timestamp equality is only a consistency condition. But **for the lost-dispute branch, "processed" is not "voided"**:

- `app.dispute_release` loops over the invoice's allowances **of any status**, and writes the `dispute_lost:…:expire:` row for any with `available > 0` after release.
- It sets `voided` **only if the allowance was still `active`** (S5: an already-expired allowance stays `expired`).
- So an allowance that was legitimately **expired**, then processed by a lost dispute, then had its status **written** to `voided` would pass (α). An expired allowance with a covering lost or refund event would likewise pass (β) after such a write.
- The refund branch has no such gap: `void_allowance_for_refund` selects only `active` allowances and voids each one it writes a row for.

**Correction (order-independent, existing data only): check (v).**

- A voided allowance must have **no** `'expire:' || a.id` ledger row.
- `app.expire_allowances` is the only writer of that key and the only code that sets `expired`.
- It selects only `active` allowances, and no code ever sets a non-`active` allowance to `voided` or back to `active`. The only status updates are `expire_allowances` → `expired` [0600:128], the refund void → `voided` (active only) [0600:496], and the lost dispute → `voided` (active only) [1800:382].
- So legitimate history can never violate (v), whatever the timestamps.

**Remaining limitation (U11).**

- If the allowance expired with **nothing available**, `expire_allowances` wrote no row (it writes only when unused > 0), so (v) cannot see it.
- This is the S3/S5 shape: the dispute had already restricted the credits.
- A later write of `expired` → `voided` then passes (α) or (β). The data holds no other trace of the earlier `expired` status: there is no expiry audit and no status history.
- **Effect if it occurs: the label only.** Both statuses are inactive. `available = 0` is required by P3c (i), and the counters are reproduced from the ledger by P3a. No code path behaves differently for `expired` and `voided` once inactive: the release-after-expiry and dispute-release branches test only `status <> 'active'`.
- So the migration cannot carry a wrong balance through this path, only a wrong status label. Detecting it would need the M4 functions to record more, which is out of scope and not proposed.

The conservative L8 treatment is unchanged.

**Reported, not required.** For each voided allowance the dry-run reports whether it is **ledger-corroborated** (a `subscription_expiry` row with key `l.target_id || ':' || a.id`, or `'dispute_lost:' || (l.metadata ->> 'stripe_dispute_id') || ':expire:' || a.id`) or **audit-only** (S8).

**Trust boundary.** `service_role` has `insert` on `audit_logs` (0500 grants all; 2200 revokes only `update`/`delete`/`truncate`). P3c checks that the recorded evidence is consistent. It cannot detect evidence forged by a compromised service-role key. That is outside this migration's threat model (U9).

**Coverage of voided allowances and dispute outcomes.** In each case the allowance's counters are reproduced by the ledger sums above (§2.5):

| Case | Ledger | What P3 checks |
|---|---|---|
| Voided by refund (S7) | `subscription_expiry` → `expired` | Status by (iii); ledger row by (iv) |
| Voided by a lost dispute (S4) | `dispute_hold`/`dispute_release` net 0 → `restricted 0`; `subscription_expiry` → `expired` | Status by (iii); ledger row by (iv) |
| Won on an inactive allowance (S3) | Release, then expiry | `restricted 0`, `expired n`; status stays `expired` with `available 0` by (i) |
| Dispute still open on an expired allowance | `restricted > 0`, `available 0` | Accepted by (i) |
| Void or lost with nothing available (S8) | No ledger row | Status proved by the audit row in (iii); (iv) does not apply |

**Clock caveat (ii).** `app.now()` is the test clock in tests and `now()` otherwise. A test database whose clock was moved backwards after an expiry would fail (ii). That is the intended outcome: the migration refuses, and the cause is reported.

```sql
-- P4: purchased ledger rows: the organisation has a balance row
select t.id from public.credit_transactions t
left join public.credit_balances b on b.organisation_id = t.organisation_id
where t.source = 'purchased' and b.organisation_id is null;

-- P4b: no purchased balance without purchased history (those credits would have no lot) [C-3]
select b.organisation_id from public.credit_balances b
where (b.purchased_available, b.purchased_held, b.purchased_restricted) <> (0, 0, 0)
  and not exists (select 1 from public.credit_transactions t
                  where t.organisation_id = b.organisation_id and t.source = 'purchased');
```

**P5: reservations [C-3].** It proves that every reservation, and every purchased reservation in particular, maps to exactly one future lot. The missing-balance and missing-history cases each abort by name.

```sql
-- P5a: subscription reservations: allowance exists and has the same organisation
select r.id from public.credit_reservations r
left join public.subscription_allowances a on a.id = r.allowance_id
where r.source = 'subscription' and (a.id is null or a.organisation_id <> r.organisation_id);

-- P5b: exactly one 'reservation' ledger row per reservation, matching organisation, source and allowance
select r.id from public.credit_reservations r
cross join lateral (
  select count(*) as n,
         count(*) filter (where t.organisation_id = r.organisation_id and t.source = r.source
                            and t.allowance_id is not distinct from r.allowance_id) as n_match
  from public.credit_transactions t
  where t.reservation_id = r.id and t.type = 'reservation') x
where x.n <> 1 or x.n_match <> 1;

-- P5c: settlement rows agree with status (consumed: one pif_generation, no release;
--      released: one release, no pif_generation; held: neither)
select r.id from public.credit_reservations r
cross join lateral (
  select count(*) filter (where t.type = 'pif_generation') as gen,
         count(*) filter (where t.type = 'release')        as rel
  from public.credit_transactions t where t.reservation_id = r.id) x
where (x.gen, x.rel) is distinct from (case r.status when 'consumed' then (1, 0)
                                                     when 'released' then (0, 1)
                                                     else (0, 0) end);

-- P5d (missing balance): every purchased reservation's organisation has a credit_balances row
select r.id from public.credit_reservations r
left join public.credit_balances b on b.organisation_id = r.organisation_id
where r.source = 'purchased' and b.organisation_id is null;

-- P5e (missing history): every purchased reservation's organisation has purchased history that granted
--      at least one credit, so its future pool lot exists and has granted >= 1
select r.id from public.credit_reservations r
where r.source = 'purchased'
  and not exists (select 1 from public.credit_transactions t
                  where t.organisation_id = r.organisation_id and t.source = 'purchased'
                    and (t.type = 'purchase_allocation' or (t.type = 'admin_adjustment' and t.quantity > 0)));
```

**Why "exactly one future pool lot" follows.**

- Step 6 inserts one pool lot for each organisation in `select distinct organisation_id from credit_transactions where source = 'purchased'`.
- The partial unique index `(organisation_id) where source = 'purchased_pool'` makes it at most one.
- P5b and P5e put every purchased reservation's organisation in that set, so it is at least one.
- Q4 and Q7 confirm this after the backfill.

Without P5d and P5e, a corrupted organisation (purchased reservation, no balance row or no granting row) would reach the backfill and fail `SET NOT NULL` with an unhelpful error, or receive a lot with `granted 0`. With them, the migration stops at step 2 and names the reservation.

```sql
-- P6: held reservations equal held counters
select b.organisation_id from public.credit_balances b
where b.purchased_held <> (select count(*) from public.credit_reservations r
                           where r.organisation_id = b.organisation_id and r.source = 'purchased' and r.status = 'held')
union all
select a.organisation_id from public.subscription_allowances a
where a.held <> (select count(*) from public.credit_reservations r where r.allowance_id = a.id and r.status = 'held');
```

### 8.2 Snapshot S (before) [C-1]

**Ledger fingerprint.** Revision 1 hashed only `id`, `quantity` and `held_after`. Revision 2 hashes **every column** of `credit_transactions` except the new `grant_id`:

- **Column-set guard (C0).** The fingerprint uses `to_jsonb(t)`, which includes every column automatically. To make sure no column is silently added, dropped or renamed between the code being written and the migration being run, C0 first compares the actual columns with the expected list of 19 and aborts on any difference.
- **NULL distinctions.** `to_jsonb` writes a SQL `NULL` as JSON `null`. That differs from the string `"null"`, from `""`, from `0` and from `{}`. A null `metadata`, `reason` or `pif_version_id` therefore cannot collide with a non-null value. (Revision 1's `||` concatenation turned any null operand into a null string, and `string_agg` then dropped it.)
- **Stable text.** `jsonb` stores keys in a canonical order and renders numbers, booleans and nested `metadata` deterministically. `timestamptz` values are rendered with the session time zone, which step 0 sets to `UTC` with `set_config(…, true)`, so the before and after text cannot differ by time zone.
- **Stable ordering.** Rows are aggregated `order by t.id` (uuid, unique, never updated), and organisations are keyed by `organisation_id`.
- **Hash.** SHA-256 (`sha256(bytea)`, built into PostgreSQL 11+) over the UTF-8 bytes, joined by newlines.
- **Scope.** Fingerprints are taken **per organisation** and **globally**, from `credit_transactions` itself. Rows of an organisation without a balance row are covered too; revision 1's join through `credit_balances` would have skipped them.
- **`grant_id` exclusion.** `to_jsonb(t) - 'grant_id'`. Before the migration the key does not exist, so `-` changes nothing. Afterwards it removes the new key. A separate check (Q6b) requires `grant_id` to be null on every pre-existing row.

```sql
-- C0: credit_transactions has exactly the expected columns (before grant_id is added)
select 1 where (select array_agg(column_name::text order by column_name::text collate "C")
                from information_schema.columns
                where table_schema = 'public' and table_name = 'credit_transactions')
   is distinct from array['actor_user_id','allowance_id','available_after','available_before','created_at',
                          'held_after','held_before','id','idempotency_key','metadata','organisation_id',
                          'payment_id','pif_version_id','quantity','reason','reservation_id','source',
                          'stripe_object_id','type'];

create temp table m7_ledger_pre on commit drop as
select t.organisation_id,
       count(*) as ledger_rows,
       encode(sha256(convert_to(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), 'UTF8')), 'hex')
         as ledger_fp
from public.credit_transactions t
group by t.organisation_id;

create temp table m7_ledger_pre_global on commit drop as
select count(*) as ledger_rows,
       encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), ''),
                                'UTF8')), 'hex') as ledger_fp
from public.credit_transactions t;

create temp table m7_pre on commit drop as
select o.id as organisation_id,
       b.purchased_available, b.purchased_held, b.purchased_restricted, b.allowance_available,
       coalesce((select sum(granted) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_granted,
       coalesce((select sum(consumed) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_consumed,
       coalesce((select sum(held) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_held,
       coalesce((select sum(expired) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_expired,
       coalesce((select sum(restricted) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_restricted,
       (select count(*) from public.subscription_allowances a where a.organisation_id = o.id) as alw_rows,
       (select count(*) from public.credit_reservations r where r.organisation_id = o.id) as res_rows
from public.organisations o join public.credit_balances b on b.organisation_id = o.id;
```

**Cost.** One sequential pass over the ledger for each fingerprint table. R5 measures it at B12 scale (§10.4). If it exceeds its budget there, the per-organisation table is computed from the same single pass, and the global value is derived from it in id order, with no change to what is hashed.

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
where (g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked, g.expires_at,
       g.organisation_id, g.subscription_id, g.status::text)
   is distinct from (a.granted, a.consumed, a.held, a.expired, a.restricted, 0, a.period_end,
       a.organisation_id, a.subscription_id, a.status::text);   -- ownership [C-5] and status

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

-- Q6: ledger untouched [C-1]: same row count and full-column fingerprint, per organisation and globally
select coalesce(p.organisation_id, n.organisation_id) from m7_ledger_pre p
full join (select t.organisation_id, count(*) as ledger_rows,
                  encode(sha256(convert_to(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), 'UTF8')), 'hex') as ledger_fp
           from public.credit_transactions t group by t.organisation_id) n
  on n.organisation_id = p.organisation_id
where (p.ledger_rows, p.ledger_fp) is distinct from (n.ledger_rows, n.ledger_fp)
union all
select null from m7_ledger_pre_global g
where (g.ledger_rows, g.ledger_fp) is distinct from (
  select count(*), encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), ''), 'UTF8')), 'hex')
  from public.credit_transactions t);

-- Q6b: no pre-existing ledger row gained a grant_id, and the only new column is grant_id
select t.id from public.credit_transactions t where t.grant_id is not null
union all
select null where (select array_agg(column_name::text order by column_name::text collate "C") from information_schema.columns
                   where table_schema = 'public' and table_name = 'credit_transactions')
   is distinct from array['actor_user_id','allowance_id','available_after','available_before','created_at',
                          'grant_id','held_after','held_before','id','idempotency_key','metadata','organisation_id',
                          'payment_id','pif_version_id','quantity','reason','reservation_id','source',
                          'stripe_object_id','type'];

-- Q7: every reservation has a lot of its own organisation; held counts match lot.held
select r.id from public.credit_reservations r left join public.credit_grants g on g.id = r.grant_id
where g.id is null or g.organisation_id <> r.organisation_id
   or (r.source = 'subscription' and g.allowance_id is distinct from r.allowance_id)   -- [C-5]
   or (r.source = 'purchased' and g.source <> 'purchased_pool')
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
| No ledger history changed or added | C0, Q6 and Q6b: identical row count and full-column SHA-256 fingerprint (all 19 columns, nulls preserved), per organisation and globally; no pre-existing row has `grant_id`; the migration writes no ledger rows |
| Conservation per lot | `CHECK (consumed + held + expired + restricted + revoked <= granted)`; Q8 ledger vs lot |
| No reservation lost or misattributed | Q7, and `grant_id NOT NULL` |
| Global totals | `Σ over orgs` of S equals `Σ` over lots of the same quantities; asserted in step 11 |
| After go-live | Daily `billing_ledger_check` (2900 fan-out) runs v2 and `reconcile_lots`; drift is audited, never repaired |

---

## 10. Representative database dry-run

### 10.1 What was and was not run

No dry-run was executed in this step. It would require creating the migration, which is not authorised. The local database was not running and was not started.

**Revision 2** ran no database either. The Supabase CLI behaviour in §5.1 comes from **reading its source** at the locked version, not from executing it. R3-0 is the first empirical confirmation.

The dry-run below is the **first task of Stage 7.1**. Its results are reported before any other 7.1 work is accepted.

### 10.2 Environment

- A throwaway local Supabase database at migration 3000 (`10f9128` schema), in the CI container or locally.
- It is started with the **same command CI uses**, `npx supabase start -x realtime,imgproxy,edge-runtime,logflare,vector,supavisor,studio,postgres-meta`, with the locked CLI 3.6.0.
- 3100 is then applied with `npx supabase migration up --local`. That command goes through the same `applyMigrationFile` path as `start` and `db reset` (§5.1).
- Every run records:
  - `npx supabase --version`;
  - `select version()`;
  - the host's CPU and memory.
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

**Dispute and refund matrix (revision 2) [C-4].**

- **Fixture I:** one organisation per pack case D1–D12 of §2.5.
- **Fixture J:** one organisation per subscription case S1–S9.
- Each is built through the existing functions (`record_dispute`, `refund_purchase`, `admin_adjust_credits`, `void_allowance_for_refund`, the test clock for period ends), with the start states given in §2.5.
- Expected stored state and lots are the "after" columns of those tables.
- D2′, D7, D12 and S8 must show **no** lot change from their prior state.
- D8′ must show the pooled outcome (`revoked 5`, `rem 0`).

**Negative precondition fixtures (revision 2) [C-2, C-3].**

- Each runs in its **own** throwaway database, rebuilt from 3000.
- Each is corrupted by direct SQL as the local superuser. Where an append-only or guard trigger would block the corruption, `set session_replication_role = replica` is used, **in the throwaway database only**.
- Each must be refused and leave the database unchanged (verified as in R3). The named check must report the corruption; the first check to fail in execution order is recorded in "R1c results and correction" below (Correction 2.3-A).

| Fixture | Corruption | Must abort at |
|---|---|---|
| N1 (missing balance) | Organisation with a held purchased reservation; its `credit_balances` row deleted | P5d (and P4) |
| N2 (missing history) | Purchased reservation and its `reservation` ledger row inserted for an organisation with no purchase or positive adjustment | P5e |
| N3 | Allowance `held` +1, with no reservation and no ledger row | P3a and P6 |
| N4 | Allowance `restricted` +1 and `expired` −1 (sum unchanged) | P3a (`restricted` and `expired` checked independently) |
| N5 | Allowance set to `voided` with no audit row | P3c (iii) |
| N6 | Allowance set to `expired` with `period_end` in the future | P3c (ii) |
| N7 | Ledger row `('subscription','refund')` inserted | P3b |
| N8 | Reservation `consumed` with its `pif_generation` row removed (replica mode) | P5c |
| N9 | Extra column added to `credit_transactions` | C0 |
| N10 (unrelated void evidence) [C-8] | Five variants, each in its own database. Each has one `voided` allowance `a` (subscription S, organisation X, available 0, so (i) passes), set by direct update, and one audit row that **passes the revision-2 query** but is not evidence that `a` was voided: **N10a** an invoice payment of organisation **Y** naming S, with a covering period, and a `credit.allowance_voided` row in Y; **N10b** a `credit_pack` payment of X with `subscription_id = S` and a covering period, and the `credit.dispute_removed` row a lost pack dispute writes; **N10c** a genuine full refund of a covering invoice through `record_charge_refund`, with `a` inserted (replica mode) **after** that event in the same period; **N10d** a `credit.allowance_voided` row with `metadata.payment_id` of a correct invoice, but `target_table = 'credit_balances'` and `actor_type = 'admin'`; **N10e** a correct covering invoice whose ledger row for `a` is `subscription_expiry` with `payment_id` of a **different** subscription's invoice; **N10f** (equality, revision 2.2) a correct covering invoice recorded in an earlier transaction, then **one** explicit transaction (`begin; … commit;` as the local superuser) that **first** inserts the `credit.allowance_voided` audit row (organisation X, `actor_type 'stripe'`, `target_table 'payments'`, `metadata.payment_id` = the invoice), **then** inserts allowance `a` for a covering period with `status 'voided'` and `expired = granted`, and writes no ledger row. So `l.created_at = a.created_at` | N10a–d and N10f: P3c (iii). N10e: P3c (iv). N10f: revision 2.1's `>=` accepts it and revision 2.2 refuses it, because (α) finds no ledger row and (β) needs strictly `>`; the dry-run records both results. |
| N10g (expired, then relabelled) [C-10] | Built through existing functions, each step committed separately: an allowance with credits left reaches its period end, and `expire_allowances` runs (writes `'expire:' \|\| a.id`, status `expired`). Then a lost dispute on the covering invoice runs (`credit.dispute_removed`; nothing left to expire, so no `dispute_lost` row). Then, by direct update, the status is set to `voided` | Revision 2.2 accepts it by (β), the event being later than the allowance. Revision 2.3 **refuses it by P3c (v)**. The dry-run records both results |
| N10h (documented limitation U11, expected **accepted**) [C-10] | As fixture J case S5: a dispute opened (all available restricted), the period ends (`expire_allowances` with nothing available, so **no** `expire:` row, status `expired`), the dispute is lost (`dispute_lost:…:expire:` row written, status stays `expired`). Then, by direct update, the status is set to `voided` | **Accepted** by (α), and (v) has nothing to see. Recorded as the known residual U11 with its label-only effect, so the limitation is shown by test and not only stated. The run fails if it is refused, so the documentation stays accurate | For each variant, the dry-run also runs revision 2's (iii) on the same data and records that it would have passed, which proves the gap |
| H (revision 1) | `purchased_available` +1 | P1 |

**R1c results and correction (Correction 2.3-A, owner decision Option A).**

The precondition checks run in file order (C0, P1, P2, P3a, P3b, P3c, P4, P4b, P5a–e, P6) inside one `DO` block, and the first check that reports rows aborts the migration. The "Must abort at" column above named the check each fixture was **designed** to exercise. For six fixtures, the corruption also breaks an invariant that an **earlier** check compares, so that earlier check aborts first. The fixtures are kept exactly as specified. Their corruptions, the SQL and the check order are not changed.

For every fixture, the R1c dry-run records:

- the check that aborted;
- every check that reports rows when run on its own against the corrupted data;
- whether the database was left unchanged after the refusal.

Evidence: `docs/reviews/evidence/milestone-7-stage-1-r1c.json`, produced by `tests/migration/r1c.test.ts`.

| Fixture | Named check (fires on its own) | **First failing check (actual)** | Why the earlier check correctly rejects it |
|---|---|---|---|
| N2 | P5e ✔ (P6 also fires) | **P1** `reconcile_balances` (scopes `purchased_available`, `purchased_held`) | The inserted `reservation` row has quantity −1 and held +1, but the organisation has no grant. The purchased ledger sums (−1 available, 1 held) no longer equal the stored balance (0, 0). P1 compares exactly these sums |
| N3 | P3a ✔ and P6 ✔ | **P1** (scopes `allowance_available`, `allowance_held`) | Stored `held` +1 with no ledger row: the allowance's held sum and its available sum (`granted − consumed − held − expired − restricted`) both differ from the ledger |
| N4 | P3a ✔ | **P1** (scope `allowance_restricted`) | Stored `restricted` +1 has no `dispute_hold` row, so the ledger's restricted sum differs. P1 checks `restricted` separately from `available`, which is unchanged because the total is unchanged |
| N8 | P5c ✔ | **P1** (scope `purchased_held`) | The deleted `pif_generation` row carried `held −1`. Without it, the ledger's purchased held sum is 1 against a stored 0 |
| N10c | P3c (iii) ✔ | **P3a** `allowance counters` | The allowance inserted after the refund has no `subscription_allocation` ledger row. P3a requires exactly one allocation row per allowance, matching its counters |
| N10f | P3c (iii) ✔ | **P3a** | Same as N10c: the allowance written in the same transaction as the audit row has no allocation row |

For all six fixtures:

- the CLI exits non-zero with `M7_CHECK_FAILED <check>`;
- the database is byte-identical before and after (as in R3): the schema dump of `public` and `app`, every function definition, the data fingerprints (ledger global and per organisation, balances, allowances, reservations including `updated_at`, payments, audit logs) and the migration history;
- `credit_grants`, the enum, both `grant_id` columns and `app.ledger_grant_id` are absent;
- no lock is left behind and no session is `idle in transaction`.

All other fixtures abort at the check named in the table. Notes:

- N1 aborts at P4, which the table names together with P5d, and P5d also fires on its own.
- N5 aborts at P3c part (iii), N6 at part (ii), N10a–d at part (iii), N10e at part (iv) and N10g at part (v).
- N10h is **accepted**, as U11 requires.

**Comparison of the voided-allowance check revisions** (run on the same corrupted data, recorded by R1c):

| Fixture | Rev 2 (iii) | Rev 2.1 (iii) `>=` | Rev 2.2 (iii) (α)/(β) | Rev 2.3 (iii)+(v) |
|---|---|---|---|---|
| N10a, N10b, N10c, N10d | accept | refuse | refuse | refuse |
| N10e | caught by (iv), not by (iii) or (v) in any revision | | | |
| N10f | accept | **accept** | **refuse** | refuse |
| N10g | accept | accept | **accept** | **refuse** (v) |
| N10h (U11) | accept | accept | accept | **accept** (expected) |

**Additional ledger-consistent fixtures (not part of the specified set).** These are recorded separately, as evidence that the named check is the first to fail once the corruption keeps the ledger sums consistent. They do not replace N2, N10c or N10f.

| Fixture | Difference from the specified fixture | First failing check |
|---|---|---|
| N2′ | The purchased reservation is `released`, with its `reservation` row (−1) and `release` row (+1), so the purchased sums still match the balance | **P5e** |
| N10c′ | The inserted allowance also gets a `subscription_allocation` (+5) row and a `subscription_expiry` (−5) row, with a key that is not the voiding function's and no payment | **P3c (iii)**. Rev 2 accepts; revs 2.1–2.3 refuse |
| N10f′ | As N10f, with the same two ledger rows written in the same transaction | **P3c (iii)**. Rev 2.1's `>=` accepts; revs 2.2–2.3 refuse |

N3, N4 and N8 have no ledger-consistent variant: they corrupt exactly the values P1 compares.

### 10.4 Runs and acceptance evidence

> **Revision 3:** R3 F4, R4 and R5 are amended and R5a is added (§9 there). Every run is repeated under Revision 3, with evidence in new `-rev3` files. The results recorded below and the existing evidence files belong to Revision 2.3 and are kept as they are. See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

Revision 2 extends R3 and R5 and adds R3-0, R1b and R1c.

| Run | Procedure | Acceptance evidence |
|---|---|---|
| R1: forward | Fixtures A–G → apply 3100 | C0 and P1–P6 pass; Q1–Q8 and Q6b return 0 rows; lots exactly as in §10.3 (11 lots: A 3, B 1, C 0, D 4, E 1, F 1, G 1); ledger fingerprints identical per organisation and globally |
| R1b: dispute matrix | Fixtures I and J → apply 3100 | As R1; every lot equals its §2.5 "after" column; every lot's `rem` equals `Σ quantity` of its ledger rows |
| R1c: refusals | Fixtures N1–N10 (N10a–g; N10h is the expected-accepted residual) and H, each in its own database → apply 3100 | Each aborts with the check named in §10.3; verification as in R3 |
| R1d: legitimate voids still pass [C-8] | Built only through existing functions, with synthetic ids: **L1** full refund via `record_charge_refund` with credits available (ledger row exists); **L2** the same with available 0 (audit only, S8); **L3** lost dispute after `open` on an active allowance (S4); **L4** lost dispute with no prior `open` and available 0; **L5** annual invoice covering several allocated allowances, refunded mid-year (all allocated ones voided by one event); **L6** a lost dispute on an already-expired allowance, which must stay `expired`, not `voided` (S5); **L7** (revision 2.2, race with credits available): two sessions. Session V runs `begin; select now();`. Session B then allocates the current allowance of an annual subscription (`ensure_current_allowance` with the test clock in a month not yet allocated) and commits. V then calls `record_charge_refund` for the annual invoice and commits. Result: `l.created_at < a.created_at`, with an expiry row. Each step is its own transaction (§8.1 note) → apply 3100 | P3c (i)–(iv) return 0 rows for L1–L7. L1, L3, L5 and L7 are accepted by (α) as ledger-corroborated; L2 and L4 by (β) as audit-only. **L7 would have been refused by revision 2.1's `>=`**, and the run records that. Migration completes as R1 |
| R1e: known fail-safe refusal [C-9] | **L8**: as L7, but between B's commit and V's call, five held reservations, made through the same hold path the existing credit tests use, leave the new allowance with `available 0`. V then voids with no ledger row, and `l.created_at < a.created_at`. Run separately → apply 3100 | **Refused** by P3c (iii), naming the allowance, with the database unchanged (as R3). This documents U10: legitimate history that the recorded data cannot prove. It needs an owner decision and is never accepted silently |
| R2: behaviour after | On the migrated data: commit A's held purchased reservation; release A's held P1 reservation; refund pack 10 with the dispute open; generate with D's k3; expire D's k3 by advancing the test clock | Each result equals the same operation on an **unmigrated** copy (run side by side): same return values, ledger rows (except `grant_id`), and balance columns |
| R3-0: CLI behaviour [C-6] | Apply a dry-run-only file containing the §5.1 `DO` block, then `select pg_sleep(5)`, then a statement reading `current_setting('lock_timeout')` into a `raise notice`, then a forced failure. A second `psql` session polls `pg_locks` ⋈ `pg_stat_activity` every 100 ms | The five `ExclusiveLock` table locks are held by the migration backend, in the listed order, until it ends. `lock_timeout` reads `5s` in the later statement. After the failure: no locks remain, there is no history row, and a new session sees the default timeouts. **Any difference from §5.1 stops 7.1 and is reported** |
| R3: atomicity [C-6] | On fixtures A–G at 3000, apply **dry-run copies** of 3100, each with one injected `do $$ begin raise exception 'M7_INJECTED_FAILURE_Fn'; end $$;`, through `npx supabase migration up --local`: **F1** after step 4 (enum, table, trigger and policy created); **F2** after steps 5–6 (lots inserted); **F3** after step 7 (reservation `grant_id` added, backfilled and `SET NOT NULL`); **F4** inside step 9, after the first rewritten function is replaced and before the last; **F5** after step 10 (`reconcile_balances` v2 created); **F6** a postcondition failure: before step 11, a lot counter is changed by +1 so that Q2 fails. Also fixture H (P1 failure). The production file contains no injection hook. A static test asserts that the string `M7_INJECTED` is absent from it | **Before and after each attempt, capture:** (a) `pg_dump --schema-only --schema=public --schema=app`; (b) `pg_get_functiondef` of every function in §11.1; (c) C0, the per-organisation and global ledger fingerprints, and the same SHA-256 over `to_jsonb` rows of `credit_balances`, `subscription_allowances`, `credit_reservations`, `payments` and `audit_logs`; (d) `select version from supabase_migrations.schema_migrations order by version`. **Required:** the CLI exits non-zero with `M7_INJECTED_FAILURE_Fn` (or the check name); (a)–(d) are byte-identical before and after; `to_regclass('public.credit_grants')` is null; type `credit_grant_source` is absent; neither `grant_id` column exists; no 3100 row exists; `pg_locks` shows no lock held by a migration backend; no session is `idle in transaction`. **Then** the unmodified 3100 is applied to the same database and R1's evidence must hold, which proves the retry is safe |
| R4: rollback | After R1/R2, apply the rollback script | Functions identical to 3000 (`pg_get_functiondef` diff empty); `reconcile_balances()` 0 rows; balances equal the R2 end state |
| R5: scale and locks [C-7] | **Data:** 5,000 organisations from the B12 harness with mixed histories (subscribers with 1–24 allowances, packs, held, consumed and released reservations, refunds, open, won and lost disputes, admin adjustments, free organisations with no billing). One informational run at 25,000 organisations for headroom. **Load:** during the apply, 20 sessions from the Stage 4 harness loop on `request_generation`, `grant_purchased_credits` and `refund_purchase` for random organisations. **Apply:** `time npx supabase migration up --local`, with `pg_stat_statements` reset just before. **Lock observer:** a second session samples `pg_locks` ⋈ `pg_stat_activity` every 100 ms. **Timeout probes**, each on a fresh copy: (i) a third session holds `select … from credit_balances … for update` open, then 3100 is applied; (ii) a dry-run copy with `statement_timeout` lowered to `50ms` | **Duration:** total wall clock (CLI), and per statement from `pg_stat_statements` (`calls`, `total_exec_time`, `rows`) for the file's statements, reported per step of §5.2. **Locks:** the time from the migration's start to holding all five locks; how long it waited (`granted = false`); the longest any load session waited; the number of load operations blocked. **Counts processed:** allowances → subscription lots; organisations → pool lots; reservations backfilled, by source and status; ledger rows fingerprinted; organisations snapshotted. Each is checked against the generator's expected numbers. **Timeouts:** probe (i) fails with SQLSTATE `55P03` after about 5 s, and probe (ii) with `57014`. Both leave the database unchanged, verified as in R3, and a later plain apply succeeds. Load sessions only wait, never fail because of the migration, and all complete after the commit. **Reconciliation:** before, P1–P6 and `reconcile_balances()` return 0 rows; after, Q1–Q8, Q6b, `reconcile_balances` v2, `reconcile_lots` and one `billing_ledger_check` run return 0 rows; global totals are equal. **Thresholds:** no single statement exceeds 30 s (25% of the 120 s budget). The total duration at 5,000 organisations is reported, with **no pass mark** set here: it informs the owner's maintenance-window decision (§5, D42). If a threshold is missed, 7.1 stops and reports |
| R6: full suite | `npm run test:db`, unit, e2e, chaos and lock-order tests on the migrated schema | Same pass count as the baseline (db 444, unit 371, e2e 28) with **no expected value edited** |

---

## 11. Compatibility

### 11.1 Functions

> **Revision 3:** this table is superseded (§4.1 and §6 there). No function in it is replaced except `public.reconcile_balances` (v2). `app.hold_credit` keeps its M4–M6 selection order. See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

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

> **Revision 3:** restated in §4.4 there. The pool lot is taken under the balance row, and a subscription lot after its allowance row, under the same balance lock. See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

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

> **Revision 3:** "rewritten primitives, dual-writing" is replaced by the four lot triggers (§4 there). See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

- The dry-run (§10) first, reported.
- Migration 3100 and its rollback script, as specified.
- Rewritten primitives (§11.1), dual-writing lots and the existing columns.
- `reconcile_balances` v2, `reconcile_lots`, `app.ledger_grant_id`.
- Tests:
  - lot invariants;
  - a property test (10,000 random operation sequences comparing lot state with the old-model state);
  - a 20-way race on 1 credit;
  - a concurrent refund, dispute and generation lock-order test;
  - migration tests R1–R5 (with R1b, R1c and R3-0) as automated tests;
  - the static checks on the 3100 and rollback files (§5.2);
  - the ownership-trigger tests (§2.1);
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

> **Revision 3:** adds R5a and the re-runs of §9 there. Item 5 now reads: the rollback restores the 3000 reconciliation functions and leaves every credit-writing function at its 3000 definition. See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

1. Dry-run R1–R6 (including R1b, R1c and R3-0) pass with the evidence in §10.4.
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
| Amendment of ADR 0006 §4 and Stage 7.0 report §6 to "pooled purchased lot in 7.1; per-payment lots per D77; no opening rows" | Approve the amendment as made | **Made in revision 2:** ADR §4, §7, §13 and §14 amended, with the ADR still Proposed; report §6 annotated as superseded; report Addendum 2 |
| Revision 2 corrections C-1 to C-7 | Approve | Your review conditions |
| D77 (later): per-payment purchase lots with FIFO attribution for **new** purchases only | Decide before Stage 7.7 | Behaviour change to D6/D8 application; the M4 wording is ambiguous |

### 12.5 Remaining technical uncertainties (revision 2)

> **Revision 3:** U12–U22 and owner decisions D-R3-1 and D-R3-2 are added (§12 there). See `docs/reviews/milestone-7-stage-1-spec-revision-3.md`.

| # | Uncertainty | How it is resolved | If it fails |
|---|---|---|---|
| U1 | The CLI transaction behaviour (§5.1) comes from source reading, not from execution. PostgreSQL's treatment of `LOCK TABLE` and `set_config(…, true)` inside a `DO` block in an extended-protocol implicit transaction is expected from PostgreSQL's documented rules, but not yet observed here | R3-0, first task of 7.1 | 7.1 stops. Options for the owner: an authored `BEGIN/COMMIT` (and accepting a non-atomic history insert, covered by §6 idempotency), or a different apply method |
| U2 | A future CLI upgrade (Dependabot, D53) could change batching | The §5.2 static checks and R3 run in CI on every change; a CLI bump in the 7.1 window needs R3-0 re-run | Pin the CLI until re-verified |
| U3 | Duration and lock-wait at scale are unknown | R5 | The owner's maintenance-window decision; batching would need a new specification, because the single-transaction guarantee would be lost |
| U4 | `pg_stat_statements` availability and naming in the local Supabase image | Checked at the start of R5 | Per-step timing from harness-only `raise notice` lines with `clock_timestamp()` |
| U5 | P3c (ii) depends on the test clock in test databases | Documented (§8.1) | The migration refuses; the cause is reported, and nothing is guessed |
| U11 | An allowance legitimately `expired` with nothing available, then covered by a lost-dispute or refund event, whose status is later **written** to `voided`, passes P3c. No trace of the earlier `expired` status exists in the data (§8.1, (α) integrity review). Timestamp equality in (α) is a consistency condition, not proof of transaction identity | N10h shows it | Label-only effect: inactive either way, `available 0`, counters from the ledger. Accepted as a documented residual unless the owner wants M4 to record status history, which is outside 7.1 |
| U10 | P3c (iii) (β) can refuse a legitimate audit-only void if the allocating transaction started at or after the voiding one (the race in the timestamp review) and nothing was available, or if the clock was equal or stepped back. The data holds no clock-independent order for that case | L8 shows the behaviour. On a real database the refusal names the allowance | The owner decides per case. Any correction is audited and outside the migration (§4). Nothing is guessed |
| U9 | P3c (iii) proves that the recorded evidence is consistent, not that it is authentic. `service_role` can insert `audit_logs` rows directly. The audit row carries no allowance id, so the correlation is the code's own period rule (exact), plus (α) or (β) and (iv). A forger able to write both the audit row and an exact-key ledger row also passes (α) | Accepted under the existing trust model (service role is server-only, §14 of CLAUDE.md). A stronger link (an allowance id in the void audit metadata) would be a change to M4 functions, which is outside 7.1 and is not proposed here | – |
| U6 | P3c (iii) relies on audit rows written since migration 0600. Audit rows are append-only, but a hosted database restored from a partial backup could lack them | Not applicable locally. Before any hosted apply, D42 and owner approval | The migration refuses rather than accepting an unexplained `voided` |
| U7 | `to_jsonb` text for `timestamptz` depends on `TimeZone`, which step 0 fixes to UTC inside the same transaction. Other settings (`DateStyle`, `extra_float_digits`) do not affect `jsonb` output for these column types (no float columns) | R1: before and after fingerprints equal; N9 and C0 | – |
| U8 | Per-payment attribution (D77) is out of scope. The M4 wording "the rest is not taken from other packs" (`docs/billing/stripe.md` §6) stays ambiguous | Owner decision D77 before 7.7 | – |

**Not done:** no implementation, migration, schema change, balance change, source or test change, Stripe call, Supabase change (hosted or local) or Vercel change. Revision 2 changed documentation only. It cloned the public Supabase CLI repository at `v3.6.0` into a temporary scratch directory to read it. Nothing from it was added to the repository.
