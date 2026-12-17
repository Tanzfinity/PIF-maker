# Milestone 7, Stage 7.4a: subscription change safety — specification

**Status: Specification — awaiting owner authorisation. Nothing implemented.**

This document is a specification only. It changes no application code, migration, test, database,
Stripe object, price, credit quantity, switch or billing rule. Stripe stays in test mode only.
Stage 7.4b (plan switching) is outside this specification. D7, D65, O3, O4, O5, O6 and T10 stay
open, and nothing here treats them as approved.

**Authorisation.** Owner instruction "AUTHORISATION: PREPARE STAGE 7.4a SPECIFICATION"
(2026-12-17). Approved decisions it relies on:

- **O1:** Stage 7.3b accepted and closed.
- **O2:** Stage 7.4 is split into 7.4a (this document) and 7.4b.
- **D76, option A:** the stored billing anchor is never moved or reset automatically when Stripe
  reports a change. The change is recorded and sent to review.

**Base.** Commit `932fff9` (migrations 0100–3600). Every statement about current behaviour below
was traced from the source at that commit (§1). The read-only Stage 7.4 assessment
(`docs/reviews/milestone-7-stage-4-assessment.md`) was not taken as given. Where this specification
departs from it, §1.4 says why.

---

## Contents

- §1 Current implementation (verified from source)
- §A Technical specification
- §B Database changes and migration design
- §C Application and webhook changes
- §D Audit events and review workflow
- §E Prorated and other non-standard invoices: payment handling
- §F Rollback and recovery
- §G Security and data-integrity assessment
- §H Focused test plan, including regressions
- §I Acceptance criteria
- §J Credit-lot architecture: confirmation
- §K Outstanding decisions, dependencies, sequence and concerns

---

## 1. Current implementation (verified from source)

### 1.1 Functions read, by their latest definition

| Function | Latest definition | Relevant behaviour |
|---|---|---|
| `public.sync_subscription` | 0600 (only definition) | Upserts on `stripe_subscription_id`. On conflict it overwrites `credit_product_id`, `status`, `interval`, `billing_cycle_anchor`, `current_period_start/end`, `cancel_at_period_end`, `canceled_at` and `credits_per_period` for the row's organisation. `entitlement_start` is set from the anchor on insert only. Then it calls `app.ensure_allowance_locked` |
| `app.upsert_payment` | 0600 | Inserts a payment with `ON CONFLICT DO NOTHING`. On conflict it returns the existing row found by session or invoice id, and refuses another organisation's row (`FORBIDDEN`) |
| `public.record_invoice_paid` | 1700 | Under the balance lock: upserts a `subscription_invoice` payment using the **stored** `credit_product_id`. Moves a pending or failed row to paid. Sets `paid_through = greatest(paid_through, line period_end)` and allocates |
| `public.record_payment_failed` | 0600 | Records a failed invoice payment with the stored product. No credit or `paid_through` change |
| `public.record_charge_refund` | 1700 | Finds the payment by PaymentIntent or charge. Pack: proportional clawback. Subscription invoice, full refund: `void_allowance_for_refund`. Partial: amount recorded and sent to review |
| `public.void_allowance_for_refund` | 0600 | Voids every active allowance of the subscription whose `period_start` lies in `[payment.period_start, payment.period_end)`, and **truncates** `paid_through` to `greatest(now, payment.period_start)` |
| `public.record_dispute` | 1800 | Open: `app.dispute_hold`. Won or lost: `app.dispute_release` |
| `app.dispute_hold` / `app.dispute_release` | 1800 | For invoices they act on the allowances in the same `[period_start, period_end)` window. A lost dispute also truncates `paid_through` |
| `public.link_payment_charge` | 1700 | Sets the PaymentIntent and charge only where they are still null |
| `app.payment_for_charge` | 1700 | Earliest payment with that PaymentIntent or charge |
| `public.record_billing_review` | 1700 | `billing.review_required` audit row, idempotent per object id |
| `public.known_stripe_payments` | 1700 | Session and invoice ids that already have a non-pending payment row (used by reconciliation) |
| `app.entitled_subscription` | 0600 | Newest `active`/`trialing` subscription with `paid_through > now` |
| `app.period_index_at`, `app.period_bounds` | 0600 | Monthly calendar counted from `billing_cycle_anchor` (also for annual) |
| `app.allocate_current_allowance` | 3300 | One allowance per `(subscription_id, period_index)`. Grants `credits_per_period` only if `period_start >= entitlement_start` and `period_start < paid_through`. **Returns early if that index already exists** |
| `app.expire_allowances` | 3300 | Expires by `expires_at` |
| `public.live_subscription_conflict` | 1700 | Duplicate live subscription check (D28) |

Constraints on `subscriptions` (0400): `stripe_subscription_id` unique; one live subscription per
organisation; `credits_per_period > 0`. On `subscription_allowances`:
`unique (subscription_id, period_index)`. On `payments`: `stripe_invoice_id` unique,
`stripe_checkout_session_id` unique, and a truncate guard (2200). RLS (0500): `subscriptions` can be
read by viewers of the organisation; `payments` by admins and owners. Writes go only through
SECURITY DEFINER functions.

### 1.2 Webhook and reconciliation (`lib/payments/webhook.ts`)

- **Events.** Every event is verified, then `begin_stripe_event` deduplicates it by event id.
  Outcome `needs_review` queues a staff alert.
- **`applySubscription`.** Re-reads the subscription from Stripe and attributes it to an
  organisation by the stored customer. It sends the subscription to review when:
  - it has more than one item or a quantity other than 1;
  - its price is not a `plan_` product;
  - another subscription of the organisation is still live (D28).

  Otherwise it calls `sync_subscription` with Stripe's `billing_cycle_anchor`, the item period and
  the cancel flags.
- **`applyInvoicePaid`.** Calls `applySubscription` first. It then:
  1. finds the invoice line whose price equals Stripe's **current** subscription price;
  2. with `taxMode = off`, sends the invoice to review **without writing a payment row** when the
     total differs from that price's `amount_minor`;
  3. otherwise calls `record_invoice_paid` and `link_payment_charge`, and sends an e-mail only when
     `billing_reason` is `subscription_create` or `subscription_cycle`.
- **`applyChargeRefund` and `applyDispute`.** An unknown payment of a known customer throws
  `PAYMENT_NOT_YET_RECORDED`, so Stripe retries the event.
