# Milestone 7 — Stage 7.4b performance correction: implementation report

**Date:** 2026-12-18
**Authorisation:** "Claude Code — Stage 7.4b Performance Correction Implementation Authorisation" (C-1, C-2, U-1, U-2; migration 3850).
**Specification baseline:** `docs/reviews/milestone-7-stage-4b-performance-correction-specification.md` (`5be6926`, unchanged).

## 0. Result

**STOPPED: PERFORMANCE THRESHOLD FAILED.**

The correction is implemented as specified. Every functional, security and rollback test that was run passed. The measured `invoice.paid` path uses exactly 9 PostgREST requests, the same as Stage 7.4a.

Option B nevertheless **fails D-R3-4** in two individual rounds of one scenario:

| Scenario | Sessions | Round | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---|---:|---:|---|---|
| First sight | 8 | r1 | +8.66 ms | +13.3 % | **FAIL** | pass |
| First sight | 8 | r3 | +5.37 ms | +7.7 % | **FAIL** | pass |

The authorisation requires both limits in every round and in the pooled results. All other rounds, and all four pooled results, are within both limits (§12).

This triggers the stop condition "performance thresholds fail", so the run was stopped:
- No round was repeated, discarded or re-measured.
- No threshold was reinterpreted.
- No workaround was attempted.
- Option A (§11) and the 22 existing D-R3-4 measurements (§14) were **not run**, because they come after the stop.

The required final status ("PERFORMANCE CORRECTION IMPLEMENTED — AWAITING INDEPENDENT REVIEW …") requires the acceptance criteria to pass. They did not, so that status is **not** claimed.

**Status: PERFORMANCE CORRECTION IMPLEMENTED — D-R3-4 FAILED (OPTION B, 8 SESSIONS, FIRST SIGHT, ROUNDS 1 AND 3) — STOPPED FOR OWNER DECISION — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.**

---

## 1. Starting branch and HEAD

- Branch: `claude/trusting-newton-z6kose`.
- Starting HEAD: `02fc5a9c04d52d011d33b6c04ecd9e25391537c5` (owner decisions U-1 and U-2 recorded). It was identical to `origin` and the working tree was clean.
- `lib/`, `supabase/` and `tests/` were unchanged since the measured 7.4b implementation `579fd45`, apart from the four performance harness files added in `dd28a30`.

## 2. Baseline and decisions

- **Specification:** `5be6926` (C-1, C-2; migration 3850; nine requests per `invoice.paid`), unchanged.
- **U-1 (approved):** `invoice.payment_failed` uses the same C-2 context.
- **U-2 (approved):** the 3800 rollback refuses while either 3850 function exists.
- **D-R3-4 (unchanged):** added p95 ≤ 5 ms **and** relative p95 ≤ 25 %, in every round and pooled.
- **Not decided here:** U-3, U-4 and U-6 (§18). U-5 was not separately decided.
- **Other constraints:** migration 3900 stays reserved for OD-2b. The switches `plan_changes`, `credit_rollover` and `signup_credits` stay off.

## 3. Files changed and purpose

| File | Commit | Purpose |
|---|---|---|
| `supabase/migrations/20261218003850_invoice_read_context.sql` | `7a5a584` | C-1 and C-2 functions, grants, pre- and postconditions |
| `supabase/rollback/20261218003850_invoice_read_context.down.sql` | `7a5a584` | 3850 rollback |
| `supabase/rollback/20261217003800_plan_changes.down.sql` | `7a5a584` | U-2 refusal guard only (7 lines added; nothing else changed) |
| `lib/payments/webhook.ts` | `f9af4cf` | uses C-1 in `observeSubscription` and C-2 in `applyInvoicePaid` and `applyInvoiceFailed` |
| `tests/integration/db/invoice-read-context.test.ts` | `38423e7` | equivalence, permissions, attributes, inputs, isolation (13 tests) |
| `tests/integration/db/invoice-read-context-webhook.test.ts` | `38423e7` | request-count traces, ordering, U-1, deferral boundary (8 tests) |
| `tests/unit/migration-3850-static.test.ts` | `38423e7` | static checks of the migration, the 3850 rollback and the U-2 guard |
| `tests/migration/stage74b-read-context.test.ts` | `38423e7` | apply, refusals, U-2 refusal, rollback and re-apply on twin databases (7 tests) |
| `tests/migration/perf-invoice-e2e.test.ts` | `fcba6c8` | Option B harness: 3850 added to the corrected-7.4b twin (one line; its only change) |
| this report | report commit | — |

