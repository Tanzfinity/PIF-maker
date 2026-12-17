# Milestone 7, Stage 7.4b — technical specification: subscription plan changes at renewal

**Status: SPECIFICATION — CORRECTED AFTER THE READINESS ASSESSMENT; AWAITING INDEPENDENT REVIEW AND OWNER APPROVAL AS THE IMPLEMENTATION BASELINE.**

| Aspect | State |
|---|---|
| Owner decisions already approved (unchanged by this revision) | P1–P13; OD-1, OD-2a, OD-2b (option B), OD-3 to OD-8; D78 scope (content open). Recorded in the register and §19 |
| Specification corrections | **Completed** 2026-12-17, documentation only, after the read-only implementation readiness assessment (baseline `0532ea8`): H-1, M-1, M-2, M-3, L-3 and L-4. M-4 is recorded as authorisation gates (§8.8). See §20 |
| Corrected specification as implementation baseline | **Awaiting independent review and owner approval.** Not approved |
| Stage 7.4b implementation, including migration 3800 | **Not authorised** |
| Stripe operations (webhook endpoint events, schedule calls, manual test-mode calls) | **Not authorised** (§8.8) |
| V1 (V1-a to V1-e) | **Not authorised**; needs its own explicit authorisation (OD-8: mandatory before acceptance) |
| OD-2b allowance restoration (migration 3900, R-D4b) | **Not approved / not authorised** |
| Production readiness | **Not achieved** (N10, V1, D30, D31, D78 content, T1–T10/A1–A8, live prices, Business benchmarking, O-1, O-2) |

No code, migration, database, Stripe object or configuration, switch or infrastructure was changed to produce or correct this document.

| Item | Value |
|---|---|
| Authorisation | Owner instruction "Stage 7.4b Technical Specification", 2026-12-17 (specification and documentation only); corrections: owner instruction "Stage 7.4b Specification Corrections (Documentation Only)", 2026-12-17 |
| Branch / base | `claude/trusting-newton-z6kose` at `917ec55` (original); corrections based on `0532ea8` |
| Inputs | Owner decisions P1–P13 (`da15cad`; assessment §15); P14 report (`362d5c7`); P14 audit (`917ec55`, verdict *accepted with specification conditions*); Stage 7.4a (migration 3700, `60ccdfd`) |
| Stripe | API `2026-11-18.endive`, SDK 23.3.0, test mode only |

**Evidence markers used throughout:**

| Marker | Meaning |
|---|---|
| **[SRC]** | Existing behaviour verified in the source at `917ec55` (file and function named) |
| **[P14]** | Stripe behaviour observed in the P14 test-mode run |
| **[NEW]** | Behaviour proposed by this specification |
| **[OD-n]** | Needs owner approval (listed in §19) |
| **[EXT]** | External legal or accounting dependency |
| **[UNV]** | Stripe behaviour not verified; must be verified before acceptance (V1, §8.7) |

---

## 1. Executive summary

A customer's organisation owner or administrator requests a plan change in PIF Studio. The request is recorded first. A Stripe **subscription schedule** then switches the price at the current period end. The schedule configuration is exactly the one P14 verified; it keeps the billing anchor and creates no proration.

When Stripe reports the new price, `observe_subscription` **accepts** it only if it matches the open request on every field. These are the subscription, schedule id, target price, period boundary, anchor, and the exact set of term differences. The function then writes the new terms and appends a row to a new **terms history**. This happens inside the same transaction and locks that already serialise every billing event, and always before any invoice is classified (A1). Anything that does not match follows the unchanged Stage 7.4a path: recorded, reviewed and held (A2).

Invoices are classified against the terms **in force for their own period**, read from the terms history (A3). A renewal invoice that arrives while an accepted transition is still being observed is **deferred** (retried), not classified. No invoice becomes permanently non-standard because of event order.

Schedule events are handled with fetch-on-event. Each handler first observes the subscription, so acceptance happens first, and then reconciles the request. A schedule *release* therefore never withdraws a request that has taken effect (F-P14-1). After acceptance, the schedule is **released** by an idempotent job. Option A is recommended (§4.6), subject to one test-mode verification, V1.

No new credit source is introduced. The new period's normal allowance is granted once, by the existing `record_invoice_paid` → `paid_through` → `allocate_current_allowance` path, and only after a paid regular invoice. The credit-lot architecture, D59, D60, LOT_DRIFT, D6, D8, the price-link guard and the 7.4a protections are unchanged.

**Size:** one migration (number 3800) with a guarded rollback, plus additions to the Stripe API layer, the webhook, one server-action module, the credits page, and notification events.

---

## 2. Scope and approved commercial decisions

**In scope:**
- plan-change requests, replacement, withdrawal and cutoff;
- the Stripe schedule lifecycle;
- acceptance at renewal;
- historical invoice classification;
- schedule events, plus cancellation and refund/dispute interactions with requests;
- the request UI and notification events;
- tests, sequencing and rollback.

**Out of scope:**
- in-app cancellation (specified for the future only, §4.3);
- proration or top-ups (rejected by P3);
- annual tiers (D64-B);
- live payments, deployment, and any Stripe configuration change.

**Fixed owner decisions (implemented as written, not reopened):**

| # | Decision | Where implemented |
|---|---|---|
| P1 | Changes take effect at the next renewal | §8.2 schedule phase boundary = stored period end |
| P2 | In-app requests by owners and administrators; portal plan switching stays off | §11, §8.1; portal configuration untouched |
| P3 | No proration, mid-period invoice or top-up | §8.2 (`proration_behavior: none`); §9 (prorated invoice stays non-standard) |
| P4 | Immediate needs use credit packs | §12 (link to existing packs) |
| P5 / D60 | Downgrade at renewal; granted credits keep quantity and expiry | §10 |
| P6 | Existing failed-renewal behaviour | §5.4 |
| P7 | One open request; latest supersedes; withdrawal before cutoff; refused when cancellation is scheduled, a 7.4a change is pending, or the subscription is not active | §6, §7 |
| P8 | Cutoff one hour before the current period end | §6.3 |
| P9 | Legacy £2 at monthly renewal, £18 at annual renewal, voluntary | §5.6 |
| P10 | Legacy irreversibility confirmation (wording: D30) [EXT] | §6.3, §12 |
| P11 | D6 and D8 unchanged | §10 |
| P12 | Full refund or lost dispute of the current period withdraws the request; the customer notice follows once the general billing notification policy is approved. The approved P12 text calls this "the notification policy (D73)"; the identifier is corrected to **D78** (§13, §17). P12 itself is unchanged [EXT] | §7.4, §13 |
| P13 | A1–A8 to the accountant; specification may proceed without A4–A6 [EXT] | §17 |

---

## 3. Existing architecture assessment [SRC]

| Fact | Source | Consequence for 7.4b |
|---|---|---|
| Every subscription event and every invoice re-reads the subscription from Stripe (fetch-on-event) | `lib/payments/webhook.ts` `observeSubscription` (`retrieveSubscription`, line 356) | Event order collapses to Stripe's current object state |
| An invoice is classified **after** the subscription is observed | `applyInvoicePaid`, line 525 | Acceptance inside the observation precedes classification (A1) |
| Billing writes are serialised per organisation: `app.lock_balance(org)`, then the subscription row `FOR UPDATE` | migration 3700 `observe_subscription`, `record_invoice_paid`, `record_invoice_non_standard` | New functions use the same lock order |
| Protected terms (product, price, interval, credits, anchor) are never overwritten; a difference is recorded once (fingerprint) and holds credits | `observe_subscription` lines 232–305; `app.subscription_change_pending` | The acceptance branch is the **only** new way to change terms |
| `record_invoice_paid` refuses while a change is pending (`CHANGE_PENDING`) and is the only path that extends `paid_through` | migration 3700 lines 473–512 | New-period credits still need a paid regular invoice |
| A non-standard invoice is final: repeats return `duplicate`; a regular one is "never reclassified" | `record_invoice_non_standard` lines 352–368 | Misclassification must be prevented (deferral), not repaired by rewriting (§9.5) |
| Allowance periods are monthly steps from the anchor whatever the interval; one allowance per `(subscription, period_index)`; grant = `credits_per_period` at grant time, only if `period_start < paid_through` | `app.period_index_at` (0600 line 64); `app.allocate_current_allowance` (3300) | The new tier's credits apply from the first period paid under the new terms; no duplicate or lost allowance |
| Only the current period index is ever granted | `allocate_current_allowance` | A late old-period invoice grants nothing retroactively (existing behaviour) |
| The full refund of a regular invoice voids allowances in the payment's period and truncates `paid_through`; a non-standard refund voids nothing | `record_charge_refund` (1700) → `void_allowance_for_refund` (3700 lines 514–563) | P12 hook sits next to these branches, credit-free |
| A dispute moves to `lost` through `record_dispute` → `app.dispute_release(…, true)` | 1800, 3700 | P12 hook for a lost dispute |
| Cancellation: `cancel_at_period_end OR cancel_at` is stored as the flag; the e-mail uses `cancel_at` as the end date | `webhook.ts` lines 393, 403–404 | F-P14-2 passes; edge cases in §4.2 |
| `subscription_schedule.*` events reach the default "ignored event type" branch; the Stripe API layer has no schedule methods | `dispatch` lines 126–157; `lib/payments/stripe.ts` `StripeApi` | New handlers and API methods (§8) |
| Billing actions resolve the organisation through membership (`aiActor(form organisation_id, 'admin')`) and prices on the server | `app/(dashboard)/dashboard/_actions/billing.ts` | The request action follows the same pattern |
| `subscriptions` has no trigger guarding terms columns (only `subscriptions_updated_at`); the catalogue terms guard and price-link guard apply to `credit_products` | 0400, 3500, 3600 | Acceptance can write the terms; catalogue rows are never touched |
| Reconciliation re-applies unrecorded paid invoices of the last 72 h; R-opt observes stored live subscriptions daily | `reconcileRecentPayments`, `checkSubscriptions` | Missed events are healed through the same observation and acceptance |

---

## 4. F-P14-1 to F-P14-6 resolution

### 4.1 F-P14-1 — portal cancellation releases the schedule and drops the change

**Problem [P14]:**
- A portal cancellation *releases* the schedule and sets `cancel_at`.
- The portal does not tell the customer that the change is dropped.
- A reactivation restores the **current** plan.
- `subscription_schedule.released` is also emitted when a schedule **completes normally** under `end_behavior: release`.

**Proposed behaviour [NEW]:**

1. **Detection.** Two independent signals, either sufficient:
   - (a) `subscription_schedule.released` or `.canceled` (§8.4);
   - (b) any observation of the subscription where an open request exists, `subscription.schedule` is null or differs from the request's schedule, and Stripe's current period start is still **before** the request's `effective_at` (§5.2, step R).

   R-opt (daily) runs (b) for every stored live subscription with an open request.
2. **Identification.**
   - By the schedule's **current owner**: the one request with that `stripe_schedule_id` whose ownership is open (`schedule_owned_from` set, `schedule_owned_until` null; §6.1). Schedule ids are written only by our server. Superseded and other historical requests that carry the same id are never acted on (§8.4).
   - For a released schedule, its `released_subscription` is checked against the request's stored `stripe_subscription_id`.
   - Metadata on the schedule is correlation only, never authority.
3. **Verification.** The handler retrieves the schedule and the subscription from Stripe, then calls `observeSubscription` **first**, which runs acceptance (§5).
4. **Completion versus cancellation.** After the observation:
   - if the request is `applied`, the release is the normal completion → no request change, audit `billing.plan_change_schedule_completed`;
   - if the request is still `open` and Stripe's current period start is before `effective_at` → withdraw with reason `schedule_released`;
   - if the request is still `open` but Stripe's current period start is at or after `effective_at` (the transition happened but did not match) → **not** withdrawn: the request becomes `stalled` (§7.1) and the 7.4a review handles the term difference.
5. **Withdrawal.** `public.withdraw_plan_change(p_request, p_reason, p_actor null, p_stripe_event)` under `lock_balance → subscription row → request row`. Terminal states are no-ops returning `already_closed`.
6. **Duplicates and order:**
   - the event-id ledger (`begin_stripe_event`);
   - idempotent transitions;
   - both signals converge on the same single transition.

   A release processed **before** the subscription update and a subscription update processed before the release give the same result, because each re-reads Stripe.
7. **Audit.** `billing.plan_change_withdrawn` with `{request_id, reason, stripe_schedule_id, stripe_event_id, source}`. No ledger or credit write.
8. **Customer.**
   - Immediately: the in-app request shows "withdrawn — cancellation scheduled" (§12).
   - E-mail event `plan_change_withdrawn` (§13), sent to customers only after D78 is approved [EXT, OD-3].
   - Wording: D30 [EXT].
9. **Reactivation [P14].** It does not restore the change. A new request is allowed once `cancel_at` is cleared (P7).

**Why it is safe:**
- A withdrawal changes no credit, ledger, payment or term.
- The only consequential error, withdrawing a change that did happen, is excluded by observing first and by checking the period in step 4.

### 4.2 F-P14-2 — `cancel_at`: verified; edge cases specified

**Verified [SRC]:** `p_cancel_at_period_end = cancel_at_period_end || cancel_at !== null`, written on every observation path including while a 7.4a change is held. Reactivation clears it [P14]. **No replacement of this code.**

| Case | Behaviour |
|---|---|
| Cancellation with an open request (portal) | §4.1. The request is withdrawn, reason `schedule_released` or `schedule_detached`. |
| Cancellation after schedule attachment, before the boundary | Same as above (the portal releases the schedule [P14]). |
| Cancellation after the transition (Option A: schedule already released) | Plain existing cancellation. The request is `applied`, nothing to withdraw. |
| Cancellation after the transition, release job not yet done (schedule still attached in phase 2) | The portal releases the schedule [P14 for phase 1; **[UNV] for phase 2**]; the request is `applied` → no-op. |
| Reactivation | `cancel_at` cleared; no request is restored; a new request is allowed. |
| Repeated cancel / reactivate / cancel | No request exists after the first withdrawal; flags follow Stripe. **E-mail:** the `cancellation_scheduled` key `subscription:endsAt` suppresses the second notice for the same end date. Proposed key `subscription:canceled_at` (Stripe sets `canceled_at` per cancellation request [P14: `canceled_at` set on cancellation]). Customer-notice change → **[OD-7]**, D78 [EXT]. Whether Stripe sets a new `canceled_at` for every new cancellation request is **[UNV]** and is checked in V1-d. |
| Duplicate webhook events | Event-id ledger; observation is idempotent. |
| `cancel_at` earlier than the period end (Dashboard only) | Stored as the flag (date not stored); entitlement ends on `customer.subscription.deleted`. The request action reads `cancel_at` **live from Stripe** (§6.3), so the stored flag's missing date has no effect on 7.4b. |

