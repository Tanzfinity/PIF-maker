# Milestone 7 — Stage 7.4b invoice terms lookup: performance diagnosis

**Status:** Diagnosis and proposal only. Stage 7.4b stays **NOT ACCEPTED**. No optimisation has been implemented; each option below needs explicit owner approval.
**Date:** 2026-12-18

## 1. HEAD commit

- **Measured code:** `e3d405e` (`e3d405ea05496d1f0b0f5ffb122054562961614a`).
  - This is the implementation baseline `579fd45`, plus the follow-up harness `f84d180`, the follow-up report `93645bf`, and the new diagnosis harness `tests/migration/perf-terms-diagnosis.test.ts`.
  - The diagnosis harness is committed separately in `e3d405e`. It is local only and changes no application code, SQL, migration or switch.
- **Report:** this document is committed on its own.
- I checked the implementation before measuring: `subscription_terms_for_invoice` and `app.subscription_terms_at` in migration 3800 are unchanged since `579fd45`. The existing harnesses `perf-rev3.test.ts` and `perf-terms-lookup.test.ts` were not changed.

## 2. Baseline and environment

**Historical evidence, kept as recorded:**

| Measurement | Concurrent p95 | Source |
|---|---:|---|
| Original P-1, fallback path | 6.75 ms | implementation report §11 |
| Follow-up, fallback path | 6.79 ms | `93645bf` §5 |
| Follow-up, production path | 6.99 ms | `93645bf` §4 |
| Follow-up, production path, single session | 1.77 ms | `93645bf` §4 |

**Environment:**
- **Machine:** one cloud container with **4 CPUs**. PostgreSQL 17.12 (Supabase local image) runs in Docker on the same CPUs as the Node test process.
- **Server settings:** `shared_buffers` 128 MB, `max_connections` 100.
- **Connection pool:** the harness pool holds 8 connections (`POOL_MAX`), for 8 concurrent sessions.
- **Database:** one throwaway database, `m7_perf_terms_diag`, built exactly like the follow-up (Stage 7.2 files, then 3400–3800 by the Supabase CLI). `plan_changes` was **off** before and after. The database was dropped after the run.
- **Measurement settings, on that database only:**
  - the `pg_stat_statements` extension created;
  - `pg_stat_statements.track = all` and `track_functions = all` set at database level.

  These are diagnostic settings of a throwaway database, not product schema.

## 3. Methodology

Harness: `tests/migration/perf-terms-diagnosis.test.ts`, one full run.

In each subscription cycle the subscription is created on the production path (`observe_subscription` first sight), and the test checks it has exactly one terms row. After the allocation, a set of probes runs on that cycle's subscription, in an order that rotates each cycle:

| Probe | What it times (client side unless stated) |
|---|---|
| `W_lookup` | The harness's five-statement service-role transaction around the lookup, as P-1 measures it, with each step timed: connection acquisition, `begin`, `set_config(role)`, `set_config(claims)`, the call, `commit` |
| `W_noop` | The same five-statement transaction around `select 1` |
| `S_lookup` | The lookup as one autocommit statement, connection acquisition included |
| `S_noop` | `select 1` as one autocommit statement |
| `E_lookup` | `EXPLAIN ANALYZE` of the lookup call: **server** planning and execution time |
| `E_q1..q3` | `EXPLAIN ANALYZE` of each statement the lookup executes (subscription by Stripe id; terms in force; product by id), with the same values: **server** times |

**Modes:**
- **`workload`:** the probes inside the same credit cycle as P-1 (purchased cycles, then subscription create, allocation, probes, generation hold; then expiry).
- **`probe_only`:** the same probes with no other work.
- Both modes run single-session and with 8 sessions, over 3 rounds with alternating order. Single session uses 200 cycles (workload) or 400 cycles (probe-only); concurrent uses 8 × 50 cycles; the first 10 cycles of each session are warm-up and not recorded.

