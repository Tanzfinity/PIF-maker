# Milestone 7, Stage 7.3b — Commercial Catalogue: Implementation Report

**Status: ACCEPTED AND CLOSED (owner decision O1, 2026-12-17).** The text below is kept as
written at implementation; see §17 for the closure record.

~~Status: Implementation completed — awaiting independent audit and owner acceptance.~~
Stage 7.3b is **not** accepted. Stripe **test mode only**. Nothing was applied to a hosted database,
deployed, or created in a live Stripe account.

Authorisation: owner instruction "PIF Studio — Claude Code Implementation Authorisation, Milestone
7, Stage 7.3b — Commercial Catalogue" (base: accepted documentation commit `64d665e`). Decisions:
D61, D64-A, D64-B, D64-C (`docs/decisions/0001-open-decisions.md`;
`docs/reviews/milestone-7-stage-3b-commercial-decision-assessment.md` §11).

## 1. Scope

Implemented:

- the four monthly tiers (D64-A), offered for new sales in test mode;
- retirement of `plan_monthly` (£2) and `plan_annual` (£18) from new sales with `sellable = false`
  and `active = true` (D61);
- a database rule that no annual product can be offered (D64-B);
- credit packs unchanged (D64-C);
- the Stripe test-mode products and prices for the tiers;
- the credits page and application configuration for the new catalogue.

Not implemented (out of scope, as instructed): plan switching or upgrade/downgrade (D7/D65), annual
billing, the storage add-on, rollover or signup activation, new entitlements, revenue recognition,
an administrator retirement interface.

## 2. Pre-flight

| Check | Result |
|---|---|
| Branch | `claude/trusting-newton-z6kose` |
| `64d665e` in history, clean tree | Yes (HEAD was `64d665e`, no changes) |
| Documents read | assessment, decision register, ADR 0006, CLAUDE.md, `docs/billing/stripe.md`, 7.3a report |
| Code inspected | `credit_products` (0400, 1700, 3400), `sync_stripe_prices`, `product_for_stripe_price`, `sync_subscription`, allowances (0600/3300), `lib/payments/{pricing,catalog,checkout,webhook,emails}.ts`, billing action, credits page, `scripts/stripe-setup.mts`, seed |
| Next free migration number | 3500 (latest was `20261217003400_catalogue_offered.sql`) |
| Architectural conflict | None. Tier credits flow through the existing `sync_subscription` → `subscriptions.credits_per_period` → allowance path, so **no credit function needed to change** |
| Stripe environment | Proven test mode **before any write**: one read-only `GET /v1/balance` returned `livemode: false`; `ensureCatalog` checks `balance.livemode` again and refuses live. The key is the environment's network secret for `api.stripe.com`, injected by the proxy; commands used the placeholder `sk_test_proxyinjected`. No key is in the repository, docs, logs or chat |

## 3. Commit and files

Implementation commits: `5d80c80` (implementation), `45da8ac` (seed fix), `1b90d27` (E2E fix; CI green, §11.3), plus the documentation commit recording CI.

| File | Change |
|---|---|
| `supabase/migrations/20261217003500_catalogue_tiers.sql` | New: tiers, retirement, no-annual-offer constraint, terms guard, catalogue audit, postconditions |
| `supabase/rollback/20261217003500_catalogue_tiers.down.sql` | New: pre-sale rollback with reference checks |
| `lib/payments/pricing.ts` | Tier keys and defaults; `PRODUCT_KEYS`; `planLabel` |
| `lib/payments/catalog.ts` | Tier product names ("PIF Studio Starter plan" …); legacy names unchanged |
| `lib/payments/checkout.ts` | Price-confirmation cache keyed by product, price and amount (§9, finding F1) |
| `lib/payments/emails.ts` | Tier plan names for billing e-mails |
| `app/(dashboard)/dashboard/_actions/billing.ts` | Allow-list from `PRODUCT_KEYS` (server still decides) |
| `app/(dashboard)/dashboard/credits/page.tsx` | Plans and packs rendered from `credit_products` rows; Free card; same-features note; current plan name |
| `.env.example`, `supabase/seed.sql` | Tier price variables; seed mirrors the post-3500 catalogue with explicit `sellable` (§11.1) |
| `tests/integration/db/billing.test.ts` | New Stage 7.3b block (11 tests); justified updates (§10.2) |
| `tests/unit/payments.test.ts`, `tests/unit/migration-3500-static.test.ts` | Pricing defaults; static checks of 3500 |
| `tests/migration/stage73b.test.ts` | Migration and rollback harness (CLI-applied) |
| `tests/integration/stripe/contract.test.ts` | Tier checkout parameters against stripe-mock |
| `tests/stripe-test-mode/run.test.ts` | Real test-mode run: tier checkouts, legacy refusal, tier invoice |
| `tests/e2e/billing.spec.ts`, `tests/e2e/foundation.spec.ts` | 7.3a display test moved to a tier; new 7.3b catalogue test; foundation expects a tier, not the retired £18 plan (§11.2) |
| `docs/billing/stripe.md`, `docs/database/schema.md`, `docs/decisions/0001-open-decisions.md`, `CLAUDE.md` | Catalogue, mapping, retirement, blockers, status |

