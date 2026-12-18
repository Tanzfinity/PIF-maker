# Stage 7.4b Option O-1, step 9: frozen measurement protocol

**Status:** frozen before any step 9 measurement. Committed and pushed before the first batch.

**Authority:**
- O1-D7 and O-4, approved by the owner on 2026-12-18: decision pack `docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md` §2, §3.1–§3.3 and §6.
- Specification revision 6 (`9022374`) §14.

This document turns that approved protocol into exact files and commands. It adds no criterion, removes none, and changes no threshold.

**Unchanged:**
- **D-R3-4:** added p95 ≤ 5 ms **and** relative p95 ≤ 25 %, in every round and pooled.
- **Scope:** local disposable databases and fake Stripe only.
- **Switches:** `plan_changes`, `credit_rollover` and `signup_credits` stay off. The harness asserts this before every batch.
- **Not authorised:** a hosted database, a deployment, live Stripe, customer e-mail and live AI.

## 1. Frozen files (SHA-256 at the freeze)

| File | SHA-256 | Role |
|---|---|---|
| `tests/migration/perf-invoice-e2e.test.ts` | `74641a0188dafd055b5a20150f5928b20b1a6e3612d26de49a181010735c3b1b` | Option B harness. Changes since the method of record (`dd28a30`, `fcba6c8`) are listed below this table. |
| `tests/migration/harness.ts` | `cdae35dba6e88ab75caffefa14dd7f9bf24c7380ebb20581ecb88b1124d930b4` | byte-identical at `2ec84d5` and at the freeze |
| `vitest.config.mts` | `fe2db804590ba270a2e3ff4bba30362daf139b19341bf661bc7f882ee13547c4` | byte-identical at `2ec84d5` and at the freeze |
| `tests/migration/perf-rev3.test.ts` | `b63d848582729511f0cb22fef77cd6f3035f10ad536acd2908e0ee97222d89a4` | the 22 D-R3-4 measurements. New mode `M7_PERF_O1=1`: the measured database adds 3850 and 3860 on top of 3800. The twin (3100–3700), the workload, the rounds and the thresholds are unchanged. |
| `tests/migration/perf-terms-paired.test.ts` | `108e7f857212b8c51694ee72deceafce7579702b361c7bf445084f904d1390bb` | Option A. New gate `M7_DIAG_O1=1`: adds 3850 and 3860. The method is otherwise unchanged. |
| `tests/migration/checks.ts` | `d293020be8ccde136f41291cc2a0429e5b60c5718fedbcd7fa4cf0dc07f3ac32` | `saveEvidence` (unchanged) |
| `vitest.o1-diff.config.mts` | `69c69498b5a0402cb35ff6a8e4f733eaa3e3a750517f29d262b480e7d57e8927` | 3850 reference side for P-D2 and P-D3 (unchanged) |
| `tests/o1diff/webhook-r.ts` | `3c4c95534a1a770cf6f7629caa04f374c7f29060b7b89f92572e4132c41c4b4e` | unchanged |
| `tests/support/reference/invoice-path-3850.ts` | `ffe69b66566f02407a6fc3d32a54b5f691bce5cea6c0d4f6c42ad2b9e2dcaee6` | unchanged |
| `scripts/o1-step9/run-pairs.mjs` | `b0afffa4f605524d7c5ed9c9fdc6a28ef7e69f2a0e851268c5d29d35d65d22fb` at the freeze (`48dc566`); `7cb82450ae50c69ca376322416bbee07be7faf981faaac94b487edcd69f11e9f` after the correction in §7 | batch order, pre-batch check, stop rules |
| `scripts/o1-step9/rest.mjs` | `b6dc0c97ff0d070130794dbe801394d98793296e59ec792578a7cd8ede78ede8` | one PostgREST per twin |
| `scripts/o1-step9/analyse.py` | `eb5451bf2c0dc48369f86f86b290330ffba642402c15e6629cd3305ad5d981b3` | statistics and D-R3-4 checks |

**Harness changes since the method of record:**
- 3860 is added to twin `m7_e2e_74b`.
- Diagnostic twins are built only with `M7_E2E_SET=diagnostics`:
  - `m7_e2e_aa1` and `m7_e2e_aa2`: O-1, for P-D1;
  - `m7_e2e_3850`: up to 3850;
  - `m7_e2e_pd2`: O-1.
- The evidence directory is set by `M7_E2E_OUT`.

The workload, sizes, warm-up and checks are unchanged.

**Validation of the analysis script.** It was run against the earlier 3850 evidence of record (`/tmp/m7-evidence/e2e`, labels `74a`/`74b`). It reproduces the published per-round results exactly, including the two failures in the 3850 implementation report §12: 8-session first sight, round 1 +8.66 ms and round 3 +5.37 ms.

