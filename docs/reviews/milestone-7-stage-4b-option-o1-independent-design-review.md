# Milestone 7 — Stage 7.4b: Option O-1 independent design review

**Status: REVIEW ONLY.** This document is not a design approval, an implementation authorisation or an acceptance. It changes no code, SQL, migration, rollback, test, configuration or switch.
**Date:** 2026-12-18

| Item | Value |
|---|---|
| Specification reviewed | `docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md` |
| Commit reviewed | `1dccf6a42e57f0a425997de5fefb828bed8e355b` |
| HEAD observed at review start | `1dccf6a42e57f0a425997de5fefb828bed8e355b` (branch `claude/trusting-newton-z6kose`, clean working tree) |
| Code baseline for the "today" behaviour | application `39e04be`/`f9af4cf` (unchanged at `1dccf6a`), migrations up to `20261218003850` |
| Reviewer | An independent AI review agent (Claude), started by the coordinating Claude Code session. That session wrote the specification. The reviewer received only the review brief and the repository, not the author's reasoning or working notes. The reviewer did not author or edit the specification. |
| Method | Reading the source and documents, and read-only `git` (`log`, `rev-parse`, `status`). No tests, benchmarks, database, Stripe or network operations. |

**Verdict (detail in §7): APPROVE WITH CONDITIONS.** The design is approved subject to conditions C-1 to C-8. These are corrections to the specification text and its test plan, plus one owner amendment (O1-D11). They must be in a revised specification before O1-D10 (implementation authorisation) is considered. **No implementation is authorised by this review.**

---

## Contents