- **Reconciliation.** `findUnreconciledPayments` lists paid invoices that have no payment row and
  re-applies them through `applyInvoicePaid`.
- **Portal v1** (`lib/payments/catalog.ts`). `subscription_update` is disabled; cancellation is at
  period end with `proration_behavior: 'none'`.

### 1.3 Defects found in the current code

Each defect below is traced from the source above. None has been reproduced by a test yet; the
tests in §H reproduce them first.

| # | Defect | Trace | Severity |
|---|---|---|---|
| C1 | **Anchor reset.** If Stripe resets the anchor (an API or dashboard update with `billing_cycle_anchor=now`, an interval change, some pause/resume flows), `sync_subscription` overwrites `billing_cycle_anchor`. `period_index_at` then restarts at 0, and indices 0..n already exist from the old calendar. `allocate_current_allowance` finds the index and returns early. **No allowance is granted for up to n periods.** Other dates give overlapping or skipped grants | 0600 `sync_subscription`; 3300 `allocate_current_allowance` | High |
| C2 | **Product overwrite.** A product change made outside the application (portal switching is disabled; only the Stripe dashboard or API can do it) overwrites `credit_product_id`, `interval` and `credits_per_period` without any record or review. The current allowance stays; the next period grants the new quantity | 0600 | High (unrecorded entitlement change) |
| C3 | **Prorated invoice not recorded.** A prorated or otherwise non-standard invoice (amount ≠ price) is sent to review without a payment row. Consequences: (a) reconciliation re-applies it on every run, because `known_stripe_payments` never knows it; (b) its refund or dispute finds no payment, and for a known customer throws `PAYMENT_NOT_YET_RECORDED` on every Stripe retry until Stripe gives up, so the refund is never recorded | 1700 webhook; `known_stripe_payments` | Medium |
| C4 | **Window logic would void another invoice's allowance.** If a non-standard invoice *were* recorded with its line period (as the assessment proposed), a full refund or lost dispute would void every allowance starting inside that window and truncate `paid_through`. That window may contain allowances paid by a different, regular invoice | 0600 `void_allowance_for_refund`; 1800 `dispute_hold/release` | High (if C3 is fixed naively) |
| C5 | **Price check uses the current price.** The invoice check compares against Stripe's **current** subscription price, not the stored product. After a product change made in Stripe, a full-price invoice for the new price passes the check, is recorded with the **stored** product id and extends `paid_through`. The customer is then granted the stored product's credits for the new product's price | webhook + 1700 | Medium |
| C6 | **Unknown price blocks status sync.** An existing subscription moved to a price that is not a plan is sent to review **before** any sync. Its status and cancellation changes are therefore not applied either | webhook | Low |

### 1.4 Departures from the Stage 7.4 assessment

| Assessment §4 | This specification | Reason |
|---|---|---|
| Product or price change: "record … and continue the sync" | **Record and hold**: stored product, interval, credits and anchor are kept; only non-protected fields sync | The instruction requires that protected state is never overwritten silently, and switching (D7/D65) is not approved. Continuing the sync would be unapproved plan switching |
| Record a non-standard invoice with its line period, grant nothing | Recorded and marked `billing_class = 'non_standard'`. Refund, dispute and void logic **does not touch allowances or `paid_through`** for such payments (C4) | Without this, a refund of a proration voids a regular period's credits |
| "The caller passes the stored anchor" | Comparison and hold happen **inside one SQL function under the balance lock**. The application never reads and re-passes stored state | The caller approach is a read-then-write race and still overwrites product and credits |
| No `sync_subscription` rewrite | Kept: `sync_subscription` is unchanged and still used when nothing protected differs | Same |
| — | The price check compares against the **stored** product (C5); a pending change blocks `paid_through` extension | New finding |

---

## A. Technical specification

### A.1 Terms

- **Protected subscription state.** On `public.subscriptions`: `credit_product_id` (which fixes
  the Stripe price, through the unique price link and the 3600 guard), `interval`,
  `billing_cycle_anchor`, `credits_per_period` and `entitlement_start`. These determine the
  credit calendar and quantity.
- **Non-protected state.** `status`, `current_period_start`, `current_period_end`,
  `cancel_at_period_end` and `canceled_at`. These follow Stripe as today.
- **Reported terms.** What Stripe reports when the subscription is re-read: the price (and the
  product it maps to, or none), that product's interval and credits, and `billing_cycle_anchor`.
- **Change.** A difference between a stored protected field and the reported value. Each changed
  field is recorded separately.
- **Pending change.** A recorded change with no resolution.
- **Regular invoice.** A paid subscription invoice for which **all** of these hold:
  1. no change is pending on the subscription;
  2. it has exactly one line for the subscription item, priced at the **stored** product's
     `stripe_price_id`;
  3. no line is a proration (`parent.subscription_item_details.proration = true` in the pinned API
     version; confirm against `STRIPE_API_VERSION` at implementation);
  4. its currency equals the product's currency;
  5. with `taxMode = off`, its total equals the stored product's `amount_minor`.

  Any other paid subscription invoice is **non-standard**.

### A.2 Behaviour

1. **Detect (requirement 1).** On every subscription read (webhook, the invoice path and the
   optional reconciliation), the server compares reported terms with stored terms in one SQL
   function under the organisation's balance lock and a row lock on the subscription. Detected:
   - **product:** the reported price maps to another plan;
   - **price:** the reported price maps to no plan;
   - **interval:** the reported product's interval differs;
   - **anchor:** `billing_cycle_anchor` differs at second precision;
   - **credit allowance:** the reported product's `credits` differ from `credits_per_period`.
2. **Record (requirement 2).** Each new difference is written once to the append-only
   `subscription_changes` history: stored and reported value, product keys, price id, Stripe event
   id, source and time. Repeated observations of the same unresolved difference add nothing.
3. **Preserve the anchor (requirement 3, D76-A).** `billing_cycle_anchor` and `entitlement_start`
   are never written after insert. There is no path in 7.4a that changes them, including a review
   resolution.
4. **No silent overwrite (requirement 4).** While a difference exists or a change is pending,
   protected fields keep their stored values. Non-protected fields keep syncing. When there is no
   difference and no pending change, the existing `sync_subscription` runs unchanged, and today's
   behaviour is preserved exactly.
