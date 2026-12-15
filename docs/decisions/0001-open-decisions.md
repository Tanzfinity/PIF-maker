# 0001 — Product, technical and tax decisions

Status: **partly resolved** (updated 2026-12-15). Resolved items are recorded in
[ADR 0002](0002-approved-architecture-decisions.md). The rest remain open, each with a
recommendation and the milestone that needs it.

## Resolved (see ADR 0002)

| # | Question | Decision |
|---|---|---|
| 1 | Can free accounts buy credits and generate without subscribing? | **Yes.** No monthly allowance for free customers. |
| 2 | Multi-user organisations | **Full role model in the database now**; simple UI; invitations UI later |
| 3 | Hosting region | **Supabase Frankfurt `eu-central-1`**; Vercel functions `fra1` |
| 4 | VAT | **Configurable Stripe Tax, collection off** until professionally confirmed; tax-inclusive list prices |
| — | Background jobs | Postgres queue with leases, retries, dead-letter and admin visibility; not cron-dependent |

## Open — product and technical

| # | Question | Recommendation | Needed by |
|---|---|---|---|
| D1 | Can an **incomplete** PIF be generated as a stored version, and does it cost a credit? | Free on-screen/PDF **preview** (watermarked, not stored). Generating a stored incomplete version is allowed after explicit confirmation and costs a credit like any other version. | M5 |
| D2 | Are small corrections (typos, address fixes) free re-generations? | No exceptions in v1: any content change makes a new chargeable version. Revisit with customer feedback. | M5 |
| D3 | Fair-use limits: AI document runs per month and storage quota | Free: 5 runs, 250 MB. Subscriber: 100 runs, 2 GB. Config-driven. | M2/M3 |
| D4 | Malware-scanning provider | Managed API with an EU region, or ClamAV in an EU worker container if M5 chooses one | M2 |
| D5 | Purchased-credit dormancy and expiry wording | No expiry while the account exists; define dormancy; lawyer to confirm | M4 |
| D6 | Refunds of partially used packs | Pro-rata refund of unused credits only | M4 |
| D7 | Plan switching | Only at renewal, no proration, in v1 | M4 |
| D8 | Do disputes freeze credit use? | Freeze purchased-credit use while a dispute on a pack is open | M4 |
| D9 | PDF worker location | Decided by the M5 spike | M5 |
| D10 | Long-term free storage for dormant free accounts | Keep files while the account exists; warn before any policy change; storage quota applies | M7 |
| D11 | OpenAI EU data residency / zero-retention eligibility | Apply before M3 goes beyond test data | M3 |
| D12 | CAPTCHA provider | Cloudflare Turnstile | M1/M7 |
| D13 | Qualified regulatory reviewer: who, and when | Engage before M6; profiles stay `draft` until then | M6 |
| D14 | Default backstop tick frequency | 5 minutes (configurable); confirm against Vercel plan limits | M1 |

## Open — tax and accounting (for an accountant or tax adviser)

Nothing here is assumed in the system. Tax collection stays off until each item is answered.

| # | Question |
|---|---|
| T1 | What is the business's UK VAT registration status, and should it register voluntarily? |
| T2 | Is the service an "electronically supplied service" for UK and EU VAT purposes? |
| T3 | EU B2C sales: when must VAT be charged? Distance-selling thresholds may not apply to a non-EU-established supplier. Is non-Union OSS registration required, and from when? |
| T4 | EU and UK B2B sales: reverse-charge handling, and whether a business customer pays the tax-inclusive list price or a net amount |
| T5 | Should business customers be shown ex-VAT prices (this would need separate Stripe Prices)? |
| T6 | Treatment of Northern Ireland customers for services |
| T7 | What customer-location evidence must be kept, and for how long? |
| T8 | VAT invoice requirements for subscriptions and one-time pack purchases (Stripe-generated invoices or receipts) |
| T9 | Currency: GBP only for EU customers in v1? |
| T10 | Revenue recognition: prepaid purchased credits (deferred revenue, unused credits) and annual subscriptions |
