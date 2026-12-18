# Milestone 7 — Stage 7.4b: Option O-1 specification (invoice classification inside the write call)

**Status: SPECIFICATION ONLY.** No implementation is authorised. Not approved. It needs independent review and owner approval.
**Date:** 2026-12-18

**Baselines:**
- approved 7.4b specification: `2ec84d55661a349fd95a9a4626644b403949a613`;
- approved performance-correction specification: `5be6926`;
- implementation: `39e04be`;
- independent audit and performance investigation: `9c0ebbd`.

**Context:**
- The 3850 correction is implemented, but Option B fails D-R3-4 in two 8-session first-sight rounds (implementation report §12).
- The investigation measured a systematic added cost of +0.7 to +2.2 ms mean, plus per-round 8-session noise with a standard deviation of about 2.9 ms. It identified O-1 (one fewer round trip) as the technically justified correction (investigation §2.8).

## Contents

- [0. Summary](#0-summary)
- [1. Existing workflow](#1-existing-workflow)
- [2. Proposed architecture](#2-proposed-architecture)
- [3. Affected functions and call paths](#3-affected-functions-and-call-paths)
- [4. Function designs](#4-function-designs)
- [5. Classification inside the database](#5-classification-inside-the-database)
- [6. Transactions, snapshots, locking and security](#6-transactions-snapshots-locking-and-security)
- [7. Idempotency, retries and billing state](#7-idempotency-retries-and-billing-state)
- [8. `invoice.paid` and `invoice.payment_failed`](#8-invoicepaid-and-invoicepayment_failed)
- [9. First sight, initial terms and historical classification](#9-first-sight-initial-terms-and-historical-classification)
- [10. Concurrency risks and failure modes](#10-concurrency-risks-and-failure-modes)
- [11. Migration, rollback and permissions](#11-migration-rollback-and-permissions)
- [12. Application integration](#12-application-integration)
- [13. Tests](#13-tests)
- [14. Performance measurement plan](#14-performance-measurement-plan)
- [15. Changes to the approved Stage 7.4b design](#15-changes-to-the-approved-stage-74b-design)
- [16. Risks](#16-risks)
- [17. Owner decisions required](#17-owner-decisions-required)
- [18. Acceptance criteria](#18-acceptance-criteria)
- [19. Boundaries](#19-boundaries)
- [Appendix A. Request counts](#appendix-a-request-counts)
- [Appendix B. Sources inspected](#appendix-b-sources-inspected)

---

## 0. Summary

**Feasibility.** Classification can be done inside the existing write operation without weakening the billing, security, transaction or idempotency guarantees, provided the design changes in §15 are approved.

**What O-1 does.**
- Two new database functions record a subscription invoice in **one request**: one for paid invoices and one for failed invoices.
- Inside one transaction, after the organisation's balance lock, each function:
  1. reads the invoice's own period, the open plan-change request and the terms of that period (the C-2 read);
  2. applies the deferral rule;
  3. classifies the invoice (paid only);
  4. calls the **existing, unchanged** write function: `record_invoice_paid`, `record_invoice_non_standard` or `record_payment_failed`.
- The invoice paths therefore lose the separate C-2 request.

**Request counts:**

| Path | Today (3850) | After O-1 |
|---|---:|---:|
| `invoice.paid`, regular (the Option B path) | 9 | 8 |
| `invoice.payment_failed` | 8 | 7 |
| Non-standard paid invoices | 9 + one request per priced line (`billedProductKey`) | 8 |

**Unchanged:**
- C-1 and `observe_subscription`;
- the event ledger;
- `link_payment_charge`, e-mail queueing and outcomes;
- the five existing write and rule functions;
- the switches (off).

**Main design changes (owner approval needed, §17):**
- The classification rules (7.4a §A.1) move from TypeScript into SQL.
- The deferral check uses the database clock.
- The invoice-period reads run under the balance lock.
- The failed-invoice path takes the balance lock.
- The 3850 rollback gains a guard.

**Expected effect (not measured).** About −1.9 ms at p50 with one session and about −3.4 ms with eight sessions, compared with 3850 (§14.4). That is larger than the measured systematic cost.

**Even with zero true overhead, the per-round D-R3-4 check can fail from noise** with a modelled probability of roughly 15–35 % across the 12 per-round checks (§14.5). This is stated so it is known before measurement. It is not a reason to change any threshold.

---

## 1. Existing workflow

Current code is at `39e04be`: `lib/payments/webhook.ts` and migrations up to 3850.

### 1.1 `invoice.paid` (`applyInvoicePaid`, `webhook.ts` lines 676–767)

| # | Step | Request |
|---|---|---|
| 1 | `begin_stripe_event` (event ledger, duplicate check) | 1 |
| 2 | `retrieveInvoice` (Stripe API) | — |
| 3 | `observeSubscription`: `retrieveSubscription` (Stripe), `org_for_stripe_customer`, C-1 `subscription_observation_context`, `observe_subscription` | 3 |
| 4 | `invoiceContext`: C-2 `invoice_classification_context` gives the period line, the open request and the terms of the period | 1 |
| 5 | `deferIfAwaitingAcceptance` (TypeScript, application clock) | — |
| 6 | `classifyInvoice` (TypeScript, pure; 7.4a §A.1) | — |
| 7a | Regular: `record_invoice_paid`. If it raises `CHANGE_PENDING`, fall through to 7b | 1 |
| 7b | Non-standard: `billedProductKey`, then `record_invoice_non_standard` | k + 1 (k = calls of `product_for_stripe_price`) |
| 8 | `link_payment_charge` | 1 |
| 9 | Regular, `subscription_create` or `subscription_cycle`: `queueBillingEmail` (`enqueue_job`) | 1 |
| 10 | `finish_stripe_event` | 1 |

The Option B path (regular, with an e-mail) takes **9 requests**: 1, 3×, 4, 7a, 8, 9, 10.

### 1.2 `invoice.payment_failed` (`applyInvoiceFailed`, lines 769–800)

Steps 1–5 as above, then:
- `record_payment_failed`;
- `queueBillingEmail('renewal_failed')`;
- `finish_stripe_event`.

That is **8 requests**.

### 1.3 Database side

**C-2** (3850) is STABLE and SECURITY INVOKER. It runs in its own transaction without the balance lock. It calls `product_for_stripe_price` per line, the open-request read and `subscription_terms_for_invoice`.

**The write functions** (3800 lines 1114–1265; unchanged by 3850) are SECURITY DEFINER:

| Function | Locks taken |
|---|---|
| `record_invoice_paid` | `app.lock_balance(org)`, then the subscription row `for update`; raises `CHANGE_PENDING` if `app.subscription_change_pending` |
| `record_invoice_non_standard` | the same; then the payment row `for update` |
| `record_payment_failed` | **no** balance lock |

---

## 2. Proposed architecture

```
observeSubscription  (unchanged: org, C-1, observe_subscription)
        │  committed
        ▼
record_subscription_invoice_paid(...)    one request, one transaction
   lock_balance(org) → subscription row
   C-2 read (period line, open request, terms of the period)   ← reused, not restated
   deferral rule (database clock)
   classification (SQL port of classifyInvoice; held flag + CHANGE_PENDING check)
   regular      → public.record_invoice_paid(...)            (existing, unchanged)
   non-standard → billed product (server side) →
                  public.record_invoice_non_standard(...)    (existing, unchanged)
        ▼
link_payment_charge, e-mail queueing, finish_stripe_event  (unchanged)
```

`invoice.payment_failed` uses `record_subscription_invoice_failed`. It runs the same first three steps, then calls `public.record_payment_failed` (existing, unchanged).

### 2.1 Design alternatives considered

| Variant | Description | Verdict |
|---|---|---|
| **O-1a (proposed)** | Classification in SQL; the existing write functions are composed, not changed | Proposed. One source of rules, applied atomically under the lock |
| O-1b | Optimistic: the client classifies against the terms from `observe_subscription` and sends the expected terms; the write call checks them and raises `TERMS_CHANGED`; the client then falls back to C-2 and writes again | Rejected. It needs a second validation path in SQL that restates the rules anyway, and a two-path client with a fallback that costs one more request than today. Harder to prove equivalent |
| O-1c | O-1a, and also fold `link_payment_charge` into the call (7 requests) | Out of scope ("classification inside the write call"). Possible later; owner option O1-D8 |

---

## 3. Affected functions and call paths

| Object | Change |
|---|---|
| `public.record_subscription_invoice_paid(...)` | **new** (§4.2) |
| `public.record_subscription_invoice_failed(...)` | **new** (§4.3) |
| `app.classify_subscription_invoice(...)` | **new**, pure (§5) |
| `app.billed_product_key(jsonb)` | **new**, read-only (§4.4) |
| `public.invoice_classification_context` (C-2) | unchanged; **called inside** the new functions instead of over HTTP |
| `public.subscription_observation_context` (C-1) | unchanged |
| `record_invoice_paid`, `record_invoice_non_standard`, `record_payment_failed`, `subscription_terms_for_invoice`, `product_for_stripe_price`, `observe_subscription` | unchanged (definitions checked by md5 pre- and postconditions) |
| `lib/payments/webhook.ts` `applyInvoicePaid`, `applyInvoiceFailed` | call the new functions; `invoiceContext`, `deferIfAwaitingAcceptance` and `billedProductKey` are no longer used on these paths |
| `lib/payments/webhook.ts` `classifyInvoice` | no longer used at run time; kept as the test oracle (O1-D2) |
| Reconciliation (`applyReconcileBatch` → `applyInvoicePaid`, line 914) | follows automatically; no separate change |
| `supabase/rollback/20261218003850_invoice_read_context.down.sql` | guard: refuse while a 3860 function exists (O1-D5) |

---

## 4. Function designs

Migration number **`20261218003860`** (O1-D1). Migration 3900 stays reserved for OD-2b.

### 4.1 Common input shapes

The client builds these from the Stripe invoice it retrieved, never from the webhook payload. The client **extracts** facts and applies **no** rule.

```
p_lines   jsonb  -- array, in invoice order; each element:
                 --   {"price": text|null, "start": timestamptz, "end": timestamptz,
                 --    "proration": boolean, "amount": integer}
p_invoice jsonb  -- {"currency": text|null, "total": integer|null,
                 --  "period_start": timestamptz|null, "period_end": timestamptz|null}
```

**Validation** (raise `INVALID_INPUT`, errcode 22023):
- `p_lines` is an array of at most 100 elements (the same as Stripe's default line page);
- in every element, `start` and `end` are present and parse, and `proration` is boolean;
- in every element, `price` is null or text and `amount` is an integer;
- `p_invoice` is an object.

Every rule that today reads `lines[0]` or the invoice period reads the same values from these inputs (§5.2).

### 4.2 `public.record_subscription_invoice_paid`

```sql
create function public.record_subscription_invoice_paid(
  p_org uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_lines jsonb,
  p_invoice jsonb,
  p_payment jsonb,
  p_held boolean,
  p_tax_mode text
) returns jsonb
language plpgsql volatile security definer set search_path = ''
```

**Body, in this order (normative):**

1. Validate the inputs (§4.1).
   - `p_org`, the subscription id, the invoice id, `p_payment` and `p_held` must not be null.
   - `p_tax_mode` must be `'off'` or `'stripe_tax'` (the `TaxMode` values in `lib/payments/tax.ts`).
2. Organisation check before any lock: `select organisation_id from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id`.
   - Not found: raise `NOT_FOUND` (P0002), as `record_invoice_paid` does today. Today's client only reaches the write when `observe_subscription` returned terms, so the subscription is stored.
   - Another organisation: raise `FORBIDDEN` (42501), as C-2 does today.
3. `perform app.lock_balance(p_org);`, then `select … from public.subscriptions where stripe_subscription_id = … and organisation_id = p_org for update`. This is the same lock order as `record_invoice_paid` (§6.3).
4. `v_ctx := public.invoice_classification_context(p_org, p_stripe_subscription_id, <prices from p_lines>, <starts from p_lines>, coalesce(<start of first line>, p_invoice->>'period_start'))`.
   - The fallback expression is the one in `webhook.ts` line 645.
   - The call is made after step 3, so its snapshot is taken after the lock is held (§6.2).
5. Open request: if `v_ctx.open_request_count > 1`, raise `MULTIPLE_OPEN_REQUESTS` (P0001). Today the client throws `plan_change_requests: multiple open requests`; the outcome is the same: 500, retry, nothing recorded.
6. Deferral (§5.3): if exactly one request is open, `effective_at <= v_period_start` and `app.now() < effective_at + interval '24 hours'`, raise `PLAN_CHANGE_IN_TRANSITION` (P0001). Nothing has been written, and the transaction aborts.
7. `v_terms := coalesce(v_ctx.terms, <current stored terms>)`, where the current stored terms are `app.subscription_terms(s, cur)` (§5.4).
8. `v_cls := app.classify_subscription_invoice(p_lines, p_invoice, v_terms, p_held, p_tax_mode)` (§5).
9. If `v_cls.regular` and `app.subscription_change_pending(s.id)`, then `v_cls := non-standard 'change_pending'` with the same period. This is the current `CHANGE_PENDING` catch (lines 734–738), now atomic.
10. Regular: `v_res := public.record_invoice_paid(p_org, sub, invoice, v_cls.period_start, v_cls.period_end, p_payment, v_terms->>'product_key')`. Return `{class: 'regular', payment_id, period_start, period_end, product_key, allowance: v_res}`.
11. Non-standard: call `public.record_invoice_non_standard` with:
    - the period from `v_cls`;
    - `p_payment` with the three amounts clamped to ≥ 0 (as in `webhook.ts` lines 753–757);
    - `p_billed_product_key = app.billed_product_key(p_lines)`;
    - `p_reason = v_cls.reason`;
    - `p_product_key = v_terms->>'product_key'`.

    Return `{class: 'non_standard', reason, status: v_res.status, payment_id, period_start, period_end, product_key}`.

Any exception aborts the whole transaction. Nothing is recorded, and the client answers 500 (§7.2).

### 4.3 `public.record_subscription_invoice_failed`

```sql
create function public.record_subscription_invoice_failed(
  p_org uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_lines jsonb,
  p_invoice jsonb,
  p_payment jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = ''
```

1. Steps 1–7 of §4.2.
   - Step 3 takes the balance lock only if **O1-D4 = A** (recommended).
   - Under O1-D4 = B, step 3 is a plain read without `for update`, and step 4 runs without the lock, as today.
2. `v_id := public.record_payment_failed(p_org, sub, invoice, p_payment, v_terms->>'product_key')`.
3. Return `{payment_id: v_id, product_key, period_start}`.

There is no classification and no grant. `paid_through` is not moved. This is unchanged from today.

### 4.4 `app.billed_product_key(p_lines jsonb) returns text`

STABLE, SECURITY DEFINER, `search_path = ''`. It is a port of `billedProductKey` (`webhook.ts` lines 622–630):
- take the first line in order whose `price` is not null or empty and whose `amount >= 0`;
- whose `public.product_for_stripe_price(price)` starts with `plan_` (`starts_with`, as in 3850);
- return that key, else null.

Note the deliberate difference from the period-line rule, kept exactly as today: the period line ignores amounts; the billed product skips negative amounts.

### 4.5 Return value contract (both functions)

The output is a JSON object with fixed keys. The client must not read anything else. `period_start` and `period_end` are `timestamptz`, which the client converts back to Unix seconds for the e-mail payload exactly as today (`isoFromUnix` of the same value).

---

## 5. Classification inside the database

### 5.1 `app.classify_subscription_invoice`

```sql
create function app.classify_subscription_invoice(
  p_lines jsonb, p_invoice jsonb, p_terms jsonb, p_held boolean, p_tax_mode text
) returns jsonb   -- {"regular": bool, "reason": text|null, "period_start": timestamptz, "period_end": timestamptz}
language plpgsql immutable security invoker set search_path = ''
```

It is pure: no table read. It is a line-for-line port of `classifyInvoice` (`webhook.ts` lines 599–619).

| # | TypeScript (today) | SQL (O-1) |
|---|---|---|
| 1 | `ownLine` = first line with `!proration && price === terms.stripe_price_id` | same, in array order; null `stripe_price_id` never matches |
| 2 | `ref = ownLine ?? lines[0]`; period = `ref.period`, else the invoice period | same; the invoice period from `p_invoice` |
| 3 | any proration line → `proration` | same, checked first |
| 4 | `held` → `change_pending` | `p_held` → `change_pending` (§4.2 step 9 adds the database check after classification, as today) |
| 5 | `lines.length !== 1` → `multiple_or_missing_lines` | `jsonb_array_length(p_lines) <> 1` |
| 6 | `!terms.stripe_price_id \|\| price(lines[0]) !== terms.stripe_price_id` → `price_not_stored_product` | same; null price fails |
| 7 | `upper(currency ?? '') !== upper(terms.currency)` → `currency_mismatch` | `upper(coalesce(currency, '')) <> upper(terms.currency)` |
| 8 | `taxMode === 'off' && (total ?? 0) !== terms.amount_minor` → `amount_mismatch` | same, `coalesce(total, 0)` |
| 9 | otherwise regular | same |

`upper()` and JavaScript `toUpperCase()` agree for ISO currency codes (ASCII). The validation of §4.1 requires `currency` to match `^[A-Za-z]{3}$` or be null; anything else is `INVALID_INPUT`.

### 5.2 Single source of rules (O1-D2)

After O-1 the SQL function is the only run-time classifier.

`classifyInvoice` stays in `lib/payments/webhook.ts`, exported but unused at run time, as the **test oracle**. A property test (§13, O-T5) checks that the two agree on generated invoices. The existing unit tests (`tests/unit/classify-invoice.test.ts`) keep testing the oracle.

**Alternative (owner decision):** delete the TypeScript version and keep only SQL tests. That loses the independent oracle, so it is not recommended.

### 5.3 Deferral rule

| | Today (TypeScript) | O-1 (SQL) |
|---|---|---|
| Rule | `boundary <= periodStart*1000 && now < boundary + 24 h` | `effective_at <= v_period_start and app.now() < effective_at + interval '24 hours'` |
| Clock | `deps.now?.() ?? new Date()` (application clock) | `app.now()` (database clock: transaction time, overridable in tests by `setClock`) |

**Consequences of the clock change (O1-D3):**
- In production the two clocks differ by the host clock skew. The 24-hour window then shifts by that skew, which is irrelevant at this scale.
- In tests both clocks are already set together (`at()` in the harnesses).
- The OD-5 window (24 h) is unchanged.
- Other 7.4b rules (sweep, stalled detection) already use `app.now()`, so the time source becomes consistent with them.

### 5.4 Terms fallback

Today: `c.terms ?? o.terms`, where `o.terms` is the observation's current stored terms.

In O-1 the fallback is computed under the lock with `app.subscription_terms(s, cur)` (3700), which builds the same object `observe_subscription` returns.

C-2's terms are null only when the subscription is not stored, which step 2 already rejects. The fallback is therefore unreachable, and kept only for parity.

---

## 6. Transactions, snapshots, locking and security

### 6.1 Atomicity

Today the read (C-2), the classification (client) and the write (`record_*`) are three steps in two transactions.

O-1 makes them **one transaction**. Either the payment is recorded with the classification of the state read under the lock, or nothing is written.

### 6.2 Snapshots

- The new functions are **VOLATILE** PL/pgSQL. In READ COMMITTED, every statement takes a fresh snapshot.
- The C-2 call at step 4 is STABLE. It uses the snapshot of the calling statement, taken **after** `lock_balance` returned. It therefore sees every acceptance committed by `observe_subscription`, by this event or by a concurrent event of the same organisation, because those take the same lock.
- This is **stronger** than today's guarantee. Today C-2 runs without the lock, so an acceptance committed between C-2 and the write is not seen by the classification.
- The specification §D requirement (C-2 read after `observe_subscription` has committed, not reused from C-1) is kept: the call is issued after `observeSubscription` returns.

### 6.3 Lock order

**Paid:** `app.lock_balance(org)` (the `credit_balances` row) → `subscriptions` row `for update` → reads (requests, terms; no locks) → inside the existing write functions the same two locks again (re-entrant in the same transaction) → `payments` row.

This is the documented 3800 order: "`lock_balance(org)` → subscription row → request rows → terms". No new lock type is introduced and no lock is taken in a new order, so there is no new deadlock cycle.

**Failed:**
- O1-D4 = A: the same order. This is new for this path; today `record_payment_failed` takes no balance lock.
- O1-D4 = B: no lock, as today.

### 6.4 Lock hold time

The balance and subscription locks are now held during the C-2 read and the classification as well. Measured server time is about 0.43 ms per C-2 call with one session and 0.63 ms with eight (investigation D2).

**Effect:**
- only operations of the **same organisation** wait longer;
- different organisations are unaffected;
- the Option B workload uses a distinct organisation per cycle, so it does not measure this.

Test O-T9 measures it directly.

### 6.5 Security

- **SECURITY DEFINER:** both new public functions write through the existing definer functions, as `record_invoice_paid` does today. `search_path = ''`; every reference is schema-qualified.
- **Execution:** `revoke all … from public, anon, authenticated`; `grant execute … to service_role`. The `app.` helpers have no grant to any API role (`app` is not exposed by PostgREST).
- **Organisation isolation:** step 2 (`FORBIDDEN` for another organisation's subscription) runs before any lock or write. Every subsequent statement is keyed by `p_org` or by the subscription row locked for `p_org`.
- **Open-request read:** keyed by Stripe subscription id, exactly as in C-1 and C-2 and in the pre-3850 code. U-6 is unresolved and unchanged; O-1 does not touch it.
- **RLS:** unchanged. Definer functions bypass RLS as the existing `record_*` functions do; no policy is added or changed.
- **SECURITY INVOKER:**
  - C-2 stays SECURITY INVOKER. Called from the definer function, it runs with the definer's rights, which is equivalent to `service_role` for these tables.
  - `app.classify_subscription_invoice` is SECURITY INVOKER and reads no table.
- **Input trust:** the inputs come from the Stripe API object the server retrieved (signature-verified event, then `retrieveInvoice`), as today. They are validated (§4.1) and never interpolated into dynamic SQL.

---

## 7. Idempotency, retries and billing state

### 7.1 Duplicates

| Case | Handling |
|---|---|
| The same event delivered twice | `begin_stripe_event` returns `duplicate` before any of this; unchanged |
| The same invoice seen twice (`invoice.paid` and `invoice.payment_succeeded`, or reconciliation) | The existing functions decide, unchanged. `record_invoice_paid` → `app.upsert_payment` (one payment per `stripe_invoice_id`; paid_through uses `greatest`; allowance granting is idempotent). `record_invoice_non_standard` returns `duplicate` without a second review and never reclassifies a regular payment |
| Concurrent deliveries of the same invoice | Serialised by `lock_balance(org)`; the second one sees the first one's payment |

### 7.2 Retries

| Situation | Behaviour |
|---|---|
| `PLAN_CHANGE_IN_TRANSITION`, `MULTIPLE_OPEN_REQUESTS`, `INVALID_INPUT`, `FORBIDDEN`, `NOT_FOUND`, or any database error | The transaction aborts, nothing is written, and the webhook answers 500, so Stripe retries. This is the same outcome as today |
| `link_payment_charge` fails after the write committed | Same as today: 500, then on retry the write takes the duplicate path and the link is retried |

**Error text.** For `PLAN_CHANGE_IN_TRANSITION` the client re-throws the **exact current text** `PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted`, so `stripe_events.error` and operators see no change (§12.3).

### 7.3 Billing state transitions

These are all made by the existing functions, unchanged:
- payment status `pending`/`failed` → `paid`;
- `paid_through`;
- allowance creation (`ensure_allowance_locked`, `ensure_current_allowance`);
- non-standard marking (`billing_class`, `non_standard_reason`);
- the audit event `billing.non_standard_invoice`.

O-1 adds no state, no table, no column, no trigger, no credit source and no e-mail.

---

## 8. `invoice.paid` and `invoice.payment_failed`

| Aspect | `invoice.paid` | `invoice.payment_failed` |
|---|---|---|
| New function | `record_subscription_invoice_paid` | `record_subscription_invoice_failed` |
| Period, open request, terms of the period | C-2 inside, under the lock | the same (U-1 kept: the same C-2 helper) |
| Deferral | yes | yes (as today, U-1) |
| Classification | yes (§5) | none (as today) |
| Write | `record_invoice_paid` or `record_invoice_non_standard` (existing) | `record_payment_failed` (existing) |
| After the call (client, unchanged) | `link_payment_charge`; e-mail by `billing_reason`; outcome; review for non-standard | `renewal_failed` e-mail; outcome `payment failed` |
| Requests | 9 → 8 | 8 → 7 |

**U-1 compatibility.** U-1 requires the failed path to use the same C-2 helper and leaves `record_payment_failed`, the notice and failure handling unchanged. O-1 keeps the same C-2 function and moves its call inside the database. Whether "the same helper" called inside the database still satisfies U-1 as approved is for the owner to confirm (O1-D9).

---

## 9. First sight, initial terms and historical classification

- **First sight.** `observe_subscription` creates the subscription and its initial `subscription_terms` row (`source = 'initial'`, `effective_from = entitlement_start`) and **commits** before the new call is made. The new call then finds the subscription in step 2 and the initial terms through C-2. This is unchanged and ordered as today.
- **Invoice period before `effective_from`.** `app.subscription_terms_at` (3800) returns the first row, as today and as covered by the 3850 tests. Unchanged.
- **Historical classification.** Every invoice is classified against the terms of its **own** period (`subscription_terms_for_invoice`), as today. The terms history is read, never written, by O-1. A late or reconciled invoice for an old period still gets the old period's terms.
- **Plan change acceptance.** Acceptance still happens only inside `observe_subscription` (3800). O-1 reads its result under the lock (§6.2); it never accepts, withdraws or changes a request.

---

## 10. Concurrency risks and failure modes

| # | Scenario | Today | O-1 | Risk |
|---|---|---|---|---|
| C1 | Acceptance commits between the C-2 read and the write | Classification uses the pre-acceptance state, so the invoice is recorded against the old period terms or deferred by stale state (narrow window) | Impossible: the read happens under the same lock as the acceptance | Reduced |
| C2 | Two deliveries of the same invoice at once | Serialised by the lock inside `record_*`; the second is a duplicate | Same; the lock is taken earlier | None |
| C3 | Two different invoices of the same organisation at once | Serialised in the write | Serialised for slightly longer (§6.4) | Low |
| C4 | A 7.4a change becomes pending between observation and write | `CHANGE_PENDING` raised, then the client records non-standard in a second request | Detected in the same transaction, recorded non-standard | Reduced |
| C5 | Deadlock | Existing order | Same order (§6.3); no new lock | None new |
| C6 | `lock_timeout` or `statement_timeout` | Applies to `record_*` | Applies to a slightly longer transaction | Low; measured in O-T9 |
| C7 | Failed path concurrent with paid path for the same invoice (dunning success) | `record_payment_failed` takes no lock; the order is decided by commit order and `upsert_payment` | With O1-D4 = A: serialised by the lock; with B: as today | A is stricter |
| C8 | More than one open request (data error) | Client throws, 500 | Database raises, 500 | None |
| C9 | Database error inside the new function | Partial state impossible (single transaction) | — | None |
| C10 | Classifier divergence between SQL and the TypeScript oracle | — | A wrong class would grant (or withhold) an allowance | **Main implementation risk**; mitigated by O-T4 and O-T5 |

---

## 11. Migration, rollback and permissions

### 11.1 Migration `supabase/migrations/20261218003860_invoice_write_classification.sql`

**Preconditions** (raise `M7_4B_O1_PRECONDITION`):
- the 3800 objects and both 3850 functions exist;
- none of the four new functions exists;
- `plan_changes`, `credit_rollover` and `signup_credits` are off;
- record the md5 of `pg_get_functiondef` for all of these:
  - `record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)`
  - `record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)`
  - `record_payment_failed(uuid, text, text, jsonb, text)`
  - `invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)`
  - `subscription_terms_for_invoice(uuid, text, timestamptz)`
  - `product_for_stripe_price(text)`
  - `app.subscription_terms(public.subscriptions, public.credit_products)`
  - `app.subscription_change_pending(uuid)`
  - `app.subscription_terms_at(uuid, timestamptz)`
  - `observe_subscription` (13 arguments)

**Creates exactly four functions:**

| Function | Attributes | Grants |
|---|---|---|
| `public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)` | VOLATILE, SECURITY DEFINER, `search_path=''` | execute: `service_role` only |
| `public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)` | VOLATILE, SECURITY DEFINER, `search_path=''` | execute: `service_role` only |
| `app.classify_subscription_invoice(jsonb, jsonb, jsonb, boolean, text)` | IMMUTABLE, SECURITY INVOKER, `search_path=''` | none to API roles |
| `app.billed_product_key(jsonb)` | STABLE, SECURITY DEFINER, `search_path=''` | none to API roles |

The migration creates no table, column, index, trigger, policy, type or switch, and changes no existing function.

**Postconditions** (raise `M7_4B_O1_POSTCONDITION`):
- exactly one signature per new name, with the exact argument lists;
- no PUBLIC entry (`aclexplode`);
- anon and authenticated cannot execute the two public functions; `service_role` can;
- the `app.` functions are not executable by anon, authenticated or `service_role` directly;
- `prosecdef`, `provolatile` and `proconfig` as listed;
- every recorded md5 unchanged;
- the switches still off.

### 11.2 Rollback `supabase/rollback/20261218003860_invoice_write_classification.down.sql`

- **Order:** the application first, then the database. The O-1 application needs 3860; the 3850 application (`f9af4cf`) needs only 3850.
- **Refuses** (`M7_4B_O1_ROLLBACK_CHECK_FAILED`) unless all four functions exist and the 3800 and 3850 objects exist.
- **Drops** the four exact signatures: no `if exists`, no `cascade`. The two public functions are dropped before the `app.` helpers.
- **Postconditions:** the four functions are absent, every recorded md5 is unchanged, and the switches are off.

### 11.3 Guard on the 3850 rollback (O1-D5; a U-2 analogue)

The 3860 functions call C-2, and SQL function bodies are not dependency-tracked. Without a guard, rolling back 3850 would leave 3860 functions that fail at run time.

**Proposed:** add, as the first statement of `20261218003850_invoice_read_context.down.sql`, a refusal when `public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)` or `public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)` exists, with the message "roll back 20261218003860 first".

The 3800 rollback already refuses while 3850 exists (U-2), so the chain 3860 → 3850 → 3800 is enforced without touching the 3800 rollback again.

This modifies an approved rollback file, so it needs owner approval.

### 11.4 C-2 after O-1 (O1-D6)

C-2 is still used, now inside the database. C-1 is unchanged. Nothing from 3850 becomes unused, so no clean-up migration is needed.

---

## 12. Application integration

### 12.1 `applyInvoicePaid`

1. Unchanged up to and including `observeSubscription`, the `inTransition` check and `alertReview`.
2. Build `p_lines` and `p_invoice` (§4.1) with extraction helpers only:
   - `linePrice`;
   - `isProration`;
   - `isoFromUnix(l.period.start/end)`;
   - `l.amount ?? 0`;
   - `inv.currency`, `inv.total`, `isoFromUnix(inv.period_start/end)`.
3. One call: `record_subscription_invoice_paid(org, subId, inv.id, lines, invoice, paymentJsonFromInvoice(inv, taxMode), o.held, taxMode)`.
4. **Regular result:** `link_payment_charge`; e-mail by `billing_reason`, with `plan = result.product_key` and the period from the result; `processed(org)`. As today.
5. **Non-standard result:** `link_payment_charge`; if `status = 'duplicate'`, `processed(org, 'invoice already recorded')`; else `review('non-standard subscription invoice: ' || reason, org)`. As today.
6. The `CHANGE_PENDING` catch is removed, because the database handles it (§4.2 step 9). `billedProductKey`, `invoiceContext` and `deferIfAwaitingAcceptance` are removed from this path.

### 12.2 `applyInvoiceFailed`

1. The same observation steps.
2. One call: `record_subscription_invoice_failed(...)`.
3. Then the `renewal_failed` e-mail with `plan = result.product_key` and `amount_minor = inv.amount_due ?? inv.total ?? 0`, and `processed(org, 'payment failed')`. As today.

### 12.3 Errors

The `rpc` helper throws `"<fn>: <message>"`. For `PLAN_CHANGE_IN_TRANSITION`, the client catches the match and throws the exact current text, so `stripe_events.error` is identical to today's.

Other errors keep the `rpc` prefix, as every other database error does today. The only difference is the function name in the prefix, which nothing depends on (audit §1.3 C).

### 12.4 Unchanged

- C-1 and `observeSubscription`;
- checkout, refunds, disputes and schedules;
- the 7.4a subscription-change flow;
- reconciliation (it calls `applyInvoicePaid`);
- every e-mail template;
- the switches.

---

## 13. Tests

The test numbering (O-T) is new. Every test runs on local synthetic data only.

| Id | Test | Type |
|---|---|---|
| O-T1 | Migration and rollback: apply 3860 on 3850; schema dump differs only by the four functions; rows unchanged; rollback restores the exact schema; re-apply; refusals that change nothing (3860 on a 3800-only schema, a switch on, a function already present, rollback without 3860) | migration harness |
| O-T2 | Guard (O1-D5): the 3850 rollback refuses with either 3860 function present and with both; snapshot unchanged; then 3860 rollback → 3850 rollback → 3800 rollback succeed in order | migration harness |
| O-T3 | Permissions and attributes: exact signatures; definer/invoker; volatility; `search_path`; no PUBLIC; anon and authenticated get "permission denied"; `app.` helpers not callable through PostgREST | db + static |
| O-T4 | Classification table: every row of §5.1 and every reason, including boundary cases. Cases: null currency, lower-case currency, `total` null, `tax_mode` on and off, null `stripe_price_id`, proration plus held (proration wins), a regular class with a pending 7.4a change (becomes `change_pending`), zero lines, two lines, a negative-amount line | db |
| O-T5 | Oracle property test: at least 2,000 generated invoices (random lines, prorations, prices from a fixed set, currencies, totals, held, tax mode); `app.classify_subscription_invoice` equals `classifyInvoice` for every one; the seed is recorded | db |
| O-T6 | End-to-end equivalence: for each case of the existing 7.4a/7.4b invoice suites (`plan-changes`, `plan-changes-db`, `subscription-changes`, `billing`, `invoice-read-context*`), the recorded `payments` row (class, reason, product, period, amounts), `paid_through`, allowance and lots, audit events, queued e-mails and the `stripe_events` row are identical to the 3850 path. The suites run unchanged against the O-1 code | db (existing suites) |
| O-T7 | Request traces: `invoice.paid` regular, first sight and renewal: **8** requests, and `invoice_classification_context`, `record_invoice_paid` and `product_for_stripe_price` never called over HTTP; `invoice.payment_failed`: **7** requests; non-standard: 8 (the C-2 call and the `billedProductKey` calls gone) | db (fetch trace) |
| O-T8 | Deferral boundary (U-1 included), for paid and failed: database clock at boundary + 24 h − 1 ms → 500 with exactly the current `stripe_events.error` text and nothing written; at + 24 h and + 24 h + 1 s → processed; period at boundary − 1 s and boundary + 1 s; the trace shows the new function, not the old path (closes audit M-2 c) | db |
| O-T9 | Concurrency: (a) 8 concurrent deliveries of the same invoice → one payment, one allowance, others duplicate; (b) an acceptance by `observe_subscription` and an invoice of the same organisation interleaved by advisory-lock barriers → the invoice is classified with the accepted terms, never the pre-acceptance ones (the C1 race, reproduced against 3850 first); (c) a 7.4a change made pending concurrently → `change_pending` atomically; (d) lock wait time for the same organisation, measured and reported | db |
| O-T10 | Failure atomicity: an injected error after classification and before the write (test-only fault in a rolled-back transaction, as in the Stage 4 fault harness) → no payment, no allowance, no audit event; the retry succeeds | db |
| O-T11 | Negative inputs: each `INVALID_INPUT` case of §4.1; another organisation's subscription → `FORBIDDEN` 42501 before any lock (no row lock taken; verified with `pg_locks` from a second session); unknown subscription → `NOT_FOUND`; more than one open request → 500 and nothing written | db |
| O-T12 | Idempotency across paths: `invoice.paid` then `invoice.payment_succeeded` for the same invoice; a failed invoice then paid (dunning); reconciliation replay; a non-standard duplicate → no second review | db |
| O-T13 | Historical terms: an invoice for a period before a plan change, delivered after the acceptance, is classified against the old terms; an invoice at the boundary uses the new terms; a period before the first terms row uses the first row | db |
| O-T14 | Static tests: exact signatures; no `like`; no dynamic SQL; no DDL in bodies; the public functions call the existing `record_*` functions and C-2 and restate no write; the guard position in the 3850 rollback; no table or index statements | unit |
| O-T15 | Balance and lot reconciliation: `reconcile_balances()` and `reconcile_lots()` return 0 rows after every db and performance run | db, perf |

**Negative control.** Every new test is first run against the 3850 code where that makes sense (O-T6, O-T9b, O-T12, O-T13). It must pass there for behaviour that is unchanged, and fail there only for what O-1 changes (request counts, the C1 race). Each result is recorded.

---

## 14. Performance measurement plan

### 14.1 Criteria (unchanged)

D-R3-4: added p95 ≤ 5 ms **and** relative p95 ≤ 25 %, both, in every round and pooled.
- no failed round is discarded;
- no selective re-run;
- no threshold change.

### 14.2 Measurements of record

**Option B,** exactly as in the verification report §5.1 and the implementation report §12:
- twin `m7_e2e_74a` (3700) with the 7.4a application at `2ec84d5`;
- twin `m7_e2e_74b` (3700 + 3800 + 3850 + 3860) with the O-1 application;
- renewal and first sight; one session (400 cycles) and 8 sessions (8 × 50); 10 warm-up cycles;
- 3 alternating rounds (a→b, b→a, a→b);
- bootstrap intervals;
- the request trace must show 8 requests per regular `invoice.paid`.

The 7.4a application can only be run from a detached checkout of `2ec84d5` with the harness copied in, as in the verification and implementation runs. The investigation authorisation excluded local project copies, so this needs **explicit owner authorisation (O1-D7)**.

**Also required:**
- **Option A:** paired lookup, as before; the U-3 interpretation stays the owner's.
- **The 22 standard D-R3-4 measurements** (`perf-rev3.test.ts`).

### 14.3 Diagnostic measurements (labelled; not of record)

| Id | Measurement | Purpose |
|---|---|---|
| P-D1 | A/A noise floor (O-1 against O-1 on two identical databases, same method as investigation D1) | measures the noise of this run's environment |
| P-D2 | O-1 against current 3850 (both 7.4b databases; only the application and 3860 differ) | measures the saving of O-1 directly. Does not need the 7.4a checkout |
| P-D3 | Server-side function timing (`track_functions` on a disposable twin only) | compares the new function's time with C-2 plus `record_invoice_paid` |
| P-D4 | Same-organisation lock wait | O-T9 d |

**Distinguishing noise from overhead.**
- A real overhead or saving shows in the **pooled mean and median shift** and in its bootstrap interval, compared with P-D1's A/A shift, which is about 0.
- A per-round p95 difference within the A/A range (investigation D1: −4.3 to +4.0 ms for 8 sessions) is not by itself evidence of overhead.
- **This is used for diagnosis only. It never turns a failed round into a pass.**

### 14.4 Expected effect (estimate, not a measurement)

Based on the trace in implementation report §13 and investigation D2:

| | One session | 8 sessions |
|---|---|---|
| Round trip of C-2 saved (client p50) | 2.29 ms | 4.06 ms |
| C-2 server time moved into the write call | +0.43 ms | +0.63 ms |
| Net saving against 3850 at p50 | about −1.9 ms | about −3.4 ms |
| Measured systematic cost of 3850 against 7.4a (pooled mean) | +1.3 to +1.7 ms | +0.7 to +2.2 ms |
| Expected O-1 against 7.4a (mean) | about −0.2 to −0.6 ms | about −1.2 to −2.7 ms |

The p95 effect is less predictable than the mean.

### 14.5 Known measurement risk (stated in advance)

The investigation measured a per-round A/A p95 standard deviation of about 2.6 ms with one session and 2.9 ms with eight.

Model estimate: even if O-1's true effect were 0 ms at p95, a single round would exceed +5 ms with a probability of about 3 % (one session) and about 4 % (8 sessions). Across the **12** per-round checks (4 scenarios × 3 rounds), at least one fails with a probability of about **35 %**. At a true −1 ms it is about **16 %**.

This is the O-4 question (methodology), which stays the owner's. This specification does not change it and does not propose relaxing D-R3-4. If a round fails, the stop conditions apply as before.

---

## 15. Changes to the approved Stage 7.4b design

| # | Change | Approved design | Consequence |
|---|---|---|---|
| D-1 | Classification rules move from TypeScript (7.4a §A.1, "pure, reads only the invoice and stored terms") into SQL | 7.4a, 7.4b §9 | One run-time source in SQL; the TypeScript version becomes the test oracle. The risk is divergence (C10), mitigated by O-T4 and O-T5 |
| D-2 | C-2 is called inside the write transaction, under the balance lock, instead of as a separate read-only request | performance-correction specification §C.2, §G.3 ("separate request after `observe_subscription`") | The approved ordering (after `observe_subscription` committed; not reused from C-1) is kept. The snapshot is stronger (§6.2). It is a different call site from the approved one |
| D-3 | The deferral check uses `app.now()` instead of the application clock | 7.4b §5.4, OD-5 | Same rule and window; database time source (§5.3) |
| D-4 | The failed path takes the balance lock (if O1-D4 = A) | 7.4b §9.2 (`record_payment_failed` without a lock) | Stricter serialisation with paid invoices of the same organisation |
| D-5 | `CHANGE_PENDING` defence is handled atomically instead of by a second request | 7.4a | Same outcome; one transaction |
| D-6 | The billed product is computed in the database | 7.4a non-standard path | Same rule; fewer requests on non-standard paths |
| D-7 | The 3850 rollback gains a guard | U-2 pattern | An approved rollback file is modified |
| D-8 | Two public write functions are added to the API surface | — | `service_role` only |

No owner decision on pricing, credits, the plan-change policy (P1–P13), OD-1 to OD-8, D76, D78, U-1 (subject to O1-D9), U-2, U-3, U-4 or U-6 is changed.

---

## 16. Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | The SQL classifier diverges from the TypeScript rules, so a wrong grant or a withheld grant | Low with tests | High (billing integrity) | O-T4, O-T5 (property oracle), O-T6 (existing suites), independent review |
| R2 | Longer lock hold for the same organisation | Certain (small) | Low | O-T9 d measures it; per organisation only |
| R3 | The clock change at the deferral boundary | Low | Low | O-T8 at ±1 ms and +1 s |
| R4 | The performance target is still not met because of noise (§14.5) or an unexpected cost | Medium | Stage not accepted | P-D1/P-D2 diagnostics; the stop conditions apply |
| R5 | The rollback chain is broken by an operator | Low | Medium | O1-D5 guard; O-T2 |
| R6 | Error text changes visible to operators | Low | Low | §12.3 keeps the deferral text exactly |
| R7 | Larger review surface (a SQL port of rules) | Certain | Medium (review cost) | A small, pure function; line-for-line table in §5.1 |
| R8 | The open-request read scales with all open requests (R-9, investigation D3), now under the lock | Low today | Medium at scale | Unchanged by O-1; O-3 (index) is a separate option, not included |

---

## 17. Owner decisions required

None is approved by this document.

| Id | Decision | Recommendation |
|---|---|---|
| O1-D0 | Approve O-1a as the design for a correction (this specification) | — |
| O1-D1 | Migration number `20261218003860` (3900 stays reserved for OD-2b) | approve |
| O1-D2 | The SQL classifier is the single run-time source; the TypeScript `classifyInvoice` is kept as the test oracle (D-1) | approve |
| O1-D3 | The deferral uses `app.now()` (D-3) | approve |
| O1-D4 | The failed path takes the balance lock: A (lock, recommended) or B (no lock, exact as today) | A |
| O1-D5 | Add the guard to the 3850 rollback (D-7) | approve |
| O1-D6 | Keep C-1 and C-2 unchanged (no clean-up migration) | approve |
| O1-D7 | Authorise the detached `2ec84d5` checkout, with only the harness copied in, as the 7.4a measurement fixture for Option B (removed afterwards) | needed for any Option B of record |
| O1-D8 | `link_payment_charge` stays a separate request (O-1c not included) | approve |
| O1-D9 | Confirm that calling C-2 inside the database satisfies U-1 ("the same C-2 helper") | confirm |
| O1-D10 | Authorise the implementation (migration 3860, its rollback, the 3850 rollback guard, the application change, the tests, the measurements) | separate, later |

U-3, U-4 and U-6 stay unresolved. O-4 (methodology) stays the owner's (§14.5).

---

## 18. Acceptance criteria

An implementation of this specification would be acceptable only if **all** of the following hold:

1. Migration 3860 and its rollback meet §11, with all pre- and postconditions passing. O-T1 and O-T2 pass.
2. Permissions and attributes are as in §11.1 (O-T3).
3. Classification equivalence holds: O-T4 all cases; O-T5 zero disagreements; O-T6 the existing suites unchanged and passing with identical recorded state.
4. The traces show 8 requests (regular `invoice.paid`, first sight and renewal) and 7 (`invoice.payment_failed`) (O-T7).
5. Deferral, concurrency, failure atomicity, negative, idempotency and historical tests pass (O-T8 to O-T13).
6. Reconciliation finds 0 rows everywhere (O-T15).
7. CI passes.
8. Option B with 3 rounds passes **both** D-R3-4 limits in **every** round and pooled, in all four scenarios. Option A is reported. The 22 D-R3-4 measurements stay within both limits.
9. All three switches stay off. There is no hosted database, Stripe, deployment, e-mail or AI operation.
10. An independent review and owner acceptance follow.

If criterion 8 fails, the result is reported as a failure and work stops. There is no workaround.

---

## 19. Boundaries

This document changes no code, SQL, migration, rollback, test, workflow, configuration or switch. It implements none of O-1, O-2, O-3 or O-4, does not touch the hourly sweep, and resolves none of U-3, U-4 or U-6.

No Stripe operation, hosted database access, deployment, e-mail or AI call was made. Pricing, billing rules and owner decisions are unchanged.

---

## Appendix A. Request counts

| Path | Today (3850) | O-1 |
|---|---|---|
| `invoice.paid` regular with e-mail | begin, org, C-1, observe, **C-2**, `record_invoice_paid`, link, enqueue, finish = **9** | begin, org, C-1, observe, **`record_subscription_invoice_paid`**, link, enqueue, finish = **8** |
| `invoice.paid` regular without e-mail (other billing reasons) | 8 | 7 |
| `invoice.paid` non-standard | begin, org, C-1, observe, C-2, [`record_invoice_paid` → `CHANGE_PENDING`], k × `product_for_stripe_price`, `record_invoice_non_standard`, link, review alert(s), finish | begin, org, C-1, observe, new function, link, review alert(s), finish |
| `invoice.payment_failed` | begin, org, C-1, observe, C-2, `record_payment_failed`, enqueue, finish = **8** | begin, org, C-1, observe, **`record_subscription_invoice_failed`**, enqueue, finish = **7** |
| `invoice.paid`, deferred | begin, org, C-1, observe, C-2, finish (500) = 6 | begin, org, C-1, observe, new function (aborts), finish (500) = 6 |

## Appendix B. Sources inspected

- `lib/payments/webhook.ts` at `39e04be`:
  - lines 60–112: `rpc`, entry point, errors;
  - lines 432–532: `observeSubscription`;
  - lines 541–800: invoice paths, `classifyInvoice`, `billedProductKey`, `invoiceContext`, deferral;
  - line 914: reconciliation.
- `supabase/migrations/20261217003800_plan_changes.sql`:
  - `subscription_terms_for_invoice` (lines 308–331);
  - `sweep_plan_changes` (lines 856–900);
  - `observe_subscription` (lines 938–1111);
  - `record_invoice_paid`, `record_invoice_non_standard`, `record_payment_failed` (lines 1114–1265).
- `supabase/migrations/20261218003850_invoice_read_context.sql` and its rollback.
- `supabase/migrations/20261215000600_credit_functions.sql`: `app.lock_balance` (lines 21–31).
- `supabase/migrations/20261217003700_subscription_change_safety.sql`: `app.subscription_change_pending`, `app.subscription_terms`.
- `docs/reviews/milestone-7-stage-4b-performance-correction-specification.md` (`5be6926`).
- `docs/reviews/milestone-7-stage-4b-performance-correction-implementation-report.md` (`39e04be`).
- `docs/reviews/milestone-7-stage-4b-independent-audit-and-performance-investigation.md` (`9c0ebbd`).
- `docs/decisions/0001-open-decisions.md` (U-1 to U-6).
