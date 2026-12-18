# Milestone 7 — Stage 7.4b: independent audit and performance investigation

**Date:** 2026-12-18
**Authorisation:** "PIF Studio — Stage 7.4b Independent Audit and Performance Investigation" (read-only audit; measurement-only investigation; no implementation changes).
**Scope of change made by this task:** this document only.

## Summary

| Item | Result |
|---|---|
| Audit verdict | **PASS WITH OBSERVATIONS.** No Critical or High defect. Two Medium (M-1 evidence gap, M-2 test coverage), three Low |
| Performance investigation | **Complete.** The remaining Option B failure has two measured components, described below |
| Is a further correction technically justified? | **Yes, but only as a design change needing a new specification and owner approval** (§2.8). No safe correction exists within the approved design |
| Stage 7.4b | **Not accepted.** Production not authorised |

**The two components of the Option B failure:**
1. **A real, modest systematic cost.** In the formal comparison, the pooled mean latency of 7.4b is +0.7 to +2.2 ms higher than 7.4a. Between two identical 7.4b databases (A/A) the same figure is −0.1 to +0.2 ms. The added cost is largest for 8-session first sight.
2. **Per-round noise at 8-session p95 of about ±4 ms** (A/A standard deviation 2.9 ms), which is close to the 5 ms limit itself.

A systematic shift of a few milliseconds at p95, plus that noise, is enough to push individual rounds past 5 ms, as happened in rounds 1 and 3.

**Where the systematic cost comes from (measured on the server):**
- C-1 and C-2 together take +0.57 ms (one session) and +0.83 ms (8 sessions) more server time per invoice than the two 7.4a reads they replace.
- First sight additionally writes the initial `subscription_terms` row with three foreign-key checks (7 WAL records).

**Independence.** The implementer of the correction wrote this report. Part 1 was therefore delegated to a separate review agent. It was given the specification and the code, not the implementer's conclusions, and it read the implementation report only after forming its findings. Its findings are reproduced in Part 1, and every one of them was checked against the code before being recorded.

---

# Part 1 — Independent audit

## 1.1 Repository state

| Item | Value |
|---|---|
| Branch | `claude/trusting-newton-z6kose` |
| HEAD at start | `39e04bec75e34e7e638d51d1b78534927ac4f5d3`, identical to `origin`, clean tree |
| Commits since the decisions baseline `02fc5a9` | `7a5a584` (migration 3850, its rollback, U-2 guard), `f9af4cf` (webhook), `38423e7` (tests), `fcba6c8` (Option B harness, one line), `39e04be` (implementation report, one `CLAUDE.md` status line) |
| Specification | `5be6926`, unchanged since approval |
| Unreviewed changes | none: `git diff --stat 02fc5a9..39e04be` touches only the files listed in §1.2 |

## 1.2 Files and code paths inspected

**Migrations and rollbacks:**
- `supabase/migrations/20261218003850_invoice_read_context.sql`
- `supabase/rollback/20261218003850_invoice_read_context.down.sql`
- `supabase/rollback/20261217003800_plan_changes.down.sql` (diff against `02fc5a9`)

**Functions called by C-1 and C-2,** as defined in `20261217003800_plan_changes.sql` and earlier migrations:
- `product_for_stripe_price`
- `live_subscription_conflict`
- `subscription_terms_for_invoice`
- `app.subscription_terms_at`
- `observe_subscription`

**Application:** `lib/payments/webhook.ts`, compared with `git show 02fc5a9:lib/payments/webhook.ts`. Paths traced:
- `customer.subscription.created` and `customer.subscription.updated`;
- `invoice.paid` and `invoice.payment_failed`;
- first sight and renewal;
- acceptance of a pending plan change, and deferral.

**Tests:**
- `tests/integration/db/invoice-read-context.test.ts`
- `tests/integration/db/invoice-read-context-webhook.test.ts`
- `tests/unit/migration-3850-static.test.ts`
- `tests/migration/stage74b-read-context.test.ts`
- the existing `plan-changes*` and billing tests

**Documents:**
- the specification;
- the decision register (U-1, U-2);
- the 7.4b technical specification;
- the implementation report (read last).

## 1.3 Findings by area

