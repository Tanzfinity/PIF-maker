# Milestone 6 Stage 4 — owner acceptance record

**Status: ACCEPTED WITH CONDITIONS — owner decision recorded on 19 December 2026 (§12).** The
owner's personal signature field in §12 is left for the owner to complete. This acceptance changes
the status of Milestone 6 Stage 4 only. It does not change any other decision or the status of any
other stage (§11).

Prepared: 2026-12-19 as a proposed record. Owner decision recorded: 2026-12-19 (documentation only).

## 1. Purpose and status

This record does four things:

- it brings together the evidence the owner needs to decide whether to accept Milestone 6 Stage 4
  (job reliability);
- it records the wording of the five mandatory conditions and of decisions D55–D58 as the owner has
  confirmed them;
- it records the outcome of each acceptance criterion and the disposition of the findings of the
  Stage 4 acceptance review (S4-01 to S4-08);
- it ends with the owner's decision and the sign-off fields (§12).

Sources:

- the proposal `docs/reviews/milestone-6-stage-4-proposal.md` (`800bf51`);
- the implementation report `docs/reviews/milestone-6-stage-4-report.md`;
- the runbook `docs/operations/jobs.md`;
- `docs/architecture/overview.md` and `docs/architecture/testing.md`;
- the decision register `docs/decisions/0001-open-decisions.md`;
- the read-only Stage 4 acceptance review, a fresh-context review run on 2026-12-19 against
  `d72ad7a`. It recommended ACCEPT WITH CONDITIONS. Its report is not stored in the repository;
  its findings are summarised in §9 as supplied to the owner.

The proposal and the report are not changed by this record.

**Wording uncertainty.** The repository does not contain the historical text of the five mandatory
conditions or of the owner's D55–D58 approvals. The report refers to "five mandatory conditions"
(report, Scope), and code and documents refer to them by number only. Examples:
`tests/integration/jobs/liveness.test.ts:2`, migrations 2600 and 2700, `lib/payments/emails.ts:48`,
`docs/operations/jobs.md` §4. The register lists D55–D58 with their recommendations only. The
wording in §3 and §4 is therefore the owner's confirmation given when this record was requested,
**not a copy of a historical document**. Whether it matches the original authorisation word for
word cannot be verified from the repository.

## 2. Repository baseline and Stage 4 scope

| | |
|---|---|
| Branch | `claude/trusting-newton-z6kose` |
| Baseline when this record was prepared | `d72ad7a0b02253f591292e43ffabdf521ba3a219` (clean working tree) |
| Proposal | `docs/reviews/milestone-6-stage-4-proposal.md`, `800bf51` |
| Sub-stages | 4.0–4.9 |
| Migrations | 2500 claim deadlines, 2600 liveness and queue health, 2700 lock order, 2800 job-kind recovery, 2900 billing fan-out and lanes, 3000 claim head-of-line (each with a rollback script, report §6) |
| Implementation and report | up to `10f9128`, the documentation-only addendum that added the GitHub Actions soak results (report §4a); CI run 49869873030 on `10f9128` succeeded |

Stage 4 commits (report §1):

| Sub-stage | Commits |
|---|---|
| 4.0 | `ddac49d` |
| 4.1 | `3a9b020` |
| 4.2 | `2d2cf6c` |
| 4.3 | `2fd16f3` |
| 4.4 | `743d2ac`, `894a50f` |
| 4.5 | `4f9418a` |
| 4.6 | `7d2d300` |
| 4.7 | `513dd57`, `13f5b72`, `72ca6dd`, `0c1bad0` |
| 4.8 | `bb21779` |
| 4.9 | `bf0e482`, `17253a8`, `d83bbad` |
| Addendum | `10f9128` |

Later commits on the branch (Stage 7 and the F-14 documentation) are not part of Stage 4. Stage 7.1
fixed one Stage 4 test-timing flake (S4-07, §9). This acceptance does not cover any later change.