**Also recorded during concurrent batches:**
- `pg_stat_activity` sampled every 10 ms: wait events of every active client backend, split into lookup and other;
- Node event-loop delay;
- the 1-minute load average;
- `pg_stat_statements` per batch (reset before each concurrent batch);
- `pg_stat_user_functions`.

**Caveat:** a difference between two p95 values is not the p95 of a difference. Differences below compare distributions measured under the same conditions, interleaved in the same cycles.

## 4. Isolated function and statement measurements (server side)

| Server time (ms) | probe-only single p50/p95 | workload single p50/p95 | probe-only 8 sessions p50/p95 | **workload 8 sessions p50/p95/p99** |
|---|---|---|---|---|
| `subscription_terms_for_invoice` execution (`E_lookup.exec`) | 0.056 / 0.114 | 0.096 / 0.150 | 0.112 / 0.491 | **0.117 / 0.879 / 1.895** |
| its planning (`E_lookup.plan`) | 0.004 / 0.011 | 0.007 / 0.016 | 0.006 / 0.036 | 0.008 / 0.038 / 0.291 |
| q1 subscription by Stripe id, execution | 0.011 / 0.024 | 0.016 / 0.031 | 0.017 / 0.125 | 0.019 / 0.089 / 0.463 |
| q2 terms in force, execution | 0.011 / 0.023 | 0.016 / 0.028 | 0.017 / 0.087 | 0.018 / 0.116 / 0.386 |
| q3 product by id, execution | 0.010 / 0.022 | 0.015 / 0.026 | 0.015 / 0.095 | 0.016 / 0.094 / 0.292 |

**Cumulative function statistics** (`pg_stat_user_functions`, all batches, 11,970 calls):
- `subscription_terms_for_invoice`: total 1,755.6 ms, so **0.147 ms mean** per call; 0.109 ms of that is its own time.
- `app.subscription_terms_at`: 0.038 ms mean.

**`pg_stat_statements`, workload concurrent batches:**
- the top-level call has a mean execution time of 0.24–0.29 ms (max 4.0–4.4 ms);
- the nested terms-in-force statement has a mean of 0.015–0.021 ms;
- the nested product statement has a mean of 0.008–0.013 ms;
- every nested statement was served from shared buffers (`shared_blks_read` 0).

The SQL work of the lookup is about **0.1 ms typical and under 0.9 ms at p95**, even in the worst condition. Plans use the intended indexes (follow-up §6), and planning costs microseconds (PL/pgSQL plans are cached per session).

## 5. Transaction-wrapper measurements (client side, workload, 8 sessions)

| Probe or step | p50 | p95 | p99 |
|---|---:|---:|---:|
| **`W_lookup` (as P-1)** | 2.31 | **6.52** | 9.02 |
| **`W_noop` (same wrapper, `select 1`)** | 1.82 | **5.53** | 7.82 |
| `W_lookup` steps: connection acquisition | 0.006 | 0.011 | 0.045 |
| `begin` | 0.26 | 2.16 | 3.83 |
| `set_config(role)` | 0.27 | 1.85 | 4.01 |
| `set_config(claims)` | 0.24 | 1.60 | 3.79 |
| the call | 0.49 | 2.47 | 4.68 |
| `commit` | 0.27 | 1.94 | 3.77 |
| `S_lookup` (one autocommit statement) | 0.55 | 2.80 | 4.28 |
| `S_noop` | 0.31 | 2.20 | 3.62 |

- **The wrapper alone fails the limit.** The five-statement wrapper around `select 1` measures **5.53 ms** at p95 under the same workload; this run reproduces P-1 (`W_lookup` 6.52 ms, against 6.75 and 6.99 before).
- **The lookup adds about 1 ms.** Compared with the empty wrapper it adds about 0.5 ms at p50 and about 1.0 ms at p95. As a single statement, it adds about 0.24 ms at p50 and about 0.6 ms at p95 over `select 1`.
- **Every round trip is slow under load.** A statement that does nothing on the server (`begin`, `set_config`, `commit`) takes 1.6–2.2 ms at p95, against 0.17–0.22 ms in the probe-only single session. The call step (2.47 ms at p95) costs no more than these empty round trips plus the server time in §4.

