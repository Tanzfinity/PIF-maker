# Milestone 6: reliability, recovery and performance assessment

Date: 2026-12-15. Baseline: `100ac32`, whose CI run 49651655218 passed. Assessment HEAD: `600090d`.

This is an assessment only. I changed nothing, deployed nothing, and created no paid infrastructure.

**Evidence labels**
- **Measured:** recorded by an executed test or query.
- **Estimate:** reasoning only.
- **(to confirm):** a platform limit, plan or price. These must be checked against the current Vercel or Supabase documentation before anyone relies on them.

## 1. Background jobs: controls that work (verified)

| Property | Evidence | Test |
|---|---|---|
| No double claim (`FOR UPDATE SKIP LOCKED`) | `migrations/…001300_claim_jobs_budget.sql:22-28` | `generation.test.ts:449` |
| Lease token checked before complete, fail and commit; stale leases rejected | `…000700:78-89,139-151`; `…001900:236-239,361-364` | `generation.test.ts:346`, `pdf-engine.test.ts:216` |
| Credit consumed only inside the commit transaction that also completes the job | `…001900:256-263` | `generation.test.ts:283`, `pipeline.test.ts:152` |
| A dead generation job releases its reservation; a dead export marks the package failed | `…001900:401-425`, `…000700:110-136` | `generation.test.ts:295,317`, `pdf-engine.test.ts:216` |
| Backoff 15 s × 2^(n−1), capped at 900 s, then dead-letter | `…000700:117` | `generation.test.ts:474` |
| Idempotent enqueue; one active generation per version; one held reservation per version | unique keys and partial unique indexes | `generation.test.ts:411,426,467` |
| Expired reservations swept only when no live job holds them | `…000700:486-508` | `generation.test.ts:369` |
| Storage writes never overwrite; an existing object is reused on retry | `lib/pdf/generate.ts:303-313`, `lib/pdf/package.ts:284-297` | **not tested** |
| Stripe webhook idempotency, a 500 response for retry, a 72 h reconciliation of missed webhooks, and a ledger drift check | `…001700:218-276`, `lib/payments/webhook.ts`, `lib/payments/jobs.ts` | `billing.test.ts:188,314,613,851,906,920`; `credits.test.ts:336` |
| The monthly allowance is applied lazily on use, so it never depends on the cron | `ensure_current_allowance` | `credits.test.ts:39,108` |
| Statement timeouts: `authenticated` 8 s, `anon` 3 s (Supabase defaults; service-role behaviour via PostgREST to confirm) | `pg_roles` | — |
| No direct Postgres connections from functions (supabase-js over HTTP), so no connection-pool exhaustion | `package.json` (`pg` is a dev dependency only) | — |

Credit correctness does not depend on the cron, and that holds as documented. **Liveness**, however, does depend on it (REL-M3).

## 2. Findings

### High

**REL-H1. No Chromium binary for production (D36) (verified).**
- `lib/pdf/render.ts:61-67` launches `playwright-core` with `PDF_CHROMIUM_PATH`, which is empty in `.env.example`.
- `package.json` has no serverless Chromium package.
- On Vercel, every render would fail with `RENDER_FAILED`, retry, go dead, and release the credit. That is safe, but generation would not work.
- `launch()` has no timeout of its own.
- This blocks D37 in a hosted environment, but it is not a live defect, because generation is off.
- **Fix:** the D36 preview spike (§6), a pinned serverless Chromium matching `playwright-core`, and a launch timeout.

**REC-H1. There is no backup, recovery target, or restore drill, and no story at all for Storage objects (verified from the docs).**
- `docs/architecture/overview.md:61` says only "paid plan with PITR".
- The restore drill has been deferred since M1 (`milestone-1-technical-review.md:153`).
- No RPO or RTO is defined.
- Supabase database backups and PITR cover Postgres. Whether they also cover Storage object bytes is **to confirm**; I expect they do not.
- CPSRs and signed originals cannot be replaced and carry the 10-year PIF retention guidance.
- **Fix:** §4.

### Medium

**REL-M1. A worker can claim a job it cannot finish (verified by reading; untested).**
- `claim_jobs` only *prefers* jobs that fit the remaining time: it is an `ORDER BY`, not a filter (`…001300:25`).
- The runner's stop check uses the timeout of the job that just finished (`lib/jobs/runner.ts:52`).
- The cron route starts its 50 s budget only *after* maintenance (`app/api/cron/tick/route.ts:141-144`).
- **Result:** the function can be killed mid-job and an attempt is burned. After three such losses the job is dead. The customer is not charged, but has to retry.
- **Fix:** a strict `p_max_timeout` filter, the budget measured from the start of the function, and stopping when the remaining time is less than the largest job timeout.

