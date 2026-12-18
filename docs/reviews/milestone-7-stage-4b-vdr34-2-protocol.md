# Milestone 7 Stage 4b — V-DR34-2 supplementary D-R3-4 verification: frozen protocol

**Status:** Revision 3, frozen candidate at the commit that adds this revision. **Not executed. Execution awaits the owner's written approval of the post-freeze modifications (revisions 2 and 3) under the FR-Q2 rule.**

**Revision history (disclosed under the FR-Q2 rule).**
- **Revision 1** (`7aaa325`) was frozen and committed, then given to a fresh-context independent consistency check **before any execution**. The check returned **NOT READY**: defects D1 to D4 and inconsistencies L1 to L8 (§14).
- **Revision 2** corrects all of them. **No V-DR34-2 measurement had been taken** when the corrections were made; the only runs were the instrument checks of §12, at validation sizes.
- **Revision 2** (`5c79898`) was checked again by a new fresh-context reviewer, again **NOT READY**. It found one blocking defect (N1): the sample-count conformance check would have classed a correct run as NOT CONFORMING. It also found low-severity items N2 to N4 (§14).
- **Revision 3** corrects N1 to N4.
- **Governance.** Revision 1 was declared frozen at `7aaa325`, and revisions 2 and 3 modify it. No measurement was taken before or between them. Even so, the FR-Q2 standing rule ("any modification to a frozen measurement protocol … must stop the run until the owner explicitly approves the modification in writing") applies on its plain wording. Declaring revision 1 frozen before its consistency check was premature; that was the author's error.
- **V-DR34-2 is therefore not executed.** It waits for the owner's written approval of revisions 2 and 3. Revision 3 is checked by a fresh-context reviewer for that decision.
**Authority:** owner decision FR-Q3 (V-DR34-2 authorised, Option 3-b-i), 2026-12-18. Recorded in `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §8 and `docs/decisions/0001-open-decisions.md`.
**Scope:** local Supabase stack, local disposable databases, synthetic data and fake Stripe only. No live Stripe, no hosted database, no deployment, no customer e-mail, no live AI, no paid service. Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off** on both sides. Never run on shared CI runners.

> **Standing governance rule (FR-Q2, owner decision 2026-12-18).** *Any modification to a frozen measurement protocol, measurement instrument, pre-check or analysis method must stop the run until the owner explicitly approves the modification in writing.* For V-DR34-2 this covers this document, `tests/migration/perf-vdr34-2.test.ts`, `tests/migration/harness.ts`, `scripts/vdr34-2/analyse.mjs` and the ten migration files of §2 (3100–3860). Their SHA-256 hashes are recorded at the start of the run (§7), and the analysis compares them with the frozen commit (§9). Any mismatch makes the run NOT CONFORMING.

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
- On both sides: the `pdf_generation` switch is turned on for the workload (`setGenerationEnabled(true)`, as in `perf-rev3`), and `track_functions = 'pl'` is set for the database as `supabase_admin`.
- `databases.json` records each side's migration list, switch values and PostgreSQL version. The run is NOT CONFORMING (§9) in either case:
  - a side's latest version differs from the table above;
  - any of `plan_changes`, `credit_rollover` or `signup_credits` is present and on. `plan_changes` is absent on the twin because 3800 creates it, and absent counts as off.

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
- **Exception: `purchased_hold` has twice these counts, 3,120 and 2,560.** It is timed twice per cycle, on the success path and on the failure path, exactly as in `perf-rev3`. The step 9 era evidence shows the same doubling (`milestone-7-stage-2-perf-vs-7.1.json`: 2,340 and 2,400 against 1,170 and 1,200).

**Round order (ABBA):**

| Round | Pair order |
|---|---|
| 1 | twin → meas |
| 2 | meas → twin |
| 3 | meas → twin |
| 4 | twin → meas |

Within each round, the two single batches run first in pair order, then the two concurrent batches in pair order: **16 batches**, numbered 01–16 in execution order.

**Creation order: fixed and documented in advance.** The twin database is created first and the measured database second, as in step 9. With a single run there is no alternation. The pack §3.2 idea of a seeded or alternating order was not adopted; FR-Q3 requires the order to be recorded, and it is, in `run-log.json` (`created` events). No claim is made about the direction of any creation-order effect.

## 4. Workload (symmetric)

The workload functions (`purchasedCycle`, `claim`, `subscriptionCycle`, `runBatch`) are copied from `tests/migration/perf-rev3.test.ts`, the instrument of record, which is **not modified**. The timed calls are identical. There are three differences, all stated:
1. **Symmetry (FR-Q3).** The measured-only `terms_lookup` probe (`subscription_terms_for_invoice`) is **not run**, so both sides execute exactly the same calls in the same phases.
2. **Failure path only (revision 2, finding D3).** Where `perf-rev3` uses `Promise.all` for the sessions, V-DR34-2 uses a helper that waits for **every** session to settle before rethrowing the first error. On success the behaviour is identical. On failure no orphan session keeps running into the next batch through the reopened pool, which could otherwise contaminate a repeat round or fail its pre-check.
3. **Sample preservation (revision 2, finding L5).** The samples object is created by the caller and passed to `runBatch`, so the samples gathered before a failure are written to the batch file. They are never used: an invalid batch is excluded (§9).

Apart from comments, a whitespace-insensitive diff of the workload sections shows only these changes.

The 22 measurements are 11 operation types × {single, concurrent}: `grant`, `admin_adjustment`, `purchased_hold`, `commit`, `release`, `dispute_hold`, `dispute_release`, `refund`, `allocation`, `subscription_hold`, `expiry`. Each sample is client-side wall time (`performance.now()`) around one service-role function call, as in `perf-rev3`. The call is made by `db.svc` in `tests/migration/harness.ts`: a direct `pg` connection, one transaction, `role` set to `service_role` in SQL, then `select public.<function>(…)`. **No PostgREST is involved.**

## 5. Pre-check (before every batch)

Before each of the 16 batches, an in-process pre-check runs up to **6 attempts, 10 s apart**. The batch starts only after an attempt passes. The four checks are those of step 9's `scripts/o1-step9/run-pairs.mjs`, as ratified by FR-Q2; the retry is new (see the differences below):

1. **No competing process.** No process outside this run's own processes whose command line matches `vitest`, `next dev|build|start`, `tsc`, `eslint`, `prettier`, `playwright`, `chrome|chromium`, `npm run|ci|install|test|exec`, `webpack`, `verapdf`, `pg_dump`, `pg_restore` or `supabase db|start|stop`.
   - Defunct processes (state `Z`) are recorded under `zombies` and **not counted** (the FR-Q2 ratified rule).
   - The session's idle tool server (`@playwright/mcp`) is recorded under `ignored_session_tools` and not counted, as in step 9.
2. **Host CPU busy ≤ 15 %**, measured over 2 s from `/proc/stat`.
3. **No unexpected container.** Only `supabase_*_pif-studio`, `pif-stripe-mock` and `pif-clamav` may run. Step 9's Option B PostgREST containers are not used here and are therefore not allowed.
4. **No active foreign client backend** in `pg_stat_activity` (any database).

**Differences from step 9 (stated, not hidden):**
- **Retry.** Step 9 ran one check and declared the batch invalid at once on failure. V-DR34-2 retries up to 6 times, 10 s apart, before declaring it invalid. This tolerates a transient spike (for example a short system task) without invalidating a batch. A batch never starts while a check is failing.
- **No `top` output.** Step 9 also stored `top` output. V-DR34-2 records the CPU busy share, the load average and the full process list instead.
- **In-process.** Step 9 ran the pre-check in a separate parent process before spawning each vitest. V-DR34-2 runs it inside the vitest process between batches, as the pack §3.2 allows ("an in-process check between batches"). It therefore has to exclude the run's own processes:
- every ancestor of the vitest process (the launching shell, `timeout`, `npm exec`, which only wait);
- every descendant of the topmost wrapper of the run, found by climbing only through programs named `node`, `npm`, `npx`, `vitest`, `sh` or `timeout`, judged by the program name and not by text in the command line.

Other children of an ancestor (for example, a second command started from the same shell) are **not** own and are counted.

The climb would include too much if the run were launched through `sh -c` from a long-lived node process, such as an agent's tool runner: that process and its whole subtree would count as own. **The run is therefore launched from `bash`** (§11). Each attempt records the root process (`own_root`, with its PID and command) and every own process (PID, parent, command). **The analysis checks every pre-check attempt of every used batch:**
- the root must be a launcher started for this run: program `timeout`, `npm`, `npx`, `node` or `sh`, with a command line containing `vitest run` and `perf-vdr34-2.test.ts`;
- otherwise the run is **NOT CONFORMING** (§9).

Every attempt is stored in the batch file (`prechecks`), with its process list, own root and own process tree, zombies, containers, active backends, CPU and load average.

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

**Observations on the bracket (recorded; they apply to both sides equally):**
- `pg_stat_reset()` also resets the counters that autovacuum and autoanalyze use. This differs from the conditions of the step 9 record, where no reset was made.
- `track_functions = 'pl'` adds a small overhead to every PL/pgSQL call. If the measured side runs more PL/pgSQL, this slightly raises its measured cost. The effect is conservative: it can only make the measured side look slower.

## 7. Recorded environment

`environment.json`, written before any database is created:
- label and full configuration (sizes, rounds, order, pre-check limits);
- commit SHA and whether the worktree was clean;
- **SHA-256 of** the harness, `harness.ts`, the analysis script, this protocol, and the ten migration files 3100, 3200, 3300, 3400, 3500, 3600, 3700, 3800, 3850 and 3860 (14 files);
- the connection pool size (`pool_max`, default 8, equal to the session count) and whether databases are kept (`keep_databases`);
- host CPU count, model and memory; Node version; containers and images; start time.

`databases.json` records the migrations, switches and PostgreSQL version of both sides. `run-log.json` records creation, batch, round, repeat and stop events with timestamps.

The run is started from a **clean worktree at the frozen commit**. If `worktree_clean` is false, the run is NOT CONFORMING (§9).

The harness also refuses to start unless all of these hold: every size is at least 1, rounds are between 1 and 4 (the ABBA table has four rows), and warm-up is below both cycle counts. Only the exact §3 values make a run conforming (§9).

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
- **Any other end without `COMPLETED.json`** is reported as **"not completed"**, never as a pass or a fail. Examples: the 4-hour test timeout, an error outside a batch, a failed evidence write, a host interruption. The analysis reports NOT COMPLETED whenever `COMPLETED.json` is missing or `STOPPED.json` is present.
- If a round is repeated, any rows that the failed batch left behind stay in that database during the repeat. The effect is small; the report mentions it if a repeat happens.

## 9. Analysis (committed script; deterministic)

`node scripts/vdr34-2/analyse.mjs <evidence dir> --frozen <commit>` writes `analysis.json` and prints a table. For each round, it uses the one attempt whose four batches are all valid. Batches of an invalid attempt are listed under `batches_excluded` and never used. A round without exactly one complete valid attempt aborts the analysis.

**Completion and conformance (checked first; revision 2, finding D2):**
- **NOT COMPLETED:** `COMPLETED.json` is missing, or `STOPPED.json` is present.
- **NOT CONFORMING:** any of the following fails. Every check and its outcome is listed in `analysis.json` (`conformance`, `non_conforming`).
  - label `V-DR34-2`;
  - configuration exactly 400 / 50 / 8 / 10 / 4, in the ABBA order of §3;
  - `worktree_clean` true; `pool_max` 8; `keep_databases` false;
  - the hashed file set exactly the 14 files of §7;
  - the run commit equal to the `--frozen` commit;
  - every recorded SHA-256 equal to the file at the `--frozen` commit (`git show`);
  - the analysis script, as run, equal to the frozen one;
  - without `--frozen` the run is NOT CONFORMING;
  - latest migration `20261217003700` on the twin and `20261218003860` on the measured side;
  - `plan_changes`, `credit_rollover` and `signup_credits` absent or off on both sides;
  - on each side and in each mode, the operation set exactly equal to the 11 operations of §4;
  - every operation's pooled n exactly 1,560 (single) or 1,280 (concurrent) on each side, and twice that for `purchased_hold` (§3);
  - every pre-check attempt of every used batch with the run's own launcher as root (§5);
  - exactly 22 decisive measurements.
- An operation missing on either side fails closed. The union of both sides' operations is measured, and a missing side gives NaN, which never passes.

- **Statistics, per round and pooled, per side, mode and operation:** n, p50, p95, p99 and mean. Percentiles use the nearest-rank method of `perf-rev3` (`pct`).
- **Decisive (Option 3-b-i):** the **22 pooled** measurements. Each uses the method of record of `perf-rev3` `compare` (`tests/migration/perf-rev3.test.ts` lines 221–224), exactly:
  - from the **unrounded** nearest-rank p95 values `pb` (twin) and `pa` (measured): `diff_ms` = round₂(pa − pb) and `change_pct` = round₂((pa − pb) / pb × 100);
  - the rounded p95 values are reported **for display only**;
  - a measurement passes only if `diff_ms ≤ 5` **and** `change_pct ≤ 25`.

  Revision 1 rounded `pb` and `pa` first. That is not the method of record and can flip a verdict at either limit (finding D1). Revision 2 corrects it.
- **Verdict:**
  - NOT COMPLETED or NOT CONFORMING as above (never a pass or a fail);
  - otherwise **PASS** only if all 22 decisive measurements pass both limits;
  - otherwise **FAIL**.
- **Per-round checks:** same method, reported (`per_round`, `per_round_failures`), **not decisive**.
- **Bootstrap:** for each pooled measurement, a 95 % interval for the p95 difference and for the mean difference (meas − twin).
  - 10,000 resamples; fixed seed **20261218**; PRNG mulberry32.
  - Each side is resampled independently with replacement, at its own size.
  - Interval bounds are the nearest-rank 2.5th and 97.5th percentiles of the resampled differences.
  - The intervals are descriptive. They never change a verdict (pack §3.4 rule 5).
- **Server function timings:** the analysis sums `pg_stat_user_functions` (calls, total and self time) per side, mode and function over the used batches (`function_stats` in `analysis.json`). This is diagnostic evidence for locating cost (pack §3.4 rule 3). It never changes a verdict.

## 10. Interpretation (pack §3.4, fixed before the run)

1. Step 9 stays **21/22 FAILED** in every record.
2. **V-DR34-2 PASS** (22/22): recorded as "step 9 failed 21/22; supplementary verification V-DR34-2 passed". Whether that satisfies the performance condition for Stage 7.4b acceptance is a **separate owner decision**. A pass accepts nothing by itself.
3. **V-DR34-2 FAIL** (any decisive measurement fails either limit): the performance-gate failure is confirmed with adequate power. Server function timings are used to locate the cost. Any optimisation needs its own specification and authorisation.
4. **Not completed** (second invalid batch, or any other end without `COMPLETED.json`, §8) or **not conforming** (§9): reported as such; never a pass or a fail.
5. A diagnostic (bootstrap, function timing, per-round values) never turns a failed decisive check into a pass.

## 11. Execution procedure

0. Confirm the owner's written approval of revisions 2 and 3 (FR-Q2).
1. Confirm the worktree is clean at the frozen commit, the local stack is up (`supabase_*_pif-studio`, `pif-stripe-mock`, `pif-clamav`) and nothing else is running: no other vitest, `tsc`, lint or build. Launch from `bash` (§5).
2. Confirm `m7_base` exists and matches the latest migrations (`bash scripts/m7-template.sh` if needed, **before** the run, never during it).
3. Run, with every size explicit:

   ```bash
   M7_MIGRATION=1 M7_VDR_LABEL=V-DR34-2 M7_VDR_OUT=docs/reviews/evidence/vdr34-2/raw M7_VDR_CYCLES=400 M7_VDR_CONC_CYCLES=50 M7_VDR_SESSIONS=8 M7_VDR_WARMUP=10 M7_VDR_ROUNDS=4 timeout 21600 npx vitest run --project migration tests/migration/perf-vdr34-2.test.ts
   ```

4. Analyse:

   ```bash
   node scripts/vdr34-2/analyse.mjs docs/reviews/evidence/vdr34-2/raw --frozen <frozen commit> --out docs/reviews/evidence/vdr34-2/analysis.json

   The report names the frozen commit SHA explicitly.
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

