# Milestone 7 — Stage 7.4b performance correction: technical specification

| | |
|---|---|
| Document | Technical specification (documentation only) |
| Version | 1.0 |
| Date | 2026-12-18 |
| Status | **Ready for independent review. Not approved. Implementation is NOT authorised.** |
| Authorisation | "AUTHORISATION — STAGE 7.4b PERFORMANCE CORRECTION SPECIFICATION (DOCUMENTATION ONLY)" |
| Branch | `claude/trusting-newton-z6kose`; HEAD at the time of writing `b09f42ed05a99005333febba31608339ba155b43` (equal to `origin`) |

Stage 7.4b remains **NOT ACCEPTED**. This document authorises no implementation, migration, deployment or production use. No application code, SQL, migration, rollback file, test or switch was changed to write it. All three switches (`plan_changes`, `credit_rollover`, `signup_credits`) stay **off**.

---

## Contents

- A. Executive summary and scope
- B. Current-state source analysis
- C. Exact database function designs (C-1, C-2)
- D. Behavioural equivalence and transaction semantics
- E. Security and permissions
- F. Migration and rollback design
- G. Application integration design
- H. Regression and acceptance tests
- I. Performance acceptance plan
- J. Risks and unresolved questions
- K. Implementation sequence (for a future, separately authorised stage)
- Appendix 1. Sources inspected
- Appendix 2. Request counts per path, before and after

---

## A. Executive summary and scope

### A.1 Measured facts

All figures are from `docs/reviews/milestone-7-stage-4b-performance-verification.md` (`b09f42e`).

- **Option B fails D-R3-4.** The full `handleStripeWebhook('invoice.paid')` path, 7.4a (migration 3700) against 7.4b (3800), fails both limits:

  | Sessions | Renewal: added p95 | First sight: added p95 | Relative |
  |---|---:|---:|---|
  | 1 | +8.20 ms | +8.84 ms | +22.9 % and +25.8 % |
  | 8 | +21.29 ms | +20.74 ms | +31.0 % and +30.9 % |

  The absolute limit fails in all 12 per-round comparisons (report §7). Bootstrap intervals of the added p95 exclude 5 ms in every scenario (report §6).
- **Root cause (trace, report §5.5).** 7.4a makes **9** sequential PostgREST requests per `invoice.paid`; 7.4b makes **13**. The four added requests are reads:

  | # | Read | Where |
  |---|---|---|
  | R1 | `GET plan_change_requests` (open request) | `observeSubscription` |
  | R2 | `rpc/product_for_stripe_price` | `invoicePeriodStart` |
  | R3 | `GET plan_change_requests` again | `deferIfAwaitingAcceptance` |
  | R4 | `rpc/subscription_terms_for_invoice` | `termsForInvoice` |

  Each costs about 1.8 ms at p50 and 2.5–2.8 ms at p95 with one session, and about 3 ms at p50 and 6.7 ms at p95 with eight. The server-side cost of `observe_subscription` and `record_invoice_paid` did not increase.
- **Option A.** The terms lookup's own paired increment under the 8-session workload is p95 4.86 ms pooled (rounds 4.66, 4.47, 5.89). The relative criterion for Option A is left to the owner (report §4.4). The SQL work of the lookup is small: server execution p95 ≤ 1.07 ms.

### A.2 Why the two-function design addresses it

The regression is the number of sequential HTTP and transaction round trips, not the SQL inside them. The design replaces groups of separate reads with one read-only function call each:

- **C-1** `public.subscription_observation_context` replaces three requests in `observeSubscription`: `product_for_stripe_price`, `live_subscription_conflict` and R1. When needed it also replaces `isStoredSubscription`.
- **C-2** `public.invoice_classification_context` replaces three requests after `observe_subscription`: R2, R3 and R4.

Net for `invoice.paid` on the regular path: 13 − 2 − 2 = **9 requests, the same as 7.4a** (Appendix 2).

I validated the approach against the source (§B, §D). It is technically correct under the conditions stated in §D.3. The main ones:
- C-2 must be a separate request issued after `observe_subscription` has returned;
- C-1 and C-2 call the existing functions rather than re-implementing their rules;
- the single-snapshot change removes interleavings but adds no new outcome.

### A.3 Expected, not measured

- That the corrected path's added p95 falls within both D-R3-4 limits is an **expectation**. Only the re-run of §I decides.
- The trace shows each removed request costs as much as any other small request. Removing four should therefore remove most of the measured difference. Residual differences are possible: the combined functions do a little more SQL work per call, and there is noise on a saturated host.
- **A lower request count alone is not acceptance.**

### A.4 What changes

| Item | Change |
|---|---|
| New migration `supabase/migrations/20261218003850_invoice_read_context.sql` | Two functions; grants and revokes; pre- and postconditions. Nothing else |
| New rollback `supabase/rollback/20261218003850_invoice_read_context.down.sql` | Drops the two functions after checks |
| `supabase/rollback/20261217003800_plan_changes.down.sql` | One added refusal check (decision **U-2**, §J.2), so that 3800 cannot be rolled back while the 3850 functions exist |
| `lib/payments/webhook.ts` | `observeSubscription`, `applyInvoicePaid`, `applyInvoiceFailed` and their helpers use C-1 and C-2 (§G) |
| Tests | Focused additions and re-runs (§H); the Option B harness twin list gains migration 3850 (§I) |
| Documents | `docs/database/schema.md`, `docs/billing/stripe.md`, an implementation report, a performance report, CLAUDE.md §20 |

### A.5 What must remain unchanged

Every guarantee in the authorisation's §5:
- historical terms selection (greatest `effective_from` ≤ period start), with the first-row and stored-terms fallbacks;
- no substitution of the current product;
- invoice classification (`classifyInvoice`);
- the 24-hour deferral window and acceptance ordering;
- organisation isolation (`FORBIDDEN` / `42501`);
- RLS and service-role restrictions;
- append-only terms;
- the credit ledger, locking, transactions and idempotency;
- refund and dispute handling;
- no caching.

Also unchanged:
- every existing SQL function body and signature, including `product_for_stripe_price`, `live_subscription_conflict`, `subscription_terms_for_invoice`, `app.subscription_terms_at` and `observe_subscription`;
- every table, column, index, trigger and policy;
- the D-R3-4 thresholds and the switches.

### A.6 Boundaries

**In scope:** the read paths named above, for every caller that shares them. Five callers share `observeSubscription`, and `invoice.payment_failed` shares the three invoice helpers (§B.2).

**Out of scope:**
- `billedProductKey` (the non-standard path, not measured; unchanged);
- `applyCheckoutSession`'s own `product_for_stripe_price` call;
- `applySchedule`'s read by schedule id;
- indexes, caching, any write function;
- OD-2b and migration 3900, which stays reserved;
- N10;
- every other open decision.

---

## B. Current-state source analysis

The source was read at HEAD `b09f42e`. `lib/` and `supabase/` are unchanged since the implementation baseline `579fd45` (`git diff --stat 579fd45 HEAD -- lib supabase` is empty).

### B.1 Application functions (`lib/payments/webhook.ts`)

