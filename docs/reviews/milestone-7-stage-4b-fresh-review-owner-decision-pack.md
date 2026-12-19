# Milestone 7 Stage 4b — owner decision pack after the fresh-session independent review

**Date:** 2026-12-18
**Baseline:** `b926fd1a51150c59b5545a46312f68bf138b593c`. HEAD equals `origin/claude/trusting-newton-z6kose`, the working tree is clean, and nothing has changed since the review.
**Authorisation:** documentation only. This pack records **no** owner decision and authorises **no** implementation, measurement, CI change or test change.

**Source review:** `docs/reviews/milestone-7-stage-4b-option-o1-fresh-session-independent-review.md`.
- It was written by a fresh-context reviewer agent with no access to the implementation conversation.
- It is independent **in context, not in model family**.

**Who prepared this pack:** the implementing session. That session also wrote the O-4 decision pack, the frozen step 9 protocol, the step 9 report and the two earlier same-session reviews.
- Every statement below was re-checked against the repository at the baseline, and the file and line references are given.
- The recommendations are the preparer's. They are kept separate from the owner decisions, and none is approved.

**Status at preparation (`49cb29e`):** FRESH REVIEW DECISION PACK PREPARED — FIVE OWNER DECISIONS PENDING — O-1 PRESERVED — OPTION B VERIFIED SUBJECT TO FR-03 RATIFICATION — D-R3-4 21/22 FAILED — F-14 UNRESOLVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

**Owner decisions recorded 2026-12-18 (§8):** FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TARGETED TESTING AUTHORISED — O-1 CI COVERAGE AUTHORISED — V-DR34-2 AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

Sections 0 to 7 below are kept as prepared. "This pack records no owner decision" applies to them; §8 is the record of the decisions.

---

## 0. Established conclusions (not up for decision here)

| Item | Position | Basis |
|---|---|---|
| O-1 (3850, 3860, webhook) | Preserve unchanged; no concrete defect found | Fresh review §5, §13 |
| Option B | Independently verified: 32/32 limit checks pass. Formally subject to Decision 2 | Fresh review §6.1. Same values in the step 9 report §3 |
| Regular `invoice.paid` path | 9 → 8 PostgREST requests, independently verified | Archived trace: 7,200/800 against 6,400/800. CI test O-T7 |
| `expiry` | Cause inconclusive; the recorded measurement **failed** | Fresh review §7 |
| D-R3-4 | **21/22 FAILED.** It is never re-labelled, averaged or replaced | Step 9 report §1; register |
| F-14 | Existing behaviour confirmed; the 7.4b extension is **unverified** | §4 below |
| Stage 7.4b | NOT ACCEPTED | — |
| Production | NOT AUTHORISED | — |

---

## Decision 1 — Interpretation of the approved O-4 sample sizes

### 1.1 Evidence

| Source | Exact text or value |
|---|---|
| O-4 decision pack §3.1 (`docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md`, line 52) | Table row **Sizes**: "One session: 400 cycles. 8 sessions: 8 × 50 cycles. 10 untimed warm-up cycles per batch." It sits in a table whose **Sides** and **Workload** rows describe Option B only (`m7_e2e_74a` against `m7_e2e_74b`, end-to-end `invoice.paid`) |
| Decision register (`docs/decisions/0001-open-decisions.md`, line 457) | "O-4: the measurement protocol of §3.1–§3.3 there, without modification (3 alternating rounds, **400 one-session and 8 × 50 eight-session cycles**, …). **Step 9 covers Option B, Option A, the 22 D-R3-4 measurements**, P-D1 to P-D4 and request counts." |
| Frozen step 9 protocol §3 (line 103) | D-R3-4 command `M7_MIGRATION=1 M7_PERF_O1=1 npx vitest run --project migration tests/migration/perf-rev3.test.ts`, described as "3 rounds as built into the file". **No size variables are set.** The Option A command (line 102) sets none either |
| `tests/migration/perf-rev3.test.ts` lines 70 and 73 | `CYCLES = M7_PERF_CYCLES ?? 100`; `CONC_CYCLES = M7_PERF_CONC_CYCLES ?? 25` |
| `tests/migration/perf-terms-paired.test.ts` lines 38–40 | Option A defaults: workload 200, probe-only 400, concurrent 50 |
| Archived configurations | D-R3-4 `drr34/perf-7.4b-o1-vs-7.4a.json`: `cycles_single` 100, `cycles_per_session` 25 (n = 270 and 360). Option A `optionA/perf-7.4b-o1-terms-paired.json`: `workload_single_cycles` 200, `probe_only_single_cycles` 400, 8 × 50. Option B: 400 and 8 × 50 in every batch |
| Earlier D-R3-4 runs of record | 400 and 50: Stage 7.4a report line 349 (`M7_PERF_CYCLES=400 M7_PERF_CONC_CYCLES=50`); Stage 7.4b report §11. Stage 7.2 report line 199: 400 and 60 |

### 1.2 The ambiguity