| Area | Verdict | Evidence |
|---|---|---|
| A1 C-1 and C-2 implement the specification | **PASS** | The specification's SQL was diffed against migration lines 56–134. The only difference is one comment (line 119). Identical: inputs and outputs; period-line choice (`starts_with`, null and empty skipped, `exit` on the first match); open-request read; terms call; `INVALID_INPUT`/22023 |
| A2 read-only, STABLE | **PASS** | Lines 59 and 93. No write, lock or call of a writing function. Checked by the postcondition at lines 180–184 |
| A3 SECURITY INVOKER, empty `search_path` | **PASS** | Lines 59 and 93. Every reference is schema-qualified. Postcondition checks `prosecdef`, `provolatile` and `proconfig` |
| A4/A5 `service_role` only; no PUBLIC, anon or authenticated execute | **PASS** | Grants at lines 139–144. Postcondition at lines 169–179 (`aclexplode`, `has_function_privilege` by OID). Test at `invoice-read-context.test.ts` lines 557–579 |
| A6 business rules and historical terms preserved | **PASS WITH OBSERVATIONS** | The existing rule functions are called, not restated. The open-request read is keyed by `stripe_subscription_id` without an organisation filter, exactly as the removed `openPlanChange` read (`02fc5a9` `webhook.ts` lines 366–375). That is pre-existing behaviour (U-6), not a new exposure: `subscriptions.stripe_subscription_id` is unique and the request copies it at insert. `conflict` is scoped by `p_org` and returns a boolean only. Period timestamps are byte-identical to the old code's. See L-1 |
| A7 nothing else modified | **PASS** | The migration contains no other DDL. Static test at lines 88–90; T-16 schema-dump comparison |
| A8 pre- and postconditions meaningful, fail closed | **PASS** | Preconditions at lines 26–51. md5 of five existing function definitions captured before the change and compared after (lines 186–195). A missing signature makes the `::regprocedure` cast raise |
| A9 rollback removes only the two functions | **PASS** | Rollback lines 35–36: exact signatures, no `if exists`, no `cascade` |
| A10 rollback refuses unexpected states without partial change | **PASS WITH OBSERVATIONS** | All checks (lines 14–33) run before either drop. Atomicity of the drops with the postcondition relies on the CLI's transaction, or on `BEGIN`/`COMMIT` under psql (header lines 11–12). L-3 |
| B U-2 guard | **PASS WITH OBSERVATIONS** | 3800 rollback lines 23–28: both exact signatures checked; first statement of the first `do` block, before `set_config`, any lock and any DDL or DML; clear message. Beyond the guard, the diff adds only one header-comment line (line 9), which is documentation. The guard takes no lock; a concurrent creation of a 3850 function in that instant is theoretical |
| C Webhook | **PASS WITH OBSERVATIONS** | C-1 replaces exactly `product_for_stripe_price`, `isStoredSubscription`, `live_subscription_conflict` and the first `openPlanChange` read, at the same point (lines 446–466), keeping the early-return order. C-2 is called in `invoiceContext` (lines 643–657) only after `await observeSubscription` returns (paid: lines 684–691; failed: lines 775–781). It reads its own open request, not C-1's. No `Promise.all` or other new parallelism. U-1 applied. `record_payment_failed` and the `renewal_failed` notice are textually unchanged (lines 782–795). Also unchanged: `begin_stripe_event` idempotency, FORBIDDEN, 500/retry semantics, the `in_transition` throw, `terms ?? o.terms`, and the deferral expression and window. Error texts change only in a function-name prefix that nothing depends on. See L-1 |
| D Tests | **PASS WITH OBSERVATIONS** | They exercise, against reference reads: multi-line invoices; historical terms at the exact boundary; missing terms; acceptance ordering; FORBIDDEN 42501; `INVALID_INPUT`; permissions; migration, rollback and re-apply; U-2 refusal (both functions, and one function); 9- and 8-request traces; U-1. No vacuous assertion was found: every loop iterates a non-empty constant array, every caught error is asserted exactly, and `toBeDefined` is always followed by content checks. Gaps: M-2 |

**Balance and lot reconciliation.** Every Option B run ends with `reconcile_balances()` and `reconcile_lots()`. Both returned 0 rows in all 12 formal runs and all 12 A/A runs.