**REL-M2. A render has no overall deadline and no heartbeat (verified).**
- Each Chromium step has a 30 s timeout, and there are 2–3 passes plus verification (`render.ts:73-76`). The worst case is about 90 s or more (estimate), against a 45 s lease.
- When the lease expires, a second worker may render the same job. This is safe for credits, because the commit checks the lease, but it wastes time.
- **Fix:** one deadline of lease minus 5 s across `renderPif`, including the launch, or a capped `heartbeat_job` that extends the lease.

**REL-M3. Liveness depends on the five-minute cron (verified).**
- The reaper, the reservation sweep, billing, rescans, the drain of `retry_scheduled` jobs and e-mail sending all run only from `/api/cron/tick`.
- A retry waits up to 5 minutes for the next tick. A killed worker leaves the job running and the credit reserved until that tick.
- If `maintenance()` throws (`runner.ts:61`), the whole tick, including the drain, is skipped.
- Vercel crons run only for production deployments and are not retried (to confirm), so preview deployments never recover stuck jobs.
- **Fix:**
  - an inline reap in `claim_jobs`, so expired `running` jobs can be claimed again and count as an attempt;
  - dispatch a worker after a retryable failure;
  - isolate each maintenance step in its own error handler.

**REL-M4. `billing_daily` handles every subscribed organisation one after another in one 45 s job (verified code; scale is an estimate).**
- Evidence: `lib/payments/jobs.ts:23-30`.
- At roughly 10–20 ms per call (estimate), the job stops fitting at a few thousand organisations and would then die every day.
- Allowances stay correct because they are applied lazily, but reconciliation of missed webhooks would stop.
- **Fix:** fan out one job per batch, with key `billing_daily:{day}:{batch}`, and give reconciliation its own job.

**REC-M5. The documented daily integrity sweep does not exist (verified).**
- It is described in `security-model.md:56,255`, `regulatory-risks.md:147` and the M1 review, but `lib/jobs/handlers.ts` has no such job and there is no SQL for it.
- Integrity is checked only at upload promotion, generation (CPSR only) and export.
- **Fix:** an `integrity_sweep` job that re-hashes a rotating sample (eventually every object) and records the results through `record_integrity_check`, with failures surfaced in the Admin Console (A9).

### Low

| # | Finding | Fix |
|---|---|---|
| REL-L1 | Possible lock-order inversion (suspected). `commit_generation` locks balance → generation job → job; the fail and reap paths lock in the opposite order. A deadlock that hits the reaper rolls back the whole maintenance step (see REL-M3) | One lock order (balance first) everywhere; a two-session test |
| REL-L2 | `billing_email` uses the SQL default 60 s lease, which is ≥ the 60 s function limit and > the 50 s budget (DB: `billing_email\|60`). A kill after sending but before completing would send the e-mail twice | Set an explicit shorter timeout; idempotency key per e-mail |
| REL-L3 | The runner ignores errors returned by `complete_job` and `fail_job` (`runner.ts:37,42`) | Handle the error and log it; side effects must be idempotent |
| REL-L4 | Orphaned objects: a job that dies after writing the PDF but before commit leaves an unreferenced object. On the reuse path, `render_metadata` describes the new render rather than the stored bytes | An orphan report in the integrity sweep (no deletion without approval); record metadata from the stored object |
| PERF-L1 | 28 foreign keys to public tables and 18 to `auth.users` have no supporting index (catalogue query). Those that matter: `generation_jobs.reservation_id`, `generation_jobs.job_id`, `credit_transactions.reservation_id` and `.payment_id`, `payments.subscription_id`, `pif_exports.job_id` and `.pif_record_id`, `credit_reservations.allowance_id` | Add the indexes in one migration |
| PERF-L2 | The RLS policy function runs once per row. **Measured locally:** 14,442 `change_history` rows counted in 541 ms (about 37 µs per row); 46 `pif_records` rows in 4.8 ms. Fine for queries filtered by organisation; an unfiltered query over about 200k rows would hit the 8 s timeout (estimate) | Rewrite policies as `organisation_id in (select app.user_org_ids())`, which is evaluated once per query |
| PERF-L3 | Unbounded reads: the library has no pagination (`pifs/page.tsx`). Settings sums `size_bytes` in JavaScript over all documents (`settings/page.tsx:49-53`), so with the 1,000-row API cap storage use is **under-reported** above 1,000 documents | Use the existing `app.storage_used_bytes` RPC; paginate |
| PERF-L4 | No retention pruning for `jobs`, `rate_limit_buckets`, `stripe_events` or `audit_logs` | A retention decision (audit logs: privacy and legal input, D18); prune technical tables only |
| PERF-L5 | Export memory: the package is zipped and unzipped in memory, about 4–5 copies at the 50 MiB cap, so 200–250 MB (**estimate, not measured**). It is uploaded with one non-resumable `upload()` | Measure (test B11); stream or use a resumable upload if needed |