## 4. Migration 3500 and rollback

**Migration** (one transaction, the CLI's implicit transaction; `LOCK TABLE … SHARE ROW EXCLUSIVE`
inside a `DO` block, which conflicts with the `FOR SHARE` read in `record_checkout_session`):

1. Preconditions: both legacy plans exist and are active; no tier key exists.
2. `app.credit_products_audit()` trigger (after insert, update, delete): `billing.product_added`,
   `billing.product_retired`, `billing.product_offered`, `billing.product_recognition_changed`,
   `billing.product_deleted`. Stripe linking stays audited by `sync_stripe_prices`
   (`billing.price_linked`).
3. `app.credit_products_terms_guard()` (before update): key, kind, credits, amount, currency,
   interval and tax behaviour cannot change once a product exists. A different price is a new
   product. Offer, recognition and the Stripe link stay changeable.
4. Insert `plan_starter` (500 / 5), `plan_basic` (700 / 10), `plan_professional` (1000 / 20),
   `plan_business` (1400 / 40), monthly, GBP, inclusive, active and sellable.
5. `update … set sellable = false where key in ('plan_monthly', 'plan_annual')` (audited as
   `billing.product_retired`; `active` untouched).
6. `credit_products_no_annual_offer`: `check (not sellable or interval is distinct from 'year')`.
7. Postconditions: the offered set is exactly the four tiers and four packs; legacy plans active and
   not sellable; no offered plan that is not monthly; recognition still keyed on `active` only;
   both switches off; trigger functions not executable by customer roles.

Unchanged: every credit, lot, ledger, reservation, refund, dispute, reconciliation, checkout and
webhook function (harness check: only the two new functions differ from the 3400 schema).

Found while writing it: the first attempt added the constraint before the retirement and the CLI
refused it (`plan_annual` was still sellable). The whole migration rolled back, nothing was left
half-applied, and the steps were reordered.

**Rollback** (`supabase/rollback/20261217003500_catalogue_tiers.down.sql`). It is a **pre-sale
rollback only**:

- It refuses (`M7_3B_ROLLBACK_CHECK_FAILED`) and changes nothing if any tier is linked to a Stripe
  price or referenced by a checkout session, subscription or payment.
- Otherwise it deletes the four unreferenced tier rows (each deletion audited), drops the no-annual
  constraint, re-offers the legacy plans, and drops both triggers and functions.
- Audit rows are kept. No subscription, payment, checkout, ledger or credit row is touched.

**Limitation.** Once a tier has been linked to Stripe or sold, the rollback cannot be used. The
recovery is then forward and audited: retire the tier (`sellable = false`, `active = true`), and
re-offer the legacy monthly plan by an owner-approved migration. The legacy annual plan can only be
re-offered by a migration that also drops `credit_products_no_annual_offer`. In the development
database the tiers are now linked to the test Stripe prices, so this rollback would refuse there.
That is the intended protection.

**Tested locally:** apply, refusal when a tier is linked (schema and catalogue unchanged), full
rollback to the exact 7.3a schema dump and catalogue with billing row counts unchanged, audit
+6 rows (4 deletions, 2 re-offers), and re-apply (§10).

## 5. Stripe test-mode catalogue

Procedure:

1. `GET /v1/balance` read-only: `livemode: false`.
2. Read-only listing by lookup key: six existing prices (legacy plans and packs, all active, test).
   No tier price.
3. `ensureCatalog` with **only the four tier entries**. It created four products and four prices,
   with idempotency keys `catalog:product|price:<key>:<amount>`.
