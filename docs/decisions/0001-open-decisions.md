# 0001 — Product, technical and tax decisions

Status: **partly resolved** (updated 2026-12-15). Resolved items are recorded in
[ADR 0002](0002-approved-architecture-decisions.md) and
[ADR 0003](0003-generation-charging-privacy-and-preservation.md). The rest remain open, each with
a recommendation and the milestone that needs it.

## Resolved (see ADR 0002 and ADR 0003)

| # | Question | Decision |
|---|---|---|
| 1 | Can free accounts buy credits and generate without subscribing? | **Yes.** No monthly allowance for free customers. |
| 2 | Multi-user organisations | **Full role model in the database now**; simple UI; invitations UI later |
| 3 | Hosting region | **Supabase Frankfurt `eu-central-1`**; Vercel functions `fra1` |
| 4 | VAT | **Configurable Stripe Tax, collection off** until professionally confirmed; tax-inclusive list prices |
| — | Background jobs | Postgres queue on Vercel Functions only (no permanent process, no paid queue), leases, retries, dead-letter, admin retry (ADR 0002/0003) |
| D1 | Incomplete PIF generation | Free, unlimited (rate-limited) **draft previews**, not stored. A stored final PIF costs 1 credit for a new major version even if incomplete (with confirmation and watermark). Completing it later by adding documents is a **free minor revision**. (ADR 0003) |
| D2 | Free corrections | Deterministic **materiality rules v1**: minor revisions free, material product or formulation changes cost 1 credit, technical re-renders free (ADR 0003) |
| D14 | Backstop frequency | **5 minutes**, configurable (ADR 0003) |
| — | AI privacy | Platform gate off by default, per-scope consent, per-document exclusion, stateless calls (ADR 0003) |
| — | CPSR preservation | Immutable originals, hash, source, signature metadata; package export; no page merge (ADR 0003) |
| — | Regulatory language | Context-aware claim-assertion controls, not a word ban (ADR 0003) |
| D17 | Materiality and corrections | Material/minor categories kept. **Corrections** of spelling and data-entry errors are free (automatic spelling rule or customer declaration with reason). Only **actual** material changes cost 1 credit, after an itemised review and explicit confirmation. Change history, revision log and abuse review as safeguards. Deterministic and server-side. (ADR 0004) |

## Open — product and technical

| # | Question | Recommendation | Needed by |
|---|---|---|---|
| D3 | Fair-use limits: AI document runs per month and storage quota | Free: 5 runs, 250 MB. Subscriber: 100 runs, 2 GB. Config-driven. | M2/M3 |
| D4 | Malware-scanning provider | Managed API with an EU region, or ClamAV in an EU worker container if M5 chooses one | M2 |
| D5 | Purchased-credit dormancy and expiry wording | No expiry while the account exists; define dormancy; lawyer to confirm | M4 |
| D6 | Refunds of partially used packs | Pro-rata refund of unused credits only | M4 |
| D7 | Plan switching | Only at renewal, no proration, in v1 | M4 |
| D8 | Do disputes freeze credit use? | Freeze purchased-credit use while a dispute on a pack is open | M4 |
| D9 | PDF worker location | Decided by the M5 spike | M5 |
| D10 | Long-term free storage for dormant free accounts | Keep files while the account exists; warn before any policy change; storage quota applies | M7 |
| D11 | OpenAI DPA, zero-data-retention and EU data residency: apply and confirm, then complete the `ai-data-processing.md` §2 checklist | Apply during M1–M2 so the answer is known before M3 | M3 (real data) |
| D12 | CAPTCHA provider | Cloudflare Turnstile. This is Supabase Auth configuration with no schema impact, so it doesn't block M1. | M7 |
| D13 | Qualified regulatory reviewer: who, and when | Engage before M6; profiles stay `draft` until then | M6 |
| D15 | Professionally prepared, digitally signed **sample CPSR** for a fictional product, licensed as a test fixture | Commission from a qualified safety assessor | M5 |
| D16 | Approval to create cloud accounts and projects (Supabase staging in Frankfurt, Vercel Pro project, Stripe test account, Sentry EU) | M1 is built and tested locally; staging is created only on approval | End of M1 |
| D18 | Account and organisation deletion vs record retention (billing FKs restrict deletion; AI-consent FK blocks user deletion; statutory periods) | Anonymise personal data, keep billing and ledger rows for the statutory period, lawyer to confirm | M2 (deletion UI), M7 |
| D19 | GitHub secret scanning, push protection and branch protection (cannot be verified from the development session) | Enable all three; require CI on `main` | Before any staging secret |
| D20 | Database trigger on Supabase-managed `storage.objects` blocking overwrite and delete for all roles | Time-boxed M2 spike; adopt if compatible, else application layer and tests only | M2 |

Full analysis of D3–D20 for Milestone 2: `docs/reviews/milestone-1-technical-review.md` §3.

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