| Function (line) | Signature | Database reads | Notes |
|---|---|---|---|
| `rpc` (60) | `rpc<T>(db, fn, args): Promise<T>` | one PostgREST `POST /rpc/<fn>` | Throws `Error("<fn>: <message>")` on error |
| `orgForCustomer` (176) | `(db, customer) → org or null` | `rpc/org_for_stripe_customer` | Unchanged by this specification |
| `openPlanChange` (366) | `(db, stripeSubscriptionId) → OpenPlanChange or null` | `GET plan_change_requests?select=id,organisation_id,stripe_schedule_id,to_stripe_price_id,effective_at&stripe_subscription_id=eq.<id>&status=eq.open` with `.maybeSingle()` | **Direct table read as `service_role`** (no SQL function). `maybeSingle` errors if more than one row; the error is thrown as `plan_change_requests: <message>` |
| `isStoredSubscription` (416) | `(db, stripeSubscriptionId) → boolean` | `GET subscriptions?select=id&stripe_subscription_id=eq.<id>` with `.maybeSingle()` | Direct table read as `service_role` |
| `observeSubscription` (426) | `(id, deps, ctx = NO_EVENT) → Observation` | see B.2 | Exported; five callers (B.2) |
| `billedProductKey` (615) | `(db, inv) → key or null` | `product_for_stripe_price` per non-negative priced line | Non-standard path only; **unchanged** |
| `invoicePeriodStart` (629) | `(db, inv) → number` (unix seconds) | `product_for_stripe_price` per priced line until a `plan_` key | Returns that line's `period.start`, else `lines[0]?.period.start ?? inv.period_start` |
| `termsForInvoice` (641) | `(deps, org, subId, periodStart, fallback) → StoredTerms` | `rpc/subscription_terms_for_invoice` with `p_period_start = isoFromUnix(periodStart)` | Returns `t ?? fallback` |
| `DEFERRAL_WINDOW_MS` (657) | `24 * 3600 * 1000` | — | OD-5 |
| `deferIfAwaitingAcceptance` (664) | `(deps, subId, periodStart) → void` | `openPlanChange` | Throws `PLAN_CHANGE_IN_TRANSITION: …` if `boundary <= periodStart * 1000` and `now < boundary + 24 h`, with `now = deps.now?.() ?? new Date()` |
| `applyInvoicePaid` (674) | `(id, deps, ctx) → Outcome` | see B.2 | `invoice.paid`, `invoice.payment_succeeded`, reconciliation |
| `applyInvoiceFailed` (768) | `(id, deps, ctx) → Outcome` | same helpers as `applyInvoicePaid` | `invoice.payment_failed` |

Types (lines 332–364):
- `StoredTerms`: `{product_key, stripe_price_id, amount_minor, currency, interval, credits_per_period}`;
- `Observation`: `{outcome, held, terms, inTransition?}`;
- `OpenPlanChange`: `{id, organisation_id, stripe_schedule_id, to_stripe_price_id, effective_at}`.

`isoFromUnix` (`lib/payments/stripe.ts:149`) is `new Date(s * 1000).toISOString()`, or null.

### B.2 Call paths and order

**`observeSubscription(id, deps, ctx)`** (lines 426–525), in order:

1. `retrieveSubscription` (Stripe).
2. `orgForCustomer`. Returns review if there is no organisation or the metadata organisation differs.
3. Items check: exactly one item with quantity 1, else review.
4. `found = product_for_stripe_price(item.price.id)`; `productKey = found` if it starts with `plan_`, else null.
5. If `!productKey && !isStoredSubscription(sub.id)`, return review `price is not one of our plans`. **The conflict and open-request reads are not made on this path.**
6. If the status is not terminal (`canceled`, `incomplete_expired`): `live_subscription_conflict(org, sub.id)`; if true, return review `DUPLICATE_SUBSCRIPTION`. **On terminal statuses this read is not made.**
7. `open = openPlanChange(sub.id)` (R1); `scheduleParam = liveSchedule`. If `open && !liveSchedule && item.price.id === open.to_stripe_price_id`, then `scheduleParam = releasedScheduleEvidence(deps, open, sub.id)` (Stripe read).
8. `observe_subscription(...)` (one transaction; may accept the open request; see B.3).
9. If `in_transition`, return `{held: true, terms, inTransition: true}`.
10. Detach check: if `open && scheduleParam !== open.stripe_schedule_id && item.current_period_start < unix(open.effective_at)`, then `withdraw_plan_change(...)`; if withdrawn, `enqueueScheduleRelease`.
11. Cancellation and ended e-mails; return the outcome.

**Callers of `observeSubscription`:**

| Caller | Event or job |
|---|---|
| `applySubscription` (527) | `customer.subscription.*` |
| `applyInvoicePaid` (681) | `invoice.paid` |
| `applyInvoiceFailed` (773) | `invoice.payment_failed` |
| `checkSubscriptions` (976) | R-opt daily job |
| `applySchedule` (1017) | `subscription_schedule.*` |
| `planChangeSweep` (`lib/payments/plan-change-jobs.ts:65`) | hourly sweep |

**`applyInvoicePaid`** (674–766):
1. `retrieveInvoice` (Stripe).
2. `observeSubscription(subId, …, source 'invoice')`; throws `PLAN_CHANGE_IN_TRANSITION` if `inTransition`; returns if `!o.terms`; alerts a review if needed.
3. `periodStart = invoicePeriodStart` (R2).
4. `deferIfAwaitingAcceptance(deps, subId, periodStart)` (R3).
5. `terms = termsForInvoice(..., o.terms)` (R4).
6. `classifyInvoice(inv, terms, o.held, taxMode)`.
7. On the regular path: `record_invoice_paid` (with `p_product_key = terms.product_key`), `link_payment_charge`, `queueBillingEmail`. On `CHANGE_PENDING` it falls through to the non-standard path: `billedProductKey`, `record_invoice_non_standard`, `link_payment_charge`, review.

**`applyInvoiceFailed`** (768–797): the same steps 2–5, then `record_payment_failed` and `queueBillingEmail('renewal_failed')`.

### B.3 SQL definitions

| Object | Source | Definition (summary of the exact text) | Permissions |
|---|---|---|---|
| `public.product_for_stripe_price(p_price text) returns text` | `20261215001700_billing_stripe.sql:74` | `language sql stable security definer set search_path = ''`; `select key from public.credit_products where stripe_price_id = p_price and active` | service_role only. 3400 and 3600 assert its text contains `active` and not `sellable` ("recognition must stay keyed on active only") |
| `public.live_subscription_conflict(p_org uuid, p_stripe_subscription_id text) returns boolean` | `…1700:455` | `language sql stable security definer set search_path = ''`; `select exists (select 1 from public.subscriptions where organisation_id = p_org and status not in ('canceled','incomplete_expired') and stripe_subscription_id <> p_stripe_subscription_id)` | revoke from public, anon, authenticated; grant service_role (`…1700:553–554`) |
| `app.subscription_terms_at(p_subscription uuid, p_ts timestamptz) returns public.subscription_terms` | `20261217003800_plan_changes.sql:285` | `plpgsql stable security definer set search_path = ''`. Returns the row with the greatest `effective_from <= p_ts`; else the first row by `effective_from`; else a row synthesised from `subscriptions` (stored terms) | Revoked from public, anon, authenticated **and service_role** (`…3800:1419–1430`) |
| `public.subscription_terms_for_invoice(p_org uuid, p_stripe_subscription_id text, p_period_start timestamptz) returns jsonb` | `…3800:309` | `plpgsql stable security definer set search_path = ''`. Finds the subscription by `stripe_subscription_id`; if not found, `null`; if `organisation_id <> p_org`, raises `FORBIDDEN: subscription belongs to another organisation` (`42501`). Then `t := app.subscription_terms_at(s.id, coalesce(p_period_start, s.current_period_start, s.entitlement_start))` and the product row `p` by `t.credit_product_id`. Returns `{product_key, stripe_price_id, amount_minor, currency, interval, credits_per_period, effective_from, source}` | service_role only; postcondition-checked by OID |
| `public.observe_subscription(…13 args…) returns jsonb` | `…3800:938` | `plpgsql security definer` (volatile). `app.lock_balance(p_org)`, then the subscription row `FOR UPDATE`. First sight inserts the initial terms row. Existing subscriptions: `FORBIDDEN` on organisation mismatch, then `app.try_accept_plan_change` (locks the open request `FOR UPDATE`; on acceptance updates the subscription, inserts the `plan_change` terms row with `effective_from = r.effective_at`, sets the request `applied`, enqueues the release job). Returns `{status: synced, held or in_transition, …, terms}` | service_role only |
| `public.plan_change_requests` | `…3800:84` | `stripe_subscription_id text not null`, copied from the subscription at insert (`…3800:480–485`). Status in {pending, open, superseded, withdrawn, applied, failed, stalled, closed}. Unique partial index `plan_change_requests_open_idx (subscription_id) where status = 'open'`; `plan_change_requests_status_idx (status, effective_at)`. **No index on `stripe_subscription_id`.** The guard trigger allows lifecycle columns only | RLS on; `select` granted to authenticated (owner and admin policy) and service_role; no customer writes |
| `public.subscription_terms` | `…3800:219` | Append-only (`app.reject_mutation` before update or delete; no truncate). `unique (subscription_id, effective_from)`; FK `(subscription_id, organisation_id) → subscriptions (id, organisation_id)` | as above |
| `public.subscriptions` | `20261215000400_billing_operations.sql:21` | `stripe_subscription_id text not null unique`; `unique (id, organisation_id)`; unique partial index `subscriptions_one_live_per_org (organisation_id) where status not in ('canceled','incomplete_expired')` | `grant all on all tables in schema public to service_role` (`…0500_access_control.sql:14`) |
| `public.credit_products` | `…0400:13` | `stripe_price_id text unique` | |