## 1.4 Defects

**No Critical or High defect.** No security, cross-organisation, billing-integrity, idempotency or rollback-safety defect was found.

| Id | Severity | Finding | Minimum correction (separate authorisation) |
|---|---|---|---|
| M-1 | Medium (evidence gap) | Specification §K step 3 and R-11 require `EXPLAIN (ANALYZE, BUFFERS)` of C-1 and C-2 in the implementation report; it has none | **Closed by this report:** the plans were captured read-only (§2.4). No code change |
| M-2 | Medium (test coverage) | (a) The T-1 matrix asks for 3 organisations; the tests use at most 2. (b) T-11 misses now = +24 h + 1 s and period = boundary + 1 s. (c) The deferral tests assert only the error text, which is the same as the `o.inTransition` throw; they do not assert that `rpc/invoice_classification_context` was called. Code reading shows the C-2 path is the one exercised, because the fixtures never make Stripe report the target price. (d) The open-request reference read in T-1/T-1b is the same SQL text as the function body; equivalence to the old PostgREST read rests on code reading. (e) The "writes nothing" test compares row counts only | Test-only additions: trace assertions in the deferral tests, the missing T-11 points, a third organisation, a reference read written as the old PostgREST filter |
| L-1 | Low (behaviour on malformed input) | An invoice with no plan line and no `lines[0].period.start` or `inv.period_start`, or with any line whose `period.start` is null, now raises `INVALID_INPUT`. The result is a 500, so Stripe retries until someone resolves it. The old code fell back to `current_period_start`. A line without `period` throws a `TypeError`. Stripe always populates these fields; the specification's contract accepts this ("no null", "unreachable"), and it fails closed. The fake Stripe invoice has no top-level `period_start`, and no test uses `lines: []` | Document it; no code change needed |
| L-2 | Low (documentation) | The specification's §A.4 updates were not made: `docs/database/schema.md` (function list) and `docs/billing/stripe.md` do not mention the two functions, contrary to the `CLAUDE.md` rule that code and documents agree. Migration comments at lines 9, 68 and 119 refer to the removed `openPlanChange` | Documentation-only change |
| L-3 | Low (operational) | Under plain psql, the 3850 rollback is atomic only if the operator adds `BEGIN`/`COMMIT`. The 3800 rollback has the same pre-existing pattern | Runbook note |

## 1.5 Test evidence and limitations

