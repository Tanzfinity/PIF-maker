# Implementation plan

Status: **approved direction** (ADR 0002, 2026-12-15). Application development has **not** started.
Each milestone ends with the CLAUDE.md §18 quality gate and a written risk report. Nothing is
deployed to production without explicit approval.

## Milestone 0 — Architecture (complete, pending owner sign-off of this revision)

ADR 0001 (open decisions) and ADR 0002 (approved decisions). Documentation is stable. **Next step
needs the owner's go-ahead to start Milestone 1.**

## Milestone 1 — Foundation (database-heavy, minimal UI)

1. Scaffold Next.js 16 (App Router, TS strict, Tailwind, shadcn/ui), ESLint, Prettier, Vitest,
   Playwright, `lib/config.ts`, `.env.example` and a CI workflow (lint, typecheck, tests, build).
   Vercel project settings: Pro plan, functions pinned to `fra1`.
2. Supabase project in **Frankfurt `eu-central-1`** for staging; local stack through the CLI.
3. Migrations for **all 30 tables** (`docs/database/schema.md`), with enums, constraints, indexes,
   RLS, storage buckets and storage policies. This includes the full role model,
   `organisation_invitations` (no UI), and the tax fields on `organisations` and `payments`.
4. Auth: email and password plus magic link, email confirmation, signup →
   `create_organisation_with_owner`, plus `requireUser`, `requireOrgRole` and
   `requirePlatformAdmin` (MFA).
5. **Credit SQL core:** `ensure_current_allowance`, `reserve_generation_credit` (with content-hash
   versioning), `commit_generation`, `release_reservation`, `sweep_expired_reservations`,
   `grant_purchased_credits`, `refund_purchase`, `admin_adjust_credits`, `reconcile_balances`,
   ledger immutability, and a test clock.
6. **Job queue core:** `enqueue_job`, `claim_jobs`, `complete_job`, `fail_job`, `requeue_job`,
   `cancel_job`, dead-letter hooks, `/api/jobs/run` and `/api/cron/tick` with signed requests,
   `after()` dispatch, and the chained-drain loop. One no-op job kind is used to test the
   mechanics.
7. Tests: pgTAP organisation-isolation test for every table; the full credit test matrix
   (`credit-engine.md` §10a) except the Stripe-driven rows, which arrive in M4 via direct calls to
   the SQL functions; job tests (concurrent claim, lease expiry, stale-lease completion rejected,
   retry backoff, dead-letter → reservation released).
8. Minimal authenticated shell (navigation only) and Sentry (EU region).

**Exit:** owner review of the schema, RLS, credit functions and job queue before Milestone 2.

## Milestone 2 — Product management

Dashboard overview (balances read from the DB; free vs subscription shown). My Business:
organisation profile including billing country, customer type and VAT number, plus responsible
persons. Products and formulation versions. GB/NI/EU selection (GB + NI creates two records).
Seven-step wizard with zod per step, debounced autosave, resume and progress. Uploads: quarantine,
then a `document_scan` job, then promotion (malware vendor decided). Draft regulatory profiles v1
and the deterministic checker, with live document-status badges (§3 of the regulatory doc).

## Milestone 3 — AI Core

`callStructured` with tiered budgets (free vs subscriber), caching and cost metering. Local text
extraction. Engines F, A and B with a confirm UI showing source quotes; C, D (restricted) and E
(explanations only). Evaluation corpus, prompt-injection fixtures, forbidden-wording filter and a
cost-per-PIF report.

## Milestone 4 — Subscriptions, credits, payments and tax plumbing

Stripe Prices (tax-inclusive behaviour) and the `credit_products` sync. Checkout for plans and for
packs (packs available to **free customers**). Customer Portal (cancel at period end; plan switch
at renewal). Webhook route, `stripe_events`, fetch-on-event, all handlers, refunds and disputes,
and reconciliation jobs. Tax module with `TAX_MODE=off` by default; customer country, type and VAT
number synced to Stripe; tax details recorded on `payments`; a Stripe test-mode run with
`TAX_MODE=stripe_tax` to verify the plumbing only. Credits and Subscription page (included vs
purchased, next billing date, ledger, payments). Dunning email. Webhook replay suite.

## Milestone 5 — PDF engine

Worker-location spike (Vercel Chromium vs EU container), recorded as an ADR. Templates with status
watermarks and the cover disclaimer. `pdf-lib` merge of originals. Snapshot → content hash →
version → `pif_generation` job → `commit_generation`. PIF Library with version history and free
signed-URL downloads for every customer type. Full export zip. Admin view of failed and dead
generation jobs with requeue.

## Milestone 6 — Quality assurance

Regulatory rule tests against reviewed fixtures (after the qualified review), OWASP ASVS L2 review,
two-organisation RLS fuzzing, Stripe test-mode E2E (subscription, packs as a free customer,
renewal failure, cancellation, refund), credit concurrency soak, job chaos tests (killed workers,
duplicated dispatch), AI eval thresholds, PDF validation, full E2E journeys, backup restore drill.

## Milestone 7 — Commercial launch

Marketing pages, a config-driven pricing page (two routes: free + credits, subscription), onboarding,
transactional emails, legal documents drafted for review, SEO, consent-gated analytics, admin
console completion, the data-transfer register finalised, production runbook. Tax collection is
switched on **only** after professional confirmation. **Production deploy only with explicit
approval.**

## Later release (not scheduled)

Organisation invitations and team management UI; multi-organisation switcher UI.
