# Milestone 7, Stage 7.3c: Stripe price-link guard (audit finding F2), implementation report

**Status: ACCEPTED — F2 RESOLVED (independent technical audit, 2026-12-17).** Implementation
`88db98d`, rollback-safety correction `4ba566f`. Formal closure: §14 and
`docs/reviews/milestone-7-stage-3c-closure.md`. Stripe test mode only. No live Stripe object, live
payment, hosted migration, deployment or production infrastructure. Switches `credit_rollover` and
`signup_credits` stay **off**. AI stays disabled. No price, product key, credit quantity or
subscription term changed.

## 0. Summary

The independent Stage 7.3b audit found **F2, Stripe price reassignment**.
`public.sync_stripe_prices` (1700) overwrote `credit_products.stripe_price_id` whenever a different
Stripe price was configured, and `public.product_for_stripe_price` recognises only the current
price. A subscriber still billed on the previous price (Stripe subscriptions keep their price) would
stop being recognised:
- renewals would be sent to review without credits;
- subscription status changes would stop syncing;
- a pack checkout opened on the previous price would grant nothing.

Refunds and disputes were not affected, because they are keyed by charge.

Migration 3600 adds one `BEFORE UPDATE` trigger, `credit_products_price_guard`. Once any checkout
session, subscription or payment references a product, its `stripe_price_id` and `stripe_livemode`
cannot change (`PRICE_LINKED`). Checkout maps that refusal to `PRODUCT_UNAVAILABLE` before any Stripe
Checkout Session is created.

The local negative control confirmed the fix: with the guard removed, 5 of the 6 new database tests
fail, and the control run reproduced F2 in the local database (three products silently re-linked).
With the guard in place, all pass.

## 1. Authorisation and scope

- **Authorised:** the owner's Stage 7.3c instruction (2026-12-17), approving the read-only
  assessment's proposal including the one-line checkout error mapping.
- **Scope followed:**
  - migration 3600 and its rollback;
  - the guard on `stripe_price_id` and `stripe_livemode`;
  - first link, identical repeats and corrections of unused products preserved;
  - no existing function rewritten;
  - no billing business logic changed;
  - the `PRICE_LINKED` mapping in checkout;
  - focused database, static, migration and regression tests;
  - documentation;
  - one CI run against the final implementation commit.

## 2. Root cause (confirmed)

| Element | Fact |
|---|---|
| `credit_products.stripe_price_id` (0400) | One price per product (`unique`); no history of earlier prices |
| `sync_stripe_prices` (1700:32) | Updates the link whenever the price ID or live flag differs; audits `billing.price_linked` |
| `product_for_stripe_price` (1700:74) | `where stripe_price_id = p_price and active`: an earlier price returns null |
| Trigger path | `confirmStripePrice` (`lib/payments/checkout.ts`) at every checkout, with the configured `STRIPE_PRICE_*` |
| Affected webhook paths | `applySubscription`, `applyInvoicePaid`, `applyInvoiceFailed`, pack `checkout.session.completed` |
| Not affected | Refunds, disputes, ledger, allowances, existing payments: keyed by charge or stored product IDs |
| 3500 guards | `credit_products_terms_guard` fixed the commercial terms but not the Stripe link |

## 3. The correction

**Guard function and trigger.**
- `app.credit_products_price_guard()`:
  - `security definer`, empty `search_path`, so the reference check sees every organisation's rows whatever the caller;
  - execute revoked from public, anon and authenticated.
- Trigger: `BEFORE UPDATE OF stripe_price_id, stripe_livemode ON public.credit_products FOR EACH ROW`.

**It raises `PRICE_LINKED: product <key> is linked to Stripe price <id> and is referenced by billing records; add a new product`** when all three conditions hold:
1. the old `stripe_price_id` is not null;
2. the new price ID or live flag differs from the old one, including a change to null;
3. the product is referenced by any `checkout_sessions.product_key`, `subscriptions.credit_product_id` or `payments.credit_product_id`. This is the same test as the 3500 rollback guard.

**Still allowed:**
- the first link (null to a price);
- identical mappings (`sync_stripe_prices` updates no row, so the trigger never fires);
- corrections on a product no billing record references.

**Application change (one line, `lib/payments/checkout.ts`, in `confirmStripePrice`):**
`if (error?.message.startsWith('PRICE_LINKED')) throw new BillingError('PRODUCT_UNAVAILABLE');`
`confirmStripePrice` runs before `createCheckoutSession`, so no Stripe session is created. The
customer sees the existing "This option is not available at the moment. Nothing has been charged."