5. **Review (requirement 5).** Every new change raises `billing.review_required` once (target: the
   change id) and queues one staff alert. The event outcome is `needs_review`. A pending change
   also stops `paid_through` from being extended (A.1, regular invoice, condition 1). No new
   period's credits are granted on terms nobody has reviewed, and credits already granted are not
   touched.
6. **Non-standard invoices (requirement 6, §E).** They are recorded as paid `payments` rows
   (`billing_class = 'non_standard'`, `credits_granted = 0`), linked to their PaymentIntent and
   charge, and reviewed once. They grant no credits and never move `paid_through`. Refunds and
   disputes find them and record money movements, but never void, hold or remove allowances, and
   never truncate `paid_through`.
7. **Legacy recognition (requirement 7).** Price recognition is still `product_for_stripe_price`,
   which ignores `sellable`. A legacy `plan_monthly` or `plan_annual` subscriber whose price and
   anchor do not change goes through the unchanged path and gets 5 credits per period. Nothing in
   7.4a moves, reprices or cancels a legacy subscriber.
8. **Idempotency and reconciliation (requirement 8).**
   - Event deduplication is unchanged.
   - Change rows are unique per `(subscription, fingerprint, occurrence)`; non-standard payments
     are unique by `stripe_invoice_id`.
   - Every function is safe to replay in any order.
   - Reconciliation stops re-applying non-standard invoices, because they now have rows (C3a).
   - `reconcile_balances` and `reconcile_lots` are unaffected: no ledger rows are written for
     non-standard payments.
9. **Isolation and security (requirement 9).** New tables carry `organisation_id` with RLS (admins
   and owners of the organisation may read; no API writes). They are append-only and
   truncate-guarded. New functions are SECURITY DEFINER with an empty `search_path`, executable
   only by `service_role`. §G covers the rest.

### A.3 Out of scope (7.4b or later)

- Accepting reported terms (any plan switch);
- top-ups;
- portal v2 (`subscription_update`);
- subscription schedules;
- customer notifications of changes (D73);
- an administrator resolution UI (the Platform Admin Console milestone);
- any Stripe object or configuration change.

7.4a adds **no** customer-facing behaviour, except where §C.4 notes it.

---

## B. Database changes and migration design

One forward migration, `supabase/migrations/20261217003700_subscription_change_safety.sql`, and a
guarded rollback, `supabase/rollback/20261217003700_subscription_change_safety.down.sql`.

- No enum is added. Text columns with CHECK constraints avoid the `ALTER TYPE … ADD VALUE`
  transaction restriction and keep the rollback simple.
- No existing row is updated: the new `payments` column has a constant default.

### B.1 Preconditions (raise `M7_4A_PRECONDITION`)

- These exist: `public.sync_subscription(uuid,text,text,public.subscription_status,timestamptz,timestamptz,timestamptz,boolean,timestamptz)`,
  `public.record_invoice_paid(uuid,text,text,timestamptz,timestamptz,jsonb)`,
  `public.void_allowance_for_refund(uuid,text,text)`, `app.dispute_hold(uuid,text)`,
  `app.dispute_release(uuid,text,boolean)`, `app.credit_products_price_guard()` (3600) and
  `app.reject_mutation()`, `app.reject_truncate()`.
- None of the new objects exists yet.
- Switches `credit_rollover` and `signup_credits` are off. The migration checks this and does not
  change them.
- The bodies of the four functions to be replaced (B.5) have the md5 recorded from 0600, 1700 and
  1800. If any differs, someone else changed them and the migration stops.

### B.2 New table `public.subscription_changes` (append-only)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid pk default `gen_random_uuid()` | |
| `organisation_id` | uuid not null | FK `(subscription_id, organisation_id)` → `subscriptions (id, organisation_id)` |
| `subscription_id` | uuid not null | |
| `stripe_subscription_id` | text not null | |
| `field` | text not null | check in (`product`, `price`, `interval`, `anchor`, `credits_per_period`) |
| `stored_value` | text not null | product key, interval, ISO anchor or integer, as text |
| `reported_value` | text | null when the reported price maps to no plan |
| `stored_product_key` | text not null | |
| `reported_price_id` | text not null | Stripe price id (an identifier, not customer data) |
| `reported_product_key` | text | null for an unknown price |
| `fingerprint` | text not null | `md5(field ‖ stored_value ‖ coalesce(reported_value, price:reported_price_id))` |
| `occurrence` | integer not null check (> 0) | 1 + earlier rows with the same fingerprint (computed under the lock) |
| `source` | text not null | check in (`webhook`, `invoice`, `reconciliation`) |
| `stripe_event_id` | text | null for reconciliation |
| `detected_at` | timestamptz not null default `now()` | |

- Unique `(subscription_id, fingerprint, occurrence)`.
- Indexes: `(organisation_id, detected_at desc)` and `(subscription_id)`.
- Triggers: `before update or delete … app.reject_mutation()`; `before truncate … app.reject_truncate()`.
- RLS enabled. `grant select … to authenticated`; policy `subscription_changes_select` using
  `app.has_org_role(organisation_id, 'admin')`, as for `payments`. No insert, update or delete
  grant to `anon`, `authenticated` or `service_role`. Writes go only through the functions below.

### B.3 New table `public.subscription_change_resolutions` (append-only)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid pk | |
| `change_id` | uuid not null **unique** | FK → `subscription_changes (id)` |
| `organisation_id` | uuid not null | must equal the change's (checked in the function) |
| `outcome` | text not null | check in (`stripe_reverted`, `subscription_ended`, `stored_terms_kept`) |
| `resolved_by` | uuid not null | a platform administrator (`app.is_platform_admin`) |
| `note` | text not null | check `char_length(trim(note)) between 3 and 500` |
| `resolved_at` | timestamptz not null default `now()` | |

- Check: `outcome <> 'stored_terms_kept'` unless the change's field is `anchor`. This is enforced
  in the function, because a CHECK constraint cannot read another table.
- Same append-only and truncate triggers, RLS and grants as B.2.

### B.4 New column on `public.payments`

- `billing_class text not null default 'regular'`, check in (`regular`, `non_standard`).
- `non_standard_reason text`, check: null when `regular`; one of `proration`,
  `price_not_stored_product`, `amount_mismatch`, `currency_mismatch`, `change_pending` and
  `multiple_or_missing_lines` otherwise.
- Check: `billing_class = 'regular' or (kind = 'subscription_invoice' and credits_granted = 0)`.