Migration, application and test changes are in separate commits.

## 4. Migration and rollback

### 4.1 Migration 3850 (`20261218003850_invoice_read_context.sql`)

**Preconditions.** The migration refuses with `M7_4B_PERF_PRECONDITION` in each of these cases:
- the 3800 objects are absent;
- either new function already exists;
- any of the three switches is on.

It records the `md5(pg_get_functiondef(...))` of five existing functions:
- `product_for_stripe_price(text)`
- `live_subscription_conflict(uuid, text)`
- `subscription_terms_for_invoice(uuid, text, timestamptz)`
- `app.subscription_terms_at(uuid, timestamptz)`
- `observe_subscription` (13 arguments)

**What it creates.** Two functions, both `language plpgsql stable security invoker set search_path = ''`:
- `public.subscription_observation_context(uuid, text, text)`
- `public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)`

No table, column, index, trigger, row or existing function is created or changed.

**Grants.** `revoke all … from public, anon, authenticated`; `grant execute … to service_role`.

**Postconditions.** The migration fails with `M7_4B_PERF_POSTCONDITION` unless all of these hold:
- exactly one signature per name, with the exact argument lists;
- no PUBLIC entry in the access list;
- anon and authenticated cannot execute; service_role can;
- not SECURITY DEFINER; STABLE; `search_path=""`;
- the five recorded definitions are unchanged;
- the switches are still off.

### 4.2 Rollback 3850 (`20261218003850_invoice_read_context.down.sql`)

- It refuses with `M7_4B_PERF_ROLLBACK_CHECK_FAILED` unless both functions are present and the 3800 objects exist.
- It drops the two exact signatures, with no `if exists` and no `cascade`.
- Postconditions: the two functions are absent, the five definitions are unchanged, and the switches are off.

### 4.3 Local application

The local main database was migrated with `npx supabase migration up` on the first attempt, and the postconditions passed. No hosted database was touched.

## 5. C-1 and C-2 contracts and integration

### 5.1 C-1: `subscription_observation_context(p_org, p_stripe_subscription_id, p_price)`

It returns:
- `product_key`, from `product_for_stripe_price(p_price)`;
- `stored`, whether a subscriptions row has that Stripe id;
- `conflict`, from `live_subscription_conflict(p_org, sub)`;
- `open_request`, the open plan-change request, only when there is exactly one;
- `open_request_count`.

A null argument raises `INVALID_INPUT` (22023).

### 5.2 C-2: `invoice_classification_context(p_org, p_sub, p_line_prices, p_line_starts, p_fallback_start)`

It chooses the period line: the first line whose price maps to a `plan_` product. It tests this with `starts_with`, and the loop exits at the first match. It returns:
- `period_line`;
- `period_start`: that line's start, or the fallback;
- `open_request` and `open_request_count`, from an open-request read textually identical to C-1's;
- `terms`, from `subscription_terms_for_invoice(p_org, sub, period_start)`.

Input checks raise `INVALID_INPUT`:
- null organisation, subscription or fallback;
- arrays of unequal length;
- a null start.

### 5.3 Application integration (`lib/payments/webhook.ts`)

**`observeSubscription`.** One C-1 call replaces three requests: `product_for_stripe_price`, `live_subscription_conflict` and the first `openPlanChange` read. The stored-subscription check is part of the same call.
- More than one open request throws `plan_change_requests: multiple open requests`, as before.
- The rest of the function is unchanged.

**Invoice paths.** The new `invoiceContext` makes one C-2 call. It replaces three requests: `invoicePeriodStart` (`product_for_stripe_price`), the second `openPlanChange` read and `termsForInvoice` (`subscription_terms_for_invoice`).
- `deferIfAwaitingAcceptance` keeps the same rule and window; it no longer performs a read.
- C-2 is issued only after `observe_subscription` has returned. C-1's open-request result is not reused, and there is no parallel request.

**Unchanged:** `billedProductKey`, `classifyInvoice`, checkout, the switch handling and every write.

