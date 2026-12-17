# Milestone 7, Stage 7.3a: implementation report (sellable versus active)

- **Status:** Implemented — Awaiting Owner Review. Not accepted. **Stage 7.3b is not authorised.**
- **Date:** 2026-12-17
- **Authorisation:** owner instruction "Stage 7.3a Implementation — Catalogue v2 — Sellable Product Mechanism Only", based on `docs/reviews/milestone-7-stage-3-assessment.md` (commit `f71eb68`).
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
| R3 | Retirement concurrent with recording | The product row is read `FOR SHARE`. A retirement `UPDATE` either waits until the session is recorded (it then becomes R4) or is seen first (R2). There is no third outcome | Row-lock semantics; not raced in a test (§9) |
| R4 | Session recorded while sellable, product retired, then the customer completes | The customer has paid and the product is still recognised, so processing continues unchanged: subscription synced, invoice grants credits, pack credits granted. The session is recorded **once** for administrator review (`billing.review_required`, reason "product was retired from sale while this checkout was open (key)", through the existing idempotent `record_billing_review`), and staff get **one** `billing_review_alert` e-mail. The Stripe event is still marked **processed**, not `needs_review`, so no valid event is left unapplied. Redelivery of the event is a duplicate; another event for the same session, or reconciliation, flags nothing new | 11b |
| R5 | A double click (same nonce) after retirement, for a session recorded before it | Pre-check refuses the second click. The first link stays valid; completion follows R4 | 4 (database side) |

### 6.1 Note on R2's fallback (existing behaviour, unchanged)

- An unrecorded session that completes is sent to review ("checkout session was not created by this application") and its checkout event grants nothing.
- For a subscription, later `customer.subscription.*` and `invoice.paid` events do not consult checkout sessions. They would still sync the subscription and grant its allowance, because the product is recognised: no orphaned, unrecognised subscription can result.
- R2 makes this path practically unreachable, because the link is never disclosed and the session is expired.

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
| 11 Retirement race | › 11a (R2) and › 11b (R4); R1 in › 2 and 3; R5 in › 4 |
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

Not re-run, by instruction:
- the Stage 7.2 suite, because no credit object changed (proved by the function comparison above);
- the full historical campaign;
- performance (O8).

D-R3-4 does not apply: no credit-lot operation changed.

---

## 8. CI

One CI run on the commit with this report. Its result is given in the completion message, and its run id is recorded in CLAUDE.md's status line.
- CI runs the database suites (including the new tests) on a fresh stack with every migration, including 3400.
- The migration-harness test above is local-only.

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
3. **The UI and the server-action allow-list still use the static six keys** (assessment §4.2 item 3 is deferred to 7.3b). Every product is sellable today, so the lists agree; the server refuses a non-sellable key regardless.
4. **Assessment test C10** (`credits_per_period` on a price change) was not added: it is not among the 15 required cases and concerns Stage 7.4.
5. **No retirement function or UI.** Retiring a product remains a direct, service-level database change (an owner decision under D61); admin functions belong to Stage 7.9.

## 11. Remaining limitations and blockers

- R3 relies on PostgreSQL row-lock semantics; no concurrent race test was written.
- The review flag in R4 uses the product's state when the webhook is processed. A product retired after completion but before a delayed webhook also produces a review item: conservative, never a loss of credits.
- `expireCheckoutSession` has not been exercised against Stripe or stripe-mock; it is covered only by the in-memory fake, and no Stripe call was authorised.
- **Stage 7.3b** (tiers, retiring £2/£18, v2 test prices, CLAUDE.md §3) needs D61, D64 and separate authorisation.
- Hosted testing stays blocked by D-R3-5 / M-R2, S10 / D47 and S11. Production stays blocked by T1–T10, the legal items and CAPTCHA.
- ADR 0006 stays Proposed.
