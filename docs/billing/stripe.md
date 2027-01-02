# Stripe integration (Milestone 4)

> The plans by number of products (Maker, Studio, Brand) are described in `docs/billing/product-plans.md`. Where the switch
> `product_limits` is on they replace everything sold below.

The rules for balances, allowances and charging live in `credit-engine.md`. This document covers
how Stripe is connected: the catalogue, Checkout, webhooks, refunds and disputes, reconciliation,
the tests, and what remains before live payments.

**Status: Stripe test mode only.** Live keys and live-mode events are refused by the code
(`lib/config.ts`, `lib/payments/webhook.ts`, `lib/payments/catalog.ts`) unless
`ALLOW_LIVE_PAYMENTS=true`, which needs the owner's explicit approval. That approval has not been given.

## 1. Components

| Part | File | Role |
|---|---|---|
| Stripe access | `lib/payments/stripe.ts` | The only module that calls the Stripe SDK. It pins API version `2026-11-18.endive` (SDK `stripe@23.3.0`, exact). Uses the fetch HTTP client, so it works through an HTTPS proxy. |
| Catalogue | `lib/payments/catalog.ts`, `scripts/stripe-setup.mts` | Creates the approved Prices and the portal configuration in a test account (§3) |
| Checkout and portal | `lib/payments/checkout.ts`, `app/(dashboard)/dashboard/_actions/billing.ts` | Server-side session creation (§4) |
| Webhooks | `lib/payments/webhook.ts`, `app/api/stripe/webhook/route.ts` | Signature check, deduplication, fetch-on-event, handlers (§5) |
| Daily job | `lib/payments/jobs.ts` | Reconciliation, allowance backstop and ledger reconciliation (§7) |
| Database | `supabase/migrations/20261215001700_billing_stripe.sql` | Price linking, checkout sessions, events, refunds, disputes, reviews |
| UI | `app/(dashboard)/dashboard/credits/page.tsx` | Balances, plans, packs, portal, payment history, ledger |

## 2. Catalogue

There is one Product and one Price per approved item. All are GBP and `tax_behavior=inclusive`,
so the advertised price is the price charged (ADR 0002, `TAX_MODE=off`).

**Offered for new sales (Stage 7.3b, D64-A; test mode only, not final live prices):**

| Key | Plan | Price | Credits per month | Type | Lookup key | Test-mode Price |
|---|---|---:|---:|---|---|---|
| `plan_starter` | Starter | £5.00 | 5 | recurring, month | `pif_plan_starter` | `price_1UnbxV5XA7S7R0Q0xzoH5Hh7` |
| `plan_basic` | Basic | £7.00 | 10 | recurring, month | `pif_plan_basic` | `price_1UnbxV5XA7S7R0Q0rQWvQ2wW` |
| `plan_professional` | Professional | £10.00 | 20 | recurring, month | `pif_plan_professional` | `price_1UnbxW5XA7S7R0Q0w2MNIW9o` |
| `plan_business` | Business | £14.00 | 40 | recurring, month | `pif_plan_business` | `price_1UnbxW5XA7S7R0Q0JcJdMRMJ` |
| `credits_1` | — | £1.29 | 1 (once) | one-time | `pif_credits_1` | `price_1Un0n85XA7S7R0Q0FLUqdLXT` |
| `credits_5` | — | £6.45 | 5 (once) | one-time | `pif_credits_5` | `price_1Un0n95XA7S7R0Q0wMkDoe4x` |
| `credits_10` | — | £12.90 | 10 (once) | one-time | `pif_credits_10` | `price_1Un0n95XA7S7R0Q0xf1FqA9l` |
| `credits_25` | — | £32.25 | 25 (once) | one-time | `pif_credits_25` | `price_1Un0nA5XA7S7R0Q05PwAaOKY` |

**Recognised, not offered (legacy, D61):**

| Key | Price | Credits | Type | Lookup key | Test-mode Price |
|---|---:|---:|---|---|---|
| `plan_monthly` | £2.00 | 5 per month | recurring, month | `pif_plan_monthly` | `price_1Un0n75XA7S7R0Q0NnEDEGQq` |
| `plan_annual` | £18.00 | 5 per month (60 a year) | recurring, year | `pif_plan_annual` | `price_1Un0n85XA7S7R0Q0bUuN79if` |

The Price IDs are those of the development Stripe **test** account (livemode false); they are not
secrets and differ in any other account. "Free" is not a product: it has no Stripe Price, no
subscription and no `credit_products` row. Annual billing is not offered (D64-B); the database
refuses a sellable product with interval `year` (`credit_products_no_annual_offer`). All tiers
have the same features and differ only in credits per month, which `sync_subscription` copies from
`credit_products.credits` into `subscriptions.credits_per_period`.

