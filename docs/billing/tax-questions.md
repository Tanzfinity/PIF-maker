# VAT and tax questions for an accountant (T1–T10)

**Status:** all open. Tax collection is **off** (`TAX_MODE=off`) and stays off until each question
is answered and the owner approves the change. Nothing in the system assumes an answer.

## What the system does today

- Prices are fixed, **tax-inclusive list prices**. *Updated 2026-12-21 (Batch 2C-0; this list
  previously showed only the £2 / £18 plans):* the catalogue offered for new sales in Stripe test
  mode (D64-A, approved for test-mode implementation only; live prices need the owner's
  re-approval) is Starter £5.00 (5 credits), Basic £7.00 (10), Professional £10.00 (20) and
  Business £14.00 (40) per month, monthly billing only (annual deferred, D64-B). The legacy plans
  £2.00 per month and £18.00 per year are retired from new sales and still honoured for existing
  subscribers (D61). Packs £1.29 / £6.45 / £12.90 / £32.25 (D64-C). Stripe Prices use
  `tax_behavior: inclusive`.
- No VAT is calculated or shown, and Stripe Tax is not enabled. Tax ID collection in Checkout is
  off.
- Every payment records the billing country, the IP country, the customer type
  (consumer/business, self-declared), any VAT number, the tax mode, the tax amount (0) and a tax
  breakdown (empty).
- All charges are in GBP.
- Tax calculation (`lib/payments/tax.ts`) is separate from pricing (`lib/payments/pricing.ts`),
  so a decision changes configuration, not prices.

## Questions

Answer each one in writing; the answer decides the configuration shown.

| # | Question | Why it matters | What the answer changes |
|---|---|---|---|
| T1 | Is the business VAT-registered in the UK, must it register (turnover threshold), and should it register voluntarily? | Decides whether UK VAT is charged at all, and whether the list prices (the D64-A tiers and the legacy £2 / £18 plans) include 20% VAT | `TAX_MODE`, Stripe Tax registration, wording on prices and receipts |
| T2 | Is a PIF Studio subscription, and a credit pack, an "electronically supplied service" for UK and EU VAT? Are credits vouchers (single- or multi-purpose)? | Decides the place of supply, and whether VAT is due when a pack is bought or when a credit is used | Tax code on each Stripe product; tax point |
| T3 | EU consumers: must VAT be charged from the first sale (the €10,000 threshold applies only to EU-established suppliers)? Is non-Union OSS registration required, and from when? | Selling to EU consumers may require EU VAT at the customer's local rate from the first euro | Stripe Tax EU registration; prices may stay inclusive (smaller margin) or vary by country |
| T4 | UK and EU business customers: does the reverse charge apply, which evidence of business status is needed (a valid VAT number?), and does a business pay the inclusive list price or a net price? | B2B treatment differs from B2C | Checkout tax-ID collection, VAT number validation, invoice text |
| T5 | Should business customers see ex-VAT prices? | That needs separate Stripe Prices or tax-exclusive behaviour for businesses | Catalogue (separate Prices) and the pricing page; prices are not changed without owner approval |
| T6 | How are customers in Northern Ireland treated for these services? | NI follows EU rules for goods but UK rules for services; confirm for this service | Country handling for GB-NI addresses |
| T7 | Which evidence of the customer's location must be kept (two non-contradictory items for EU digital services), and for how long? | Billing country and IP country are recorded today; confirm this is enough | Retention period and extra fields (for example the card's issuing country) |
| T8 | What must a VAT invoice or receipt show for subscriptions and packs, and may Stripe's invoices and receipts be used? | Invoices must carry the required particulars | Stripe invoice settings, receipt email content (D31) |
| T9 | May EU customers be charged in GBP only in version 1? | Currency affects the displayed and invoiced amounts | Currency list in the catalogue |
| T10 | Revenue recognition: when is revenue from prepaid credits recognised (on purchase, on use, on expiry), how are unused purchased credits treated, and how is the annual plan recognised month by month? | Credits are a liability until used | Accounting exports from the credit ledger; no change to product behaviour |

## Also for the accountant (no decision yet)

- **Stripe fees.** At about 20p + 1.5% for UK cards, the £1.29 pack loses about 17% and the
  legacy £2 monthly plan about 11.5% to fees; the £5 Starter tier about 5.5%, or about 6% with
  Stripe Billing's recurring-volume fee (Stripe estimates to confirm). Pricing is unchanged; this
  is information only.
- **Refunds and disputes.** How refunds (D6) and lost disputes (D8) adjust VAT already
  accounted for, once VAT is charged.

## After the answers

The owner approves the configuration. Then, in Stripe test mode first: register for tax in
Stripe where required, set the product tax codes, switch `TAX_MODE`, add tests for each country
and customer type, and update the terms and receipts. Live collection starts only with the
owner's approval to activate live payments.