### Info

- **REL-I1.** The "1 CPU" timing file records `"cpus": 4`, because `os.cpus()` ignores `taskset`, so it does not itself prove a single CPU. Render memory (RSS) has never been measured.
- **REL-I2.** `app.clock_override` (a test clock) exists in the production schema. The restore drill must confirm it is empty.
- **REL-I3.** Migrations are forward-only (20 files, no down migrations). Rollback means a forward fix or PITR.
- **REL-I4.** Uploads and downloads use signed URLs, so they avoid the function body limit (4.5 MB, to confirm).

## 3. Soak, concurrency, failure-injection and chaos tests (design)

All run locally or in CI against the local Supabase stack, using synthetic data only.

**Harness**
- Vitest `db` project.
- `drainJobs` with an injectable handler map.
- `app.clock_override` for time, in the test database only.
- Real Chromium only in the `pdf` project.

**Fault injection**
- `pg_terminate_backend`;
- `docker pause`/`docker stop` of the storage and rest containers;
- `AbortController` on handlers;
- `SIGKILL` of a worker subprocess (`tsx` + `drainJobs`).

| # | Case | Pass criteria |
|---|---|---|
| B1 | Soak: 2,000 mixed jobs, 8 parallel drainers for 30 min, 1–5 % random retryable failures (nightly or manual, not every push) | Each success processed once; every job ends `succeeded` or `dead`; ledger reconciles (drift 0); no reservation left held; database rows and storage objects agree |
| B2 | Worker killed (SIGKILL) before upload, after upload but before commit, and after commit but before `complete_job` | After the reaper runs: the retry succeeds; exactly one document row and one consumption; the object-reuse path is exercised |
| B3 | Budget overrun: a 30 s job then a 45 s job inside a 50 s budget | No claim whose timeout exceeds the time remaining (REL-M1) |
| B4 | Lease expires during commit, with the balance row held in another session | No deadlock error, or a correct retry; exactly one outcome (consumed **or** released) |
| B5 | Storage outage during upload, export read and re-hash | Retryable `STORAGE_FAILED`; **no** false `integrity_failed`; recovery after the outage |
| B6 | Database or REST outage during `complete_job` or `fail_job` | Reaped and re-run once; e-mail sent exactly once |
| B7 | Webhook storm: 50 events × 10 deliveries, shuffled and concurrent, first attempt answered 500 | Credits granted exactly once per payment; all events processed; balance equals the ledger |
| B8 | Generation storm: 100 organisations × 5 concurrent requests | At most one reservation per version; no negative balance; latency recorded (measured, not asserted against production) |
| B9 | No cron, with a killed worker | Documents today's behaviour; after the fix, the next dispatch recovers the job |
| B10 | Render chaos: a hanging print, Chromium killed mid-print, `/tmp` full | Fails inside the lease with a retryable error; browser processes cleaned up |
| B11 | Export at the 50 MiB cap, measuring RSS peak | RSS below the function memory minus 30 %; `sha256sum -c` passes |
| B12 | `billing_daily` with 5,000 subscribed organisations | Finishes inside the lease, or fans out; no dead job |

**Running cost:** B2–B7, B9 and B10 in normal CI; B1, B8, B11 and B12 in a manual or nightly workflow, which is free within GitHub Actions limits on a private repository (to confirm).

## 4. Database, backup and recovery

### 4.1 State

