# Milestone 6 Stage 4 proposal: job reliability

**Status:** proposal for owner approval. Nothing in this document has been implemented.
**Date:** 2026-12-16.
**Basis:**
- `docs/reviews/milestone-6-recovery-assessment.md`: findings REL-M1 to REL-M4 and REL-L1 to REL-L4, and test designs B1 to B12.
- `docs/reviews/milestone-6-implementation-plan.md`: Stage 4, items 4.1 to 4.7.
- A fresh read of the code at `937a8bf`, summarised in §2.

**Restrictions kept throughout:**
- D37 final PDF generation stays switched off. Tests switch it on only inside the local test database, as they do today.
- Real AI stays disabled. Stripe stays in test mode, with no live payments.
- No production or preview deployment, no Vercel project, and no hosted Supabase changes.
- No paid services.
- No changes to pricing, credits, billing rules, eligibility or regulatory rules.
- No change to original CPSRs or any original.
- Every change is local and in CI only: migrations run against the local stack, and tests use local Supabase, ClamAV and stripe-mock.

## 1. Goal

Background jobs must never cause any of three outcomes, whatever fails and whenever it fails:

| Invariant | Meaning |
|---|---|
| **I1. No lost customer document** | An uploaded original, or a committed generated PIF or export package, is never deleted, overwritten or made unreachable by a job failure. An upload stuck in a failed state stays stored and recoverable. |
| **I2. No duplicate final output** | One generation request gives at most one committed PIF document for its job. A version has at most one active generation job. Retries and late workers never add a second document for the same job. |
| **I3. Correct credit balance** | Every reservation ends exactly once, as consumed or released. A consumption happens only when the PDF is committed. Balances always equal the ledger, and no reservation stays held after its job has ended. |

The other aims are liveness (a stuck or killed job recovers without waiting for the five-minute cron), isolation (billing work is not starved by rendering), and observability (stuck and dead jobs are visible).

## 2. Current state (verified against the code)

### 2.1 What already holds

| Area | Mechanism | Where |
|---|---|---|
| Claiming | `FOR UPDATE SKIP LOCKED`; lease = `timeout_seconds`; one job per claim | `20261215001300…sql` `claim_jobs` |
| Stale workers | `complete_job`, `fail_job`, `commit_generation` and `record_pif_export` require `status='running'` and the caller's lease token; a stale commit raises `STALE_LEASE` | `0700`, `1900` |
| One active job per version | Partial unique index on `generation_jobs` | `0400` |
| One document per generation job | The PDF path contains the generation job id, and `pif_documents (storage_bucket, storage_path)` is unique | `lib/pdf/generate.ts`, unique index (verified in the local database) |
| Retry after upload | Storage never overwrites (`upsert: false`, plus the storage guard). A retry that finds its own object re-hashes it and commits that object | `lib/pdf/generate.ts`, `lib/storage/index.ts` |
| Request idempotency | `request_generation` replays on `idempotency_key`; identical content returns `identical` or `in_progress`; a job in retry is set back to `queued`, so it counts as in progress | `0700` |
| Credits | Hold under the balance lock; consumed only inside `commit_generation` in the same transaction as the document row; released by `on_job_dead`; the reservation sweep skips live jobs | `0600`, `0700`, `1900` |
| Uploads | Promotion copies quarantine → `documents` (idempotent), verifies the hash, records it, and only then removes the quarantine copy. Nothing deletes quarantine objects on a schedule | `lib/documents/scan.ts`, `lib/storage/index.ts` |
| Existing tests | Concurrent reservation (20 requests, 1 credit), idempotent request, concurrent claimers, stale lease, reaper, backoff and dead-letter, dead job releases its credit, sweep, admin requeue, webhook storms, ledger reconciliation | `tests/integration/db/generation.test.ts`, `billing.test.ts`, `credits.test.ts`, `reconciliation.test.ts`, `app-layer.test.ts` |

### 2.2 Gaps

"Verified" means confirmed by reading the code. "Suspected" means not yet reproduced; the first step in each sub-stage is a failing test that confirms the gap.

