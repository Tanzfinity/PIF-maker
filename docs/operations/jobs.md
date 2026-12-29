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
| Dispatch after enqueue | `dispatchWorker()` calls `/api/jobs/run` once (generation, uploads, dashboard actions). On a protected preview deployment see `staging-background-work.md`. |
| Every claim | `claim_jobs` first tries to reap up to 10 expired leases (flag `inline_reap`), so an ordinary drain normally recovers abandoned work without the cron. See 'When one job cannot be recovered' below. |
| Cron tick (`*/5`, `/api/cron/tick`) | Reaps leases, sweeps expired reservations, plans the daily billing and integrity jobs, re-queues uploads waiting for a scanner, drains, and reads queue health. |

Recovery is therefore designed not to depend on a customer coming back. A stale worker that wakes
after its lease expired cannot commit: completion and `commit_generation` check the lease token and expiry (`STALE_LEASE`,
`LEASE_EXPIRED`), so a job is
never recovered twice.

**When one job cannot be recovered (R-1, migration 3920).** Each expired job, and each expired
reservation in the sweep, is handled on its own. What happens depends on the error:

| Cause | Effect | What to do |
|---|---|---|
| Genuine `LOT_DRIFT` (`PL001`) | **Approved behaviour** (D-R3-3, Option A): the whole pass, and in `claim_jobs` the claim, stops for every organisation, and nothing is changed | Incident procedure in `docs/operations/credit-lots.md` |
| Database-wide faults (missing function, permission, disk, timeout) and any unknown error | The whole pass stops and no job is ended | Fix the cause; the next pass continues |
| Lock conflicts | The job is skipped, without using an attempt | Nothing; a later pass takes it |
| The job's own data: an unreadable id, a missing balance row, another refused credit release, or a named record that does not belong to the job | Only that job is ended (`dead`, `RECOVERY_FAILED`) and recorded in `app.job_recovery_failures`. The others continue | The procedure below |

Before recovery changes anything, it checks that the generation, PDF export or data request named by the
payload belongs to the job (owner decision, Option A of 23 December 2026). If it does not, the record is not
touched and the job is recorded with the code `JT001`.

**A held credit stays held.** The generation stays open, so the customer sees it as in progress and cannot
repeat it without a credit. The sweep returns the credit once, after the reservation expires (normally about
30 minutes), and closes the generation. If the sweep cannot return it, the reservation is recorded and tried
again on every sweep.

**Procedure for `RECOVERY_FAILURES`:**

1. Read the entry in the health report: type, id, kind, code, count and times. It holds no messages or content.
2. Find the cause. `22P02` is an unreadable id; `JT001` a missing record or one that is not this job's; `P0002` a
   missing row, such as the credit balance; `P0001` a refused credit operation. Do not change credit rows by hand;
   report those to the owner.
3. For a job, compare its payload with the real link (`generation_jobs.job_id` or `pif_exports.job_id`) and its
   organisation. Never requeue it with a damaged payload: `requeue_job`, `cancel_job`, `claim_jobs` and a worker's own
   failure report still find the record from the payload and do not make the ownership check.
4. Then, by kind:

| Kind | What to do |
|---|---|
| PDF export (`pif_export`) | **Do not requeue or correct it.** The export is already marked failed, so a requeued job ends without building a package. The customer requests the export again |
| Data export (`data_export`) | **Do not requeue or correct it.** The customer requests the export again, but only after the old request is closed (below) |
| Generation (`pif_generation`) | Leave the job ended. The sweep returns a held credit and closes the generation; the customer can then generate again. **Requeue is not available while final PDF generation is switched off** (`pdf_generation`, D37): `requeue_job` refuses with `GENERATION_UNAVAILABLE`. Once it is on, a requeue is possible only after the payload is corrected (below), and since migration 3930 only for a generation that needs no new credit |
| Any other kind | Leave the job ended and report it to the owner |

