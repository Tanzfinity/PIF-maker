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
| 3 | Hosting region | **Supabase Frankfurt `eu-central-1`**; Vercel functions `fra1`. **Current staging environment: London `eu-west-2`** (ADR 0002 [Amendment 1 to §3](0002-approved-architecture-decisions.md#amendment-1-to-3)); production unchanged |
| 4 | VAT | **Configurable Stripe Tax, collection off** until professionally confirmed; tax-inclusive list prices |
| — | Background jobs | Postgres queue on Vercel Functions only (no permanent process, no paid queue), leases, retries, dead-letter, admin retry (ADR 0002/0003) |
| D1 | Incomplete PIF generation | Free, unlimited (rate-limited) **draft previews**, not stored. A stored final PIF costs 1 credit for a new major version even if incomplete (with confirmation and watermark). Completing it later by adding documents is a **free minor revision**. (ADR 0003) |
| D2 | Free corrections | Deterministic **materiality rules v1**: minor revisions free, material product or formulation changes cost 1 credit, technical re-renders free (ADR 0003) |
| D14 | Backstop frequency | **5 minutes**, configurable (ADR 0003) |
| — | AI privacy | Platform gate off by default, per-scope consent, per-document exclusion, stateless calls (ADR 0003). **Policy replaced by ADR 0003 [Amendment 1 to §3](0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3):** no AI processing of any customer document or protected formulation information, whatever the consent, provider or environment |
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
| D36 | Chromium on Vercel | Measured on the preview with invented data, 2027-01-01 ([results](../reviews/milestone-6-recovery-assessment.md#results-of-the-preview-test-1-january-2027)); connected to the worker, one PDF at a time per instance | Approve a preview spike with a serverless Chromium build; fallback `maxDuration` up to 300 s | Switching generation on in a hosted environment |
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
| D7 | Plan switching (now: between the monthly tiers, and legacy to tier) | Com, Owner | **Approved 2026-12-17 (P1, P2, P7, P8; see the Stage 7.4b decisions below):** changes at the next renewal, requested in the application by owners and administrators; portal switching stays disabled. **Implemented 2026-12-18 in Stripe test mode, fakes only, behind the switch `plan_changes` (off)** (Stage 7.4b, migration 3800); awaiting independent review, V1 (OD-8) and owner acceptance. Legal review of the customer terms (D30) still open | Live payments (also D30, implementation) |
| D11 | OpenAI DPA, retention, EU residency, transfer assessment | Priv, Legal, Owner | Open, scope reduced by ADR 0003 [Amendment 1 to §3](0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3): a condition for a possible future feature only. Completing it never permits customer documents or formulation information to be processed | Any future AI feature |
| D13 | Qualified review of regulatory profiles, rules and templates | Reg, Owner | Open. GB, NI and EU v1 are **draft** (checked in the database) | Profile approval, launch, D37 |
| D25 | AI cost ceiling vs subscriber allowance | Com, Owner | Open, dormant: no AI feature is approved (ADR 0003 [Amendment 1 to §3](0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3)) | Any future AI feature |
| D26 | Model and price table | Tech, Com, Owner | Open, dormant: no AI feature is approved. The evaluation harness runs the mock on synthetic data only; live providers are blocked (ADR 0003 [Amendment 1 to §3](0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3)) | Any future AI feature |
| D29 | Checkout expiry | Com | **Approved (unchanged).** The checkout rate limit (20 per organisation per hour) is still a placeholder | — |
| D30 | Legal review for live payments (UK and EU consumer rules) | Legal, Owner | Open. Live payments disabled | Live payments |
| D31 | Live e-mail provider and final wording | Com, Priv, Owner | Open. Templates and test delivery only | Live payments, auth e-mails in hosted environments |
| D33 | Claim categories (provisional list of 10) | Reg, Owner | Open | Launch |
| D34 | Export package size limit (50 MiB provisional) | Tech, Com, Owner | Open. Export memory at the cap is not yet measured (recovery assessment PERF-L5) | Launch |
| D36 | Vercel Chromium preview spike | Tech, Owner | Open. Preview test with invented data done 2027-01-01 ([results](../reviews/milestone-6-recovery-assessment.md#results-of-the-preview-test-1-january-2027)): works. The worker uses the package, one PDF at a time per instance. A real job made one PDF for one credit on London staging, and a forced switch-off returned the credit (2027-01-01). The export at the cap and failures inside the browser on Vercel itself remain | Hosted generation, D37 |
| D37 | Switching final generation on | Owner | **Off** in every migration and in the local database | Launch |
| D38 | Export package retention | Com, Priv, Owner | Open | Launch (storage cost) |
| D39 | Accepted concentration syntax | — | **Approved and implemented (unchanged)** | — |
| D40 | SCPN/CPNP review and whether to block generation | Reg, Owner | Open. Implemented as a non-blocking draft rule | Profile approval (D13) |
| D41 | Responsible Person market arrangements | Reg, Owner | Open. Findings only; nothing changed | Profile approval (D13) |
| T1–T10 | VAT, OSS, B2B, invoices, currency, revenue recognition (`docs/billing/tax-questions.md`) | Tax, Owner | Open. `TAX_MODE=off`. **T10 owner decision 2026-12-17 (P13):** questions A1–A8 of the Stage 7.4b assessment are to be sent to the accountant; no answer has been received and nothing is accountant-approved | Live payments |

**Other open decisions that Milestone 6 depends on**

| # | Topic | Category | Status | Blocks |
|---|---|---|---|---|
| D4 | Hosted malware-scanning provider | Tech, Com, Priv, Owner | Open for production. The owner approved building and testing ClamAV in Vercel Sandbox (Frankfurt) on the preview with invented files (2 Jan 2027, "Yes go ahead"; `docs/security/security-model.md` §9). Production and real documents need a separate approval. D87 is built | Launch |
| D9 | PDF worker location | Tech, Owner | Open; decided by D36 | D37 |
| D10 | Storage for dormant free accounts | Com, Priv, Legal, Owner | Open | Launch |
| D12 | CAPTCHA provider | Tech, Priv, Owner | Open. Needed for SEC-M2 | Public sign-up |
| D15 | Professionally prepared, signed sample CPSR fixture | Reg, Com, Owner | Open. Synthetic fixture used | Golden PIF realism |
| D16 | Staging Supabase project, Vercel Pro, Sentry EU (paid) | Tech, Com, Owner | Open, partly resolved 2026-12-31. **Supabase staging:** project "PIF Studio Staging" created by the owner in London on the Free plan (ADR 0002 [Amendment 1 to §3](0002-approved-architecture-decisions.md#amendment-1-to-3)); no migration applied and nothing connected. **Vercel and Sentry:** open, nothing created | Hosted testing, the staging drill, D36 data |
| D18 | Deletion and retention process | Priv, Legal, Owner | Open. Requests recorded; nothing deleted. **Now also covers stored AI data** (extractions, suggestions, consents, usage events; ADR 0003 [Amendment 1 to §3](0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3)): review what a hosted database holds, whether it belongs in the customer's data export (extractions, suggestions and usage events are not in it today), and how to delete an extraction without losing the history of accepted values (`ai_suggestions` cascades with its extraction and source document). **Also undecided:** what customers should see of stored suggestions. Pending ones can be rejected in the database, but no customer screen or action shows or rejects them, and the list of accepted ones went with the assistant page | Launch |
| D19 | Repository protection | Tech, Com, Owner | Open. **Verified 2026-12-15:** branch protection needs a paid GitHub plan for this private repository; Dependabot alerts disabled; default branch is the development branch. **Re-checked 2026-12-21 (Batch 2C-0):** the repository is now **public** (`private: false`); default branch still `claude/trusting-newton-z6kose` at `0cbccae`; no branch protection; secret scanning and push protection disabled. **Re-checked 2026-12-22:** the repository is **private**; `main` exists but is neither the default branch nor protected; no rulesets; Dependabot alerts disabled; secret scanning and push protection not visible to the token (NOT VERIFIED). Target state decided in D85 and D86 (`docs/security/repository-protection.md`) | Production deploy |
| D24 | Whether a CPSR may ever be sent to AI | Priv, Owner | **Closed: superseded by ADR 0003 [Amendment 1 to §3](0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3).** No document of any type may be sent to or processed by AI, CPSRs included. History: the question was open until then; CPSRs were already refused in code and SQL (P7, migration 1600), and the recommendation was to stay at never | — |

**New decisions raised by the Milestone 6 assessment**

| # | Question | Category | Recommendation | Blocks |
|---|---|---|---|---|
| D42 | Backup and recovery targets and services | Tech, Com, Owner | Database: RPO ≤ 5 min and RTO ≤ 4 h (PITR add-on), plus a daily encrypted logical dump. Storage originals: RPO ≤ 24 h by daily replication to a separate EU bucket. All paid; to confirm with the providers | Launch |
| D43 | PDF/A and PDF/UA target | Tech, Reg, Owner | **Approved 2026-12-16; implemented in Stage 3.** PDF/A-2b and PDF/UA-1 through deterministic post-processing before the hash is recorded, each validated separately by veraPDF in CI (`docs/architecture/pdf-engine.md` §3, §10). No conformance is claimed in the product or the PDF text; originals are never converted. **Accepted 2026-12-16** (Stage 3 acceptance). Do not claim PDF/A or PDF/UA conformance in customer-facing material on the basis of the automated tests alone | — |
| D44 | Supported writing systems in PIF content | Tech, Com, Owner | **Approved 2026-12-16; implemented in Stage 3.** Latin, Greek and Cyrillic in v1; server-side check of every PIF text field and CSV import with a field-level message; nothing stripped; uploaded originals never refused (`pdf-engine.md` §3a). Other writing systems: possible future release, not claimed. **Accepted 2026-12-16.** Legacy values: S3-U4 safeguard below | — |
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
| D49 | How to enforce the Content Security Policy | Tech, Owner | **Approved 2026-12-15: nonce-based, request-time rendering.** Implemented: Cache Components / partial prerendering off and `connection()` in the root layout, so every page renders per request. Measured: 22 public, authentication and signed-in pages, every script carries the request's nonce, 0 violations (e2e). Local latency p50 rose from ~4 ms (static) to ~8–9 ms; on Vercel each page view becomes a function call. **Still report-only**: enforcing needs a full verification with zero unexplained violations and separate approval | CSP enforcement |
| D50 | E-mail links verified on GET | Tech, Owner | **Approved and implemented 2026-12-15** (with N1 and N2): `/auth/confirm` shows a page with a button; only the POST (same-origin server action) verifies the token. Scanner, login-CSRF, replay and recovery-session tests in `auth-security.spec.ts` | — |
| D51 | Hosted Supabase Auth settings | Tech, Com, Owner | **Approved: checklist preparation only** (closure report §7; checklist `docs/security/hosted-auth-checklist.md`). Hosted project unchanged; no production e-mail provider. Waits for separate authorisation and non-production hosted testing | Hosted testing, launch |
| D52 | Values of the new limits | Com, Owner | **Accepted 2026-12-15 as provisional recommendations**, not production settings (closure report §7 table). Done: PIF package exports (`EXPORTS_PER_DAY`, 20/day) and GDPR data exports (`DATA_EXPORTS_PER_DAY`, 3/day) now use separate buckets (N6); fixed-window burst behaviour documented (security model §4). Completeness refresh limit stays provisional until measured. The other recommended values are not yet applied: they are set with the production configuration | Launch |
| D53 | Node runtime pin and Dependabot major-version policy | Tech, Owner | **Approved and implemented 2026-12-15**: Node 22 pinned (`.nvmrc`, `engines`); Dependabot ignores semver-major `@types/node` and `typescript`; no automatic merges, one PR at a time with CI after each merge | — |
| D54 | Integrity sweep cadence and batch size | Tech, Com, Owner | **Provisional, accepted 2026-12-16 and implemented** (migration 2400): one run a day; `INTEGRITY_SWEEP_BATCH=50` (configurable 1–500). The limit is **global**, not per organisation. Priority order: previously flagged `integrity_failed` documents (re-checked and reported only, never changed), recent uploads or record changes (7 days, not yet re-verified), then the least recently verified; the first two tiers take at most half the batch (rounded up), so the rotation always keeps the rest. Each run records duration, documents and bytes checked, failures by tier, and storage usage per bucket. Nothing is deleted or modified automatically. Do not raise the limit until hosted Storage egress and function time are measured. Effect on large organisations: see `milestone-6-stage-2-report.md` §8 | Hosted measurement |

### Stage 1 closure findings N3–N10 (recorded 2026-12-15; owner decisions in the closure authorisation)

N1 (login CSRF through e-mail links) and N2 (password change from any session) are implemented
(D50). The others are assigned as follows; none is fixed yet.

| # | Finding (closure report §5) | Severity | Assigned to | Condition set by the owner |
|---|---|---|---|---|
| N3 | Per-address sign-in bucket lets anyone lock a known address out of password sign-in | Low | Before public registration (Stage 8 / launch readiness) | Must be addressed before public registration |
| N4 | Per-IP keys trust forwarding headers off Vercel | Low | Before hosted deployment | Must be addressed before hosted deployment |
| N5 | Abandoned quarantine uploads escape the storage quota | Low | Recovery and storage stage | Needs an explicit upload retention and clean-up policy; no abandoned object is deleted without approval |
| N6 | Shared `export` bucket | Low | **Done** (D52): separate buckets | — |
| N7 | `safeFilename` allows bidi/format characters | Low | **Done** (Stage 3, accepted 2026-12-16): download names only (`downloadFilename`); archive paths and package structure unchanged | Approved scope: download filenames only; any archive change needs separate approval |
| N8 | Duplicate open invitations under concurrency | Info | With the invitation UI | — |
| N9 | Rate-limit rows never purged | Info | Stage 6 (retention pruning of technical tables, PERF-L4); not done in Stage 2 because pruning deletes rows and needs the retention decision | — |
| N10 | Admin database functions trust the caller's admin id and do not check `aal` | Info | Platform Admin Console | Must be resolved before the Admin Console becomes operational: every privileged database entry point enforces administrator identity and MFA |

**N10-1 status (current, 2026-12-20): ACCEPTED by the owner (C1 accepted, C2 approved, C3 recorded); N10 stays open.** Under the owner's N10-1 implementation authorisation (baseline `62fe3b0`; OQ-1 to OQ-7 unchanged; amendments S0-1 to S0-9), migration 3880 (`20261219003880_platform_admin_identity.sql`) and its guarded development rollback were written and verified on an isolated disposable local stack only. The five privileged operations become `authenticated`-only wrappers that derive the administrator from the live, pinned `aal2` session. Specification and acceptance matrix: `docs/reviews/n10-1-platform-admin-identity-specification.md`; recovery runbook: `docs/operations/admin-recovery.md`; implementation report: `docs/reviews/n10-1-implementation-report.md` (§10 performance, §14 acceptance).

Current position:
- **Performance:** Performance Protocol Revision 2 (`docs/reviews/n10-1-performance-protocol.md`) is approved for SHA-256 `6f5149ec391c86ee8b16b98baebb98c30147d78a44c7d545a39a2cd1d97dbfae` only and was run once, unchanged, on the disposable stack: 16,000 samples in four rounds; added p95 PT-1 0.503 ms (95 % CI 0.430–0.579), PT-2 1.187 ms (0.958–1.473), PT-3 0.783 ms (0.732–0.826), PT-4 1.464 ms (1.306–1.726), **each PASS**; evidence `docs/reviews/evidence/n10-1-perf/`. One `admin_adjust_credits` wrapper single-session sample of **113.53 ms** is retained in the raw evidence and disclosed: isolated, cause unknown, not excluded, and it does not change the p95 classification; the run does not show that no latency anomaly occurred. The result is local wrapper overhead only and establishes neither security nor production readiness. F-1 (accepted as a known limitation) and F-2 to F-8 of the final protocol review stand as disclosed limitations.
- **Implementation: ACCEPTED** (owner, 2026-12-20, after the final acceptance review's ACCEPT WITH CONDITIONS). **C1 accepted:** commits `7e55108` (N10-1) and `4ffd4f8` (formatting; `.prettierignore` lists the frozen files), pushed with owner authorisation; CI run 50649974045 passed (737/737 database tests including n10-identity 18, n10-locks 4 and n10-migration 10; 558/558 unit; 30 E2E; `o1-migration` 35/35). **C2 approved:** documentation corrections and performance disclosure (`docs/reviews/n10-1-implementation-report.md` §10, §11, §14). **C3 recorded:** the open N10 findings below:
  - **M-1** (Medium, pre-existing): `service_role` keeps broad direct table DML (`20261215000500_access_control.sql:14`) and can reproduce some privileged business effects such as job updates; credit-table exposure is subject to further database verification; owner decision required before N10 closure;
  - **M-2** (Medium): `service_role` INSERT on `audit_logs` allows forged `admin.privileged_call` rows; to be considered before the audit trail is relied on for X-D5 or two-person controls;
  - **M-3** (Medium): `service_role` EXECUTE on `app.is_platform_admin(uuid)` (`20261215000200_tenancy.sql:142`) and no check against a future service-role function taking a caller-supplied administrator id; owner review before migration 3900 or further privileged functions;
  - **L-1** (Low): the `platformAdminDecision` page gate does not enforce pinning; to be addressed before an Admin Console.

  All four stay **open** under N10-1. **Batch 1** (owner authorisation "PIF Studio — Authorised Implementation: Batch 1 + Batch 2", 2026-12-20) addresses them in migration 3890 (`20261220003890_service_role_least_privilege.sql`; `docs/security/security-model.md` §1): service_role table writes revoked (M-1), audit inserts refused and audit deletion blocked by trigger (M-2), `app.is_platform_admin` revoked from service_role plus a regression guard (M-3), and the page gate moved to `platform_admin_session_status()` with pinning (L-1). **Status (corrected 2026-12-21, Batch 2C-0, owner confirmation): migration 3890 is accepted as part of the accepted Batch 2 baseline (`0cbccae`, CI run 50695307871) and is contained unchanged in the accepted Batch 2B baseline (`fe51451`, CI run 50797731908).** Acceptance covers the implementation baseline and its local and CI verification only: migration 3890 has **not** been applied, verified or tested on any hosted Supabase database. Formal closure of M-1, M-2, M-3 and L-1 is not recorded here; it needs the owner's explicit closure decision, and hosted verification stays outstanding. Migration 3880 is unchanged; migration 3900 stays reserved for OD-2b. *Superseded statement, kept for the record:* "Status: implemented locally, database tests written but not yet run, not committed, not accepted. The findings are marked resolved only after the database tests pass in CI and the owner accepts."
- **Outside this acceptance and outstanding:** AV-4 (hosted access to `auth.*`; not authorised or run), clock-skew and MFA recovery-code verification, the Supabase-owned schema audit, the full service-role boundary, Admin Console readiness and production readiness. Nothing is applied to a hosted database. Rate limiting of the new RPCs and a function-by-function audit of Supabase-owned schemas are separate considerations, not decisions.
- **N10 stays open.**

History (superseded statements kept for the record; not the current status):
- *Acceptance review entry, 2026-12-20:* "implemented locally — ACCEPT WITH CONDITIONS, not yet finally accepted"; C1 open (no commit authorised), C2 awaiting owner approval. Superseded by the owner's acceptance of C1, approval of C2 and recording of C3 above.
- *Original entry, 2026-12-20:* "implemented locally, not accepted"; performance protocol revision 2 with the PT-1 to PT-4 thresholds approved in principle by the owner, protocol hash not approved, no measurement taken. Superseded by the approval, the measurement and the acceptance review below.
- *Final protocol review, 2026-12-20:* finding F-1 accepted by the owner as a known limitation: the same-stack check does not record the selected synthetic user ids or individual Auth responses in `environment.json`; this reduces post-run auditability only and does not affect measurement validity, security or the performance decision. No revision 3 was required; revision 2 unchanged; the approved-for-consideration SHA-256 stayed `6f5149ec391c86ee8b16b98baebb98c30147d78a44c7d545a39a2cd1d97dbfae`. At that point this was not approval of the protocol hash and authorised no measurement.
- *Protocol approval, 2026-12-20:* Revision 2 formally approved by the owner for SHA-256 `6f5149ec391c86ee8b16b98baebb98c30147d78a44c7d545a39a2cd1d97dbfae` only, after the hash, the eight §9 frozen-file hashes, HEAD `62fe3b0` and the working tree were checked. Basis: the final full-scope review (no technical, statistical, safety or approval-gate defect; NOT READY solely on F-1). The approval was limited to the performance protocol: it was not acceptance of the N10-1 implementation, did not resolve N10 or any outstanding security requirement (including AV-4), and authorised no measurement; a separate explicit owner authorisation was required, and was later given, for the measurement.

### Stage 4 proposal decisions (raised 2026-12-16; `docs/reviews/milestone-6-stage-4-proposal.md` §5)

| # | Question | Recommendation | Blocks |
|---|---|---|---|
| D55 | Job execution: overall deadline only, or also a heartbeat | Deadline only in Stage 4; revisit with D36 | Stage 4.2 |
| D56 | Releasing a reservation while its generation job is live | Refuse (`RESERVATION_IN_USE`); the dead-letter path still releases | Stage 4.4 |
| D57 | A malware-scan job that died on scanner errors | Re-queue with the daily rescan; never delete; report after 7 days | Stage 4.5 |
| D58 | Soak, storm and scale tests (B1, B8, B11, B12) | Manual-trigger workflow only; nightly schedule only with approval (Actions minutes) | Stage 4.7 |

**Stage 4 acceptance (2026-12-19): ACCEPTED WITH CONDITIONS by the owner.** Record: `docs/reviews/milestone-6-stage-4-owner-acceptance-record.md` (owner decision and date entered; the personal signature field is left for the owner). It records the owner-confirmed wording of the five mandatory conditions and of D55–D58, approved within their original Stage 4 scope. The table rows above are unchanged. Follow-ups S4-02 to S4-08 and N10 stay open. The acceptance authorises no hosted activation, deployment, production use, Stage 5 or later work, X-D0, X-D11, R-D4b, migration 3900 or Stage 7.4b.

**Stage 4 follow-ups (2026-12-19, post-acceptance; not a new acceptance):** S4-02 (overview no longer describes "chained draining"), S4-03 (`pipefail` in the manual soak workflow) and S4-04 (B1 classifies every worker run and attributes unreported outcomes to the runner case) are resolved: `docs/reviews/milestone-6-stage-4-follow-ups-s4-02-to-s4-04.md`. The historical B1 unreported outcome of run 49848933700 is not reclassified; its cause cannot be proven. The acceptance record is unchanged. S4-05, S4-06 and S4-08/N10 stay open.

### Stage 3 findings S3-U1–S3-U7 (recorded 2026-12-16; owner decisions in the Stage 3 acceptance)

| # | Finding | Status | Next step |
|---|---|---|---|
| S3-U1 | veraPDF checks only machine-checkable PDF/UA conditions | **Open** | Manual screen-reader and reading-order review before launch |
| S3-U2 | Golden and visual baselines depend on the Chromium and poppler versions | **Open** | Review and update the baselines in the same change as the dependency upgrade |
| S3-U3 | Archive entry file names can contain bidirectional characters | **Open** | No package structure change without separate approval |
| S3-U4 | Text saved before D44 can contain unsupported characters | **Resolved 2026-12-16** (approved safeguard, implemented): data preserved; affected printed fields identified with field-level messages; final generation blocked (`UNSUPPORTED_TEXT`) until corrected; viewing and uploads never blocked (`pdf-engine.md` §3a) | — |
| S3-U5 | Hosted PDF rendering time and memory | **Open**; measured with the test route on 2027-01-01 ([results](../reviews/milestone-6-recovery-assessment.md#results-of-the-preview-test-1-january-2027)) | Decide with D36 |
| S3-U6 | Rendering is not byte-deterministic | **Open** (documented) | Per-rendition SHA-256 retained; noted for audits |
| S3-U7 | Other writing systems | **Open** | Future release only (D44) |

### Milestone 7 Stage 7.1, specification Revision 3 decisions (2026-12-16; `docs/reviews/milestone-7-stage-1-spec-revision-3.md` §12)

Stage 7.1 remains a specification awaiting owner approval; none of these decisions authorises implementation.

| # | Question | Decision | Where |
|---|---|---|---|
| D-R3-1 | `LOT_DRIFT` protection in the purchased-lot trigger | **Approved.** Reject the operation on any unexplained difference between the purchased lot and the balance; never repair; SQLSTATE `PL001` | §4.5, §5.1 |
| D-R3-2 | Four row triggers as the only lot writers; migration 3100 replaces no credit-writing function | **Conditionally approved** (direction only; subject to final technical review and implementation authorisation) | §4, §5 |
| D-R3-3 | Effect of a genuine drift on the multi-organisation batch functions | **Option A approved:** integrity incident; shared stop-the-line accepted; Option C not implemented; sweep and lease-reaper bodies unchanged; incident procedure required | §4.5.9, §11.1 |
| D-R3-4 | Trigger performance thresholds | **Approved:** at p95, ≤ 25 % relative **and** ≤ 5 ms absolute additional latency; both must pass; p50/p95/p99 reported | §8.7, §9.4 |
| D-R3-5 | Incident recovery for persistent `LOT_DRIFT`: lot re-derivation (M-R2), and whether an incident-time rollback variant is needed | **Open (Revision 3.3).** M-R2 is deferred to a separately reviewed, owner-approved recovery specification meeting §11.1.6a. It is a precondition for hosted use (S11) | §11.1.6, §11.1.6a |

Revision 3.3 (documentation corrections) also: C-h no longer infers order from `created_at` (§11.1.4a); alerting S10 is split into specification, implementation and verified delivery, and D47 remains **open** until the owner approves the alerting service and its cost.

### Milestone 7 Stage 7.2 owner decisions (2026-12-16; `docs/reviews/milestone-7-stage-2-specification.md` §1)

Recorded as **approved for Stage 7.2**. They resolve the items the Stage 7.0 report (`docs/reviews/milestone-7-stage-0-decision-report.md` §4) marked "blocks 7.2". ADR 0006 as a whole stays Proposed; D61, D64–D77 are unchanged. The Stage 7.2 specification is awaiting owner approval and authorises no implementation. **Update 2026-12-17:** Stage 7.2 was implemented and accepted (commit `02181d0`, CI run 49952187829; `docs/reviews/milestone-7-stage-2-report.md` §0). Both switches stay off. D-R3-5 / M-R2, S10 / D47, S11 and CAPTCHA (D12) stay open.

| # | Question | Decision |
|---|---|---|
| D59 | Credit consumption order | **Approved, option A.** Soonest-expiring first; purchased credits (no expiry) are consumed after every lot with an earlier expiry |
| D60 | Existing subscription lots on cancellation, subscription expiry or downgrade | **Approved, option A.** Lots keep their original expiry; it is never shortened, extended or reset |
| D62 | Signup credit expiry | **Approved.** 12 months after grant, fixed at grant time. Legal review (L-F) before public launch |
| D63 | Signup eligibility | **Approved.** Three credits, once per organisation, to the organisation created by the creator, on the first eligible use after e-mail verification; duplicates impossible; CAPTCHA (D12) before public launch, not a blocker for development or test mode. **B1 (approved 2026-12-16):** organisations created before activation are eligible if the original creator can be reliably identified, is verified and the organisation has no previous grant; never granted to a later owner or administrator; no automatic grant where the creator cannot be identified. **B2 (approved 2026-12-16):** all plans, Free and paid |

Items B1 (pre-existing organisations) and B2 (plan independence) raised by the specification (§9) were resolved by the owner on 2026-12-16 and are folded into D63 above.

### Milestone 7 Stage 7.3b commercial decisions (2026-12-17; `docs/reviews/milestone-7-stage-3b-commercial-decision-assessment.md`)

Recorded as **approved by the owner**. They record commercial direction only. **Stage 7.3b implementation is not authorised**: no `credit_products` value, Stripe product or price, switch or code changes until a separate instruction. ADR 0006 as a whole stays Proposed; D65–D77 and D7 are unchanged. CLAUDE.md §3 was amended to this direction on the owner's authorisation (same date).

| # | Question | Status | Owner decision | Scope | Implementation dependency |
|---|---|---|---|---|---|
| D61 | Retire the £2/month and £18/year plans | **Approved** | Not offered for new purchases: `sellable = false`, `active = true` kept so existing Stripe prices stay recognised. Existing subscribers keep their price and 5 credits per period; renewals and allowances continue. No automatic migration, repricing or cancellation. Reversible. Historical payment, invoice, subscription and reconciliation records stay intact | `plan_monthly`, `plan_annual` | Stage 7.3b (separate authorisation). Approval does **not** authorise setting `sellable = false` now |
| D64-A | New subscription catalogue | **Approved for Stripe test-mode implementation** | Free £0 (3 one-time signup credits); Starter £5 / 5; Basic £7 / 10; Professional £10 / 20; Business £14 / 40 credits per month. Tiers differ by included monthly credits only. Not final live prices: owner re-approval before production launch; **Business subject to further cost and market benchmarking before live launch**. No customer moved automatically from a legacy plan | Four monthly tier products | Stage 7.3b; Stripe test-account run needs its own authorisation. Live use also needs T1–T10, D30, D31, legal review and separate live-payment approval |
| D64-B | Annual billing for the tiers | **Approved: deferred** | Monthly billing only at first. No annual tier products or prices in Stage 7.3b. The indicative annual prices in the assessment are not approved | Annual tier billing | A separate future owner decision |
| D64-C | Credit packs | **Approved (unchanged)** | 1 / 5 / 10 / 25 credits at £1.29 / £6.45 / £12.90 / £32.25, tax-inclusive under the existing documented position, subject to the VAT and accounting review (T1–T10). Purchased-credit expiry and quantities unchanged | `credits_1/5/10/25` | None (no change) |

**Implementation (2026-12-17, Stage 7.3b, Stripe test mode only; accepted and closed 2026-12-17 by owner decision O1, see below; the text of this paragraph is kept as written at implementation).** Authorised by the owner's Stage 7.3b implementation instruction and implemented in migration 3500 (`docs/reviews/milestone-7-stage-3b-implementation-report.md`): the four tiers are offered, `plan_monthly` and `plan_annual` are retired from sale and still recognised, no annual product can be offered, and four test-mode Stripe prices exist for the tiers. No live object, hosted migration or deployment. Awaiting independent audit and owner acceptance. Plan switching (D7/D65) remains a blocker for live sales of the tiers.

**Audit finding F2, Stripe price reassignment (2026-12-17; Stage 7.3c, Stripe test mode only; ACCEPTED, F2 RESOLVED).** The independent Stage 7.3b audit found that `sync_stripe_prices` replaced a product's Stripe price whenever a different one was configured, so subscribers still billed on the previous price would no longer be recognised (renewals reviewed without credits). On the owner's authorisation, migration 3600 adds the trigger `credit_products_price_guard`: once a product is referenced by a checkout session, subscription or payment, its `stripe_price_id` and `stripe_livemode` cannot change (`PRICE_LINKED`); checkout maps the refusal to `PRODUCT_UNAVAILABLE` before any Stripe session. Validated locally and in CI run 50089727005 on `88db98d` (passed on the first attempt; report §11) (`docs/reviews/milestone-7-stage-3c-implementation-report.md`). After source review, the 3600 rollback was corrected (`4ba566f`) to refuse while a linked product is referenced by billing records (report §13; validated locally, not by a further full CI run). **Independent audit verdict (2026-12-17): ACCEPTED — F2 RESOLVED** (`docs/reviews/milestone-7-stage-3c-closure.md`).

**Stage 7.4 assessment (2026-12-17, read-only; `docs/reviews/milestone-7-stage-4-assessment.md`).** Recommends splitting Stage 7.4 into **7.4a, subscription change safety** (record and review plan, price, interval and anchor changes reported by Stripe; never re-base the anchor; record prorated invoices as payments without a grant; no switching offered) and **7.4b, plan switching** (portal v2, top-ups, schedules). New items awaiting the owner:

| ID | Decision | Recommendation | Needed for |
|---|---|---|---|
| O1 | Formal acceptance of Stage 7.3b (its audit finding F2 is resolved) | **Approved 2026-12-17: Stage 7.3b accepted and closed** | Record keeping; before 7.4b |
| O2 | Split Stage 7.4 into 7.4a and 7.4b | **Approved 2026-12-17** | 7.4a |
| O3 | Legacy £2/£18 subscribers switching to a tier; treatment of an annual prepayment | Monthly legacy may switch as an ordinary change; annual legacy only at renewal. **Approved 2026-12-17 as P9/P10** (see below) | 7.4b |
| O4 | Downgrade timing | At period end; existing lots unchanged. **Approved 2026-12-17 as P5** | 7.4b |
| O5 | Failed upgrade payment | `pending_if_incomplete`; no top-up until paid. **Superseded: approved 2026-12-17 as P6** (existing failed-renewal path; no proration invoice exists) | 7.4b |
| O6 | Refund of an upgrade invoice | Void only that invoice's unused top-up credits (D6 per lot). **Superseded: approved 2026-12-17 as P11/P12** (no top-ups; D6/D8 per period) | 7.4b |

D76 (anchor changes, recommendation a) now blocks 7.4a; D7 and D65 block 7.4b (unchanged). Stage 7.4 implementation is **not authorised**.

**Owner decisions (2026-12-17, "AUTHORISATION: PREPARE STAGE 7.4a SPECIFICATION").**

- **O1 approved:** Stage 7.3b is formally accepted and closed. Its implementation (migration 3500), test evidence (CI run 50037168980 on `1b90d27`, first attempt; the earlier failed runs are recorded in its report §11), Stripe test-mode restrictions and production blockers (report §14) stand as recorded. The implementation was not modified.
- **O2 approved:** Stage 7.4 is split into 7.4a (subscription change safety) and 7.4b (plan switching).
- **D76 approved, option A:** the stored billing anchor is never moved or reset automatically when Stripe reports a change. The change is recorded and sent to review.

The 7.4a specification is prepared (`docs/reviews/milestone-7-stage-4a-specification.md`; specification only). **Stage 7.4a implementation is not authorised.** D7, D65, O3, O4, O5, O6 and T10 stay open and block 7.4b; nothing treats them as approved. A new optional item, R-opt (a reconciliation pass over live subscriptions), awaits the owner (specification §K). A product needing a different Stripe price after its first sale is a new product; live prices are linked in a database without test-mode billing history (`docs/billing/stripe.md` §10).

**Stage 7.4a implemented (2026-12-17, Stripe test mode only; authorised by the owner's Stage 7.4a implementation instruction, including the optional R-opt).** Migration 3700 (`docs/reviews/milestone-7-stage-4a-implementation-report.md`):
- a stored subscription's protected terms (product, interval, credits per period, billing anchor, entitlement start) are never overwritten from Stripe (D76-A); each difference is recorded once in the append-only `subscription_changes` and reviewed;
- while a change is pending, no invoice extends `paid_through`, so no period's credits are granted on unreviewed terms;
- prorated and other non-standard invoices are recorded as payments with `credits_granted = 0`, and their refunds and disputes touch no allowance;
- staff resolve changes with `resolve_subscription_change` (append-only, audited);
- R-opt adds a daily, read-only `billing_subscription_check` over live subscriptions, in batches of 50 with a 100 ms pause between reads.

No live Stripe object, hosted migration or deployment. No price, credit quantity or switch changed. **Independent technical audit (2026-12-17): ACCEPTED**, with no blocking implementation defect and the one-review-per-invoice deviation accepted (report §15). **Formally accepted by the owner and closed (2026-12-17):**
- implementation `60ccdfd`; documentation and audit corrections `7356570` and `4991653`;
- CI run 50119400347 passed on the first attempt;
- D-R3-4 22/22 within both limits (≤ 25 % and ≤ 5 ms at p95);
- C1–C7 protections, R-opt, and migration 3700 with its guarded rollback; credit-lot architecture unchanged (report §16).

Still open: the R5 pre-existing test failure (tracked separately), real Stripe test-mode validation (separate authorisation), N10 (production blocker), D73, and the production legal, accounting, privacy and infrastructure items. **Stage 7.4b is not authorised.** D7, D65, O3, O4, O5, O6 and T10 stay open. R-opt is now approved and implemented, as above.

Unchanged by these decisions:
- signup credits (D62, D63);
- soonest-expiring first (D59);
- lots keep their expiry (D60);
- subscription expiry and rollover rules (switch `credit_rollover` off);
- purchased credits separate with no time expiry (D5/D66 wording open);
- one credit per eligible new final PIF version and the free actions (ADR 0003–0005);
- reservations, ledger, reconciliation and `LOT_DRIFT` `PL001`.

### Stage 7.4b commercial decisions assessment (2026-12-17; `docs/reviews/milestone-7-stage-4b-commercial-decision-assessment.md`)

**Assessment only. Nothing in it is approved, and Stage 7.4b is not authorised.** D7, D65, O3, O4, O5, O6 and T10 remain **open**. The assessment replaces the earlier D65 recommendation (a), the capped full top-up: with the approved catalogue it is exploitable, e.g. Starter → Business on day 29 of 30 costs £0.30 in proration for 35 credits (assessment §7 E2). Recommendations awaiting the owner:

| # | Decision | Recommendation (not approved) | Resolves |
|---|---|---|---|
| P1 | Switching model | Change at the next renewal for upgrades and downgrades (S3) | D7 |
| P2 | Where changes are made | In the application, by owners and administrators (D27); portal stays v1 | D7 |
| P3 | Proration and top-ups | None (T0); reject the capped full top-up (T1) and anchor resets (T3); proportional top-up (T2) only later, after T10 | D65 |
| P4 | Immediate credit needs | Existing credit packs | D65 |
| P5 | Downgrade timing | At the next renewal; current credits keep count and expiry (D60) | O4 |
| P6 | Failed first payment at a new tier | Existing failed-renewal path; no credit before payment; no automatic revert | O5 |
| P7 | Request rules | One open request per subscription; latest wins; withdrawable; refused while cancellation is scheduled, a 7.4a change is pending or the status is not `active` | D7 |
| P8 | Cutoff before the period end | 1 hour | D7 |
| P9 | Legacy £2/£18 | Voluntary move to any tier at the next monthly or annual renewal; no mid-term proration; no campaign | O3 |
| P10 | Legacy irreversibility confirmation | Required; wording subject to legal review | O3 |
| P11 | Refunds and disputes | D6/D8 unchanged, per period | O6 |
| P12 | Pending request on refund or dispute | Withdrawn on a full refund or lost dispute of the current period | O6 |
| P13 | Accounting questions | Send A1–A8 to the accountant; no proration variant before A4–A6 | T10 |
| P14 | Stripe test-mode verification | A separately authorised run proving the anchor under schedule phases and portal cancellation with a schedule | Dependency |

**Owner decisions (2026-12-17, "Formal Owner Approval of Stage 7.4b Commercial Decisions", on assessment commit `b77f1b9`).** P1–P13 above are **approved by the owner** as recommended in the table, with these precisions:
- **P3:** any future proportional top-up needs a separate owner decision and accountant review.
- **P6:** existing payment recovery and reconciliation stay unchanged.
- **P8:** after the cutoff, changes are refused until the next period.
- **P9:** existing legacy terms stay unchanged unless the customer voluntarily requests a change.
- **P10:** the final customer wording is subject to legal review under D30. This approval is **not** legal approval of the wording.
- **P12:** the withdrawal is recorded in the audit history; the customer notice follows once the notification policy (D73) is approved.
- **P13:** the no-proration model may proceed to technical specification without the answers to A4–A6. All applicable accounting and tax questions must be resolved before live payments are authorised.

**Resolution:**
- D7 and D65 are resolved as commercial policy (P1–P4, P7, P8).
- O3 (P9, P10), O4 (P5), O5 (P6) and O6 (P11, P12) are resolved as commercial policy.
- **T10 is not resolved.** Only the decision to consult the accountant is made (P13).

**Not approved:**
- **P14**, the Stripe test-mode verification run, is **not approved**. No Stripe call, schedule, portal, product, price or subscription change is authorised.
- **Stage 7.4b implementation is not authorised**, and neither is its specification without a separate instruction.

**P14 update (2026-12-17).** The owner then authorised P14 alone. It was executed in Stripe test mode (`livemode:false` verified first), with these results:
- the anchor is preserved, monthly and annual → monthly;
- portal cancellation with a schedule attached releases the schedule and ends the plan at the period end, with no plan transition.

Result: PASSED, with findings F-P14-1 to F-P14-6 for a future specification (`docs/reviews/milestone-7-stage-4b-p14-stripe-test-mode-verification.md`). It awaits independent audit. The decisions P1–P13 are unchanged. The Stage 7.4b specification and implementation remain **not authorised**.

**P14 audit (2026-12-17).** P14 was accepted with specification conditions (`docs/reviews/milestone-7-stage-4b-p14-independent-audit.md`).

**Stage 7.4b technical specification (2026-12-17, specification only).** See `docs/reviews/milestone-7-stage-4b-technical-specification.md`. The specification's own decisions below await owner approval; none is approved. P1–P13 are not reopened.

| # | Decision | Recommendation |
|---|---|---|
| OD-1 | Schedule lifecycle | Option A: release the schedule after acceptance, subject to verification V1-a |
| OD-2a | Remedy for an invoice wrongly classified non-standard | No reclassification; staff follow the recovery procedure in specification §9.5 |
| OD-2b | Credit form of that remedy | Development and test mode: the existing purchased-credit adjustment (`admin_adjust_credits`), with its documented consequences. Before production: owner to choose between accepting that form or a separately specified allowance-restoration function. Not inferred |
| OD-3 | Customer plan-change e-mails before D78 | In-app state only until D78; staff alerts immediately |
| OD-4 | "Current billing period" for P12 | A regular invoice payment whose period start is the stored current period start |
| OD-5 | Deferral window for renewal invoices awaiting acceptance | 24 hours after the effective date |
| OD-6 | Mismatch handling | Fail closed: the request is marked stalled and resolved by staff after the 7.4a review |
| OD-7 | `cancellation_scheduled` e-mail key | `subscription:canceled_at`, so that a new cancellation is notified and repeats are not (sending with D78), subject to V1-d |
| OD-8 | Verification run V1 (V1-a to V1-e) | Authorise before Stage 7.4b acceptance |

**Stage 7.4b owner decisions (approved by the owner, 2026-12-17).** Recorded from the owner's explicit approval, in the owner's terms:

| # | Owner decision | Status |
|---|---|---|
| OD-1 | Option A: asynchronous, idempotent Stripe schedule release after acceptance | **Approved** |
| OD-2a | Historical payment records are never rewritten or automatically reclassified | **Approved** |
| OD-2b | Option B: a dedicated allowance-restoration mechanism. It needs a separate technical specification (`docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`). Option A, the existing purchased-credit adjustment, may be used in development and test mode only | **Approved** (B); separate specification and authorisation required |
| OD-3 | In-app customer status and staff alerts only; customer billing e-mails disabled until D78 is approved | **Approved** |
| OD-4 | The current billing period is set by the regular subscription invoice whose period start matches the stored current period start | **Approved** |
| OD-5 | 24-hour renewal-transition retry window | **Approved** |
| OD-6 | Unexpected Stripe subscription changes fail closed and require staff review | **Approved** |
| OD-7 | Cancellation-specific notification idempotency | **Approved** (subject to V1-d; customer e-mail stays disabled until D78) |
| OD-8 | V1 Stripe test-mode verification is mandatory before Stage 7.4b acceptance | **Approved** |
| D78 | Scope of the general billing notification policy, separate from D73 | **Scope approved**; content open. Customer e-mail delivery stays disabled until the legal (D30), privacy and e-mail provider (D31) decisions are resolved |

**These approvals do not authorise** Stage 7.4b implementation, V1 execution, live Stripe operations, production deployment, hosted migrations or customer e-mail delivery. Each needs separate explicit authorisation.

Stage 7.4b implementation is **not authorised**.

**Stage 7.4b specification corrections (2026-12-17, documentation only).** After a read-only implementation readiness assessment (baseline `0532ea8`), the technical specification was corrected: H-1 (accepted plan re-read so the sync step cannot restore the old plan), M-1 (exact function signatures, grants and rollback), M-2 (status wording), M-3 (switch `plan_changes`, off by default, enforced in the database), M-4 (Stripe authorisation gates G-1 to G-5), L-3 (hourly sweep scheduling) and L-4 (subscription events during a transition); see specification §20. No decision above is changed and none is added. The corrected specification **awaits independent review and owner approval as the implementation baseline**. Implementation, migration 3800, Stripe operations and V1 stay **not authorised**; production readiness is not achieved.

**Stage 7.4b implementation (2026-12-18, controlled implementation authorisation; baseline specification `2ec84d5`).** Implemented on branch `claude/trusting-newton-z6kose`: migration 3800 with its guarded rollback, application layer, schedule event handling, release, resolver and hourly sweep jobs, credits page Plan section and plan-change notice templates (test transport only; not queueable before D78). Fake Stripe only. See `docs/reviews/milestone-7-stage-4b-implementation-report.md`. Status:
- the switch `plan_changes` stays **off**; nothing turns it on;
- no real Stripe operation was made (gates G-1 to G-5 not used); V1 not executed;
- no hosted migration, deployment or customer e-mail;
- OD-2b (allowance restoration, migration 3900) is **not implemented**; R-D4b stays NOT APPROVED;
- N10 is **not resolved**: `resolve_stalled_plan_change` takes the platform admin id from its server-side caller and does not check MFA (test mode only);
- one implementation deviation for owner review: the sweep's `pending` and `unreleased` batches rotate hourly instead of oldest first (prevents head-of-line blocking; report §14).
**Not accepted.** Awaiting independent review and explicit owner acceptance.

**OD-2b allowance restoration: specification prepared (2026-12-17; no approval recorded).** `docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md` describes the mechanism:
- two-administrator propose and approve;
- restored credits are ordinary allowance credits, with no new credit source;
- the payment record is never changed;
- a refund or dispute of the payment voids or holds exactly the restored allowances;
- migration 3900, after 3800.

Owner decisions it needs (none approved or recorded):
- **R-D1:** restoring periods that have already ended;
- **R-D2:** time limit for proposing a restoration (proposed 120 days; an operational limit, not a validated Stripe, card-network, legal or accounting requirement);
- **R-D3:** customer-facing label (proposed "Restored allowance", wording subject to D30);
- **R-D4a:** approval of the technical specification, Rev. 3.3. Approving it authorises **no** implementation;
- **R-D4b:** implementation authorisation. This is a separate, later owner decision that must state its scope and constraints. It is **not approved**.

*Documentation correction 2026-12-17:* the specification originally listed a single R-D4 ("approval and implementation authorisation"). Finding F-OD2B-02 split it into R-D4a and R-D4b. This list previously showed the combined form.

**Status (2026-12-17, documentation update; no approval recorded):**
- Rev. 3.3 (`d303c86`) has completed independent review, with findings F-OD2B-01 to F-OD2B-05 resolved, and is ready for owner decision R-D4a.
- The owner decision pack is `docs/reviews/milestone-7-stage-4b-allowance-restoration-owner-decision-pack.md`.
- O-1 and O-2 are separate owner decisions.

N10 must close before production use. Implementation is **not authorised**.

**OD-2b allowance restoration: owner decisions (approved by the owner, 2026-12-17).** Record: `docs/reviews/milestone-7-stage-4b-allowance-restoration-owner-decision-pack.md` §10. The lists above show the state before these decisions.

| Decision | Owner decision (2026-12-17) | Status |
|---|---|---|
| R-D1 | Option II: ended entitlement periods may be restored, with credits expiring one allowance period after restoration | **Approved**, subject to the accountant's confirmation under A7 |
| R-D2 | A restoration may be proposed up to 120 days after the payment's `paid_at`. This is an operational limit; older cases go to staff review outside this mechanism | **Approved** |
| R-D3 | Customer-facing label "Restored allowance", with an explanation and the expiry date | **Approved in principle**; final customer wording subject to legal review (D30) |
| R-D4a | OD-2b Allowance Restoration Specification Rev. 3.3: technical content as of `d303c86`, documentation-only updates in `9a435a4` | **Approved: technical specification only.** Authorises no implementation, SQL, migration, database change, test, Stripe operation or deployment |
| R-D4b | Implementation authorisation | **NOT APPROVED.** Needs a separate, explicit implementation authorisation. Stage 7.4b migration 3800 also needs its own authorisation before implementation can depend on it |

All existing restrictions and dependencies stay in force, including N10 (production blocker), O-1, O-2, D30, D31, D78 and T1–T10/A1–A8. No live Stripe operation, production deployment, hosted migration, customer e-mail delivery or live AI processing is authorised.

**D73 scope correction and new decision D78 (2026-12-17, documentation correction; no approval recorded).**
- **D73 keeps its original meaning:** the "credits expiring" reminder e-mail, recommended 7 days before expiry (`docs/reviews/milestone-7-commercial-billing-proposal.md`, D73). It stays open and is not a Stage 7.4b dependency.
- The Stage 7.0 report (`docs/reviews/milestone-7-stage-0-decision-report.md` §4) proposed broadening D73 to all billing notifications. That broadening was never approved and is withdrawn.
- Later documents used "D73" in that broader sense, including:
  - the 7.4a specification and report;
  - the 7.4 and 7.4b assessments;
  - the P14 audit;
  - this register's 7.4a closure note;
  - the P12 note above.

  Those historical texts are not rewritten. Where they mean general billing or subscription notifications, read **D78**. P12 is unchanged; only the identifier of the policy it refers to is corrected.

| ID | Decision | Status | Scope |
|---|---|---|---|
| **D78** | General billing and subscription lifecycle notification policy | **Scope approved by the owner 2026-12-17; content open** (Com, Priv, Legal D30, Owner) | (1) Which customer notifications are sent by e-mail: the existing billing templates and the Stage 7.4b plan-change events (requested, replaced, withdrawn, applied, failed), and any notice for a portal cancellation that drops a change or a reactivation. (2) Which are in-app only: processing, reconciling, stalled and refusal states. (3) Delivery requirements: provider and sender (D31); recipients (organisation owners and administrators, or a billing contact); no addresses in job payloads (existing rule). (4) Consent and preferences: whether service messages can be switched off (D30, privacy); marketing excluded. (5) Idempotency: one delivery per template and object (`deliveryKey`, existing), including OD-7. (6) Delivery failure: job retries and dead-letter, staff alert, no billing state depends on delivery, in-app state authoritative. (7) Staff alerts (`billing_review_alert`) are separate and unaffected. **Until approved:** in-app customer status and staff alerts; customer e-mail delivery for the new events disabled; existing templates unchanged on test transports only (D31) |

**Still open:**
- legal D30 (questions G1–G6), D31, D73 (credits-expiry reminder) and D78 (general billing notifications);
- accountant T1–T10 (A1–A8);
- N10;
- live price re-approval and Business benchmarking.

**Stage 7.4b performance correction: owner decisions U-1 and U-2 (approved by the owner, 2026-12-18).**

The context:
- The performance verification (`docs/reviews/milestone-7-stage-4b-performance-verification.md`, `b09f42e`) failed D-R3-4.
- The correction is specified in `docs/reviews/milestone-7-stage-4b-performance-correction-specification.md`. The owner's authorisation names the specification at `5be6926f8fb36ef392c735ff03627de143a22dab` as the approved technical specification and its baseline.
- Recording these decisions does not change that document or its technical design: the C-1 and C-2 contracts, snapshot and transaction ordering, security invoker, organisation isolation, error handling, historical terms, tests, migration number 3850 and performance criteria all stay as written.
- Its §J.2 shows the state before these decisions.

| Decision | Owner decision (2026-12-18) | Status and implementation boundary |
|---|---|---|
| **U-1** | Apply the same C-2 invoice classification context (`public.invoice_classification_context`) to `invoice.payment_failed` (`applyInvoiceFailed`), through the shared helpers of specification §G.3. **Reason:** both invoice paths must use the same period selection and historical terms logic; separate implementations would diverge | **Approved.** Scope: specification §G.3 only. No other change to the failed-invoice workflow (`record_payment_failed`, the `renewal_failed` notice) |
| **U-2** | Add a precondition to `supabase/rollback/20261217003800_plan_changes.down.sql`. It refuses the rollback if either `public.subscription_observation_context(uuid, text, text)` or `public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)` exists, with a clear error telling the operator to roll back migration 3850 first. The check runs before any destructive statement and leaves the database unchanged when it refuses (specification §F.3) | **Approved.** Scope: this one refusal in the existing check block of that file; nothing else in the 3800 rollback changes |

**Still open (not decided by this record):**
- **U-3:** application of the 25 % relative threshold to Option A;
- **U-4:** production latency measurement;
- **U-6:** organisation checks on the open-request and stored-subscription reads (not proposed; unchanged);
- **U-5:** not recorded as a separate decision. Migration number `20261218003850` stays as specified in the baseline.

Migration 3900 stays **reserved for OD-2b** (R-D4b NOT APPROVED).

**Performance acceptance is unchanged.**
- D-R3-4 applies as approved: added p95 ≤ 5 ms **and** relative p95 slowdown ≤ 25 %, in every round and pooled.
- Option B (end-to-end `invoice.paid`) remains the decisive test.
- Exactly nine PostgREST requests per measured `invoice.paid` is required but not sufficient.
  - *Amended 2026-12-18 by O1-D11 (below), for an implementation of Option O-1 only:* eight requests for regular `invoice.paid` and seven for `invoice.payment_failed`, still required but not sufficient. The text above is kept as the record for the 3850 implementation.

**These approvals do not authorise implementation.** Not authorised:
- application code;
- creating migration 3850;
- editing the 3800 rollback;
- tests;
- database, hosted or Stripe operations;
- deployment, e-mail and AI processing;
- OD-2b and migration 3900.

The switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off**. Implementation needs a separate, explicit owner authorisation. Stage 7.4b remains **NOT ACCEPTED**.

**Stage 7.4b Option O-1 (invoice classification inside the write call): owner design decisions (recorded by the owner, 2026-12-18).**

The documents:
- the specification `docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md`: revision 1 at `1dccf6a`, revision 2 addressing conditions C-1 to C-8;
- the independent design review of revision 1, `docs/reviews/milestone-7-stage-4b-option-o1-independent-design-review.md` (`4a21795`, APPROVE WITH CONDITIONS).

**These decisions approve the design only.** They do not authorise implementation.

| Decision | Owner decision (2026-12-18) | Status |
|---|---|---|
| **O1-D0** | Approve O-1a conditionally, subject to all eight independent-review conditions C-1 to C-8. Design approval only, not implementation authorisation | **Approved, with conditions** |
| **O1-D1** | Use migration `20261218003860`. Migration 3900 stays reserved for OD-2b | **Approved** |
| **O1-D2** | SQL is the sole run-time invoice classifier. The TypeScript classifier is kept as an independent test oracle. The differential tests must prove equivalence | **Approved**; refined 2026-12-18 by the DV-1 decision below (exact currency equivalence) |
| **O1-D3** | Use `app.now()` for the deferral rule | **Approved** |
| **O1-D4** | Option A: both the paid and the failed invoice functions take the organisation balance lock | **Option A approved** |
| **O1-D5** | The 3850 rollback must refuse while either new O-1 function exists, regardless of its signature | **Approved** |
| **O1-D6** | Keep the existing C-1 and C-2 functions unchanged | **Approved** |
| **O1-D8** | Keep `link_payment_charge` as a separate operation | **Approved** |
| **O1-D9** | Calling C-2 inside the database transaction satisfies U-1, provided the paid and failed paths use one shared internal implementation for the common classification and validation steps. This decision expressly includes O1-D4 Option A | **Approved**; extends the U-1 scope by exactly this |
| **O1-D11** | Amend the request-count acceptance criterion: eight PostgREST requests for regular `invoice.paid` and seven for `invoice.payment_failed`. The counts stay necessary but not sufficient. D-R3-4 is unchanged | **Approved** |

**Not approved:**
- **O1-D7** (listed here when first proposed; **APPROVED by the owner on 2026-12-18**): temporary detached checkout of `2ec84d5` as the 7.4a measurement fixture, exactly within the scope, safeguards and cleanup of `docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md` §2 (owner decision §6 there).
- **O1-D10 (listed here when first proposed; now approved, 2026-12-18):** implementation authorisation (migration 3860, its rollback, the 3850 rollback guard, the application change, the tests and the measurements). **APPROVED by the owner on 2026-12-18** (prepared in `2b615dd`, approved as worded). Review history: revision 2 reviewed (`929d509`), revision 3 reviewed (`7e7b54e`), revision 4 reviewed (`483c9da`), all APPROVE WITH CONDITIONS; revision 5 (`102e1e0`) corrected R4-01 to R4-03; revision 6 (`9022374`) clarified O-T10 and was verified by the owner (2026-12-18). **Decision:** authorise controlled implementation of O-1 against revision 6 (`9022374`), locally and with Stripe fakes only, with the scope, exclusions, safeguards, D-R3-4 performance gate, stop conditions and sequence of `docs/reviews/milestone-7-stage-4b-option-o1-d10-owner-decision.md`. **Blocker (§9.1 there):** acceptance criterion 10 (Option B against 7.4a) needs O1-D7 (detached checkout of `2ec84d5`) and a fixed O-4 method, both outside O1-D10; without them implementation would stop at the performance step. On that blocker the owner chose to decide O1-D7 and O-4 separately, before step 9; neither is approved. O1-D10 authorises local implementation and verification only (steps 1 to 8 now); it is not production authorisation and does not accept Stage 7.4b.

**O1-D10 steps 1–8 completed (2026-12-18).** Implementation and verification report: `docs/reviews/milestone-7-stage-4b-option-o1-implementation-report.md` (migration 3860, rollbacks and the O1-D5 guard; O-T1 to O-T15 except the step 9 measurements; differential 0 differences; 8/7 PostgREST requests). Work stopped before step 9. **Decision pack for O1-D7 and O-4 prepared** (`docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md`): recommendations only; **neither is approved**. Criterion 10 is not met. Stage 7.4b NOT ACCEPTED; production not authorised.

**O1-D7 and O-4 APPROVED by the owner (2026-12-18); step 9 authorised** (`docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md` §6). O1-D7: the detached `2ec84d5` checkout as in §2 there. O-4: the measurement protocol of §3.1–§3.3 there, without modification (3 alternating rounds, 400 one-session and 8 × 50 eight-session cycles, 10 warm-up cycles, no outlier removal, at most one repeat of an objectively invalid batch, 10,000-sample bootstrap). Step 9 covers Option B, Option A, the 22 D-R3-4 measurements, P-D1 to P-D4 and request counts. D-R3-4 is unchanged. After step 9 the work stops for independent audit and separate owner acceptance. Status: O1-D7 APPROVED — O-4 APPROVED — STEP 9 AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

**Step 9 executed (2026-12-18); performance gate FAILED.** Evidence report: `docs/reviews/milestone-7-stage-4b-option-o1-step9-performance-report.md`. Frozen protocol: `docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md` (`48dc566`, correction `0a1f02f` before the repeat; CI run 50368192283 green on the first attempt).
- **Option B against 7.4a** (criterion 10): 32 of 32 limit checks pass. Round 1 was repeated once after an invalid pre-batch check (a defunct process; protocol §7).
- **Request count:** 8 per regular `invoice.paid` (7.4a: 9).
- **22 D-R3-4 measurements: 21 of 22 pass.** One-session `expiry` fails the relative limit: p95 4.64 → 5.85 ms, +1.21 ms, **+26.1 %**. Not re-run.
- **Option A:** 8-session `W_inc` p95 5.43 ms (U-3 open).
- **Diagnostics P-D1 to P-D4:** done. A/A fails 2 of 12 per-round checks on identical databases. Diagnostic only.
- **Cleanup:** O1-D7 cleanup verified.

No decision is recorded: the owner decides after the independent audit. U-3, U-4, U-6, F-13 and F-14 stay open; switches stay **off**. Status: O1-D7 APPROVED — O-4 APPROVED — STEP 9 EXECUTED — PERFORMANCE GATE FAILED (D-R3-4 21/22) — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

**Step 9 reviews and fresh-review decision pack (2026-12-18).** Reviews:
- same-session audit `docs/reviews/milestone-7-stage-4b-option-o1-step9-independent-audit.md` (`326e6e4`);
- same-session review `docs/reviews/milestone-7-stage-4b-option-o1-step9-second-party-review.md` (`0c7c3ac`);
- fresh-context independent review `docs/reviews/milestone-7-stage-4b-option-o1-fresh-session-independent-review.md` (`b926fd1`; independent in context, not in model family).

Owner decision pack: `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` (`49cb29e`).

**FR-Q1 to FR-Q5 owner decisions (2026-12-18).** The owner approved the five recommendations of the pack (pack §8 records the decision wording and its consequences):

| # | Owner decision (2026-12-18) | Status |
|---|---|---|
| FR-Q1 | **Option 1-C.** The approved O-4 sample sizes (400 one-session, 8 × 50 concurrent, 10 warm-up) applied to the 22 D-R3-4 measurements but not to Option A. The step 9 D-R3-4 run (100 and 8 × 25) is recorded as a **sample-size deviation** from the approved protocol. Option A stays diagnostic and is recorded as run at its harness defaults (200 workload, 400 probe-only, 8 × 50). The historical step 9 result stays **21/22 FAILED**; no historical result is changed or represented as passing | **Decided** |
| FR-Q2 | **Option 2-A.** The narrow correction in protocol commit `0a1f02f` is ratified. Its scope is only that defunct (state Z) processes are recorded and not counted as competing processes in the pre-check; nothing else in the protocol, workload, order, sizes, statistics or criterion is ratified as changed. Option B stands as verified, 32/32, conforming to O-4 as corrected. **Standing rule:** any modification to a frozen measurement protocol, measurement instrument, pre-check or analysis method must stop the run until the owner explicitly approves the modification in writing. The rule does not imply that step 9 followed its original protocol without modification: it did not (FR-03, ratified here after the event) | **Decided** |
| FR-Q3 | **V-DR34-2 authorised, Option 3-b-i.** One supplementary, separately frozen D-R3-4 verification: 400 one-session cycles, 8 × 50 concurrent, 10 warm-up; 4 rounds in ABBA order; sizes set explicitly; every raw sample kept; n, p50, p95, p99 and mean per round and pooled; bootstrap 95 % intervals (fixed seed, 10,000 resamples) for the pooled p95 and mean differences; server-side function timings on both databases; symmetric workloads; database creation order and environment recorded; pre-checks before every batch; no outlier removal; at most one repeat of an invalid batch's complete round, only for the pre-defined invalidation conditions; a second invalid batch stops the run for the owner; step 9 evidence and result preserved. **Decisive:** the 22 pooled measurements, each against both limits (added p95 ≤ 5 ms **and** relative p95 ≤ 25 %). Per-round results are reported, not independently decisive. For V-DR34-2 this replaces the wording "in every round and pooled" used in earlier entries (step 9 protocol line 12, O-1 entries above and below), which are not edited; no D-R3-4 run of record was ever evaluated per round. Thresholds unchanged. A pass is recorded beside step 9, never in its place, and does not accept Stage 7.4b. The benchmark may run only after its protocol is frozen, committed and checked for internal consistency | **Decided**; harness and execution authorised |
| FR-Q4 | **Option 4-C.** The intended-behaviour decision on F-14 and the FR-10 variant is deferred until controlled local testing establishes the actual behaviour. The seven targeted tests of pack §4.5 are authorised (disposable local databases and fake Stripe only), and the real F-14 sequence is to be promoted into an automated CI test. The FR-10 variant is investigated separately and is not described as confirmed until reproduced. **Not authorised:** a billing correction, reclassification of historical payments, any change to allowance, refund or dispute policy, or declaring the current behaviour intended | **Decided**; F-14 itself stays **open** |
| FR-Q5 | **Option 5-A.** Authorised: a separate `o1-migration` GitHub Actions job (not a required check at first; trial run and duration measurement first; the `quality` job and its database untouched), a manual `o1-differential.yml` (`workflow_dispatch` only; no schedule without separate owner approval), and correction of the misleading F-14 CI test so that it exercises the real hold → resolution → second-delivery sequence. No assumed FR-10 outcome is tested before the owner decides it. Performance tests never run on shared CI runners | **Decided** |

**Implementation of FR-Q4, FR-Q5 and FR-Q3 (2026-12-18), recorded without a new decision:**

- **FR-Q4.** Done (see F-14 below).
- **FR-Q5.** The CI trial is done. `o1-migration` passed 35/35 on five runs over four commits and is not a required check. The manual differential passed twice: 725 compared, no differences. See `docs/reviews/milestone-7-stage-4b-o1-ci-trial-report.md`.
- **FR-Q3: V-DR34-2 is NOT executed.**
  - Protocol revision 1 was declared frozen at `7aaa325` before its consistency check.
  - Two fresh-context checks returned NOT READY: revision 1 (D1 rounding not as `perf-rev3`, and others), then revision 2 (N1: a correct run would have been non-conforming).
  - **Revision 3 (`97c6d6b`)** corrects them. A third fresh-context review judged it **READY FOR OWNER APPROVAL**.
  - Under the FR-Q2 rule, the post-freeze modifications (revisions 2 and 3) need the owner's written approval before the single run.
  - **VD-1: DECIDED (owner approval, 2026-12-18).**
    - Protocol revisions 2 and 3 are approved under the FR-Q2 rule.
    - Frozen reference: `97c6d6bc95dfea2778b0cd0e788f086712b76da5`.
    - **One** V-DR34-2 run is authorised, under revision 3, from a clean detached worktree at that commit, supplemented by independent Git evidence captured before execution.
    - Low review notes, handled as the owner directed:
      - the §11 formatting slip is accepted as cosmetic and is not edited;
      - the `pdf_generation` timing difference is accepted as a disclosed set-up difference, to be verified and reported on both databases;
      - the absent implementation plan is acknowledged, and an execution plan is committed before the run.
    - Unchanged: the thresholds, the step 9 result (21/22 FAILED) and the Stage 7.4b acceptance status. No further run is authorised.
    - Record: `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §9.
  - The reviewer's Low notes on revision 3, for the approval wording:
    - a formatting slip in §11 step 4;
    - the harness turns `pdf_generation` on after the migrations, where `perf-rev3` does it before (harmless, since no migration touches it, but not disclosed in §2);
    - the frozen reference is checked only through the report;
    - no implementation plan was committed before the harness.
  - **V-DR34-2 executed once (2026-12-19), CONFORMING and COMPLETED: 22/22 PASS.**
    - Every pooled D-R3-4 measurement is within both limits: largest added p95 +0.35 ms, largest relative +4.6 %.
    - Single-session `expiry` reads −0.14 ms (−5.02 %), against step 9's +1.21 ms (+26.1 %).
    - 16/16 batches were valid, with no repeat; the analysis passed 100/100 conformance checks.
    - One per-round result (round 3, concurrent `expiry`, +25.53 %) is reported and is not decisive.
    - Record wording (pack §3.4 rule 2): "step 9 failed 21/22; supplementary verification V-DR34-2 passed".
    - Step 9 is not replaced, and Stage 7.4b is not accepted; performance acceptance is for the owner.
    - Report: `docs/reviews/milestone-7-stage-4b-vdr34-2-report.md`; evidence `docs/reviews/evidence/vdr34-2/`.
  - **D-R3-4 performance gate: ACCEPTED by the owner (2026-12-19)**, on the basis of the single authorised V-DR34-2 run.
    - **Evidence baseline:**
      - V-DR34-2 report and evidence commit `d212b8a8ff473b89bf2ef2ad37ae62d7e0dc26ba`;
      - frozen protocol and instrument `97c6d6bc95dfea2778b0cd0e788f086712b76da5`;
      - execution plan `10c6f57`;
      - archive and manifests in `docs/reviews/evidence/vdr34-2/`.
    - **Basis:**
      - the run was CONFORMING and COMPLETED: 16/16 valid batches, no invalid batch and no repeat, 100/100 conformance checks;
      - all 22 decisive pooled measurements pass both unchanged limits (added p95 ≤ 5 ms **and** relative p95 ≤ 25 %); largest +0.35 ms and +4.6 %;
      - a fresh-context review recomputed all 22 pooled and 88 per-round results and confirmed them.
    - **Disclosed:** the round 3 concurrent `expiry` per-round result (+25.53 %) stays disclosed. Under FR-Q3, per-round results are not decisive; this decision does not change that rule.
    - **Step 9:** its historical result remains **21/22 FAILED**. V-DR34-2 is a supplementary verification and does not replace or rewrite it.
    - **Not covered by this decision:**
      - acceptance of Stage 7.4b as a whole;
      - production, hosted migrations or deployment;
      - enabling any switch (`plan_changes`, `credit_rollover` and `signup_credits` stay **off**);
      - any change to O-1, pricing, credit policy or billing behaviour.
    - F-14 remains unresolved. U-3, U-4, U-6 and F-13 keep their existing decision status.
    - Status: D-R3-4 PERFORMANCE GATE ACCEPTED — V-DR34-2 22/22 PASS — STEP 9 HISTORICAL RESULT REMAINS 21/22 FAILED — O-1 PRESERVED — F-14 UNRESOLVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

Recorded without a decision: FR-06 (the P-D3 server-time difference is about +0.55 ms, not +0.42 ms; diagnostic only), FR-09 (hypothesis only; no new threshold), FR-04 and FR-08 (measurement design; addressed by the V-DR34-2 protocol). U-3, U-4, U-6, F-13 and F-14 stay open; switches stay **off**. Status: FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TARGETED TESTING AUTHORISED — O-1 CI COVERAGE AUTHORISED — V-DR34-2 AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

**DV-1 owner decision (2026-12-18).** The independent review of revision 2 (`929d509`, R2-03) asked the owner to accept or remove DV-1, a documented deviation in which the SQL currency rule was stricter than the TypeScript oracle for non-ASCII currency strings.

| Decision | Owner decision (2026-12-18) | Status |
|---|---|---|
| **DV-1** | **Rejected as an exception.** Exact equivalence with the oracle is required, including the currency rule. The application normalises the extracted invoice currency with JavaScript `(inv.currency ?? '').toUpperCase()`, the oracle's own expression, before passing it to SQL. SQL compares it with the stored currency exactly, with no `upper()`, collation or locale conversion. SQL is the sole run-time classifier; the normalisation is input extraction, not classification, and the client makes no classification decision. The TypeScript `classifyInvoice` stays unchanged as the independent oracle. Ten named currency test cases are required (specification revision 3, §13 O-T4 case 6) | **Decided**: DV-1 removed; refines O1-D2 |

Applied in specification revision 3 (`docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md` §4.1, §5.1, §5.2), which also addresses R2-01 to R2-10. Revision 3 needs a focused independent review. Implementation is not authorised.

**Separate unresolved technical issues (pre-existing; found by the O-1 review; not part of O-1; not implemented or changed by it):**

| ID | Issue | Status |
|---|---|---|
| **F-13** | **Failed-then-paid payment row completeness and reconciliation.** `record_payment_failed` stores no period. When `record_invoice_paid` later finds that failed row, it updates only status, `paid_at` and amount, so the period stays null and the product stays the one recorded at failure. `known_stripe_payments` counts `failed` rows as known, so reconciliation never re-applies a paid invoice whose row is still `failed` (for example, if both `invoice.paid` and `invoice.payment_succeeded` are lost). Review §4.2 F-13 | **Open** (Low, pre-existing). Owner decision needed on whether and how to correct it. O-1 tests pin today's behaviour |
| **F-14** | **Non-standard invoice later processed as regular.** An invoice recorded non-standard (`change_pending`) and re-delivered after the 7.4a hold clears is classified regular. `record_invoice_paid` then extends `paid_through` and grants the allowance while the row stays `billing_class = 'non_standard'`. The 7.4a §E table does not cover this case. Review §4.2 F-14 | **Open** (Low, pre-existing). Owner question: whether this is intended. O-1 tests pin today's behaviour. FR-Q4 (2026-12-18): decision deferred (4-C); seven targeted local tests authorised; no correction authorised. **Tests run (2026-12-18, `5676288`; `docs/reviews/milestone-7-stage-4b-f14-targeted-test-report.md`):** F-14 confirmed, and it runs in CI (`f14-targeted.test.ts`). FR-10 was reproduced locally only under a constructed fake-Stripe ordering; its real-world reachability is not established. A refund or a lost dispute of either kind of row leaves the granted credits usable and `paid_through` unchanged; for a regular row they are voided or held. Corrective approaches C-a to C-d are listed for a later owner decision; none is recommended or implemented. **Decision pack (2026-12-19, `a4133c2`):** `docs/reviews/milestone-7-stage-4b-f14-billing-integrity-decision-pack.md` (engineering recommendation C-a; owner decisions F14-Q1 to F14-Q10). **F14-Q3 approved 2026-12-19** (remedy direction only; see the F14 section below); F14-Q1, Q2 and Q4–Q10 open |

**Still open:**
- U-3, U-4 and U-6;

**Performance acceptance is unchanged.**
- D-R3-4: added p95 ≤ 5 ms **and** relative p95 slowdown ≤ 25 %, in every round and pooled.
- No failed round is discarded, and the limits are not altered.

**Not authorised:**
- implementation, application code, SQL, migrations (3860 included), rollback edits and tests;
- any benchmark, any detached checkout, database changes or resets;
- Stripe, hosted or deployment operations, paid services, e-mail and AI processing.

The switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off**. Stage 7.4b remains **NOT ACCEPTED**; production is not authorised.

---

**F-14 owner decisions (2026-12-19).** Decision pack: `docs/reviews/milestone-7-stage-4b-f14-billing-integrity-decision-pack.md` §15.

| Decision | Owner decision (2026-12-19) | Status |
|---|---|---|
| **F14-Q3** | **Approved direction:** extend the controlled OD-2b allowance-restoration architecture to admit verified historical F-14 cases, including pure 7.4a `change_pending` rows that are currently excluded by the existing recovery procedure. **Required safeguards:** (1) original payment evidence and eligibility must be verified; (2) restoration must require a proposal and separate approval by two authorised people; (3) restoration must be idempotent and concurrency-safe; (4) historical payment classifications and records must never be silently rewritten; (5) no automatic credit restoration; (6) existing expiry, consumption, refund, dispute, ledger and audit controls must remain effective; (7) a restored allowance must be linked to the original eligible payment and entitlement period; (8) a case must not be eligible merely because it is labelled `non_standard`: eligibility must establish that it represents a legitimate subscription allowance missed because of the F-14 processing defect; (9) accountant confirmation of the applicable accounting treatment is required before production use; (10) customer-facing language remains subject to the existing legal review requirements | **Approved: remedy direction and preparation of its technical specification only.** NOT approved: R-D4b implementation authorisation, migration 3900, live restoration, production operation or any hosted change |
| F14-Q1, F14-Q2, F14-Q4 to F14-Q10 | — | **Open** (unchanged) |

**Specification prepared (2026-12-19):** `docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md`. It is an extension of OD-2b Rev. 3.3, which is not changed. A fresh-context review returned APPROVE WITH CONDITIONS (V-01 High, V-02 to V-07 Medium); the findings were corrected or recorded for decision, and the corrections were not re-reviewed.

**Rev. 2 (2026-12-19, documentation only):** a second fresh-context review of Rev. 1 (`dc97523`) returned APPROVE WITH CONDITIONS, with no Critical or High finding. Its conditions for X-D0 were W-01 (the proposer could choose the weaker OD-2b basis), W-02 (evidence-hash contradictions) and W-03 (no production remedy for the excluded classes). Rev. 2 corrects W-01 to W-11 (specification §18):
- the basis is derived in the database;
- the hashed evidence is separated from mutable state revalidated under locks;
- the customer-remedy gap is explicit (§15.1);
- the stale-expiry check is added;
- the processing interval is event-anchored and enforced;
- invoice classification is re-run from the evidence lines;
- audit provenance checks are added;
- the E11-F chain is made precise.

The Rev. 2 corrections are **not approved**. Two new open decisions arose: X-D11 (deterministic basis) and X-D12 (empty E11-F chain).

**Rev. 3 (2026-12-19, documentation only):** a third fresh-context review of Rev. 2 (`e696d6b`) returned APPROVE WITH CONDITIONS, "not suitable for X-D0 as it stands". Rev. 3 corrects H-1, H-2, M-1 to M-4 and L-1 to L-8 (specification §19):
- **H-1:** the processing-interval bound `H − L <= Δ` is removed, because it refused rows written after the 24-hour plan-change deferral. One small margin δ_C, stored per proposal, delimits the trigger set only.
- **H-2:** X-D11 is a **replacement** of the OD-2b rule set for `change_pending` and `price_not_stored_product`, not a narrowing. It is wider in E11-F and narrower elsewhere, so some cases OD-2b would have admitted are refused (specification §15.1 part B). **X-D0 and X-D11 are linked and decided together**; approving X-D0 while rejecting X-D11 is not an available outcome.
- **M-1:** the claim that reconciliation-written rows have no matching Stripe event is withdrawn. The real gap is that an event row is not tied to the delivery that wrote the payment record (X-D3).
- **M-2:** the trigger set reaches `H + δ_C`. The `subscription_ended` exclusion (X-D2) now covers the whole subscription, so no timing residual can bypass it.
- **M-3:** the database validates the canonical evidence and computes both hashes itself, at proposal and approval. The tax mode comes from `payments.tax_mode`.
- **M-4:** the immutability of `payments` and `stripe_events` rows is stated as an application convention, not enforced against `service_role`. TK-2 timing uses `subscription_terms.created_at`. Controls C-1 to C-7 are listed (new decision X-D13).
- **L-1 to L-8:** check order, refund amount in the E11-F chain, table constraints and permissions, OD-2 criterion, clock sources, period arithmetic marked as an unverified assumption with mandatory later tests, set-once applied columns, wording.

The Rev. 3 corrections were **not re-reviewed** and are **not approved**. No owner decision was changed.

**Rev. 4 (2026-12-19, documentation only):** a focused fresh-context review of Rev. 3 (`0292470`) returned APPROVE WITH CONDITIONS, with no Critical or High finding. Its findings are written RF-01 to RF-17 in the specification, so that they are not confused with the project's issues F-13 and F-14. Rev. 4 corrects the four conditions for X-D0 (specification §20):
- **RF-01:** a decision-scope table (specification §15). If the owner approves X-D0 together with X-D11, that approval would also record X-D2, X-D4, X-D10 and X-D12 as recommended, because their rules are part of the X-D11 rule set. X-D1, X-D3, X-D5, X-D6, X-D7, X-D8, X-D9 and X-D13 would stay open, each with a stated design default. **None of them is decided now.**
- **RF-02:** §15.1 restructured. For every case, it states whether the F-14 rules and OD-2b Rev. 3.3 would admit it. Part B adds three cases OD-2b would admit: a TK-2 acceptance that started at or before the hold time, the [UA] period-arithmetic mismatch, and the annual line-length refusal.
- **RF-03:** the SQL mapping from the stored Stripe evidence to the classifier's input is specified. `lines_complete` must be true before classification (a null value would otherwise fall through rule 5). The invoice path's S3–S7 checks apply to the mapped input. The claim that the evidence uses "the same extraction as O-1" is withdrawn.
- **RF-04:** the X-D11 entry below now states the full replacement rule.

Also added:
- the RF-05 sentence: a holder of the `service_role` key can create a fully consistent fake case; N10 and key custody are the protections;
- the RF-13 listing: every F-14 case paid while Stripe Tax is on is unrestorable, because no tax-on rule is defined. This is a production blocker and open policy issue. Stripe Tax is off today.

RF-05 (control C-8), RF-06 to RF-12 (before R-D4b) and RF-14 to RF-17 (informational) are not addressed. The Rev. 4 corrections were **not re-reviewed** and are **not approved**. No owner decision was changed.

**Rev. 5 (2026-12-19, documentation only):** a focused fresh-context review of Rev. 4 (`63ca9d3`) returned APPROVE WITH CONDITIONS, with no Critical or High finding. Its findings are numbered N-01 to N-12; review finding N-10 is not the project's N10. Rev. 5 corrects the conditions for X-D0 and the two recommended items (specification §21):
- **N-01:** new database rule **E5-B**, at proposal and approval, for both bases. The Stripe evidence must match the payment's stored values:
  - invoice id (`payments.stripe_invoice_id`, unique);
  - subscription (`subscriptions.stripe_subscription_id` via `payments.subscription_id`);
  - customer (`organisations.stripe_customer_id`);
  - status `paid`;
  - total, subtotal and tax;
  - currency (exact);
  - `livemode`: false; for `f14` rows also equal to the P-5 event rows, because no per-payment `livemode` column exists.

  Missing, null or inconsistent values fail closed (`EVIDENCE_MISMATCH`), so a different invoice of the same subscription and period is refused. The application pre-check is supplementary. The Stripe source-field mapping stays open (N-02).
- **N-07:** X-D3 is split. Part (a), no processing-interval bound, is in the X-D11 rule set, so a joint approval of X-D0 and X-D11 would record it. Parts (b) to (d) stay open. The joint approval would therefore record X-D2, X-D3 (a), X-D4, X-D10 and X-D12. E15 applies to `f14` rows only and is not covered by X-D4.
- **N-09:** validation V, `lines_complete = true` and E5-B apply to `od2b` rows too; mapping M, S3–S7 and E5-C apply only to `f14` rows. Some `od2b` cases that OD-2b would have admitted are therefore refused, deliberately and fail-closed: for example a null subtotal, line amount, invoice period or total, or incomplete lines (not tax: a null tax array or amount is derived as 0, so the derived tax is never null; Rev. 6, G-03, H2-03). These are specification §15.1 A22 and A23.
- **N-06 and N-08:** "every case once Stripe Tax is on" now reads "every case **paid with** Stripe Tax on". Stripe Tax is still off, and the tax-on policy is undecided. The §15.1 rows A12 and A16 state the narrow conditions under which OD-2b would admit them.

**F-14 decision pack §18.** When Rev. 5 was written, pack §18 said the specification had "owner decisions X-D0 to X-D10", and Rev. 5 could not edit the pack. **That has since been corrected:** a separate, authorised edit (commit `75fccec`) updated pack §18 to X-D0 to X-D13 and the Rev. 5 joint-approval scope (corrected here in Rev. 6, sixth-review finding D-5).

N-02 to N-05 (before R-D4b) and N-10 to N-12 (informational) are not addressed. The Rev. 5 corrections were **not re-reviewed** before the sixth review below, and are **not approved**. No owner decision was changed; X-D0 to X-D13 remain open.

**Rev. 6 (2026-12-19, documentation only; not committed):** an independent fresh-context review of Rev. 5 (at `75fccec`) returned APPROVE WITH CONDITIONS for the design only, with no Critical or High finding. Its findings are numbered D-1 to D-17; they are **not** the project's decisions D1 to D78. Rev. 6 makes its **Condition 1** corrections (specification §22):
- **D-5:** stale statements that pack §18 was not edited are corrected, and Rev. 5's commit (`be5cdda`) is recorded;
- **D-6:** the canonical evidence keys are separated from the Stripe fields of the pinned API version `2026-11-18.endive`. For example, `amount_total` is `Invoice.total`, the subscription id is at `parent.subscription_details.subscription`, and the tax amount is derived from `total_taxes`. The invoice path reads no invoice field for the customer or `livemode`. **N-02 stays open**. (After the seventh review: the line key `type`, which had no source, is removed from the evidence shape (G-02); the derived tax amount is never null (G-03); the existing `greatest(…, 0)` clamp of the non-standard write is recorded (G-04));
- **D-7:** a canonical form before hashing is specified, so that equal numbers such as `100` and `100.0` cannot give a false `EVIDENCE_CHANGED`, and (after G-05) covering numbers from audit metadata, booleans, enumerations, arrays and row order. It is proposed, not implemented;
- **D-8:** "the database repeats every check" is withdrawn. For `od2b` rows, the one-line, price, proration and line-period checks run **only in the application**, and a table lists every check by layer;
- **D-1:** `platform_admins` is added to the trust analysis. It is writable by `service_role` and not audited, and every administrator check takes a caller-supplied id. Two-person approval therefore does not establish two distinct people until **N10**, which is now a stated **prerequisite for relying on X-D5 as an effective control and for production** (X-D5 can be decided before N10 only as a procedural control; G-08). N10 is not implemented;
- **D-2:** the single-administrator path `admin_adjust_credits` is added. It has no payment link, so the same payment could be remedied again after a restoration. A reconciliation report is required, and whether such adjustments are blocked or flagged is an open owner point;
- **D-3:** new §15.1 row **A24** for renewals billed at a requested plan's price whose plan-change request stalled. Corrected under G-01: such a row is usually written `change_pending` (classifier rule 4 precedes rule 6, and the invoice is held when Stripe reports the new price) and refused by TK-1c or E6, E5 or E5-C. When the delivery's observation saw no difference (`synced`), for example because Stripe did not yet or no longer report the new price, or a difference appeared only after that observation, it is `price_not_stored_product`, refused by TK-2b (corrected under H2-01). A proration line (rule 3), or several, missing or incomplete lines without a hold (rule 5), make it case A19; a held invoice with several lines is `change_pending`, the usual A24 route (corrected under H3-01). OD-2b's §6.2 line-price check (application only) refuses both. Excluded; any remedy needs a separate owner policy.

Open owner points are recorded without new identifiers: manual adjustments after a restoration (related to X-D13 but outside its scope C-1 to C-7, which is unchanged; G-10), distinct natural persons (related to N10 and X-D5), stalled plan-change rows, and (G-08) whether N10 must precede R-D4b. Conditions 2 to 5 of the sixth review remain **open**: expected coverage (unknown; the F14-Q4 probe is not approved), D-4 (C-a order) and D-9 to D-13 before R-D4b, the production items, and a focused re-review of Rev. 6. The Rev. 6 corrections are **not committed and not approved**.

**Seventh review of the uncommitted Rev. 6 (2026-12-19):** an independent fresh-context review returned APPROVE WITH CONDITIONS, no Critical or High finding, and found Condition 1 **only partly met** (findings G-01 to G-10; specification §23). Rev. 6 now also corrects G-01 (A24 trigger sequence), G-02 (`lines[i].type` removed), G-03 (`amount_tax` null rule), G-04 (existing clamp recorded), G-05 (canonical-form gaps), G-06 (stale statuses), G-07 (administrative-adjustment report in §6 step 8), G-08 (N10, X-D5 and R-D4b timing: N10 is required before production and to rely on X-D5; it is not required before R-D4b by the existing framework, and whether it should be is an open owner point) and G-09 (§13 two-person wording), and clarifies G-10. These corrections are **not committed**; they were reviewed by the eighth review below. No owner decision was changed; X-D0 to X-D13 remain open.

**Eighth review of the G-corrections (2026-12-19):** APPROVE WITH CONDITIONS, no Critical, High or Medium finding (findings H2-01 to H2-08; specification §23). Rev. 6 now also corrects H2-01 (A24 routes: the reason depends on the delivery's own observation; step 5 does not affect A24 rows; the no-difference and late-difference sub-cases, A19 for proration and for several lines without a hold (qualifier added in §1 and D-3 under H3-01), and the application-level deferral described), H2-02 (N10 is an unconditional production blocker; the wording that allowed a written waiver is removed, and X-D13 written acceptance is limited to C-1 to C-4 and C-6 key custody) and H2-03 (null-tax examples removed). H2-04 to H2-08 are informational and not addressed. These corrections are **not committed**; they were reviewed by the ninth review below.

**Ninth review of the H2 corrections (2026-12-19):** APPROVE WITH CONDITIONS, no Critical, High or Medium finding (specification §23). H2-02 and H2-03 fully resolved; H2-01 partly resolved. Rev. 6 now also corrects H3-01 ("without a hold" added to the A24 summaries in specification §1 and D-3 above) and H3-02 (stale review-status statements in the specification header, §22 and §23). Informational I-01 to I-03 are not addressed. These corrections are **not committed**; they were checked by the tenth verification below.

**Tenth verification of the H3 corrections (2026-12-19):** independent, fresh-context and read-only; APPROVE WITH CONDITIONS, no Critical, High or Medium finding (specification §23). H3-01 fully resolved; H3-02 partly resolved because of H4-01 (Low: the X-D0 row's "When" column still said the G-corrections had not been re-reviewed), which was corrected in that one sentence. H4-02 to H4-04 informational, not addressed.

**Eleventh verification of H4-01 and Rev. 6 as a whole (2026-12-19):** independent, fresh-context and read-only; APPROVE WITH CONDITIONS, **no blocking finding** (specification §23). H4-01 resolved and independently verified; H3-01 and H3-02 resolved; document consistent, governance preserved, repository intact. Informational H5-01 to H5-04: H5-01 (these two verifications not recorded) is recorded here and in specification §23; H5-02 and H5-03 are not changed, because their qualification already stands in the same section; H5-04 (no Rev. 6 entry in CLAUDE.md) is deferred to commit time. The tenth verification relied on the eighth- and ninth-review results as supplied; the eleventh relied on the eighth- and ninth-review results and the tenth-verification results as supplied. None of these reports is stored in the repository or was re-examined, and what is recorded about the tenth verification comes from the account of it supplied to the eleventh verification and to the preparer. The eleventh verification stated that hosted Supabase, switch and Stripe state was not checked (the switches only as seeded in the repository migrations), and that whether I-01 to I-03 are unchanged since the ninth review cannot be established. The H5-01 record is **not committed and not independently verified**. Condition 1 is **not** confirmed complete; Conditions 2 to 5 stay open.

New owner decisions arising, all **open**:
- **X-D0:** approval of the extension design only, **decided together with X-D11** (Rev. 3);
- **X-D1:** E11-F, and whether it also applies to `od2b` cases;
- **X-D2:** `subscription_ended` resolutions (Rev. 3: excluded on the whole subscription);
- **X-D3:** trigger-set evidence: (a) no processing-interval bound, (b) the margin δ_C, and (c), (d) the recorded residuals (Rev. 3). Part (a) is in the X-D11 rule set and would be recorded by a joint approval of X-D0 and X-D11; (b) to (d) would stay open (Rev. 5, N-07);
- **X-D4:** proposal expiry;
- **X-D5:** resolver segregation (N10 is a prerequisite for relying on it and for production; before N10 it can be decided only as a procedural control, Rev. 6, G-08);
- **X-D6:** H2 rows;
- **X-D7:** historical cases older than R-D2;
- **X-D8:** migration placement;
- **X-D9:** O-2 under E11-F;
- **X-D10:** anchor-drift cases;
- **X-D11:** deterministic basis derivation (Rev. 2; reframed in Rev. 3; completed in Rev. 4, RF-04), **decided together with X-D0**. It:
  - **replaces** the OD-2b rule set for `change_pending` and `price_not_stored_product`: wider in E11-F, narrower in trigger, provenance, boundaries, terms continuity, `subscription_ended`, classification, evidence binding (E5-B, Rev. 5), remedy detection and expiry;
  - adds an **OD-2 gate** for `amount_mismatch` and `currency_mismatch`: they are evaluated under OD-2b's rules only when the latest plan-change request at the period start is `applied` or `stalled`, and are refused otherwise;
  - applies **procedural changes to `od2b` rows too**: the fixed check order, `app.now()` for every comparison with the current time, evidence hashes computed by the database with approval receiving the re-collected Stripe evidence, and the new columns and constraints (including the required plan-change request);
  - applies the **evidence checks to `od2b` rows too** (Rev. 5): validation V, `lines_complete = true`, and the payment binding E5-B. Some `od2b` cases with missing or inconsistent evidence are therefore refused (specification §15.1 A22, A23);
  - does **not** apply to `od2b` rows (Rev. 5, N-07):
    - E11-F, unless X-D1 extends it;
    - proposal expiry (E14), unless X-D4 extends it;
    - the stale-expiry check (E15), which no decision proposes extending;
    - mapping M, S3–S7 and the classification E5-C;
  - refuses some cases OD-2b would have admitted (specification §15.1 part B);
- **X-D12:** the empty E11-F chain (Rev. 2);
- **X-D13:** integrity controls C-1 to C-7 on `payments`, `stripe_events`, `audit_logs` and `plan_change_requests`, before implementation and before production (Rev. 3).

**Customer-remedy gap (specification §15.1):** the design gives **no production remedy** for anchor-drift, `subscription_ended`, older-than-120-day, E-2 (refunded, partly refunded or disputed before approval), broken- or empty-chain, unverifiable-provenance or empty-trigger-set, and terms-change-inside-the-window cases, nor for the cases previously admissible under OD-2b that X-D11 excludes (part B, including `od2b` cases whose evidence fails validation or the payment binding, Rev. 5), nor for any case paid while Stripe Tax is on (part C, Rev. 4), nor for renewals billed at a requested plan's price whose plan-change request stalled, whether written `change_pending` or `price_not_stored_product` (A24, Rev. 6, G-01). OD-2b option A stays development and test only. This gap is to be acknowledged before X-D0.

Accountant questions AX-1 to AX-7 are added alongside A1–A8. Production use stays blocked until the accountant's position is documented, the owner has approved any resulting policy, and N10 is closed.

**Not authorised:** R-D4b, migration 3900, implementation, SQL, migrations, rollback edits, tests, database changes, Stripe calls (including test mode), hosted operations, deployment, switches, customer e-mail, actual restoration and production. Switches stay **off**. Stage 7.4b remains **NOT ACCEPTED**; production is not authorised.

### Batch 2 customer product shell (2026-12-20)

- **Visual direction: Editorial Luxury — approved by the owner (2026-12-20).** No register ID has been assigned. The six reference images (`docs/design/references/01–06`) are the visual source of truth for the web UI; implementation and guardrails are in `docs/design/visual-identity.md`. Palette: warm ivory #F6F1EF, aubergine/plum #593A59, lavender #CDB8D6, muted sage #A9B39A. Playfair Display for headings, Inter for body text. It supersedes CLAUDE.md §13 for the web UI only; the PDF and e-mail templates are unchanged.
- **Owner decisions (Batch 2 integration preparation, items D1–D5 of that brief).** These labels are not register IDs; they share numbers with existing entries D1–D5. *Update 2026-12-21 (Batch 2C-0):* the owner assigned register IDs and decided them: brief item D1 → **D79**, D2 → **D80**, D3 → **D81**, D4 → **D82**, D5 → **D83** (see "Batch 2C-0 owner decisions" below). Decided does not mean implemented: none is implemented. The original items, as recorded on 2026-12-20:
  - authenticated invitation wrappers (creation, revocation and acceptance without the service role; needs a migration, not 3900);
  - display of member e-mail addresses to administrators (recommended: not shown);
  - the public pricing page before live prices are re-approved (recommended: preview only, not indexed, prominent test-price notice);
  - owner-supplied contact and company details;
  - free-plan wording while `signup_credits`, D37 and live payments are off.
- **Batch 2 ACCEPTED by the owner (2026-12-20); B2-L1 CLOSED.** Accepted baseline `0cbccae280b90b6df2e19ec6abfe1b53241f7be7`; CI run 50695307871 passed in full (unit 569/569, database 774/774 including the 18 B2-L1 member and profile tests, E2E 51/51, o1-migration 35/35). The failed run 50693585435 (one E2E expectation of the default not-found text, corrected test-only in `0cbccae`) stays on record. The open decisions above are not changed by this acceptance.

### Batch 2C-0 owner decisions (2026-12-21)

Source: the Batch 2C production-readiness assessment (`docs/reviews/batch-2c-production-readiness-blueprint.md`) and the owner's Batch 2C-0 authorisation (documentation only). The IDs D79–D88 were checked as unused before registration. **Every decision below records a target or a requirement. None is implemented, and none authorises implementation, migrations, infrastructure, GitHub settings changes, deployment, live payments, PDF generation, AI processing or switch changes.** Each needs its own stage authorisation (blueprint §7).

| # | Decision | Status | Requirements and limits |
|---|---|---|---|
| D79 | Invitation wrappers (Batch 2 brief item D1) | **Approved** (design) | Authenticated invitation wrappers for creation, revocation and acceptance, with the actor taken from the session (no caller-supplied actor, no service-role path). Link-copy first; invitation e-mail deferred until a provider is approved (D31). **Only organisation owners may invite administrators.** Needs a new migration, which must not use 3900 (reserved for OD-2b); the number is chosen in the implementing stage. Closes N8 only when implemented and tested |
| D80 | Member e-mail visibility (Batch 2 brief item D2) | **Approved** (Options B and C) | B: administrators see member e-mail addresses only through an audited function that checks their role in that organisation and returns members of that organisation only; no cross-organisation access. C: a member name is required. Needs a migration and cross-organisation refusal tests |
| D81 | Public pricing and indexing (Batch 2 brief item D3) | **Approved** | Site-wide `noindex` while the product is in preview or test-price status; keep the prominent test-price notice; no pricing JSON-LD until live commercial pricing is approved (D64-A re-approval); test prices must not be exposed through search-engine indexing |
| D82 | Company, contact and legal identity (Batch 2 brief item D4) | **Open: owner-supplied inputs outstanding** | Every item in blueprint §3E is outstanding (legal entity, registration details, registered office, consumer contact details, VAT status, ICO registration, privacy notice, terms, cookie policy, refund and cancellation terms, regulatory disclaimer wording). Nothing is to be invented; legal texts need legal review (D30) |
| D83 | Free-account wording (Batch 2 brief item D5) | **Approved** (wording) | Keep "Free account"; state explicitly that no credits are included; remove the statement promising three signup credits (`app/(dashboard)/dashboard/credits/page.tsx`). `signup_credits` stays **off**; no automatic signup credits; no new free entitlement |
| D84 | O-T6 static pin: structural-pin amendment for `lib/email/templates.ts` | **Approved** (scope) | Only `lib/email/templates.ts` may move from byte identity to a structural pin (same exported names and signatures, same template keys); `lib/payments/emails.ts`, `lib/email/transport.ts`, `lib/payments/pricing.ts` and every other pinned module stay byte-identical. Purpose: the subscription-credit wording (included credits per tier instead of a fixed "5") and the stale "Credits and Subscription page" label. The change must be accepted only after the full manual O-1 differential (`o1-differential.yml`) passes with no differences, plus full CI. No template code is changed in 2C-0 |
| D85 | Repository visibility and published reference images | **Approved: make the repository private** (urgent; separately authorised action) | The six owner-supplied reference images (`docs/design/references/*.png`, unknown publication rights) and security-sensitive documentation are public. Do not publish or redistribute the images; do not delete them or rewrite Git history (a history rewrite needs a separate assessment and explicit approval). Verified 2026-12-21 (read-only): the repository belongs to a personal account and the session token has admin permission, so the change is possible; **on GitHub Free, branch protection is not available for private repositories** (2026-12-15 check, HTTP 403), so D85 together with D86 needs GitHub Pro or equivalent (owner decision, paid). The visibility change itself was not made |
| D86 | Default branch and baseline | **Approved** (target state) | A protected `main` branch based on the accepted Batch 2B commit `fe5145123b2715eb91491df187ce3c3b721a0278`, made the default branch; later milestone branches merge through pull requests with required CI. No branch is created, renamed, updated or protected in 2C-0 |
| D87 | Upload kill switch and unscannable files | **Approved** (design) | A dedicated upload feature switch, seeded **off**; unscannable files are rejected with a clear user-facing message; an unscanned file is never promoted into customer-accessible storage. **Built** in migration 3985 and the application (owner: "Yes go ahead", 2 Jan 2027); on for London staging only. Production stays off until D4 |
| D88 | Launch scope | **Approved** | No paid production launch before D37 is resolved and the PIF templates and regulatory profiles have had professional review (D13). Authorises no activation of PDF generation, AI or live payments |

**Status update for D85 and D86 (2026-12-22).** The table above records the decisions as made on 2026-12-21.
- **D85: carried out.** The repository is private. It was public at 12:45 UTC and private at 20:39 UTC on 2026-12-21 (GitHub API readings); the exact time of the change is NOT VERIFIED. Copies made while it was public are outside our control and cannot be excluded. The reference images stay in the history and must not be published.
- **D86: target state not implemented.** Only the first step is done: `main` was created on 2026-12-21 at `fe51451` and is the integration branch. It is not the default branch and has no protection or rulesets. The owner approved GitHub Pro in principle, subject to confirming the current price. Whether it has been bought is NOT VERIFIED. GitHub Pro would make branch protection and rulesets available; it does not include secret scanning or push protection (`docs/security/repository-protection.md`). The protection and the default-branch change each need separate authorisation.

**Migrations 3880 and 3890 (owner confirmation, 2026-12-21).** Both are accepted as part of the accepted Batch 2 baseline (`0cbccae`) and are contained unchanged in the accepted Batch 2B baseline (`fe51451`). This acceptance concerns the implementation baseline and its local and CI verification. It does **not** establish that either migration has been applied, verified or tested on a hosted Supabase database; AV-4 and every hosted check stay outstanding. N10 stays open. Earlier statements that 3880 or 3890 are "not accepted" are superseded; dated history entries keep their original wording.

**Administrator-granted credits (owner-confirmed requirement, 2026-12-21; no register ID assigned).** Part of the Platform Admin Console scope (blueprint §3A.1):
- authorised platform administrators can grant credits to an individual organisation and run promotional credit campaigns for several organisations;
- expiry is optional per grant or campaign;
- before a campaign runs, the administrator sees the selected organisations, credits per organisation, total credits, category and reason, expiry policy and any excluded or ineligible organisations, and must confirm explicitly; a change to any material detail needs a new preview and confirmation;
- every grant goes through the existing credit ledger and accounting architecture; balances are never edited directly; each grant records administrator, organisation, amount, timestamp, category, reason and expiry, and campaign grants also record the campaign id and the result per organisation; corrections are compensating ledger entries, never deletion or silent change;
- platform-administrator-only, authorised server-side, organisation-isolated, audited, idempotent with duplicate-execution protection; no customer-reachable credit-minting path;
- table and function names are to be decided after inspection in the implementing stage.

**Still open (no ID assigned):** the spending priority between promotional, subscription and purchased credits. It is not decided. `signup_credits` stays **off**; only final PDF generation for a new major version consumes a credit once generation is authorised.

Unchanged by these decisions: D4, D12, D13, D16, D18, D19, D30, D31, D36, D37, D42, D45, D46, D47, D64-A re-approval, T1–T10, A1–A8, OD-2b and R-D4b (migration 3900 reserved, not authorised), X-D0–X-D13, F-13, F-14, R5, U-3, U-4, U-6. Stage 7.4b remains **NOT ACCEPTED**. Switches stay **off**. PIF Studio is **not production-ready**.

### Integration into `main` (2026-12-21 to 2026-12-22)

The owner approved integration by pull request with merge commits only: no squash and no rebase, so every accepted commit keeps its SHA. This decision was labelled "G-2" in the Batch 2C briefs. It is not gate G-2 of the Stage 7.4b specification, which concerns Stripe schedules. No register ID is assigned.

| PR | Scope | Source commit | Merge commit on `main` | Merged (UTC) | CI on the pull request | CI on `main` |
|---|---|---|---|---|---|---|
| 8 | Deterministic settlement in the lock-order race test (1 test file) | `40801490a1f0ae46b38ee5cb93d6de42841f0a90` | `99722210ba466102d281ebb882898180b38c9fd9` | 2026-12-22 02:31 | 50951161894 | 50954731212 |
| 9 | Batch 2C-0d: Next.js 16.5.3 (`package.json`, `package-lock.json`) | `6282ba95482771b496755474a9f6870606cc566e` | `439c2b9545f6842b587dde900955926f59d2aa33` | 2026-12-22 03:17 | 50958848600 | 50961678321 |
| 10 | Batch 2C-0: decisions and documentation (12 Markdown files) | `9896c626f1cd23bcf67fef596438ca02e57dec1c` | `bb4d5539b02c9ac952b642cd462d8ce8d675d4c5` | 2026-12-22 11:17 | 51033398827 | 51043762886 |
| 11 | Batch 2 acceptance record (CLAUDE.md and this register) | `a46c4abda7dcc539d789805f1a33206e6731f73b`, which contains the original record `89bef5bd8cde92d1ff00be78d111d8a34b01cf47` | `e5459c0962188599e882f8cde15b1247ec9878ef` | 2026-12-22 12:21 | 51051773736 | 51056195688 |

- All eight runs passed on the first attempt: unit 598, database 774, E2E 51, o1-migration 35.
- **Failed run kept on record:** the first CI run on `main` (50923082256, commit `fe51451`) failed on both attempts in the lock-order race test. The investigation attributes this to a timing assumption in the test (reproduced locally; the CI jobs themselves could not be inspected). Pull request 8 corrected the test only.
- **Batch 2B** (`fe51451`, accepted 2026-12-21, CI run 50797731908) is the commit at which `main` was created. **Batch 2** (`0cbccae`) is its parent.
- **Batch 2C-0:** accepted by the owner on 2026-12-21 as a documentation and governance milestone only. Its roadmap CI criterion was met on 2026-12-22 (run 51033398827).
- **Batch 2C-0d:** accepted by the owner on 2026-12-21 (commit CI run 50916822748). Pull request 8 was authorised for merging; no separate acceptance is recorded.
- **Pull request 7** (Dependabot) is open and unmerged; closing it needs separate authorisation.

**Next.js advisories after 16.5.3 (status 2026-12-22).** The vendor's release page for v16.5.2 lists the eight advisories below as fixed in that version (identifiers read there on 2026-12-22). That is a vendor statement, not our verification.

| Advisory | Status |
|---|---|
| GHSA-4f2j-f7g9-g3gf, GHSA-rq6j-fh97-5944, GHSA-88fg-wmqf-r2vf, GHSA-8887-pcm3-cj28, GHSA-v7pf-f7p7-pj9g, GHSA-v3w4-h9c5-whmh | Fixed code present in the installed package (code inspection only) |
| GHSA-7v27-pfr2-q832 | **NOT VERIFIED** |
| GHSA-ccxq-p9j9-rxm5 | **NOT VERIFIED** |

Hosted verification of GHSA-4f2j-f7g9-g3gf, GHSA-ccxq-p9j9-rxm5 and GHSA-v7pf-f7p7-pj9g (condition C-6 of the Batch 2C-0d review) is **outstanding**, because no hosted environment exists. A clean `npm audit` or a green CI run does not change any of these statuses.

**R-1, job-recovery isolation (no register ID; specification approved 23 December 2026; implemented and merged into `main` on 23 December 2026).** Before migration 3920, one expired job that raised an error rolled back the whole recovery pass for every organisation, and in `claim_jobs` the claim too. Now only that job is ended and recorded.
- **Approved by the owner:** the specification and decisions Q1 to Q5, and Option A (recovery first checks that the record named by a job belongs to it). Record: `docs/reviews/r1-job-isolation-owner-decisions.md`. Implementation and results: `docs/reviews/r1-job-isolation-implementation-report.md`.
- **Merged with the owner's authorisation:** pull request 15, merge commit `14535ca0d26ce4527aa7d4010a2f9861137c7db5`, accepted branch head `14dac3c66cd0b28dfc21391acd202c86eaa36f18`; post-merge CI run 51455287799 passed. The merge does not authorise a deployment or a hosted migration; migration 3920 has not been applied to a hosted database.
- **Unchanged:** a genuine `LOT_DRIFT` (`PL001`) still stops the whole pass. D-R3-3 and its incident procedure stand; Q1 only allows the recovery and sweep functions to be changed around it.
- **Deferred (Q5):** `claim_jobs` ends a queued generation job with an unreadable id, but leaves a generation without a held credit open.
- **Recorded separately, not part of R-1:** `requeue_job`, `cancel_job`, `claim_jobs` and a worker's own failure report still find the record from the payload without an ownership check. No code path that writes such a payload is known. Any change needs its own authorisation.

R-1 is not R-01 (backups).

**WP1 — Reliable Autosave (no register ID).** PR #16 merged into main as f823b15. Automated post-merge CI passed. Manual cross-browser, mobile, network-interruption and accessibility acceptance remains outstanding. Merged implementation; not formally accepted for production. Details: `docs/specifications/reliable-autosave-and-generation-retry-specification.md` §3 and §13.

**WP2 — Generation Retry (no register ID).** PR #17 merged into main as dcdb7e1. Post-merge CI passed. Merged implementation accepted. Production generation remains disabled pending WP3 and other release blockers. Record and details: `docs/specifications/reliable-autosave-and-generation-retry-specification.md` §4.7 and §14 to §17.
- **Decided:** a withheld CPSR can be uploaded again (screen change only, the withheld file stays); no retry limit in WP2; an eligible customer may retry after a staff cancellation; the customer texts, with amendments; a temporary block on an incorrect additional charge.
- **Release blocker before D37, incorrect second credit:** `app.classify_generation` can ask for a credit again for product details already paid for (reproduced: after an intervening version, and while another version is still being generated, even for a spelling correction). WP2 blocks this in the application only. The database correction is WP3 (below): revision 6 is implemented and committed locally as `feb89f1aac14d142c95c38795b6803d2a27088c6` (26 December 2026); pushed to `work/wp3-charging-safeguards` later that day (corrected on 29 December 2026); no pull request, not merged, not deployed, no hosted migration applied or verified, not accepted. The WP2 check stays on. **This blocker stays open.**
- **Open before D37:** the retry limit (repeated free attempts are not limited).
- **Open before D37:** when a CPSR that replaced an earlier one is withheld, the database uses the earlier CPSR again and the PIF can stay eligible. The screen now says so; whether generation should wait for the customer's confirmation is not decided.
- **Built on 1 January 2027, not accepted (both points above, G11 and attempts queued at switch-off):** migration 3980 and the application, specification §18. Five attempts for one version in 24 hours is a provisional number for the owner. Applied to London staging on 1 January 2027 (below); the points stay open.
- **Legal review (D30):** the text for a credit that could not be returned when an attempt ended.
- **Independent review, 24 December 2026:** review findings 7 to 12 and 17 are corrected in `40e6d84` (specification §15). The findings on CPSR selection, charging, simultaneous versions, staff requeue, declared corrections, duplicate ingredients, the retry limit and attempts queued at switch-off are recorded there and stay open. Charging, simultaneous versions and declared corrections after a failed paid attempt are part of WP3 (below); the others are **not started and not authorised**.
- **Final review, 24 December 2026:** findings 7 and 12 were only partly corrected. The owner authorised corrections M1 and L1 to L7 locally (specification §16). Limit recorded there: the notice about a withheld supporting document ends only when the same file is available again, or after a deletion request where that is allowed; anything else needs a database change. **Still open, status unchanged:** D30 (legal review of the text for a credit that was not returned), G11, Q5, D13 and D36.
- **Unchanged:** prices (D64), credit rules, the generation switch (D37, off), R-1, `PL001`, job runner, staff requeue and cancellation, Stripe, AI policy, RLS.

**WP3, permanent charging safeguards (no register ID; owner approval of 25 December 2026 for local implementation of migration 3930 only; committed on 26 December 2026 as `feb89f1`, pushed to `work/wp3-charging-safeguards` later that day (corrected on 29 December 2026); not merged, not accepted).** Specification: `docs/specifications/permanent-charging-safeguards-specification.md`. Report: `docs/reviews/wp3-generation-charging-implementation-report.md`.
- **Owner decisions:** C-1, archived PIFs and deleted organisations get no new version or new copy, existing PDFs stay available; C-2, a requeue never takes a new credit; C-3, an attempt with another charging decision is not joined (`GENERATION_IN_PROGRESS`); C-4, narrow recovery for Q5: an open free version attempt is closed once its queue job has ended, it holds no credit and no live job names it.
- **WP2 release blocker "incorrect second credit":** corrected in the database locally. **It stays open** until 3930 has passed its performance gate, an independent review and CI, and is accepted, merged and applied. The application check stays on.
- **Performance (D-R3-4), 25 December 2026: FAIL.** One approved run with the frozen protocol `docs/reviews/wp3-performance-protocol.md`; 43 of 49 rows passed, 6 failed; evidence `docs/reviews/evidence/wp3-perf/`; report §9. A local diagnosis of the causes is completed and is not an acceptance measurement. The limits (5 ms and 25 % at p95) and all 49 rows are unchanged.
- **Specification changes approved by the owner on 25 December 2026:** revision 4 (§19), OPT-3 and OPT-7a; revision 5 (§20), OPT-2 without a shortcut, a limited OPT-1, OPT-4 and the JSON part of OPT-5. **OPT-6 is rejected. OPT-7b is not authorised.** These names belong to the specification and are not register IDs.
- **Specification revision 6, 25 December 2026 (documentation only):** corrects the tests, estimates and descriptions after an independent review of revision 5 (recommendation B; no Critical or High finding; WR-01 to WR-20 in specification §21, not register IDs). The expected savings were too high and are corrected; rows 1, 4 and 6 are uncertain. An independent check of the corrections found nothing Critical, High or Medium; its text findings (specification §21.1) are corrected.
- **Owner decision, 25 December 2026: approved for local implementation only.** Revision 6 is implemented locally in migration 3930 (specification §22; report §10): OPT-1 (O1-a and O1-b; the optional O1-c is left out because it was not faster), OPT-2, OPT-3, OPT-4, OPT-5 (JSON part) and OPT-7a. Committed locally as `feb89f1aac14d142c95c38795b6803d2a27088c6` (26 December 2026); pushed to `work/wp3-charging-safeguards` later that day (corrected on 29 December 2026); no pull request, not merged, not deployed, no hosted migration applied or verified, not accepted. The WP2 check stays on and D37 stays off. **The result of the first measurement stays FAIL.** The format exclusion for the frozen evidence is in place.
- **Replacement performance protocol, official results:** Run 1 **FAIL**, 0 of 49 measured; Run 2 **FAIL**, 48 of 49. The first result stays **FAIL**, 43 of 49.
- **Owner decisions, 27 December 2026:** Options A and B approved together for local implementation (report §11), with the plan exceptions of §11.4 and §11.4b; the 11 questions of protocol §7.5 decided; **official Run 3 frozen** with one local commit: `docs/reviews/wp3-performance-protocol-2.md` is FROZEN FOR OFFICIAL RUN 3, NOT APPROVED TO EXECUTE, NOT RUN, NOT ACCEPTED FOR PRODUCTION. The commit and the protocol checksum are named in the freeze report. The freeze is a reproducibility checkpoint and accepts nothing.
- **Official Run 3: PASS — 49/49 — FRAGILE — ACCEPTED BY OWNER** (owner decision, 29 December 2026; record: report §12). It applies only to commit `a5f2c76b664a2cc0d4b76f240665ea7138ca993e` (migration 3930 with SHA-256 `db5a03eafe1a609f0cbbf5419c21aca49424e27f09f20f64d27b6ae74d02be08`) and protocol SHA-256 `5e9a5e54dd976091830a1f513e3372f1aaef7ecdb5deeab1993415456dcd061a`. One official attempt; all 20 charging correctness checks passed; the same-organisation row passed with +0.919 ms and +3.1 %; the sensitivity analysis kept the affected rows within the limits. The results above stay in the audit history unchanged. **Not accepted or approved by this decision:** migration 3930, hosted deployment, production. The status line of the frozen protocol ("not run") describes the day of the freeze and is not changed.
- **A1 plan risk, owner direction of 29 December 2026: Option A, conditional.** It covers `app.generation_ineligibility` **and** `app.current_cpsr`. The residual performance risk may be accepted subject to: (1) both queries being named; (2) monitoring and alerts implemented and validated on staging before D37; (3) documented criteria for returning to Option B, the correction; (4) the proposed thresholds calibrated on staging; (5) a separate owner decision before hosted deployment or D37. Details and proposed criteria: report §11.4a. **Conditions 2, 4 and 5 are open.** The accepted PASS of Run 3 does not cover this risk. No change to migration 3930 is authorised.
- **Publication:** the raw evidence of Run 1 (12 files with server log and settings) is kept privately and is not published. Whether the Run 3 acceptance also applies to a commit without these files is a **separate owner decision, not taken**.
- **Awaiting the owner:** acceptance of the local implementation (migration 3930); the open conditions of A1; the decision whether the Run 3 acceptance carries over to the published commit; a separate authorisation to push. The other open points are in specification §20.13.
- **Still open, not part of 3930:** refund or dispute while a credit is held; jobs that continue after D37 is switched off; staff requeue safeguards; unlimited free retries (D30); closing a paid attempt whose credit was returned by hand (review finding DB-4).

- **Applied to London staging, 1 January 2027** (owner approval "Yes go ahead", given for the two migrations 3930 and 3980 in the London test database with PDF creation off). Staging only, invented data only.
  - Before: the data checks found nothing (no versions, credits, attempts or jobs). Both were rehearsed locally from the same level as London (47 migrations, equal function fingerprint).
  - After: 49 migrations; the stored text of both equals the repository files; functions, triggers, indexes, constraints, columns, policies and table permissions equal the tested local database. Row counts unchanged. All switches unchanged, D37 off.
  - **This accepts neither migration** and is no approval for production or D37. A1 conditions 2, 4 and 5 stay open; no speed of 3980 is measured. The release blocker above stays open.

**Explicit server reads, migration 3925 (no register ID; owner approval of 31 December 2026 for implementation and local testing, then for the commit, push and draft PR 26; not accepted for hosted application, not applied to any hosted database).** File: `supabase/migrations/20261224003925_service_role_explicit_reads.sql`, between 3920 and 3930. Five tables were created after migration 0500 without a statement for `service_role`, so the server's access depended on automatic grants of the platform. A new Supabase project without these grants would leave the export package unable to read `pif_exports`.
- **Decided (option A):** all direct rights of `service_role` on `ai_suggestions`, `checkout_sessions`, `credit_grants`, `signup_credit_grants` and `pif_exports` are removed, and SELECT is granted on `pif_exports` only. The other four are reached only through SECURITY DEFINER functions.
- **This amends M-1 above from 3925 on:** `service_role` cannot read five public tables: `platform_admin_changes` (since 3880) and the four named above. `pif_exports` has an explicit SELECT and no other right.
- **Still open:** whether to remove REFERENCES, TRIGGER and MAINTAIN from `service_role` on the other 33 tables that have them.
- **Tested locally:** the ordinary local state and a new local project without automatic grants give the same result. There, the 44 accepted migrations alone leave the exports unreadable for the server, and 3925 restores exactly that read. Tests: `docs/architecture/testing.md`.
- **Not decided and not changed:** the recorded results and the acceptance rules of the hosted assessment, any hosted migration, a permanent CI job for the clean install. The frozen WP3 performance protocol lists the 45 migrations without 3925; an official run from a later commit would first need an approved protocol revision. Migration 3930 stays not accepted, and D37, AI and payments stay off.