## 3. The five mandatory conditions (owner-confirmed wording)

The wording of each condition below is the owner's confirmation (§1, wording uncertainty). The
"Implementation and evidence" lines record what exists. They add nothing to the conditions.

### Condition 1 — Recovery independence

**Condition:** recovery must not depend solely on customer-triggered activity. Stuck or interrupted
jobs must be recovered reliably without the customer returning.

**Implementation and evidence:**

- **Inline recovery** (migration 2600, flag `inline_reap`): every `claim_jobs` call first reaps at
  most 10 expired leases and makes those jobs due at once. Any ordinary dispatch therefore recovers
  abandoned work, without the cron (B9, `tests/integration/jobs/liveness.test.ts`).
- **Cron backstop** (`/api/cron/tick`, `*/5`): reaps leases, sweeps expired reservations, plans
  periodic jobs and drains. It runs whether or not any customer is active. It remains the backstop.
  Each maintenance step is isolated and never skips the drain (`tests/unit/tick.test.ts`).
- A stale worker cannot commit after its lease has passed (`STALE_LEASE`, `LEASE_EXPIRED`), so a job
  is never recovered twice.

**Status:** met in local and CI tests. Inline recovery runs on any dispatch, including one started
by a customer action. Independence from customer activity in a hosted deployment rests on the cron
tick being configured and running there. That has not been exercised (no hosted deployment; §8).

### Condition 2 — Honest e-mail delivery guarantees

**Condition:** the condition has two requirements:

- do not claim exactly-once e-mail delivery where the provider cannot guarantee it;
- record delivery guarantees and limitations honestly.

**Implementation and evidence:**

- `billing_email` has an explicit 30-second timeout (`lib/payments/emails.ts:48–49`; report §14
  item 2).
- Each send is recorded in `app.email_deliveries` under a deterministic delivery key
  (`begin_email_delivery`, `mark_email_accepted`). A retry after acceptance sends nothing.
- Delivery is **at-least-once**. If a worker dies between the provider accepting a message and the
  record being written, the retry sends again and marks the row `possible_duplicate`
  (`docs/operations/jobs.md` §5; report §13 item 1; `tests/integration/jobs/job-kinds.test.ts`).

**Status:** both requirements are met as stated:

- no exactly-once delivery is claimed;
- the at-least-once guarantee and its `possible_duplicate` limitation are recorded in the runbook
  and the report.

No real e-mail provider is connected (local mailbox only), and no provider-level idempotency is
claimed or integrated (D31; §10).

### Condition 3 — Consistent lock ordering

**Condition:** the locking paths are audited and use one order.

**Implementation and evidence:**

- One order, **credit balance → generation job → job** (`app.lock_job_ordered`, migration 2700).
- Paths audited (report §8): `commit_generation`, `fail_job`, both reapers, `cancel_job`,
  `requeue_job`, `release_reservation`, `sweep_expired_reservations`, `claim_jobs`, `on_job_dead`,
  and the request functions.
- Concurrency evidence (report §8; B4, `tests/integration/jobs/lock-order.test.ts`):
  - before the fix, three two-session tests ended in deadlock (`40P01`), and 200 concurrent races
    produced 65 deadlocks;
  - after migration 2700, the 200 races ran with 0 errors, exact balances, no held reservation and
    no duplicate document.

**Status:** met in local and CI tests.

### Condition 4 — Billing fairness

**Condition:** billing is not starved by rendering, and rendering does not block billing.

**Implementation and evidence** (migration 2900; report §9; `tests/integration/jobs/lanes-billing.test.ts`):

- `billing_daily` plans batches of 50 organisations (`plan_billing_batches`).
- Separate lanes: billing and e-mail, then documents, then rendering. A job that has waited more
  than 120 s is promoted ahead of every lane (ageing).
- A render cap of 3 per drain (`JOB_RENDER_CAP`) applies while other job types are due.
- Fairness tests use a test clock: in 30 saturated steps of capacity 3, billing claimed 73 and
  rendering 17, with nothing left over. B12 ran 5,000 organisations, each batch well inside its
  lease.