1. [Files inspected](#1-files-inspected)
2. [Phase 1 — The existing system, and discrepancies with the specification](#2-phase-1--the-existing-system-and-discrepancies-with-the-specification)
3. [Phase 2 — Claims verified as correct](#3-phase-2--claims-verified-as-correct)
4. [Findings](#4-findings)
5. [Phase 3 — Performance and measurement](#5-phase-3--performance-and-measurement)
6. [O-4 and O1-D7](#6-o-4-and-o1-d7)
7. [Verdict and conditions](#7-verdict-and-conditions)
8. [Outstanding owner decisions](#8-outstanding-owner-decisions)
9. [Boundaries confirmation](#9-boundaries-confirmation)

---

## 1. Files inspected

**Application**
- `lib/payments/webhook.ts`:
  - `rpc` (60–64), entry point and errors (69–112), dispatch (130–160);
  - `singleOpen` (388–391), `observeSubscription` (432–532);
  - `paymentJsonFromInvoice` (545–566), `linePrice` and `isProration` (578–589);
  - `classifyInvoice` (599–619), `billedProductKey` (622–630), `invoiceContext` (639–656), `deferIfAwaitingAcceptance` (666–674);
  - `applyInvoicePaid` (676–767), `applyInvoiceFailed` (769–800);
  - reconciliation (880–940).
- `lib/payments/stripe.ts`: `retrieveInvoice` (82), `isoFromUnix` (149–150) and `idOf` (153–154).

**Migrations**
- `supabase/migrations/20261217003800_plan_changes.sql`:
  - `app.subscription_terms_at` (285–306), `subscription_terms_for_invoice` (309–331), `app.plan_change_lock` (337–352);
  - `app.try_accept_plan_change` (742–), `observe_subscription` (938–1111);
  - `record_invoice_paid` (1114–1166), `record_invoice_non_standard` (1169–1244), `record_payment_failed` (1247–1271), `record_charge_refund` (1277–).
- `supabase/migrations/20261217003700_subscription_change_safety.sql`: `app.subscription_change_pending` (152–159), `app.subscription_terms` (163–169), other lock sites.
- `supabase/migrations/20261215000600_credit_functions.sql`: `app.lock_balance` (21–32), `app.upsert_payment` (272–315).
- `supabase/migrations/20261215000100_foundation.sql`: `app.now()` (72–77).
- `supabase/migrations/20261215000400_billing_operations.sql`: `credit_products` and `subscriptions` definitions.
- `supabase/migrations/20261215001700_billing_stripe.sql`: `known_stripe_payments` (466–476).
- `supabase/migrations/20261216003300_credit_rollover_signup.sql`: `app.ensure_allowance_locked` (589–605).
- `supabase/migrations/20261218003850_invoice_read_context.sql`: the whole file.

**Rollbacks**
- `supabase/rollback/20261218003850_invoice_read_context.down.sql`: the whole file.
- `supabase/rollback/20261217003800_plan_changes.down.sql`: the header, the U-2 guard (1–37) and the drop and re-create sites.

**Tests**
- `tests/unit/classify-invoice.test.ts`.
- `tests/integration/db/invoice-read-context-webhook.test.ts`: clock harness and T-11 deferral.
- `tests/integration/db/plan-changes.test.ts`: clock harness.
- `tests/migration/stage74b-read-context.test.ts`: rollback-file usage.
- `tests/migration/perf-invoice-e2e.test.ts`: Option B harness, clocks and trace.
- `tests/support/fake-stripe.ts`: invoice and lines shape.
- File list of `tests/integration/db/` (billing, subscription-changes, plan-changes*, invoice-read-context*).

**Documents**
- `docs/reviews/milestone-7-stage-4b-performance-correction-specification.md`: §A.2, §D.4, §E.1, §G.3.
- `docs/reviews/milestone-7-stage-4b-performance-correction-implementation-report.md`: §12–§15.
- `docs/reviews/milestone-7-stage-4b-independent-audit-and-performance-investigation.md`: D1, D2, D0 against D1, O-1 to O-4.
- `docs/reviews/milestone-7-stage-4a-specification.md`: §E.
- `docs/reviews/milestone-7-stage-4b-performance-verification.md`: the 7.4a fixture.
- `docs/decisions/0001-open-decisions.md`: D-R3-4, and the U-1 to U-6 record and its acceptance text.

---

## 2. Phase 1 — The existing system, and discrepancies with the specification

### 2.1 The current paths, confirmed

**`invoice.paid` (webhook.ts 676–767)** runs in this order:
1. `retrieveInvoice` (Stripe);
2. `observeSubscription`: three PostgREST requests;
3. `invoiceContext`: C-2, one request;
4. `deferIfAwaitingAcceptance`: application clock `deps.now?.() ?? new Date()`;
5. `classifyInvoice`;
6. `record_invoice_paid`, with a `CHANGE_PENDING` catch that falls through to non-standard;
7. on the non-standard path, `billedProductKey`;
8. `link_payment_charge`, e-mail, `finish_stripe_event`.

The regular path takes 9 requests, as the specification states.

**`invoice.payment_failed` (769–800)** takes 8 requests. `record_payment_failed` (3800: 1247–1271):
- takes no balance lock and no row lock;
- does not fail when the subscription is missing;
- records **no period** (it calls `upsert_payment` without the period arguments).

**C-2 (3850)** is STABLE, SECURITY INVOKER, empty `search_path`, `service_role` only.
- It does not check the organisation itself. The `FORBIDDEN` (42501) comes from `subscription_terms_for_invoice`, which it calls.
- The period line is the first line, in order, whose price maps through `product_for_stripe_price` to a key starting `plan_`. That function counts only `active` products. Proration lines and negative amounts are included.

**`app.now()`** is `coalesce(app.clock_override.fixed_now, now())`, STABLE SECURITY DEFINER. `now()` is the transaction start time, so it is fixed **before** any lock wait.

**Invoice retrieval** (`stripe.ts:82`) is `client.invoices.retrieve(id, { expand: ['payments'] })`. Nothing paginates `lines` or checks `lines.has_more`. The fake (`fake-stripe.ts:286`) returns `{ object: 'list', data }` without `has_more`.

### 2.2 Discrepancies between the specification and the code

| # | Specification | Actual | Effect |
|---|---|---|---|
| P-1 | §4.2 step 4 and §1.1: fallback expression "line 645" | `webhook.ts:647` | Citation only |
| P-2 | §4.2 step 9: `CHANGE_PENDING` catch "lines 734–738" | `webhook.ts:730–734` | Citation only |
| P-3 | §4.2 step 11: clamps "lines 753–757" | `webhook.ts:749–753` | Citation only |
| P-4 | §1.3: C-2 "calls `product_for_stripe_price` per line" | It stops at the first plan match (`exit`). Null and empty prices are skipped | Citation only |
| P-5 | §0 and Appendix A: non-standard today is "9 + one request per priced line" | k is the number of priced, non-negative lines **up to the first plan match**. A regular class that hits `CHANGE_PENDING` adds one more request | The count is slightly mis-stated. The direction of the saving is right |
| P-6 | §4.2 step 2: "`FORBIDDEN`… as C-2 does today" | Raised by `subscription_terms_for_invoice` inside C-2, and earlier by `observe_subscription` (3800:993–995) | Wording |
| P-7 | §4.1: "at most 100 elements (the same as Stripe's default line page)" | The retrieval does not paginate or check `has_more`. To the reviewer's knowledge (not verified against Stripe here; no network), the embedded `lines` page is smaller than 100 by default. Either way, completeness is **not guaranteed** by the code | See **F-02** |
| P-8 | §5.1 row 1: "null `stripe_price_id` never matches" is described as "same" | In TypeScript, `linePrice(l) === terms.stripe_price_id` is `true` when both are `null`. `StoredTerms.stripe_price_id` is nullable, and `credit_products.stripe_price_id` is nullable | See **F-07** |
| P-9 | §12.3: other errors differ only "by the function name in the prefix" | Today: `plan_change_requests: multiple open requests` (webhook.ts:389). O-1: `record_subscription_invoice_paid: MULTIPLE_OPEN_REQUESTS…` | The operator-visible text changes. See **F-09** |
| P-10 | §6.4 and §14.4: "measured server time 0.43 / 0.63 ms per C-2 call" | The investigation's D2 figures include `track_functions` overhead (investigation §D2 heading) | The estimate is slightly conservative |
| P-11 | §14.2: twin `m7_e2e_74b` is "3700 + 3800 + 3850 + 3860" | The fixture is `stage72Files` + 3400–3700 + 3800 + 3850 (+ 3860) | Wording |
| P-12 | §15 and §17 list the changes to approved items | The decision register's performance acceptance text says "**Exactly nine** PostgREST requests per measured `invoice.paid` is required but not sufficient". O-1 changes this to eight. That is not listed as a change or as an owner decision | See **F-04** |
| P-13 | §4.3: under O1-D4 = A "the same order" | The U-1 approval says "No other change to the failed-invoice workflow". A lock on that path is such a change | See **F-05** |

No discrepancy was found in:
- the lock order of `record_invoice_paid` and `record_invoice_non_standard`;
- the md5 signature list;
- the 3800 rollback's U-2 guard;
- the e-mail and outcome behaviour.

---

## 3. Phase 2 — Claims verified as correct

These claims were checked against the source and hold.

1. **Precedence of the classifier.** The order is proration → held → line count ≠ 1 → price → currency → amount (tax off) → regular. The §5.1 table preserves it. Step 9 (pending 7.4a change turns a regular class into `change_pending`) is equivalent to today's `CHANGE_PENDING` catch:
   - it applies only to a regular class;
   - other non-standard reasons are kept;
   - the period is unchanged.
2. **Period selection is preserved.**
   - The **recorded** period comes from the classifier's line: the first non-proration line at the stored price, else `lines[0]`, else the invoice period.
   - The **terms and deferral** period comes from C-2's line: the first line mapping to an active `plan_` product, else `lines[0]`, else the invoice period.
   - These are different lines for some non-standard invoices, exactly as today. For a regular invoice (one line at the stored price) they are the same line.
3. **Snapshots (§6.2).** In READ COMMITTED, a non-read-only PL/pgSQL function takes a fresh snapshot for each statement, including an assignment that evaluates a function call. A STABLE function uses its calling statement's snapshot. C-2 called after `lock_balance` therefore sees every acceptance committed by `observe_subscription`, which takes the same `lock_balance(org)` before `try_accept_plan_change`. The C1 race (acceptance between C-2 and the write) is closed. `app.subscription_change_pending` at step 9 is read under the same lock under which `observe_subscription` inserts changes. This depends on the transaction being READ COMMITTED (see **F-12**).
4. **Lock order.** Every function inspected takes `app.lock_balance(org)` **before** any `subscriptions` row lock, and before any request or payment row lock:
   - `observe_subscription` (3800:972–973);
   - `app.plan_change_lock` (346–348);
   - `record_invoice_paid` and `record_invoice_non_standard`;
   - `record_charge_refund` (1294–1295);
   - the 3700 functions at lines 206, 341, 422, 483 and 529.

   O-1 re-acquires locks already held (re-entrant within one transaction). It adds no new lock type and no new order. **No new deadlock cycle was found**, under O1-D4 A or B.
5. **Same-invoice concurrency and paid/failed races.**
   - Same-invoice paid deliveries are serialised by the balance lock.
   - Paid/failed order is already safe without a lock. `payments.stripe_invoice_id` is unique and `upsert_payment` is `on conflict do nothing`. A failed record after a paid one returns the paid row unchanged. A paid record after a failed one changes it to `paid` (3800:1155–1160, 1206–1225).
6. **Idempotency.**
   - `begin_stripe_event` is unchanged.
   - `record_invoice_non_standard` returns `duplicate` for an existing non-standard or regular row.
   - E-mails are keyed by `deliveryKey`.
   - A retry after `link_payment_charge` fails re-enters the write idempotently.
7. **Organisation checks and U-6.**
   - Step 2 raises `FORBIDDEN` before any lock. This is stricter than `observe_subscription`, which locks the other organisation's row before raising.
   - The locked re-read is filtered by `organisation_id = p_org`, and `subscriptions.organisation_id` is never updated by any migration.
   - The open-request read stays keyed by Stripe subscription id. It now runs only after the subscription is proven to belong to `p_org`.

   O-1 **does not widen** the U-6 exposure. The inputs come from a server-retrieved Stripe invoice and the execute grant is `service_role` only.
8. **SECURITY DEFINER and INVOKER.**
   - C-2 (invoker), called from the definer function, runs with the owner's rights.
   - `subscription_terms_for_invoice` and `app.subscription_terms_at` keep their own definer semantics.
   - `app.subscription_terms` (3700) is SQL STABLE invoker and works when called by the owner.

   The rationale of performance-correction §E.1 ("cannot do anything its caller could not") no longer describes how C-2 is called. §15 D-2 acknowledges a different call site. This is acceptable because the caller is a definer function that is `service_role`-only.
9. **First sight.** `observe_subscription` inserts the subscription and its `initial` terms row and commits before the new call. Step 2 then finds the row. `app.subscription_terms_at` returns the first row for periods before `effective_from`. Unchanged.
10. **Deferral clock (§5.3).**
    - `app.now()` is transaction start time, or the test override.
    - The harnesses (`plan-changes.test.ts:58–61`, `invoice-read-context-webhook.test.ts:61–64`, `perf-invoice-e2e.test.ts:206–209`) set both clocks together through `at()`.
    - The T-11 cases (−1 ms, exactly +24 h, period −1 s) carry over with the database clock.

    Moving to `app.now()` is consistent with the sweep and stalled detection, which already use it.
11. **U-1 (O1-D9).** Both new functions call the same C-2. The approved rationale ("both invoice paths must use the same period selection and historical terms logic") holds **if** steps 2–7 are one shared implementation (see **F-05**).
12. **Rollback chain.**
    - The 3800 rollback refuses while 3850 exists (U-2, `3800.down.sql:24–28`).
    - The proposed 3850 guard makes the order 3860 → 3850 → 3800 transitive.
    - 3860's precondition requires 3850.

    The claim that the 3800 rollback needs no change is **correct**. The 3800 rollback drops and re-creates `record_invoice_paid`, `record_invoice_non_standard` and `record_payment_failed` with their pre-3800 signatures, so 3860 must never survive a 3800 rollback. The transitive guard guarantees that.
13. **Terms fallback (§5.4).** `subscription_terms_for_invoice` returns null only when the subscription is not stored. Step 2 rejects that case, so the fallback is unreachable. It needs a `credit_products` read that the specification does not state (F-09).
14. **Non-standard amount clamping and billed-product rule.** The SQL port described in §4.4 and §4.2 step 11 matches `billedProductKey`: it skips null or empty prices and negative amounts, and takes the first `plan_` key. It also matches `Math.max(…, 0)`.

---

## 4. Findings

### 4.1 Summary

| Id | Severity | Summary | Blocks design approval? | Blocks implementation authorisation? |
|---|---|---|---|---|
| F-01 | **High** | §5.1's normative SQL uses `<>`, which yields NULL (treated as false) on null operands. A single line with a null price would pass as **regular** and grant an allowance | No (condition C-1) | **Yes**, until corrected |
| F-02 | Medium | Line completeness is not guaranteed (no pagination, `has_more` ignored). The 100 cap rests on an incorrect premise and would make an over-long invoice fail forever | No (C-2) | **Yes** |
| F-03 | Medium | New fatal `INVALID_INPUT` checks (currency regex, line cap, types) turn unusual but recordable invoices into permanent 500s: a missed payment record that also blocks its refunds and disputes | No (C-3) | **Yes** |
| F-04 | Medium | The approved acceptance text requires **exactly nine** requests. O-1 requires eight, and no owner decision covers the change | No (new O1-D11) | **Yes** |
| F-05 | Medium | Steps 1–7 are restated in two SQL functions, against U-1's anti-divergence rationale. O1-D4 = A goes beyond U-1's "no other change" scope | No (C-4) | **Yes** |
| F-06 | Medium | The tests do not prove equivalence end to end: the oracle (O-T5) bypasses the extraction layer, the generator coverage is unspecified, O-T6 has no differential harness, and named edge cases are missing | No (C-5) | **Yes** |
| F-07 | Low | Period-line divergence on `null === null` (TypeScript matches a null-priced line when the stored price is null; the SQL as specified does not) | No | Yes (decide: replicate or document) |
| F-08 | Low | The classifier is declared IMMUTABLE but parses `timestamptz` text (TimeZone-dependent, STABLE). `app.billed_product_key` is SECURITY DEFINER without need | No | No (fix in the revision) |
| F-09 | Low | Gaps in §4.2: the locked re-read finding no row, the `credit_products` read for the fallback, and the `MULTIPLE_OPEN_REQUESTS` text change | No | No (fix in the revision) |
| F-10 | Low | The return contract gives `timestamptz` JSON (`+00:00`). The e-mail payload today carries `toISOString()` (`.000Z`). The conversion must be normative | No | No (fix in the revision) |
| F-11 | Low | The 3850 rollback guard should test by function **name** (any signature), as 3850's own precondition does, and its refusal must leave the database unchanged | No | No (fix in the revision) |
| F-12 | Low | The snapshot guarantee assumes READ COMMITTED. It is not asserted | No | No (fix in the revision) |
| F-13 | Low (pre-existing) | A failed-then-paid regular invoice keeps a **null period** and the failed row's product. Reconciliation treats `failed` rows as known (`status <> 'pending'`), so a paid invoice is never reconciled if both paid events are lost | No | No (separate owner item; O-T12 must pin today's behaviour) |
| F-14 | Low (pre-existing) | An invoice recorded non-standard (`change_pending`) and re-delivered after the hold clears is accepted by `record_invoice_paid`. `paid_through` is extended and the allowance granted while the row stays `non_standard` | No | No (separate owner item; O-1 preserves it) |
| F-15 | Informational | The performance estimate is right in direction. Its magnitude at 8 sessions and its p95 effect are uncertain, and the §14.5 false-fail probability rests on 6 values (very wide uncertainty) | No | No |
| F-16 | Informational | Deferred invoices now take the balance lock on each Stripe retry. The lock hold for the same organisation grows by about the C-2 time | No | No |
| F-17 | Informational | O1-D4: A is not needed for payment-row correctness (§3 item 5). It gives a consistent locked snapshot for the failed path's product and deferral, and no new failure mode. Preferable, marginally | No | No |

### 4.2 Detail

#### F-01 — High — SQL null semantics in the classifier (§5.1 rows 5–8; §4.2 step 9)

**Location.** Specification §5.1 table, "SQL (O-1)" column:
- row 7: `upper(coalesce(currency, '')) <> upper(terms.currency)`;
- row 6: "same; null price fails";
- row 8: `coalesce(total, 0)`.

**Explanation.**
- In PostgreSQL, `x <> y` is NULL when either side is NULL, and `IF NULL THEN` takes the false branch.
- TypeScript `!==` is true for `null !== 'price_x'`.
- Row 6 as written in TypeScript is `!terms.stripe_price_id || linePrice(lines[0]) !== terms.stripe_price_id`. A literal SQL port, `price <> terms.stripe_price_id`, does **not** fail for a line whose price is null. Evaluation then continues to the currency and amount checks.

**Concrete failure.** An invoice with one line that has no price (`pricing.price_details` null, for example an amount-only invoice item), currency GBP, total equal to `amount_minor`, and tax off:
- today it is classified `price_not_stored_product`;
- a literal port classifies it **regular**: `record_invoice_paid` runs, `paid_through` is extended and an allowance is granted.

The same pattern applies to `!terms.stripe_price_id` when it is `''`: TypeScript treats an empty string as falsy.

**Consequence if unresolved.** An incorrect allowance and entitlement (billing integrity).

**Correction.**
- Make the SQL normative, using `IS DISTINCT FROM`, or explicit `IS NULL` / `= ''` tests, for every comparison in rows 1 and 5–8.
- Treat `''` as falsy wherever TypeScript does.
- Add O-T4 cases: a single line with a null price and with an empty-string price, currency and amount matching, both tax modes.

**Blocks.** Implementation, until the specification text is corrected. Not the design (condition C-1).

#### F-02 — Medium — Completeness of `lines` and the 100-line cap (§4.1)

**Explanation.**
- `retrieveInvoice` expands only `payments` (`stripe.ts:82`). `lines` is a paginated list object, and `has_more` is never read.
- If an invoice has more lines than the embedded page, today's classifier, C-2 and `billedProductKey` all see a truncated list.
- A regular class cannot result from truncation, because regular requires exactly one line. But the following can be wrong:
  - the reason (a hidden proration becomes `multiple_or_missing_lines`);
  - the billed product (`p_billed_product_key` null, so the period's terms product is recorded);
  - C-2's period line, and so the terms period.
- §4.1 justifies the cap of 100 as "Stripe's default line page". The code does not support this. If retrieval is later made complete, the cap turns an invoice with more than 100 lines into a permanent `INVALID_INPUT`.

**Consequence.**
- Wrong review metadata, and possibly a wrong recorded product, for very long invoices.
- With the cap, a payment that is never recorded (F-03).

**Correction.**
- Pass a completeness flag, for example `p_invoice.lines_complete = not has_more`, and the total line count.
- In SQL, treat an incomplete or over-long list as non-standard `multiple_or_missing_lines` (never regular). Never treat it as `INVALID_INPUT`.
- Alternatively, paginate lines in the client (`invoices.listLineItems`; a Stripe read, no extra database request), with an explicit upper bound that degrades to non-standard.
- Model `has_more` in the fake and add a test.

**Blocks.** Implementation (condition C-2).

#### F-03 — Medium — Fatal validation turns recordable invoices into permanent failures (§4.1, §5.1 last paragraph)

**Explanation.** Today, an invoice with an unusual currency string or an unusual shape is still recorded, as `currency_mismatch` or `multiple_or_missing_lines`. Under O-1, these raise `INVALID_INPUT`:
- the currency regex `^[A-Za-z]{3}$`;
- the line cap;
- type checks on optional fields.

The result is 500 on every Stripe retry and on every reconciliation run. No payment row is written, so a later refund or dispute of that charge cannot be attributed either (`PAYMENT_NOT_YET_RECORDED`).

**Consequence.** A missed payment record and a stuck event, for data that today degrades safely to non-standard.

**Correction.**
- Keep `INVALID_INPUT` only for **structural programming errors**: a non-array `p_lines`, a missing line period, null required arguments, an unknown `p_tax_mode`.
- Route every data anomaly (currency format, line count, completeness) to a non-standard class that is recorded and reviewed.
- Add O-T11 cases that show each anomaly is **recorded** non-standard.

**Blocks.** Implementation (condition C-3).

#### F-04 — Medium — The "exactly nine requests" acceptance text (decision register, U-1/U-2 record; spec §14.2, §18 item 4)

**Explanation.** The register states that "Exactly nine PostgREST requests per measured `invoice.paid` is required but not sufficient". O-1 requires eight (§14.2, O-T7, §18.4). §15 and §17 do not list this as a change to an approved item.

**Consequence.** An implementation that meets O-1 would fail the recorded acceptance text, or would be accepted against an unamended criterion.

**Correction.** Add owner decision **O1-D11**: amend the request-count requirement for O-1 to "exactly eight for regular `invoice.paid` (seven for `invoice.payment_failed`); required but not sufficient". D-R3-4 itself is untouched.

**Blocks.** Implementation authorisation, until the owner decides.

#### F-05 — Medium — Duplicated invoice context, and U-1 scope (§4.2–§4.3, §8, O1-D4, O1-D9)

**Explanation.** §4.3 says "Steps 1–7 of §4.2". Written as two PL/pgSQL bodies, that restates in two places:
- validation;
- the organisation check;
- the lock;
- the C-2 call;
- the multiple-request check;
- the deferral rule;
- the terms fallback.

This is the divergence U-1 was approved to prevent. Separately, U-1 is scoped to "§G.3 only. No other change to the failed-invoice workflow". O1-D4 = A adds a balance and row lock to that workflow.

**Consequence.** Future drift between the paid and failed deferral or period logic, and an approval-scope ambiguity.

**Correction.**
- Specify one internal helper, for example `app.subscription_invoice_context_locked(p_org, sub, invoice, p_lines, p_invoice, p_lock boolean) returns jsonb`. It performs steps 1–7 and raises the same errors. Both public functions call it.
- Have O-T14 assert statically that neither public function restates the deferral rule.
- Have O1-D9 explicitly cover O1-D4 = A as a permitted change to the failed workflow.

**Blocks.** Implementation (condition C-4).

#### F-06 — Medium — Test adequacy (§13)

**Gaps.**
1. **O-T5** compares `app.classify_subscription_invoice(p_lines…)` with `classifyInvoice(inv)`, but the SQL input is the **extracted** `p_lines`. The extraction (`linePrice` on string and object prices, `isProration` on both parent kinds, `isoFromUnix`, `amount ?? 0`) is the new client code, and the oracle does not exercise it.
   - **Required:** generate Stripe-shaped `Invoice` objects, then compare `classifyInvoice(inv, terms, held, tax)` with `SQL(extract(inv), …)`, **including the period**.
   - The generator must include:
     - null, empty, string and object prices;
     - a null and an empty `stripe_price_id` in the terms;
     - a null `currency` and a null `total`;
     - negative and zero amounts;
     - prorations of both parent kinds;
     - zero, one and several lines;
     - lines whose period differs from the invoice period.
2. **O-T6** says the recorded state is "identical to the 3850 path", but the existing suites assert outcomes, not full state. **Required:** a differential harness that runs each case against 3850 and 3860 databases and compares the full rows:
   - `payments` (all columns but ids and timestamps);
   - `subscriptions.paid_through`;
   - allowances and lots;
   - audit events;
   - the e-mail **job payloads** byte for byte;
   - `stripe_events.status` and `stripe_events.error`.
3. **Missing cases:**
   - F-01 (single line with a null or empty price);
   - F-02 (`has_more`);
   - F-03 (anomalies recorded, not 500);
   - F-07 (null `stripe_price_id` with a null-priced line, period selection);
   - F-10 (e-mail period string format);
   - F-12 (isolation assertion);
   - the failed-then-paid regular path, pinning F-13's current behaviour;
   - a non-standard invoice re-delivered after the hold clears, pinning F-14's current behaviour;
   - the paid and failed paths of the **same** organisation concurrently under O1-D4 = A, with no deadlock;
   - a `record_invoice_paid` error other than `CHANGE_PENDING` (for example `UNKNOWN_PRODUCT`) still giving 500 with nothing written.
4. **O-T10** relies on a "test-only fault" inside a function. It must not add a fault hook to the production function body. It should inject through a separate test-only wrapper or a trigger in a disposable database.

**Blocks.** Implementation acceptance (condition C-5).

#### F-07 — Low — `null === null` in the period line (§5.1 row 1)

**Explanation.** `StoredTerms.stripe_price_id` is nullable (unit test "a stored product without a Stripe price…"). In TypeScript, `lines.find(l => !isProration(l) && linePrice(l) === terms.stripe_price_id)` matches the first non-proration **null-priced** line when the stored price is null. The specification's SQL never matches. The classification reason is the same (`price_not_stored_product` or earlier); only the **recorded period** can differ.

**Correction.** Either replicate the JavaScript semantics (`not distinct from`), or record the deviation as intended and align the oracle. O-T5 must include the case.

#### F-08 — Low — Volatility and privilege labels (§5.1, §4.4, §11.1)

- The classifier is declared IMMUTABLE but casts text to `timestamptz`, which depends on the `TimeZone` and `DateStyle` settings. It should be STABLE. Alternatively, it should return the timestamps as received and do no casts.
- `app.billed_product_key` needs no SECURITY DEFINER. It is called only from a definer function. Invoker is least privilege.
- Neither is exploitable today: `service_role` only, and not used in an index.

#### F-09 — Low — Unstated behaviour in §4.2

- **Step 3.** If the locked `… and organisation_id = p_org for update` finds no row, the specification should say it raises `NOT_FOUND` (P0002).
- **Step 7.** `app.subscription_terms(s, cur)` needs the `credit_products` row. State the read, or drop the unreachable fallback and raise if C-2's terms are null.
- **`MULTIPLE_OPEN_REQUESTS`.** The error text changes from `plan_change_requests: multiple open requests` (P-9). Either preserve the exact text, as is done for the deferral, or list the change in §12.3.

#### F-10 — Low — Period format in the return contract (§4.5)

**Explanation.**
- `jsonb_build_object` serialises `timestamptz` as `2030-03-03T09:00:00+00:00`, using the session `TimeZone` offset.
- Today's e-mail payload uses `isoFromUnix(...)`, which gives `2030-03-03T09:00:00.000Z`.

**Correction.**
- Make normative: "the client parses the returned timestamps and formats them with `new Date(x).toISOString()`".
- O-T6 compares the job payloads byte for byte.

#### F-11 — Low — The 3850 rollback guard (§11.3)

- Test by `pg_proc.proname in ('record_subscription_invoice_paid', 'record_subscription_invoice_failed')` in `public`, so that any signature blocks the rollback.
- Place the guard inside the first `do` block, before `set_config`.
- O-T2 should assert that the refusal leaves the database unchanged.
- Note that `tests/migration/stage74b-read-context.test.ts` reads this file (line 26). Its existing assertions must still hold after the edit.

#### F-12 — Low — Isolation assumption (§6.2)

The "snapshot after the lock" argument holds only in READ COMMITTED. Under REPEATABLE READ:
- the transaction snapshot would predate the lock wait;
- `FOR UPDATE` would raise serialisation errors.

**Correction.** At the start of each public function, assert `current_setting('transaction_isolation') = 'read committed'`, else raise. Add a test.

#### F-13 — Low, pre-existing — Failed-then-paid rows; reconciliation of failed rows

**Explanation.**
- `record_payment_failed` stores no period (3800:1268–1269).
- `record_invoice_paid`, on finding that failed row, updates only `status`, `paid_at` and `amount_total_minor` (3800:1155–1160). The period stays null, and the product stays the one recorded at failure. (`record_invoice_non_standard` does update both.)
- `known_stripe_payments` (1700:466–476) counts `failed` rows as known. Reconciliation therefore never re-applies a paid invoice whose row is still `failed`.

**Consequence.**
- Incomplete payment rows, which matter for refund and period attribution.
- A missed entitlement if both `invoice.paid` and `invoice.payment_succeeded` are lost after Stripe's retries.

**Assessment.** Not caused or worsened by O-1. O-T12 must pin today's behaviour. A separate owner item is recommended.

#### F-14 — Low, pre-existing — Non-standard to regular on a later delivery

**Explanation.**
1. An invoice is recorded `change_pending` (non-standard).
2. The 7.4a hold is then resolved.
3. A later delivery of the same invoice (`invoice.payment_succeeded`, or a Stripe retry) classifies regular.
4. `record_invoice_paid` finds the existing paid row (no status change), but still extends `paid_through` and calls `ensure_allowance_locked` (3800:1161–1165). The row keeps `billing_class = 'non_standard'`.

**Assessment.** The 7.4a §E table does not cover this case. O-1 preserves it unchanged. O-T6 must pin it. Whether it is desired is a separate owner question.

#### F-15 — Informational — Performance estimate (see §5)

#### F-16 — Informational — Lock hold

The balance lock is now held during C-2, validation and classification: about 0.4–0.6 ms of server work plus PL/pgSQL overhead. Deferred invoices take the lock on each Stripe retry before aborting. The effect is per organisation only. O-T9(d) measures it, as proposed.

#### F-17 — Informational — O1-D4

- **Option B** keeps today's failed path exactly. The C1-style race then remains for the failed row's **product key** and for the deferral decision only.
- **Option A** removes that race. It introduces no new failure mode: `observe_subscription` already took `lock_balance(p_org)` in the same webhook. It also introduces no new deadlock (§3 item 4).

The reviewer prefers A, provided O1-D9 covers it (F-05).

---

## 5. Phase 3 — Performance and measurement

**Round trips.** The claims of 9 → 8 (regular `invoice.paid`) and 8 → 7 (`invoice.payment_failed`) are correct against the code (§2.1). Non-standard paths save 1 + k requests, where k is as P-5 describes, plus one more when `CHANGE_PENDING` was hit.

**Estimate (§14.4).** The arithmetic was checked against the trace (implementation report §13) and against D2:
- one session: 2.29 − 0.43 ≈ −1.9 ms at p50;
- 8 sessions: 4.06 − 0.63 ≈ −3.4 ms at p50;
- against the systematic cost of 3850 versus 7.4a (+1.3 to +1.7 ms, and +0.7 to +2.2 ms), the expected effect against 7.4a is −0.2 to −0.6 ms and −1.2 to −2.7 ms at the mean.

The arithmetic is correct. Its credibility:
- **One session: credible.** Request latency there is mostly fixed round-trip cost.
- **8 sessions: direction credible, magnitude uncertain.**
  - The 4.06 ms per-request p50 includes queueing on a host that is 83–86 % CPU busy. Removing a request lowers load, but the saving is not strictly additive.
  - The D2 server times include `track_functions` overhead.
  - Some O-1 work is added: validation, classification, a second `subscription_change_pending` evaluation, the step 2 read, and JSON building.
- **p95: not predictable from p50 sums.** The specification says so.

**Noise model (§14.5).**
- The per-round A/A Δp95 standard deviations recompute to 2.60 ms (one session) and 2.86 ms (8 sessions) from the D1 table.
- With a true effect of 0, P(Δ > 5 ms) is 2.7 % and 4.3 %. P(at least one of 12 rounds fails) ≈ 35 %. At −1 ms it is ≈ 16 %. The specification's numbers reproduce.
- **However:**
  - each standard deviation rests on six values. Its 95 % interval is roughly 0.62× to 2.45× the estimate (χ², 5 degrees of freedom), so the "35 %" could plausibly lie anywhere from a few per cent to well over half;
  - the A/A pairs used one application. The formal comparison uses two applications (7.4a at `2ec84d5` and O-1), and their variances may differ;
  - the pooled checks are not modelled.

  The figure should be presented as indicative only.

**D-R3-4** stays as approved and unmodified:
- added p95 ≤ 5 ms **and** relative p95 slowdown ≤ 25 %;
- both, in every round and pooled;
- no failed round discarded, no selective re-run.

The specification complies (§14.1, §18.8). Its diagnostic measurements P-D1 to P-D4 are correctly labelled as not of record. The reviewer agrees they must never turn a failed round into a pass.

---

## 6. O-4 and O1-D7

### 6.1 O-4 (measurement methodology), assessed separately

O-4 is an owner decision on **method**, not on thresholds. This review proposes no threshold change and no treatment of a failed round as a pass. Facts relevant to the owner's decision:
- Under "every round must pass", **adding rounds increases** the chance of a false failure.
- **More cycles per round, or an unshared host, reduce** the noise of a round's p95. The standard error of a p95 falls roughly with the square root of the sample count.
- Any method change would need to be fixed **before** the O-1 measurement runs. Choosing it after seeing results would be selective re-running in effect.
- O-4 does not remove a systematic shift. It only makes per-round results resolve it.
- O-4 and O-1 are independent. O-1 can be measured under the current method, and a failure is then reported as a failure (§18 of the specification).

### 6.2 O1-D7 (temporary 7.4a checkout)

**Necessary?** **Yes**, for any Option B measurement of record. The baseline is defined as the 7.4a application (`2ec84d5`) against a 3700 twin, run alternately with the candidate (verification report §5.1, implementation report §12). There is no in-tree way to run the 7.4a invoice path. The alternatives fall short:
- P-D2 (O-1 against 3850) needs no checkout, but it does not measure against 7.4a;
- reusing earlier 7.4a numbers breaks the alternating, paired method;
- re-creating the 7.4a path inside the current tree is not the 7.4a application.

**What an authorisation should permit, precisely:**
1. One local, detached checkout of exactly `2ec84d55661a349fd95a9a4626644b403949a613` (for example `git worktree add --detach`) in a temporary directory outside the repository tree. Record the commit SHA.
2. Copy in exactly one file: the Option B harness from the O-1 implementation commit, with its SHA-256 recorded and shown identical to the in-tree file.
3. Install dependencies only from the 7.4a lockfile, through the package registry. No other network use.
4. Run only the Option B harness against the local twins `m7_e2e_74a` and `m7_e2e_74b`, with the method fixed in advance (three alternating rounds, four scenarios).
5. Remove the checkout afterwards (`git worktree remove` and `prune`), and record evidence of the removal in the report.

**It must exclude:**
- any edit to 7.4a application code;
- commits or pushes from the checkout;
- copying `.env` files or secrets other than the local stack's test keys;
- running any other test or benchmark from it;
- any Stripe, hosted database, deployment or paid service;
- keeping the checkout after the measurement;
- reuse for any other purpose.

O1-D7 is a measurement authorisation. It belongs with, or after, O1-D10, and is not part of design approval.

---

## 7. Verdict and conditions

**APPROVE WITH CONDITIONS** (design only).

The O-1a architecture is sound against the actual code:
- the existing write functions are composed, not changed;
- C-2 is read under the balance lock;
- the classifier is ported to SQL;
- the 3850 rollback is guarded.

The lock order and snapshot reasoning hold (READ COMMITTED). There is no new deadlock cycle. Organisation isolation is not weakened, and U-6 exposure is not widened. Idempotency and duplicate handling are unchanged. The rollback chain 3860 → 3850 → 3800 is correctly enforced without changing the 3800 rollback.

The conditions below are corrections to the specification and its tests. They must be in a **revised specification**, checked by a review of the changes, **before** O1-D10 is considered:

| # | Condition | From |
|---|---|---|
| C-1 | Normative null-safe SQL for every classifier comparison (`IS DISTINCT FROM`; `''` treated as falsy, as in TypeScript), with the named O-T4 cases | F-01 |
| C-2 | A line-completeness flag (or pagination); an incomplete or over-long list is non-standard, never `INVALID_INPUT`; `has_more` modelled in the fake | F-02 |
| C-3 | `INVALID_INPUT` limited to structural errors; data anomalies recorded as non-standard | F-03 |
| C-4 | One shared internal helper for steps 1–7; O1-D9 expressly covers O1-D4 = A | F-05 |
| C-5 | Extraction-inclusive oracle test with the stated generator coverage, a differential O-T6 harness, the missing cases, and no fault hooks in production bodies | F-06 |
| C-6 | Decisions recorded on F-07 (replicate or document) and on F-08 to F-12 (STABLE classifier, invoker `billed_product_key`, step 3 and step 7 behaviour, error text, timestamp formatting, guard by name, isolation assertion) | F-07–F-12 |
| C-7 | Owner decision O1-D11 on the request-count criterion | F-04 |
| C-8 | Corrected citations and counts P-1 to P-11 | §2.2 |

**Design approval is not implementation authorisation.** O1-D10 remains a separate, later owner decision. So does O1-D7, the measurement checkout. Stage 7.4b remains **NOT ACCEPTED**.

---

## 8. Outstanding owner decisions

| Id | Decision | Reviewer's position |
|---|---|---|
| O1-D0 | Approve O-1a as the design | Approve with conditions C-1 to C-8 |
| O1-D1 | Migration number `20261218003860` (3900 stays reserved for OD-2b) | Agree |
| O1-D2 | The SQL classifier is the single run-time source; TypeScript `classifyInvoice` is kept as the oracle | Agree, with C-1, C-5 and F-07 |
| O1-D3 | The deferral uses `app.now()` | Agree (verified, §3 item 10) |
| O1-D4 | Lock on the failed path: A or B | A preferred, marginally (F-17); needs O1-D9 scope (F-05) |
| O1-D5 | Guard on the 3850 rollback | Agree, with F-11 |
| O1-D6 | C-1 and C-2 unchanged | Agree |
| O1-D7 | Temporary detached `2ec84d5` checkout for the Option B measurement | Necessary for the measurement of record; scope as in §6.2; separate from design approval |
| O1-D8 | `link_payment_charge` stays separate | Agree |
| O1-D9 | Calling C-2 inside the database satisfies U-1 | Agree in substance, if C-4 holds; must also cover O1-D4 = A |
| O1-D10 | Implementation authorisation | Not before the revised specification meets C-1 to C-8 |
| **O1-D11 (new)** | Amend "exactly nine PostgREST requests per `invoice.paid`" to eight (regular) and seven (`invoice.payment_failed`) for O-1, still "required but not sufficient"; D-R3-4 unchanged | Needed (F-04) |
| **New item** | Pre-existing F-13 (failed-then-paid row completeness; reconciliation of `failed` rows) | Separate owner item; not part of O-1 |
| **New item** | Pre-existing F-14 (a non-standard invoice later accepted as regular) | Separate owner item; not part of O-1 |
| U-3 | Applying the 25 % relative threshold to Option A | Open; not resolved here |
| U-4 | Production latency measurement | Open; not resolved here |
| U-6 | Organisation checks on the open-request and stored-subscription reads | Open; not resolved here. O-1 does not widen it (§3 item 7) |
| O-4 | Measurement methodology | Open; assessed in §6.1; no threshold change proposed |

---

## 9. Boundaries confirmation

During this review:
- no source code, SQL, migration, rollback, test, configuration or feature flag was changed;
- no rollback or migration was executed, and no database was reset, modified or connected to;
- no benchmark or test was run;
- no git worktree, detached checkout or project copy was created;
- no Stripe API, hosted database, deployment, network service, paid service, AI processing or customer data was used.

U-3, U-4 and U-6 were not resolved. O-1, O-2, O-3 and O-4 were not implemented. All switches (`plan_changes`, `credit_rollover`, `signup_credits`) remain **off**.

The only file created is this report. It contains no secrets and no personal data. It was not committed or pushed by the reviewer.

**O-1 INDEPENDENT DESIGN REVIEW COMPLETE — NO IMPLEMENTATION CHANGES AUTHORISED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.**