The revision 1 analysis at validation sizes reported "FAIL (19/22)". With 4 recorded samples per operation, that figure has no meaning and is not a result. Under revision 2 the same outputs give the outcomes they should:
- the positive validation runs: **NOT CONFORMING**, because of the label, the sizes, an unclean worktree and the sample counts;
- the stopped runs: **NOT COMPLETED**.

The revision 2 analysis was also tested on synthetic evidence that conforms in every other respect:
- the D1 boundary case (p95 4.0051 → 9.0149 ms) now gives +5.01 ms → **FAIL**, as `perf-rev3` does;
- an operation removed from one side gives **NOT CONFORMING** without an error;
- the function-statistics summary sums correctly.

The revision 2 harness was re-run at validation sizes after the changes (positive, negative and crash cases; §15).

## 13. Files under the freeze

| File | Role |
|---|---|
| `docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md` | this protocol |
| `tests/migration/perf-vdr34-2.test.ts` | harness (instrument) |
| `tests/migration/harness.ts` | shared migration harness (unchanged by V-DR34-2) |
| `scripts/vdr34-2/analyse.mjs` | analysis |
| `supabase/migrations/20261216003100…` to `20261218003860…` (ten files) | the two sides' schemas |

`perf-vdr34-2.test.ts` sits in the `migration` vitest project. That project exists only when `M7_MIGRATION` is set, and the CI `o1-migration` job lists its files explicitly, so the harness never runs in CI.

