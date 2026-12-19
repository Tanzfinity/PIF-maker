# PIF STUDIO — MASTER CLAUDE CODE PROJECT INSTRUCTIONS

**Project:** PIF Studio
**Product category:** AI-powered cosmetics documentation SaaS
**Target markets:** Great Britain, Northern Ireland and European Union
**Business model:** Monthly and annual subscriptions + additional PIF credits
**Development approach:** Secure, modular, scalable SaaS

> Architecture decisions derived from this brief live in `docs/`. Approved decisions:
> `docs/decisions/0002-approved-architecture-decisions.md` and
> `docs/decisions/0003-generation-charging-privacy-and-preservation.md`,
> `docs/decisions/0004-corrections-versus-material-changes.md`,
> `docs/decisions/0005-final-generation-eligibility.md` (these refine the brief
> where they differ). AI data handling: `docs/security/ai-data-processing.md`. Then read `docs/architecture/overview.md`, `docs/billing/credit-engine.md`,
> `docs/database/schema.md`, `docs/architecture/pdf-engine.md`, `docs/security/security-model.md`,
> `docs/compliance/regulatory-risks.md`, `docs/architecture/implementation-plan.md`
> and `docs/decisions/0001-open-decisions.md` (still-open questions). If code and docs
> disagree, fix one of them in the same change.

---

## 1. Role

Act as principal software architect, senior full-stack developer, AI engineer, database architect, security engineer and technical product lead. Design and implement a production-quality SaaS. Think about architecture, business logic, regulatory requirements, data integrity, security, usability and maintainability. Explain the consequences of significant decisions. Do not introduce unnecessary complexity. Do not deploy to production without explicit approval.

## 2. Product vision

A simple, affordable AI-assisted cosmetics documentation platform. Customers can: create a free account; create product records; enter ingredient and formulation data; upload supplier documents and evidence; use AI to extract and organise information; prepare structured PIF documentation; review missing information; purchase a subscription; generate professional PDFs using credits; store and manage PIF files online; download existing documents without extra charge; buy extra PIF generation credits.

Audience: independent cosmetics businesses, handmade producers, skincare brands, manufacturers and private-label businesses.

## 3. Commercial model (approved direction; owner decisions D61 and D64, 2026-12-17)

> **Superseded instruction (kept for the record).** Until 2026-12-17 this section read "approved — implement exactly" for the £2/month and £18/year plans below as the customer catalogue. Owner decisions D61 and D64 (`docs/decisions/0001-open-decisions.md`, `docs/reviews/milestone-7-stage-3b-commercial-decision-assessment.md`) supersede that as the catalogue for **new** sales. The legacy plan descriptions below stay authoritative for existing subscribers. References to £2/£18 in §4A and §10 describe these legacy plans.

**New subscription catalogue (D64-A; approved for Stripe test-mode implementation only):**

| Plan | Monthly price | Credits per month |
|---|---:|---:|
| Free | £0 | 3 one-time signup credits (D62/D63; not a monthly allowance) |
| Starter | £5.00 | 5 |
| Basic | £7.00 | 10 |
| Professional | £10.00 | 20 |
| Business | £14.00 | 40 |

- Monthly billing only. **Annual billing is deferred (D64-B):** no annual tier products or prices; any annual offer needs a separate owner decision.
- Tiers differ **only** by included monthly credits; every tier has the same features.
- These prices are approved for **test-mode implementation only**. They are not final live-market prices and need owner re-approval before production launch. The Business tier is subject to further cost and market benchmarking before live launch.
- No customer is moved, repriced or cancelled automatically from a legacy plan.
- Implementation is Stage 7.3b: implemented on 2026-12-17 in Stripe test mode only (migration 3500); accepted and closed by the owner on 2026-12-17 (O1). Live use still needs the production blockers listed in its report §14.

**Legacy plans (D61): no longer offered for new sales once Stage 7.3b is implemented; still recognised.** They are retired with `sellable = false` while `active = true` keeps their Stripe prices recognised. Existing subscribers keep their price and 5 credits per period; renewals and allowances continue. Retirement is reversible, and historical payment, invoice, subscription and reconciliation records stay intact.

**Legacy monthly subscription — £2.00/month:** 5 PIF generation credits every billing month; free cloud storage; product management; formulation records; AI-assisted preparation (fair use); completeness checks; PDF downloads of previously generated PIFs; document history; dashboard.

**Legacy annual subscription — £18.00/year:** 5 credits every monthly allowance period (60 over 12 months, distributed monthly — never 60 up front); all monthly features; free storage; additional credit purchases.

**Additional credits (one-time; unchanged, D64-C):**

| Credits | Price |
|---|---:|
| 1 PIF | £1.29 |
| 5 PIFs | £6.45 |
| 10 PIFs | £12.90 |
| 25 PIFs | £32.25 |

**Two customer routes (ADR 0002):** *Subscription customers* (above) get the monthly allowance of their plan and may buy packs. *Free customers* get free registration, product drafts, document storage and access to saved documents, and may buy packs **without subscribing** and generate PIFs with purchased credits. Free customers never receive the monthly allowance.

All prices GBP, stored as integer minor units. No hardcoded prices: central pricing configuration, server-side validation, prices and Stripe identifiers configurable via environment variables or secure configuration.

## 4. Subscription and credit engine (critical)

Two completely separate balances.

**A. Subscription credits.** 5 per monthly allowance period for every active subscriber. Monthly: granted at the start of each billing period, again after successful renewal; unused credits expire at period end; no accumulation. Annual: £18/year, 5 per month following the subscription billing schedule, 60 across the year, reliable allocation mechanism.

**B. Purchased credits.** Added only after confirmed payment. Do not expire while the account is active (subject to a clearly disclosed lawful policy). Separate from allowances. Usable after subscription cancellation. Never deleted because a subscription ends. Refundable only per published refund policy and consumer law.

Free customers have no allowance and use purchased credits only.

**C. Consumption priority.** 1) check entitlement; 2) subscription credit first; 3) else purchased credit; 4) else offer credit purchase; 5) never deduct before generation is successfully committed; 6) prevent concurrent double consumption. On failure: restore reserved credit, record the failure, allow retry without charging again. Use transactions and idempotency. Never trust frontend balances. **Charging (ADR 0003):** the only chargeable event is generating the final PIF PDF for a **new major version** (1 credit). Free: drafts, saving incomplete records, editing, uploads (including CPSRs), completeness checks, draft previews, downloads, technical-error corrections and re-renders, and **minor revisions**. AI help is included within fair-use limits. Material vs minor is decided by the deterministic, versioned materiality rules (`docs/billing/credit-engine.md` §5.2). Material means product identity, ingredients and concentrations, manufacturer or site, RP legal identity, or claim categories. Document changes are always minor. **Corrections** of spelling and data-entry errors in material fields are free (automatic spelling rule or a declaration with a reason, ADR 0004). Only actual product or regulatory-identity changes cost a credit, after an itemised review and explicit confirmation. Never charge for ordinary document management. Credit rules are deterministic and server-side, never AI.

**D. Immutable ledger** recording organisation, user, type, source, quantity, balance before/after, Stripe reference, related PIF generation, timestamp, idempotency key. Types: subscription allocation, purchased allocation, PIF generation, reservation, release, refund, administrative adjustment. Users can never edit balances.

## 5. Customer experience

**Public pages:** Home, How It Works, Features, Pricing, UK Cosmetics PIF, EU Cosmetics PIF, FAQ, About, Contact, Sign In, Register, Terms, Privacy, Cookie Policy, Regulatory Disclaimer.

**Dashboard navigation:** Overview, Create PIF, My PIF Library, My Products, Credits and Subscription, My Business, Settings. Shows current subscription, next billing date, included credits remaining, purchased credits remaining, generation history, saved documents, recent activity.

**Seven-step PIF wizard:**
1. Product Information — name, category, intended purpose, type, description.
2. Business Information — manufacturer, brand, Responsible Person, address, country, market.
3. Formulation — ingredient names, INCI, concentrations, functions, formula version, suppliers.
4. Manufacturing — method, location, GMP information, evidence.
5. Safety Documentation — CPSR, stability, microbiological, packaging compatibility, other.
6. Claims and Declarations — claims, evidence, animal testing, declarations.
7. Review and Generate — completeness, missing-document warnings, extracted-data review, preview, credit availability, payment/credit consumption, generate PDF.