| # | Finding | Status | Invariant at risk |
|---|---|---|---|
| REL-M1 | `claim_jobs` uses the remaining budget only to order candidates, not to filter them. The budget starts after the cron's maintenance steps | Verified | Liveness (attempts wasted; jobs killed mid-run) |
| REL-M2 | No overall render deadline and no heartbeat. Each Chromium step has its own 30–40 s timeout, there are up to three passes, and the browser launch has no timeout; the lease is 45 s | Verified | I3 indirectly: if attempts run out, the job dies and the credit is released while a late worker is still rendering; that commit then fails `STALE_LEASE` and leaves an orphaned object |
| REL-M3 | Only the cron reaps expired leases. A retry waits for the next dispatch or tick. If `maintenance()` or either enqueue throws, that tick's drain is skipped | Verified (`app/api/cron/tick/route.ts`) | Liveness |
| REL-M4 | `billing_daily` processes every organisation in one serial job | Verified (code); the scale limit is an estimate | Billing isolation |
| REL-L1 | Lock order is inverted: `commit_generation` locks balance → generation job → job, while the reaper and fail paths lock job → generation job → balance (`on_job_dead`) | Verified by reading; deadlock not yet reproduced | Liveness; a deadlock in the reaper loop rolls back the whole reap |
| REL-L2 | `billing_email` gets the SQL default 60 s lease, which equals the function limit. A kill after sending but before completing would send the e-mail twice | Verified | Duplicate e-mail |
| REL-L3 | The runner ignores errors returned by `complete_job` and `fail_job` | Verified (`lib/jobs/runner.ts`) | Observability |
| REL-L4 | On the object-reuse path, `render_metadata` describes the new render, not the stored bytes. An object written before its job died stays orphaned (reported, never deleted) | Verified | Audit accuracy (I2 holds) |
| REL-N1 (new) | A `document_scan` job that dies (for example `SCANNER_ERROR` five times) has no dead-letter hook. The upload stays quarantined, and the daily rescan only covers the `unavailable` verdict | Verified (`lib/documents/jobs.ts`) | I1: the file is stored but stuck; the customer has no path forward |
| REL-N2 (new) | Releasing a reservation through `public.release_reservation` (admin or service path) while its job is live makes the later commit fail with `RESERVATION_NOT_HELD`. The job then retries until dead, with no output | Suspected (code reading) | I3 holds (no double charge); the request produces no output |
| REL-N3 (new) | The cron route's drain budget is measured from after maintenance, so maintenance plus drain can exceed `maxDuration` | Verified | REL-M1 |
| REL-N4 (new) | `docs/architecture/overview.md` describes mechanisms that do not exist (chained draining, on-view nudge, jitter, Sentry alerts on dead jobs, `email_send` and `stripe_reconcile` kinds) | Verified | Documentation accuracy (CLAUDE.md requires code and docs to agree) |
| REL-N5 (new) | No health signal: no queue-age metric, no dead-job count, no alerting (D47 open), and no admin view (Admin Console milestone) | Verified | Observability |

Stripe webhooks are processed inline, not through the queue. Concurrent duplicate deliveries both get `process`, and downstream per-object idempotency (tested) handles them. Stage 4 adds chaos coverage (B7) but proposes no change to that design.

## 3. Proposed sub-stages

The sub-stages run in order: 4.0 is a prerequisite for the tests in all the others, and 4.1 to 4.4 come before 4.5 to 4.9. Each sub-stage is its own commit (or small series) with CI green before the next starts, and each is reported with its changes and test results.

**Rollback in general:**
- Migrations are forward-only (REL-I3). A rollback is a forward migration that restores the previous function bodies, prepared alongside each change in `supabase/rollback/` and tested by applying change then rollback on a fresh local database in CI.
- Behaviour changes that could stall the queue are behind a flag in the existing `app.feature_flags` table, so they can be switched off without a migration. Flags default to **on** in the local and test databases. In any hosted database they need deliberate activation, which is not part of this stage.
- Code changes roll back by reverting the commit.

### 4.0 Fault-injection and chaos harness (test-only)

