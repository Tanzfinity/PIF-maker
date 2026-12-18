# Milestone 7 — Stage 7.4b focused follow-up verification

**Status:** Evidence and documentation only. Stage 7.4b is **not accepted**. It awaits the owner's independent review and decision.
**Date:** 2026-12-18

**Headline results:**
- **The production-equivalent terms lookup FAILS the 5 ms added-latency limit at 8-session concurrent p95 (6.99 ms).** As instructed, I stopped there; nothing was optimised.
- The hourly rotating sweep gives only a **probabilistic** bound on selection, not a deterministic one.
- I found one recovery gap (F-FU-3): a dead resolver job is never retried and raises no plan-change alert.

## 1. HEAD commit

- **Measured code:** `f84d180` (`f84d180ec365862eddb4aa7c2fa63fd94553128d`).
  - This is the implementation as reviewed: `579fd45`, plus the local-only measurement harness `tests/migration/perf-terms-lookup.test.ts`.
  - The harness is committed separately in `f84d180` ("test(billing): stage 7.4b follow-up terms lookup measurement harness"). It changes no application code, SQL, migration or switch.
- **Report:** this document is committed on its own; its SHA is given in the hand-over.

## 2. Files inspected

**SQL**
- `supabase/migrations/20261217003800_plan_changes.sql`:
  - backfill (lines 262–266);
  - `app.subscription_terms_at`;
  - `subscription_terms_for_invoice`;
  - the first-sight block of `observe_subscription` (lines 975–990);
  - `sweep_plan_changes` (lines 860–898);
  - the postcondition (lines 1503–1510).
- `supabase/migrations/20261215000600_credit_functions.sql`: `sync_subscription`, the only `insert into public.subscriptions`.
- `supabase/migrations/20261217003700_subscription_change_safety.sql`: the 7.4a callers of `sync_subscription`.

**Application**
- `lib/payments/webhook.ts`:
  - `observeSubscription`, which calls the `observe_subscription` RPC;
  - `applyInvoicePaid`, `termsForInvoice`, `invoicePeriodStart`;
  - `enqueueResolve` (key `plan_change_resolve:<id>`) and `enqueueScheduleRelease` (key `schedule_release:<id>`).
- `lib/payments/plan-change-jobs.ts`: `planChangeSweep`.
- `lib/payments/plan-changes.ts`: `resolvePendingPlanChange`, `failClosed`, `releaseOwnedSchedule`.
- `lib/payments/jobs.ts`: `billingPlanChangeSweepHandler`, `enqueueHourlyPlanChangeSweep`.
- `app/api/cron/tick/route.ts`.

**Database (live local)**
- `public.enqueue_job` (`on conflict (idempotency_key) do nothing`; unique index `jobs_idempotency_key_key` over all statuses).
- `app.on_job_dead`: no `billing_*` branch.
- ACL of `public.sync_subscription`: `{postgres=X, service_role=X}`.

**Tests**
- `tests/migration/perf-rev3.test.ts` (the original P-1 harness).
- `tests/integration/db/plan-changes.test.ts`: T-15 and T-26.
- `tests/integration/db/plan-changes-db.test.ts`: T-26 database part.
- `tests/unit/migration-3800-static.test.ts`: the rotation check.

## 3. Methodology

### 3.1 Terms lookup

Harness `tests/migration/perf-terms-lookup.test.ts`, run once in full:
- **Database:** one throwaway database (`m7_perf_terms`), built from `m7_base` with the Stage 7.2 files, 3400–3700 and 3800 applied by the Supabase CLI. `plan_changes` was off before and after.
- **Methodology** (the same as the original P-1 run, `perf-rev3` with `M7_PERF_74B`):
  - 3 rounds; 400 single-session cycles; 8 sessions × 50 concurrent cycles; 10 warm-up cycles per session, not recorded;
  - each batch runs the purchased cycles, then the subscription cycles for every session in parallel (create the subscription, allocation through `record_invoice_paid`, timed lookup, generation hold), then expiry;
  - each timed call is the harness's service-role transaction (begin, role, claims, call, commit), exactly as for every D-R3-4 operation.
- **Two paths, in separate batches, alternating order per round:**
  - `first_sight` (production-equivalent): the subscription is created by `observe_subscription` with source `webhook`, which is what the webhook calls;
  - `fallback`: created by `sync_subscription` directly, as the original harness did.
