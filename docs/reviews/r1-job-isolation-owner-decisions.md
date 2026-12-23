# R-1 job isolation: owner approval and decisions

- **Approved:** the specification and decisions Q1 to Q5, by the owner, on 23 December 2026.
- **Specification:** [r1-job-isolation-specification.md](r1-job-isolation-specification.md), an exact copy of the
  approved file. Its header still says "proposal" because the approved text is not edited; this record holds the approval.
- **SHA-256 of the approved file:** `42f571e4e8b27a914ec02286aacf346ec22b938729f0e6d4945896d0817996fe`
- **Baseline:** `main` at `369300003317df3f94ebf5c821873752d2d06260` (pull request 14 merged, migration 3910 present).

Q1 to Q5 are labels of the specification, not register IDs.

| # | Approved instruction |
|---|---|
| Q1 | Change the expired-job recovery and reservation-sweep functions, despite their earlier "not changed" description in D-R3-3. Preserve the `PL001` stop exactly |
| Q2 | Isolate other credit-lot errors to the affected job only. Keep its credit held; do not alter the credit or ledger |
| Q3 | End an unrecoverable malformed job immediately. Retain it and its failure record. Staff may requeue it after correcting the cause |
| Q4 | Database-wide, infrastructure and internal faults still stop the pass. Never isolate healthy jobs because of them |
| Q5 | Exclude the rare free-generation case: `claim_jobs` ends a generation job with an unreadable id but leaves a free generation open. Deferred, not fixed in R-1 |

Migration number 3920 is approved for R-1. Number 3900 stays reserved for OD-2b.

---

## Additional decision, 23 December 2026: Option A, ownership check before recovery

Approved by the owner on 23 December 2026, after the specification was compared with the merged code. It is an
**approved clarification and an additional implementation constraint**. It does not change Q1 to Q5, and it does not
authorise any change to the approved specification file, whose SHA-256 stays the one above.

**The contradiction.** Section 6 of the specification says that the payload is never trusted to find another row, and
test T19 requires that a payload naming another organisation's generation or export changes nothing there. Section 3
isolates a job only when an error is raised. The existing functions, which R-1 must not change (`lock_job_ordered`,
`fail_job_internal`, `on_job_dead`), find the record **from the payload**, and this case raises no error.

**The observed mutation**, reproduced on a disposable local database with synthetic data at `3693000`. An expired job of
organisation A named a record of organisation B:

| Case | Effect on organisation B |
|---|---|
| Generation, A's last attempt | B's generation ended and its held credit released, while B's own job was still queued |
| Generation, A has attempts left | B's running generation set back to queued |
| PDF export, A's last attempt | B's export marked failed, while its job was still queued |

**The approved rule.** Before any existing recovery operation can act, the new recovery function checks that the record
named by the payload belongs to the job. The identities compared come from the stored job and the stored record, never
from the payload.

| Job kind | Required |
|---|---|
| Generation (`pif_generation`) | The generation exists, has the job's organisation, and its `job_id` is this job |
| PDF export (`pif_export`) | The export exists, has the job's organisation, and its `job_id` is this job |
| Data export (`data_export`) | The request exists, is a data export, and has the job's organisation. The table has no job link |

**If the check fails:** only the offending job is ended and recorded, with the approved R-1 mechanism. The other
organisation's records, jobs, credits and ledger are not touched. The pass continues, and `PL001` still stops it.

Section 3 of the specification ("jobs are not inspected in advance") is therefore read with this one exception.

---

## Clarification, 23 December 2026: corrections after the final independent review

The owner authorised five corrections on the existing branch, with pull request 15 staying a draft. The approved
specification file is not altered. Q1 to Q5 and Option A stand.

1. **Staff runbook.** Customers request a PDF or data export again after its job is isolated; staff requeue is not the
   recovery for exports. "Staff may requeue it after correcting the cause" (Q3) is therefore read as applying to
   generation jobs, and only while production PDF generation is available.
2. **Regression test:** a payload changed during recovery is detected and cannot affect another generation.
3. **Regression tests:** the organisation comparison of Option A is enforced on its own, for generations and PDF exports.
4. **Migration 3920:** if the record of a failed reservation cannot be saved, the sweep continues with the others.
   `PL001` and database-wide faults still stop the whole sweep.
5. **Migration comment:** lock waits are described as they are.

**Authority for correcting a payload.** No earlier decision gives staff this power, and no application role has it. The
runbook therefore states the narrowest rule: only generation jobs, only with the owner's written approval for one named
job, only by the database owner credential. The same approval applies to closing the request that an isolated data export
leaves open. A wider standing permission would need a new owner decision.

---

## Owner decision, 23 December 2026: exception to the 25 % timing criterion

The owner accepts the measured recovery timing of the committed migration 3920 as a **narrowly scoped, owner-approved
exception**. It is **not evidence that the original 25 % criterion passed**: it did not pass for the two operations below.

**The criterion.** Section 12.3 of the specification uses the D-R3-4 limits: at p95, no more than 25 % and no more than
5 ms above migration 3910.

| Operation | 25 % relative limit at p95 | 5 ms absolute limit at p95 |
|---|---|---|
| Claim-triggered recovery of ten expired jobs | **Waived by this decision** | Mandatory; must be met |
| Scheduled recovery of ten expired jobs | **Waived by this decision** | Mandatory; must be met |
| Every other R-1 timing | Unchanged; must be met | Unchanged; must be met |

**Scope and conditions**

1. The exception applies only to the committed migration 3920 implementation. It does not apply to the combined-query trial
   or to any later change of the recovery functions.
2. All other R-1 performance criteria stay unchanged.
3. The combined-query trial is **not adopted**. The committed implementation remains the authorised one.
4. The approved specification and its SHA-256 stay unchanged. This record holds the exception.
5. All seven R-1 protections remain mandatory:
   1. ownership is validated before any lock or modification;
   2. the organisation and the job link are both compared;
   3. the payload is checked again after the lock;
   4. each job has its own subtransaction;
   5. `PL001` and database-wide faults stop the whole pass with the original error intact;
   6. the lock order is unchanged;
   7. cross-organisation isolation, credit integrity and all other R-1 guarantees stay intact.

The measurements and the trial are in section 3 of the
[implementation report](r1-job-isolation-implementation-report.md). This decision does not authorise a merge, a hosted
migration or a deployment.
