# PIF Studio: technical architecture

Status: **approved direction** (ADR 0002, ADR 0003, 2026-12-15); implemented through Milestone 6
Stage 4. Items marked *planned* do not exist yet. The job queue's operating procedures are in
`docs/operations/jobs.md`.

## 1. Shape of the system

One Next.js 16 application on **Vercel (commercial/Pro plan)** and one **Supabase project in
Frankfurt (`eu-central-1`)**: Postgres, Auth and Storage. The external services are Stripe,
OpenAI, Resend, Sentry and a malware-scanning provider (to be chosen). *Planned:* Resend and Sentry
are not integrated yet (e-mail goes only to a local test mailbox; errors go to the function log;
paid alerting is open, D47), and real AI calls stay disabled. Long-running work runs
through a **Postgres job queue** (§4), so there is no separate queue vendor.

```
Browser ──► Next.js on Vercel (functions pinned to fra1)
             ├─ Server Components / Server Actions  (user Supabase client, RLS enforced)
             ├─ Route handlers  /api/stripe/webhook, /api/jobs/run, /api/cron/tick
             └─ lib/* domain services ──► Supabase Postgres eu-central-1 (RLS + SECURITY DEFINER fns, job queue)
                                      ──► Supabase Storage eu-central-1 (private buckets, signed URLs)
                                      ──► OpenAI (extraction only, no tools)
                                      ──► Stripe (Checkout, Billing, Portal, Tax — tax off until confirmed)
                                      ──► Resend (email) · Sentry (errors)   [planned]
```

### Two Supabase clients, strictly separated

| Client | Key | Used for | Where |
|---|---|---|---|
| User client | publishable key plus user JWT | All customer reads and writes; RLS decides access | Server Components, Server Actions |
| Service client | service-role key | Webhooks, job worker, credit functions, the *planned* admin console | `lib/database/service.ts`, marked `import 'server-only'`. Importing it from UI code is banned by a lint rule. |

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
| `lib/pdf` | HTML templates → Chromium PDF; original documents embedded as byte-identical **file attachments** (never page-merged when signed, never for CPSRs); PIF package (zip + manifest); hashing; status watermarks |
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
| `kind` | `document_scan`, `data_export`, `pif_generation`, `pif_export`, `billing_daily`, `billing_allowance_batch`, `billing_reconcile_batch`, `billing_ledger_check`, `billing_email`, `integrity_sweep`, `noop` (the handler registry is `lib/jobs/handlers.ts`) |
| `payload jsonb`, `organisation_id` (nullable) | Input. Domain rows (e.g. `generation_jobs`) reference the job. |
| `idempotency_key UNIQUE` | Enqueueing the same work twice returns the existing job |
| `status` | `queued` → `running` → `succeeded` \| `retry_scheduled` → … \| `dead` \| `cancelled` |
| `attempts`, `max_attempts` | Default 3 per job |
| `run_after` | Earliest start time; used for retries with backoff |
| `lease_token uuid`, `locked_by`, `locked_until` | Lease-based locking |
| `timeout_seconds` | Lease length, 1–45 s (`app.job_max_timeout_seconds()`) |
| `last_error_code`, `last_error_detail`, `dead_at` | Diagnostics and dead-letter record |

SQL functions (service-only):

- `enqueue_job(kind, payload, key, run_after)`: insert, or return the existing job for that key.
- `claim_jobs(worker, limit, kinds[], within_seconds)`: first reaps at most 10 expired leases, then
  selects due jobs (`queued` or `retry_scheduled` with `run_after <= now()`) whose lease fits the
  caller's remaining budget, in lane order, using `FOR UPDATE SKIP LOCKED`. It sets
  `status = running`, a new `lease_token`, `locked_until = now() + timeout_seconds`, and
  `attempts + 1`. Concurrent workers never claim the same job.
- `complete_job(id, lease_token, result)` and `fail_job(id, lease_token, error, retryable)` act
  **only if the lease token still matches**. A worker that overran its lease cannot overwrite the
  outcome of a later attempt.
- On failure with attempts remaining: `retry_scheduled`, with
  `run_after = now() + 15 s × 2^(attempts − 1)`, at most 900 s (no jitter). On a non-retryable error or the last attempt:
  `dead`, which runs the kind's `on_dead` hook in the same transaction (for example
  `pif_generation` → `release_reservation`).
- `requeue_job(id, admin_id, reason)` and `cancel_job(…)` are for administrators and write audit
  log entries.

