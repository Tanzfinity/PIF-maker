# Milestone 7, Stage 7.4b — P14 audit (read-only)

**Verdict: P14 ACCEPTED WITH SPECIFICATION CONDITIONS** (§10).

This is an audit record. It authorises nothing: the Stage 7.4b specification and implementation stay **not authorised**.

## 1. Scope, inspected commits and independence

| Item | Value |
|---|---|
| Instruction | Owner instruction "Remove Temporary Stripe Access and Audit P14", 2026-12-17 |
| Branch / HEAD inspected | `claude/trusting-newton-z6kose` at `362d5c7` (P14 report) |
| Related commits | `da15cad` (P1–P13 recorded), `b77f1b9` (commercial assessment), `60ccdfd` (Stage 7.4a implementation, which `lib/payments/webhook.ts` and migration 3700 still reflect at HEAD) |
| Method | Source reading at HEAD; comparison of the P14 report with the raw Stripe responses captured during the run; no Stripe call, no test run, no database access |

**Independence disclosure.** This audit was performed in the **same agent session that executed P14 and wrote its report**. It is therefore a structured self-review against the source, not an organisationally independent audit. To limit that, every claim about application behaviour below was checked in the source files (§5). Conclusions that rest only on the P14 test evidence are marked **[test evidence]**. The owner may want a further review by a different reviewer before relying on this verdict.

## 2. Network permission removal (Part 1)

| Step | Result |
|---|---|
| Before | Personal environment `PIF-maker` allowlist: `pkg-containers.githubusercontent.com`, `billing.stripe.com`, `js.stripe.com`, `a300.stripecdn.com` |
| Action | `update_environment` with `remove_allowed_hosts` for exactly the three P14 hosts (owner-approved card) |
| After (re-read with `get_environment`) | Allowlist: `pkg-containers.githubusercontent.com` only |
| Unchanged | Network type (limited), package managers and MCP servers allowed, the `api.stripe.com` network secret (test credential), environment variables (none), setup script (none) |
| Stripe | No Stripe call was made in this task |

**All three hosts were removed and verified absent.**

## 3. Evidence assessment of the P14 results

| Check | Result |
|---|---|
| Identifiers | All 54 Stripe identifiers cited in the P14 report (clocks, customers, subscriptions, schedules, invoices, events, portal sessions) appear in the raw captured API responses. None is unmatched. |
| Anchors | A1: one distinct `billing_cycle_anchor` (1797533791) across all five snapshots. A2: one distinct value (1797533854) across all five snapshots. Matches the report. |
| Proration | No invoice line in A1 or A2 has `proration: true`. Invoice reasons are only `subscription_create` and `subscription_cycle`. Matches the report. |
| Test B | B1 after the boundary: `canceled`, Starter, one invoice (£5). B2 after the boundary: `active`, Starter, two invoices (£5, £5). Matches the report. |
| Events | 147 related events captured, 0 with `livemode: true`. Matches the report. |
| Disclosed failed attempt | The first A2 attempt and its error capture exist. The report discloses them. |
| Limits of this check | The captures were produced by the same scripts that produced the report. This shows the report is consistent with what Stripe returned, **not** an independent reproduction. The Stripe objects are deleted, and re-querying Stripe was outside this task. |

**Assessment:**
- The report's Stripe facts are accurately transcribed from the run's raw evidence.
- The two questions P14 was authorised to answer are answered **[test evidence]**:
  - a schedule transition at renewal preserves the anchor and does not prorate, for monthly → monthly and for annual → monthly;
  - a portal cancellation while a schedule is attached is accepted, releases the schedule, ends the plan at the period end and triggers no plan transition.
- Each scenario was run once, and the app's webhook and database were not exercised. The P14 report states both limits correctly (its §8).

## 4. Findings F-P14-1 to F-P14-6

