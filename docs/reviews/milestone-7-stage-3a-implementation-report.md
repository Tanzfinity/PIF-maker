# Milestone 7, Stage 7.3a: implementation report (sellable versus active)

- **Status:** **ACCEPTED and CLOSED** (2026-12-17, §0). Accepted commit `f3242d5`. **Stage 7.3b is not authorised.**
- **Date:** 2026-12-17
- **Authorisation:** owner instruction "Stage 7.3a Implementation — Catalogue v2 — Sellable Product Mechanism Only", based on `docs/reviews/milestone-7-stage-3-assessment.md` (commit `f71eb68`).
- **Implementation commit:** `b1126d0`. **Final corrections** (owner instruction "Stage 7.3a Final Corrections and Acceptance Preparation"): a deterministic R3 concurrency test (§6.2), the catalogue display filter (§6.3) and the CI history (§8), in the commit that follows `b1126d0`. Acceptance is the owner's decision.
- **Starting point:** `f71eb68`, which contains the accepted Stage 7.2 implementation `02181d0` and its closure `fe03180`. The working tree was clean before the work started, and migration number 3400 was free.
- **Switches:** `credit_rollover` and `signup_credits` stay **OFF**; nothing reads or writes them.
- **Not done (restrictions):**
  - no hosted database operation, no Vercel or preview deployment;
  - no live or test-account Stripe call;
  - no paid service;
  - no new product, price, tier or credit amount;
  - no change to the £2/£18 plans or to CLAUDE.md §3;
  - no storage add-on, no `tier_rank`, no revenue-recognition work, no tax change.


---

## 0. Formal acceptance and closure (2026-12-17)

- **Status:** **ACCEPTED and CLOSED** by the owner's decision ("Stage 7.3a Formal Closure").
- **Accepted implementation commit:** `f3242d5e000026b08c10f387cdbd8fc022bfc5fe`, branch `claude/trusting-newton-z6kose`. It contains `b1126d0` (implementation) and the final corrections. This closure changes documentation only.
- **CI run 50019126148** (evidence supplied by the owner) **passed on its first attempt**:
  - database, storage and PDF tests 455 of 455;
  - unit tests 409 of 409;
  - 29 end-to-end tests passed;
  - B7 webhook storm 5.0 s;
  - ClamAV ready.
- **Local results:** R3a and R3b concurrency tests 2 of 2; ESLint, TypeScript, Prettier and production build clean.
- **Earlier CI history:** the earlier failure (run 49959169118, attempt 1, B7 pool timeout), its investigation and the single rerun stay recorded in §8.

### 0.1 Technical closure summary

1. Both R3 orderings were tested with two separate database connections, ordered by `pg_blocking_pids` (§6.2).
2. The `FOR SHARE` lock in `record_checkout_session` was kept without modification.
3. The control run showed that, without the lock, the retirement-first test (R3a) fails.
4. The Credits and Subscription page shows only products that are both active and sellable (§6.3).
5. The application checkout check (point A) and the database guard (point B) remain authoritative; the display filter is not a control.
6. R4 processing, duplicate-delivery handling, credit granting, review creation and alert idempotency passed the reported tests (11b, R3b).
7. The Stage 7.1 and 7.2 credit-integrity mechanisms are unchanged.
8. T-L2 and `LOT_DRIFT` (`PL001`) are unchanged.
9. Migration 3400 and its rollback are unchanged from the accepted implementation.
10. No Stripe object, hosted infrastructure or production system was changed.

### 0.2 Restrictions that remain in force

- `credit_rollover` and `signup_credits` remain **OFF**. This is the reported local database state; no hosted database was independently verified.
- No hosted database migration was applied and no deployment was performed.
- No Stripe API call was made, no live payment was enabled, no paid service was activated and no customer data was processed.
- No Stage 7.3b work was started.

### 0.3 Stage 7.3b and open decisions

- **Stage 7.3b remains NOT AUTHORISED.** Accepting 7.3a is not permission to start 7.3b.
- ADR 0006 remains **Proposed**. D61 and D64 remain outstanding owner decisions.
- This closure authorises no new subscription tier, price, credit allocation or catalogue change.

### 0.4 Open limitations (not implementation failures)

- R3 was validated on the local stack with one pair of connections.
- `expireCheckoutSession` has been exercised only against the fake Stripe client.
- B7 has a relatively narrow CI connection-pool timeout margin (§8).
- Hosted validation and production readiness remain blocked by the dependencies in §11 (D-R3-5 / M-R2, S10 / D47, S11, T1–T10, legal items, CAPTCHA).

---

## 1. Implemented scope