## 6. U-1 implementation

- `applyInvoiceFailed` uses the same `invoiceContext` and `deferIfAwaitingAcceptance` calls as `applyInvoicePaid`.
- `record_payment_failed`, the `renewal_failed` notice and the existing failure handling are unchanged.
- Failed `invoice.payment_failed` path: **8 requests**, by trace test.

**Behaviour check.** The four deferral-boundary tests and the U-1 failed-invoice test were also run against the pre-correction `webhook.ts` (from `02fc5a9`), and all five passed. The behaviour is therefore identical before and after. The ordering test failed against the old file only because it asserts the new function names.

## 7. U-2 rollback protection

**Guard.** It is the first statement of the first `do` block of `20261217003800_plan_changes.down.sql`, before `lock_timeout`, any lock and any DDL or DML. If either exact 3850 signature exists (`to_regprocedure`), it raises:

`M7_4B_ROLLBACK_CHECK_FAILED: migration 20261218003850 (invoice read context) is applied; roll back 20261218003850 first`

**Refusal tests** (`tests/migration/stage74b-read-context.test.ts`):

| Case | Result |
|---|---|
| 3800 rollback with both 3850 functions present | refused with the message above; schema, function definitions, migration versions and row snapshot unchanged: **pass** |
| 3800 rollback with only one 3850 function present | refused; unchanged: **pass** |
| 3850 rollback, then 3800 rollback | both succeed: **pass** |

**Static test.** The guard is placed before the first `lock`, `drop`, `create`, `delete` and `set_config`: **pass**.

## 8. Focused test results

| Suite | Result |
|---|---|
| `tests/integration/db/invoice-read-context.test.ts` | 13/13 on the first run |
| `tests/integration/db/invoice-read-context-webhook.test.ts` | 8/8 after test-bug fixes (§15.1) |
| `tests/unit/migration-3850-static.test.ts` with the 3800 static test | 23/23 |
| `tests/migration/stage74b-read-context.test.ts` with `stage74b.test.ts` (`M7_MIGRATION=1`) | 13/13 |
| Mutation check: `exit;` removed from C-2 in the local database | multi-line test **failed** as intended; function restored (source md5 matches the migration) |

**What the tests cover:**
- C-1 and C-2 equal to the reference reads, run as `service_role`, for:
  - plan, pack, retired, unknown and empty prices; an inactive price;
  - unknown, duplicate and terminal subscriptions;
  - open, applied and withdrawn requests;
  - multi-line invoices;
  - historical terms at the exact boundary and ±1 s;
  - a missing terms row (fallback);
- the FORBIDDEN (42501) text and the `INVALID_INPUT` cases;
- permissions and function attributes; anon and authenticated refused;
- no row changes across calls;
- 9- and 8-request traces, with no old endpoint present;
- C-1 before `observe_subscription` and C-2 after it; acceptance applying the new terms (grants `[0,5],[1,40]`);
- U-1;
- the deferral boundary:
  - 24 h − 1 ms: deferred, 500, `PLAN_CHANGE_IN_TRANSITION`;
  - exactly 24 h: processed as non-standard with the existing note;
  - 1 s before the boundary: not deferred.

## 9. Full regression results

| Suite | Result |
|---|---|
| ESLint, `tsc --noEmit` | pass |
| Existing `plan-changes`, `plan-changes-db`, `billing`, `subscription-changes`, `reconciliation` (unmodified) | 165/165 |
| Unit project | 43 files, 490/490 |
| db project, full | 491 passed, **39 failed**, 51 skipped |
| The 10 files containing the 39 failures, re-run with the browser path set | 103/103 |

**About the 39 failures.** All 39 are in PDF-rendering and chaos files. Locally, Playwright 1.66 expects `chromium_headless_shell-1259`, and only `chromium-1243` is installed in this container. That is an environment limitation; no code or test was changed. With `PW_CHROMIUM_PATH` and `PDF_CHROMIUM_PATH` set to the installed browser, the 10 files passed 103/103.

**Earlier full-run failure of T-26** (`plan-changes.test.ts`) is explained in §15.2. After the fix it passed, along with the whole of `plan-changes.test.ts`.

## 10. CI