- **Scope:**
  - A test-only fault-injection seam in the job handlers and storage wrapper (`lib/jobs/faults.ts`). It is active only when `NODE_ENV=test` and `JOB_FAULTS` names a fault point, for example `generation:after-upload`, `generation:before-commit`, `scan:after-copy` or `storage:upload`. In a production build the seam is a constant `false` branch and cannot be switched on by configuration.
  - A worker-process harness that runs `drainJobs` in a child process and kills it with SIGKILL at a named point.
  - A helper `assertJobInvariants()` built from the reconciliation test. It checks after every chaos test that:
    - balances equal the ledger;
    - no reservation is held for an ended job;
    - every job is in a terminal or live state consistent with its generation row;
    - there is at most one document per generation job;
    - every committed document's stored bytes match its SHA-256.
- **Dependencies:** none.
- **Tests:**
  - the seam is inert without the variable, and inert in a production build (a unit test on the built module);
  - the harness kills and restarts reliably;
  - the invariant helper passes on today's test data and fails on deliberately corrupted rows.
- **Risks:** test-only code shipped in the bundle. Mitigation: compile-time guard plus a unit test that the production build contains no active fault points.
- **Rollback:** remove the files; nothing else depends on them.

### 4.1 Claim deadlines (REL-M1, REL-N3)

- **Scope:**
  - `claim_jobs` claims only jobs with `timeout_seconds ≤ p_within_seconds` (a strict filter replacing the ordering hint), behind the flag `strict_claim_filter`.
  - The drain budget is measured from the start of the function, including the tick's maintenance steps. The runner passes the true remaining seconds minus a safety margin (default 5 s, configurable).
  - The runner stops when the remaining time cannot fit the shortest queued timeout.
  - Migration `2500`.
- **Dependencies:** 4.0.
- **Tests:**
  - **B3:** a 30 s job and a 45 s job inside a 50 s budget; the second is not claimed.
  - A long job is not starved: it is claimed by the next invocation with a full budget.
  - The cron route's budget accounts for its maintenance time.
- **Risks:** a job whose timeout exceeds every invocation's budget would never run. Mitigation: a check that every enqueued `timeout_seconds` is ≤ the drain budget minus the margin (enqueue refuses otherwise), and a test over all job kinds.
- **Rollback:** switch off `strict_claim_filter` (the ordering behaviour is restored), or apply the rollback migration.

### 4.2 Execution deadline and heartbeat (REL-M2)

- **Scope:**
  - One overall deadline per job: the lease end minus a margin. It is passed to the renderer and export builder as an `AbortSignal`. Browser launch, every print pass and post-processing honour it, and on abort the browser process is closed.
  - An abort is a retryable `DEADLINE_EXCEEDED` failure reported **before** the lease ends, so the job's state never depends on the reaper.
  - **Heartbeat:** a capped `extend_lease(job, lease, seconds)` RPC is proposed only for kinds whose budget can safely exceed the initial lease. Because a function cannot run past `maxDuration` (60 s), a heartbeat cannot make a render longer than one invocation. Its only use is to keep a lease accurate when the initial lease was set shorter than the invocation's remaining time.
  - **Recommendation (decision D55):** implement the deadline; do **not** implement a heartbeat in Stage 4. Revisit with D36 if hosted renders need more than one invocation.
- **Dependencies:** 4.1 (the deadline is derived from the claim).
- **Tests:**
  - **B10:** a hanging print, Chromium killed mid-print, and `/tmp` full. Each fails inside the lease with a retryable error, no browser process remains, and the retry succeeds.
  - Deadline arithmetic (unit).
  - A late worker after its lease is reaped gets `STALE_LEASE`; the new owner commits; exactly one document exists and there is exactly one consumption.
- **Risks:**
  - Aborting a slow but valid render wastes an attempt. Mitigation: the deadline uses the real lease, and the D21 timings (1.3–3.2 s locally) leave a wide margin.
  - Browser cleanup on abort can leak processes. Mitigation: a kill-on-abort test that checks the process list.
- **Rollback:** revert the commit; the renderer's per-step timeouts remain.

### 4.3 Liveness and stuck-job recovery (REL-M3, REL-L3, REL-N5)