## 14. Consistency checks and their resolution

### 14.1 Findings of the revision 1 consistency check and their resolution

The check was performed by a fresh-context reviewer of the same model family as the author, read-only, at `7aaa325`. Its verdict was **NOT READY**.

The author's brief to that reviewer repeated the D1 error ("p95 rounded to 0.01 before diff and percentage"). The reviewer checked the code instead of the brief and found the error.

| ID | Severity | Finding | Revision 2 resolution |
|---|---|---|---|
| D1 | Medium-High | The decisive arithmetic rounded p95 before the difference, unlike `perf-rev3` `compare`; this can flip a verdict at a limit | `check` uses unrounded p95 (§9); header and protocol corrected |
| D2 | Medium | No conformance checks; a non-conforming run could get PASS or FAIL; an operation missing on one side was ignored or crashed the analysis | NOT COMPLETED / NOT CONFORMING outcomes and checks (§9); union of operations; range checks in the harness (§7) |
| D3 | Medium | A crash in a concurrent batch left orphan sessions running into the next batch | wait-for-all helper on the failure path (§4 item 2) |
| D4 | Low-Medium | Function timings not in the frozen analysis | summed in `analysis.json` (§9) |
| L1 | Low | "RPC through PostgREST" was wrong | corrected (§4) |
| L2 | Low | Migration hash count wrong; 3100–3300 not hashed | all ten migration files, the instrument files and this protocol hashed (§7) |
| L3 | Low | Pre-check retry not disclosed as a difference from step 9 | disclosed (§5) |
| L4 | Low | The own-process rule depends on the launcher; the audit trail was too thin | launch from bash; root and own processes recorded; report check (§5, §11) |
| L5 | Low | Partial samples of a crashed batch were lost | preserved (§4 item 3) |
| L6 | Low | No rule for other aborts | "not completed" (§8, §10) |
| L7 | Low | Ambiguous switch rule | names the three switches; absent counts as off (§2) |
| L8 | Low | Stale cross-references; unsupported creation-order claim | corrected (§3; harness and analysis headers) |

