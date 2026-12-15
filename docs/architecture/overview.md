# PIF Studio: technical architecture

Status: **approved direction** (ADR 0002, 2026-12-15). No application code yet.

## 1. Shape of the system

One Next.js 16 application on **Vercel (commercial/Pro plan)** and one **Supabase project in
Frankfurt (`eu-central-1`)**: Postgres, Auth and Storage. The external services are Stripe,
OpenAI, Resend, Sentry and a malware-scanning provider (to be chosen). Long-running work runs
through a **Postgres job queue** (§4), so there is no separate queue vendor.

```
Browser ──► Next.js on Vercel (functions pinned to fra1)
             ├─ Server Components / Server Actions  (user Supabase client, RLS enforced)
             ├─ Route handlers  /api/stripe/webhook, /api/jobs/run, /api/cron/tick
             └─ lib/* domain services ──► Supabase Postgres eu-central-1 (RLS + SECURITY DEFINER fns, job queue)
                                      ──► Supabase Storage eu-central-1 (private buckets, signed URLs)
                                      ──► OpenAI (extraction only, no tools)
                                      ──► Stripe (Checkout, Billing, Portal, Tax — tax off until confirmed)
                                      ──► Resend (email) · Sentry (errors)
```

### Two Supabase clients, strictly separated

| Client | Key | Used for | Where |
|---|---|---|---|
| User client | publishable key plus user JWT | All customer reads and writes; RLS decides access | Server Components, Server Actions |
| Service client | service-role key | Webhooks, job worker, credit functions, admin console | `lib/database/service.ts`, marked `import 'server-only'`. Importing it from UI code is banned by a lint rule. |

## 2. Domain modules (`lib/`)

| Module | Responsibility |
|---|---|
| `lib/auth` | `requireUser()`, `requireOrgRole(orgId, role)`, `requirePlatformAdmin()` (MFA `aal2`) |
| `lib/database` | Supabase clients, generated types, RPC wrappers |
| `lib/credits` | Thin wrappers around the SQL credit functions. **All credit logic lives in SQL.** |
| `lib/payments` | `pricing.ts` (list prices), `tax.ts` (tax parameters, kept separate), Checkout, webhook dispatch, Stripe sync, reconciliation |
| `lib/jobs` | Queue client (`enqueue`, `dispatch`), worker loop, handler registry, retry policy |
| `lib/regulatory` | Versioned GB/NI/EU profiles, deterministic rule evaluator, document-status derivation |
| `lib/ai` | Engines A–F; shared `callStructured()` with zod schemas, budgets, cache and cost metering |
| `lib/pdf` | HTML templates → Chromium PDF; `pdf-lib` merge of attachments; hashing; status watermarks |
| `lib/storage` | Path builders (`{org_id}/…`), upload intents, quarantine promotion, signed URLs |
| `lib/validation` | zod schemas shared by forms, actions and AI outputs |
| `lib/security` | Rate limiting, audit writer, safe error mapping |

## 3. Request patterns

- **Reads:** Server Components with the user client; RLS is the authorisation boundary.
- **Writes:** Server Actions validate with zod, call `requireOrgRole`, then write with the user
  client. Server Actions check Origin; other state-changing route handlers are POST-only and check
  Origin or a signature.
- **Money and credits:** only through `SECURITY DEFINER` SQL functions called with the service
  client. The functions re-check membership.

## 4. Hosting and background jobs

### Hosting

- Vercel **Pro** (the Hobby plan does not allow commercial use). Functions are pinned to `fra1`
  (Frankfurt), next to Supabase. Static assets are served from Vercel's global CDN.
- Supabase **Frankfurt `eu-central-1`**, on a paid plan with point-in-time recovery (PITR).
- Environments: `local` (Supabase CLI, Stripe CLI), `preview` (Vercel preview plus a staging
  Supabase project in Frankfurt, Stripe test mode) and `production` (deployed only with explicit
  approval).
- Service locations and international transfers are listed in `docs/security/security-model.md`
  §6. Regional hosting alone does not make the service GDPR-compliant.

### Job queue (one generic table, `jobs`)

| Column | Purpose |
|---|---|
| `kind` | `document_scan`, `document_extraction`, `pif_generation`, `email_send`, `stripe_reconcile`, `balance_reconcile`, `allowance_backstop`, `storage_sweep`, … |
| `payload jsonb`, `organisation_id` (nullable) | Input. Domain rows (e.g. `generation_jobs`) reference the job. |
| `idempotency_key UNIQUE` | Enqueueing the same work twice returns the existing job |
| `status` | `queued` → `running` → `succeeded` \| `retry_scheduled` → … \| `dead` \| `cancelled` |
| `attempts`, `max_attempts` | Per-kind defaults (e.g. PDF 3, email 5) |
| `run_after` | Earliest start time; used for retries with backoff |
| `lease_token uuid`, `locked_by`, `locked_until` | Lease-based locking |
| `timeout_seconds` | Per-kind execution budget |
| `last_error_code`, `last_error_detail`, `dead_at` | Diagnostics and dead-letter record |

SQL functions (service-only):

- `enqueue_job(kind, payload, key, run_after)`: insert, or return the existing job for that key.
- `claim_jobs(worker_id, kinds[], limit)`: selects due jobs (`queued` or `retry_scheduled` with
  `run_after <= now()`, or `running` with an expired lease) using `FOR UPDATE SKIP LOCKED`. It sets
  `status = running`, a new `lease_token`, `locked_until = now() + timeout_seconds + grace`, and
  `attempts + 1`. Concurrent workers never claim the same job.
