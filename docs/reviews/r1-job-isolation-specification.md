# R-1 job isolation: implementation specification

**Status:** proposal for owner review, 23 December 2026. Not approved and not implemented.
**Milestone:** Reliable Core Workflow, PR 1 of 4.
**Code read:** branch `work/ai-policy-adr-0003-amendment-1` at `746d74f`. Nothing was run on a database for this document; every statement about the code comes from reading it.
**Short names:** "M2700" means the migration whose number ends in 2700.

## Summary

Today one bad background job can stop work for every customer. The fix handles each job on its own:

- A job with an error of its own is ended, recorded safely, and never blocks the queue again.
- Healthy jobs continue in the same pass.
- Credit-lot drift (`PL001`) still stops everything, exactly as approved.
- A held credit is never lost, returned twice, or bypassed by a free retry.

It needs one database migration and a small change to the queue health report. The job runner does not change.

---

## 1. Current failure mechanism

### 1.1 The path

1. Every claim starts by recovering up to 10 expired jobs: `claim_jobs` (M3000, line 36) calls `app.reap_expired_leases_bounded(10)`.
2. That function (M2700, line 97) loops over expired jobs, oldest first, with no error handling around each job.
3. If one job raises an error, the whole transaction is rolled back, including the recovery of other organisations' jobs and the claim itself.
4. `drainJobs` (`lib/jobs/runner.ts`) logs `claim_failed` and stops without taking any work.
5. The bad job is still the oldest, so the next claim meets it again.

The scheduled recovery `reap_expired_leases` (M2700, line 78) and the reservation sweep `sweep_expired_reservations` (M2700, line 332) have the same unprotected loop. In the scheduled task, each step is protected from the others, but the claim that follows still fails.

### 1.2 What can trigger it

| Cause | Where it fails | Can it reach recovery today? |
|---|---|---|
| Organisation has no credit balance row | `app.lock_job_ordered` raises `NOT_FOUND` (`P0002`) | Only after a database fault. This is the case reproduced earlier |
| PIF export or data export whose stored id is not a valid identifier | `app.on_job_dead` (M2800), on the last attempt (`22P02`) | Yes. The worker's own failure report fails for the same reason, so the job expires and reaches recovery |
| PIF generation whose stored id is not valid | `app.lock_job_ordered` (`22P02`) | Only if the job was changed after being claimed. `claim_jobs` already ends such a job at claim time |
| A credit, lot or ledger check refuses the release | `app.release_reservation_locked` (M3300) | Only with inconsistent credit data |

**Correction to the earlier audit:** a malformed `document_scan` job does not block recovery. Its id is read only for the error `SCANNER_ERROR`, while recovery always uses `LEASE_EXPIRED`.

Likelihood is low, because only server code creates jobs. The impact is high: all background work stops for everyone.

### 1.3 A second fault in the sweep

If an organisation has no balance row, the sweep treats it as "busy" and skips it silently, for ever. The held credit is never reported as a fault.

---

## 2. Required behaviour

| # | Rule |
|---|---|
| B1 | An error that belongs to one job affects that job only |
| B2 | Healthy jobs in the same pass, before or after the bad one, are recovered, and the claim goes on to take new work |
| B3 | The bad job leaves the running state in the same pass, so no later pass meets it again |
| B4 | The failure is recorded with identifiers and codes only |
| B5 | `PL001` still rolls back the whole pass and stops it (D-R3-3, Option A) |
| B6 | A database-wide fault still stops the pass. It must never cause healthy jobs to be ended |
| B7 | A held credit stays held until the normal release function returns it |
| B8 | While its credit is held, a generation stays open, so it cannot be repeated without a credit |

---

## 3. Identifying and handling malformed jobs

Jobs are not inspected in advance. The error raised for a job decides what happens.

### 3.1 Error rules

A new function, `app.recovery_error_action(sqlstate)`, returns one of three actions:

| Action | Error codes | Reason |
|---|---|---|
| **stop**: raise the same error again | `PL001` | Approved incident stop |
| **isolate**: end and record the job | Classes `21`, `22` and `23`, plus `P0001` and `P0002` | The data of that one job caused it |
| **skip**: leave the job for the next pass | Class `40` and `55P03` | Temporary lock conflict; not the job's fault |
| **stop**: raise the same error again | Everything else | Connection, disk, permission, missing function or internal faults |

The list of isolated errors is deliberately closed. Otherwise a faulty release, such as one with a missing function, would end healthy jobs one after another. Cancelled statements and timeouts are not caught at all, so they stop the pass as they do today.

### 3.2 Recovery of one job

A new function, `app.recover_expired_job(job, immediate)`, is called by both recovery functions. In outline:

```sql
begin                                        -- subtransaction: this job only
  j := app.lock_job_ordered(p_job, false);   -- unchanged
  if j.id is null or j.status <> 'running' or j.locked_until >= app.now() then
    return false;
  end if;
  perform app.fail_job_internal(j, 'LEASE_EXPIRED', 'worker lease expired', true);  -- unchanged
  if p_immediate then
    update public.jobs set run_after = app.now() where id = j.id and status = 'retry_scheduled';
  end if;
  return true;
exception when others then
  get stacked diagnostics v_state = returned_sqlstate;
  case app.recovery_error_action(v_state)
    when 'stop' then raise;                  -- same code, message, detail and hint
    when 'skip' then return false;
    else null;                               -- isolate: continue below
  end case;
end;
return app.dead_letter_unrecoverable(p_job, v_state);
```

Everything the bad job did is undone before it is isolated. No partial credit change can remain.

### 3.3 Ending an isolated job

A new function, `app.dead_letter_unrecoverable(job, sqlstate)`, does the following:

1. Finds the generation by `generation_jobs.job_id`, not by the stored payload, and locks it if it is free.
2. Locks the job if it is free, and checks again that it is still running and expired.
3. Leaves the job for the next pass if either row is busy.
4. Sets the job to `dead`, clears its lease, and sets `last_error_code = 'RECOVERY_FAILED'` with a fixed text and the error code.
5. Closes the linked generation as `dead` **only if it has no held credit** (section 7).
6. Marks a linked PIF export as failed, using `pif_exports.job_id`.
7. Writes the failure record (section 4).

It never touches a balance, reservation, allowance, lot or ledger row. If this step itself fails, the error rules in 3.1 apply again. An isolatable error then leaves the job unchanged, writes a database warning with its id and code, and lets the pass continue.

---

## 4. Recording failures

One new table, in the internal `app` schema:

**`app.job_recovery_failures`**

| Column | Purpose |
|---|---|
| `subject_type`, `subject_id` | `job` or `reservation`, and its id. Primary key |
| `organisation_id` | Owner; removed with the organisation |
| `kind` | Job kind; empty for a reservation |
| `stage` | `lease_recovery` or `reservation_sweep` |
| `sqlstate` | Five-character error code |
| `occurrences`, `first_seen_at`, `last_seen_at` | A repeated failure updates the same row |

- The database error message is **never stored or logged**, because it can repeat the bad value.
- Payload contents, file names and customer data are never recorded.
- Row-level security is on with no policies, and all direct access is revoked, including for the service role. Only the functions above write to it.
- The job itself is kept as `dead`. Nothing is deleted.

---

## 5. How healthy jobs continue

- Both recovery functions keep their order, their limits and the rule of skipping busy jobs. Only the loop body changes.
- After recovery, `claim_jobs` continues to its claim as normal. **`claim_jobs` itself is not changed.**
- An isolated job is no longer `running`, so it cannot fill the 10 recovery places on each claim.
- Several bad jobs in one pass are each isolated.

The worker's own failure report, `fail_job`, stays unchanged. It handles one job per transaction, so an error there affects only that job, which recovery then isolates once its lease ends.

---

## 6. Organisation isolation

- All new functions are internal, use a fixed `search_path`, and cannot be called by customers or visitors.
- Every change is made through the job's own id and its direct links. **The payload is never trusted to find another row.**
- A job can therefore never close another organisation's generation or export.
- Row-level security policies and customer permissions do not change.
- Failure details appear only in the service-role health report. Customers see their own generation or export as in progress or failed.

---

## 7. Expired jobs and held credits

### 7.1 The risk that shapes the design

`request_generation` does not ask for a new credit when the version already has a **held** one. If an isolated generation were closed while its credit was still held:

1. the customer could retry;
2. the retry would start with no credit attached;
3. the sweep would then return the old credit;
4. the customer would have the PDF without paying for it.

So the generation stays open until its credit is released. The database already allows only one open generation per version, so a retry reports "in progress" instead.

### 7.2 What happens to the credit

| Situation | Result |
|---|---|
| Generation with a held credit, sound credit data | Job ended now. When the reservation expires, the **existing** sweep returns the credit and closes the generation in one transaction |
| Free generation or re-render | Job and generation both closed now |
| Credit already released or used | No credit change |
| Credit data is inconsistent | The credit stays held and is reported. Staff must investigate |
| Credit-lot drift | `PL001` stops the pass; nothing is changed |

The delay is normally short: a reservation expires 30 minutes after the request, and the sweep runs every 5 minutes.

### 7.3 Reservation sweep

Each reservation is handled in its own subtransaction, with the same error rules:

- `PL001` stops the whole sweep, as today.
- An isolated error leaves the credit held, updates the failure record, and continues with the next reservation.
- A missing balance row is now recorded instead of being treated as busy.
- The release itself, the check for jobs still in progress (D56) and the idempotency key stay unchanged.