**No plan switching (D7/D65, out of scope).** The Customer Portal's `subscription_update` stays
disabled. A subscriber cannot move between tiers, and a legacy subscriber cannot move to a tier,
without cancelling and subscribing again after the period ends (a second live subscription is
refused). Live sales of the new catalogue must not start until plan switching is decided.

Prices are set by the central pricing config (`lib/payments/pricing.ts`) and held as reference
data in `credit_products`. Stripe price IDs come from env (`STRIPE_PRICE_*`). Before a Price is
used, the server retrieves it from Stripe and calls `sync_stripe_prices`. That function refuses
with `PRICING_MISMATCH` if the amount, currency, interval or tax behaviour differs, or if the
Price is inactive. A Stripe Price can therefore never change what a customer pays or receives.

**Price links are fixed once used (Stage 7.3c, migration 3600, audit finding F2).** Stripe
subscriptions keep the Price they were created with, and `product_for_stripe_price` recognises only
the Price linked in `credit_products`. Once a checkout session, subscription or payment references a
product, its `stripe_price_id` and `stripe_livemode` cannot change (trigger
`credit_products_price_guard`, error `PRICE_LINKED`), whether through `sync_stripe_prices` or
direct SQL. Still allowed: the first link, repeating the identical link, and correcting the link of
a product no billing record references. Checkout maps `PRICE_LINKED` to `PRODUCT_UNAVAILABLE` before
any Stripe Checkout Session is created, so a changed `STRIPE_PRICE_*` value for a product in use
stops new checkouts for it instead of silently orphaning its subscribers. A product that needs a
different Stripe Price after its first sale is a new product (new key), as for its commercial terms.
Live prices must be linked in a database without test-mode billing history.

**Offered versus recognised (Stage 7.3a, migration 3400).** `credit_products.active` means
*recognised*: `product_for_stripe_price` keeps mapping the product's Price for webhooks, invoices,
refunds, disputes and reconciliation. `credit_products.sellable` means *offered*: a new Checkout may
be started. `sellable` implies `active`. Checkout refuses a product that is not offered before any
Stripe call (`product_offered`) and again when the session is recorded (`record_checkout_session`).
Retiring a product from sale sets only `sellable = false`; existing subscriptions keep renewing and
receiving their credits. A checkout recorded before a retirement and completed after it is
processed normally and recorded once for review (`billing.review_required`). Since Stage 7.3b
(migration 3500) `plan_monthly` and `plan_annual` are retired from sale and still recognised. Every
change to a product's offer or recognition, and every product added or removed, is audited
(`billing.product_added`, `billing.product_retired`, `billing.product_offered`,
`billing.product_recognition_changed`, `billing.product_deleted`). A product's commercial terms
(key, kind, credits, amount, currency, interval, tax behaviour) cannot change once it exists
(`credit_products_terms_guard`): a new price is a new product.

## 3. Setting up a test account

```bash
NODE_USE_ENV_PROXY=1 STRIPE_SECRET_KEY=sk_test_... npx tsx scripts/stripe-setup.mts
```

- The script refuses non-test keys, and refuses again if Stripe reports a live account.
- It looks up Prices by lookup key, so a re-run creates nothing.
- It never modifies an existing Price. If one does not match, it stops.
- It creates or reuses the portal configuration (metadata `pif_studio_portal=v1`):
  - customers can update their details and payment method and see their invoices;
  - cancellation is **at period end** with no proration, and asks for a reason;
  - plan switching is disabled (D7).
- It prints the env lines to copy into `.env.local`.

`NODE_USE_ENV_PROXY=1` is needed only in environments that reach Stripe through a proxy.

## 4. Checkout

Server action → `createCheckout`:

1. Only an **owner or admin** of the selected organisation may start a checkout or open the
   billing portal (D27, approved). This is checked in the server action and again in SQL
   (`require_role(..., 'admin')`); editors and viewers see balances but get `FORBIDDEN`.
2. At most 20 checkout attempts per organisation per hour (`consume_rate_limit`), checked before
   any Stripe call.
3. The client sends a **product key** only. The server resolves the price, confirms it against
   Stripe (§2) and builds every parameter.
4. One Stripe Customer per organisation. It is created with idempotency key `customer:{org}`;
   `link_stripe_customer` keeps the first link.
5. Subscriptions (D28), three layers before Stripe is asked to create anything:
   - `subscription_checkout_allowed` refuses if the organisation already has a live
     subscription recorded;
   - if a subscription checkout is already open, it returns that session's URL, so an
     organisation never has two open subscription checkouts (unique index);
   - the server lists the customer's subscriptions **in Stripe** and refuses
     (`SUBSCRIPTION_EXISTS`) if any is live but not yet recorded, for example while a webhook
     is delayed.

   If Stripe still ends up with a second live subscription (portal edge cases, a manual action
   in the Dashboard), the webhook does **not** cancel either one. It records it for review and
   emails the platform administrators (`billing_review_alert`) and the organisation's owners and
   admins (`duplicate_subscription`). A person decides which subscription to cancel and whether
   to refund.
