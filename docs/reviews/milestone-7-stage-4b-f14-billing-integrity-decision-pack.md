# Milestone 7 Stage 4b — F-14 billing integrity: technical investigation and owner decision pack

**Date:** 2026-12-19
**Type:** read-only investigation and owner decision pack (documentation only).
**Starting point:** branch `claude/trusting-newton-z6kose`, HEAD `a900e19` (D-R3-4 acceptance recorded).
**Inputs:**
- F-14 register row (`docs/decisions/0001-open-decisions.md`);
- the F-14 targeted test report (`docs/reviews/milestone-7-stage-4b-f14-targeted-test-report.md`), its tests (`tests/integration/db/f14-targeted.test.ts`) and evidence (`docs/reviews/evidence/f14/`);
- the fresh-session O-1 review (FR-10);
- FR-Q4 (pack `docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §4, §8);
- the OD-2b allowance restoration specification Rev. 3.3;
- the source and migrations cited below.

**What this document is not.** It is not an implementation authorisation. It changes no code, SQL, migration, rollback, test, database, Stripe object, switch or policy. Its recommendation is engineering advice for the owner. It decides no commercial, legal, accounting or remediation question. Stage 7.4b stays NOT ACCEPTED; production is not authorised.

**Evidence labels used throughout:**

| Label | Meaning |
|---|---|
| **[PF]** proven fact | Read directly in the cited source or migration at `a900e19` |
| **[TO]** test observation | Observed in the F-14 targeted tests (local disposable database, fake Stripe, tax mode `off`, monthly plans) |
| **[TI]** technical inference | Reasoned from [PF] and [TO]; not executed in this task |
| **[UA]** unresolved assumption | Cannot be settled without an action this task does not authorise (real Stripe, new tests, database runs); the evidence needed is named |

**Line references** are to the files at `a900e19`. "3700", "3800", "3850" and "3860" denote migrations `20261217003700_subscription_change_safety.sql`, `20261217003800_plan_changes.sql`, `20261218003850_invoice_read_context.sql` and `20261218003860_invoice_write_classification.sql`.

---

## 1. Executive technical conclusion

1. **[PF] Root cause.**
   - `public.record_invoice_paid` (3800 lines 1114–1166) obtains an existing payment row through `app.upsert_payment` and does not look at its `billing_class`.
   - It then always extends `subscriptions.paid_through` (lines 1160–1162) and runs `app.ensure_allowance_locked` (line 1163). That creates the current period's allowance.
   - Its sibling `public.record_invoice_non_standard` (3800 lines 1205–1217) returns `duplicate` for any existing row.
   - The missing guard has existed since 7.4a: 3700 `record_invoice_paid`, lines 473–512.
2. **[PF] Why the guard matters.** A `non_standard` classification can depend on **state that changes over time**, not only on the invoice itself:
   - `change_pending` depends on an unresolved 7.4a change;
   - `price_not_stored_product` depends on the stored terms, which change when a plan change is accepted.

   When the same invoice is processed again after that state has changed, the classifier (3860 `app.classify_subscription_invoice`, lines 73–122) correctly says `regular` for the facts it sees. The write then funds a period whose recorded payment says "grants nothing".
3. **[PF]+[TO] Consequence.**
   - The period's allowance is granted and `paid_through` is extended, while the payment stays `non_standard`.
   - The 7.4a refund and dispute branches skip `non_standard` rows (3700 lines 536–541, 582, 646). So a full refund or a lost dispute of that payment leaves the credits usable and the paid period unshortened (test report case 6).
   - No reconciliation detects this. The ledger stays internally consistent (`reconcile_balances` and `reconcile_lots` empty) because the inconsistency is between the payment's class and the allowance, not inside the ledger.
4. **[TI] New edge case found in this investigation (E-2, untested).** The redelivery can also arrive **after** the `non_standard` payment was refunded:
   - `record_invoice_paid` leaves the status `refunded`, because it only promotes `pending`/`failed`;
   - but it still extends `paid_through` and grants.

   The result is credits funded by a payment that was refunded before they existed. See §6 and §14.
5. **FR-10** (the plan-change variant):
   - [TO] reproduced only under a constructed fake-Stripe ordering;
   - [TI] technically possible only in a narrow window that also needs Stripe to report an unadvanced subscription after the period's invoice was paid;
   - [UA] not shown reachable with real Stripe (§3).
6. **Recommendation (engineering, §8).**
   - Adopt **C-a**: `record_invoice_paid` never extends `paid_through` or grants from an existing `non_standard` row, and returns it as a duplicate. This closes F-14, FR-10 and E-2 at the source. It restores the 7.4a premise ("non-standard grants nothing") on which the refund and dispute branches, OD-2a and OD-2b E11 already rely.
   - Add a read-only **detection probe** (no rewriting).
   - C-a leaves a customer who legitimately paid under F-14 without that period's allowance until staff act: one month, or twelve monthly allowances for a legacy annual renewal. The existing OD-2 recovery procedure does not admit pure 7.4a `change_pending` rows (§8.5). Production use of C-a therefore needs an owner-approved remedy route (OD-2b, R-D4b, or another) or an explicit owner position. That is an owner decision (§15), not engineering.
7. **Performance (§13).** C-a reads a value the function already holds:
   - [TI] no PostgREST request is added. The regular `invoice.paid` path stays at the **8** requests fixed by O1-D11 and measured in step 9 and V-DR34-2.

     *Qualification:* the task brief says "nine-request regular invoice path". Nine was the 7.4a and 3850 count. The accepted O-1 path is eight.
   - [TI] The added SQL is one comparison on an in-memory row.
   - Whether the accepted D-R3-4 gate needs any re-verification after such a change is an owner decision (§15, F14-Q7). No benchmark was run or reopened here.

---

## 2. Confirmed F-14 sequence with a source-level trace

### 2.1 The sequence (test report case 1, [TO])

| # | Event | Result |
|---|---|---|
| 0 | Subscription on stored terms; a 7.4a change (Stripe-side term difference) is recorded and unresolved | `app.subscription_change_pending(s)` = true |
| 1 | Renewal invoice for period 1 paid; first delivery (`invoice.paid`) | Row recorded `non_standard` / `change_pending`; no allowance; `paid_through` unchanged; review raised |
| 2 | Staff resolve the change (`stripe_reverted`) | Change no longer pending |
| 3 | Second delivery of the same invoice (in the test: `invoice.paid` again with a new event id, `f14-targeted.test.ts` lines 243–256; the other-type order `invoice.payment_succeeded` is case 5, lines 410–426, same outcome) | 200 `processed`; **row stays `non_standard`/`change_pending`**; period 1 allowance of 5 credits granted; `paid_through` 2036-02-03 → 2036-03-03 |

### 2.2 Trace of delivery 1

| Step | Location | What happens |
|---|---|---|
| a | `lib/payments/webhook.ts` `handleStripeWebhook` lines 69–111 | Signature verified; `begin_stripe_event` (1700 line 218) records the event id; `dispatch` routes `invoice.paid` and `invoice.payment_succeeded` to `applyInvoicePaid` |
| b | `applyInvoicePaid` lines 740–803 | Live `retrieveInvoice`; `status` must be `paid` (line 744); `observeSubscription` (lines 423–) retrieves the live subscription and calls `observe_subscription` |
| c | 3800 `observe_subscription` lines 938–1111 | Change pending, so the result status is `held` (line 1107); `held` reaches `applyInvoicePaid` as `o.held = true` |
| d | `applyInvoicePaid` line 768 | `record_subscription_invoice_paid(..., p_held: true, ...)` |
| e | 3860 `record_subscription_invoice_paid` lines 262–324 | `app.subscription_invoice_context` (151–257): organisation check, `lock_balance`, subscription `FOR UPDATE`, C-2 context, terms of the invoice's own period. Then `app.classify_subscription_invoice` with `p_held = true` gives `change_pending` (the rule after `proration` in the precedence) |
| f | 3860 lines 312–322 | `record_invoice_non_standard` (3800 1169–1244): `upsert_payment`, then `billing_class = 'non_standard'`, `non_standard_reason = 'change_pending'`, audit `billing.non_standard_invoice` |
| g | `applyInvoicePaid` lines 798–802 | Not a duplicate, so a review is raised; the event finishes as `needs_review`. A redelivery of **this event id** is now a duplicate |

### 2.3 Trace of delivery 2 (after resolution)

| Step | Location | What happens |
|---|---|---|
| a | `begin_stripe_event` | A new event id, so it is not a duplicate. In production a new id comes from the other event type (R1) or a manual resend (R4); Stripe's automatic retries reuse the event id and are re-admitted only if the event ended `failed` (R2) |
| b | `observe_subscription` | The resolution is recorded in `subscription_change_resolutions`, so `app.subscription_change_pending` (3700 lines 152–159) is false. If Stripe now matches the stored terms, there is no diff and the result is `synced` (lines 1053–1059). So `o.held = false` |
| c | 3860 classifier | `p_held = false`; the invoice facts (price, amount, currency, lines, period) match the terms of its own period. **Classified `regular`.** Step 5 (3860 lines 298–302) re-checks `subscription_change_pending`, which is false |
| d | 3860 lines 304–311 | `public.record_invoice_paid(...)` |
| e | 3800 lines 1137–1141 | `CHANGE_PENDING` guard: not pending, so it passes |
| f | 3800 lines 1152–1153; `app.upsert_payment` (`20261215000600_credit_functions.sql` lines 272–315) | `INSERT ... ON CONFLICT DO NOTHING`, then the existing row is selected and returned **unchanged**: `billing_class = 'non_standard'`, `credits_granted = 0` |
| g | 3800 lines 1154–1159 | Status is `paid`, not `pending`/`failed`: no update |
| h | **3800 lines 1160–1162** | **`paid_through := greatest(coalesce(paid_through, period_end), period_end)`, with no `billing_class` check** |
| i | 3800 line 1163; 3300 `ensure_allowance_locked` lines 589–606 then `allocate_current_allowance` lines 545–586 | Current period `k` at `app.now()`; `v_start < paid_through` now holds, so it inserts the allowance with `granted = s.credits_per_period` and writes ledger `subscription_allocation`, key `alloc:<sub>:<k>` |
| j | 3800 line 1164 | Returns `ensure_current_allowance || payment_id` |
| k | `applyInvoicePaid` lines 775–797 | `link_payment_charge`; `res.class = 'regular'`, so the renewal template path runs (not queueable before D78) and the outcome is `processed` |

### 2.4 Answers to question A

| Question | Answer | Label |
|---|---|---|
| Why is the second delivery classed regular? | The only reason for `non_standard` was `change_pending`, which is time-dependent. After resolution, `p_held` is false and step 5 finds nothing pending. The facts match the stored terms | [PF] |
| Why does the row stay `non_standard`? | `upsert_payment` never updates `billing_class`; `record_invoice_paid` updates only `status`, `paid_at` and amount, and only for `pending`/`failed`. Nothing reclassifies, which is consistent with OD-2a | [PF] |
| How is `paid_through` extended? | Unconditional `greatest(...)` (3800 lines 1160–1162) | [PF] |
| How is the allowance created? | Lazily from `paid_through` by `allocate_current_allowance`, at the subscription's **current** `credits_per_period` | [PF] |
| Ledger consistency | One `subscription_allocation` entry keyed `alloc:<sub>:<k>`. The ledger, balances and lots reconcile (`reconcile_balances` and `reconcile_lots` empty). `payments.credits_granted` stays 0, so the check `payments_non_standard_grants_nothing` (3700 lines 84–86) still passes. The inconsistency is semantic: an allowance in a period whose only payment is `non_standard`. No table links an allowance to a payment (`subscription_allowances` has no `payment_id`, 0400) | [PF]+[TO] |
| Is the grant tied to the delivery? | No. After `paid_through` moves, **any** later `ensure_allowance_locked` (balance read, credit operation, daily batch, another webhook) would create the allowance if delivery 2 had not | [TI] |
| Duplicate deliveries | The same event id re-sent: `duplicate` from `begin_stripe_event`. A third delivery (another id): `paid_through` is already at `period_end` (`greatest`), and the allowance exists (unique `(subscription_id, period_index)` plus an early `exists` check, 3300 lines 564–569). No second grant (test report case 5, asserted) | [PF]+[TO] |
| Refund afterwards | `record_charge_refund` (3800 1277–1329), full refund, then `void_allowance_for_refund` (3700 514–565). The `non_standard` branch (536–541) sets `refunded` with `voided 0` and leaves `paid_through` alone. **Credits stay usable** (case 6). The P12 withdrawal looks only at `regular` rows (`plan_change_request_for_period`, 3800 819–829) | [PF]+[TO] |
| Dispute afterwards | `record_dispute` (3800 1331–) calls `app.dispute_hold` and `app.dispute_release`. Both skip `non_standard` (3700 lines 582, 646). Nothing is held; a lost dispute removes nothing (case 6) | [PF]+[TO] |
| Does reconciliation detect it? | No. `known_stripe_payments` (1700 lines 466–476) treats the invoice as known (status not `pending`). `reconcile_balances` and `reconcile_lots` compare the ledger with balances and lots, not payments with allowances. R-opt `billing_subscription_check` compares stored terms with Stripe, not payment classes. The F-14 condition is found only by the test-only probe "period funded only by a non-standard row" (test report case 7) | [PF]+[TO] |

### 2.5 Re-entry paths: how a recorded invoice is processed again

| # | Path | Source | Real-world status |
|---|---|---|---|
| R1 | The other event type (`invoice.paid` / `invoice.payment_succeeded`) for the same invoice | `dispatch`, `webhook.ts` lines 144–146; `docs/billing/stripe.md` event table (line 172) | [PF] in code. [TI] that Stripe sends both when the endpoint subscribes to both. Normally both arrive within seconds, **before** any staff resolution, so R1 alone rarely crosses a resolution |
| R2 | Stripe retry of any event that ended `failed`: after the database write committed (`link_payment_charge`, `alertReview`, `queueBillingEmail` or `finish_stripe_event` threw), or a transient error before the write on either event type | `handleStripeWebhook` lines 98–110: any throw marks the event `failed` and returns 500; `begin_stripe_event` re-admits `failed` events | [PF]. [TI] Stripe retries over a period of days, so a retry can follow a staff resolution. Frequency unknown [UA] |
| R3 | A `billing_reconcile_batch` job planned before the row existed and run, or retried, later | `lib/payments/jobs.ts` lines 47–66 (ids captured at planning), 151–159; `applyReconcileBatch` (`webhook.ts` lines 950–959) calls `applyInvoicePaid` without re-checking `known_stripe_payments` | [PF]. [TI] narrow timing |
| R4 | Manual "resend" of an event from the Stripe Dashboard | External | [UA] |
| R5 | The same event id after it finished `processed` or `needs_review` | `begin_stripe_event` returns `duplicate` | [PF] not a re-entry path |

**[TI] F-14 real-world reachability.** All of these must hold:
- a 7.4a change pending at renewal;
- an invoice matching the stored terms, so `change_pending` is the only reason;
- a staff resolution: `stripe_reverted`, `subscription_ended`, or **`stored_terms_kept` for an anchor change** (D76-A; 3700 lines 419–422). After `stored_terms_kept`, `observe_subscription` permanently skips that anchor fingerprint (3800 lines 1064–1070), so nothing is pending and Stripe is not reverted. The customer keeps paying the stored price. This is plausibly the most realistic trigger (review R-02);
- a later re-entry of the invoice **after** the resolution (R1 if delayed, R2–R4).

The first three conditions are ordinary. **The limiting condition is re-entry after the resolution [UA]**: R1 normally arrives within seconds, R2's frequency is unknown, R3 is narrow and R4 is external. F-14 should still be treated as **reachable in production**, with an unknown frequency, because the code has no guard against it.

**[TI] A further source of `change_pending` rows (review R-12).** `p_held` comes from `observe_subscription` in a separate, earlier transaction. Step 5 (3860 lines 298–302) re-checks only the regular → held direction. A resolution committed between the observation and the write therefore still produces a `change_pending` row although nothing is pending when the write runs.

---

## 3. FR-10 sequence and reachability (question B)

### 3.1 The reproduced sequence (test report case 4, [TO])

1. A starter → basic plan change is `open`, with effective boundary `B`.
2. The period-1 invoice at the target price is deferred while `now < B + 24 h` (3860 lines 236–245, `PLAN_CHANGE_IN_TRANSITION`, 500, Stripe retries).
3. After `B + 24 h`, a retry is processed. In the fake, the subscription **has not advanced**, so `observe_subscription` sees the old price, has no diff and returns `synced`. The terms of the invoice's period are still the old terms, so the classifier gives `price_not_stored_product` → `non_standard`.
4. Before the hourly sweep stalls the request, `customer.subscription.updated` reports the advanced subscription at the target price. `try_accept_plan_change` (3800 742–812) accepts: it updates the subscription's terms, inserts `subscription_terms` effective from `B`, and marks the request `applied`.
5. The other event type's retry is processed. The terms for the invoice's own period are now the new plan, so the invoice is `regular`. `record_invoice_paid` grants **10 credits** (the new plan) and moves `paid_through`. The row stays `non_standard`/`price_not_stored_product`.

**Control ([TO]):** if `sweep_plan_changes` (3800 865–903) stalls the request first (`open` past `B + 24 h`), acceptance cannot follow (`try_accept_plan_change` reads only `open` requests, lines 759–763). The result is no grant.

### 3.2 Conditions FR-10 needs, classified

| # | Condition | Classification |
|---|---|---|
| F1 | `try_accept_plan_change` never accepted during the 24 h deferral, although every delivery re-observes the **live** subscription (`observeSubscription` calls `retrieveSubscription`) | **Requires external Stripe verification.** [TI] With real Stripe, a `subscription_cycle` invoice is created when the period advances, and a schedule phase starts at that same boundary (P14: schedule transitions at renewal, anchor preserved). A live retrieve made after the invoice is paid would normally show the advanced period and target price, and the first in-window or post-window delivery would accept |
| F2 | At the first post-window delivery, Stripe still reports the **old** price (or a state with no diff), while the paid invoice for the new period carries the target price | **Hypothetical** with respect to Stripe's model. **Requires external Stripe verification** (test clock, schedule, retrieval timing). It would contradict Stripe generating the renewal invoice from the advanced subscription's items. Possible causes, all [UA]: read-after-write lag at Stripe; an invoice not generated by the cycle (for example created manually) |
| F3 | The request is still `open` at the first post-window delivery and at the acceptance | **Technically possible.** The sweep stalls `open` requests past `B + 24 h` hourly (L-3), so the window is up to one sweep interval, or longer if the sweep job is delayed or failing |
| F4 | If the first post-window observation **mismatches** (steps 2–10) rather than finding no diff, the diff is recorded as a 7.4a change and the request cannot be accepted until staff resolve it (step 9). That leads to **F-14** (`change_pending`), not FR-10 | **Confirmed by source** [PF] (lines 785–790 and 1062–1080). It narrows FR-10 to F2 |
| F5 | A second, later delivery of the same invoice (R1–R4) after the acceptance | **Technically possible** (§2.5) |

**Conclusion.**
- FR-10 is **confirmed** only as a code path: the source has no guard, and the fake reproduces it.
- It is **technically possible** only under F2 and F3 together.
- It is **hypothetical** for real Stripe until F1 and F2 are verified. **The fake-Stripe ordering is not proof of reachability.**
- **Evidence needed later:** a Stripe test-mode run with a test clock and a subscription schedule. It would record, for a plan-change renewal, the order and timing of `invoice.created`, `invoice.paid`, `customer.subscription.updated`, and the subscription returned by `retrieve` at each delivery. This needs separate owner authorisation (as P14 did); this task does not authorise it.

C-a closes FR-10 whether or not it is reachable, so the reachability question affects the priority of the decision, not the choice of fix.

---

## 4. Payment and allowance state-transition diagrams

### 4.1 Subscription invoice payment row (current behaviour)

```
                          (no row)
             ┌───────────────┴────────────────┐
   classify regular                    classify non_standard
   record_invoice_paid                 record_invoice_non_standard
             │                                  │
             ▼                                  ▼
      regular / paid ──refund──▶ regular/refunded   non_standard / paid ──refund──▶ non_standard/refunded
       │  extends paid_through   (paid_through        grants nothing          (voids 0; paid_through
       │  allowance (lazy)        truncated,           paid_through kept       unchanged)
       │                          allowances voided)
       │                                              │ redelivery classified regular   ◀── F-14 / FR-10
       │                                              ▼ (record_invoice_paid, no class check)
       │                                     non_standard / paid  + paid_through extended + allowance
       │                                     (row unchanged; refund/dispute still "grants nothing")
       │
       └─ redelivery classified non_standard → record_invoice_non_standard → "duplicate, regular" (never reclassified)
```

The `pending`/`failed` → `paid` promotion exists on both paths. `partially_refunded` and `disputed` follow `record_charge_refund` and `record_dispute`, and are not drawn.

### 4.2 Allowance lifecycle

```
paid_through > period_start(k) and now in period k  ──ensure_allowance_locked──▶ active(granted = credits_per_period)
active ──period end──▶ expired (or rolled over when credit_rollover is on; off)
active ──full refund of a REGULAR row covering k──▶ voided
active ──dispute open on REGULAR row──▶ restricted ──won──▶ released / ──lost──▶ expired+voided
(no transition is keyed by payment id: refunds and disputes find allowances by the payment's period range AND the row's class)
```

### 4.3 State space of the defect

| Row class at redelivery | Row status | Redelivery class | Today | With C-a |
|---|---|---|---|---|
| regular | paid | regular | idempotent (`greatest`, allowance exists) | unchanged |
| regular | refunded / lost dispute (an open dispute does not truncate `paid_through`) | regular | `paid_through` re-extended (E-3, §6) | unchanged unless F14-Q5 extends scope |
| regular | paid / refunded / partially_refunded / disputed | non_standard | `duplicate, regular` | unchanged |
| regular (default class) | pending / failed | non_standard | row set to `paid`, `non_standard` by design (3800 lines 1218–1226) | unchanged |
| non_standard | paid | regular | **grant + extension (F-14/FR-10)** | duplicate; nothing granted |
| non_standard | refunded / partially_refunded / disputed | regular | **grant + extension (E-2, [TI])** | duplicate; nothing granted |
| non_standard | any | non_standard | duplicate | unchanged |
| non_standard | pending / failed | — | not reachable: `record_invoice_non_standard` writes `paid` | — |

---

## 5. Database functions and webhook call paths

| Layer | Function | Location | Role in F-14 |
|---|---|---|---|
| HTTP | `handleStripeWebhook` | `webhook.ts` 69–111 | Event dedupe and failure-to-retry (R2) |
| App | `applyInvoicePaid` | `webhook.ts` 740–803 | Observes, completes lines, single write RPC, routes by `res.class` |
| App | `observeSubscription` | `webhook.ts` 423– | Live retrieve; `held` / `in_transition` |
| App | `findUnreconciledPayments`, `applyReconcileBatch` | `webhook.ts` 922–959; `jobs.ts` 40–66, 151–159 | R3 |
| SQL | `public.observe_subscription` | 3800 938–1111 | Diff, acceptance, 7.4a change recording, `held` |
| SQL | `app.try_accept_plan_change` | 3800 742–812 | FR-10 acceptance; rewrites stored terms and inserts `subscription_terms` |
| SQL | `public.record_subscription_invoice_paid` | 3860 262–324 | O-1 single write: context, classification, step 5, dispatch |
| SQL | `app.subscription_invoice_context` | 3860 151–257 | Locks, C-2, deferral (236–245), terms of the invoice's own period |
| SQL | `app.classify_subscription_invoice` | 3860 73–122 | Sole run-time classifier (pure) |
| SQL | **`public.record_invoice_paid`** | **3800 1114–1166** | **Missing class guard (root cause)** |
| SQL | `public.record_invoice_non_standard` | 3800 1169–1244 | Has the guard (1205–1217) |
| SQL | `app.upsert_payment` | 0600 272–315 | Returns the existing row unchanged |
| SQL | `app.ensure_allowance_locked`, `app.allocate_current_allowance` | 3300 589–606, 545–586 | Lazy grant from `paid_through` |
| SQL | `public.resolve_subscription_change` | 3700 401–441 | Ends `change_pending`. Staff assert the outcome; Stripe is not verified by this function |
| SQL | `public.void_allowance_for_refund`, `app.dispute_hold`, `app.dispute_release` | 3700 514–565, 567–, 628– | Class-based skip of `non_standard` |
| SQL | `public.known_stripe_payments` | 1700 466–476 | Reconciliation's "known" filter |
| SQL | `public.sweep_plan_changes` | 3800 865–903 | Stalls `open` requests after `B + 24 h` (FR-10 control) |

**Migration guards relevant to any correction ([PF]):**
- 3860 records the md5 of `record_invoice_paid` and eleven other definitions before it runs (lines 26–66), and checks after it runs that they are unchanged (around line 433).
- The 3860 rollback does the same before and after its own run (`supabase/rollback/20261218003860_invoice_write_classification.down.sql`, lines 21–83).
- These checks compare a definition with itself within one run. A later migration that replaces `record_invoice_paid` does not invalidate them. The rollback that would discard such a change is the 3800 rollback (§10).

**Documentation drift ([PF]).** `docs/billing/stripe.md` line 172 still describes classification by the TypeScript `classifyInvoice`, and says "credits are granted once per period, however many events arrive". Since O-1, classification is in SQL. The sentence is also incomplete under F-14: a period can be granted by a payment that is recorded as granting nothing. This pack does not edit `stripe.md`. Correcting it belongs to the implementation stage, or to a separate documentation decision (§16).

---

## 6. Billing invariants and policy questions (question C)

| # | Invariant | Holds today? | Engineering or owner? |
|---|---|---|---|
| I1 | At most one payment row per Stripe invoice | Yes ([PF] unique `stripe_invoice_id`; [TO] case 7) | Engineering (keep) |
| I2 | A `non_standard` row has `credits_granted = 0` | Yes (check constraint) | Engineering (keep) |
| I3 | **A `non_standard` payment never funds an allowance or extends `paid_through`** (7.4a premise; 3700 column comment, lines 86–87) | **No** (F-14, FR-10, E-2) | **Engineering restoration of an approved design premise.** Owner confirmation is needed only if the owner prefers C-c or C-d (§7) |
| I4 | A recorded classification is never rewritten automatically (OD-2a) | Yes, for recorded paid rows. By design, a regular row still `pending`/`failed` (default class) becomes `non_standard` when it is paid as non-standard (3800 lines 1218–1226) | **Owner** (approved; only the owner can depart: C-b) |
| I5 | Every active allowance is reachable by the refund and dispute processing of the payment that funded it | **No** under F-14 | Engineering consequence of I3. Under C-c it would become the primary rule, and that needs the owner and the accountant |
| I6 | A fully refunded or lost-dispute payment leaves no usable credits from its period | **No** for F-14 rows (case 6) and E-2. Also, [TI], for a regular refunded row re-extended by a redelivery (E-3) | **Owner** for scope: D6/D8 already state it for regular rows; non-standard rows are covered only via I3 |
| I7 | `paid_through` only moves forward by a payment that is entitled to fund that period | **No** (F-14 extends from a non-standard row; E-3 re-extends after a refund truncation) | Engineering for non-standard (via I3). **Owner** for E-3, because it touches D6 (OD-2b spec §9.3 residual "O-1") |
| I8 | Ledger, balances and lots reconcile | Yes ([TO]) | Engineering (keep) |
| I9 | Webhook processing is idempotent per invoice: repeated deliveries of any type converge to one state | **Partly.** Idempotent for repeats with the same classification. **Not** when the classification changes between deliveries: the final state depends on delivery timing | Engineering (C-a makes the first recorded class final, consistent with OD-2a) |
| I10 | A customer who paid a regular renewal price for a period receives that period's allowance | **Owner policy.** Today it is true under F-14 only by accident of redelivery; under C-a it becomes false until staff act, for one month (monthly) or twelve monthly allowances (legacy annual) | **Owner** (remedy route: OD-2b/R-D4b, or another position) |

**Policy questions (owner):** I4, I6 (scope), I7 (E-3), I10, and whether the F-14 outcome was ever intended (FR-Q4's original question).

---

## 7. Detailed comparison of C-a to C-d (question D)

C-a to C-d are as defined in the F-14 targeted test report §3. They are restated here with this investigation's precision.

- **C-a (refuse to grant on an existing `non_standard` row).** `record_invoice_paid` checks the returned row and, if it is `non_standard`, returns it as a duplicate without touching `paid_through` or allocating. The O-1 write then reports a non-standard duplicate, so the webhook takes its "invoice already recorded" path.
- **C-b (reclassify under audit).** When a later delivery classifies an existing `non_standard` row as regular, the row is updated to `regular` with an audit record.
- **C-c (keep the grant; refunds and disputes follow the funded allowance).** Refund and dispute processing locate allowances "funded" by the row (by period and by actual funding, not by class) and void or hold them.
- **C-d (accept as intended).** No change.

| Criterion | C-a | C-b | C-c | C-d |
|---|---|---|---|---|
| Correctness (I3, I5–I7, I9) | Restores I3, I5, I6 and I7 for non-standard rows; makes I9 deterministic (first class is final) | Restores I5 and I6 via the regular path; I9 timing-dependent (the final class depends on delivery order) | I5 and I6 restored by a new rule; I3 abandoned; I9 still timing-dependent | None restored |
| Security and fraud | Removes the pattern "obtain a non-standard row, then a redelivery funds a period that refunds cannot touch". Fails closed | Closes refund leakage; the class becomes mutable, which makes it a weaker audit anchor | Closes refund leakage, but grants depend on delivery timing | Leaves a refund/dispute gap: credits survive a refund (case 6) and E-2 |
| Idempotency | Strong: every later delivery is a no-op | Moderate: one transition, then regular idempotency | As today (timing-dependent grant) | As today |
| Refund and dispute | Existing 7.4a branches become correct again with no change | Existing regular branches apply after reclassification | New attribution logic in three functions (`void_allowance_for_refund`, `dispute_hold`, `dispute_release`) | Gap remains |
| Reconciliation | Add a read-only probe (§8) | Same probe advisable | Same probe advisable | Needs a probe merely to see the gap |
| Historical data | None to rewrite (OD-2a); in development and test, affected rows are disposable. No production data exists | Rewrites history (OD-2a conflict) | None rewritten, but refunds of past F-14 rows still behave differently from new ones | None |
| Migration complexity | Low: one guard in one function (new migration, new md5 baseline) | Medium: a new write path on `payments`, audit, guard triggers | High: new attribution model (there is no `payment_id` on allowances), touching three functions and possibly OD-2b T-R/T-G | None |
| Rollback | Restore the exact 3800 definition (md5-verified); guarded order with 3860 and 3800 rollbacks | Rollback cannot un-reclassify rows without rewriting again | Complex: data written under the new rule must stay processable | n/a |
| Concurrency | Runs under the existing `lock_balance` and subscription `FOR UPDATE`; the guard reads a row already returned in the same transaction | Needs `FOR UPDATE` on the payment row for the transition | Needs careful lock order across refund, dispute and allocation | n/a |
| Performance (§13) | No added request; negligible SQL | One extra update on a rare path | Extra lookups on refund and dispute paths (not in D-R3-4's measured set, [TI]) | n/a |
| O-1 and 3800/3850/3860 | Compatible: the classifier and the 8-request path are unchanged; changes the composed callee that 3860 md5-guards | Conflicts with OD-2a; changes `record_invoice_paid` or `record_invoice_non_standard` | Changes the refund and dispute functions (`void_allowance_for_refund`, `dispute_hold`, `dispute_release` from 3700; `record_charge_refund`, `record_dispute` from 3800, whose definitions 3800's preconditions check) | Compatible |
| OD-2a | Consistent | **Conflicts** (departure needs the owner) | Consistent (no reclassification) | Consistent |
| OD-2b | **Restores the OD-2b premise.** E11 (`paid_through <= window_start`), E12 (no allowance in the window) and spec line 215 assume `record_invoice_paid` never ran for the row. Under F-14 today, an F-14 row passes E1/E2 but is refused by E11 and E12 [TI]. An E-2 row (refunded) fails E1 (`status = 'paid'`) | OD-2b would no longer apply to reclassified rows | Conflicts with OD-2b's provenance model (T-R links by restoration); two attribution models for the same rows | FR-10 grants bypass OD-2b's dual approval |
| Tests and controls | Flip the pinned F-14 characterisation (case 1) and the observation cases (4, 6) to assertions; add E-2 and an R2 retry case | Similar plus reclassification audit tests | Large new suite (refund and dispute attribution) | None, but the probe should still be added |
| Risk of blocking legitimate billing | **Yes, by design:** a customer whose renewal was held only by `change_pending` and who paid the stored price gets no allowance for that period until staff act. It is limited to one billing period [TI]: one month for monthly plans, but **twelve monthly allowances (60 credits) for a held legacy annual renewal**, because nothing else moves `paid_through` until the next annual renewal (3800 lines 1160–1163; 3300 lines 545–586). Needs an operational route (owner, §15) | Low | None (the customer keeps the grant) | None |

**Assessment.**
- **C-d** leaves a refund/dispute gap (I6), plus E-2 (credits for an already refunded payment). It is not acceptable on billing-integrity grounds without an explicit accounting position.
- **C-b** contradicts an approved decision (OD-2a).
- **C-c** is the most complex. It changes an approved 7.4a rule and needs the accountant (A1–A8). It also keeps I9 timing-dependent.
- **C-a** is the smallest, fail-closed change, and it is consistent with every approved decision. Its cost is operational (I10).

No alternative beyond C-a to C-d is needed. The detection probe recommended in §8 complements C-a; it is not an alternative.

---

## 8. Recommended approach, with reasons

**Engineering recommendation: C-a, plus a read-only detection probe, and the remedy route decided by the owner before production.**

1. **Guard placement.** The guard belongs in `public.record_invoice_paid` itself, immediately after `upsert_payment`. If the returned row is `non_standard`, return it as a duplicate, with no status change, no `paid_through` change and no allocation.
   - This mirrors the guard already in `record_invoice_non_standard` (3800 1205–1217).
   - It protects every caller, as defence in depth, like the existing `CHANGE_PENDING` guard (lines 1137–1141).
   - The return shape must let `record_subscription_invoice_paid` and `applyInvoicePaid` take the non-standard duplicate path (`processed`, "invoice already recorded"), not the regular path (renewal template). That is a specification detail for the implementation stage.
   - It must not change the O-1 classifier, the C-2 read, or the request count.
2. **Status coverage.** The guard keys on `billing_class` alone, so it also closes E-2 (a non-standard row already refunded or disputed).
3. **Detection probe (read-only).** "Active or expired allowances in a period whose covering payment rows are all `non_standard`." This is the test-only probe of report case 7, extended to a daily read-only check alongside R-opt.
   - It writes no billing data: no reclassification (OD-2a) and no voiding.
   - Each finding becomes a staff review.
   - Whether to add it, and its schedule, is engineering scope subject to owner approval of the implementation stage.
4. **Why not C-c, even though it preserves today's customer outcome.** C-c moves the system from a deterministic "class decides" model to "whatever happened to be funded". The funding itself depends on delivery timing (I9), and the allowance has no payment link to attribute by. C-a fixes the timing dependence; C-c institutionalises it.
5. **What C-a does not decide.**
   - Whether customers affected by a held renewal should receive that period's credits, by which route, and with what accounting treatment. That is I10, OD-2b/R-D4b, A1–A8 and D30 wording.
   - Without R-D4b, the only route in development and test is the existing purchased-credit adjustment (OD-2b option A), which is **not** allowed in production.
   - **That route does not cover every F-14 row (review R-03).** The OD-2 recovery procedure (technical specification §9.5, step 1) admits only a candidate whose subscription has an `applied` or `stalled` plan-change request with `effective_at` at or before the line start. A pure 7.4a `change_pending` row (case 1; `stored_terms_kept`; R-12) has no such request, so **no remedy procedure is defined for it even in development and test**. Step 2 also still refers to the TypeScript `classifyInvoice`, which O-1 replaced. Only OD-2b (E2 includes `change_pending`) would cover these rows, and it is not authorised. §9.5's candidate criteria would need widening, or a separate procedure, under F14-Q3.

---

## 9. Rejected alternatives

| Alternative | Reason rejected (engineering) |
|---|---|
| C-b reclassification | Conflicts with approved OD-2a; makes the class a mutable field; the final class depends on delivery order |
| C-c attribution | Highest complexity; changes an approved 7.4a refund/dispute rule; needs the accountant; keeps the timing dependence; competes with OD-2b provenance |
| C-d accept | Leaves I6 broken (credits survive refunds and lost disputes) and E-2 |
| Guard only in `record_subscription_invoice_paid` (3860) | Would also work today (it is the only caller, [PF] grep of `lib/` and the 3800+ migrations), but leaves the root function unguarded. Defence in depth argues for the callee. Engineering preference only |
| Change the classifier to read the existing row | Mixes state into the pure classifier (3860 design: "pure; reads no table"); it would alter the O-1 differential baseline |
| Make R2/R3 re-entry impossible (never re-run a recorded invoice) | Does not cover R1 or R4; and `failed`-event retry is the designed recovery for transient faults |
| Stall FR-10 by sweeping more often | Narrows the window, does not close it; F-14 unaffected |

---

## 10. Migration and rollback implications

All of the following is engineering inference [TI] for a future, separately authorised stage.

- **Migration number.** A new migration, for example in the 3870 range. Migration 3900 stays reserved for OD-2b. The owner decides whether the correction precedes, accompanies or follows OD-2b.
- **Change.** `create or replace function public.record_invoice_paid` with the same signature, grants and `security definer`/`search_path` settings, adding only the guard.
- **Pre- and postconditions,** in the style of 3860:
  - capture and assert that the 3800 definition is present before the change (md5);
  - assert that every other guarded definition is unchanged;
  - keep the switches off.
- **Rollback.** A `.down.sql` that restores the 3800 definition byte-identically (verified by md5) and refuses if the current definition is not the expected corrected one. Rollback order matters:
  - the corrective rollback must run before the **3800** rollback (conventionally first). The 3860 rollback only compares `record_invoice_paid` with itself within one run (`.down.sql` lines 30–80), and the 3850 rollback does not touch it, so a corrected definition survives both;
  - the 3800 rollback drops `record_invoice_paid` by signature and recreates the 3700 body without checking the current body (`supabase/rollback/20261217003800_plan_changes.down.sql` line 183). It would silently discard C-a, after which C-a's own rollback would refuse. A guard in the **3800 rollback** (refuse while the corrective migration is applied), in the style of U-2 and O1-D5, is needed. Adding it changes an existing rollback file, which needs its own authorisation.
- **Data.** None migrated or rewritten. A rollback restores today's behaviour and does not touch rows.
- **CI.** The `o1-migration` job and the manual differential (`o1-differential.yml`) would need the new migration in their sequence. The O-T6 differential should stay at zero differences, because the classifier is unchanged and the regular path differs only for existing `non_standard` rows. That last point is [TI]; it needs a run.

---

## 11. Concurrency, idempotency and transaction safety

- **[PF] Locking.** `record_subscription_invoice_paid` takes `lock_balance(org)` and the subscription row `FOR UPDATE` in `subscription_invoice_context` before classification. `record_invoice_paid` re-takes both (re-entrant in one transaction). `observe_subscription`, refund, dispute and allocation all take `lock_balance` first. So deliveries, refunds and acceptances for one organisation serialise.
- **[TI] Under C-a.** The guard reads the row that `upsert_payment` returns inside the same locked transaction:
  - two concurrent deliveries serialise, and the second sees the first's committed row;
  - a refund that commits between deliveries is seen too (E-2 closed).

  No new lock and no new lock order is introduced.
- **[TI] Idempotency.** After C-a, every delivery of an invoice after the first recorded class is a no-op for credits. That holds whatever the event type, order, retry or reconcile job. I9 then holds.
- **[PF] Atomicity today.** The SQL write commits before `link_payment_charge` and the e-mail and finish steps. A failure after the commit produces R2. C-a makes R2 harmless for non-standard rows. For regular rows R2 is already idempotent (`greatest`, unique allowance), except after a refund (E-3).
- **FR-10 race [TI].** Acceptance (`try_accept_plan_change`) and delivery processing serialise on `lock_balance`. Under C-a, the order of acceptance and redelivery no longer matters for non-standard rows.

---

## 12. Refund, dispute and reconciliation consequences

| Scenario | Today | With C-a |
|---|---|---|
| F-14 row, full refund | Refunded; credits stay; `paid_through` kept (case 6) | Nothing was granted. Refunded; nothing to void |
| F-14 row, dispute opened / lost | Nothing held / removed (case 6) | Nothing granted; nothing to hold |
| FR-10 row, refund / dispute | As F-14 (10 credits stay) | As above |
| E-2: non-standard row refunded, then redelivered | [TI] grant and extension on a refunded payment | Duplicate; nothing granted |
| E-3: regular row fully refunded or dispute lost (`paid_through` truncated), then redelivered | [TI] `paid_through` re-extended. Monthly: no new credits (period `k`'s allowance exists, voided), but the subscription reads as entitled again until period end. Legacy annual: later months would be allocated lazily | Unchanged, unless the owner extends scope (F14-Q5) |
| Restoration under OD-2b (when authorised) | F-14 rows are refused by E11 and E12 (`paid_through` extended; allowance exists) [TI]; E-2 rows fail E1 | E11 premise holds; F-14 rows become restorable by the approved dual-approval route |
| Reconciliation | Does not detect | The probe detects any residual or historical case |
| Accounting | A payment recorded as "grants nothing" funded credits; refunds do not reverse them | Recorded class and funding agree. Remedy credits, if granted, follow OD-2b's accounted path (A7) |

**E-3 is pre-existing and wider than F-14.** It is the OD-2b specification §9.3 residual "O-1 (regular)", now with a concrete trigger (a redelivery after a refund). This pack does not recommend fixing E-3 inside the F-14 correction without an owner decision, because it touches D6 semantics (F14-Q5).

**[UA] E-2 and E-3 depend on Stripe still reporting a refunded invoice as `status = 'paid'`.** `applyInvoicePaid` refuses any other status (line 744). This is believed to be Stripe's model (a refund does not change the invoice status), but it was not verified here. Neither E-2 nor E-3 has been executed; they need new tests (§14).

---

## 13. Performance against the accepted D-R3-4 gate

- **Accepted basis.**
  - V-DR34-2 (`d212b8a`, frozen `97c6d6b`): 22/22 within both limits.
  - Step 9 remains 21/22 FAILED (historical; not replaced).
  - The regular `invoice.paid` path has **8** PostgREST requests (O1-D11; measured in step 9). The "nine-request" wording in the brief refers to the pre-O-1 count.
- **C-a [TI].**
  - It adds no PostgREST request, no statement round trip and no table read: the guard compares a field of a row already in memory.
  - On the regular path, the only added work is one predicate evaluation.
  - On the rare non-standard-redelivery path it **removes** work (no `paid_through` update, no allocation).
- **C-a changes a measured function (review R-04).** `record_invoice_paid` is itself timed by the D-R3-4 `allocation` operation (`tests/migration/perf-vdr34-2.test.ts` lines 190–193; also `perf-rev3.test.ts`). C-a therefore modifies a function on the accepted gate's measured path. The added cost is one predicate on the regular path [TI]; it is not measured.
- **Detection probe [TI].** A daily read-only batch, outside the webhook path. It is not part of the D-R3-4 measured operations.
- **Whether to re-verify** is not decided here (F14-Q7). No benchmark was reopened or rerun. The FR-Q2 standing rule applies only to frozen protocols; any new measurement would need its own owner authorisation.

---

## 14. Regression and adversarial test matrix

These tests are proposed for a future authorised stage. **None was written or run in this task.**

| # | Test | Expected with C-a | Today |
|---|---|---|---|
| T1 | F-14 case 1 (hold → `stripe_reverted` → other event type) | No grant; `paid_through` unchanged; one row `non_standard`; outcome `processed` "already recorded"; no renewal template | Grant (pinned characterisation must be inverted, with owner approval) |
| T2 | F-14 with `subscription_ended` resolution | No grant | [UA] not tested |
| T2b | Anchor change resolved `stored_terms_kept`, then a redelivery | No grant | [TI] grant |
| T2c | Resolution committed between the observation and the write (R-12) | `change_pending` row; no grant | [TI] |
| T3 | FR-10 case 4, both orders | No grant; request `applied`; period 1 unfunded; next renewal regular | Grant of 10 |
| T4 | E-2: non-standard row fully refunded, then redelivered after resolution | No grant | [TI] grant |
| T5 | E-2 with a dispute open / lost before redelivery | No grant; nothing to hold | [TI] grant |
| T6 | R2: first delivery commits, `link_payment_charge` fails (injected), Stripe retries after resolution | No grant | [TI] grant |
| T7 | R3: reconcile batch planned before the row exists, run after resolution | No grant | [TI] grant |
| T8 | Regular paid row redelivered (both types, both orders) | Unchanged: one grant | Same |
| T9 | Regular `failed` → `paid` (dunning) | Unchanged: promotion, extension, grant | Same |
| T10 | Regular row refunded, then redelivered (E-3), monthly and legacy annual | Documents current behaviour unless F14-Q5 extends scope | [TI] re-extension |
| T11 | Concurrency: two deliveries plus a refund in parallel on one invoice (non-standard) | No grant under any interleaving | — |
| T12 | Concurrency: acceptance and redelivery racing (FR-10) | No grant under any interleaving | — |
| T13 | O-T6 differential (725 tests) and O-T10 | Zero differences | — |
| T14 | Request count: regular `invoice.paid` = 8, `invoice.payment_failed` = 7 | Unchanged | Same |
| T15 | Migration: pre- and postconditions, md5 baselines, rollback restores the exact 3800 definition, rollback-order guards | Pass | — |
| T16 | Detection probe: finds seeded F-14/FR-10 rows in a fixture built with today's code, writes nothing | Pass | — |
| T17 | OD-2b interaction (once 3900 exists): an F-14 row passes E11 and E12 after C-a | Pass | Refused (E11, E12) [TI] |
| T18 | Tax mode `stripe_tax`; legacy annual → monthly FR-10; held legacy annual renewal (twelve unfunded months) | Same outcomes | [UA] not tested |
| T19 | Existing tests that seed data through `record_invoice_paid` (`tests/integration/db/helpers.ts`, `tests/migration/harness.ts`, plan-change and subscription-change suites, the b12 soak) and `tests/unit/migration-3800-static.test.ts` | Reviewed and still passing | — |

**Return contract (review R-14).** 3860 lines 304–310 return `class: 'regular'` whenever the classifier says regular. Without a contract change, `applyInvoicePaid` (`webhook.ts` lines 778–797) would take the renewal-template path for a C-a duplicate. T1 must assert the non-standard duplicate outcome.

---

## 15. Exact owner decisions required

| ID | Decision | Options | Who |
|---|---|---|---|
| **F14-Q1** | Is the current F-14/FR-10 outcome intended (FR-Q4's question)? | (a) Not intended → choose a correction; (b) intended → C-d with an accounting position | Owner |
| **F14-Q2** | Corrective option | C-a (recommended) / C-b (requires departing from OD-2a) / C-c (requires accountant, A1–A8) / C-d | Owner |
| **F14-Q3** | Remedy route for a customer whose regular-price renewal is left unfunded by C-a (I10): one month, or twelve monthly allowances for legacy annual. The existing OD-2 procedure (§9.5) does not admit pure 7.4a `change_pending` rows (§8.5) | (i) OD-2b restoration: authorise R-D4b and migration 3900 before production; (ii) another route under a separate specification; (iii) no remedy (policy position). In development and test, OD-2b option A only | Owner; accountant (A7); D30 wording |
| **F14-Q4** | Detection probe | Add a read-only daily check with staff review / not now | Owner (engineering scope) |
| **F14-Q5** | Scope: also guard regular rows that are refunded or disputed against re-extension (E-3, OD-2b residual "O-1") | Include now (touches D6 semantics) / separate decision later | Owner |
| **F14-Q6** | Sequencing relative to OD-2b (3900) and Stage 7.4b acceptance | Correction before 7.4b acceptance (FR-10 and F-14 were to be resolved or accepted before acceptance) / with OD-2b / later | Owner |
| **F14-Q7** | Performance evidence after the correction | Request-count and differential tests only / a focused D-R3-4 re-verification under a new frozen protocol | Owner |
| **F14-Q8** | FR-10 reachability evidence | Authorise a Stripe test-mode test-clock run (like P14) / accept the [UA] because C-a closes it regardless | Owner |
| **F14-Q9** | Authorise a specification, then a controlled implementation (local databases and fake Stripe only), of the chosen option | Yes / no | Owner |
| **F14-Q10** | Severity of F-14 in the register (currently "Low, pre-existing"). This pack treats it as production-reachable refund and dispute leakage (I6) | Re-rate (for example to Medium) / keep | Owner |

**Engineering decisions (subject to the owner's approval of the stage):**
- guard placement;
- return shape;
- migration number and the pre/postconditions;
- the rollback-order guard;
- the test list;
- the probe query;
- correcting the `stripe.md` drift.

---

## 16. Implementation boundaries and next-stage recommendation

**Boundaries of this task.** No application code, SQL function, migration, rollback, test, database reset or mutation, Stripe call (including test mode), hosted Supabase operation, deployment, switch, customer e-mail, AI call or paid service. No change to pricing, allowances, expiry, refund or dispute policy. No corrective option implemented. Stage 7.4b not accepted.

**Recommended next stage (needs F14-Q1, Q2, Q6 and Q9):**
1. A short technical specification of C-a, covering:
   - the guard;
   - the return contract through `record_subscription_invoice_paid` and `applyInvoicePaid`;
   - the migration and rollback design;
   - the detection probe, if F14-Q4 is approved;
   - tests T1–T17;
   - the `stripe.md` correction.

   It should be followed by a fresh-context review.
2. Controlled implementation on local disposable databases with fake Stripe, after owner approval of that specification. The switches stay off.
3. Before production:
   - F14-Q3 resolved (R-D4b or another position);
   - N10;
   - the D-R3-4 position under F14-Q7;
   - F14-Q8 if the owner wants FR-10's real-world status established.

Until then, F-14 stays **open**. U-3, U-4, U-6 and F-13 keep their status.

---

## 17. Fresh-context review

**Nature.** After the pack was written, an independent review agent was started with a fresh context. It received only this document, the relevant source, migrations, rollbacks, tests, the F-14 report and evidence, the OD-2b specification, `docs/billing/stripe.md`, the register rows, and a neutral brief. It did **not** receive the preparer's conclusions or recommendation, other than as written in the document under review. **This is a fresh-context review, not a certification**: one model-based reader, read-only, with no execution.

**Verdict:** ACCURATE WITH CORRECTIONS. No High finding. The reviewer confirmed:
- the root cause and source trace;
- the refund and dispute skips;
- reconciliation blindness;
- the locking;
- the FR-10 analysis (including F4);
- that C-a adds no PostgREST request;
- the line references (two had been corrected before the review).

The preparer checked each finding against the source before correcting the document.

| ID | Severity | Finding | Disposition |
|---|---|---|---|
| R-01 | Medium | "One period" understates C-a's cost for a held legacy annual renewal (twelve monthly allowances) | Corrected: §6 I10, §7, F14-Q3, T18 |
| R-02 | Medium | Missing trigger: anchor change resolved `stored_terms_kept` (D76-A), then redelivery | Added: §2.5, T2b |
| R-03 | Medium | The OD-2 recovery procedure (§9.5) does not admit pure 7.4a `change_pending` rows; step 2 cites the replaced TypeScript classifier | Added: §8.5, F14-Q3 |
| R-04 | Medium | `record_invoice_paid` is itself timed by the D-R3-4 `allocation` operation | Added: §13; framing for F14-Q7 |
| R-05 | Low | The rollback that would discard C-a is the 3800 rollback (line 183), not 3860 | Corrected: §5, §10 |
| R-06 | Low | Case 1 sends `invoice.paid` twice with new event ids; the other-type order is case 5 | Corrected: §2.1, §2.3 |
| R-07 | Low | A regular `pending`/`failed` row becomes `non_standard` when paid as non-standard | Corrected: §4.3, §6 I4 |
| R-08 | Low | An open dispute does not truncate `paid_through`; E-3 applies after a full refund or a lost dispute | Corrected: §4.3, §12 |
| R-09 | Low | C-c md5 statement imprecise | Corrected: §7 |
| R-10 | Low | F-14 rows are also refused by OD-2b E12; E-2 rows fail E1 | Corrected: §7, §12, T17 |
| R-11 | Low | Reachability wording: re-entry after resolution is the limiting [UA] condition; R2 is wider | Corrected: §2.5 |
| R-12 | Info | A resolution between observation and write still yields a `change_pending` row | Added: §2.5, T2c |
| R-13 | Info | No severity re-rating question | Added: F14-Q10 |
| R-14 | Info | Existing tests seeding through `record_invoice_paid`; return contract `class: 'regular'` | Added: T19 and the return-contract note in §14 |

**Effect on the recommendation.** None of the findings changes the engineering recommendation (C-a plus the probe). R-01, R-02 and R-03 increase the weight of F14-Q3: C-a's operational cost is larger than first stated, and no remedy route is defined for the most likely F-14 rows until the owner decides.

**Limitations.**
- Static reading only: nothing was executed (no tests, database or Stripe).
- E-2, E-3, R-02 and R-12 remain [TI].
- The reviewer did not read 3850, `entitled_subscription`, the tail of `dispute_release`, `docs/reviews/evidence/f14/observations.json`, or OD-2b beyond §3, §6 and §7A.
- Stripe behaviour remains [UA]: invoice status after a refund, and whether a subscription has advanced before `invoice.paid`.
- One reviewer, one pass; the corrections were not re-reviewed.

---

## 18. Owner decision recorded (2026-12-19)

**F14-Q3: APPROVED (remedy direction only).** Extend the controlled OD-2b allowance-restoration architecture to admit verified historical F-14 cases, including pure 7.4a `change_pending` rows that the existing recovery procedure excludes.

The full wording and the ten required safeguards are in the register (`docs/decisions/0001-open-decisions.md`, "F-14 owner decisions (2026-12-19)").

**Not approved:** R-D4b implementation authorisation, migration 3900, live restoration, production operation and any hosted change.

**Specification:** `docs/reviews/milestone-7-stage-4b-f14-restoration-extension-specification.md`, with accountant questions AX-1 to AX-7 and new owner decisions X-D0 to X-D13. When this decision was recorded, the specification listed X-D0 to X-D10; X-D11 to X-D13 were added in later revisions. As of Rev. 5 (specification §15), all of X-D0 to X-D13 are **open**:
- **X-D0 and X-D11** are one proposed joint owner decision. **Neither is approved.**
- If the owner approves them together, that approval would also record X-D2, X-D3 (a), X-D4, X-D10 and X-D12 ("Adopted with X-D0 + X-D11", with the recommendation shown).
- X-D1, X-D3 (b) to (d), X-D5 to X-D9 and X-D13 would **remain open**.

The register (`docs/decisions/0001-open-decisions.md`) records the current status.

**Status of the other questions:** F14-Q1, F14-Q2 and F14-Q4 to F14-Q10 remain **open**. The §15 table above shows the decisions as proposed. F-14 itself remains open.
