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
