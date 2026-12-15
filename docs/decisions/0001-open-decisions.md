# 0001 — Product, technical and tax decisions

Status: **partly resolved** (updated 2026-12-15, Milestone 4 review: D6, D8, D27, D28, D29 approved; Milestone 6 assessment status review and new D42–D48 at the end). Resolved items are recorded in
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

## Milestone 6 assessment: status of outstanding decisions (2026-12-15)

This is a status review only (`docs/reviews/milestone-6-assessment.md`). **No decision has been closed or changed.**

**Category key**
- **Tech:** technical.
- **Com:** commercial.
- **Reg:** regulatory (qualified cosmetics regulatory professional).
- **Priv:** privacy (privacy specialist).
- **Legal:** lawyer.
- **Tax:** accountant.
- **Owner:** needs the owner's explicit approval.

| # | Topic | Category | Status at 2026-12-15 | Blocks |
|---|---|---|---|---|
| D5 | Purchased-credit dormancy and expiry wording | Legal, Com, Owner | Open. No expiry in code; wording not written | Live payments |
| D7 | Plan switching (monthly ↔ annual) | Com, Owner | Open. Switching is disabled in the portal (cancel and re-subscribe); recommendation "keep for v1" not yet confirmed | Live payments |
| D11 | OpenAI DPA, retention, EU residency, transfer assessment | Priv, Legal, Owner | Open. AI gate off; mock only | AI activation |
| D13 | Qualified review of regulatory profiles, rules and templates | Reg, Owner | Open. GB, NI and EU v1 are **draft** (checked in the database) | Profile approval, launch, D37 |
| D25 | AI cost ceiling vs subscriber allowance | Com, Owner | Open. Placeholders in place | AI activation |
| D26 | Model and price table | Tech, Com, Owner | Open. Evaluation harness exists; no model chosen | AI activation |
| D29 | Checkout expiry | Com | **Approved (unchanged).** The checkout rate limit (20 per organisation per hour) is still a placeholder | — |
| D30 | Legal review for live payments (UK and EU consumer rules) | Legal, Owner | Open. Live payments disabled | Live payments |
| D31 | Live e-mail provider and final wording | Com, Priv, Owner | Open. Templates and test delivery only | Live payments, auth e-mails in hosted environments |
| D33 | Claim categories (provisional list of 10) | Reg, Owner | Open | Launch |
| D34 | Export package size limit (50 MiB provisional) | Tech, Com, Owner | Open. Export memory at the cap is not yet measured (recovery assessment PERF-L5) | Launch |
| D36 | Vercel Chromium preview spike | Tech, Owner | Open. No serverless Chromium configured (REL-H1); test plan in `milestone-6-recovery-assessment.md` §6 | Hosted generation, D37 |
| D37 | Switching final generation on | Owner | **Off** in every migration and in the local database | Launch |
| D38 | Export package retention | Com, Priv, Owner | Open | Launch (storage cost) |
| D39 | Accepted concentration syntax | — | **Approved and implemented (unchanged)** | — |
| D40 | SCPN/CPNP review and whether to block generation | Reg, Owner | Open. Implemented as a non-blocking draft rule | Profile approval (D13) |
| D41 | Responsible Person market arrangements | Reg, Owner | Open. Findings only; nothing changed | Profile approval (D13) |
| T1–T10 | VAT, OSS, B2B, invoices, currency, revenue recognition (`docs/billing/tax-questions.md`) | Tax, Owner | Open. `TAX_MODE=off` | Live payments |

**Other open decisions that Milestone 6 depends on**

| # | Topic | Category | Status | Blocks |
|---|---|---|---|---|
| D4 | Hosted malware-scanning provider | Tech, Com, Priv, Owner | Open. ClamAV in dev and CI only; hosted uploads stay quarantined | Launch |
| D9 | PDF worker location | Tech, Owner | Open; decided by D36 | D37 |
| D10 | Storage for dormant free accounts | Com, Priv, Legal, Owner | Open | Launch |
| D12 | CAPTCHA provider | Tech, Priv, Owner | Open. Needed for SEC-M2 | Public sign-up |
| D15 | Professionally prepared, signed sample CPSR fixture | Reg, Com, Owner | Open. Synthetic fixture used | Golden PIF realism |
| D16 | Staging Supabase project, Vercel Pro, Sentry EU (paid) | Tech, Com, Owner | Open. Nothing created | Hosted testing, the staging drill, D36 data |
| D18 | Deletion and retention process | Priv, Legal, Owner | Open. Requests recorded; nothing deleted | Launch |
| D19 | Repository protection | Tech, Com, Owner | Open. **Verified 2026-12-15:** branch protection needs a paid GitHub plan for this private repository; Dependabot alerts disabled; default branch is the development branch | Production deploy |
| D24 | Whether a CPSR may ever be sent to AI | Priv, Owner | Open. Currently never; recommendation: stay never | AI activation |