- Run **50294951850** on `fcba6c8` (code, tests and harness commits): **success on the first attempt**. Every step passed: audit; lint, format and typecheck; unit; database, storage and PDF; production build; no fault injection in the build; end-to-end.
- The migration project (`M7_MIGRATION=1`) and the performance harnesses run locally only and are not part of CI.
- The report commit is `[skip ci]` (documentation only).

## 11. Option A

**Not run.** It was scheduled after Option B, and the Option B threshold failure triggered the stop condition. No interpretation of U-3 is offered.

The original historical measurements are kept unchanged in `docs/reviews/milestone-7-stage-4b-performance-verification.md` §4: W_inc 8-session p95 4.86 ms pooled; rounds 4.66, 4.47 and 5.89.

## 12. Option B (results of record)

### 12.1 Method

The method is that of the verification report (§5.1) unchanged, except that the 7.4b twin now includes 3850.

**Twins:**
- `m7_e2e_74a`: `stage72Files` + 3400–3700, with the 7.4a application from a detached `2ec84d5` worktree (only the harness copied in);
- `m7_e2e_74b`: the same + 3800 + 3850, with the branch head (`fcba6c8`).

**Serving.** One `postgrest/postgrest:v16.7` container per twin, with the local REST container's configuration and only the database name changed, bound to 127.0.0.1, without Kong.

**Workload:**
- Stripe is `FakeStripe` only;
- one session: 400 cycles (10 warm-up);
- 8 sessions: 50 cycles each (10 warm-up);
- 3 rounds; version order 7.4a→7.4b in rounds 1 and 3 and 7.4b→7.4a in round 2.

All 12 runs passed on their first attempt. Each run checks reconciliation; balances and lots had 0 rows in every run. The run window was 12:13–12:21 UTC.

Percentiles use the nearest-rank method. The bootstrap uses 2,000 resamples of each version, as in the verification report §6.

### 12.2 Results (ms)

**Renewal, one session**

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 390/390 | 27.09 | 33.12 | 36.97 | 26.46 | 32.95 | 38.54 | −0.16 | −0.5 % | pass | pass |
| r2 | 390/390 | 28.32 | 36.16 | 41.70 | 30.81 | 38.22 | 46.15 | +2.07 | +5.7 % | pass | pass |
| r3 | 390/390 | 28.89 | 35.08 | 39.31 | 30.61 | 37.84 | 45.90 | +2.76 | +7.9 % | pass | pass |
| all | 1170/1170 | 28.06 | 34.87 | 38.86 | 29.47 | 37.21 | 44.28 | +2.34 | +6.7 % | pass | pass |

Bootstrap 95 % interval of the pooled added p95: [+1.31, +3.26] ms (relative [+3.8 %, +9.3 %]).

**First sight, one session**

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 390/390 | 26.06 | 32.60 | 38.11 | 25.73 | 31.39 | 35.85 | −1.21 | −3.7 % | pass | pass |
| r2 | 390/390 | 27.22 | 33.99 | 39.86 | 29.83 | 38.88 | 68.86 | +4.88 | +14.4 % | pass | pass |
| r3 | 390/390 | 27.70 | 34.70 | 40.01 | 29.38 | 37.25 | 41.00 | +2.55 | +7.4 % | pass | pass |
| all | 1170/1170 | 26.94 | 33.92 | 38.42 | 28.39 | 36.00 | 48.07 | +2.09 | +6.2 % | pass | pass |

Bootstrap 95 % interval of the pooled added p95: [+1.19, +3.81] ms (relative [+3.5 %, +11.2 %]).

**Renewal, 8 sessions**

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 320/320 | 50.91 | 69.77 | 78.18 | 53.09 | 72.60 | 78.73 | +2.82 | +4.0 % | pass | pass |
| r2 | 320/320 | 56.51 | 79.05 | 88.22 | 53.40 | 76.70 | 82.41 | −2.34 | −3.0 % | pass | pass |
| r3 | 320/320 | 54.69 | 72.41 | 84.24 | 55.45 | 73.53 | 84.01 | +1.12 | +1.5 % | pass | pass |
| all | 960/960 | 53.87 | 73.94 | 84.81 | 54.28 | 74.53 | 83.76 | +0.59 | +0.8 % | pass | pass |

