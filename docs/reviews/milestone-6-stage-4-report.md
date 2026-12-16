# Milestone 6 Stage 4 — job reliability: implementation report

Status: implemented locally and in CI; awaiting owner review. Stage 4 stops here. No later stage or
milestone has been started.

Scope: the owner's Stage 4 authorisation (decisions D55–D58, five mandatory conditions, invariants
I1–I3), implemented as sub-stages 4.0–4.9 against the proposal
`docs/reviews/milestone-6-stage-4-proposal.md` (`800bf51`). Operating procedures:
`docs/operations/jobs.md`. Test locations: `docs/architecture/testing.md` ("Job reliability
scenarios").

## 1. Commits

| Sub-stage | Commit | Content |
|---|---|---|
| 4.0 | `ddac49d` | Test-only fault injection (`JOB_FAULTS`, refused in builds), chaos worker harness, `assertJobInvariants()` |
| 4.1 | `3a9b020` | Migration 2500: claim only jobs whose lease fits the remaining budget; 45 s lease ceiling |
| 4.2 | `2d2cf6c` | D55: one execution deadline per job (lease − margin) through renderer and export builder; `DEADLINE_EXCEEDED` |
| 4.3 | `2fd16f3` | Migration 2600: bounded inline reaping (10), queue health, recovery without cron or customer activity |
| 4.4 | `743d2ac`, `894a50f` | Migration 2700: one lock order (balance → generation job → job), D56, `LEASE_EXPIRED`, duplicate-output guards; e2e race fix |
| 4.5 | `4f9418a` | Migration 2800: D57 scan recovery, data-export dead letter, e-mail delivery record (condition 2) |
| 4.6 | `7d2d300` | Migration 2900: billing fan-out in batches of 50, lanes with ageing, render cap 3 (condition 4) |
| 4.7 | `513dd57`, `13f5b72`, `72ca6dd`, `0c1bad0` | B1–B12; manual soak workflow (D58); harness and test fixes found by CI and the soaks |
| 4.8 | `bb21779` | Documentation reconciled with the code; job queue runbook |
| 4.9 | `bf0e482`, `17253a8`, this commit | Migration 3000 (finding below: claim head-of-line block); full regression and this report |

## 2. CI runs

| Commit | Run | Result |
|---|---|---|
| `ddac49d` | 49734492574 | success |
| `3a9b020` | 49739850658 | success |
| `2d2cf6c` | 49743205867 | success |
| `2fd16f3` | 49745467174 | success |
| `743d2ac` | 49749539198 | failure: unrelated e2e organisation-switch race, fixed in `894a50f` |
| `894a50f` | 49751264421 | success |
| `4f9418a` | 49755107983 | success |
| `7d2d300` | 49760957158 | success |
| `513dd57` | 49765299290 | failure: B2's recovering worker processed a job other than the test's (another due job ahead of it, §7a); test fixed in `72ca6dd` |
| `72ca6dd` | 49766912461 | success |
| `bb21779` | 49769275037 | success |
| `0c1bad0` | 49772793533 | success |
| `bf0e482` | 49780583399 | failure: first version of migration 3000 over-locked candidates (§7a) |
| `17253a8` | 49782210932 | success (unit 371, database 444, e2e 28) |
| this report | see the commit's CI run | |

Each sub-stage started only after the previous one was green. The manual soak workflow
(`.github/workflows/soak.yml`) has **not** been run on GitHub: it consumes Actions minutes and D58
leaves running it to the owner. B1, B8, B11 and B12 were run at full size locally (§4).

## 3. Test counts

Final regression on a fresh `supabase db reset` (all 30 migrations applied, 3000 last):

| Check | Result |
|---|---|
| lint, typecheck, format | clean |
| unit | 371 passed (33 files) |
| database, storage, PDF | 444 passed (37 files, 313 s) |
| build | ok |
| `check-no-faults` | ok: 230 built server files, no fault-injection code |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| e2e (Playwright) | 28 passed |

Growth over Stage 4 (CI run 49731562780 on `800bf51` as the baseline): unit 342 → 371, database 363 → 444, e2e 28 → 28.

## 4. Scenarios B1–B12

| | Scenario | Where | Result |
|---|---|---|---|
| B1 | 30-minute soak, 2,000 mixed jobs in waves, 8 drainers, random retryable faults at 5 points | manual (local, full size) | **pass**. 2,046 jobs, all succeeded once (attempts 1: 1,999; 2: 43; 3: 4); 51 injected failures recovered; 0 crashed runs, 0 unreported; no ledger drift; invariants hold; peak RSS 209 MB |
| B2 | Worker SIGKILLed after render, after upload, after commit; upload killed after copy | CI | pass. One document, one consumption each; after-upload reuses the stored object; promotion audited once |
| B3 | 30 s and 45 s jobs in a 50 s budget | CI | pass. The 45 s job is not claimed with too little time left |
| B4 | Lease expiry during commit; 200 concurrent reap/fail/commit races | CI | pass. 0 deadlocks (65 before the fix), exactly one outcome per job, balances exact |
| B5 | Storage container stopped during generation, re-hash sweep and export | CI | pass. Retryable `STORAGE_FAILED`; sweep `unreadable 8, failed 0, missing 0`; no status change, no integrity audit; all complete once after restart |
| B6 | REST paused while the runner reports completion or failure | CI | pass. Held report lands once; nothing runs twice |
| B7 | Webhook storm, 50 events × 10 deliveries, first answered 500 | CI | pass. Statuses 450 × 200, 50 × 500; credits granted exactly once; 3.8 s |
| B8 | Generation storm, 100 organisations × 5 concurrent requests | manual (local, full size) | **pass**. 100 charged once; 388 `CLASSIFICATION_CHANGED`, 12 `in_progress`; 100 jobs, 100 documents; request p50 7.9 s, p95 8.1 s; render 111 s; peak RSS 230 MB |
| B9 | No cron, killed worker: the next dispatch recovers | CI | pass |
| B10 | Hanging print, Chromium killed mid-print, `/tmp` full | CI | pass. Each ends inside the lease, retryable; ENOSPC dead path releases the credit |
| B11 | Export at the size cap | manual (local) | pass. 44.58 MiB package, 16 files, `sha256sum -c` OK, 2.4 s, worker peak 428 MiB; over-cap fails `EXPORT_TOO_LARGE` once |
| B12 | Daily billing at 5,000 organisations | manual (local, stripe-mock) | pass. Plan 41 ms; 102 batches; batch p50 313 ms, p95 358 ms, max 628 ms (lease 45 s); every organisation topped up exactly once; second run grants nothing |

## 5. Invariants

`assertJobInvariants()` runs after every chaos and soak test.

- **I1 (no lost document):** held in every run. One false I1 report occurred during the first B8
  attempt: the local gateway's port proxy died, so every download failed and was reported as
  "missing" (800 rows; all 800 objects were present in `storage.objects`). The checker now consults
  the storage catalogue and fails with "storage unreachable" instead (`13f5b72`). The application's
  own integrity sweep already distinguished `unreadable` from `missing` (B5).
- **I2 (no duplicate final output):** held. At most one document per generation, each output
  referenced once.
- **I3 (correct credit balance):** held. `reconcile_balances()` returns no drift; consumptions equal
  succeeded charged generations; no reservation left held.

## 6. Migrations and rollback

| Migration | Rollback | Evidence |
|---|---|---|
| 2500 claim deadlines | `supabase/rollback/20261216002500_claim_deadlines.down.sql` | `claim-deadlines.test.ts` applies it and checks the previous functions |
| 2600 liveness, queue health | `…002600_liveness_queue_health.down.sql` | `liveness.test.ts` |
| 2700 lock order | `…002700_lock_order.down.sql` | `lock-order.test.ts`; the pre-fix race was reproduced with it applied |
| 2800 job kinds recovery | `…002800_job_kinds_recovery.down.sql` | `job-kinds.test.ts` (chain 2800 → 2700 → 2600) |
| 2900 billing fan-out, lanes | `…002900_billing_fanout_lanes.down.sql` | `lanes-billing.test.ts` |
| 3000 claim head-of-line | `…003000_claim_head_of_line.down.sql` | `claim-head-of-line.test.ts` (restores the 2900 `claim_jobs`) |

Every rollback test runs inside a transaction that is rolled back, so the shared database keeps
the current schema. All migrations apply on a fresh reset (§3). Each behaviour also has a feature
flag that restores the earlier behaviour without a migration (`docs/operations/jobs.md` §3), each
tested.

## 7. Permission matrix

- No new customer-facing table. The new table `app.email_deliveries` is in the non-exposed `app`
  schema.
- Every new or replaced public function (`claim_jobs` in 2500–3000, `reap_expired_leases`, `job_queue_health`,
  `plan_billing_batches`, `begin_email_delivery`, `mark_email_accepted`, `commit_generation`,
  `fail_job`, `release_reservation`, `sweep_expired_reservations`, `cancel_job`, `enqueue_job`):
  `EXECUTE` revoked from `PUBLIC`, granted to `service_role` only. Checked on the fresh database:
  `anon` and `authenticated` cannot execute any of them.
- The Stage 2 table matrix (`rls.test.ts`) and the SEC-L3/L4/L5 guards pass unchanged. RLS unchanged.

## 7a. Finding during the 4.9 regression: claim head-of-line block (migration 3000)

While checking the B2 CI failure with a planted, unrelated due `pif_generation` job, the B2 test as
committed in `513dd57` failed locally with `processed 0`: the recovering worker claimed nothing
although its own job was due. The cause was in `claim_jobs` (since migration 2700):

- each candidate used one slot of the limit **before** the check whether a `pif_generation` job's
  generation record could be locked. With limit 1, a generation whose record was locked by a
  commit in progress made the claim return nothing, so the drain stopped early;
- a `pif_generation` job with no generation record was skipped for ever. Once promoted into the
  first lane by age (120 s) it would take every claim's only slot and **stop the whole queue**. The
  request functions always create both rows and the generation row references the job, so only a
  coding error (e.g. `enqueue_job` with this kind) could create one; none exist;
- a `generation_job_id` that is not a UUID made the claim query fail for every caller.

Tests first (`tests/integration/jobs/claim-head-of-line.test.ts`): on 2900, 5 of 6 failed (every claim returned nothing; only the privilege check passed). The malformed-id case was added with the fix. The fix:
- a skipped generation uses no slot: the claim makes up to 5 passes, each locking only as many rows
  as it still needs, and remembers the jobs it skipped;
- a job without a generation record is dead-lettered as `INVALID_PAYLOAD`. It has no reservation,
  so no credit is touched;
- the id is read defensively.

Order, lanes, ageing, the budget filter and the lock order are unchanged. EXPLAIN at 5,000 due jobs (a third of them
`pif_generation` with no generation record), in a rolled-back transaction: Index Scan `jobs_due_idx`
→ Sort → LockRows → Limit 1, 37 ms. `claim_jobs` with limit 1 took 24 ms. With limit 3 it took
45 ms: it met one orphan, dead-lettered it and still returned 3 jobs in a further pass (dead 1,
running 4, queued 4,995).

The first version (`bf0e482`) looked 20 candidates past the limit in one pass. PL/pgSQL fetches loop
rows in batches, so each worker locked about 10 due rows while claiming 3, and concurrent workers
skipped them. The existing test "concurrent workers never claim the same job twice" caught it (9 of
10 claimed, locally and in CI run 49780583399). `17253a8` locks only what is still needed; the
migration had never been applied outside local and CI databases, so it was revised in place.
Rollback restores the 2900 function. With the planted job, the fixed B2 test passes. Whether this
bug or another leftover job caused the original CI failure cannot be told from the CI log (it showed
`processed 1, succeeded 0`, i.e. a different job was claimed). The B2 fix makes the test
independent of either cause.

## 8. Deadlock and concurrency (condition 3)

- The test came first. Before the fix, three two-session tests ended in `40P01` (dead-letter path,
  cron reaper, inline reaper), and 200 concurrent races produced 65 deadlocks.
- After migration 2700, every path takes balance → generation job → job. 200 races run in about 9 s
  with 0 errors; committed and failed-first outcomes add up, balances equal the expected value, no
  held reservation, no duplicate document.
- Paths audited: `commit_generation`, `fail_job`, both reapers, `cancel_job`, `requeue_job`,
  `release_reservation`, `sweep_expired_reservations`, `claim_jobs`, `on_job_dead`, the request
  functions.
- D56: release is refused with `RESERVATION_IN_USE` while the generation's job is queued or running.
  The dead-letter path still releases.
- `commit_generation` refuses an expired lease that was not reaped yet (`LEASE_EXPIRED`, retryable).

## 9. Billing fairness and batches (condition 4)

- `billing_daily` plans deterministic batches of 50 organisations (`plan_billing_batches`,
  idempotent per day, size 1–500 enforced). Allowance, reconciliation and ledger checks run as
  separate jobs.
- Lanes: billing and e-mail → documents → rendering, with promotion after 120 s.
  `JOB_RENDER_CAP` = 3 rendering jobs per drain while other kinds are due.
- Fairness was tested on a test clock, with no wall-clock assertions. In 30 saturated steps of
  capacity 3: billing 73 claimed (max wait 60 s), rendering 17 (max wait 130 s, first at the first
  promotion). Overall 90 billing and 30 rendering, 0 left. A new billing job is claimed next even
  with 200 renders queued.
- Overlapping and repeated reconcile batches apply each payment once.
- B12: 5,000 organisations in 102 batches, each well inside its lease.

## 10. Queue health

`job_queue_health` (service role, read-only, no content keys) reports:
- the oldest due job per kind;
- running jobs past their lease;
- retries and dead jobs in the last 24 hours;
- reservations held over 30 minutes;
- uploads waiting for a scanner longer than 7 days (D57).

The cron tick logs warning codes for each section. There is no paid alerting (D47) and no Admin
Console yet. Manual recovery (condition 5) is through `requeue_job` and `cancel_job`: platform
admin, reason, audit row with the job id, credit effect limited to the job's one reservation, no
document changes. The future console must call the same functions.

## 11. Storage and SHA-256 integrity

- Outputs use deterministic paths per generation job. A rerun reuses an object whose SHA-256
  matches and never overwrites one that differs (B2 after-upload: `reused_object`).
- Uploads are promoted exactly once after a crash (B2 upload variant).
- Outages are retryable and never reported as corruption (B5). One finding was fixed: export reads
  that failed with a storage error were `UNEXPECTED`; they are now `STORAGE_FAILED`.
- Export packages verify with `sha256sum -c` (B11); originals are byte-identical.
- No CPSR or original was modified, moved or deleted. Quarantined files are kept while waiting for a
  scanner (D57), with their bytes verified unchanged.

## 12. Performance

| Measure | Value |
|---|---|
| Claim at 5,000 due jobs | 2900: Bitmap Index Scan `jobs_due_idx`, 27.5 ms, call 11.6 ms; 3000: Index Scan `jobs_due_idx` + Sort, 37 ms; call 24 ms (limit 1), 45 ms (limit 3, one orphan dead-lettered on the way) |
| Reaper at 5,000 finished + 50 running | Index Scan `jobs_running_lease_idx`, 0.045 ms |
| Billing batch of 50 organisations | p50 313 ms, p95 358 ms, max 628 ms |
| Export at 44.58 MiB | 2.4 s, worker peak 428 MiB |
| Generation storm (500 requests) | request p50 7.9 s; 100 renders in 111 s; peak 230 MB |
| Webhook storm (500 deliveries) | 3.8 s |

These are local figures (16 GB container, local Supabase). Hosted Chromium memory and cold starts
remain unmeasured (D36, out of scope).

## 13. Limitations

1. **E-mail is at-least-once.** A worker that dies between the provider accepting a message and the
   record being written sends again and flags `possible_duplicate`. No real provider is connected.
   Resend's idempotency key was checked in its documentation but not integrated (paid service, needs
   approval).