4. Second run: `created []` (idempotent). The existing portal configuration was reused.

No price was archived, modified or deleted. No annual price was created. Legacy and pack prices are
unchanged.

| Key | Test-mode Price | Amount | Interval | Lookup key |
|---|---|---:|---|---|
| `plan_starter` | `price_1UnbxV5XA7S7R0Q0xzoH5Hh7` | 500 | month | `pif_plan_starter` |
| `plan_basic` | `price_1UnbxV5XA7S7R0Q0rQWvQ2wW` | 700 | month | `pif_plan_basic` |
| `plan_professional` | `price_1UnbxW5XA7S7R0Q0w2MNIW9o` | 1000 | month | `pif_plan_professional` |
| `plan_business` | `price_1UnbxW5XA7S7R0Q0JcJdMRMJ` | 1400 | month | `pif_plan_business` |
| `plan_monthly` (legacy) | `price_1Un0n75XA7S7R0Q0NnEDEGQq` | 200 | month | `pif_plan_monthly` |
| `plan_annual` (legacy) | `price_1Un0n85XA7S7R0Q0bUuN79if` | 1800 | year | `pif_plan_annual` |
| `credits_1/5/10/25` | unchanged (see `docs/billing/stripe.md` §2) | 129/645/1290/3225 | — | `pif_credits_*` |

Portal configuration: `bpc_1Un0nA5XA7S7R0Q06KK8pcUh` (existing; `subscription_update` disabled).

**Real test-mode run** (`tests/stripe-test-mode/run.test.ts`, 2026-12-17 10:31–10:33 UTC):
**6/6 passed**.

- Every configured price was confirmed against Stripe and linked by `sync_stripe_prices`.
- Hosted Checkout sessions were created for the four packs and four tiers. Each tier used its own
  organisation, because only one subscription checkout may be open per organisation. Amounts were
  129/645/1290/3225/500/700/1000/1400 GBP pence, the tiers in `subscription` mode. All 8 expiries
  were recorded; no credits were granted.
- New `plan_monthly` and `plan_annual` checkouts were refused with `PRODUCT_UNAVAILABLE` before any
  Stripe session was created.
- A Business-tier subscription on a test clock: the first paid invoice of £14.00 granted
  `credits_per_period = 40` and 40 allowance credits.
- A legacy £2 subscriber, created directly in Stripe as before the retirement:
  - first invoice: 5 credits;
  - renewal: 5 credits, 5 expired;
  - failed renewal: `past_due`, 0 credits;
  - full refund: recorded;
  - cancellation at period end, then deleted.
- A legacy dispute: flagged for review, 5 credits held.
- Reconciliation: 0 failed.
- Events processed through the production webhook path:

  | Event | Count |
  |---|---:|
  | `checkout.session.expired` | 8 |
  | `invoice.paid` | 4 |
  | `invoice.payment_succeeded` | 4 |
  | `customer.subscription.created` | 3 |
  | `customer.subscription.updated` | 4 |
  | `invoice.payment_failed` | 1 |
  | `charge.refunded` | 1 |
  | `customer.subscription.deleted` | 1 |
  | `charge.dispute.created` | 1 |
  | `charge.dispute.funds_withdrawn` | 1 |

  All returned 200 and were processed.

## 6. Legacy retirement (D61) and recognition

| Guarantee | Evidence |
|---|---|
| Legacy `sellable = false`, `active = true` | migration postcondition; billing tests "approved products…", 7.3b-1/2/3; harness |
| Legacy prices still recognised | `product_for_stripe_price` maps both legacy prices (7.3b-4/8) |
| New legacy checkout refused before Stripe and by the database | 7.3a "2 and 3" (both legacy keys), 7.3b-5 (`createCheckout` and `record_checkout_session` directly), real run |
| Existing subscribers keep price and 5 credits per period; renewals | 7.3b-10 (renewal: periods 0 and 1 each 5; price 200); existing "subscriptions" tests (7 tests, legacy); real run |
| Refunds, disputes, invoices, reconciliation for legacy | existing refund/dispute tests (legacy invoices); real run; reconciliation clean |
| No automatic migration, repricing or cancellation | the migration changes no `subscriptions`, `payments` or ledger row (static test 3500) |
| Legacy Stripe prices not disabled or deleted | §5 (no archive, no update) |
| Reversible, reviewed and audited | `billing.product_retired` audit rows; re-offer of `plan_monthly` is an audited update; rollback §4 |
| 7.3a guarantees | record_checkout_session unchanged with the FOR SHARE guard; R3a/R3b still pass; retired-during-checkout flagging unchanged (7.3a 11b now uses a tier) |