All existing rows become `regular`, which is correct. Every existing subscription-invoice row was
written by the regular path, and packs are always regular. The default is constant, so the column
is added without rewriting the table (PG 11+). RLS on `payments` is unchanged.

### B.5 Replaced functions (`create or replace`, same signatures)

Each new body is the **previous body unchanged** plus one guarded branch at a stated position. A
static test (H.1) proves it: removing the branch from the new body must give exactly the previous
body (whitespace-normalised).

| Function | Previous | Added branch |
|---|---|---|
| `public.record_invoice_paid` | 1700 | After the subscription is locked: if a change is pending (`app.subscription_change_pending(s.id)`), `raise 'CHANGE_PENDING'` (P0001). Defence in depth; the webhook checks first (§C) |
| `public.void_allowance_for_refund` | 0600 | After the idempotency check: if `v.billing_class = 'non_standard'`, set `status = 'refunded'` and `amount_refunded_minor = amount_total_minor`; write the `credit.allowance_voided` audit with `voided = 0` and `non_standard = true` (same key, so replays are duplicates); return `{voided: 0, duplicate: false, non_standard: true}`. No allowance or `paid_through` change |
| `app.dispute_hold` | 1800 | For `kind = 'subscription_invoice' and billing_class = 'non_standard'`: no allowance loop; audit `credit.dispute_hold` with `held = 0` and `non_standard = true`; return `{held: 0, not_held: 0, non_standard: true}` |
| `app.dispute_release` | 1800 | Same condition: no allowance loop and **no `paid_through` truncation**; `credits_restricted = 0` as today; audit with zeros and `non_standard = true` |

`record_charge_refund` (1700) and `record_dispute` (1800) are **not** replaced. Their payment
status, `amount_refunded_minor`, dispute state machine and review paths already apply to any
payment row. Only their calls into the three leaves above change behaviour, and only for
non-standard rows. `sync_subscription` is **not** replaced.

### B.6 New functions

All are `security definer set search_path = ''`, revoked from `public, anon, authenticated` and
granted to `service_role` only (except the `app.` helper, which nobody else needs).

1. **`app.subscription_change_pending(p_subscription uuid) returns boolean`** (stable). True if a
   change has no resolution. Used by B.5 and B.6.2.

2. **`public.observe_subscription(...) returns jsonb`**. Parameters: `p_org uuid`,
   `p_stripe_subscription_id text`, `p_price_id text`, `p_product_key text` (null if the price is
   no plan), `p_status`, `p_billing_cycle_anchor`, `p_current_period_start`,
   `p_current_period_end`, `p_cancel_at_period_end`, `p_canceled_at`, `p_source text` and
   `p_event_id text`. Steps:
   1. `app.lock_balance(p_org)`. Then select the subscription by `stripe_subscription_id`
      `for update`.
   2. **No row:**
      - if `p_product_key` is null, raise `UNKNOWN_PRODUCT` (the caller already reviews this
        case, as today);
      - otherwise call `public.sync_subscription(...)` unchanged, which performs today's insert,
        and return `{status: 'synced', created: true}`.
   3. **Row of another organisation:** `FORBIDDEN` (42501), as `sync_subscription` does.
   4. **Look up the reported product.** If `p_product_key` is given, read the row by key with
      `kind = 'subscription'`, without filtering on `active` or `sellable`.
   5. **Compute the differences** listed in A.2.1. An `anchor` difference whose fingerprint
      already has a `stored_terms_kept` resolution is ignored.
   6. **No difference and nothing pending:** call `sync_subscription(...)` with the reported
      values, which equal the stored ones for every protected field. Return
      `{status: 'synced', created: false, terms: <stored terms>}`.
   7. **A difference, or a change already pending:**
      - for each difference that has no unresolved row with the same fingerprint, insert a
        `subscription_changes` row with
        `occurrence = 1 + count(earlier rows with that fingerprint)`;
      - for each inserted row, write the audit entries `billing.subscription_change_detected`
        and `billing.review_required` (target `subscription_changes:<id>`);
      - update **only** `status`, `current_period_start`, `current_period_end`,
        `cancel_at_period_end` and `canceled_at`;
      - call `app.ensure_allowance_locked(p_org)`, as `sync_subscription` does;
      - return `{status: 'held', new_changes: [ids], pending: true, terms: <stored terms>}`.
   8. `<stored terms>` is `{product_key, stripe_price_id, amount_minor, currency, interval,
      credits_per_period}` of the stored product. The webhook uses it for classification (C5).

3. **`public.record_invoice_non_standard(...) returns jsonb`**. Parameters: `p_org`,
   `p_stripe_subscription_id`, `p_stripe_invoice_id`, `p_period_start`, `p_period_end`,
   `p_payment jsonb`, `p_billed_product_key text` (nullable) and `p_reason text` (one of the
   B.4 reasons). Steps:
   1. Take the balance lock; the subscription must exist for the organisation, otherwise
      `NOT_FOUND`, as in `record_invoice_paid`.
   2. Upsert the payment with `app.upsert_payment(p_org, 'subscription_invoice', 'paid', <billed
      product id or the stored product id>, s.id, null, invoice, payment, period_start,
      period_end)`. The product recorded is the one actually billed, for traceability.
   3. Then branch on the row:
      - **newly inserted, or existing with status `pending` or `failed`:** set `status = 'paid'`,
        `paid_at` and `amount_total_minor` as `record_invoice_paid` does; set
        `billing_class = 'non_standard'` and `non_standard_reason`;
      - **existing and already `regular` with any other status:** return
        `{status: 'duplicate', billing_class: 'regular'}`. An invoice already recorded as
        regular is never reclassified;
      - **existing and already non-standard:** return `{status: 'duplicate'}`.
   4. Never touch `paid_through`, `credits_granted`, allowances or the ledger.
   5. Audit `billing.non_standard_invoice` (ids, amounts, reason) and `billing.review_required`
      (target the payment id; idempotent).
   6. Return `{status: 'recorded', payment_id}`.

4. **`public.resolve_subscription_change(p_change uuid, p_admin uuid, p_outcome text, p_note text) returns jsonb`**.
   1. `app.is_platform_admin(p_admin)`, otherwise `FORBIDDEN`. N10 caveat in §G.
   2. Lock the balance of the change's organisation.
   3. Refuse `stored_terms_kept` unless `field = 'anchor'` (`OUTCOME_NOT_ALLOWED`).
   4. Refuse a second resolution: the unique `change_id` gives `ALREADY_RESOLVED`.
   5. Insert the resolution and audit `billing.subscription_change_resolved`.
   6. Change **no** subscription field. A non-standard payment stays non-standard. A regular
      invoice that arrives after resolution follows the normal rules (`docs/billing/stripe.md` §6
      gets a manual-adjustment note for staff).