## 6. Concurrent workload measurements

| `W_lookup` p95 (ms) | Single session | 8 sessions |
|---|---:|---:|
| probe-only (no other work) | 1.16 | **3.71** (passes 5 ms) |
| workload (P-1 credit cycle) | 2.10 | **6.52** (fails) |

| `W_noop` p95 (ms) | Single session | 8 sessions |
|---|---:|---:|
| probe-only | 0.82 | 3.25 |
| workload | 1.63 | **5.53** |

Without the surrounding credit workload, the same 8 sessions issuing the same lookups pass (3.71 ms). With the workload, even the empty wrapper fails. The extra latency comes from the concurrent work, not from the lookup.

## 7. Query and lock analysis

**`pg_stat_activity` samples** (workload, 8 sessions, three batches, about 900 samples, 1,300–1,350 backend-states per batch):

| Backend state | Share |
|---|---:|
| Other work, running on CPU (no wait event) | 68–71 % |
| Other work, `LWLock:WALWrite` | 14–16 % |
| Other work, `IO:WalSync` | 9–11 % |
| **Lookup, running on CPU** | **2.1–2.6 %** |
| Other work, `LWLock:LockManager` | 0.7–1.3 % |
| Other work, `Client:ClientRead` | 0.5–1.7 % |
| `Lock:*` (heavyweight lock waits) | **0 samples** |

The lookup backend was never observed waiting on a lock, on WAL or on I/O; whenever sampled it was on CPU. A median of 4–5 backends and up to 8 were active at once on 4 CPUs. Most of their time was spent running or waiting on WAL write and sync from the credit cycle's commits.

**Client side:**
- Node event-loop delay was p95 1.9 ms and max up to 11.7 ms in workload batches, against 1.3 ms and 2.8 ms in probe-only batches.
- The 1-minute load average was 1.7–3.2 on 4 CPUs throughout.
- Connection acquisition was always under 0.15 ms: the pool never made a session wait.

**Excluded as dominant costs, each with evidence:**

| Candidate | Evidence | Verdict |
|---|---|---|
| SQL execution | 0.88 ms server p95; 0.15 ms mean | Not dominant |
| Index choice | Index scans, every block in shared buffers | Not dominant |
| Planning | 0.04 ms p95 | Not dominant |
| Lock contention | No `Lock:*` waits | Not dominant |
| Connection pool | 0.011 ms p95 | Not dominant |

## 8. Root cause

**Identified.** The measured 6.5–7 ms concurrent p95 is dominated by **per-round-trip latency on a CPU-saturated host**, multiplied by the **five round trips of the measurement wrapper**:
- 8 database backends doing the P-1 credit cycle (CPU and WAL writes and syncs);
- the Node client driving all sessions on one event loop;
- PostgreSQL in Docker, all on 4 CPUs.

Under that load every round trip, even an empty one, costs about 1.6–2.5 ms at p95. The lookup's own contribution is about 0.6–1.0 ms at p95, of which server execution is at most about 0.9 ms.

**Consequence for D-R3-4 as applied.** For the 22 existing operations, the wrapper and the host load cancel out, because D-R3-4 compares before and after for the same operation under the same harness. For this new call there is no "before", so P-1 counted the wrapper's whole latency as added latency. Under the P-1 workload, that wrapper alone (5.53 ms) already exceeds the 5 ms limit.

**Not established here:**
- the latency in production, through PostgREST over the network, against a hosted database;
- the end-to-end latency of the whole `invoice.paid` handling path.

On the second point: the 7.4b invoice path adds **several round trips besides the lookup**. These are `openPlanChange` (twice), `product_for_stripe_price` inside `invoicePeriodStart`, and the lookup (`lib/payments/webhook.ts`). P-1 measured only the lookup, so the full added latency of the invoice path is **unmeasured**.

## 9. Ranked optimisation options