- **Pack text:** read narrowly, the O-4 pack fixes sizes only for the Option B harness.
- **Register entry:** read naturally, the register approves O-4 with those sizes for a step 9 that includes the 22 D-R3-4 measurements and Option A.
- **Frozen protocol:** it did not carry the sizes over to the other measurements, and it did not say that they used their harness defaults.

As a result, the D-R3-4 run had about 23 % of the one-session samples and 38 % of the concurrent samples of the earlier runs of record. The step 9 report states those sizes (§4) but does not list them among its irregularities (§2).

### 1.3 Options

| Option | Meaning | Consequence |
|---|---|---|
| **1-A** | O-4 sizes governed **every** step 9 timing measurement | The D-R3-4 run and Option A are recorded as **deviations** from the approved protocol. D-R3-4 stays 21/22 FAILED. Option A stays diagnostic (U-3) |
| **1-B** | O-4 sizes governed **Option B only**; the other measurements ran under their harness defaults | No protocol deviation. The record still states that the D-R3-4 run had lower power than the method of record. D-R3-4 stays 21/22 FAILED |
| **1-C** | 1-A for the 22 D-R3-4 measurements; Option A sizes recorded as "not specified by O-4" | The D-R3-4 deviation is recorded. Option A is reported as run at harness defaults. D-R3-4 stays 21/22 FAILED |

### 1.4 Preparer's recommendation

**1-C.**
- The register is the owner's record, and every earlier D-R3-4 run of record used 400 and 50 or more. So the 22 measurements should be treated as having deviated.
- Option A is a diagnostic whose status is still open (U-3), and its harness has its own default sizes.

For any future frozen protocol: **state the sizes explicitly for every measurement.** A protocol that relies on built-in defaults is not frozen.

**Historical status under every option:** D-R3-4 remains **21/22 FAILED**. No historical result is altered.

---

## Decision 2 — Ratification of the mid-run pre-check correction (FR-03)

### 2.1 Evidence

- The O-4 decision pack §3.1–§3.3 was approved "without modification" (register line 457).
- The protocol froze at `48dc566`. Correction `0a1f02f` was committed 2026-12-18 at 19:09:14Z, after Option B attempt 1 was declared invalid.
- **What changed** (`git diff 48dc566 0a1f02f -- scripts/o1-step9/run-pairs.mjs`, 12 lines): the pre-check now reads `ps` state, records state-Z (defunct) processes under `zombies`, and stops counting them as competing. Nothing else changed: workload, order, sizes, statistics and criterion are the same.
- The correction is documented in protocol §7 and committed before the repeat. CI run 50368192283 passed on `0a1f02f`, first attempt.
- **No recorded owner approval exists** for the change.
- **The Option B series of record depends on it.** A defunct `[vitest-watchdog]` process was present before 11 of the 12 batches of `optionB/attempt-2` (`optionB.runner.jsonl`, verified).

### 2.2 Options

| Option | Meaning | Consequence |
|---|---|---|
| **2-A Ratify** | Accept §7 as a narrow technical correction to the instrument, not to the measurement | Option B stands as **verified, 32/32**, conforming to O-4 as corrected. The ratification is recorded with its date. Under 1-A or 1-C, the D-R3-4 size deviation is recorded independently |
| **2-B Do not ratify** | The correction was outside the approved protocol | Option B is **procedurally non-conforming**. Its figures stay in the record as measured but cannot serve as acceptance evidence for criterion 10 until a separately authorised verification runs. O-1 itself is unaffected (correctness evidence is separate) |

### 2.3 Preparer's recommendation

**2-A, with a standing rule for future frozen protocols:** any change to an instrument after the freeze stops the run until the owner approves it in writing.

**Why ratification is safe:**
- A defunct process uses no CPU or memory.
- The change did not touch the timed workload.
- The CPU, backend and container checks still applied, and they recorded 0.9–4.0 % host CPU before every batch of record.
- The correction was disclosed before it was used.

**Why the standing rule is still needed:** the implementing session decided the change alone, and the owner should not have to accept that pattern again.

---

## Decision 3 — A new, separately frozen D-R3-4 verification

### 3.1 Recommendation on authorisation

**Authorise one supplementary verification**, called V-DR34-2, under a newly frozen protocol. Without it, the performance gate for Stage 7.4b cannot be resolved either way: the step 9 run lacked the power and the raw data to tell a regression from variability (fresh review §7).

### 3.2 Proposed protocol content

The thresholds are unchanged: **added p95 ≤ 5 ms and relative p95 ≤ 25 %**, both required.