**Closing the request of an isolated data export.** `data_requests` has no link to the job, so isolation leaves the
request open, and a new one is refused with `ALREADY_REQUESTED`. The job's `idempotency_key` is
`data_export:<request id>`. Check that this request has the job's organisation, the kind `data_export` and the status
`received` or `processing`: the function does not check these, and would also overwrite a completed request. Then call
`record_export_result(<request id>, false, null, null, null, 'RECOVERY_FAILED', null)`. It marks the request failed and
writes an audit row. This is a service operation, not a customer or administrator action, and needs the owner's
approval for that request.

**Correcting a damaged payload.** Generation jobs only, and only to requeue one:

- **Who:** nobody has a standing permission. The owner approves each correction in writing, for one named job. No
  application role, platform administrator or staff function can change a payload; only the database owner credential can.
- **What:** only `payload` of that one job, while it is `dead` with `RECOVERY_FAILED`. The new value is
  `{"generation_job_id": "<id>"}`, where the id comes from the `generation_jobs` row whose `job_id` is this job and whose
  organisation is the job's. If there is not exactly one such row, do not correct the job.
- **How:** in one transaction, check these conditions, update exactly one row, read it back, then commit. Do not change
  any other column or table, and never a credit row.
- **Record:** the job id, the new generation id, the reason, the owner's approval and the date, in the incident record.
  Do not copy the old payload; it can hold customer text.
- **Then:** an administrator requeues it with `requeue_job` and the incident reference.

Do not call `release_reservation` by hand for such a job: it returns the credit but does not close the generation,
which then stays "in progress". Since migration 3930 that blocks every new version of the **whole PIF**, and there is no
staff remedy (C-4 closes free attempts only). Let the sweep return the credit; it closes the generation too. The same can remain if
a generation is not linked to the credit held for its version (`reservation_id` empty). No current code path creates
that state; report it.

Not covered by R-1 (Q5): `claim_jobs` ends a *queued* generation job with an unreadable id as `INVALID_PAYLOAD`, but
leaves a generation without a held credit open. Since migration 3930 the customer's next request for a new version
closes such a free attempt first (C-4). A *new copy* left open in this way is not closed: later copies of that version
answer "in progress"; new versions of the PIF still work.

## 2. Queue health

`public.job_queue_health(p_scan_review_days)` (service role only, read-only). The tick logs a
warning code for each non-empty section:

| Section | Warning | Meaning | First action |
|---|---|---|---|
| `oldest_due` older than 600 s | `QUEUE_BACKLOG` | Due work is not being drained. | Check that the cron tick runs and that `/api/jobs/run` answers; drain once by calling the tick. |
| `running_past_lease` | `LEASE_OVERDUE` | A lease expired and nothing has reaped it yet. | The next successful claim or tick reaps it. If it persists, check that the tick runs, then look in the logs for `claim_failed` and for `tick_step_failed` with step `reaped`: `PL001` (`LOT_DRIFT`) or a database-wide fault may be stopping every pass (§1). For `PL001` follow the incident procedure in `docs/operations/credit-lots.md`. Do not edit job or credit rows by hand. |
| `dead_24h` | `JOBS_DEAD_24H` | Jobs that used up their attempts or failed permanently. | Read the error code; see §4. `INVALID_PAYLOAD` on a `pif_generation` job with no generation record means code enqueued it wrongly: fix the code; do not requeue. |
| `held_reservations_over_30m` | `RESERVATIONS_HELD_30M` | A credit reservation is held longer than expected. | If its job is queued or running, wait (D56 refuses release); otherwise the reservation sweep releases it. |
| `awaiting_scan_over_review` | `SCAN_REVIEW_DUE` | An upload has waited more than `SCAN_REVIEW_DAYS` (7) for a scanner (D57). | Check the scanner; the file stays in quarantine and the customer sees "waiting for a malware scan". |
| `recovery_failures` | `RECOVERY_FAILURES` | Credits that the sweep could not return (first, however old, while held) and jobs that recovery ended in the last 24 hours. At most 50 entries. | The procedure in §1. |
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
| `plan_changes` | Customers cannot request, replace, withdraw or confirm plan changes (Stage 7.4b). System paths (acceptance, release, resolver, sweep, staff) keep working. **Off; turning it on needs owner authorisation, V1 and acceptance.** |