**Relied on:**
- CI run 50294951850 on `fcba6c8`: success on the first attempt, every step (https://github.com/Tanzfinity/PIF-maker/actions/runs/50294951850).
- The focused local results in the implementation report §8.

**Not re-executed by this audit:**
- the focused suites;
- the migration and rollback harness;
- the mutation check;
- the "same tests against the old `webhook.ts`" check.

They were read, not run, because no doubt arose that needed them. No rollback was executed.

**Not verified:**
- whether the Supabase CLI wraps each file in one transaction (not re-checked here);
- PostgREST's serialisation of `null` inside array arguments (expected JSON `null`).

## 1.6 Conclusions

- **Security and isolation:** PASS. Both functions run with the caller's rights. Only `service_role` may execute them, and the called definer functions keep their own rights. The open-request read is no wider than the read it replaces (pre-existing, U-6).
- **Data integrity and historical terms:** PASS. The functions are read-only; existing rules are reused, not restated; reconciliation found 0 rows in every run.
- **Migration and rollback:** PASS WITH OBSERVATIONS (L-3). The U-2 guard is correct.

**Overall audit verdict: PASS WITH OBSERVATIONS.** No defect blocks Phase 2.

---

# Part 2 — Performance investigation (measurement only)

## 2.1 Environment

| Item | Value |
|---|---|
| Host | 4 vCPU, 15 GiB, one Linux container shared by Node, PostgreSQL and PostgREST |
| PostgreSQL | 17.12 (local Supabase container) |
| PostgREST | `postgrest/postgrest:v16.7`. One container per database, local REST configuration, only the database name changed, bound to 127.0.0.1, no Kong |
| Application | branch head (`39e04be`: same application code as `f9af4cf`) |
| Stripe | `FakeStripe` only |
| Data | synthetic |
| Databases | newly created disposable databases (`m7_e2e_74a`, `m7_e2e_74b`), created by the harness setup phase from the `m7_base` template and dropped by its teardown. No other database was reset or rebuilt |
| Switches | `plan_changes`, `credit_rollover`, `signup_credits` off on every database used (checked by each measurement process) and on the local main database afterwards |

## 2.2 Why the formal Option B comparison was not repeated

The formal 7.4a against 7.4b result of record stays the one in the implementation report §12. It was not re-run, for two reasons:
- this authorisation forbids selective re-runs and methodology changes aimed at a pass;
- running the 7.4a application needs a local checkout of commit `2ec84d5` with the harness copied into it, and §6 of this authorisation excludes local project copies and local-only changes.

Every new measurement below is **diagnostic**, labelled as such, and is not an acceptance measurement.

## 2.3 Diagnostics performed

| Id | What | How |
|---|---|---|
| D0 | Re-analysis of the formal evidence | Analysis only: per-round percentile shifts (p50 to p99), mean shift, bootstrap intervals (2,000 resamples), between-round variation of the same version |
| D1 | A/A noise floor | The corrected 7.4b application against **two identical 7.4b databases**. `m7_e2e_74b` was built by the harness; `m7_e2e_74a` was replaced, before any run, by `create database … template m7_e2e_74b`, so both have migrations up to 3850 and identical state. Exactly the Option B method: same harness unchanged, 400 one-session cycles and 8 × 50 cycles, 10 warm-up, 3 rounds, order X→Y in rounds 1 and 3 and Y→X in round 2, renewal and first sight. 12 runs, all passed on the first attempt; reconciliation 0 rows in each |
| D2 | Server-side attribution | `track_functions = 'all'` set on the disposable `m7_e2e_74b` only (`alter database`, as the local admin), PostgREST restarted, statistics reset. Then one one-session run and one 8-session run; `pg_stat_user_functions` read afterwards. The timing adds overhead, so these runs are not latency results |
| D3 | Query plans (closes M-1) | `EXPLAIN (ANALYZE, BUFFERS)` of the open-request read, the stored-subscription check and the two function calls on the populated disposable database |
| D4 | Cost of the first-sight terms row | `EXPLAIN (ANALYZE, BUFFERS, WAL)` of one equivalent `subscription_terms` insert inside a transaction that was **rolled back**, on the disposable database. The row count was unchanged afterwards (7,200) |

## 2.4 Results

### D0: formal evidence, distribution shifts (7.4b − 7.4a, ms)

| Scenario | Round | Δp50 | Δp75 | Δp90 | Δp95 | Δp99 | Δmean | 95 % interval of Δp95 |
|---|---|---:|---:|---:|---:|---:|---:|---|
| 1 session, renewal | pooled | +1.41 | +1.32 | +1.66 | +2.34 | +5.42 | +1.27 | [+1.31, +3.26] |
| 1 session, first sight | pooled | +1.45 | +1.55 | +2.22 | +2.09 | +9.65 | +1.65 | [+1.19, +3.81] |
| 8 sessions, renewal | r1 / r2 / r3 | +2.18 / −3.11 / +0.76 | | | +2.82 / −2.34 / +1.12 | | +3.48 / −2.52 / +1.07 | [−0.78, +6.98] / [−6.09, +2.76] / [−4.10, +5.81] |
| 8 sessions, renewal | pooled | +0.41 | +0.60 | +0.12 | +0.59 | −1.05 | +0.68 | [−2.68, +3.00] |
| 8 sessions, first sight | r1 / r2 / r3 | +4.02 / −1.67 / +2.92 | +5.55 / −2.25 / +4.39 | +6.18 / −0.32 / +4.75 | **+8.66** / −0.99 / **+5.37** | +7.02 / −1.54 / +7.97 | +5.12 / −1.65 / +3.13 | [+4.01, +12.66] / [−5.56, +4.57] / [−0.52, +10.72] |
| 8 sessions, first sight | pooled | +1.69 | +2.23 | +2.84 | +4.16 | +3.99 | +2.20 | [+0.88, +6.63] |

- **Shift of the whole distribution.** In the failing rounds the whole distribution moved, not only the tail: round 1 has Δp50 +4.02 and Δmean +5.12.
- **Same version, different runs.** With 8 sessions, the p95 of one version varies between rounds by up to 9.81 ms (7.4a first sight: 65.19, 75.00, 69.50).
- **Interval width.** The 95 % interval of a single run's p95 is 4–7 ms wide.

### D1: A/A noise floor (identical 7.4b against 7.4b, ms)

| Scenario | Δp95 per round (r1 / r2 / r3) | Pooled Δp95 | Pooled Δmean | 95 % interval of pooled Δp95 |
|---|---|---:|---:|---|
| 1 session, renewal | −3.81 / +1.48 / +0.47 | −0.63 | +0.02 | [−1.99, +0.67] |
| 1 session, first sight | −3.77 / +1.86 / +0.80 | −0.13 | +0.06 | [−1.59, +0.89] |
| 8 sessions, renewal | +4.03 / +0.13 / −2.25 | +1.32 | +0.23 | [−2.32, +3.80] |
| 8 sessions, first sight | −1.61 / +0.74 / −4.28 | −2.55 | −0.12 | [−4.91, +0.67] |

Every A/A round stays within ±5 ms and ±25 %. The 8-session per-round Δp95 between identical systems ranges from −4.28 to +4.03 ms, with a standard deviation of 2.9 ms over the six values.

A/A environment, per run:
- host CPU busy: 31.5–32.5 % with one session and 83.4–86.3 % with 8;
- event-loop p99: ≤ 5.14 ms;
- wait-event mix: the same as the formal runs (CPU about 71–72 %, `LWLock:WALWrite` about 14 %, `IO:WalSync` about 11 %); no `Lock:*` waits.

Full per-run tables are in the local evidence (§2.10).

### D0 against D1: the measured systematic component (pooled Δmean, ms)

| Scenario | 7.4a → 7.4b (formal) | A/A (identical) |
|---|---:|---:|
| 1 session, renewal | +1.27 | +0.02 |
| 1 session, first sight | +1.65 | +0.06 |
| 8 sessions, renewal | +0.68 | +0.23 |
| 8 sessions, first sight | **+2.20** | −0.12 |

This is the clearest measured result. Between identical systems the pooled mean shift is about zero. Between 7.4a and 7.4b it is +0.7 to +2.2 ms, largest in 8-session first sight. Formal round 1 (+8.66 ms at p95, interval [+4.01, +12.66]) is outside the range of every A/A round.

### D2: server-side time per call (ms; with `track_functions` overhead)

| Function | 1 session: total / self | 8 sessions: total / self |
|---|---|---|
| `subscription_observation_context` (C-1) | 0.453 / 0.148 | 0.675 / 0.205 |
| `invoice_classification_context` (C-2) | 0.430 / 0.135 | 0.631 / 0.181 |
| `product_for_stripe_price` (7.4a read; also called inside C-1 and C-2) | 0.140 | 0.194 |
| `live_subscription_conflict` (7.4a read; also called inside C-1) | 0.171 | 0.283 |
| `subscription_terms_for_invoice` (inside C-2) | 0.147 / 0.103 | 0.247 / 0.170 |
| `app.subscription_terms` (inside `observe_subscription`, 3800) | 0.090 | 0.176 |
| `observe_subscription` | 1.902 / 0.306 | 3.412 / 0.534 |
| `record_invoice_paid` | n/a | 8.294 / 0.421 |

**Read path, server side, per invoice:**
- 7.4a reads (`product_for_stripe_price` + `live_subscription_conflict`): 0.31 ms (one session) and 0.48 ms (8 sessions).
- 7.4b reads (C-1 + C-2): 0.88 ms and 1.31 ms.
- So the corrected read path costs **+0.57 ms** with one session and **+0.83 ms** with 8, server time only.

The extra work is what the correction keeps from 7.4b by design: two open-request reads, the stored check, the terms lookup, and two function-call overheads.

The 7.4a server-side times for `observe_subscription` and `record_invoice_paid` could not be measured here, because that needs the 7.4a application (§2.2). How much 3800's own additions to those two functions contribute is therefore inferred (§2.6), not measured.

### D3: query plans (M-1)

| Statement | Plan | Execution |
|---|---|---|
| Open-request read (in C-1 and C-2) | `Index Scan using plan_change_requests_open_idx` (partial index on `subscription_id` where `status = 'open'`) with **Filter** `stripe_subscription_id = …`; 1 buffer | 0.009 ms (0 open requests in the workload) |
| Stored check (C-1) | `Index Only Scan using subscriptions_stripe_subscription_id_key`; 4 buffers | 0.09 ms |
| C-1 call, first call on a new connection | 435 buffers | 2.63 ms (includes compiling the PL/pgSQL and planning) |
| C-2 call, first call on a new connection | 430 buffers | 3.36 ms (as above) |

**Observation on the open-request read.** It visits every open request of every organisation and filters by Stripe subscription id. Its cost is linear in the number of open plan-change requests platform-wide, and it runs twice per invoice. The old PostgREST read had the same shape: the correction preserved it, it did not introduce it. Specification risk R-9 is confirmed by the plan. It is negligible in this workload, because the workload has no plan-change requests.

**Warm-up.** First calls on a new connection cost 2.6–3.4 ms. PostgREST reuses connections, so this is a warm-up cost per pooled connection, not per request. Warm-up cycles are discarded in every Option B run.

### D4: the first-sight terms row (3800, kept by the correction)

On first sight, `observe_subscription` (3800) inserts the initial `subscription_terms` row in the same transaction as `sync_subscription`. One equivalent insert, rolled back, measured:

| Part | Cost |
|---|---|
| Insert | about 0.35 ms |
| Foreign-key checks (3 constraints: `credit_product_id`, `request_id`, `(subscription_id, organisation_id)`) | 0.52 + 0.12 + 0.20 ms, cold cache |
| WAL | 7 records, 607 bytes |

Renewal writes no terms row.

## 2.5 First sight against renewal

**Measured:**
- With one session, the systematic shift is about the same for both scenarios (+1.3 and +1.7 ms mean).
- With 8 sessions, first sight shifts by +2.2 ms mean and renewal by +0.7 ms.
- Both scenarios issue the same 9 requests (trace, implementation report §13) and the same two new reads.
- First sight alone also runs `sync_subscription` and the terms insert (D4).
- There are no row-lock waits in either version (sampler).
- Waits are dominated by CPU and WAL flush (`LWLock:WALWrite`, `IO:WalSync`), with equal proportions in 7.4a and 7.4b and in the A/A pairs.

**Hypothesis (not isolated by measurement).** First sight is more sensitive under concurrency because it is the write-heavier path, and 7.4b adds to it:
- an extra insert with three foreign-key checks and 7 WAL records;
- the terms snapshot built inside `observe_subscription`.

Each of these is executed while the transaction holds the organisation's balance lock. On a 4-CPU host at 83–86 % CPU with WAL-flush waits, a fraction of a millisecond of extra server work per transaction is amplified in the tail.

Separating this effect from the read cost would need the 7.4a application (server-side function timing on 7.4a), which this task could not run (§2.2).

## 2.6 Bottlenecks: measured causes and hypotheses

| # | Cause | Status | Size |
|---|---|---|---|
| 1 | The two corrected reads (C-1, C-2) do more server work than the 7.4a reads they replace | **Measured** (D2) | +0.57 ms (one session), +0.83 ms (8 sessions) server time per invoice |
| 2 | The first-sight terms row (3800) | **Measured in isolation** (D4); its share of end-to-end latency is inferred | about 0.35 ms insert, foreign-key checks, 7 WAL records per first sight |
| 3 | 3800 additions inside `observe_subscription` and `record_invoice_paid` (terms snapshot, acceptance checks) | **Partly measured** (`app.subscription_terms` 0.09/0.18 ms per call); the 7.4a comparison is not measured | probably fractions of a millisecond |
| 4 | Per-round noise of 8-session p95 on this shared 4-CPU host | **Measured** (D1) | standard deviation 2.9 ms; A/A range −4.3 to +4.0 ms |
| 5 | Lock contention (row or relation) | **Ruled out** by measurement: no `Lock:*` waits in any formal or A/A run | — |
| 6 | Client event loop or connection pool | **Ruled out** by measurement: event-loop p99 ≤ 5.14 ms and identical between versions and between A/A pairs; pool maximum equal | — |
| 7 | Different database state between twins | **Ruled out** for D1 (identical copies). In the formal run both twins grow equally per round from the same setup | — |
| 8 | Harness order or noise as the *only* cause | **Ruled out** by D0 against D1: an order-balanced A/A gives about 0 mean shift, the formal comparison does not | — |

**Model estimate (not a measurement).** Suppose the true 8-session first-sight p95 shift is about 3–4 ms, which is the pooled +4.16 ms with interval [+0.88, +6.63]. With per-round noise of standard deviation 2.9 ms, a single round then exceeds 5 ms with a probability of roughly 30–40 %. At least one failing round out of three is then more likely than not. This is consistent with what was observed. It does not change the result: the criterion is failed as measured.

## 2.7 Requirements any correction must preserve

- **Billing behaviour:** the same credits, classification, deferral rule and window, acceptance semantics, failure recording and notices, and historical-terms behaviour.
- **Security:** organisation isolation; `service_role`-only execution; SECURITY INVOKER reads, or definer functions with their own checks unchanged.
- **Ordering:** C-2's open-request read is taken after `observe_subscription` has committed (specification §D: no reuse of C-1's result).
- **Idempotency:** the Stripe event ledger and retry semantics (non-2xx means Stripe retries) unchanged.
- **Approved constraints:** no caching and no stale data; the switches off; D-R3-4 unchanged; rollback safety (U-2 style guards) for any new object.

