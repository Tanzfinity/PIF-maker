# Stripe integration (Milestone 4)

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

| Key | Price | Type | Lookup key |
|---|---:|---|---|
| `plan_monthly` | £2.00 | recurring, month | `pif_plan_monthly` |
| `plan_annual` | £18.00 | recurring, year | `pif_plan_annual` |
| `credits_1` | £1.29 | one-time | `pif_credits_1` |
| `credits_5` | £6.45 | one-time | `pif_credits_5` |
| `credits_10` | £12.90 | one-time | `pif_credits_10` |
| `credits_25` | £32.25 | one-time | `pif_credits_25` |

Prices are set by the central pricing config (`lib/payments/pricing.ts`) and held as reference
data in `credit_products`. Stripe price IDs come from env (`STRIPE_PRICE_*`). Before a Price is
used, the server retrieves it from Stripe and calls `sync_stripe_prices`. That function refuses
with `PRICING_MISMATCH` if the amount, currency, interval or tax behaviour differs, or if the
Price is inactive. A Stripe Price can therefore never change what a customer pays or receives.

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

1. Only an **owner or admin** of the selected organisation may start a checkout. This is checked
   in the action and again in SQL.
2. At most 20 checkout attempts per organisation per hour (`consume_rate_limit`), checked before
   any Stripe call.
3. The client sends a **product key** only. The server resolves the price, confirms it against
   Stripe (§2) and builds every parameter.
4. One Stripe Customer per organisation. It is created with idempotency key `customer:{org}`;
   `link_stripe_customer` keeps the first link.
5. Subscriptions: `subscription_checkout_allowed` refuses if the organisation already has a live
   subscription. If a subscription checkout is already open, it returns that session's URL, so
   an organisation never has two open subscription checkouts (unique index).
6. Session parameters:
   - `client_reference_id` and metadata carry the organisation, product key, initiating user,
     customer type and IP country;
   - cards only (`allowed_payment_method_types: ['card']`), so payment is confirmed
     synchronously;
   - billing address required; tax-ID collection off; no automatic tax (`TAX_MODE=off`);
   - the session expires after `CHECKOUT_EXPIRY_MINUTES` (default 30);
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
| `customer.subscription.created` / `updated` / `deleted` | Needs a single item with one of our `plan_*` prices. A second live subscription for the same organisation goes to review and is **never cancelled automatically**. Otherwise `sync_subscription` (item periods; cancellation flag = `cancel_at_period_end` or `cancel_at`). |
| `invoice.paid` / `invoice.payment_succeeded` | Sync the subscription, find the plan line, check the amount (tax off), then `record_invoice_paid` → `ensure_current_allowance`. Credits are granted once per period, however many events arrive. |
| `invoice.payment_failed` | Record a failed payment. No credits; `paid_through` is not moved. |
| `charge.refunded` | `record_charge_refund` with the charge's **cumulative** refunded amount (§6) |
| `charge.dispute.*` | `record_dispute` (§6) |

**Ordering.** Stripe does not guarantee event order. The test-mode run (§9) found a real case:
`invoice.payment_succeeded` was processed after a dispute and reset the payment to `paid`. Since
the fix, a paid invoice moves a payment to `paid` only from `pending` or `failed`; a refunded or
disputed payment keeps its status. A regression test covers this.

No customer emails are sent in Milestone 4. Dunning and receipt emails are Stripe's in test mode,
and the application's own emails (Resend) are not connected.

## 6. Refunds and disputes (provisional — owner decisions D6 and D8)

These rules are implemented as **provisional defaults** so that refunds and disputes are safe
and auditable. They are not final policy.

- **Credit-pack refund (D6).** Unused credits are removed in proportion to the refunded share,
  rounded up. A full refund removes the whole pack.
  - Partial refunds accumulate, using the charge's cumulative refunded amount.
  - The balance never goes negative. Credits already used are recorded as `refund_shortfall`
    for review.
- **Subscription invoice, full refund.** The refunded period's unused allowance is voided
  (`subscription_expiry`, reason `refund`).
- **Subscription invoice, partial refund.** The amount is recorded, credits are unchanged, and
  the payment is flagged for review.
- **Dispute opened (D8).** The payment becomes `disputed` and is flagged for review. Credits are
  **not frozen**. The open-decisions register (D8) recommended freezing purchased-credit use for
  an open dispute on a pack; this was not done without the owner's decision, because a freeze
  blocks a customer who may be right. Changing it is a small, contained change.
- **Dispute won.** The prior status is restored.
- **Dispute lost.** Treated like a full refund (unused credits removed). The status stays
  `disputed`.
- **Unknown payment.** A refund or dispute for a payment the application never recorded goes to
  review and changes nothing.

Refunds are issued in the Stripe Dashboard by staff. The application has no refund button, and
the published refund policy and consumer-law wording still need legal review (§10).

## 7. Reconciliation and backstops

The daily job `billing_daily` (key `billing_daily:YYYY-MM-DD`, enqueued by the cron tick)
performs three steps:

1. It lists paid Checkout Sessions and paid Invoices from the last 72 hours and re-applies any
   that have no `payments` row. Anything it cannot apply is recorded once for review. Webhook
   outages therefore heal without manual work.
2. It calls `ensure_current_allowance` for every subscribed organisation (allowance backstop).
3. It records the ledger reconciliation (`record_reconciliation`).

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
  - for disputes, won restores the payment and lost removes unused credits;
  - refunds and disputes for unknown payments go to review.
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

Results of the Milestone 4 run are in `docs/reviews/milestone-4-report.md` §5.

## 10. Before live payments (not done; needs the owner's approval)

1. Owner approval to activate live payments (`ALLOW_LIVE_PAYMENTS=true`), and a production
   deployment approval.
2. Live account: business details, bank account, statement descriptor, 2FA for every Dashboard
   user, and restricted API keys where possible.
3. Run `scripts/stripe-setup.mts` against the live account (with the live override), and register
   the webhook endpoint with the pinned API version and the handled events (§5).
4. Decisions:
   - D5: purchased-credit dormancy and expiry wording;
   - D6: refund policy;
   - D7: plan switching;
   - D8: dispute freeze;
   - T1–T10: VAT.
5. Legal review:
   - terms, refund and cancellation wording;
   - UK consumer subscription rules (pre-contract information, reminders, easy cancellation,
     cooling-off waiver for digital content and services);
   - EU consumer rights where applicable.
6. Customer emails (receipts, renewal reminders, failed payment) through Resend, or Stripe's
   emails configured for live mode.
7. Monitoring of `stripe_events` with status `failed` or `needs_review`, and of the review audit
   rows, in the admin area.