| Rule (instruction §2) | Where it is enforced |
|---|---|
| 1. Active but not sellable is allowed | `credit_products.sellable` is independent of `active` |
| 2. Sellable requires active | `credit_products_sellable_requires_active check (not sellable or active)` |
| 3. Not sellable means no new checkout | `createCheckout` pre-check (`product_offered`) and the `record_checkout_session` check |
| 4–7. Existing subscriptions stay recognised, renew and keep their credits; Stripe price mappings stay | Recognition is unchanged: `product_for_stripe_price` still filters on `active` only (verified by the migration's postcondition and by the migration test, which shows the function is unchanged) |
| 8. History intact | No row is updated or deleted; every existing product is `sellable = true` |

---

## 2. Database migration and rollback

**Migration:** `supabase/migrations/20261217003400_catalogue_offered.sql`. It runs as one transaction (the CLI's implicit transaction).

1. `alter table public.credit_products add column sellable boolean not null default true`. This is a constant default, so it is a metadata-only change.
2. The constraint `credit_products_sellable_requires_active check (not sellable or active)`, and a column comment.
3. A new function `public.product_offered(p_key text) returns boolean`:
   - `stable security definer`, `search_path = ''`;
   - true only when the product is `active and sellable`;
   - EXECUTE revoked from `public`, `anon` and `authenticated`, granted to `service_role` only.
4. `public.record_checkout_session` is replaced. Its body is **identical to migration 1700** except for one added block:
   - if the session is **not already recorded**, the product must be `active and sellable`, read `FOR SHARE`;
   - otherwise it raises `PRODUCT_UNAVAILABLE: <key>`;
   - privileges are unchanged (`CREATE OR REPLACE` keeps the 1700 grants: service role only).
5. Postconditions (any failure rolls the migration back):
   - every product is sellable;
   - customer roles cannot execute `product_offered` or `record_checkout_session`;
   - `product_for_stripe_price` still filters on `active` and does not mention `sellable`.

**No other object changed.** The migration test (§6) compares every function definition in `public` and `app` against a database at the accepted Stage 7.2 schema. Exactly two differ: `product_offered` (new) and `record_checkout_session`.

**Not changed:**
- the five lot triggers, including T-L2;
- LOT_DRIFT `PL001`;
- the ledger, reservations, allowances, signup grants, reconciliation, refunds and disputes;
- every RLS policy, and every table grant.

**Rollback:** `supabase/rollback/20261217003400_catalogue_offered.down.sql`, one transaction.
- **Pre-retirement only.** It refuses (`M7_3A_ROLLBACK_CHECK_FAILED`), changing nothing, while any product has `sellable = false`. Dropping the column would otherwise silently put a retired product back on sale.
- It takes the table lock inside a `DO` block: the CLI sends no explicit `BEGIN`, and a bare `LOCK TABLE` is refused there. This was found by the migration test (§8).
- It restores the exact 1700 definition of `record_checkout_session` (byte-identical; checked by a static test) and drops `product_offered`, the constraint and the column. No data row is touched.
- **After a retirement**, recovery is a forward migration approved by the owner. It needs no data repair, because the flag gates only new checkouts and no credit object reads it.

---

## 3. Application checkout enforcement (point A)

`lib/payments/checkout.ts` (`createCheckout`):
- Right after the server-side price lookup, and **before** the checkout rate limit and any Stripe call (customer, price confirmation, session), it calls `product_offered`.
- `false` gives `BillingError('PRODUCT_UNAVAILABLE')`. The customer sees "This option is not available at the moment. Nothing has been charged."
- An RPC error gives `UNEXPECTED`. No database or Stripe detail is exposed.

The existing role check, organisation selection, D27/D28 rules, rate limit, price confirmation and idempotency keys are unchanged.

## 4. Database checkout enforcement (point B)

`public.record_checkout_session` checks `active and sellable` itself, so a direct service-role call cannot bypass the rule.
- Customers cannot call the function at all (tests 4, 5 and 13).
- `require_role` (owner or admin), the balance lock, `SUBSCRIPTION_EXISTS`, the one-open-subscription-checkout index and the `CHECKOUT_OPEN` mapping are unchanged.
- A replay for a session that is **already recorded** is not re-checked and keeps the existing duplicate behaviour (`CHECKOUT_OPEN`). A customer who already holds a checkout link is therefore never affected by a later retirement.

## 5. Existing subscription recognition

- Recognition is untouched: `product_for_stripe_price`, `sync_subscription`, `record_invoice_paid`, `grant_purchased_credits`, refunds by charge, disputes, reconciliation (`reconcileRecentPayments`, batch fan-out) and e-mail plan names all work for a product that is active but not sellable.
- Tests 6–10 prove the following with `plan_monthly` retired:
  - a subscription update is processed and not sent to review;
  - a renewal grants the next period's 5 credits through T-A;
  - a period whose webhook never arrived is applied by reconciliation;
  - refunds and disputes of a retired pack behave as before;
  - both reconciliations are clean.

---

## 6. Retirement race handling

| # | Scenario | Behaviour | Test |
|---|---|---|---|
| R1 | Product retired before the request | Pre-check refuses `PRODUCT_UNAVAILABLE`. **Zero Stripe calls**, no rate-limit attempt counted, nothing recorded | 2, 3 |
| R2 | Retired after the pre-check, before the session is recorded (the Stripe session already exists) | `record_checkout_session` refuses. The session is **not recorded** and its link is **never returned** to the browser. The server then expires the session at Stripe (`checkout.sessions.expire`, new `StripeApi.expireCheckoutSession`), so it can never be completed. If expiry fails, the link stays undisclosed and Stripe expires the session at `expires_at` (30 minutes). Should such a session be completed anyway, the existing unknown-session path applies (§6.1) | 11a |
| R3 | Retirement concurrent with recording | The product row is read `FOR SHARE`. A retirement `UPDATE` either waits until the session is recorded (it then becomes R4) or holds the row first, and recording waits and is then refused. There is no third outcome | R3a, R3b (§6.2) |
| R4 | Session recorded while sellable, product retired, then the customer completes | The customer has paid and the product is still recognised, so processing continues unchanged: subscription synced, invoice grants credits, pack credits granted. The session is recorded **once** for administrator review (`billing.review_required`, reason "product was retired from sale while this checkout was open (key)", through the existing idempotent `record_billing_review`), and staff get **one** `billing_review_alert` e-mail. The Stripe event is still marked **processed**, not `needs_review`, so no valid event is left unapplied. Redelivery of the event is a duplicate; another event for the same session, or reconciliation, flags nothing new | 11b |
| R5 | A double click (same nonce) after retirement, for a session recorded before it | Pre-check refuses the second click. The first link stays valid; completion follows R4 | 4 (database side) |

### 6.1 Note on R2's fallback (existing behaviour, unchanged)

- An unrecorded session that completes is sent to review ("checkout session was not created by this application") and its checkout event grants nothing.
- For a subscription, later `customer.subscription.*` and `invoice.paid` events do not consult checkout sessions. They would still sync the subscription and grant its allowance, because the product is recognised: no orphaned, unrecognised subscription can result.
- R2 makes this path practically unreachable, because the link is never disclosed and the session is expired.

### 6.2 R3: deterministic concurrency test (both orders)

`billing.test.ts` › Stage 7.3a › R3. Two separate database connections. The order is fixed by the database itself: each test waits until `pg_blocking_pids()` reports that the second backend is blocked by the first, and only then commits the first. No fixed sleep decides an outcome, and the test fails if the expected wait never occurs.

| Test | Order | Result (executed locally) |
|---|---|---|
| R3a | 1. Connection A begins and retires `credits_10` (`sellable = false`), holding the row lock. 2. Connection B calls `record_checkout_session` for `credits_10`. 3. B is confirmed blocked by A. 4. A commits. | B is refused with `PRODUCT_UNAVAILABLE: credits_10`: the `FOR SHARE` read re-checks the committed row. No checkout session, no `billing.*` audit row, no review and no alert job for the organisation |
| R3b | 1. A begins and records a pack checkout (fake Stripe session), holding the share lock. 2. B retires `credits_10`. 3. B is confirmed blocked by A; the product still reads sellable. 4. A commits; B completes. | Exactly one `open` checkout session, recorded against the product state when the lock was taken. A new checkout for the product is then refused (direct service call). Completing the recorded session follows R4: processed, 10 credits granted, redelivery is a duplicate, a second event adds nothing, exactly **one** review and **one** alert |

Both tests also check:
- the product ends `active = true`, `sellable = false`, which is a valid state;
- recognition is unchanged (`product_for_stripe_price` still returns `credits_10`);
- customers still have no EXECUTE on `record_checkout_session` (a direct call by another organisation's member is refused with `permission denied`);
- another organisation's member sees none of the sessions;
- reconciliation is clean (R3b).

**Control run (local only):** the local `record_checkout_session` was temporarily replaced by the same body without `FOR SHARE`. R3a then failed ("backend … was never blocked"), so the test depends on the lock. The original function was restored, and `pg_get_functiondef` was compared byte-for-byte with the definition before the change. No migration or repository file was changed.

### 6.3 Catalogue display (Credits and Subscription page)

- `app/(dashboard)/dashboard/credits/page.tsx` already read `credit_products` (as the signed-in user, under the existing select policy). The query now also reads `active` and `sellable`.
- The plans and packs shown for purchase are only those that are active **and** sellable. Presentation, layout and prices are unchanged.
- If the catalogue cannot be read, nothing is offered. If no plan or no pack is offered, a short neutral line says so.
- This is a **display filter, not a control**. The checkout pre-check (point A) and `record_checkout_session` (point B) remain authoritative.
- The server-action allow-list (six keys) is unchanged; a non-sellable key is refused by the server regardless.
- No retirement function or administration screen was added.

E2E test: `tests/e2e/billing.spec.ts` › "a product that is not sellable is not shown for purchase (Stage 7.3a)".
1. Retire `plan_annual` and `credits_25` (they stay active).
2. The page shows the monthly plan and the 10-credit pack, and neither retired product.
3. Restore both; the page shows them again.

---

## 7. Tests and actual results (all executed locally on 2026-12-17)

### 7.1 Required cases → tests

| Case | Test |
|---|---|
| 1 Active and sellable can be bought | `billing.test.ts` › Stage 7.3a › 1 |
| 2 Non-sellable refused before Stripe | › 2 and 3: a counting proxy records **no** Stripe call; no `rate_limit_buckets` row |
| 3 Inactive refused | › 2 and 3 (`credits_1` inactive and not sellable) |
| 4 Database recording refuses non-sellable | › 4, 5 and 13 (`PRODUCT_UNAVAILABLE: credits_10`) |
| 5 Direct invocation cannot bypass | › 4, 5 and 13: a direct service-role call is refused; customers get `permission denied` |
| 6 Subscription recognised after retirement | › 6, 7, 8, 10 and 12 (`product_for_stripe_price`, update processed) |
| 7 Renewal events process | Same test: renewal `invoice.paid` → processed |
| 8 Recurring credits continue | Same test: periods 0, 1 and 2 each granted 5 |
| 9 Refunds and disputes unaffected | › 9 (full refund; dispute held, then won and released) |
| 10 Reconciliation recognises | › 6, 7, 8, 10 and 12 (`reconcileRecentPayments` applies a missed renewal); clean reconciliations |
| 11 Retirement race | › 11a (R2) and › 11b (R4); R1 in › 2 and 3; R3 in › R3a and R3b (§6.2); R5 in › 4 |
| 12 Duplicate webhooks idempotent | Renewal redelivered → duplicate, no extra credits; R4 redelivered → duplicate, one review |
| 13 RLS and permissions | › 4, 5 and 13 (no EXECUTE for customers; catalogue still readable; no update of `credit_products`); `rls.test.ts` "customers cannot call any service-only function" covers `product_offered` automatically |
| 14 Default sellability | › 14: all six products unchanged and sellable; default `true`, not null; switches off |
| 15 Constraint | › 15: `UPDATE … active = false` on a sellable product and `INSERT … active false, sellable true` are both rejected |

### 7.2 Results

| Suite | Result |
|---|---|
| Database (`--project db`): `billing`, `credits`, `reconciliation`, `rls` | **94 of 94 passed** (`billing` 52, including the 9 new Stage 7.3a tests) |
| Unit (`--project unit`), including the new `tests/unit/migration-3400-static.test.ts` (6 tests) and the 3100/3300 static tests | **409 of 409 passed** (36 files) |
| Migration harness, `tests/migration/stage73a.test.ts` (local only, `M7_MIGRATION=1`, **not CI**): 3400 on the 7.2 schema changes exactly two functions; the rollback is refused while a product is retired and changes nothing; the rollback restores a `pg_dump` identical to the 7.2 schema with every product row kept; 3400 re-applies | **3 of 3 passed** |
| ESLint, `tsc --noEmit`, Prettier `--check .` | exit 0 |
| `npm run build` | succeeded |

**Final corrections (executed locally on 2026-12-17):**

| Suite | Result |
|---|---|
| `billing.test.ts` › R3 (R3a, R3b) | **2 of 2 passed**; the control run without `FOR SHARE` failed R3a as expected |
| Database: `billing.test.ts` and `rls.test.ts` in full | **76 of 76 passed** |
| Unit: `migration-3400-static.test.ts` and `payments.test.ts` | **11 of 11 passed** |
| E2E: `tests/e2e/billing.spec.ts` (production build, local stack) | **3 of 3 passed**, including the new catalogue test |
| ESLint, `tsc --noEmit`, Prettier `--check .`, `npm run build` | exit 0 / succeeded |

Not re-run, by instruction:
- the Stage 7.2 suite, because no credit object changed (proved by the function comparison above);
- the full historical campaign;
- performance (O8).

D-R3-4 does not apply: no credit-lot operation changed.

---

## 8. CI

CI runs the database suites, unit tests and E2E tests on a fresh stack with every migration, including 3400. The migration-harness test above is local-only.

**Implementation commit `b1126d0`, CI run 49959169118:**

- **Attempt 1: failed.** One test failed: the existing stress test "B7: webhook storm (Stage 4.7)" (500 concurrent deliveries of 50 events). `begin_stripe_event` got "Timed out acquiring connection from connection pool" after 10.7 s. The three preceding passing runs took 6.1–6.4 s for the same storm. Every other test passed (452 of 453 database, storage and PDF tests).
- **Investigation:**
  - Eight interleaved local runs of B7 gave comparable timings: 3.09–3.49 s with the Stage 7.3a change, 3.10–3.48 s without it.
  - The failed run's total duration (353 s) is in line with earlier passing runs (276–358 s).
  - Stage 7.3a adds one read (`product_offered`) per completed checkout, not per delivery.
- **Rerun:** only the failed job was re-run, once. No code or test was changed between the attempts.
- **Attempt 2: passed.** 453 of 453 database, storage and PDF tests, 409 of 409 unit tests, B7 storm 6.8 s, ClamAV ready.
- **Observation (existing CI infrastructure, not a Stage 7.3a defect):** B7 runs within a few seconds of the local API's connection-pool acquisition timeout on CI runners, so it can fail transiently. The margin existed before this stage. It should be watched, and widened if it recurs (for example a smaller storm or a larger pool in CI), under a separate decision.

**Final corrections commit `f3242d5`, CI run 50019126148:** passed on the first attempt. Database, storage and PDF tests 455 of 455, unit tests 409 of 409, 29 end-to-end tests passed, B7 storm 5.0 s, ClamAV ready. Recorded from the evidence supplied by the owner at closure (§0).

---

## 9. Security and integrity assessment

| Protection | Status |
|---|---|
| Lot triggers (T-A, T-L1, T-L2 byte-identical, T-R, T-S), LOT_DRIFT `PL001` | Unchanged: no function or trigger definition differs except the two named (§2) |
| Append-only ledger, reservations and locking, idempotency keys | Unchanged |
| Soonest-expiring first, signup separation, rollover and expiry rules | Unchanged; switches off |
| RLS and organisation isolation | Policies unchanged; the new function is service-role only; customers still read the catalogue and cannot write it |
| Webhook signature verification and idempotency | Unchanged; duplicate deliveries tested |
| Refund, dispute and reconciliation safeguards | Unchanged; tested with a retired product |
| SEC-L5 (no default PUBLIC EXECUTE) | Explicit `revoke … from public, anon, authenticated` |
| Error disclosure | Customers see only `PRODUCT_UNAVAILABLE` and its fixed message |

---

## 10. Deviations from the assessment

1. **Stripe session expiry for R2** (`StripeApi.expireCheckoutSession`) was added. The assessment relied on the link never being disclosed; the instruction asks that no orphaned session can be completed.
2. **R4 reuses `record_billing_review`** (existing, idempotent per object) and keeps the event **processed**, instead of a new review state, so valid events are never marked for review.
3. **The UI now shows only active and sellable products** (§6.3, final corrections). The server-action allow-list still uses the static six keys; the server refuses a non-sellable key regardless.
4. **Assessment test C10** (`credits_per_period` on a price change) was not added: it is not among the 15 required cases and concerns Stage 7.4.
5. **No retirement function or UI.** Retiring a product remains a direct, service-level database change (an owner decision under D61); admin functions belong to Stage 7.9.

## 11. Remaining limitations and blockers

- R3 is now tested deterministically in both orders (§6.2). The tests cover one connection pair on the local stack, not hosted conditions.
- B7's narrow CI connection-pool margin (§8) is an existing infrastructure observation.
- The review flag in R4 uses the product's state when the webhook is processed. A product retired after completion but before a delayed webhook also produces a review item: conservative, never a loss of credits.
- `expireCheckoutSession` has not been exercised against Stripe or stripe-mock; it is covered only by the in-memory fake, and no Stripe call was authorised.
- **Stage 7.3b** (tiers, retiring £2/£18, v2 test prices, CLAUDE.md §3) needs D61, D64 and separate authorisation.
- Hosted testing stays blocked by D-R3-5 / M-R2, S10 / D47 and S11. Production stays blocked by T1–T10, the legal items and CAPTCHA.
- ADR 0006 stays Proposed.