**Idempotent execution:** handlers are written so that running twice has the same effect as
running once. Every side effect is keyed: `commit_generation` checks the reservation state and the lease,
billing e-mails keep a delivery record (`app.email_deliveries`; at-least-once, see
`docs/billing/stripe.md`), and storage paths are deterministic per generation job. A job that crashed
mid-way can therefore be re-claimed safely.

**Timeouts (D55):** each handler runs under one deadline, the lease minus a safety margin, passed
as an `AbortSignal` through the renderer and the export builder; the runner reports
`DEADLINE_EXCEEDED` (retryable) while the lease is still valid. Every lease fits inside the route's
`maxDuration` (60 s). A function killed by the platform simply
never completes. Its lease expires, and the next successful recovery pass makes it due again, or
marks it dead once `max_attempts` is reached (when a pass fails: see Liveness below).

### Vercel worker implementation (ADR 0003)

**No permanent server process exists or is assumed.** Every piece of background work runs inside
an ordinary, short-lived Vercel Function invocation, triggered in one of three ways. The only
infrastructure is Postgres (the `jobs` table) and Vercel Functions and Cron, both already part of
the stack. No paid queue service is added.

**Execution limits.** Each worker route declares its own `maxDuration` and memory in route
config:

- `/api/jobs/run` (`maxDuration` 60 s) runs every job kind, Chromium included. A separate PDF route
  with more memory is *planned* only if hosted measurements need it (D36).

`lib/config.ts` validates at boot that the drain budget minus the claim margin fits the longest job
(45 s) plus start-up headroom, and stays below the route's `maxDuration`, so a mis-configured job fails the build
rather than being killed in production. Long work is split into steps (for example
render → upload → commit) that each fit the limit and are individually idempotent.

**Worker invocation pattern:**

```
POST /api/jobs/run  (HMAC-signed)
  → verify signature → respond 202 immediately
  → after(): loop {
        remaining = deadline − now − margin
        job = claim_jobs(kinds whose timeout ≤ remaining, limit 1)   -- FOR UPDATE SKIP LOCKED + lease
        if none: break
        run handler under one deadline (lease − margin, AbortSignal)
        complete_job / fail_job (lease_token checked)
     }
  → if a retry this drain scheduled becomes due before deadline − margin:
        wait for it, send one follow-up signed POST, then exit
  → otherwise exit (remaining due work waits for the next dispatch or the backstop tick)
```

The route acknowledges at once and does its work in `after()`, within the same invocation's
lifetime. The dispatcher therefore never holds a connection open waiting for the work.

### Triggers: correctness never depends on cron frequency

1. **Immediate execution.** In the same request that enqueues a job (inside the committed
   transaction), `after()` sends the signed dispatch POST. The job usually starts within seconds.
   If the dispatch is lost, the job is still `queued` and will be picked up later.
2. **Bounded draining and one follow-up.** Each worker drains due jobs within its own
   invocation's budget. It does not hand over to a new invocation merely because due jobs remain.
   It sends at most one follow-up dispatch, and only when a retry that this drain scheduled
   becomes due before its deadline minus the safety margin (`lib/jobs/runner.ts`). There is no
   unlimited chain: anything else still due is picked up by the next immediate dispatch or the
   five-minute backstop below.
3. **Five-minute backstop.** Vercel Cron calls `/api/cron/tick` on `JOBS_TICK_SCHEDULE` (default
   `*/5 * * * *`, configurable in `vercel.json` per deployment). The tick:
   - dispatches workers for due work: scheduled retries, expired leases, lost dispatches;
   - enqueues periodic jobs: reconciliation, allowance backstop, storage sweep, reservation sweep.

   The tick is idempotent, so overlapping or late ticks are harmless. Supabase `pg_cron` +
   `pg_net` calling the same endpoint is the documented alternative if the frequency must change
   without a redeploy.
4. *Planned, not built:* an on-view nudge (a page showing an overdue job triggers a dispatch).
   Recovery is designed not to need it: the next ordinary dispatch reaps expired leases inline,
   and the tick is the backstop (when a pass fails: see Liveness below).

**Locking:** `claim_jobs` uses `FOR UPDATE SKIP LOCKED` and sets a lease. `complete_job` and
`fail_job` act only if the lease token matches, so two invocations can never both own or finish a
job.