`JOB_RENDER_CAP` (default 3) limits rendering jobs per drain while other kinds are due.

## 4. Manual recovery (condition 5)

Two operations exist. Both require a platform administrator (else `FORBIDDEN`), a reason of at
least 3 characters (else `REASON_REQUIRED`), take the job lock in the standard order (balance,
generation job, job) and write an audit row that names the job id, its kind and the reason.

| Operation | Allowed from | Effect | Audit |
|---|---|---|---|
| `public.requeue_job(job, reason)` (before 3880: `(job, admin, reason)`) | `dead`, `cancelled` | Back to `queued` with a fresh attempt budget. For a `pif_generation` that the customer confirmed for a credit, and whose reservation was released, it tried to re-hold **one** credit before migration 3930. Since 3930 this is refused with `ATTEMPT_IDENTITY` and nothing changes: a new credit needs the customer's new confirmation (WP3, C-2). | `job.requeued` |
| `public.cancel_job(job, reason)` (before 3880: `(job, admin, reason)`) | `queued`, `retry_scheduled` | Ends the job through the dead-letter path, which releases a held reservation and marks the generation or export failed. A running job cannot be cancelled; wait for it or for its lease to expire. | `job.cancelled` |

**Since migration 3880 (N10-1; accepted in the implementation baseline, not applied to any hosted database):** the administrator is not an
argument. The call must come from a signed-in platform administrator through the Data API, with a
live `aal2` session verified with the administrator's **pinned** TOTP factor; otherwise `42501
FORBIDDEN: platform admin required`. The service-role key cannot call these operations. Each call
writes one `admin.privileged_call` audit row besides the business row. A call that waits more than
8 s for a lock fails with no change (retry). There is no Admin Console yet; the database owner can
run the unchanged bodies (`app.requeue_job_gate_impl`, `app.cancel_job_impl`) with the old
arguments, which is an owner credential operation outside the application.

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
| Generation dead, whatever the reason | **Do not requeue** (WP2 closure: not authorised for use with generation switched on). Ask the customer to generate again from the review step | The customer sees the kind of credit and confirms again; one credit is used, when the PDF is stored. |
| A paid generation whose credit was returned is requeued anyway | Migration 3930 refuses it if it would need a new credit | Refused, normally with `ATTEMPT_IDENTITY` (or `INSUFFICIENT_CREDITS` first); nothing changes, the job stays dead and no credit is taken. Every case: specification §11 of `docs/specifications/permanent-charging-safeguards-specification.md`. |
| PDF export or data export dead | Do not requeue | The export or request is already closed as failed, so a requeued job builds nothing. The customer requests it again, and a new package is built from the unchanged originals. A data export ended by recovery (`RECOVERY_FAILED`) needs its request closed first (§1). |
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

## 5a. Subscription change reviews (Stage 7.4a)

A subscription whose terms were changed in Stripe (plan, price, interval, credits or billing
anchor) is **held**: its stored terms stay, and it receives no new period's credits until staff
resolve the change. Customers are not notified automatically (D78, the general billing notification policy, is open); contact them manually.

1. List open changes (service role): `select * from public.pending_subscription_changes();`
   (or with an organisation id). Each row names the field, the stored and the reported value, and
   the Stripe price.
2. Check the subscription in the Stripe Dashboard (**test mode**). Then do one of:
   - put Stripe back to the stored price and anchor, and resolve as `stripe_reverted`;
   - cancel the subscription in Stripe (refund under the provisional rules, D6), and resolve as
     `subscription_ended`;
   - **anchor changes only (D76-A):** keep the stored calendar, and resolve as
     `stored_terms_kept`. That difference is never raised again.
   Accepting a new plan, interval or credit quantity is plan switching (Stage 7.4b) and is not
   possible.
3. Resolve each change: `select public.resolve_subscription_change('<change id>',
   '<outcome>', '<note>');` as a signed-in platform administrator with a pinned `aal2` session
   (migration 3880; before it the administrator id was the second argument). The resolution is append-only, audited
   (`billing.subscription_change_resolved`) and changes no subscription field. If the difference
   is still present after `stripe_reverted`, the next read raises a new review.
4. Non-standard payments (`payments.billing_class = 'non_standard'`) need no resolution. Each has
   one `billing.non_standard_invoice` audit row (target: the payment id; invoice id and reason)
   and one review, recorded as for every reviewed invoice before 7.4a: the webhook event's
   `billing.review_required` row (target table `stripe_events`), or, when reconciliation finds it,
   the reconciliation review keyed by the invoice id. Credits are never adjusted automatically;
   compensation, if any, goes through `admin_adjust_credits` (reason required).
5. The daily `billing_subscription_check` jobs list their failures (Stripe id and error code) in
   the job result. A repeated failure for one subscription usually means it no longer exists in
   Stripe; check it there.

## 5b. Plan changes at renewal (Stage 7.4b; switch `plan_changes` off)

Job kinds (billing lane 0, 45 s, three attempts):

| Kind | Key | Does |
|---|---|---|
| `billing_schedule_release` | `schedule_release:<request>` | Releases the schedule its request still owns (after acceptance or a system withdrawal) and confirms the release. Ownership ended → done, no Stripe call |
| `billing_plan_change_resolve` | `plan_change_resolve:<request>` | Settles a `pending` request after a crash or timeout; adopts a schedule only after every check, otherwise fails closed (stays `pending`, one review) |
| `billing_plan_change_sweep` | `plan_change_sweep:<YYYY-MM-DD>:<HH>` | Hourly, from the five-minute tick: stalls requests unaccepted 24 h after renewal, reconciliation R, resolver for old `pending` rows, release confirmation |

Staff alerts (`billing_review_alert`, one per object): acceptance mismatch, `stalled`, foreign
schedule, resolver fail-closed (`plan_change_requests:<id>:resolve`), dead release job
(`plan_change_requests:<id>:release`). Customer plan-change e-mails are not sent (D78); the
credits page is the customer's record.

1. **Stalled request** (Stripe did not apply the change at renewal; the 7.4a hold usually applies
   too). Check the subscription and schedule in the Stripe Dashboard (**test mode**), resolve the
   7.4a change as in §5a, then close the request:
   `select public.resolve_stalled_plan_change('<request>', '<note>');` as a signed-in platform
   administrator with a pinned `aal2` session. Since migration 3880 (N10-1, accepted in the
   implementation baseline; not applied to any hosted database) the administrator comes from the
   verified session; before it the id was supplied
   by the caller and MFA was not checked in the database (N10, production blocker).
2. **Dead release job.** New plan changes for that subscription stay refused until the release is
   confirmed. Check the schedule in Stripe; Stripe releases it at the following renewal, and the
   `released` event or the next sweep then confirms it. Do not release real schedules by hand
   without authorisation (gate G-3).
3. **Resolver review** (a `pending` request that could not be settled). It stays `pending` and
   blocks new requests for that subscription. Inspect the candidate schedules in Stripe; do not
   delete records. A fix needs a reviewed procedure; none is automated.

## 6. Things to check after an incident

1. `job_queue_health` sections are empty or explained.
2. `reconcile_balances()` reports no drift (`credit.reconciliation_drift` audit rows).
3. The integrity sweep reports no `failed` or `missing` objects; `unreadable` alone means storage
   was unreachable and is retried, it is not corruption.
