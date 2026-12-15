# Milestone 4 (Subscriptions, credits, Stripe): implementation report

**Date:** 2026-12-15
**Branch:** `claude/trusting-newton-z6kose`
**Status:** implemented in **Stripe test mode only**; awaiting the owner's review. Milestone 5 has
not been started.

The details are in `docs/billing/stripe.md`. The credit rules themselves are unchanged
(`docs/billing/credit-engine.md`).

## 1. What was not done (restrictions kept)

| Restriction | How it was kept |
|---|---|
| Stripe test mode only; no live payments, subscriptions or credit purchases | Only a test key was used, and Stripe reported `livemode: false`. Config refuses non-test keys, the webhook refuses live events, and the setup script and catalogue code refuse live accounts, unless `ALLOW_LIVE_PAYMENTS=true`. That flag is not set anywhere. |
| No paid infrastructure or services | Stripe test mode is free. stripe-mock and ClamAV are local containers. No accounts were created and nothing is billed. |
| AI remains disabled; no real documents to AI | No AI code or configuration changed. The platform gate stays off. |
| Final PDF generation remains disabled | `pdf_generation` is still off in the database. |
| No production deployment | Nothing was deployed. |
| Pricing unchanged | £2 / £18 / £1.29 / £6.45 / £12.90 / £32.25, all tax-inclusive. The migration and `sync_stripe_prices` refuse any Stripe price that differs. |
| No silent decisions | Refunds, disputes, billing roles, duplicate subscriptions, the checkout limits and the consumer-law items are implemented as **provisional defaults** or left open. All are listed in §8 for your decision. |

**Stripe credential.** The test secret key is held as a network secret of this cloud environment
for `api.stripe.com` and injected by the proxy. It never appears in the repository, env files,
logs or chat. The code uses the placeholder `sk_test_proxyinjected`. Every session in this
environment can use the key; you can remove it in the environment settings.

## 2. Implementation summary

- **Catalogue** (`lib/payments/catalog.ts`, `scripts/stripe-setup.mts`): creates the six approved
  Prices and a portal configuration in a test account. The script is idempotent and never
  modifies an existing price.
- **Price verification**: before a Price is used, it is retrieved from Stripe and checked against
  `credit_products`. Any difference in amount, currency, interval, tax behaviour or active state
  is refused.
- **Checkout** (server actions, `lib/payments/checkout.ts`):
  - owners and admins only;
  - the client sends a product key and the server builds every parameter;
  - one Stripe customer per organisation (idempotent);
  - one open subscription checkout per organisation; a double click opens one session;
  - cards only, billing address required, tax off, 30-minute expiry;
  - 20 attempts per organisation per hour;
  - Customer Portal for card, invoices and cancellation at period end.
- **Webhooks** (`/api/stripe/webhook`, `lib/payments/webhook.ts`):
  - signature check on the raw body with a 300-second tolerance;
  - live events refused;
  - deduplication by event ID;
  - fetch-on-event against Stripe, so payloads are never trusted;
  - handlers for Checkout (completed, async succeeded or failed, expired), subscriptions
    (created, updated, deleted), invoices (paid, payment_succeeded, payment_failed), refunds and
    disputes;
  - ambiguous cases are recorded for review, never guessed.
- **Refunds and disputes**: provisional rules (D6, D8): proportional and cumulative pack refunds
  that never go negative; a full invoice refund voids the allowance; a partial invoice refund, a
  dispute or an unknown payment goes to review; won restores the payment and lost acts as a refund.
- **Reconciliation** (daily job `billing_daily`):
  - re-applies paid sessions and invoices from the last 72 hours whose webhooks never arrived;
  - runs the allowance backstop for subscribed organisations;
  - runs the ledger reconciliation.
- **UI** (`/dashboard/credits`):
  - balances, the next billing date or the subscription end date;
  - plans and packs with Buy buttons (admins, when configured);
  - the portal, payment history (admins) and the credit ledger;
  - banners for test mode, unavailable payments and checkout success or cancel. The success
    banner only refreshes; it grants nothing.