| Element | Proposed |
|---|---|
| Sides | Twin 3100–3700 against measured 3100–3860, as in step 9 |
| Sizes | **400 one-session cycles; 8 × 50 concurrent; 10 warm-up**, set explicitly (`M7_PERF_CYCLES=400 M7_PERF_CONC_CYCLES=50`) |
| Rounds and order | **4 rounds in ABBA order** (twin→measured, measured→twin, measured→twin, twin→measured), so that run position cancels. This changes the round count from 3 to 4 and is part of the owner's decision |
| Creation order | Both databases created from `m7_base`. Creation order drawn from a recorded seed, and both orders tried across the verification if it is repeated; or a fixed alternation documented in advance |
| Raw data | Every sample kept, per operation, per round, per mode, per side. Summary statistics computed by a committed analysis script |
| Statistics | Per round and pooled: n, p50, p95, p99, mean. Nearest-rank percentile as today. Bootstrap 95 % intervals (fixed seed, 10,000 resamples) for the pooled p95 difference and the mean difference |
| Server timing | `track_functions = 'pl'` on **both** databases, set as `supabase_admin` (role `postgres` was refused in step 9). `pg_stat_reset()` before each batch; `pg_stat_user_functions` captured after each batch |
| Pre-checks | Before **every** batch: no competing process (defunct processes recorded and not counted, if Decision 2 ratifies that rule), host CPU below 15 %, no unexpected container, no active foreign backend. This needs one process per batch, or an in-process check between batches |
| Workload symmetry | The measured-only `terms_lookup` probe is moved out of the subscription phase, to a separate timed phase after `expiry`, or dropped from this run. The phases that produce the 22 measurements are then identical on both sides |
| Environment | Recorded at start: commit, hashes of every harness and script, host CPU and memory, PostgreSQL version, Node version, container list |
| Outliers | No sample is removed |
| Invalid batch | **Only** for: a harness crash or failed assertion; a failed pre-check; a non-zero reconciliation. Defined before the run |
| Repeats | At most one repeat of an invalid batch's whole round, in the same order. A second invalid batch stops the run for the owner |
| Cleanup | Both databases dropped and verified absent; the branch is unchanged apart from the committed evidence |

**Harness changes needed first** (each needs implementation authorisation; none is authorised by this pack):
- `perf-rev3.test.ts`: raw-sample persistence, round count and order, creation order, moving the probe, per-batch hook or split.
- `checks.ts` `saveEvidence`, or a new writer.
- An analysis script.

### 3.3 Sub-decision 3-b: which checks are decisive

Historically, every accepted D-R3-4 run was decided on the **22 pooled measurements**: the harness has never produced per-round D-R3-4 values. The step 9 protocol line 12 says "in every round and pooled", but no D-R3-4 run has ever been evaluated per round.

With 4 rounds × 22 operations × 2 limits, per-round checks would add 176 tail comparisons. P-D1 showed per-round failures between identical databases (2 of 12 per-round p95 comparisons), so requiring every per-round check to pass would make a failure likely even with no true change.

| Option | Decisive checks |
|---|---|
| **3-b-i** | The 22 pooled measurements, each against both limits, as in every earlier D-R3-4 run of record. Per-round values reported, not decisive |
| **3-b-ii** | Pooled **and** every round. Stricter than any earlier D-R3-4 run; a high expected false-failure rate |

**Preparer's recommendation: 3-b-i.** It is the method by which every earlier D-R3-4 run was accepted. It does not change either threshold. Its defect in step 9 was too few samples, which the explicit 400 / 8 × 50 sizes address.

This is a choice about which comparisons count. It is not a threshold change, and the owner must make it **before** the run.

### 3.4 Rule for interpreting the result (to be fixed before the run)

1. **Step 9 is never replaced.** The step 9 result remains **21/22 FAILED** in every record, whatever V-DR34-2 shows. V-DR34-2 is recorded as a **supplementary verification**.
2. **V-DR34-2 passes** (all decisive checks pass both limits): the record states "step 9 failed 21/22; supplementary verification V-DR34-2 passed".
   - Whether that combination satisfies the performance condition for Stage 7.4b acceptance is a **separate owner decision**, taken with the evidence in view.
   - A pass does not by itself accept anything.
3. **V-DR34-2 fails** any decisive check:
   - the performance gate failure is confirmed with adequate power;
   - the server-function timings are used to locate the cost;
   - any optimisation needs its own specification and authorisation.
4. **V-DR34-2 is invalid** (a second invalid batch): it stops. It is reported as "not completed" and never counts as a pass or a fail.
5. A diagnostic (A/A, function timing) never turns a failed decisive check into a pass.

---

## Decision 4 — F-14 and the proposed 7.4b variant (billing integrity)

### 4.1 F-14: existing behaviour (confirmed in code and in a local test)

**Code** (`supabase/migrations/20261217003800_plan_changes.sql`):
- `record_invoice_paid` (lines 1135–1164) refuses only while a 7.4a change is pending (`CHANGE_PENDING`). Otherwise:
  1. it calls `app.upsert_payment` (line 1152), which returns the **existing** row for the invoice;
  2. it updates the status only if that row is `pending` or `failed`;
  3. it extends `subscriptions.paid_through` (lines 1160–1162);
  4. it ensures the allowance (lines 1163–1164).