| Finding | Classification |
|---|---|
| F-P14-1 Portal cancellation drops a pending change | **SPECIFICATION REQUIRED** |
| F-P14-2 `cancel_at` handling | **PASS** (source-verified), with a test gap and two edge cases |
| F-P14-3 Future in-app cancellation | **SPECIFICATION REQUIRED** (no current defect; one Stripe behaviour **NOT VERIFIED**) |
| F-P14-4 Event ordering at renewal | **SPECIFICATION REQUIRED** (critical; no blocker) |
| F-P14-5 Schedule events | **SPECIFICATION REQUIRED** |
| F-P14-6 Schedule attached after transition | **SPECIFICATION REQUIRED** (one Stripe behaviour **NOT VERIFIED**) |

### F-P14-1 — Portal cancellation silently withdraws a pending plan change

**Source facts:**
- `dispatch` (`lib/payments/webhook.ts` 126–157) has no `subscription_schedule.*` case. Those events reach the default branch, "ignored event type".
- The library has no schedule API (`lib/payments/stripe.ts`: no `subscriptionSchedules`), and nothing reads `subscription.schedule`.
- No request table exists yet. The portal cancellation itself is handled today: `observeSubscription` stores the cancellation and queues `cancellation_scheduled`, naming the **stored** plan (`webhook.ts` 393–410).

**Required behaviour (for the specification):**

1. **Detection.** Both `subscription_schedule.released` and `customer.subscription.updated` (with `schedule = null`) are delivered **[test evidence]**. Either event may arrive first, or alone. The handler must use fetch-on-event (retrieve the schedule and the subscription), not the event payload.
2. **Disambiguation (important).** `subscription_schedule.released` is emitted in **two** cases **[test evidence]**:
   - the portal cancellation (B1, B2: released at once);
   - the **normal completion** of phase 2 under `end_behavior: release` (A1 and A2: released one period after the transition).
   
   "Released" alone must therefore never withdraw a request. The handler must:
   - first run the subscription observation, so that a transition not yet observed is accepted (F-P14-4);
   - then withdraw only a request that is still `requested` (not `applied`), whose schedule id matches, and whose effective date has not been reached by the subscription's current period.
3. **Identification.** The request must store the Stripe schedule id. A unique index is needed on the schedule id across requests that are not terminal. The lookup key is the released schedule's `released_subscription` plus that schedule id.
4. **Exactly once.** Request status changes are append-only rows with a unique constraint on one terminal status per request, taken under the organisation's balance lock (`app.lock_balance`, as in `observe_subscription`). Replays then return "already withdrawn", as `subscription_changes` does with its fingerprint (migration 3700 lines 274–281).
5. **Auditable reason.** An audit entry such as `billing.subscription_change_request_withdrawn`, with reason `stripe_schedule_released`, the schedule id and the Stripe event id. No credit or ledger write.
6. **Customer notice.** No template exists for this case. The current e-mail is `cancellation_scheduled` only. A notice belongs to the notification policy **D73**, and its wording to **D30**. Until then the in-app request view must show the request as withdrawn. The portal's own confirmation does not mention it **[test evidence]**.
7. **Reactivation.** After a portal reactivation the change does not return **[test evidence]**. P7 already refuses requests while a cancellation is scheduled. After reactivation the customer must make a new request. That is consistent with P7, but the customer must be told (D73/D30).

### F-P14-2 — `cancel_at` handling

**Source verification:**
- `observeSubscription` passes `p_cancel_at_period_end: sub.cancel_at_period_end || sub.cancel_at !== null` (`webhook.ts` 393).
- The e-mail branch uses `sub.cancel_at ?? item.current_period_end` as the end date (403–404).
- `observe_subscription` writes the flag on every path, including while a change is held (migration 3700, `update … cancel_at_period_end = coalesce(p_cancel_at_period_end, false)`).
- After a portal reactivation Stripe clears `cancel_at` **[test evidence]**, so the flag returns to `false`.

**Classification: PASS.** A portal cancellation that sets `cancel_at` rather than the flag is handled.

