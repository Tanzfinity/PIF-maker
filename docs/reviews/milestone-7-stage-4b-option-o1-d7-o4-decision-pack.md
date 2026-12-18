# Stage 7.4b Option O-1 — Decision pack: O1-D7 and O-4

**Status:** **O1-D7 APPROVED — O-4 APPROVED (owner, 2026-12-18; §6) — STEP 9 AUTHORISED.** Prepared after steps 1–8 of O1-D10 (`milestone-7-stage-4b-option-o1-implementation-report.md`). Performance acceptance pending; Stage 7.4b not accepted; production not authorised.

**References:**
- specification revision 6 (`9022374`), §14 and §18 criterion 10;
- O1-D10 decision record §6 (performance gate) and §9.1 (blocker);
- independent design review §6.2;
- Option B harness `tests/migration/perf-invoice-e2e.test.ts`.

---

## 1. Why a decision is needed

Criterion 10 needs the formal Option B comparison against the Stage 7.4a application, and that comparison needs two things that are not approved:
- **O1-D7:** the 7.4a application can only be run from its own source tree at `2ec84d5`. Specification §14.2 says so.
- **O-4:** the measurement method must be fixed by the owner **before** the formal run. A method chosen after seeing results would amount to selective re-running.

D-R3-4 is unchanged either way.

---

## 2. O1-D7 — temporary detached checkout of `2ec84d5`

| Item | Proposed scope |
|---|---|
| **Purpose** | Run the unchanged 7.4a application (webhook, Stripe client, fake) as the **baseline side** of the Option B measurement. Nothing else. |
| **Baseline** | Commit `2ec84d5` (the 7.4b implementation baseline). Its `lib/payments/*` code is the 7.4a invoice path. |
| **Form** | `git worktree add --detach <scratch>/wt-74a 2ec84d5`, outside the repository working tree (the session scratchpad). This is the same mechanism as the earlier 7.4b performance verification. |
| **Files added to it** | Only the measurement harness: `tests/migration/perf-invoice-e2e.test.ts`, its `harness.ts` dependencies and the vitest config, copied byte-identically from the branch. The SHA-256 of each copied file is recorded. No application file is changed. |
| **Dependencies** | `npm ci` from `2ec84d5`'s own lockfile, inside the worktree. |
| **Environment** | Local stack only. Twin `m7_e2e_74a` (Stage 7.2 file set plus 3400–3700) is served by its own local PostgREST, and twin `m7_e2e_74b` (plus 3800, 3850, 3860) by another. Fake Stripe only. All switches stay off. No hosted database, no live key, no network beyond the local Docker stack. |
| **What it is** | A measurement fixture only. It is never committed, pushed, merged or deployed, and never used for functional testing or as evidence of 7.4a correctness. |
| **Cleanup** | Done after the run, failed runs included: `git worktree remove --force` and `git worktree prune`; drop both twins and the PostgREST containers; delete the copied harness and any env files (mode 600, never printed). |
| **Verification after cleanup** | `git worktree list` shows only the main tree. `git status` is clean. `git rev-parse HEAD` and the branch tip are unchanged. `git log origin/<branch>..` shows no new commit from the worktree. No `m7_e2e_*` database or `pif-*-rest` container is left. |
| **Branch effect** | None. The detached worktree has no branch, and the development branch is never checked out in it. |

**Recommendation:** approve O1-D7 with exactly this scope. Without it, criterion 10 cannot be met and Stage 7.4b cannot be accepted. No substitute comparison is proposed: P-D2 against 3850 would change an acceptance criterion.

---

## 3. O-4 — measurement method

### 3.1 Proposed fixed protocol

This is the current method (the performance verification report §5.1 and the 3850 implementation report §12), stated in full and frozen before the run.

| Element | Proposed |
|---|---|
| **Sides** | a = `m7_e2e_74a` with the `2ec84d5` application (O1-D7). b = `m7_e2e_74b` with this branch's O-1 application. |
| **Workload** | End-to-end `invoice.paid` through the real handler, fake Stripe and the local PostgREST: **renewal** (`subscription_cycle`, stored subscription) and **first sight** (`subscription_create`), alternating in each cycle. A purchase, a generation hold and an expiry run untimed in every cycle (the P-1 shape). Every timed call must return 200 `processed`; any other result invalidates the batch. |
| **Sizes** | One session: 400 cycles. 8 sessions: 8 × 50 cycles. 10 untimed warm-up cycles per batch. |
| **Rounds** | 3 alternating rounds per mode: a→b, b→a, a→b. Both modes are run within each round before moving on. The rounds are fixed in advance: no extra round, no repeat. |
| **Hardware and runtime** | This container (4 vCPU, 15 GB RAM), PostgreSQL 17.12 (local Supabase stack), Node 22, PostgREST per twin from the stack's image. The same for both sides, and recorded in the evidence. |
| **Concurrency controls** | No other test, build or Docker workload runs during a round; this is checked and recorded before each batch. Pool sizes are as in the harness. One batch at a time. |
| **Statistics** | Per scenario × mode × round: p50, p95, mean, n. Pooled across the 3 rounds: the same, plus 10,000-sample bootstrap 95 % intervals for p95 and the mean difference (b − a). |
| **Criterion** | D-R3-4 unchanged: added p95 ≤ 5 ms **and** relative p95 ≤ 25 %, in **every** round (12 checks) **and** pooled (4 checks). |
| **Request trace** | 8 PostgREST requests per regular `invoice.paid` on side b (O1-D11): required, not sufficient. |