5. **`public.pending_subscription_changes(p_org uuid default null) returns setof subscription_changes`**
   (service role only). Lets staff list open reviews.

### B.7 Postconditions (raise `M7_4A_POSTCONDITION`)

- Both tables exist with RLS enabled, the select policy, and the mutation and truncate triggers
  enabled.
- `anon` and `authenticated` have no execute right on any new or replaced function.
- No row exists in either new table.
- Every `payments` row is `regular`.
- `sync_subscription`'s md5 is unchanged.
- The function inventory differs from 3600 only by the five new and four replaced functions.
- Switches are off.

### B.8 Performance

- `observe_subscription` adds one indexed select and a comparison to each subscription event,
  which already holds the balance lock.
- `record_invoice_paid` adds one `exists` query.
- No query is added to credit consumption, holds or generation.
- The D-R3-4 relative thresholds are re-run (H.6).

---

## C. Application and webhook changes (`lib/payments/webhook.ts`; nothing else changes behaviour)

### C.1 Event context

`dispatch(event, deps)` passes `{ eventId: event.id, source: 'webhook' }` to the subscription and
invoice handlers. Reconciliation passes `{ eventId: null, source: 'reconciliation' }`. The handler
signatures gain an optional `ctx` with these defaults. Exported signatures stay compatible.

### C.2 `observeSubscription(id, deps, ctx)` (refactor of `applySubscription`)

1. Retrieve the subscription and attribute its organisation; check the items, as today.
2. `productKey = product_for_stripe_price(price)`. If it is null or not a `plan_` key, the
   behaviour depends on whether the subscription is already stored:
   - **not stored:** `review('price is not one of our plans')`, as today;
   - **stored:** `observe_subscription` with `p_product_key = null`. This records a `price`
     change, syncs non-protected fields (fixes C6) and returns `held`.
3. The duplicate check (`live_subscription_conflict`) is unchanged and still runs before any write.
4. Call `observe_subscription` (never `sync_subscription`).
5. Return `{ outcome, held, terms }`. `outcome` is `processed(org)` when the status is `synced`.
   When the status is `held`, `outcome` is:
   - `review('subscription terms changed in Stripe; stored terms kept', org)` if this call
     recorded a new change;
   - `processed(org, 'change pending review')` if the change was already pending, so no
     duplicate alert is raised.
6. The cancellation e-mails stay as today and still depend only on the non-protected fields.

`applySubscription(id, deps, ctx)` returns `observeSubscription(...).outcome`. The
`customer.subscription.*` events keep their current routing.

### C.3 `applyInvoicePaid(id, deps, ctx)`

1. Retrieve the invoice, as today; return early if it is not a subscription invoice or not paid.
2. Call `const o = await observeSubscription(subId, deps, { ...ctx, source: 'invoice' })`. If the
   outcome is `needs_review` **and** no subscription row exists (attribution, items, unknown new
   price, duplicate), return it, as today: no payment row. If the subscription is stored but held,
   continue to step 3.
3. `const cls = classifyInvoice(inv, o.terms, o.held, deps.taxMode)`. This is a **pure** exported
   function implementing A.1, returning `{ regular: true }` or `{ regular: false, reason }`. It
   reads only the stored terms, never Stripe's current price (fixes C5).
4. **Regular:** `record_invoice_paid`, `link_payment_charge`, e-mail; unchanged. If the database
   raises `CHANGE_PENDING` (the defence-in-depth case), fall through to step 5 with reason
   `change_pending`.
5. **Non-standard:**
   1. Call `record_invoice_non_standard` with:
      - the line period of the subscription line, or the invoice period if there is no such line;
      - the billed product key, if the line's price maps to a plan;
      - the reason.
   2. Call `link_payment_charge` (unchanged).
   3. Return `review('non-standard subscription invoice: <reason>', org)`.

   No customer e-mail is sent; the staff alert is queued as for every review.

### C.4 Unchanged, and the user-visible effects

- Refund and dispute handlers do not change. Non-standard payments now exist, so their refunds and
  disputes are recorded instead of retried (C3b).
- Reconciliation code does not change. `known_stripe_payments` now returns non-standard invoices,
  so they are not re-applied (C3a).
- Optional item **R-opt** (owner choice, §K): a reconciliation pass over
  `subscribed_organisations()` that re-reads each stored subscription and calls
  `observeSubscription` with source `reconciliation`. It catches a missed
  `customer.subscription.updated` event. It adds one Stripe read per live subscription per run,
  in test mode.
- `lib/payments/catalog.ts` (portal v1) does not change; `subscription_update` stays disabled.
- **User-visible effect:** none for a subscriber whose terms do not change. A subscriber with a
  pending change keeps the current period's credits. They receive no new period's credits until
  staff resolve the change, by design (A.2.5).

### C.5 Not changed

- Checkout (`checkout.ts`), pricing, catalogue, e-mail templates (no new customer template),
  credit pages, types and UI.
- `sync_stripe_prices`.
- Environment variables.

---

## D. Audit events and review workflow

### D.1 Audit actions (written with `app.audit`; identifiers only, never payload content)

| Action | Actor | Target | Details |
|---|---|---|---|
| `billing.subscription_change_detected` | `stripe` | `subscription_changes`, change id | field, stored and reported value, product keys, price id, source, event id |
| `billing.review_required` | `stripe` | `subscription_changes:<id>` | reason "subscription terms changed in Stripe; stored terms kept" |
| `billing.non_standard_invoice` | `stripe` | `payments`, payment id | invoice id, amount, reason, billed product key |
| `billing.review_required` | `stripe` | payment id | reason "non-standard subscription invoice: <reason>" |
| `credit.allowance_voided` (existing) | `stripe` | refund key | adds `non_standard: true`, `voided: 0` |
| `credit.dispute_hold` / `credit.dispute_released` / `credit.dispute_removed` (existing) | `stripe` | payment id | adds `non_standard: true`, zeros |
| `billing.subscription_change_resolved` | `admin` | change id | outcome, note, administrator id |

### D.2 Workflow

