# Implementation plan

Status: **approved direction** (ADR 0002, ADR 0003, 2026-12-15). *Update 2026-12-22:* the status
lines in this plan are dated records of when they were written ("not started", "awaiting owner
review") and are not the current status. Milestones 1 to 5 have since been accepted. The current
status is in CLAUDE.md §20 and the register; the production roadmap is in
`docs/reviews/batch-2c-production-readiness-blueprint.md` §7. Each milestone ends with the CLAUDE.md
§18 quality gate and a written risk report. Nothing is deployed to production without explicit
approval.

## Milestone 0 — Architecture (complete)

ADR 0001 (open questions), ADR 0002 and ADR 0003 (approved decisions). Milestone 1 was approved on
2026-12-15.

## Milestone 1 — Foundation (database-heavy, minimal UI)

**Status (2026-12-15):** implemented, all acceptance tests passing locally and in CI; final technical
review in `docs/reviews/milestone-1-technical-review.md` (§6 holds the detailed Milestone 2 plan);
accepted by the owner on 2026-12-15.

1. Scaffold Next.js 16 (App Router, TS strict, Tailwind, shadcn/ui), ESLint, Prettier, Vitest,
   Playwright, `lib/config.ts` (including validation that job timeouts fit route `maxDuration`),
   `.env.example` and a CI workflow (lint, typecheck, tests, build).
2. Local Supabase stack for development and tests. A staging Supabase project in **Frankfurt**
   (since 2026-12-31: London, ADR 0002 Amendment 1 to §3) and
   the Vercel project (Pro, `fra1`) are created **only with the owner's approval**, as they are
   accounts and costs.
3. Migrations for **all 32 tables**, with enums, constraints, immutability triggers (ledger,
   `pif_versions`, document bytes and hash), RLS, private buckets, and no-overwrite storage
   policies.
4. Auth: signup → `create_organisation_with_owner`, plus `requireUser`, `requireOrgRole` and
   `requirePlatformAdmin` (MFA).
5. **Credit and generation SQL core:** `ensure_current_allowance`, `request_generation`
   (materiality classification inputs, major/minor versions, reservation only when charged),
   `preview_generation`, `request_rerender`, `commit_generation`, `release_reservation`,
   `sweep_expired_reservations`, `grant_purchased_credits`, `refund_purchase`,
   `admin_adjust_credits`, `reconcile_balances`, and a test clock.
6. **Materiality rules v1** as a pure TypeScript module (canonical snapshot, normalisation, correction classification (ADR 0004), change items,
   `content_hash`, `material_hash`, change list) with exhaustive unit tests.
7. **Job queue core:** `enqueue_job`, `claim_jobs`, `complete_job`, `fail_job`, `requeue_job`,
   `cancel_job`, `on_dead` hooks (reservation release), `/api/jobs/run` (202 + `after()` loop),
   `/api/cron/tick` (`*/5` default), signed dispatch and chained draining. A no-op job kind is used
   to test the mechanics.
8. AI privacy scaffolding with **no AI calls**: `organisation_ai_consents`, `ai_processing_allowed()`,
   the `AI_EXTERNAL_PROCESSING_ENABLED=false` gate, and the request-builder guard tests.
9. Tests:
   - organisation isolation for every organisation-scoped table (Vitest, role impersonation);
   - the full credit and charging matrix (`credit-engine.md` §10a; Stripe-driven rows through
     direct function calls);
   - job tests (concurrent claim, lease expiry, stale lease rejected, backoff, dead → credit
     restored, admin requeue);
   - immutability tests (ledger, versions, document bytes and hash, no customer storage access).
10. Minimal authenticated shell (navigation only). Sentry is deferred until an EU-region account
    and DSN are approved (no paid service without approval).

**Exit:** owner review of the schema, RLS, credit and generation functions, and the job queue.

## Milestone 2 — Product management

**Status (2026-12-15):** implemented under the owner's decisions D3, D4, D13, D16, D18, D19 and D20;
report in `docs/reviews/milestone-2-report.md`; awaiting owner review. Deferred from the list
below, with reasons: billing country, customer type and VAT number on My Business (belong with
checkout and tax, M4); the confidentiality and AI-exclusion switches in the UI (they only matter
once AI processing exists, M3; the columns and grants are in place).
(Batch 2B renamed the dashboard labels only: My Business is now Organisation, My Products is
Products; the routes are unchanged. The milestone text below keeps the original labels.)

- Dashboard overview (free vs subscription, balances).
- My Business: organisation, billing country and type, VAT number, responsible persons.
- Products and formulations; GB/NI/EU records.
- Seven-step wizard with autosave.
- Uploads: quarantine → `document_scan` → hash → signature detection → promotion. Source
  information is captured on upload.
- Confidentiality class and AI-exclusion switch on every document.
- Draft regulatory profiles v1, the deterministic checker, and live status badges.
- Free watermarked draft preview (HTML).

All free; no credit paths are touched.

## Milestone 3 — AI Core

**Superseded in part (ADR 0003, Amendment 1 to §3):** AI processing of customer documents and
formulation information is prohibited, and the assistant built here has been removed. The plan below
is kept as history.

- AI consent disclosure and withdrawal UI.
- `callStructured` with the privacy gates, `store: false`, budgets, cache and metering.
- Engines A–F, the confirm UI and attributed quotations.
- The claim-assertion check (detector + classifier) and its labelled evaluation corpus.
- Prompt-injection fixtures and a cost-per-PIF report.

Real customer documents are processed only after the `ai-data-processing.md` §2 checklist is
complete and the owner approves opening the gate. Until then, only synthetic test documents are
used.

**Status (2026-12-15): implemented in development and CI, awaiting owner review.** Built with the
in-process mock provider; no live AI call. Differences from the plan above: the classifier stage of
the assertion check is not built (fail-closed instead); CPSRs are never read (P7); runs are
synchronous (P4); the cost-per-PIF report is deferred until a model and real prices exist (D26).
See `docs/architecture/ai-core.md` and `docs/reviews/milestone-3-report.md`.

## Milestone 4 — Subscriptions, credits, payments and tax plumbing

- Stripe Prices (tax-inclusive) and the `credit_products` sync.
- Checkout for plans and for packs (packs available to free customers). Portal.
- Webhooks, fetch-on-event, all handlers, refunds, disputes, reconciliation.
- Tax module (`TAX_MODE=off`) and tax recording.
- Credits page: included vs purchased, next billing date, ledger, payments. The pre-generation
  charge preview ("free revision" vs "1 credit", with the list of material changes).
- Dunning email and the webhook replay suite.

## Milestone 5 — PDF engine and complete example PIF test

1. Worker-location spike: Chromium within Vercel limits. A fallback needs a new ADR and approval.
   Resolve D21: generation jobs have a 120 s timeout but a worker run has a 50 s budget. Since
   migration 13, jobs that fit the budget are claimed first, so a long job can no longer starve
   short ones; the generation timeout and worker budget must still be reconciled.
2. Templates: cover, sections, status watermarks, disclaimer, document index with hashes, sources
   and signature status.
3. Originals embedded as unchanged file attachments. Reference pages are appended only for
   unsigned, non-CPSR documents. Nothing is ever merged from a CPSR.
4. **PIF package** export (zip + `manifest.json` + `SHA256SUMS`).
5. Major/minor versions, re-renders and renditions. PIF Library with version history and free
   downloads.
6. Admin view of failed and dead generation jobs with retry.
7. **Complete example PIF test ("golden PIF")**, run in CI on any change to `lib/pdf`,
   `templates/`, `lib/regulatory` or the generation functions.
   - **Fixture:** a fictional but representative product (for example a leave-on hand cream with
     about 12 ingredients). It has product information, a Responsible Person, a manufacturer,
     claims, and supporting documents: GMP statement, stability summary, microbiological test,
     packaging compatibility, claims evidence and animal-testing declaration. It includes a
     **professionally prepared sample CPSR** for that fictional product, digitally signed and
     licensed for use as a test fixture (owner to obtain; see open decision D15). A synthetic
     PDF signed with a test certificate is generated in tests, so signature checks don't depend
     on the external fixture.
   - **What is verified:**

| Check | Method |
|---|---|
| Correct document structure | Bookmarks and outline in the profile's section order. Required sections present; text extraction confirms the headings. |
| Accurate product information | Extracted PDF text compared field by field with the fixture (names, INCI list, concentrations with original units, RP, manufacturer, claims) |
| Complete document indexing | Every referenced document appears in the index and as an embedded attachment, and the index hashes equal the stored SHA-256 values |
| Regulatory market identification | GB, NI and EU variants each print the correct market, profile name and version, and RP rule outcome. Cross-market contamination test. |
| Original CPSR preservation | CPSR bytes in the package and in the embedded attachment have the **identical SHA-256** to the upload. The digital signature still validates. No CPSR page text appears merged into the PIF body. |
| Version history | v1.0 (charged), a document-only change → v1.1 (free), a concentration change → v2.0 (1 credit), a re-render → new rendition. All earlier files are still downloadable with unchanged hashes. Ledger rows exactly as expected. |
| PDF rendering | Pages rendered to PNG and compared against approved snapshots with tolerance. Fonts embedded. No blank pages. Watermark present only for the incomplete variant. Optional PDF/A validation. |
| Download and export | Playwright E2E: library download via signed URL (and expiry), package download, zip contents, and manifest checksums verified |

### Milestone 5 status (implemented, awaiting owner review)

Delivered as `docs/architecture/pdf-engine.md`, ADR 0005 and `docs/reviews/milestone-5-report.md`.
Differences from the plan above, each recorded as a decision:

- Item 1: D21 resolved with two 45-second jobs and measured render times; the Vercel Chromium
  spike needs a preview deployment and your approval (D36).
- Item 3: originals are **not** embedded as PDF attachments and no reference pages are appended;
  they travel byte-identical in the export package only (ADR 0005, D35).
- Item 6: the admin view of failed and dead jobs moves to the Platform Admin Console milestone
  below.
- Item 7: the example PIF uses a **fictional** sample CPSR signed with a throwaway test
  certificate (`tests/fixtures/pif/make-fixtures.mjs`), as you instructed for Milestone 5; a
  professionally prepared, licensed sample (D15) is still open. Rendering is checked by text,
  structure, page numbers and outline rather than PNG snapshot comparison; visual snapshot tests
  and PDF/A validation move to Milestone 6.

## Milestone 6 — Quality assurance

**Assessment and staged plan (2026-12-15, strategy approved):** `docs/reviews/milestone-6-assessment.md` and
`docs/reviews/milestone-6-implementation-plan.md`.
Stage 1 (critical security and authentication) implemented: `docs/reviews/milestone-6-stage-1-report.md`. Stage 2 not started.

Regulatory rule tests after the qualified review, OWASP ASVS L2 review, RLS fuzzing, Stripe
test-mode E2E, credit and charging soak tests, job chaos tests (killed invocations, duplicate
dispatch, tick overlap), AI evaluations, the claim-assertion evaluation, the golden PIF across all
markets, and a backup restore drill.

## Platform Admin Console — mandatory before launch

A separate milestone, required before the commercial launch (owner instruction, Milestone 5
approval). Strict platform-admin permissions (`platform_admins`), every action audited, no
customer data shown beyond what the task needs. Scope from the brief §16 and later milestones:
users and organisations; active and cancelled subscriptions; payments, refunds and disputes;
purchased credits and audited credit adjustments with a mandatory reason; generation volume and
failed or dead generation and export jobs with retry; integrity failures; AI usage and costs;
storage consumption; billing review flags (duplicate subscriptions, reconciliation differences);
data requests and account closures; application errors.

*Added 2026-12-21 (Batch 2C-0; owner-confirmed requirement, not implemented):* administrator-granted
credits, for one organisation or as a promotional campaign for several, with optional expiry, a
mandatory preview and explicit confirmation for campaigns, ledger-only accounting with compensating
corrections, and per-organisation campaign results. Architecture, roles, document-access controls
and staging: `docs/reviews/batch-2c-production-readiness-blueprint.md` §3A and §7; decisions D79–D88
in the register. The spending priority between promotional, subscription and purchased credits is
an open owner decision.

## Milestone 7 — Commercial launch

Marketing and pricing pages (two customer routes; a clear "what's free" list), onboarding, emails,
legal documents for review, SEO, consent-gated analytics, final data-transfer and AI
processing register, and a production runbook. Requires the Platform Admin Console above. Tax collection opens
**only** with professional confirmation and owner approval. There is no AI gate to open: any future AI
feature needs the conditions in ADR 0003, Amendment 1 to §3. **Production deploy only with explicit
approval.**

## Later release

Invitation-sending UI. Team management (member list, role changes and removal) was delivered in Batch 2; organisation selection exists since Milestone 6 Stage 1.
