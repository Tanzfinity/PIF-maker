# Milestone 7 Stage 4b — F-14 and FR-10 targeted test report (FR-Q4, Option 4-C)

**Date:** 2026-12-18
**Authorisation:** owner decision FR-Q4 = 4-C (`docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md` §8). It covers the seven targeted tests of pack §4.5, on disposable local databases with fake Stripe only.
**Not authorised and not done:** any billing correction, any reclassification of payments, any change to allowance, refund or dispute policy, and any declaration that the current behaviour is intended.
**Test file:** `tests/integration/db/f14-targeted.test.ts` (19 tests; part of the CI `db` project).
**Evidence:** `docs/reviews/evidence/f14/observations.json` (every recorded observation) and `docs/reviews/evidence/f14/run.log`.

**Status:** F-14 CONFIRMED — FR-10 VARIANT REPRODUCED UNDER A CONSTRUCTED FAKE-STRIPE ORDERING; REAL-WORLD REACHABILITY NOT ESTABLISHED — NO CORRECTION MADE — INTENDED BEHAVIOUR AWAITS THE OWNER — F-14 OPEN.

---

## 1. What the tests assert, and what they only record

| Kind | Where | Why |
|---|---|---|
| **Pinned characterisation** | Case 1 (the real F-14 7.4a sequence) | Owner instruction FR-Q5: promote the real F-14 sequence into CI. It pins **today's** behaviour. If the behaviour changes, the test fails and must be updated deliberately with the owner's decision. The title says "current behaviour, not a decision; F-14 open" |
| **Asserted** | Cases 2, 3, 5 (regular paths, deferral boundary, duplicates) | Established behaviour that the 7.4a and 7.4b specifications already define |
| **Recorded, not asserted** (`[observation]`) | Case 4 (FR-10), case 6 (refunds and disputes), case 5 reversed | FR-Q5: no assumed FR-10 outcome is tested before the owner decides the intended behaviour. Outcomes are written to the evidence file |
| **Invariants** (case 7) | After every case | What must hold under any outcome: `reconcile_balances` and `reconcile_lots` empty for the organisation; at most one payment row per invoice; no `non_standard` row with `credits_granted <> 0`; no active allowance starting at or after `paid_through`. Outside case 1, the F-14 inconsistency itself is computed and **returned as an observation**, never asserted. Case 1 (the pinned characterisation, row above) is the one place where it is asserted, as current behaviour and not as a decision |

---

## 2. Results

**Runs:**
- **Full `db` project** on a freshly reset local database, with the browser path set as in earlier reports: **705/705**, 47 files.
- **The file alone with evidence:** 19/19.

The first runs had three failures, all caused by my own wrong assumptions in the test code, not by product behaviour:
1. I assumed the webhook response body carries a `note` field; it does not.
2. In the same case, I compared allowance rows in full. Period 0 had ended, so it expires on the way, as designed.
3. The same `note` assumption in case 5's late `invoice.payment_failed` check.

They were corrected before any result below was recorded.

### Case 1 — F-14: hold (`change_pending`) → staff resolution → second `invoice.paid` (pinned)

| Step | Payment row | Allowances | `paid_through` |
|---|---|---|---|
| Renewal delivered while Stripe reports another price (7.4a change) | `non_standard` / `change_pending`, paid | period 0 only | unchanged (2036-02-03) |
| Staff resolve the change (`stripe_reverted`); `invoice.paid` delivered again | **still `non_standard` / `change_pending`** | **period 1 granted, 5 credits** | **extended to 2036-03-03** |

**F-14 is confirmed.** A row classed `non_standard` funds an active allowance. The invariant probe flags period 1 as "paid only by a non-standard row".

### Case 2 — independent `invoice.paid` and `invoice.payment_succeeded` (asserted)

| Scenario | Both orders | Result |
|---|---|---|
| Regular renewal | paid → succeeded; succeeded → paid | One `regular` row. One grant (period 1). `paid_through` and the ledger unchanged by the second event |
| Held renewal (`change_pending`) | both orders | One `non_standard` row. No allowance created. `paid_through` unchanged |

### Case 3 — the OD-5 24-hour boundary, change unaccepted (asserted)

Both orders behave the same way:
- **Boundary + 24 h − 1 ms:** the first event is deferred (500, exact stored text, no row).
- **Boundary + 24 h + 1 ms:** the other event type is recorded `non_standard` / `price_not_stored_product`, with `needs_review`. The request stays `open` and nothing is granted.

### Case 4 — acceptance between the two deliveries (FR-10; recorded)

The sequence:
1. A starter → basic change is open.
2. The new-period invoice is deferred in the window.
3. Stripe's retry after the window is recorded `non_standard` / `price_not_stored_product`.
4. The subscription advances onto the scheduled phase, and `customer.subscription.updated` is observed: **the request is `applied`**.
5. The other event type's retry arrives.