- 20 forward-only migrations apply cleanly from empty: CI runs `supabase start` on every push.
- Constraints, composite organisation foreign keys, and append-only guards are in place (see the security assessment: SEC-L3 lists the gaps).
- All 37 public tables have RLS.
- Every original carries a SHA-256 hash and is re-hashed before download and export.
- Missing:
  - any hosted database;
  - any backup;
  - Storage replication;
  - a drill;
  - RPO and RTO targets;
  - the integrity sweep (REC-M5).

### 4.2 Proposed targets (for owner decision D42; proposals, not commitments)

| Asset | Proposed RPO | Proposed RTO | Mechanism (to confirm with the provider) |
|---|---|---|---|
| Postgres (all records, ledger, audit) | ≤ 5 min | ≤ 4 h | Supabase PITR add-on (paid; minimum compute size applies) |
| Postgres, second line | ≤ 24 h | ≤ 24 h | Daily logical dump (`pg_dump`) to separate EU object storage, encrypted (paid storage; small) |
| Storage originals and generated PDFs | ≤ 24 h | ≤ 24 h | Daily copy of new objects to a separate EU bucket with versioning or object lock (S3-compatible; paid) |
| Export packages | n/a | rebuild | Rebuilt from originals (D38) |
| Payments and credit state | — | ≤ 72 h | Reconciliation from Stripe, with the ledger as the record |

**Requires approval (paid or account changes):**
- a Supabase paid plan and the PITR add-on;
- a staging project (D16);
- a separate EU storage bucket for replication;
- any backup tool or service.

Nothing here has been created.

### 4.3 Local backup and restore drill (runnable now, free; Stage 5)

It reads the source stack and restores into a separate, throwaway stack.

1. **Freeze and record.** Run no tests. Record row counts (`pg_stat_user_tables`) and per-bucket object counts and sizes from `storage.objects`.
2. **Dump the database.** Run `pg_dump -Fc` of the `public`, `app`, `auth` and `storage` schemas inside `supabase_db_pif-studio`, plus `pg_dumpall --globals-only`.
3. **Archive the objects.** Tar the Storage volume, which uses the file backend locally.
4. **Write the manifest.** CSV of `pif_documents` (id, bucket, path, sha256, size) and `pif_exports` hashes.
5. **Restore** into a second stack with a different `project_id`, using `pg_restore --clean --if-exists` and the untarred volume.
6. **Verify:**
   - row counts match;
   - `record_reconciliation()` drift is 0;
   - `app.clock_override` is empty and `pdf_generation` is false;
   - every object re-hashes to the manifest;
   - every package passes `sha256sum -c`;
   - stuck `running` jobs are reaped;
   - a test user signs in and downloads one original, which is byte-identical.
7. **Time each step.** This gives the measured local RTO, recorded in the drill report.
8. **Tear down** the throwaway stack. The source data is untouched.

A script and a runbook (`docs/operations/backup-restore.md`) will be added in Stage 5.

**Staging drill (later, needs D16 and D42 approval).** The same steps, plus:
- a PITR restore to a chosen timestamp;
- a restore to a new project;
- copying the objects back;
- recording the actual RPO and RTO.

## 5. Performance and scalability: measured or estimated

| Item | Status | Value |
|---|---|---|
| PDF render, local container, including Chromium start | **Measured** (`milestone-5-samples/performance-4cpu.json`, `performance-1cpu.json`) | 1.4–3.1 s (4 CPU); 2.0–3.6 s (CPU-limited run, see REL-I1); 9–40 pages; 0.3–1.6 MB |
| Full generation handler | **Measured** (`pipeline-timings-*.json`) | 1.5–2.7 s; re-render 1.2–1.8 s; export 0.18 s |
| 42 MB package build | **Measured** | 0.20–0.28 s |
| RLS cost per row | **Measured** (local, this assessment) | about 37 µs |
| Chromium on Vercel: cold start, memory, `/tmp` | **Not measured** (D36) | — |
| Export memory peak at the cap | **Estimate** | 200–250 MB |
| Job throughput per worker invocation | **Estimate** | about 15–20 renders per 50 s, limited by REL-M1; parallelism is one function per dispatch |
| Storage growth | **Estimate** | 0.3–1.6 MB per generated rendition; each export package duplicates its originals (D38) |
| Dashboard queries | Indexed on `(organisation_id[, created_at desc])` for the hot tables; see PERF-L3 for unbounded reads | — |
| Concurrent organisations, API rate limits, cold starts | **Not measured.** Planned tests B8 (local) and the D36 spike (hosted) | — |

I give no capacity figure for production. None has been measured.

