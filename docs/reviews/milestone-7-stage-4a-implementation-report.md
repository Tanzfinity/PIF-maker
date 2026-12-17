# Milestone 7, Stage 7.4a: subscription change safety, implementation report

**Status: IMPLEMENTED — INDEPENDENTLY AUDITED — OWNER ACCEPTED — CLOSED (2026-12-17).** Audit record: §15; owner acceptance: §16. The text below is kept as written at implementation and audit.

- Stripe test mode only.
- No live Stripe object, live payment, hosted migration, deployment or paid service.
- No Stripe API call was made for this stage: all Stripe behaviour was exercised with the fake Stripe client and with stripe-mock (§9.6).
- Switches `credit_rollover` and `signup_credits` stay **off**. AI stays disabled.
- No price, product key, credit quantity, plan term or credit-lot rule changed.
- Stage 7.4b (plan switching) is **not** implemented and not authorised. D7, D65, O3, O4, O5, O6 and T10 stay open.

Specification: `docs/reviews/milestone-7-stage-4a-specification.md` (committed in `3441f43`). This report refers to it as "the specification" and cites its sections (A–K).

## 0. Summary

Before 7.4a, a stored subscription's billing terms followed whatever Stripe reported. Changes made in Stripe outside the application overwrote the stored terms and could grant credits nobody had reviewed. Such changes include an anchor reset, a plan or interval change, or a prorated or off-catalogue invoice. Six defects (C1–C6, plus C7 for intervals) were reproduced against migration 3600 **before** any correction (§2).

Migration 3700 and the webhook refactor change this:

1. **Protected terms are never overwritten from Stripe (D76-A).**
   - The protected terms are the product, interval, credits per period, billing anchor and entitlement start.
   - Each difference is written once to the append-only `subscription_changes` table and sent to review.
   - Status, the current period and the cancellation fields still follow Stripe.
2. **Credits are held while a change is pending.** No invoice extends `paid_through` until staff resolve the change, so no new period's credits are granted on unreviewed terms. Credits already granted are untouched.
3. **Non-standard invoices are recorded without credits.** Prorated, off-catalogue, multi-line, wrong-currency, wrong-amount and held-period invoices become `payments` rows with `billing_class = 'non_standard'` and `credits_granted = 0` (check constraint).
   - Each is linked to its PaymentIntent and charge, and reviewed once.
   - Their refunds and disputes are recorded against them and never touch an allowance or `paid_through`.
4. **Staff resolution.** `resolve_subscription_change` is the resolution path: platform administrator only, a note is required, and resolutions are append-only and audited. Accepting a new plan is not possible; that is 7.4b.
5. **R-opt.** A daily, read-only `billing_subscription_check` re-reads each stored live subscription from Stripe and observes it through the same path. Batches hold 50 subscriptions, with a 100 ms pause between reads; the job stops at its deadline and logs failures.

**Results**
- Focused tests pass: 24 database, 12 static, 17 unit, 5 migration harness.
- Full regression (§9.2) passes locally: `unit` 450/450, `db` 496/496, E2E 30/30, build, lint, typecheck and format. The PDF tests need a local browser-path workaround, disclosed in §9.2.
- `migration` 107/108. The one failure (R5) is pre-existing and fails identically on the unchanged 3600 commit.
- D-R3-4 performance: 22/22 pass on the first run (§9.5).
- The real Stripe test-mode project was not run (§9.6).
- CI: run 50119400347 on `60ccdfd` passed on the first attempt (§10).

**Corrections and deviations.** Every correction made during implementation and every deviation from the specification is listed in §7 and §8. One deviation matters for the audit: **non-standard invoices write no second, per-payment `billing.review_required` row** (specification D.1). The existing per-event review is the single review. With both rows, every such invoice would have two reviews, which breaks acceptance criterion I.3 ("exactly one review"). It would also change an expected value in the 7.3b regression test 15, which H.6 and I.5 forbid (§8, deviation 1).

## 1. Authorisation and scope

- **Authorised:** the owner's instruction "I authorise implementation of PIF Studio Milestone 7, Stage 7.4a, according to the specification … Include the optional R-opt daily Stripe subscription reconciliation pass." (2026-12-17).
- **Scope followed:**
  - C1–C6 reproduced against 3600 first;
  - migration 3700 and its guarded rollback;
  - change detection with an append-only history;
  - protection of the stored anchor, plan, interval and allowance;
  - classification and recording of prorated and non-standard invoices;
  - refunds and disputes of non-standard payments;
  - the hold on credits while a change is unreviewed;
  - the staff resolution workflow;
  - R-opt;
  - tests, regression, performance, documentation, one CI run and this report.
- **Restrictions kept:**
  - Stripe test mode only;
  - no live payments, production deployment, hosted migration or paid service;
  - switches off;
  - prices and credit quantities unchanged;
  - credit-lot architecture unchanged (§6);
  - no 7.4b and no unrelated refactoring.
