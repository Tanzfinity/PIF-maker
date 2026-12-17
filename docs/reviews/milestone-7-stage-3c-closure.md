# Milestone 7, Stage 7.3c: formal closure (2026-12-17)

**Status: ACCEPTED — F2 RESOLVED.** Stage 7.3c (Stripe price-link guard) was implemented,
independently audited and accepted. Implementation report:
`docs/reviews/milestone-7-stage-3c-implementation-report.md` (§0–§14).

## 1. Audit verdict and scope

**Verdict (independent technical audit): ACCEPTED — F2 RESOLVED.**

**Scope audited:**
| Item | Reference |
|---|---|
| Original implementation | commit `88db98d` |
| Rollback-safety correction (after source review) | commit `4ba566f` |
| Migration | `supabase/migrations/20261217003600_price_link_guard.sql` |
| Rollback | `supabase/rollback/20261217003600_price_link_guard.down.sql` |
| Application change | one line in `confirmStripePrice` (`lib/payments/checkout.ts`) |

**Confirmed by the audit:**
- Existing linked Stripe prices cannot be silently reassigned when billing records depend on them.
- Historical subscription recognition is protected.
- Checkout refuses invalid price changes before creating a Stripe Checkout Session.
- The rollback checks checkout sessions, subscriptions and payments before removing the guard.
- An unsafe rollback is refused without changing the database.
- Safe pre-sale rollback remains possible.
- The relevant regression and migration tests passed.

## 2. Finding F2

**F2, Stripe price reassignment: RESOLVED.**

`sync_stripe_prices` could replace a product's Stripe price while subscribers were still billed on
the earlier price. `product_for_stripe_price` then no longer recognised it, so their renewals would
have been sent to review without credits.

## 3. Final behaviour

**Migration 3600** adds one `BEFORE UPDATE OF stripe_price_id, stripe_livemode` trigger on
`public.credit_products`, `credit_products_price_guard`. It raises `PRICE_LINKED` when all three hold:
- the product already has a Stripe price;
- the link (price ID or live flag, including a change to null) would change;
- the product is referenced by any `checkout_sessions.product_key`, `subscriptions.credit_product_id` or `payments.credit_product_id`.

The migration:
- allows first links, identical repeats and corrections of unreferenced products;
- replaces no existing function and writes no data;
- revokes execute on the guard from customer roles.

**Checkout** maps `PRICE_LINKED` to `PRODUCT_UNAVAILABLE` before any Stripe session is created.

**The rollback** works in this order:
1. it locks `credit_products`;
2. it refuses with `M7_3C_ROLLBACK_CHECK_FAILED`, before dropping anything, while any product with a Stripe price has a reference in those three tables;
3. otherwise it drops only the trigger and its function, writing no data.

## 4. Evidence

- **CI:** run **50089727005** on `88db98d`, passed on the first attempt.
  - Unit 420/420.
  - Database 472/472, including the six Stage 7.3c tests, with ClamAV ready and the B7 webhook storm passing.
  - Build passed.
  - E2E 30/30.
- **Correction `4ba566f`, validated locally, not by a further full CI run:**
  - The correction changed only the rollback script, which CI never applies, the local-only migration harness, one static check and documentation.
  - Migration harness: 13/13 (7.3c 7, 7.3b 3, 7.3a 3).
  - Static checks: 6/6.
  - Negative control: the previous rollback failed exactly the three refusal cases.
  - Lint, typecheck and format were clean.
  - The commit was marked `[skip ci]`; the implementation CI covered is unchanged.
- **Local:** the full local runs are listed in report §7, including the negative control in which the unguarded database reproduced F2.

## 5. Remaining operational limitations

1. **Price rotation is blocked by design.** A product in use that needs a different Stripe price
   must become a new product (new key). Its checkout fails with `PRODUCT_UNAVAILABLE` until then.
2. **No alert on a refused re-link.** The refusal rolls back and `BillingError`s are not logged by
   the billing action. Visibility depends on the Admin Console work (N10, D74).
3. **Live launch prerequisite.** Live prices must be linked in a database without test-mode billing
   history (`docs/billing/stripe.md` §10 item 4).
4. **Local test databases.** The real Stripe test-mode project and the database suite link different
   price IDs. Run `npx supabase db reset` between them. CI is not affected.
5. **Rollback is pre-sale only.** After the first referenced, linked product, removing the guard
   needs an owner-approved forward migration.
6. **Pre-existing gaps, both low risk:** a record already orphaned before 3600 stays orphaned (none
   exist locally or in CI), and subscriptions created outside the application are sent to review as
   before.

## 6. Unchanged

- **Approved commercial decisions:**
  - Free £0 with three conditional signup credits;
  - Starter £5 / 5, Basic £7 / 10, Professional £10 / 20, Business £14 / 40 credits per month, all with the same features;
  - packs unchanged;
  - annual billing deferred;
  - legacy £2 and £18 subscribers keep their recognition and renewals;
  - no customer repriced, moved or cancelled.
- **Switches:** `credit_rollover` and `signup_credits` off. AI disabled. PDF generation restrictions unchanged.
- **Infrastructure:** no live Stripe object, hosted migration, deployment, paid service or production e-mail.
- **ADR 0006** stays **Proposed**.
- **Stage 7.3b** (commercial catalogue): its audit raised F2, which is now resolved. This closure does not itself record Stage 7.3b as accepted; that remains the owner's decision (Stage 7.4 assessment §9, decision O1).