**Edge cases and gaps (specification or test, not defects found):**
- **Test gap.** No test sends a subscription with a non-null `cancel_at` (`tests/support/fake-stripe.ts` 148–149 defaults it to `null`). The only cancellation test sets `cancel_at_period_end: true` (`tests/integration/db/billing.test.ts` 2881–2888). Stage 7.4b should add a `cancel_at` case.
- **Custom date.** A `cancel_at` earlier than the period end (possible from the Stripe Dashboard, not from the portal) is stored only as the flag; the date itself is not stored. Entitlement still ends on Stripe's `customer.subscription.deleted`, so no credit is granted wrongly. But the P7/P8 request checks and any display of the end date must read the date from Stripe.
- **E-mail de-duplication.** The `cancellation_scheduled` key is `subscription:endsAt` (`lib/payments/emails.ts` 37–51, idempotent per template and object). A cancel → reactivate → cancel sequence with the same end date sends no second notice, and no template announces a reactivation. This is a D73 matter, not a billing-integrity issue.

### F-P14-3 — Future in-app cancellation

**Source verification:**
- `lib/` and `app/` contain no `subscriptions.update`, `subscriptions.cancel` or schedule call. Cancellation is portal-only.
- The only direct cancellation call is in the opt-in test-mode harness (`tests/stripe-test-mode/run.test.ts` 325).
- **No current defect.**

**Facts and requirements:**
- Stripe refuses cancellation fields on a schedule-managed subscription **[test evidence]** (B2: "updating any cancelation behavior directly is not allowed. Please update the schedule instead").
- Any future in-app cancellation must therefore either:
  - release the schedule first, withdrawing the request under F-P14-1; or
  - update the schedule (final phase with `end_behavior: cancel`).

  It must do so under the same request-status rules, so that a cancellation never leaves an open request with no schedule.
- The reverse order is **NOT VERIFIED**: creating a schedule from a subscription that already has `cancel_at` set was not tested. The request action (P7: refused while a cancellation is scheduled) must therefore check **Stripe's live** `cancel_at` and `cancel_at_period_end` before creating a schedule, not only the stored flag. The stored flag can lag an unprocessed event.
- **In-app cancellation is not part of the approved policy** (P2 keeps the portal for cancellation). Adding it would be a new feature needing an owner decision; this audit does not propose it.

### F-P14-4 — Stripe event ordering at renewal (critical)

**Source facts the analysis rests on:**
1. **Fetch-on-event.** `observeSubscription` always retrieves the subscription from Stripe (`webhook.ts` 356) and ignores the event payload.
2. **Observe before classify.** `applyInvoicePaid` observes the subscription **before** classifying the invoice (`webhook.ts` 525). The classification uses the terms returned by that observation (`classifyInvoice`, 485–505).
3. **Serialised under locks.** `observe_subscription`, `record_invoice_paid` and `record_invoice_non_standard` each take `app.lock_balance(p_org)` and a row lock on the subscription (migration 3700). Concurrent events for one organisation are therefore serialised.
4. **New-period credits need a regular invoice.** They exist only after `record_invoice_paid` extends `paid_through`; `allocate_current_allowance` (migration 3300) refuses a period with `period_start >= paid_through`. The grant uses `s.credits_per_period` **at grant time**. Periods are monthly steps from the anchor whatever the interval (`app.period_index_at`, migration 0600 line 64).
5. **Non-standard is final.**
   - `record_invoice_non_standard` returns `duplicate` for an invoice already recorded as non-standard.
   - An invoice recorded as regular is "never reclassified".
   - `resolve_subscription_change` grants nothing (migration 3700: `record_invoice_non_standard` ends at line 391, `resolve_subscription_change` lines 401–439).

   **An invoice classified non-standard in error therefore loses that period's credits permanently. They are not merely held.**
6. **The 7.4a hold.** `record_invoice_paid` refuses with `CHANGE_PENDING` while a change is unresolved (lines 491–496).

**Analysis of the required cases (proposed design: an acceptance branch inside `observe_subscription`, assessment §9):**