Bootstrap 95 % interval of the pooled added p95: [−2.68, +3.00] ms (relative [−3.6 %, +4.1 %]).

**First sight, 8 sessions**

| Round | n (a/b) | 7.4a p50 | 7.4a p95 | 7.4a p99 | 7.4b p50 | 7.4b p95 | 7.4b p99 | Added p95 | Relative | ≤ 5 ms | ≤ 25 % |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| r1 | 320/320 | 50.50 | 65.19 | 76.13 | 54.52 | 73.86 | 83.15 | **+8.66** | +13.3 % | **FAIL** | pass |
| r2 | 320/320 | 53.87 | 75.00 | 82.43 | 52.19 | 74.01 | 80.89 | −0.99 | −1.3 % | pass | pass |
| r3 | 320/320 | 51.67 | 69.50 | 78.92 | 54.58 | 74.87 | 86.89 | **+5.37** | +7.7 % | **FAIL** | pass |
| all | 960/960 | 51.85 | 70.42 | 80.15 | 53.54 | 74.58 | 84.15 | +4.16 | +5.9 % | pass | pass |

Bootstrap 95 % interval of the pooled added p95: **[+0.88, +6.63] ms** (relative [+1.3 %, +9.4 %]). The interval includes values above 5 ms.

### 12.3 Environment per run

| Run | Measured phase (ms) | Host CPU busy % | Event loop p50 / p95 / p99 / max (ms) | Active backends p50 / max | Client backends max |
|---|---:|---:|---|---|---:|
| r1 single 7.4a | 32 982 | 32.3 | 1.12 / 1.77 / 2.15 / 42.0 | 0 / 1 | 3 |
| r1 single 7.4b | 32 107 | 31.5 | 1.12 / 1.74 / 2.15 / 10.6 | 0 / 1 | 3 |
| r1 8 sessions 7.4a | 8 401 | 83.4 | 1.09 / 2.36 / 4.78 / 8.5 | 4 / 8 | 17 |
| r1 8 sessions 7.4b | 8 904 | 83.1 | 1.10 / 2.45 / 4.85 / 10.5 | 4 / 8 | 17 |
| r2 single 7.4b | 37 189 | 31.6 | 1.13 / 1.73 / 2.20 / 8.2 | 0 / 1 | 10 |
| r2 single 7.4a | 34 006 | 31.6 | 1.12 / 1.74 / 2.21 / 8.3 | 0 / 1 | 10 |
| r2 8 sessions 7.4b | 8 995 | 83.2 | 1.10 / 2.34 / 4.76 / 9.0 | 4 / 8 | 17 |
| r2 8 sessions 7.4a | 9 617 | 82.5 | 1.11 / 2.48 / 4.96 / 11.3 | 4 / 8 | 17 |
| r3 single 7.4a | 34 556 | 33.1 | 1.12 / 1.75 / 2.18 / 11.9 | 0 / 1 | 10 |
| r3 single 7.4b | 36 438 | 31.7 | 1.12 / 1.74 / 2.25 / 7.1 | 0 / 1 | 10 |
| r3 8 sessions 7.4a | 9 096 | 83.9 | 1.10 / 2.41 / 4.84 / 9.9 | 4 / 8 | 17 |
| r3 8 sessions 7.4b | 9 302 | 85.8 | 1.10 / 2.38 / 4.80 / 11.8 | 4 / 8 | 17 |

**Waits, 8 sessions, summed over 3 rounds:**
- 7.4a: CPU (no wait event) 72.1 %, `LWLock:WALWrite` 14.0 %, `IO:WalSync` 10.5 %, `Client:ClientRead` 1.7 %.
- 7.4b: CPU (no wait event) 72.5 %, `LWLock:WALWrite` 14.0 %, `IO:WalSync` 9.9 %, `Client:ClientRead` 2.1 %.
- No `Lock:*` wait was sampled.

These are harness and PostgREST backends combined (the sampler labels them separately; the sums are shown).

### 12.4 Comparison with the pre-correction verification (`b09f42e`), pooled added p95

| Scenario | Sessions | Before | After |
|---|---|---:|---:|
| Renewal | 1 | +8.20 | +2.34 |
| First sight | 1 | +8.84 | +2.09 |
| Renewal | 8 | +21.29 | +0.59 |
| First sight | 8 | +20.74 | +4.16 |

