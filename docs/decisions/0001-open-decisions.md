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
