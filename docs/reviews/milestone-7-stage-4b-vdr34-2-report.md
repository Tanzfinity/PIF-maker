# Milestone 7 — Stage 4b — V-DR34-2 results report

**Result: PASS — 22/22 decisive pooled measurements within both limits; run CONFORMING (100/100 conformance checks); COMPLETED with 0 invalid batches.**

This result is recorded **beside** the step 9 result and never replaces it. Step 9 remains **21/22 FAILED**. The run does not accept Stage 7.4b; that is an owner decision. Production is not authorised.

| Item | Value |
|---|---|
| Authorisation | Owner decision VD-1 (2026-12-18): one run, protocol revision 3 |
| Frozen reference | `97c6d6bc95dfea2778b0cd0e788f086712b76da5` |
| Protocol | `docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md` (revision 3, at the frozen commit) |
| Execution plan | `docs/reviews/milestone-7-stage-4b-vdr34-2-execution-plan.md` (`10c6f57`, committed before the run) |
| Run | 2026-12-19 00:00:08–00:06:16 UTC, 368 s, once |
| Evidence | `docs/reviews/evidence/vdr34-2/` (archive, manifests and logs; §9) |

## 1. Frozen commit and independent Git verification

Captured before the run in `git-evidence.txt`, independently of the harness:
- a detached worktree at `97c6d6b` was created in the session scratchpad, and `npm ci` was run from its own lockfile (it added 449 packages). This step is in the session record only, not in an evidence file; the empty `git status` afterwards shows it left the worktree clean;
- `git rev-parse HEAD` returned `97c6d6bc95dfea2778b0cd0e788f086712b76da5`;
- `git status --porcelain` was empty (0 lines);
- `git show -s --format=fuller HEAD` recorded commit 97c6d6b, "V-DR34-2 protocol revision 3 …", committed 2026-12-18 23:22:04 +0000;
- for all 14 frozen files, the SHA-256 in the worktree matched `git show 97c6d6b:<file>`: **14/14 MATCH**.

The harness's own checks agree:
- `environment.json` records commit `97c6d6b…` and `worktree_clean: true`;
- the analysis, run with `--frozen 97c6d6b…`, confirms the run commit, the exact 14-file set, every hash against the frozen commit, and its own hash (`0765aaff…`).

The working branch was not used for execution, and no newer commit was substituted.

## 2. Command and environment

Launched from `bash` in the worktree:

```bash
M7_MIGRATION=1 M7_VDR_LABEL=V-DR34-2 M7_VDR_OUT=docs/reviews/evidence/vdr34-2/raw M7_VDR_CYCLES=400 M7_VDR_CONC_CYCLES=50 M7_VDR_SESSIONS=8 M7_VDR_WARMUP=10 M7_VDR_ROUNDS=4 timeout 21600 npx vitest run --project migration tests/migration/perf-vdr34-2.test.ts
```

- **Environment variables:** no other `M7_*` variable was set, so `M7_POOL_MAX` stayed at its default of 8 and `M7_KEEP` was unset.
- **Pre-check launcher root:** `timeout 21600 npx vitest run --project migration tests/migration/perf-vdr34-2.test.ts`.
- **Analysis:**

  ```bash
  node scripts/vdr34-2/analyse.mjs docs/reviews/evidence/vdr34-2/raw --frozen 97c6d6bc95dfea2778b0cd0e788f086712b76da5 --out docs/reviews/evidence/vdr34-2/analysis.json
  ```

  It was run unmodified, from the worktree.
- **Host:** 4 vCPU (Intel Xeon @ 2.10 GHz), 16 GB, Node v22.23.5, npm 10.9.9, vitest 5.1.2, Docker 29.9.3.
- **Containers:** `supabase_*_pif-studio` (Postgres image `17.12.0.006`), `pif-stripe-mock` and `pif-clamav` only.
- **Before launch:** Docker had been restarted with the container (stripe-mock and ClamAV started). The host was then left idle for about 60 s; CPU was 99 % idle. Only the three idle service connections (PostgREST, Auth, Storage) were open.
- **During the run:** no other workload; monitoring was limited to `ls` and `tail`.
- **Template:** `m7_base` is defined at migration 3000 (`scripts/m7-template.sh`) and held all 30 base migrations. Those files last changed in Stage 4.9, before the template was built, so no rebuild was needed. The harness applies 3100–3860 itself.

