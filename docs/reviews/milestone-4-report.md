# Milestone 4 (Subscriptions, credits, Stripe): implementation report

**Date:** 2026-12-15
**Branch:** `claude/trusting-newton-z6kose`
**Status:** implemented in **Stripe test mode only**. The owner approved the billing architecture
in principle and asked for follow-up items; these are done (§10). **Awaiting the owner's formal
acceptance.** Milestone 5 has not been started.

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
| No silent decisions | The M4 review approved D6, D8, D27, D28 and D29 and set the direction for D30 and D31 (§10). D5, D7, D30 (legal review), the D31 live provider and T1–T10 stay open (§8). |

**Stripe credential.** See §10, item 9.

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
- **Refunds and disputes** (approved D6 and D8, §10): proportional and cumulative pack refunds
  that remove only unused credits and never go negative; a full invoice refund voids the
  allowance; a partial invoice refund or an unknown payment goes to review; an open dispute holds
  the payment's unused credits, won releases them and lost removes them.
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
- Consumer-law requirements are not implemented (D30); live payments stay disabled until legal
  review.
- Billing emails are delivered only to a local test inbox (D31); no live provider.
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
| Dispute (`pm_card_createDispute`) | Payment `disputed`, dispute `open`, review recorded. Re-run after the M4 review (§10): the period's 5 included credits are **on hold** (`allowance_restricted` 5, available 0). |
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

None of these is decided on your behalf.

| # | Question | Current state | Recommendation | Blocks |
|---|---|---|---|---|
| D30 | UK and EU consumer rules | **Owner: live payments stay disabled until legal review.** Disclosures and consent records listed for the lawyer (L1–L19), `docs/compliance/billing-consumer-disclosures.md`. Nothing captured in Checkout yet. | Legal review; then build the consent capture and the `billing_consents` record | **Live payments** |
| D31 | Live email provider and final wording | Templates and test delivery built (§10). No live provider. | Resend (named in the brief; paid above its free tier, needs approval) or Stripe's emails; wording with the D30 review | Live payments |
| T1–T10 | VAT treatment | Tax collection off; prices tax-inclusive; customer country, type and VAT number recorded | Accountant: `docs/billing/tax-questions.md` | Live payments |
| D5 | Purchased-credit dormancy and expiry wording | No expiry in code; wording not written | Lawyer, with D30 | Live payments |
| D7 | Plan switching | Disabled in the portal; switching means cancel and re-subscribe | Keep for v1 | Live payments |
| D29 (part) | Checkout rate limit | 20 attempts per organisation per hour (placeholder); the 30-minute expiry is approved | Confirm | Live payments |
| D25 | AI cost ceiling vs subscriber allowance (100 runs ≈ £0.70 > £0.50 ceiling) | Unchanged | Your decision before AI activation | AI activation |
| D11, D26 | AI contracts and model choice | Unchanged; AI disabled | As in `pre-milestone-4-decisions.md` | AI activation |

Approved in the M4 review and implemented: D6, D8, D27, D28 and the 30-minute expiry of D29.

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

## 9. CI evidence (review item 1)