- **Nothing checks or changes `billing_class`.**
- So an invoice first recorded `non_standard` (`change_pending`), and re-delivered after the hold clears, **grants the allowance and extends `paid_through` while the row stays `non_standard`**.
- By the 7.4a design, refunds and disputes of `non_standard` rows touch no allowance. A later refund or dispute of that invoice would therefore **not void or hold the credits it granted**.

**Tests:**

| Test | Exercises the sequence? | In CI? | What it shows |
|---|---|---|---|
| `tests/o1diff/o1-scenarios.test.ts` lines 450–476 | Yes: hold, staff resolution, second delivery | **No.** Run only by the local O-T6 differential | Allowance +1, `paid_through` changed, row still `non_standard` / `change_pending` |
| `tests/integration/db/o1-webhook.test.ts` lines 513–524, titled "F-14 pinned (characterisation)" | **No.** It sends one `invoice.paid` and checks there is one payment row; its comment defers to O-T6 | Yes | Only that the regular path is idempotent. **The title overstates what it covers** |

Register entry F-14 (line 482): "Open (Low, pre-existing). Owner question: whether this is intended."

### 4.2 FR-10: proposed 7.4b variant (**hypothesis; not reproduced**)

The reviewer's sequence:
1. A plan change is open at a boundary.
2. Stripe sends `invoice.paid` and `invoice.payment_succeeded` for the new period.
3. Both are deferred (500) during the 24 h window (OD-5).
4. Stripe retries each independently.
5. One retry after the window, with the change still unaccepted, is recorded as `non_standard` (`price_not_stored_product`).
6. The change is then accepted.
7. The other retry classifies as **regular** and, through the same `record_invoice_paid` path as F-14, grants the allowance while the row stays `non_standard`.

**Why this matters:** OD-2a and OD-2b reserve a credit for a period recorded non-standard to the dual-approved allowance-restoration process (staff proposal, second-administrator approval). This variant would grant it automatically.

**Not established:**
- whether the timings are reachable in practice;
- whether acceptance still occurs after the 24 h window;
- whether any other guard intervenes.

The reviewer did not trace it end to end, and no test reproduces it.

### 4.3 Owner options

| Option | Meaning | Consequence |
|---|---|---|
| **4-A Accept** | Declare F-14 and the variant intended behaviour | Credits can be granted on a row classed `non_standard`. Refunds and disputes of that invoice would not void or hold them. This conflicts with the OD-2a/OD-2b controls for the variant. Needs an explicit accounting position on refunds, disputes, entitlement periods and restoration |
| **4-B Reject; correct before acceptance** | Not intended. A correction is specified, authorised and implemented before Stage 7.4b acceptance | Needs a specification. The candidate directions (for example, refusing to grant on an existing `non_standard` row, or reclassifying under audit) each have accounting consequences. Nothing is implemented now |
| **4-C Defer pending a controlled local test** | Decide after the variant is reproduced or disproved, and after F-14 is pinned in CI | Stage 7.4b stays unaccepted meanwhile. Test work needs its own authorisation |

### 4.4 Preparer's recommendation

**4-C, then 4-A or 4-B on the evidence.** Do **not** declare the behaviour intended (4-A) without:
- evidence of whether the variant is reachable; and
- an accounting position covering refunds, disputes, entitlement periods and allowance restoration.

The confirmed F-14 inconsistency (credits granted, refund protection absent) is itself a reason for caution.

### 4.5 Targeted tests (local, fake Stripe; authorisation needed; nothing is implemented here)

| # | Test | Assertions |
|---|---|---|
| 1 | F-14 7.4a sequence: hold (`change_pending`) → staff resolution → second `invoice.paid` | Allowance, `paid_through`, `billing_class`, ledger rows; promote the existing o1diff case into a CI suite |
| 2 | Independent `invoice.paid` and `invoice.payment_succeeded` retries for one invoice | Order permutations; exactly one payment row; consistent class |
| 3 | Delivery at boundary + 24 h − ε and + 24 h + ε (OD-5) | Deferral before; `price_not_stored_product` after, with the change unaccepted |
| 4 | Plan-change acceptance between the two deliveries of test 3 | Whether the second delivery grants (the FR-10 variant), and the row's class |
| 5 | Duplicate delivery and reversed ordering | Idempotence; no second grant |
| 6 | Refund and dispute of the invoice after tests 1 and 4 | Whether credits are voided or held, against the OD-2b and D6/D8 rules |
| 7 | Invariants after every case | Ledger ↔ balances reconcile (`reconcile_balances`, `reconcile_lots`); `paid_through` ↔ granted periods; `billing_class` ↔ allowance existence |

---

## Decision 5 — O-1 migration and rollback coverage in CI

### 5.1 Current state (verified)

**What CI runs:**
- `.github/workflows/ci.yml`: one job, `quality` (30-minute timeout). It runs `test:unit`, then `supabase start` (all migrations forward), then `test:db`, the build and `test:e2e`.
- `vitest.config.mts` line 62: the `migration` project exists only when `M7_MIGRATION` is set. CI never sets it.
- `tests/o1diff/**` runs only through `vitest.o1-diff.config.mts`, launched by `tests/migration/o1-differential.test.ts` (line 53).