**Status:** met on a test clock. **Hosted wall-clock fairness has not been established**
(report §13 item 5; §8).

### Condition 5 — Safe manual recovery

**Condition:** manual recovery is controlled, authorised and auditable, with a reason and a bounded
credit effect. It must preserve document integrity: no duplicate output, no balance corruption and
no improper release.

**Implementation and evidence** (`docs/operations/jobs.md` §4; report §10):

- Two operations: `public.requeue_job(job, admin, reason)` and `public.cancel_job(job, admin, reason)`.
- Both require a platform administrator (else `FORBIDDEN`) and a reason (else `REASON_REQUIRED`).
  Both take locks in the standard order and write an audit row naming the job id, its kind and the
  reason (`job.requeued`, `job.cancelled`).
- Bounded credit effect: holding or releasing only the one reservation of that job.
  - `requeue_job` re-holds at most one credit through the normal `hold_credit` rules, and refuses
    with `INSUFFICIENT_CREDITS` if none is available.
  - `cancel_job` ends the job through the dead-letter path, which releases a held reservation.
  - Neither grants, refunds or adjusts credits, and neither deletes, moves or rewrites any document,
    CPSR or generated PDF.
- D56 refuses release while the job is live (§4).

**Limitation N10 (not resolved).** The database trusts the caller-supplied administrator id and
does not verify MFA. N10 must be resolved before the Platform Admin Console becomes operational
(register, N10). This record does not say N10 is resolved, and Stage 4 acceptance does not resolve
it.

**Status:** met within the N10 limitation, in local and CI tests. No Admin Console exists. Operators
would call these functions from server-side tooling only.

## 4. Decisions D55–D58 (approved within their original Stage 4 scope)

The owner has confirmed that D55–D58 were approved as follows, within their original Stage 4 scope
(wording uncertainty: §1). This record does not extend any of them.

| # | Approved decision | Limitations and follow-ups recorded |
|---|---|---|
| D55 | One execution deadline per job (lease − margin). No heartbeat in Stage 4. Revisit only if hosted rendering evidence under D36 shows a need. | D36 not done. |
| D56 | Refuse reservation release while the generation job is queued or running (`RESERVATION_IN_USE`). The dead-letter path still releases. | — |
| D57 | Re-queue scans that failed on scanner errors through the daily rescan. Never delete originals. Report cases waiting more than 7 days (`SCAN_REVIEW_DUE`). | Scans that end on failures outside the scanner-error path are **not** re-queued automatically. The rescan takes at most 100 documents per run, in no defined order. Both are follow-ups (S4-06, §9). |
| D58 | Soak, storm and scale tests (B1, B8, B11, B12) run only from a manual-trigger workflow (`.github/workflows/soak.yml`, `workflow_dispatch`). No scheduled or nightly soak without separate owner approval. | Run 49848933700 was the completed manual soak (§7). |

The register lists D55–D58 with their recommendations. A cross-reference to this record is added
there; the D55–D58 table rows are not changed.

## 5. Acceptance criteria (proposal §4)