The reviewer's observations (statistics reset, `track_functions` overhead, crash residue, fixed creation order) are recorded in §6, §8 and §3.

### 14.2 Findings of the revision 2 consistency check (`5c79898`) and their resolution

A new fresh-context reviewer of the same model family as the author performed this check, read-only. Its verdict was **NOT READY**.

It confirmed several points:
- D1, D2, D3, D4, L1, L3, L5, L6 and L7 resolved;
- the decisive computation identical to `perf-rev3` `compare`;
- the workload symmetric;
- no contradiction with the owner's decisions.

| ID | Severity | Finding | Revision 3 resolution |
|---|---|---|---|
| N1 | **High, blocking** | The sample-count check required 1,560/1,280 for every operation. `purchased_hold` is timed twice per cycle (3,120/2,560), so a correct run would have been NOT CONFORMING. The revision 2 synthetic test used equal counts on every operation, and the validation runs were non-conforming on size anyway, so neither caught it | per-operation expectation in the analysis; §3 and §9 corrected. Reproduced and confirmed by the author from a validation batch (8 samples against 4 for the other operations) |
| N2 | Low | The own-root check had no stated consequence and no automation; the §11 command differed from the validated launch | checked by the analysis, NOT CONFORMING on failure (§5, §9); §11 uses `timeout 21600 npx vitest …` from bash |
| N3 | Low | The hash check iterated only over the files listed in the evidence; the run commit and the analysis script were not compared with `--frozen` | exact 14-file set, run commit equal to frozen, and the analysis script's own hash checked (§9) |
| N4 | Low | "Eleven" should be "ten" migration files; the §13 range omitted 3100–3300; stale section references in harness comments | corrected |
| Obs. | none | `M7_POOL_MAX` and `M7_KEEP` were not recorded | recorded (`pool_max`, `keep_databases`) and checked (§7, §9) |

