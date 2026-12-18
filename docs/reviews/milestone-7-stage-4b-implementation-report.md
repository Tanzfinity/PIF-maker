# Milestone 7 — Stage 7.4b implementation report: plan changes at renewal

**Status:** Implementation completed in Stripe **test mode with fakes only**. **Not accepted.** It awaits independent review and explicit owner acceptance.
**Date:** 2026-12-18
**Baseline:** `docs/reviews/milestone-7-stage-4b-technical-specification.md` at commit `2ec84d5`.
**Switch:** `plan_changes` stays **off**. It was switched on only inside test transactions and fixtures.

**Not done:**
- No real Stripe operation of any kind (G-1 to G-5).
- V1-a to V1-e were not executed.
- No hosted migration and no deployment.
- No customer e-mail.
- No OD-2b functionality; migration 3900 does not exist; R-D4b stays not approved.

## 1. Commits

| Commit | Content |
|---|---|
| `2fc3c74` | Migration 3800 and its guarded rollback; database tests |
| `b6b6b7d` | Application layer: request, withdraw, release; Stripe abstraction; fake Stripe |
| `7b1d540` | Schedule webhook events, resolver, release job, hourly sweep (Phase 3) |
| `f9fee1e` | Plan section UI, notice templates, staff alerts (Phase 4) |
| `2de38a9` | Sweep batches rotate hourly (T-15 finding); T-15 and T-24 tests |
| `61bdead` | Regression fixes found by the full database suite; performance mode |
| docs commit | This report, the CLAUDE.md status entry, and the stripe, schema, jobs and decision-register updates (SHA given in the hand-over message) |

## 2. Files

**Database**
- `supabase/migrations/20261217003800_plan_changes.sql`
- `supabase/rollback/20261217003800_plan_changes.down.sql`

**Application**
- `lib/payments/plan-changes.ts` — request, withdraw, release, resolver, `reviewAndAlert`
- `lib/payments/plan-change-jobs.ts` — release job, resolver job, sweep
- `lib/payments/plan-change-view.ts` — UI state
- `lib/payments/webhook.ts` — schedule events, invoice deferral, terms by period
- `lib/payments/jobs.ts`, `lib/jobs/handlers.ts`, `app/api/cron/tick/route.ts` — job kinds and the hourly sweep
- `lib/payments/stripe.ts` — schedule methods
- `lib/payments/errors.ts`
- `lib/payments/emails.ts`
- `lib/email/templates.ts`
- `app/(dashboard)/dashboard/_actions/billing.ts`
- `app/(dashboard)/dashboard/credits/page.tsx`
- `app/(dashboard)/dashboard/credits/plan-section.tsx`

**Tests**
- `tests/support/fake-stripe.ts`
- `tests/integration/db/plan-changes.test.ts` (42 tests)
- `tests/integration/db/plan-changes-db.test.ts` (22 tests)
- `tests/integration/db/rls.test.ts`
- `tests/migration/stage74b.test.ts` (6 tests)
- `tests/migration/perf-rev3.test.ts` (`M7_PERF_74B` mode)
- `tests/unit/migration-3800-static.test.ts` (16 tests)
- `tests/unit/plan-change-view.test.ts` (10 tests)
- `tests/unit/email-templates.test.ts`

**Docs**
- `docs/billing/stripe.md` §5.1, §5.2 and §7
- `docs/database/schema.md`
- `docs/operations/jobs.md` §5b
- `docs/decisions/0001-open-decisions.md` (D7 and the Stage 7.4b paragraph)
- `CLAUDE.md` §20
- this report

## 3. Migration 3800

**Tables**
- `plan_change_requests`:
  - status `pending` / `open` / `superseded` / `withdrawn` / `applied` / `failed` / `stalled` / `closed`;
  - guarded by a trigger (`plan_change_requests_guard`): immutable identity, forward-only status, append-only history fields;
  - unique ownership: one owner per schedule, one owner per subscription, one creator per schedule, and at most one `pending` and one `open` request per subscription.
- `subscription_terms`:
  - append-only history, `initial` and `plan_change`;
  - backfilled with one `initial` row per existing subscription;
  - written at first sight by `observe_subscription`.

**RLS:** read-only for organisation members on both tables (`r---`); no customer write.