- **R-opt safeguards (owner's list) and where each is met:**

| Safeguard | Implementation |
|---|---|
| Read-only Stripe API access | `checkSubscriptions` calls only `api.retrieveSubscription` (`subscriptions.retrieve`); no Stripe write exists in the path (§4.4) |
| One scheduled run per day | Planned by the existing daily `billing_daily` job only. Job keys `billing_subscription_check:<day>:<first id>` make a same-day re-plan enqueue nothing twice |
| Bounded processing batches | At most 50 subscriptions per job (`BILLING_BATCH_SIZE`), paged by `subscriptions_for_stripe_check` (limit clamped to 1–500); each job has a 45 s timeout and checks its deadline before every read |
| Stripe rate-limit compliance | One read at a time per job, 100 ms pause between reads (about 10 reads a second per job, below Stripe's test-mode limit of 25 read requests a second); billing-lane jobs run one at a time per lane (Stage 4.6) |
| Idempotent processing | `observe_subscription` records each distinct difference once (`unique (subscription_id, fingerprint, occurrence)`, row lock); tested with replays and 10 concurrent observes |
| No duplicate review records | One `billing.review_required` per change row, written in the same transaction; reconciliation does not record a second one (`reviewRecorded`) |
| No automatic subscription modifications | Nothing is written to Stripe. Locally, only the non-protected fields that every webhook already syncs (status, current period, cancellation fields) follow Stripe; protected terms never change |
| No automatic approval of detected changes | Only `resolve_subscription_change` (service role, platform administrator id, note) resolves a change; R-opt never calls it |
| No credit grants from reconciliation itself | R-opt records no payment and extends no `paid_through`. The one allowance call it reaches is the existing current-period top-up, `ensure_allowance_locked`, which grants only a period already paid by a regular invoice and not yet allocated, as today's daily allowance batch does (§8, deviation 3). Tested: a detection run writes no ledger and no payment row |
| Failure logging and operational visibility | Each job result lists `checked`, `applied`, `review`, `failed` and `errors` (Stripe id plus error text, no payload); failures are also written to the function log; a failed read does not stop the batch; runbook `docs/operations/jobs.md` §5a |

## 2. Reproduction against 3600 (before any correction)

The reproduction ran first, on the local database at migration 3600, through `handleStripeWebhook` with the fake Stripe client. Observations (verbatim from the run log, identifiers shortened):

| Case | Observed at 3600 | Defect |
|---|---|---|
| C1 anchor reset in Stripe | `customer.subscription.updated` → `processed`; stored anchor changed from 2027-01-10 to 2027-04-20; three following renewals each left `allowance_available 0`; allowance indices `[0,1,2,3]` | Anchor overwritten; the renewals granted nothing (periods lost) |
| C2 plan change in Stripe (Starter → Business) | `processed`; stored product `plan_business`, 40 credits per period; audit had no review entry; next renewal granted 40 (`granted [5,40]`) | Plan overwritten without review; credits granted on unreviewed terms |
| C3 prorated invoice | `invoice.paid` → `needs_review`, **no payment row** for it; reconciliation listed it as unreconciled on every run; its refund failed (`processing failed`, event `PAYMENT_NOT_YET_RECORDED`) | Money received with no record; refund could never be applied |
| C4 refund of a proration (after D6 path) | Refund applied as if regular: `voided 5`; period 1 allowance `voided`; `paid_through` cut from 2027-06-05 to 2027-05-05 | A regular, paid period was voided |
| C5 full-price invoice for another product | First a manual Business invoice → review; then the renewal → `processed`, the stored product became `plan_business` and 40 credits were granted | Credits for a product the stored subscription does not have |
| C6 cancellation after moving to an unknown price | `needs_review`; stored `cancel_at_period_end` stayed `false` | Cancellation not synced |
| C7 interval change (annual → monthly) | `processed`; stored product `plan_monthly`, interval `month`, anchor 2027-10-13 (was 2027-08-09) | Interval and anchor overwritten |

The same 8 tests in `tests/integration/db/subscription-changes.test.ts` (C1–C7 plus C4b) assert the corrected behaviour. All 8 failed at 3600 and all pass at 3700.

## 3. Database: migration 3700 (`supabase/migrations/20261217003700_subscription_change_safety.sql`)

### 3.1 Preconditions (`M7_4A_PRECONDITION`)

- Every function it extends exists.
- The md5 of each extended or relied-on body equals the 3600 body:

  | Function | md5 |
  |---|---|
  | `sync_subscription` | `a9deba60…` |
  | `record_invoice_paid` | `3e433d30…` |
  | `void_allowance_for_refund` | `78c02e6e…` |
  | `app.dispute_hold` | `94dc9a28…` |
  | `app.dispute_release` | `c835bb15…` |

- None of the new objects exists.
- Both switches are off.

### 3.2 Schema

| Object | Content |
|---|---|
| `payments.billing_class` | `regular` (default) / `non_standard` |
| `payments.non_standard_reason` | `proration`, `change_pending`, `multiple_or_missing_lines`, `price_not_stored_product`, `currency_mismatch`, `amount_mismatch` |
| constraint `payments_non_standard_grants_nothing` | `billing_class = 'non_standard'` ⇒ `credits_granted = 0` and a reason |
| `subscription_changes` | The fields listed in the specification §B.2. `unique (subscription_id, fingerprint, occurrence)`. Composite FK to `subscriptions (id, organisation_id)`. Indexes `(organisation_id, detected_at desc)` and `(subscription_id, organisation_id)` |
| `subscription_change_resolutions` | `change_id unique`. `outcome` is one of `stripe_reverted`, `subscription_ended`, `stored_terms_kept`. `resolved_by` references `auth.users`. `note` is 3–500 characters. Indexes on `organisation_id` and `resolved_by` |

Both new tables have the following protections:
- the `reject_mutation` and `reject_truncate` triggers (append-only, also for `postgres` and `service_role`);
- RLS enabled;
- everything revoked from `public`, `anon`, `authenticated` and `service_role`, then `select` granted to `authenticated` and `service_role`;
- a select policy of `app.has_org_role(organisation_id, 'admin')`.

### 3.3 New functions (7; the specification names 5, see §8, deviation 4)

| Function | Grant | Role |
|---|---|---|
| `app.subscription_change_pending(uuid)` | none | A change exists with no resolution |
| `app.subscription_terms(subscriptions, credit_products)` | none | The stored terms as JSON, for comparisons and outcomes |
| `public.observe_subscription(...)` | service_role | Replaces the application's direct `sync_subscription` call (§3.4) |
| `public.record_invoice_non_standard(...)` | service_role | Records or converts a non-standard payment |
| `public.resolve_subscription_change(change, admin, outcome, note)` | service_role | Staff resolution |
| `public.pending_subscription_changes(org default null)` | service_role | The staff work list |
| `public.subscriptions_for_stripe_check(after, limit)` | service_role | R-opt keyset page |

### 3.4 `observe_subscription`

`observe_subscription` takes the organisation's balance lock and then `select … for update` on the subscription row (the same lock order as `sync_subscription`).

- **A new subscription** is stored by the unchanged `sync_subscription`. An unknown price raises `UNKNOWN_PRODUCT`.
- **Another organisation's subscription** raises `FORBIDDEN`, and nothing is written.
- **A stored subscription** is compared on five terms:
  - product: product id, or the price when it is unknown;
  - price;
  - interval;
  - credits per period;
  - anchor, at second precision.

  Then:
  - **No difference and nothing pending:** the unchanged `sync_subscription` runs. This is the only path that writes protected fields, and only when Stripe and the stored values already agree.
  - **Otherwise:**
    - Each new distinct difference gets one row. Its fingerprint is `md5(field|stored|reported)`. Its `occurrence` is 1, or the next number after a resolved `stripe_reverted` or `subscription_ended`. An anchor fingerprint resolved `stored_terms_kept` is never raised again.
    - Each new row gets one `billing.subscription_change_detected` audit entry and one `billing.review_required` entry (target `subscription_changes:<id>`).
    - Only the non-protected fields are updated: status, current period, `cancel_at_period_end`, `canceled_at`.
    - The current-period top-up runs (`ensure_allowance_locked`, unchanged).
    - It returns `held` while anything is pending, otherwise `synced`, plus `new_changes`, `pending` and the stored terms.

### 3.5 Extended functions (4; each body equals its 3600 body plus one marked branch)

The static test proves the "3600 body plus one branch" equality by removing the branch and comparing (§9.3).

| Function | Added branch |
|---|---|
| `record_invoice_paid` | `CHANGE_PENDING` raised while a change is pending (defence in depth; the application classifies such invoices first) |
| `void_allowance_for_refund` | For a non-standard payment: status `refunded`, `amount_refunded_minor` set, audit `credit.allowance_voided` with `voided 0` and `non_standard: true`. No allowance voided, `paid_through` not truncated |
| `app.dispute_hold` | For a non-standard subscription invoice: dispute recorded, nothing held (`held 0`, `non_standard: true`) |
| `app.dispute_release` | For a non-standard subscription invoice: nothing released or removed, no truncation (zeros, `non_standard: true`) |

### 3.6 `record_invoice_non_standard`

- Reads the payment row for the invoice first:
  - a `regular` or `non_standard` paid row returns `duplicate`, and is never reclassified;
  - a `pending` or `failed` row is converted to `paid`, `non_standard`;
  - otherwise a new row is inserted (`on conflict` on `stripe_invoice_id` covers concurrent deliveries).
- Writes `billing.non_standard_invoice` (target: the payment id; invoice id, amount, reason, billed product key).
- Grants nothing and moves no `paid_through`.
- Its review is the existing one (§8, deviation 1).

### 3.7 Postconditions (`M7_4A_POSTCONDITION`)

The postconditions check:
- the tables;
- the column checks;
- the grants (no `anon` or `authenticated` execute on any new or replaced function);
- RLS;
- the triggers;
- that the extended bodies contain their branch.

## 4. Application (`lib/payments/webhook.ts`, `lib/payments/jobs.ts`, `lib/jobs/handlers.ts`)

### 4.1 Event context

`dispatch` passes `{eventId, source}` to the handlers. Reconciliation and R-opt use `{eventId: null, source: 'reconciliation'}`.

### 4.2 `observeSubscription`

`observeSubscription` refactors `applySubscription`:
- A subscription that is not stored, with an unknown price, goes to review, as before.
- Otherwise it runs the existing duplicate-subscription check (D28), then `observe_subscription`.
- `held` with new changes returns `needs_review` with `reviewRecorded`, so reconciliation adds no second review. The webhook path also queues the staff alert, `billing_review_alert`.
- `held` with no new change returns `processed` ("change pending review").
- Customer e-mails use the stored product key.

### 4.3 Invoices

`classifyInvoice(inv, storedTerms, held, taxMode)` classifies against the **stored** terms. It is pure and table-tested. Precedence, as in specification A.1:

1. proration (any line with `parent.subscription_item_details.proration` or `parent.invoice_item_details.proration`; confirmed against the pinned SDK 23.3.0 types for API `2026-11-18.endive`);
2. change pending;
3. multiple or missing lines;
4. price not the stored product;
5. currency mismatch;
6. amount mismatch (only with `TAX_MODE=off`).

`applyInvoicePaid`:
1. Observes the subscription first.
2. **Regular** → `record_invoice_paid` (unchanged path, renewal e-mail unchanged). If it raises `CHANGE_PENDING` (a race with a concurrent observation), the invoice is recorded as non-standard instead.
3. **Non-standard** → `record_invoice_non_standard`, then the existing `link_payment_charge`. A first recording → `needs_review`; a duplicate → `processed`. No customer e-mail.

`applyInvoiceFailed` uses the observation and the stored product key. `expectedAmount`, now inside `classifyInvoice`, was removed.

### 4.4 R-opt

- `billing_daily` (fan-out path, when billing is configured) calls `planSubscriptionChecks`. It pages `subscriptions_for_stripe_check` 50 at a time and enqueues one `billing_subscription_check` job per page, with key `billing_subscription_check:<day>:<first id>` and a 45 s timeout.
- `billingSubscriptionCheckHandler` runs `checkSubscriptions`. For each id, it:
  1. checks the job deadline;
  2. pauses 100 ms (except before the first read);
  3. calls `api.retrieveSubscription` (read-only);
  4. calls `observeSubscription`, which records anything new.

  It returns `{checked, applied, review, failed, errors}`. Failures are also logged by Stripe id and error text.
- `subscriptions_for_stripe_check` lists stored subscriptions whose status is not `canceled` or `incomplete_expired`, ordered by Stripe id.

## 5. Review and resolution workflow

The workflow is specification D.2, with the runbook in `docs/operations/jobs.md` §5a:
1. Read `pending_subscription_changes()`.
2. Check the subscription in the Stripe dashboard (test mode).
3. Then one of:
   - **revert in Stripe** → `stripe_reverted`;
   - **end the subscription** → `subscription_ended`;
   - **anchor only** → `stored_terms_kept` (refused for product, price, interval and credit changes: `OUTCOME_NOT_ALLOWED`).
4. Resolve with `resolve_subscription_change('<change>', '<platform admin user>', '<outcome>', '<note>')`. Possible errors: `FORBIDDEN` (not a platform admin), `REASON_REQUIRED`, `NOT_FOUND`, `ALREADY_RESOLVED`. The resolution is audited as `billing.subscription_change_resolved`.

If a reverted difference is still present on the next read, a new occurrence and a new review are raised. Non-standard payments need no resolution; their review is the work item. Credits are never adjusted automatically; compensation goes through `admin_adjust_credits`, which requires a reason.

## 6. Credit-lot architecture (specification J): unchanged

- No credit, allowance, lot or ledger function was replaced except the four branches above.
- Each branch writes no lot and no ledger row: they set zero or skip.
- The 7.1 lot triggers, `LOT_DRIFT` (`PL001`), `reconcile_balances` and `reconcile_lots` are unchanged and pass (§9).
- Signup credits and rollover stay off; their tests pass with the switches off.

## 7. Corrections made during implementation (first attempts not concealed)

| # | Where | First attempt | Correction | Why it is a correction, not a weakened test |
|---|---|---|---|---|
| 1 | New test C3 | Expected 1 `billing.review_required` row; got 2 | The helper counts object reviews and per-event reviews separately | `finish_stripe_event` (1700) has always written a per-event review entry for every `needs_review` event. The first expectation ignored it. Later superseded by correction 7 |
| 2 | New static test | File filter included the 1800 file being compared | Per-file comparison | Test bug |
| 3 | New static test | Regex expected a comment that the body extractor strips | Whitespace-normalised `toContain` | Test bug |
| 4 | Migration 3700 | Integrity guard `PERF-L1` (Stage 2) failed: the composite FK `(subscription_id, organisation_id)` had no leading index | Index changed to `(subscription_id, organisation_id)` | The guard found a real missing index |
| 5 | Local rollback trial | First run failed on a script error (`begin` without `;`); nothing ran. The second was refused with `M7_4A_ROLLBACK_CHECK_FAILED` because test data existed | Fixed the script; local database rebuilt with `supabase db reset` (local only); `m7_base` template rebuilt | The refusal is the designed behaviour (F.2.2) |
| 6 | New test | Asserted `credits_granted = 5` on regular invoices | Assertion removed | Regular invoices store 0 in `credits_granted`; allowances are granted separately (1700). Wrong assumption in a new test |
| 7 | Migration 3700 and webhook | `record_invoice_non_standard` wrote its own per-payment `billing.review_required` (specification D.1). The full `db` run then failed the **existing** 7.3b test 15 (`billing.test.ts:2456`, expected 1 review, received 2) | The per-payment review row was removed; the existing per-event review (webhook) or `record_billing_review` (reconciliation, keyed by invoice) is the one review. The two new tests that asserted the per-payment row were changed to assert one event review and no object review | H.6 and I.5 forbid changing a regression expectation, and I.3 requires exactly one review. See §8, deviation 1. The 7.3b test was **not** changed |
| 8 | Typecheck | Implicit `any` in `planSubscriptionChecks` | Annotations | Compile error |

## 8. Deviations from the specification

1. **One review per non-standard invoice, without a per-payment `billing.review_required` row (D.1, fourth row; correction 7).**
   - The non-standard invoice is identifiable through `billing.non_standard_invoice` (target: the payment id).
   - Its single review is the existing entry: per event for webhooks; keyed by invoice id for reconciliation, which is idempotent.
   - D.1 together with the existing per-event row would give two reviews per invoice. That breaks I.3 and changes the 7.3b test 15 expectation (H.6/I.5).
   - Subscription changes keep their per-object review row as specified. For them, the event review and the change review coexist; this is what the C1–C7 and idempotency tests assert (one change review, one event review per needs_review event).
   - The audit should confirm which reading of D.1 it prefers.
2. **Seven new functions instead of five.** `app.subscription_terms` avoids repeating the terms JSON. `subscriptions_for_stripe_check` serves R-opt.
3. **R-opt can trigger the existing current-period top-up.**
   - `observe_subscription` calls `ensure_allowance_locked`, as `sync_subscription` always did.
   - This can allocate the current period only when a regular invoice already paid it and the allocation is missing. That is the same grant the existing daily `billing_allowance_batch` makes.
   - It never grants on unreviewed terms: a held subscription has `paid_through` frozen.
4. **R-opt pages subscriptions by Stripe id** through the new `subscriptions_for_stripe_check`, rather than by organisation through `subscribed_organisations()`. A subscription is the unit Stripe is read for, and the keyset is deterministic.
5. **R-opt runs only on the fan-out path** (`billing_fanout` on, the default since Stage 4.6). With fan-out off, the legacy single-job path is unchanged and does not run R-opt.
6. **Same-day re-plan keys.** The key uses the page's first Stripe id. If subscriptions are added between two same-day planner runs, page boundaries shift and one subscription can be read twice that day. This is harmless: the read-only observation is idempotent. The planner itself runs once a day.
7. **Tests** live in a new file, `tests/integration/db/subscription-changes.test.ts`, rather than a describe inside `billing.test.ts` (H.2). It keeps the 2,500-line regression file unchanged.
8. **`record_invoice_non_standard` reads first, then upserts.** The semantics are the same as the specified upsert, but a regular row is never touched.
9. **Credit-note style invoices** (negative totals): amounts are clamped at 0 in the payment row. Negative amounts are never stored as income.
10. **Separate alert for a change found during an invoice.** When `invoice.paid` itself reveals a change, the change review and alert are raised, and the invoice is then classified `change_pending`.
11. **`applyInvoiceFailed` continues for a held subscription.** It records the failure against the stored terms. Before, it only reviewed.
12. **Inventory updates outside the new files:**
    - `tests/integration/db/rls.test.ts`: table counts 39 → 41 and 31 → 33; matrix entries `---- ---- ---- ---- r--- r---` for both new tables; a fixture that creates one change and one resolution so RLS is tested on real rows.
    - `tests/migration/perf-rev3.test.ts`: a new `M7_PERF_74A` mode (twin at 3600, measured at 3700).

    No expected value of an existing assertion was changed.

## 9. Test results (local, 2026-12-17)

### 9.1 Focused

| Suite | Result |
|---|---|
| `tests/integration/db/subscription-changes.test.ts` (C1–C7, C4b, idempotency, resolution, append-only, defence in depth, isolation, e-mails, R-opt) | **24/24** |
| `tests/unit/migration-3700-static.test.ts` (H.1) | **12/12** |
| `tests/unit/classify-invoice.test.ts` (H.3.13 and handler registry) | **17/17** |
| `tests/migration/stage74a.test.ts` (H.5.19–21) | **5/5** (first run) |

### 9.2 Full projects

| Project | Result |
|---|---|
| `unit` | **450/450** |
| `db` (all of `tests/integration/**`, including the stripe-mock contract test) | **496/496** |
| `migration` (`M7_MIGRATION=1`, without the perf file; 14 files, including stage72, 73a, 73b, 73c, 74a, R1–R5 and rev3 triggers) | **107/108**. The one failure, R5 `allowances = generator: expected 32236 to be 32273`, is pre-existing: the identical failure, with the same numbers, occurs on the unchanged commit `3441f43` (3600) in a separate worktree. R5 applies only 3100 to a 3000 base and its generator derives its timeline from the current date. Not caused by 7.4a; not run in CI; reported for separate follow-up, not changed here |
| lint, typecheck, format | clean |
| E2E (`npm run test:e2e`, with the browser-path workaround below) | **30/30** |
| production build (`npm run build`) | **passed** |

**PDF environment note.**
- The first full `db` run had 33 failures: 32 PDF tests and 1 real failure (correction 7).
- The 32 PDF failures are environmental. The installed Playwright looks for `chromium_headless_shell-1259`, while this container has `chromium_headless_shell-1243`, and the PDF tests do not use `PDF_CHROMIUM_PATH`.
- With `PLAYWRIGHT_BROWSERS_PATH` pointing to a scratch directory holding a `-1259` symlink to the installed 1243 shell, all PDF tests pass.
- Nothing in the repository was changed for this. CI installs its own browser.

### 9.3 Static checks (H.1)

The static test (12/12, §9.1) checks the following:
- only the 4 named functions are replaced, and the 7 new ones are listed;
- each replaced body minus its marked branch equals its previous body;
- there are no top-level writes, and only `public.payments` is altered;
- `observe_subscription` writes no protected field and calls `sync_subscription` exactly twice (new subscription, agreement);
- the grants, RLS and triggers;
- the rollback check comes before the first change and restores the bodies exactly;
- no application file calls `sync_subscription` directly.

### 9.4 Rollback (`supabase/rollback/20261217003700_subscription_change_safety.down.sql`)

- `lock_timeout 5s`, then share-row-exclusive locks on `subscriptions`, `payments` and both new tables.
- It refuses (`M7_4A_ROLLBACK_CHECK_FAILED`) if any change, resolution or non-standard payment exists. Otherwise it restores the four bodies, drops the 7 functions, both tables, the constraint and both columns, and verifies the restored bodies by md5 (`M7_4A_ROLLBACK_POSTCONDITION`).
- The harness (H.5.20–21) shows:
  - on an empty history, it restores the exact 3600 schema, and 3700 re-applies;
  - each of the three refusal conditions leaves every object and row intact.

### 9.5 D-R3-4 performance (7.4a vs 7.3c twin)

Run alone (no other suite running):

```
M7_MIGRATION=1 M7_PERF_74A=1 M7_PERF_CYCLES=400 M7_PERF_CONC_CYCLES=50 \
  npx vitest run --project migration tests/migration/perf-rev3.test.ts
```

- **Twin:** 3100–3600, i.e. 7.3c.
- **Measured:** the same plus 3700.
- **Rounds:** three, in alternating order, with 10 warm-up cycles.
- **Thresholds (Stage 7.2), both mandatory for every measurement:** relative p95 slowdown ≤ 25 % **and** additional p95 latency ≤ 5 ms. (Corrected after the independent audit: an earlier version of this line said "or". The results below are unchanged; each of the 22 measurements passes both limits, as its verdict records.)
- **Result: all 22 measurements pass on the first run.** The largest p95 increase is +6.5 % (`grant`, concurrent) and +0.91 ms (`subscription_hold`, concurrent).
- The single-session decreases, down to −23 % for `subscription_hold`, are run-to-run variation. 3700 changes none of the measured functions except the four branches, and none of those is on a measured path for regular payments.
- The D-R3-4 set does not include the new webhook-path functions (`observe_subscription`, the `exists` check added to `record_invoice_paid`); specification B.8 describes their cost.
- Evidence: `$TMPDIR/m7-evidence/perf-7.4a-vs-7.3c.json` (local, not committed).

| Mode | Operation | Samples (after) | p95 before (ms) | p95 after (ms) | Added (ms) | Change | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| single | `admin_adjustment` | 1170 | 1.97 | 1.88 | -0.08 | -4.3 % | pass |
| single | `allocation` | 1170 | 3.87 | 3.84 | -0.02 | -0.6 % | pass |
| single | `commit` | 1170 | 4.16 | 3.93 | -0.23 | -5.6 % | pass |
| single | `dispute_hold` | 1170 | 2.79 | 2.70 | -0.08 | -3.0 % | pass |
| single | `dispute_release` | 1170 | 2.60 | 2.51 | -0.08 | -3.2 % | pass |
| single | `expiry` | 1170 | 2.67 | 2.57 | -0.10 | -3.9 % | pass |
| single | `grant` | 1170 | 2.54 | 2.48 | -0.07 | -2.7 % | pass |
| single | `purchased_hold` | 2340 | 5.29 | 4.76 | -0.53 | -10.1 % | pass |
| single | `refund` | 1170 | 2.01 | 1.99 | -0.01 | -0.7 % | pass |
| single | `release` | 1170 | 2.96 | 2.50 | -0.46 | -15.6 % | pass |
| single | `subscription_hold` | 1170 | 6.32 | 4.86 | -1.46 | -23.1 % | pass |
| concurrent | `admin_adjustment` | 960 | 7.44 | 7.17 | -0.27 | -3.6 % | pass |
| concurrent | `allocation` | 960 | 11.19 | 11.72 | +0.53 | +4.8 % | pass |
| concurrent | `commit` | 960 | 10.99 | 11.44 | +0.44 | +4.0 % | pass |
| concurrent | `dispute_hold` | 960 | 8.50 | 8.79 | +0.30 | +3.5 % | pass |
| concurrent | `dispute_release` | 960 | 7.93 | 8.42 | +0.48 | +6.1 % | pass |
| concurrent | `expiry` | 960 | 8.39 | 7.87 | -0.52 | -6.3 % | pass |
| concurrent | `grant` | 960 | 7.90 | 8.41 | +0.51 | +6.5 % | pass |
| concurrent | `purchased_hold` | 1920 | 13.04 | 13.44 | +0.41 | +3.1 % | pass |
| concurrent | `refund` | 960 | 7.54 | 7.62 | +0.08 | +1.1 % | pass |
| concurrent | `release` | 960 | 8.18 | 8.50 | +0.32 | +3.9 % | pass |
| concurrent | `subscription_hold` | 960 | 14.45 | 15.36 | +0.91 | +6.3 % | pass |

### 9.6 Stripe

- **No Stripe API call was made in this stage.** The `livemode:false` check was therefore not needed. No Stripe object was created, read or changed.
- All Stripe behaviour was tested with the fake Stripe client (`tests/support/fake-stripe.ts`) and the stripe-mock contract test (`tests/integration/stripe/contract.test.ts`, in the `db` run, passed).
- **Not run: the `stripe` project** (`tests/stripe-test-mode/run.test.ts`, `STRIPE_TEST_MODE_RUN=1`). It creates test-mode customers, subscriptions, invoices, refunds and disputes in the Stripe test account. H.6 lists it among the regression projects, but the specification puts any test-mode Stripe run under a separate authorisation, and the 7.4a instruction did not give one. Its renewal, refund, dispute and cancellation paths go through the refactored `observeSubscription` and `applyInvoicePaid`. The owner may authorise it, together with the optional proration and anchor-reset run, which would also capture a real proration fixture (§12).

## 10. CI

One CI run on the implementation commit `60ccdfd`: **run 50119400347, attempt 1, passed on the first attempt** (job `quality`):
- lint, typecheck and format;
- `unit` 450/450 (40 files);
- `db` 496/496 (38 files, including the PDF tests with CI's own browser, the veraPDF checks and the stripe-mock contract test);
- E2E 30/30;
- production build.

CI does not run the `migration` project (local only, §9.2) or the real Stripe test-mode project (§9.6). This report and the status entries were added afterwards in a documentation-only commit (`[skip ci]`).

## 11. Security and data integrity (specification G)

- **Access.**
  - The new tables are readable only by organisation admins (RLS) and the service role. Nothing can write them except the definer functions, and nobody can change or delete them (triggers, including for `postgres`).
  - The new functions are not executable by `anon` or `authenticated` (postcondition and permission matrix).
- **Isolation.** `observe_subscription` refuses another organisation's subscription (`FORBIDDEN`, nothing written). `record_invoice_non_standard` refuses an organisation mismatch (`NOT_FOUND`).
- **Audit content.** Audit rows hold identifiers, values of billing terms and reasons only, with no payload or customer content (D.1). Job failures are logged by Stripe id and error text.
- **Unchanged.** Signature verification, idempotent event processing (`stripe_events`), live-mode refusal and the D28 duplicate-subscription rule are unchanged.

## 12. Open items and production blockers (unchanged or new)

- **Fail-closed hold (K.3.1).** A changed subscription receives no new period credits until staff resolve it. This needs a staff response time and, while D73 is open, manual customer contact.
- **No staff UI.** Resolution runs through SQL by a platform administrator (runbook). The Platform Admin Console is a mandatory pre-launch milestone.
- **Proration fixtures are synthetic.** They follow the SDK types for the pinned API version. A captured test-mode fixture needs the optional test-mode run (H.6), which was not authorised separately and not done.
- **Blocks on 7.4b.** D7, D65, O3–O6 and T10 stay open; accepting a plan change is impossible until 7.4b.
- **Earlier blockers stand.** The production blockers from 7.3b §14 stand: T1–T10, D30, D31, legal review, live-payment approval, live price re-approval and Business benchmarking.

## 13. Files

| File | Change |
|---|---|
| `supabase/migrations/20261217003700_subscription_change_safety.sql` | New |
| `supabase/rollback/20261217003700_subscription_change_safety.down.sql` | New |
| `lib/payments/webhook.ts` | Event context, `observeSubscription`, `classifyInvoice`, invoice paths, `checkSubscriptions`, `tally` |
| `lib/payments/jobs.ts`, `lib/jobs/handlers.ts` | R-opt planner and handler |
| `tests/support/fake-stripe.ts` | Proration lines and `subscription_update`/`manual` billing reasons (fixtures only) |
| `tests/integration/db/subscription-changes.test.ts`, `tests/unit/migration-3700-static.test.ts`, `tests/unit/classify-invoice.test.ts`, `tests/migration/stage74a.test.ts` | New |
| `tests/integration/db/rls.test.ts`, `tests/migration/perf-rev3.test.ts` | Inventory and perf mode (§8, deviation 12) |
| `docs/billing/stripe.md`, `docs/database/schema.md`, `docs/operations/jobs.md`, `docs/decisions/0001-open-decisions.md`, `CLAUDE.md` | Documentation |

## 14. Stop

Implementation and the single CI run are complete. Nothing further will change until the independent technical audit and the owner's decision. Stage 7.4b is not started.

## 15. Independent technical audit (2026-12-17)

- **Verdict: ACCEPTED.** No blocking implementation defect was identified.
- **Scope reviewed directly:**
  - migration 3700 and its rollback;
  - webhook processing;
  - invoice classification;
  - R-opt;
  - the database tests;
  - this report.

  The subscription and billing protections F2–F7 were reviewed.
- **CI:** run 50119400347 on `60ccdfd` passed on its first attempt.
- **Accepted deviation:** one review per non-standard invoice, the existing per-event or reconciliation review, without the per-payment row of specification D.1 (§8, deviation 1).
- **Documented limitation:** R-opt scheduling (§8, deviations 5 and 6):
  - it runs only on the `billing_fanout` path;
  - same-day re-plan keys can read a subscription twice in one day, which is harmless and read-only.
- **Required documentation correction, made:** the D-R3-4 threshold wording in §9.5 now states that both limits (≤ 25 % and ≤ 5 ms at p95) are mandatory. No result changed.
- **Outstanding, not part of 7.4a acceptance:**
  - The pre-existing R5 migration test failure is tracked separately (§9.2). It fails identically at 3600.
  - The real Stripe test-mode run (`stripe` project, and the optional proration and anchor-reset run) remains outstanding. It needs a separate authorisation (§9.6).
  - **N10 remains a production blocker.** Administrator database functions trust the caller's administrator id and do not check `aal`; this includes `resolve_subscription_change`, which is service-role only and takes the platform administrator id as an argument. Every privileged entry point must enforce administrator identity and MFA before the Platform Admin Console becomes operational.
- **Restrictions kept by this correction:** documentation only. No application code, migration, database state, Stripe object or configuration, price, credit quantity, credit-lot architecture, switch or infrastructure changed. No test suite or CI was run for it.
- **Status:** Stage 7.4a is independently audited and ready for owner acceptance. **Owner acceptance has not been given.** Stage 7.4b is not started and not authorised; D7, D65, O3–O6 and T10 stay open.

## 16. Formal owner acceptance and closure (2026-12-17)

- **Owner decision:** Stage 7.4a, Subscription Change Safety, formally accepted by the owner.
- **Independent technical audit:** ACCEPTED (§15).
- **Commits:**
  - implementation `60ccdfd`;
  - documentation and audit corrections `7356570` and `4991653`.
- **CI:** run 50119400347 passed on the first attempt.
- **Performance (D-R3-4):** all 22 measurements passed both mandatory limits, relative p95 slowdown ≤ 25 % **and** additional p95 latency ≤ 5 ms (§9.5).
- **What 7.4a delivered:**
  - the C1–C7 protections, implemented and tested (§2, §9.1);
  - daily R-opt reconciliation;
  - migration 3700 and its guarded rollback.

  The approved credit-lot architecture is unchanged (§6).
- **Outstanding, not resolved by this acceptance:**
  1. The pre-existing R5 migration test failure, tracked separately.
  2. Real Stripe test-mode validation, which needs a separate authorisation.
  3. N10, administrator identity and MFA enforcement: a production blocker.
  4. D73, customer notification requirements: open.
  5. Production legal, accounting, privacy and infrastructure requirements, including T1–T10, D30, D31, legal review and live-payment approval.
- **Stage 7.4b is not authorised.** This acceptance does not cover plan switching, upgrades or downgrades, top-ups, proration rules, legacy switching or any new credit-lot functionality. D7, D65, O3, O4, O5, O6 and T10 stay open.
- **No changes made by this record:** no code, migration, database, Stripe or switch.