## 2.8 Technically viable correction options (not implemented; for owner decision)

Each option would need a new specification, independent review and owner approval. None fits inside the approved design.

| Option | What | Expected effect | Risks and what it must preserve |
|---|---|---|---|
| O-1 | Move invoice classification into the write call: `record_invoice_paid` and `record_payment_failed` take the line prices and starts, and read the period line, the open request and the terms themselves | One fewer round trip (9 → 8 requests). One round trip costs about 2.4 ms p50 with one session and 4–5 ms with eight (trace). This likely offsets the measured +0.6 to +2.2 ms | Changes transaction boundaries and the approved C-2 design. The deferral and classification would run inside the write transaction (snapshot taken after `observe_subscription` committed, as now). Classification rules move from TypeScript into SQL. Larger rollback surface. Needs new equivalence tests and a full re-measurement |
| O-2 | Fold C-1 into `observe_subscription`: one definer call that resolves the product, conflict and open request, then observes | One fewer round trip | Changes the signature and semantics of an existing 7.4a/7.4b function. Review-path ordering (unknown product, duplicate subscription) must be kept exactly. High audit cost |
| O-3 | Reduce C-1/C-2 server work without changing the round trips: for example a partial index on `plan_change_requests (stripe_subscription_id) where status = 'open'`, or combining the two open-request reads with the stored check in one query | Server time only (≤ about 0.3 ms). Probably **not enough** by itself for the 8-session tail. The index fixes the R-9 scaling issue (D3) independently of this benchmark | Low behavioural risk. An index adds write cost to `plan_change_requests`. Must not change any result |
| O-4 | Measurement methodology (no product change): more cycles per round, or a measurement host that is not shared, so a per-round p95 can resolve 5 ms | Reduces noise (D1: per-round standard deviation 2.9 ms), not cost. The systematic +2.2 ms stays | This is **not** a waiver of D-R3-4 and must not be used as one. It changes an approved method, so only the owner can decide it. It does not remove the measured systematic shift |