| Observation (both event orders identical) | Value |
|---|---|
| Response to the second delivery | 200, `processed` |
| Payment row | **still `non_standard` / `price_not_stored_product`** |
| Allowance granted by the second delivery | **1 (period 1, 10 credits: the new plan's allowance)** |
| `paid_through` | **moved** (one month later) |
| Invariant probe | period 1 paid only by a non-standard row |

**Control:** if the hourly sweep stalls the request before acceptance can happen, nothing is granted. The second delivery returns `processed` and leaves one `non_standard` payment row, no grant and an empty invariant probe. The `customer.subscription.updated` observation then returns `needs_review` (a 7.4a change).

**FR-10 is reproduced locally, under a constructed ordering:**
- Stripe had already generated the new-period invoice at the target price;
- the fake subscription had **not yet advanced**, so the observation made with the first late delivery could not accept;
- the subscription advanced only after that delivery.

**Real-world reachability is not established.**
- If Stripe has already advanced the subscription when the first late delivery arrives, the observation made inside that delivery accepts the change first, and the invoice is recorded `regular`. The variant then does not arise.
- Whether real Stripe can deliver a new-period invoice before reporting the advanced subscription for more than 24 h was not tested. Real Stripe use is not authorised.
- The variant is therefore **reproduced in the fake**. It is **not confirmed as reachable in production**.

### Case 5 — duplicates and ordering

| Scenario | Result |
|---|---|
| F-14 sequence: the same event id re-delivered | `duplicate: true` (`begin_stripe_event`); nothing changes |
| Then a third delivery (`invoice.payment_succeeded`) | No second grant: allowances, `paid_through` and the ledger are identical (asserted) |
| F-14 with the event types reversed (`payment_succeeded` holds, `invoice.paid` after the resolution) | Same as case 1: one grant of 5 on a `non_standard` row (recorded) |
| Regular paid invoice, then a late `invoice.payment_failed` | 200; state identical (asserted) |

### Case 6 — refunds and disputes after the sequences (recorded)

| Sequence | Full refund | Dispute opened | Dispute lost |
|---|---|---|---|
| Regular (reference) | Allowance period 1 **voided** (5 expired); `paid_through` shortened; row `refunded` | **5 credits held** (`restricted`) | Period **voided**; `paid_through` shortened |
| **F-14** | Row `refunded`; allowance period 1 **stays active, 5 available**; `paid_through` **unchanged** | **Nothing held** (`non_standard` branch) | **Nothing removed**; 5 still available |
| **FR-10 variant** | Row `refunded`; **10 credits stay available**; `paid_through` unchanged | **Nothing held** | **Nothing removed**; 10 still available |

**This is the billing-integrity consequence.** Under F-14 and the reproduced variant, a refunded or lost-dispute payment leaves the credits it funded fully usable, and the paid period is not shortened. The 7.4a refund and dispute branches skip any `non_standard` row because, by the 7.4a design, such a row "granted nothing". Under F-14, that premise does not hold.

### Case 7 — invariants

They held after every case. Ledger and lots reconcile for every organisation, there is at most one row per invoice, and no `non_standard` row records `credits_granted`. No allowance starts at or after `paid_through`.

The **non-standard-only funding probe** is non-empty after:
- cases 1 and 5 (reversed), and case 6's F-14 rows;
- the FR-10 rows of cases 4 and 6.

It is empty after every regular sequence and after the stalled control.

---

## 3. Possible corrective approaches (for a later owner decision; nothing implemented)

Each needs its own specification, accounting position and authorisation.

| # | Direction | Effect | Consequences to weigh |
|---|---|---|---|
| C-a | **Refuse to grant on an existing `non_standard` row.** `record_invoice_paid` returns the existing row as a duplicate when it is `non_standard` (as `record_invoice_non_standard` already does) | Closes F-14 and FR-10 at the source. The period stays unfunded until staff act (OD-2b allowance restoration, dual approval) | The customer may have paid for a period that gives no credits until staff restore them. Needs an operational path (review alert) and OD-2b, which is not yet authorised (R-D4b) |
| C-b | **Reclassify the row to `regular` under audit** when a later delivery classifies it regular | Refunds and disputes then void or hold as for any regular row | Rewrites a recorded classification, which OD-2a forbids ("no rewriting or reclassification"). Needs an owner decision to depart from OD-2a |
| C-c | **Keep the grant; make refunds and disputes follow the allowance actually funded** (look up allowances funded through the row, not the row's class) | Today's grant stays; refund and dispute protection returns | Changes the 7.4a refund and dispute rule for `non_standard` rows. The accounting treatment of a credit funded by a "non-standard" payment needs the accountant (A1–A8) |
| C-d | **Accept as intended** (4-A) | No change | Credits stay usable after a refund or lost dispute of the funding payment. For FR-10 this bypasses the OD-2b dual approval. Needs an explicit accounting and policy position |

**Preparer's note:** not a recommendation. C-a is the closest to the existing 7.4a premise, and C-c is the closest to today's customer outcome. Both need specifications. The choice is the owner's (FR-Q4 deferred it to this evidence).

---

## 4. Limitations

- **Fake Stripe only.** The FR-10 ordering is constructed and its production reachability is unknown (§2 case 4).
- **Tax mode `off` only.** No `stripe_tax` case was run.
- **Monthly plans only.** No legacy annual → monthly case was run for FR-10.
- **One resolution type only.** Case 1 uses `stripe_reverted`; other resolution types were not exercised.
- The evidence JSON contains synthetic identifiers only.

## 5. Confirmations

- No application code, migration, rollback or policy was changed. The only other test change is the retitled CI test (`o1-webhook.test.ts`, §FR-Q5 of the pack). It ran 1 `invoice.paid` and never the F-14 sequence; its new title says so.
- No live Stripe, hosted database, deployment, e-mail, AI call or paid service.
- Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off**. `plan_changes` was switched on only inside the local test database for the cases that need a plan-change request, and off again after each test.
- **F-14 stays open.** The intended behaviour is the owner's decision.
