# N10-1 — performance protocol for the administrator wrappers (OQ-5, Option C)

**Revision 2 (2026-12-20).** Prepared under the owner's "N10-1 performance protocol revision 2" authorisation,
which covers findings R2-01 to R2-12 of the fresh-context review of revision 1 (§12). The thresholds, the decision
rule and the method approved for revision 1 (owner's revision 1 authorisation: PT-1 to PT-4 in principle, §6;
the decision rule, §8.2; §4–§5) are unchanged, except that the concurrent bootstrap now resamples whole
concurrent steps (§8). Neither authorisation approves this file's hash or a measurement.

**Status: NOT APPROVED. No measurement has been run.** The instrument (`tests/perf/n10-wrapper.test.ts`)
refuses to measure until `N10_PERF_APPROVED` equals the SHA-256 of this file, every frozen file in §9 matches
its listed hash, and no PT row reads `TBD`. Any change to this file or to a frozen file after approval changes a
hash and stops the instrument. The FR-Q2 standing rule applies: any change to an approved protocol, instrument,
pre-check or analysis stops the run until the owner approves it in writing. This status line is part of the
hashed file and therefore cannot change on approval: the owner's approval of a hash, and the record of each run,
are kept only outside this file (owner's written decision and the decision register).

Revisions 0 (the draft of 2026-12-19) and 1 are superseded. Findings P-1 to P-11 on revision 0 are in §10; the
first review's findings on revision 1 (M1 to M3, L1 to L9, I1 to I5-b) are in §11; the second review's findings
(R2-01 to R2-13) and how revision 2 addresses them are in §12.

## 1. Purpose and scope

The instrument measures, on one migrated (3880) database and in one run, the database cost that N10-1 adds to a
privileged call:

- `impl`: the unchanged business body, `app.<fn>_impl`, called directly. Migration 3880 moved it from `public`
  without changing it (its post-condition compares the body's md5 with the value recorded before the move).
- `wrapper`: the new `public` wrapper, which runs the N10 helper, its two `FOR SHARE` locks, the live-session
  and freshness reads and the `admin.privileged_call` audit insert, and then the same body.

The difference between them is the N10 overhead. Comparing the two **within one run** on the same data, pool and
host state is the primary design (OQ-5, Option C).

**It does not run a 3860 database.** It therefore does not measure any whole-database effect of migration 3880
on other operations, nor the old `service_role` call path. 3880 changes no credit table or credit function apart
from moving these five bodies, and its new triggers fire only on writes to `platform_admins`. This is a reasoned
argument, not a measurement.

**The historical D-R3-4 instruments, results and acceptance records are not edited, rerun or replaced.**
- The instruments are `tests/migration/perf-rev3.test.ts`, `perf-vdr34-2.test.ts`, `perf-terms-*.test.ts`,
  `perf-invoice-e2e.test.ts`, with the analyses `scripts/vdr34-2/analyse.mjs` and `scripts/o1-step9/analyse.py`.
- `perf-rev3.test.ts` and `perf-vdr34-2.test.ts` **time** `public.admin_adjust_credits(org, admin, …)`; the
  `perf-terms-*` and `perf-invoice-e2e` instruments call it only as untimed fixture setup; the two analyses do not
  call it. Every call uses the old signature with the administrator argument, as `service_role` through
  `tests/migration/harness.ts` `svc()`. They run on twin databases cloned from `m7_base` (migration 3000) plus
  explicit migration files up to 3860.
- They are unaffected by N10-1 because those twins never include 3880, **not** because they call the `_impl`
  functions. They could not run against a 3880 database, where that signature no longer exists.

## 2. Operations measured

| Function | Business path measured | What the result covers |
|---|---|---|
| `admin_adjust_credits` | A real adjustment of +1 credit to the session's own organisation, with a new idempotency key each call. The wrapper applies the 15-minute TOTP freshness check | The complete N10 cost on the credit-adjustment path, including freshness |
| `cancel_job` | A **non-existent job id**: the body locks nothing it finds and returns `false`. This is a **no-op business-body measurement**, kept to isolate the wrapper overhead | The N10 overhead without the freshness check, on a near-empty body |

The `cancel_job` result shows the cost of the helper and audit insert that `requeue_job`,
`resolve_subscription_change` and `resolve_stalled_plan_change` share. It does **not** show the complete
performance of those three operations, whose business bodies are not measured.

## 3. Environment and noise control

- **Where:** the disposable local Supabase stack only (project `pif-n10-impl` on its isolated Docker daemon,
  database at migration 3880). Never a hosted project, never CI. The existing local Supabase stack (ports 54321,
  54322, 54324) is never used and stays stopped.
- **Data:** synthetic users and organisations created by the instrument only.
- **Explicit environment (enforced before any database or Auth work; R2-03, R2-10):** the four variables
  `TEST_DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` must
  be set in the operator's own environment. They are checked before any module that reads `.env.local` is
  imported, and `.env.local` never overrides a variable that is already set, so they cannot come from it. The
  instrument refuses unless:
  - the database URL is `postgres(ql)://…@127.0.0.1:55322/…` (or `localhost`) and the API URL is
    `http://127.0.0.1:55321` (or `localhost`), on the same host, with no path; neither URL may carry a query string
    or fragment (the PostgreSQL client lets `?host=`, `?port=` and `?options=` override the address or session
    settings) or any whitespace; no `PG*` variable (such as `PGOPTIONS`, `PGHOST`, `PGPORT`) may be set, because the
    client reads them when the URL does not; this environment check is repeated after the support modules (which
    read `.env.local`) are loaded and before any connection is opened; ports 54321, 54322 and 54324 are refused outright (`scripts/n10-perf/guard.mjs` `DISPOSABLE`, `FORBIDDEN_PORTS`);
  - the anon key is a JWT whose role is `anon`, and the service key a JWT whose role is `service_role`.
- **Database state (enforced, read-only, before the evidence directory exists; M2, R2-05):** the latest applied
  migration is `20261219003880`; `plan_changes`, `credit_rollover` and `signup_credits` are off (a missing switch
  counts as on); and the measured functions are exactly the six pinned signatures with the pinned md5 of
  `pg_get_functiondef` (`guard.mjs` `PINNED_FUNCTIONS`): `public.admin_adjust_credits`, `public.cancel_job`, their two
  `app.*_impl` bodies, `app.require_platform_admin_session` and `app.record_privileged_call`. A missing function, an
  overload, an extra signature or a different definition is refused. The 3880 migration file is frozen (§9). The
  same state is read again immediately before `COMPLETED.json` is written; if it has changed in any way, the run
  is invalid (R2-04).
- **Earlier-run artefacts (enforced, read-only; R2-08):** the instrument refuses if this database holds any
  ledger row with an `n10perf_` idempotency key, any Auth user whose e-mail starts `n10-perf-`, or any
  `platform_admin_changes` row whose reason starts `N10 performance instrument`. Only this instrument writes these
  markers. This detects an earlier run **on this database only**; a database reset or another database removes
  the trace, so it is not proof that no earlier run happened.
- **One stack, keys (enforced, read-only; R2-03, revised):** all pre-check queries run in one read-only
  transaction that is rolled back, and every Auth request is a GET.
  - The Auth health endpoint answers 200 (a liveness check only; it does not validate any key).
  - The database selects exactly three **Auth-readable** users (`guard.mjs` `STACK_SELECT_SQL`), deterministically
    and independently: the oldest, then the newest of the others, then the lowest `md5(id)` of the others.
    Auth-readable here means that the columns known to make the Auth server answer 500 on this database (`aud`,
    `role` and the eight token and change columns) are set, the e-mail is set, the user is not deleted, and the
    e-mail does not start `n10-perf-` (the instrument's own users are never used). Any other unreadable data on a
    selected user makes Auth answer non-200, and the check refuses; it never skips to another user.
  - Each selected user is looked up in Auth by id with the service key: it must answer 200 with a well-formed body
    whose id and e-mail equal the database's exactly. The same lookup with the anon key must answer 403 with
    `error_code` `not_admin`, which Auth gives only to a correctly signed non-admin token of this stack; a forged
    key or the anon key of another stack gets `bad_jwt` and refuses.
  - The selected users are then re-read in the database by id: each must be present once, with the same e-mail.
  - A random id is confirmed absent from the database and must answer 404 from Auth.
  - Any other result refuses: fewer or more than three users, a pick out of order or repeated, any non-200
    service lookup, a malformed body, any id or e-mail difference, a missing or changed record, an anon answer
    other than 403 `not_admin`, or an absent id that Auth finds. No user is skipped and no further user is tried.

  Two independently created stacks cannot share three random user ids with the same e-mails, so agreement shows
  that the database and the API are one stack. A second stack restored from a copy of this database, cross-wired to
  it, could not be told apart by this check; the pinned ports on one host make that a deliberate setup, and its
  first fixture write would fail and invalidate the run (§7). **Legacy NULL-token users.** The disposable database holds Auth users that
  older test helpers inserted directly with NULL token columns (576 of 606 when checked on 2026-12-20). The Auth
  server answers 500 for any request that reads such a row, including its full user list, so the revision 2
  list-based check could never pass on this database. These rows are not repaired and are never selected or
  listed; the check reads only individual users by id. If fewer than three Auth-readable users exist, the
  instrument refuses.
- **Exclusive test project (enforced; R2-04):** when `N10_PERF` is set, `vitest.config.mts` defines the `n10perf`
  project only, so no unit or database test can run beside the instrument, whatever command starts vitest.
- **Before launch (operator):** only the disposable stack's containers running; no other workload; the host left
  idle for at least 60 s. The operator records `docker ps` names for the isolated daemon in the run log.
- **During the run:** no other workload; monitoring limited to reading the evidence directory.
- **Recorded by the instrument** (`environment.json`): the protocol and approval hashes; the frozen-file hashes;
  sizes; `git rev-parse HEAD`, and the line count of `git status --porcelain`; OS, kernel, CPU model and count,
  memory; Node version; PostgreSQL version and selected settings; the database state at the start and at the
  end; the database and API ports and that the environment, one-stack and artefact checks passed; per round, the
  CPU idle share during the TOTP wait, the load average, the client-side verification time, the server-side
  verification time (`auth.mfa_amr_claims.updated_at` for the session, which the wrapper's freshness check reads),
  the server clock just before the round's first timed call and just after its last call, and the last
  adjustment time. Host and noise values are recorded, not gated; the database state, the stack record and the
  server-side round times are checked (§8.1).
- **Per sample** (`raw.json`): a sequence number `seq` (0, 1, 2, … in the order the samples were taken and
  written) and the start offset `t_start_ms` from the start of the measured run, beside function, series, mode,
  round, index, session and duration (R2-12).

Run command, from the repository root, with the four variables above exported explicitly for the disposable stack:

```bash
N10_PERF=1 N10_PERF_APPROVED=<approved SHA-256 of this file> npx vitest run --project n10perf
```

## 4. Method

**Fixture (untimed).**
- One platform administrator is created, signed in, enrolled with a TOTP factor, granted and pinned through
  the owner functions (`app.grant_platform_admin`, `app.pin_platform_admin_factor`).
- Eight further users are created; each brings its own organisation. Session *k* (0–7) uses organisation *k*,
  and the single-session series use organisation 0.
- Eight dedicated database connections are opened, one per session. Session 0 also serves the single-session
  series.

**Series (each sample is one transaction, timed with `performance.now()` from before the first statement to
after `commit`).**

| Series | Statements |
|---|---|
| `impl` | `begin` → `select app.<fn>_impl(…, <administrator id>, …)` → `commit`, as the database owner |
| `wrapper` | `begin; set local role authenticated; select set_config('request.jwt.claims', <claims of the current access token>, true)` (one round trip) → `select public.<fn>(…)` → `commit` |
| `rest` | The wrapper through PostgREST (`POST /rest/v1/rpc/<fn>`) with the real access token. **Informational** |

- `impl` and `wrapper` make the same number of client round trips (three each).
- The `wrapper` series' extra `set local role` and `set_config` work is counted against the wrapper. PostgREST
  performs the same work for every request, so this matches production and errs on the side of overstating the
  overhead.
- `SET LOCAL ROLE authenticated` is equivalent to the `set_config('role', 'authenticated', true)` that PostgREST
  issues. Both switch `current_user` for the transaction; this was checked on the disposable database.

**Rounds and order.**
- 4 rounds. Before each round, outside the timed calls, the administrator verifies the pinned TOTP factor again
  in the same Auth session (waiting for the next 30 s TOTP window). A fresh access token and claims are then
  taken. This keeps every `admin_adjust_credits` call inside the 15-minute freshness window. The analysis checks,
  on the database server clock, that each round's verification precedes its first timed call, is later than the
  previous round's end, and is less than 15 minutes before the round's end (R2-06).
- Function order: rounds 1 and 3 measure `admin_adjust_credits` first; rounds 2 and 4 measure `cancel_job`
  first.
- Within a function block:
  1. single session: 10 warm-up iterations of each series, then 400 samples of each series;
  2. concurrent: 10 warm-up steps, then 50 measured steps.
- Series order alternates by iteration and round. With *i* and *r* counted from 0 (round 1 is *r* = 0),
  iteration *i* of round *r* runs `impl` then `wrapper` when (*i* + *r*) is even, and `wrapper` then `impl` when it
  is odd. Round 1 therefore starts with `impl`. Each round is therefore ABBA within itself, and
  successive rounds start with opposite series.
- A concurrent step runs one series in all eight sessions at once (one transaction per session, each on its own
  organisation and connection). Each of the eight transactions is one sample, so a round gives 8 × 50 = 400
  concurrent samples per series.
- The eight concurrent transactions act as the same administrator session, with shared `FOR SHARE` locks on that
  administrator's factor and registry rows. This is a deliberate stress on the shared rows; real use is one
  person.
- After the decisive series, an informational REST block runs per function: 10 warm-up calls, then 400 calls,
  single session.

**Warm-up** samples are discarded. **No measured sample is removed** for any reason; there is no outlier
filtering. Every measured sample is written to `raw.json`.

## 5. Sizes (fixed)

| Item | Value |
|---|---|
| Rounds | 4 |
| Warm-up per series per round | 10 iterations (single), 10 steps (concurrent), 10 calls (REST) |
| Single-session samples per series per round | 400 |
| Concurrent sessions | 8, each with its own organisation and connection |
| Concurrent steps per series per round | 50 (8 × 50 = 400 samples) |
| REST samples per function per round | 400 (informational) |

Pooled over the four rounds, each decisive series therefore has 1,600 samples. The sizes are constants in the
instrument and are checked by the analysis (§8.1).

## 6. Thresholds (approved values, revision 1 authorisation A)

*Added p95* = p95(`wrapper`) − p95(`impl`) for the same function and mode, pooled over the four rounds. Both
p95 values are nearest-rank (§8) and **unrounded** when subtracted. There is no relative (percentage) gate for
PT-1 to PT-4; relative values are reported for information only.

| ID | Measure | Threshold |
|---|---|---|
| PT-1 | `admin_adjust_credits`, single session, added p95 | ≤ 5.00 ms (classified by §8.2) |
| PT-2 | `admin_adjust_credits`, concurrent (8 sessions), added p95 | ≤ 5.00 ms (classified by §8.2) |
| PT-3 | `cancel_job` (no-op body), single session, added p95 | ≤ 5.00 ms (classified by §8.2) |
| PT-4 | `cancel_job` (no-op body), concurrent (8 sessions), added p95 | ≤ 5.00 ms (classified by §8.2) |
| PT-5 | `admin_adjust_credits` `impl` statistics beside the historical V-DR34-2 `admin_adjustment` values | Informational only; no pass/fail |

**PT-5** reports the pooled `impl` p50, p95, p99 and mean, single and concurrent, next to the V-DR34-2
measured-side values: single 1.55 / 2.04 / 2.65 / 1.60 ms, and concurrent 3.88 / 6.98 / 8.36 / 4.14 ms
(`docs/reviews/milestone-7-stage-4b-vdr34-2-report.md` §5).
- The comparison is **not like-for-like** and carries no verdict. The databases differ (3880 against twins up to
  3860), as do the data (one organisation per session against a fresh organisation with purchased credits per
  cycle), the caller (owner against `service_role`), the timed path (the historical `svc()` timing includes
  taking a pooled connection and five round trips — `begin`, two `set_config` calls, the call and `commit` —
  against three round trips on a dedicated connection here), the concurrent workload (historical cycles interleave
  other operation types), and the run and host state. The §8.7 validity conditions of the D-R3-4 specification are
  not met for a cross-run comparison.
- That the body is unchanged is shown by the migration's md5 check, not by PT-5.

The REST series carries no threshold. Local PostgREST timing does not represent the hosted path. Throughput is
not a requirement: these operations are manual and rare. Concurrency correctness is covered by the functional
test SEC-L3, outside this protocol.

## 7. Validity and invalid runs

A run is **invalid** if any timed or warm-up call fails, raises, returns an unexpected result, or the
instrument throws. The unexpected results are:
- `admin_adjust_credits` (direct or REST) returning anything but a new adjustment (`duplicate` = `false`);
- `cancel_job` (direct or REST) returning anything but `false`;
- a REST status other than 200.

On an invalid run the instrument writes `INVALID.json`, holding the time, the number of samples taken and the
error message with any token masked, together with the samples taken so far. It then stops.

An **interrupted** run (a signal, a kill or a test timeout) writes no `INVALID.json`. It leaves `STARTED.json`
without `COMPLETED.json` and is therefore NOT COMPLETED (§8.1). `raw.json` is rewritten after every round, so the
samples of the completed rounds are kept; the samples of the interrupted round are lost.

A refusal before the evidence directory exists (§3 pre-checks) is not a run and leaves no evidence.

A change of the database state between the start and the end (§3) makes the run invalid: `COMPLETED.json` is not
written.

The evidence directory is fixed: `docs/reviews/evidence/n10-1-perf/`. The instrument refuses to start if it
exists, and also if the database holds an earlier run's artefacts (§3). These controls stop an **accidental**
repeat. They do **not** prove that no earlier run happened: an operator can delete the untracked directory, and
a reset or different database carries no artefacts. A repeat therefore needs the owner's written approval, and
the earlier evidence must be kept and reported; the owner's record of the approved hash and of each run is the
control of last resort (R2-08).

**Integrity of the evidence (R2-11).** `COMPLETED.json` records the SHA-256 of `raw.json` and `environment.json`
and the sample count, and the analysis checks them. Stored together in one directory, these hashes show only that
the files are **consistent with each other**; anyone who edits the files can recompute them. They are not
independent proof of authenticity. At the end of a completed run the instrument also prints the three hashes
(`raw.json`, `environment.json`, `COMPLETED.json`) to the run log; the operator copies them into the owner's run
report straight away, which records them outside the directory.

An invalid, NOT COMPLETED or NOT CONFORMING run is reported as such. It is never a pass, a fail or an
inconclusive result, and it is not repeated without the owner's written approval.

## 8. Analysis (`scripts/n10-perf/analyse.mjs`)

```bash
node scripts/n10-perf/analyse.mjs docs/reviews/evidence/n10-1-perf --protocol docs/reviews/n10-1-performance-protocol.md
```

The analysis reads only the frozen raw JSON (`raw.json`, `environment.json`, `COMPLETED.json`, `INVALID.json`)
and this protocol. It writes `analysis.json`. Re-running it on the same files gives the same output, because
it uses fixed seeds and no clock.

- **Percentiles:** nearest rank, the value at index ⌈*p*/100 × *n*⌉ − 1 of the sorted samples. This is the D-R3-4
  method of record (`perf-rev3.test.ts` `pct`, `scripts/vdr34-2/analyse.mjs`).
- **Reported per function, series and mode, per round and pooled:** *n*, p50, p95, p99 and mean, for the four
  decisive series (`impl` and `wrapper` per threshold), the PT-5 `impl` series and the REST series.
- **Bootstrap:** fixed-seed bootstrap 95 % interval of the pooled added p95.
  - The PRNG is mulberry32, as in V-DR34-2. Seeds are 20261220 for PT-1, 20261221 for PT-2, 20261222 for PT-3 and
    20261223 for PT-4. 10,000 resamples.
  - In each resample, the `impl` and `wrapper` series are resampled independently with replacement, the pooled
    nearest-rank p95 of each is taken, and their difference recorded. The interval is the nearest-rank 2.5th and
    97.5th percentiles of the 10,000 differences.
  - **Single session (PT-1, PT-3):** the resampling unit is one sample (unchanged from revision 1). `impl` and
    `wrapper` alternate at every iteration, so a disturbance shared in time affects both series; resampling them
    independently errs towards a wider interval.
  - **Concurrent (PT-2, PT-4; R2-01):** the resampling unit is one **concurrent step**: the eight session samples
    taken together in one step. Within each round, 50 steps are drawn with replacement from that round's 50 steps,
    and each drawn step contributes all eight of its samples, unchanged and together; the four rounds are
    resampled separately and then pooled (1,600 samples per resample). The eight samples of a step ran at the same
    time, competed for the same server and, in the wrapper, took shared locks on the same administrator rows, so
    they are not independent. Treating them as eight independent observations overstates the information in the
    data and can make the interval too narrow, and so produce a false PASS; resampling whole steps keeps that
    correlation in every resample. In the second review's synthetic checks with a shared per-step effect, the
    sample-level interval covered the true difference in only 59–70 % of cases, the step-level interval in about
    95 %. These are synthetic checks of the method, not measurements.
- **What the interval represents (R2-02).** It describes the sampling uncertainty of the pooled added p95 **for
  the transactions of this run**: these four rounds, on this host, database and stack state, treating single
  samples (single session) and concurrent steps (concurrent) as exchangeable within each round. It does **not**
  describe variation between runs, days, hosts or a hosted deployment, and it does **not** include variation of
  the overhead from round to round beyond the four rounds measured: the four rounds are treated as fixed. A PASS
  therefore says that, in this run, the added p95 is credibly at most 5.00 ms; it is not a guarantee for other
  conditions.
- **Per-round visibility (R2-02):** for each threshold the analysis reports the four per-round results and a
  **non-decisive warning** for every round whose added p95 exceeds 5.00 ms, whatever the classification. It also
  reports, for information only, a round-level t interval: mean of the four per-round added p95 values ± t₀.₉₇₅,₃ ×
  s / √4 (t₀.₉₇₅,₃ = 3.182). It assumes the four per-round values are independent and roughly normal; with three
  degrees of freedom it is wide and only indicative. Neither the warning nor the t interval is a pass/fail
  criterion or changes the classification.

### 8.1 Completion and conformance

**NOT COMPLETED** if `COMPLETED.json` is missing or `INVALID.json` exists.

**NOT CONFORMING** if an input is malformed: an evidence file that is not valid JSON; `raw.json` not an array;
`environment.json` or `COMPLETED.json` not an object; a raw record that is null, not an object, or lacks one of
`seq`, `t_start_ms`, `fn`, `series`, `mode`, `round`, `i`, `session`, `ms` with the right type; or no `rounds`
array. Such input produces a NOT CONFORMING result, never an unhandled error (R2-07).

Otherwise **NOT CONFORMING** if any of these fails:
- the protocol hash equals the run's recorded hash and its approval hash;
- every §9 frozen file hash equals the hash the run recorded, and the analysis script's own hash equals its §9
  hash;
- `raw.json` and `environment.json` have the SHA-256 recorded in `COMPLETED.json`, and the sample count equals the
  count recorded there;
- the recorded database state at the start passes §3 (migration `20261219003880`, the three switches off, exactly
  the six pinned function signatures and definitions), and the state recorded at the end passes too and is
  identical;
- the recorded database port is 55322, the API port 55321, and the environment, one-stack and artefact checks
  are recorded as passed;
- each PT-1 to PT-4 row reads `≤ 5.00 ms`;
- every size equals §5;
- each series, function and round has exactly 400 single samples, 400 concurrent samples (50 per session) and
  400 REST samples;
- every row is a known function, series, mode, round (0–3), index and session; no sample appears twice; and the
  total is exactly 16,000 samples;
- the sequence numbers are exactly 0, 1, …, 15,999 in file order (so unique and ordered); rounds appear in order;
  and in every single-session iteration and concurrent step the two series ran in the order of §4;
- every sample is a positive finite duration;
- there are exactly four round records, numbered 1 to 4; for each, the server-side verification time, the
  measurement start and the round end are recorded; verification ≤ measurement start ≤ round end; the round end
  is less than 15 minutes after the verification; and from round 2 on, the verification is later than the
  previous round's end.

### 8.2 Decision rule for PT-1 to PT-4 (revision 1 authorisation B)

Using the **unrounded** bootstrap bounds:

| Classification | Condition |
|---|---|
| **PASS** | upper 95 % bound ≤ 5.00 ms |
| **FAIL** | lower 95 % bound > 5.00 ms |
| **INCONCLUSIVE** | the interval crosses 5.00 ms (neither of the above) |

An INCONCLUSIVE result is never described as a pass.

For each threshold the analysis reports:
- the pooled point estimate (added p95), both bounds, the bootstrap method and unit, and the classification;
- the four per-round results (per-round `impl` and `wrapper` *n*, p50, p95, p99 and mean, and added p95;
  reported, not decisive);
- the non-decisive per-round warnings and the informational round-level t interval (§8);
- the relative change, for information only.

The analysis does **not** combine the four classifications into an acceptance decision. That decision is the
owner's. Its `verdict` field (`NOT COMPLETED`, `NOT CONFORMING` or `ANALYSED`) states only whether the run could
be analysed; `ANALYSED` is not an overall result.

## 9. Frozen files

The instrument refuses if any of these files differs from the listed SHA-256. The analysis checks that the run
recorded the same hashes.

| File | SHA-256 |
|---|---|
| `tests/perf/n10-wrapper.test.ts` | `383282a092db890e78889f215b970bac42acec3e70ea3a8b9b8448f9b276e164` |
| `scripts/n10-perf/guard.mjs` | `dcafd4bf7edcb470ad7f4a00f0595f065acb4eca5ea0dbf14e9c5cf19622c18b` |
| `scripts/n10-perf/analyse.mjs` | `e8626af61788787523546caa0e803862be1d1dfe33fcc23720724b96f0b26047` |
| `tests/integration/db/n10-support.ts` | `9f66be249a31ee97c08402cdcd9c3a719183f566a6808988e0767afd1dd8ddf1` |
| `tests/integration/db/helpers.ts` | `5d73436f637206628378b596d6d5ecc6260e140ab9d43cf5908ac3e63069128c` |
| `tests/support/totp.ts` | `46581c2e7f646a4552e7e6fd0a6a9297ee4fb27a8182470d6caf315c9db0788f` |
| `supabase/migrations/20261219003880_platform_admin_identity.sql` | `4a91d3ec634413553101e9141a66eaf7a2e57685f9bf96dccc7e2a37076138bf` |
| `vitest.config.mts` | `45cfea0fd0ff2f523428bb5dcc1877353eb5e381cee705e04090e7620fbb256b` |

## 10. Changes from revision 0 (review findings P-1 to P-11)

| Finding | Revision 1 |
|---|---|
| P-1 historical instruments wrongly described | §1 corrected: they call the old `public` signature as `service_role` on twins up to 3860; preserved unchanged |
| P-2 no analysis method | `scripts/n10-perf/analyse.mjs` and §8: statistics, bootstrap, conformance, decision rule |
| P-3 percentile rule differed from D-R3-4 | Nearest rank ⌈*p*·*n*⌉ − 1 in the analysis (the instrument no longer computes percentiles) |
| P-4 one round, no sizes | 4 rounds; sizes fixed (§5) and checked (§8.1) |
| P-5 "ABBA" inaccurate | True ABBA alternation of `impl` and `wrapper` (§4); REST moved to a separate informational block |
| P-6 one organisation for all sessions | One organisation and one connection per session (§4) |
| P-7 TOTP freshness could invalidate a run | TOTP re-verified before each round outside the timed calls; freshness checked in §8.1 |
| P-8 wrapper path described as "exactly as PostgREST" | `SET LOCAL ROLE authenticated` plus claims, one round trip (§4). Revision 0's `set_config('role', …)` also switched `current_user`, so its execution matched; the finding is limited to the description |
| P-9 `cancel_job` no-op | Kept and labelled a no-op business-body measurement (§2); no claim about the other three operations |
| P-10 PT-5 cross-run comparison | PT-5 informational only, with the reasons (§6) |
| P-11 no outlier rule or noise control | No sample removed (§4); environment, idle CPU and load recorded (§3); fixed evidence directory, no silent repeat (§7) |

## 11. Fresh-context review of revision 1 and corrections before approval

A fresh-context, read-only consistency review checked revision 1 against P-1 to P-11 and the approved thresholds.
It found no blocking defect; it confirmed the thresholds, the decision rule, the guard order and the frozen hashes.
Its findings were corrected as follows, before any approval. A second fresh-context review checked these
corrections (§12). Finding identifiers are unique: the first review's two "I5" items are I5-a and I5-b (R2-09).

| Finding | Correction |
|---|---|
| M1 per-round and REST statistics promised but not produced | Per round: full statistics of `impl` and `wrapper` per threshold, of the PT-5 `impl` series and of the REST series (§8) |
| M2 measured database state neither pinned nor recorded | Enforced pre-check (migration 3880, three switches off, six functions) before the evidence directory; state recorded and checked; migration file frozen (§3, §8.1, §9) |
| M3 extra or duplicate rows not caught | Every row must be a known cell, no duplicates, exactly 16,000 samples (§8.1) |
| L1 historical files over-generalised | §1 distinguishes timed, fixture-only and analysis files |
| L2 PT-5 reasons incomplete | Timed-path and workload differences added (§6) |
| L3 round index ambiguous | Rounds counted from 0 in the order rule (§4) |
| L4 interrupted runs not described | §7; `raw.json` rewritten after every round |
| L5 freshness check weak | Server-side verification time recorded; interval must be 0 to < 15 min (§3, §8.1) |
| L6 no integrity anchor | Hashes of `raw.json` and `environment.json` and the sample count in `COMPLETED.json`, checked; the analysis checks its own hash (§8.1) |
| L7 URLs not re-checked after `.env.local` | Revision 1 re-check found ineffective (R2-10); replaced in revision 2 by the explicit-environment and one-stack checks (§3) |
| L8 loose result validation | Adjustments must be new (`duplicate` = `false`); REST `cancel_job` must return `false` (§7) |
| L9 `n10perf` ran any file in `tests/perf/` | The project includes only `tests/perf/n10-wrapper.test.ts` |
| I1 bootstrap ignores round structure | Disclosed (§8) |
| I3 `verdict` could be read as an overall result | Its meaning stated (§8.2); not renamed |
| I5-a stale `vitest.config.mts` comment | Updated |
| I2 Git HEAD does not identify the frozen files; I4 non-finite bound labelled INCONCLUSIVE; I5-b `Promise.all` | Not changed: the hashes identify the files; conformance makes a non-finite bound unreachable; any failure invalidates the run |

## 12. Second fresh-context review (R2) and revision 2

A second fresh-context, read-only review of revision 1 returned NOT READY: one High, three Medium, five Low and
four informational findings. Revision 2 addresses them as follows. The 5.00 ms thresholds, PT-5 and the
PASS / FAIL / INCONCLUSIVE rule are unchanged.

| Finding | Revision 2 |
|---|---|
| R2-01 (High) concurrent interval too narrow: the eight samples of a step treated as independent | Step-clustered bootstrap for PT-2 and PT-4: whole steps resampled within each round; single-session method unchanged (§8) |
| R2-02 (Medium) misleading wording on what the interval covers | §8 states what the interval represents and does not; non-decisive warning for every round above 5.00 ms; informational round-level t interval with its assumptions |
| R2-03 (Medium) environment could point at the wrong stack or take keys from `.env.local` | Four variables required explicitly, checked before `.env.local` can be read; pinned ports 55321/55322, 54321/54322/54324 refused; JWT roles checked; read-only one-stack and key checks before the evidence directory (§3) |
| R2-04 (Medium) other tests could run beside the instrument | `n10perf` is the only vitest project when `N10_PERF` is set; database state re-read before `COMPLETED.json`, any change invalidates the run (§3, §7) |
| R2-05 (Low) function definitions not pinned | Six signatures and md5 values pinned; any difference, overload or extra signature refused; checked at start, end and in the analysis (§3, §8.1) |
| R2-06 (Low) TOTP refresh per round not shown; round records not bounded | Exactly four numbered round records; server-clock verification, measurement start and round end; ordering and refresh after the previous round checked (§4, §8.1) |
| R2-07 (Low) malformed input made the analysis throw | Structure validated first; malformed or unparseable input gives NOT CONFORMING; the analysis never throws (§8.1) |
| R2-08 (Low) "no run can be repeated silently" overstated | Read-only database check for earlier-run artefacts before the evidence directory; wording corrected: the controls stop accidental repeats, not prove absence (§3, §7) |
| R2-09 (Low) identifier I5 used twice | Renamed I5-a and I5-b (§11) |
| R2-10 (Info) ineffective `.env.local` re-check | Removed; replaced by the R2-03 checks |
| R2-11 (Info) `COMPLETED.json` hashes only show consistency | Stated (§7); hashes printed to the run log for the owner's report |
| R2-12 (Info) no sequence number | `seq` and `t_start_ms` per sample; uniqueness, order, round order and series order checked (§3, §8.1) |
| R2-13 (environment) disposable stack not running | Not changed by this revision. The stack stopped when the host restarted; restarting it needs the owner's decision. The read-only checks that need the database (§3) have not been exercised against it in revision 2 |

A third fresh-context, read-only review of revision 2 returned READY WITH CONDITIONS. Its Medium finding (the
database URL's query string could override the pinned port) is corrected: any query string or fragment on either
URL is refused (§3). A focused re-check of that correction found it resolved and noted two Low residual
gaps, also corrected: whitespace in either URL and any `PG*` variable are refused, and the environment check is
repeated after the support modules load (§3). Its Low and informational findings (pre-checks not yet exercised; helpers not pinned;
single-session serial correlation; function order not checked; the status line inside the hashed file) are
disclosed below and in the status paragraph.

The read-only dry run of the pre-checks on the restarted disposable stack then showed that the revision 2 one-stack
check could never pass there: legacy NULL-token users make the Auth server answer 500 to its user list and to its
newest-user lookup. Under the owner's same-stack guard correction authorisation, the check was replaced by the
selection of three Auth-readable users looked up by id (§3); no database record was changed.

**Not covered by any check here.** Only the six measured functions are pinned. Helpers that only the wrapper
path calls (`app.sha256_hex`, `auth.jwt()`, `auth.uid()`, and the triggers on `audit_logs` and
`platform_admins`) are covered only by the frozen 3880 migration file and the latest-migration check; a manual
out-of-band `ALTER` or `CREATE OR REPLACE` of one of them would not be detected. Single-session samples are
resampled one by one, so any serial correlation between consecutive transactions on one connection (for
example from checkpoints or autovacuum) is not reflected in the single-session interval. The function order per
round and the position of the REST block are recorded but not checked by the analysis. The read-only
database-state, artefact and one-stack pre-checks run inside the instrument only after the approval hash matches.
Their queries and guard functions were exercised separately, read-only, against the restarted disposable stack on
2026-12-20 under the owner's validation authorisation (state, pins, artefacts and the revised one-stack check all
passed); the instrument's own pre-check path has not run. The approval is a hash match that anyone with the file can compute; the owner's
written record of the approved hash and of each run remains the real control. The pinned function md5 values were
read from the disposable database at 3880 before the host restart; if the stack is rebuilt or another
PostgreSQL version formats definitions differently, the pre-check refuses and the pins need the owner's approval of
a new revision.