| Case | Outcome with the acceptance branch inside `observe_subscription` |
|---|---|
| Subscription update first, then invoice (seen in P14 **[test evidence]**) | The update's observation accepts the change (new product, credits, interval). The invoice's observation then finds no difference; `classifyInvoice` checks the £14 line against the **new** stored price and amount: regular. Credits are granted once at the new quantity. |
| Invoice first, then update | Safe: `applyInvoicePaid` observes first, and Stripe has already switched the subscription before it issues the renewal invoice (the update precedes the invoice in both A runs **[test evidence]**). The acceptance happens inside the invoice's own observation, before classification. The later update event is a no-op. |
| Monthly → monthly | As above. Indices are unaffected (the anchor is unchanged **[test evidence]**). |
| Legacy annual → monthly | The branch must also accept `interval` (year → month), and `credits_per_period` for that request only. `paid_through` from the annual invoice ends exactly at the anniversary, so period index 12 is not granted under the old terms. |
| Duplicate or delayed events | A second observation finds no difference (synced). `begin_stripe_event` drops repeated event ids. An invoice repeat returns `duplicate`. The request is applied once if `applied` is a unique terminal status. |
| Unauthorised Stripe-side change | Not accepted unless all acceptance conditions hold; otherwise the 7.4a path records a change and holds credits (unchanged). |
| Failed renewal at the boundary (P6) | The plan transition is accepted at observation, but no credits are granted until a paid regular invoice extends `paid_through`. This matches P6 ("no credits before successful payment, no automatic reversion"). |

**Conditions the specification must state (not optional):**
- **A1 — where acceptance happens.** It must sit **inside** `observe_subscription`, in the same transaction and under the same locks, so it always runs before the classification of any invoice. A separate job or webhook-only acceptance would let an invoice be classified non-standard first. Point 5 makes that loss permanent.
- **A2 — tighter matching than the assessment proposes.** Accept only when **all** of these hold:
  - an open request exists for this subscription;
  - the reported price is its target;
  - the subscription's `schedule` equals the request's schedule id (P14 shows the schedule is still attached at the transition **[test evidence]**);
  - Stripe's current period start equals the stored period boundary the request was made for (equality, or at least no earlier than it, as the assessment says);
  - the anchor is unchanged.
  
  Requiring the schedule id stops a manual Stripe Dashboard change to the same price at the right moment from being accepted as the customer's request.
- **A3 — terms by period.** Later, a delayed or reconciled **old-period** invoice (old price) may be classified after the acceptance. It would then be compared with the **new** stored price, giving `price_not_stored_product` and a permanent loss of that old period's credits. This is reachable through `reconcileRecentPayments` (72-hour window) after a missed webhook. The specification must classify an invoice against the terms in force **for its line period** (an effective-from history of accepted terms), or otherwise prove this ordering cannot occur.
- **A4 — recovery path.** Because of point 5, the specification should define a staff remedy for a renewal invoice recorded non-standard in error. Today the only path is an audited administrative credit adjustment. Whether that is acceptable is a specification-level decision (§8).
- **A5 — no indefinite hold.** An accepted change creates no `subscription_changes` row, so `CHANGE_PENDING` is not raised and new-period credits are not held. An unmatched change keeps today's 7.4a hold until staff resolve it. That is intended and unchanged.

**Classification: SPECIFICATION REQUIRED.** The source structure (fetch-on-event, observe before classify, serialised locks) makes a safe design possible. It is not a blocker, provided A1–A3 are in the specification.

### F-P14-5 — Subscription schedule events

**Source facts:**
- No `subscription_schedule.*` handling (§F-P14-1).
- `begin_stripe_event` records every event id before dispatch, so ignored events are still de-duplicated.
- Attaching a schedule changes only the subscription's `schedule` field. `observe_subscription` compares only product, price, interval, credits and anchor (migration 3700 lines 235–257), so it raises **no** 7.4a review. This is source-inferred; it was not executed against the database.

**Events seen in P14 [test evidence]:**
- `subscription_schedule.created`, `.updated`, `.expiring`, `.released`;
- `customer.subscription.updated` when a schedule is attached or detached.

**Requirements:**
- Handle `.released` and `.canceled` (request withdrawal or completion, F-P14-1).
- Handle `.updated` (verify the phases still match the request; a mismatch must withdraw or flag the request, never accept).
- `.completed`, `.expiring` and `.created` can be recorded only.
- Every handler should fetch the subscription and observe it **first**, then reconcile the request. Idempotency comes from the event-id ledger plus unique terminal request status.
- Schedule events must never write credits.
- Do not rely on subscription events alone: a schedule update that changes phases without changing the current price produces no difference visible to `observe_subscription`.
- The daily R-opt check (`checkSubscriptions`, `webhook.ts` 795–809) observes subscriptions only. The specification should decide whether R-opt also compares the open request with the subscription's live schedule (released or missing).

