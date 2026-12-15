# Subscription, credit and Stripe architecture

Status: **proposed, awaiting review** (2026-12-15).

## 1. Principles

1. Credits belong to the **organisation**, not the user. The user who acted is recorded on every ledger row.
2. There are two balances that never mix: **subscription allowance** (expires) and **purchased** (does not expire).
3. Every mutation is **one Postgres transaction** inside a `SECURITY DEFINER` function. That
   function locks the org's `credit_balances` row first (`SELECT … FOR UPDATE`), so all credit
   operations for one org are serialised. No mutation happens in TypeScript.
4. Every mutation takes an **idempotency key**. `credit_transactions.idempotency_key` is
   `UNIQUE`, so replaying the call returns the original result and changes nothing.
5. The ledger is **append-only**. A trigger rejects UPDATE and DELETE, and nobody is granted
   those privileges.
6. The frontend shows balances but never sends them. Stripe is the source of truth for
   payment. The database is the source of truth for credits.

## 2. Allowance periods: one model for monthly and annual

Stripe bills annual plans once a year, so Stripe invoices cannot drive monthly allocations.
Instead, both plans use the same calendar:

```
period k = [ anchor + k months , anchor + (k+1) months )      -- k = 0,1,2,…
```

`anchor` is the subscription's `billing_cycle_anchor`. Month arithmetic always counts from the
original anchor day, clamped to month end. 31 Jan gives 28/29 Feb, then 31 Mar. This matches how
Stripe advances monthly billing periods, so for monthly plans each allowance period equals the
billing period.

A period is **entitled** when all of these are true:

- `subscriptions.status` is `active`, or `trialing` if trials are ever enabled. `past_due` does
  **not** grant a new period. Credits already granted for the current period stay usable until
  that period ends.
- `period_start < subscriptions.paid_through`. `paid_through` is set only from a **paid invoice**
  (`invoice.paid`) to that invoice's period end. A monthly plan extends it by a month, an annual
  plan by a year.
- `period_start >= subscriptions.entitlement_start`.

### Allocation is lazy and idempotent, with cron as a backstop

`ensure_current_allowance(org_id)`:

1. Lock `credit_balances`.
2. Expire any `active` allowance whose `period_end <= now()`. Write `subscription_expiry` ledger
   rows for its unused credits (granted − consumed − held).
3. Compute k for `now()`. If the period is entitled and no row exists for `(subscription_id, k)`,
   insert a `subscription_allowances` row with `granted = 5` (configurable per plan). Write a
   `subscription_allocation` ledger row with idempotency key `alloc:{subscription_id}:{k}`.

This runs at the start of every credit operation and every balance read on the credits page. A
daily cron runs it for all subscribed orgs, so "new credits" emails and the admin view don't wait
for the user to log in. Because of the unique key `(subscription_id, period_index)`, a cron run, a
page load and a webhook racing each other still produce exactly one allocation.

`invoice.paid` also calls it, so a monthly renewal shows its new credits immediately.

**Consequences:**

- Annual subscribers get 12 periods × 5 credits = 60. Nothing is granted early.
- Unused allowance credits expire at period end. They never roll over.
- A monthly subscriber whose renewal fails gets no new allowance until the invoice is paid. Then
  `paid_through` moves forward and the current period is allocated on the next call.

## 3. Balances

| Store | Meaning |
|---|---|
| `subscription_allowances` (one row per org per period) | `granted`, `consumed`, `held`, `expired`. Check: `consumed + held + expired <= granted`. Available = `granted − consumed − held` while `status = 'active'` |
| `credit_balances` (one row per org) | `purchased_available`, `purchased_held` (both `>= 0`), plus a cached `allowance_available` for display. Doubles as the per-org **lock row** |

Balances are always recomputable from the ledger. A nightly reconciliation job checks
`credit_balances` against `SUM(credit_transactions)` and alerts on any drift. It never repairs
silently.

## 4. Generation lifecycle (reserve → commit or release)

The brief says "never deduct before generation is committed" and also "prevent concurrent
double use". So a credit is **held** first, then **consumed** only when the PDF is safely stored.

```
                 reserve_generation_credit()
  available ───────────────────────────────────► held
      ▲                                           │
      │ release_reservation()                     │ commit_generation()
      │ (job failed / timed out / cancelled)      ▼
      └──────────────────────────────────────  consumed  (ledger: pif_generation)
```