**Transaction boundaries.** Each PostgREST request is one transaction, and PostgREST commits before it responds. Today R1, R2, R3, R4, `product_for_stripe_price` (observation), `live_subscription_conflict` and `isStoredSubscription` are each their own READ COMMITTED transaction with their own snapshot. `observe_subscription` is one transaction holding the balance lock and the subscription row lock until it commits.

**Privilege context.** PostgREST runs requests as `service_role`. `openPlanChange` and `isStoredSubscription` read the tables directly as `service_role`. They return rows although `plan_change_requests` has RLS enabled with policies only for `authenticated`. This is existing behaviour, exercised by the T-tests, and it shows `service_role` bypasses RLS in this stack.

### B.4 Existing tests that cover these paths

| File | Relevant cases |
|---|---|
| `tests/integration/db/plan-changes.test.ts` | T-1/T-3, T-2, T-2b (deferral), T-25 (event in transition), T-4/T-5/T-6 (fail closed), T-7 (delayed old-period invoice), T-8, T-9, T-9b, T-17 (failed renewal), T-10 to T-15 (schedule events, concurrency, release), T-16/T-16b (refunds and disputes), T-18 (R-opt and step E evidence), T-19 to T-22, T-24, T-26 |
| `tests/integration/db/plan-changes-db.test.ts` | acceptance (A1, A2, H-1, T-11), terms by period (A3), P12 hooks, sweep, security (RLS, S-5/S-6) |
| `tests/integration/db/billing.test.ts` | subscriptions (invoice before events, annual, duplicate live subscription, amount mismatch), refunds and disputes (out-of-order paid invoice), reconciliation, retirement and tiers |
| `tests/integration/db/subscription-changes.test.ts` | 7.4a holds, non-standard invoices, R-opt |
| `tests/migration/stage74b.test.ts` | 3800 apply, backfill, preconditions, rollback (M-2) |
| `tests/unit/migration-3800-static.test.ts` | S-1, S-2, S-4 to S-6 static, rollback static |
| `tests/unit/migration-3400-static.test.ts` | recognition keyed on `active` only |
| `tests/migration/perf-rev3.test.ts` | the D-R3-4 22-measurement set |
| `tests/migration/perf-invoice-e2e.test.ts`, `tests/migration/perf-terms-paired.test.ts` | Options B and A (`dd28a30`) |

---

## C. Exact database function designs

Common to both functions:
- `language plpgsql`, `stable`, **`security invoker`** (justified in §E.1), `set search_path = ''`, every object schema-qualified.
- Neither writes, locks or raises except as stated. Neither caches.
- Both call the existing functions for every rule they combine, so that no rule is restated: `product_for_stripe_price`, `live_subscription_conflict` and `subscription_terms_for_invoice`. The open-request read is the one query that has no function today. It is written identically in both (a static test compares the two texts; §H T-15).

### C.1 C-1 `public.subscription_observation_context`

```sql
create function public.subscription_observation_context(
  p_org uuid, p_stripe_subscription_id text, p_price text
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_open jsonb;
  v_open_count integer;
begin
  if p_org is null or p_stripe_subscription_id is null or p_price is null then
    raise exception 'INVALID_INPUT: organisation, subscription and price are required' using errcode = '22023';
  end if;
  -- Exactly the read of openPlanChange (lib/payments/webhook.ts): same table, columns and filter.
  select count(*)::int,
         (array_agg(jsonb_build_object('id', r.id, 'organisation_id', r.organisation_id,
            'stripe_schedule_id', r.stripe_schedule_id, 'to_stripe_price_id', r.to_stripe_price_id,
            'effective_at', r.effective_at)))[1]
    into v_open_count, v_open
    from public.plan_change_requests r
   where r.stripe_subscription_id = p_stripe_subscription_id and r.status = 'open';
  return jsonb_build_object(
    'product_key', public.product_for_stripe_price(p_price),
    'stored', exists (select 1 from public.subscriptions s
                       where s.stripe_subscription_id = p_stripe_subscription_id),
    'conflict', public.live_subscription_conflict(p_org, p_stripe_subscription_id),
    'open_request', case when v_open_count = 1 then v_open end,
    'open_request_count', v_open_count);
end;
$$;
```