## 3. Database changes

There is one migration, `20261215001700_billing_stripe.sql`.

- `credit_products` is seeded with the six approved products, and gains `stripe_livemode`.
- **New table `checkout_sessions`** (36 public tables; 28 organisation-scoped). RLS: admins of
  the organisation can read; written by the server only. A partial unique index allows one open
  subscription checkout per organisation.
- `stripe_events`:
  - new columns `object_id` and `organisation_id`;
  - new status `needs_review`;
  - the payload is reduced to `{object_id}`, so no customer data is kept.
- `payments` gains `stripe_charge_id`, `stripe_dispute_id`, `dispute_status` and
  `status_before_dispute`, plus indexes.
- 18 new service-only functions (listed in `docs/database/schema.md` §9).
  - `record_invoice_paid` was replaced: a paid invoice no longer resets a refunded or disputed
    payment (§6).
  - `get_credit_summary` gains `subscription_period_end`.
- Every new function is `SECURITY DEFINER` with `search_path = ''`. Each is granted to
  `service_role` only, and a test checks this.

`npx supabase db reset` applies all migrations cleanly.

## 4. Billing security review

| Risk | Control | Evidence |
|---|---|---|
| Credits without payment | Credits come only from a verified webhook or reconciliation, after re-reading the object from Stripe. The success page grants nothing. Pending or failed payments grant nothing. | billing tests "pending… failed", E2E "success URL grants nothing" |
| Forged or replayed webhooks | Raw-body signature, 300-second tolerance, live events refused, event-ID dedupe, idempotent SQL keys | "refuses missing, forged, tampered and stale signatures without recording anything" |
| Wrong credit quantity or price | Quantity from the line-item price ID → `credit_products`; exactly one item with quantity 1; amount and currency checked; Stripe prices verified before use | "amount differs…", "refuses a price whose amount in Stripe differs" |
| Crediting the wrong organisation | Server-stored customer link (first link wins); session applied only when customer, `client_reference_id` and metadata agree | "grants nothing for sessions it cannot attribute safely" |
| Double grant (retries, concurrency, out of order) | Idempotency keys per session, invoice, period and refund total; per-organisation lock; cumulative refunds; paid-invoice status guard | "once, whatever the number, order or concurrency", "late paid-invoice event…", real test-mode run |
| Negative or lost balances | A refund removes only unused credits and records a shortfall. Purchased credits survive cancellation and deletion. | "never makes the balance negative", "deletion keeps purchased credits and documents" |
| Unauthorised billing actions | Owner/admin checked in the action and in SQL. Functions are service-role only. Payments visible to admins; checkouts to admins of the organisation; `stripe_events` has no customer access. | "only owners and administrators…", "billing functions are callable by the server only…", RLS sweep (28 tables) |
| Stripe API abuse | 20 checkout attempts per organisation per hour before any Stripe call; one open subscription checkout; idempotency keys | "limits checkout attempts per organisation before any Stripe call" |
| Secret exposure | The key is read only in server-only modules. In development it is injected by the proxy. Live keys are refused. | `lib/config.ts`, config unit tests |
| Personal data in logs | Webhook events store identifiers only; errors stored are messages, not payloads | "keeps only identifiers from the event" |
| Silent auto-corrections | Ambiguous cases (second subscription, mismatches, partial invoice refunds, disputes, unknown payments) are recorded for review and never auto-cancelled or refunded | review tests |
| API drift | API version pinned (`2026-11-18.endive`, SDK 23.3.0 exact); every call validated by stripe-mock in CI | contract tests |

**Residual risks:**

- The review queue is visible only in the database until the admin area exists (Milestone 6 or
  7).
- Consumer-law requirements are not implemented (D30).
- No customer billing emails (D31).
- Disputes do not freeze credits (D8).
- Card-only checkout limits payment methods. This is deliberate in v1, so that "paid" is known at
  completion.