### `reserve_generation_credit(org_id, actor_id, pif_version_id, idempotency_key)`

1. Check that the actor is an org member with role `editor` or higher.
2. Lock `credit_balances`, then call `ensure_current_allowance`.
3. If the `pif_version` already has a **completed** document, return it. Downloading or
   regenerating an existing version costs nothing.
4. If a `held` reservation exists for this `pif_version`, return it. A partial unique index
   enforces one active reservation per version, so double-clicks and parallel tabs are covered.
5. Pick the source: the active allowance with `granted − consumed − held > 0` first, otherwise
   `purchased_available > 0`, otherwise return `INSUFFICIENT_CREDITS`. The UI then offers credit
   packs or a subscription.
6. Move one credit from available to held. Insert a `credit_reservations` row
   (`expires_at = now() + 30 min`), a `generation_jobs` row, and a `reservation` ledger row.

### `commit_generation(job_id, document_storage_path, sha256, idempotency_key)`

The worker calls this only after the PDF is uploaded. In one transaction it inserts the
`pif_documents` row for the generated PDF, sets the job to `succeeded`, moves the reservation from
`held` to `consumed` (allowance `held−1, consumed+1`, or `purchased_held−1`), and writes a
`pif_generation` ledger row. If this transaction fails after the upload, the orphaned file is
removed by the storage sweeper. The customer is never charged for a PDF they cannot see.

### `release_reservation(reservation_id, reason, idempotency_key)`

Called on job failure, timeout (the cron sweeper finds `expires_at < now()`) or user
cancellation. It moves held back to available and writes a `release` ledger row. Failed attempts
stay on `generation_jobs` with an error code. **Edge case:** if a subscription-sourced hold is
released after its allowance period has ended, the credit returns to the period and expires at
once, with a `subscription_expiry` row. The customer's retry then uses the current period. This
is the "don't accumulate" rule applied consistently.

A retry creates a new reservation. Because the failed one was released, the customer is charged
at most once per successful PDF.

## 5. Ledger (`credit_transactions`)

| Column | Notes |
|---|---|
| `id`, `created_at` | |
| `organisation_id`, `actor_user_id` (nullable for system/webhook) | |
| `type` | `subscription_allocation`, `subscription_expiry`*, `purchase_allocation`, `reservation`, `release`, `pif_generation`, `refund`, `admin_adjustment` |
| `source` | `subscription` or `purchased` |
| `quantity` | Signed change to **available** (reservation −1, release +1, generation 0, allocation +n, expiry −n, refund −n) |
| `available_before/after`, `held_before/after` | For that source |
| `allowance_id`, `reservation_id`, `pif_version_id`, `payment_id`, `stripe_object_id` | As applicable |
| `idempotency_key` | `UNIQUE NOT NULL` |
| `reason` | Required (CHECK) for `admin_adjustment` and `refund` |

\* `subscription_expiry` is added beyond the brief's list. Without it, credits that expire would
vanish from the ledger and balances could not be rebuilt from history.

## 6. Purchased credits

- Granted only by the webhook path (§7), never by the success page. The success page just polls
  `credit_balances`.
- Never touched by subscription cancellation, expiry or plan change.
- Refunds: `refund_purchase(payment_id, credits_to_remove, reason, key)` removes
  `min(credits_to_remove, purchased_available)`. If the customer has already used them, the
  balance is **not** made negative. The shortfall is recorded on the payment and flagged for
  admin review. (Partial refunds of packs are a business-policy question. See open decisions.)

## 7. Stripe integration

### Objects

- One Stripe **Customer per organisation** (`organisations.stripe_customer_id`), created lazily
  at the first checkout.
- Products and prices are created in the Stripe dashboard or by a script. Price IDs go into env.
  Six prices: monthly £2, annual £18, packs 1/5/10/25.
- Checkout `mode=subscription` for plans and `mode=payment` for packs. The client sends only a
  **product key** (`credits_5`). The server looks up the price ID and credit quantity from config.
  `client_reference_id = organisation_id`. Metadata carries `organisation_id`, `product_key` and
  `initiated_by`.
- Customer Portal handles card updates, invoices and **cancel at period end**.
- An org can hold only one non-terminal subscription at a time. Checkout creation refuses if one
  exists and points to the Portal.

### Webhook route `/api/stripe/webhook`

1. Read the **raw body** (`await req.text()`) and verify it with `stripe.webhooks.constructEvent`
   and the endpoint secret. Return 400 on failure.