| # | Criterion | Outcome | Evidence |
|---|---|---|---|
| 1 | All B-tests pass, and `assertJobInvariants()` holds after each (I1–I3) | **Pass** | Report §4, §4a, §5. B1–B12 passed locally; B2–B7, B9, B10 in CI; B1, B8, B11, B12 also once on GitHub Actions. |
| 2 | A killed worker's job is recovered by the next dispatch, without the cron | **Pass** | B9 and B2 (`liveness.test.ts`, `recovery.test.ts`); condition 1 |
| 3 | No job is claimed that cannot finish in the remaining budget; every render ends before its lease | **Pass** | B3 (`claim-deadlines.test.ts`), B10 (`deadline.test.ts`); migration 2500; D55 |
| 4 | No deadlock under the two-session test or the concurrent reap and commit loop | **Pass** | B4 (`lock-order.test.ts`); report §8; condition 3 |
| 5 | A failed maintenance step never prevents draining | **Pass** | `tests/unit/tick.test.ts` ("a failing maintenance step does not skip the other steps or the drain") |
| 6 | The full regression suite is green in CI, and the docs match the code | **PARTIAL** | Regression green (§7). Docs: `docs/architecture/overview.md` still describes "chained draining" (lines 147, 158–159, 219). That mechanism is not what the runner does: it sends at most one follow-up dispatch for a retry that becomes due inside its budget. S4-02, a non-blocking post-acceptance follow-up (§9, §12), **not corrected** here. |
| 7 | D37, AI, Stripe test mode and all other restrictions unchanged | **Pass** | Report §15 |

Six criteria pass. Criterion 6 is partial because of S4-02 only.

## 6. Invariants I1–I3

`assertJobInvariants()` (`tests/chaos/invariants.ts`) runs after every chaos and soak scenario:
locally, in CI and in the GitHub soak run (report §5).

| | Invariant | Outcome |
|---|---|---|
| I1 | No lost document | Held in every run in which storage could be verified; see the note on the first local B8 attempt below. |
| I2 | No duplicate final output | Held: at most one document per generation, each output referenced once. |
| I3 | Balance equals ledger; no reservation held for an ended job | Held: `reconcile_balances()` reports no drift; no reservation left held. |

**I1 during the first local B8 attempt** (report §5):

1. **Initial checker result.** The checker reported 800 documents as missing, an I1 failure.
2. **Why it could not establish storage state.** The local gateway's port proxy had died, so every
   download failed. The checker treated a failed download as a missing object. While storage was
   unreachable, the checker could not verify whether the documents existed. The report adds that
   all 800 objects were present in the storage catalogue (`storage.objects`). That shows
   catalogue rows, not a successful read of the stored bytes.
3. **Checker correction** (`13f5b72`). The checker now consults the storage catalogue and fails
   with "storage unreachable" instead of reporting objects as missing.
4. **Passing evidence from later runs.** With the corrected checker, I1 held in the full-size local
   B8 run (report §4) and in B8 on GitHub Actions run 49848933700 (report §4a), as in every other
   chaos and soak run.

That attempt is recorded as a **false alarm**: an unverifiable result caused by an infrastructure
outage in the local test environment. It was not an independently established I1 failure, and it
was not independent proof that no document was missing at that moment. The I1 outcome rests on the
later runs in step 4.

## 7. Test and CI evidence

| Check | Result | Where |
|---|---|---|
| Lint, format, typecheck | passed | report §3 |
| Unit | 371 passed | final regression run 49782210932 (`17253a8`) |
| Database, storage, PDF | 444 passed | same |
| E2E (Playwright) | 28 passed | same |
| Build | passed | same |
| `check-no-faults` | passed (no fault-injection code in the built server files) | report §3 |
| `npm audit --audit-level=high` | 0 high-severity vulnerabilities | report §3 |
| Report commit `d83bbad` | CI run 49784106672, success | report §2 |
| Addendum `10f9128` | CI run 49869873030, success | GitHub Actions |
| Manual soak (D58) | run 49848933700 on `d83bbad`, 2026-12-16 16:39:49–17:16:10 UTC, success: 4 test files, 5 tests | report §4a |

Soak run 49848933700:

| Scenario | Results |
|---|---|
| B1 | 2,046 jobs, all succeeded; 2,100 handler runs, 55 with injected failures; 1 unreported outcome; 0 crashed workers; no ledger drift |
| B8 | 100 organisations charged once each; 121 `CLASSIFICATION_CHANGED`, 279 `in_progress`; request p50 8.2 s, p95 9.4 s |
| B11 | 44.58 MiB package, 16 files, verified |
| B12 | 5,000 organisations, 101 batches; batch p50 114 ms, p95 150 ms, max 290 ms |

