# Billing: customer disclosures and consent records (D30)

**Status:** prepared for legal review. Nothing here is legal advice, and none of it is final.
**Live payments stay disabled** (`ALLOW_LIVE_PAYMENTS` unset) until a qualified lawyer has
reviewed the subscription terms, the cancellation process, the consumer rights that apply and any
14-day cancellation waiver, and the owner has approved the result.

This document lists what the customer must be told, when, and what the system must record as
proof. The lawyer confirms, corrects or removes each item. The capture screens and the consent
table are built only after that review, so the wording is not written twice.

## 1. Who is a consumer

PIF Studio sells to cosmetics businesses, but many customers are sole traders or hobby makers who
may count as consumers. Checkout already records a customer type (`consumer` / `business`), the
billing country and any VAT number on every payment.

**Question for the lawyer (L1):** may we rely on a customer's own business/consumer declaration,
and must every customer be given consumer-level information anyway?

## 2. Information before the contract

These must be shown before the customer pays, on the pricing page and on the step before Stripe
Checkout. Questions L2–L9 apply to the UK (Consumer Contracts Regulations 2013 and the Consumer
Rights Act 2015) and to the EU (Consumer Rights Directive 2011/83/EU as implemented in each member
state).

| # | Disclosure | Where | Today |
|---|---|---|---|
| L2 | Trader identity: legal name, geographic address, contact email | pricing, checkout step, terms, emails | Not written (business details are not decided) |
| L3 | Main characteristics: what a subscription and a credit include, the 5 monthly credits and that they expire at the end of each period, that purchased credits do not expire while the account exists (D5 wording), that a credit is used only for a new major PIF version | pricing, checkout step | Partly on the credits page; final wording missing |
| L4 | Total price including any taxes: £2.00 per month, £18.00 per year, packs £1.29 / £6.45 / £12.90 / £32.25; that prices are VAT-inclusive list prices or that no VAT is charged (depends on T1) | pricing, checkout step, Stripe Checkout | Prices shown; tax statement depends on T1–T10 |
| L5 | Contract duration, automatic renewal, how and when to cancel, and that cancellation takes effect at the end of the paid period | pricing, checkout step, terms | Not written |
| L6 | The 14-day right to cancel, how to exercise it, and the model cancellation form | terms, confirmation email | Not written |
| L7 | When the right to cancel is lost or reduced (see §3) | checkout step, confirmation email | Not written |
| L8 | Refund policy: refunds for packs (unused credits removed in proportion, D6) and for subscriptions | terms, refund email | Behaviour built (D6); wording not written |
| L9 | What happens to documents and credits after cancellation (documents stay accessible; purchased credits are kept; allowance ends at period end) | pricing, terms, cancellation email | Behaviour built; wording not written |

## 3. The 14-day cancellation right and its waiver

The approved product gives access, and credits, at once. Without the right consent, a consumer
could cancel within 14 days after using them.

- **Credits (digital content supplied immediately).** UK and EU rules allow the right to cancel
  to be lost once supply starts, but only with the consumer's **express consent** to immediate
  supply **and** their **acknowledgement** that they lose the right. Both must be confirmed on a
  durable medium.
  - **L10:** is a PIF credit "digital content", a "service", or neither?
- **Subscriptions (a service).** If the consumer expressly asks for the service to start within
  the 14 days, they may still cancel, but may be charged for what was supplied.
  - **L11:** how should the monthly allowance be valued for that charge, and does using a credit
    count as full performance?
- **L12:** the exact wording of the consent and the acknowledgement, and whether a single
  checkbox may cover both (the usual advice is two separate, unticked statements).

## 4. Subscription rules

- **L13 (UK, Digital Markets, Competition and Consumers Act 2024, subscription contracts
  regime):** which duties apply and from when. This includes key information before the
  contract, reminder notices before renewal (especially of the annual plan), easy cancellation
  online in a single step, and refunds for unused periods in some cases. Commencement dates and
  secondary legislation must be confirmed by the lawyer.
- **L14:** must the annual plan send a renewal reminder before it renews, and how long before?
  The email architecture (`docs/billing/stripe.md` §11) can add one more template.
- **L15:** is Stripe's Customer Portal (cancel at period end, two clicks) easy enough, or is a
  cancel button inside PIF Studio required?
- **L16 (EU):** online cancellation function ("withdrawal button", Directive (EU) 2023/2673)
  where it applies to EU consumers, and its application date.

## 5. Confirmations on a durable medium

After a purchase, the customer needs a confirmation that repeats the pre-contract information
(L2–L9), the terms version, and any consent or acknowledgement from §3. Today the
`subscription_started` and `pack_purchased` emails confirm the purchase only.

- **L17:** confirm the content. The email templates gain the legal block once it is written.

## 6. Consent records the system must keep

When the capture is built, one immutable row per checkout should hold:

| Field | Purpose |
|---|---|
| organisation, user, Stripe Checkout Session ID | links consent to the payment |
| product key and price shown (minor units, currency) | proves the price disclosed |
| customer type declared (consumer / business) and billing country | which rules applied |
| terms version and privacy notice version (content hash) | which text was accepted |
| `consent_immediate_supply` (true/false) with the exact statement version | §3 consent |
| `acknowledge_loss_of_cancellation_right` (true/false) with the statement version | §3 acknowledgement |
| timestamp (server), IP country | evidence |
| confirmation email job ID and sent time | durable-medium proof |

These would live in a new append-only table (for example `billing_consents`) with the same RLS
pattern as `payments`: admins of the organisation can read, the server writes, nobody updates or
deletes, and rows are kept for the limitation period the lawyer gives (**L18**). This is a
proposed schema change. It is not built, and it needs approval with the legal wording.

Stripe Checkout can also show a terms-of-service checkbox (`consent_collection.terms_of_service`)
and custom text. **L19:** is that enough on its own, or must the consent be captured in PIF
Studio before redirecting? A record on our side is needed either way.

## 7. What is already true

- Live payments are refused in configuration, at the webhook and in the setup script.
- Cancellation is at period end through Stripe's portal; documents stay accessible and purchased
  credits are kept after cancellation.
- Refunds remove only unused credits (D6). Disputes hold credits and never reverse consumed
  credits (D8).
- Tax collection is off (T1–T10, `docs/billing/tax-questions.md`).
