# Implementation plan

Status: **proposed, awaiting review** (2026-12-15). Each milestone ends with the CLAUDE.md §18
quality gate (lint, typecheck, unit, integration, E2E, build, migration review, RLS review,
security review, risk report). Nothing is deployed to production without approval.

The order differs slightly from the brief in one place. The **credit SQL core** is built and tested
in Milestone 1 (DB only, no Stripe or UI). It is the riskiest part, and its tables shape everything
else. Stripe and the UI stay in Milestone 4 as planned.

## Milestone 1 — Foundation

1. Scaffold Next.js 16 (App Router, TS strict, Tailwind, shadcn/ui), ESLint, Prettier, Vitest,
   Playwright, `lib/config.ts` env validation, `.env.example`, CI workflow (lint, typecheck, test,
   build).
2. Supabase CLI project. Migrations for identity and tenancy (`profiles`, `organisations`,
   `organisation_members`, `platform_admins`, `audit_logs`), `app.has_org_role`, RLS.
3. Auth: email and password plus magic link, email confirmation, signup → `create_organisation_with_owner`, org switcher, `requireUser`/`requireOrgRole`/`requirePlatformAdmin`.
4. Migrations for **all** remaining tables in `docs/database/schema.md`, with RLS and storage
   buckets and policies. The schema is reviewed once, as a whole.
5. Credit SQL core: `ensure_current_allowance`, `reserve_generation_credit`, `commit_generation`,
   `release_reservation`, `sweep_expired_reservations`, `grant_purchased_credits`,
   `admin_adjust_credits`, the ledger immutability trigger, and a test-only clock override.
6. pgTAP: org isolation for every table, plus every credit test in `credit-engine.md` §8, including
   the concurrent reserve harness (parallel connections from a Vitest integration test).
7. Minimal authenticated shell (empty dashboard nav) and Sentry wiring.

**Exit:** review of schema, RLS and credit functions **by you** before Milestone 2.

## Milestone 2 — Product management

Dashboard overview (placeholder balances read from the DB). My Business (org profile, responsible
persons). Products and formulation versions with the ingredient table editor. Market selection
(GB/NI/EU, with GB+NI creating two records). The seven-step wizard with per-step zod schemas,
debounced autosave upserting `pif_sections`, resume from `current_step`, and a progress indicator.
Uploads: signed upload into quarantine, scan job, promotion, document list per step. Malware scan
vendor decided here. Seed **draft** regulatory profiles (GB/NI/EU v1) and the deterministic
completeness checker with a live checklist.

## Milestone 3 — AI Core

`callStructured` with budgets, cache and cost metering. Local text extraction. Engines F
(classification), A (document extraction), B (ingredient extraction), with a review/confirm UI
showing source quotes. C (product information assistant) and D (drafting assistant, restricted
scope). E (checker explanations only). A fixture corpus of anonymised sample documents with
expected outputs, run as an evaluation suite, plus a prompt-injection fixture set. Cost per
document is reported.

## Milestone 4 — Subscriptions and credits

Stripe products and prices (test mode), pricing config and the `credit_products` sync. Checkout
for plans and packs. Customer Portal (cancel at period end, plan switch at renewal). Webhook route
with `stripe_events`, fetch-on-event, handlers, reconciliation cron, refunds and disputes. Credits
and Subscription page (included vs purchased, next billing date, ledger history, payment history).
Dunning email via Resend. Webhook replay tests with Stripe CLI fixtures.

## Milestone 5 — PDF engine

Spike first: Chromium on Vercel vs a container worker (decision recorded in `docs/decisions`).
HTML templates (cover, sections, document index, incomplete-file watermark). `pdf-lib` merge of
attached originals. Immutable `pif_versions` snapshot, then a job, then a PDF, then
`commit_generation`. PIF Library with version history and signed-URL downloads (free, no
subscription needed). Full export zip.

## Milestone 6 — Quality assurance

Regulatory rule tests against reviewed fixtures, security review (OWASP ASVS L2 checklist), RLS
fuzzing across two orgs, payment E2E in Stripe test mode, credit concurrency soak, AI eval
thresholds, PDF validation (PDF/A check, page count, attachment hashes), full E2E journeys,
backup restore drill.

## Milestone 7 — Commercial launch

Marketing pages (§5 list), pricing page driven by config, onboarding, transactional emails
(welcome, receipt, credits granted, payment failed, renewal reminder), legal documents drafted for
review, SEO metadata and sitemap, consent-gated analytics, admin console completion, production
runbook. **Production deploy only after your explicit approval.**

## Admin console placement

Read-only admin views arrive with each milestone's data (orgs in M1, subscriptions and credits in
M4, jobs and AI cost in M3 and M5). Credit adjustment ships in M4.