A failing reservation is tried again on each sweep, so it recovers by itself once its cause is corrected.

---

## 8. Retries and final failure

| Case | Behaviour |
|---|---|
| Healthy expired job with attempts left | Unchanged: retried, up to its limit |
| Healthy expired job with no attempts left | Unchanged: `dead`, credit released |
| Error from the job's own data | `dead` at once with `RECOVERY_FAILED` |
| Temporary lock conflict | Left for the next pass; no attempt used |
| `PL001` or a database-wide fault | Pass stops; no job changed |

Ending the job at once is safe, because the errors come from stored data and would repeat. The job is kept, and an administrator can use the existing `requeue_job` operation after the cause is corrected. If its credit is still held, that operation does not hold a second one.

---

## 9. Idempotency and concurrency

- **Lock order is unchanged:** credit balance, then generation, then job. Isolation takes only the last two and never waits.
- An error releases the locks taken for that job, because they belong to its subtransaction.
- Status and expiry are checked again under the lock. Two workers cannot isolate or recover the same job twice.
- A late worker cannot complete an isolated job. Its lease is gone, so `complete_job` changes nothing and `commit_generation` refuses.
- Credits are released only by the existing function, with the existing key `release:<reservation>`. A repeated release changes nothing.
- The failure record is one row per job or reservation, so repeats cannot create duplicates.
- Each pass handles at most 10 expired jobs per claim, so the added cost is limited. A claim with no expired jobs does no extra work.

---

## 10. Observability

- `job_queue_health` gains a `recovery_failures` section with at most 50 entries: type, id, kind, stage, error code, count and times. It shows jobs that failed in the last 24 hours and every reservation whose credit is still held.
- `lib/jobs/health.ts` adds the type and one warning code, `RECOVERY_FAILURES`. The scheduled task already logs such codes.
- Existing warnings keep working: `JOBS_DEAD_24H` counts isolated jobs, and `RESERVATIONS_HELD_30M` shows credits still waiting.
- The application log keeps its rule: identifiers, kinds, codes and numbers only.
- `docs/operations/jobs.md` gets the new behaviour and a short staff procedure. The R-1 entry in the decision register is updated.

**Limit:** nothing sends an alert yet. Staff must read the log or the health report until D47 (monitoring) is decided.

---

## 11. Migration and rollback

### 11.1 Migration

Proposed name: `<date>003920_job_recovery_isolation.sql`. **3900 is not used; it stays reserved.** It must be created after migration 3910 is on `main`, so that the order is correct.

| Object | Change |
|---|---|
| `app.job_recovery_failures` | New table |
| `app.recovery_error_action`, `app.recover_expired_job`, `app.dead_letter_unrecoverable` | New internal functions |
| `public.reap_expired_leases`, `app.reap_expired_leases_bounded` | Loop body calls the new function |
| `public.sweep_expired_reservations` | Each reservation isolated |
| `public.job_queue_health` | One added section |

Unchanged: `claim_jobs`, `lock_job_ordered`, `fail_job`, `fail_job_internal`, `on_job_dead`, `release_reservation_locked`, `commit_generation`, every credit, lot and ledger function, and every policy.

Signatures and permissions of the replaced functions stay the same. No existing row is changed. The old application works with the new database, and the new application works with the old one.

### 11.2 Rollback

A script for development databases only, following the project's existing pattern:

- It refuses unless the transaction explicitly states that the database is a development one.
- It restores the M2700 recovery and sweep functions and the M2800 health function word for word, and removes the new objects.
- It deletes the failure records, so export them first if they are needed.
- Jobs already ended stay `dead`. Their held credits are still returned by the restored sweep.
- It restores the R-1 weakness.

Rollbacks are applied newest first, so existing tests that roll back M2600 to M2800 will run this script first.

---

## 12. Tests

Every defect test is first run against the current code and must fail there. All tests use local databases and synthetic data.

### 12.1 Required proofs

| # | Test | Proves |
|---|---|---|
| T1 | Organisation A has a bad expired export on its last attempt. Organisation B has an expired job and a queued job. One claim recovers B's job and takes work | One bad job does not stop another organisation |
| T2 | T1 repeated for a missing balance row, a changed generation id and a refused credit release | Every known cause |
| T3 | Ten bad jobs, all older than the healthy one. The healthy job is recovered by the second claim at the latest | The 10 places cannot be blocked |
| T4 | After T1 the bad job is `dead`, with one failure record containing no payload value or database message | Safe recording |
| T5 | The application's own drain runs with a bad job present and finishes the healthy jobs, with no `claim_failed` | Real processing continues |
| T6 | A charged generation is isolated. The credit stays held, a retry reports "in progress", and the sweep returns exactly one credit. A new attempt then holds one credit | No lost, doubled or free credit |
| T7 | A free generation is isolated and closed at once, and can be requested again | No permanent "in progress" |
| T8 | Genuine drift in A, during recovery, claim and sweep: `PL001` with its original details, and every row unchanged, including B's | The approved stop |
| T9 | Drift and a bad job in the same pass, in both orders | `PL001` is never hidden |
| T10 | Eight workers claim at the same time with bad and healthy jobs. Each healthy job runs once, each bad job has one record, and there is no deadlock | Concurrency |
| T11 | A commit races with isolation of the same job | One result only: committed and used, or isolated and held |
| T12 | The sweep meets a failing reservation in A and a sound one in B | B's credit is returned; A's stays held and recorded |
| T13 | The rollback restores the earlier definitions, permissions and tables exactly, compared through the database catalogue. T1 then fails again | Rollback restores previous behaviour |