Supports save and resume, autosave, progress indicators, validation messages, secure uploads, human confirmation of AI-extracted data.

## 6. Regulatory architecture

Markets: Great Britain, Northern Ireland, European Union — separate, version-controlled regulatory profiles; never assume identical requirements. Legislation: UK Cosmetics Regulation (GB), Regulation (EC) No 1223/2009 (EU), applicable Northern Ireland arrangements.

PIF supports: product description; CPSR; manufacturing method and GMP statement; proof of claimed effects; animal testing information; supporting evidence.

CPSR has Part A (safety information) and Part B (safety assessment). The assessment must be completed and signed by a suitably qualified safety assessor. The platform must never: fabricate a CPSR; generate an AI safety approval; claim an unassessed product is safe; represent AI output as a professional assessment; alter a signed CPSR without explicit customer action and professional involvement. Customers upload their professional CPSR. Clearly identify missing mandatory documents. Always distinguish **Draft**, **Incomplete PIF**, **All required documentation supplied** (presence only, not a determination) and **Professional CPSR missing**. Never describe any output as safety-approved or legally compliant. This is enforced by **context-aware** controls, not a word ban. Explanations of legal requirements and attributed quotes from customer documents are allowed; unsupported assertions that a product or PIF is safe, compliant, approved or certified are blocked (`docs/compliance/regulatory-risks.md` §4).

**Original documents (ADR 0003):** uploaded CPSRs and all originals are immutable: exact bytes, SHA-256, server upload date, source, and digital-signature metadata. Never modify, re-save or page-merge a CPSR or any signed PDF. Exports provide originals byte-identical (PIF package plus embedded attachments). Never issue a compliance certificate. The application prepares and organises documentation; it does not replace a Responsible Person, safety assessor or authority. Support the customer's obligation to keep the PIF accessible at the Responsible Person address; include the 10-year retention requirement in guidance. All regulatory templates and rules need qualified professional review before commercial launch.

## 7. AI architecture

Modular AI Core: A) Document Extraction, B) Ingredient Extraction, C) Product Information Assistant, D) Document Drafting Assistant, E) PIF Completeness Checker, F) Document Classification. Use the OpenAI API.

AI must extract structured information, return schema-validated responses, preserve original values and units, identify source documents, assign confidence, flag uncertainty, request human confirmation and never fabricate missing information. Regulatory validation is deterministic code. AI never decides legal compliance.

Cost controls: cheap models for ordinary extraction, stronger models only when justified, cache approved results, avoid reprocessing, upload size limits, free-account AI limits, monitor and record token use and cost per completed PIF. Internal target £0.05–£0.08 per completed PIF. Never allow unlimited AI processing (separate fair-use budgets for free and subscription customers). Uploaded files are untrusted; defend against prompt injection.

**AI privacy (ADR 0003):** never send customer documents or confidential formulation data to an AI service unless the platform gate `AI_EXTERNAL_PROCESSING_ENABLED` is open (default **off**), the organisation has consented to that data scope, and the document is not AI-excluded. Calls are stateless (`store: false`, no Files API). No document content in logs. See `docs/security/ai-data-processing.md`.

## 8. Technical stack

Next.js 16 (App Router, TypeScript strict, React, Tailwind CSS, shadcn/ui); Supabase (PostgreSQL, Auth, Storage, RLS); OpenAI API; Stripe Checkout, Billing and webhooks; Playwright/Chromium PDF generation; Resend; Vitest and Playwright E2E; Vercel hosting (Pro, functions in `fra1`); Sentry or equivalent. Supabase primary region: Frankfurt `eu-central-1`. Regional hosting is not by itself GDPR compliance; service locations and transfers are documented in `docs/security/security-model.md` §6. Background work uses the Postgres `jobs` queue (immediate dispatch, leases, retries, dead-letter); correctness must never depend on cron frequency. No permanent server process; workers run inside Vercel Function limits; five-minute configurable backstop; dead jobs restore reserved credits; no paid queue service. Use current stable compatible dependencies and keep the lockfile.

## 9. Database

Version-controlled Supabase migrations. Initial tables: profiles, organisations, organisation_members, products, product_formulations, ingredients, pif_records, pif_sections, pif_documents, document_extractions, regulatory_profiles, regulatory_rules, validation_results, pif_versions, subscriptions, subscription_allowances, credit_balances, credit_transactions, credit_reservations, payments, credit_products, generation_jobs, audit_logs. Additional tables when justified (approved additions, 32 tables in total: see `docs/database/schema.md`). The full owner/admin/editor/viewer role model exists from Milestone 1; the invitation UI comes later. Every customer-owned record has organisation ownership; UUID PKs, FKs, timestamps, constraints, indexes.

Transactional functions for: subscription allocation, annual monthly allocation, credit purchase, reservation, consumption, restoration, refund, cancellation. Enforce idempotency, prevent duplicate webhook processing and concurrent consumption.

Automated database tests for: duplicate payment events, duplicate allocations, failed PDF generation, concurrent generation, expired subscription credits, purchased credit retention, cancellation, organisation isolation.

## 10. Stripe

Products: monthly £2, annual £18, credits 1/5/10/25 at £1.29/£6.45/£12.90/£32.25. Stripe-hosted Checkout. Implement subscription creation, renewal, cancellation, status sync, payment failure handling, one-time purchases, signed webhooks, webhook idempotency, payment history. Never grant credits from the frontend success page; verify server-side. Cancel at period end where appropriate; documents stay accessible after cancellation; purchased credits survive expiry. All pricing and Stripe IDs configurable. Review UK consumer subscription and cancellation requirements before launch.

**Tax (ADR 0002):** Stripe Tax integration is configurable and **off by default** (`TAX_MODE=off`). Assume no VAT registration status. Prices are tax-inclusive list prices, so advertised consumer prices stay £2 / £18 and the pack prices are unchanged. Keep tax calculation (`lib/payments/tax.ts`) separate from pricing (`lib/payments/pricing.ts`). Store billing country, B2B/B2C type and VAT number. Record tax details on every payment. Do not enable tax collection until the UK/EU treatment is professionally confirmed (open questions T1–T10).

## 11. Free storage

Basic storage included for active or previously registered accounts: generated PIFs, supporting documents, formulations, previous versions, downloads, export. No subscription needed to download previously generated documents. Fair-use storage controls and retention policies. Private buckets, signed URLs, never public.

## 12. PDF engine

Each PIF contains: cover page; product identification; Responsible Person; product description; formula and ingredients; manufacturing method; GMP statement and evidence; CPSR attachment; claims evidence; animal testing information; supporting document index; version number; generation date; regulatory profile reference. Clear warnings for missing mandatory documentation; never present an incomplete file as legally complete. Preserve uploaded originals. Never silently overwrite previous versions. Background jobs for long tasks.

## 13. Visual design

Modern European SaaS. Palette: warm off-white #F7F6F2, soft sage #E9EDE6, muted green #728575, deep charcoal #303C35. Inter or Geist, clean layouts, professional forms, subtle borders, balanced spacing, responsive, accessible contrast. Avoid generic AI graphics, excessive gradients, unnecessary animation, oversized dashboard elements, complicated navigation. Trustworthy, professional, natural, easy.

## 14. Security

RLS on every customer-owned table; organisation-based access control; private buckets; secure auth; server-side validation; input sanitisation; secure file processing; malware scanning; signed URL expiry; secure key handling; Stripe signature verification; audit logging; rate limiting; IDOR, CSRF, XSS and SQL-injection protection; secure error handling; backup and recovery. Never expose Supabase service-role keys, OpenAI keys, Stripe secret keys or storage credentials. GDPR data handling, privacy controls, access requests and deletion.

## 15. Project structure

```
app/ (marketing)/ (auth)/ (dashboard)/ api/
components/ ui/ dashboard/ pif/ forms/ billing/
lib/ ai/ auth/ database/ payments/ credits/ pdf/ regulatory/ storage/ validation/ security/
supabase/ migrations/ tests/
templates/ pif/
tests/ unit/ integration/ e2e/
docs/ architecture/ database/ security/ compliance/ billing/ decisions/
```

Maintain README.md, CLAUDE.md, .env.example, and architecture, database, API, deployment, security and regulatory documentation.

## 16. Administration

Internal admin area to review users, organisations, active and cancelled subscriptions, payments, purchased credits, generation volume, AI costs, storage consumption, failed jobs, application errors. Credit adjustments require a reason and create an audit record. Strict admin permissions; ordinary users never reach admin data.

