# Milestone 7 — Stage 4b — V-DR34-2 execution plan

**Status:** plan for the single run authorised by owner decision VD-1 (2026-12-18; register; fresh-review pack §9). Documentation only. It changes nothing in the frozen protocol, harness, pre-check or analysis. Where this plan and the protocol differ, the protocol wins and the run stops (FR-Q2).

## 1. Frozen reference

| Item | Value |
|---|---|
| Frozen commit | `97c6d6bc95dfea2778b0cd0e788f086712b76da5` |
| Protocol | `docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md`, revision 3, at that commit |
| Instrument | `tests/migration/perf-vdr34-2.test.ts`, `tests/migration/harness.ts` at that commit |
| Analysis | `scripts/vdr34-2/analyse.mjs` at that commit, unmodified |
| Frozen file set | the 14 files of protocol §7 and §13 |

A newer branch commit is never substituted. The run is made from a detached worktree at the frozen commit, never from the working branch.

## 2. Worktree and independent Git evidence (before the run)

1. `git worktree add --detach <scratchpad>/vdr34-2-wt 97c6d6bc95dfea2778b0cd0e788f086712b76da5`
2. In the worktree: `npm ci` from its own lockfile (`node_modules` is ignored, so the worktree stays clean). No other file is created or copied into it.
3. Capture into `docs/reviews/evidence/vdr34-2/git-evidence.txt` (written in the main checkout, never in the worktree):
   - `git rev-parse HEAD`;
   - `git status --porcelain` (must be empty);
   - `git show -s --format=fuller HEAD`;
   - `sha256sum` of the 14 frozen files in the worktree, compared with `git show 97c6d6b:<file> | sha256sum`;
   - the exact command and environment variables of §3, and Node, npm, Docker and container versions.
4. Record the main checkout's branch and HEAD, to show afterwards that they did not change.
5. **`pdf_generation` (Low note 2):** grep the ten migrations for `pdf_generation` and record the result, to confirm that no migration changes the setting. After the run, report its state on both sides from `databases.json`, or from a read-only query if the file does not hold it.

Any mismatch stops the run before it starts (VD-1 stop conditions).

## 3. Command and environment

The protocol §11 command, run once from `bash` with the worktree as the working directory:

```bash
M7_MIGRATION=1 M7_VDR_LABEL=V-DR34-2 M7_VDR_OUT=docs/reviews/evidence/vdr34-2/raw M7_VDR_CYCLES=400 M7_VDR_CONC_CYCLES=50 M7_VDR_SESSIONS=8 M7_VDR_WARMUP=10 M7_VDR_ROUNDS=4 timeout 21600 npx vitest run --project migration tests/migration/perf-vdr34-2.test.ts
```

- No other variables are set: `M7_POOL_MAX` stays at its default of 8; `M7_KEEP`, `M7_DB_HOST` and `M7_DB_CONTAINER` are unset.
- The console output is captured with `tee` to `<scratchpad>/vdr34-2-console.log`.
- The output directory is relative to the worktree. `environment.json` records `worktree_clean` before any output exists.
- The run is started as a background job. No other workload runs until it ends.

## 4. Required services and template

- Docker running; the local Supabase stack (`supabase_*_pif-studio`) healthy; `pif-stripe-mock` and `pif-clamav` running; no other container.
- `m7_base` must exist and match the latest migrations, which are on the frozen side (`20261218003860`). If it is missing or stale, rebuild it with `bash scripts/m7-template.sh` from the main checkout **before** the run, never during it.
- No `m7_vdr_%` database exists beforehand.

## 5. Pre-run checks and prohibited workloads

- Before launch:
  - `ps` shows no vitest, `tsc`, ESLint, Next.js build, Playwright or `npm` process;
  - CPU is quiet;
  - no client backend is active on the database.
- The harness's own pre-check runs before each of the 16 batches (protocol §5). Its result is never overridden.
- **During the run:**
  - prohibited: any test, build, lint, `npm`, `docker` start or stop, database query beyond a lightweight progress read, and any subagent work;
  - allowed: monitoring only, by reading the console log and the output directory, and occasional `ls` or `tail`.
- Local services only:
  - synthetic data and fake Stripe;
  - no live Stripe, hosted database, deployment, e-mail, AI or paid service;
  - no shared CI runner.

## 6. Expected evidence

The run writes these files to `raw/`:
- `environment.json`, `databases.json` and `run-log.json`;
- 16 batch files `batch-NN-rRaA-<mode>-<side>.json`, plus any invalid batch and its repeat;
- `COMPLETED.json` or `STOPPED.json`.

Analysis (frozen script, run from the worktree):

```bash
node scripts/vdr34-2/analyse.mjs docs/reviews/evidence/vdr34-2/raw --frozen 97c6d6bc95dfea2778b0cd0e788f086712b76da5 --out docs/reviews/evidence/vdr34-2/analysis.json
```

Copied into the main checkout under `docs/reviews/evidence/vdr34-2/`:
- `raw/` unchanged;
- `analysis.json` and the analysis console output;
- `console.log`;
- `git-evidence.txt`;
- `SHA256SUMS` over every evidence file.

## 7. Invalid-batch, repeat and stop rules (protocol §8, unchanged)

- Invalid only for `precheck`, `crash` or `reconciliation`.
- First invalid batch: its round is repeated once, as attempt 2, by the harness itself.
- Second invalid batch: the harness writes `STOPPED.json`; the result is NOT COMPLETED.
- No sample is removed, no batch is re-run by hand, and the run is not restarted.
- The run stops, and is reported honestly as NOT COMPLETED or NOT CONFORMING, if any of these occurs:
  - the commit, worktree or hash checks fail;
  - the analysis reports NOT CONFORMING;
  - a service is not in the required state;
  - a change to the protocol, instrument, pre-check or analysis would be needed;
  - any condition makes the measurement unreliable.
- No further run is authorised.

## 8. Cleanup and post-run verification

1. The harness drops both databases in `afterAll`. Verify with `select datname from pg_database where datname like 'm7_vdr_%'`, which must return 0 rows; record the output.
2. After the evidence has been copied and hashed: `git worktree remove --force <worktree>` and `git worktree prune`. Then check `git worktree list`, which must show the main tree only.
3. Verify that the main checkout's branch and HEAD equal the values recorded in §2.4, and that no commit came from the worktree.
4. Containers are left as they were before the run.

## 9. Review of the evidence

1. The executing session writes the results report (`docs/reviews/milestone-7-stage-4b-vdr34-2-report.md`) from the analysis output only.
2. A fresh-context, read-only reviewer agent checks the evidence against the protocol and the analysis, recomputing the 22 pooled comparisons from the raw files.
3. The **owner** decides what the result means for Stage 7.4b. The run does not change the step 9 result (21/22 FAILED) and does not imply acceptance.