6. Session parameters:
   - `client_reference_id` and metadata carry the organisation, product key, initiating user,
     customer type and IP country;
   - cards only (`allowed_payment_method_types: ['card']`), so payment is confirmed
     synchronously;
   - billing address required; tax-ID collection off; no automatic tax (`TAX_MODE=off`);
   - the session expires after `CHECKOUT_EXPIRY_MINUTES` (30 minutes, approved as D29);
   - idempotency key `checkout:{org}:{key}:{nonce}`, so a double click opens one session.
7. The session is recorded in `checkout_sessions`. The success page **never grants anything**: it
   only refreshes the balance while a webhook is pending.

The portal (`createPortal`) is available only to an organisation that already has a Stripe
customer.

## 5. Webhooks

`POST /api/stripe/webhook`:

1. Read the raw body. Verify the signature with a 300-second tolerance. A missing or invalid
   signature gets 400, and nothing is recorded.
2. A live-mode event is refused with 400 unless live payments are allowed.
3. `begin_stripe_event` deduplicates on the event ID. A duplicate gets 200.
   - Only the object ID and organisation are stored, never customer data.
4. **Fetch-on-event**: the handler retrieves the current Checkout Session, Subscription, Invoice,
   Charge or Dispute from Stripe and acts on that, not on the payload. Every write goes through
   idempotent SQL keyed on Stripe object IDs, so any order and any number of deliveries converge.
5. The outcome is `processed` or `needs_review`. Both return 200; `needs_review` writes a
   `billing.review_required` audit row. An exception marks the event `failed` and returns 500, so
   Stripe retries.

| Event | Handling |
|---|---|
| `checkout.session.completed` / `async_payment_succeeded` / `async_payment_failed` | The customer → organisation mapping must equal `client_reference_id` and the metadata. Packs need exactly one line item, quantity 1, with one of our `credits_*` prices. Paid → `grant_purchased_credits`; unpaid → pending; failed → failed. Subscription mode → the subscription sync below. |
| `checkout.session.expired` | Close the recorded session. An unknown session goes to review. |
| `customer.subscription.created` / `updated` / `deleted` | Needs a single item. A new subscription needs one of our `plan_*` prices. A second live subscription for the same organisation goes to review and is **never cancelled automatically**. Otherwise `observe_subscription` (Stage 7.4a, §5.1): a new subscription is stored by `sync_subscription`; a stored one keeps its protected terms, and any difference is recorded once and reviewed. Status, item periods and the cancellation flag (`cancel_at_period_end` or `cancel_at`) always follow Stripe. |
| `invoice.paid` / `invoice.payment_succeeded` | Observe the subscription, then classify the invoice against the **stored** terms (`classifyInvoice`, §5.1). Regular → `record_invoice_paid` → `ensure_current_allowance`; credits are granted once per period, however many events arrive. Non-standard → `record_invoice_non_standard`: recorded and linked, no credits, `paid_through` unchanged, one review. |
| `invoice.payment_failed` | Record a failed payment. No credits; `paid_through` is not moved. A later non-standard payment of the same invoice turns the row into a paid non-standard one. |
| `charge.refunded` | `record_charge_refund` with the charge's **cumulative** refunded amount (§6) |
| `charge.dispute.*` | `record_dispute` (§6) |
| `subscription_schedule.created` / `updated` / `released` / `canceled` / `aborted` (Stage 7.4b, §5.2) | Retrieve the schedule, **observe its subscription first**, then act only for the schedule's current owner request: a creation-window `created` queues the resolver (15 min); a foreign schedule goes to review; an `updated` schedule that no longer matches its request is audited and reviewed; `released`/`canceled`/`aborted` confirm the release, and withdraw an `open` request before its renewal. `completed` and `expiring` are informational. **The endpoint is not subscribed to these events yet (gate G-1, not authorised).** |

**Ordering.** Stripe does not guarantee event order. The test-mode run (§9) found a real case:
`invoice.payment_succeeded` was processed after a dispute and reset the payment to `paid`. Since
the fix, a paid invoice moves a payment to `paid` only from `pending` or `failed`; a refunded or
disputed payment keeps its status. A regression test covers this.

A second run found the reverse case: `charge.dispute.created` was **created** by Stripe before
`invoice.paid`, so the dispute found no recorded payment. A refund or dispute whose charge
belongs to one of our Stripe customers, but whose payment is not recorded yet, now fails with
500 (`PAYMENT_NOT_YET_RECORDED`). Stripe retries it, and the retry applies after the payment is
recorded by its own event or by reconciliation (§7). A charge of a customer we do not know still
goes to review.