## 17. Milestones

1. **Foundation** — repo inspection, architecture docs, Next.js, Supabase, auth, organisation model, migrations, RLS, security tests.
2. **Product management** — dashboard, business profile, products, formulations, GB/EU/NI selection, seven-step wizard, uploads, autosave.
3. **AI Core** — OpenAI integration, document and ingredient extraction, structured outputs, drafting, completeness checker, human confirmation.
4. **Subscriptions and credits** — Stripe config, monthly and annual plans, monthly allocation, purchased credits, ledger, consumption, cancellation, webhooks, payment history, credit dashboard.
5. **PDF engine** — templates, assembly, CPSR attachments, generation, storage, version history, downloads.
6. **Quality assurance** — regulatory rules, security, RLS isolation, payments, credit concurrency, AI extraction, PDF validation, full E2E.
7. **Commercial launch** — marketing site, pricing, onboarding, emails, terms and privacy for legal review, SEO, analytics, production preparation.

## 18. Testing and quality control (after every milestone)

ESLint; TypeScript checks; unit; integration; relevant E2E; production build; review migrations; review RLS; review security; report outstanding risks. Never claim tests passed unless executed. Never disable tests to pass a build. Never weaken security to fix errors. Never put fake data in production.

## 19. Development rules

Work incrementally; inspect before modifying; don't rewrite working systems; keep architecture docs current; small commits with meaningful messages; no secrets; no deploys or user-data deletion without permission; no undocumented schema changes; no unrequested features; explain major decisions; ask before irreversible changes.

## 20. Status