1. **Detection.**
   - A change row and the audit entries are written in the same transaction as the hold.
   - The event outcome is `needs_review`, so `alertReview` queues `billing_review_alert`
     (identifiers and reason only, D31).
   - Reconciliation records the same through `tally`, idempotently, since `record_billing_review`
     is unique per object.
2. **Triage (staff, outside the application in 7.4a).** Staff read `pending_subscription_changes()`
   and the Stripe dashboard (test mode), then choose one action:
   - **Revert in Stripe** to the stored price and anchor, then resolve the change as
     `stripe_reverted`. The next subscription read shows no difference, so normal sync resumes.
   - **End the subscription** (cancel in Stripe; refund under the provisional rules, D6). Resolve
     as `subscription_ended`.
   - **Anchor only (D76-A):** accept that the stored calendar continues. Resolve as
     `stored_terms_kept`. That fingerprint is never raised again or treated as pending. Credits
     follow the stored anchor; `paid_through` follows the paid regular invoices.
   - **Accepting a new product, interval or credit quantity is not possible in 7.4a.** It is plan
     switching (7.4b, D7/D65).
3. **Resolution.** Call `resolve_subscription_change` (service role, platform administrator id,
   note). It is append-only, one per change and audited. If the difference is still present after
   a `stripe_reverted` resolution, the next read records a new occurrence and raises a new review.
   Nothing is silently accepted.
4. **Non-standard payments.** They need no resolution row. The `billing.review_required` entry is
   the work item. Money movements are recorded automatically; credits are never adjusted
   automatically. If staff decide a customer should be compensated, they use the existing audited
   `admin_adjust_credits` (reason required). That is a separate decision, not part of the
   specification.
5. **Notification.** Customers get no automatic notice (D73 open). Staff contact customers
   manually.

---

## E. Prorated and other non-standard invoices: payment handling

| Case | Today | 7.4a |
|---|---|---|
| Proration invoice paid (upgrade or anchor reset made in Stripe) | Review, **no payment row**; reconciliation re-applies it every run | `payments` row: `paid`, `non_standard` (`proration`), `credits_granted = 0`, linked to PaymentIntent and charge, billed product recorded; one review; no `paid_through` or allowance change |
| Full-price invoice for a price other than the stored one (C5) | Recorded as regular with the **stored** product; extends `paid_through` | `non_standard` (`price_not_stored_product`); no extension |
| Regular-cycle invoice while a change is pending | Recorded; extends `paid_through` | `non_standard` (`change_pending`); no extension; held until review |
| Invoice first failed (`record_payment_failed`), later paid as non-standard | Review only | Existing failed row becomes `paid` and `non_standard` |
| Invoice already recorded as regular, re-delivered after a change appears | Duplicate | Duplicate. Never reclassified, and `paid_through` already reflects it |
| Full refund of a non-standard payment | `unknown_payment`; event retried until Stripe stops | Payment `refunded`, `amount_refunded_minor = total`; **no allowance voided, no `paid_through` truncation**; audited; refund e-mail with `credits_removed = 0` |
| Partial refund of a non-standard payment | As above | Existing partial path: amount recorded, `partially_refunded`, review |
| Dispute opened / won / lost on a non-standard payment | `unknown_payment` | Existing state machine; status `disputed`, then back on won; **no hold, release or removal of credits; no truncation**; audited; review on open |
| Refund or dispute arriving before the invoice event | Retried by Stripe (`PAYMENT_NOT_YET_RECORDED`) | Unchanged mechanism. Retries now succeed once the non-standard row is recorded, by webhook or reconciliation |

**Traceability.**

- Invoice → payment: `stripe_invoice_id`, unique.
- Payment → charge: `link_payment_charge`.
- Charge → refund or dispute: `app.payment_for_charge`, which matches PaymentIntent or charge.
  This is the existing path, so refunds and disputes always attach to the original payment.
- Each non-standard row also stores `subscription_id`, the line period and the billed product.

**Payments history.** The credits page already lists payments. A non-standard row shows as a paid
subscription payment. Whether to label it ("adjustment") is a presentation choice left for 7.4b or
D73. No UI change is specified.

---

## F. Rollback and recovery

### F.1 Order

Roll back the application first, then the database. The previous application calls
`sync_subscription`, `record_invoice_paid` and the refund and dispute functions, all of which
exist after a database rollback. The new application requires `observe_subscription` and
`record_invoice_non_standard`, so the database must not be rolled back while the new application
runs.

### F.2 Database rollback script (`…003700_subscription_change_safety.down.sql`)

1. `set lock_timeout '5s'`. Lock `subscriptions`, `payments` and both new tables in
   `share row exclusive` mode.
2. **Refuse** with `M7_4A_ROLLBACK_CHECK_FAILED`, before dropping anything, if any of these holds:
   - `subscription_changes` has any row (the history would be lost, and held subscriptions would
     be overwritten on their next event);
   - `subscription_change_resolutions` has any row;
   - any `payments` row is `non_standard` (dropping the column would make the 0600/1800 window
     logic apply to it on a later refund, which is defect C4).
3. Otherwise:
   - restore the four replaced functions to their exact previous bodies (copied from 0600, 1700
     and 1800);
   - drop the five new functions;
   - drop the two tables (triggers first);
   - drop the two `payments` columns and their checks.
4. Postcondition (`M7_4A_ROLLBACK_POSTCONDITION`): the schema and function inventory equal 3600's,
   which the migration harness verifies (H.5).

### F.3 Recovery once data exists

The rollback refuses by design. Recovery is forward-only:

- **Application fault:** revert the application and keep the database. The previous application
  still works: `record_invoice_paid` refuses only while a change is pending, and the old code then
  fails that event, which is retried. Prefer fixing forward.
- **Database fault:** a corrective forward migration. Changes and resolutions are never deleted,
  and resolutions are append-only, so the review history stays intact.
- **Held subscriptions:** staff resolve them (§D). No data repair is needed, because protected
  fields were never overwritten.
- **Non-standard payments:** stay recorded. Credit decisions go through audited
  `admin_adjust_credits`.

### F.4 Hosted databases

None. 7.4a is local and CI only. A hosted application needs separate authorisation, and a
migration of 3100–3700 in order.

---

## G. Security and data-integrity assessment