## 5. Stripe test-mode results

The run is `tests/stripe-test-mode/run.test.ts`, executed on 2026-12-15 against a real Stripe
test-mode account (`livemode: false`, API `2026-11-18.endive`): **5 of 5 passed in 69 s**.

**Delivery method.** Stripe cannot reach a development container. The run therefore read the
events Stripe generated from the Events API, re-signed each one locally, and passed it to the
production webhook handler. From there on, everything is the production path, including
retrieving the real objects from Stripe.

| Scenario (real Stripe objects) | Result |
|---|---|
| Catalogue: six Prices and the portal configuration | Linked and verified, all `livemode: false`. A re-run created 0 objects (idempotent). |
| Checkout sessions for every pack and the monthly plan | Created by `createCheckout`: amounts 129 / 645 / 1290 / 3225 / 200 pence, GBP, `client_reference_id` = organisation, automatic tax off. Expired through the API; `checkout.session.expired` recorded all five as expired; 0 credits granted. |
| Subscription, first invoice (test clock, `pm_card_visa`) | Payment `paid`, 200 pence; allowance 5 |
| Renewal (clock advanced one month) | Previous 5 expired (ledger −5); new allowance 5 |
| Failed renewal (`pm_card_chargeCustomerFail`) | Failed payment recorded; subscription `past_due`; allowance 0; no credits |
| Full refund of the paid renewal | Payment `refunded`, 200 pence refunded |
| Cancel at period end, then cancel | `cancel_at_period_end` recorded; subscription `canceled`; organisation no longer subscribed |
| Dispute (`pm_card_createDispute`) | Payment `disputed`, dispute `open`, review recorded |
| Reconciliation against real listing | 0 failed. Stripe leaves test-clock objects out of unfiltered lists, so 0 objects were in scope. |

Event outcomes in the final run:

| Events | Count |
|---|---:|
| `invoice.paid` / `invoice.payment_succeeded` | 4 / 4 |
| `customer.subscription.created` / `updated` / `deleted` | 2 / 4 / 1 |
| `invoice.payment_failed` | 1 |
| `charge.refunded` | 1 |
| `charge.dispute.created` / `funds_withdrawn` | 1 / 1 |
| `checkout.session.expired` | 5 |

All of these returned 200 `processed`.

Events left over from earlier runs, for organisations that no longer exist after the database
reset, were also fed in. They were all recorded as `needs_review`, and none granted credits. This
is the intended behaviour for unattributable events. The run now skips events created before it
starts.

**Defect found.** The first run found a real ordering defect. `invoice.payment_succeeded` arrived
after `charge.dispute.created` and reset the disputed payment to `paid`. The same could happen
after a refund. This is fixed in `record_invoice_paid`, a regression test was added, and the
second run passed.

**Not possible in test mode from here.** A pack purchase cannot be completed on the hosted
Checkout page without a browser on `checkout.stripe.com`. Pack completion, async payments,
partial refunds and won or lost disputes are covered by the integration tests (in-memory Stripe
with real signatures) and the stripe-mock contract tests.

**Test objects left in the Stripe test account:**

- the catalogue: six Prices and the portal configuration (used by later runs);
- a few test customers and expired sessions.

Test clocks and their customers are deleted after each run. No live object exists.

## 6. Defects found and fixed during the milestone

1. **Out-of-order paid-invoice event** (above): fixed in migration 1700, with a regression test.
2. **Checkout rate limit missing**: the security model listed a checkout rate limit that was not
   implemented. It now allows 20 attempts per organisation per hour, checked before any Stripe
   call, with a test.
3. **Isolation sweep**: the RLS sweep now covers `checkout_sessions` and `stripe_events`. The
   owner can read checkouts; nobody can read events.
4. **CI**: CI now starts stripe-mock for the contract test. The two earlier pushes failed in CI on
   these two missing pieces (expected table count and no stripe-mock). Both are fixed in `4baa682`.

## 7. Test evidence