None of these is implemented. All require owner approval.

### Option A — Measure added latency against a same-shape baseline (methodology decision; no code change)

- **Root cause addressed:** P-1 attributes the measurement wrapper and the host load to the lookup.
- **What changes:** no product file. A new or amended harness measures the lookup's added latency as (lookup in wrapper) minus (empty wrapper), interleaved under the same workload. It reports server execution as well.
- **Expected result:** about 1.0 ms p95 added (§5), within 5 ms. The relative limit (25 %) has no before-value for a new call; how it applies is an owner decision.
- **Correctness and security:** none affected.
- **Migration:** none.
- **Tests:** a harness change only. It must not alter the existing harnesses, and the earlier results stay as historical evidence.
- **Rollback:** not applicable.
- **Risks and trade-offs:**
  - it reinterprets how D-R3-4 applies to new operations, which is the owner's decision, not mine;
  - it does not by itself bound the full invoice path (see Option B).

### Option B — Measure the end-to-end `invoice.paid` path, 7.4a against 7.4b (verification; no product change)

- **Root cause addressed:** the per-call measurement does not represent what 7.4b adds. Several new round trips sit on the invoice path (§8).
- **What changes:** a new local harness times `handleStripeWebhook('invoice.paid')` with the fake Stripe API, on a 7.4a (3700) twin and on 7.4b (3800), under the P-1 workload. It applies both D-R3-4 limits as for existing operations.
- **Expected result:** unknown. Each added round trip may cost about 2 ms at p95 under this load (§5). With at least 4 added round trips, the end-to-end path could **fail** the 5 ms limit even though the lookup's SQL is cheap. This would surface a real cost that the current per-call measurement hides.
- **Correctness and security:** none affected.
- **Migration:** none.
- **Tests:** a new harness only.
- **Rollback:** not applicable.
- **Risks and trade-offs:** it needs an app-level harness (webhook dependencies, fake Stripe, the twin database), which is more work. It may produce a second failing result that then needs Option C.

### Option C — Reduce the invoice path's round trips (code and SQL change)

- **Root cause addressed:** latency per round trip under load. Fewer round trips directly reduce the total.
- **What changes:**
  - `lib/payments/webhook.ts`: `applyInvoicePaid`, `invoicePeriodStart`, `deferIfAwaitingAcceptance`, `termsForInvoice`;
  - a new migration with one SQL function that, under the same organisation check, returns in one call:
    - the period's terms, from the same `app.subscription_terms_at` logic;
    - the open plan-change request needed for the deferral check;
    - the plan key for each invoice line price.

    Alternatively, `subscription_terms_for_invoice` could gain those outputs, which needs an exact drop of the signature and recreation with grants.
- **Expected benefit:** removes about 2–3 round trips from the invoice path, roughly 2 ms each at p95 under the P-1 workload (§5). Server work stays about the same (§4).
- **Correctness:**
  - It must keep the same historical-terms selection: greatest `effective_from` ≤ period start, the first-row and stored-terms fallbacks, and no use of the current product.
  - The deferral semantics (24 h window), invoice classification, and organisation isolation (`FORBIDDEN`) must stay identical.
  - It stays read-only, `security definer` with `search_path = ''`, executable by `service_role` only, with PUBLIC checked by ACL.
  - No new lock; no change to the locking or transaction guarantees of `observe_subscription` or `record_invoice_paid`.
  - Terms history stays append-only; no caching.
- **Migration:** a new forward migration (for example 3810) with a guarded rollback, signatures dropped exactly, and postconditions as in 3800.
- **Regression tests:**
  - T-1 to T-26, the S checks, RLS;
  - `migration-3800-static`, plus a new static test for the new function;
  - the invoice-classification tests from 7.4a;
  - `perf-rev3` in `M7_PERF_74B` mode;
  - Option B's end-to-end harness;
  - rollback and harness tests.