Note for legacy subscribers: a `checkout.session.completed` replayed for a legacy session recorded
before the retirement is processed and flagged once for review (the 7.3a retirement-race rule). The
legacy-subscriber tests exercise this path and pass.

## 7. Application changes

- The credits page renders plans and packs from the `credit_products` rows: price, credits,
  `active && sellable`. A product is shown only if the application also knows its key and kind.
  The display filter is not a control. If the catalogue cannot be read, nothing is offered.
- It shows a **Free** card (£0; no subscription, no monthly credits; packs available) and the four
  tiers ("Starter · £5.00/month, 5 PIF credits every month", …), with one note: "Every plan has the
  same features. Plans differ only in the number of PIF credits added each month… Annual billing is
  not offered."
- For a subscriber, the current plan's name and its credits per month come from the subscription
  row. Legacy plans are labelled "Monthly (legacy)" and "Annual (legacy)".
- No legacy product is offered for purchase, no annual billing, no plan switching, no admin
  retirement interface. Buy buttons appear only when Stripe is configured and the user is an owner
  or admin, as before.
- `lib/payments/pricing.ts` stays the configuration used to create Stripe prices and to map
  `STRIPE_PRICE_*`. Its agreement with the database is enforced by a test (7.3b-1) and by
  `sync_stripe_prices` at checkout.

## 8. Credit integrity

- No credit function, lot trigger, ledger rule or reservation path changed (harness function diff:
  only the two new catalogue trigger functions).
- Tier credits reach allowances through the unchanged `sync_subscription` → `credits_per_period`
  path, verified for all four tiers (5, 10, 20, 40) and on real Stripe (40).
- Unchanged: signup credits (3, once, 12 months, separate); soonest-expiring first; lot expiry;
  purchased credits; one credit per eligible new final version; T-L2; `LOT_DRIFT` `PL001`;
  reconciliation.
- `reconcile_balances()` and `reconcile_lots()` were clean after every 7.3b scenario. No balance
  discrepancy or failed reconciliation occurred.
- Switches: `credit_rollover` **off**, `signup_credits` **off** (asserted by the migration
  postcondition and a test).

**Performance.** No credit-writing path changed: the new triggers fire only on writes to
`credit_products`, which happen at migration, price linking or an audited retirement. No
performance campaign was run, as the instruction allows.

## 9. Security and RLS

- RLS on `credit_products` unchanged (`select … using (active)`). Customers can read the catalogue
  and the offer flag. They cannot insert, update or delete products, or execute `product_offered`,
  `sync_stripe_prices` or the trigger functions (7.3b-13/14, permission denied).
- Organisation isolation: another organisation's subscription is invisible (7.3b-13/14).
- The trigger functions have execute revoked from `public`, `anon` and `authenticated`. The audit
  function is `security definer` with an empty `search_path`.
- Constraints enforce the catalogue in the database, independent of the application:
  - `sellable ⇒ active`;
  - no annual offer;
  - immutable commercial terms;
  - a unique Stripe price per product.
- **Finding F1, fixed:** the price-confirmation cache in `confirmStripePrice` was keyed by Stripe
  price ID only. A product misconfigured with another product's already-confirmed price skipped
  confirmation and opened a checkout. The new test 7.3b-15 failed on this before the fix. The cache
  key is now product, price and amount, and the test passes. Impact before the fix: configuration
  error only (environment variables). The customer would have been charged the configured price and
  credited by the price actually paid, but the checkout record would have named the wrong product.
- No secrets in the repository. The Stripe key exists only as the environment's proxy-injected
  network secret.

## 10. Tests

### 10.1 Authorised list 1–17