- **Untimed precondition before every lookup:**
  - `first_sight`: exactly one `subscription_terms` row, source `initial`, with `effective_from` ≤ the lookup time;
  - `fallback`: no row.
- Every lookup returned `product_key = plan_monthly`.
- **Samples per path:** 1170 single and 960 concurrent, the same counts as the original measurement.
- **Evidence file:** `perf-7.4b-terms-lookup-by-path.json` (local `/tmp/m7-evidence`, not committed).
- **Difference from the original run:** the original timed the lookup on a database that was also running a twin comparison; here one database runs both paths. The purchased cycles are run but not timed.

### 3.2 Sweep

The script in Appendix A calls the **real** `public.sweep_plan_changes` once per simulated hour for 168 hours. It runs inside one transaction that is **rolled back**:
- synthetic rows are inserted with `session_replication_role = replica`, so the guard trigger and foreign keys do not fire; check constraints still apply;
- the eligible population also includes the rows already in the local test database;
- after the run I confirmed that no synthetic row remained (`count = 0`).

Appendix B checks how `enqueue_job` treats a key whose job is dead, also in a rolled-back transaction.

## 4. Production-path lookup results (`first_sight`)

| Mode | Samples | p50 (ms) | p95 (ms) | p99 (ms) | p95 ≤ 5 ms |
|---|---:|---:|---:|---:|---|
| Single session | 1170 | 1.01 | 1.77 | 2.40 | yes |
| 8 sessions concurrent | 960 | 2.83 | **6.99** | 9.64 | **no — FAILED** |

The production-equivalent path, with a valid initial terms row, **fails** the 5 ms added-latency limit at concurrent p95. As instructed:
- no application or SQL change was made;
- no optimisation was attempted;
- the measurement was not repeated.

Observations, offered as context and not as mitigation:
- **Same latency on both paths.** The first-sight path is no faster than the fallback path (6.99 vs 6.79 ms at p95, single run each). The extra fallback query is therefore not what drives the concurrent figure.
- **What the timed figure includes.** The function itself does two or three index lookups (§6). The timed figure also includes the harness's five-statement transaction and the contention of eight sessions running the full credit cycle. I did not separate these components, because that would need an extra measurement that was not requested.

**Historical evidence kept:** the original Stage 7.4b P-1 figure (concurrent p95 6.75 ms, p50 2.75, p99 9.25, fallback path) stays as recorded in `docs/reviews/milestone-7-stage-4b-implementation-report.md` §11.

## 5. Fallback-path results (`fallback`, defensive path, no terms row)

| Mode | Samples | p50 (ms) | p95 (ms) | p99 (ms) | p95 ≤ 5 ms |
|---|---:|---:|---:|---:|---|
| Single session | 1170 | 1.07 | 1.91 | 2.65 | yes |
| 8 sessions concurrent | 960 | 2.83 | **6.79** | 8.92 | **no** |

This reproduces the original measurement (6.75 ms) within 0.04 ms. In production this path is defensive only (see §8). It runs when a subscription has no terms row at all, and then reads the subscription's stored terms.

## 6. Index verification

**`EXPLAIN (ANALYZE)`** of the lookup's statements on the measured database (4,800 subscriptions, 2,400 terms rows):

| Statement | First-sight subscription | Fallback subscription |
|---|---|---|
| `subscriptions` by `stripe_subscription_id` | Index Scan `subscriptions_stripe_subscription_id_key`, 1 row | same |
| Terms in force (`subscription_id = … and effective_from <= …` order desc limit 1) | Index Scan Backward `subscription_terms_subscription_id_effective_from_key`, 1 row | same index, 0 rows |
| First row (`subscription_id = …` order by `effective_from` limit 1) | Index Scan `subscription_terms_subscription_id_effective_from_key` (not reached at run time: the first query found a row) | same index, 0 rows; then the subscription row by primary key |

**Statistics counters around 200 lookups** run in one transaction, with a 2.5 s settle before and after:
- **First-sight window:**
  - `subscription_terms_subscription_id_effective_from_key` +202;
  - `subscriptions_stripe_subscription_id_key` +204;
  - `credit_products_pkey` +203;
  - **sequential scans: 0** on `subscriptions`, `subscription_terms` and `credit_products`.

  This matches one terms lookup, one subscription lookup and one product lookup per call.