### 5.1 Subscription changes made in Stripe (Stage 7.4a, D76-A)

The application changes a subscription's plan only through a plan change at renewal (Stage 7.4b,
§5.2), which is switched off. Staff can still change a subscription in the Stripe Dashboard, and
a change there may bill a proration. Since Stage 7.4a (migration 3700,
`docs/reviews/milestone-7-stage-4a-implementation-report.md`):

- **Protected terms never change after the first sync.** The product (and therefore price),
  `interval`, `billing_cycle_anchor`, `credits_per_period` and `entitlement_start` keep their
  stored values. `observe_subscription` compares what Stripe reports (price → plan, interval,
  credits, anchor at second precision) with them under the organisation's balance lock.
- **Each difference is recorded once** in the append-only `subscription_changes` (field, stored
  and reported value, price id, event id, source), with a `billing.review_required` audit row and
  one staff alert. Repeats of the same unresolved difference add nothing.
- **Held until review.** While a change is pending, no invoice extends `paid_through`, so no new
  period's credits are granted on terms nobody reviewed. Credits already granted are untouched.
  `record_invoice_paid` refuses with `CHANGE_PENDING` as a second line of defence.
- **Non-standard invoices.** A paid subscription invoice is regular only if no change is pending,
  it has exactly one line, priced at the stored product's price, no line is a proration
  (`parent.subscription_item_details.proration` or `parent.invoice_item_details.proration`), and
  its currency and (tax off) total match the stored product. Anything else is recorded as a paid
  `payments` row with `billing_class = 'non_standard'` and a reason (`proration`,
  `change_pending`, `multiple_or_missing_lines`, `price_not_stored_product`, `currency_mismatch`,
  `amount_mismatch`), linked to its PaymentIntent and charge, and reviewed once. Negative amounts
  of credit invoices are recorded as 0. Reconciliation no longer re-applies such invoices, since
  they now have a row.
- **Resolution (staff, service role).** `pending_subscription_changes()` lists open changes.
  After acting in Stripe, staff call `resolve_subscription_change(change, admin, outcome, note)`:
  `stripe_reverted` (Stripe was put back to the stored terms), `subscription_ended`, or, for an
  anchor change only, `stored_terms_kept` (the stored calendar continues; that difference is never
  raised again). A resolution changes no subscription field. If the difference is still there
  after `stripe_reverted`, the next read records a new occurrence and a new review. See the
  runbook, `docs/operations/jobs.md` §5a.

### 5.2 Plan changes at renewal (Stage 7.4b; implemented, switched off)

Specification: `docs/reviews/milestone-7-stage-4b-technical-specification.md` (baseline
`2ec84d5`). Report: `docs/reviews/milestone-7-stage-4b-implementation-report.md`. Migration 3800.

- **Switch `plan_changes` (off).** Read first by the server actions (`plan_changes_enabled()`,
  before any Stripe call) and enforced again by `begin_plan_change`, customer
  `withdraw_plan_change` and `confirm_plan_change`. With it off the credits page shows no
  plan-change control. System paths keep working: acceptance, system withdrawals, release,
  resolver (which never confirms while off), sweep and staff resolution.
- **Request (owners and admins).** The target is a product key; prices, schedule ids and the
  renewal boundary are resolved on the server. `begin_plan_change` records a `pending` request;
  the application creates a subscription schedule from the subscription (idempotency key
  `plan-change:create:<request>`, metadata `pif_request_id`, `organisation_id`), records its id at
  once, sets the two phases exactly as P14 verified (current price to the renewal, then the
  target, `proration_behavior: none`, `end_behavior: release`) and confirms (`open`). A
  replacement updates the same schedule; ownership passes on confirm. Customer withdrawal
  releases the schedule. Changes close one hour before renewal.
- **Acceptance** happens inside `observe_subscription` only when the subscription, schedule id,
  target price, interval and anchor all match the request (A2, fail closed); otherwise the 7.4a
  hold applies. The stored terms are re-read after acceptance and must equal the target (H-1,
  `PL003`). A `subscription_terms` row records the new terms from the renewal; invoices are
  classified by the terms of their own period, and a renewal invoice is deferred (500, retried)
  for up to 24 hours while acceptance is outstanding (OD-5).
- **After acceptance** the schedule is released by the `billing_schedule_release` job (Option A,
  OD-1). New requests are refused (`PROCESSING`) until the release is confirmed.
- **Credits.** No new credit source. The new quantity is granted by the existing allowance path
  for periods paid by regular invoices; downgrades take effect at renewal (D60). A full refund or
  lost dispute of the current period withdraws an open request (P12); D6 and D8 are unchanged.