CI history during Stage 4 included three failed runs, each explained and fixed before the next
sub-stage (report §2):

- 49749539198 on `743d2ac`;
- 49765299290 on `513dd57`;
- 49780583399 on `bf0e482`.

These tests were not re-run for this record.

## 8. Evidence limitations

- **Evidence boundary.** All results come from local machines, CI or GitHub-hosted runners with
  throwaway local Supabase stacks. They do not establish the behaviour of hosted Supabase, Vercel
  functions (memory, cold starts, `after()` lifetime, cron scheduling) or hosted Chromium (D36).
- **B1 unreported outcome (GitHub run).** One handler run finished but its outcome could not be
  recorded. The job still ended exactly once, as `succeeded`. The run log does not say which of the
  three runner cases occurred. The likely case — a stale `fail_job` arriving after the generation
  had already committed — is an **inference, not direct evidence** (S4-04). It is not a lost job
  and not a confirmed defect.
- **Fairness** is proven on a test clock only. Hosted wall-clock fairness has not been established.
- **Soak coverage.** The soak ran once on GitHub (D58) and is not scheduled, so later changes are
  not soaked unless someone runs it. B1's mix contains few generations; B8 covers generation load.
- **Condition and decision wording** comes from the owner's confirmation, not from a stored
  historical document (§1).
- **The acceptance review** relied on repository content at `d72ad7a`. It did not run tests or
  inspect hosted systems.

## 9. Acceptance review findings S4-01 to S4-08

None of these follow-ups is implemented by this record. No severity is changed, and no finding is
declared resolved, except S4-01 as described in its row.

| Finding | Subject | Disposition |
|---|---|---|
| S4-01 (Medium) | The wording of the five conditions and the D55–D58 approvals is not recorded in the repository | Addressed **by this record** (owner decision recorded on 19 December 2026, §12): §3 and §4 record the owner-confirmed wording, with the uncertainty stated in §1. |
| S4-02 | `docs/architecture/overview.md` describes "chained draining" | Follow-up: correct the wording in `overview.md`. Non-blocking post-acceptance follow-up, as the review recommended; not a precondition of acceptance (§12). Not corrected here; it stays open after acceptance. |
| S4-03 | `.github/workflows/soak.yml` pipes through `tee` without `pipefail` | Follow-up: add `pipefail` to the soak workflow. |
| S4-04 | B1 unreported outcome reporting | Follow-up: clarify B1 runner reporting (which case occurred). |
| S4-05 | Stage 4 flags (`strict_claim_filter`, `inline_reap`, `job_lanes`, `billing_fanout`) are seeded on by their migrations; the report did not list this | Follow-up: review the flag seeding before any hosted migration or activation. |
| S4-06 | Scan recovery covers only `SCANNER_ERROR`; rescan limited to 100 documents in no defined order | Follow-up: review scan recovery beyond `SCANNER_ERROR` and the 100-document limit. |
| S4-07 | Stage 4 test-timing flake | Keep the record that it was fixed in Stage 7.1 (`efef5ce`). |
| S4-08 | N10: administrator id trusted, MFA not verified in the database | Follow-up: resolve N10 before the Admin Console is operational. Not resolved. |

## 10. Open pre-production requirements

Stage 4 acceptance does not close any of these:

- **D36:** hosted Chromium, rendering time and memory.
- **D47:** paid alerting and operational monitoring (queue health is log-only).
- **D31:** e-mail provider. Billing e-mail stays at-least-once until a provider with a verified
  idempotency guarantee is approved and integrated.
- **Platform Admin Console** (a mandatory pre-launch milestone) and **N10**.
- **S4-02 to S4-08** follow-ups (§9).
- Items that may stay open:
  - retry jitter (report §13 item 3);
  - the bounded inline reap limit of 10 (item 4);
  - hosted wall-clock fairness (item 5).
- Legal, privacy, accounting, infrastructure and launch requirements recorded elsewhere.