The correction removes most of the added latency. It does not bring every 8-session first-sight round within 5 ms.

### 12.5 Observations (not used to change any result)

- With 8 sessions, the 7.4a baseline alone varies by up to 9.8 ms in p95 between rounds (first sight: 65.19, 75.00, 69.50). That is larger than the 5 ms limit. The two failing rounds are also the rounds where 7.4a had its lowest p95.
- These are observations. They do not turn a failed round into a pass. Whether the absolute per-round criterion is fit for 8-session runs on this 4-CPU host is an owner question; it is not answered here.

## 13. Request trace (nine requests)

After the three rounds, one additional run per version and mode was made with `M7_E2E_TRACE=1` on the same twins. These runs are diagnostic only and are not used in any D-R3-4 figure. All four passed.

The trace counts every delivery, warm-up included: 800 per run. Both versions issue **7,200 requests per 800 deliveries, exactly 9 per `invoice.paid`**, in both modes.

| Request | 7.4a single p50 / p95 | 7.4b single p50 / p95 | 7.4a 8-session p50 / p95 | 7.4b 8-session p50 / p95 |
|---|---|---|---|---|
| `begin_stripe_event` | 2.39 / 3.72 | 2.48 / 4.34 | 4.19 / 9.48 | 4.50 / 9.27 |
| `org_for_stripe_customer` | 1.91 / 2.97 | 1.92 / 3.57 | 3.10 / 7.85 | 3.28 / 7.69 |
| 7.4a: `product_for_stripe_price` / 7.4b: `subscription_observation_context` | 1.84 / 2.99 | 2.24 / 3.44 | 3.00 / 7.60 | 4.05 / 8.97 |
| 7.4a: `live_subscription_conflict` / 7.4b: `invoice_classification_context` | 1.92 / 2.95 | 2.29 / 4.16 | 3.34 / 7.98 | 4.06 / 8.62 |
| `observe_subscription` | 4.21 / 6.03 | 4.37 / 6.86 | 7.93 / 15.94 | 8.61 / 17.19 |
| `record_invoice_paid` | 6.33 / 8.33 | 6.56 / 9.54 | 12.58 / 23.02 | 12.49 / 22.24 |
| `link_payment_charge` | 2.31 / 3.91 | 2.41 / 4.45 | 4.65 / 10.11 | 4.51 / 10.03 |
| `enqueue_job` | 2.56 / 4.11 | 2.68 / 4.73 | 5.16 / 10.57 | 5.21 / 10.22 |
| `finish_stripe_event` | 2.36 / 3.96 | 2.43 / 4.22 | 4.49 / 9.76 | 4.74 / 9.57 |

**Reading (diagnostic, one run each).** The request count is now equal. The remaining difference comes from three sources:
- the two read requests: C-1 and C-2 do more server work than the two lighter 7.4a reads they replace. They add about +0.8 ms at p50 with one session and about +1.8 ms with eight;
- the 7.4b `observe_subscription` (3800 server work): about +0.7 ms at p50 with eight sessions;
- tail noise under 8-session contention.

## 14. The 22 existing D-R3-4 measurements

**Not run**, because of the stop condition (§0). The last recorded results stand:
- Stage 7.4b implementation report: 22/22 within both limits on the pre-correction code;
- the terms-lookup measurement: 6.75 ms at concurrent p95.

Migration 3850 changes none of the functions those measurements call. Its postconditions verify that the five dependent definitions are unchanged. This is not a substitute for the measurement.

## 15. Failures, anomalies, limitations and deviations

### 15.1 Failed first attempts (test bugs, fixed before commit)

1. A webhook test read the column `last_error`; the column is `stripe_events.error`.
2. At exactly +24 h the test expected no event error. The event records the existing non-standard review note `non-standard subscription invoice: price_not_stored_product`; the test now asserts that exact note.
3. At +24 h the expected payment product key was `plan_starter`. The existing `billedProductKey` (unchanged) gives `plan_basic`.
4. The static regex `/if exists|cascade/` matched PL/pgSQL `if exists (`. It was narrowed to `/drop function if exists|cascade/i`.
5. The migration-test snapshot read 3800 tables while on the 7.4a schema. For that case it now uses the schema, function definitions and versions only.
6. Spreading the results of the `c1`/`c2` test helpers produced TypeScript errors. Explicit `C1Result` and `C2Result` types were added.