**Functions**
- Customer path, service role only: `begin_plan_change`, `record_plan_change_schedule`, `fail_plan_change`, `withdraw_plan_change`.
- Webhook and job path: `confirm_plan_change_released`, `mark_plan_change_released`, `audit_plan_change_schedule`, `plan_change_request_for_period`, `subscription_terms_for_invoice`, `sweep_plan_changes`.
- Staff: `resolve_stalled_plan_change(p_request, p_admin, p_note)`.
- Switch: `plan_changes_enabled`.
- Internal: `app.try_accept_plan_change`, `app.subscription_terms_at`, `app.withdraw_plan_change_for_payment`, `app.plan_change_lock`, `app.plan_change_json`, `app.plan_change_owner_audit`.

**Replaced** (signatures dropped exactly, then recreated):
- `observe_subscription`: acceptance (spec §7.4) and the H-1 re-read after acceptance;
- `record_invoice_paid` and `record_invoice_non_standard`: classification by the invoice's own period;
- `record_payment_failed`;
- `record_charge_refund` and `record_dispute`: P12 hooks.

**Locks:** `lock_balance(org)` → subscription row → request rows → terms (insert only). No Stripe call happens inside any function.

**Grants**
- Every new or replaced function has PUBLIC EXECUTE revoked and an explicit grant.
- Verified by OID through `pg_proc.proacl` (no PUBLIC entry), not by `has_function_privilege` alone.

**Switch**
- `plan_changes` is off by default (`app.feature_flags`).
- When it is off, the customer entry points (`begin_plan_change`, `confirm_plan_change`, customer `withdraw_plan_change`) refuse with `FEATURE_DISABLED`; lifecycle paths (acceptance, failure, release) keep working for requests made while it was on.
- The app checks the switch first, before any actor, database write or Stripe call.

**Credits:** no new credit source. Accepting a change records terms only; allowances still come only from `record_invoice_paid` on a standard renewal invoice (D59, D60). Lots, the ledger and LOT_DRIFT are unchanged; the T-L* triggers are untouched.

## 4. Rollback

`supabase/rollback/20261217003800_plan_changes.down.sql`:
- **refuses** once any `plan_change_requests` row exists, or any `subscription_terms` row of source `plan_change` exists (`M7_4B_ROLLBACK_CHECK_FAILED`);
- otherwise drops the 7.4b functions, restores the 7.4a definitions of the replaced functions (exact signatures), and drops the two tables and the switch row.

Harness `tests/migration/stage74b.test.ts` (6/6):
- 3800 changes only the specified functions and tables, and no row, price, credit or switch;
- the backfill writes one initial terms row per existing subscription, equal to its stored terms;
- the precondition refuses on a drifted function body and when 3800 objects already exist;
- rollback before use restores the exact Stage 7.4a schema, bodies and grants (compared with `pg_dump`, which includes every GRANT/REVOKE), removes the switch, and 3800 re-applies;
- rollback after use is refused for each case, with every object and row intact.

## 5. Application

**Customer actions** (`requestPlanChange`, `withdrawPlanChange`):
- owners and administrators only;
- switch first;
- `begin_plan_change`, then the schedule is created through the Stripe abstraction, then `record_plan_change_schedule`;
- on Stripe failure, `fail_plan_change` (fail closed, OD-6);
- legacy £2/£18 requires the irreversibility confirmation box (wording subject to D30).

**Webhook**
- `subscription_schedule.*` events are dispatched to `applySchedule`; completion is told apart from withdrawal.
- A renewal invoice whose period has an in-flight transition is deferred for up to 24 h (OD-5), then falls back to the 7.4a hold.
- Invoices are classified by `subscription_terms_for_invoice` for their own period.

**Release**
- After acceptance, the schedule is released asynchronously (OD-1, Option A).
- The job key is `schedule_release:<request>`; there are 3 attempts.
- A dead job raises a staff review and alert.

**Recovery**
- The resolver (`plan_change_resolve`, 15 min) checks the stored schedule against the fake or real abstraction.
- The hourly sweep (`plan_change_sweep:YYYY-MM-DD:HH` via the existing tick) re-queues the resolver for pending requests older than 15 minutes and release for unreleased accepted requests; both lists rotate hourly (§14).
- The same sweep marks `open` requests `stalled` 24 hours after their renewal (reason `not_applied_by_stripe`, audited, review required), and the job queues a staff alert for each stalled request.
- Staff close a stalled request with `resolve_stalled_plan_change` (runbook `docs/operations/jobs.md` §5b).

## 6. Fake Stripe coverage

`tests/support/fake-stripe.ts` implements:
- subscription schedules: `create` from a subscription, `update` phases, `release`, `cancel`, `retrieve`;
- injectable failures per method;
- emitted events: `subscription_schedule.created/updated/released/canceled/completed` and `customer.subscription.updated`;
- a test clock aligned with `app.now()`.