The reviewer's other observations are not changed:
- the pool's end may precede the backend exit, so statistics could in rare cases straddle the reset (diagnostic only);
- the module-level size check makes an unfiltered local `--project migration` run fail (CI lists files explicitly);
- an error before the first batch is reported by the analysis as NOT COMPLETED, while §8 calls it "did not start". Neither is ever a pass or a fail.

## 15. Revision 2 validation runs (instrument checks; not results)

Run on the revision 2 harness, before the freeze, at validation sizes. These are instrument checks only, not results, and they are not committed as evidence. After each run, no `m7_vdr_%` database remained.

| Run | Sizes | Outcome |
|---|---|---|
| Crash in the middle of a **concurrent** batch: a temporary copy throws in one session at its 40th cycle (deleted, never committed) | 14 / 8 × 12, 4 rounds requested | Batch 3 `crash`, with 126 partial samples kept; round 1 repeated. The repeat's pre-check passed on the first attempt with no active backend and no flagged process, so no orphan session ran on (D3). The second `crash` (batch 6) produced `STOPPED.json` |
| Negative (decoy process named `vitest`, started from the same shell) | 14 / 8 × 12, 1 round | Only the decoy flagged; 6 attempts each; repeat; second invalid batch → `STOPPED.json` |
| Positive | 14 / 8 × 12 / warm-up 10, 4 rounds | 16 valid batches in ABBA order; every pre-check passed on the first attempt; root `timeout … npx vitest run …` (the run's own launcher) |
| Positive, **revision 3** (at a local commit of revision 3, clean worktree) | 14 / 8 × 12 / warm-up 10, 4 rounds | 16 valid batches; `pool_max` 8, `keep_databases` false, 14 files hashed. The analysis with `--frozen HEAD` flags **only** the label, the sizes and the sample counts; the launcher root, hashes, run commit, analysis script, worktree, versions and switches all conform |
| Synthetic evidence, revision 3 analysis | real hashes at the commit, real per-operation counts (`purchased_hold` doubled), exact configuration | **PASS** (N1 fixed). The same evidence with a long-lived launcher as root gives **NOT CONFORMING**, and so does a `--frozen` naming another commit |