2. `INSERT INTO stripe_events (id, type, payload, …) ON CONFLICT (id) DO NOTHING`. If the event
   was already `processed`, return 200 immediately.
3. **Fetch-on-event**: for subscription and invoice events, retrieve the current object from the
   Stripe API instead of trusting the event payload. Stripe does not guarantee event order, so
   this makes processing order-independent.
4. Dispatch to a handler. Every handler's DB write is an idempotent SQL function keyed on Stripe
   object IDs. Mark the event `processed`, or `failed` with the error, and return 500 so Stripe
   retries.
5. Pin the Stripe API version in code and in the webhook endpoint configuration. Newer API
   versions moved the invoice→subscription link under `invoice.parent.subscription_details`, so
   handlers read it through one helper.

| Event | Action |
|---|---|
| `checkout.session.completed` (mode=payment, `payment_status=paid`) | `grant_purchased_credits(org, payment, credits)`. Credits come from the **line-item price ID** checked against the active `credit_products`, not from metadata. Amount and currency are checked against config. Key: `purchase:{checkout_session_id}` |
| `checkout.session.async_payment_succeeded` / `_failed` | Same grant / mark failed. (v1 can avoid these by allowing only card and wallet payment methods.) |
| `checkout.session.completed` (mode=subscription) | Link `stripe_subscription_id` to the org and upsert `subscriptions`. **No credits here.** Credits follow the paid invoice. |
| `customer.subscription.created/updated` | Sync status, price, interval, `cancel_at_period_end`, `current_period_*`, `billing_cycle_anchor` |
| `customer.subscription.deleted` | Status `canceled`. Allowances stop at `paid_through`. Purchased credits untouched. Documents untouched. |
| `invoice.paid` | Upsert `payments`, set `paid_through = max(paid_through, invoice period end)`, then `ensure_current_allowance` |
| `invoice.payment_failed` | Record it, send a dunning email via Resend, show a banner. Status is synced from the subscription object. |
| `charge.refunded` | Record the refund. Pack: run `refund_purchase`. Subscription: void the remaining allowance of the refunded period (`subscription_expiry`, reason `refund`). |
| `charge.dispute.created` / `closed` | Flag the org in admin. Optionally freeze purchased-credit use while open (policy decision). |

A nightly **reconciliation** job lists the last 48 h of Stripe Checkout Sessions and Invoices.
For any paid object without a matching `payments` row, it re-runs the handler, which is safe
because handlers are idempotent. Webhook outages heal themselves.

### Plan changes (v1 proposal)

Switching monthly → annual through the Portal, effective **at the next renewal**. This avoids
proration and mid-period allowance rewrites. Annual → monthly also takes effect at the end of the
term. Immediate switches stay disabled in the Portal until there is a real need.

## 8. Tests that must exist (pgTAP and Vitest integration)

- Duplicate `checkout.session.completed` gives one grant. Duplicate `invoice.paid` gives one allocation.
- Racing cron, page load and webhook still give exactly one allocation for `(sub, k)`.
- 20 concurrent reserves with 1 credit available: exactly 1 succeeds, 19 get `INSUFFICIENT_CREDITS`.
- A failed job releases its credit. A retry uses one credit. Total consumed is 1.
- Commit after the reservation expired is rejected. The sweeper releases exactly once.
- At period rollover, unused allowance expires and purchased credits are unchanged.
- Annual plan simulated over 13 months with a clock-override function gives exactly 60 allocated, then none.
- Cancel at period end: allowances continue to `paid_through`, then stop. Purchased credits stay usable.
- Refunding a pack after partial use: no negative balance, and the shortfall is flagged.
- Org A cannot read, reserve or see the ledger of org B (RLS and function checks).
- The ledger rejects UPDATE and DELETE even from `service_role`.

## 9. Unit economics, flagged for the owner

The prices are approved. These consequences are worth knowing before launch. The figures are
estimates and need confirming with Stripe and an accountant.

- If prices are **VAT-inclusive** (normal for UK consumers), £2.00 includes about £0.33 VAT.
- UK card fees on a £2 charge are roughly 1.5% + 20p, about £0.23. Net is about £1.44/month
  before AI, storage and hosting. A £1.29 single credit nets about £0.86.
- EU consumer sales need VAT at the customer's rate (OSS registration). Stripe Tax can calculate
  it but has its own fee.
- 25 credits = 25 × £1.29, so packs carry no volume discount. That is consistent, just noted.
