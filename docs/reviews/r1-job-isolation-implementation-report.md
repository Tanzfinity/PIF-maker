# R-1 job isolation: implementation report

- **Status:** implemented on branch `work/r1-job-isolation` and merged into `main` on 23 December 2026 with the owner's
  authorisation: [pull request 15](https://github.com/Tanzfinity/PIF-maker/pull/15), merge commit
  `14535ca0d26ce4527aa7d4010a2f9861137c7db5`, accepted branch head `14dac3c66cd0b28dfc21391acd202c86eaa36f18`. Not deployed;
  migration 3920 has not been applied to a hosted database.
- **Specification:** [r1-job-isolation-specification.md](r1-job-isolation-specification.md), approved, unchanged. SHA-256
  `42f571e4e8b27a914ec02286aacf346ec22b938729f0e6d4945896d0817996fe` (checked by a unit test).
- **Decisions:** Q1 to Q5, Option A, and the exception to the 25 % timing criterion for two recovery operations, in
  [r1-job-isolation-owner-decisions.md](r1-job-isolation-owner-decisions.md).
- **Baseline:** `main` at `369300003317df3f94ebf5c821873752d2d06260`.
- The results in §2 and §3 were recorded during implementation, from local runs. The final results are in §7. All data was
  synthetic. No hosted migration, deployment, live Stripe or AI was used.

## 1. What changed

| Part | Change |
|---|---|
| Recovery (`reap_expired_leases`, `app.reap_expired_leases_bounded`) | Each expired job is recovered in its own subtransaction. An error in the job's own data ends and records that job only |
| Sweep (`sweep_expired_reservations`) | Each reservation is swept in its own subtransaction. A failed one stays held, is recorded, and is tried again on every sweep. If the record itself cannot be saved, the sweep still continues; `PL001` and database-wide faults stop it |
| Ownership check (Option A) | Before any existing recovery function runs, the record named by the payload must belong to the job. After the job is locked, its kind, organisation and payload are compared again |
| Failure record | New table `app.job_recovery_failures`: ids, kind, stage, code, count and times. No role has access to it |
| Health report | New section `recovery_failures` (at most 50, held credits first) and warning `RECOVERY_FAILURES` |
| Rollback | Development only. Restores the 2700 and 2800 definitions and removes the new objects. Its guard was corrected before the merge (§7) |

Not changed: `lock_job_ordered`, `fail_job_internal`, `on_job_dead`, `claim_jobs`, the job runner, every credit function,
row-level security, prices, credit rules and switches. Migration number 3900 stays unused.

**Choices within the specification**

- Code `JT001` means that the named record is missing or is not the job's. It is not a database error code. The table in
  section 3.1 of the specification is unchanged.
- An isolated export that is still queued is marked failed. It is found by its job link, never by the payload.

## 2. Tests

`tests/integration/jobs/recovery-isolation.test.ts` covers T1 to T21 and the ownership rules.
`tests/unit/migration-3920-static.test.ts` checks the migration text.

**Before the change:** the 42 tests written first all failed on migration 3910. Most failed on the defect itself: the
whole pass stopped on one bad job, or another organisation's row changed. Those that check only new objects (the table,
the error rules, the rollback) failed because the objects did not exist. Several legitimate-recovery controls also failed
only because they read the new table. Two tests were added after an independent review of the finished migration; they
cover lock conflicts in the sweep and faults during isolation, and were not run on migration 3910.

**Ownership (Option A).** For a generation, a PDF export and a data export, on the last attempt and with attempts left, an
expired job of organisation A named a record of organisation B:

- every row of B in 12 tables was identical before and after: jobs, generations, exports, requests, reservations,
  balances, allowances, lots, ledger and others;
- A's credit rows were also unchanged, A's job was ended and recorded, and a healthy job of a third organisation was
  recovered and claimed;
- a job naming its own record was recovered as before; missing records, empty payloads, and records of another job or
  another kind in the same organisation were refused.

**Corrections after the final independent review** (authorised by the owner, 23 December 2026). Seven tests were added:

| Tests | Defect they protect against | Proof that they detect it |
|---|---|---|
| Payload changed during recovery, by another session between the check and the lock (generation, PDF export) | Recovery ends the record that the changed payload names | Both fail when the second comparison is removed |
| Record linked to the job but of another organisation (generation, PDF export; last attempt, attempts left) | Only the job link is compared, not the organisation | The two of a kind fail when its organisation comparison is removed |
| Sweep failure that cannot be recorded | One failed insert stopped the sweep for every organisation | Failed on the migration before its correction |

The last test also checks that `PL001` and four database-wide faults stop the sweep with their code, message, detail and
hint, and that nothing changes.

**Existing tests changed**