| Aspect | Contract |
|---|---|
| Inputs | `p_org uuid` (the organisation attributed in step 2, never null at the call site); `p_stripe_subscription_id text` (Stripe id, not null); `p_price text` (the item's price id, not null) |
| Return | `jsonb`, never null, always with these keys: |
| `product_key` | `text` or `null`: exactly `public.product_for_stripe_price(p_price)` (the active product's key for that price, `plan_…`, `credits_…` or other; null if none) |
| `stored` | `boolean`: whether a `subscriptions` row has this `stripe_subscription_id` (the `isStoredSubscription` test) |
| `conflict` | `boolean`: exactly `public.live_subscription_conflict(p_org, p_stripe_subscription_id)` |
| `open_request` | `null`, or `{id uuid, organisation_id uuid, stripe_schedule_id text or null, to_stripe_price_id text, effective_at timestamptz (JSON string)}` when exactly one open request matches |
| `open_request_count` | `integer ≥ 0`: the number of matching open requests. The caller reproduces `maybeSingle`'s error when it is greater than 1 (§G) |
| Errors | `INVALID_INPUT` (`22023`) on a null input (unreachable from the caller). Otherwise only errors of the called functions; they raise none on these inputs |
| Organisation checks | None added. `p_org` is used only for `conflict`, which returns a boolean and no data of another organisation. The open-request and stored reads are keyed by Stripe id without an organisation filter, **exactly as today** (U-6) |
| Dependencies | `public.product_for_stripe_price(text)`, `public.live_subscription_conflict(uuid, text)`, `public.plan_change_requests`, `public.subscriptions` |
| Volatility | `stable`: every query uses the snapshot of the calling statement (§D.1) |

**Expected plans** (from the source definitions; to be confirmed with `EXPLAIN (ANALYZE)` in the implementation stage, §K step 3):
- `product_for_stripe_price`: an index scan on the unique index of `credit_products.stripe_price_id`.
- `stored`: an index scan on the unique index of `subscriptions.stripe_subscription_id`.
- `conflict`: an index scan on `subscriptions_one_live_per_org (organisation_id)`.
- The open-request read: no index exists on `plan_change_requests.stripe_subscription_id`, so it is the **same plan as today's R1**: a scan of `plan_change_requests_status_idx` for `status = 'open'` with a filter, or a sequential scan on a small table. Its cost grows with the number of open requests in the whole system. This is pre-existing and not changed here (no index; R-9).

**Expected server cost:** a few index probes, of the order of 0.1–0.3 ms at p50 on the local host. This is an expectation, measured in §I.

### C.2 C-2 `public.invoice_classification_context`

```sql
create function public.invoice_classification_context(
  p_org uuid, p_stripe_subscription_id text,
  p_line_prices text[], p_line_starts timestamptz[], p_fallback_start timestamptz
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_n integer := coalesce(cardinality(p_line_starts), 0);
  v_line integer;
  v_key text;
  v_start timestamptz;
  v_open jsonb;
  v_open_count integer;
begin
  if p_org is null or p_stripe_subscription_id is null or p_fallback_start is null
     or coalesce(cardinality(p_line_prices), 0) <> v_n
     or (v_n > 0 and array_position(p_line_starts, null) is not null) then
    raise exception 'INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required'
      using errcode = '22023';
  end if;
  -- invoicePeriodStart: the first line, in invoice order, whose price maps to an active plan_ product.
  for i in 1 .. v_n loop
    continue when p_line_prices[i] is null or p_line_prices[i] = '';
    v_key := public.product_for_stripe_price(p_line_prices[i]);
    if v_key is not null and starts_with(v_key, 'plan_') then
      v_line := i;
      exit;
    end if;
  end loop;
  v_start := case when v_line is null then p_fallback_start else p_line_starts[v_line] end;
  -- Exactly the read of openPlanChange; identical text to C-1 (static test T-15).
  select count(*)::int,
         (array_agg(jsonb_build_object('id', r.id, 'organisation_id', r.organisation_id,
            'stripe_schedule_id', r.stripe_schedule_id, 'to_stripe_price_id', r.to_stripe_price_id,
            'effective_at', r.effective_at)))[1]
    into v_open_count, v_open
    from public.plan_change_requests r
   where r.stripe_subscription_id = p_stripe_subscription_id and r.status = 'open';
  return jsonb_build_object(
    'period_line', v_line,
    'period_start', v_start,
    'open_request', case when v_open_count = 1 then v_open end,
    'open_request_count', v_open_count,
    'terms', public.subscription_terms_for_invoice(p_org, p_stripe_subscription_id, v_start));
end;
$$;
```

| Aspect | Contract |
|---|---|
| Inputs | `p_org uuid` (from the observation); `p_stripe_subscription_id text`; `p_line_prices text[]` (one element per invoice line, **in invoice order**, the line's price id or `null` for a line without a price); `p_line_starts timestamptz[]` (aligned, each line's `period.start`, no null); `p_fallback_start timestamptz` = `isoFromUnix(lines[0]?.period.start ?? inv.period_start)` |
| Return | `jsonb`, never null, always with these keys: |
| `period_line` | `integer` (1-based index of the chosen line) or `null` (fallback used). The application maps it back to its own unix value, so no timestamp is converted twice (§G.3) |
| `period_start` | `timestamptz`: the start used for the terms (for diagnostics and the equivalence tests) |
| `open_request`, `open_request_count` | as C-1 |
| `terms` | exactly `public.subscription_terms_for_invoice(p_org, p_stripe_subscription_id, period_start)`: `null` for an unknown subscription, else `{product_key, stripe_price_id, amount_minor, currency, interval, credits_per_period, effective_from, source}` |
| Errors | `INVALID_INPUT` (`22023`) on invalid input (unreachable from the caller). **`FORBIDDEN: subscription belongs to another organisation` (`42501`)**, raised by the called function, unchanged, with no data returned |
| Organisation checks | Those of `subscription_terms_for_invoice`, unchanged. The open-request read is keyed by Stripe id, as today (U-6) |
| Rules preserved | `starts_with(v_key, 'plan_')` equals JavaScript `key.startsWith('plan_')`. **`LIKE 'plan_%'` must not be used:** `_` is a wildcard there. Empty and null prices are skipped (JavaScript `if (!price) continue`). The loop stops at the first match, as in `invoicePeriodStart` |
| Dependencies | `public.product_for_stripe_price(text)`, `public.subscription_terms_for_invoice(uuid, text, timestamptz)` (and through it `app.subscription_terms_at`, executed with the callee's definer rights), `public.plan_change_requests` |
| Volatility | `stable` (§D.1) |

**Expected plans:**
- per line: as C-1's `product_for_stripe_price` (in every measured case one line, one call);
- the open-request read: as C-1;
- the terms: as diagnosed in `1cbd27d`:
  - the unique index on `subscriptions.stripe_subscription_id`;
  - the unique index `(subscription_id, effective_from)` of `subscription_terms`, for the greatest `effective_from <= p_ts`;
  - the `credit_products` primary key.

**Expected server cost:** the terms lookup's own server execution (Option A: p50 0.12–0.40 ms, p95 ≤ 1.07 ms), plus one or two index probes. This is an expectation, measured in §I.

---

## D. Behavioural equivalence and transaction semantics

### D.1 Snapshots

- **Today:** each of the combined reads is a separate PostgREST transaction with its own READ COMMITTED snapshot. Commits by other sessions between those requests can be observed by the later ones.
- **After:**
  - C-1 is one transaction. Because C-1 is `stable`, all its queries, and those of the `stable` functions it calls, use the snapshot of the calling statement.
  - The same holds for C-2.

**Equivalence argument.**
- Every read in C-1 and C-2 is side-effect free and lock-free, so their relative order inside one function has no effect.
- One snapshot is identical to the old sequence of reads in the case where no other transaction committed between those reads.
- That case was always possible, so **every outcome of the new code is an outcome the old code could produce**. The change only removes interleavings in which a concurrent commit landed between two of the reads; it adds no behaviour.
- The order of the logically dependent steps (reads, Stripe reads, `observe_subscription`, the deferral decision, the writes) is unchanged (§D.2).

**Assumption A-1:** PostgREST requests run on the primary database. No read replica is configured, and today's code makes the same assumption.

### D.2 Ordering that must be kept (normative)

1. **C-1 is called where R1 and the two preceding reads are called today:** after attribution and the items check, before `releasedScheduleEvidence` and `observe_subscription`. The early returns keep their order. The application evaluates `productKey`/`stored`, then `conflict` (non-terminal only), then the open request, exactly as steps 5–7 in §B.2.
2. **C-2 is a separate request issued only after the `observe_subscription` request has returned.** PostgREST commits before responding, so an acceptance made by that call is committed and visible to C-2's snapshot.

   C-2 must never be:
   - combined with `observe_subscription`;
   - issued in parallel with it;
   - replaced by C-1's earlier `open_request` result.

   (A stale read would miss an acceptance and wrongly defer; §D.3 item 2.)
3. The deferral decision stays in the application, after C-2, with `deps.now()`. No time is evaluated in SQL.

### D.3 Case analysis

| # | Case | Today | With C-1 and C-2 | Equivalent? |
|---|---|---|---|---|
| 1 | Observation and invoice ordering | R1 before `observe_subscription`; R2, R3 and R4 after | C-1 at R1's place; C-2 after `observe_subscription` (§D.2) | Yes |
| 2 | Open request accepted during `observe_subscription` | R3 (new transaction) sees `applied`; no open request; no deferral; R4 reads the new `plan_change` terms row for the new period | C-2 (new transaction, after commit) sees the same; `terms` from the same function | Yes. Covered by T-1/T-2 and new H T-10 |
| 3 | Newly accepted request seen by the invoice read | as row 2 | as row 2; C-1's earlier `open_request` is **not** reused | Yes |
| 4 | 24-hour deferral boundary | `boundary <= periodStart*1000 && now < boundary + 24 h` (application) | Same expression, same inputs. `periodStart` comes from the line chosen by the same rule (via `period_line`); `boundary` from `open_request.effective_at`, the same column and JSON form (PostgREST and `jsonb` both serialise `timestamptz` with `to_json`) | Yes. Boundary tests H T-11 |
| 5 | `in_transition` | `observeSubscription` returns `inTransition`; `applyInvoicePaid` throws before R2 | C-2 is not called; the same throw | Yes |
| 6 | Released-schedule evidence (step E) | uses R1's row | uses C-1's `open_request`, the same columns | Yes. T-18 |
| 7 | Detach and cancellation | uses R1's `open` after `observe_subscription` | uses C-1's `open`, the same object, the same point | Yes. T-12, T-14 |
| 8 | Duplicate webhook deliveries | `begin_stripe_event` returns `duplicate` before any read | unchanged | Yes |
| 9 | Unknown subscription | `observe_subscription` first sight creates it (plan price), or review (no plan, not stored) before R2. R4 returning `null` would fall back to `o.terms` | `stored=false`, the same early review; C-2 `terms = null` → `o.terms` | Yes |
| 10 | Another organisation's subscription | `observe_subscription` raises `FORBIDDEN` first; R4 would raise `FORBIDDEN` | the same. C-2 raises the same error from the same function | Yes, with one note below |
| 11 | Missing historical terms | `app.subscription_terms_at` falls back to the first row, then stored terms; the application falls back to `o.terms` on `null` | the same function, the same application fallback | Yes |
| 12 | Several terms rows | the greatest `effective_from <= period start` | the same function and input | Yes |
| 13 | `effective_from` exactly at the period start | `<=` includes it | the same | Yes. H T-6 |
| 14 | Inactive and non-plan prices | `product_for_stripe_price` keys on `active`; non-`plan_` keys are ignored | the same function; `starts_with` | Yes. H T-7 |
| 15 | Multi-line invoices | the first priced line with a plan key, in order; else line 1; else the invoice period | the same loop, order and stop; the fallback is computed by the application, as today | Yes. H T-8 |
| 16 | Terminal statuses | no conflict read | conflict computed but **ignored** by the application for terminal statuses | Yes (read-only; no effect) |

**Note on row 10 (error precedence).** Today the deferral check (R3) runs before the terms lookup (R4). If an invoice both should defer and belonged to another organisation, the recorded error would be `PLAN_CHANGE_IN_TRANSITION`. With C-2, `FORBIDDEN` is raised inside C-2, before the application's deferral check.

This combination is **unreachable**:
- C-2 runs only after `observe_subscription` succeeded for the same `p_org`. It raises `FORBIDDEN` for an existing subscription of another organisation, and inserts first-sight subscriptions with `p_org`.
- `subscriptions.organisation_id` cannot change afterwards while terms rows reference `(id, organisation_id)`. The FK has no `ON UPDATE` action, and every subscription has a terms row since 3800 (backfill and first-sight insert; postcondition `initial terms missing`).

Both outcomes are an HTTP 500 with nothing recorded and no data disclosed. The only difference would be the error text stored on the Stripe event. This is recorded as R-4.

**Note on unconditional reads.** C-1 computes `stored`, `conflict` and the open request even on paths where today one or more of them is not read:
- the not-stored, non-plan review (step 5);
- terminal statuses (step 6);
- the duplicate-subscription review.

They are read-only, cannot raise on these inputs, and the application ignores them on those paths, so there is no observable effect.

**One exception, handled.** Today `openPlanChange` raises if more than one open request matches, but only on paths that reach step 7. C-1 returns the count instead, and the application raises at step 7 only. The early-return paths therefore keep returning their review (§G.2).

More than one match is prevented by the existing invariants:
- the unique open index on `subscription_id`;
- `stripe_subscription_id` copied from the subscription and immutable under the guard;
- `subscriptions.stripe_subscription_id` unique.

The error text would differ (R-4).

### D.4 Concurrency and isolation assumptions

- **A-1:** primary only (D.1).
- **A-2:** PostgREST commits a request's transaction before returning its response. This is the existing behaviour on which today's R3-after-acceptance ordering already relies.
- **A-3:** acceptance (`app.try_accept_plan_change`) runs only inside `observe_subscription`, under the balance and subscription locks. C-1 and C-2 take no lock, so they cannot deadlock with it or delay it.
- **A-4:** a request opened or withdrawn by another session between C-1 and C-2 is seen by C-2, as R3 would see it today. Between C-2's single snapshot and the writes, the existing defences are unchanged:
  - `record_invoice_paid` raises `CHANGE_PENDING` under its own locks;
  - acceptance is idempotent (T-11).

No guarantee depends on the reads being in one transaction with the writes. This is the case today as well.

---

## E. Security and permissions

### E.1 Security invoker, not definer

SECURITY DEFINER is not required:

- The two direct table reads (R1 and `isStoredSubscription`) run today as `service_role` through PostgREST, with `service_role`'s privileges and RLS bypass. A SECURITY INVOKER function called by `service_role` reads them with exactly the same rights. Definer rights would raise them to the function owner's.
- The three combined functions (`product_for_stripe_price`, `live_subscription_conflict`, `subscription_terms_for_invoice`) are already SECURITY DEFINER and executable by `service_role`. Called from an invoker function, they keep their own definer semantics, including `subscription_terms_for_invoice`'s use of `app.subscription_terms_at`, which `service_role` cannot execute directly.
- Invoker rights mean neither function can do anything its caller could not already do with the separate requests. This is the least-privilege choice and needs no new grant on any `app.` function.

The migration's postcondition asserts `prosecdef = false` for both (F.3).

### E.2 Required properties

| Requirement | How it is met |
|---|---|
| Empty `search_path` | `set search_path = ''` on both; every reference schema-qualified (`public.…`), as in C.1 and C.2 |
| Revocation | `revoke all on function … from public, anon, authenticated;` for each exact signature (the default privileges already remove PUBLIC execute, SEC-L5; revoked explicitly, as in 3800) |
| Grant | `grant execute on function … to service_role;` only |
| Organisation validation | unchanged: `FORBIDDEN` / `42501` from `subscription_terms_for_invoice` (C-2) and from `observe_subscription` (unchanged). No new disclosure: C-1 returns a boolean for the organisation-scoped `conflict` and, keyed by Stripe id, exactly what `service_role` reads today |
| RLS | no policy, table grant or role attribute changes. Customer roles cannot execute either function; if they could, invoker rights would still subject them to RLS |
| Error behaviour | the called functions' errors pass through unchanged (`FORBIDDEN` `42501`, `INVALID_INPUT` `22023`). The application's `rpc` wrapper prefixes the function name, as for every call |
| Logging | no document or payload content in errors, as today |

### E.3 Static permission tests

See §H T-15:
- exactly one signature per name;
- no PUBLIC entry in the ACL (`aclexplode`);
- `has_function_privilege` false for `anon` and `authenticated` and true for `service_role`, by OID;
- `prosecdef = false`, `provolatile = 's'`, `proconfig` containing `search_path=""`;
- neither body contains `sellable`, `insert`, `update`, `delete`, `for update` or `perform public.` calls to write functions;
- the open-request query text is identical in both bodies.

---

## F. Migration and rollback design

### F.1 Migration `supabase/migrations/20261218003850_invoice_read_context.sql`

**Additive. One transaction** (the CLI's implicit transaction).

**Preconditions** (a `do` block; raise `M7_4B_PERF_PRECONDITION: …` and change nothing):
- `to_regprocedure('public.subscription_terms_for_invoice(uuid, text, timestamptz)')`, `public.product_for_stripe_price(text)`, `public.live_subscription_conflict(uuid, text)` and `to_regclass('public.plan_change_requests')` exist (3800 applied);
- neither new function exists;
- `plan_changes`, `credit_rollover` and `signup_credits` are off.

**Body:**
1. `create function` C-1 and C-2 exactly as in §C (plain `create`, never `or replace`).
2. For each exact signature, `revoke all … from public, anon, authenticated` and `grant execute … to service_role`.

**Postconditions** (raise `M7_4B_PERF_POSTCONDITION: …`):
- one signature per name, with the exact argument lists `uuid, text, text` and `uuid, text, text[], timestamp with time zone[], timestamp with time zone`;
- the ACL and privilege checks of §E.3;
- `prosecdef = false`; `provolatile = 's'`; `search_path` empty;
- the three switches still off;
- `md5(pg_get_functiondef(...))` of `product_for_stripe_price`, `live_subscription_conflict`, `subscription_terms_for_invoice`, `app.subscription_terms_at` and `observe_subscription` equal to values recorded **before** the body (captured in the precondition block into a temporary setting): no existing function changed.

**Verified expectation:** no table, column, index, trigger, policy, credit-ledger or data change. The migration test (H T-16) compares the full catalogue before and after, as `stage74b.test.ts` does for 3800, and asserts that the only difference is the two functions and their ACLs.

### F.2 Rollback `supabase/rollback/20261218003850_invoice_read_context.down.sql`

**Ordering: application first.** The application version without C-1 and C-2 calls must be deployed before the rollback. The functions hold no state, so nothing is lost by dropping them.

**Precondition (operational).** The database cannot detect which application version is deployed, so this is a release-checklist item recorded in the implementation report. A rollback with the new application still deployed makes webhooks fail with 500 (Stripe retries; nothing is recorded or lost). It does not corrupt anything.

**Checks** (raise `M7_4B_PERF_ROLLBACK_CHECK_FAILED: …` and change nothing):
- both exact signatures exist. If they do not, the state is unexpected and the rollback refuses; it never uses `drop … if exists`;
- the 3800 objects still exist. If they do not, 3800 was rolled back first, which the U-2 guard prevents; refuse.

**Body:** `drop function public.subscription_observation_context(uuid, text, text);` and `drop function public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz);` (exact signatures, no `cascade`).

**Postcondition:** both absent. The md5 values of the five existing functions are unchanged, and the switches are off.

**Re-application:** apply 3850, roll back, re-apply. The equivalence tests (H T-1) pass after re-application.

**Rollback applied as a migration.** In the test harness, following the `stage74b.test.ts` convention (`20261217003801_rollback_3800.sql`), the rollback is applied as `20261218003851_rollback_3850.sql`. **No number in the 3900 range is used.**

### F.3 Interaction with the 3800 rollback (decision U-2)

`supabase/rollback/20261217003800_plan_changes.down.sql` drops the following without `cascade`:
- `public.subscription_terms_for_invoice` (line 435);
- `app.subscription_terms_at` (452);
- `public.subscription_terms` (453);
- `public.plan_change_requests` (454).

PL/pgSQL bodies are not dependency-tracked. If 3850 were still applied, the 3800 rollback would therefore **succeed** and leave C-1 and C-2 referring to dropped objects: every webhook would fail. Rolling back 3850 first prevents this, but only by procedure.

**Recommended:** add one refusal to the 3800 rollback's existing check block. If either 3850 function exists, raise `M7_4B_ROLLBACK_CHECK_FAILED: roll back 20261218003850 first`. This edits an existing rollback file, so it must be explicitly included in the implementation authorisation.

**Alternative:** if the owner does not want that file edited, the required order (3850 down before 3800 down) is documented as a hard operational rule. This alternative is weaker.

**Not recommended:** SQL-standard bodies (`begin atomic`), which would make PostgreSQL track the dependency. Their handling by the Supabase CLI's statement splitter is unverified, and the repository consistently uses `$$` bodies (R-10).

---

## G. Application integration design

All changes are in `lib/payments/webhook.ts`. No other file changes behaviour.

### G.1 Types

```ts
/** Stage 7.4b performance correction: C-1's result (spec §C.1). */
type ObservationContext = {
  product_key: string | null;
  stored: boolean;
  conflict: boolean;
  open_request: OpenPlanChange | null;
  open_request_count: number;
};
/** C-2's result (spec §C.2); terms as subscription_terms_for_invoice returns them. */
type InvoiceContext = {
  period_line: number | null;
  period_start: string;
  open_request: OpenPlanChange | null;
  open_request_count: number;
  terms: StoredTerms | null;
};
/** maybeSingle()'s contract, kept at the point where openPlanChange was called. */
function singleOpen(c: { open_request: OpenPlanChange | null; open_request_count: number }): OpenPlanChange | null {
  if (c.open_request_count > 1) throw new Error('plan_change_requests: multiple open requests');
  return c.open_request;
}
```

### G.2 `observeSubscription`

Remove:
- the `product_for_stripe_price` call (line 440);
- the `isStoredSubscription` call (444);
- the `live_subscription_conflict` call (449);
- the `openPlanChange` call (459).

Insert one call at line 440's position, after the items check:

```ts
const c = await rpc<ObservationContext>(deps.db, 'subscription_observation_context', {
  p_org: org,
  p_stripe_subscription_id: sub.id,
  p_price: item.price.id,
});
const found = c.product_key;
const productKey = found && found.startsWith('plan_') ? found : null;
if (!productKey && !c.stored) return none(review('price is not one of our plans', org));
if (!TERMINAL.has(sub.status) && c.conflict) return none(review(DUPLICATE_SUBSCRIPTION, org));
const liveSchedule = idOf((sub.schedule ?? null) as string | { id: string } | null);
const open = singleOpen(c);
// unchanged from here: scheduleParam, releasedScheduleEvidence, observe_subscription, detach check, e-mails
```

`openPlanChange` and `isStoredSubscription` become unused and are removed. `product_for_stripe_price` stays in use by `applyCheckoutSession` and `billedProductKey`.

### G.3 `applyInvoicePaid` and `applyInvoiceFailed`

Replace the three calls (`invoicePeriodStart`, `deferIfAwaitingAcceptance`, `termsForInvoice`) at lines 689–691 and 779–781 with:

```ts
const { periodStart, open, terms } = await invoiceContext(deps, org, subId, inv, o.terms);
deferIfAwaitingAcceptance(deps, open, periodStart); // now synchronous: no read
```

The helpers become:

```ts
async function invoiceContext(deps: WebhookDeps, org: string, subId: string, inv: Invoice, fallback: StoredTerms) {
  const lines = inv.lines?.data ?? [];
  const fallbackStart = lines[0]?.period.start ?? inv.period_start;
  const c = await rpc<InvoiceContext>(deps.db, 'invoice_classification_context', {
    p_org: org,
    p_stripe_subscription_id: subId,
    p_line_prices: lines.map((l) => linePrice(l)),
    p_line_starts: lines.map((l) => isoFromUnix(l.period.start)),
    p_fallback_start: isoFromUnix(fallbackStart),
  });
  const periodStart = c.period_line === null ? fallbackStart : lines[c.period_line - 1].period.start;
  return { periodStart, open: singleOpen(c), terms: c.terms ?? fallback };
}

function deferIfAwaitingAcceptance(deps: WebhookDeps, open: OpenPlanChange | null, periodStart: number) {
  if (!open) return;
  const boundary = new Date(open.effective_at).getTime();
  const now = (deps.now?.() ?? new Date()).getTime();
  if (boundary <= periodStart * 1000 && now < boundary + DEFERRAL_WINDOW_MS) {
    throw new Error('PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted');
  }
}
```

How the mapping preserves today's behaviour:
- `periodStart` is taken from the application's own line object, so the unix value is exactly today's.
- `period_start` is used only for diagnostics and tests.
- The terms fallback (`?? fallback`) and the deferral expression and constant are unchanged.
- `invoicePeriodStart` and `termsForInvoice` are removed. `DEFERRAL_WINDOW_MS` stays exported.

**`applyInvoiceFailed` (decision U-1).** It shares the helpers, so it changes in the same way: 12 → 8 requests (Appendix 2). Recommended, because two implementations of the period rule would diverge. It is covered by T-17 and H T-14.

### G.4 Error handling, fallback, logging

- **Errors** pass through `rpc`, as today. Every error, including `FORBIDDEN` and `INVALID_INPUT`, makes the webhook answer 500 (Stripe retries) and records the message on the event via `finish_stripe_event`. No new catch is added.
- **Error text changes** only in the prefix (`subscription_observation_context: …` and `invoice_classification_context: …`), and in the unreachable multiple-open-request case (R-4).
- **Fallbacks** are unchanged: `terms ?? o.terms`, and `app.subscription_terms_at`'s internal fallbacks.
- **Logging and observability:** no new log lines. The request trace of the Option B harness (`M7_E2E_TRACE=1`) is the observability tool for the request count. A test asserts it (H T-17).

---

## H. Regression and acceptance tests

Existing tests are reused wherever they already cover a case; new tests are focused. Every test listed must pass, and the existing suites listed must stay green, **unmodified except where stated**.

| ID | Test | Inputs | Expected | Fails if | Where |
|---|---|---|---|---|---|
| T-1 | Equivalence, C-1 | a fixture matrix of 3 organisations, covering: subscriptions stored and unstored; live and terminal statuses; a duplicate live subscription; prices active plan, active pack, inactive, unknown; open, applied, withdrawn and no requests | for each case, C-1's fields equal `product_for_stripe_price`, the `isStoredSubscription` read, `live_subscription_conflict` and the `openPlanChange` read, run as separate statements as `service_role` | any field differs | new `tests/integration/db/invoice-read-context.test.ts` |
| T-1b | Equivalence, C-2 | the same matrix, plus invoices of 0, 1, 2 and 3 lines with null prices, non-plan and plan prices in various positions, and several period starts | `period_line` and `period_start` equal `invoicePeriodStart`'s choice; `open_request` equals R3; `terms` equals `subscription_terms_for_invoice(p_org, sub, period_start)` | any field differs | same file |
| T-2 | Unknown subscription | Stripe id never stored | C-1 `stored=false`, `conflict=false`, `open_request=null`; C-2 `terms=null`; webhook: a non-plan price is reviewed, a plan price takes first sight | any write, a different outcome | same file + existing billing "invoice before any event" |
| T-3 | Cross-organisation | a subscription of organisation B, called with organisation A | C-2 raises `42501` with no data; C-1 returns `conflict` only for A (false). The webhook for B's subscription with A's customer is unchanged (`observe_subscription` `FORBIDDEN`) | any B data returned, another SQLSTATE | same file |
| T-4 | Historical terms selection | terms rows at t0 and t1 (accepted change); periods before t0, in [t0, t1), at t1, after t1 | the row with the greatest `effective_from <=` start; before t0 the first row | any other row; the current product used | reuse plan-changes-db "terms by period" + T-7, plus one C-2 case |
| T-5 | Missing terms and fallback | a subscription with no terms row (built in a throwaway database by disabling the guard trigger in the test only) | C-2 `terms` built from stored terms (`app.subscription_terms_at` third branch). Application: `null` → `o.terms` | an error, another value | same file |
| T-6 | Exact boundary | `effective_from = period start` exactly, ±1 s | at and after the boundary: the new row; 1 s before: the old row | off by one | same file |
| T-7 | Inactive and non-plan prices | an inactive plan price, a `credits_10` price, a retired (`sellable=false`, `active=true`) plan | inactive → `null`; credits → not `plan_` (skipped); retired → recognised | recognition by `sellable` | same file + existing retirement tests |
| T-8 | Multi-line invoices | lines `[null, credits, plan]`, `[plan_A, plan_B]`, `[proration plan, plan]`, `[]` | the first plan line by order; no plan line → line 1; no lines → the invoice period | another line chosen | same file (C-2) + existing non-standard tests |
| T-9 | Open, accepted, withdrawn, absent requests | each state on one subscription | `open_request` only for `open`; count 0 or 1 | any other row | same file |
| T-10 | Acceptance ordering | a renewal invoice whose observation accepts the open request (T-2 setup) | C-2 sees no open request; the invoice is regular against the new terms; no deferral; credits granted once | deferred, or old terms used | existing T-1/T-2/T-3 + one new assertion counting `PLAN_CHANGE_IN_TRANSITION` = 0 |
| T-11 | Deferral boundary | an open request, invoice period start at boundary − 1 s, boundary, boundary + 1 s; `now` at boundary + 24 h − 1 s, + 24 h, + 24 h + 1 s | defers only if period ≥ boundary and now < boundary + 24 h | any other result | existing T-2b + new parametrised case |
| T-12 | Duplicate `invoice.paid` | the same event twice; the same invoice via `invoice.payment_succeeded` and reconciliation | one payment, one grant | a second grant | existing billing and 7.4a tests (re-run) |
| T-13 | Refunds and disputes | full and partial refund, dispute won and lost, after a plan change and without one | D6, D8 and P12 unchanged | any change | existing T-16, T-16b, billing refunds and disputes (re-run) |
| T-14 | Terminal states and failed invoices | `canceled`, `incomplete_expired` with a second live subscription; `invoice.payment_failed` after acceptance | no duplicate review for terminal states; T-17 unchanged | another outcome | existing billing duplicate test + T-17 (re-run) |
| T-15 | Permission and static checks | the migration and catalogue | §E.3 list; the open-request query text identical in C-1 and C-2; no `sellable`; no write statement; no `for update`; `starts_with` used, no `like 'plan_` | any check fails | new `tests/unit/migration-3850-static.test.ts` + a database privilege case in the T-1 file |
| T-16 | Migration, rollback, re-application | 3850 on a 3800 database; rollback 3850; re-apply; rollback 3800 with 3850 present (U-2) | catalogue diff = the two functions only; rollback restores the exact catalogue; re-apply passes T-1; the 3800 rollback refuses while 3850 exists (if U-2 is approved) | any other diff; a dangling function | new `tests/migration/stage74b-read-context.test.ts` (same pattern as `stage74b.test.ts`) |
| T-17 | Request count | the Option B harness in trace mode, renewal and first sight | exactly 9 PostgREST requests per measured `invoice.paid`, by endpoint: `begin_stripe_event`, `org_for_stripe_customer`, `subscription_observation_context`, `observe_subscription`, `invoice_classification_context`, `record_invoice_paid`, `link_payment_charge`, `enqueue_job`, `finish_stripe_event` | any other count or endpoint | `tests/migration/perf-invoice-e2e.test.ts` (§I) |
| T-18 | Credit and balance reconciliation | after every integration suite and after Option B | `reconcile_balances()` and `reconcile_lots()` return 0 rows; LOT_DRIFT not raised | any row | existing checks (re-run) |
| T-19 | Full 7.4b and billing regression | — | all of `plan-changes.test.ts`, `plan-changes-db.test.ts`, `billing.test.ts`, `subscription-changes.test.ts`, `reconciliation.test.ts`, `stage74b.test.ts`, `migration-3800-static.test.ts`, `migration-3400-static.test.ts` pass **unmodified** | any failure, or any edit to their expectations | re-run |

**Test infrastructure note.** The `platformAdmin()` race in `tests/migration/harness.ts` (performance report §8 item 2) can affect concurrent harnesses. If it is fixed, it is fixed as a separate test-only change, disclosed, never by changing product code.

---

## I. Performance acceptance plan

**Thresholds are unchanged (D-R3-4).** Both are required, per round and pooled:
- added p95 ≤ 5 ms;
- relative p95 slowdown ≤ 25 %.

Neither may be relaxed.

**Option B (decisive).** Use `tests/migration/perf-invoice-e2e.test.ts` with its methodology unchanged:

| Element | Requirement |
|---|---|
| Baseline | 7.4a: application at `2ec84d5` in a worktree; twin with `stage72Files` + 3400, 3500, 3600, 3700 |
| Corrected 7.4b | application with the correction; twin with the same + 3800 + **3850**. The harness's `TWINS` constant gains the 3850 file; that is its only change |
| Scenarios | renewal and first sight |
| Workloads | one session (400 cycles) and eight sessions × 50 cycles; 10 warm-up cycles per session discarded |
| Rounds | 3 rounds, version order alternating (a/b, b/a, a/b); the same P-1 workload; one PostgREST container per twin with the same configuration |
| Reported | p50/p95/p99 per version; added and relative p95; per round and pooled; bootstrap 95 % intervals; CPU, event loop, waits, pool |
| Disclosure | every failed run, rebuilt twin and anomaly disclosed; no run discarded silently |

**Request count.** T-17: exactly 9 per measured `invoice.paid`, verified by trace for both scenarios. This is necessary, not sufficient.

**Option A re-run.** `tests/migration/perf-terms-paired.test.ts`, to show the terms lookup's own increment has not regressed. The lookup function is unchanged; the comparison is against `b09f42e` §4.2. The Option A relative criterion stays with the owner (U-3).

**D-R3-4 22-measurement set.** `tests/migration/perf-rev3.test.ts` (database-level), to confirm no unrelated regression. Both limits apply.

**Acceptance rule.** Stage 7.4b may be proposed for performance acceptance only if all of the following hold:
- Option B passes both limits for both scenarios and both workloads, pooled and in every round;
- T-17 shows 9 requests;
- the 22-measurement set passes.

A failed round is reported and fails the criterion; it is not averaged away. Expected improvements are never reported as measurements.

---

## J. Risks and unresolved questions

### J.1 Risk register

| ID | Description | Severity | Probability | Mitigation | Verification | Blocks implementation authorisation? |
|---|---|---|---|---|---|---|
| R-1 | Single snapshot changes behaviour | High if it occurred | Very low (§D.1: removes interleavings only) | Read-only stable functions; ordering rules §D.2 | T-1, T-1b, T-10, T-19 | No |
| R-2 | The 3800 rollback leaves C-1 and C-2 dangling (§F.3) | High (webhooks fail after a rollback) | Low (rollbacks are rare and pre-use only) | U-2 guard, or an ordering rule | T-16 | **Yes, until U-2 is decided** |
| R-3 | The correction is insufficient: residual added p95 above 5 ms with eight sessions (heavier combined calls, noise on a saturated host) | High | Medium-low (the trace attributes the difference to the four round trips) | No relaxation; if it fails, report and stop | §I | No (decided by measurement) |
| R-4 | Error text differs: function-name prefix; multiple-open-request message; FORBIDDEN-versus-deferral precedence (unreachable) | Low | Low | Documented; status codes and outcomes identical | T-3, T-9 | No |
| R-5 | PostgREST schema cache does not see the new functions at deployment | Medium | Low (DDL triggers a reload in Supabase) | Migration before application; verify the function is callable before switching traffic | release checklist; T-17 locally | No |
| R-6 | Timestamp or format mismatch in mapping | Medium | Low | `period_line` index instead of a timestamp; `effective_at` uses the same `to_json` formatting as today | T-1b, T-6, T-11 | No |
| R-7 | Harness race in `tests/migration/harness.ts` causes flaky concurrent tests | Low | Medium | Workaround in the Option B harness exists; a separate disclosed test fix | test runs | No |
| R-8 | Production per-request latency (Vercel fra1 → Supabase Frankfurt) is not measured; absolute values will differ | Medium | Certain (difference exists) | The corrected path has 7.4a's request count, so the relative comparison is structurally neutral; a production measurement needs its own authorisation | not measurable here | No |
| R-9 | The open-request read has no index on `stripe_subscription_id`; it scans open requests (pre-existing, unchanged) | Low now; grows with open requests | Low | Out of scope (no indexes); record for a later stage | `EXPLAIN` in §K step 3 | No |
| R-10 | Supabase CLI statement splitting of function bodies | Low | Very low (`$$` bodies used throughout the repository) | Use `$$` plpgsql bodies, not `begin atomic` | T-16 | No |
| R-11 | Query plans not observed at specification time: the local Docker daemon was not available in this session, so §C plans are derived from the source | Low | — | `EXPLAIN (ANALYZE, BUFFERS)` of C-1 and C-2 recorded in the implementation report | §K step 3 | No |
| R-12 | Scope: `invoice.payment_failed` and the five `observeSubscription` callers change too (fewer requests, the same reads) | Low | Certain | Equivalence argument §D applies to every caller; existing T-tests cover them | T-19 | **Needs U-1 confirmation** |

### J.2 Unresolved questions and decisions (none is approved here)

| ID | Question | Recommendation | Needed before |
|---|---|---|---|
| U-1 | Apply C-2 to `applyInvoiceFailed` as well as `applyInvoicePaid` (they share the helpers)? | Yes: one implementation of the period rule | implementation authorisation |
| U-2 | Add a refusal to `supabase/rollback/20261217003800_plan_changes.down.sql` while 3850 exists (edits an existing rollback file)? | Yes | implementation authorisation |
| U-3 | Application of the 25 % criterion to Option A (no natural before-value) | Owner decision, carried over from the verification report §4.4 | performance acceptance |
| U-4 | Production latency measurement | Not needed for D-R3-4 (local methodology approved); a separate authorisation if wanted | — |
| U-5 | Migration number `20261218003850` | As proposed; 3900 stays reserved for OD-2b | implementation authorisation |
| U-6 | Should the open-request and stored reads also be checked against the organisation? | Not proposed: today they are not, and adding a check would change behaviour. A separate question if wanted | — |

**Technical assumptions:** A-1 to A-4 (§D.1, §D.4). There are no other unresolved technical assumptions.

---

## K. Implementation sequence (for a future, separately authorised stage; not executed now)

1. **Migration.** Write `20261218003850_invoice_read_context.sql` exactly as in §C and §F.1, with the pre- and postconditions.
2. **Rollback.** Write `supabase/rollback/20261218003850_invoice_read_context.down.sql` (§F.2) and, if U-2 is approved, the 3800 rollback refusal (§F.3).
3. **Focused database tests:**
   - T-1 to T-9, T-15 and T-16;
   - record `EXPLAIN (ANALYZE, BUFFERS)` for C-1 and C-2 (R-11).
4. **Webhook integration.** Integrate C-1 and C-2 into `lib/payments/webhook.ts` (§G); remove `openPlanChange`, `isStoredSubscription`, `invoicePeriodStart` and `termsForInvoice`; TypeScript strict, ESLint, Prettier.
5. **Security and behavioural regression:** T-10 to T-14, T-18, T-19; RLS and permission tests.
6. **Focused billing tests:** `billing.test.ts`, `subscription-changes.test.ts`, `reconciliation.test.ts`.
7. **Request count:** T-17 (9 requests).
8. **Performance verification:** Option B (3 rounds, both workloads, both scenarios), Option A, the D-R3-4 22-measurement set (§I).
9. **CI:** the relevant checks (lint, types, unit, database, build); the first attempt reported whatever its result.
10. **Reports:** the implementation report and the performance report, with every failed attempt disclosed.
11. **Stop** for independent review and explicit owner acceptance.

Switches stay off throughout. There is no hosted migration, deployment, Stripe call or V1, and OD-2b is not implemented.

---

## Appendix 1. Sources inspected

**Application:**
- `lib/payments/webhook.ts`:
  - lines 1–175 (entry, `rpc`, dispatch);
  - 176–186 (`orgForCustomer`);
  - 325–525 (types, `openPlanChange`, `releasedScheduleEvidence`, `enqueueScheduleRelease`, `isStoredSubscription`, `observeSubscription`);
  - 527–797 (`applySubscription`, invoice helpers, `classifyInvoice`, `billedProductKey`, `invoicePeriodStart`, `termsForInvoice`, `deferIfAwaitingAcceptance`, `applyInvoicePaid`, `applyInvoiceFailed`);
  - 957–1030 (`checkSubscriptions`, `applySchedule`).
- `lib/payments/plan-change-jobs.ts`: 40–80 (`planChangeSweep`).
- `lib/payments/stripe.ts`: 149–151 (`isoFromUnix`).

**SQL:**

| File | Parts read |
|---|---|
| `supabase/migrations/20261215000400_billing_operations.sql` | `credit_products.stripe_price_id unique`; `subscriptions` table, `stripe_subscription_id unique`, `subscriptions_one_live_per_org` |
| `supabase/migrations/20261215000500_access_control.sql` | lines 14–20 (service_role table grants, default privileges) |
| `supabase/migrations/20261215001700_billing_stripe.sql` | `product_for_stripe_price` (74), `live_subscription_conflict` (455), grants (540–558) |
| `supabase/migrations/20261217003400_catalogue_offered.sql` | 74–90 (recognition invariant) |
| `supabase/migrations/20261217003600_price_link_guard.sql` | 24–36, 70–80 (preconditions, recognition invariant) |
| `supabase/migrations/20261217003700_subscription_change_safety.sql` | `app.subscription_terms` (163–170) |
| `supabase/migrations/20261217003800_plan_changes.sql` | 84–150, 217–306, 309–331, 740–813, 934–1113, 1114–1168, 1394–1510 (tables, indexes, RLS and grants, `app.subscription_terms_at`, `subscription_terms_for_invoice`, `app.try_accept_plan_change`, `observe_subscription`, `record_invoice_paid`, permissions, postconditions) |
| `supabase/rollback/20261217003800_plan_changes.down.sql` | 1–40, 435–454 |

**Tests:**
- `tests/integration/db/plan-changes.test.ts`, `plan-changes-db.test.ts`, `billing.test.ts` (test lists);
- `tests/migration/stage74b.test.ts`;
- `tests/unit/migration-3800-static.test.ts`;
- `tests/migration/perf-invoice-e2e.test.ts`, `tests/migration/perf-terms-paired.test.ts` (`dd28a30`).

**Documents:**
- `docs/reviews/milestone-7-stage-4b-performance-verification.md` (`b09f42e`), in full;
- `docs/security/security-model.md` §2.

## Appendix 2. Request counts per path, before and after

| Path | 7.4a (3700) | 7.4b now (3800) | Corrected 7.4b (3800 + 3850) |
|---|---:|---:|---:|
| `invoice.paid`, regular, renewal or first sight (measured) | 9 | 13 | **9** |
| `invoice.payment_failed` (U-1) | 8 | 12 | 8 |
| `customer.subscription.*`, non-terminal, plan price | 6 | 7 | 5 |
| `customer.subscription.*`, terminal | 5 | 6 | 5 |

- **Measured:** the `invoice.paid` counts for 7.4a and 7.4b now (trace, verification report §5.5).
- **Derived from the source** (to be confirmed by trace in the implementation stage): the corrected counts and every other row.
- **Not counted:** e-mail enqueue requests other than the one on the measured path; Stripe reads; the non-standard invoice path (`billedProductKey`, unchanged).

---

*End of specification. Implementation is not authorised. Stage 7.4b remains NOT ACCEPTED.*