- **Fallback window:** also **0 sequential scans**.
  - The index counters were higher than the expected 400/200/200 (for example `subscription_terms_subscription_id_effective_from_key` +470).
  - Other counters that the lookup never touches also rose (`subscriptions_one_live_per_org` +939). That shows counters from the earlier measurement sessions were still being flushed into this window.
  - The fallback window's index deltas are therefore **not clean evidence**. Index use on that path rests on the `EXPLAIN` plans above.

## 7. Sweep fairness evidence

Implementation (`sweep_plan_changes`): the `pending` and `unreleased` lists are ordered by `md5(id::text || to_char(v_now at time zone 'UTC', 'YYYYMMDDHH24')), id limit 50`, and the `open` list by `effective_at, id limit 50`.

| Property | Evidence | Result |
|---|---|---|
| Deterministic within a UTC hour | Real function at 05:00:00 and 05:59:59 returned identical lists; a different session time zone (`Pacific/Kiritimati`) returned the same lists; 06:00 differed | **Established** |
| No duplicates in a batch | Every simulated batch: size = distinct ids (50/50) for both lists, 168 hours, both scenarios; the `id` tie-break makes the order total | **Established** |
| No duplicate processing across runs | Resolver and release jobs use fixed keys (`plan_change_resolve:<id>`, `schedule_release:<id>`), and `enqueue_job` is `on conflict do nothing`, so re-listing a row never creates a second job. Release confirmation and `reviewAndAlert` are idempotent (T-15, T-26). Rotation adds no duplicate side effect | **Established** |
| No starvation; bounded opportunity | Simulation results are in the table below. The bound is probabilistic only; there is no deterministic bound | **Probabilistic only** |
| Pending handling | Listing re-enqueues the resolver with the fixed key. Only a row with **no** resolver job gets one; see F-FU-3 for rows whose job is dead | Partly; see F-FU-3 |
| Unreleased handling | Each listed row is confirmed read-only, or gets a release job if none exists, or raises one review and alert if its job is dead (T-15). A job that ended with `review` has already alerted | **Established** (by code and T-15) |
| Retry and dead-letter | The sweep job has 3 attempts, a 45 s timeout, and a key per UTC hour. A retry in the same hour sees the same batch. Errors on one row are counted and the run continues (T-26) | **Established** |
| Staff alerts | Every stalled request is alerted once by object key (T-26). The alert query is `limit 100` with **no order**; see F-FU-4 | Gap; see F-FU-4 |
| Five-minute tick and hourly key | `enqueueHourlyPlanChangeSweep` keys `plan_change_sweep:YYYY-MM-DD:HH`; twelve ticks create one job (T-26). The ordering uses the **run time**, not the job's hour; see F-FU-5 | No conflict; see F-FU-5 |

**Simulation results** (real function, 168 hourly runs, synthetic rows):

| Scenario | List | Eligible rows | Synthetic rows listed | Median first hour | p99 first hour | Max first hour | Max gap between listings (h) |
|---|---|---:|---:|---:|---:|---:|---:|
| 60 + 60 | pending | 73 | 60/60 | 0 | 2 | 2 | 8 |
| 60 + 60 | unreleased | 107 | 60/60 | 1 | 10 | 10 | 15 |
| 500 + 500 | pending | 513 | 500/500 | 6 | 44 | 62 | 74 |
| 500 + 500 | unreleased | 547 | 500/500 | 7 | 48 | 111 | 81 |

**What this does and does not establish:**
- Every eligible row was listed at least once within the 168-hour window in both scenarios.
- **There is no deterministic bound.** Each hour's order is an independent pseudo-random permutation. The chance that a given row is missed in *k* consecutive hours is about (1 − 50/N)^k:
  - for N = 547, that is about 2.4 × 10⁻⁵ at 111 hours and about 1 × 10⁻⁷ at 168 hours;
  - the expected wait grows with N/50.
- The existing tests (T-15 loops up to 72 hours; T-26 database part loops up to 168 hours) show that particular rows are reached in their own runs. They do **not** establish a bound.
- **Missing for a deterministic fairness guarantee:** either an ordering that cycles through every eligible row (for example by last-listed time), or a test asserting a maximum wait for a population larger than 50. Neither exists.

