# Milestone 7 — Stage 7.4b performance verification (Options A and B)

**Status: FAIL.** Option B (end-to-end `invoice.paid`, 7.4a against 7.4b) fails both D-R3-4 limits for both scenarios, both concurrency levels, in every round and pooled. Option A (paired incremental lookup) is reported as measured; the formal application of its relative criterion is left to the owner (§4.4).

Stage 7.4b is **not accepted**. This report changes nothing: no application code, SQL, migration, schema, configuration or switch was modified, and no optimisation was implemented. §10 holds the correction proposal the authorisation asked for when B fails.

Date: 2026-12-18. Authorisation: "AUTHORISATION — STAGE 7.4b PERFORMANCE VERIFICATION (OPTIONS A + B)".

---

## 1. Executive summary

**Option B is the decisive measurement, and it fails.** The full webhook path `handleStripeWebhook('invoice.paid')` ran with fake Stripe against a local PostgREST. The 7.4b path (migration 3800) is slower than the 7.4a path (migration 3700) at p95 as follows (pooled over 3 rounds):

| Scenario | Sessions | 7.4a p95 | 7.4b p95 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % | D-R3-4 |
|---|---|---:|---:|---:|---:|---|---|---|
| Regular renewal | 1 | 35.73 | 43.93 | +8.20 | +22.9 % | fail | pass | **FAIL** |
| First sight | 1 | 34.31 | 43.14 | +8.84 | +25.8 % | fail | fail | **FAIL** |
| Regular renewal | 8 | 68.78 | 90.07 | +21.29 | +31.0 % | fail | fail | **FAIL** |
| First sight | 8 | 67.16 | 87.90 | +20.74 | +30.9 % | fail | fail | **FAIL** |

All times are in ms. The absolute limit fails in all 12 per-round comparisons. The bootstrap 95 % intervals of the added p95 lie entirely above 5 ms: at least +7.2 ms for one session and at least +18.3 ms for eight (§6).

**Cause (measured).** A request trace shows the difference:
- 7.4a makes **9** sequential PostgREST requests per `invoice.paid`;
- 7.4b makes **13**.

The four added requests are the open-request read twice (`GET /plan_change_requests`), a second `product_for_stripe_price` and `subscription_terms_for_invoice`. Each costs about 1.8 ms at p50 and 2.5–2.8 ms at p95 with one session, and about 3 ms at p50 and 6.7 ms at p95 with eight sessions. The server-side cost of the two 7.4b-changed write RPCs (`observe_subscription`, `record_invoice_paid`) did not increase (§5.5).

The terms lookup is one of four extra round trips. Removing or optimising it alone cannot bring the path within the limits.

**Option A (paired increment of the terms lookup).** The per-cycle increment of the lookup inside the harness's five-statement wrapper (W_lookup − W_noop) under the 8-session workload has:
- p50 0.46 ms, p95 **4.86 ms**, p99 7.22 ms (pooled);
- per-round p95 of 4.66, 4.47 and **5.89 ms**: one of three rounds is above 5 ms.

As a single autocommit statement (S_lookup − S_noop), the increment has p95 2.59 ms. With one session, the increments have p95 2.05 ms (wrapper) and 1.12 ms (statement). Server execution time is p95 0.88 ms or less in every mode except the concurrent workload (1.07 ms).

**Recommendation.** Do not accept Stage 7.4b on performance. If the owner wants the path brought within D-R3-4, the smallest safe change is the one in §10. It removes the four added round trips with two read-only, service-role-only SQL functions that each combine reads already made, back to the 7.4a count of 9 requests. It needs a migration and its own authorisation; nothing in it was implemented.

---

## 2. Commits and baselines

| Item | Commit |
|---|---|
| 7.4b implementation measured (application code, migration 3800) | `579fd45` (HEAD of the measured code; unchanged since; later commits are tests and documents only) |
| Specification approval baseline, used as the 7.4a application code | `2ec84d55661a349fd95a9a4626644b403949a613` |
| Latest diagnosis report | `1cbd27d` |
| Diagnosis harness | `e3d405e` |
| Harnesses of this verification (Options A and B) | `dd28a30` (separate commit; test files only) |
| This report | the commit that adds this file |