2. **Orphaned Chromium after SIGKILL (local only).** A SIGKILLed worker leaves its Chromium children
   running locally. On Vercel the sandbox ends with the invocation. The chaos tests count Chromium
   processes before and after.
3. **No jitter in backoff.** Many jobs failing together retry together. The cap is 900 s and lanes
   limit the effect.
4. **Inline reaping is bounded to 10 per claim.** A larger backlog of expired leases is cleared over
   several claims or by the tick.
5. **Fairness is proven on a test clock**, not under real hosted timing.
6. **B1's mix contains few generations** (3). Generation under load is covered by B8. The soak
   workflow has not been run on GitHub.
7. **No alerting or Admin Console.** Operators read queue health and call the recovery functions
   directly (runbook).
8. **Local environment.** Docker's userland port proxy for the gateway exited under soak load. The
   soaks ran with `--userland-proxy=false`. This is a sandbox issue, not an application one, but it
   shows the harness must tell outages from corruption (fixed, §5).
9. A one-off chaos kill reported `signal null` twice right after 4.1. It was not reproduced in later
   runs; a diagnostic is in place.
10. Pre-existing: `known_stripe_payments` does not mark sessions as known after a reconcile apply.
    Balances are correct (asserted); recorded for review.

## 14. Deviations from the proposal