## 2. Formal Option B (of record)

**Sides:**

| Side | Twin | Migrations | Application | PostgREST |
|---|---|---|---|---|
| a, label `74a` | `m7_e2e_74a` | `stage72Files` + 3400–3700 | detached worktree of `2ec84d5` (O1-D7) | `pif-o1s9-74a-rest`, port 54411 |
| b, label `74b` | `m7_e2e_74b` | the same + 3800, 3850, 3860 | branch at the freeze commit | `pif-o1s9-74b-rest`, port 54412 |

**Worktree (O1-D7):**
- `git worktree add --detach <scratchpad>/wt-74a 2ec84d5`, then `npm ci` from its own lockfile.
- Only `tests/migration/perf-invoice-e2e.test.ts` is copied in, from the freeze commit. `harness.ts` and `vitest.config.mts` are already byte-identical there.
- The SHA-256 of the copy is recorded and must equal §1.
- The 7.4a fake Stripe (`tests/support/fake-stripe.ts` at `2ec84d5`) is the side-a fake. It is not replaced.

**Commands:**
1. **Setup:** from the branch, run `M7_MIGRATION=1 M7_E2E_PHASE=setup npx vitest run --project migration tests/migration/perf-invoice-e2e.test.ts`.
2. **PostgREST:** `node scripts/o1-step9/rest.mjs start 74a 54411 m7_e2e_74a`, and the same for `74b` on port 54412.
3. **Rounds:** `node scripts/o1-step9/run-pairs.mjs --run optionB --out <dir> --rounds 1,2,3 --a label=74a,db=m7_e2e_74a,cwd=<worktree>,port=54411 --b label=74b,db=m7_e2e_74b,cwd=<repo>,port=54412`.

**Order, fixed:**
- Round 1: single a, single b, concurrent a, concurrent b.
- Round 2: single b, single a, concurrent b, concurrent a.
- Round 3: as round 1.

**Sizes:** one session, 400 cycles; 8 sessions × 50 cycles; 10 warm-up cycles. That gives 390 + 390 samples per one-session batch and 320 + 320 per 8-session batch.

**Statistics:** `python3 -I scripts/o1-step9/analyse.py <dir>/attempt-1 74a 74b`:
- p50, p95, mean and n per scenario × mode × round, and pooled;
- a 10,000-resample bootstrap with seed 20261218, each side resampled independently;
- 95 % intervals for p95(b) − p95(a) and mean(b) − mean(a);
- nearest-rank percentiles (the `perf-rev3` definition).

**Criterion:** D-R3-4. 12 per-round checks and 4 pooled checks, each with both limits; all must pass.

**Pre-batch check (O-4 §3.1):** recorded before every batch in `optionB.runner.jsonl`. A batch is invalid, and not run, if any of these holds:
- **Processes:** a test, build or tool process is running (vitest, next, tsc, eslint, prettier, playwright, chromium, npm run/ci/install/test/exec, webpack, veraPDF, pg_dump/pg_restore, supabase db/start/stop).
  - The session's own idle Playwright MCP tool server was started with the container and is not part of this work. It is recorded as `ignored_session_tools` and not counted.
- **Containers:** a Docker container outside the local stack, the stripe-mock, ClamAV and the step 9 PostgREST containers is running.
- **Database:** an active client backend exists in the database server.
- **CPU:** host CPU is busy above 15 % over a 2-second sample. The idle stack measured 3 % at the freeze.

**Invalid batch (O-4 §3.2):**
- Causes: the check fails, or the batch exits non-zero (a timed call that is not 200 `processed`, a failed reconciliation check, or a crash).
- The runner then stops and records the cause.
- The whole round is repeated once, in the same order, with `--rounds <r> --attempt 2`.
- A second invalid batch stops the run for the owner.
- A slow but valid batch is never invalid.
- Nothing is removed and nothing is re-run at discretion.

**Request trace (O1-D11):** a separate labelled run, not of record, after the formal rounds. It uses one batch per mode with `--trace` and labels `74a`/`74b`. Required: 8 PostgREST requests per regular `invoice.paid` on side b. The trace wrapper adds client time, which is why it is kept out of the timed rounds.

## 3. Other step 9 measurements