- **Scope:**
  - **Inline reaping:** before claiming, `claim_jobs` reaps a bounded number of expired leases (`for update skip locked`, at most 10 per call), behind the flag `inline_reap`. The cron reaper stays as a backstop.
  - **Dispatch after a retryable failure:** when a job is scheduled for retry, the runner sends one dispatch once its `run_after` is within the current budget. A later `run_after` is left to the next dispatch or tick, so there is no permanent process and no sleeping.
  - **Tick isolation:** each maintenance step (reap, sweep, rescans, billing enqueue, sweep enqueue) runs in its own `try`, logs a code only, and never prevents the drain.
  - **Runner errors:** errors returned by `complete_job` and `fail_job` are handled and logged (job id and code only, never content). A `claim_jobs` error ends the drain cleanly instead of throwing inside `after()`.
  - **Queue health:** a read-only `job_queue_health()` function (service role only) returning:
    - the age of the oldest due job, by kind;
    - running jobs past their lease;
    - retries and deaths in the last 24 h, by kind and error code;
    - held reservations older than 30 minutes.
  - The tick returns it and logs warning codes when thresholds are crossed. No paid alerting is added (D47 open); the Admin Console will read the same function.
  - Migration `2600`.
- **Dependencies:** 4.1, 4.2.
- **Tests:**
  - **B9:** no cron, a killed worker; the next dispatch reaps and completes the job.
  - A failing maintenance step does not skip the drain.
  - A `complete_job` failure is logged and the job is reaped and re-run once (**B6**).
  - The health function reports seeded stuck, dead and old-reservation cases, and only to the service role (permission matrix updated).
- **Risks:**
  - Inline reaping adds work to every claim. Mitigation: a bounded batch and a new partial index on `jobs (locked_until) where status = 'running'` (today only `(status, run_after)` exists), verified with `EXPLAIN` in the test.
  - Dispatch storms. Mitigation: at most one follow-up dispatch per drain.
- **Rollback:** switch off `inline_reap`; revert the runner and tick changes; apply the rollback migration.

### 4.4 Single lock order and duplicate-output guards (REL-L1, REL-L4, REL-N2)

- **Scope:**
  - **One lock order, balance → generation job → job, everywhere.**
    - The reaper and `fail_job` for `pif_generation` read the organisation from the payload, take the balance lock first, then lock the job rows. Other kinds are unchanged.
    - A comment-level invariant and an SQL test cover every function that takes more than one of these locks.
  - **`commit_generation` is idempotent per generation job.**
    - If the generation job has already succeeded with the same storage path and SHA-256, it returns the existing document id instead of failing.
    - The existing unique `(storage_bucket, storage_path)` stays the database guarantee of one document per job.
  - **Reuse path (REL-L4):** `render_metadata` is recorded from the stored object, with `reused_object: true`, the stored SHA-256 and size, and no claim about the new render's pages or timings.
  - **Releasing a reservation for a live job (REL-N2):**
    - `release_reservation` refuses (`RESERVATION_IN_USE`) while the reservation's generation job is queued or running, unless called by the dead-letter path.
    - If the owner prefers to keep administrative release always possible, the alternative is that `commit_generation` treats a released reservation as a non-retryable `RESERVATION_RELEASED` with a customer message. Recommendation: refuse (decision D56).
  - Migration `2700`.
- **Dependencies:** 4.0.
- **Tests:**
  - **B4:** a lease expires during commit while another session holds the balance row; there is no deadlock error, and exactly one outcome (consumed **or** released). Write the two-session test first and confirm it reproduces the deadlock before the fix.
  - A concurrent reap and commit run 200 times with no deadlock.
  - A commit replayed after success returns the same document.
  - Reuse-path metadata.
  - `release_reservation` on a live job is refused; on a dead job, nothing changes.
- **Risks:** changing the lock order in `fail_job` touches every job kind. Mitigation: the balance lock is taken only for `pif_generation`; the full db suite and the reconciliation test run unchanged.
- **Rollback:** the rollback migration restores the previous function bodies.

### 4.5 Uploads and other job kinds (REL-N1, REL-L2)