**New decisions raised by the Milestone 6 assessment**

| # | Question | Category | Recommendation | Blocks |
|---|---|---|---|---|
| D42 | Backup and recovery targets and services | Tech, Com, Owner | Database: RPO ≤ 5 min and RTO ≤ 4 h (PITR add-on), plus a daily encrypted logical dump. Storage originals: RPO ≤ 24 h by daily replication to a separate EU bucket. All paid; to confirm with the providers | Launch |
| D43 | PDF/A and PDF/UA target | Tech, Reg, Owner | Aim for PDF/A-2b plus PDF/UA-1 through post-processing **before** the hash is recorded, validated by veraPDF in CI. Make no claim until validation passes | Stage 3.7 |
| D44 | Supported writing systems in PIF content | Tech, Com, Owner | Latin, Greek and Cyrillic in v1, with a clear input message for other scripts, or bundle Noto subsets (larger function bundle) | Stage 3.6 |
| D45 | Platform-admin identity and access to confidential customer documents | Tech, Priv, Owner | Dedicated admin accounts with no organisation membership, `aal2` mandatory, roles in SQL. Document access only through a time-limited, reasoned grant approved by a second owner or with customer consent; every view logged | Admin Console |
| D46 | Independent penetration test before launch | Tech, Com, Owner | Recommended, against staging, after Stage 8 and the Admin Console | Launch |
| D47 | Error monitoring (Sentry EU or similar) | Tech, Priv, Com, Owner | Choose with D16; PII scrubbing; no document content | Launch |
| D48 | Personal data rights for each member (not only the organisation) | Priv, Legal, Owner | Every member can request their own data and account deletion, reconciled with PIF retention (D18) | Launch |

## Milestone 6 Stage 1 (critical security and authentication, 2026-12-15)

Stage 1 closed SEC-H1 and found and fixed a related app-layer issue (`getMemberships()` returned
colleagues' membership rows; see `docs/reviews/milestone-6-stage-1-report.md`). D12 (CAPTCHA) stays
open: the hook exists and is switched off. New decisions:

| # | Question | Category | Recommendation | Blocks |
|---|---|---|---|---|
| D49 | How to enforce the Content Security Policy | Tech, Owner | Measured in Stage 1: static and partially prerendered pages carry no nonce, so the report-only policy reports their scripts. Option A: render every page per request (`connection()` in the root layout; loses static shells, more function time). Option B: hash/SRI-based policy (experimental in Next.js). Closure review (`docs/reviews/milestone-6-stage-1-closure.md` §7): SRI covers external files only and cannot hash the per-request inline RSC payload. **Recommendation: A for every HTML page**, then enforce behind a flag after a clean report-only run. Awaiting owner approval | CSP enforcement |
| D50 | E-mail links verified on GET | Tech, Owner | Replace the GET verification with a confirm button page (POST verifies) so mail scanners cannot use up reset links; also mitigates login CSRF (closure N1). Recommended together with closure N2 (password form only with a recovery session or the current password). Assessment: closure report §7. Awaiting owner approval | Public sign-up |
| D51 | Hosted Supabase Auth settings | Tech, Com, Owner | Apply the local settings to the hosted project (confirmations, token-hash templates, TOTP, site URL and redirect list, limits) with a production SMTP provider (paid, with D16); enable leaked-password protection (hosted plan feature). Full 12-item checklist: closure report §7 (preparation only) | Hosted testing, launch |
| D52 | Values of the new limits | Com, Owner | `DOWNLOADS_PER_HOUR` 300, `COMPLETENESS_REFRESHES_PER_HOUR` 600, `EXPORTS_PER_DAY` 20, `RATE_LIMIT_AUTH_PER_IP` 60 per 15 min are PLACEHOLDERS; confirm with fair-use policy. Table of every limit with recommended values: closure report §7 (all provisional) | Launch |
| D53 | Node runtime pin and Dependabot major-version policy | Tech, Owner | Closure review §8: pin Node 22 (`engines`/`.nvmrc`); ignore semver-major `@types/node` and `typescript` updates until the runtime and lint toolchain move; merge #1, #2, #4, #3 after a green re-run; reject #5, #6 | Before merging Dependabot PRs |