- `complete_job(id, lease_token, result)` and `fail_job(id, lease_token, error, retryable)` act
  **only if the lease token still matches**. A worker that overran its lease cannot overwrite the
  outcome of a later attempt.
- On failure with attempts remaining: `retry_scheduled`, with
  `run_after = now() + base × 2^attempts + jitter`. On a non-retryable error or the last attempt:
  `dead`, which runs the kind's `on_dead` hook in the same transaction (for example
  `pif_generation` → `release_reservation`).
- `requeue_job(id, admin_id, reason)` and `cancel_job(…)` are for administrators and write audit
  log entries.

**Idempotent execution:** handlers are written so that running twice has the same effect as
running once. Every side effect is keyed: `commit_generation` checks the reservation state, emails
carry a Resend idempotency key, and storage paths are deterministic per version. A job that crashed
mid-way can therefore be re-claimed safely.

**Timeouts:** each handler runs under an `AbortController` deadline equal to `timeout_seconds`,
which is set below the route's Vercel `maxDuration`. A function killed by the platform simply
never completes. Its lease expires, and the next claim retries it, or marks it dead once
`max_attempts` is reached.

### Triggers: correctness never depends on cron frequency

1. **Immediate execution.** After a request commits an enqueue, Next.js `after()` sends a signed
   POST to `/api/jobs/run?job={id}`. Each job runs in its own function invocation with its own
   `maxDuration`. If this dispatch is lost, nothing breaks: the job is still `queued`.
2. **Chained draining.** When the worker finishes, it claims more due jobs while time budget
   remains. If due jobs are still left, it dispatches another invocation of itself.
3. **Backstop tick.** `/api/cron/tick` runs on Vercel Cron. It claims due jobs (scheduled retries,
   expired leases, lost dispatches) and enqueues periodic work (reconciliation, allowance backstop,
   storage sweep, reservation sweep). The schedule is **configuration** (`JOBS_TICK_SCHEDULE`,
   default every 5 minutes; set in `vercel.json` at deploy). Supabase `pg_cron` + `pg_net` calling
   the same endpoint is a documented alternative if the frequency needs to change without a
   redeploy.
4. **On-view nudge.** When a user views a job that is overdue (`run_after` passed but still
   queued), the page triggers a dispatch.

So a slower tick only delays **retries** of failed work, never first execution or credit
correctness. Credit allocation is lazy (`credit-engine.md` §3) and needs no cron at all.

**Administrative visibility:** the admin console lists jobs by status and kind, with error,
attempts and organisation. It highlights `dead` jobs and lets an admin requeue or cancel with a
reason (audited). Dead jobs and drift alerts also go to Sentry.

**PDF worker risk:** Chromium in a Vercel function (`playwright-core` with a serverless Chromium
build, about 2 GB memory, `maxDuration` within plan limits) is spiked at the start of Milestone 5.
If it is unreliable, one small container worker in an EU region runs the **same** `claim_jobs`
loop for `pif_generation` only. The queue design doesn't change.

## 5. Document flow

```
upload intent → signed upload URL → bucket `quarantine/{org}/{doc}`
  → job document_scan (malware + magic-byte MIME + size + page cap)
  → clean: copy to `documents/{org}/{doc}`, status 'available'   | infected/invalid: 'rejected', delete, audit
  → (optional, budget-checked) job document_extraction → document_extractions 'proposed'
  → user confirms/edits → 'confirmed' → values written to pif_sections / ingredients with provenance
```

Originals are never modified. Generated PDFs go to
`generated/{org}/{pif_record}/{version_no}.pdf` with a SHA-256 hash and are never overwritten.

## 6. AI Core

- `callStructured({ engine, schema, input, orgId })`: (1) checks the organisation's budget
  (free-tier and subscriber fair-use limits are config), (2) checks the cache on
  `sha256(input) + engine + prompt_version + model`, (3) calls OpenAI Structured Outputs,
  (4) validates with zod again, (5) records tokens and cost in `ai_usage_events`.
- Text extraction runs locally first. Vision is used only for scanned pages, with a per-document
  cap. A cheap model is the default; a stronger model gets one escalation on low confidence. Model
  names are config.
- Prompt-injection posture: document text is passed as delimited data, the model has **no tools**,
  output is schema-constrained, nothing returned is executed or used for authorisation, and every
  value needs human confirmation. Each value carries `source_document_id`, `page`, `quote`,
  `confidence`, `original_value` and `original_unit`.
- The Completeness Checker (E) is **deterministic code**; AI may only explain results. The
  Drafting Assistant (D) may draft descriptive text from confirmed facts, labelled "AI draft —
  review required". It must never produce CPSR content, safety conclusions or compliance
  statements (enforced by tests).

## 7. Configuration

`lib/config.ts` validates all env at boot with zod. The build fails on any missing value. Groups:
pricing (amounts and Stripe price IDs), tax (`TAX_*`, default off), plan allowance
(`CREDITS_PER_PERIOD = 5`), AI (models, budgets, limits), storage quotas, jobs (timeouts, max
attempts, backoff base, tick schedule) and regions. `credit_products` rows are synced from the
pricing config by a seed script, giving a historical catalogue.

## 8. Project layout

As in CLAUDE.md §15, plus `lib/jobs/`, `lib/config.ts`, `supabase/tests/` (pgTAP) and
`tests/integration/` (Vitest against local Supabase, including Stripe webhook replay fixtures and
the concurrency harness).