**Not in CI:**

| File | Covers |
|---|---|
| `tests/migration/stage74b-o1.test.ts` | O-T1 (apply, refusals, rollback, re-apply), O-T2 (3850 rollback refused while O-1 exists) |
| `tests/migration/stage74b-read-context.test.ts` | 3850 apply, refusals, U-2 guard, rollback order |
| `tests/migration/o1-twin-cases.test.ts` | O-T9b C1 race (line 163), O-T10 atomicity and pagination errors (line 301), O-T11 multiple open requests (line 409) |
| `tests/migration/o1-differential.test.ts` with `tests/o1diff/**` | O-T6, 725-case differential (including the real F-14 sequence) |

**No rollback script is exercised in CI.**

**Prerequisites:**
- **`m7_base` template:** built by `scripts/m7-template.sh`, which **resets the local database to 20261216003000**, copies it, then runs `supabase migration up --local`. It must not run before or during steps that use the main database.
- **psql:** used by the template script. Present here (16.15); assumed present on `ubuntu-latest`, to be confirmed in the trial run.
- **Docker:** `o1-twin-cases` and the differential start a `postgrest/postgrest:v16.7` container per twin (`o1-twins.ts` line 74), using the configuration of `supabase_rest_pif-studio`.
- **Service-role key:** `o1-twin-cases` loads `.env.local` itself (line 31), which `scripts/local-env.sh` writes from the stack's local demo keys. No repository secret is needed.

### 5.2 Proposed design (not implemented; needs owner approval)

**Every push: a new, separate job `o1-migration`** in `ci.yml`, so that the `quality` job's 30-minute budget and its main database are untouched.

```yaml
  o1-migration:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    env:
      SUPABASE_TELEMETRY_DISABLED: '1'
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version-file: .nvmrc
          cache: npm
      - run: npm ci
      - name: Start local Supabase
        run: npx supabase start -x realtime,imgproxy,edge-runtime,logflare,vector,supavisor,studio,postgres-meta
      - name: Write local environment
        run: LOCAL_AI_MOCK=true ./scripts/local-env.sh
      - name: Build the m7_base template (resets and restores the local database)
        run: bash scripts/m7-template.sh
      - name: O-1 migration, rollback, race, atomicity and multiple-open-request tests
        run: >
          M7_MIGRATION=1 npx vitest run --project migration
          tests/migration/stage74b-read-context.test.ts
          tests/migration/stage74b-o1.test.ts
          tests/migration/o1-twin-cases.test.ts
```

- **Expected coverage:** O-T1, O-T2, 3850 refusals and U-2 rollback order, O-T9b, O-T10, O-T11. Locally these reported 7/7, 18/18 and 10/10 (implementation report line 164; not re-run for this pack).
- **Explicit file list:** this keeps the performance harnesses (`perf-*.test.ts`) and older stage files out without new configuration.
- **Cost and complexity:** one extra parallel job per push. Its duration is **not measured**: it adds `npm ci` and `supabase start` (several minutes each) plus template creation and the three files, which clone databases with the Supabase CLI. **A trial run on a branch is needed** to measure it before the job is made required.
- **Fallback if the job proves too slow for every push:** make it a required manual run before any acceptance decision.

**Manual workflow `o1-differential.yml`** (`workflow_dispatch`, on the pattern of `soak.yml`, no schedule without owner approval):
- the same set-up steps, then:
  ```bash
  M7_MIGRATION=1 npx vitest run --project migration tests/migration/o1-differential.test.ts
  ```
- **Coverage:** O-T6 (725 cases, R against N, two PostgREST containers) and the full `tests/o1diff/**` suite.
- Run it before any acceptance decision that relies on O-1 equivalence.

**Performance:**
- No `perf-*.test.ts` file runs on shared CI runners. Performance verification stays local and frozen (Decision 3).
- D-R3-4 is never weakened or bypassed by a CI arrangement.

**F-14 tests:**
- The CI test titled "F-14 pinned" (`o1-webhook.test.ts` lines 513–524) should be **replaced or retitled**: it does not run the hold → clear → second-delivery sequence.
- The real sequence (o1diff lines 450–476) should be promoted into a CI suite.
- Tests for the 7.4b variant are added only after Decision 4 sets the intended outcome.
- All of these are test changes and need authorisation.

### 5.3 Owner options

| Option | Meaning |
|---|---|
| **5-A** | Authorise the `o1-migration` job (after a trial run), the manual differential workflow and the F-14 test correction |
| **5-B** | Manual workflows only (both suites), each a required run before acceptance decisions |
| **5-C** | No CI change now |

**Preparer's recommendation: 5-A.** The rollback guards and the C1-race protection are the reasons O-1 exists, and today nothing in CI would catch a regression in them.

---

## 6. Additional review findings (recorded; no decision requested)

### FR-06 — P-D3 arithmetic correction (diagnostic server time, **not** a D-R3-4 measurement)