| Area | Assessment |
|---|---|
| Organisation isolation | Every new row carries `organisation_id`, the composite FK binds it to the subscription's organisation, and functions refuse another organisation's subscription (`FORBIDDEN`) |
| RLS | Both tables: RLS on; select for organisation admins and owners only, like `payments`; no write grants. Tests in H.4 cover cross-organisation reads and every write path by `anon` and `authenticated` |
| Privileges | New functions: SECURITY DEFINER, `search_path = ''`, `service_role` only. The SEC-L5 default (no PUBLIC execute) holds; the permission matrix test is extended |
| Append-only | Mutation and truncate triggers (`reject_mutation`, `reject_truncate`) fire for every role, owner included. Resolution is one row per change (unique) |
| Untrusted input | Stripe objects are re-read from Stripe by id (existing pattern). No payload content is stored, only ids, keys, amounts and timestamps. Reasons are fixed codes |
| Race conditions | Comparison, insert and partial update happen under `lock_balance(p_org)` plus `for update` on the subscription. Concurrent events for one subscription serialise. Occurrence numbering is race-free under the lock; the unique key backs it up |
| Silent overwrite | Impossible for protected fields after insert. The only writers are `sync_subscription`, called only when nothing differs, and its insert path. A static test asserts that the application never calls `sync_subscription` directly |
| Double grant | Non-standard payments write no ledger rows and never extend `paid_through`. `record_invoice_paid` refuses while a change is pending. The allocation key `(subscription_id, period_index)` is unchanged |
| Wrong void (C4) | Closed by the non-standard branches in the three leaf functions |
| Idempotency | Event table; payment unique by invoice; change fingerprint and occurrence; resolution unique; existing refund and dispute keys |
| Administrator trust (N10) | `resolve_subscription_change` trusts the passed administrator id, like `admin_adjust_credits`. It is only reachable with the service role. Until the admin console enforces `aal2` (Stage 1 helper), resolution is a staff-run server operation. N10/D74 stays open |
| Reconciliation | `reconcile_balances` and `reconcile_lots` are unaffected (no ledger change); `known_stripe_payments` now covers non-standard invoices |
| Fail-closed | Any unexpected difference holds protected state and stops new grants until review. It never grants more |
| Residual risk | A held subscriber gets no new period's credits until staff act. Mitigation: the review alert, and a new runbook entry for change reviews (added at implementation, alongside `docs/operations/jobs.md`) |

---

## H. Focused test plan (to be written first; failing runs before the fix are reported)

### H.1 Static (`tests/unit/migration-3700-static.test.ts`)

1. No `create or replace` except the four named functions; `sync_subscription` is untouched.
2. For each replaced function: the new body minus the marked branch equals the previous body.
3. No data-modifying statement on existing tables (insert, update, delete or truncate). Only
   `alter table payments add column`.
4. Revokes and grants as specified; RLS enabled; triggers present.
5. The rollback's refusal check precedes the first `drop`, and the rollback restores bodies
   identical to 0600, 1700 and 1800.
6. `lib/payments/webhook.ts` no longer calls `sync_subscription`.

### H.2 Database (`tests/integration/db/billing.test.ts`, new describe "Stage 7.4a")

Reproduce first. Each case runs against 3600 and must show the defect, then pass with 3700:

1. **C1, anchor reset after n periods:**
   - stored anchor unchanged;
   - one `anchor` change recorded;
   - the current and next periods' allowances follow the stored calendar;
   - no lost or doubled period across the next three renewals.
2. **C2, product change made in Stripe (Starter → Business):**
   - `credit_product_id`, `interval` and `credits_per_period` unchanged;
   - `product` and `credits_per_period` changes recorded;
   - non-protected status still syncs;
   - the next regular-cycle invoice is non-standard (`change_pending`), with no new allowance.
3. **C3, proration invoice:** non-standard row, `credits_granted = 0`, charge linked,
   `paid_through` unchanged, one review, and `known_stripe_payments` includes it.
4. **C4, full refund and lost dispute of a proration** whose window overlaps a regular period:
   - the regular period's allowance is not voided, held or removed;
   - `paid_through` is not truncated;
   - payment status and amounts are correct.
5. **C5:** a full-price invoice for a price other than the stored product's is non-standard.
6. **C6:** an unknown price on a stored subscription records a `price` change and still syncs a
   cancellation.
7. **Interval change** (legacy `plan_annual` → monthly price, recorded in Stripe): held, recorded,
   anchor kept.

Then:

8. **Idempotency:**
   - the same event replayed 3 times, the same difference from 2 different events, and 10
     concurrent observes give one change row and one review;
   - a non-standard invoice replayed, also concurrently, gives one payment row;
   - invoice and refund events out of order converge.
9. **Resolution rules:**
   - a non-admin is refused;
   - a second resolution is refused;
   - `stored_terms_kept` is refused for product, price, interval and credits, and allowed for an
     anchor change;
   - after `stored_terms_kept`, the same anchor difference is not raised again and nothing is
     pending, so regular invoices extend `paid_through`;
   - after `stripe_reverted` with the difference still present, a new occurrence and a new review
     are raised.
10. **Append-only:** update, delete and truncate are refused on both tables for `postgres`,
    `service_role` and `authenticated`.
11. **`record_invoice_paid`** raises `CHANGE_PENDING` when called directly while a change is
    pending.
12. **Failed then paid:** a failed row becomes paid and non-standard; a row already recorded as
    regular is never reclassified.

### H.3 Webhook and unit (`tests/unit/...`, fake Stripe)

13. `classifyInvoice`, table-driven: every A.1 condition and every reason; tax mode
    `stripe_tax` skips only the amount check.
14. The fake Stripe gains proration lines (`parent.subscription_item_details.proration`) and
    `billing_reason: 'subscription_update'`. Test fixtures only.
15. End-to-end through `handleStripeWebhook` for cases 1–7: outcome `needs_review`, one staff
    alert per change, no customer e-mail for non-standard invoices, renewal e-mail unchanged for
    regular ones.

### H.4 Security and isolation

16. Organisation B's administrator cannot read A's changes or resolutions. Viewers and editors of
    A cannot read them either (admin-only, like `payments`).
17. `anon` and `authenticated` cannot execute any new or replaced function (permission matrix).
18. `observe_subscription` with another organisation's subscription id gives `FORBIDDEN`, and
    nothing is written.

### H.5 Migration harness (`tests/migration/stage74a.test.ts`)

19. 3100–3600 `ref` vs `+3700` `db`: only the specified objects differ.
20. Rollback on an empty history restores the exact 3600 schema and function bodies; re-apply
    works.