| File | Change | Reason |
|---|---|---|
| `liveness`, `job-kinds`, `lock-order` (integration) | The rollback of 3920 runs before the older rollbacks | Rollbacks run newest first |
| `liveness` | New health keys added to the list of allowed keys | The report has a new section |
| `tick` (unit) | Cases added for the new warning | New behaviour |
| `tests/chaos/invariants.ts` | Optional `beforeSweep`, off by default | Specification section 12.3 |

No test was removed, skipped or weakened.

## 3. Results

All runs were local, on 23 December 2026, on the code of this branch at that time. They are kept as recorded; the final
results on the merged code are in §7.

| Check | Result |
|---|---|
| Unit tests | 611 of 611 passed |
| Database, storage, PDF, concurrency, ordering and rollback tests | 798 of 798 passed, 51 of them new for R-1 |
| Browser (E2E) tests, Chromium only | 52 of 52 passed |
| `o1-migration` tests | 35 of 35 passed |
| Lint, formatting, types | No errors. One lint warning that was there before |
| Dependency audit | 0 vulnerabilities |
| Production build, no fault injection in it | Passed |

The results above are from the final run, after the corrections and a database reset. Three earlier database runs
had failures, none caused by R-1. Two were stopped early because the local setup was incomplete: the malware scanner was not
running and the browser paths were not set. The third (790 of 791) ran on a database with 220 old held credits left by
repeated runs, while the health report lists only the 50 oldest, so one existing test did not find its own entry.

**Timing, 3910 against 3920** (limits: at most 25 % and 5 ms more at p95). Evidence: `docs/reviews/evidence/r1/`.

| Operation | Samples each | p95 before | p95 after | Added | Change |
|---|---:|---:|---:|---:|---:|
| Claim, nothing to recover | 400 | 5.74 ms | 5.68 ms | -0.06 ms | -0.97 % |
| Claim, nothing to recover, 8 sessions | 3200 | 9.45 ms | 9.32 ms | -0.13 ms | -1.41 % |
| Claim, recovering 10 expired generations | 400 | 12.32 ms | 14.16 ms | +1.85 ms | +14.99 % |
| Scheduled recovery of 10 expired generations | 400 | 9.18 ms | 10.78 ms | +1.59 ms | +17.34 % |
| Sweep of 10 expired reservations | 400 | 12.31 ms | 11.77 ms | -0.54 ms | -4.42 % |

All five were within both limits in this run. The sweep was timed without its final commit.

**This result was not reproduced for recovery.** The test was repeated after the corrections: three times on the commit
first reviewed (`18cebff`) and three times on the corrected code. All six runs show the same, so the corrections are not the
cause; they do not change the recovery functions. Evidence: `docs/reviews/evidence/r1/perf-r1-recovery-repeat.json`.

| Operation (p95, six runs) | Added | Change | Limits (5 ms and 25 %) |
|---|---:|---:|---|
| Claim, nothing to recover | -0.16 to +0.27 ms | -3.66 to +6.92 % | Met in every run |
| Claim, nothing to recover, 8 sessions | -0.57 to +0.40 ms | -6.09 to +4.84 % | Met in every run |
| Claim, recovering 10 expired generations | +2.82 to +3.68 ms | +28.47 to +35.16 % | **25 % exceeded in every run**; 5 ms met |
| Scheduled recovery of 10 expired generations | +2.63 to +3.89 ms | +36.19 to +55.63 % | **25 % exceeded in every run**; 5 ms met |
| Sweep of 10 expired reservations | +0.04 to +0.93 ms | +0.33 to +9.03 % | Met in every run |

Recovery therefore costs about 0.3 to 0.4 ms more per expired job. An ordinary claim is not slower. One more run on the
corrected code also failed the 25 % limit; its full output was not kept.

**Measured against the criterion** (acceptance criterion 9 of the specification, timing limits). For a pass that recovers
ten expired jobs, claim-triggered or scheduled, the 25 % limit is **not met**. The separate 5 ms limit is met: the largest
increase in the six runs is +3.89 ms.

**Owner decision (23 December 2026).** The owner waives the 25 % limit for these two operations only, on the committed
migration 3920. The 5 ms limit stays mandatory for them, and every other timing criterion is unchanged. This is an approved
exception, not a pass. Its exact scope is in the
[owner decisions](r1-job-isolation-owner-decisions.md).

**Combined-query trial, not adopted.** The owner authorised a local trial that joined the job read and the ownership check
in one query inside `app.recover_expired_job`. It ran in a throwaway copy, on synthetic data. Nothing from it is in this
branch, and its raw output is not in the repository.

*Tests.* A first attempt stopped at 49 of 51 R-1 tests: the two payload-change tests paused recovery through
`app.recovery_target_owned`, which the query no longer called. In the copy only, their pause point was moved to the start of
`app.lock_job_ordered`, and a static check was changed to allow the payload read in the query. The two tests passed five
times out of five on the committed code and failed five times out of five without the payload check after the lock. The trial
then passed all 51 tests.

*Timing.* Two databases per version, three runs, 2400 samples per version and operation:

| Operation, ten expired jobs | Version | p50 | p95 | Added at p95 | Change at p95 |
|---|---|---:|---:|---:|---:|
| Claim-triggered | 3910 | 7.16 ms | 9.99 ms | | |
| | 3920, committed | 8.72 ms | 12.50 ms | +2.52 ms | +25.2 % |
| | Trial | 8.34 ms | 11.81 ms | +1.82 ms | +18.2 % |
| Scheduled | 3910 | 4.99 ms | 7.18 ms | | |
| | 3920, committed | 6.80 ms | 9.84 ms | +2.66 ms | +37.0 % |
| | Trial | 6.29 ms | 8.95 ms | +1.77 ms | +24.6 % |

The unmodified benchmark was also run three times on the trial. It passed twice. The third run exceeded 25 % for both
operations (claim +25.9 %, scheduled +30.9 %). The 5 ms limit was met in every run.

*Recommendation.* Do not adopt it: it saves less than 1 ms for ten jobs, does not meet the 25 % limit reliably, keeps
the ownership rule in two places, and on small tables read the whole `generation_jobs` table for each job.

*Owner decision.* Not adopted. The committed implementation remains the authorised implementation.

The 22 credit-operation measurements of D-R3-4 (400 cycles, and 8 sessions of 50) are all within both limits. The largest
increase at p95 is +1.31 ms (+9.94 %, concurrent release). R-1 does not change these functions. Balances and
lots reconciled with no difference afterwards.

## 4. Migration and rollback

- The migration applies on 3910. It changes no existing row and adds no grant.
- After the rollback, a full schema dump of `public` and `app` was byte-identical to the dump taken at 3910.
- T13 repeats this through the catalogue: definitions, owners and permissions are restored, the default refusal works, and
  the original weakness returns.
- The rollback deletes the failure records (export them first). Jobs already ended stay ended.

## 5. Limitations

- Recovery of ten expired jobs exceeds the 25 % limit. The owner accepted this for two operations only (§3). Any later change
  of the recovery functions must be measured again.
- A faulty release that raises a job-level error for many healthy jobs could still end them, at most ten per claim. They
  stay recorded; the recovery for each kind is in the runbook (§1).
- A customer whose job was isolated sees "in progress" until the reservation expires, normally about 30 minutes.
- An isolated data export leaves its request open, because that table has no job link. The organisation cannot request
  another until staff close the request (runbook §1).
- Saving a failure record can wait for a locked organisation row or for another pass that writes the same record.
- If staff release a reservation by hand, the generation is not closed (existing behaviour). The runbook says to let the
  sweep do it.
- The behaviour is unproven on a hosted environment; none exists.

## 6. Deferred, not fixed here

1. **Q5:** `claim_jobs` ends a queued generation job with an unreadable id, but leaves a generation without a held credit
   open.
2. **Payload trust elsewhere:** `requeue_job`, `cancel_job`, `claim_jobs` and a worker's own failure report still find the
   record from the payload without an ownership check. No code path that writes such a payload is known. The payload must be
   corrected before a requeue, with the owner's approval (runbook §1).

## 7. Final state at the merge

**Rollback guard corrected** (`14dac3c`, authorised by the owner, 23 December 2026). The final review found that the guard
could be bypassed: it was a statement of its own, and `psql -f` continues with the next statement after an error, so it
printed the refusal and then ran the rollback. The guard and the whole rollback are now one statement. A refusal, or any
later error, changes nothing, in every client. The rollback's own SQL and migration 3920 are unchanged.

Twelve tests were added: ten run the file with the real `psql` program, one checks the text of the file, and one compares the
schema. Seven of the ten, and the text check, fail on the earlier file.

**Final results on `14dac3c`:**

| Check | Result | Verified by |
|---|---|---|
| Unit tests | 612 of 612 passed | CI and a local run |
| Database, storage, PDF, concurrency, ordering and rollback tests | 808 of 808 passed, 61 of them new for R-1 | CI and a local run |
| Browser (E2E) tests, Chromium only | 52 of 52 passed | CI |
| `o1-migration` tests | 35 of 35 passed | CI |
| Lint, formatting, types | No errors. One lint warning that was there before | CI and a local run |
| Dependency audit and production build | Passed, 0 vulnerabilities | CI |
| Schema after the rollback, against a database never migrated past 3910 | Byte-identical | **Local run only** (`tests/migration/rollback-3920.test.ts`) |

CI runs: 51442154671 (push) and 51442161604 (pull request), both on `14dac3c`; 51455287799 on the merge commit, passed. The timing
in §3 was not measured again: migration 3920 has not changed since.

**Remaining limits of the rollback:** the guard relies on a setting made by the person running the file and cannot detect a
production database. After a refusal, `psql -f` still exits with code 0 unless `ON_ERROR_STOP` is set. The rollbacks of
earlier migrations are unchanged: that of 3910 can still be bypassed in the same way, and that of 2700 can still run while
3920 is applied and removes the isolation.