| # | Requirement | Test(s) | Result |
|---|---|---|---|
| 1 | Five catalogue entries | 7.3b "1, 2 and 3"; E2E "Free and the four monthly tiers" | Pass |
| 2 | Prices and allowances | 7.3b "1, 2 and 3", "2 and 9" (5/10/20/40); real run (40) | Pass |
| 3 | Legacy not sellable, active | 7.3b "1, 2 and 3"; catalogue test; harness | Pass |
| 4 | Legacy price recognition | 7.3b "4 and 8" | Pass |
| 5 | Legacy checkout refused | 7.3b "5"; 7.3a "2 and 3"; real run | Pass |
| 6 | New tier checkout accepted (test mode) | 7.3b "6 and 7" (fake Stripe); real run (Stripe test mode, 4 tiers) | Pass |
| 7 | Free creates no paid subscription | 7.3b "6 and 7" (no row; no `free` product; unknown key refused before Stripe) | Pass |
| 8 | Price-to-product mapping | 7.3b "4 and 8" (each price → its key; unknown → null; no duplicate; a price cannot link a second product) | Pass |
| 9 | Duplicate events idempotent | 7.3b "2 and 9" (same delivery twice → duplicate; one allowance) | Pass |
| 10 | Legacy keeps 5 per period | 7.3b "10"; "subscriptions" block (legacy); real run | Pass |
| 11 | Refunds and disputes | 7.3b "11" (tier refund, tier dispute hold 40); legacy refund/dispute tests; real run | Pass |
| 12 | Reconciliation clean | in 7.3b 2/9, 10, 11, 13/14 | Pass |
| 13 | Organisation isolation | 7.3b "13 and 14" | Pass |
| 14 | Customer permissions restricted | 7.3b "13 and 14" | Pass |
| 15 | Invalid product/price combinations rejected | 7.3b "15" (amount, interval, currency, unknown key, wrong invoice amount → review, swapped price refused) | Pass after F1 fix |
| 16 | Constraints reject invalid sellable/active states | 7.3b "16"; 7.3a "15" | Pass |
| 17 | Migration and rollback safety | `tests/migration/stage73b.test.ts` (3); `tests/unit/migration-3500-static.test.ts` (5) | Pass |

### 10.2 Justified updates to existing tests

Each change follows the approved D61/D64 reference data; none relaxes an assertion.

- **Exact catalogue tests** ("approved products…", 7.3a "14") assert the new ten-row and six-row
  state with `sellable`. Before 3500 they asserted the six-product, all-sellable state, which is no
  longer the approved reference data.
- **Legacy subscription tests** (`subscribed()` helper, 7 tests) record the legacy checkout as it
  was recorded before the retirement (`recordLegacySession`, a direct insert). The authoritative
  function now refuses a new legacy session, which is test 5. Their credit, renewal, failure and
  cancellation assertions are unchanged, so they now cover test 10.
- **Tests that start a new subscription checkout** use tiers instead of `plan_monthly` and
  `plan_annual`, because new subscriptions come only from tiers:
  - "double click";
  - "refused while Stripe has a live subscription".
- **7.3a mechanism tests** retire and restore a tier instead of a legacy plan:
  - "6, 7, 8, 10 and 12" uses `plan_starter`;
  - "11b and 12" uses `plan_professional`;
  - the E2E display test uses `plan_business`.

  The legacy plans are now permanently retired, and `plan_annual` can no longer be re-offered
  (constraint). "2 and 3" now checks both legacy keys as already retired.
- **Unit pricing defaults** and the **contract test** include the tiers.
- **Real test-mode run** uses the tiers for new checkouts. Its legacy subscriber scenarios are kept.

### 10.3 Local runs (all executed; counts from the runner)

| Suite | Result |
|---|---|
| Unit (`--project unit`) | 37 files, **415/415** passed (incl. static 3500: 5) |
| Database billing file | **65/65** (54 existing + 10 Stage 7.3b + 1 switches) |
| Database, full (`--project db`), first attempt | 51 failed / 357 passed / 58 skipped. Cause: local services not running. ClamAV down (`SCANNER_UNREACHABLE`, 22), `PW_CHROMIUM_PATH` not set (12), stripe-mock down (2), and dependents. Not code failures |
| Database, full, with ClamAV, stripe-mock and Chromium path | **465 passed, 1 failed** of 466: `chaos/deadline.test.ts` "a stalled worker that wakes after its lease expired…" (`succeeded: 0`) |
| Same failing file on the **base commit's code** (`64d665e`, changes stashed) | Fails identically: environmental in this container (the stalled subprocess worker), not caused by 7.3b. Not rerun further; CI decides (§11) |
| Migration harness (`M7_MIGRATION=1`, stage73a + stage73b) | **6/6** |
| E2E `tests/e2e/billing.spec.ts` (after `npm run build`) | **4/4** |
| Real Stripe test-mode run | **6/6** (§5) |
| ESLint, TypeScript, Prettier | clean |
| Production build | passed |