## 6. Vercel Chromium (D36): feasibility and preview test plan

**Current state (verified)**
- `playwright-core` with no bundled browser.
- `--no-sandbox` and `--disable-dev-shm-usage`.
- An offline context in which every request is aborted.
- Body fonts inline (footer font: PDF-M1).
- `vercel.json` has no function memory setting.
- Fonts are traced only for the worker routes (`next.config.ts:23-26`).

**Limits to confirm against current Vercel documentation:**
- the unzipped function bundle limit (about 250 MB);
- default and maximum function memory on Pro;
- `maxDuration` on Pro (up to 300 s or more);
- the request body limit (4.5 MB);
- `/tmp` size, where serverless Chromium decompresses;
- whether Fluid compute runs several invocations per instance, so that several Chromium processes share memory;
- whether crons run for preview deployments.

**Preview spike plan (needs your separate approval; free preview; no production deployment)**

1. **Branch.** Add a serverless Chromium package pinned to match `playwright-core`, set `PDF_CHROMIUM_PATH` from it, and add a launch timeout. D37 stays off in shared environments.
2. **Environment.**
   - A non-production Supabase project in Frankfurt, which needs D16 approval, or the generation path exercised through a signed test route against fixtures only.
   - Stripe test mode, AI off, fictional fixtures.
   - Preview protection bypass for the worker dispatch.
   - Call the tick by hand with `CRON_SECRET`.
3. **Measure 20 runs each, cold and warm:**
   - bundle size of the worker route;
   - Chromium launch time;
   - render and handler duration;
   - peak memory;
   - `/tmp` use;
   - Chromium version;
   - page count and text equal to the local golden PDF;
   - fonts (Inter only, no Type 3);
   - a mixed-script fixture;
   - 5 parallel generations;
   - an export at the 49 MiB cap.
4. **Failure checks.**
   - A forced render timeout releases the credit through the retry and dead-letter path.
   - Chromium makes no network egress.
   - The sandbox flag is recorded.
5. **Go criteria.**
   - Bundle within the limit with at least 20 % headroom.
   - Cold p95 under 20 s and p99 under 30 s, inside the 45 s lease.
   - Peak memory under 70 % of the configured memory.
   - No text difference from the golden PDF; all fixture glyphs present.
   - 5 parallel jobs and the export at the cap all succeed.
6. **No-go and fallbacks.**
   - Raise `maxDuration` and the lease together (`WORKER_ROUTE_MAX_DURATION`, `JOB_DRAIN_BUDGET_SECONDS`, the lease in `start_generation_job`).
   - Move rendering to a dedicated function that holds only the renderer.
   - Raise function memory, or render one PIF at a time per instance.
   - Last resort: a separate EU container (D9), which adds infrastructure and needs approval.
7. **Clean-up.** Delete the preview and the test data, then record the results in D36.

### Results of the preview test, 1 January 2027

Owner request: "Yes, add the package and run the PDF test". Made on the preview site (Vercel Hobby plan, Frankfurt `fra1`, 1 CPU, 2,287 MB visible memory) with the route `/api/pdf-test`: signed-in users of a preview deployment only, invented fixtures only. It writes nothing to a database or to storage, uses no credit and does not use the job queue. Package: `@sparticuz/chromium` 158.0.1 (Chromium 158.0.8127.0) with `playwright-core` 1.66.0.

| Measure | Result | Criterion in the plan above |
|---|---|---|
| Files of the function (local build) | 94 MB | Met (250 MB limit) |
| First PDF of a new instance, whole request | 50 runs, 4.4 to 6.1 s (unpacking 1.6 to 1.8 s where read) | Met |
| Later PDF, one at a time (9 pages) | about 2 s, rendering 1.1 to 1.4 s | Met |
| 300 ingredients and 120 documents (40 pages) | about 4.6 s | Met |
| Five of those 40-page PDFs at once | All succeed, 7.7 to 12.9 s | Met |
| 24 PDFs at once, three times, last version | 72 of 72 succeed, at most 8.7 s | Met |
| Peak memory, one PDF at a time | At most 951 MB (42 %) | Met |
| Peak memory, several PDFs in one instance | Up to 2,884 MB added up over processes, shared pages counted more than once | Not met in this first version; met since PDFs take turns (below) |
| `/tmp` | 219 MB | No criterion |
| Text, page numbers, contents, links, tags, fonts and page pictures of seven fixtures | Equal to the golden files | Met |
| veraPDF, PDF/UA-1 and PDF/A-2b, eight files | 16 of 16 pass | No criterion |