**Lock order (Stage 4.4, migration 2700):** for PIF generation every path takes locks in one order,
**credit balance → generation job → job** (`app.lock_job_ordered`). `fail_job`, `cancel_job` and
`requeue_job` handle one job and may wait. Anything that loops over many jobs (the cron reaper,
inline reaping in `claim_jobs`, the reservation sweep) never waits while holding locks: it skips a
busy job and the next run takes it. `claim_jobs` takes the generation job with `SKIP LOCKED`, so it
never waits for a commit in progress; since migration 3000 a skipped generation does not use a slot
of the claim (up to 5 passes, each locking only the rows still needed), and a `pif_generation` job without a
generation record is dead-lettered as `INVALID_PAYLOAD` instead of blocking the head of the queue. Before this, the failure paths used the reverse order and
deadlocked with `commit_generation` (65 deadlocks in 200 concurrent races; none after). Other job
kinds keep job-only locking.

**Liveness (Stage 4.3, migration 2600):** before claiming, `claim_jobs` reaps at most 10 expired
leases (skip-locked, oldest first, flag `inline_reap`) and makes them due at once, so a job whose
worker died is normally recovered by the next ordinary dispatch; the cron reaper is the backstop.
Errors are not isolated per job in either reaper: one expired job that raises an error rolls back
the whole recovery pass, for every organisation, and in `claim_jobs` the claim too. For a genuine
`LOT_DRIFT` this shared stop is **approved behaviour** (D-R3-3, Option A: an integrity incident).
For any other error, such as a missing balance row or a malformed payload, it is the **known
limitation R-1, open**; D-R3-3 does not cover it (`docs/operations/jobs.md` §1).
Each cron maintenance step is isolated and never skips the drain. The runner logs (ids and codes
only) when `complete_job`, `fail_job` or `claim_jobs` fail, and sends at most one follow-up
dispatch when a retry it scheduled becomes due inside its budget. `job_queue_health()` (service
role, read-only) reports due-job age by kind, running jobs past their lease, retries and deaths in
24 h, and reservations held over 30 minutes; the tick logs warning codes from it.

**Other job kinds (Stage 4.5, migration 2800):** a `document_scan` that dies on scanner errors
(D57) is marked `unavailable` (reason `scanner_error`) on the document; the quarantined file is
never touched or deleted, the customer sees that it is stored and will be checked again, the daily
rescan re-queues it with a fresh attempt budget (one job per document per day), and
`job_queue_health` lists it after `SCAN_REVIEW_DAYS` (default 7). A dead `data_export` marks its
request failed so it can be requested again. `billing_email` keeps a delivery record so a retry
after acceptance sends nothing (`docs/billing/stripe.md`, Delivery record).

**Lanes and billing isolation (Stage 4.6, migration 2900):** `claim_jobs` orders due jobs by lane:
billing and e-mail first (`billing_*`, lane 0), then scans and maintenance (lane 1), then rendering
and packaging (`pif_generation`, `pif_export`, `data_export`, lane 2). A job that has waited more
than 120 s (`app.lane_promote_seconds()`) is taken ahead of every lane in arrival order, so no lane
can starve another; the flag `job_lanes` switches back to plain due order. The runner takes at
most `JOB_RENDER_CAP` (default 3) rendering jobs per drain while other kinds are due, and keeps
rendering when nothing else is waiting. `billing_daily` only plans (flag `billing_fanout`):
`plan_billing_batches` queues `billing_allowance_batch` jobs of 50 subscribed organisations
(sorted by id, key day + first id), one `billing_ledger_check`, and the Stripe step queues
`billing_reconcile_batch` jobs of at most 50 Stripe ids. Every batch is idempotent, so a retry or
an overlapping batch grants nothing twice. Stripe webhooks stay inline. Measured locally
(`docs/reviews/milestone-6-stage-4-report.md`): 5,000 organisations plan in about 60 ms and each
batch of 50 runs in about 0.3 s against its 45 s lease.

**Automatic retries:** retryable failures go to `retry_scheduled` with exponential backoff
(15 s doubling, at most 900 s). The next immediate dispatch, the worker's single follow-up dispatch (when the retry becomes due
inside its budget) or the backstop tick picks them up.

**Permanent failure:** after `max_attempts`, or on a non-retryable error, the job becomes
`dead`. Its `on_dead` hook runs in the same transaction. For `pif_generation` that calls
`release_reservation`, so **the reserved credit is restored** atomically with the dead-letter
transition. The reservation sweeper (run from the tick) is a second safety net.

