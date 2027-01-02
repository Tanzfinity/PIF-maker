# Selling the plans by number of products

Built on 2 January 2027 after the owner's go-ahead ("Yes, go ahead") to build the Maker, Studio and Brand plans and
their payments **in Stripe test mode, with no real money**. Preview only, **not accepted**. Live payments stay off.
The rules for counting products are in `docs/architecture/product-places.md`; the prices are in `lib/plans/catalogue.ts`.

| | Maker | Studio | Brand |
|---|---:|---:|---:|
| Month | £7.00 | £15.00 | £29.00 |
| Year | £70.00 | £150.00 | £290.00 |

These plans replace the credit plans and packs of CLAUDE.md §3 **wherever the switch `product_limits` is on**. There the
old products can no longer be bought (`createCheckout` refuses). Where the switch is off, everything is as before. No
old table, function, price or Stripe object was changed or removed, and existing credits stay usable.

## What the customer can do

| Action | When | Payment |
|---|---|---|
| Choose a first plan | At once, after Stripe confirms the payment | Full price, Stripe-hosted checkout |
| More products, or monthly to yearly with at least as many products | At once | The difference, shown before confirming |
| Fewer products, or yearly to monthly | When the paid time ends; can be taken back until then | Nothing now |
| Cancel, change the card, see invoices | Stripe's customer portal (the existing configuration) | The plan runs to the end of the paid time |

- Only owners and administrators can do this. Other members see the plan, not the payments.
- A card that is refused changes nothing: the customer is sent to Stripe's page for that invoice. If it stays unpaid
  Stripe drops the change.
- While a renewal is unpaid and Stripe is still trying, the plan stays. It ends with the subscription.
- Above the limit of a smaller plan nothing is taken away; only finishing a new product waits for room.

## How it works

| Part | Where |
|---|---|
| Buying, showing the price of a change, changing, taking back | `lib/plans/billing.ts` |
| Entrance for Stripe's messages, missed payments, daily check | `lib/plans/webhook.ts` |
| Reading a subscription from Stripe and storing the copy | `lib/plans/events.ts` |
| The Stripe calls | `lib/plans/stripe.ts` |
| Page | `app/(dashboard)/dashboard/credits/product-plans.tsx` |
| Tables `app.plan_prices`, `app.plan_subscriptions`, `app.plan_payments`, `app.plan_locks`; `app.organisation_plans.source` | migration 4010 |

- **Stripe is the source of truth.** Each event makes the application read the subscription again and replace its copy.
  An older answer never replaces a newer one. Repeated, late or swapped events change nothing.
- The webhook address is the same as before. `lib/plans/webhook.ts` looks first: objects marked `family: products`, and
  schedules, refunds and disputes of a stored subscription or payment, are handled there. Everything else goes unchanged
  to the credit billing (`lib/payments/webhook.ts`, not edited). The mark only says which code handles an object. The organisation comes from the Stripe customer, the plan from the price id, and both must
  match the database. The daily check reads these subscriptions as well.
- The amount is confirmed three times: the price at Stripe must equal `catalogue.ts`, the database accepts only the
  approved amount, and a change is made only for the sum the customer saw (valid for 30 minutes).
- Refunds and disputes are recorded. They do not change a plan by themselves.
- One purchase or change at a time in an organisation (`app.plan_locks`), so two open tabs cannot buy twice. If a second
  subscription appears all the same, staff are told, its payment is recorded, and it takes over when the first one ends.
- A customer with an earlier credit plan keeps it, sees it, and must cancel it before choosing a new plan.
- A plan given by staff stays until the organisation has a subscription.

## Setting up (test mode)

`scripts/stripe-plans-setup.mts` creates the six prices, found later by lookup key (`pif_products_maker_month` …). Done
on 2 January 2027 in the Stripe test account. A deployment needs only the existing `STRIPE_SECRET_KEY` and
`STRIPE_WEBHOOK_SECRET`. Without them the page says that payments are not available.

A webhook endpoint for the preview was created in Stripe test mode on 2 January 2027. Its id, address and secret are not
in this repository, which is public.

`scripts/stripe-plans-check.mts` runs the whole life of a plan against real Stripe test mode with test clocks and the
local database, then deletes what it made. It does not fill in Stripe's own checkout page.

## Open

- **Stripe's setting for unpaid renewals** must end the subscription after the last try ("cancel" or "mark unpaid"). With
  "leave past due" an unpaid plan would never end. Check this before launch.
- Differences under £0.30 are added by Stripe to the next payment; the page says so.
- **Final PIFs** are included in these plans since migration 4020 (owner go-ahead of 2 January 2027): they need a free
  product place and no credit, see `docs/architecture/product-places.md`. Final PDF generation itself stays off (D37).
- Before real money: wording of renewal, cancelling and refunds and the UK subscription rules (D30), VAT (T1–T10),
  e-mails about renewals and failed payments (D31, D78), the prices themselves, and a paid hosting plan.
- The names, limits and prices on the public pages come from the same list, `lib/plans/catalogue.ts`.