21. Rollback refuses for each of the three data conditions (F.2.2). Afterwards, all objects
    are intact and no row is changed.

### H.6 Regression (must pass unchanged)

- Full `db`, `unit`, `migration` and `stripe` projects. In particular:
  - the 7.3a, 7.3b and 7.3c describes;
  - legacy renewal of 5 credits on `plan_monthly`;
  - tier renewals 5/10/20/40;
  - D6 full and partial refunds and D8 dispute hold, release and removal on **regular** invoices
    (unchanged results);
  - D28 duplicate subscriptions;
  - `reconcile_balances` and `reconcile_lots` clean;
  - LOT_DRIFT cases;
  - signup and rollover tests with the switches off.
- The contract test against stripe-mock.
- D-R3-4 performance: 22 measurements, same thresholds as Stage 7.2.
- E2E suite, production build, lint, typecheck and format.
- CI once on the implementation commit.

**Test-mode Stripe run (optional, separate authorisation).** Create a test-mode subscription,
upgrade it with proration in the dashboard, reset its anchor, refund the proration, and observe
the webhooks. This needs the `livemode:false` check first. It is not required for acceptance
unless the owner asks for it.

---

## I. Acceptance criteria

7.4a can be accepted only when all of the following hold:

1. Defects C1–C6 are reproduced by tests before the fix, and fixed afterwards. Both runs are
   reported.
2. No protected subscription field changes after insert in any test, except through the unchanged
   `sync_subscription` when Stripe and the stored values already agree.
3. Every reported change produces exactly one history row per distinct difference and occurrence,
   and exactly one review.
4. Every non-standard paid invoice has a payment row: `credits_granted = 0`, charge linked,
   `paid_through` unchanged. Its refunds and disputes are recorded against it without touching
   any allowance or `paid_through`.
5. Legacy and tier renewals, refunds, disputes, reconciliation and lot invariants give the same
   results as at 3600 (H.6, no expected value changed).
6. Organisation isolation, RLS, append-only and privilege tests pass. Static checks pass.
7. The rollback restores 3600 exactly on an empty history and refuses otherwise.
8. D-R3-4 performance passes. The full local suite and one CI run pass, and any first-attempt
   failure is reported.
9. No live Stripe object, hosted migration, deployment, price, credit quantity, switch or billing
   rule changes. Switches stay off.
10. An implementation report and an independent audit follow. Acceptance is the owner's.

---

## J. Credit-lot architecture: confirmation

**7.4a requires no change to the credit-lot architecture of Stages 7.1 and 7.2.** Specifically:

- **No changes to:** the lot tables, the five lot triggers (T-L2 included), `LOT_DRIFT`
  (`PL001`), `reconcile_lots`, `app.hold_credit` ordering (soonest-expiring first, purchased
  last), allocation keys, expiry, rollover, signup grants or the switches.
- **The ledger:** the new paths write no ledger rows. The replaced leaf functions write ledger rows
  only on their unchanged regular paths. The non-standard branches return before any ledger
  write.
- **Allowances:** `subscription_allowances` and `app.allocate_current_allowance` are unchanged.
  Keeping the stored anchor is what keeps the lot calendar consistent.
- **What changes:** only subscription and payment bookkeeping, through two new tables, one new
  `payments` column and four functions extended by a branch each.
- **7.4b:** its top-ups will need a new lot source (assessment §5, option (i)). That is outside
  7.4a.

---

## K. Outstanding decisions, dependencies, sequence and concerns

### K.1 Decisions and dependencies

| Item | Status | Effect on 7.4a |
|---|---|---|
| O1, O2, D76-A | Approved | Basis of this specification |
| **7.4a implementation authorisation** | Required | Nothing is implemented before it |
| R-opt (subscription reconciliation pass, C.4) | Owner choice | Recommended. It catches missed update events; one Stripe read per live subscription per run |
| D7, D65, O3, O4, O5, O6, T10 | Open | Block 7.4b only; 7.4a never treats them as approved |
| D73 (customer notifications of changes) | Open | Staff-only alerts in 7.4a |
| D6, D8 (provisional refund and dispute rules) | Provisional | Applied unchanged to regular payments |
| N10/D74 (admin id trust) | Open | Resolution only through the service role until the admin console |
| D30, D31, T1–T10, D-R3-5/S10/S11, live price re-approval | Open | Production blockers, unchanged |
| Platform Admin Console milestone | Not started | Needed for a resolution UI; 7.4a uses a server function |

### K.2 Recommended implementation sequence (after authorisation)

1. Fake Stripe proration fixtures (H.3.14). Then the reproduction tests H.2 1–7 against 3600,
   reporting the failures.
2. Migration 3700 and its rollback. Static tests H.1, then the migration harness H.5.
3. Webhook refactor (C.1–C.3) and `classifyInvoice` with its unit tests.
4. The remaining H.2 cases, H.3 and H.4.
5. The full regression (H.6) and D-R3-4.
6. Documentation:
   - `docs/billing/stripe.md` §6 and §8;
   - `docs/database/schema.md` (two new tables);
   - the runbook entry for change reviews;
   - the implementation report;
   - CLAUDE.md §20.
7. One CI run, then the report. Stop for the audit.

### K.3 Technical concerns for the owner

1. **Fail-closed holds credits.** A subscriber whose subscription is changed in Stripe stops
   receiving new period credits until staff resolve the change. This is deliberate. It needs a
   staff response time, and while D73 is open, manual customer contact.
2. **The anchor calendar can drift from Stripe's billing dates** after a `stored_terms_kept`
   resolution. Credits follow the original calendar, and entitlement still ends at the paid date.
   Near the end of a subscription, one stored-calendar period can begin before `paid_through` and
   end after it. It is granted in full, as today.
3. **No way to accept a plan change in 7.4a.** A product change made in Stripe can only be
   reverted or ended. Accepting one is 7.4b (D7/D65).
4. **Four existing functions are extended.** The static body-identity check (H.1.2) and the guarded
   rollback mitigate the risk, but the audit should review each branch.
5. **The proration line flag depends on the Stripe API version.** The A.1 rule reads
   `parent.subscription_item_details.proration`. It must be confirmed against the pinned
   `STRIPE_API_VERSION` at implementation, with a fixture captured from test mode if the owner
   authorises the optional run.
6. **Existing data.** No hosted data exists. Locally, existing `payments` rows default to
   `regular`, which is correct for every row written by today's code.