1. `JOB_DRAIN_BUDGET_SECONDS` default 50 → 55. With a 5 s margin, a 50 s budget never admitted a
   45 s job. The lease still ends before the route's 60 s `maxDuration`; a regression test was
   added.
2. `billing_email` got an explicit 30 s timeout (condition 2).
3. Jobs found by the inline reaper are due immediately; the cron reaper keeps backoff.
4. The first D56 version checked the generation row instead of the queue job and broke the
   lost-job sweep. It was corrected before commit.
5. Export read failures now report `STORAGE_FAILED` (B5 finding).
6. Migration 3000 was not in the proposal. It fixes a defect found during the 4.9 regression in
   code that Stage 4 introduced (§7a).
7. Test fixes from CI and the soaks:
   - B2 now reaps explicitly and claims its own job; inline-reap recovery stays covered by B9.
   - B1's timeout now covers its duration.
   - The invariant checker no longer reports outages as missing objects.

## 15. Restrictions confirmed

- **D37:** `pdf_generation` is off in the database after every run. It was switched on only inside
  the local test database by tests and soaks, then off again.
- **AI and payments:** no real AI calls. Stripe in test mode and stripe-mock only; no live keys.
- **Infrastructure and services:** no hosted Supabase or Vercel change, no deployment or preview, no
  paid service, no external queue, no permanent worker.
- **Business rules:** no change to pricing, credits, subscriptions, billing eligibility, regulatory
  rules or the CPSR workflow. No diff since `800bf51` in pricing, tax, regulatory, credit, AI or
  template code.
- **Data:** synthetic data only; no original document modified or deleted; no data deleted during
  recovery.
- **Scope:** Admin Console, landing page, mobile, D36 and D47 not started.

CI for this report's commit runs on push; the last code commit (`17253a8`) is green in run 49782210932.

## Outstanding risks for the owner

- Run the manual soak workflow once on GitHub if CI-hosted evidence for B1, B8, B11 and B12 is
  wanted (about 45–50 runner minutes for a full run).
- Approve or decline a real e-mail provider (at-least-once remains until then).
- D36 (hosted Chromium) and D47 (alerting) stay open; queue health is log-only until D47.