## 11. Exclusions and continuing governance restrictions

**Outside Stage 4 acceptance:**

- D36, D47 and D31;
- the Platform Admin Console and N10;
- hosted Supabase migrations and flag activation; Vercel deployment or previews;
- production readiness or production authorisation;
- live Stripe; AI processing of real documents;
- pricing, credit or regulatory rule changes;
- X-D0, X-D11, R-D4b, migration 3900 and Stage 7.4b;
- any later stage or milestone.

**Continuing restrictions** (unchanged by this record or by its signature):

- X-D0, X-D11 and R-D4b are **not approved**. Migration 3900 is **not authorised**.
- Stage 7.4b is **not accepted**. Production is **not authorised**.
- AI stays disabled for real documents. `pdf_generation` stays off outside local and test (D37).
- Stripe stays in test mode; no live payments.
- No hosted database change, deployment, customer communication or real customer data.
- The switches `plan_changes`, `credit_rollover` and `signup_credits` stay off.

Accepting Stage 4 must not be read as approval to activate any flag, apply any migration to a hosted
database, or enable any hosted service or production capability.

## 12. Formal owner decision

**Owner decision: ACCEPT WITH CONDITIONS** (recorded on 19 December 2026).

The record was proposed as "ACCEPT WITH CONDITIONS — AWAITING EXPLICIT OWNER SIGN-OFF". On
19 December 2026 the owner instructed that the decision be recorded as ACCEPT WITH CONDITIONS. The
decision and its date are entered in the fields below. The owner's personal signature or approval
reference is not entered on the owner's behalf; that field is left for the owner to complete
personally.

The acceptance covers the following, on the evidence in §5–§8:

- Stage 4 as implemented up to `10f9128`, with the five conditions as recorded in §3 and D55–D58 as
  recorded in §4;
- the follow-ups in §9 and the requirements in §10 remain open;
- the exclusions and restrictions in §11 apply.

**How the parts of this record relate to the verdict:**

1. **The five mandatory conditions (§3)** were set in the Stage 4 authorisation. They are
   requirements on the implementation and are assessed in §3. Each is met within the limitations
   recorded there: hosted cron and wall-clock fairness unverified, at-least-once e-mail, and N10.
   They are not new conditions created by this acceptance.
2. **The seven acceptance criteria (proposal §4; §5 here)** are the proposal's tests of completion.
   Six pass. Criterion 6 is partial only because of S4-02.
3. **S4-02** is treated as a **non-blocking post-acceptance follow-up**, as the acceptance review
   recommended. It is **not** a formal condition that must be satisfied before acceptance becomes
   effective. Accepting on this basis means accepting criterion 6 as partial, with S4-02 open.
4. **S4-03 to S4-08** are likewise non-blocking post-acceptance follow-ups (§9). None is resolved
   by this record or by the owner's decision.
5. **"With conditions"** in the verdict means: acceptance is effective from the owner's decision, and
   it is subject to the open follow-ups S4-02 to S4-08, the open requirements in §10 and the
   restrictions in §11. None of these is a precondition that must be met before acceptance takes
   effect.

Acceptance does not certify that outstanding hosted-environment or pre-production requirements have
been satisfied. Those requirements remain mandatory before the relevant hosted or production
capabilities can be authorised, regardless of Stage 4 acceptance.

Before deciding, the owner could have made S4-02 a precondition of acceptance; that would have been
recorded in the "Changes" field below. The owner's instruction recorded no such change.

Complete these fields only after the owner has personally reviewed and approved this acceptance record.

| Field | Entry |
|---|---|
| Owner decision (accept with conditions / accept / reject / changes required) | ACCEPT WITH CONDITIONS |
| Changes to the conditions or decisions as recorded in §3 and §4, or to the treatment of S4-02 to S4-08 (above), if any | None recorded in the owner's instruction |
| Owner signature or written approval reference | *To be completed personally by the owner* |
| Acceptance date | 19 December 2026 |
