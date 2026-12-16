# Operating the job queue

Status: Milestone 6 Stage 4. This runbook is for the local and test environments that exist today.
There is no hosted deployment, no paid alerting (D47 open) and no Platform Admin Console yet; every
operation below is a database function that the future console must call unchanged (condition 5).

Background: `docs/architecture/overview.md` ("Background jobs"), the decisions D55–D58
(`docs/decisions/0001-open-decisions.md`) and the Stage 4 report
(`docs/reviews/milestone-6-stage-4-report.md`).

## 1. How work gets done without a permanent worker

| Trigger | What it does |
|---|---|
| Dispatch after enqueue | `dispatchWorker()` calls `/api/jobs/run` once (generation, uploads, dashboard actions). |
| Every claim | `claim_jobs` first reaps up to 10 expired leases (flag `inline_reap`), so any drain recovers abandoned work. |
| Cron tick (`*/5`, `/api/cron/tick`) | Reaps leases, sweeps expired reservations, plans the daily billing and integrity jobs, re-queues uploads waiting for a scanner, drains, and reads queue health. |

Recovery therefore does not depend on a customer coming back. A stale worker that wakes after its
lease expired cannot commit: completion and `commit_generation` check the lease token and expiry (`STALE_LEASE`,
`LEASE_EXPIRED`), so a job is
never recovered twice.

## 2. Queue health

`public.job_queue_health(p_scan_review_days)` (service role only, read-only). The tick logs a
warning code for each non-empty section:

| Section | Warning | Meaning | First action |
|---|---|---|---|
| `oldest_due` older than 600 s | `QUEUE_BACKLOG` | Due work is not being drained. | Check that the cron tick runs and that `/api/jobs/run` answers; drain once by calling the tick. |
| `running_past_lease` | `LEASE_OVERDUE` | A lease expired and nothing has reaped it yet. | The next claim or tick reaps it; if it persists, check the tick. |
| `dead_24h` | `JOBS_DEAD_24H` | Jobs that used up their attempts or failed permanently. | Read the error code; see §4. `INVALID_PAYLOAD` on a `pif_generation` job with no generation record means code enqueued it wrongly: fix the code; do not requeue. |
| `held_reservations_over_30m` | `RESERVATIONS_HELD_30M` | A credit reservation is held longer than expected. | If its job is queued or running, wait (D56 refuses release); otherwise the reservation sweep releases it. |
| `awaiting_scan_over_review` | `SCAN_REVIEW_DUE` | An upload has waited more than `SCAN_REVIEW_DAYS` (7) for a scanner (D57). | Check the scanner; the file stays in quarantine and the customer sees "waiting for a malware scan". |
| `retried_24h` | none | Retry counts per kind and code, for trends. | None. |

## 3. Switches (rollback without a migration)

Each Stage 4 behaviour has a row in `app.feature_flags`. Turning one off restores the earlier
behaviour; this is a database update that needs the same approval as any production change.

| Flag | Off means |
|---|---|
| `strict_claim_filter` | `claim_jobs` ignores the caller's remaining budget. |
| `inline_reap` | Leases are reaped only by the tick. |
| `job_lanes` | Due order instead of billing, documents, rendering lanes with ageing (120 s). |
| `billing_fanout` | One `billing_daily` job does all billing instead of batches of 50. |
| `pdf_generation` | Final generation is refused. **Stays off in every non-test environment (D37).** |

`JOB_RENDER_CAP` (default 3) limits rendering jobs per drain while other kinds are due.

## 4. Manual recovery (condition 5)

Two operations exist. Both require a platform administrator (else `FORBIDDEN`), a reason of at
least 3 characters (else `REASON_REQUIRED`), take the job lock in the standard order (balance,
generation job, job) and write an audit row that names the job id, its kind and the reason.

| Operation | Allowed from | Effect | Audit |
|---|---|---|---|
| `public.requeue_job(job, admin, reason)` | `dead`, `cancelled` | Back to `queued` with a fresh attempt budget. For a `pif_generation` that the customer confirmed for a credit, and whose reservation was released, it re-holds **one** credit through the normal `hold_credit` rules (`INSUFFICIENT_CREDITS` if none is available; nothing changes then). | `job.requeued` |
| `public.cancel_job(job, admin, reason)` | `queued`, `retry_scheduled` | Ends the job through the dead-letter path, which releases a held reservation and marks the generation or export failed. A running job cannot be cancelled; wait for it or for its lease to expire. | `job.cancelled` |

What these operations never do:

- change a credit balance other than holding or releasing the one reservation of that job (no
  grant, no refund, no adjustment: those stay with the audited credit adjustment function);
- delete, move or rewrite any document, CPSR or generated PDF (outputs are written only by the
  job handler, with deterministic paths and SHA-256 checks; a re-run reuses an object that already
  matches and never overwrites one that differs);
- touch another organisation's data.

Expected outcomes:

| Situation | Action | Outcome |
|---|---|---|
| Generation dead on `DEADLINE_EXCEEDED` or `STORAGE_FAILED` after an outage | `requeue_job` with the incident reference | The PDF is produced once; one credit is consumed at commit. |
| Generation dead and the customer has no credit left | `requeue_job` | `INSUFFICIENT_CREDITS`; the job stays dead; the customer can buy credits and generate again. |
| Export or data export dead | `requeue_job` | A new package is built from the originals; no original changes. |
| Scan dead on scanner errors | Nothing | The daily rescan queues it again with a fresh budget (D57); after 7 days it shows in queue health. |
| A queued job that must not run (e.g. created by mistake) | `cancel_job` | Ends as cancelled; a held credit is released. |

The future Admin Console must call these same functions; it must not update `jobs`, reservations
or balances directly.

## 5. Billing e-mail

Billing e-mails are sent at least once, not exactly once. The delivery key is deterministic and the
send is recorded in `app.email_deliveries`; if a worker dies between the provider accepting a
message and the record being written, the retry sends again and marks the row
`possible_duplicate`. No real provider is connected (local mailbox only); adding one needs owner
approval and a check of its idempotency guarantees.

## 6. Things to check after an incident

1. `job_queue_health` sections are empty or explained.
2. `reconcile_balances()` reports no drift (`credit.reconciliation_drift` audit rows).
3. The integrity sweep reports no `failed` or `missing` objects; `unreadable` alone means storage
   was unreachable and is retried, it is not corruption.