- 2026-12-15: initial architecture proposed (`d72bd35`).
- 2026-12-15: architecture direction approved, final decisions recorded in ADR 0002.
- 2026-12-15: final pre-Milestone-1 adjustments recorded in ADR 0003.
- 2026-12-15: ADR 0004 (corrections versus material changes) accepted; Milestone 1 approved.
- 2026-12-15: **Milestone 1 implemented** (migrations 0100–0700, credit engine, job queue, auth, dashboard shell, tests; see `docs/architecture/testing.md`). Final technical review: `docs/reviews/milestone-1-technical-review.md` (generation switched off in the database until M5; Auth password policy fixed; open decisions D3–D20). Accepted by the owner.
- 2026-12-15: Milestone 2 approved with decisions D3, D4, D13, D16, D18, D19 and D20.
- 2026-12-15: Milestone 2 implemented (migrations 0900–1400; `docs/reviews/milestone-2-report.md`) and accepted; Milestone 3 approved with conditions.
- 2026-12-15: **Milestone 3 implemented** (migration 1500, AI pipeline with mock provider, consent, explicit organisation selection, assistant UI, tests; see `docs/architecture/ai-core.md` and `docs/reviews/milestone-3-report.md`). Accepted by the owner.
- 2026-12-15: pre-Milestone-4 items done (migration 1600: D24 CPSR guards, D25 cost reservation, evidence invalidation; wording detector corpus 429; D26 evaluation harness; `docs/reviews/pre-milestone-4-decisions.md`). **Milestone 4 approved with restrictions: Stripe test mode only; no live payments, subscriptions or real credit purchases; no paid services without approval; AI stays disabled and no real documents go to AI; final PDF generation stays disabled; no production deployment. Stop after Milestone 4 with the report; do not start Milestone 5 or activate live payments without approval. Regulatory profiles stay drafts.**
- 2026-12-15: **Milestone 4 implemented in Stripe test mode only** (migration 1700, catalogue setup, verified webhooks, refunds, disputes, reconciliation, credits page; real test-mode run; see `docs/billing/stripe.md` and `docs/reviews/milestone-4-report.md`). Refund, dispute and billing-role rules are provisional (D6, D8, D27–D31). Awaiting owner review; Milestone 5 not started; no live payments.
- 2026-12-15: Milestone 4 formally accepted; Milestone 5 approved (same restrictions; no production deployment, no paid services, AI disabled for real documents, prices and credit rules unchanged).
- 2026-12-15: **Milestone 5 implemented** (migration 1900, Chromium renderer, eligibility per ADR 0005, export packages with byte-identical originals and SHA-256 manifest, D21 resolved with 45 s jobs, generate/confirm UI, versions page, E2E acceptance; see `docs/architecture/pdf-engine.md` and `docs/reviews/milestone-5-report.md`). Final generation remains switched off (D37). Awaiting owner review; do not start Milestone 6. The Platform Admin Console is a mandatory pre-launch milestone.
- 2026-12-15: Milestone 5 review corrections done (concentration units, completeness wording and layout, paths, identifiers, status wording, contents page fix; `docs/reviews/milestone-5-corrections.md`, D39). D37 stays off. Awaiting owner acceptance; do not start Milestone 6.
- 2026-12-15: Final Milestone 5 review items done: market-specific notification references (migration 2000), D39 concentration grammar approved and implemented, Responsible Person market findings recorded (D40, D41; `docs/compliance/market-specific-data.md`, `docs/reviews/milestone-5-final-review.md`). D37 stays off. Awaiting owner acceptance; do not start Milestone 6.
- 2026-12-15: Milestone 5 accepted. **Milestone 6 assessment done, planning only** (no code, migration or configuration changes): `docs/reviews/milestone-6-assessment.md` plus its security, quality, recovery and implementation-plan documents; decision register updated (new D42–D48). One High security finding (SEC-H1, membership injection) is to be fixed first. Awaiting owner approval; Milestone 6 implementation not started.
- 2026-12-15: Milestone 6 Stage 1 approved (critical security and authentication only). **Stage 1 implemented** (migration 2100: SEC-H1 closed, invitations; explicit organisation selection everywhere; e-mail confirmation, password reset, session revocation, throttling, cookie flags, admin `aal2`; CSP report-only; upload size check; download filenames; limits; CI audit and Dependabot; see `docs/reviews/milestone-6-stage-1-report.md`, new decisions D49–D52). D37, AI and live payments stay off. Awaiting owner review; do not start Stage 2.
- 2026-12-15: Stage 1 closure review done (`docs/reviews/milestone-6-stage-1-closure.md`): fixes re-verified, registration throttling e2e test added (found and fixed a registration enumeration gap), docs corrected, D49–D52 recommendations and D53 (Dependabot) prepared, new findings N1–N10 for owner decision. Nothing activated or merged. Awaiting owner approval; do not start Stage 2.
- 2026-12-16: Stage 1 closure decisions implemented (`docs/reviews/milestone-6-stage-1-closure-decisions.md`): N1/D50 explicit confirmation page, N2 recovery-session or current-password check, D49 per-request rendering with full nonce coverage (CSP still report-only), D51 checklist only, D52 export buckets split, D53 Node 22 pin and Dependabot ignores, N3–N10 assigned; Dependabot #1–#4 merged one at a time, #5 and #6 closed. Stage 2 (data integrity and database security) authorised once CI is green.
- 2026-12-16: N1/N2 green in CI (run 49683913257). **Milestone 6 Stage 2 implemented** (migrations 2200–2300; `docs/reviews/milestone-6-stage-2-report.md`): truncation and audit guards (SEC-L3), owner race fixed (SEC-L4, reproduced first), no default PUBLIC EXECUTE (SEC-L5, role-wide), permission matrix for every table/role/command, daily integrity sweep and orphan report (deletes nothing), 62 foreign-key indexes, reconciliation test. New provisional D54. Awaiting owner assessment; do not start Stage 3.
- 2026-12-16: Stage 2 accepted in principle. **Follow-up done** (migration 2400): D54 provisional sweep configuration (global batch of 50, flagged and recent first, metrics, no automatic changes) and export archive integrity checks before storage and download (`docs/reviews/milestone-6-stage-2-report.md` §8). **Stage 3 proposal prepared** (`docs/reviews/milestone-6-stage-3-proposal.md`); awaiting owner approval of the proposal, D43 and D44. Do not start Stage 3.
- 2026-12-16: Stage 3 approved with D43 (PDF/A-2b + PDF/UA-1), D44 (Latin, Greek, Cyrillic) and N7 (download names only). **Stage 3 implemented** (no migration): embedded fonts only, outline-based contents numbers and links, conformance post-processing before the hash, D44 field-level validation, N7 download names, veraPDF in CI (8/8 fixtures compliant with both standards), golden and visual tests (`docs/reviews/milestone-6-stage-3-report.md`). D37, AI and live payments stay off. Awaiting owner review; do not start Stage 4.
- 2026-12-16: Stage 3 accepted (D43, D44, N7 recorded; no customer-facing PDF/A or PDF/UA claim on the basis of automated tests alone). **S3-U4 safeguard implemented** (`937a8bf`): legacy unsupported text is preserved, flagged at its field and blocks final generation until corrected; S3-U1, U2, U3, U5, U6 and U7 stay open. **Stage 4 (job reliability) proposal prepared** (`docs/reviews/milestone-6-stage-4-proposal.md`, decisions D55–D58). Awaiting owner approval; do not start Stage 4 implementation.
- 2026-12-16: **Milestone 6 Stage 4 implemented** (job reliability, migrations 2500–3000; D55–D58; B1–B12 incl. full-size soaks run locally; claim head-of-line finding fixed in migration 3000; runbook `docs/operations/jobs.md`; see `docs/reviews/milestone-6-stage-4-report.md`). D37, AI and live payments stay off. Awaiting owner review; do not start the next stage or milestone.
- 2026-12-16: **Stage 7.1 implemented per Revision 3.3** (migration 3100 rewritten: no credit function replaced, lots written only by four triggers, LOT_DRIFT `PL001`, Q9/Q10; rollback per §10; local validation of the owner's minimum set A–E and D-R3-4 performance, all passed; see `docs/reviews/milestone-7-stage-1-report.md`). §9.4 items not run are listed there. Not accepted; nothing applied to a hosted database; do not start Stage 7.2.
- 2026-12-16: Stage 7.1 accepted by the owner (commit `879d8d8`, CI green). Owner decisions D59 (A), D60 (A), D62 (12 months) and D63 recorded as approved for Stage 7.2. **Stage 7.2 specification prepared** (`docs/reviews/milestone-7-stage-2-specification.md`, rollover and signup credits behind switches `credit_rollover` and `signup_credits`, both off). Specification — Awaiting Owner Approval; no Stage 7.2 code, migration or test. Do not implement Stage 7.2 or start Stage 7.3.
- 2026-12-17: **Stage 7.2 implemented** (migrations 3200 enums + 3300 rollover/signup, pre-activation rollback; five lot triggers with T-L2 unchanged; T1–T14 and the 7.1 LOT_DRIFT cases passed locally; D-R3-4 performance fails the relative threshold for 6 of 22 measurements, reported as measured; see `docs/reviews/milestone-7-stage-2-report.md`). Switches `credit_rollover` and `signup_credits` stay **off**. Not accepted; awaiting the implementation audit. Do not start Stage 7.3.
- 2026-12-17: **Stage 7.2 performance correction** (signup steps and the rollover switch read only when needed, in migration 3300; new test T9b). One final run against a 7.1 (3100) twin with 1,170/1,200 samples per operation: all 22 D-R3-4 measurements pass both thresholds (report §7). Switches stay off. Awaiting the final audit; do not start Stage 7.3.
- 2026-12-17: **Stage 7.2 accepted — implementation complete** (commit `02181d0`, CI run 49952187829; D-R3-4 22/22 pass, max +14.2 % and +2.26 ms at p95; report §0). Switches `credit_rollover` and `signup_credits` stay **off**. No hosted migration, deployment, live Stripe or paid service is authorised. D-R3-5/M-R2, S10/D47, S11, CAPTCHA and the legal, privacy, VAT and e-mail items stay open. ADR 0006 stays Proposed. Stage 7.3 is not authorised.
- 2026-12-17: **Stage 7.3a implemented** (migration 3400: `credit_products.sellable` offered vs `active` recognised, `sellable ⇒ active`; checkout refused before any Stripe call and again in `record_checkout_session`; retirement race handled; no product retired; see `docs/reviews/milestone-7-stage-3a-implementation-report.md`). Switches stay off. Not accepted; awaiting owner review. Stage 7.3b (tiers, retiring £2/£18) is not authorised.
- 2026-12-17: **Stage 7.3a accepted and closed** (accepted commit `f3242d5`, CI run 50019126148 passed on the first attempt: 455/455 database, 409/409 unit, 29 E2E; R3a/R3b 2/2; report §0). Switches `credit_rollover` and `signup_credits` stay **off**. No hosted migration, deployment, Stripe call or paid service. **Stage 7.3b is not authorised**; ADR 0006 stays Proposed; D61 and D64 outstanding.
- 2026-12-17: **Owner decisions D61 and D64 recorded** (`docs/reviews/milestone-7-stage-3b-commercial-decision-assessment.md` §11; register): D61 approved (£2/£18 not offered for new sales once 7.3b is implemented, still recognised); D64-A tiers Starter £5/5, Basic £7/10, Professional £10/20, Business £14/40 approved for test-mode implementation only (live re-approval; Business benchmarking); D64-B annual deferred; D64-C packs unchanged. §3 amended. No catalogue value, Stripe object or code changed. **Stage 7.3b implementation is not authorised**; ADR 0006 stays Proposed; switches stay off.
- 2026-12-17: **Stage 7.3b implemented in Stripe test mode only** (migration 3500: four monthly tiers offered, `plan_monthly`/`plan_annual` retired with `sellable = false` and still recognised, no annual offer constraint, immutable commercial terms, audited catalogue changes; four test-mode tier prices; credits page from catalogue rows; see `docs/reviews/milestone-7-stage-3b-implementation-report.md`). Switches `credit_rollover` and `signup_credits` stay **off**. No live Stripe object, hosted migration or deployment. Plan switching (D7/D65) blocks live sales. Implementation completed — awaiting independent audit and owner acceptance.
- 2026-12-17: **Stage 7.3c implemented (audit finding F2, Stripe test mode only)**: migration 3600 adds `credit_products_price_guard`; once a checkout session, subscription or payment references a product, its Stripe price link cannot change (`PRICE_LINKED`); checkout maps it to `PRODUCT_UNAVAILABLE` before any Stripe session (`docs/reviews/milestone-7-stage-3c-implementation-report.md`). No price, key, credit or term changed; switches stay **off**; no live Stripe object, hosted migration or deployment. Implementation completed — awaiting independent audit and owner acceptance. Stage 7.3b likewise still awaits acceptance.
- 2026-12-17: **Stage 7.3c accepted — F2 resolved** (independent technical audit; implementation `88db98d`, CI run 50089727005 passed on the first attempt; rollback-safety correction `4ba566f` validated locally, not by a further full CI run; closure `docs/reviews/milestone-7-stage-3c-closure.md`). Switches stay **off**; no live Stripe object, hosted migration or deployment. Stage 7.3b acceptance awaits the owner (O1). **Stage 7.4 assessment prepared** (read-only, `docs/reviews/milestone-7-stage-4-assessment.md`): recommends 7.4a subscription change safety (needs O2, D76) before 7.4b plan switching (D7, D65, O3–O6, T10). ADR 0006 stays Proposed. **Stage 7.4 is not authorised.**
- 2026-12-17: **Stage 7.3b accepted and closed** (owner decision O1; implementation unchanged; test-mode only; production blockers in its report §14 stand). O2 (split 7.4 into 7.4a and 7.4b) and D76 option A (never move or reset the stored anchor automatically; record and review) approved. **Stage 7.4a specification prepared** (`docs/reviews/milestone-7-stage-4a-specification.md`, specification only). Switches stay **off**; no live Stripe object, hosted migration or deployment. D7, D65, O3–O6 and T10 stay open (7.4b). **Stage 7.4a implementation is not authorised.**
- 2026-12-17: **Stage 7.4a implemented in Stripe test mode only** (implementation `60ccdfd`, CI run 50119400347 passed on the first attempt; migration 3700: Stripe-reported plan, price, interval and anchor changes recorded in append-only `subscription_changes` and reviewed, stored terms never overwritten (D76-A); credits held while a change is pending; prorated and other non-standard invoices recorded as payments without credits, refunds and disputes touching no allowance; staff resolution function; daily read-only R-opt `billing_subscription_check`; see `docs/reviews/milestone-7-stage-4a-implementation-report.md`). Switches stay **off**; no live Stripe object, hosted migration or deployment. Implementation completed — awaiting independent audit and owner acceptance. **Stage 7.4b is not authorised**; D7, D65, O3–O6 and T10 stay open.
- 2026-12-17: **Stage 7.4a independently audited — ACCEPTED** (no blocking implementation defect; F2–F7 protections reviewed; CI run 50119400347 on `60ccdfd` first attempt; one-review-per-invoice deviation accepted; D-R3-4 wording corrected to require both limits; report §15). **Ready for owner acceptance; not yet accepted by the owner.** Outstanding: R5 pre-existing test failure (tracked separately), real Stripe test-mode run (separate authorisation), N10 production blocker. Switches stay **off**. **Stage 7.4b is not authorised.**
- 2026-12-17: **Stage 7.4a IMPLEMENTED — INDEPENDENTLY AUDITED — OWNER ACCEPTED — CLOSED** (implementation `60ccdfd`; docs and audit corrections `7356570`, `4991653`; CI run 50119400347 first attempt; D-R3-4 22/22 within both limits; C1–C7 protections, R-opt, migration 3700 with guarded rollback; credit-lot architecture unchanged; report §16). Still open: R5 pre-existing test failure, real Stripe test-mode validation (separate authorisation), N10 (production blocker), D73, production legal/accounting/privacy/infrastructure items. Switches stay **off**. **Stage 7.4b is not authorised**; D7, D65, O3–O6 and T10 stay open.
- 2026-12-17: **Stage 7.4b commercial decisions assessment prepared** (read-only, `docs/reviews/milestone-7-stage-4b-commercial-decision-assessment.md`). It recommends changes at the next renewal with no proration or top-up, in-app requests (portal stays v1), legacy moves only at renewal, and D6/D8 unchanged. It replaces the earlier capped-top-up recommendation, which is exploitable. Owner decisions P1–P14 are awaited; none is approved. D7, D65, O3–O6 and T10 stay open. **Stage 7.4b is not authorised.** No code, migration, database, Stripe or switch changed.
- 2026-12-17: **Stage 7.4b commercial decisions P1–P13 approved by the owner** (assessment §15, register). Plan changes take effect at the next renewal, requested in the application by owners and administrators; portal switching stays off. No proration, mid-period invoice or top-up; packs cover immediate needs. Downgrades at renewal (D60). Existing failed-renewal, D6 and D8 behaviour. Legacy £2/£18 may switch voluntarily at the next monthly or annual renewal, after an explicit irreversibility confirmation whose wording awaits legal review (D30). Accountant questions A1–A8 to be sent; nothing is accountant- or legally approved. D7, D65 and O3–O6 are resolved as policy; T10 stays open. **P14 (Stripe test-mode run) is not approved. Stage 7.4b specification and implementation are not authorised.**
- 2026-12-17: **P14 executed in Stripe test mode only** (owner authorisation for P14 alone; `livemode:false` verified first; isolated test-clock fixtures, all deleted; no catalogue, portal configuration, application, database or switch change; `docs/reviews/milestone-7-stage-4b-p14-stripe-test-mode-verification.md`). Schedule transitions at renewal preserve the billing anchor (monthly → monthly and legacy annual → monthly, no proration). Portal cancellation with a schedule attached releases the schedule and ends at the period end, with no plan transition; the pending change is silently dropped (F-P14-1). Result: PASSED with findings F-P14-1 to F-P14-6. Awaiting independent audit. **Stage 7.4b specification and implementation are not authorised.**
- 2026-12-17: **P14 independently audited — accepted with specification conditions** (`docs/reviews/milestone-7-stage-4b-p14-independent-audit.md`). **Stage 7.4b technical specification prepared** (`docs/reviews/milestone-7-stage-4b-technical-specification.md`, specification only). It covers:
  - acceptance inside `observe_subscription`, with strict matching that fails closed;
  - a terms history used to classify each invoice by its own period, with renewal invoices deferred while a transition is in flight;
  - schedule event handling (completion is told apart from withdrawal);
  - schedule release after acceptance (Option A).

  It adds no new credit source. Specification decisions OD-1 to OD-8 and the verification run V1 await owner approval. Switches stay **off**; no live Stripe object, hosted migration or deployment. Awaiting independent technical review and owner approval. **Stage 7.4b implementation is not authorised.**
- 2026-12-17: **Stage 7.4b specification corrected** (F-7.4b-01 pending schedule ownership and recovery; F-7.4b-02 replacement schedule ownership). **D73 scope corrected:** D73 is the "credits expiring" reminder only; general billing and subscription lifecycle notifications are new open decision **D78**. Until D78 is approved: in-app status and staff alerts, with customer e-mail delivery disabled. The OD-2 recovery procedure is specified; its credit form (OD-2b) is an owner decision. **Owner decision pack prepared** (`docs/reviews/milestone-7-stage-4b-owner-decision-pack.md`). OD-1 to OD-8 and D78 await the owner; none is approved. Switches stay **off**; no live Stripe object, hosted migration or deployment. **Stage 7.4b implementation is not authorised.**
- 2026-12-17: **Stage 7.4b owner decisions recorded** (register; decision pack §8): OD-1 (Option A, asynchronous schedule release), OD-2a (no rewriting or reclassification), OD-2b (**option B**, dedicated allowance restoration under a separate specification; purchased-credit adjustment in development and test only), OD-3, OD-4, OD-5 (24 h), OD-6 (fail closed), OD-7 and OD-8 (V1 mandatory before acceptance) approved; D78 scope approved, content open, customer e-mail disabled. **Not authorised:** Stage 7.4b implementation, V1 execution, live Stripe, hosted migrations, deployment and customer e-mail delivery.
- 2026-12-17: **Stage 7.4b allowance restoration (OD-2b option B) specified** (`docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`, specification only). Staff propose and a second administrator approves. Restored credits are ordinary allowance credits, and refunds and disputes of the payment void or hold them. The payment is never changed (OD-2a). Owner decisions R-D1 to R-D4 are open (R-D4 was later split into R-D4a and R-D4b, finding F-OD2B-02), and N10 is required before production. Switches stay **off**. **Implementation is not authorised.**
- 2026-12-17: **OD-2b allowance restoration specification Rev. 3.3 independently reviewed** (`d303c86`; findings F-OD2B-01 to F-OD2B-05 resolved). It is ready for owner decision **R-D4a** (approval of the design only). R-D1 to R-D3 are open. **R-D4b** (implementation authorisation) is a separate, later decision and is **not approved**. O-1 and O-2 are separate owner decisions. Owner decision pack: `docs/reviews/milestone-7-stage-4b-allowance-restoration-owner-decision-pack.md`. No decision recorded; **implementation is not authorised.**
- 2026-12-17: **OD-2b allowance restoration owner decisions recorded** (register; `docs/reviews/milestone-7-stage-4b-allowance-restoration-owner-decision-pack.md` §10):
  - **R-D1** approved: Option II, subject to the accountant's confirmation under A7;
  - **R-D2** approved: 120 days, as an operational limit;
  - **R-D3** approved in principle, with final wording subject to D30;
  - **R-D4a** approved: technical specification Rev. 3.3 only (`d303c86`, documentation updates `9a435a4`).

  **R-D4b is NOT APPROVED:** implementation is **not authorised**, and Stage 7.4b migration 3800 needs its own authorisation first. N10, O-1, O-2, D30, D31, D78 and T1–T10/A1–A8 stand. Switches stay **off**; no live Stripe, hosted migration, deployment or customer e-mail.
- 2026-12-17: **Stage 7.4b specification corrected after a read-only implementation readiness assessment** (documentation only; `docs/reviews/milestone-7-stage-4b-technical-specification.md` §20): H-1 acceptance re-read, M-1 function signatures and grants, M-2 status, M-3 switch `plan_changes` (off by default, enforced in the database), M-4 Stripe authorisation gates, L-3 sweep scheduling, L-4 in-transition events. No decision changed. The corrected specification **awaits independent review and owner approval as the implementation baseline**. **Stage 7.4b implementation, migration 3800, Stripe operations and V1 are not authorised**; R-D4b not approved; production readiness not achieved.
- 2026-12-18: **Stage 7.4b implemented in Stripe test mode with fakes only** (controlled implementation authorisation; baseline `2ec84d5`; migration 3800 with guarded rollback; plan changes at renewal, `subscription_terms` history, request lifecycle, schedule events, asynchronous release, resolver and hourly sweep, credits page Plan section, notice templates not queueable before D78; see `docs/reviews/milestone-7-stage-4b-implementation-report.md`). Switch `plan_changes` stays **off**; `credit_rollover` and `signup_credits` stay **off**. D-R3-4 22/22 within both limits; the new terms-lookup measurement exceeds 5 ms at concurrent p95 (6.75 ms), reported as measured. N10 not resolved. No real Stripe operation, no V1, no OD-2b (migration 3900 absent; R-D4b not approved), no hosted migration or deployment. **Not accepted**; awaiting independent review and owner acceptance.
- 2026-12-18: **Stage 7.4b performance correction: owner decisions U-1 and U-2 approved** (register). The performance verification failed D-R3-4 (`b09f42e`); the correction is specified in `docs/reviews/milestone-7-stage-4b-performance-correction-specification.md` (`5be6926`, unchanged). U-1: apply the C-2 invoice context to `invoice.payment_failed` as well. U-2: the 3800 rollback must refuse while either 3850 function exists. U-3, U-4 and U-6 stay open; D-R3-4 unchanged; migration 3900 stays reserved for OD-2b. Switches stay **off**. **Implementation not authorised; Stage 7.4b NOT ACCEPTED.**
- 2026-12-18: **Stage 7.4b performance correction implemented; D-R3-4 FAILED — stopped** (migration 3850 with C-1/C-2, U-1, U-2 guard on the 3800 rollback; `7a5a584`, `f9af4cf`, `38423e7`, `fcba6c8`; `docs/reviews/milestone-7-stage-4b-performance-correction-implementation-report.md`). The `invoice.paid` path uses 9 PostgREST requests, as in 7.4a. Option B pooled added p95 is now +0.6 to +4.2 ms, but 8-session first sight fails the 5 ms limit in rounds 1 (+8.66 ms) and 3 (+5.37 ms). Option A and the 22 D-R3-4 measurements were not run after the stop. U-3, U-4 and U-6 stay open. Switches stay **off**. Awaiting owner decision; **Stage 7.4b NOT ACCEPTED; production not authorised.**
- 2026-12-18: **Stage 7.4b Option O-1 design: owner decisions recorded; specification revision 2** (register). O1-D0 approved with conditions C-1 to C-8 of the independent design review (`4a21795`); O1-D1 to O1-D6, O1-D8, O1-D9 (includes O1-D4 Option A) and O1-D11 (8 requests for regular `invoice.paid`, 7 for `invoice.payment_failed`; required, not sufficient) approved. `docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md` revised to address C-1 to C-8; an independent re-review is required. Pre-existing F-13 and F-14 recorded as separate open issues. **O1-D7 and O1-D10 not approved: no implementation, no benchmark, no checkout.** U-3, U-4, U-6 and O-4 stay open; D-R3-4 unchanged; switches **off**. Stage 7.4b NOT ACCEPTED; production not authorised.
- 2026-12-18: **Stage 7.4b Option O-1 specification revision 3** (documentation only). The independent review of revision 2 (`929d509`) returned APPROVE WITH CONDITIONS; R2-01 to R2-10 are addressed. **DV-1 rejected by the owner:** exact currency equivalence is required. The application normalises the invoice currency with JavaScript `toUpperCase()` during extraction, SQL compares it exactly and stays the sole run-time classifier, and the TypeScript oracle is unchanged (register). A focused independent review of revision 3 is required. **O1-D7 and O1-D10 not approved**; U-3, U-4, U-6, O-4, F-13 and F-14 stay open; D-R3-4 unchanged; switches **off**. Stage 7.4b NOT ACCEPTED; production not authorised.
- 2026-12-18: **Stage 7.4b Option O-1 specification revision 4** (documentation only). The focused review of revision 3 (`7e7b54e`) returned APPROVE WITH CONDITIONS (N-01 Medium, N-02 to N-08 Low). Revision 4 addresses N-01 to N-08: pagination fails closed when the listing is not longer than the embedded page; request counts list every optional request; error table, O-T6 ledger and declaration-level identity check, numeric clamp and the long-invoice test corrected. No approved decision changed. A focused independent check of the changed passages is required. **O1-D7 and O1-D10 not approved**; U-3, U-4, U-6, O-4, F-13 and F-14 stay open; D-R3-4 unchanged; switches **off**. Stage 7.4b NOT ACCEPTED; production not authorised.
- 2026-12-18: **Stage 7.4b Option O-1 specification revision 5** (documentation only). The focused review of revision 4 (`483c9da`) returned APPROVE WITH CONDITIONS (N-01 to N-08 pass; R4-01 to R4-03 Low). Revision 5 addresses them: `credit_transactions.grant_id` in the O-T6 ledger comparison; a Stripe error during line pagination commits no invoice-derived write while the subscription observation's earlier writes stay (excluded from O-T6, tested on N alone in O-T10); the four observation-owned tables must be identical in R and N rather than unchanged from the fixture. No approved decision changed. Ready for owner verification. **O1-D7 and O1-D10 not approved**; U-3, U-4, U-6, O-4, F-13 and F-14 stay open; D-R3-4 unchanged; switches **off**. Stage 7.4b NOT ACCEPTED; production not authorised.
- 2026-12-18: **O1-D10 owner decision prepared** (`docs/reviews/milestone-7-stage-4b-option-o1-d10-owner-decision.md`; register). Proposed: controlled implementation of O-1 against specification revision 6 (`9022374`, owner-verified), local databases and Stripe fakes only, D-R3-4 unchanged as the mandatory gate. Blocker: the decisive Option B measurement needs O1-D7 and O-4, which stay outside O1-D10. **Awaiting explicit owner approval; no implementation authorised.** O1-D7 not approved; U-3, U-4, U-6, O-4, F-13 and F-14 stay open; switches **off**. Stage 7.4b NOT ACCEPTED; production not authorised.
- 2026-12-18: **O1-D10 APPROVED by the owner** (`docs/reviews/milestone-7-stage-4b-option-o1-d10-owner-decision.md` §11; register): controlled local implementation of O-1 against specification revision 6 (`9022374`), local disposable databases and Stripe fakes only, steps 1–8 authorised. **O1-D7 and O-4 NOT approved**; a decision pack is due before step 9; performance gate not yet complete; D-R3-4 unchanged. U-3, U-4, U-6, F-13 and F-14 stay open; switches **off**. Stage 7.4b NOT ACCEPTED; production not authorised.
- 2026-12-18: **O1-D10 steps 1–8 completed** (local disposable databases and Stripe fakes only; `docs/reviews/milestone-7-stage-4b-option-o1-implementation-report.md`): migration 3860 with rollback and the O1-D5 guard on the 3850 rollback; SQL classification in the invoice write; O-T1 to O-T15 (O-T6 differential: 725 tests, 15,130 rows, 0 differences; C1 race reproduced on 3850, absent on 3860); 8 requests for regular `invoice.paid`, 7 for `invoice.payment_failed`. Step 9 not run. **Decision pack for O1-D7 and O-4 prepared** (`docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md`); neither approved. O1-D10 APPROVED — O-1 IMPLEMENTATION AUTHORISED — STEPS 1–8 COMPLETED — O1-D7 AND O-4 AWAITING OWNER DECISION — PERFORMANCE ACCEPTANCE PENDING — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED. Switches **off**.
- 2026-12-18: **O1-D7 and O-4 APPROVED by the owner; step 9 authorised** (`docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md` §6; register): the detached `2ec84d5` checkout as the 7.4a measurement fixture, and the frozen measurement protocol §3.1–§3.3 without modification. Step 9 covers Option B, Option A, the 22 D-R3-4 measurements, P-D1 to P-D4 and request counts. D-R3-4 is unchanged. Local disposable databases and fake Stripe only; switches **off**. O1-D7 APPROVED — O-4 APPROVED — STEP 9 AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-18: **Stage 7.4b Option O-1 step 9 executed; performance gate FAILED** (frozen protocol `docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md`, `48dc566` and correction `0a1f02f`; report `docs/reviews/milestone-7-stage-4b-option-o1-step9-performance-report.md`; evidence `docs/reviews/evidence/o1-step9/`). Results:
  - Option B against 7.4a: 32/32 limit checks pass (round 1 repeated once after an invalid pre-batch check);
  - 8 PostgREST requests per regular `invoice.paid`;
  - **D-R3-4: 21/22.** One-session `expiry` +1.21 ms but +26.1 % (limit 25 %); not re-run;
  - Option A: 8-session `W_inc` p95 5.43 ms (U-3 open);
  - P-D1 to P-D4 done (diagnostic only);
  - worktree, twins and containers removed and verified.

  Local disposable databases and fake Stripe only; switches **off**. Awaiting independent audit and owner decision. O1-D7 APPROVED — O-4 APPROVED — STEP 9 EXECUTED — PERFORMANCE GATE FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-18: **Step 9 reviewed; fresh-review owner decision pack prepared** (documentation only; `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md`). A fresh-context independent review (`b926fd1`) verified Option B (32/32; 9 → 8 requests). It found no O-1 defect and the `expiry` cause inconclusive. It also confirmed that the 22 D-R3-4 measurements ran at 100 / 8 × 25 cycles instead of 400 / 8 × 50, and that F-14 exists (its 7.4b variant is unreproduced). Five owner decisions are pending (FR-Q1 to FR-Q5): the scope of the O-4 sizes, ratification of the pre-check correction, a supplementary D-R3-4 verification, F-14, and CI coverage. None is decided. Switches **off**. FRESH REVIEW DECISION PACK PREPARED — FIVE OWNER DECISIONS PENDING — O-1 PRESERVED — OPTION B VERIFIED SUBJECT TO FR-03 RATIFICATION — D-R3-4 21/22 FAILED — F-14 UNRESOLVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-18: **FR-Q1 to FR-Q5 approved by the owner** (register; `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §8): FR-Q1 1-C (O-4 sizes applied to the 22 D-R3-4 measurements; step 9 size deviation recorded; Option A diagnostic at harness defaults); FR-Q2 2-A (`0a1f02f` defunct-process correction ratified; standing rule: any change to a frozen protocol, instrument, pre-check or analysis stops the run until the owner approves in writing); FR-Q3 V-DR34-2 authorised with 3-b-i (22 pooled measurements decisive; 400 and 8 × 50, ABBA, raw samples; thresholds unchanged; recorded beside step 9, never replacing it); FR-Q4 4-C (seven local F-14 tests authorised; no correction, reclassification or policy change; FR-10 unconfirmed until reproduced); FR-Q5 5-A (`o1-migration` CI job after a trial, manual `o1-differential.yml`, F-14 CI test correction; no performance tests in CI). Switches **off**. FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TARGETED TESTING AUTHORISED — O-1 CI COVERAGE AUTHORISED — V-DR34-2 AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-18: **FR-Q4 and FR-Q5 implemented; V-DR34-2 harness prepared, not executed.**
  - **F-14:** confirmed and now in CI (`f14-targeted.test.ts`, 19 tests). FR-10 was reproduced locally only under a constructed fake-Stripe ordering. Refunds and lost disputes of such rows leave the credits usable. No correction was made; F-14 stays open. See `docs/reviews/milestone-7-stage-4b-f14-targeted-test-report.md`.
  - **CI:** the `o1-migration` trial passed 35/35 on five runs and is not required. The manual differential passed twice with no differences. See `docs/reviews/milestone-7-stage-4b-o1-ci-trial-report.md`.
  - **V-DR34-2:** revision 1 was declared frozen (`7aaa325`) and then failed two fresh-context consistency checks. Revision 3 (`97c6d6b`) was judged ready for owner approval. Under FR-Q2, the run waits for the owner's written approval of revisions 2 and 3 (open decision VD-1). No measurement was taken.
  - Switches **off**. FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TESTED, UNRESOLVED — O-1 CI TRIAL PASSED — V-DR34-2 NOT EXECUTED, AWAITING OWNER APPROVAL OF REVISIONS 2–3 — PERFORMANCE ACCEPTANCE PENDING — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-18: **VD-1 approved by the owner** (register; `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §9).
  - V-DR34-2 protocol revisions 2 and 3 approved under FR-Q2, frozen reference `97c6d6bc95dfea2778b0cd0e788f086712b76da5`.
  - **One** run authorised, from a clean detached worktree at that commit, with independent Git evidence captured first.
  - Thresholds, the step 9 result and the Stage 7.4b status are unchanged; no further run is authorised.
  - Switches **off**. FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TESTED, UNRESOLVED — O-1 CI TRIAL PASSED — V-DR34-2 PROTOCOL REVISIONS 2 AND 3 APPROVED — ONE RUN AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **V-DR34-2 executed once under VD-1; result 22/22 PASS** (`docs/reviews/milestone-7-stage-4b-vdr34-2-report.md`; evidence `docs/reviews/evidence/vdr34-2/`).
  - Run from a clean detached worktree at frozen `97c6d6b`, after the execution plan (`10c6f57`) was committed and the independent Git evidence was captured (14/14 hashes match).
  - CONFORMING (100/100 checks) and COMPLETED: 16/16 batches valid, no repeat.
  - All 22 pooled D-R3-4 measurements are within both limits: largest +0.35 ms and +4.6 %; single-session `expiry` −5.02 %.
  - One non-decisive per-round result over 25 % (round 3, concurrent `expiry`).
  - Cleanup verified: no `m7_vdr_%` database remains, and the branch HEAD is unchanged.
  - Record: "step 9 failed 21/22; supplementary verification V-DR34-2 passed". Step 9 is not replaced.
  - Local disposable databases and fake Stripe only; switches **off**.
  - FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TESTED, UNRESOLVED — O-1 CI TRIAL PASSED — V-DR34-2 EXECUTED ONCE (CONFORMING, COMPLETED): 22/22 PASS — PERFORMANCE ACCEPTANCE PENDING OWNER DECISION — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **D-R3-4 performance gate ACCEPTED by the owner** (register; `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §10).
  - Basis: the single V-DR34-2 run (`d212b8a`, frozen `97c6d6b`, plan `10c6f57`): conforming and completed, 22/22 pooled measurements within both unchanged limits, independently recomputed.
  - The round 3 concurrent `expiry` per-round result (+25.53 %) stays disclosed and is not decisive (FR-Q3).
  - Step 9's historical result remains 21/22 FAILED and is not replaced.
  - Not covered: acceptance of Stage 7.4b as a whole, production, hosted migrations or deployment, switches (all stay **off**), and any change to O-1, pricing, credit policy or billing.
  - F-14 unresolved; U-3, U-4, U-6 and F-13 keep their status.
  - D-R3-4 PERFORMANCE GATE ACCEPTED — V-DR34-2 22/22 PASS — STEP 9 HISTORICAL RESULT REMAINS 21/22 FAILED — O-1 PRESERVED — F-14 UNRESOLVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **F-14 billing integrity decision pack prepared** (`a4133c2`; `docs/reviews/milestone-7-stage-4b-f14-billing-integrity-decision-pack.md`).
  - Root cause: `record_invoice_paid` has no `billing_class` guard.
  - Engineering recommendation: C-a plus a read-only detection probe.
  - Owner decisions: F14-Q1 to F14-Q10. A fresh-context review was completed.
  - No billing correction implemented.
- 2026-12-19: **F14-Q3 approved by the owner (remedy direction only)** (register; pack §18).
  - Direction: extend OD-2b allowance restoration to verified historical F-14 cases, including pure 7.4a `change_pending` rows, under ten safeguards.
  - **Specification prepared:** `docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md`.
    - Contents: trigger verification TK-1/TK-2, rule E11-F, an immutable evidence hash, annual coverage, and proposal expiry.
    - Fresh-context review: APPROVE WITH CONDITIONS; findings corrected or recorded; the corrections were not re-reviewed.
  - Open: X-D0 to X-D10 (including anchor-drift cases, X-D10); accountant questions AX-1 to AX-7 with A1–A8; N10; F14-Q1, Q2 and Q4–Q10.
  - Switches **off**.
  - F14-Q3 APPROVED — HISTORICAL F-14 RESTORATION EXTENSION SPECIFIED — FRESH-CONTEXT REVIEW COMPLETED — ACCOUNTANT CONFIRMATION REQUIRED BEFORE PRODUCTION — R-D4b NOT APPROVED — MIGRATION 3900 NOT AUTHORISED — NO IMPLEMENTATION — D-R3-4 ACCEPTED — O-1 PRESERVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **F-14 restoration extension specification Rev. 2 (documentation only).** A second fresh-context review of Rev. 1 (`dc97523`) returned APPROVE WITH CONDITIONS; W-01 to W-11 are corrected in `docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md` §18:
  - **X-D0 blockers:** W-01 (the basis is derived in the database; no proposer choice), W-02 (hashed evidence separated from mutable state) and W-03 (explicit customer-remedy gap, §15.1);
  - **pre-implementation items:** W-04 to W-11.

  The corrections were not re-reviewed. New open decisions: X-D11 and X-D12. X-D0 to X-D12 are open, and the excluded classes have no production remedy. Switches **off**.
  - F-14 SPECIFICATION REV. 2 PREPARED — NOT RE-REVIEWED — X-D0 NOT APPROVED — R-D4b NOT APPROVED — MIGRATION 3900 NOT AUTHORISED — NO IMPLEMENTATION — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **F-14 restoration extension specification Rev. 3 (documentation only).** A third fresh-context review of Rev. 2 (`e696d6b`) returned APPROVE WITH CONDITIONS, not suitable for X-D0 as it stood; H-1, H-2, M-1 to M-4 and L-1 to L-8 are corrected in `docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md` §19:
  - the processing-interval bound is removed; one stored margin δ_C delimits the trigger set; `subscription_ended` is excluded on the whole subscription;
  - X-D11 is a **replacement** of the OD-2b rule set (wider in E11-F, narrower elsewhere), and the cases OD-2b would have admitted but it excludes are listed in §15.1 part B. **X-D0 and X-D11 are decided together**;
  - the database computes the evidence hashes itself; the immutability of `payments` and `stripe_events` is stated as an application convention, with controls C-1 to C-7 (new open decision X-D13).

  The corrections were not re-reviewed. X-D0 to X-D13 are open; no owner decision changed. Switches **off**.
  - F-14 RESTORATION EXTENSION SPECIFICATION REV. 3 PREPARED — DOCUMENTATION ONLY — AWAITING FOCUSED FRESH-CONTEXT REVIEW — X-D0 AND X-D11 NOT APPROVED — R-D4b NOT APPROVED — MIGRATION 3900 NOT AUTHORISED — NO IMPLEMENTATION — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **F-14 restoration extension specification Rev. 4 (documentation only).** A focused fresh-context review of Rev. 3 (`0292470`) returned APPROVE WITH CONDITIONS, with no Critical or High finding. Its findings are written RF-01 to RF-17 (not the project's F-13 and F-14). Rev. 4 corrects the four X-D0 conditions in `docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md` §20:
  - **RF-01:** a decision-scope table says what a joint X-D0 + X-D11 approval would record (X-D2, X-D4, X-D10, X-D12) and what stays open with a design default (X-D1, X-D3, X-D5 to X-D9, X-D13). None is decided now;
  - **RF-02:** §15.1 states, for every case, whether the F-14 rules and OD-2b would admit it; part B adds three missing cases;
  - **RF-03:** the SQL mapping from the stored Stripe evidence to the migration 3860 classifier input is specified; `lines_complete` must be true before classification (null fall-through); the invoice path's S3–S7 checks apply; the "same extraction as O-1" claim is withdrawn;
  - **RF-04:** the register's X-D11 entry is aligned.

  Also added: the RF-05 sentence (a `service_role` key holder can forge a consistent case; N10 and key custody protect) and the RF-13 listing (every F-14 case paid with Stripe Tax on is unrestorable; a production blocker; tax is off today; wording corrected in Rev. 5, N-06). RF-05 (control C-8) to RF-12 and RF-14 to RF-17 are not addressed. The corrections were not re-reviewed. X-D0 to X-D13 are open; no owner decision changed. Switches **off**.
  - F-14 RESTORATION EXTENSION SPECIFICATION REV. 4 PREPARED — DOCUMENTATION ONLY — AWAITING FRESH-CONTEXT REVIEW — X-D0 AND X-D11 NOT APPROVED — X-D1 TO X-D13 REMAIN OPEN — R-D4b NOT APPROVED — MIGRATION 3900 NOT AUTHORISED — NO IMPLEMENTATION — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **F-14 restoration extension specification Rev. 5 (documentation only).** A focused fresh-context review of Rev. 4 (`63ca9d3`) returned APPROVE WITH CONDITIONS, with no Critical or High finding. Its findings are written N-01 to N-12; review finding N-10 is not the project's N10. Rev. 5 corrects the X-D0 conditions in `docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md` §21:
  - **N-01:** a new database rule, E5-B, binds the Stripe evidence to the payment, for both bases, at proposal and approval. It checks the invoice id, subscription, customer, `livemode`, status, amounts and currency, and fails closed (`EVIDENCE_MISMATCH`). The Stripe source-field mapping stays open (N-02);
  - **N-07:** X-D3 (a) moves into the joint X-D0 + X-D11 scope; E15 is stated to be outside X-D4. The F-14 decision pack §18 count ("X-D0 to X-D10") is corrected in the register, not in the pack, which this revision may not edit;
  - **N-09:** validation V, `lines_complete` and E5-B apply to `od2b` rows too; the cases this refuses are listed in §15.1 (A22, A23);
  - **N-06, N-08:** the Stripe Tax wording now reads "paid with tax on", and the narrow OD-2b conditions for A12 and A16 are stated.

  N-02 to N-05 and N-10 to N-12 are not addressed. The corrections were not re-reviewed. X-D0 to X-D13 are open; no owner decision changed. Switches **off**.
  - F-14 RESTORATION EXTENSION SPECIFICATION REV. 5 PREPARED — DOCUMENTATION ONLY — AWAITING FOCUSED FRESH-CONTEXT REVIEW — X-D0 AND X-D11 NOT APPROVED — R-D4b NOT APPROVED — MIGRATION 3900 NOT AUTHORISED — NO IMPLEMENTATION — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **F-14 restoration extension specification Rev. 6 (documentation only), committed in this commit.** It corrects Condition 1 of the sixth review of Rev. 5 (`be5cdda`) and the findings of the later fresh-context reviews and verifications of the uncommitted Rev. 6 (`docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md` §22–§23; register):
  - the seventh to eleventh reviews and verifications (G-01 to G-10, H2-01 to H2-03, H3-01, H3-02, H4-01) are recorded in §23 and the register; the twelfth and thirteenth verifications led to the H6-01, H6-02 and H7-01 corrections;
  - the **fourteenth** fresh-context, read-only verification returned **APPROVE WITH CONDITIONS**, with no blocking finding and no material inconsistency. It verified H5-01, H6-01, H6-02 and H7-01. H8-02, H8-03 and H8-04 are informational;
  - **H8-01 accepted as a point-in-time record (option b):** statements in the specification and register that Rev. 6 is "not committed" or that "no brief authorises a commit" describe the working tree when reviewed and were not reworded; this commit supersedes them. The twelfth to fourteenth verifications are recorded here only (H8-02).

  The reviews relied on earlier review results as supplied (the reports are not stored in the repository); hosted Supabase, switch and Stripe state was not checked (switches only as seeded in the repository migrations). Condition 1 is **not** confirmed complete; Conditions 2–5 are open; the customer coverage probe has not been run. X-D0 to X-D13 are open; no owner decision changed. Switches **off**.
  - F-14 RESTORATION EXTENSION SPECIFICATION REV. 6 COMMITTED — DOCUMENTATION ONLY — X-D0 AND X-D11 NOT APPROVED — R-D4b NOT APPROVED — MIGRATION 3900 NOT AUTHORISED — NO IMPLEMENTATION — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
- 2026-12-19: **Milestone 6 Stage 4 ACCEPTED WITH CONDITIONS by the owner** (documentation only; `docs/reviews/milestone-6-stage-4-owner-acceptance-record.md`; decision and date 19 December 2026 recorded; the personal signature field is left for the owner). Conditions and limitations stand: hosted cron not run, e-mail at-least-once, hosted wall-clock fairness unverified, N10 unresolved (blocks the Admin Console), criterion 6 partial (S4-02). Follow-ups S4-02 to S4-08 stay open. No flag, migration or hosted service is activated. Stage 5 and later work, X-D0, X-D11, R-D4b, migration 3900, Stage 7.4b and production stay unauthorised.
- 2026-12-19: **Stage 4 follow-ups S4-02, S4-03 and S4-04 resolved** (post-acceptance; not a new acceptance; `docs/reviews/milestone-6-stage-4-follow-ups-s4-02-to-s4-04.md`): overview describes bounded draining with at most one follow-up dispatch; `pipefail` in the manual soak workflow (still `workflow_dispatch` only); B1 classifies every worker run and attributes unreported outcomes to the runner case (test code only, runner unchanged). The historical B1 unreported outcome is not reclassified. The acceptance record is unchanged; S4-05, S4-06, S4-08/N10 and R5 stay open. No migration, flag or hosted change.
