# 0001 — Product, technical and tax decisions

Status: **partly resolved** (updated 2026-12-15, Milestone 4 review: D6, D8, D27, D28, D29 approved). Resolved items are recorded in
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
| D6 | Refunds of credit packs | **Approved (M4 review):** unused credits removed in proportion to the refunded share (rounded up, cumulative). Only unused credits; consumed credits never silently reversed (recorded as an audited shortfall); every adjustment in the ledger; never negative. Full invoice refund voids that period's allowance; partial invoice refund goes to review. (`docs/billing/stripe.md` §6) |
| D8 | Payment disputes | **Approved (M4 review), replaces "no freeze":** on an open dispute, unused credits from that payment are put on hold; consumed credits are not reversed; won → released; lost → held credits removed, used credits recorded as a shortfall. Every step in the ledger and audit log; dispute states only move forward, so late or duplicate webhooks cannot reverse them. (`docs/billing/stripe.md` §6) |
| D27 | Who may pay for an organisation | **Approved:** owners and admins only, for subscriptions, packs and the billing portal; enforced in the server action and in SQL |
| D28 | Duplicate subscriptions | **Approved direction, improved:** a live subscription in the database, an open subscription checkout, or a live subscription found in Stripe each blocks a new subscription checkout. A duplicate Stripe still creates is flagged for review, and staff and the organisation's owners and admins are emailed. Nothing is cancelled automatically; a customer or administrator decides. |
| D29 | Checkout expiry | **Approved:** 30 minutes (`CHECKOUT_EXPIRY_MINUTES`). The rate limit (20 checkout attempts per organisation per hour) remains a placeholder. |

## Milestone 5 (PDF engine)

| # | Question | Current state | Recommendation | Blocks |
|---|---|---|---|---|
| D21 | Generation timeout (120 s) vs worker budget (50 s) | **Resolved, for your acceptance:** separate render and package jobs with 45 s leases; measured 2–4 s per render on one CPU (`docs/architecture/pdf-engine.md` §6) | Accept | — |
| D33 | Claim categories (material under the materiality rules) | **Provisional list** of 10 categories in `lib/pif/claims.ts`; adding or removing one costs a credit as a material change | Confirm or edit the list; professional review of the wording | Launch |
| D34 | Export package size limit | **Provisional:** 50 MiB (`PIF_PACKAGE_MAX_BYTES`), the Supabase per-object limit | Confirm; larger packages would need split packages | Launch |
| D35 | PDF file attachments | Not done: originals travel only in the ZIP package (ADR 0005) | Keep the package only (simpler; no risk of altering signed files) | — |
| D36 | Chromium on Vercel | Not measured: needs a preview-deployment spike (free, but a deployment) | Approve a preview spike with a serverless Chromium build; fallback `maxDuration` up to 300 s | Switching generation on in a hosted environment |
| D37 | Switching final generation on | Off in every migration; tests switch it on locally only | Your decision, after D36, professional template and profile review, and the launch items | Launch |
| D38 | Retention of export packages | Packages are kept like generated PDFs (immutable; one live package per PDF rendition). They duplicate the originals, so they add storage | Allow packages to expire after, say, 30 days (they can be rebuilt at any time), with a guarded cleanup; your decision | Launch (storage cost) |
| D39 | Concentrations entered as text ("<0.03 %", "1–2 %", "trace") | **Approved and implemented:** recognised quantified expressions (exact values, `<`/`≤` limits, ranges; decimal point or comma; %, % w/w, % v/v, ppm, mg/kg) count as supplied; empty values and unquantified text do not; ambiguous and impossible values are reported separately. Strict grammar in `lib/regulatory/concentration.ts` and `docs/compliance/market-specific-data.md` §2. Values are kept exactly as typed; no number is derived; the rule stays a non-blocking warning; presence only, not a safety assessment | — | — |
| D40 | Notification references (SCPN for GB; CPNP for NI and EU) | **Implemented, draft:** market-specific labels, explicit confirmation, server-side refusal of the other system, existing references flagged and never relabelled (`docs/compliance/market-specific-data.md` §1). Not done: format validation (no authoritative format), and the check stays non-blocking (info) | Qualified review of the mapping and wording; decide whether an unconfirmed or conflicting reference should block final generation (it does not now) | Profile approval (D13) |
| D41 | Responsible Person market arrangements | **Finding, nothing changed:** a Responsible Person in any country can be used for any market; `market_scope` is a label only, all three markets are ticked by default for a new Responsible Person, completeness checks presence only, and the NI and EU samples show a GB address (`docs/compliance/market-specific-data.md` §3) | Qualified regulatory review, then choose: a non-blocking notice, no markets ticked by default, profile parameters for where a Responsible Person must be established, fields for other arrangements. No automatic change to customer records | Profile approval (D13) |