## 3. Databases, migrations, switches and PostgreSQL

From `raw/databases.json`. The twin was created first (00:00:08.838) and the measured database second (00:00:08.881).

| | Twin `m7_vdr_twin` | Measured `m7_vdr_meas` |
|---|---|---|
| Migrations | 37, latest `20261217003700` | 40, latest `20261218003860` (+3800, 3850, 3860) |
| PostgreSQL | 17.12 (x86_64, gcc 15.2.0) | 17.12 (x86_64, gcc 15.2.0) |
| `plan_changes` | absent (created by 3800; counts as off) | **false** |
| `credit_rollover` | **false** | **false** |
| `signup_credits` | **false** | **false** |
| `pdf_generation` | **true** | **true** |
| Other switches | `billing_fanout`, `inline_reap`, `job_lanes`, `storage_object_guard`, `strict_claim_filter` true | same |

**`pdf_generation` (Low note 2, disclosed set-up difference):**
- It is true on both sides. The harness sets it after the migrations; `perf-rev3` sets it before.
- `grep -c pdf_generation` returns 0 for each of the ten migrations 3100–3860 (`git-evidence.txt`), so no migration changes the setting.
- The set-up is identical on both sides, so the difference from `perf-rev3` does not affect the comparison.

## 4. Batches (16 of 16 valid; no invalid batch; no repeat)

Every batch's pre-check passed on its **first** attempt, with:
- `competing: false`;
- 0 unexpected containers;
- 0 active client backends;
- CPU busy 0.1–2.5 % over 2 s;
- no zombies.