R3/R4 regression: R3a/R3b (both orderings of the retirement race) passed in the billing file.
7.1/7.2 credit integrity tests (`credits`, `reconciliation`, lots, rollover/signup, LOT_DRIFT) are
in the full database run and passed.

## 11. CI

### 11.1 Run 50032952780 (commit `5d80c80`): **failed**, a genuine defect

- Job `quality` (154235139406) failed at step 12, "Start local Supabase (migrations + seed)". No
  test ran after it.
- Cause: on a fresh database `supabase/seed.sql` runs after migration 3500 and inserted
  `plan_annual` with the default `sellable = true`. Postgres checks `credit_products_no_annual_offer`
  before `ON CONFLICT DO NOTHING` applies, so the seed was refused (SQLSTATE 23514).
- The local runs had applied 3500 with `supabase migration up`, which does not run the seed, so the
  defect was not visible locally.
- This was not an infrastructure failure and was not rerun.
- Fix (`supabase/seed.sql`): the seed states `sellable` explicitly and mirrors the post-3500
  catalogue (tiers offered, legacy plans not offered). The constraint was not weakened.
- Verified locally with a fresh `supabase db reset` (migrations + seed, as CI does): 10 products,
  8 offered. Then billing, credits, reconciliation and RLS **107/107** and unit **415/415**.

### 11.2 Run 50033632818 (commit `45da8ac`)

**Attempt 1: failed, infrastructure.**

- Job 154237506845, step 12: the runner could not start `supabase_db_pif-studio`
  ("failed to bind host port 0.0.0.0:54322/tcp: address already in use").
- No migration was applied (0 "Applying migration" lines); unrelated to the change.
- Re-run once (failed jobs only); no further retries.

**Attempt 2: failed, a genuine stale expectation.**

- Job 154239388499. Steps passed:
  - lint, format, typecheck;
  - unit **415/415**;
  - Supabase start (migrations + the corrected seed);
  - ClamAV ready;
  - database, storage and PDF **466/466** (37 files, incl. B7, veraPDF, golden, visual);
  - production build;
  - fault-injection check.
- E2E: **29 passed, 1 failed**. `tests/e2e/foundation.spec.ts` "register, see an empty free account…"
  still expected `£18.00/year` on the credits page. That is the legacy annual plan D61 retires from
  sale, so the assertion contradicted the approved catalogue. My earlier search for stale
  references had missed this file.
- Fix: the test now expects `Starter · £5.00/month` and asserts `£18.00/year` is absent. No
  assertion was removed.
- Local check:
  - foundation + billing E2E **8/8**;
  - full E2E 29 passed, 1 failed: `generation.spec.ts` "final PIF…", which timed out waiting for
    the generation job. That is the same container-environment worker issue as §10.3, and the
    test passed in CI attempt 2.

### 11.3 Run 50037168980 (commit `1b90d27`): **passed on the first attempt**

- Job `quality` 154249711315, 10:59:45–11:11:22 UTC, conclusion success. No retries.
- Steps:
  - lint, format, typecheck: passed;
  - unit **415/415** (37 files);
  - Supabase start (migrations 0100–3500 + seed): passed;
  - ClamAV ready;
  - database, storage and PDF **466/466** (37 files), including B7 webhook storm (500 deliveries,
    7.1 s), veraPDF, golden and visual;
  - production build: passed;
  - no fault injection in the build;
  - E2E **30/30**.

### 11.4 Summary

| Run | Commit | Attempt | Result | Cause |
|---|---|---|---|---|
| 50032952780 | `5d80c80` | 1 | failure | genuine: seed vs no-annual constraint (fixed) |
| 50033632818 | `45da8ac` | 1 | failure | infrastructure: runner port 54322 in use |
| 50033632818 | `45da8ac` | 2 | failure | genuine: stale E2E expectation of the £18 plan (fixed) |
| 50037168980 | `1b90d27` | 1 | **success** | — |

The final result is green CI on `1b90d27`. No test was disabled or weakened to obtain it.

## 12. Deviations