**Admin inspection and retry:** the Platform Admin Console is *planned* (a pre-launch milestone).
Until then operators use the same database operations it will call: `job_queue_health` to inspect,
`requeue_job` to retry (resets attempts; for PIF generation re-holds the one credit the customer
already confirmed, under the normal rules) and `cancel_job`. Both require a platform admin, a
reason, and write an audit row naming the job. Procedures: `docs/operations/jobs.md`. Dead jobs
appear in `job_queue_health` and the tick's log warnings; no paid alerting yet (D47).

So a slower tick only delays **retries** of failed work, never first execution or credit
correctness. Credit allocation is lazy (`credit-engine.md` §3) and needs no cron.

**PDF worker risk:** if Chromium proves unreliable inside Vercel's limits during the Milestone 5
spike, the fallback is a single small container worker in an EU region running the **same**
`claim_jobs` loop for `pif_generation` only. That would be the one exception to "no permanent
process", and it needs a new ADR and the owner's approval.

## 5. Document flow

```
upload intent → signed upload URL → bucket `quarantine/{org}/{doc}`
  → job document_scan (malware + magic-byte MIME + size; a page cap is NOT implemented)
  → clean: copy to `documents/{org}/{doc}`, status 'available'   | infected/invalid: 'rejected', audit (bytes kept; no deletion yet, D18)
  → (optional, budget-checked) job document_extraction → document_extractions 'proposed'
  → user confirms/edits → 'confirmed' → values written to pif_sections / ingredients with provenance
```

**Originals are never modified.**

- Every upload's SHA-256 is computed in the scan job. After promotion out of quarantine, the
  promoted object is re-hashed and must match, or it is rejected.
- Customers have no direct storage access (no `storage.objects` policies), and server code never
  uploads with `upsert`. A replacement is a new object and a new row. (The service role can
  technically overwrite, so this rule is enforced in `lib/storage` and its tests from Milestone 2.)
- PDF digital signatures are detected and recorded at upload (`regulatory-risks.md` §4a).
- Processing (text extraction, AI, previews) only ever **reads** the original or a derived copy.

Generated PDFs go to `generated/{org}/{pif_record}/{major}.{minor}/{rendition}.pdf` with a SHA-256
hash and are never overwritten.

**Final PIF export = PIF package.** A zip containing:

- the generated PIF PDF;
- `/originals/`: every referenced original document, **byte-identical**, CPSR first;
- `manifest.json` and `SHA256SUMS`, listing every file's hash, size, upload date and source.

The PIF PDF itself also:

- includes the original documents as **embedded file attachments** (unchanged bytes);
- prints a document index with each file's hash, upload date, source and signature status;
- appends rendered reference pages only for **unsigned, non-CPSR** documents, labelled "reference
  copy — original attached".

Signed documents and all CPSRs are never page-merged, because merging would rewrite the file and
break the signature. The original CPSR is also downloadable on its own from the library via a
signed URL.

## 6. AI Core

- **Privacy gates first:** no call happens unless the platform gate is open, the organisation's
  consent covers the data scope, and the document is not AI-excluded
  (`docs/security/ai-data-processing.md`). All calls are stateless (`store: false`, no Files API).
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
  review required". It never produces CPSR content.
- **Regulatory language control** is context-aware, not a word ban (`regulatory-risks.md` §4).
  AI output schemas have no field that can hold a product status verdict. Drafted free text passes
  a claim-assertion check that blocks unsupported statements that *this product* is safe,
  compliant, approved or certified, while allowing explanations of regulatory requirements and
  attributed quotes from the customer's own documents.

## 7. Configuration

`lib/config.ts` validates all env at boot with zod. The build fails on any missing value. Groups:
pricing (amounts and Stripe price IDs), tax (`TAX_*`, default off), plan allowance
(`CREDITS_PER_PERIOD = 5`), AI (`AI_EXTERNAL_PROCESSING_ENABLED` default false, models, budgets,
limits), materiality rules version, free-revision rate limit, storage quotas, jobs (timeouts per
kind, max attempts, backoff base, `JOBS_TICK_SCHEDULE` default `*/5 * * * *`; validated against
route `maxDuration`) and regions. `credit_products` rows are synced from the
pricing config by a seed script, giving a historical catalogue.

## 8. Project layout

As in CLAUDE.md §15, plus `lib/jobs/`, `lib/config.ts`, `proxy.ts`, `scripts/` and
`tests/integration/db/` (Vitest against local Supabase, including Stripe webhook replay fixtures and
the concurrency harness).