## 8. Initial terms invariant analysis

**Where a subscription is first observed**
- Every Stripe path calls `observeSubscription`:
  - `customer.subscription.*` events;
  - `invoice.paid` and the non-standard invoice path (it observes first: "events may arrive in any order");
  - R-opt `checkSubscriptions`;
  - the sweep.
- `observeSubscription` calls the single RPC `observe_subscription`.
- **Application code never calls `sync_subscription`.** Searching `lib/` and `app/` finds no call; only tests call it.

**Where `sync_subscription` is called, and where the initial row is inserted**
- The only `insert into public.subscriptions` is inside `sync_subscription` (migration 0600).
- In 3800 it is called from `observe_subscription`:
  - at first sight (line 980): `lock_balance(org)` → `select … for update` (not found) → `sync_subscription` → **insert of the `initial` terms row** (line 985), in the same function;
  - on the later protected path (line 1056), for a subscription that already exists.

**Transactional safety**
- An RPC executes as one statement in one transaction. The subscription insert and the initial terms row commit together or not at all.
- If the call is interrupted, nothing is stored. The next event, invoice, R-opt check or sweep observes the subscription again as first sight. This is recoverable without manual action.
- Two concurrent first sights are serialised by `lock_balance(org)`. The second one finds the row and takes the existing-subscription path.

**Can a subscription be visible to invoice processing without its initial terms row?**
- **Not through the application.** `applyInvoicePaid` observes first. If nothing is stored it returns without a payment; otherwise the subscription row and its initial terms row were committed together.
- **The database does not enforce it.**
  - `sync_subscription` is still executable by `service_role` (ACL verified). Any service-role caller other than the application (scripts, staff tooling, tests) can create a subscription without a terms row. No constraint or trigger prevents this.
  - Such a subscription reads its stored terms through the fallback, which is correct while it has no plan change.
  - If it later gets a `plan_change` row, periods **before** that row would be classified with the plan-change terms ("before the first row, the first row"). This is the limitation already listed in the implementation report §14.

**Backfill coverage**
- The 3800 backfill inserts one `initial` row per subscription.
- The postcondition (lines 1506–1508) refuses the migration if any subscription lacks a row when it runs.
- **Residual window:** a subscription committed by a concurrent transaction using the **old** (3700) `observe_subscription`, after the postcondition statement but before the migration commits, would have no row. The migration takes no lock on `public.subscriptions`. The window is small (the end of one transaction), but it is not closed by the SQL.
- **Operational mitigation:** pause webhook delivery and the job worker while 3800 is applied. This is an operational step; it is not implemented or documented yet.
- Such a subscription would behave as in the previous point: correct until it gets a plan change.

## 9. Findings

| ID | Severity (proposed) | Finding |
|---|---|---|
| F-FU-1 | Blocking for D-R3-4 as written | The production-equivalent terms lookup fails the 5 ms added-latency limit at 8-session concurrent p95: **6.99 ms** (fallback path 6.79 ms; original 6.75 ms). The single-session p95 of 1.77 ms passes. Not optimised, pending a separate decision. |
| F-FU-2 | Medium | The rotating sweep gives only a probabilistic bound on selection (§7). A deterministic bound would need a different ordering or a fairness test; neither exists. This is a documented deviation from the specification's age ordering. |
| F-FU-3 | Medium | A `billing_plan_change_resolve` job that dies is never retried and raises no plan-change alert. Its key is permanent: `enqueue_job` returns the dead job (Appendix B: same id, one row, status `dead`), and `app.on_job_dead` has no billing branch. The request stays `pending` and blocks new requests for that subscription (`PROCESSING`). Only the generic `dead_24h` queue metric and `requeue_job` cover it. The sweep's re-enqueue for that row is a no-op. |
| F-FU-4 | Low | The sweep's stalled-alert query uses `limit 100` with no order. With more than 100 stalled requests, some may never be queued an alert e-mail job. The review itself is always recorded by `sweep_plan_changes`. |
| F-FU-5 | Low | The ordering uses the sweep's run time, not the job's hour. A sweep job running late (after a retry or a backlog) in the next hour lists that hour's batch, so one batch can be processed twice and another skipped. There is no duplicate side effect; it only weakens the fairness figures. |
| F-FU-6 | Low | The initial-terms invariant is enforced by the application path and the migration, not by the database. `sync_subscription` stays callable by `service_role`, and there is a small concurrency window between the 3800 postcondition and its commit (§8). |
| F-FU-7 | Low (test quality) | The T-26 assertion `runs.every((x) => x.errors === 0 \|\| x.errors > 0)` is always true. Overlapping sweeps are actually checked by the following assertions (status `stalled`, one stall audit, one review). |