1. **Free card wording.** The signup switch is off, so the card does not promise credits
   unconditionally. It says new verified accounts receive 3 one-time signup credits, valid for 12
   months, "when the signup offer is active", and that any they have show in the balance. Reading
   the switch from the page would have meant new access to `app.feature_flags`, which was not
   authorised.
2. **Added guards beyond the minimum:**
   - the immutable-terms trigger;
   - the catalogue audit trigger.

   Both serve the instruction's "constraints prevent invalid catalogue states" and "audit catalogue
   changes". Neither changes a credit path.
3. **Finding F1 fix** in `lib/payments/checkout.ts` (§9). This is a one-line behavioural change to
   the cache key.
4. Test updates in §10.2.
5. Seed correction after CI run 50032952780 (§11.1).

No material architectural conflict was found.

## 13. Known limitations

- **No plan switching** (D7/D65). A subscriber cannot change tier, and a legacy subscriber cannot
  move to a tier, except by cancelling and subscribing again after the period ends. A second live
  subscription is refused.
- The rollback works only before the first tier sale or Stripe link (§4).
- The tier prices are test-mode values, not final live prices (D64-A). Business is subject to
  benchmarking.
- The legacy annual plan cannot be re-offered without a migration (D64-B constraint).
- The local `chaos/deadline` failure in this container (§10.3).
- "Free" exists only as page content and the signup-credit rules (D62/D63, switch off). It has no
  database row.

## 14. Production blockers (unchanged or new)

- Plan switching decision and implementation (D7/D65) before live sales of the tiers.
- Owner re-approval of live prices (D64-A), with Business benchmarking.
- VAT and tax (T1–T10), legal review (D30), the e-mail provider (D31), D5/D66 wording, live-payment
  approval.
- Live Stripe catalogue creation (never run), webhook endpoint, hosted migration of 3100–3500, and
  production deployment. None is authorised.
- Signup-credit and rollover activation (switches off; owner-approved change only).

## 15. Not changed

- No live Stripe object, live payment, hosted database migration, production deployment, customer
  data, AI call or processing, paid service, or production e-mail.
- No credit function, ledger, reservation, lot trigger, reconciliation function, refund or dispute
  logic.
- No legacy Stripe price archived or modified. No subscriber migrated, repriced or cancelled.
- Credit packs unchanged. Switches `credit_rollover` and `signup_credits` **off**.
- ADR 0006 stays **Proposed**.

## 16. Post-audit addendum (2026-12-17): finding F2

The independent audit of this stage found **F2, Stripe price reassignment**: `sync_stripe_prices`
(1700) could replace a product's Stripe price, after which subscribers still billed on the previous
price would no longer be recognised. That contradicted §8's "legacy prices stay recognised" for the
case of a changed `STRIPE_PRICE_*` value. It is addressed separately in Stage 7.3c (migration 3600,
`docs/reviews/milestone-7-stage-3c-implementation-report.md`). The audit also surfaced, during the
7.3c work, that this stage's seed change broke the local-only `scripts/m7-template.sh` (the seed
names `sellable`, which does not exist at its base version 3000); fixed in 7.3c (§9 there). Nothing
in §1–§15 above is rewritten.

## 17. Closure (2026-12-17): accepted by the owner (O1)

The owner formally accepted and closed Stage 7.3b in the instruction "AUTHORISATION: PREPARE STAGE
7.4a SPECIFICATION" (decision O1, `docs/decisions/0001-open-decisions.md`). This closure changes no
implementation.

- **Implementation:** migration 3500 and its rollback, the application catalogue changes and the
  test-mode tier prices are unchanged (§3–§7).
- **Test evidence:**
  - §10 local runs;
  - CI run 50037168980 on `1b90d27`, passed on the first attempt (§11.3);
  - the earlier failed runs 50032952780 and 50033632818 stay recorded in §11.1–§11.2.
- **Audit finding F2:** resolved by Stage 7.3c (`docs/reviews/milestone-7-stage-3c-closure.md`). The
  latent template-script defect is recorded in §16.
- **Restrictions still in force:**
  - Stripe test mode only;
  - no live Stripe object, hosted migration or deployment;
  - switches `credit_rollover` and `signup_credits` off;
  - tier prices approved for test mode only (D64-A, re-approval before live; Business
    benchmarking).
- **Production blockers:** unchanged (§14). In particular, plan switching (D7/D65, Stage 7.4b)
  still blocks live sales of the tiers.