**Assessment.** A further correction is technically justified only in the form of O-1 or O-2, which remove a round trip. Of the two, O-1 has the smaller audit surface. O-3 is worth doing for scalability regardless, but it would not by itself make the formal rounds pass. O-4 is a methodology question for the owner and does not correct anything.

## 2.9 Prohibited operations and switches

- **Not done:** no application, SQL, migration, rollback, test, harness or configuration change in the repository; no rollback executed; no feature switch changed; no real Stripe or Stripe V1 operation; no hosted database change; no deployment; no paid service; no e-mail; no AI call; no customer data; nothing related to 3900 or OD-2b.
- **Local diagnostic actions, all on newly created disposable databases that were dropped afterwards:**
  - one database setting (`track_functions`) on `m7_e2e_74b`;
  - one rolled-back insert (D4);
  - `m7_e2e_74a` replaced by a copy of `m7_e2e_74b` for the A/A run.
- **Clean-up:** the two PostgREST containers were removed; no worktree was created.
- **Switches:** off throughout; on the local main database afterwards `plan_changes`, `credit_rollover` and `signup_credits` are all `false`.

## 2.10 Evidence (local, not committed)

| Location | Content |
|---|---|
| `/tmp/m7-evidence/e2e` | formal Option B (implementation report), kept unchanged |
| `/tmp/m7-evidence/e2e-aa` | D1, 12 runs |
| `/tmp/m7-evidence/e2e-diag` | D2 runs (latency figures not used; function timing on) |
| `/tmp/m7-evidence/e2e-verification-b09f42e` | pre-correction verification |