**Run for the reported commit `0efee79`:** GitHub Actions run
[49622702727](https://github.com/Tanzfinity/PIF-maker/actions/runs/49622702727), workflow `CI`,
job `quality`, commit `0efee7915b0ce95f3837bc6166e92a630bb3596b`, started 19:04:35Z, finished
19:08:02Z on 2026-12-15. **Conclusion: success.**

| # | Step | Result |
|---:|---|---|
| 1 | Set up job | success |
| 2 | Checkout | success |
| 3 | Start ClamAV (CI only) | success |
| 4 | Start stripe-mock (CI only) | success |
| 5 | Set up Node | success |
| 6 | `npm ci` | success |
| 7 | Lint, format, typecheck | success |
| 8 | Unit tests | success (17 files, 137 tests) |
| 9 | Start local Supabase (migrations and seed) | success |
| 10 | Write local environment (AI mock only) | success |
| 11 | Wait for ClamAV | success |
| 12 | Database and storage tests | success (12 files, 192 tests) |
| 13 | Production build | success |
| 14 | Install Playwright Chromium | success |
| 15 | End-to-end tests | success (10 tests) |
| — | Post steps, complete job | success |

The run for the report-only commit `e594571` (run 49623547992) also passed every step. The earlier
runs on `1623fe4` and `f54b5c2` failed for the two reasons in §6 item 4, and the run on `4baa682`
was cancelled by the next push.

**Run for the follow-up commit:** see §10, "Final CI".

## 10. Follow-up to the Milestone 4 review

| # | Review item | Outcome | Where |
|---:|---|---|---|
| 1 | Final CI verification | Done: §9, and "Final CI" below | — |
| 2 | D6 refunds (approved) | Already implemented as approved. Only unused credits are removed, in proportion and cumulatively. Consumed credits are recorded as a shortfall with a `credit.refund_shortfall` audit row, never reversed. Every removal is a `refund` ledger row. Balances cannot go negative (checks, tests, daily reconciliation). | `stripe.md` §6; billing tests "full refund…", "partial refunds…", "never makes the balance negative" |
| 3 | D8 disputes (changed) | Implemented. Open → unused credits from that payment held (`dispute_hold` ledger row; restricted, unavailable for generation; shown as "on hold" in the dashboard). Consumed credits not reversed. Won → released (`dispute_release`). Lost → held credits removed (`refund` or `subscription_expiry` row), used credits recorded as an audited shortfall, invoice allowance voided. Works for packs and subscription invoices. States only move forward, so late or duplicate webhooks change nothing, and a late `invoice.paid` cannot reset a disputed payment. Each step writes ledger and audit rows. | migration 1800; `stripe.md` §6; 5 billing tests, E2E credits page |
| 4 | D27 payment permissions (approved) | Already enforced server-side: owners and admins only, for checkout and the billing portal, in the server action and again in SQL. Tested for editors. | `stripe.md` §4 |
| 5 | D28 duplicate subscriptions | Improved. A subscription checkout is refused if the organisation has a live subscription in the database, an open subscription checkout, or a live subscription **in Stripe** that is not yet recorded. If Stripe still creates a duplicate, it is flagged for review, and the platform administrators and the organisation's owners and admins are emailed. Nothing is cancelled automatically. | `stripe.md` §4; tests "duplicate subscription…", "checkout refused…" |
| 6 | D29 checkout expiry | Approved 30 minutes; already the default | `.env.example` |
| 7 | D30 consumer law | Live payments stay disabled. Required disclosures, the 14-day right and waiver, subscription rules, durable-medium confirmations and the consent record are listed for legal review (L1–L19). Nothing is built before that review. | `docs/compliance/billing-consumer-disclosures.md` |
| 8 | D31 billing emails | Built with test delivery only. Nine templates: subscription started, renewed, pack purchased, renewal failed, cancellation scheduled, subscription ended, refund confirmed, duplicate subscription, staff review alert. Each is queued once per Stripe object, with no addresses in payloads, logs or audit rows; owners and admins only. Transport `none` by default, or local Mailpit (refused on Vercel and for non-local URLs). No paid service. | `stripe.md` §11; `lib/email/`; unit and billing tests |
| 9 | Stripe credential | See below | `stripe.md` §12 |
| 10 | Tax | T1–T10 unresolved, collection off. Accountant question list with what each answer changes. | `docs/billing/tax-questions.md` |
| 11 | Restrictions | Kept: test mode only, no live payments, AI disabled, PDF generation disabled, no deployment, no paid services, prices unchanged. | §1 |

### Defect found during the follow-up

Re-running the real test-mode scenarios showed a second ordering case. Stripe **created**
`charge.dispute.created` before `invoice.paid`, so the dispute found no recorded payment. It was
recorded for review only, and the payment then stayed `paid`. Now a refund or dispute for a
charge of one of our Stripe customers whose payment is not yet recorded fails with 500, so Stripe
retries it after the payment is recorded. A new billing test reproduces this order, and the
real-run harness now redelivers failed events as Stripe does.

The first follow-up run also failed two scenarios for a different reason: I had run the database
tests against the same local database at the same time, and they replace the catalogue. That was
my mistake, not a product defect. It is now noted in `stripe.md` §9.

### Real Stripe test-mode re-run

2026-12-15, same test account (`livemode: false`, API `2026-11-18.endive`), after the fix:
**5 of 5 passed.** Events: `invoice.paid` 3, `invoice.payment_succeeded` 3,
`customer.subscription.created` / `updated` / `deleted` 2 / 4 / 1, `invoice.payment_failed` 1,
`charge.refunded` 1, `charge.dispute.created` 1, `charge.dispute.funds_withdrawn` 1,
`checkout.session.expired` 5. All returned 200 `processed`. In this run Stripe happened to create
the dispute after the invoice, so the retry path was exercised by the integration test, not by
this run. The dispute scenario now also asserts the hold: 5 included credits restricted, 0
available.

### Stripe credential (item 9)

- **Still required?** Not for Milestone 4. It is needed only to repeat the opt-in real test-mode
  run or `scripts/stripe-setup.mts`. CI does not use it (stripe-mock with a dummy key; the
  workflow has no Stripe secret). No committed code, scheduled task or other session depends on
  it.
- **Where it is.** One network secret, `api.stripe.com`, on the cloud environment `PIF-maker`.
  This is a **personal** environment, not an organisation one: every session you start on it can
  use the key, and nobody else's can. The proxy injects the key; the value has never been in the
  repository (history checked), env files, logs, chat or documentation.
- **How to remove it.** Claude app → this environment's settings (environment menu in the
  session title bar → **Edit**) → **Network secrets** → delete `api.stripe.com`. It stops being
  sent within about an hour. To revoke it fully, also roll the key in the Stripe Dashboard (test
  mode → Developers → API keys). Details in `stripe.md` §12. I have not removed it; that is your
  choice.