None of these was fixed. Each needs a separate owner decision.

## 10. Confirmation of no changes

**No change was made to:**
- application code, SQL, migrations or schema;
- feature switches: `plan_changes`, `credit_rollover` and `signup_credits` stay **off**; `plan_changes` was confirmed off in the measured database;
- Stripe: no API call and no dashboard change.

**Not done:**
- no hosted migration and no deployment;
- no customer e-mail;
- no V1 run;
- no OD-2b work and no migration 3900.

**What was added or run:**
- **Committed:** the local-only measurement harness (`f84d180`) and this report.
- **Run in rolled-back transactions:** the simulation and the dead-key check. The throwaway measurement database was dropped after the run.

---

## Appendix A — sweep simulation (`sweep-sim.sql`, full text)

Run with:

```bash
psql "$LOCAL_DB" -v n_pending=60 -v n_unreleased=60 -v hours=168 -f sweep-sim.sql
```

and again with 500 and 500. It ends with `rollback`.

```sql
-- Stage 7.4b follow-up: fairness of the hourly rotating sweep, on the real sweep_plan_changes.
-- Runs in one transaction and ROLLS BACK: nothing persists. Synthetic rows are inserted with
-- session_replication_role = replica (guard trigger and foreign keys not fired); check constraints apply.
\set ON_ERROR_STOP on
begin;
set local session_replication_role = replica;
select set_config('sim.hours', :'hours', true);

create temp table sim (id uuid primary key, kind text, n int) on commit drop;

-- Scenario sizes: :n_pending pending rows (failed closed, older than 15 minutes) and :n_unreleased
-- unreleased owners (applied, release not confirmed). One subscription per row (unique indexes).
with p as (select id, kind from public.credit_products where key in ('plan_starter', 'plan_basic'))
insert into public.plan_change_requests (id, organisation_id, subscription_id, stripe_subscription_id,
  from_product_id, to_product_id, from_stripe_price_id, to_stripe_price_id, from_interval, to_interval,
  from_credits, to_credits, expected_fields, effective_at, expected_anchor, cutoff_at, stripe_schedule_id,
  schedule_owned_from, schedule_owned_until, status, requested_by, idempotency_key, requested_at)
select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'sub_sim_' || g,
  (select id from public.credit_products where key = 'plan_starter'),
  (select id from public.credit_products where key = 'plan_basic'),
  'price_a', 'price_b', 'month', 'month', 5, 10, '{product}',
  timestamptz '2027-06-01 00:00+00', timestamptz '2027-06-01 00:00+00', timestamptz '2027-05-31 23:00+00',
  case when g <= :n_pending then null else 'sub_sched_sim_' || g end,
  case when g <= :n_pending then null else timestamptz '2027-05-01 00:00+00' end,
  null,
  case when g <= :n_pending then 'pending' else 'applied' end,
  (select id from auth.users limit 1), gen_random_uuid(), timestamptz '2027-05-01 00:00+00'
from generate_series(1, :n_pending + :n_unreleased) g;

insert into sim (id, kind)
select id, case when status = 'pending' then 'pending' else 'unreleased' end
  from public.plan_change_requests where stripe_subscription_id like 'sub_sim_%';

-- Population actually eligible (synthetic plus any rows already in this database).
select 'eligible_pending' as what, count(*) from public.plan_change_requests
 where status = 'pending' and requested_at < timestamptz '2027-07-01 00:00+00' - interval '15 minutes'
union all
select 'eligible_unreleased', count(*) from public.plan_change_requests
 where schedule_owned_from is not null and schedule_owned_until is null and status not in ('pending', 'open');

-- One sweep per hour for :hours hours from 2027-07-01 00:00 UTC.
create temp table seen (hour int, kind text, id uuid) on commit drop;
create temp table batch (hour int, kind text, size int, distinct_ids int) on commit drop;
do $$
declare h int; r jsonb; t timestamptz;
begin
  for h in 0 .. current_setting('sim.hours')::int - 1 loop
    t := timestamptz '2027-07-01 00:00+00' + make_interval(hours => h);
    r := public.sweep_plan_changes(t);
    insert into seen select h, 'pending', x::uuid from jsonb_array_elements_text(r -> 'pending') x;
    insert into seen select h, 'unreleased', x::uuid from jsonb_array_elements_text(r -> 'unreleased') x;
    insert into batch select h, 'pending', jsonb_array_length(r -> 'pending'),
      (select count(distinct x) from jsonb_array_elements_text(r -> 'pending') x);
    insert into batch select h, 'unreleased', jsonb_array_length(r -> 'unreleased'),
      (select count(distinct x) from jsonb_array_elements_text(r -> 'unreleased') x);
  end loop;
end $$;

-- Batch sizes and duplicates within a batch.
select kind, min(size) as min_batch, max(size) as max_batch, bool_and(size = distinct_ids) as no_duplicates_in_batch
  from batch group by kind order by kind;

-- First hour each synthetic row was listed; rows never listed in the window.
select s.kind, count(*) as rows,
       count(f.first_hour) as listed_at_least_once,
       count(*) - count(f.first_hour) as never_listed,
       percentile_disc(0.5) within group (order by f.first_hour) as median_first_hour,
       percentile_disc(0.99) within group (order by f.first_hour) as p99_first_hour,
       max(f.first_hour) as max_first_hour,
       max(f.gap) as max_gap_hours_between_listings
  from sim s
  left join (select id, min(hour) as first_hour,
                    max(coalesce(next_h, current_setting('sim.hours')::int) - hour) as gap
               from (select id, hour, lead(hour) over (partition by id order by hour) as next_h from seen) z
              group by id) f on f.id = s.id
 group by s.kind order by s.kind;

-- Determinism within a UTC hour and independence of the session time zone.
do $$
declare a jsonb; b jsonb; c jsonb;
begin
  a := public.sweep_plan_changes(timestamptz '2027-07-02 05:00:00+00');
  b := public.sweep_plan_changes(timestamptz '2027-07-02 05:59:59+00');
  set local timezone = 'Pacific/Kiritimati';
  c := public.sweep_plan_changes(timestamptz '2027-07-02 05:30:00+00');
  raise notice 'same_hour_identical=% timezone_independent=% next_hour_differs=%',
    (a -> 'pending') = (b -> 'pending') and (a -> 'unreleased') = (b -> 'unreleased'),
    (a -> 'pending') = (c -> 'pending') and (a -> 'unreleased') = (c -> 'unreleased'),
    (a -> 'unreleased') <> (public.sweep_plan_changes(timestamptz '2027-07-02 06:00:00+00') -> 'unreleased');
end $$;

rollback;
```