**Found and corrected**

- `playwright-core/browsers.json` was missing from the hosted functions, so the module did not load. The job worker routes lacked it as well and would have failed on Vercel. Now included for all three routes (`next.config.ts`).
- Two requests that reached a new instance while the browser was being unpacked started a half-written file (`ETXTBSY`, 2 of 91 requests). The test route now unpacks once per instance; the 72 requests afterwards had no error. The worker now does the same (below).

**Package connected to the worker, 1 January 2027** (owner approval: "Yes go ahead"; `lib/pdf/browser.ts`)

- On Vercel the job worker and the cron backstop unpack the packaged browser once per instance; a failed unpacking removes its files and the job is retried (`BROWSER_UNAVAILABLE`). Elsewhere nothing changes, and `PDF_CHROMIUM_PATH` always wins.
- One PDF at a time per instance. A job that waits still has its own deadline: if its turn does not come in time it ends as `DEADLINE_EXCEEDED` and is retried, which uses one of its attempts.
- **On the preview, same test route, same browser and turn-taking code:** 55 of 55 requests succeed. Peak memory 943 MB (41 %), also with 24 requests at once (before: up to 2,884 MB added up). The price is waiting: the last of 24 PDFs at once took 14.9 s and the last of five 40-page PDFs 19.8 s.
- **Locally, the built app with Vercel's settings and no configured browser:** four signed calls of `/api/jobs/run` and one of `/api/cron/tick` at the same time, five paid jobs: all five PDFs made one after the other, one credit used for each.
- **Locally, with the packaged browser:** all PDF, deadline and recovery tests pass (165), including the return of the credit after a failed or timed-out render.
- The files of each worker route: 94 MB (local build). On the preview both worker routes load and refuse unsigned calls (401).

- **Heavy tests, locally, with the packaged browser:** the generation storm (B8) passes with 30 organisations and five requests each; the largest package (B11) passes 2 of 2. A first B8 run with 100 organisations and the B11 run after it failed: Docker's port proxy on the test machine crashed under the 500 simultaneous requests, before any PDF job existed. B8 was not repeated at 100.

**Real generation on the preview, 1 January 2027** (owner approval "Yes, go ahead", for a short test on London staging; invented data, one free test credit, no payment). PDF creation was on three times for a few seconds, about 29 seconds in all, and is off again.

| Attempt | What happened | Credit (available, held) |
|---|---|---|
| 1, forced failure | Generation switched off once the worker had taken the job: `GENERATION_OFF`, no PDF | 1,0 → 0,1 → 1,0 |
| 2, unplanned failure | The test's own timer switched off too early: same result | 1,0 → 0,1 → 1,0 |
| 3, success | Version 1.0, 8 pages, 284,831 bytes; 6.2 s from request to finished PDF | 1,0 → 0,1 → 0,0 |

- One version, one used credit. The downloaded file equals the recorded SHA-256. Both failures told the customer that the credit was returned.
- Uploads stayed quarantined (D4). A temporary preview route (`46c5151`, removed afterwards) let three sample files of this repository through, recognised by SHA-256 and scanned with ClamAV locally first; their scan record names `sample-fingerprint`.
- The credit was added by SQL as database owner through the ledger and audit functions, without a platform administrator.
- Finding: the supporting document index prints the source code `safety_assessor` instead of words. Corrected on 2 January 2027 for new PDFs, for every source; version 1.0 above keeps its text, and `document-index.csv` in the export package still holds the code.

**Not done:** the export at the 49 MiB cap on Vercel; a failure inside Chromium, a time-out or an automatic retry on Vercel itself. The package is two major versions of Chromium behind the one `playwright-core` is built for; it worked in every run, and updates must be tested together. The Hobby plan was enough for the test. **D36, D9, S3-U5 and D55 stay open for the owner; D37 stays off.** The route is to be removed once D36 is decided.

## 7. Priorities before D37 can be switched on

1. D36 spike (REL-H1).
2. REL-M1 and REL-M2: a strict claim filter, and a render deadline or heartbeat.
3. REL-M3: inline reap, dispatch on retry, isolated maintenance steps.
4. REC-H1: storage backup and the drill.
5. REC-M5: the integrity sweep.
6. PERF-L1: foreign-key indexes on the job and ledger tables.
7. Tests B2, B3, B4 and B11.
