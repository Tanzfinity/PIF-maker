# Milestone 6 Stage 4 — post-acceptance follow-ups S4-02, S4-03 and S4-04

**Date:** 19 December 2026
**Status:** implemented; S4-02, S4-03 and S4-04 resolved with the evidence below.

> **This is not a new Stage 4 acceptance.** The owner's decision (ACCEPT WITH CONDITIONS,
> 19 December 2026) stands as recorded in `docs/reviews/milestone-6-stage-4-owner-acceptance-record.md`.
> That record, including its §9 table and its §8 evidence limitations, is not edited. The Stage 4
> report's historical evidence is not edited either. This report adds to them; it replaces nothing.

Baseline: `f54eb20` (Stage 4 acceptance record). Scope: the three follow-ups only. No migration,
SQL, RLS, runner, billing, credit, Stripe, PDF, AI or flag change; nothing hosted was touched; the
full soak was not run and the soak workflow was not triggered.

## 1. S4-02 — "chained draining" in the architecture overview

**Finding.** `docs/architecture/overview.md` said a worker dispatches another invocation whenever
due jobs remain ("chained draining", three places). The runner (`lib/jobs/runner.ts`) does not do
that. It drains within one invocation's budget and sends **at most one** follow-up dispatch, and
only when a retry **this drain scheduled** becomes due before the deadline minus the safety margin
(`followUpWhenDue`). Anything else still due waits for the next immediate dispatch or the
five-minute cron backstop.

**Change.** The worker invocation sketch, trigger 2 and the automatic-retries paragraph now describe
that bounded behaviour. No other claim in the overview changed. Criterion 6's documentation gap
(acceptance record §5) is therefore closed in the docs; the record itself still reads "PARTIAL",
which was true when it was signed.

`docs/architecture/implementation-plan.md` still says "chained draining" in its Milestone 1 plan.
That is a historical plan, not a description of the current system, and is left as written.

## 2. S4-03 — soak workflow without `pipefail`

**Finding.** `.github/workflows/soak.yml` runs the tests as `npx vitest … 2>&1 | tee soak.log`. A
`run:` step with no `shell:` key runs under `bash -e {0}`, which does not set `pipefail`, so the
step's exit status was `tee`'s: a failing soak would have been reported green.

**Change.** `set -o pipefail` as the first command of that step, with a comment. Trigger
(`workflow_dispatch` only, no schedule, D58), inputs, timeout, concurrency, permissions and artifact
upload are unchanged.

**Evidence (local, no workflow run).**

| Check | Result |
|---|---|
| `bash -e -c 'false \| tee f'` (old behaviour) | exit 0: bug reproduced |
| same with `set -o pipefail` | exit 1 |
| `true \| tee f` with and without `pipefail` | exit 0 |
| The step's actual `run:` block, extracted and run under `bash -e` with an `npx` stub that exits 1 | step exit 1, `soak.log` written |
| Same with a stub that exits 0 | step exit 0, `soak.log` written |
| `actionlint` 1.7.7 on `soak.yml` | no findings |
| YAML parsed | only trigger `workflow_dispatch`; no `schedule` |

## 3. S4-04 — B1 reporting of unreported outcomes and worker runs

**Root cause of the reporting gap.**

1. The runner logs every unreported outcome with its case (`complete_failed`, `fail_failed`,
   `fail_stale_lease`; ids and codes only, `jobLog` in `lib/jobs/runner.ts`). The harness captured
   the worker's stderr, but B1 kept only the summed `unreported` count and dropped the log lines, so
   the report could not say which case occurred.
2. B1 counted any run whose result line could not be parsed as `crashed`, without saying why (timeout,
   signal, exit code, missing or malformed result).
3. A harness timeout rejected the promise and aborted the whole soak instead of being recorded.

**Changes (test code only; the job runner and the worker are unchanged).**

- `tests/chaos/harness.ts`:
  - `runWorker` takes `onTimeout: 'resolve'` (the default is still `'reject'`, so every other caller
    behaves as before): the worker is killed and the run returned with `timedOut: true`. It also takes
    `entry` for the harness unit tests.
  - `classifyRun` gives every run exactly one outcome: `ok`, `result_with_abnormal_exit`, `timeout`,
    `signal`, `abnormal_exit`, `no_result` or `invalid_result`. A result is valid only if its last
    stdout line is a JSON object with non-negative integer counters that add up.
  - `addRun` and `newRunTally` aggregate a soak: each run counted once; counters only from a valid
    result; unreported outcomes attributed to the runner log line that explains them, or counted as
    unexplained; up to 20 details each for unreported outcomes and for runs that were not `ok`.
  - `stderrExcerpt` keeps at most the last 600 characters of stderr and redacts JWTs, Stripe-style
    keys and URLs with credentials.
- `tests/soak/b1-soak.test.ts` uses the tally. Its assertion `crashed = 0` becomes
  `withoutResult = 0`, with the abnormal runs as the failure message. That is the same strictness:
  a run without a usable result failed B1 before and still does, and a timeout, which used to abort
  B1, now fails it with a reason. Workload, faults, job mix, duration, drainers, invariants and
  reconciliation are unchanged.

**Classification rules kept.** A failed handler is counted as `failed` in the worker's result. It
never makes the run abnormal. A missing result line alone is not called a crash: the outcome names
what happened (`signal`, `abnormal_exit`, `no_result`, ...).

**Tests.**

- `tests/unit/chaos-harness.test.ts`, 14 tests, with real child processes through
  `tests/fixtures/chaos/fake-worker.mjs`. They cover:
  - every outcome kind, including a timeout in resolve mode and the default reject mode;
  - a 100 KB stderr carrying a key, bounded to 603 characters and redacted;
  - result validation;
  - tally aggregation, unreported attribution by case, unexplained unreported outcomes and the
    detail cap.
- The existing db-project tests that use `runWorker` (chaos harness, recovery, deadline, liveness,
  job kinds): 35/35 passed locally.
- A shortened local B1 run (`B1_MINUTES=1`, `B1_JOBS=50`; not the 30-minute soak) passed. It covered
  139 invocations, all `ok`, 99 jobs processed, 1 failed handler counted as `failed`, 0 unreported and
  0 without a result.

**The historical B1 unreported outcome is not reclassified.** GitHub run 49848933700 recorded one
unreported outcome. Its `soak-log` artifact could not be downloaded (Stage 4 report), and the
console output does not say which runner case occurred. **Its cause cannot be proven.** The likely
case named in the acceptance record (a stale `fail_job` after the generation committed) stays an
inference, not evidence. A future manual soak would report the case.

## 4. Local environment notes

The db-project tests need the malware scanner and Chromium. This container had neither running at
first:

- **Scanner.** Without it, those tests fail with `SCANNER_UNREACHABLE`. ClamAV was started locally as
  in CI.
- **Chromium.** The project's Playwright expects a Chromium build that is not installed here. The
  generation tests fail with `RENDER_FAILED`, the same 7 failures on the unchanged baseline `f54eb20`.
  They passed with `PDF_CHROMIUM_PATH` set to the pre-installed Chromium.

Neither note concerns the change.

## 5. Unchanged and still open

- R5 (pre-existing test failure) untouched.
- S4-05 (flag seeding), S4-06 (scan recovery), S4-08 / N10 open; S4-07 as recorded.
- The acceptance conditions, D55–D58 and the open pre-production requirements (record §10) stand.
- No hosted cron, Supabase, Vercel, Stripe or flag change. Stage 5 and later, X-D0, X-D11, R-D4b,
  migration 3900, Stage 7.4b and production stay unauthorised.