**Code under test.** Both versions ran from git:
- **7.4a**: the application at `2ec84d5` (a temporary detached worktree, removed afterwards). Its `lib/payments/webhook.ts` has the 7.4a invoice path. Its database twin had migrations up to and including 3700.
- **7.4b**: the application at the current branch head. Its `lib/payments/webhook.ts` is unchanged since `579fd45`. Its twin had migrations up to and including 3800.
- Both twins had 3400, 3500 and 3600, and the same `stage72Files` base (the migration harness's own set).

The only file copied into the 7.4a worktree was the Option B harness itself.

**Changes made to the harnesses during the run** (disclosed in §8):
- the price id format (setup);
- reporting of webhook response bodies;
- creation of the platform admin before the concurrent sessions start;
- case-insensitive labelling of PostgREST backends;
- the optional request trace.

None touches application code, SQL or a switch.

---

## 3. Environment

| Item | Value |
|---|---|
| Host | 4 vCPU, 15 GiB RAM, Linux container; shared by Node, PostgreSQL and PostgREST |
| PostgreSQL | 17.12 (local Supabase container), `max_connections` 100, `shared_buffers` 128 MB, `synchronous_commit` on |
| PostgREST | `postgrest/postgrest:v16.7`. One container per twin database, with the configuration of the local Supabase REST container, the database URI pointed at the twin, on the same Docker network, bound to 127.0.0.1 only. Requests are sent straight to PostgREST, without the Kong gateway. |
| Node | v22.23.5; Vitest 5.1.2; `pg` pool of 8 for the harness's own calls |
| Stripe | `FakeStripe` (tests/support/fake-stripe.ts) only; no Stripe API call; no Stripe key used |
| Webhook | the real `handleStripeWebhook` with the real signature check (fake secret), the real event ledger (`begin_stripe_event`/`finish_stripe_event`), `taxMode: 'off'`, `allowLive: false` |
| Switches | `plan_changes`, `credit_rollover` and `signup_credits` were all **off** on both twins, checked by each measurement process before it started, and off on the local main database afterwards |
| Data | synthetic only (generated organisations, customers, subscriptions, invoices) |

**What the local PostgREST does not represent.** In production, each PostgREST request also crosses the network between the Vercel function (fra1) and Supabase (Frankfurt) and passes through the Supabase gateway. Here they share one host. Absolute latencies therefore do not predict production. The added cost per extra round trip would be at least as large in production, because the network round trip adds to it; this was not measured.

---

## 4. Option A — same-shape incremental lookup

### 4.1 Method

Harness: `tests/migration/perf-terms-paired.test.ts` (`dd28a30`). Database build and workload are the same as in the diagnosis harness (`e3d405e`):
- one throwaway database with migrations up to 3800;
- purchased cycles, then subscription cycles created by `observe_subscription` (first sight, one initial terms row);
- `request_generation` after each cycle, then expiry.

In every measured cycle, on the same session and with nothing in between, the harness runs:

| Probe | What it times |
|---|---|
| `W_lookup` | the five-statement wrapper (`begin`; `set role service_role`; `set claims`; `select public.subscription_terms_for_invoice(...)`; `commit`), timed from connection acquisition to commit |
| `W_noop` | the same wrapper with `select 1` instead of the lookup |
| `S_lookup` | the lookup as one autocommit statement, connection acquisition included |
| `S_noop` | `select 1` as one autocommit statement |
| `E` | `EXPLAIN ANALYZE` of the lookup: server planning and execution time |

- W and S are pairs. Within each pair the order alternates every cycle, and the order of the two pairs alternates every two cycles.
- `W_inc = W_lookup − W_noop` and `S_inc = S_lookup − S_noop` are computed **per cycle**, and their distributions are reported. No increment is computed by subtracting independently computed percentiles.
- Modes:
  - `workload`: the probes inside the credit cycle;
  - `probe_only`: the same probes on the same kind of subscriptions, prepared beforehand, with no other work.
- Sizes: one session (workload 200 cycles, probe-only 400) and 8 sessions × 50 cycles; 10 warm-up cycles discarded per session; 3 rounds, mode order alternating per round.
- Recorded per batch: host CPU busy % (`/proc/stat`), Node event-loop delay, and `pg_stat_activity` every 10 ms (8-session batches). The sampler labels backends running the lookup as `lookup` and all others as `other`.

The run completed on the first attempt (1 test, 79.8 s).

### 4.2 Results (pooled over 3 rounds, ms)

| Mode | Measurement | n | p50 | p95 | p99 | max |
|---|---|---:|---:|---:|---:|---:|
| workload, 1 session | W_lookup | 570 | 1.684 | 3.514 | 4.590 | 8.900 |
| | W_noop | 570 | 1.046 | 2.434 | 3.410 | 5.004 |
| | **W_inc (paired)** | 570 | **0.585** | **2.049** | **3.002** | 7.705 |
| | S_lookup | 570 | 0.888 | 1.547 | 2.504 | 4.831 |
| | S_noop | 570 | 0.303 | 0.669 | 1.385 | 2.467 |
| | **S_inc (paired)** | 570 | **0.578** | **1.124** | **2.156** | 4.718 |
| | server exec / plan | 570 | 0.403 / 0.012 | 0.880 / 0.020 | 1.176 / 0.042 | |
| probe-only, 1 session | W_lookup | 1170 | 1.034 | 2.309 | 3.733 | 7.284 |
| | W_noop | 1170 | 0.669 | 1.568 | 2.546 | 3.940 |
| | **W_inc (paired)** | 1170 | **0.264** | **1.263** | **2.540** | 4.176 |
| | S_lookup / S_noop | 1170 | 0.459 / 0.159 | 0.997 / 0.442 | 1.760 / 0.689 | |
| | **S_inc (paired)** | 1170 | **0.252** | **0.716** | **1.210** | 5.236 |
| | server exec / plan | 1170 | 0.152 / 0.008 | 0.443 / 0.017 | 0.626 / 0.036 | |
| workload, 8 sessions | W_lookup | 960 | 2.657 | 7.658 | 9.636 | 12.667 |
| | W_noop | 960 | 2.065 | 6.965 | 10.280 | 16.744 |
| | **W_inc (paired)** | 960 | **0.464** | **4.858** | **7.216** | 10.182 |
| | S_lookup | 960 | 0.678 | 3.257 | 4.965 | 6.943 |
| | S_noop | 960 | 0.336 | 2.696 | 4.691 | 6.993 |
| | **S_inc (paired)** | 960 | **0.301** | **2.589** | **4.460** | 6.264 |
| | server exec / plan | 960 | 0.135 / 0.011 | 1.067 / 0.036 | 2.551 / 0.191 | |
| probe-only, 8 sessions | W_lookup | 960 | 2.269 | 4.302 | 5.845 | 9.314 |
| | W_noop | 960 | 1.985 | 3.879 | 5.003 | 6.377 |
| | **W_inc (paired)** | 960 | **0.266** | **2.047** | **3.694** | 5.422 |
| | S_lookup / S_noop | 960 | 0.661 / 0.381 | 1.641 / 1.155 | 2.644 / 1.755 | |
| | **S_inc (paired)** | 960 | **0.218** | **1.114** | **1.836** | 3.667 |
| | server exec / plan | 960 | 0.120 / 0.008 | 0.688 / 0.047 | 1.356 / 0.239 | |

Per-round paired increments (p50 / p95 / p99, ms):

| Batch | W_inc | S_inc | W_lookup |
|---|---|---|---|
| round 1 workload, 1 session | 0.244 / 1.383 / 2.547 | 0.232 / 0.495 / 1.162 | 1.183 / 2.930 / 4.225 |
| round 2 workload, 1 session | 0.632 / 1.940 / 4.299 | 0.610 / 0.999 / 1.370 | 1.702 / 3.371 / 6.183 |
| round 3 workload, 1 session | 0.916 / 2.324 / 3.010 | 0.781 / 1.398 / 2.849 | 2.057 / 3.891 / 4.590 |
| round 1 workload, 8 sessions | 0.436 / 4.661 / 6.693 | 0.310 / 3.106 / 4.395 | 2.674 / 6.791 / 8.964 |
| round 2 workload, 8 sessions | 0.378 / 4.474 / 7.216 | 0.275 / 2.155 / 4.441 | 2.652 / 7.658 / 8.725 |
| round 3 workload, 8 sessions | 0.572 / **5.889** / 7.719 | 0.306 / 2.874 / 4.771 | 2.613 / 8.518 / 11.221 |
| round 1 probe-only, 8 sessions | 0.300 / 2.397 / 4.850 | 0.213 / 1.043 / 2.429 | 2.222 / 4.372 / 7.603 |
| round 2 probe-only, 8 sessions | 0.220 / 2.294 / 3.407 | 0.216 / 1.160 / 1.599 | 2.180 / 4.182 / 5.414 |
| round 3 probe-only, 8 sessions | 0.133 / 1.719 / 2.367 | 0.228 / 1.105 / 1.836 | 2.414 / 4.318 / 5.291 |
| round 1 probe-only, 1 session | 0.239 / 0.983 / 2.254 | 0.238 / 0.490 / 0.674 | 0.952 / 1.967 / 3.192 |
| round 2 probe-only, 1 session | 0.548 / 1.826 / 3.477 | 0.475 / 1.028 / 1.507 | 1.393 / 2.877 / 4.209 |
| round 3 probe-only, 1 session | 0.135 / 0.745 / 1.477 | 0.129 / 0.313 / 0.494 | 0.742 / 1.455 / 2.387 |

### 4.3 CPU, event loop and waits

| Batch (3 rounds) | Host CPU busy % | Event-loop delay p95 / p99 / max (ms) | Active backends p50 / max | Main waits (share of active samples) |
|---|---|---|---|---|
| workload, 1 session | 32.3, 27.9, 27.4 | 1.73 / 2.0 / 3.5–5.9 | — | — |
| probe-only, 1 session | 27.4, 28.7, 29.3 | 1.3–1.6 / 1.7–1.9 / 2.5–3.2 | — | — |
| workload, 8 sessions | 81.8, 80.0, 82.8 | 1.9 / 2.9–3.6 / 5.5–6.4 | 4–5 / 8 | CPU (no wait event) ~74 %, `LWLock:WALWrite` ~14 %, `IO:WalSync` ~10 %, `Client:ClientRead` ~1 %; lookup backends: CPU only |
| probe-only, 8 sessions | 75.9, 76.9, 76.3 | 1.4 / 1.6–1.7 / 2.6–4.3 | 1–2 / 4–5 | CPU only and `Client:ClientRead`; no WAL or lock waits |

No `Lock:*` wait was sampled. The WAL waits belong to the workload's writing statements, not to the lookup.

### 4.4 Assessment against D-R3-4

**Absolute limit (≤ 5 ms added p95).**

| Measure | Pooled p95 | Per round |
|---|---:|---|
| W_inc, 8-session workload (the shape of the historical 6.75 ms figure) | 4.86 ms | 4.66, 4.47, **5.89** ms |
| S_inc, 8-session workload | 2.59 ms | |
| Every one-session and probe-only increment | ≤ 2.05 ms | |

The pooled W_inc p95 is below 5 ms; one round of three is above it.

The historical results are kept unchanged:

| Result | Source |
|---|---:|
| 6.75 ms | concurrent p95 of the lookup inside the wrapper, implementation report |
| 6.79 ms | fallback path, follow-up |
| 6.99 ms | first sight, follow-up |
| 6.52 ms | W_lookup, diagnosis |
| 5.53 ms | W_noop, diagnosis |

Those figures were the whole wrapper's latency, not the lookup's increment. The paired increment shows that the lookup's own share of the wrapper p95 is 4.5–5.9 ms per round under the concurrent workload. The rest is the wrapper's round trips.

**Relative limit (≤ 25 %).** It has no natural before-value for Option A: before 7.4b there was no terms lookup, so "the lookup's latency before" is not defined. Possible denominators each give a different answer and none is the approved one:
- W_noop;
- the whole invoice path;
- the 7.4a wrapper.

**No baseline is invented and the criterion is not waived.** Option A is reported as measured, and the formal application of the relative criterion to it is left to the owner. Option B (§5) measures the before-and-after the relative criterion was designed for, and its result does not depend on this choice.

---

## 5. Option B — end-to-end `invoice.paid`, 7.4a against 7.4b

### 5.1 Method

Harness: `tests/migration/perf-invoice-e2e.test.ts` (`dd28a30`), phases `setup`, `measure` and `teardown`.

**Twins.**

| Twin | Migrations | PostgREST | Application code |
|---|---|---|---|
| `m7_e2e_74a` | `stage72Files` + 3400, 3500, 3600, 3700 | its own container | `2ec84d5` worktree |
| `m7_e2e_74b` | the same + 3800 | its own container | branch head |

Setup enabled generation (as the migration harness does for every twin) and linked one fake test-mode price to `plan_starter` with `sync_stripe_prices`.

**Path measured.** The real `handleStripeWebhook` with a signed fake event, through `PostgrestClient` against the twin's PostgREST using the local service-role key. On 7.4b this includes:
- `observeSubscription` (customer lookup, `product_for_stripe_price`, `live_subscription_conflict`, the first `openPlanChange`, `observe_subscription`);
- `invoicePeriodStart` (`product_for_stripe_price`);
- `deferIfAwaitingAcceptance` (the second `openPlanChange`);
- `termsForInvoice` (`subscription_terms_for_invoice`);
- `record_invoice_paid`, `link_payment_charge` and the billing notice queueing;
- the event ledger calls.

Every timed delivery must answer 200 with outcome `processed`, otherwise the run fails with the response body.

**Flow per run.**
1. **Untimed setup** at T0 − 1 month: per cycle, one customer organisation, `customer.subscription.created` and the first `invoice.paid`.
2. **P-1 workload part 1**: purchased-credit cycles in real time (grant, link, administrative adjustment).
3. **Measured phase** at T0 + 1 h, in which each cycle runs:
   - **renewal**: the fake subscription moves to the next period; a timed `invoice.paid` with `subscription_cycle` for a subscription already observed;
   - **first sight**: a new organisation and subscription never observed; a timed `invoice.paid` with `subscription_create`;
   - the order of the two alternates per cycle, then `request_generation` runs (P-1).
4. **P-1 part 3**: expiry at the end of the period.
5. **Correctness spot check**: `reconcile_balances()` and `reconcile_lots()` must return 0 rows.

**Sizes.**
- One session: 400 cycles (10 warm-up discarded), so 390 renewal and 390 first-sight samples per run.
- 8 sessions: 50 cycles each (10 warm-up), so 320 + 320 samples per run.

**Rounds.** 3 rounds; within each mode, the version order is 7.4a then 7.4b in rounds 1 and 3, and 7.4b then 7.4a in round 2. Each run is a separate process with fresh connections, against its own twin, with the same workload shape. Per run, the harness records:
- host CPU busy %;
- Node event-loop delay;
- `pg_stat_activity` every 10 ms (backend counts, active backends, wait events).

**Series.** Series 1 had a harness defect (§8). Its complete pairs are reported in §5.4. Series 2 (both twins rebuilt, harness corrected) is the result of record: 12 runs, all passed on their first attempt.

### 5.2 Results of record (series 2, ms)

Regular renewal, one session:

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 390/390 | 21.30 | 25.22 | 29.55 | 27.82 | 33.04 | 37.06 | +7.81 | +31.0 % | FAIL | FAIL |
| r2 | 390/390 | 26.74 | 33.57 | 39.94 | 33.16 | 40.31 | 45.22 | +6.74 | +20.1 % | FAIL | pass |
| r3 | 390/390 | 31.15 | 38.15 | 44.52 | 38.86 | 47.94 | 59.22 | +9.79 | +25.7 % | FAIL | FAIL |
| all | 1170/1170 | 26.40 | 35.73 | 40.75 | 32.92 | 43.93 | 52.63 | +8.20 | +22.9 % | FAIL | pass |

First sight, one session:

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 390/390 | 20.92 | 24.25 | 26.51 | 27.20 | 32.02 | 36.91 | +7.77 | +32.0 % | FAIL | FAIL |
| r2 | 390/390 | 25.83 | 31.85 | 34.00 | 31.80 | 39.28 | 47.02 | +7.44 | +23.3 % | FAIL | pass |
| r3 | 390/390 | 30.04 | 36.75 | 45.69 | 37.28 | 47.18 | 58.73 | +10.43 | +28.4 % | FAIL | FAIL |
| all | 1170/1170 | 25.51 | 34.31 | 38.71 | 31.81 | 43.14 | 49.85 | +8.84 | +25.8 % | FAIL | FAIL |

Regular renewal, 8 sessions:

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 320/320 | 43.10 | 55.42 | 61.57 | 57.30 | 73.80 | 82.14 | +18.38 | +33.2 % | FAIL | FAIL |
| r2 | 320/320 | 54.27 | 74.89 | 83.13 | 64.43 | 86.04 | 95.05 | +11.15 | +14.9 % | FAIL | pass |
| r3 | 320/320 | 50.63 | 67.25 | 79.92 | 73.02 | 102.09 | 111.32 | +34.83 | +51.8 % | FAIL | FAIL |
| all | 960/960 | 48.95 | 68.78 | 80.42 | 63.76 | 90.07 | 106.60 | +21.29 | +31.0 % | FAIL | FAIL |

First sight, 8 sessions:

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 320/320 | 40.53 | 52.56 | 60.33 | 56.23 | 73.01 | 89.36 | +20.46 | +38.9 % | FAIL | FAIL |
| r2 | 320/320 | 52.63 | 71.48 | 78.80 | 62.98 | 81.07 | 90.53 | +9.59 | +13.4 % | FAIL | pass |
| r3 | 320/320 | 48.57 | 66.29 | 80.68 | 71.60 | 95.86 | 108.52 | +29.57 | +44.6 % | FAIL | FAIL |
| all | 960/960 | 46.65 | 67.16 | 78.60 | 62.98 | 87.90 | 101.04 | +20.74 | +30.9 % | FAIL | FAIL |

**Added latency at p50** (pooled): +6.5 ms (renewal) and +6.3 ms (first sight) with one session; +14.8 ms and +16.3 ms with eight sessions. The shift is not a tail effect: the whole distribution moves.

### 5.3 CPU, event loop, waits and pool

| Run | Measured phase (ms) | Host CPU busy % | Event-loop delay p50 / p95 / p99 / max (ms) | Active backends p50 / max | Client backends max | Reconciliation rows |
|---|---:|---:|---|---|---:|---|
| r1 single 7.4a | 25 419 | 29.8 | 1.10 / 1.76 / 2.11 / 9.1 | 0 / 1 | 3 | 0 / 0 |
| r1 single 7.4b | 30 996 | 29.7 | 1.10 / 1.81 / 2.16 / 6.6 | 0 / 1 | 3 | 0 / 0 |
| r1 8 sessions 7.4a | 6 939 | 85.0 | 1.06 / 2.12 / 3.78 / 8.3 | 3 / 8 | 17 | 0 / 0 |
| r1 8 sessions 7.4b | 8 765 | 85.7 | 1.06 / 2.11 / 4.03 / 7.0 | 3 / 8 | 17 | 0 / 0 |
| r2 single 7.4b | 36 472 | 30.7 | 1.10 / 1.77 / 2.14 / 8.4 | 0 / 1 | 10 | 0 / 0 |
| r2 single 7.4a | 31 762 | 30.4 | 1.11 / 1.75 / 2.12 / 6.6 | 0 / 1 | 10 | 0 / 0 |
| r2 8 sessions 7.4b | 9 825 | 83.0 | 1.09 / 2.31 / 4.55 / 10.6 | 3 / 8 | 17 | 0 / 0 |
| r2 8 sessions 7.4a | 9 004 | 82.5 | 1.10 / 2.38 / 4.80 / 11.1 | 3 / 8 | 17 | 0 / 0 |
| r3 single 7.4a | 36 895 | 31.2 | 1.12 / 1.75 / 2.14 / 9.1 | 0 / 1 | 10 | 0 / 0 |
| r3 single 7.4b | 42 832 | 31.1 | 1.12 / 1.75 / 2.18 / **68.6** | 0 / 1 | 10 | 0 / 0 |
| r3 8 sessions 7.4a | 8 548 | 83.1 | 1.10 / 2.33 / 4.43 / 10.2 | 3 / 8 | 17 | 0 / 0 |
| r3 8 sessions 7.4b | 11 314 | 82.5 | 1.11 / 2.41 / 5.03 / 13.8 | 3 / 8 | 17 | 0 / 0 |

- **Client backends max** counts the harness's own pool (up to 8), the sampler and PostgREST's connections.
- **Pool.** The harness pool held at most 8 connections. PostgREST's own pool is its default (`PGRST_DB_POOL` not set by the local configuration); the same applied to both twins.
- **Waits, 8 sessions, summed over 3 rounds** (all active client backends, harness and PostgREST together; see §8 on labels):

  | Twin | CPU (no wait event) | `LWLock:WALWrite` | `IO:WalSync` | `Client:ClientRead` | `LWLock:LockManager` | Other |
  |---|---:|---:|---:|---:|---:|---:|
  | 7.4a | 69.1 % | 15.6 % | 11.7 % | 1.7 % | 0.6 % | < 1 % |
  | 7.4b | 72.3 % | 12.4 % | 11.8 % | 1.8 % | 0.7 % | < 1 % |

  No `Lock:*` (row or relation lock) wait was sampled in either version.
- **Event loop.** The Node event loop was not the bottleneck: p95 ≤ 2.4 ms and p99 ≤ 5 ms in every run. The one 68.6 ms maximum (r3 single 7.4b) is a single spike; at p99 that run is 2.18 ms. It is recorded as an anomaly.
- **CPU.** With eight sessions the host is about 83–86 % busy in both versions, as in the diagnosis report.

### 5.4 Series 1 (reported, not of record)

Series 1 ran the same plan before the harness correction of §8.

**Single-session runs** (6 of 6 runs passed):

| Round | Renewal 7.4a → 7.4b p95 | Added | First sight 7.4a → 7.4b p95 | Added |
|---|---|---|---|---|
| r1 | 28.88 → 34.57 | +5.69 (+19.7 %) | 28.39 → 35.07 | +6.68 (+23.5 %) |
| r2 | 29.35 → 37.92 | +8.57 (+29.2 %) | 28.15 → 35.74 | +7.59 (+26.9 %) |
| r3 | 27.59 → 35.61 | +8.02 (+29.1 %) | 27.53 → 36.45 | +8.92 (+32.4 %) |

**8-session runs:**
- **Round 1:** renewal 60.77 → 74.01 (+13.24, +21.8 %); first sight 56.23 → 72.16 (+15.93, +28.3 %).
- **Rounds 2 and 3:** the 7.4b run **failed** before the measured phase (§8), so those rounds have no pair.

Every complete series-1 pair also fails the absolute limit. Series 1 agrees with series 2.

### 5.5 Where the added time goes: request trace

After series 2, one additional run per version and mode was made with `M7_E2E_TRACE=1`. It records every PostgREST request of the measured phase by endpoint, with its client-side duration. These four runs are diagnostic only and are not used in any D-R3-4 figure; they ran after the three rounds on the same twins, so absolute values are higher.

| Endpoint | 7.4a: per invoice | 7.4a: p50 / p95, 1 session | 7.4a: p50 / p95, 8 sessions | 7.4b: per invoice | 7.4b: p50 / p95, 1 session | 7.4b: p50 / p95, 8 sessions |
|---|---:|---|---|---:|---|---|
| `rpc/begin_stripe_event` | 1 | 2.83 / 4.32 | 4.01 / 8.05 | 1 | 2.17 / 3.51 | 4.03 / 8.06 |
| `rpc/org_for_stripe_customer` | 1 | 2.30 / 3.96 | 2.98 / 6.81 | 1 | 1.78 / 3.05 | 3.02 / 6.40 |
| `rpc/product_for_stripe_price` | **1** | 2.18 / 3.57 | 2.87 / 6.30 | **2** | 1.77 / 2.66 | 3.00 / 6.76 |
| `rpc/live_subscription_conflict` | 1 | 2.28 / 3.54 | 2.92 / 6.26 | 1 | 1.83 / 2.83 | 3.22 / 7.01 |
| `GET plan_change_requests` (open request) | **0** | — | — | **2** | 1.65 / 2.49 | 2.90 / 6.64 |
| `rpc/observe_subscription` | 1 | 4.72 / 7.03 | 6.65 / 12.02 | 1 | 4.03 / 6.28 | 7.66 / 13.39 |
| `rpc/subscription_terms_for_invoice` | **0** | — | — | **1** | 1.78 / 2.79 | 3.12 / 6.78 |
| `rpc/record_invoice_paid` | 1 | 6.82 / 9.73 | 9.90 / 17.20 | 1 | 5.57 / 8.65 | 10.16 / 17.89 |
| `rpc/link_payment_charge` | 1 | 2.76 / 4.38 | 4.06 / 8.02 | 1 | 2.24 / 3.68 | 4.10 / 7.95 |
| `rpc/enqueue_job` (billing notice) | 1 | 3.14 / 4.59 | 4.50 / 8.51 | 1 | 2.48 / 3.87 | 4.61 / 8.81 |
| `rpc/finish_stripe_event` | 1 | 2.87 / 4.36 | 4.08 / 8.46 | 1 | 2.28 / 3.45 | 4.19 / 8.60 |
| **Total requests per `invoice.paid`** | **9** | | | **13** | | |

The trace covers 800 deliveries per run, renewals and first sights alike (both took the same requests). Its findings:

- The difference is exactly **four sequential round trips**. All four are reads:
  - `openPlanChange` in `observeSubscription`;
  - `product_for_stripe_price` in `invoicePeriodStart`;
  - `openPlanChange` in `deferIfAwaitingAcceptance`;
  - `subscription_terms_for_invoice` in `termsForInvoice`.
- Each costs about the same as any other small request: the HTTP and PostgREST transaction overhead dominates. The lookup's server execution is 0.12–0.40 ms at p50 (§4.2).
- `observe_subscription` and `record_invoice_paid` are not slower on 7.4b. Their server-side additions (terms history, schedule handling) are not the cause.
- Four trips at about 1.8 ms p50 and 2.6 ms p95 each match the one-session shift (+6.5 ms p50, +8.2 to +8.8 ms p95). With eight sessions each trip's tail is about 6.7 ms, and four of them in sequence match +21 ms at p95.

---

## 6. Statistical analysis

**Sample sizes.** Option B has 1170 + 1170 samples per one-session scenario and 960 + 960 per 8-session scenario (series 2). Option A has 570–1170 paired increments per mode.

**Confidence of the Option B result.** Bootstrap of the pooled samples (2 000 resamples of each version independently; 2.5th and 97.5th percentiles of `p95(7.4b) − p95(7.4a)`):

| Scenario | Sessions | Added p95 (point) | 95 % interval | Relative 95 % interval |
|---|---|---:|---|---|
| Renewal | 1 | +8.20 | [+7.16, +9.33] | [+20.0 %, +26.1 %] |
| First sight | 1 | +8.84 | [+7.84, +9.99] | [+22.8 %, +29.1 %] |
| Renewal | 8 | +21.29 | [+18.49, +24.71] | [+26.9 %, +35.9 %] |
| First sight | 8 | +20.74 | [+18.30, +24.51] | [+27.2 %, +36.5 %] |

The intervals of the added p95 exclude 5 ms by a wide margin in every scenario, so the absolute failure is not a sampling artefact. The relative intervals straddle 25 % with one session and exclude it with eight.

**Round-to-round variation.**
- **Drift with data volume.** Absolute latencies rise from round 1 to round 3 in both versions (7.4a one-session renewal p50: 21.3, 26.7, 31.2 ms). Every run adds about 800–1 600 organisations to its twin, and both twins grow equally per round. Within each round the difference between versions is stable (one session +6.7 to +10.4 ms at p95). The alternating order puts 7.4b first in round 2, and the difference persists (+6.7 and +7.4 ms), so it is not an order effect.
- **Spread with 8 sessions.** The added p95 ranges from +9.6 to +34.8 ms across rounds. Contention on the 4-CPU host widens the tail. Every round is far above 5 ms.

**Option A pairing.** Pairing removes most of the shared noise. For the 8-session workload, the p95 of W_lookup minus the p95 of W_noop is 7.66 − 6.97 = 0.69 ms, but the p95 of the per-cycle increments is 4.86 ms. Subtracting percentiles would understate the tail of the increment by a factor of seven; this is why the authorisation required pairing.

**Single-run trace.** §5.5 is one run per version and mode. It is used to attribute the difference, which it does unambiguously by request count (9 against 13, deterministic). It is not used for any threshold.

---

## 7. D-R3-4 pass/fail

D-R3-4 limits are unchanged: relative p95 ≤ 25 % **and** added p95 ≤ 5 ms; both must hold.

| Measurement | Absolute (≤ 5 ms) | Relative (≤ 25 %) | Result |
|---|---|---|---|
| B: renewal, 1 session (pooled; r1, r2, r3) | +8.20 (+7.81, +6.74, +9.79): fail | +22.9 % (+31.0, +20.1, +25.7): pass pooled; fails r1 and r3 | **FAIL** |
| B: first sight, 1 session | +8.84 (+7.77, +7.44, +10.43): fail | +25.8 % (+32.0, +23.3, +28.4): fail | **FAIL** |
| B: renewal, 8 sessions | +21.29 (+18.38, +11.15, +34.83): fail | +31.0 % (+33.2, +14.9, +51.8): fail | **FAIL** |
| B: first sight, 8 sessions | +20.74 (+20.46, +9.59, +29.57): fail | +30.9 % (+38.9, +13.4, +44.6): fail | **FAIL** |
| A: W_inc, 8-session workload | 4.86 pooled (4.66, 4.47, **5.89**): passes pooled, fails one round | not applicable without an approved before-value: owner (§4.4) | reported; owner to decide |
| A: S_inc, 8-session workload | 2.59 pooled: pass | as above | reported |
| A: one-session and probe-only increments | ≤ 2.05: pass | as above | reported |

**Overall: FAIL** (Option B).

---

## 8. Failed attempts, anomalies and limitations

All attempts are listed, including those not used in the results.

1. **Option B setup, attempt 1: failed** with `INVALID_INPUT: price id for plan_starter`. The harness used `price_e2e_plan_starter`, but `sync_stripe_prices` accepts only `^price_[A-Za-z0-9]+$`. Fixed in the harness (`price_e2eStarter`); setup attempt 2 passed. No product change.
2. **Series 1: two failed runs.** 7.4b 8-session rounds 2 and 3 failed in the untimed P-1 purchased-credit part, before the measured phase. Six labelled diagnostic runs of 7.4b with 8 sessions (`diag1`–`diag6`, after the series; `diag1` passed, `diag2`–`diag6` with response bodies reported) reproduced it once, in `diag4`: `FORBIDDEN: platform admin required` from `admin_adjust_credits`.
   - **Cause:** the shared migration harness's `platformAdmin()` (`tests/migration/harness.ts`) caches the admin id lazily without caching the promise. When 8 sessions call it at once, a session can return another session's id before that id's `platform_admins` row is inserted.
   - This is a **test-harness race**, not a product defect: the product correctly refused an administrator that did not exist yet.
   - **Fix in the Option B harness only:** create the platform admin once before the sessions start. `harness.ts` was not changed (it is shared and outside this authorisation's scope). The same latent race exists in other harnesses that call it concurrently; it is recorded here for a separate test fix.
   - Both twins were then rebuilt from scratch so that the extra diagnostic runs (7.4b only) did not leave the twins unequal, and **series 2** ran 12 of 12 runs green on the first attempt.
   - Series 1 results are in §5.4. The diagnostic runs are excluded from all comparisons because they have no 7.4a counterpart.
3. **Wait-event labels (series 1 and 2).** The sampler meant to separate harness and PostgREST backends, but compared `application_name` case-sensitively. PostgREST reports `PostgREST 16.7`, so every active backend was labelled `harness`. The totals in §5.3 are valid (they cover all active client backends); the per-source split is not. Fixed for the trace runs (case-insensitive).
4. **Event-loop spike.** A maximum of 68.6 ms occurred in r3 one-session 7.4b, a single spike (p99 2.18 ms in that run). It has no material effect on that run's p95, which is consistent with the other rounds.
5. **Data growth across rounds.** Both versions slow from round 1 to round 3 (§6). Rounds are compared within themselves and pooled; the twins grew equally.
6. **Host saturation.** With 8 sessions the 4-CPU host is about 83–86 % busy, shared by Node, PostgREST and PostgreSQL. The 8-session tails are inflated by this, equally for both versions.
7. **Local transport.** Requests go straight to a local PostgREST, without the Supabase gateway or the Vercel-to-Frankfurt network (§3). Absolute values are local, and the cost per extra round trip in production is not measured. Because the failure is caused by the number of sequential round trips, a longer network round trip would make it larger, not smaller.
8. **Option A relative criterion.** Left to the owner (§4.4); not waived, no baseline invented.
9. **Option A** ran once (3 rounds within one process) on the first attempt. **The trace runs** (4) all passed.

Nothing prevented the complete webhook path from being measured. The measurement is complete and reliable for the purpose of D-R3-4.

---

## 9. Restrictions confirmation

| Restriction | Status |
|---|---|
| Application code, SQL, migrations, schema, product configuration | **Not modified.** Only two new test files (`dd28a30`) and this report |
| Feature switches | **Not changed.** `plan_changes`, `credit_rollover` and `signup_credits` off on both twins (checked by every measurement process) and on the local database afterwards |
| Option C or any other optimisation | **Not implemented**; §10 is a proposal only |
| Terms lookup rewrite, indexes, caching | **None** |
| D-R3-4 thresholds | **Unchanged** (≤ 25 % and ≤ 5 ms, both required) |
| Stripe API or Dashboard | **No call, no change**: `FakeStripe` only |
| Hosted database | **Not connected** |
| Deployment | **None** |
| E-mail | **None sent.** Billing notices are only queued as jobs in the local twins, as in every database test; no provider is configured |
| V1 | **Not run** |
| OD-2b / migration 3900 | **Not implemented** |
| Paid infrastructure or services | **None.** Local Docker containers only |
| Real customer or production data | **None.** Synthetic data only |

**Cleanup done:**
- the two PostgREST containers removed;
- the twins `m7_e2e_74a` and `m7_e2e_74b` dropped (teardown phase), along with the Option A throwaway database;
- the 7.4a worktree removed;
- scratch environment files (they held the local default configuration) deleted.

Only the template `m7_base` remains.

---

## 10. Recommendation and correction proposal

**Recommendation.** Stage 7.4b does not meet D-R3-4 on the invoice path, and should not be accepted on performance in its current form.

The failure is structural: four additional sequential round trips per `invoice.paid`. It is not caused by the terms lookup's SQL, which takes well under 1 ms on the server. Indexes, caching or a rewritten lookup would therefore not fix it, and are not proposed.

The proposal below is what the authorisation asked for when B fails. **Nothing in it is implemented or authorised.**

### 10.1 The exact failing measurement and evidence

- **Option B, series 2, §5.2 and §7.** Added p95 is +8.20 / +8.84 ms with one session and +21.29 / +20.74 ms with eight, all above 5 ms; relative +22.9 % to +31.0 %.
- **Bootstrap intervals (§6)** exclude 5 ms in every scenario.
- **Series 1 (§5.4)** agrees.
- **Trace (§5.5):** 9 requests per invoice on 7.4a, 13 on 7.4b.

### 10.2 The database calls responsible

Four PostgREST reads that 7.4b adds to `applyInvoicePaid` in `lib/payments/webhook.ts`:

| # | Call | Where | Function |
|---|---|---|---|
| R1 | `GET plan_change_requests?stripe_subscription_id=eq.…&status=eq.open` | `observeSubscription` (computes `scheduleParam` and the detach check) | `openPlanChange` |
| R2 | `rpc/product_for_stripe_price` per invoice line until a plan price is found (one call in every measured case) | `invoicePeriodStart` | |
| R3 | the same open-request read as R1, after `observe_subscription` (which may have accepted the request) | `deferIfAwaitingAcceptance` | `openPlanChange` |
| R4 | `rpc/subscription_terms_for_invoice` | `termsForInvoice` | |

Each costs one HTTP request and one PostgREST transaction (about 1.8 ms p50 locally). Their SQL work is negligible.

### 10.3 The smallest technically safe optimisation

**Two read-only SQL functions, each combining reads that are already made, so that 7.4b uses the same number of round trips as 7.4a (9).**

**C-1 `public.subscription_observation_context(p_org uuid, p_stripe_subscription_id text, p_price text) returns jsonb`**, called in `observeSubscription` instead of three separate requests:
- `product_for_stripe_price`;
- `live_subscription_conflict`;
- R1.

It returns:
- `product_key`, from the same expression as `product_for_stripe_price`;
- `conflict`, the same value as `live_subscription_conflict(p_org, p_stripe_subscription_id)` (the caller still ignores it for terminal statuses, as now);
- `stored`, the same test as `isStoredSubscription`, so that the conditional fourth read also disappears when it is needed;
- `open_request`: the same columns and the same filter as `openPlanChange`, or null.

The current order is kept: the reads precede `observe_subscription`. Net effect: 3 requests become 1 (7.4a had 2 here).

**C-2 `public.invoice_classification_context(p_org uuid, p_stripe_subscription_id text, p_line_prices text[], p_line_starts timestamptz[], p_fallback_start timestamptz) returns jsonb`**, called once after `observe_subscription`, instead of R2, R3 and R4. It returns:
- `period_start`: the same rule as `invoicePeriodStart`. It is the start of the first line whose price maps to an active `plan_` product; otherwise the first line's start; otherwise the fallback.
- `open_request`: the same read as R3, still **after** `observe_subscription`, so an acceptance made by that call is seen exactly as now. The 24-hour deferral decision stays in the application, unchanged, using `deps.now()`.
- `terms`: the body of `subscription_terms_for_invoice` for that period start, unchanged:
  - `null` when the subscription is unknown;
  - `FORBIDDEN` (`42501`) when it belongs to another organisation;
  - otherwise `app.subscription_terms_at(...)`, with the same greatest-`effective_from`-≤-start rule and the same fallbacks.

  The application keeps `?? fallback` (stored terms).

Net effect: 3 requests become 1. Total: 13 − 2 − 2 = **9**, as in 7.4a.

**Why not less.**
- **Removing only R3** by reusing R1's result is not safe as it stands: `observe_subscription` can accept the request between the two reads, and a stale read would wrongly defer. Making it safe needs the same SQL change as C-2.
- **An application-only change** that skips R2 when the line's price equals the subscription item's price saves at most one trip.
- With eight sessions each trip costs about 5 ms at p95. Removing one or two trips would not meet the 5 ms limit, so nothing smaller is expected to pass.

**What C-1 and C-2 do not do:**
- cache anything;
- add an index;
- change any write function, the credit ledger, the lock order or the classification rules;
- remove `product_for_stripe_price` or `subscription_terms_for_invoice`. Both stay for their other callers, and C-2 calls the same internal function `app.subscription_terms_at`, so no rule is duplicated.

### 10.4 Files and SQL objects that would change

| Area | Change |
|---|---|
| New migration (suggested `20261218003850_invoice_read_context.sql`; numbered below 3900, which stays reserved for OD-2b) | creates `public.subscription_observation_context` and `public.invoice_classification_context`: `language plpgsql stable security definer set search_path = ''`; `revoke all … from public, anon, authenticated`; `grant execute … to service_role` only. No table, column, index, trigger, policy or data change |
| New rollback `supabase/rollback/20261218003850_invoice_read_context.down.sql` | drops both functions |
| `lib/payments/webhook.ts` | `observeSubscription`: one C-1 call instead of `product_for_stripe_price`, `live_subscription_conflict`, `openPlanChange` (and `isStoredSubscription` when needed). `applyInvoicePaid`: one C-2 call instead of `invoicePeriodStart`, `deferIfAwaitingAcceptance`'s read and `termsForInvoice`. The deferral rule and `classifyInvoice` stay as they are |
| Other callers of `openPlanChange`, `product_for_stripe_price` and `subscription_terms_for_invoice` (sweep, resolver, other events) | unchanged |
| Tests | see §10.7 |
| Documents | `docs/database/schema.md` (two functions), `docs/billing/stripe.md` (invoice path), the 7.4b implementation report (performance section), CLAUDE.md §20 |

### 10.5 Migration and rollback requirements

- **Additive and read-only:** two new functions; no data migration; no backfill; no lock on any table beyond what a function definition takes.
- **Rollback.** Drop both functions after the application has been reverted to the separate calls. The rollback needs only an application-first ordering check: no deployed code may still call the functions. Because the functions hold no state, the rollback guard can be the usual existence check, like the 3700 and 3800 guards.
- **Static checks to extend:**
  - the default-privilege check (SEC-L5): no `PUBLIC EXECUTE`;
  - the permission matrix: execute for `service_role` only;
  - the `security definer` + `search_path = ''` check.
- **Authorisation.** It needs its own owner authorisation; the restriction "no hosted migration" stands. It must not be bundled with OD-2b / 3900.

### 10.6 Correctness and security implications

**Guarantees kept.** Each is listed with the mechanism that keeps it:

| Guarantee | How it is kept |
|---|---|
| Historical terms: greatest `effective_from` ≤ period start | C-2 calls the same `app.subscription_terms_at` |
| First-row and stored-terms fallbacks | first-row fallback inside `app.subscription_terms_at`, unchanged; stored-terms fallback in the application, unchanged |
| No use of the current product as a substitute | the terms row's `credit_product_id` is used, as now |
| Invoice classification | `classifyInvoice` unchanged, with the same inputs |
| 24-hour deferral window | rule unchanged in the application; the open-request read stays after `observe_subscription` |
| `FORBIDDEN` organisation isolation | same check and error code in C-2 |
| RLS and service-role restriction | both functions are service-role only |
| Append-only terms | no write |
| Locking, transactions, idempotency, credit ledger | untouched (read-only, no lock, no write function changed) |
| No caching | none |

**Behavioural difference.** The three reads in each group come from one statement snapshot instead of three. This is at least as consistent as before (no interleaving between them) and cannot weaken any check.

**Security.**
- Each function is `security definer` with an empty `search_path` and service-role-only execute, like the functions it replaces.
- C-1 exposes no more than the three reads it combines, to the same caller.
- C-2 keeps the organisation check before returning terms.
- It also keeps the open-request read keyed by subscription id, exactly as `openPlanChange` does today. Whether that read should also check the organisation is a separate question, not part of this proposal.

### 10.7 Focused regression tests

1. **Equivalence (database).** Over a fixture matrix, each new function returns exactly what the separate calls return. The matrix covers:
   - unknown subscription;
   - another organisation's subscription (`FORBIDDEN`);
   - no terms row before the period start (first-row fallback);
   - several terms rows with the boundary exactly equal to `effective_from`;
   - an inactive price, a non-plan price and multi-line invoices;
   - an open, accepted or withdrawn request, and no request;
   - terminal and live statuses, a duplicate live subscription, a stored and an unstored subscription.
2. **Webhook (existing 7.4b T-tests, re-run unchanged):**
   - regular renewal, first sight, fallback paths;
   - deferral at boundary − 1 s, boundary, and boundary + 24 h ± 1 s;
   - `in_transition`, the released-schedule evidence path, withdraw on detach;
   - duplicate `invoice.paid` (idempotency);
   - non-standard invoices, refunds and disputes after a plan change.
3. **Acceptance ordering.** An invoice processed in the same delivery that `observe_subscription` accepts a request is classified with the new terms and not deferred. This is the case a stale read would break.
4. **Static and permission checks:**
   - S-checks for both functions (`security definer`, `search_path`, no `PUBLIC`/`anon`/`authenticated` execute, `stable`);
   - the permission-matrix rows;
   - the rollback harness (apply, roll back, re-apply).
5. **Round-trip count.** The Option B harness in trace mode asserts 9 PostgREST requests per `invoice.paid` on the corrected 7.4b.
6. **Reconciliation.** `reconcile_balances()` and `reconcile_lots()` return 0 rows after the Option B workload, as here.

### 10.8 Expected improvement and how it will be verified

**Expected.** The corrected 7.4b uses 9 round trips, the same as 7.4a. The trace shows the remaining requests are not slower on 7.4b, so the added p95 should fall from +8 to +9 ms (one session) and about +21 ms (eight sessions) to the order of round-to-round noise. The combined functions do slightly more SQL work per call than each read alone: up to about 0.3 ms extra server time per call. This is an expectation, not a measurement; only the re-run decides.

**Verification.** Re-run this report's Option B unchanged (`tests/migration/perf-invoice-e2e.test.ts`):
- the same twins plan (7.4a at 3700 against corrected 7.4b);
- the same P-1 workload, 3 rounds alternating, one and eight sessions, renewal and first sight;
- both D-R3-4 limits unchanged and both required, per round and pooled, with failed rounds reported.

Also re-run:
- the trace mode (9 requests);
- the Option A harness (the lookup's own increment is not expected to change);
- the 7.4b database and webhook suites and the D-R3-4 22-measurement set, to confirm no regression elsewhere.

---

*End of report. No optimisation was implemented, no switch was changed, and Stage 7.4b is not accepted.*