### 3.2 Noise, outliers and invalid runs

- **No outlier removal.** Every timed sample counts. p95 is computed on all samples.
- **Invalid batch:** only for an objective, pre-stated cause:
  - a timed call that is not 200 `processed`;
  - a harness crash;
  - a concurrent workload found by the pre-batch check.

  An invalid batch is reported with its cause, and the whole round is repeated **once**, in the same order. A second invalid batch stops the run and goes to the owner. A slow but valid batch is **never** invalid.
- **No discarded round, no selective re-run, no threshold change.**
- **Noise context (diagnostic only):** P-D1, an A/A run of b against b, uses the same protocol and is reported beside the results. It may explain a failure but never turns a failed check into a pass (specification §14.3).

### 3.3 Paired method and reproducibility

- **Pairing is by round:** each round runs a and b back to back in alternating order, so slow drift of the host affects both sides. The comparison is between sides within a round, and pooled; it is not paired per cycle. This matches the method of record.
- **Reproducibility:** fixed seeds for Stripe ids. The commands, environment, file SHA-256s, raw per-sample JSON per batch and the bootstrap seed are kept as evidence. The harness and protocol are committed **before** the run.

### 3.4 Alternatives considered (not recommended)

- **Per-cycle interleaving of a and b,** which gives finer pairing. It changes the method of record and was not validated by any earlier review.
- **More rounds with a majority rule.** This would weaken "every round".
- **Trimming the top 1 %.** This is outlier removal, and it changes what p95 means.

Each of these would be a methodology change after the fact for this stage.

### 3.5 Known risk (indicative, specification §14.5)

Even with a true effect of 0 ms, at least one of the 12 per-round checks fails with a probability of about 35 %. At a true −1 ms the probability is about 16 %. The owner should know this before approving: under D-R3-4 a single round failure stops the work, and no re-run is allowed.

**Recommendation:** approve O-4 as §3.1 to §3.3, the current method, made explicit and frozen. Confirm D-R3-4 unchanged.

---

## 4. What stays unchanged and open

- D-R3-4 is unchanged.
- Option A is reported, with U-3 left to the owner.
- The 22 standard D-R3-4 measurements and P-D1 to P-D4 belong to step 9 and have **not** been run.
- U-3, U-4, U-6, O-4 (until decided), F-13 and F-14 stay open.
- All switches stay off.
- No production deployment, hosted migration, live Stripe or customer e-mail.
- Stage 7.4b is **not accepted**.

## 5. Decisions requested

1. **O1-D7:** approve, approve with changes, or reject the §2 scope.
2. **O-4:** approve the §3 protocol, approve a different fixed protocol, or reject.
3. Whether, after approval, step 9 should run in full: Option B, Option A, the 22 measurements and the diagnostics.

---

## 6. Owner decision (2026-12-18)

The owner explicitly approved:

1. **O1-D7:** the temporary detached checkout of `2ec84d5`, exactly within the scope, safeguards and cleanup of §2.
2. **O-4:** the complete measurement protocol of §3.1–§3.3, **without modification**.
3. **Step 9:** the complete performance verification, made up of:
   - Option B against the 7.4a baseline;
   - Option A;
   - all 22 standard D-R3-4 measurements;
   - diagnostics P-D1 to P-D4;
   - request-count verification and evidence collection.

**Mandatory conditions:**
- These decisions are recorded and pushed in a separate documentation commit before any measurement.
- The protocol is frozen before it runs.
- All raw results, per-round and pooled statistics, bootstrap intervals, commands, environment details and evidence are preserved.
- No outlier removal, and no discretionary re-run of a valid measurement.
- An invalid batch is repeated only under the objective conditions of §3.2, and at most once.
- D-R3-4 is unchanged: every required per-round and pooled check must pass. A failed valid measurement is a failed gate. It is not averaged away, and no other comparison is substituted for it.
- The A/A diagnostic (P-D1) is run, but it never excuses or converts a failure.
- No competing workload may run, and this is confirmed before each batch.

**O1-D7 restrictions:**
- detached checkout of `2ec84d5` only;
- only the approved harness and its exact dependencies are copied in, with their SHA-256 recorded;
- local disposable databases and fake Stripe only;
- nothing in the checkout is modified or committed;
- everything is removed afterwards, including after a failure;
- the branch, HEAD and working tree are verified unchanged.

**Still prohibited:**
- hosted migrations, and preview or production deployment;
- live Stripe or real billing, customer e-mails, live AI and paid infrastructure;
- migration 3900 and OD-2b;
- any switch on.

**After step 9:** a complete evidence report, then a stop for independent technical audit and separate owner acceptance. Finishing the measurements does not accept Stage 7.4b and does not authorise production.

**Status:** O1-D7 APPROVED — O-4 APPROVED — STEP 9 AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