## Appendix B — dead resolver key (`dead-key.sql`, full text)

Result: `same_job_returned = t`, `rows_for_key = 1`, `status = dead`.

```sql
-- Stage 7.4b follow-up: a resolver job key that already exists in a terminal state.
-- One transaction, ROLLED BACK.
\set ON_ERROR_STOP on
begin;
select set_config('role', 'service_role', true);
select public.enqueue_job('billing_plan_change_resolve', null, '{"request_id":"00000000-0000-0000-0000-0000000000aa"}',
  'plan_change_resolve:00000000-0000-0000-0000-0000000000aa', null, 3, 45) as first_id \gset
reset role;
update public.jobs set status = 'dead' where id = :'first_id';
select set_config('role', 'service_role', true);
select public.enqueue_job('billing_plan_change_resolve', null, '{"request_id":"00000000-0000-0000-0000-0000000000aa"}',
  'plan_change_resolve:00000000-0000-0000-0000-0000000000aa', null, 3, 45) as second_id \gset
reset role;
select :'first_id' = :'second_id' as same_job_returned,
       (select count(*) from public.jobs where idempotency_key = 'plan_change_resolve:00000000-0000-0000-0000-0000000000aa') as rows_for_key,
       (select status from public.jobs where id = :'first_id') as status;
rollback;
```