### F-P14-6 — Schedule remains attached after the transition

**Facts:**
- With `end_behavior: release`, the schedule stays attached through phase 2. It is released at the **next** renewal **[test evidence]**.
- During that time Stripe refuses cancellation fields on the subscription (F-P14-3) **[test evidence]**, while the portal can still cancel by releasing it **[test evidence]**, B1.

**Requirements:**
- The specification must choose one of two options:
  - **(a)** release the schedule as soon as the acceptance is observed. This needs one Stripe call per accepted change, idempotent per request id; or
  - **(b)** keep it and treat a new request in that window as "update the existing schedule's phases".
- With (b), a portal cancellation or a later `.released` (completion) must not touch the already-applied request (handled by the disambiguation in F-P14-1).
- **NOT VERIFIED:** whether `subscription_schedules.create({from_subscription})` is refused while a released-pending schedule is still attached. A new request during phase 2 must not assume it can create a second schedule.
- Reconciliation and duplicate handling follow F-P14-5.

## 5. Source files and functions inspected

| File | Functions / lines |
|---|---|
| `lib/payments/webhook.ts` | `handleStripeWebhook` (67–110), `dispatch` (126–157), `observeSubscription` (350–418), `classifyInvoice` (485–505), `billedProductKey`, `applyInvoicePaid` (518–602), `applyInvoiceFailed`, `checkSubscriptions` (795–809) |
| `lib/payments/stripe.ts` | API surface (no schedule methods) |
| `lib/payments/emails.ts` | `queueBillingEmail` (idempotency key per template and object) |
| `supabase/migrations/20261217003700_subscription_change_safety.sql` | `subscription_changes`, `subscription_change_resolutions` (append-only, RLS admin read), `app.subscription_change_pending`, `observe_subscription`, `record_invoice_non_standard`, `resolve_subscription_change`, `record_invoice_paid` (CHANGE_PENDING) |
| `supabase/migrations/20261216003300_credit_rollover_signup.sql` | latest `app.allocate_current_allowance` (`paid_through` gate, grant at `credits_per_period`) |
| `supabase/migrations/20261215000600_credit_functions.sql` | `app.period_index_at` (monthly from anchor) |
| `supabase/migrations/20261217003500_catalogue_tiers.sql`, `…3600_price_link_guard.sql`, `…0400_billing_operations.sql` | triggers: `credit_products_terms_guard` and the price-link guard apply to `credit_products`; `subscriptions` has only `subscriptions_updated_at` |
| Tests | `tests/integration/db/subscription-changes.test.ts` (C1–C7, replays, concurrency, CHANGE_PENDING, never-reclassified, FORBIDDEN, R-opt); `tests/integration/db/billing.test.ts` (cancellation at period end); `tests/support/fake-stripe.ts` (`cancel_at` default null); `tests/stripe-test-mode/run.test.ts` |
| Documents | P14 report, commercial assessment (§9, §15), Stage 7.4a implementation report (protections C1–C7), decision register |

## 6. Event-ordering and idempotency analysis (summary)

**Defences in the current source:**
- **Ordering:** fetch-on-event, and observation before classification.
- **Duplicate events:** the `begin_stripe_event` id ledger.
- **Duplicate differences:** the fingerprint in `subscription_changes`.
- **Repeated invoices:** the `payments.stripe_invoice_id` uniqueness and `duplicate` returns.
- **Concurrency:** the organisation balance lock plus subscription row lock.

**Remaining ordering risks for 7.4b:**
- The old-period invoice classified after acceptance (A3).
- A `.released` caused by completion read as a cancellation (F-P14-1 point 2).
- Acceptance placed outside `observe_subscription` (A1).

All three are resolvable in the specification. None is present in today's code, because 7.4b does not exist.

## 7. Security and billing-integrity assessment