- **Rollback:** the guarded down script restores the 3800 function set. The application change reverts in the same release.
- **Risks and trade-offs:**
  - It touches a correctness-critical path (classification and deferral).
  - It is the largest option here.
  - Its benefit is real only if the end-to-end path (Option B) is the agreed measure.

### Option D — Make the lookup a single SQL statement (`language sql`, one join) (SQL change)

- **Root cause addressed:** PL/pgSQL overhead and three internal statements.
- **What changes:** a new migration recreating `subscription_terms_for_invoice` and `app.subscription_terms_at` as single SQL statements with the same semantics.
- **Expected benefit:** at most a few tenths of a millisecond. Server time is already 0.12 ms p50 and 0.88 ms p95 (§4), so this **cannot** remove the 1.5–2 ms excess.
- **Risks:** a correctness risk in the fallback ordering, for negligible gain. **Not recommended.**

### Option E — Index or schema change (not recommended)

- **Evidence against:** the intended indexes are already used; each statement takes 0.02 ms at p50 and about 0.1 ms at p95, with every block in shared buffers; no lock waits. No index can address a cost that sits outside SQL execution. **Not recommended.**

### Option F — Cache terms (rejected)

Rejected under the owner's constraints: it risks stale historical terms, and it would not remove round trips from the measured path.

**Ranking** (benefit against risk, given the diagnosis):
1. A, together with B;
2. C, only if B fails;
3. D;
4. E, F.

## 10. Recommended option and justification

**Recommendation: Option A together with Option B.** Option C is held in reserve until B's result is known.

**Why:**
- **The lookup is cheap.** The diagnosis shows its SQL is sub-millisecond; the 6.5–7 ms figure is the measurement wrapper's round trips on a CPU-saturated host. A code optimisation of the lookup (D or E) cannot meet the limit as currently measured, because the empty wrapper alone measures 5.53 ms.
- **A defines the measure fairly.** It gives the owner a measure of the lookup's added latency that is consistent with how the 22 existing operations are judged (same harness, same conditions, difference measured). That is a decision about how D-R3-4 applies to a new call, and it is the owner's to make.
- **B closes a real gap.** P-1 measured one new call, but 7.4b adds several round trips to the invoice path. B measures what 7.4b actually adds, with both D-R3-4 limits unchanged, on the same terms as every existing operation.
- **C only if needed.** If B fails, C is the smallest change that addresses the identified root cause (round trips, not SQL), with the correctness constraints listed in §9.

## 11. Expected regression and performance verification

For whichever option is approved:
- **Before any implementation:** re-run `perf-terms-diagnosis` once as the comparison baseline.
- **For A:**
  - report `W_lookup` minus `W_noop`, `S_lookup` minus `S_noop`, and the server times, single-session and concurrent;
  - keep 6.75, 6.79 and 6.99 ms as historical evidence;
  - report the result against 5 ms as measured, including if it fails.
- **For B:**
  - end-to-end `invoice.paid` (regular renewal, first-sight subscription), 7.4a twin against 7.4b, 3 rounds, P-1 cycle counts, alternating order;
  - both D-R3-4 limits.
- **For C, in addition:**
  - the full focused regression list in §9;
  - one full CI run;
  - `perf-rev3` 22/22 measurements;
  - the B harness re-run;
  - rollback tested before and after use.
- In all cases, every failed attempt is disclosed.

## 12. Confirmation of no changes

**No change was made to:**
- application code, SQL, migrations or the product schema;
- feature switches: `plan_changes`, `credit_rollover` and `signup_credits` stay **off**, and `plan_changes` was confirmed off in the measured database;
- Stripe: no API operation and no dashboard change;
- hosted databases: none touched, and nothing deployed.

**Not done:** no customer e-mail, no V1 run, no OD-2b work and no migration 3900.

**What was added:** the diagnosis harness (`e3d405e`, local only) and this report. The extension and statistics settings existed only on the throwaway measurement database, which was dropped.

**Evidence file:** `perf-7.4b-terms-diagnosis.json` (local `/tmp/m7-evidence`, not committed). The figures above are copied from it.