The pre-check recorded the Playwright MCP session tool (the protocol's `ignored_session_tools`) on every batch; it is not a competing workload. Reconciliation (`reconcile_balances`, `reconcile_lots`) returned no rows on either database after every batch. `COMPLETED.json` reports `invalid_batches: 0`.

| # | Round | Attempt | Mode | Side | Pre-check attempts | Duration |
|---:|---:|---:|---|---|---:|---:|
| 01 | 1 | 1 | single | twin | 1 | 29.6 s |
| 02 | 1 | 1 | single | meas | 1 | 28.6 s |
| 03 | 1 | 1 | concurrent | twin | 1 | 9.1 s |
| 04 | 1 | 1 | concurrent | meas | 1 | 9.0 s |
| 05 | 2 | 1 | single | meas | 1 | 29.0 s |
| 06 | 2 | 1 | single | twin | 1 | 28.2 s |
| 07 | 2 | 1 | concurrent | meas | 1 | 9.0 s |
| 08 | 2 | 1 | concurrent | twin | 1 | 9.1 s |
| 09 | 3 | 1 | single | meas | 1 | 29.2 s |
| 10 | 3 | 1 | single | twin | 1 | 28.8 s |
| 11 | 3 | 1 | concurrent | meas | 1 | 9.1 s |
| 12 | 3 | 1 | concurrent | twin | 1 | 9.0 s |
| 13 | 4 | 1 | single | twin | 1 | 29.0 s |
| 14 | 4 | 1 | single | meas | 1 | 29.1 s |
| 15 | 4 | 1 | concurrent | twin | 1 | 9.1 s |
| 16 | 4 | 1 | concurrent | meas | 1 | 9.1 s |

## 5. The 22 pooled measurements (decisive)

Rules applied by the frozen analysis:
- latencies in ms, nearest-rank percentiles;
- added and relative p95 computed from unrounded p95 values, then rounded to 0.01;
- fixed-seed bootstrap: mulberry32, seed 20261218, 10,000 resamples, 2.5 and 97.5 percentiles;
- no sample removed.

The table is copied from `analysis.json`.

| Mode | Operation | n (twin/meas) | p50 twin → meas | p95 twin → meas | p99 twin → meas | Mean twin → meas | Added p95 | Relative p95 | 95 % CI added p95 | 95 % CI mean diff | ≤ 5 ms | ≤ 25 % | Result |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---:|:---:|:---:|
| single | `admin_adjustment` | 1560/1560 | 1.53 → 1.55 | 2.01 → 2.04 | 2.58 → 2.65 | 1.59 → 1.60 | +0.02 ms | +1.21 % | [-0.06, 0.12] | [-0.02, 0.05] | yes | yes | pass |
| single | `allocation` | 1560/1560 | 3.33 → 3.26 | 4.02 → 3.92 | 5.01 → 5.25 | 3.37 → 3.31 | -0.1 ms | -2.46 % | [-0.22, 0.08] | [-0.10, -0.04] | yes | yes | pass |
| single | `commit` | 1560/1560 | 3.22 → 3.28 | 3.86 → 3.96 | 4.91 → 4.85 | 3.27 → 3.33 | +0.11 ms | +2.75 % | [-0.04, 0.20] | [0.02, 0.10] | yes | yes | pass |
| single | `dispute_hold` | 1560/1560 | 2.15 → 2.19 | 2.67 → 2.70 | 3.29 → 3.32 | 2.19 → 2.23 | +0.03 ms | +1 % | [-0.04, 0.11] | [0.02, 0.07] | yes | yes | pass |
| single | `dispute_release` | 1560/1560 | 2.05 → 2.04 | 2.58 → 2.55 | 3.44 → 3.43 | 2.10 → 2.09 | -0.03 ms | -1.06 % | [-0.10, 0.05] | [-0.03, 0.02] | yes | yes | pass |
| single | `expiry` | 1560/1560 | 2.20 → 2.14 | 2.76 → 2.62 | 3.63 → 3.06 | 2.25 → 2.17 | -0.14 ms | -5.02 % | [-0.25, -0.06] | [-0.10, -0.06] | yes | yes | pass |
| single | `grant` | 1560/1560 | 1.93 → 1.94 | 2.47 → 2.47 | 3.46 → 3.13 | 1.98 → 1.98 | +0.01 ms | +0.25 % | [-0.06, 0.11] | [-0.02, 0.03] | yes | yes | pass |
| single | `purchased_hold` | 3120/3120 | 4.00 → 4.06 | 4.73 → 4.74 | 5.54 → 5.49 | 4.02 → 4.09 | +0.01 ms | +0.22 % | [-0.07, 0.08] | [0.04, 0.10] | yes | yes | pass |
| single | `refund` | 1560/1560 | 1.56 → 1.56 | 2.06 → 1.97 | 2.67 → 2.55 | 1.60 → 1.59 | -0.08 ms | -4.1 % | [-0.14, -0.02] | [-0.03, 0.01] | yes | yes | pass |
| single | `release` | 1560/1560 | 1.97 → 2.01 | 2.51 → 2.54 | 3.06 → 3.14 | 2.03 → 2.05 | +0.04 ms | +1.46 % | [-0.08, 0.11] | [-0.01, 0.04] | yes | yes | pass |
| single | `subscription_hold` | 1560/1560 | 4.35 → 4.25 | 5.07 → 5.08 | 5.97 → 5.94 | 4.40 → 4.31 | +0.01 ms | +0.18 % | [-0.13, 0.13] | [-0.13, -0.05] | yes | yes | pass |
| concurrent | `admin_adjustment` | 1280/1280 | 3.71 → 3.88 | 6.89 → 6.98 | 8.53 → 8.36 | 4.03 → 4.14 | +0.09 ms | +1.35 % | [-0.26, 0.46] | [-0.01, 0.23] | yes | yes | pass |
| concurrent | `allocation` | 1280/1280 | 7.00 → 7.14 | 12.27 → 11.79 | 15.87 → 14.73 | 7.47 → 7.41 | -0.49 ms | -3.99 % | [-1.44, 0.18] | [-0.25, 0.15] | yes | yes | pass |
| concurrent | `commit` | 1280/1280 | 6.25 → 6.21 | 10.55 → 10.40 | 12.46 → 13.10 | 6.54 → 6.58 | -0.15 ms | -1.4 % | [-0.64, 0.32] | [-0.13, 0.20] | yes | yes | pass |
| concurrent | `dispute_hold` | 1280/1280 | 4.64 → 4.64 | 8.05 → 8.16 | 9.99 → 10.66 | 4.92 → 4.94 | +0.11 ms | +1.33 % | [-0.39, 0.45] | [-0.13, 0.16] | yes | yes | pass |
| concurrent | `dispute_release` | 1280/1280 | 4.43 → 4.58 | 7.70 → 8.05 | 9.37 → 9.42 | 4.69 → 4.86 | +0.35 ms | +4.59 % | [-0.07, 0.75] | [0.04, 0.30] | yes | yes | pass |
| concurrent | `expiry` | 1280/1280 | 4.88 → 4.97 | 8.37 → 8.56 | 11.14 → 10.69 | 5.17 → 5.25 | +0.19 ms | +2.27 % | [-0.27, 0.60] | [-0.05, 0.22] | yes | yes | pass |
| concurrent | `grant` | 1280/1280 | 4.45 → 4.42 | 7.75 → 7.49 | 9.85 → 9.26 | 4.66 → 4.60 | -0.25 ms | -3.26 % | [-0.65, 0.10] | [-0.19, 0.07] | yes | yes | pass |
| concurrent | `purchased_hold` | 2560/2560 | 7.56 → 7.48 | 12.34 → 12.40 | 15.23 → 15.53 | 7.90 → 7.89 | +0.06 ms | +0.51 % | [-0.32, 0.44] | [-0.15, 0.12] | yes | yes | pass |
| concurrent | `refund` | 1280/1280 | 3.80 → 3.77 | 7.02 → 7.05 | 8.73 → 8.92 | 4.03 → 4.05 | +0.03 ms | +0.42 % | [-0.31, 0.35] | [-0.11, 0.14] | yes | yes | pass |
| concurrent | `release` | 1280/1280 | 4.56 → 4.48 | 7.62 → 7.81 | 9.15 → 10.17 | 4.76 → 4.75 | +0.19 ms | +2.45 % | [-0.34, 0.52] | [-0.14, 0.11] | yes | yes | pass |
| concurrent | `subscription_hold` | 1280/1280 | 8.86 → 8.71 | 15.20 → 14.76 | 18.02 → 18.12 | 9.22 → 9.25 | -0.44 ms | -2.89 % | [-1.24, 0.41] | [-0.22, 0.27] | yes | yes | pass |

**22/22 pass both limits.**
- Largest added p95: **+0.35 ms** (concurrent `dispute_release`).
- Largest relative p95: **+4.6 %** (same measurement).
- The single-session `expiry` measurement that failed step 9 (+1.21 ms, +26.1 %) reads **−0.14 ms (−5.02 %)** here, with 95 % CI [−0.25, −0.06].

## 6. Per-round results (reported; not decisive)

For each round: p95 twin → meas, added p95 and relative p95. Per-round n, p50, p99 and mean are in `analysis.json` (`per_round`).

| Mode | Operation | Round 1 | Round 2 | Round 3 | Round 4 |
|---|---|---:|---:|---:|---:|
| single | `admin_adjustment` | 2.08→2.04 (-0.05 ms, -2.17 %) | 1.94→2.14 (+0.19 ms, +9.99 %) | 1.90→1.99 (+0.08 ms, +4.35 %) | 2.06→2.04 (-0.01 ms, -0.53 %) |
| single | `allocation` | 4.04→3.88 (-0.16 ms, -3.9 %) | 3.79→3.82 (+0.03 ms, +0.7 %) | 4.11→4.15 (+0.03 ms, +0.78 %) | 4.18→3.90 (-0.28 ms, -6.71 %) |
| single | `commit` | 3.94→3.82 (-0.12 ms, -2.97 %) | 3.85→3.99 (+0.14 ms, +3.7 %) | 3.79→3.99 (+0.2 ms, +5.27 %) | 3.87→3.91 (+0.04 ms, +1.03 %) |
| single | `dispute_hold` | 2.82→2.64 (-0.18 ms, -6.5 %) | 2.64→2.70 (+0.06 ms, +2.42 %) | 2.58→2.76 (+0.18 ms, +7.13 %) | 2.60→2.67 (+0.07 ms, +2.85 %) |
| single | `dispute_release` | 2.58→2.53 (-0.05 ms, -2.1 %) | 2.55→2.63 (+0.08 ms, +3.25 %) | 2.60→2.58 (-0.03 ms, -1.08 %) | 2.63→2.56 (-0.08 ms, -2.93 %) |
| single | `expiry` | 2.64→2.80 (+0.16 ms, +6.13 %) | 3.06→2.48 (-0.58 ms, -18.93 %) | 2.72→2.64 (-0.09 ms, -3.16 %) | 2.76→2.62 (-0.14 ms, -5.06 %) |
| single | `grant` | 2.56→2.47 (-0.09 ms, -3.4 %) | 2.40→2.43 (+0.04 ms, +1.53 %) | 2.34→2.42 (+0.08 ms, +3.24 %) | 2.48→2.62 (+0.14 ms, +5.6 %) |
| single | `purchased_hold` | 4.64→4.66 (+0.02 ms, +0.44 %) | 4.48→4.92 (+0.44 ms, +9.82 %) | 4.84→4.68 (-0.16 ms, -3.29 %) | 4.81→4.75 (-0.06 ms, -1.32 %) |
| single | `refund` | 2.19→1.96 (-0.23 ms, -10.29 %) | 2.04→1.98 (-0.06 ms, -2.99 %) | 2.03→1.97 (-0.06 ms, -2.74 %) | 2.07→1.97 (-0.11 ms, -5.09 %) |
| single | `release` | 2.54→2.60 (+0.07 ms, +2.56 %) | 2.40→2.59 (+0.19 ms, +7.99 %) | 2.53→2.54 (+0.01 ms, +0.54 %) | 2.62→2.47 (-0.15 ms, -5.75 %) |
| single | `subscription_hold` | 5.05→4.98 (-0.07 ms, -1.44 %) | 4.82→4.89 (+0.07 ms, +1.41 %) | 5.14→5.29 (+0.14 ms, +2.78 %) | 5.17→5.07 (-0.1 ms, -2.01 %) |
| concurrent | `admin_adjustment` | 7.21→6.85 (-0.36 ms, -5.06 %) | 7.33→6.97 (-0.36 ms, -4.85 %) | 6.67→6.98 (+0.31 ms, +4.65 %) | 6.33→7.03 (+0.7 ms, +11.1 %) |
| concurrent | `allocation` | 13.28→13.30 (+0.02 ms, +0.17 %) | 11.79→10.90 (-0.89 ms, -7.53 %) | 12.86→11.73 (-1.13 ms, -8.82 %) | 11.53→11.31 (-0.22 ms, -1.9 %) |
| concurrent | `commit` | 10.19→9.97 (-0.22 ms, -2.18 %) | 10.47→11.24 (+0.77 ms, +7.38 %) | 10.08→10.23 (+0.15 ms, +1.53 %) | 11.13→10.08 (-1.04 ms, -9.38 %) |
| concurrent | `dispute_hold` | 7.90→8.16 (+0.26 ms, +3.29 %) | 8.35→8.32 (-0.03 ms, -0.35 %) | 7.96→8.47 (+0.51 ms, +6.37 %) | 8.56→7.60 (-0.96 ms, -11.21 %) |
| concurrent | `dispute_release` | 7.45→8.11 (+0.66 ms, +8.93 %) | 7.57→7.69 (+0.12 ms, +1.54 %) | 7.72→8.37 (+0.65 ms, +8.39 %) | 8.07→7.65 (-0.42 ms, -5.2 %) |
| concurrent | `expiry` | 10.22→7.02 (-3.2 ms, -31.29 %) | 7.70→7.62 (-0.07 ms, -0.96 %) | 7.92→9.94 (+2.02 ms, +25.53 %) **fail** | 8.20→8.77 (+0.57 ms, +7.01 %) |
| concurrent | `grant` | 7.81→7.27 (-0.54 ms, -6.96 %) | 8.05→7.50 (-0.55 ms, -6.81 %) | 7.36→7.80 (+0.44 ms, +6.02 %) | 7.55→7.32 (-0.23 ms, -2.98 %) |
| concurrent | `purchased_hold` | 12.41→11.96 (-0.46 ms, -3.67 %) | 12.25→13.17 (+0.92 ms, +7.53 %) | 12.34→12.33 (-0.01 ms, -0.07 %) | 12.33→12.38 (+0.05 ms, +0.43 %) |
| concurrent | `refund` | 6.65→6.91 (+0.26 ms, +3.95 %) | 7.34→7.15 (-0.19 ms, -2.65 %) | 6.89→6.84 (-0.05 ms, -0.76 %) | 6.91→6.91 (+0 ms, +0.04 %) |
| concurrent | `release` | 7.51→7.41 (-0.1 ms, -1.32 %) | 7.96→7.93 (-0.03 ms, -0.36 %) | 7.57→7.83 (+0.26 ms, +3.45 %) | 7.62→7.68 (+0.06 ms, +0.77 %) |
| concurrent | `subscription_hold` | 16.72→17.11 (+0.39 ms, +2.34 %) | 15.05→13.59 (-1.46 ms, -9.71 %) | 14.89→15.06 (+0.17 ms, +1.17 %) | 13.64→13.95 (+0.31 ms, +2.25 %) |

**One per-round failure:** round 3, concurrent `expiry`, +2.02 ms and **+25.53 %**, over the 25 % relative limit. The pooled value passes, at +0.19 ms and +2.27 %. Protocol §9 and FR-Q3 option 3-b-i make per-round results non-decisive, so this does not change the result.

The per-round spread of concurrent `expiry` runs from −31.29 % in round 1 to +25.53 % in round 3. This shows how much a single round's p95 varies for this operation on this host. It is reported, not interpreted further.

## 7. Server function timings

From `pg_stat_user_functions` (`track_functions = 'pl'`), summed over the four rounds per side and mode; the full table is in `analysis.json` (`function_stats`).
- Both sides called **the same set of functions** in each mode, with **identical call counts**; no function was called on one side only. This confirms the workload was symmetric.
- **Total self time:**
  - single: 50,806 ms twin, 50,769 ms meas;
  - concurrent: 89,800 ms twin, 90,220 ms meas (+0.5 %).
- The largest per-function self-time differences were each under 0.4 s over thousands of calls:
  - single: `app.record_change` −237 ms over 68,801 calls; `app.expire_allowances` −148 ms; `app.allocate_current_allowance` +105 ms;
  - concurrent: `app.generation_ineligibility` −234 ms; `app.allocate_current_allowance` +162 ms; `app.record_change` +140 ms.

## 8. Deviations, warnings and limitations

**Deviations:** none from the frozen protocol, instrument, pre-check or analysis. The Low notes were handled as VD-1 directed:
- the §11 formatting slip was not edited;
- `pdf_generation` is verified in §3;
- independent Git evidence is in §1;
- the execution plan was committed before the run.

**Deviation from the execution plan (storage only, after the run):**
- plan §6 named `SHA256SUMS`; the manifest is stored as `MANIFEST.sha256`;
- the JSON evidence is archived in `vdr34-2-evidence.tar.gz`, because the repository's `prettier --check .` would otherwise flag 21 raw JSON files, and reformatting would change their bytes;
- this follows the step 9 layout, and the extracted contents match the manifest (§9);
- protocol §11 step 6 (evidence with a SHA-256 manifest) is met.

**Warnings:**
- the one non-decisive per-round failure in §6;
- the test runner printed no warnings (`console.log`).

**Limitations:**
- one local 4-vCPU container host with Docker and local Supabase; nothing here predicts hosted latency;
- one run, as authorised;
- synthetic data and fake Stripe only;
- the 22 measurements cover the D-R3-4 credit operations only; the `terms_lookup` probe and Option A are outside V-DR34-2;
- the result does not explain why step 9's single-session `expiry` exceeded 25 %; no cause analysis was authorised.

**Scope kept:**
- no live Stripe, hosted database, deployment, e-mail, AI or paid service;
- no shared CI runner;
- no change to O-1 code, migrations or SQL, to thresholds, or to pricing, credit or billing policy;
- switches `plan_changes`, `credit_rollover` and `signup_credits` off on both databases.

## 9. Evidence

The evidence is in `docs/reviews/evidence/vdr34-2/`. As in step 9, the JSON evidence is stored byte-for-byte in a deterministic archive, so that the repository formatter never rewrites it.

- **`vdr34-2-evidence.tar.gz`** (SHA-256 in `ARCHIVE.sha256`) contains:
  - `raw/environment.json`, `raw/databases.json`, `raw/run-log.json` (23 events) and `raw/COMPLETED.json`;
  - the 16 batch files, with every raw sample;
  - `analysis.json`: the complete analysis output, including 100 conformance checks, per-round results, bootstrap intervals and function statistics.
- **`MANIFEST.sha256`:** the SHA-256 of every evidence file, computed before archiving. It has 25 entries: the 21 files in the archive and the 4 text files outside it. All 25 verify after extraction.
- **Text files outside the archive:**
  - `analysis-console.txt`: the analysis console output;
  - `console.log`: the test runner output;
  - `git-evidence.txt`: the independent Git evidence captured before the run;
  - `post-run.txt`: the cleanup verification.

The `raw/` directory and `analysis.json` were copied from the worktree and checked to be identical (`diff -r`, `cmp`) before the worktree was removed.

To re-check: `tar -xzf vdr34-2-evidence.tar.gz` in an empty directory, then `sha256sum -c` against the `raw/` and `analysis.json` lines of `MANIFEST.sha256`.

### 9.1 Independent evidence check (execution plan §9)

A fresh-context, read-only reviewer agent checked the evidence before it was committed. **Verdict: CONFIRMED.**
- It verified the archive and the manifest.
- It recomputed all 22 pooled measurements and all 88 per-round results from the raw samples with its own script: 22/22 match `analysis.json` exactly, and the only per-round failure is round 3, concurrent `expiry`.
- It confirmed the batch order, validity, pre-checks, reconciliation, configuration, switches, hashes and the report's figures.
- It confirmed that the frozen files are unchanged.
- No High or Medium findings.
- Low findings, all addressed:
  - L1: `npm ci` was unrecorded; it is now disclosed in §1;
  - L2: the manifest entry count is clarified in §9;
  - L3: the evidence was uncommitted, which committing resolves.

The owner's review follows.

## 10. Cleanup and branch verification (`post-run.txt`)

- `m7_vdr_%` databases remaining: **0**; the harness dropped both.
- The worktree was removed (`git worktree remove --force`, `git worktree prune`); `git worktree list` shows the main tree only.
- Main checkout before and after: branch `claude/trusting-newton-z6kose`, HEAD `10c6f5739de593427f9c27d8658757abf665a224`, **unchanged**. No commit was made from the worktree.
- Containers were left running as before the run.

## 11. What this does and does not mean

**It means:** V-DR34-2, run once under the approved protocol, found all 22 pooled D-R3-4 measurements within both limits.

**It does not:**
- alter step 9 (21/22 FAILED);
- accept Stage 7.4b;
- resolve U-3, U-4, U-6, F-13 or F-14;
- authorise optimisation, further benchmarking or production work.

The meaning of the two results together for performance acceptance is for the owner to decide. Next review: a fresh-context, read-only check of this evidence, then the owner.

Status: FR-Q1 TO FR-Q5 APPROVED — O-1 PRESERVED — F-14 TESTED, UNRESOLVED — O-1 CI TRIAL PASSED — V-DR34-2 EXECUTED ONCE (CONFORMING, COMPLETED): 22/22 PASS — PERFORMANCE ACCEPTANCE PENDING OWNER DECISION — STEP 9 REMAINS 21/22 FAILED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

## 12. Owner decision (2026-12-19): D-R3-4 performance gate ACCEPTED

The owner accepted the D-R3-4 performance gate as satisfied on the basis of this run. This report and its evidence (`d212b8a`) are unchanged by that decision. The decision is recorded in the register and in fresh-review decision pack §10.

- **Not covered by this decision:**
  - acceptance of Stage 7.4b as a whole;
  - production, hosted migrations or deployment;
  - enabling any switch (`plan_changes`, `credit_rollover` and `signup_credits` stay **off**);
  - any change to O-1, pricing, credit policy or billing behaviour.
- F-14 remains unresolved. U-3, U-4, U-6 and F-13 keep their existing decision status.

Status: D-R3-4 PERFORMANCE GATE ACCEPTED — V-DR34-2 22/22 PASS — STEP 9 HISTORICAL RESULT REMAINS 21/22 FAILED — O-1 PRESERVED — F-14 UNRESOLVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