- **Stripe operations.** Tests use `tests/support/fake-stripe.ts` only. Real schedule operations,
  the endpoint's `subscription_schedule.*` subscription and V1 need separate authorisation
  (gates G-1 to G-5).

After a webhook is applied, the handler queues the matching billing email (§11). Emails are sent
by a background job, so a delivery problem never fails or repeats a webhook.

## 6. Refunds (D6, approved) and disputes (D8, approved)

Every change below goes through idempotent SQL keyed on Stripe object IDs, writes a ledger row
for each credit movement, and writes an audit row. Balances never go negative: the ledger and
`credit_balances` have `>= 0` checks, and reconciliation (§7) compares them every day.

### Refunds of credit packs (D6)

Approved: unused credits are removed in proportion to the refunded share of the payment.

- Credits to remove = refunded share × credits granted, **rounded up**, cumulatively. Stripe
  reports the charge's cumulative refunded amount, so several partial refunds add up correctly
  and a repeated event changes nothing.
- **Only unused credits are removed.** If the organisation has fewer unused purchased credits
  than the refund would remove, the rest is **not** taken from other packs or from future
  purchases. It is recorded on the payment as `refund_shortfall`, with a `credit.refund_shortfall`
  audit row for staff to review. Consumed credits are never silently reversed, and finished
  PIFs are never touched.
- Each removal is a `refund` ledger row (negative quantity) linked to the payment and the Stripe
  charge.

### Refunds of subscription invoices

- **Full refund:** the refunded period's unused allowance is voided (`subscription_expiry`,
  reason `refund`).
- **Partial refund:** the amount is recorded, credits are unchanged, and the payment is flagged
  for review.
- **Non-standard invoice (Stage 7.4a, §5.1):** a full refund marks the payment `refunded` and
  voids **nothing**: no allowance and no `paid_through` change, because the invoice granted
  nothing and its period may contain periods paid by other invoices. A partial refund is recorded
  and reviewed as above.

### Disputes (D8)

Approved policy, replacing the provisional "no freeze":

| Dispute state | Credit pack | Subscription invoice |
|---|---|---|
| **Opened** | The pack's unused credits are put **on hold** (`purchased_restricted`): `dispute_hold` ledger row. Credits already used are not touched; the audit row records how many were used or reserved and so not held. | The unused included credits of the disputed period are put on hold (`subscription_allowances.restricted`): `dispute_hold` ledger row per allowance. |
| **Won** (`won`, `warning_closed`) | Held credits are released (`dispute_release`) and usable again. The payment's previous status is restored. | Held credits are released; if the period has already ended they expire as they would have. |
| **Lost** | Held credits are released and then removed (`dispute_release` + `refund` rows). Used credits are recorded as `refund_shortfall`, with a `credit.refund_shortfall` audit row; they are not reversed. | Held credits are removed (`subscription_expiry`), the allowance is voided and `paid_through` is pulled back, so the disputed period gives no more credits. |

- A hold counts as unavailable everywhere: in generation (`credit_available`), in the dashboard
  (shown as "credits on hold") and in reconciliation, which checks the held amounts against the
  `dispute_hold`/`dispute_release` ledger rows.
- **Late and duplicate events.** The dispute is re-read from Stripe on every event, and the
  state can only move forward: none → open → won or lost. The same state again, or any event
  after won or lost, is a duplicate and changes nothing. A missed opening event is handled (a
  "lost" with no prior "open" holds and removes in one step). A second dispute on one payment
  goes to review. A late `invoice.paid` cannot move a disputed payment back to `paid` (§5).
- A refund during an open dispute first releases the held credits, then removes credits as in
  D6.
- Every opened dispute is flagged for review and queues an alert to the platform administrators.
- **Non-standard invoice (Stage 7.4a):** the dispute state machine and payment status work as
  above, but no credits are held, released or removed and `paid_through` is never pulled back
  (audited with zeros and `non_standard: true`).
- **Unknown payment.** A refund or dispute for a payment the application never recorded goes to
  review and changes nothing.

Refunds are issued in the Stripe Dashboard by staff. The application has no refund button, and
the published refund policy and consumer-law wording still need legal review (§10, D30).

## 7. Reconciliation and backstops

The daily job `billing_daily` (key `billing_daily:YYYY-MM-DD`, enqueued by the cron tick)
plans four kinds of batch job (Stage 4.6, flag `billing_fanout`; the fourth since Stage 7.4a), so no single job has to fit the
whole platform into one 45 s lease:

1. `billing_reconcile_batch` (at most 50 Stripe ids each): paid Checkout Sessions and paid
   Invoices from the last 72 hours with no `payments` row are re-applied. Anything that cannot be
   applied is recorded once for review. Webhook outages therefore heal without manual work.
2. `billing_allowance_batch` (50 subscribed organisations each, sorted by id): calls
   `ensure_current_allowance` for each (allowance backstop).
