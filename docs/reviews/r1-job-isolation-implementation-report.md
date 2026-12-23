# R-1 job isolation: implementation report

- **Status:** implemented on branch `work/r1-job-isolation`, 23 December 2026. Not merged. Awaiting the owner's review.
- **Specification:** [r1-job-isolation-specification.md](r1-job-isolation-specification.md), approved, unchanged. SHA-256
  `42f571e4e8b27a914ec02286aacf346ec22b938729f0e6d4945896d0817996fe` (checked by a unit test).
- **Decisions:** Q1 to Q5 and Option A, in [r1-job-isolation-owner-decisions.md](r1-job-isolation-owner-decisions.md).
- **Baseline:** `main` at `369300003317df3f94ebf5c821873752d2d06260`.
- All tests ran locally on synthetic data. No hosted migration, deployment, live Stripe or AI was used.

## 1. What changed

| Part | Change |
|---|---|
| Recovery (`reap_expired_leases`, `app.reap_expired_leases_bounded`) | Each expired job is recovered in its own subtransaction. An error in the job's own data ends and records that job only |
| Sweep (`sweep_expired_reservations`) | Each reservation is swept in its own subtransaction. A failed one stays held, is recorded, and is tried again on every sweep |
| Ownership check (Option A) | Before any existing recovery function runs, the record named by the payload must belong to the job. After the job is locked, its kind, organisation and payload are compared again |
| Failure record | New table `app.job_recovery_failures`: ids, kind, stage, code, count and times. No role has access to it |
| Health report | New section `recovery_failures` (at most 50, held credits first) and warning `RECOVERY_FAILURES` |
| Rollback | Development only. Restores the 2700 and 2800 definitions and removes the new objects |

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

**Existing tests changed**

| File | Change | Reason |
|---|---|---|
| `liveness`, `job-kinds`, `lock-order` (integration) | The rollback of 3920 runs before the older rollbacks | Rollbacks run newest first |
| `liveness` | New health keys added to the list of allowed keys | The report has a new section |
| `tick` (unit) | Cases added for the new warning | New behaviour |
| `tests/chaos/invariants.ts` | Optional `beforeSweep`, off by default | Specification section 12.3 |

No test was removed, skipped or weakened.

## 3. Results

All runs were local, on 23 December 2026, on the code of this branch.

| Check | Result |
|---|---|
| Unit tests | 611 of 611 passed |
| Database, storage, PDF, concurrency, ordering and rollback tests | 791 of 791 passed, 44 of them new for R-1 |
| Browser (E2E) tests, Chromium only | 52 of 52 passed |
| `o1-migration` tests | 35 of 35 passed |
| Lint, formatting, types | No errors. One lint warning that was there before |
| Dependency audit | 0 vulnerabilities |
| Production build, no fault injection in it | Passed |

The unit, database, build and browser results come from one run after a database reset, as in CI. Three earlier database runs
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

All five are within both limits. Recovering ten expired jobs costs about 1.6 to 1.9 ms more, for the ownership checks and the
subtransactions. The sweep was timed without its final commit.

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

- A faulty release that raises a job-level error for many healthy jobs could still end them, at most ten per claim. They
  stay recorded and can be requeued.
- A customer whose job was isolated sees "in progress" until the reservation expires, normally about 30 minutes.
- A data export with an unreadable or foreign id leaves its request open, because that table has no job link. The
  organisation cannot request another until staff correct it.
- If staff release a reservation by hand, the generation is not closed (existing behaviour). The runbook says to let the
  sweep do it.
- The behaviour is unproven on a hosted environment; none exists.

## 6. Deferred, not fixed here

1. **Q5:** `claim_jobs` ends a queued generation job with an unreadable id, but leaves a generation without a held credit
   open.
2. **Payload trust elsewhere:** `requeue_job`, `cancel_job`, `claim_jobs` and a worker's own failure report still find the
   record from the payload without an ownership check. No code path that writes such a payload is known. Staff must correct
   the payload before a requeue.