All of these were run locally in the cloud development container on 2026-12-15, after
`npx supabase db reset`.

| Check | Result |
|---|---|
| ESLint | passed |
| Prettier | passed |
| TypeScript (`next typegen` + `tsc`) | passed |
| Unit (`npm run test:unit`) | 17 files, **137 passed** |
| Database, storage, billing and Stripe contract (`npm run test:db`) | 12 files, **192 passed**: billing 33, Stripe contract 4, RLS 21 |
| Production build | passed (routes include `/api/stripe/webhook` and `/dashboard/credits`) |
| E2E (`npm run test:e2e`) | **10 passed**, including the new `billing.spec.ts` (2) |
| Stripe test mode (opt-in) | **5 passed** (§5) |
| CI (GitHub Actions, commit `0efee79`) | **passed**: lint, format, typecheck, unit, database and storage (with stripe-mock and ClamAV), build, E2E. Run https://github.com/Tanzfinity/PIF-maker/actions/runs/49622702727 |

## 8. Outstanding decisions

None of these is decided on your behalf. The provisional behaviour is listed so you can confirm it
or change it.

| # | Question | Current state | Recommendation | Blocks |
|---|---|---|---|---|
| D6 | Refund policy for packs and subscription invoices | Provisional: proportional and cumulative pack refunds, rounded up, never negative; full invoice refund voids the allowance; partial invoice refund goes to review | Confirm, and publish matching wording after legal review | Live payments |
| D8 | Do open disputes freeze credits? | Provisional: **no freeze** (this differs from the earlier recommendation). The payment is flagged; a lost dispute removes unused credits. | Keep no freeze while volumes are small; review disputes manually | Live payments |
| D7 | Plan switching | Disabled in the portal; switching means cancel and re-subscribe | Keep for v1; build switching at renewal later if asked for | Live payments |
| D5 | Purchased-credit dormancy and expiry wording | No expiry in code; wording not written | Lawyer to confirm the wording | Live payments |
| D27 | Who may pay for an organisation | Owners and admins only | Confirm | Live payments |
| D28 | Second live subscription for one organisation | Recorded for review; never auto-cancelled or merged | Confirm; staff refund the duplicate | Live payments |
| D29 | Checkout expiry and rate limit | 30 minutes; 20 attempts per hour (placeholders) | Confirm or adjust | Live payments |
| D30 | UK and EU consumer rules (14-day right and its waiver for immediate supply, pre-contract information, renewal reminders, easy cancellation, DMCC Act subscription rules) | **Not implemented.** No terms acceptance or waiver acknowledgement in Checkout. | Legal review, then add terms acceptance (Stripe `consent_collection`) and the required notices | **Live payments** |
| D31 | Customer billing emails | None from the application | Use Stripe's receipts and reminders at launch, or Resend | Live payments |
| T1–T10 | VAT treatment | Tax collection off; prices tax-inclusive; customer country, type and VAT number recorded | Accountant | Live payments |
| D25 | AI cost ceiling vs subscriber allowance (100 runs ≈ £0.70 > £0.50 ceiling) | Unchanged from the pre-M4 report | Your decision before AI activation | AI activation |
| D11, D26 | AI contracts and model choice | Unchanged; AI disabled | As in `pre-milestone-4-decisions.md` | AI activation |

**For information (no change made).** With UK card fees of about 20p + 1.5%, the £1.29 pack loses
about 22p (17 %) to fees, and the £2 monthly plan about 23p (11.5 %). These are Stripe estimates
to confirm. Pricing is unchanged because this is not a technical or legal defect.

**Before live payments**, the full checklist is in `docs/billing/stripe.md` §10. In short:

- your approval;
- a live account with 2FA;
- running the setup against it;
- registering the webhook endpoint;
- the decisions above;
- legal review;
- emails;
- monitoring of failed and review events.

## 9. Stop

Milestone 4 stops here. Milestone 5 (PDF engine) has not been started. Live payments are not
activated, and nothing is deployed.