| Item | Command (local only) | Status |
|---|---|---|
| **Option A** | `M7_MIGRATION=1 M7_DIAG_O1=1 npx vitest run --project migration tests/migration/perf-terms-paired.test.ts` | reported; U-3 is left to the owner |
| **22 D-R3-4 measurements** | `M7_MIGRATION=1 M7_PERF_O1=1 npx vitest run --project migration tests/migration/perf-rev3.test.ts` (twin 3100–3700 against measured 3100–3860; 3 rounds as built into the file) | of record; all 22 must pass both limits |
| **P-D1 (A/A)** | diagnostic twins; `run-pairs.mjs --run pd1 --a label=aa1,db=m7_e2e_aa1,... --b label=aa2,db=m7_e2e_aa2,...`, both sides on the branch, same 3-round protocol | diagnostic only |
| **P-D2 (O-1 against 3850)** | `--a label=r3850,db=m7_e2e_3850,config=vitest.o1-diff.config.mts,side=R` (3850 reference invoice path) and `--b label=o1,db=m7_e2e_pd2` (branch), same 3-round protocol | diagnostic only |
| **P-D3 (server function timing)** | after P-D2, on `m7_e2e_3850` and `m7_e2e_pd2` only: `track_functions = 'pl'`, `pg_stat_reset()`, one one-session batch per side (`--rounds 1 --modes single`, separate output directory), then `pg_stat_user_functions` | diagnostic only |
| **P-D4 (same-organisation lock wait)** | `npx vitest run --project db tests/integration/db/o1-inputs.test.ts -t "informational" --silent=false` (O-T9 d) | informational; no threshold approved |

The pre-batch check also runs before the Option A, D-R3-4 and P-D4 runs, with `run-pairs.mjs --precheck-only`. It is recorded there too.

A diagnostic never turns a failed check of record into a pass (specification §14.3; O-4 §3.2).

## 4. Statement on Stripe id seeds (O-4 §3.3)

O-4 §3.3 says "fixed seeds for Stripe ids". The 7.4a fake Stripe at `2ec84d5` has no seed: its `rid` always draws random bytes. Seeding it would mean changing the detached checkout, which O1-D7 forbids. The method of record (`dd28a30`) did not seed ids either.

The ids are therefore random on **both** sides, as in the method of record. They are opaque strings of similar length; no path branches on their value. The bootstrap seed is fixed, and the raw per-sample JSON of every batch is kept.

This is stated before the run. It is not a change of the timed workload or of any criterion. It is reported again in the evidence report for the auditor.

## 5. Evidence kept

Raw data goes to `<scratchpad>/step9/`, and is then archived in `docs/reviews/evidence/o1-step9/` with a SHA-256 manifest. The archive holds:
- every batch JSON (all samples) and every vitest log, with the key redacted;
- the runner logs with every pre-batch check and command;
- the analysis JSON and Markdown;
- the D-R3-4 and Option A evidence JSON;
- the P-D3 function statistics and the P-D4 output;
- environment details: CPU, memory, PostgreSQL, Node, PostgREST image, commits.

## 6. Cleanup (O1-D7), also after a failure

1. `git worktree remove --force <worktree>` and `git worktree prune`.
2. Drop every `m7_e2e_*` twin (setup/teardown phases, `M7_E2E_SET` as built).
3. `rest.mjs stop` for every step 9 container.
4. Delete the copied harness and every env file.

**Then verify:**
- `git worktree list` shows the main tree only;
- `git status` is clean;
- HEAD and the branch tip are unchanged;
- no new commit came from the worktree;
- no `m7_e2e_*` database and no `pif-o1s9-*` container is left.

## 7. Correction after the freeze (recorded before it was used)

**What happened (formal Option B, attempt 1, 2026-12-18):**
- Round 1, single, side a (`74a`) ran and was valid.
- The pre-batch check before round 1, single, side b (`74b`) then found `[vitest-watchdog] <defunct>`. This was a zombie child of side a's finished vitest process, not yet reaped. Host CPU was 3.5 %.
- By the rule in §2 the check counted it. The runner stopped and recorded round 1 as **invalid** (cause: concurrent workload found by the pre-batch check).
- A minute later the process was gone.

**Correction:** `run-pairs.mjs` now reads the process state and records defunct processes (state Z) under `zombies` without counting them. A defunct process holds no CPU and no memory, so it is not a workload. Nothing else changed: the order, sizes, other rules, statistics and criterion are the same.

**Consequence under O-4 §3.2:**
- Round 1 is repeated **once**, in the same order. This is its one permitted repeat.
- The series of record is `attempt-2`: round 1 (the repeat), then rounds 2 and 3 (their first attempts).
- The valid attempt-1 batch (round 1, single, `74a`) is kept in the evidence and is not of record.
- A further invalid batch in round 1 stops the run for the owner. An invalid batch in round 2 or 3 gets that round's own single repeat.
