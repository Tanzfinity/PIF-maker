# Milestone 7 Stage 4b — V-DR34-2 supplementary D-R3-4 verification: frozen protocol

**Status:** FROZEN at the commit that adds this document. Not yet executed.
**Authority:** owner decision FR-Q3 (V-DR34-2 authorised, Option 3-b-i), 2026-12-18. Recorded in `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §8 and `docs/decisions/0001-open-decisions.md`.
**Scope:** local Supabase stack, local disposable databases, synthetic data and fake Stripe only. No live Stripe, no hosted database, no deployment, no customer e-mail, no live AI, no paid service. Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off** on both sides. Never run on shared CI runners.

> **Standing governance rule (FR-Q2, owner decision 2026-12-18).** *Any modification to a frozen measurement protocol, measurement instrument, pre-check or analysis method must stop the run until the owner explicitly approves the modification in writing.* For V-DR34-2 this covers this document, `tests/migration/perf-vdr34-2.test.ts`, `tests/migration/harness.ts`, `scripts/vdr34-2/analyse.mjs` and the migration files listed in §2. Their SHA-256 hashes are recorded at the start of the run (§7) and compared with the frozen commit in the report.

---

## 1. Purpose and relation to step 9

V-DR34-2 is **one supplementary, separately frozen** verification of the 22 D-R3-4 measurements. It compares the accepted Stage 7.4a schema with Stage 7.4b plus O-1.

- **Step 9 is never replaced.** Its result stays **21/22 FAILED** in every record, whatever V-DR34-2 shows (FR-Q1, pack §3.4 rule 1). Its evidence (`docs/reviews/evidence/o1-step9/`) is not modified.
- A pass is recorded **beside** step 9 ("step 9 failed 21/22; supplementary verification V-DR34-2 passed"). It does **not** accept Stage 7.4b. Whether the combination satisfies the performance condition is a separate owner decision.
- **Thresholds unchanged:** added p95 ≤ **5 ms** **and** relative p95 ≤ **25 %**. Both are required for each of the 22 pooled measurements.

## 2. Sides

Both databases are cloned from the local `m7_base` template (`scripts/m7-template.sh`). Migrations are applied with the Supabase CLI through `applyWithCli`, exactly as in `perf-rev3.test.ts`.

| Side | Database | Migrations applied on top of `m7_base` | Expected latest version |
|---|---|---|---|
| `twin` (before) | `m7_vdr_twin` | Stage 7.2 files (`stage72Files()`), 3400, 3500, 3600, **3700** | `20261217003700` |
| `meas` (after) | `m7_vdr_meas` | as twin, plus **3800, 3850, 3860** | `20261218003860` |

- The twin is built from the migration files at the run commit. Migrations 3100–3700 and `tests/migration/harness.ts` are byte-identical to the O1-D7 fixture commit `2ec84d5` (checked with `git diff 2ec84d5 HEAD` before freezing; the report repeats the check).
- On both sides: final generation is enabled for the workload (`setGenerationEnabled(true)`, as in `perf-rev3`), and `track_functions = 'pl'` is set for the database as `supabase_admin`.
- `databases.json` records each side's migration list, switch values and PostgreSQL version. If a side's latest version differs from the table above, or any switch is on, the run is not valid. The report states this check.

## 3. Sizes, order and creation order

All sizes are **required environment variables with no defaults**. The harness refuses to start if any is missing.

| Variable | Value | Meaning |
|---|---:|---|
| `M7_VDR_CYCLES` | **400** | one-session cycles per single batch |
| `M7_VDR_CONC_CYCLES` | **50** | cycles per session per concurrent batch |
| `M7_VDR_SESSIONS` | **8** | concurrent sessions |
| `M7_VDR_WARMUP` | **10** | warm-up cycles (per session), not recorded |
| `M7_VDR_ROUNDS` | **4** | rounds |
| `M7_VDR_LABEL` | `V-DR34-2` | run label (`validation*` labels are never results) |
| `M7_VDR_OUT` | `<evidence dir>` | output directory |

Recorded samples per operation, side and mode:
- per round: 390 single and 8 × 40 = 320 concurrent;
- **pooled over 4 rounds: 1,560 single and 1,280 concurrent.**

**Round order (ABBA):**

| Round | Pair order |
|---|---|
| 1 | twin → meas |
| 2 | meas → twin |
| 3 | meas → twin |
| 4 | twin → meas |

Within each round, the two single batches run first in pair order, then the two concurrent batches in pair order: **16 batches**, numbered 01–16 in execution order.

**Creation order: fixed and documented in advance.** The twin database is created first and the measured database second, in every run, as in step 9. With a single run there is no alternation. Any creation-order effect (for example, physical placement of the clone) therefore stays the same as in step 9. The order is recorded in `run-log.json` (`created` events).

## 4. Workload (symmetric)

The workload functions (`purchasedCycle`, `claim`, `subscriptionCycle`, `runBatch`) are copied verbatim from `tests/migration/perf-rev3.test.ts`, the instrument of record, which is **not modified**. A whitespace-insensitive diff of the two workload sections shows only two reworded comments and the removed probe. There is one change, required by FR-Q3 "symmetric workloads": the measured-only `terms_lookup` probe (`subscription_terms_for_invoice`) is **not run**. Both sides therefore execute exactly the same calls in the same phases.

The 22 measurements are 11 operation types × {single, concurrent}: `grant`, `admin_adjustment`, `purchased_hold`, `commit`, `release`, `dispute_hold`, `dispute_release`, `refund`, `allocation`, `subscription_hold`, `expiry`. Each sample is client-side wall time (`performance.now()`) around one service-role RPC through PostgREST, as in `perf-rev3`.

## 5. Pre-check (before every batch)

Before each of the 16 batches, an in-process pre-check runs up to **6 attempts, 10 s apart**. The batch starts only after an attempt passes. The checks are those of step 9's `scripts/o1-step9/run-pairs.mjs` as ratified by FR-Q2:

1. **No competing process.** No process outside this run's own processes whose command line matches `vitest`, `next dev|build|start`, `tsc`, `eslint`, `prettier`, `playwright`, `chrome|chromium`, `npm run|ci|install|test|exec`, `webpack`, `verapdf`, `pg_dump`, `pg_restore` or `supabase db|start|stop`.
   - Defunct processes (state `Z`) are recorded under `zombies` and **not counted** (the FR-Q2 ratified rule).
   - The session's idle tool server (`@playwright/mcp`) is recorded under `ignored_session_tools` and not counted, as in step 9.
2. **Host CPU busy ≤ 15 %**, measured over 2 s from `/proc/stat`.
3. **No unexpected container.** Only `supabase_*_pif-studio`, `pif-stripe-mock` and `pif-clamav` may run. Step 9's Option B PostgREST containers are not used here and are therefore not allowed.
4. **No active foreign client backend** in `pg_stat_activity` (any database).

**Differences from step 9 (stated, not hidden).** Step 9 ran the pre-check in a separate parent process before spawning each vitest. V-DR34-2 runs it inside the vitest process between batches, as the pack §3.2 allows ("an in-process check between batches"). It therefore has to exclude the run's own processes:
- every ancestor of the vitest process (the launching shell, `timeout`, `npm exec`, which only wait);
- every descendant of the topmost wrapper of the run, found by climbing only through programs named `node`, `npm`, `npx`, `vitest`, `sh` or `timeout`, judged by the program name and not by text in the command line.

Other children of an ancestor (for example, a second command started from the same shell) are **not** own and are counted.

Every attempt is stored in the batch file (`prechecks`), with its process list, own process tree, zombies, containers, active backends, CPU and load average.

## 6. Batch bracket (identical on both sides)

For each batch, in order:
1. pre-check (§5);
2. close and reopen the connection pools of **both** databases;
3. `pg_stat_reset()` on the batch's database (as `supabase_admin`);
4. the workload (single: 1 session × 400 cycles; concurrent: 8 sessions × 50 cycles), recording every post-warm-up sample;
5. close the batch database's pools (backend exit flushes function statistics), wait 1 s, reopen;
6. capture `pg_stat_user_functions` (calls, total and self time) of the batch database;
7. reconcile **both** databases (`reconcile_balances()`, `reconcile_lots()`).

The batch file `batch-NN-rRaA-<mode>-<side>.json` keeps everything: the pre-checks, start and finish times, every raw sample per operation, sample counts, function statistics, reconciliation and the `valid` flag.

## 7. Recorded environment

`environment.json`, written before any database is created:
- label and full configuration (sizes, rounds, order, pre-check limits);
- commit SHA and whether the worktree was clean;
- **SHA-256 of** the harness, `harness.ts`, the analysis script and the eight migration files 3400–3860;
- host CPU count, model and memory; Node version; containers and images; start time.

`databases.json` records the migrations, switches and PostgreSQL version of both sides. `run-log.json` records creation, batch, round, repeat and stop events with timestamps.

The run is started from a **clean worktree at the frozen commit**. If `worktree_clean` is false, the run is not valid.

## 8. Invalid batches, repeats and stopping (defined before the run)

A batch is **invalid only** for one of these objective conditions:

| Kind | Condition |
|---|---|
| `precheck` | none of the 6 pre-check attempts passed |
| `crash` | any error inside the batch: a harness or command failure, a failed RPC or assertion in the workload, or a failure capturing statistics or reconciling |
| `reconciliation` | `reconcile_balances()` or `reconcile_lots()` of either database returned a row after the batch |

Rules:
- **First invalid batch:** its whole round is repeated **once**, as attempt 2, in the same pair order (all four batches of the round run again). The invalid batch file is kept.
- **Second invalid batch anywhere** (in the repeated round or any later round): the run **stops**, writes `STOPPED.json` and fails. It is reported as **"not completed"**, never as a pass or a fail (pack §3.4 rule 4). Any further run needs the owner.
- No sample is ever removed. There is no outlier rule.
- An error **before** the first batch (database creation or migration) means the run did not start. No batch exists and nothing is measured; it is reported as such.

## 9. Analysis (committed script; deterministic)

`node scripts/vdr34-2/analyse.mjs <evidence dir>` writes `analysis.json` and prints a table. For each round, it uses the one attempt whose four batches are all valid. Batches of an invalid attempt are listed under `batches_excluded` and never used. A round without exactly one complete valid attempt aborts the analysis.

- **Statistics, per round and pooled, per side, mode and operation:** n, p50, p95, p99 and mean. Percentiles use the nearest-rank method of `perf-rev3` (`pct`).
- **Decisive (Option 3-b-i):** the **22 pooled** measurements. Each uses the method of record of `perf-rev3` `compare`: p95 values rounded to 0.01 ms; then `diff_ms` = round₂(after − before) and `change_pct` = round₂((after − before) / before × 100). A measurement passes only if `diff_ms ≤ 5` **and** `change_pct ≤ 25`.
- **Verdict:** **PASS** only if exactly 22 decisive measurements exist and all 22 pass both limits; otherwise **FAIL**.
- **Per-round checks:** same method, reported (`per_round`, `per_round_failures`), **not decisive**.
- **Bootstrap:** for each pooled measurement, a 95 % interval for the p95 difference and for the mean difference (meas − twin).
  - 10,000 resamples; fixed seed **20261218**; PRNG mulberry32.
  - Each side is resampled independently with replacement, at its own size.
  - Interval bounds are the nearest-rank 2.5th and 97.5th percentiles of the resampled differences.
  - The intervals are descriptive. They never change a verdict (pack §3.4 rule 5).
- **Server function timings:** reported per side from the batch files as diagnostic evidence for locating cost (pack §3.4 rule 3). They never change a verdict.

## 10. Interpretation (pack §3.4, fixed before the run)

1. Step 9 stays **21/22 FAILED** in every record.
2. **V-DR34-2 PASS** (22/22): recorded as "step 9 failed 21/22; supplementary verification V-DR34-2 passed". Whether that satisfies the performance condition for Stage 7.4b acceptance is a **separate owner decision**. A pass accepts nothing by itself.
3. **V-DR34-2 FAIL** (any decisive measurement fails either limit): the performance-gate failure is confirmed with adequate power. Server function timings are used to locate the cost. Any optimisation needs its own specification and authorisation.
4. **Not completed** (second invalid batch): reported as such; never a pass or a fail.
5. A diagnostic (bootstrap, function timing, per-round values) never turns a failed decisive check into a pass.

## 11. Execution procedure

1. Confirm the worktree is clean at the frozen commit, the local stack is up (`supabase_*_pif-studio`, `pif-stripe-mock`, `pif-clamav`) and nothing else is running: no other vitest, `tsc`, lint or build.
2. Confirm `m7_base` exists and matches the latest migrations (`bash scripts/m7-template.sh` if needed, **before** the run, never during it).
3. Run, with every size explicit:

   ```bash
   M7_MIGRATION=1 M7_VDR_LABEL=V-DR34-2 M7_VDR_OUT=docs/reviews/evidence/vdr34-2/raw M7_VDR_CYCLES=400 M7_VDR_CONC_CYCLES=50 M7_VDR_SESSIONS=8 M7_VDR_WARMUP=10 M7_VDR_ROUNDS=4 npx vitest run --project migration tests/migration/perf-vdr34-2.test.ts
   ```

4. Analyse:

   ```bash
   node scripts/vdr34-2/analyse.mjs docs/reviews/evidence/vdr34-2/raw --out docs/reviews/evidence/vdr34-2/analysis.json
   ```

5. Cleanup: the harness drops both databases in `afterAll` (unless `M7_KEEP=1`, which is not used). Verify that no `m7_vdr_%` database remains.
6. Commit the evidence (raw batch files, `environment.json`, `databases.json`, `run-log.json`, `COMPLETED.json` or `STOPPED.json`, `analysis.json`, the console log), with a SHA-256 manifest. Write the report.

The run is executed **once**. It is not re-run to obtain a different result. A run stopped under §8 is not repeated without the owner.

## 12. Validation before freezing (disclosed; not results)

The harness and analysis were exercised at small, explicit sizes **before** this protocol was frozen. These runs are instrument checks only. They are never results and are not committed as evidence.

| Run | Sizes | Outcome |
|---|---|---|
| Positive, 4 rounds | 14 / 8 × 12 / warm-up 10 | 16 valid batches in ABBA order; pre-checks passed on the first attempt; reconciliation zero; function statistics on both sides; analysis produced all fields |
| Negative (competing process) | 12 / 2 × 11, 1 round | **First attempt: the pre-check missed the decoy process.** The own-process rule climbed to the launching shell, whose command line contains the text "vitest", so the shell's other children counted as own. **Fixed before freezing** (§5 rule). The second attempt then flagged the run's own launchers too; the rule was refined to "ancestors plus the subtree of the topmost node/npm/npx/vitest/sh/timeout wrapper". Final: only the decoy flagged; 6 attempts failed; round repeated once; second invalid batch → `STOPPED.json`; databases dropped |
| Crash (temporary copy throwing inside the workload; deleted, never committed) | 14 / 8 × 12 | `crash` → round repeat → second `crash` → `STOPPED.json` |
| Positive after the final changes | 14 / 8 × 12 / 4 rounds | 16 valid batches; analysis ran |

The analysis at validation sizes reported FAIL (19/22). With 4 recorded samples per operation, that figure has no meaning and is not a result.

## 13. Files under the freeze

| File | Role |
|---|---|
| `docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md` | this protocol |
| `tests/migration/perf-vdr34-2.test.ts` | harness (instrument) |
| `tests/migration/harness.ts` | shared migration harness (unchanged by V-DR34-2) |
| `scripts/vdr34-2/analyse.mjs` | analysis |
| `supabase/migrations/20261217003400…` to `20261218003860…` | the two sides' schemas |

`perf-vdr34-2.test.ts` sits in the `migration` vitest project. That project exists only when `M7_MIGRATION` is set, and the CI `o1-migration` job lists its files explicitly, so the harness never runs in CI.