**Test gap (must close):** no existing test sends a non-null `cancel_at` (`tests/support/fake-stripe.ts` 148–149). Tests T-12, T-14 and T-21 add it (§14).

### 4.3 F-P14-3 — future in-app cancellation (specified, not implemented)

**Fact [P14]:** Stripe refuses cancellation fields on a schedule-managed subscription ("Please update the schedule instead").

**Approved policy:** P2 keeps cancellation in the portal. An in-app cancellation would be a new feature needing its own owner decision. This section only fixes the contract it must follow.

**Required sequence (future):**
1. Server action (owner/admin, D27) reads the subscription live from Stripe.
2. If an open or pending request exists, run the **customer withdrawal** sequence (§6.4): release the schedule with idempotency key `plan-change:release:<request_id>`, then mark the request `withdrawn`, reason `cancellation`. If the release fails, **stop**: nothing is cancelled and the request stays open.
3. Only when `subscription.schedule` is null, call `subscriptions.update(cancel_at_period_end: true)` with idempotency key `cancel:<subscription>:<action_nonce>`.
4. If step 3 fails after step 2 succeeded, the state is still consistent: the request is withdrawn and there is no cancellation. The customer may retry.

**Not permitted:** ending the schedule with `end_behavior: cancel` while a request is open. That would apply the plan change and then cancel, which contradicts P7 (no request while a cancellation is scheduled).

**Not verified:** schedule creation on a subscription with `cancel_at` set [UNV, V1-b]. The request action never attempts it (§6.3 refuses first).

### 4.4 F-P14-4 — event ordering at renewal → A1–A3 (§5, §9)

Resolved by:
- the acceptance branch inside `observe_subscription` (A1);
- strict matching (A2);
- terms history and classification by period (A3);
- **deferral** of invoices while an accepted transition is in flight (§5.4).

### 4.5 F-P14-5 — schedule events → §8.4

### 4.6 F-P14-6 — schedule lifecycle: Option A recommended

**Background [P14]:**
- With `end_behavior: release`, the schedule stays attached through phase 2.
- It is released at the **following** renewal.
- During that time Stripe refuses direct cancellation fields, but the portal still cancels.

| Criterion | Option A — release after acceptance | Option B — keep and update phases |
|---|---|---|
| Stripe API behaviour | One `subscription_schedules.release` call after acceptance. Documented to detach the schedule and leave the subscription's current price and cycle [UNV in phase 2 → V1-a] | `subscription_schedules.update` on a schedule already in phase 2: rewrite the current phase and append new ones. Not exercised by P14 [UNV] |
| Anchor | Release changes no billing configuration (documented; V1-a confirms) | Updating a current phase carries a risk of resetting or prorating if any current-phase field differs [UNV] |
| Future plan changes | Always the same verified path: create from the subscription, then update two phases | Two code paths: create (no schedule) and update (schedule in phase 2) |
| Cancellation | Plain portal cancellation (no schedule); no 7.4b interaction | Portal releases the schedule; the request is `applied` → no-op, but more states to reason about |
| Reactivation | No schedule involved | As cancellation |
| Release events | Exactly one release per request (ours), handled as completion | Release at an arbitrary later time |
| Concurrency and idempotency | One job per request (`schedule_release:<request_id>`); retries are safe (a released schedule → done) | Updates must be serialised with new requests on the same schedule |
| Failure recovery | If the release fails, new requests stay refused (`PROCESSING`, fail-closed) until the release is confirmed. The release job retries; a dead job raises a staff alert, and reconciliation (§8.5 sweep, R-opt) confirms a later release. Stripe is expected to release the schedule itself at the following renewal [P14] | A failed update leaves a phase plan that must be reconciled against two requests |
| Operational complexity | Low: the schedule invariant below | Higher |

**Schedule invariant (Option A).** Acceptance marks the request `applied` and **enqueues** the release job (§5.2). The release happens later, outside the transaction (§6.4, §8.5), so a schedule can stay attached for a while after acceptance. The invariant is therefore:

1. **Ownership.** Every schedule attached to a stored subscription belongs to exactly one recognised plan-change request.
   - **Authoritative ownership** is the request's persisted `stripe_schedule_id` **together with** an open ownership interval (`schedule_owned_from` set, `schedule_owned_until` null; §6.1). A partial unique index allows at most one current owner per schedule and per subscription.
     - The **creating request** persists the id immediately after Stripe's create call returns, while it is still `pending`, and its ownership starts at that moment (§6.4).
     - A **replacement** request carries the same id from its insertion (it inherits the schedule; no new schedule is created). It becomes the owner only when `confirm_plan_change` transfers ownership in one transaction: the replaced request's interval is closed and it becomes `superseded`, and the replacement's interval opens.
     - The id and both interval timestamps are immutable once set (§6.1). A request whose ownership has ended can never own the schedule again.
   - **Three distinct relationships.**
     - The *creator* of a schedule is the one request that carries its id with no `supersedes_request_id`.
     - The *current owner* is the request with the open interval. It alone controls the phase configuration, and it alone may be accepted, withdrawn or released.
     - The *history* is every request that carries the id, linked through `supersedes_request_id`, with their closed intervals.
   - **Creation window.** There is one narrow window: Stripe has created and attached the schedule, but its id is not yet persisted (for example, a crash right after the create call). During that window, and only for a `pending` request, the schedule is linked to its request **provisionally** by `metadata.pif_request_id`. Only the resolver may turn that link into ownership, and only after the checks in §6.4. Metadata alone never establishes ownership.
   - **Foreign schedules.** Any other schedule is foreign and is reviewed (§8.4). This includes a schedule whose metadata names a request but fails those checks.
2. **Allowed request states while attached.** The current owner is in one of these states:
   - `pending` (the creating request, after its id is persisted, §6.4);
   - `open`;
   - `applied` with the release still pending (`stripe_released_at` is null);
   - `withdrawn` with the release still pending, after an automatic P12 withdrawal whose release job has not yet run (§6.3);
   - `failed`, `stalled` or `closed`, until the release is confirmed.

   A `superseded` request is never the owner. A `pending` replacement is never the owner until it is confirmed; until then the request it replaces remains the owner.
3. **Release confirmed.** A release counts as **confirmed** only when `stripe_released_at` is set on the current owner. That also closes its ownership interval (`schedule_owned_until`), so a released schedule has no current owner. Every path that observes or performs a release sets it:
   - the release job (§8.5);
   - the customer-withdrawal phase 2 (§6.4);
   - the `released`, `canceled` and `aborted` events (§8.4).

   A current owner in any status other than `pending` or `open` means release unconfirmed. Superseded requests carry the schedule id only as history and never count.
4. **No new request while attached or unconfirmed.** `begin_plan_change` refuses a new request with `PROCESSING` (§7.1) in either of these cases:
   - the live Stripe subscription has a schedule attached whose current owner is not the subscription's `open` request (including a schedule with no current owner);
   - the subscription has a current owner whose status is not `open` (release unconfirmed, or a creating request still `pending`).

   Replacing an `open` request (§6.4) reuses that request's own schedule and is allowed: no new schedule is created.