---

# Part 3 — Outstanding matters

| Matter | Status |
|---|---|
| Option A (paired lookup measurement) | **Not run** (outstanding acceptance requirement). Historical measurements stand (verification report §4) |
| The 22 standard D-R3-4 measurements | **Not run** on the corrected code (outstanding acceptance requirement). Last result: 22/22 within both limits on the pre-correction code |
| Option B (decisive) | **FAIL** as recorded (8-session first sight, rounds 1 and 3). Not re-run |
| U-3 | Open; not decided here |
| U-4 | Open; not decided here |
| U-6 | Open; not decided here (the open-request read stays keyed by Stripe subscription id, §1.3 A6) |
| Audit findings M-1 to L-3 | M-1 closed by §2.4 D3. M-2, L-1, L-2 and L-3 need separate authorisation (tests and documentation only) |
| R-9 scaling of the open-request read | Confirmed by plan (D3); correction option O-3 |
| N10 and other production blockers (legal, accounting, privacy, D30, D31, D78, T1–T10, A1–A8) | Unchanged; open |

## 3.1 Separate operational issue: the hourly sweep's stalled alerts

**Location:** `lib/payments/plan-change-jobs.ts` lines 111–127 (Stage 7.4b code; not part of the performance correction).

**What happens.**
- The sweep reads `plan_change_requests` with `status = 'stalled'` using `.limit(100)` and **no ordering**, and queues one `billing_review_alert` (staff) per row.
- The alert's job key is unique per request, so repeats are no-ops.
- A stalled request stays stalled until staff close it (`resolve_stalled_plan_change`).