Every Stripe-touching path in 7.4b runs against this fake in the tests. `billingConfigured()` is false locally and in CI (no `STRIPE_*` variables), so the real client cannot be constructed.

## 7. Switch verification

**Off:**
- After migration 3800 the switch row exists with `enabled = false` and `plan_changes_enabled()` returns false (M-3 test).
- `begin_plan_change` and customer withdrawal refuse with `FEATURE_DISABLED`, and no request row is written.
- The service refuses before any Stripe call: the fake records no new schedule call and no request row exists (T-24).
- Lifecycle paths keep working with the switch off for a request made while it was on (T-24 and the M-3 test).
- Static checks: 3800 creates the switch off with a plain insert and never turns it on; customer entry points check it first.
- The credits page renders no plan section and does not read `plan_change_requests` while it is off (code path; not exercised in a browser).

**On:** the switch was turned on only in the local test database, per test (`beforeEach`), and turned off again in `afterEach`.

## 8. T results (spec §17)

`tests/integration/db/plan-changes.test.ts` and `plan-changes-db.test.ts`: **64/64 passed** on a freshly reset database. That includes:
- T-1 to T-26, with the sub-cases T-4/5/6, T-9b, T-18 ×2, T-19 ×2, T-22 ×7, T-24 ×3 and T-26 ×2;
- T-15 (dead job and starvation).

First-attempt failures are listed in §14.

## 9. S results (security)

| Check | Where | Result |
|---|---|---|
| S-1: the acceptance block calls `try_accept`, then re-reads the subscription and current terms (H-1); the first-sight block only inserts the initial terms row | static | passed |
| S-2: the refund and dispute blocks only call the credit-free P12 hook; the hook and acceptance write no credit, ledger, lot or allowance | static | passed |
| S-3: for every subscription with a terms history, the stored terms equal its latest row | DB (both files) | passed |
| S-4, S-5, S-6: each changed signature dropped exactly and created once; new parameters default to null and come last; public functions revoked from customer roles and granted to `service_role` only; PUBLIC checked through the ACL and the roles through `has_function_privilege`, by OID | static + DB | passed |
| RLS: owners and admins read their own requests and terms; viewers, other organisations and anon read none; no customer write | DB + `rls.test.ts` (22/22) | passed |

The staff function `resolve_stalled_plan_change` refuses unless `app.is_platform_admin(p_admin)` (see N10 below).

The RLS inventory is now 43 tables (35 organisation-scoped). The matrix for both new tables is `---- ---- ---- ---- r--- r---`.

## 10. Regression

**Full local database suite, one run:** 445 passed, 57 failed, 58 skipped.

51 of the 57 failures are environmental. The suites that need these services fail identically without 7.4b:
- ClamAV (`SCANNER_UNREACHABLE`): storage, chaos deadline, harness, recovery, PDF notification, text-safeguard, pipeline and the job-kinds scanner test;
- missing Chromium headless shell: render, golden, performance and conformance;
- stripe-mock (contract): CI only.

**Six real failures caused by 7.4b, all fixed in `61bdead` and re-run:**
- claim-deadlines: 1 (`enqueue_job` call without an explicit timeout);
- rls: 4 (inventory count, scoped count, fixture, matrix);
- plan-changes-db: 1 (rotation expectation).

**Re-runs:**
- claim-deadlines: passed.
- rls: 22/22. The first re-run had 2 failures because the fixture created its subscription via `sync_subscription`, which writes no initial terms row; the fixture now uses first-sight observe.
- plan-changes: 64/64.

**Other checks:**
- unit: 483/483;
- `tsc`: clean;
- `eslint`: clean;
- `npm run build`: succeeded.

The authoritative run of the environmental suites is CI (§12).

## 11. Performance (P-1, D-R3-4)

Setup:
- `M7_PERF_74B=1`;
- twin = 7.3c + 3700; measured = twin + 3800;
- 3 rounds with alternating order, 400 single cycles and 8 × 50 concurrent;
- evidence `perf-7.4b-vs-7.4a` (local, not committed).

**All 22 D-R3-4 measurements pass both limits** (p95 relative ≤ 25 % **and** added ≤ 5 ms):
- largest single change: refund +3.94 % (+0.10 ms);
- largest concurrent change: expiry +9.12 % (+0.78 ms);
- reconciliation after the run: balances `[]`, lots `[]`.

**New measurement that FAILED:** `subscription_terms_for_invoice` is a new call on the invoice webhook path. It has no "before", so its whole latency was counted as added latency.