5. **Failed release is fail-closed.** A failed or dead release job never unblocks requests, changes terms or grants credits. It raises a staff alert (§8.5, §13). It stays blocking until reconciliation confirms the release, by the hourly sweep, R-opt or a `released` event (including Stripe's own release at the following renewal [P14]), or until staff act.
6. **History is fixed after release.** Confirming a release only sets `stripe_released_at`. The request stays `applied` (or `withdrawn`). Its terms-history row, the subscription terms written at acceptance, payments, allowances and the ledger are never changed by a release or its confirmation.

**Recommendation: Option A [OD-1].** It keeps a single verified path and the invariant above. Its only failure mode is a delay that is fail-closed: it heals itself through reconciliation or needs staff attention.

**Remaining uncertainty and minimum verification (V1, needs a separate owner authorisation):**
- **V1-a:** `release` during phase 2 leaves price, interval, anchor and period unchanged and creates no invoice.
- **V1-b:** `subscription_schedules.create({from_subscription})` on a subscription with `cancel_at` set (expected refused or harmless; we never attempt it).
- **V1-c:** portal cancellation while the schedule is in phase 2.
- **V1-d:** the full webhook → database path for A1, A2, B1 and B2 through `handleStripeWebhook`, as in `docs/billing/stripe.md` §9.

If V1-a fails, fall back to Option B **only** after a new owner decision.

---

## 5. A1–A3 event-ordering safeguards

### 5.1 A1 — acceptance inside `observe_subscription`, before classification

**Problem.**
- The update carrying the new price can arrive before or after the renewal invoice [P14: before].
- Today an unmatched difference holds credits, and a non-standard invoice is final [SRC].

**Proposed behaviour [NEW]:**
- `observe_subscription` gains one parameter, `p_stripe_schedule_id text default null` (the subscription's `schedule`, or the request's schedule supplied through the released-schedule evidence path, §5.2 step E). The old 12-argument signature is dropped and exactly one signature remains (§6.3a, M-1).
- After it computes `v_diffs` and **before** it records any change, it calls a new private function:

```
app.try_accept_plan_change(s, cur, rep, v_diffs, p_price_id, p_stripe_schedule_id,
                           p_current_period_start, p_billing_cycle_anchor, p_status, p_source, p_event_id)
  returns text  -- 'accepted' | 'not_applicable' | 'mismatch' | 'in_transition'
```

- On `accepted`, the function has already updated `subscriptions.credit_product_id`, `interval` and `credits_per_period`, inserted the terms-history row, and marked the request `applied`. `observe_subscription` then runs the **post-acceptance re-read** below, sets `v_diffs := '[]'`, and continues through the unchanged 7.4a body (the synced path).
- On any other result the 7.4a body runs exactly as today.

**Post-acceptance re-read (H-1, required).** The 7.4a synced path calls `public.sync_subscription(…, cur.key, …)` (3700 lines 256–261), and `sync_subscription` writes `credit_product_id`, `interval` and `credits_per_period` from that product key (0600 line 228). Before acceptance, `s` and `cur` hold the **old** subscription row and product. If they were used unchanged, the sync would write the old plan back over the accepted one in the same transaction, and the returned `terms` (3700 lines 305–307) would describe the old plan. Therefore, immediately after `app.try_accept_plan_change` returns `accepted`, and before any later statement:

1. `select * into s from public.subscriptions where id = s.id;` (the row is already locked `FOR UPDATE` by this transaction; no new lock is taken and the lock order is unchanged);
2. `select * into cur from public.credit_products where id = s.credit_product_id;`
3. a defensive check: if `s.credit_product_id <> r.to_product_id`, `s.interval <> r.to_interval` or `s.credits_per_period <> r.to_credits`, raise an exception. The whole transaction rolls back, including the acceptance, the terms row and the request transition. The webhook answers 500 and Stripe retries. The error code is assigned at implementation and must not reuse `PL001` (LOT_DRIFT) or `PL002` (reserved by the OD-2b specification for `LINK_DRIFT`).

Consequences:
- The synced path's `sync_subscription(…, cur.key, …)` now passes the **accepted** product key. It writes the values already stored, so it cannot revert the plan. The old key is never used after acceptance.
- The returned `terms` (`app.subscription_terms(s, cur)`) describe the accepted plan.
- `sync_subscription`'s `ensure_allowance_locked` grants nothing new: `paid_through` is unchanged by acceptance, so `allocate_current_allowance` grants the new period only after a paid regular invoice (§10).
- Locking, idempotency (a repeat observation finds no open request and no difference, so it takes the plain synced path) and credit integrity are unchanged.

**Why it is safe:**
- It runs in the same transaction, under `lock_balance(org)` and the subscription row lock that `observe_subscription` already holds.
- `applyInvoicePaid` always observes before it classifies [SRC], so the acceptance is visible to the classification in the same call.
- Concurrent events for the organisation are serialised by the balance lock.

**Static guarantee (test S-1):**
- the 3800 body of `observe_subscription` equals the 3700 body except for:
  - the added parameter (§6.3a);
  - the single `app.try_accept_plan_change` call block, which **must** contain the post-acceptance re-read of `s` and `cur` and the defensive check above (S-1 fails if the call block is present without the re-read);
  - the `in_transition` return;
  - the `initial` terms insert in the first-sight branch (§6.2);
- the rest of the body is byte-compared after whitespace normalisation, as the 7.4a static tests do.

### 5.2 A2 — strict matching algorithm (fail-closed)

`app.try_accept_plan_change` evaluates the steps in order. A **price match alone never authorises a change.**

| Step | Condition | If it fails |
|---|---|---|
| 0 | `v_diffs` is not empty | `not_applicable` (nothing to accept) |
| 1 | Exactly one request `r` exists with `subscription_id = s.id` and `status = 'open'`, locked `FOR UPDATE` | `not_applicable` → 7.4a path |
| 2 | `r.organisation_id = s.organisation_id` (= `p_org`, already checked by `observe_subscription`) | `mismatch` |
| 3 | `r.stripe_subscription_id = s.stripe_subscription_id` | `mismatch` |
| 4 | `p_stripe_schedule_id = r.stripe_schedule_id` (both non-null) **and** `r` is the schedule's current owner (`schedule_owned_from` set, `schedule_owned_until` null) | `mismatch` |
| 5 | `rep.id = r.to_product_id` **and** `p_price_id = r.to_stripe_price_id` | `mismatch` |
| 6 | `s.credit_product_id = r.from_product_id`, `s.interval = r.from_interval` and `s.credits_per_period = r.from_credits` (stored terms still the request's starting point) | `mismatch` |
| 7 | The set of differing fields in `v_diffs` **equals** `r.expected_fields` (computed at request time from the two products: always `product`; `interval` if it differs; `credits_per_period` if it differs). `price` (unknown price) or `anchor` in `v_diffs` always fails | `mismatch` |
| 8 | `date_trunc('second', p_billing_cycle_anchor) = r.expected_anchor = s.billing_cycle_anchor` | `mismatch` |
| 9 | `app.subscription_change_pending(s.id)` is false (no unresolved 7.4a change) | `mismatch` |
| 10 | `p_status in ('active', 'past_due', 'trialing')` (not ended) | `mismatch` |
| 11 | `date_trunc('second', p_current_period_start) >= r.effective_at` | `in_transition` if steps 1–10 passed (target price reported, period not yet advanced); otherwise `mismatch` |

**Behaviour by result:**
- **`accepted`** (all steps pass):
  - update `subscriptions` (`credit_product_id = r.to_product_id`, `interval = r.to_interval`, `credits_per_period = r.to_credits`);
  - insert `subscription_terms (effective_from = r.effective_at, …, source = 'plan_change', request_id = r.id)`;
  - set `r.status = 'applied'`, `applied_at = app.now()`, `applied_source`, `applied_stripe_event_id`;
  - `app.audit(… 'billing.plan_change_applied' …)`;
  - enqueue job `billing_schedule_release` with key `schedule_release:<r.id>` (same transaction; Option A);
  - return to `observe_subscription`, which performs the post-acceptance re-read (§5.1, H-1) before any other statement.
- **`mismatch`:**
  - audit `billing.plan_change_mismatch` with the failed step number. The request is **not** changed; the boundary sweep makes it `stalled` (§7.1).
  - Return to the 7.4a path: the difference is recorded, reviewed and held, exactly as for an unauthorised Stripe Dashboard change.
- **`in_transition`:** no write. `observe_subscription` returns `status = 'in_transition'`, `held = true`, and records **no** 7.4a change. An invoice caller defers (§5.4); a subscription-event caller acknowledges the event (§8.3, L-4).

**Why an unrelated Dashboard change stays protected:**
- A Dashboard edit (price, interval, anchor or quantity) fails one of steps 4–8 unless it reproduces our schedule id, the exact target price, the exact expected difference set and the anchor, after the boundary.
- Only our server writes `stripe_schedule_id`: for a schedule it created, or, on a replacement, the schedule inherited from the replaced request (§6.1). Acceptance requires the request to be that schedule's current owner.
- A change made by editing **our** schedule in the Dashboard to another price fails step 5. Moving the boundary fails step 11 or the cutoff. Adding proration lines is still caught by `classifyInvoice` (`proration` first) [SRC].

**Step E — released-schedule evidence path:**
- **Case:** an observation finds the target price after the boundary, but `subscription.schedule` is already null. Option A's release ran, or the natural release happened after events were missed.
- **TypeScript layer:** `observeSubscription` (webhook layer), only when an open request exists for the subscription, retrieves `r.stripe_schedule_id` from Stripe. It passes that id as `p_stripe_schedule_id` only if **all** hold:
  - `schedule.status in ('released','completed')`;
  - `schedule.released_subscription = subscription.id`;
  - the schedule's last phase price equals `r.to_stripe_price_id`;
  - its last phase `start_date` equals `r.effective_at`.
- Otherwise it passes the live `subscription.schedule` (null), and step 4 fails closed.
- The open-request lookup is one indexed read (`plan_change_requests_open_idx`).

### 5.3 A3 — summary

Invoices are classified against `app.subscription_terms_at(subscription, line_period_start)` (§9). Old-period invoices use old terms and new-period invoices use new terms, whatever the order of arrival.

### 5.4 Deferral: no permanent misclassification from ordering

`applyInvoicePaid` and `applyInvoiceFailed` [NEW]:

1. Observe (unchanged call). If the observation returns `in_transition`, throw `PLAN_CHANGE_IN_TRANSITION`. The webhook answers 500 and Stripe retries; reconciliation retries within 72 h. Nothing is recorded.
2. Get the terms for the invoice line period (§9.2).
3. Also defer when **all** of these hold:
   - an open request exists with `effective_at <= line_period_start`;
   - its acceptance has not happened;
   - `app.now() < effective_at + interval '24 hours'` (the **deferral window**, [OD-5]).

   This covers a Stripe read that is momentarily stale.
4. After the window, classification proceeds as in 7.4a. The request has meanwhile become `stalled` with a staff review (§7.1). The invoice may become non-standard, and the outcome is visible and reviewed, never silent.

**Failed renewal (P6) at the boundary:**
- The transition is accepted on observation, which needs no payment.
- `invoice.payment_failed` records a `failed` payment (existing `record_payment_failed`) against the terms for its period (§9.3).
- No credit is granted until a paid regular invoice extends `paid_through` [SRC].
- There is no automatic reversion. If dunning later succeeds, `record_invoice_paid` grants the period at the new `credits_per_period`.

---

## 6. Database schema proposal (migration `20261217003800_plan_changes.sql`)

**Smallest reliable design:** two tables plus functions. Schedule identifiers live on the request (one schedule per request, Option A), so there is no separate schedule-history table. Stripe events are already recorded in `stripe_events`.

### 6.1 `public.plan_change_requests`

| Column | Type / constraint | Notes |
|---|---|---|
| `id` | uuid PK | |
| `organisation_id` | uuid not null | FK `(subscription_id, organisation_id)` → `subscriptions (id, organisation_id)` (as 7.4a) |
| `subscription_id` | uuid not null | |
| `stripe_subscription_id` | text not null | copied at request time; immutable |
| `from_product_id`, `to_product_id` | uuid not null → `credit_products(id)` | `to` must be `kind='subscription'`, `sellable`, `interval='month'`, ≠ from |
| `from_stripe_price_id`, `to_stripe_price_id` | text not null | snapshots; price links are immutable once referenced (3600) |
| `from_interval`, `to_interval` | `billing_interval` not null | |
| `from_credits`, `to_credits` | int not null > 0 | |
| `expected_fields` | text[] not null | sorted subset of `{product, interval, credits_per_period}`, always containing `product` |
| `effective_at` | timestamptz not null | = stored `current_period_end` at request time, verified equal to Stripe's live `current_period_end` |
| `expected_anchor` | timestamptz not null | = stored `billing_cycle_anchor` |
| `cutoff_at` | timestamptz not null | = `effective_at - interval '1 hour'` (P8) |
| `stripe_schedule_id` | text null | The schedule this request created or inherited (a historical reference, not by itself ownership). **Creating request:** set once while `pending`, immediately after Stripe's create call returns (`record_plan_change_schedule`, §6.4), or by the resolver after verified recovery. **Replacement:** set at insertion to the replaced request's id (composite FK below). Immutable once set (guard trigger). The request stays `pending` until `confirm_plan_change` |
| `schedule_owned_from` | timestamptz null | Start of this request's current ownership of the schedule. Creating request: set together with `stripe_schedule_id`. Replacement: set by `confirm_plan_change` at the transfer instant. Set at most once |
| `schedule_owned_until` | timestamptz null | End of ownership. Set at most once: by `confirm_plan_change` on the replaced request (equal to the successor's `schedule_owned_from`), or by `mark_plan_change_released` when the release is confirmed |
| `status` | text not null check in (`pending`,`open`,`superseded`,`withdrawn`,`applied`,`failed`,`stalled`,`closed`) | |
| `status_reason` | text null | e.g. `customer`, `schedule_released`, `schedule_detached`, `refund`, `dispute_lost`, `cancellation_scheduled`, `stripe_error`, `not_applied_by_stripe`, `staff` |
| `supersedes_request_id` | uuid null → self | set at insertion for a replacement; immutable. Null for a creating request |
| `legacy_confirmation_version` | text null | required when `from` product is a retired legacy plan (P10); records which confirmation text version was accepted (D30 [EXT]) |
| `requested_by` | uuid not null → `auth.users` | |
| `idempotency_key` | uuid not null **unique** | client nonce per submit (as checkout) |
| `requested_at`, `status_changed_at`, `applied_at`, `withdrawn_at` | timestamptz | |
| `applied_source`, `applied_stripe_event_id`, `closed_stripe_event_id` | text null | |
| `stripe_released_at` | timestamptz null | set when our release of the schedule is confirmed (Option A) or a release is observed |

**Indexes and constraints:**
- **Schedule ownership.** These replace the earlier global `unique (stripe_schedule_id)`, which conflicted with replacement, without weakening it:
  - `plan_change_requests_schedule_owner_idx`: `unique (stripe_schedule_id) where schedule_owned_from is not null and schedule_owned_until is null`. At most one current owner per schedule.
  - `plan_change_requests_subscription_owner_idx`: `unique (subscription_id) where schedule_owned_from is not null and schedule_owned_until is null`. At most one owned schedule per subscription.
  - `plan_change_requests_schedule_creator_idx`: `unique (stripe_schedule_id) where stripe_schedule_id is not null and supersedes_request_id is null`. A schedule is created for, or adopted by, exactly one request; recovery can never attach one schedule to two independent requests.
  - Composite FK `(supersedes_request_id, stripe_schedule_id)` → `plan_change_requests (id, stripe_schedule_id)` (with `unique (id, stripe_schedule_id)`). A replacement can only carry the schedule of the request it replaces, so every request sharing a schedule id belongs to one supersession chain.
  - Checks:
    - `supersedes_request_id is null or stripe_schedule_id is not null`;
    - `schedule_owned_from is null or stripe_schedule_id is not null`;
    - `schedule_owned_until is null or schedule_owned_from is not null`;
    - `schedule_owned_until is null or schedule_owned_until >= schedule_owned_from`;
    - `status <> 'superseded' or schedule_owned_from is null or schedule_owned_until is not null` (a superseded request never holds open ownership).
- `plan_change_requests_open_idx`: `unique (subscription_id) where status = 'open'`;
- `plan_change_requests_pending_idx`: `unique (subscription_id) where status = 'pending'`;
- index on `(organisation_id, requested_at desc)`; FK indexes on all FK leading columns (PERF-L1).

**Mutation guard trigger** (`app.plan_change_requests_guard`, before update):
- every column except `status`, `status_reason`, `status_changed_at`, `stripe_schedule_id` (null → value once, creating request only), `schedule_owned_from` and `schedule_owned_until` (each null → value once), `applied_*`, `withdrawn_at`, `closed_stripe_event_id` and `stripe_released_at` (null → value once) is **immutable**;
- `schedule_owned_from` may be set only in two cases: on a `pending` creating request together with its `stripe_schedule_id`, or on a replacement in its `pending → open` transition. It can never be set on a request whose ownership has ended or that is `superseded`, `failed`, `withdrawn` or `closed`. This is how a superseded request is prevented from regaining ownership;
- `status` may change only along §7.1 edges;
- terminal statuses (`superseded`, `withdrawn`, `applied`, `failed`, `closed`) are final.

Delete and truncate are refused (`app.reject_mutation`, `app.reject_truncate`, as 7.4a). Every transition writes `app.audit`, and ownership changes (start, transfer, end) are audited as `billing.plan_change_schedule_owner` with `{schedule, from_request, to_request}`.

**No conflicting temporary ownership.** The transfer happens inside `confirm_plan_change`, under the §6.3 lock order and with both request rows locked `FOR UPDATE`. The replaced request's interval is closed **before** the replacement's opens. The non-deferrable partial unique indexes therefore never see two owners. A concurrent transaction sees either the old owner or the new one, never both and never neither.

**Rollback.** The guarded rollback (test M-2) is refused once any `plan_change_requests` row exists, so it can never run after ownership has been created or transferred. Before first use the tables are empty and are dropped whole. `audit_logs` is already append-only, which makes the history tamper-resistant.

### 6.2 `public.subscription_terms` (terms history, append-only)

| Column | Notes |
|---|---|
| `id` uuid PK; `organisation_id`, `subscription_id` | composite FK as above |
| `effective_from` | timestamptz not null; `unique (subscription_id, effective_from)` |
| `credit_product_id` | uuid not null → `credit_products` (terms immutable, 3500; price link immutable once referenced, 3600, so the product id fixes price, amount, currency, interval and credits) |
| `interval`, `credits_per_period` | copied for direct reads |
| `source` | `initial` \| `plan_change` |
| `request_id` | uuid null → `plan_change_requests` (required when `source='plan_change'`) |
| `created_at` | |

- **Backfill (in the migration):** one `initial` row per existing subscription, with `effective_from = entitlement_start`, the subscription's current product, `interval` and `credits_per_period`. 7.4a never overwrote stored terms, so these are the terms of every past period.
- **New subscriptions:** `observe_subscription`'s first-sight branch (after `sync_subscription`) inserts the `initial` row [NEW, a one-line addition inside the static-test allowance].
- **Writes:** append-only (update, delete and truncate are refused). Written only by `observe_subscription` and `app.try_accept_plan_change`.

**Retention:** the same as `payments` and `subscription_changes` (financial records: the accounting retention period, T-series [EXT]); nothing is deleted by 7.4b.

### 6.3 Functions (all `security definer`, `search_path = ''`, executable by `service_role` only)

| Function | Purpose | Key checks |
|---|---|---|
| `public.begin_plan_change(p_org, p_actor, p_target_key, p_legacy_confirmation_version, p_idempotency_key, p_live jsonb)` → `{request_id, status, mode: 'create'\|'replace', schedule_id}` | Reserve a `pending` request | Locks `lock_balance(org)` → subscription row → requests. Actor is an `owner`/`admin` **member** of `p_org` (checked from `organisation_members`, not trusted from the client). Live subscription: status `active` (stored and `p_live.status`), no cancellation (stored flag and `p_live.cancel_at`/`cancel_at_period_end`), no 7.4a pending change. `p_live.price = stored price`, `p_live.anchor = stored anchor`, `p_live.current_period_end = stored current_period_end`. Live schedule null (mode `create`), or equal to the current owner's schedule where that owner is the `open` request (mode `replace`: the new row is inserted with `supersedes_request_id` = that request and `stripe_schedule_id` = its schedule, and no ownership). Any other owner state → `PROCESSING` (§4.6 item 4). `app.now() < cutoff`. Target sellable monthly tier ≠ current. Legacy confirmation present when leaving a legacy plan. No other `pending` request. Same `idempotency_key` returns the existing row |
| `public.record_plan_change_schedule(p_request, p_schedule_id)` | Persist the schedule id on a `pending` **creating** request immediately after Stripe's create call returns, and start its ownership (`schedule_owned_from`). The status stays `pending` | Request still `pending` and has no `supersedes_request_id` (a replacement → `FORBIDDEN`); creator and owner indexes enforce uniqueness; idempotent for the same id; a different id when one is already set → `SCHEDULE_MISMATCH` (never overwritten) |
| `public.confirm_plan_change(p_request, p_schedule_id)` | `pending` → `open`. **Creating request:** already the owner. **Replacement:** in one transaction, the replaced request becomes `superseded` with `schedule_owned_until = now`, then the replacement gets `schedule_owned_from` = the same instant | `p_schedule_id` must equal the request's `stripe_schedule_id`; request still `pending`; re-checks the cutoff. Replacement only: the replaced request is still `open` and still the current owner; otherwise `fail_plan_change` (`not_applied_by_stripe`) and the replaced request is untouched |
| `public.fail_plan_change(p_request, p_reason)` | `pending` → `failed` | No effect on the previous `open` request, which remains the owner of a replacement's schedule. A failed creating request stays the owner of its schedule until the release is confirmed |
| `public.withdraw_plan_change(p_request, p_reason, p_actor, p_stripe_event)` | `open` → `withdrawn` (ownership continues until the release is confirmed) | Request is the current owner. Customer withdrawal needs an owner/admin actor and `now < cutoff`, and is refused with `PROCESSING` while a replacement is `pending`. System reasons need no actor; if a replacement is `pending`, its later `confirm` fails because the replaced request is no longer `open`. Idempotent |
| `public.mark_plan_change_released(p_request, p_stripe_event)` | Set `stripe_released_at` and `schedule_owned_until` once, on the schedule's **current owner** | Request is the current owner, or its ownership is already ended by a release (idempotent no-op). Called for a superseded request → no-op with audit; it never changes the successor |
| `app.try_accept_plan_change(…)` | §5.2 | Private; called only from `observe_subscription` |
| `public.sweep_plan_changes(p_now)` | Boundary sweep: `open` requests with `effective_at + 24 h < now` and not applied → `stalled` + `billing.review_required`; `pending` older than 15 min → returned for the resolver job | Bounded batch (50) |
| `public.resolve_stalled_plan_change(p_request, p_admin, p_note)` | Platform admin: `stalled` → `closed` (after the 7.4a change is resolved) | Platform admin, note required (as `resolve_subscription_change`) |
| `app.subscription_terms_at(p_subscription uuid, p_ts timestamptz)` | Terms in force at `p_ts`: the row with the greatest `effective_from <= p_ts`; if `p_ts` < the first row → the first row | Stable; indexed |
| `public.plan_change_request_for_period(p_payment uuid)` (internal helper) | P12: the open/pending request of the payment's subscription when the payment is a **regular** subscription invoice whose `period_start` = the subscription's stored `current_period_start` [OD-4] | |

**Unchanged:**
- `record_invoice_paid` and `record_invoice_non_standard` keep their bodies, but gain an optional `p_product_key` (the product of the terms for the period, for the payment's `credit_product_id`). When omitted, behaviour is unchanged.
- `record_payment_failed` is unchanged except that it takes the product from the terms for the invoice's period (same optional parameter).
- The signature changes follow §6.3a.

### 6.3a Changed function signatures and permissions (M-1)

In PostgreSQL, `create or replace function` with a different argument list creates a **second function** (an overload) next to the old one; it does not replace it. The old signature would keep its own body and its own grants. Migration 3800 therefore handles every changed signature explicitly.

**Affected functions:**

| Function | Signature in force before 3800 (source of its body and grants) | 3800 signature |
|---|---|---|
| `public.observe_subscription` | `(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text)`; body 3700 line 176, grants 3700 lines 314–317 | the same 12 arguments, then `p_stripe_schedule_id text default null` |
| `public.record_invoice_paid` | `(uuid, text, text, timestamptz, timestamptz, jsonb)`; body 3700 line 473 (`create or replace`, same signature), grants 1700 lines 598–599 and the 0600 grant list (line 759 block) | the same 6 arguments, then `p_product_key text default null` |
| `public.record_invoice_non_standard` | `(uuid, text, text, timestamptz, timestamptz, jsonb, text, text)`; body 3700 line 322, grants 3700 lines 392–395 | the same 8 arguments, then `p_product_key text default null` |
| `public.record_payment_failed` | `(uuid, text, text, jsonb)`; body 0600 line 352, grants in the 0600 grant list (line 759 block) | the same 4 arguments, then `p_product_key text default null` |

Functions whose argument list does not change (`record_charge_refund` and `record_dispute`, which receive the P12 hook) are redefined with `create or replace` on the **same** signature, which keeps their existing grants; S-6 still verifies those grants.

**Migration 3800 steps, per affected function, inside the migration's single transaction:**
1. `drop function` the exact old signature (fully qualified argument types). The drop fails the whole migration if the signature is missing or if any object depends on it; it is never written as `drop … if exists`, so a drifted database is detected instead of silently accepted.
2. `create function` (not `create or replace`) the one new signature.
3. `revoke all on function <new signature> from public, anon, authenticated;` then `grant execute on function <new signature> to service_role;` (SEC-L5 pattern: no default PUBLIC EXECUTE).
4. A post-condition block in the migration raises if, for any affected name, `pg_proc` holds anything other than exactly one row in schema `public`, or if the **EXECUTE permission check** below fails for that function.

**EXECUTE permission check (used by migration step 4, rollback step 5 and S-6).** `PUBLIC` is not a database role: `has_function_privilege('public', …)` cannot be used to test it, because no role named `public` exists. The check therefore has four parts, and it fails if any forbidden privilege is present or the required one is absent:

1. **PUBLIC, from the ACL directly.** Expand the function's ACL with `aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))` from `pg_catalog.pg_proc p`. The check fails if any entry has `grantee = 0` (grantee OID 0 is `PUBLIC`) and `privilege_type = 'EXECUTE'`. The `coalesce` is required: a null `proacl` means default privileges, and for functions the default grants EXECUTE to `PUBLIC`.
2. **`anon` and `authenticated`, effective privilege.** `has_function_privilege('anon', <oid>, 'EXECUTE')` and `has_function_privilege('authenticated', <oid>, 'EXECUTE')` must both be false. This also covers privileges inherited through role membership or through `PUBLIC`.
3. **`service_role`, effective privilege.** `has_function_privilege('service_role', <oid>, 'EXECUTE')` must be true.
4. **Result.** Any part that fails raises an exception naming the function and the failing part. In the migration and the rollback, that rolls back the whole transaction.

The function is identified by its OID from `pg_proc` (the single row from the signature check), never by a text signature that could resolve to a different overload.

**Why the new parameters default to null.** Migration and application are deployed together (§15) but not atomically. During the window between the migration and the application deploy, the 7.4a application code still calls these functions without the new arguments. With one signature and a null default, those calls resolve to the single new function and behave as 7.4a: a null `p_stripe_schedule_id` fails acceptance step 4 (fail closed, 7.4a path), and a null `p_product_key` keeps today's product choice. No request can exist in that window anyway, because the plan-change switch is off (§6.5). There is never more than one candidate signature, so calls by name are never ambiguous.

**Rollback (guarded, before first use only; refused after use as in §6.1):**
1. Refuse if any `plan_change_requests` row or any `subscription_terms` row with `source = 'plan_change'` exists (M-2 test).
2. For each affected function: `drop function` the exact 3800 signature, then `create function` the exact pre-3800 signature with its pre-3800 body, copied verbatim from the migration named in the table above (3700 for `observe_subscription`, `record_invoice_paid` and `record_invoice_non_standard`; 0600 for `record_payment_failed`).
3. Reapply exactly the pre-3800 permissions: `revoke all … from public, anon, authenticated;` and `grant execute … to service_role;`.
4. Restore with `create or replace` the pre-3800 bodies of the same-signature functions changed by 3800.
5. Drop the 3800 tables, functions, triggers and the `plan_changes` switch row (§6.5), then run the same post-condition check as migration step 4 (one signature per name, plus the EXECUTE permission check above) against the 3700 signatures.

The rollback runs as one transaction; any failure leaves the 3800 state intact.

**P12 hooks:**
- In `record_charge_refund`'s **full** refund branch (after `void_allowance_for_refund`), and in `record_dispute` when the state becomes `lost`, call `app.withdraw_plan_change_for_payment(v.id, reason)`.
- It withdraws the request (reason `refund` or `dispute_lost`) and enqueues `billing_schedule_release` with key `schedule_release:<request_id>`.
- These are the only additions to those functions. They write no credit; static tests prove the rest of each body is unchanged.

**Lock order (all new functions):**
1. `app.lock_balance(org)`;
2. `subscriptions` row `FOR UPDATE`;
3. `plan_change_requests` rows `FOR UPDATE` (by `subscription_id`);
4. `subscription_terms` (insert only).

This matches the 7.4a order. No Stripe call is ever made inside a database transaction.

### 6.4 Transaction boundaries for Stripe-backed operations (two-phase)

| Operation | Phase 1 (database) | Stripe call (no transaction open) | Phase 2 (database) |
|---|---|---|---|
| New request (no schedule attached) | `begin_plan_change` → `pending` | (1) `subscriptionSchedules.create({from_subscription, metadata: {pif_request_id, organisation_id}}, key plan-change:create:<id>)`. (2) **Immediately**, before any further Stripe call: `record_plan_change_schedule(id, schedule)` (database; the request stays `pending`). (3) `update(phases, key plan-change:update:<id>)` | Success of (3) → `confirm_plan_change(id, schedule)`. Stripe error in (3) → `release(key plan-change:release:<id>)`, then `fail_plan_change`. Error in (1) → `fail_plan_change`. A crash or error at any point leaves the request `pending` for the resolver |
| Replacement (open request with schedule S) | `begin_plan_change` → `pending`, mode `replace`; the new row carries S, the old request stays the owner | `update(S, phase 2 → new target, key plan-change:update:<id>)` (no create: S is reused; metadata unchanged) | Success → `confirm_plan_change(id, S)` transfers ownership; the old request becomes `superseded`. Error → `fail_plan_change`; the old request stays `open` and the owner, after the resolver confirms phase 2 is still the old target |
| Customer withdrawal | — (checks done in the call below) | `release(S, key plan-change:release:<id>)` | `withdraw_plan_change(id, 'customer', actor)` and `mark_plan_change_released`. If the process stops between the two, the `released` webhook withdraws it (reason `schedule_released`) and confirms the release |
| Release after acceptance (Option A) | Job enqueued inside the acceptance transaction | Job: retrieve S. If `active` and attached to the subscription → `release(key schedule-release:<id>)` | `mark_plan_change_released` |
| Automatic withdrawal (P12) | Withdraw inside the refund/dispute transaction; job enqueued | Job: release S | `mark_plan_change_released` |

**Resolver job (`billing_plan_change_resolve`):**
- **Runs for:** `pending` requests older than 15 minutes, a crash between steps, or a Stripe timeout. It is also enqueued by a `subscription_schedule.created` event whose metadata names a `pending` request (§8.4).
- **Step 1, the persisted id (authoritative).** If `stripe_schedule_id` is set, the resolver retrieves that schedule from Stripe and runs the verification in step 3.
  - For a **creating** request that id is owned by the request itself.
  - For a **replacement** it is owned by the replaced request until confirmation. The resolver also verifies that the replaced request is still `open` and still the current owner.
- **Step 2, metadata discovery (creation window only).** If `stripe_schedule_id` is null, the resolver:
  - lists the customer's schedules (`listCustomerSchedules`) and selects those with `metadata.pif_request_id` equal to the request id;
  - retrieves the live subscription.

  A schedule found this way is a **candidate**, not an owned schedule.
- **Step 3, verification.** Every check must pass before a candidate is adopted or any schedule is acted on:
  - exactly one schedule matches;
  - its `customer` equals the organisation's stored `stripe_customer_id`;
  - its `subscription` equals the request's `stripe_subscription_id`;
  - the live subscription's `schedule` is that schedule (or it is already released and `released_subscription` equals the request's subscription);
  - its status is `not_started`, `active` or `released`;
  - it was created no earlier than the request's `requested_at`;
  - no other request carries that id (creator index; a schedule already owned or historically recorded is never adopted).

  If every check passes, a candidate is adopted by `record_plan_change_schedule` (audit `billing.plan_change_schedule_recovered`). A matching `metadata.pif_request_id` alone is never enough.
- **Outcome after verification:**
  - phase 2 equals the request's target, the boundary equals `effective_at` and the cutoff has not passed → `confirm_plan_change`;
  - schedule attached but the phase update missing, different, or the cutoff passed → `release(key plan-change:release:<id>)` and `fail_plan_change` (the subscription keeps its current plan);
  - no candidate and no schedule attached to the live subscription → `fail_plan_change` (nothing was created);
  - replacement:
    - phase 2 equals the new target, the replaced request is still `open` and the owner, and the cutoff has not passed → `confirm` (ownership transfers);
    - phase 2 still equals the old target → `fail`, and the old request stays `open` and the owner;
    - the replaced request is no longer `open` or no longer the owner (for example, withdrawn by a cancellation) → `fail`. Ownership and any release stay with the replaced request's existing path;
    - phase 2 equals neither target, or the new target after the cutoff → fail-closed (below). The replaced request stays the owner; if Stripe transitions to the new target, acceptance fails at step 5 and the 7.4a hold applies.
  - The resolver never acts on a `superseded` request: superseded requests are not `pending` and own nothing.
- **Fail-closed.** These cases are failed or ambiguous recovery:
  - more than one candidate;
  - a customer, subscription, status or creation-time mismatch;
  - a schedule attached to the live subscription that no request currently owns (including one recorded only in history);
  - an ownership chain that does not match Stripe (for example, the current owner's schedule is not the one attached);
  - any Stripe or database error after retries.

  In each case the resolver adopts nothing, releases nothing it does not own, and leaves the request `pending`. New requests therefore stay refused (`PROCESSING`). It raises one `billing.review_required` (staff alert) and stops retrying that request. Staff resolve the case with the existing functions after review, and the audit log records it.

### 6.5 Plan-change feature switch `plan_changes` (M-3)

**Storage.** Migration 3800 inserts one row into the existing `app.feature_flags` table (0800): key `plan_changes`, `enabled = false`, with a note naming this specification. It is a plain `insert`, so the migration fails if the key already exists. Changes to the row are audited by the existing `feature_flags_audit` trigger (3300). The switch is read with the existing `app.feature_enabled('plan_changes')`; a missing row reads as off.

**Default and activation.** The default is **OFF**, and 3800 does not turn it on. It may be turned on only by a separate reviewed migration, or by another mechanism the owner explicitly authorises, in the same way as `pdf_generation`, `credit_rollover` and `signup_credits`. Before it may be turned on in any shared environment, all of the following must be deployed and validated: migration 3800 together with the webhook changes (§15 steps 1 and 3), the schedule event handlers and the `release`, `resolve` and `sweep` jobs (step 5), the request actions (step 4), and the full test matrix (§14). For customer use it additionally needs V1, the independent audit and owner acceptance (§18). Tests turn it on only inside the local test database, per test, and restore it afterwards.

**What it gates (customer initiation; fail closed at the database boundary):**

| Function / path | Switch OFF |
|---|---|
| `begin_plan_change` (new request and replacement) | Refused with `FEATURE_DISABLED` as its **first** check, before any lock or read beyond the switch |
| `withdraw_plan_change` with a non-null actor (customer withdrawal) | Refused with `FEATURE_DISABLED` |
| `confirm_plan_change` | Refused with `FEATURE_DISABLED`. The caller then releases the schedule it created (key `plan-change:release:<id>`) and calls `fail_plan_change(id, 'feature_disabled')`, exactly as after a Stripe error in the update step (§6.4) |
| Resolver (`billing_plan_change_resolve`) for a `pending` request | Never confirms: it releases an owned schedule and fails the request (`feature_disabled`) |
| Server actions `requestPlanChange` / `withdrawPlanChange` | Read the switch first through a read-only service-role function `public.plan_changes_enabled()` and refuse **before any Stripe call**. The database refusal above stays authoritative if the two disagree |
| Credits page Plan section (§12) | Request, replace and withdraw controls are not rendered. The current plan, which comes from `subscriptions`, is shown as today |

**What it does not gate (system lifecycle; must keep working while OFF).** `record_plan_change_schedule`, acceptance inside `observe_subscription` (`app.try_accept_plan_change`), system withdrawals (P12 refund and lost dispute, schedule released, detached, cancelled or aborted), `mark_plan_change_released`, the `billing_schedule_release` job, `sweep_plan_changes`, reconciliation R and `resolve_stalled_plan_change`. Turning the switch off must never strand a schedule attached in Stripe, leave a transition that Stripe has made unaccepted, or leave a request without an outcome. With no request ever created, all of these are inert.

**Records.** The switch never deletes or changes `plan_change_requests`, `subscription_terms`, payments, allowances, the ledger or audit rows. Turning it off later leaves existing requests in their states; they complete or are withdrawn through the system paths above.

---

## 7. State machines and lifecycle transitions

### 7.1 Request

```
pending ──confirm──▶ open ──accept (observe, §5.2)──▶ applied            (terminal)
   │                   ├─replaced by newer confirm──▶ superseded         (terminal)
   │                   ├─withdraw (customer before cutoff; schedule
   │                   │  released/detached before effect; refund;
   │                   │  lost dispute)──────────────▶ withdrawn          (terminal)
   │                   └─boundary + 24 h without acceptance──▶ stalled
   │                                                              └─staff──▶ closed (terminal)
   └─fail (Stripe error / resolver)──▶ failed                              (terminal)
```

**Guards:**
- **`begin` refused with codes:**
  - `FEATURE_DISABLED` (switch `plan_changes` off, §6.5; checked first);
  - `NOT_ACTIVE`;
  - `CANCELLATION_SCHEDULED`;
  - `CHANGE_PENDING` (7.4a);
  - `CUTOFF_PASSED`;
  - `SAME_PLAN`;
  - `PRODUCT_UNAVAILABLE`;
  - `LEGACY_CONFIRMATION_REQUIRED`;
  - `PROCESSING` (another `pending`; a schedule still attached that does not belong to the request being replaced; or an earlier request whose release is unconfirmed: §4.6 invariant);
  - `RECONCILING` (stored and live Stripe state differ);
  - `FORBIDDEN`.
- **Customer withdrawal after the cutoff:** `CUTOFF_PASSED`. **Customer withdrawal or confirmation while the switch is off:** `FEATURE_DISABLED` (§6.5).
- **Ownership along the edges** (no extra states):
  - a creating request owns its schedule from `record_plan_change_schedule` while `pending`;
  - a replacement owns nothing while `pending`, and takes ownership on `confirm`, the same transaction that moves its predecessor to `superseded` and ends the predecessor's ownership;
  - `applied`, `withdrawn`, `failed`, `stalled` and `closed` owners keep ownership until the release is confirmed;
  - `superseded` never owns.
- **System withdrawals:** allowed at any time while `open`.

### 7.2 Schedule (as seen by PIF Studio; Option A)

```
(none) ─create (id persisted; request pending)─▶ ─update─▶ confirm ─▶ attached, phase 1 (request open) ─boundary─▶ attached, phase 2 (request applied, release pending) ─our release job─▶ released, confirmed (request stays applied)
                           │                                   └─natural release at next renewal (job failed) ─▶ released
                           └─release (customer withdrawal / portal cancellation / P12 job) ─▶ released (request withdrawn)
```

Replacement (schedule unchanged; ownership moves):

```
attached S, owner R1 (open) ─begin R2 (pending, carries S, no ownership)─▶ update phase 2 of S ─confirm R2─▶ owner R2 (open); R1 superseded (ownership closed, history kept)
                                                                        └─fail R2 ─▶ owner stays R1 (open)
```

Creation window: if the process stops after `create` but before the id is persisted, the schedule is attached and linked only by `metadata.pif_request_id`. The request stays `pending` until the resolver verifies the schedule and either adopts it or fails closed (§6.4).

### 7.3 Subscription terms (per subscription)

```
terms(initial, effective_from = entitlement_start) ──accepted request──▶ terms(plan_change, effective_from = r.effective_at) ──▶ …
```

The stored `subscriptions` columns always equal the latest terms row (invariant; test S-3).

---

## 8. Stripe API and webhook design

### 8.1 `StripeApi` additions (`lib/payments/stripe.ts`) [NEW]

| Method | Stripe call | Idempotency |
|---|---|---|
| `retrieveSubscriptionSchedule(id)` | `subscriptionSchedules.retrieve` | — |
| `createScheduleFromSubscription(subscriptionId, metadata, key)` | `subscriptionSchedules.create({ from_subscription })` | `plan-change:create:<request_id>` |
| `updateSchedulePhases(id, params, key)` | `subscriptionSchedules.update` | `plan-change:update:<request_id>` |
| `releaseSchedule(id, key)` | `subscriptionSchedules.release` | `plan-change:release:<request_id>` or `schedule-release:<request_id>` |
| `listCustomerSchedules(customer)` | `subscriptionSchedules.list({ customer })` (resolver only) | — |

**Constraints:**
- Every result is checked for `livemode === false` unless `ALLOW_LIVE_PAYMENTS` (as checkout).
- Errors map to `BillingError` codes; no Stripe message is shown to users.

### 8.2 Schedule configuration (exactly the P14-verified shape)

After `create({from_subscription})`, a single `update` sets:

- `end_behavior: 'release'`;
- request-level `proration_behavior: 'none'`;
- **phase 1:**
  - `start_date` = the created schedule's phase-0 `start_date`;
  - `end_date` = `r.effective_at`;
  - `items` = the current price × 1;
  - no `billing_cycle_anchor`;
  - no phase `proration_behavior` (as verified);
- **phase 2:**
  - `items` = `r.to_stripe_price_id` × 1;
  - `duration: { interval: 'month', interval_count: 1 }`;
  - `proration_behavior: 'none'`;
  - no `billing_cycle_anchor`;
- metadata: set by `create` to `{ pif_request_id, organisation_id }` of the **creating** request (correlation only, used solely in the creation window, §6.4). Later updates, including replacements, do not change it, so after a replacement it names a superseded request and is ignored.

Before the update, the server checks that phase 0's price equals `r.from_stripe_price_id` and its `end_date` equals `r.effective_at`. Otherwise: release, then `fail_plan_change('RECONCILING')`.

**Forbidden:**
- phase `billing_cycle_anchor: 'phase_start'` (it resets the anchor);
- any proration;
- `end_behavior: 'cancel'`.

**Any deviation from this configuration requires a new test-mode verification.**

### 8.3 Subscription webhook changes

`observeSubscription`:
1. Passes `sub.schedule` (id or null) to `observe_subscription`.
2. Implements step E (§5.2).
3. After the observation, when an open request exists, runs the **request reconciliation R**: if `subscription.schedule` ≠ `r.stripe_schedule_id` and Stripe's current period start < `effective_at` → `withdraw_plan_change(r, 'schedule_detached')`.
4. **`in_transition` on a subscription event (L-4).** When a `customer.subscription.*` event's observation returns `in_transition` (Stripe already reports the target price but its current period has not yet advanced, §5.2 step 11):
   - the event is **acknowledged successfully** (HTTP 200; `stripe_events` outcome `processed` with the note `plan change in transition; reconciliation follows`). It is not marked failed and Stripe does not retry it;
   - `observe_subscription` has written nothing: no protected terms, no status, period or cancellation fields, no 7.4a change, no terms row and no request transition. The stored subscription keeps its pre-transition values;
   - no billing e-mail is queued from this event (including `cancellation_scheduled`); the later observation that writes the state queues it with its normal key;
   - it is never treated as a payment failure and changes no payment, allowance, ledger entry, `paid_through` or credit entitlement;
   - reconciliation captures the state, including any cancellation flags carried by that event: the next subscription or invoice event observes Stripe's current object (fetch-on-event), the hourly sweep runs reconciliation R for every subscription with an open request (§8.5), and R-opt (`checkSubscriptions`, daily) observes every stored live subscription. Each of these re-reads Stripe, so the outcome does not depend on the skipped event;
   - ordering and idempotency are unchanged: the event id is recorded by `begin_stripe_event`, and a redelivery is a duplicate. Because every path re-reads Stripe, a later observation sees the latest state whatever the order of events.

   The invoice path keeps its own rule: `in_transition` throws `PLAN_CHANGE_IN_TRANSITION` and defers the invoice (§5.4).

`applyInvoicePaid` / `applyInvoiceFailed`: deferral (§5.4) and classification by period (§9).

### 8.4 Schedule webhook events [NEW]

All are dispatched through the existing `handleStripeWebhook`:
- signature verified;
- live events refused at a test endpoint;
- `begin_stripe_event` de-duplicates by event id;
- a thrown error → `failed` + HTTP 500 → Stripe retries.

Every handler **fetches** the schedule and **never** trusts the payload.

**Ownership lookup (shared with the resolver and the release job).** For a schedule id S, in this order:
1. **Current owner:** the request with `stripe_schedule_id = S` and an open ownership interval. It is the only request a handler may accept, withdraw or mark released. Superseded and other historical rows carrying S are never changed.
2. **History only:** rows carry S, but none has open ownership. Ownership ended when a release was confirmed. The handler changes no request:
   - if Stripe shows S released, or no longer attached, it writes an audit no-op (a late or duplicate event);
   - if S is still attached to the subscription, it raises a review and fails closed.
3. **No row carries S:**
   - if `metadata.pif_request_id` names a `pending` creating request with no persisted id, this is the creation window: enqueue the resolver (§6.4). The handler itself never adopts.
   - otherwise S is foreign: raise a review.

A metadata id that names a superseded or any other request whose schedule id is already persisted is ignored. Ownership never follows metadata or an event payload; a superseded request cannot regain ownership (§6.1 guard).

| Event | Purpose | Lookup | State transition | Idempotency / concurrency | Audit |
|---|---|---|---|---|---|
| `subscription_schedule.created` | Detect schedules we did not create; speed up recovery in the creation window | Ownership lookup above | Persisted id matches → none. Metadata names a `pending` request with no persisted id → enqueue `billing_plan_change_resolve` for it. The handler itself never adopts or persists the id; only the resolver does, after the §6.4 checks. Otherwise → review `schedule not created by PIF Studio` (no Stripe action) | Event ledger; read-only | `billing.review_required` if foreign |
| `subscription_schedule.updated` | Detect phase edits | Ownership lookup above (current owner) | Phase 2 matches the current owner's target, or the target of a `pending` replacement of that owner → none. Mismatch on an `open` owner before the boundary → review; the request stays open (acceptance fails closed if Stripe transitions to something else) | Event ledger; observation under locks | `billing.plan_change_schedule_mismatch` |
| `subscription_schedule.released` | Completion or withdrawal (§4.1) | Ownership lookup above (current owner); subscription = `released_subscription` | Observe the subscription **first**, then, for the current owner: `applied`, `withdrawn`, `failed` or `closed` → `mark_plan_change_released`; `open` before boundary → `withdrawn` (`schedule_released`) and `mark_plan_change_released` (a `pending` replacement then fails at confirm); `open` at or after boundary → no change (sweep → `stalled`). No current owner → history-only rule | Event ledger; transitions idempotent; locks | `billing.plan_change_withdrawn` or `…_schedule_completed` |
| `subscription_schedule.canceled` | Schedule cancelled (cancels the subscription too) | As above | Observe; current owner `open` → `withdrawn` (`schedule_canceled`); `mark_plan_change_released` for the current owner. The subscription's cancellation follows the existing path | As above | As above |
| `subscription_schedule.aborted` | Subscription ended while scheduled | As above | Observe; current owner `open` → `withdrawn` (`subscription_ended`); `mark_plan_change_released` for the current owner | As above | As above |
| `subscription_schedule.completed`, `.expiring`, `.updated` without a request | Informational | — | None (recorded in `stripe_events`) | Event ledger | — |

Duplicate events are stopped by the event ledger. A repeat that arrives after the ledger entry (for example, a reconciliation pass) finds either the same current owner in the state it already reached (an idempotent no-op), or no current owner (history-only rule).

**Interaction with subscription events:**
- Every schedule handler calls `observeSubscription` before touching a request, so acceptance always precedes the completion-versus-withdrawal decision.
- Subscription events alone are sufficient through reconciliation R (§8.3). Schedule events add speed and the foreign-schedule review. Neither depends on the other's arrival.
- **Webhook endpoint configuration:** the test-mode endpoint must subscribe to these events. This is a Stripe configuration change. It is **not** covered by approval of this specification or by an implementation authorisation unless that authorisation names it explicitly (§8.8, gate G-1). Until then, subscription events and reconciliation R cover the same outcomes more slowly (§8.3, §16).

### 8.5 Jobs [NEW]

All jobs run on the existing billing lane (Stage 4 lanes and deadlines).

| Kind | Key | Effect |
|---|---|---|
| `billing_schedule_release` | `schedule_release:<request_id>` | Release after acceptance or automatic withdrawal. At run time the request must still be the schedule's current owner; otherwise → done with no Stripe call (ownership ended; a superseded request never triggers a release). A schedule already released or cancelled → done. Success → `mark_plan_change_released`. Retries with backoff; a dead job → staff alert. New requests stay refused (`PROCESSING`) until the release is confirmed by reconciliation, a `released` event (Stripe is expected to release it at the following renewal [P14]) or staff (§4.6 invariant) |
| `billing_plan_change_resolve` | `plan_change_resolve:<request_id>` | Settle `pending` requests (§6.4) using the §8.4 ownership lookup: persisted id first (for a replacement, verifying the replaced request is still the `open` owner); metadata discovery only in the creation window, with customer, subscription and schedule-state verification; failed or ambiguous recovery → request stays `pending`, staff review |
| `billing_plan_change_sweep` | `plan_change_sweep:<day>:<hour>` (UTC) | Hourly. `sweep_plan_changes` and reconciliation R for subscriptions with open requests. Bounded batch of 50, paced reads as R-opt. Scheduling: §8.5a |

### 8.5a Scheduling of the hourly sweep (L-3)

- **Mechanism.** No new cron entry and no new scheduler. The only platform schedule stays the existing Vercel cron in `vercel.json` (`/api/cron/tick`, every five minutes). Correctness must not depend on cron frequency (CLAUDE.md §8); the sweep only speeds up healing that subscription events and R-opt also perform.
- **Enqueue.** The tick route (`app/api/cron/tick/route.ts`) gains one maintenance step, next to the existing `billing: () => enqueueDailyBilling()` step: `planChangeSweep: () => enqueueHourlyPlanChangeSweep()` in `lib/payments/jobs.ts`. It calls the existing `public.enqueue_job` with kind `billing_plan_change_sweep`, `p_org = null`, payload `{ hour }` and key `plan_change_sweep:<YYYY-MM-DD>:<HH>` (UTC), with the same 45-second timeout as `billing_daily`.
- **Duplicate prevention.** `enqueue_job` inserts with `on conflict (idempotency_key) do nothing` (0700), so the twelve ticks in an hour create one job per UTC hour. The job itself is idempotent: `sweep_plan_changes` moves a request to `stalled` only from `open` and only once (§6.1 guard), reconciliation R re-reads Stripe and its withdrawal is a no-op on a closed request, and audit and review keys are deterministic. Two sweeps that overlap (for example, a slow job and the next hour's job) serialise per organisation on `lock_balance` and converge on the same state.
- **Lane.** The `billing_` prefix places the job in lane 0 automatically (`app.job_lane`, 2900); no lane change is needed.
- **Failure, retry and monitoring.** Existing Stage 4 rules: lease, execution deadline, retries with backoff, then dead-letter. A dead sweep job raises the existing queue-health staff alert; the next hour's job runs regardless. Each run records `{scanned, stalled, withdrawn, errors}` in the job result for monitoring.
- **Relation to the other schedules.** The five-minute tick enqueues work and drains the queue; `billing_daily` (once per UTC day) and its batches (allowances, reconciliation, ledger check, R-opt `billing_subscription_check`) are unchanged. The hourly sweep covers only subscriptions with an open request, while R-opt covers every stored live subscription once a day.
- **No change now.** This specification creates or modifies no scheduled job, cron entry or queue row.

### 8.6 Reconciliation

- **R-opt** (`checkSubscriptions`) is unchanged in shape. Because it calls `observeSubscription`, it now also performs acceptance, step E and reconciliation R for missed events.
- **`reconcileRecentPayments`** is unchanged. It calls `applyInvoicePaid`, so deferral and classification by period apply.

### 8.7 Verification V1 (required before Stage 7.4b acceptance; separate owner authorisation) [OD-8]

| Item | Purpose |
|---|---|
| V1-a | Release during phase 2 |
| V1-b | Create on a subscription with `cancel_at` set |
| V1-c | Portal cancellation in phase 2 |
| V1-d | The full webhook → database run of A1 / A2 / B1 / B2 / replacement / withdrawal, including whether `canceled_at` changes on cancel → reactivate → cancel (OD-7) |
| V1-e | An anchor on the 29th–31st and a 29 February annual anchor, for the annual → monthly path (existing calendar; not changed by 7.4b, but first exercised by it) |

### 8.8 Stripe operation authorisation gates (M-4)

Approval of this specification authorises **no** Stripe operation. An implementation authorisation covers a Stripe operation only if it names it explicitly. Each gate below needs its own explicit owner authorisation:

| Gate | Operation | Until authorised |
|---|---|---|
| G-1 | Adding `subscription_schedule.*` events to the Stripe test-mode webhook endpoint | Not done. Subscription events, reconciliation R, the hourly sweep and R-opt provide the same outcomes more slowly |
| G-2 | Creating, updating, releasing or cancelling Stripe subscription schedules against the Stripe API (test mode), including by the request actions, the release job or the resolver running against real Stripe | Not done. Development and CI use `tests/support/fake-stripe.ts` only |
| G-3 | Manual Stripe test-mode API calls of any kind for 7.4b | Not done |
| G-4 | Running V1-a to V1-e (§8.7, OD-8) | Not done; mandatory before Stage 7.4b acceptance |
| G-5 | Any live-mode Stripe object or call | Not authorised at any stage of 7.4b |

The `plan_changes` switch (§6.5) stays off in every shared environment, so no customer action can reach Stripe before G-2 is authorised.

---

## 9. Historical invoice classification (A3)

### 9.1 Rule

`classifyInvoice(inv, termsForPeriod, held, taxMode)` keeps its body [SRC]. The **terms argument** changes:
- for a subscription invoice, the terms are `app.subscription_terms_at(subscription, P)`;
- `P` is the period start of the invoice's own line (the line whose price is one of our plans, else the first line);
- this terms row is returned by a new read-only RPC `subscription_terms_for_invoice(p_org, p_stripe_subscription_id, p_period_start)`, with an organisation check.

`held` stays the 7.4a flag.

### 9.2 Cases

| Case | Terms used | Result |
|---|---|---|
| New-period renewal invoice after acceptance | Effective from `r.effective_at` = line start → new terms | Regular → `record_invoice_paid(p_product_key = new)` → `paid_through` extended → allowance at new `credits_per_period`, once |
| Renewal invoice before acceptance is visible | Request open, `effective_at <= line start` | **Deferred** (§5.4); classified after acceptance |
| Delayed old-period invoice (missed webhook, reconciled after the change) | Line start < `effective_at` → old terms | Regular against the old price. Payment product is old. `paid_through = greatest(…)`, so no shortening. No retroactive grant (only the current period is ever granted [SRC]). If no regular invoice ever recorded the old period, its allowance stays ungranted — **existing** behaviour for any late invoice, not a 7.4b regression |
| Duplicate invoice event | — | `payments.stripe_invoice_id` unique; `duplicate` returned [SRC] |
| Out-of-order old and new invoices | Each by its own period | Independent and correct |
| Failed payment | Terms for the line period | `record_payment_failed` with the period's product (§6.3) |
| Refund | Payment row (product and period fixed at recording) | Unchanged D6 path; P12 hook (§7.4 of the refund paths) |
| Dispute | Payment row | Unchanged D8 path; P12 hook when lost |
| Prorated or multi-line invoice | Any | Non-standard as today (`proration` checked first) |
| Reconciliation after missed events | As the corresponding row above | Same functions, same results |

### 9.3 `held` and the 7.4a defence

- `record_invoice_paid` still refuses while any 7.4a change is unresolved (`CHANGE_PENDING`).
- An accepted plan change creates no 7.4a change, so it never holds.

### 9.4 Annual → monthly (legacy) classification

- The annual invoice's line period `[anchor, anchor + 1 year)` starts before `effective_at` → old terms (`plan_annual`, £18): regular.
- The first monthly invoice `[effective_at, +1 month)` → new terms: regular.

See §10.2 for credits.

### 9.5 Invoices previously classified non-standard because of ordering

- **Before 7.4b:** none can exist for plan changes, because 7.4b does not exist yet. 7.4a non-standard records from real Dashboard changes are correct as recorded.
- **After 7.4b:** deferral prevents new cases. If one occurs (for example, after the deferral window), it is never reclassified or rewritten. Financial history and the `payments_non_standard_grants_nothing` constraint are kept.
- **Remedy [OD-2]:** the invoice is **never reclassified** (OD-2a). The customer's loss is put right through a separate, audited staff entry, following the procedure below. The procedure uses only existing functions and read-only checks.

**OD-2 recovery procedure (staff; no automatic step):**

1. **Identify the invoice.** Start from a staff review raised by `billing.non_standard_invoice` / `billing_review_alert` (existing). A candidate meets all of these:
   - a `payments` row with `billing_class = 'non_standard'`, for a subscription invoice;
   - the subscription has a `plan_change_requests` row (`applied` or `stalled`) whose `effective_at` is at or before the invoice's line period start;
   - staff retrieve the invoice from Stripe **read-only** and confirm: paid, one line, one of our prices, no proration, and the line period.
2. **Check against the correct terms.** Read `app.subscription_terms_at(subscription, line_period_start)` (read-only). Remedy applies only if, under those terms, the 7.4a `classifyInvoice` rules would have returned *regular*: same price, amount and currency, one line, no proration. Otherwise the invoice is genuinely non-standard and no remedy applies.
3. **Exclusions.** No remedy while the payment has any refund (full or partial) or any dispute, in any state. These stay with staff until resolved, so the D6 and D8 outcomes are not pre-empted.
4. **Calculate entitlement.**
   - Periods: the monthly allowance indices from the stored anchor whose period start lies in the invoice line period, that have **already started**, and that have **no** `subscription_allowances` row.
   - Quantity: the period's `credits_per_period` from the terms row in step 2.
   - Any index that already has an allowance is excluded, so it is never granted twice.
5. **Record the adjustment.** The existing mechanism is `public.admin_adjust_credits(p_org, p_admin, p_quantity, p_reason, p_key)`. It records the credits as an `admin_adjustment` in the **purchased** pool. The credit form is an open owner decision (OD-2b, §19).
   - `p_key = 'od2:' || payment_id || ':' || period_index`, one call per period.
   - `p_reason` names the payment id, the Stripe invoice id, the period index, the terms row and the reviewers.
6. **Duplicate prevention.**
   - The ledger idempotency key is unique; `admin_adjust_credits` returns `duplicate` on a repeat.
   - The key is derived deterministically, one per period.
   - Step 4 excludes indices that already have an allowance, and the allowance unique key `(subscription_id, period_index)` is untouched.
7. **Immutability.** Nothing is rewritten:
   - the `payments` row keeps `non_standard` and the constraint `payments_non_standard_grants_nothing` holds;
   - `paid_through` and the allowance rows are not changed;
   - the ledger and `audit_logs` are append-only, so the adjustment is a new entry next to the original history.
8. **Review and audit.**
   - The existing audit `credit.admin_adjustment` records quantity and reason.
   - Procedurally, one staff member prepares steps 1–4 and a second platform administrator verifies them and runs step 5. Both are named in the reason. A four-eyes control is **not** enforced by the database; enforcing it would be new work.
9. **Permissions.** `admin_adjust_credits` requires `app.is_platform_admin(p_admin)`. Today it **trusts the caller-supplied admin id and does not check MFA (`aal`)**, which is finding **N10**. Until N10 is closed it may be run only through server-side tooling in test mode. **This mechanism does not meet the production platform-admin identity and MFA requirements.**

**Credit form (OD-2b; owner decision 2026-12-17: option B).** Production uses a dedicated allowance-restoration mechanism, specified separately (`docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`). The purchased-credit adjustment described in steps 5–9 may be used in development and test mode only. The comparison that informed the decision: The existing adjustment restores the **quantity**, but as **purchased** credits, not as the allowance that was missed. Consequences:
- they do not expire at period end (D60/D62 allowance expiry does not apply);
- they are consumed after allowance credits (D59) and survive cancellation;
- a later refund (D6) or dispute (D8) of the original payment does not void or hold them automatically, because non-standard payments void nothing (3700). Staff must reverse them with a negative adjustment, which cannot take the balance below zero;
- `paid_through` is not extended, so for that period the subscription is still treated as unpaid for allowance purposes; the next regular invoice extends it normally;
- for accounting, these are purchased-type credits (A2 vouchers).

The alternative, a dedicated allowance-restoration function that grants the missed allowance through the normal allowance path with the correct expiry and D6/D8 links, is a **new function and new architecture**. It would need its own specification and owner approval and is not part of this specification.

---

## 10. Credit and billing integrity

### 10.1 Invariants (unchanged architecture)

| Protected item | How 7.4b preserves it |
|---|---|
| D59 consumption order, D60 expiry | No change to consumption, `hold_credit`, lots or expiry. A downgrade lowers only **future** grants |
| Lot sources and triggers, LOT_DRIFT (7.1) | No write to lots, allowances or the ledger outside the existing functions. Acceptance writes `subscriptions` terms columns and `subscription_terms` only |
| Append-only ledger | No new ledger entry type. No grant outside `allocate_current_allowance` |
| Purchased pool, signup credits | Untouched. `signup_credits` and `credit_rollover` stay off |
| Billing calendar | Unchanged: monthly from the stored anchor; the anchor is preserved [P14] and checked (step 8) |
| No new credit source | None added. Upgrades grant nothing until the new period's paid regular invoice |
| No credit before payment | `paid_through` gate unchanged |
| Price-link guard (3600), catalogue terms guard (3500) | `credit_products` never written |
| 7.4a protections | Body unchanged except the acceptance call (S-1); unmatched changes are held as before |
| D6 / D8 | Bodies unchanged except the credit-free P12 hook (S-2) |

### 10.2 Worked credit sequences

**Monthly upgrade (Starter → Business), anchor the 17th:**
- the period that ends 17 Jan was granted 5 (Starter);
- at 17 Jan the transition is accepted;
- the £14 invoice for 17 Jan–17 Feb is regular → `paid_through` = 17 Feb → period index 1 is granted 40, once;
- the 5 Starter credits expire as before (D60).

**Downgrade (Business → Starter):**
- the current period keeps its 40 credits until its normal expiry (P5, D60);
- the next period grants 5.

**Legacy annual → Starter, anchor 17 Dec 2026:**
- periods 0–11 (monthly) were granted 5 each under the annual terms; `paid_through` = 17 Dec 2027;
- at 17 Dec 2027 the change is accepted (`expected_fields` = `{product, interval}`, because the credits are both 5);
- the first monthly invoice → `paid_through` = 17 Jan 2028 → period index 12 granted 5;
- no period is skipped (index 12 was never granted under the annual terms, because `period_start = paid_through`) and none is doubled (unique index).

**Failed renewal after acceptance:** no grant until paid; no reversion (P6).

---

## 11. Security and RLS

**Authority:**
- **Server action** `requestPlanChange(form)` / `withdrawPlanChange(form)` in `app/(dashboard)/dashboard/_actions/billing.ts`:
  - the organisation comes from `aiActor(form organisation_id, 'admin')`, so membership and role are verified on the server and a client-supplied id alone grants nothing;
  - the target is a **product key** validated against `PRODUCT_KEYS` and the catalogue; prices, schedule ids and boundaries are resolved on the server only, so the customer cannot supply a price or schedule id;
  - nonce: `^[0-9a-f-]{36}$`.
- **SQL:** `begin_plan_change` and `withdraw_plan_change` check the actor's `organisation_members` role (owner or admin; D27) independently. The subscription is bound through `organisations.stripe_customer_id` and the stored `subscriptions` row.
- **Stripe binding:**
  - the schedule is created from the stored `stripe_subscription_id`;
  - the server verifies that the schedule's `customer` equals the organisation's `stripe_customer_id` and its `subscription` equals the stored id before confirming.

**RLS and grants:**
- `plan_change_requests` and `subscription_terms`: RLS enabled.
- `select` for `authenticated` uses `app.has_org_role(organisation_id, 'admin')`, as `payments` and `subscription_changes` do.
- No insert, update or delete grant to `anon` or `authenticated`. Writes only through `security definer` functions executable by `service_role` (existing pattern; SEC-L5: no default PUBLIC EXECUTE).
- Editors and viewers see the current plan through the existing credits summary only.

**Webhooks:**
- signature verification and the live-event refusal are unchanged;
- schedule events go through the same entry point.

**Tamper resistance:**
- immutable request fields (trigger);
- append-only terms history;
- transitions audited in `audit_logs` (append-only, Stage 2 guards).

**Platform admin:**
- `resolve_stalled_plan_change` requires platform admin (same check as `resolve_subscription_change`);
- N10 (admin identity and MFA) stays a production blocker [EXT].

**Cross-organisation:**
- every function compares `p_org` with the subscription's and the request's organisation (FORBIDDEN);
- `observe_subscription` already does [SRC].

---

## 12. Customer experience (credits page, `app/(dashboard)/dashboard/credits/page.tsx`)

A new **Plan** section. Owners and admins see actions; others see the current plan only.

| State | Shown | Actions |
|---|---|---|
| Current plan | Plan name, credits per month, renewal date (`current_period_end`) | "Change plan" (if eligible) |
| Available plans | Sellable monthly tiers with price and monthly credits; note that the change starts at renewal, there is no partial charge, and credit packs are available now (P4) | Select → confirm |
| Confirm | "From {current} to {target} on {effective date}"; no proration; current credits unchanged (P5); **legacy:** irreversibility confirmation checkbox (P10, wording D30 [EXT]) | Confirm |
| Pending (`pending`) | "Processing your request…" | none |
| Requested (`open`) | "Requested: {target} from {date}." **The current plan stays shown as active** | Replace, Withdraw (until cutoff) |
| After cutoff | "Changes close one hour before renewal; this request will take effect on {date}" | none |
| Change accepted (`applied`) | New plan shown as current; history line "Changed from {from} on {date}" | — |
| Withdrawn | Reason in plain words: by you / cancellation scheduled / refund / dispute / billing change | Request again (if eligible) |
| Refused | Inline message per refusal code (§7.1) | — |
| Cancellation scheduled | Existing banner; "Plan changes are unavailable while cancellation is scheduled" | Portal (existing) |
| Payment failed | Existing failed-renewal message; the accepted plan is shown with "payment due" | Portal (existing) |
| Reconciling (`stalled`, deferral, or release pending after acceptance) | "Your plan change is being confirmed with our payment provider". After acceptance the new plan is shown as current; further changes stay unavailable until the release is confirmed (§4.6) | none |
| Switch `plan_changes` off (§6.5) | Current plan only; no plan-change controls are rendered | none |

**Rule:** a requested plan is never displayed as active. Only `subscriptions.credit_product_id`, which changes solely on acceptance, drives "current plan".

---

## 13. Notification requirements

**Policy identifiers.**
- **D78** (proposed; awaiting owner decision): the general billing and subscription lifecycle notification policy (register). Customer plan-change e-mails depend on D78.
- **D73** keeps its original scope: the "credits expiring" reminder only (`docs/reviews/milestone-7-commercial-billing-proposal.md` line 885). It is **not** a dependency of Stage 7.4b. The Stage 7.0 report's proposal to broaden D73 to all billing notifications was never approved and is withdrawn in favour of D78.

All wording depends on D30, D31 and D78 [EXT]. All sends use test transports only. Customer e-mail delivery is **not** enabled by this specification.

| Event | Audience | Trigger | Idempotency key |
|---|---|---|---|
| `plan_change_requested` | Customer (billing contacts) | `confirm_plan_change` | `request:<id>` |
| `plan_change_replaced` | Customer | Superseded by a new confirm | `request:<old_id>` |
| `plan_change_withdrawn` | Customer | Any withdrawal (reason in payload) | `request:<id>` |
| `plan_change_applied` | Customer | Acceptance | `request:<id>` |
| `plan_change_failed` | Customer | `fail_plan_change` | `request:<id>` |
| `billing_review_alert` (existing) | Staff | Mismatch, stalled, foreign schedule, dead release job | existing |

**[OD-3]:**
- Customer e-mails are implemented as templates but **sent to customers only once D78 is approved** (and, for live delivery, D31).
- Until then, the in-app state (§12) is the customer's record, and staff alerts are sent.
- This applies P12's "notice follows once the notification policy is approved" consistently; in P12 that policy is written as D73, corrected to D78.
- **Delivery-failure rule:** no billing state depends on e-mail delivery. Failed `billing_email` jobs retry and dead-letter under the existing job rules, and staff are alerted; the in-app state stays authoritative.

---

## 14. Test matrix (minimum; existing patterns: `tests/integration/db/*`, `tests/support/fake-stripe.ts`, `tests/migration/*`, `tests/unit/*`)

`fake-stripe.ts` gains schedules: create from subscription, update phases, release, a boundary transition with configurable event order, and `cancel_at`.

| # | Test | Expected |
|---|---|---|
| T-1 | Subscription update before the renewal invoice | Accepted on the update; invoice regular; new credits once. **H-1:** after the observation, the stored `credit_product_id`, `interval` and `credits_per_period` equal the request's target; the `terms` returned by `observe_subscription` equal the target; a second observation and the invoice's observation leave them unchanged (no revert by the synced path) |
| T-2 | Invoice before the subscription update | Accepted inside the invoice's observation; regular; update is a no-op |
| T-2b | Target price reported, period not yet advanced (`in_transition`) | Invoice deferred (500); no payment row; next delivery regular |
| T-3 | Correct schedule id and boundary | Accepted; terms row `plan_change` at `effective_at`. **H-1:** stored terms, the returned terms and the latest terms row all equal the target, inside the same transaction and after commit |
| T-4 | Wrong schedule id (Dashboard-made schedule to the same price) | Mismatch → 7.4a change, review, held; request untouched → stalled after 24 h |
| T-5 | Wrong target price (our schedule edited) | Mismatch as T-4 |
| T-6 | Anchor changed | Mismatch; 7.4a anchor change recorded |
| T-7 | Delayed old-period invoice after acceptance | Regular against old terms; no grant; `paid_through` not shortened |
| T-8 | Monthly → monthly upgrade and downgrade | Credits per §10.2; D60 expiry unchanged |
| T-9 | Legacy annual → monthly (and legacy £2 monthly → tier) | Interval accepted only with a request; index 12 granted once; annual invoice regular |
| T-10 | Duplicate schedule events (×5, concurrent) | One transition, one audit |
| T-11 | Duplicate subscription events and 10 concurrent observes at the boundary | One acceptance, one terms row |
| T-12 | Portal cancellation before the transition (`released` then `updated` with `cancel_at`, and reversed order) | Request withdrawn once (`schedule_released` / `schedule_detached`); cancellation stored |
| T-13 | Normal schedule completion (`released` one period after the transition) | No withdrawal; `stripe_released_at` set |
| T-14 | Cancel → reactivate → cancel | No request restored; flags follow Stripe; a new request is allowed after reactivation |
| T-15 | Release job fails; schedule still attached in phase 2 | Request stays `applied`; new request refused `PROCESSING`; staff alert; a later `released` event or reconciliation sets `stripe_released_at` and unblocks; no terms, payment, allowance or ledger change |
| T-16 | Full refund and lost dispute of the current period with an open request | Request withdrawn; release job enqueued; D6/D8 credit effects identical to today |
| T-16b | Partial refund / won dispute / refund of an older period | Request untouched |
| T-17 | Failed renewal after acceptance, then paid | No grant until paid; then the new quantity once |
| T-18 | Missed webhooks; R-opt and reconciliation only (including the step E path) | Accepted and classified correctly |
| T-19 | Concurrent replace and withdraw; two concurrent requests; replace, replace again | One `pending` at a time; supersession correct; exactly one current owner per schedule at every point, with contiguous closed intervals on superseded requests; a superseded request named in an event or metadata changes nothing; no second schedule created; no orphan schedule (fake verifies) |
| T-20 | Isolation: viewer/editor refused; another organisation's request, subscription or terms FORBIDDEN; RLS select matrix | As stated |
| T-21 | Request refused: cancellation scheduled (stored flag and live `cancel_at`), 7.4a pending, not active, after cutoff, same plan, retired target, missing legacy confirmation | Codes per §7.1 |
| T-22 | Stripe error on create, on update, and a timeout | `failed`; resolver settles `pending`; created schedule released |
| T-23 | **H-1 regression.** Acceptance followed by the synced path in one `observe_subscription` call, run for an upgrade, a downgrade and legacy annual → monthly | The returned `terms.product_key` is the target, never the old key; stored terms equal the target; no `subscription_changes` row; an injected mismatch between the re-read row and the request (test-only fault) raises and rolls back the acceptance, the terms row and the request transition |
| T-24 | **M-3 switch.** With `plan_changes` off: `begin_plan_change` (create and replace), customer `withdraw_plan_change`, `confirm_plan_change`, and the server actions | All refused with `FEATURE_DISABLED`; the server actions make no Stripe call (fake records none); no request row is created or changed. With the switch off, acceptance, system withdrawals (P12, schedule released), the release job, the sweep and the resolver still work on requests created while it was on; existing rows are unchanged. The 3800 migration leaves the switch off |
| T-25 | **L-4.** `customer.subscription.updated` (with and without `cancel_at`) delivered while the observation is `in_transition` | Event acknowledged (200, `processed`); no subscription, terms, payment, allowance or ledger write; no e-mail queued; a redelivery is a duplicate; a later observation (next event, sweep R or R-opt) stores status and the cancellation flag |
| T-26 | **L-3.** Twelve ticks within one UTC hour, plus two overlapping sweep runs | Exactly one `billing_plan_change_sweep` job per hour key; overlapping runs produce one `stalled` transition and one review per request; a failing run retries and dead-letters under the Stage 4 rules and the next hour still runs |

**Static and migration:**
- **S-1:** `observe_subscription` body identity with 3700 except the allowed blocks; the acceptance block must contain the post-acceptance re-read of `s` and `cur` and the defensive check (§5.1, H-1).
- **S-2:** refund and dispute bodies identical except the P12 hook.
- **S-3:** the stored terms equal the latest terms row for all subscriptions after every test, and in particular after every acceptance (H-1: no later statement in the same transaction reverts them).
- **S-4:** no function grants EXECUTE to customer roles.
- **S-5 (M-1):** for each of `observe_subscription`, `record_invoice_paid`, `record_invoice_non_standard` and `record_payment_failed`, `pg_proc` holds exactly one function in schema `public`, and its argument list equals the 3800 signature in §6.3a.
- **S-6 (M-1):** for those four functions, for every new 3800 function and for the same-signature functions changed by 3800, the EXECUTE permission check in §6.3a passes: no `PUBLIC` EXECUTE entry in the ACL (`aclexplode(coalesce(proacl, acldefault('f', proowner)))`, grantee OID 0); `has_function_privilege` false for `anon` and `authenticated`; `has_function_privilege` true for `service_role`. S-6 fails if any forbidden privilege is present or the required one is absent. Same-signature functions changed by 3800 keep their pre-3800 grants.
- **M-1:** precondition, postcondition and backfill of `initial` terms rows.
- **M-2:** rollback refused once a request or a `plan_change` terms row exists; before use, rollback restores the exact pre-3800 signatures, bodies and grants (S-5 and S-6 run against the 3700 signatures afterwards), removes the `plan_changes` switch row, and leaves no 3800 overload.
- **P-1:** the D-R3-4 performance regression (22 measurements, both limits), plus one invoice-path measurement (the terms lookup).

**Not in CI:** V1 (§8.7), opt-in and separately authorised.

---

## 15. Implementation sequence

| Step | Content | Depends on | Must ship together |
|---|---|---|---|
| 1 | Migration 3800: tables, guards, RLS, backfill; `subscription_terms_at`; request functions; `try_accept_plan_change`; `observe_subscription` with the acceptance call, the `initial` terms insert and `in_transition`; optional product parameter on the invoice functions; P12 hooks; rollback | — | **Yes: terms history + acceptance + classification-by-period RPC + P12 hooks** (otherwise A3 or P12 regress) |
| 2 | Stripe API methods and `fake-stripe` schedules | — | Independent (can run in parallel with 1) |
| 3 | Webhook: pass `schedule`, step E, reconciliation R, deferral, classification by period | 1, 2 | **Yes, with 1 in the same release** (the invoice path must use the terms RPC as soon as acceptance exists) |
| 4 | Request lifecycle server actions (two-phase, resolver) | 1, 2 | — |
| 5 | Schedule event handlers; jobs (`release`, `resolve`, `sweep`) | 1–3 | — |
| 6 | Credits page Plan section (controls rendered only while `plan_changes` is on, §6.5) | 4 | — |
| 7 | Notification events and templates (test transport; customer sends gated by D78, OD-3) | 4, 5 | — |
| 8 | Tests T-1…T-26, S-1…S-6, M-1, M-2, P-1; docs (`stripe.md`, `schema.md`, `jobs.md` runbook, register) | all | — |
| 9 | V1 test-mode run (separate authorisation), report, independent audit | 8 | — |

**Release gating:**
- Steps 1 and 3 go into one deploy.
- Steps 4–7 may follow, but the request UI (6) must not be enabled before 5. Without the release job, releases after acceptance would never be confirmed, and new requests would stay refused (§4.6 invariant).
- This gating is enforced by the `plan_changes` switch (§6.5), which 3800 creates **off** and which is turned on only by a separate reviewed migration or another explicitly authorised mechanism, after steps 1–5 are deployed and validated.
- Stripe operations in any step need the §8.8 gates; development and CI use the fake only.

---

## 16. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Release in phase 2 behaves unexpectedly [UNV] | V1-a before acceptance; fallback Option B needs an owner decision |
| Stripe transition not atomic (price before period) [UNV] | `in_transition` deferral; no 7.4a record; retry |
| A legitimate change falls outside the deferral window | Stalled request + staff review; remedy OD-2; never silent |
| A schedule we did not create (Dashboard) | Foreign-schedule review; acceptance fails at step 4 |
| Two requests claim one schedule during replacement, or a superseded request acts on it | Single current owner by partial unique index; transfer inside `confirm_plan_change` (old interval closed before the new opens); the guard forbids regaining ownership; every handler and job acts only on the current owner (§6.1, §8.4) |
| Webhook endpoint missing schedule events | Reconciliation R through subscription events and the hourly sweep |
| Release after acceptance fails or is delayed | Fail-closed: new requests refused (`PROCESSING`) until confirmed; staff alert; confirmed by reconciliation, a `released` event or staff; history unchanged (§4.6 invariant) |
| A refund in the window before the release job runs | The request is withdrawn in the same transaction; if Stripe still transitions, the change is unmatched → 7.4a hold and review |
| Anchors on days 29–31 / 29 Feb on the annual → monthly path | V1-e; existing calendar functions unchanged |
| Performance | One indexed lookup when a difference exists; one terms lookup per invoice; P-1 |
| Rollback after use | Refused once requests or `plan_change` terms exist (as 3700) |
| Acceptance undone by a later statement in the same call (H-1) | Post-acceptance re-read and defensive check (§5.1); S-1, S-3, T-1, T-3, T-23 |
| Obsolete overload keeps an old body or grant (M-1) | Explicit drop, single create, re-grant and post-condition (§6.3a); S-5, S-6, M-2 |
| Requests reachable before the release and recovery jobs exist (M-3) | Switch `plan_changes` off by default and enforced in the database (§6.5); T-24 |
| Customer confusion: the portal drops a change silently | In-app state immediately; e-mail after D78 (and D31 for live delivery) |

---

## 17. External dependencies (not resolved by this specification)

| Item | Effect |
|---|---|
| **D30** legal review | P10 wording, all customer texts (§12, §13), launch |
| **D31** e-mail provider | Live delivery of §13 |
| **D78** general billing and subscription lifecycle notification policy (proposed) | Customer plan-change and lifecycle e-mails (OD-3, OD-7) |
| **D73** credits-expiring reminder (original scope) | Not a 7.4b dependency; production blocker only for that reminder feature |
| **T1–T10 / A1–A8** accounting and VAT | Before live payments (P13). Specification proceeds without A4–A6 |
| **N10** platform-admin identity and MFA | `resolve_stalled_plan_change` and the OD-2 adjustment (`admin_adjust_credits`), production |
| Live price re-approval, Business benchmarking | Live catalogue |

None of these is marked resolved.

---

## 18. Acceptance criteria (for the future implementation)

1. All of T-1…T-26, S-1…S-6, M-1, M-2 pass locally and in CI on the first attempt. Any failed attempt is disclosed. This includes the H-1 acceptance and returned-terms regressions (T-1, T-3, T-23, S-1, S-3), the M-1 signature and grant checks (S-5, S-6, M-2), the M-3 switch tests (T-24), the L-4 transition test (T-25) and the L-3 scheduling test (T-26).
2. P-1: the D-R3-4 regression passes both limits (≤ 25 % and ≤ 5 ms) for all measurements.
3. No change to lots, ledger types, D59/D60, the D6/D8 bodies (except S-2), `credit_products`, or switches.
4. The rollback refuses after use and restores 3700 before use.
5. V1-a to V1-e pass in a separately authorised Stripe test-mode run, or their failures are reported for an owner decision.
6. An independent audit and owner acceptance.
7. The `plan_changes` switch is off after migration 3800 and in every shared environment until its separate activation is authorised (§6.5).
8. No Stripe operation outside the gates authorised in §8.8.

---

## 19. Decisions requiring owner approval

These are specification-level choices. None reopens P1–P13. **Owner decisions recorded 2026-12-17:** OD-1, OD-2a, OD-3, OD-4, OD-5, OD-6, OD-7 and OD-8 approved as recommended; OD-2b approved as **option B** (dedicated allowance restoration, separate specification `docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`; the purchased-credit adjustment only in development and test mode); D78 scope approved, content open. Implementation, V1 execution and production are **not** authorised.

| # | Decision | Recommendation |
|---|---|---|
| **OD-1** | Schedule lifecycle | **Option A**: release after acceptance (§4.6), subject to V1-a |
| **OD-2a** | Remedy for an invoice classified non-standard despite the safeguards | **No reclassification**; staff follow the §9.5 recovery procedure |
| **OD-2b** | Credit form of that remedy | *As proposed:* development and test mode: the existing purchased-credit adjustment, with the §9.5 consequences; before production the owner chooses between that form and a separately specified allowance-restoration function. **Decided 2026-12-17: option B** (dedicated allowance restoration; `docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`, technical specification Rev. 3.3 approved under R-D4a; implementation R-D4b **not approved**, migration 3900 **not authorised**). The purchased-credit adjustment stays limited to development and test mode |
| **OD-3** | Customer plan-change e-mails before D78 | **In-app state only** for customers until D78; staff alerts immediately (§13) |
| **OD-4** | Meaning of "current billing period" for P12 | A **regular** subscription-invoice payment whose `period_start` equals the subscription's stored `current_period_start`. Non-standard payments do not withdraw |
| **OD-5** | Deferral window for renewal invoices awaiting acceptance | **24 hours** after `effective_at`; then normal classification and a stalled review |
| **OD-6** | Mismatch handling | **Fail closed**: no automatic acceptance; request becomes `stalled`; staff close it after the 7.4a review |
| **OD-7** | `cancellation_scheduled` e-mail key | Change to `subscription:canceled_at` so repeated cancellations notify (customer-facing; sending with D78), subject to V1-d confirming that `canceled_at` changes per cancellation |
| **OD-8** | Verification run V1 (§8.7) | Authorise before Stage 7.4b acceptance (not before implementation) |

**Related policy decision (register):** **D78**, general billing and subscription lifecycle notifications. Until it is approved, the behaviour is in-app status plus staff alerts, with customer e-mail delivery disabled.

**Explicitly not decided here:**
- in-app cancellation (§4.3, future feature);
- annual tiers (D64-B);
- proportional top-ups (P3).

---

## 20. Corrections after the implementation readiness assessment (2026-12-17)

**Origin.** Read-only Stage 7.4b implementation readiness assessment against `0532ea8` (presented in conversation; no file). These corrections are documentation only. They change no approved decision: P1–P13, OD-1 to OD-8, D76 and the accepted 7.4a decisions, the D78 scope, the OD-2b Rev. 3.3 design (with its documentation updates) and R-D1, R-D2, R-D3 and R-D4a are unchanged.

| Finding | Severity | Correction | Sections |
|---|---|---|---|
| H-1 | High | After acceptance, `observe_subscription` re-reads `s` and `cur` and checks them against the request before the synced path, so `sync_subscription` can no longer write the old product key back, and the returned terms are the accepted ones | §5.1, §5.2, §14 (T-1, T-3, T-23, S-1, S-3), §16, §18 |
| M-1 | Medium | Exact drop, single create, revoke and grant, post-condition and rollback for the four functions whose signatures change; new parameters default to null for the deploy window | §5.1, §6.3a, §14 (S-5, S-6, M-2), §16, §18 |
| M-2 | Medium | Status block distinguishes approved decisions, completed corrections, the baseline awaiting approval, and what is not authorised; §19 OD-2b row records the decision without rewriting the proposal | Status block, §19 |
| M-3 | Medium | Switch `plan_changes`, off by default, enforced in the database and the server actions, activated only by a separate reviewed migration or explicitly authorised mechanism; system lifecycle paths stay active | §6.5, §7.1, §12, §14 (T-24), §15, §16, §18 |
| M-4 | Medium | Stripe operations recorded as explicit authorisation gates G-1 to G-5 | §8.4, §8.8, §15, §18 |
| L-3 | Low | Hourly sweep enqueued by the existing five-minute tick with a per-hour idempotency key; no new cron | §8.5, §8.5a, §14 (T-26) |
| L-4 | Low | `in_transition` on a subscription event: acknowledged, nothing written, no e-mail, reconciled by later observation, sweep R and R-opt | §5.2, §8.3, §14 (T-25) |

**Clarification after independent review of `3d197f2` (2026-12-17, documentation only).** The permission verification in §6.3a step 4 and S-6 tested `PUBLIC` with `has_function_privilege`, as if `PUBLIC` were an ordinary role. It is not. The check now reads `PUBLIC` EXECUTE directly from the function ACL (`aclexplode` over `coalesce(proacl, acldefault('f', proowner))`, grantee OID 0). It checks `anon`, `authenticated` and `service_role` with `has_function_privilege`, and fails on any forbidden privilege or a missing `service_role` privilege. The same check applies to the migration post-condition, the rollback post-condition (§6.3a rollback step 5) and S-6. Signatures, grants, revokes, the rollback requirements and the security boundaries are unchanged.

Not changed here: M-5 (OD-2b dependency, below), L-1 (already covered by T-12, T-14 and T-21), L-2 (the pre-existing R5 migration test, tracked separately), L-5 (`listCustomerSchedules` pagination; the implementation pages through results).

**OD-2b dependency (M-5).** Migration 3900 (OD-2b allowance restoration) depends on the accepted 3800 architecture: `subscription_terms`, `app.subscription_terms_at`, `plan_change_requests`, and the 3800 bodies of the refund and dispute functions, against which its static tests S-R1 and S-R2 and test I-29 compare. 3800 contains **nothing** from OD-2b. Any change to the 3800 function bodies after 3800 is accepted may require a re-review of the OD-2b specification before R-D4b can be considered.

**State after these corrections:**
1. Specification corrections: completed.
2. Corrected specification as the implementation baseline: awaiting independent review and owner approval.
3. Stage 7.4b implementation, including migration 3800: **not authorised**.
4. Stripe operations (§8.8, G-1 to G-5): **not authorised**.
5. V1: **not authorised**; mandatory before acceptance (OD-8).
6. Production readiness: **not achieved**. N10 stays a production blocker; D30, D31, D78 content, T1–T10/A1–A8, live price approval, Business benchmarking, O-1 and O-2 stay open. R-D4b stays **not approved** and migration 3900 **not authorised**.

**Points for owner attention (not decided here):**
- **Switch scope for customer withdrawal.** As instructed, customer withdrawal is refused while `plan_changes` is off. If the switch is turned off while requests are open, customers cannot withdraw in the application; their requests still complete at renewal or are withdrawn by a portal cancellation. The alternative, allowing customer withdrawal while off, or having the disabling migration withdraw open requests through the system path, needs an owner decision before the switch is first turned on.
- **N10 and `resolve_stalled_plan_change`.** The specified function takes a caller-supplied administrator id, like `resolve_subscription_change` (3700). This is acceptable for test mode only. Closing N10 needs a different call pattern (identity and MFA level taken from the administrator's own session, not passed by the service role); the choice belongs to the Platform Admin Console work.
- **Defensive-check error code (H-1).** Assigned at implementation; it must not reuse `PL001` or `PL002`.