**Impact.**
- Once more than 100 requests are stalled at the same time, the unordered read can keep returning (in practice, physical order) the same 100 already-alerted rows. The staff alert for newer stalled requests is then never queued.
- The rest of the record is unaffected:
  - the stall itself is still recorded in SQL by `sweep_plan_changes` (status change, audit event `billing.plan_change_stalled`, review `billing.review_required`);
  - no credit, payment or customer-visible state is affected;
  - nothing is lost; only the staff notification is.
- The other lists of the same sweep (`pending`, `unreleased`) already use an hourly rotating order for exactly this reason (3800 comment, `sweep_plan_changes`). The stalled-alert list is the exception.

**Likely severity:** Medium (operational reliability). It is only reachable with more than 100 unresolved stalled requests; it is not a billing-integrity defect.

**Minimum separate correction:** read only stalled requests that have no alert job yet, or apply the same hourly rotating order as the other lists, with a deterministic tiebreak. Plus one test with more than 100 stalled rows. Code-only, no migration needed for the first form. It needs separate authorisation.

## 3.2 Exact next decision required from the owner

Choose one:
1. **Authorise a new correction specification** for a round-trip reduction: O-1 (recommended of the two) or O-2. Optionally include O-3. The specification would then go through independent review and implementation authorisation, followed by the full re-measurement: Option B with three rounds, Option A, and the 22 D-R3-4 measurements.
2. **Or decide on the measurement methodology (O-4)** for the 8-session per-round criterion on this host. This must not lower D-R3-4, and it would not remove the measured systematic shift.

Separately, authorise or defer:
- the M-2 test additions and the L-1/L-2/L-3 documentation;
- the sweep alert correction (§3.1).

**Status: INDEPENDENT AUDIT COMPLETE — PERFORMANCE INVESTIGATION COMPLETE — NO IMPLEMENTATION CHANGES AUTHORISED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.**