| Mode | Samples | p50 | p95 | p99 | ≤ 5 ms |
|---|---:|---:|---:|---:|---|
| single | 1170 | 0.95 | 1.65 | 2.45 | yes |
| concurrent (8 sessions) | 960 | 2.75 | **6.75** | 9.25 | **no** |

What was checked:
- The query uses the unique `(subscription_id, effective_from)` index and the `stripe_subscription_id` lookup.
- In this harness, subscriptions are created by `sync_subscription`, which writes no initial terms row, so every call takes the fallback path (one extra indexed query).
- The concurrent figure includes contention from the eight sessions running the full credit cycle.

What was not done: no change was made to pass it, and it was not re-run. This is reported as a failed P-1 measurement for the reviewer.

## 12. CI

- **Attempt 1 — FAILED.** Run 50197631506 on `1259b7a` failed at the "Lint, format, typecheck" step. `prettier --check` flagged four files: `lib/payments/errors.ts`, `lib/payments/webhook.ts`, `tests/migration/stage74b.test.ts` and `tests/support/fake-stripe.ts`. Locally I had run `eslint` and `tsc` but not `npm run format`. No test step ran in that attempt.
- **Fix:** formatting only (`prettier --write` on those four files); no logic change.
- **Attempt 2 — PASSED** on its first run: run 50197964185 on `c82e175`. Every step passed: lint, format, typecheck, unit 483/483, database, storage and PDF suite 560/560 (40 files; with ClamAV, Chromium, veraPDF and stripe-mock available), production build, the fault-injection check and E2E 30 passed.

## 13. Security, including N10

- **Customer access:** customers cannot write either table or call any 7.4b function (service role only), and the UI action re-checks role and switch on the server.
- **Credentials:** no Stripe secret is in code, docs or environment files.
- **N10 — not resolved.** `resolve_stalled_plan_change` trusts a caller-supplied `p_admin` id. It checks that the id is a platform admin, but the database cannot prove that this person, with `aal2`, made the call. This is acceptable **in test mode only**; it is the same limitation as 7.4a. It is not database-enforced MFA, and N10 stays a production blocker.

## 14. Limitations, deviations and disclosed failures

**Limitations**
- **Subscriptions without an initial terms row:** a subscription created by direct `sync_subscription` (tests only; no application path) has no `initial` row, and `app.subscription_terms_at` then falls back to the earliest row. Production writes one at first sight, and the migration backfills existing subscriptions.
- **Customer e-mails:** the five plan-change templates exist but cannot be queued (`billingEmailPayloadSchema` rejects them) until D78. Staff alerts use the existing `billing_review_alert`.
- **UI:** the plan section was not visually checked in a browser. It is covered by the view-state unit tests, type checks and the build.

**Deviation from the specification**
- The sweep orders its pending and unreleased lists by an hourly rotating hash instead of by age, to prevent head-of-line starvation found by T-15. The open list keeps `effective_at` order.

**Failed first attempts**
- Phase 1:
  - a subquery in a check constraint;
  - 20/22 tests failed on a malformed array cast;
  - a `credits_granted` test bug;
  - the harness hard-coded prices.
- Phase 2:
  - a hidden file-order dependency (20 tests failed on a fresh database), fixed with `sync_stripe_prices` in `beforeAll`;
  - a TypeScript `Phase` type error;
  - `details` used instead of `metadata`.
- Phase 3, first run 3/40 failed, all test expectations:
  - T-4 deferral within 24 h is correct per the spec;
  - T-12 reason `schedule_detached` is allowed by the spec;
  - T-12 `not_owner` after an earlier confirm.
- Phase 3, later: a T-19 ordering flake (same `requested_at`).
- Phase 4:
  - a JSX syntax error;
  - a wrong import path;
  - a nullable boolean;
  - a prettier glob error.
- Phase 5:
  - T-24 counted other tests' rows;
  - T-15 found real starvation, fixed in the migration;
  - one full-suite log was truncated by my own `tail`, so the suite was re-run with the JSON reporter;
  - the regression failures listed in §10.
- Performance: the terms-lookup concurrent p95 failure (§11).
- CI attempt 1 failed on formatting (§12).

## 15. No real Stripe operations

No Stripe API call, dashboard change, webhook endpoint change (G-1) or object creation was made. V1 was not executed.

## 16. Switch state

`plan_changes`, `credit_rollover` and `signup_credits` are **off**. AI and final PDF generation stay disabled.

## 17. Deployment

No hosted migration, no production database change and no Vercel deployment. Nothing is live.