Verified against `pd3/function-stats.txt` in the archive:
- On `m7_e2e_3850`, `invoice_classification_context` has a total of 0.371 ms = self 0.240 + nested `subscription_terms_for_invoice` 0.131. Both functions ran 1,200 times, so the latter ran only nested.
- The step 9 report (line 246) adds 0.131 a second time to reach "4.431".

| Figure | Value |
|---|---|
| 3850 path, corrected | 0.371 + 3.929 = **≈ 4.300 ms** |
| O-1 `record_subscription_invoice_paid` | **≈ 4.849 ms** |
| Difference | **≈ +0.55 ms**, not +0.42 ms |

The step 9 report and the earlier same-session audit are **not edited**. This pack is the record of the correction.

### FR-09 — possible additional server CPU under load (**hypothesis**)

- **Source:** the reviewer's analysis of the 10 ms `pg_stat_activity` sampler in the Option B batches. It suggests more server-active time per O-1 call (+0.2 to +1.5 ms one-session, +1.7 to +4.5 ms 8-session), mostly "CPU (no wait event)".
- **Status:** a sampling proxy, not a measurement. It agrees in direction with FR-06.
- **It is not a proven regression and creates no new threshold.** If Decision 3 is authorised, function timing on both sides would measure it properly.

### FR-04 and FR-08 — measurement design (recorded)

- **FR-04:** the D-R3-4 run had one standalone pre-check (CPU 1.8 %) before a single 118 s process covering all 12 batches (`drr34/attempt-1/drr34.runner.jsonl`). This is not one check per batch.
- **FR-08:**
  - the measured database is always created second (`perf-rev3.test.ts` lines 261–262; Option B twin order 74a → 74b);
  - `perf-rev3` times an extra `subscription_terms_for_invoice` call on the measured side only (line 174);
  - 3 alternating rounds leave the measured side second in its pair in 2 of 3 rounds.

Both are addressed by the Decision 3 protocol. The historical records are not corrected silently; this pack is where they are recorded.

---

## 7. Summary of decisions requested

| # | Question | Options | Preparer recommends |
|---|---|---|---|
| 1 | Scope of the O-4 sizes | 1-A all, 1-B Option B only, 1-C D-R3-4 yes and Option A unspecified | 1-C |
| 2 | Pre-check correction (FR-03) | 2-A ratify, 2-B do not ratify | 2-A plus a standing rule |
| 3 | Supplementary D-R3-4 verification | authorise V-DR34-2 (with 3-b-i or 3-b-ii and the §3.4 interpretation rule), or not | authorise, 3-b-i |
| 4 | F-14 and the FR-10 variant | 4-A accept, 4-B reject and correct, 4-C defer pending tests | 4-C |
| 5 | CI coverage | 5-A job and manual workflow, 5-B manual only, 5-C none | 5-A |

**Evidence gaps that prevent a firmer recommendation:**
- The `expiry` raw samples do not exist (Decision 3 cannot be avoided).
- The FR-10 variant is unreproduced (Decision 4 cannot be closed).
- The CI job duration is unmeasured (Decision 5 needs a trial).
- The 3800-only D-R3-4 figures were never committed.
- FR-09 rests on sampling only.

Every implementation, test, harness, CI or measurement step above needs its own authorisation. **No decision is recorded by this pack.** U-3, U-4, U-6, F-13, F-14, N10, D30, D31 and D78 stay open. Switches stay **off**.

---

## 8. Owner decisions (2026-12-18)

The owner approved the five recommendations of this pack. The wording below is the owner's, as given in the instruction "Record Five Owner Decisions and Prepare Authorised Next Steps" (baseline `49cb29e`). The register (`docs/decisions/0001-open-decisions.md`) and `CLAUDE.md` record the same decisions.

### FR-Q1 — O-4 sample-size scope: **Option 1-C**

The approved O-4 sample sizes applied to the 22 D-R3-4 measurements, but not Option A.
- The D-R3-4 sample-size deviation is recorded: step 9 ran the 22 measurements at 100 one-session and 8 × 25 concurrent cycles (n = 270 and 360 pooled) instead of the approved 400 and 8 × 50.
- Option A remains diagnostic and is recorded at its harness defaults (workload 200, probe-only 400, 8 × 50).
- The historical step 9 result remains **21/22 FAILED**.
- No historical result may be retrospectively changed or represented as passing.

### FR-Q2 — mid-run pre-check correction: **Option 2-A**

- **Ratified:** the narrow correction in protocol commit `0a1f02f`, which excludes defunct (state Z) processes from the competing-process count. They are still recorded. Nothing else is ratified as changed: workload, order, sizes, statistics and criterion are those of `48dc566`.
- **Consequence:** Option B stands as verified, 32/32, conforming to O-4 as corrected.
- **Standing governance rule:** *Any modification to a frozen measurement protocol, measurement instrument, pre-check or analysis method must stop the run until the owner explicitly approves the modification in writing.*
- The rule does not retrospectively imply that the original step 9 protocol was followed without modification. It was modified after freezing (FR-03), and the modification was ratified only after the event, by this decision.

