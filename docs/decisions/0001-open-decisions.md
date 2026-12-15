# 0001 — Product, technical and tax decisions

Status: **partly resolved** (updated 2026-12-15, Milestone 2). Resolved items are recorded in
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
| D3 | Fair-use limits: AI document runs per month and storage quota | **M2 (owner):** configurable, placeholder values clearly marked (`STORAGE_QUOTA_DEFAULT_BYTES` 250 MiB, per-organisation override `organisations.storage_quota_bytes`, upload 25 MiB, uploads 60/h, previews 120/h). **Still open:** the commercial values, and AI run limits (M3). | M3 (AI), M7 (values) |
| D4 | Malware-scanning provider | **M2 (owner):** ClamAV container for development and CI only (refused on Vercel by config validation). Hosted uploads stay quarantined, never marked clean. **Still open:** choose, configure and test a hosted scanner (paid service needs approval). | Before any hosted upload |
| D5 | Purchased-credit dormancy and expiry wording | No expiry while the account exists; define dormancy; lawyer to confirm. **M4:** nothing expires purchased credits in code; the wording is not written. | Live payments |
| D6 | Refunds of partially used packs | Pro-rata refund of unused credits only. **M4 (provisional, owner to confirm):** unused credits removed in proportion to the refunded share, rounded up, cumulatively; never negative, shortfall recorded; full invoice refund voids that period's allowance; partial invoice refund goes to review (`docs/billing/stripe.md` §6) | Live payments |
| D7 | Plan switching | Only at renewal, no proration, in v1. **M4:** switching is disabled in the portal configuration; a customer cancels and subscribes again. Switching at renewal is not built. | Live payments |
| D8 | Do disputes freeze credit use? | Freeze purchased-credit use while a dispute on a pack is open. **M4 (provisional, differs from this recommendation):** no freeze; the payment is flagged for review, a lost dispute removes unused credits. Not changed without the owner's decision. | Live payments |
| D9 | PDF worker location | Decided by the M5 spike | M5 |
| D10 | Long-term free storage for dormant free accounts | Keep files while the account exists; warn before any policy change; storage quota applies | M7 |
| D11 | OpenAI DPA, zero-data-retention and EU data residency: apply and confirm, then complete the `ai-data-processing.md` §2 checklist | **M3:** built behind a separate approval switch (`AI_LIVE_PROVIDER_APPROVED`); only the in-process mock has run. **Still open:** every checklist item, and the owner's activation approval. | Before any real data |
| D12 | CAPTCHA provider | Cloudflare Turnstile. This is Supabase Auth configuration with no schema impact, so it doesn't block M1. | M7 |
| D13 | Qualified regulatory reviewer: who, and when | **M2 (owner):** GB, NI and EU profiles v1 seeded as `draft` with 18 presence-only rules each; UI says "draft, awaiting professional review". **Still open:** the reviewer, and approval of profiles, rules and wording. | M6 |
| D15 | Professionally prepared, digitally signed **sample CPSR** for a fictional product, licensed as a test fixture | Commission from a qualified safety assessor | M5 |
| D16 | Approval to create cloud accounts and projects (Supabase staging in Frankfurt, Vercel Pro project, Stripe test account, Sentry EU) | **M2 (owner):** no paid accounts; work continues in the development environment and CI. **Still open:** staging approval. It is needed to verify D20 against hosted Supabase and to test a hosted scanner (D4). | Before staging |
| D18 | Account and organisation deletion vs record retention (billing FKs restrict deletion; AI-consent FK blocks user deletion; statutory periods) | **M2 (owner):** built the deletion-request workflow (document deletion requests keep the bytes), data export, account-closure requests (recorded, nothing deleted) and a retention-policy table (5 policies, all `pending_legal_review`, automatic action `none`). **Still open:** legal review of each retention period and any permanent-deletion procedure. | Before launch (legal) |
| D19 | GitHub secret scanning, push protection and branch protection | **M2:** checked through the API. None could be verified as enabled; branch protection and rulesets are unavailable on the current plan. Details and owner checklist: `docs/security/repository-protection.md`. **Still open:** owner action (may need a paid plan). | Before any staging secret |
| D20 | Database trigger on Supabase-managed `storage.objects` blocking overwrite and delete for all roles | **M2: adopted** after a compatibility assessment (`docs/reviews/d20-storage-trigger-assessment.md`). Scoped to API roles, owner-only kill switch, permanent CI tests. **Still open:** repeat the assessment on hosted Supabase (needs D16). | Before production |
| D21 | Generation jobs have a 120 s timeout, but a worker run has a 50 s budget (Vercel function 60 s). Since migration 13, shorter jobs are claimed first; a generation job is still claimed when nothing else is due, but cannot finish inside the run | Decide in the M5 spike: lower the generation timeout to fit, or give the PDF worker its own function and budget (links to D9) | M5 |
| D22 | Wizard fields per market: notification wording (SCPN for GB; CPNP for NI and the EU, as in `regulatory-risks.md` §1) and any market-specific steps | Confirm with the regulatory reviewer (D13) | M6 |
| D23 | A user who belongs to several organisations works in their first membership; there is no organisation switcher yet | **M3 (P1):** AI actions require an explicitly selected organisation (selection cookie, validated against memberships, and cross-checked with the organisation id in each form); Settings and the assistant show a selector. **Still open:** non-AI pages still use the first membership; extend explicit selection to them with the invitations UI. | With invitations |
| D24 | May a CPSR ever be sent to an AI service (for example to summarise or index it)? | **Decided by the owner (2026-12-15): never**, whatever the consents. Enforced in the pipeline and in database triggers on jobs, usage events, extractions and suggestions (migration 1600; `docs/reviews/pre-milestone-4-decisions.md` §1) | Decided |
| D25 | AI fair-use limits and cost ceiling per tier | **M3 (P2):** placeholders: free 20 runs/month, subscriber 100, 30/hour, £0.50 monthly cost ceiling per organisation, 60 000 characters per document. **Owner (2026-12-15): keep as configurable placeholders, not commercial limits.** Cost ceiling now enforced by worst-case reservation (migration 1600). Cost model and the ceiling-versus-allowance finding: `docs/reviews/pre-milestone-4-decisions.md` §2 | Before live AI |
| D26 | Model choice and price table (and when a stronger model is justified) | **M3 (P3):** none chosen. Owner: compare at least three models on synthetic documents before choosing. Harness and mock baseline built; live comparison needs approval of paid calls, a test key and network access (`docs/reviews/pre-milestone-4-decisions.md` §3) | Before live AI |
| D27 | Who may pay and manage billing for an organisation | **M4 (provisional):** owners and admins only; editors and viewers see balances but cannot buy | Live payments |
| D28 | A second live subscription for the same organisation (two tabs, portal edge cases) | **M4 (provisional):** never merged or cancelled automatically; recorded for review and refunded by staff. One open subscription checkout per organisation prevents most cases. | Live payments |
| D29 | Checkout session expiry and checkout rate limit | **M4 (placeholders):** 30 minutes (`CHECKOUT_EXPIRY_MINUTES`); 20 attempts per organisation per hour | Live payments |
| D30 | UK and EU consumer rules for subscriptions and digital services: 14-day cancellation right and its waiver for immediate supply, pre-contract information, renewal reminders, easy cancellation (including the DMCC Act 2024 subscription rules when in force) | **M4:** not implemented. Checkout has no terms acceptance or waiver acknowledgement yet; cancellation is at period end through the portal. Needs legal review before live payments. | Live payments |
| D31 | Customer billing emails (receipt, renewal reminder, failed payment, cancellation) | **M4:** none sent by the application; Stripe's emails in test mode only. Choose Stripe emails or Resend before live payments. | Live payments |

Full analysis of D3–D20 for Milestone 2: `docs/reviews/milestone-1-technical-review.md` §3. Milestone 2
outcome: `docs/reviews/milestone-2-report.md`.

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
