# Milestone 7 Stage 4b — O-1 CI coverage trial (FR-Q5, Option 5-A)

**Authority:** owner decision FR-Q5 = 5-A, 2026-12-18 (`docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §8).
**Status:** trial completed on the branch. The `o1-migration` job is **not a required check**: the repository has no branch protection and no rulesets, so no check of any kind is required. Making it required is a later owner decision.
**Scope:** GitHub-hosted runners running a local Supabase stack with local demo keys only. No hosted database, no live Stripe, no deployment, no performance test. Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off**.

---

## 1. What was added

| Item | Where | Trigger |
|---|---|---|
| `o1-migration` job | `.github/workflows/ci.yml` (commit `5676288`) | every push and pull request, like `quality`; separate job on its own runner |
| `o1-differential.yml` | `.github/workflows/o1-differential.yml` (commit `5676288`; log copy of the summary added in `7aaa325`) | `workflow_dispatch` only; **no schedule** |
| F-14 CI correction | `tests/integration/db/o1-webhook.test.ts` (retitled) and `tests/integration/db/f14-targeted.test.ts` (new; real F-14 sequence) | in the existing `quality` job's `db` project |

**The `quality` job is unchanged.** `git diff 49cb29e 7aaa325 -- .github/workflows/ci.yml` adds only the `o1-migration` job, below `quality`.

**`o1-migration` steps:**
1. checkout, Node from `.nvmrc`, `npm ci`;
2. print `psql` and `docker` versions;
3. `supabase start` (local stack; migrations and seed);
4. `scripts/local-env.sh` (local demo keys only, as in `quality`);
5. `bash scripts/m7-template.sh` (builds `m7_base`, then resets and restores this runner's own local database);
6. check that the local database is back at the latest migration file;
7. run the explicit file list from pack §5.2:

   ```bash
   M7_MIGRATION=1 npx vitest run --project migration tests/migration/stage74b-read-context.test.ts tests/migration/stage74b-o1.test.ts tests/migration/o1-twin-cases.test.ts
   ```

The list names three files, so no performance file (`perf-rev3`, `perf-vdr34-2`, step 9 harnesses) can run in CI. The `migration` vitest project exists only when `M7_MIGRATION` is set, and nothing else sets it.

**`o1-differential.yml`** runs the same set-up, then `tests/migration/o1-differential.test.ts` (O-T6, 725 cases, R against N) with `O1_DIFF_EVIDENCE` pointing at the runner's temporary directory. The summary is uploaded as artefact `o1-differential-evidence` (90-day retention). From `7aaa325` the summary is also printed into the job log, as a second copy.

## 2. `m7-template.sh` cannot interfere with `quality`

- `m7-template.sh` resets the **local** database of the machine it runs on.
- In CI it runs only in the `o1-migration` job. Each GitHub Actions job gets its own fresh virtual machine, so `o1-migration` and `quality` never share a Docker daemon, a Supabase stack or a database.
- The `quality` job never calls `m7-template.sh` and never sets `M7_MIGRATION`.
- Step 6 checks that the template script left its own runner's database at the latest migration.

**Local caution (unchanged; not CI):** on a developer machine, running `m7-template.sh` or the `migration` project at the same time as `npm run test:db` would interfere, because both use the same local stack. This was already the case and is documented in the harness.

## 3. Results

### 3.1 `o1-migration` job

| Run | Attempt | Commit | Result | Job wall time | vitest duration | Tests |
|---|---:|---|---|---:|---:|---|
| [50404312871](https://github.com/Tanzfinity/PIF-maker/actions/runs/50404312871) | 1 | `5676288` | success | 1 m 36 s (22:45:32 → 22:47:08) | 30.17 s | 35/35 (7 + 18 + 10) |
| [50404312871](https://github.com/Tanzfinity/PIF-maker/actions/runs/50404312871) | 2 (job re-run, same commit, repeatability) | `5676288` | success | 1 m 52 s (22:55:47 → 22:57:39) | 46.58 s | 35/35 |
| [50406380526](https://github.com/Tanzfinity/PIF-maker/actions/runs/50406380526) | 1 | `7aaa325` | success | 1 m 40 s (23:00:02 → 23:01:42) | 32.38 s | 35/35 |

Confirmed on GitHub Actions (job logs):
- `psql (PostgreSQL) 18.7`;
- `Docker version 29.4.2`;
- local Supabase started;
- `local-env.sh` wrote the local environment, and the tests reached the database with the local service-role configuration;
- after the template script: `latest=20261218003860 at=20261218003860`.

**Repeatability:** the identical job on the identical commit passed 35/35 twice; the third run, on `7aaa325`, also passed 35/35 (the job definition is unchanged between the commits). The vitest durations vary (30–47 s) with runner load, so the duration is not a stable figure. **Total job time 1.5–2 min**, well inside the 45-minute timeout. The `quality` job, which runs in parallel, took 9 m 15 s on `5676288`, so `o1-migration` does not lengthen the pipeline.

### 3.2 `quality` job on the same commits (F-14 CI correction)

| Run | Commit | Result | Wall time | Unit | Database (`db` project) |
|---|---|---|---:|---|---|
| [50404312871](https://github.com/Tanzfinity/PIF-maker/actions/runs/50404312871) | `5676288` | success | 9 m 15 s | 502/502 (44 files) | 705/705 (47 files), including `f14-targeted.test.ts` 19/19 and `o1-webhook.test.ts` 33/33 |
| [50406380526](https://github.com/Tanzfinity/PIF-maker/actions/runs/50406380526) | `7aaa325` | success | 9 m 51 s | 502/502 (44 files) | 705/705 (47 files), including `f14-targeted.test.ts` 19/19 |

### 3.3 Manual differential (`o1-differential.yml`)

| Run | Commit | Result | Wall time | vitest | Evidence |
|---|---|---|---:|---:|---|
| [50404372535](https://github.com/Tanzfinity/PIF-maker/actions/runs/50404372535) | `5676288` | success | 2 m 38 s | 92.38 s, 1 test file passed | artefact `o1-differential-evidence` (ID 17274746002, 1,217 bytes, expires 2027-03-18) |
| [50406420057](https://github.com/Tanzfinity/PIF-maker/actions/runs/50406420057) | `7aaa325` | success | 3 m 08 s | 123.83 s, 1 test file passed | summary printed in the job log; copied to `docs/reviews/evidence/o1-differential-ci/summary-7aaa325.json` |

**Evidence download limitation (stated, not hidden).** The artefact is stored on GitHub. This session could not download it: the artefact storage host is outside this session's network allowlist (proxy refusal, HTTP 403). Its contents were therefore not inspected from here, and they are not committed in this repository. The test file passing means that O-T6's own assertions held: zero differences and no unexpected failure on R. The `7aaa325` dispatch printed the summary into the job log, and it was read from there:
- compared **725**; rows **15,131**; `diffs: []`; `unexpectedR: []`;
- N exit 0; R exit 1, from the 3 expected O-T7 trace failures only, listed under `notComparable`;
- 734 tests on each side.

The local run in Stage B had 15,130 rows. The one-row difference was not investigated further. The summary lists six concurrency tests as `nondeterministic`, and those are excluded from the comparison. The comparison itself found no difference.

Both dispatches ran against the branch `claude/trusting-newton-z6kose`. No schedule exists.

## 4. Limitations

- Trial on one branch, three `o1-migration` runs and two differential runs. Long-run flakiness is not established.
- The `o1-migration` job is not required. Whether to make it required is a later owner decision.
- The local differential evidence (Stage B, local run: 725 compared, 15,130 rows, no differences) remains the inspected evidence. The CI artefact is a second, uninspected copy, except where the job log prints it.
- No performance test runs in CI, by design (FR-Q5).

## 5. Confirmations

- No live Stripe, hosted Supabase, hosted migration, deployment, customer e-mail, live AI or paid service was used.
- No O-1 code (3850, 3860, webhook) was changed. No credit, pricing or policy change was made.
- The D-R3-4 thresholds are unchanged.
- No local Supabase key appears in any workflow, log extract or document. CI uses the local demo keys written by `local-env.sh` at run time.
- Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off**.