### Test evidence for the follow-up

Run locally after `npx supabase db reset` (all migrations including 1800):

| Check | Result |
|---|---|
| ESLint, Prettier, TypeScript | passed |
| Unit | 18 files, **150 passed** (+13 email templates and config) |
| Database, storage, billing, Stripe contract | 12 files, **200 passed** (billing 41) |
| Production build | passed |
| E2E | **10 passed** (the billing test now covers a dispute hold and its release) |
| Real Stripe test mode | **5 passed** (above) |

### Final CI

**Final commit with code changes:** `015552f74cb0d29de141dfab0bf7d9a55f45d0f1`. It contains
`64b79be` (implementation, tests and docs) plus the report.

GitHub Actions run [49628597721](https://github.com/Tanzfinity/PIF-maker/actions/runs/49628597721)
started at 19:33:12Z and finished at 19:38:21Z on 2026-12-15. **Conclusion: success.** CI now
also starts Mailpit, which the email tests need.

| # | Step | Result |
|---:|---|---|
| 1 | Set up job | success |
| 2 | Checkout | success |
| 3 | Start ClamAV (CI only) | success |
| 4 | Start stripe-mock (CI only) | success |
| 5 | Set up Node | success |
| 6 | `npm ci` | success |
| 7 | Lint, format, typecheck | success |
| 8 | Unit tests | success (18 files, 150 tests) |
| 9 | Start local Supabase (all migrations including 1800, and Mailpit) | success |
| 10 | Write local environment (AI mock only) | success |
| 11 | Wait for ClamAV | success |
| 12 | Database and storage tests | success (12 files, 200 tests) |
| 13 | Production build | success |
| 14 | Install Playwright Chromium | success |
| 15 | End-to-end tests | success (10 tests) |
| — | Post steps, complete job | success |

Run 49628373551, on `64b79be`, was cancelled by the push of `015552f`. This is the workflow's
concurrency rule, not a failure. The unit tests had already passed in it. The commit that records
this section changes only this report.

### Remaining issues

- Live payments are blocked on D30 (legal review), T1–T10 (accountant), the D31 live provider,
  D5 wording and your approval.
- The review queue (`billing.review_required`, failed events) is visible only in the database
  until the admin area exists. Staff alerts go to the local test inbox only.
- A refund or dispute retried by Stripe until its payment is recorded depends on Stripe's retry
  window (about three days in live mode). Daily reconciliation records missed payments well
  within it; an event still failing after that shows as `failed` in `stripe_events`.
- The checkout rate limit (20 per hour) is still a placeholder.

## 11. Stop

Milestone 4 stops here, awaiting your formal acceptance. Milestone 5 (PDF engine) has not been started. Live payments are not
activated, and nothing is deployed.