3. `billing_ledger_check` (one per day): records the ledger reconciliation
   (`record_reconciliation`); drift is audited, never repaired.
4. `billing_subscription_check` (Stage 7.4a, optional item R-opt; at most 50 stored live
   subscriptions each, paged by Stripe id through `subscriptions_for_stripe_check`, job key
   `billing_subscription_check:YYYY-MM-DD:<first id>`, so one check per subscription per day):
   re-reads each subscription from Stripe (read-only, one read about every 100 ms) and observes it
   (§5.1) with source `reconciliation`. It catches a change made without a delivered webhook. It
   changes nothing in Stripe, accepts no change, and records no payment; a difference is recorded
   and reviewed once, however many days it is seen. The only allowance it can create is the
   current-period top-up that every subscription read and step 2 already perform, for periods
   paid by regular invoices. Failures are counted and listed (Stripe id and error code) in the job
   result and logged; one failure does not stop the batch. Not run with `billing_fanout` off.

Stage 7.4b adds the hourly `billing_plan_change_sweep` (key `plan_change_sweep:YYYY-MM-DD:HH`,
enqueued by the five-minute tick; no new cron entry): it marks `open` requests still unaccepted
24 hours after their renewal as `stalled` (one review), observes subscriptions with an open
request (reconciliation R), queues the resolver for `pending` requests older than 15 minutes, and
confirms or restarts unconfirmed releases (a dead release job raises one review). Batches of 50;
the pending and unreleased lists rotate every hour so stuck rows cannot starve newer ones.

Each step is idempotent: a batch that is retried, or that overlaps another because the set of
subscribers changed during the day, grants nothing twice. (Step 4 grants nothing of its own.) Billing rules, prices and credit amounts
are unchanged. With `billing_fanout` off, the one `billing_daily` job performs all three steps
itself (the behaviour before Stage 4.6). Webhooks are still handled inline.

Stripe leaves objects that belong to test clocks out of unfiltered list results. Subscription
invoices created on a test clock are therefore not seen by reconciliation; this affects testing
only.

## 8. Tests

| Layer | Where | What it proves |
|---|---|---|
| Unit | `tests/unit/payments.test.ts` | Approved prices in pence; overrides validated; tax module separate from pricing |
| Integration (DB + handlers, in-memory Stripe with real signatures) | `tests/integration/db/billing.test.ts` (33 tests) | See the list below |
| API contract | `tests/integration/stripe/contract.test.ts` (4 tests) | Every Stripe call the app makes is accepted by stripe-mock, which validates requests against Stripe's OpenAPI spec. Unknown parameters are rejected. Runs in CI. |
| Real Stripe test mode | `tests/stripe-test-mode/run.test.ts` (5 tests, opt-in) | §9 |

The billing integration tests prove:

- **Webhook verification:**
  - missing, forged, tampered and stale signatures are refused, and nothing is recorded;
  - live-mode events are refused at a test-mode endpoint;
  - only identifiers are stored from an event.
- **Credit packs:**
  - a pack is granted once, whatever the number, order or concurrency of deliveries;
  - a pending payment grants nothing, and a failed one never does;
  - free customers can buy packs and never receive an allowance;
  - sessions that cannot be attributed safely are recorded for review and grant nothing;
  - a processing error returns 500, and the retry applies once.
- **Subscriptions:**
  - only the paid invoice grants 5 credits, once;
  - this still works when the invoice arrives first;
  - on renewal, unused credits expire and 5 new ones are granted; a failed renewal grants
    nothing and the subscription is marked past due;
  - the annual plan grants 5 per month and never 60 at once;
  - cancellation at period end keeps credits until the end, and deletion keeps purchased
    credits and documents;
  - a second live subscription goes to review;
  - an amount mismatch grants nothing and goes to review.
- **Refunds and disputes:**
  - a full pack refund works, and replays change nothing;
  - partial refunds are proportional and cumulative;
  - a refund never makes the balance negative (shortfall recorded);
  - a full invoice refund voids the allowance, and a partial one goes to review;
  - a late paid-invoice event after a refund or dispute changes nothing;
  - pack disputes: unused credits are held, duplicates change nothing, won releases them and
    a late "open" changes nothing; lost removes the held credits, records used credits as a
    shortfall (audited) and never goes negative; lost without a prior "open" works;
  - a refund during an open dispute releases and removes the held credits;
  - invoice disputes: the period's included credits are held; won releases them, lost voids
    them, won after the period has ended lets them expire;
  - a dispute or refund that arrives **before** its payment is recorded fails with 500 and
    applies on Stripe's retry (the order seen in the real test-mode run);
  - refunds and disputes for payments of unknown customers go to review.