**Concurrency.** `sync_stripe_prices` locks the product row `FOR UPDATE`, and `record_checkout_session`
(3400) reads it `FOR SHARE`, so a re-link and a new checkout are serialised. Subscriptions and pack
payments are always preceded by a checkout session recorded by this application.

**Unchanged:**
- `sync_stripe_prices`, `product_for_stripe_price`, `record_checkout_session`, `sync_subscription`,
  `record_invoice_paid` and the refund, dispute, ledger, lot and reconciliation functions;
- the 3400/3500 constraints and triggers;
- catalogue values, Stripe objects and switches.

## 4. Migration and rollback

**`supabase/migrations/20261217003600_price_link_guard.sql`.** One transaction (the CLI's implicit transaction).
- **Preconditions:** 1700 and 3500 objects exist; the guard does not exist yet.
- **Creates** the function and trigger, and revokes execute.
- **Postconditions:**
  - the trigger exists and is enabled;
  - no customer role can execute the function;
  - recognition stays keyed on `active` only;
  - both switches are off.
- **Writes no data.**

**`supabase/rollback/20261217003600_price_link_guard.down.sql`** (as corrected after the
independent review, §13):
- **Pre-sale only.** It first locks `credit_products` (`SHARE ROW EXCLUSIVE`, which conflicts with the `FOR SHARE` read in `record_checkout_session`). It then refuses with `M7_3C_ROLLBACK_CHECK_FAILED`, before dropping anything, if any product with a non-null `stripe_price_id` is referenced by `checkout_sessions.product_key`, `subscriptions.credit_product_id` or `payments.credit_product_id`.
- Otherwise it drops the trigger, then the function.
- Postcondition: neither remains.
- Reads nothing beyond the check and writes no data.

## 5. Files changed

| File | Change |
|---|---|
| `supabase/migrations/20261217003600_price_link_guard.sql` | New: the guard |
| `supabase/rollback/20261217003600_price_link_guard.down.sql` | New: its rollback |
| `lib/payments/checkout.ts` | One line: `PRICE_LINKED` → `PRODUCT_UNAVAILABLE` |
| `tests/integration/db/billing.test.ts` | New describe "Stage 7.3c: Stripe price-link guard" (6 tests); one justified update to 7.3b test "4 and 8" (§7.2); `asService` import |
| `tests/unit/migration-3600-static.test.ts` | New: 5 static checks |
| `tests/migration/stage73c.test.ts` | New: CLI migration harness, 3 tests (local only, `M7_MIGRATION=1`) |
| `scripts/m7-template.sh` | `--no-seed` on the reset to 3000, with comment (§9; a latent Stage 7.3b defect) |
| `docs/billing/stripe.md` | §2 price links fixed once used; §8 tests; §10 new live prerequisite (item 4) |
| `docs/database/schema.md` | `credit_products` row |
| `docs/decisions/0001-open-decisions.md` | F2 entry under the Stage 7.3b section |
| `docs/reviews/milestone-7-stage-3b-implementation-report.md` | §16 post-audit addendum (nothing above it rewritten) |
| `CLAUDE.md` | §20 status line |
| `docs/reviews/milestone-7-stage-3c-implementation-report.md` | This report |

## 6. Tests mapped to the required proofs

All in `tests/integration/db/billing.test.ts`, describe "Stage 7.3c", unless stated otherwise.

| Required proof | Test |
|---|---|
| First-time linking still works | "first link, a correction on an unused product, then refusal once referenced (one rolled-back transaction)" (probe product `m73c_probe` inserted and removed in one rolled-back transaction, so the catalogue never changes) |
| Repeating the same mapping is idempotent | Same test (identical repeat before and after the product is referenced returns 0, no audit) and "repeating the configured mappings is idempotent, also concurrently" (all 10 products, then 3 concurrent repeats, all 0; `billing.price_linked` count unchanged) |
| A different price cannot silently replace a historically used price | "a referenced product cannot be re-linked: open checkout session, subscription, pack payment": for each reference type, refused with `PRICE_LINKED` via `sync_stripe_prices` (different price, live flip) and via direct SQL as `postgres` and as `service_role` (different price, null, live flip); row, audit and recognition unchanged |
| Checkout fails before any Stripe session | "checkout with a different configured price fails with PRODUCT_UNAVAILABLE before any Stripe session": `BillingError('PRODUCT_UNAVAILABLE')`, fake-Stripe session count unchanged, no `checkout_sessions` row, link unchanged; the configured price still opens a checkout |
| Existing subscriptions on historical prices stay recognised; renewals grant the correct credits | "after refused re-links, historical prices stay recognised…": after refused re-links, the legacy £2 renewal grants 5 and the Business renewal grants 40; a failed renewal is recorded as `failed`; `customer.subscription.updated` syncs cancellation at period end |
| Pack completion on the historical price | Same test: a pack checkout opened before the refused re-link completes and grants 10 credits |
| Refunds and disputes stay correctly associated | Same test: a refund of the legacy first invoice (`refunded`) and a dispute on the Business renewal (`disputed`, 40 held per D8) attach to the original payments, products (`plan_monthly`, `plan_business`) and subscriptions; no unrecognised-price review; reconciliation clean |
| 7.3a/7.3b protections intact | "7.3a and 7.3b protections are unchanged…": `IMMUTABLE` terms, no annual offer, `sellable ⇒ active`, legacy not offered but recognised, customers cannot execute the guard, switches off; plus the full 7.3a/7.3b describes in the same file (§8) |
| Migration structure | `tests/unit/migration-3600-static.test.ts`: no `create or replace`; exactly one new function and one trigger on the two columns; no data writes; the three references and `PRICE_LINKED`; revokes; the rollback drops only the trigger and function and writes no data |
| Migration apply / rollback / re-apply | `tests/migration/stage73c.test.ts` on a 3100–3500 clone: only `app.credit_products_price_guard()` differs; catalogue, billing rows and audit identical; first link and unused-product correction allowed; the rollback restores the exact 7.3b schema with every row kept; re-apply works |

## 7. Local runs (all executed; counts from the runner; local stack, fake Stripe or stripe-mock only)

### 7.1 First attempts, not concealed

1. **New 7.3c describe, run 1: 5 passed, 1 failed.** The historical-recognition test replayed `checkout.session.completed` for a legacy session. Stage 7.3a correctly reviews that as "retired during checkout". Test-authoring error: an existing legacy subscriber completed checkout before the retirement, so the replay was removed, with a comment. No code changed.
2. **Run 2: 5 passed, 1 failed.** The test asserted no review at all, but a dispute legitimately records "dispute opened" (existing behaviour). The assertion was narrowed to what the test proves: no unrecognised-price review for the legacy and pack organisations, and exactly `['dispute opened']` for the disputed tier organisation.
3. **Run 3: 6/6 passed.**
4. **Negative control.** The 3600 rollback was applied to the local database and the 7.3c describe re-run: **5 failed, 1 passed** (the idempotency test, which holds with or without the guard). That run itself reproduced F2: `plan_basic`, `plan_monthly` and `plan_starter` were silently re-linked to other price IDs. 3600 was re-applied (trigger present). The re-applied guard then correctly refused to repair those rows, so the local database was reset (`npx supabase db reset`, migrations plus seed, as CI does). Local synthetic data only.
5. **Migration harnesses, first attempt: setup failed.** The `m7_base` template had been removed by the reset. Rebuilding it exposed the template-script defect (§9). After the fix: 9/9.
6. **Regression set, second consecutive run on the reused database: 1 failure.** In 7.3b test "4 and 8", the guard (`PRICE_LINKED`) now refuses before the unique index when `plan_basic` is already referenced (§7.2). The first run on a fresh database had passed 113/113.

### 7.2 Justified update to an existing test

7.3b test "4 and 8" asserts that one Stripe price cannot be linked to a second product
(`plan_basic` ← `plan_starter`'s price) and expected `duplicate key|unique`. With 3600, a `BEFORE`
trigger runs before the unique index, so when `plan_basic` is already referenced the refusal is
`PRICE_LINKED`. The test's purpose is unchanged and still proven:
- it now accepts either refusal (`duplicate key|unique|^PRICE_LINKED: product plan_basic`);
- it additionally asserts that both products' links are unchanged.

Without this update the suite depended on test order and on whether the database was fresh.

### 7.3 Final local results

| Run | Result |
|---|---|
| `billing.test.ts` + `credits.test.ts` + `reconciliation.test.ts` + `rls.test.ts`, twice in a row on the same database | **113/113** both times (billing 71, of which 6 new) |
| `tests/integration/stripe/contract.test.ts` (stripe-mock) | **4/4** |
| `npm run test:unit` | **420/420** (38 files; 5 new static checks) |
| `M7_MIGRATION=1` `stage73a` + `stage73b` + `stage73c` | **9/9** |
| `npm run lint`, `npm run typecheck`, `npm run format` | clean |

**Deliberately not run** (credit efficiency, per the instruction):
- PDF, AI, storage, chaos, soak and performance campaigns: no credit-writing path, job or PDF code changed;
- the real Stripe test-mode project: no Stripe object changes;
- a local production build and E2E: CI runs both.

## 8. Preserved behaviour

- **Legacy subscribers:** £2/£18 renewals, payments, refunds, disputes and recognition are unchanged.
  The legacy prices stay linked and recognised, and are now protected from being moved.
- **Stage 7.3a:** offered versus recognised, both checkout refusals and the retirement race are
  unchanged; the full 7.3a describe passes.
- **Stage 7.3b:**
  - tiers, legacy retirement, no annual offer, fixed terms and catalogue audit are unchanged;
  - the 3500 rollback guard is unchanged (it already refuses once a tier is linked);
  - the full 7.3b describe passes, with the one justified update in §7.2.
- **Credit integrity (7.1/7.2):**
  - no credit function, lot trigger, ledger or reconciliation object changed;
  - `reconcile_balances()` and `reconcile_lots()` are clean in the new tests;
  - the credits and reconciliation suites pass;
  - no balance discrepancy or failed reconciliation occurred.
- **Security and RLS:**
  - the guard is a trigger function with execute revoked from public, anon and authenticated (tested);
  - customers still cannot update `credit_products`;
  - RLS suite passes;
  - no secret in the repository.

## 9. Deviation: `scripts/m7-template.sh` (latent Stage 7.3b defect)

The Stage 7.3b seed change (explicit `sellable` values for all ten products, commit `45da8ac`)
broke the local-only template script. It resets the database to migration 3000 **with** the seed,
and `sellable` does not exist at 3000 (`MigrationSeedError … column "sellable" … does not exist`).
Stage 7.3b did not notice because `m7_base` already existed locally. CI does not run this script.

The fix adds `--no-seed` to that one reset, with a comment. Up to 3000 the seed only repeated the
six products migration 1700 inserts (`on conflict do nothing`), so the template's data is identical:
verified as the six legacy rows in the rebuilt `m7_base`. Running today's seed at 3000 would also
pre-insert the tiers and break 3500's precondition. The fix was needed to run the required
migration harness tests and touches no runtime code.

## 10. Risks and compatibility

1. **Price rotation is blocked by design.** Changing a used product's Stripe price makes its checkout
   fail with `PRODUCT_UNAVAILABLE` until a new product key is added through the governed 3500 path.
   The refused attempt is not written to the database (it rolls back), and `BillingError`s are not
   logged by the billing action. An operator learns of it only from the customer-facing checkout
   error or by retrying the sync. No review record or alert is added: that was out of the approved
   one-line scope and is a candidate follow-up for the admin console.
2. **Live launch.** Live prices must be linked in a database without test-mode billing history
   (`docs/billing/stripe.md` §10 item 4).
3. **Local test databases.** The real Stripe test-mode run and the database suite link different
   price IDs; run `npx supabase db reset` between them (`docs/billing/stripe.md` §8). CI is not
   affected.
4. **Not covered, both pre-existing and low risk:**
   - a record already orphaned before 3600 stays orphaned (none exist locally or in CI);
   - subscriptions created outside this application are already sent to review.
5. **Option (b), a historical price-to-product mapping, was not implemented.** As assessed, a
   governed mapping table is only needed if the owner later wants price rotation for a product in
   use.

## 11. CI

One run against the final implementation commit, **`88db98d`**: workflow "CI", job "quality",
**run 50089727005, passed on the first attempt** (no re-run).

| Step | Result (from the job log) |
|---|---|
| Lint, format, typecheck | passed |
| Unit (`npm run test:unit`) | **420/420** (38 files) |
| Database (`npm run test:db`) | **472/472** (37 files; 466 before plus the 6 new Stage 7.3c tests); ClamAV ready; B7 webhook storm 500 deliveries, credits granted exactly once |
| Production build | passed (22 static pages) |
| E2E (`npm run test:e2e`) | **30/30** |

This result is recorded in a docs-only commit marked `[skip ci]`, so that recording it does not start
a second run. The migration harness (`M7_MIGRATION=1`) is local only and is not part of CI (§7.3).

## 12. Not changed

- Prices, product keys, credit quantities, intervals, tax behaviour and Stripe test objects (no
  Stripe API call was made).
- Legacy subscription behaviour; refund, dispute, ledger, credit and reconciliation logic.
- Annual billing, plan switching (D7/D65), signup credits and rollover. Both switches stay **off**.
- No live Stripe object or payment, hosted migration, deployment, production infrastructure, AI call
  or paid service.
- ADR 0006 stays **Proposed**. (At the time of implementation Stage 7.3b and Stage 7.3c were not accepted; Stage 7.3c was accepted on 2026-12-17, §14.)

## 13. Correction after independent review: rollback safety (2026-12-17)

**Review finding.** The rollback as committed in `88db98d` dropped the guard unconditionally. A
rollback after the first sale would therefore silently reopen F2 for live billing records.

**Correction (rollback script only).** `supabase/rollback/20261217003600_price_link_guard.down.sql`
now refuses before dropping anything when a product linked to a Stripe price is referenced by any of
the three billing tables (§4). It raises
`M7_3C_ROLLBACK_CHECK_FAILED: a product linked to a Stripe price is referenced by billing records;
the price-link guard must stay`. Without such references it behaves as before.

**Not changed:**
- migration 3600;
- the checkout line;
- every billing function and business rule;
- prices, keys, credits, terms, Stripe objects and switches.

**Tests:**
| Test | What it proves |
|---|---|
| `tests/migration/stage73c.test.ts`, 3 new cases (one per reference type), each on its own clone | With `plan_basic` linked and one `checkout_sessions`, `subscriptions` or `payments` reference, the rollback fails with `M7_3C_ROLLBACK_CHECK_FAILED`. The trigger and function remain; schema dump, catalogue and billing rows are byte-for-byte unchanged; the guard still refuses a re-link afterwards (`PRICE_LINKED`) |
| Same file, 1 new case (permitted pre-sale) | A referenced product without a Stripe price plus a linked but unreferenced product is allowed. Only `app.credit_products_price_guard()` disappears from the function set; the trigger is gone; the schema equals the exact 3100–3500 schema; catalogue and billing rows are unchanged |
| Same file, existing case | The original rollback / re-apply case still passes unchanged |
| `tests/unit/migration-3600-static.test.ts`, 1 new check | The refusal precedes the first `drop`; all three reference conditions and `stripe_price_id is not null` are present. The existing "drops only the trigger and function, writes no data" check still holds |

**Local results (executed; counts from the runner):**
- `M7_MIGRATION=1` `stage73c` + `stage73b` + `stage73a`: **13/13** (7.3c 7, 7.3b 3, 7.3a 3). All passed on the first run.
- **Negative control:** the same 7.3c harness run against the previous rollback script (from `88db98d`, swapped in temporarily, then restored) fails exactly the **3 refusal cases** (4 passed).
- Static checks `migration-3600-static`: **6/6**.
- Lint, typecheck and format: clean.

**CI.** Not re-run, as instructed: the correction changes only the rollback script (never applied by
CI), the local-only migration harness, one static unit check and documentation. The commit is marked
`[skip ci]`. The last full CI run remains 50089727005 on `88db98d` (§11), and the implementation it
covered is unchanged.

Stage 7.3c stayed not accepted until this correction had been independently reviewed; it was then accepted (§14).

## 14. Formal closure (2026-12-17)

**Independent audit verdict: ACCEPTED — F2 RESOLVED.** The audit covered the implementation
(`88db98d`), the rollback-safety correction (`4ba566f`), migration
`20261217003600_price_link_guard.sql` and its rollback. It confirmed that:
- linked Stripe prices cannot be silently reassigned while billing records depend on them;
- historical subscription recognition is protected;
- checkout refuses a changed price before creating a Stripe Checkout Session;
- the rollback checks checkout sessions, subscriptions and payments before removing the guard;
- an unsafe rollback is refused without changing the database;
- a safe pre-sale rollback remains possible;
- the relevant regression and migration tests passed.

**Evidence.** CI run 50089727005 on `88db98d` passed on the first attempt (§11). The correction
`4ba566f` changed only the rollback script, the local-only migration harness, one static check and
documentation. It was validated locally (§13: harness 13/13, static 6/6, negative control), not by a
further full CI run. The implementation CI covered is unchanged.

Closure document: `docs/reviews/milestone-7-stage-3c-closure.md`. Nothing in §0–§13 was rewritten
apart from the status lines.