| Area | Finding |
|---|---|
| P1–P13 | Preserved: renewal-only change, no proration (P14 shows none is created), portal switching off (portal configuration `subscription_update.enabled = false`, read in P14), D60 for downgrades, P6 on failure. |
| Billing anchor / D76-A | Preserved **[test evidence]**. An accepted change never presents an anchor difference. The anchor check in `observe_subscription` stays. |
| D59 / D60 | Unaffected. Lots are per allowance; acceptance changes only future grants (`credits_per_period` at grant time). Existing lots keep their quantity and expiry. |
| Credit lots and ledger, LOT_DRIFT (7.1) | Unaffected if acceptance writes only `subscriptions` columns and request rows. No trigger on `subscriptions` guards those columns (only `subscriptions_updated_at`); lot triggers sit on allowances and the ledger. |
| Price-link guard (7.3c) | Unaffected: acceptance does not change `credit_products`. |
| 7.4a protections | Preserved only if the acceptance conditions are strict (A2). Otherwise the 7.4a path still applies. Static body-identity tests are proposed in the assessment §9 and must be kept. |
| D6 / D8 | Refund and dispute paths are untouched apart from the approved P12 withdrawal branch (no credit write). The F-P14-1 withdrawal is likewise credit-free. |
| Organisation isolation | `observe_subscription` raises FORBIDDEN across organisations; change tables are append-only with admin-only RLS. The new request table needs the same RLS and owner/admin request rights (D27), plus server-side checks. |
| Idempotency and concurrency | Adequate patterns exist. The request table needs unique terminal statuses and a per-request idempotency key for Stripe calls (assessment §9 already proposes this). |
| Secrets | No key value appears in the P14 report or captures. Portal URLs with session secrets were redacted in logs (the first unredacted log line was in a scratch file only, never committed, and that portal session has expired). |

No security or billing-integrity defect was found in the existing code.

## 8. Outstanding specification requirements

All of these are for a future, separately authorised Stage 7.4b specification.

1. Acceptance inside `observe_subscription`, before any invoice classification (A1).
2. Acceptance conditions including the schedule id and the period boundary (A2).
3. Invoice classification by the terms in force for the line period (A3).
4. A decision on a staff remedy for a renewal invoice recorded non-standard in error (A4). This is specification-level; it may need owner input if it involves granting credits.
5. Schedule-event handlers that observe first, then reconcile the request. Tell completion from cancellation; never write credits (F-P14-1, F-P14-5).
6. The schedule lifetime choice: release on acceptance, or update in place (F-P14-6).
7. Request-time checks against Stripe's **live** cancellation state and existing schedule (F-P14-3).
8. R-opt coverage of schedule drift (F-P14-5).
9. Tests: non-null `cancel_at`; cancel → reactivate → cancel; release by completion versus by cancellation; both event orders; old-period invoice after acceptance; a schedule-only update raises no review.
10. Customer notices for a dropped change and for reactivation: depends on **D73** (notification policy) and **D30** (wording). These are existing open owner items, not new decisions.

**Not verified by P14, to be verified in a later authorised test-mode run:**
- creating a schedule on a subscription with `cancel_at` set;
- creating a second schedule while one is still attached in phase 2;
- portal cancellation **after** the transition (during phase 2);
- the webhook and database path for all of the above.

No new owner commercial decision is invented here. P1–P13 stand.

## 9. Blockers

**None.** No finding makes the proposed design unsafe, provided the conditions in §8 items 1–3 are adopted.

## 10. Verdict

**P14 ACCEPTED WITH SPECIFICATION CONDITIONS.**

- The two behaviours P14 was authorised to establish are supported by the run's evidence, and the report transcribes that evidence accurately: the anchor is preserved, with no proration, monthly and annual → monthly; and portal cancellation with a schedule attached is safe.
- Claims about existing application behaviour were verified in the source. F-P14-2 passes.
- F-P14-1 and F-P14-3 to F-P14-6 are specification requirements, with F-P14-4 conditions A1–A3 mandatory.
- This audit was self-performed in the same session as P14 (§1). It is not an organisationally independent review.

**Unchanged:**
- The Stage 7.4b specification and implementation are **not authorised**.
- The switches `credit_rollover` and `signup_credits` stay off. AI is disabled and final PDF generation is disabled.
- Stripe stays in test mode only, with no live payment and no production deployment.
- ADR 0006 stays Proposed.