- **Scope:**
  - **Dead `document_scan` (REL-N1).**
    - Recommendation (decision D57): treat a scan that died on a scanner error like the `unavailable` verdict. The daily rescan re-queues it with a fresh attempt budget; the file stays in quarantine, unchanged and never deleted.
    - The customer sees "Waiting for the security check; your file is stored and will be checked again", and can upload again.
    - After a configurable number of days (default 7), it is reported in `job_queue_health` for manual review. Nothing is deleted.
  - **Dead `data_export`:** an `on_job_dead` hook marks the export request failed so it can be requested again (matching `pif_export`).
  - **`billing_email` (REL-L2).**
    - Explicit 30 s timeout.
    - Each e-mail gets a delivery key (`email:<template>:<object>`), sent to the provider as its idempotency key where the provider supports one (to verify against Resend's current documentation in the sub-stage).
    - A `sent_at` marker is written immediately after the provider accepts, so a retry after the marker sends nothing.
    - The remaining window (kill between acceptance and marker) is documented. E-mail sending stays local and mocked in tests; no real e-mails.
  - Migration `2800`.
- **Dependencies:** 4.3.
- **Tests:**
  - A scan forced to die is re-queued by the next rescan and promoted once the scanner is back; the stored bytes and SHA-256 are unchanged throughout (I1).
  - A worker killed after upload copy but before record re-runs and promotes exactly once (**B2**, upload variant).
  - A dead data export can be requested again.
  - An e-mail job killed after send but before complete is not sent twice (**B6**, e-mail variant).
- **Risks:** re-queuing scans forever if the scanner is permanently down. Mitigation: the daily cadence and the health report; the rescan is one job per day, not a loop.
- **Rollback:** revert the commit; the rollback migration removes the hook.

### 4.6 Billing isolation and reconciliation (REL-M4)

- **Scope:**
  - **Fan-out:** `billing_daily` becomes a planner that enqueues batch jobs:
    - `billing_reconcile_batch` (missed webhooks, 72 h window) and `billing_allowance_batch` (allowance top-ups), each with N organisations (default 50) and an idempotency key per day and batch;
    - a separate `billing_ledger_check` job for the ledger drift check.
  - **Lanes without a paid queue:**
    - `claim_jobs` takes kind classes in priority order (billing and e-mail before documents, documents before rendering and exports).
    - Each drain caps how many rendering jobs it takes (default 3) before giving other kinds a turn.
  - Stripe webhooks stay inline (Stripe retries on 500).
  - No change to billing rules, prices or credit amounts.
  - Migration `2900`.
- **Dependencies:** 4.1, 4.3.
- **Tests:**
  - **B12:** 5,000 subscribed test organisations against stripe-mock; the planner and batches finish inside their leases with no dead job, allowances granted exactly once per period, and reconciliation drift 0.
  - With 200 queued renders, a billing job is still claimed within one drain.
  - **B7:** a webhook storm of 50 events × 10 deliveries, shuffled and concurrent, with the first attempt answered 500; credits are granted exactly once per payment, and balance equals the ledger.
- **Risks:**
  - Batch boundaries could skip or double an organisation on concurrent planners. Mitigation: deterministic batches by organisation id range, a per-day key, and allocation functions that are already idempotent.
  - Priority starvation of renders. Mitigation: the cap applies only while other classes are waiting.
- **Rollback:** a flag `billing_fanout` falls back to the single job; revert lanes by flag `job_lanes`.

### 4.7 Concurrency, chaos and soak tests (B1–B12)

- **Scope:** completes the B-series not covered above.
  - **B2, generation:** SIGKILL before upload, after upload but before commit, and after commit but before `complete_job`. After recovery, there is exactly one document and one consumption, and the object-reuse path is exercised.
  - **B5:** storage outage during upload, export read and re-hash (stopping the local storage container). Expect retryable `STORAGE_FAILED`, **no** false `integrity_failed`, and recovery afterwards.
  - **B6, database:** database or REST interruption during `complete_job` and `fail_job`, by pausing the database container and then resuming it.
  - **B8:** a generation storm, 100 organisations × 5 concurrent requests. At most one reservation per version and no negative balance; latency is recorded, not asserted.
  - **B11:** an export at the 50 MiB cap, recording peak RSS; `sha256sum -c` passes.
  - **B1:** soak of 2,000 mixed jobs, 8 parallel drainers, 30 minutes, 1–5 % random retryable faults. Every job ends `succeeded` or `dead`, each success is processed once, the ledger reconciles with drift 0, and the database and storage agree.
  - Every test ends with `assertJobInvariants()` (I1–I3).
  - All of this runs with D37 enabled only inside the throwaway test database, as the current generation tests do.
- **Where they run:**
  - B2–B7, B9 and B10 in normal CI (estimated +3–5 minutes).
  - B1, B8, B11 and B12 in a separate GitHub Actions workflow with **manual trigger only** (`workflow_dispatch`). It is not scheduled nightly until you approve it (decision D58), because scheduled runs consume Actions minutes on a private repository and may exceed the free allowance.
- **Dependencies:** 4.0–4.6.
- **Risks:** flaky timing tests. Mitigation: tests assert final states and invariants, not timings. Container pause and stop is used only in local and CI throwaway stacks. Each failing seed is recorded so it can be reproduced.
- **Rollback:** tests only.

### 4.8 Documentation reconciliation (REL-N4)

- **Scope:**
  - `docs/architecture/overview.md` (job queue section), `docs/billing/credit-engine.md` (job and reservation lifecycle), `docs/architecture/testing.md` (B-series) and a new runbook `docs/operations/jobs.md`. The runbook covers how to read `job_queue_health`, requeue and cancel (admin SQL until the Admin Console), and what each error code means.
  - Mechanisms that are not implemented are removed from the docs or marked as proposals.
- **Dependencies:** 4.1–4.7.
- **Tests:** none; reviewed in the stage report.
- **Rollback:** revert.

### 4.9 Full regression and stage report

- Full CI suite, the manual soak workflow once, veraPDF, golden and visual tests, integrity checks, `npm audit`.
- Report with commits, CI runs, test counts, invariant results, unresolved findings and deviations. Then stop.

## 4. Acceptance criteria for Stage 4

1. All B-tests pass, and `assertJobInvariants()` holds after each:
   - no lost document (I1);
   - no duplicate output (I2);
   - balance equals ledger, and no reservation held for an ended job (I3).
2. A killed worker's job is recovered by the next dispatch, without the cron.
3. No job is claimed that cannot finish in the remaining budget, and every render ends before its lease.
4. No deadlock under the two-session test or the concurrent reap and commit loop.
5. A failed maintenance step never prevents draining.
6. The full regression suite is green in CI, and the docs match the code.
7. D37, AI, Stripe test mode and all other restrictions are unchanged.

## 5. Decisions requested

| # | Question | Recommendation |
|---|---|---|
| D55 | Overall deadline only, or also a heartbeat? | Deadline only in Stage 4; revisit with D36 |
| D56 | Releasing a reservation while its job is live | Refuse (`RESERVATION_IN_USE`); the dead-letter path still releases |
| D57 | A scan that died on scanner errors | Re-queue with the daily rescan; never delete; report after 7 days |
| D58 | Soak, storm and scale tests (B1, B8, B11, B12) | Manual-trigger workflow only; a nightly schedule only with your approval |
| — | Billing lanes and fan-out batch size (4.6) | Batches of 50 organisations; render cap 3 per drain while other kinds wait. Technical defaults; no billing rule changes |

## 6. Out of scope

- D36 (Chromium on Vercel, REL-H1) and any hosted measurement (S3-U5).
- Hosted Supabase, Vercel or provider changes.
- Paid alerting (D47) and the Admin Console UI (a separate pre-launch milestone; Stage 4 provides only the read-only health function it will use).
- Deleting orphaned objects: they stay report-only, as in Stage 2 (N5). Any deletion needs a separate retention decision.
- Archive entry names (S3-U3).

## 7. Size and order

| Sub-stage | Size | Migration |
|---|---|---|
| 4.0 Harness | M | — |
| 4.1 Claim deadlines | S | 2500 |
| 4.2 Execution deadline | M | — |
| 4.3 Liveness and health | M | 2600 |
| 4.4 Lock order and duplicate guards | M | 2700 |
| 4.5 Uploads and other kinds | M | 2800 |
| 4.6 Billing isolation | M | 2900 |
| 4.7 Chaos, soak, concurrency | L | — |
| 4.8 Docs | S | — |
| 4.9 Regression and report | S | — |

Each migration is reviewed in the report alongside the permission matrix (every new function service-role only; no PUBLIC EXECUTE, as SEC-L5 requires).