- **Billing emails (§11):** queued once per event, no addresses in job payloads, delivered to
  owners and admins only (never editors), audit rows without addresses, nothing sent with
  transport `none`; a duplicate subscription alerts staff and the customer and cancels nothing;
  checkout is refused when Stripe has a live subscription the application has not recorded.
- **Reconciliation:**
  - missed sessions and invoices are applied once;
  - sessions that cannot be applied are reviewed once.
- **Checkout creation:**
  - all parameters are built on the server;
  - a double click opens one session; one open subscription checkout at a time; none while
    subscribed;
  - a mismatching Stripe price is refused;
  - checkout attempts are rate-limited per organisation before any Stripe call;
  - only owners and admins can pay;
  - the portal needs an existing billing account.
- **Privileges:**
  - mismatching prices are refused;
  - the reference products are correct;
  - every billing function is callable by the server only;
  - customers see only their own checkouts.
- **Price-link guard (Stage 7.3c, F2):** first link, identical repeats (also concurrent) and a
  correction of an unused product are accepted; once a checkout session, subscription or payment
  references a product, a different price, a change to null and a live/test flip are refused
  (`PRICE_LINKED`) through `sync_stripe_prices` and direct SQL; checkout fails with
  `PRODUCT_UNAVAILABLE` before any Stripe session; after refused re-links, legacy and tier renewals,
  a failed renewal, a subscription update, a late pack completion, a refund and a dispute all stay
  recognised. Running the real test-mode project (§9) and the database suite against the same local
  database links different price IDs: run `npx supabase db reset` between them.

The existing credit-engine tests (`tests/integration/db/credits.test.ts`, `generation.test.ts`)
continue to cover allowances, expiry, reservations, concurrency and isolation.

## 9. Real Stripe test-mode run

```bash
STRIPE_TEST_MODE_RUN=1 NODE_USE_ENV_PROXY=1 STRIPE_SECRET_KEY=sk_test_... \
  STRIPE_TEST_MODE_OUT=stripe-run.json npx vitest run --project stripe
```

This run is **not** part of `npm test` or CI: it needs a test key and network access to Stripe.

Stripe cannot deliver webhooks to a development container. The run therefore reads the events
Stripe produced from the Events API and passes each one through `handleStripeWebhook`, signed with
a local secret. Everything after signature verification is the production path, including
fetch-on-event against the real Stripe objects. Test clocks and Stripe's test cards
(`pm_card_visa`, `pm_card_chargeCustomerFail`, `pm_card_createDispute`) produce:

- the first payment;
- a renewal;
- a failed renewal;
- a refund;
- cancellation at period end and deletion;
- a dispute.

A hosted Checkout page cannot be completed without a browser on `checkout.stripe.com`. Pack
purchases are therefore verified up to real session creation, the amounts and expiry; payment
completion for packs is covered by the integration and contract tests.

Like Stripe, the run delivers an event that got a 500 again on the next poll.

Do not run the database tests at the same time as this run: they replace the catalogue in the
same local database, and the run's events are then refused as "price is not one of our plans".

Results of the Milestone 4 runs are in `docs/reviews/milestone-4-report.md` §5 and §10.
The Stage 7.3b run (tier checkouts, legacy checkout refused, a Business-tier first invoice, the
legacy subscriber scenarios) is in `docs/reviews/milestone-7-stage-3b-implementation-report.md` §5.

## 10. Before live payments (not done; needs the owner's approval)

1. Owner approval to activate live payments (`ALLOW_LIVE_PAYMENTS=true`), and a production
   deployment approval.
2. Live account: business details, bank account, statement descriptor, 2FA for every Dashboard
   user, and restricted API keys where possible.
3. Run `scripts/stripe-setup.mts` against the live account (with the live override), and register
   the webhook endpoint with the pinned API version and the handled events (§5).
4. Link the live Prices in a database with no test-mode billing history: once a product is
   referenced, its Stripe link cannot change (Stage 7.3c, `PRICE_LINKED`).
5. Open decisions: D5 (purchased-credit dormancy and expiry wording), D7/D65 (plan switching, a
   prerequisite for live sales of the Stage 7.3b tiers), live re-approval of the D64-A prices
   (Business benchmarking), and the
   VAT questions T1–T10 (`docs/billing/tax-questions.md`). D6, D8, D27, D28 and D29 are approved.
6. **Legal review (D30, blocking):** terms, refund and cancellation wording, the 14-day
   cancellation right and its waiver, and every disclosure and consent record listed in
   `docs/compliance/billing-consumer-disclosures.md`. The consent capture is built only after
   that review.
7. Customer emails: choose and approve a live provider for §11 (Resend is a paid service above
   its free tier and needs your approval), verify the sending domain, and have the email wording
   reviewed with the terms.
8. Monitoring of `stripe_events` with status `failed` or `needs_review`, and of the review audit
   rows, in the admin area.
9. Remove the test credential from the development environment if it is no longer needed (§12).