### FR-Q3 — supplementary D-R3-4 verification: **V-DR34-2 authorised, Option 3-b-i**

One supplementary, separately frozen performance verification is authorised. **Decisive:** the 22 pooled D-R3-4 measurements. Per-round results are retained and reported but are not independently decisive.

Approved protocol requirements:
- 400 one-session cycles; 8 × 50 concurrent cycles; 10 warm-up cycles.
- Four rounds in ABBA order.
- Explicit sample-size configuration; no reliance on harness defaults.
- Every raw sample preserved.
- n, p50, p95, p99 and mean for each round and pooled.
- Bootstrap 95 % confidence intervals, fixed seed, 10,000 resamples, for the pooled p95 difference and mean difference.
- Server-side function timings recorded on both databases.
- Symmetric workloads on both sides.
- Database creation order and environment recorded.
- Pre-checks before every batch.
- No outlier removal.
- At most one repeat of an invalid batch's complete round, only for the pre-defined objective invalidation conditions. A second invalid batch stops the run for owner review.
- The original step 9 evidence and result are preserved.

Thresholds unchanged: **added p95 ≤ 5 ms and relative p95 ≤ 25 %**, both required for every one of the 22 pooled measurements.

A supplementary pass is recorded alongside step 9, never in place of it, and does not accept Stage 7.4b; that remains a separate owner decision. The §3.4 interpretation rule applies.

Implementation and execution of the harness are authorised. Before that: an implementation plan, inspection of the existing harness, and a frozen, committed protocol checked for internal consistency. The benchmark does not start before the freeze.

### FR-Q4 — F-14 and FR-10: **Option 4-C**

- The intended-behaviour decision is deferred until controlled local testing establishes the actual behaviour.
- **Authorised:** the seven targeted tests of §4.5, on disposable local databases with fake Stripe only:
  1. F-14: hold (`change_pending`) → staff resolution → second `invoice.paid` delivery;
  2. independent `invoice.paid` and `invoice.payment_succeeded` retries, including ordering permutations;
  3. delivery immediately before and after the 24-hour OD-5 boundary;
  4. plan-change acceptance between the two deliveries;
  5. duplicate delivery and reversed ordering;
  6. refund and dispute behaviour after the relevant sequences;
  7. ledger, balances, `paid_through`, billing classification and allowance invariants after every case.
- The real F-14 sequence is promoted into an automated CI test.
- The FR-10 variant is investigated separately and is not described as confirmed until reproduced.
- **Not authorised:** a billing correction; reclassification of historical payments; any change to allowance, refund or dispute policy; declaring the current behaviour intended. Results and possible corrective approaches go to a later owner decision.

### FR-Q5 — O-1 CI coverage: **Option 5-A**

Authorised, in this order:
1. **CI trial:** a separate `o1-migration` job, not a required check initially; the existing `quality` job and its database workflow untouched; the explicit migration file list of §5.2; run on a branch; total duration measured and repeatability verified; confirmation that `scripts/m7-template.sh` cannot reset or interfere with the `quality` job's database; Docker, psql, environment and local service-role configuration confirmed on GitHub Actions.
2. **Manual differential workflow:** `o1-differential.yml`, `workflow_dispatch` only, running the 725-case O-1 differential suite. No schedule without separate owner approval. Full test evidence preserved; available before any acceptance decision relying on O-1 equivalence.
3. **F-14 CI correction:** the test that claims to pin F-14 but does not run the sequence is replaced or retitled; the real sequence is added to the appropriate CI suite. No assumed FR-10 outcome is tested before the owner decides the intended behaviour.

Performance tests do not run on shared CI runners.

### Unchanged by these decisions

- O-1 (3850, 3860, webhook) is preserved; no change without a demonstrated defect and separate authorisation.
- D-R3-4 thresholds unchanged. Step 9 remains 21/22 FAILED.
- U-3, U-4, U-6, F-13, F-14, N10, D30, D31 and D78 stay open.
- Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off**.
- Prohibited: live Stripe, hosted migrations, deployment, customer e-mail, live AI, paid services, OD-2b and migration 3900, pricing or credit-policy changes.

Status: FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TARGETED TESTING AUTHORISED — O-1 CI COVERAGE AUTHORISED — V-DR34-2 AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

## 9. Owner decision VD-1 (2026-12-18): V-DR34-2 protocol revisions 2 and 3

The owner gave this approval under the FR-Q2 standing rule, in the instruction "Owner approval — V-DR34-2 protocol revisions 2 and 3 — execution authorised".

**Approved:**
- protocol revisions 2 and 3 (`docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md`; history and findings in its §14);
- **frozen reference `97c6d6bc95dfea2778b0cd0e788f086712b76da5`**.