None of these changed product code.

### 15.2 T-26 full-run failure and pre-existing finding

**What failed.** In the first full db run, the existing T-26 (`plan-changes.test.ts`) failed.

**Cause.**
- The hourly sweep's stalled-alert loop reads stalled requests with `.limit(100)` and **no ordering** (existing 7.4b code, unchanged).
- The local database had accumulated more than 200 stalled or pending rows from many earlier runs.
- The new test files had also left open requests that later sweeps marked stalled.

**Fix.**
- The two new test files withdraw their own leftover open requests in `afterAll`. For this they switch `plan_changes` on temporarily, call `withdraw_plan_change` as the customer, and switch it off again. They also cancel the queued `billing_schedule_release` jobs.
- The local synthetic database was reset (`npx supabase db reset --local`), which dropped the `m7_base` template; it was rebuilt with `scripts/m7-template.sh`.

After that, T-26 and all of `plan-changes.test.ts` passed.

**Pre-existing finding (reported, not fixed; outside this authorisation).** The unordered 100-row limit can skip stalled requests when more than 100 exist.

### 15.3 Other anomalies, limitations and deviations

- **Local browser version** (§9): an environment limitation; 103/103 with the path set.
- **Docker** was not running at the session start. It was started locally, together with the local stripe-mock and ClamAV containers.
- **Option B harness:** the only change is the 3850 file in the 7.4b twin (`fcba6c8`). The `platformAdmin()` race workaround of the verification run is unchanged.
- **Event-loop spike:** r1 single 7.4a has a 42.0 ms maximum; its p99 is 2.15 ms. Recorded as an anomaly.
- **Earlier evidence kept:** the verification evidence (`/tmp/m7-evidence/e2e`) was moved to `/tmp/m7-evidence/e2e-verification-b09f42e` before this run, not deleted.
- **Not executed** because of the stop: Option A (§11) and the 22 D-R3-4 measurements (§14).
- **Not representative of production:** absolute latencies do not predict production (local host, no network, no gateway), as in the verification report §3.

## 16. Switches

`plan_changes`, `credit_rollover` and `signup_credits` were off:
- on both twins (checked by each measurement process);
- on the local main database after the runs (`app.feature_flags`: all `false`).

The only temporary change was in the test cleanup of §15.2: local test database only, switched off again in the same `afterAll`. No switch was activated to make a test pass.

## 17. Prohibited operations avoided

None of these took place:
- a hosted Supabase migration or database change;
- a real Stripe API or Dashboard operation, a live Stripe object, or Stripe V1;
- a Vercel or production deployment;
- a paid service;
- a customer e-mail or e-mail activation;
- a real AI call or customer-data processing;
- migration 3900 or any OD-2b or allowance-restoration change.

**Clean-up after the runs:**
- the PostgREST containers removed;
- the worktree removed;
- the twin databases dropped.

## 18. Outstanding decisions

- **U-3:** how the relative criterion applies to Option A. Unresolved; Option A was not run.
- **U-4:** unresolved.
- **U-6:** unresolved.
- **New, for the owner:** the Option B failure of §0. The absolute limit is failed in 2 of 3 rounds of 8-session first sight, while the pooled result (+4.16 ms) and all other scenarios pass. Any further step needs an owner decision; none is taken here.

## 19. Commits

| Commit | Content |
|---|---|
| `7a5a5849fd87e4f5fb574caba956d12d562fb52e` | migration 3850, 3850 rollback, U-2 guard |
| `f9af4cf2dd1b2b77d1ed10b3f9f0ccf12925929a` | webhook integration (C-1, C-2, U-1) |
| `38423e74f9b80e7e409db6c36c602c5b8234e0cc` | focused tests |
| `fcba6c8de67ec5892ff33b84a20abb7ffb2c6866` | Option B harness: 3850 added to the 7.4b twin |
| report commit | this report and the status line in `CLAUDE.md` `[skip ci]` |

CI run 50294951850 on `fcba6c8`: success, first attempt (https://github.com/Tanzfinity/PIF-maker/actions/runs/50294951850).