## 11. Billing emails (D31: architecture and templates, test delivery only)

| Template | Sent when | To |
|---|---|---|
| `subscription_started` | first invoice of a subscription paid (`billing_reason = subscription_create`) | organisation owners and admins |
| `subscription_renewed` | renewal invoice paid (`subscription_cycle`) | owners and admins |
| `pack_purchased` | credit pack granted | owners and admins |
| `renewal_failed` | `invoice.payment_failed` | owners and admins |
| `cancellation_scheduled` | cancellation at period end recorded | owners and admins |
| `subscription_ended` | subscription status `canceled` | owners and admins |
| `refund_confirmed` | a refund applied (states credits removed, if any) | owners and admins |
| `duplicate_subscription` | Stripe holds a second live subscription (D28) | owners and admins |
| `billing_review_alert` | any `needs_review` outcome, every opened or closed dispute | platform administrators |

**Flow.** The webhook handler only **queues** a job (`billing_email`) after the change is
committed. The job's idempotency key is `email:{template}:{Stripe object}`, so a replayed or
retried webhook never sends a second email. The payload holds identifiers, amounts and dates;
**never an email address**. The job resolves recipients when it runs
(`billing_email_recipients`, service role only: owners and admins of the organisation whose
profile is not deleted, or the platform administrators), renders the template
(`lib/email/templates.ts`), delivers it (`lib/email/transport.ts`) and records an
`email.sent` / `email.recorded` audit row with the template, object, audience and recipient
count, but no addresses or content. Delivery failures retry through the job queue and never
affect the billing state.

**Delivery record (Stage 4.5, migration 2800).** Each `billing_email` job has an explicit 30 s
lease. Before the transport is called, `begin_email_delivery` records the delivery key as
`sending`; right after the transport accepts, `mark_email_accepted` marks it `accepted` and writes
the audit row in the same transaction. A retry after acceptance sends nothing. **Exactly-once
delivery is not guaranteed:** if the worker dies after the transport accepted the e-mail but
before the marker is written, the retry sends it again; that attempt is flagged
`possible_duplicate` (also in the audit row) and the window is a few milliseconds wide. Mailpit has
no idempotency, so in tests the duplicate really arrives (tested). A real provider would close the
window with its idempotency key: Resend's documentation (checked for Stage 4.5) keeps an
`Idempotency-Key` for 24 hours, returns the first response for a retry with the same key and body,
and answers 409 for a different body or a concurrent request. The delivery key is already passed to
the transport for that purpose (at most 256 characters). Adding Resend still needs the owner's
approval (paid service).

**Wording.** Plain text plus escaped HTML in the brand palette. Emails state what happened, the
amounts and the credits; they never describe a PIF or product as safe, compliant or approved
(each template passes the regulatory wording check in a unit test). In test mode every subject
starts with `[TEST]` and the body says no real payment was taken. Final wording needs the same
legal review as the terms (D30).

**Transports** (`EMAIL_TRANSPORT`):

- `none` (default): nothing is sent; the audit row is still written.
- `mailpit`: Supabase's local Mailpit container (HTTP API at `EMAIL_TEST_URL`, default
  `http://127.0.0.1:54324`). Refused on Vercel and for any non-local URL, so it cannot send real
  email.

No paid or external email service is connected. Adding a live transport (for example Resend,
named in the brief) is a small adapter in `lib/email/transport.ts`, but it is a paid service
above its free tier and needs your approval. Stripe's own receipt and dunning emails stay off
unless you choose them.

## 12. The Stripe test credential

- **Where it is.** One network secret named `api.stripe.com` on the **personal** cloud environment
  `PIF-maker` (not an organisation environment). The proxy adds it to requests to
  `api.stripe.com` from every session that runs in that environment. The value is not in the
  repository, its history, env files, CI, logs or documentation; commands use the placeholder
  `sk_test_proxyinjected`.
- **What needs it.** Only the opt-in real test-mode run (§9) and `scripts/stripe-setup.mts`. CI
  does not use it: CI talks to stripe-mock with a dummy key, and the workflow has no Stripe
  secret. No running application, scheduled task or other session depends on it.
- **Still required?** Not for Milestone 4 any more. It is useful only to repeat the real test-mode
  run (for example after Milestone 5 changes billing code). It is a test-mode key: it cannot move
  real money.
- **How to remove it.** In the Claude app, open this cloud environment's settings (the
  environment menu in the session's title bar, then **Edit**), find **Network secrets** (called
  API credentials in older app versions), and delete the `api.stripe.com` entry. Sessions stop
  sending it within about an hour. For a full revocation, also roll or delete the key in the
  Stripe Dashboard (test mode → Developers → API keys); a rolled key is useless even if it was
  ever copied. To run the real test later, add a new restricted test key the same way.