### 12.2 Further failure tests

| # | Test |
|---|---|
| T14 | A missing function, permission fault, disk fault and statement timeout each stop the pass, and no job is ended |
| T15 | Deadlock and lock-timeout errors skip the job and use no attempt |
| T16 | A failure while isolating leaves that job unchanged and the pass continues |
| T17 | A late worker cannot complete or commit an isolated job |
| T18 | Requeue after repair produces one PDF and uses one credit |
| T19 | A payload naming another organisation's generation or export changes nothing there |
| T20 | Customers, visitors and the service role cannot read or write the failure table or call the internal functions |
| T21 | Health report: contents, limit and warning code |

### 12.3 Regression

- All existing unit, database, storage, browser and `o1-migration` tests, plus lint, formatting, types, dependency audit and build.
- The existing drift tests must pass unchanged, including P-LD7, which proves the whole sweep rolls back.
- After every scenario, the job and credit checks in `tests/chaos/invariants.ts` must pass. One temporary state is new: a held credit on a job recorded as isolated. The check will allow **only** that recorded case, and will require it to clear after the sweep.
- Timing of a claim and of a sweep before and after, against the existing D-R3-4 limits: no more than 25 % and 5 ms at p95.

---

## 13. Acceptance criteria

1. T1 to T21 pass, and the defect tests are shown to fail on the current code.
2. A bad job never prevents a healthy job of any organisation from being recovered or claimed.
3. Every isolated job is kept, visible in the health report, and recorded without customer data.
4. `PL001` stops recovery, claims and sweeps exactly as before, with its details intact.
5. In every scenario, balances match the ledger. No credit is lost, returned twice or bypassed.
6. Concurrent workers cause no duplicate processing, no duplicate release and no deadlock.
7. Database-wide faults never end a healthy job.
8. The rollback restores the previous definitions exactly.
9. All existing tests pass, with none removed or weakened, and the timing limits are met.
10. Prices, credit rules, AI restrictions, feature switches and hosted systems are unchanged, and 3900 is unused.

**Complexity:** small code change, high care. Most of the work is testing.

---

## 14. Risks

| Risk | Treatment |
|---|---|
| A faulty release raises a job-level error for many healthy jobs, which are then ended | Closed error list, at most 10 per claim, visible warnings, and requeue is possible. **This risk is reduced, not removed** |
| A customer waits for a held credit | Normally about 30 minutes. The generation shows as in progress meanwhile |
| Inconsistent credit data keeps a credit held | Safer than returning it wrongly. Reported on every sweep |
| A data export with an unreadable id leaves its request open | That table has no link to the job, so the request cannot be identified safely. The job is recorded |
| More than 10 jobs whose isolation also fails could still fill the recovery places | Requires a second, separate fault. Claims of new work would still continue |
| Hosted behaviour is unproven | No hosted environment exists |

---

## 15. Decisions for the owner

These labels are local to this document. They are not register IDs.

| # | Question | Recommendation |
|---|---|---|
| Q1 | D-R3-3 also records that the sweep and recovery functions are "not changed". May this work change them, while keeping the `PL001` stop itself unchanged? | **Yes. The work cannot start without this** |
| Q2 | Other credit-lot errors (`LOT_MISSING`, `LOT_OWNERSHIP_MISMATCH`, `LOT_UNMAPPED_TYPE`) are not `PL001`. Isolate that job, or stop everything? | Isolate and record. The credit stays held and nothing is altered. Stopping would extend D-R3-3 |
| Q3 | End a bad job at once, or after several recovery attempts? | At once. The cause is stored data, and requeue is available |
| Q4 | Should database-wide faults still stop the pass? | Yes. Otherwise healthy jobs could be ended |
| Q5 | `claim_jobs` already ends a generation job with an unreadable id, but leaves a **free** generation open. Correct it here? | No. It needs corrupted data and does not block others. Record it separately and keep this PR narrow |

### Before implementation can start

- PR #14 needs your decision and, if approved, a merge, because 3920 must follow 3910.
- Q1 to Q5 need answers, and R-1 needs your explicit approval.