**Authorised:**
- **one** V-DR34-2 run, under revision 3;
- executed from a clean detached worktree at the frozen commit;
- independent Git evidence captured first: `git rev-parse HEAD`, `git status --porcelain`, `git show -s --format=fuller HEAD`, the §7 hashes and file set, and the command and environment;
- the protocol's own commit, worktree, hash and conformance checks must also pass;
- no newer commit may be substituted.

**Low review notes:**
- **§11 formatting slip:** accepted as cosmetic; the frozen protocol is not edited.
- **`pdf_generation` timing** (turned on after the migrations, where `perf-rev3` turns it on before): accepted as a disclosed set-up difference. Its state is verified and reported on both databases, with confirmation that no migration changes it.
- **Frozen-commit check:** supplemented by the independent Git evidence. The analysis script is not modified.
- **Implementation plan:** its absence before the harness is acknowledged. A documentation-only execution plan is committed before the run.

**Stop conditions** (each reported as NOT COMPLETED or NOT CONFORMING, never as a pass or a fail):
- a mismatch in the commit, worktree or hashes;
- NOT CONFORMING;
- a second invalid batch;
- a required service or database not in the specified state;
- any need to change the protocol, instrument, pre-check or analysis;
- any unexpected condition that makes the measurement unreliable.

**Unchanged:**
- D-R3-4 thresholds (added p95 ≤ 5 ms **and** relative p95 ≤ 25 %, for each of the 22 pooled measurements);
- step 9 remains **21/22 FAILED**;
- Stage 7.4b is not accepted, and a pass would not accept it.
- No additional run, optimisation or production-readiness work is authorised.
- Scope is local only; switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off** outside temporary local test set-up.

Status: FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TESTED, UNRESOLVED — O-1 CI TRIAL PASSED — V-DR34-2 PROTOCOL REVISIONS 2 AND 3 APPROVED — ONE RUN AUTHORISED — PERFORMANCE ACCEPTANCE PENDING — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

### 9.1 V-DR34-2 executed (2026-12-19)

The single authorised run was made from a clean detached worktree at `97c6d6b`. The execution plan (`10c6f57`) was committed first, and the independent Git evidence was captured before the run (14/14 hashes match).

**Result:**
- CONFORMING (100/100 checks) and COMPLETED (16/16 valid batches, no repeat): **22/22 PASS**;
- largest added p95 +0.35 ms; largest relative p95 +4.6 %;
- one non-decisive per-round result over 25 % (round 3, concurrent `expiry`, +25.53 %).

Per §3.4 rule 2, the record reads: **"step 9 failed 21/22; supplementary verification V-DR34-2 passed".** Stage 7.4b is not accepted; performance acceptance is an owner decision. No further run, optimisation or production work is authorised.

Report: `docs/reviews/milestone-7-stage-4b-vdr34-2-report.md`; evidence: `docs/reviews/evidence/vdr34-2/`.

Status: FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TESTED, UNRESOLVED — O-1 CI TRIAL PASSED — V-DR34-2 EXECUTED ONCE (CONFORMING, COMPLETED): 22/22 PASS — PERFORMANCE ACCEPTANCE PENDING OWNER DECISION — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

## 10. Owner decision: D-R3-4 performance acceptance (2026-12-19)

**Decision: ACCEPTED.** The owner formally accepts the D-R3-4 performance gate as satisfied, on the basis of the single authorised V-DR34-2 run.

- **Evidence baseline:**
  - V-DR34-2 report and evidence commit `d212b8a8ff473b89bf2ef2ad37ae62d7e0dc26ba`;
  - frozen protocol and instrument `97c6d6bc95dfea2778b0cd0e788f086712b76da5`;
  - execution plan `10c6f57`;
  - archive and manifests in `docs/reviews/evidence/vdr34-2/`.
- **Basis:**
  - the run was CONFORMING and COMPLETED: 16/16 valid batches, no invalid batch and no repeat, 100/100 conformance checks;
  - all 22 decisive pooled measurements pass both unchanged limits (added p95 ≤ 5 ms **and** relative p95 ≤ 25 %); largest +0.35 ms and +4.6 %;
  - a fresh-context review recomputed all 22 pooled and 88 per-round results and confirmed them.
- **Disclosed:** the round 3 concurrent `expiry` per-round result (+25.53 %) stays disclosed. Under FR-Q3, per-round results are not decisive; this decision does not change that rule.
- **Step 9:** its historical result remains **21/22 FAILED**. V-DR34-2 is a supplementary verification and does not replace or rewrite it.

- **Not covered by this decision:**
  - acceptance of Stage 7.4b as a whole;
  - production, hosted migrations or deployment;
  - enabling any switch (`plan_changes`, `credit_rollover` and `signup_credits` stay **off**);
  - any change to O-1, pricing, credit policy or billing behaviour.
- F-14 remains unresolved. U-3, U-4, U-6 and F-13 keep their existing decision status.

Status: D-R3-4 PERFORMANCE GATE ACCEPTED — V-DR34-2 22/22 PASS — STEP 9 HISTORICAL RESULT REMAINS 21/22 FAILED — O-1 PRESERVED — F-14 UNRESOLVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
