# Milestone 7, Stage 7.4b: commercial decisions assessment (plan switching)

**Status: ASSESSMENT, WITH OWNER DECISIONS RECORDED.** P1–P13 were approved by the owner on 2026-12-17 (§15). **P14 is not approved. Stage 7.4b implementation is not authorised.** The assessment text in §1–§14 is kept as written; statements there that a decision is "not approved" describe its state when it was written (commit `b77f1b9`).

- Prepared on 2026-12-17, after the owner accepted and closed Stage 7.4a (commit `e466b95`).
- Nothing was implemented, migrated, configured or deployed for this document.
- No Stripe API was called. No subscription, balance or feature switch was changed.
- Every recommendation is the assessor's, and awaits the owner. Matters marked **Accountant** or **Legal** need external confirmation; no such confirmation is assumed.

**Labels used throughout:**

| Label | Meaning |
|---|---|
| **[Implemented]** | Behaviour of the code on branch `claude/trusting-newton-z6kose` at migration 3700, verified from source |
| **[Approved]** | An owner decision already recorded in `docs/decisions/0001-open-decisions.md` |
| **[Proposed]** | A recommendation of this assessment. Not approved |
| **[Owner]** | An owner decision is required |
| **[Accountant]** / **[Legal]** | External confirmation is required |

---

## 1. Executive summary

**Problem.** Customers cannot change plan today **[Implemented]**:
- the portal configuration `v1` has `subscription_update.enabled = false`;
- checkout refuses a second subscription (D28).

A plan change made in Stripe by any other route is detected by Stage 7.4a, held, and sent to staff
review. No credits are granted until staff act, and a product change can only be reverted or ended,
never accepted. Live sales of the four tiers are blocked until switching exists (D7/D65,
`docs/billing/stripe.md` §10).

**Central finding.** The earlier recommendation was D65 (a) (`milestone-7-commercial-billing-proposal.md`
§7.3; Stage 7.4 assessment §9): an immediate upgrade with a prorated invoice and a top-up of the
full credit difference, capped at the highest paid tier. **It is not safe with the approved
catalogue.** A full top-up can be bought for a few pence near the end of a period:
- Starter → Business on day 29 of a 30-day period costs about **£0.30** in Stripe proration;
- the top-up gives **35 credits**, about £0.009 a credit, against £1.29 a credit for packs (§7, example E2);
- a downgrade scheduled for the same period end makes it repeatable every month.

The capped top-up also needs a second grant inside one allowance period, which is a new credit-lot
source. It is the riskiest change to the Stage 7.1–7.2 architecture.

**Recommended model [Proposed]: "change at the next renewal".**

1. **Changes take effect at the next renewal (D7, O4).** Upgrades and downgrades between Starter, Basic, Professional and Business take effect at the start of the next billing period. There is **no proration, no mid-period invoice and no top-up (D65)**.
   - The current period keeps its plan, price and credits.
   - The new period is billed at the new tier's list price and granted the new tier's credits.
   - A customer who needs credits now buys a pack, as any customer can today **[Implemented]**.
2. **The change is requested in the application, not in the Stripe portal.**
   - An owner or administrator (D27) requests it. The server records an *authorised change request*, then attaches a Stripe subscription schedule whose second phase starts at the period end.
   - When Stripe reports the new price at that boundary, the 7.4a observation **accepts** the change because it matches the request. Any other difference still goes to 7.4a review.
   - This keeps the 7.4a protection intact. A Dashboard edit or a wrongly configured portal is still held, while the customer's own request is honoured.
3. **Payment failures (O5).** A failed renewal at the new price follows the existing failed-payment path **[Implemented]**: `past_due`, no allowance, recovery grants the current period only. No unpaid credit can be granted, because grants still require `paid_through` to cover the period.
4. **Refunds and disputes (O6).** An "upgrade invoice" is an ordinary renewal invoice at the new tier's list price, so D6 and D8 apply unchanged **[Approved]**: only that period's lot is affected. Proration invoices made outside the application remain 7.4a non-standard payments with no credits.
5. **Legacy subscribers (O3).** They stay on £2/£18 indefinitely unless they choose otherwise (D61 **[Approved]**). A voluntary move to a tier is allowed only at the next renewal: the monthly renewal for `plan_monthly`, the **annual** renewal for `plan_annual`. It needs an explicit confirmation that the legacy price cannot be chosen again. There is no mid-term proration, refund or credit of an annual prepayment.
6. **Accounting (T10).** Every invoice stays a full list-price invoice, so the recommended model adds **no** new proration, credit-note or customer-balance accounting. T10 is still needed for revenue recognition of allowances in general, but it **does not block** the recommended model. It **does block** any immediate-upgrade or proration variant.

**What it changes technically [Proposed, not authorised]:**
- one new append-only table for change requests;
- one acceptance branch in `observe_subscription` (a function 7.4a added, not an original credit function);
- a server action;
- schedule webhook handling;
- tests.

It needs **no** new credit-lot source and no change to `subscription_allowances`, the lot triggers,
consumption, expiry, refunds or disputes.

**Owner decisions required:** §11 lists 14 decisions (P1–P14). None is approved by this document.

---

## 2. Current commercial model (baseline; nothing here is changed)

| Plan | Price per month | Credits | Status |
|---|---:|---:|---|
| Free | £0 | 3 one-time signup credits (12-month expiry, D62/D63; switch `signup_credits` **off**) | **[Approved]**, test mode |
| Starter | £5.00 | 5 | **[Approved]** D64-A, test mode only |
| Basic | £7.00 | 10 | Same |
| Professional | £10.00 | 20 | Same |
| Business | £14.00 | 40 | Same; Business subject to benchmarking before live |
| `plan_monthly` (legacy) | £2.00 | 5 | **[Approved]** D61: retired from sale (`sellable = false`), still recognised |
| `plan_annual` (legacy) | £18.00 a year | 5 per monthly period | Same |

**Credit packs (D64-C [Approved], unchanged):**

| Pack | Price | Per credit |
|---|---:|---:|
| 1 | £1.29 | £1.29 |
| 5 | £6.45 | £1.29 |
| 10 | £12.90 | £1.29 |
| 25 | £32.25 | £1.29 |

**Other constraints:**
- All tiers have the same features; they differ only in credits.
- Annual billing is deferred (D64-B).
- Live prices are not approved.
- Prices are tax-inclusive list prices with `TAX_MODE=off` (ADR 0002).

**Derived per-credit values** (used in §7):

| Tier | £ per included credit | Step up from the tier below | £ per extra credit in that step |
|---|---:|---|---:|
| Starter | 1.00 | – | – |
| Basic | 0.70 | +£2.00 / +5 | 0.40 |
| Professional | 0.50 | +£3.00 / +10 | 0.30 |
| Business | 0.35 | +£4.00 / +20 | 0.20 |

---

## 3. Existing billing architecture and constraints (verified from source)

| Area | Object | Behaviour **[Implemented]** | Relevance to 7.4b |
|---|---|---|---|
| Subscription row | `public.subscriptions`, `sync_subscription` (0600) | Stores product, interval, anchor, `credits_per_period`, `paid_through` | Unchanged |
| Change protection | `observe_subscription` (3700) | Every difference in protected terms (product, price, interval, credits, anchor) is recorded once in `subscription_changes` and held for review. `stored_terms_kept` is allowed only for anchor changes. No credits are granted while a change is pending | **7.4b must add an "authorised change" path here**; otherwise every customer switch is held |
| Period calendar | `app.period_index_at`, `app.period_bounds` (0600) | Monthly periods from `billing_cycle_anchor`, also for legacy annual | The anchor must stay fixed (D76-A **[Approved]**) |
| Allowance grant | `app.allocate_current_allowance` (3300) | One row per `(subscription_id, period_index)` (unique). `granted = credits_per_period` **at grant time**. Only when `paid_through` covers the period start | A change accepted before the next grant gives the new tier's credits with no new mechanism |
| Expiry | `app.expire_allowances` (3300), switch `credit_rollover` **off** | A lot expires at its period end (with rollover on: the end of the next period) | Plan changes do not alter expiry (D60 **[Approved]**) |
| Lots | `credit_grants` (3100) and triggers | One lot per allowance (`unique (allowance_id)`) plus one pooled purchased lot. Lots are written only by triggers | A same-period top-up needs a new lot source (avoided by the recommendation) |
| Consumption | `app.hold_credit` and others | Soonest-expiring first; purchased credits last (D59 **[Approved]**) | Unchanged |
| Invoices | `applyInvoicePaid`, `classifyInvoice`, `record_invoice_paid` (1700/3700) | Regular invoice = one line, the stored product's price and amount, no proration, nothing pending. Anything else is non-standard: recorded, 0 credits, reviewed | A renewal at the accepted new price is "regular" once the change is accepted |
| Failed payments | `applyInvoiceFailed`, `record_payment_failed` | Recorded; `past_due`; no grant; a later payment recovers | Unchanged |
| Refunds | `record_charge_refund`, `void_allowance_for_refund` (D6) | A full invoice refund voids the unused credits of that period's lot; a partial refund goes to review. Non-standard payments void nothing | Unchanged |
| Disputes | `record_dispute`, `app.dispute_hold/release` (D8) | Holds, releases or removes that payment's unused credits | Unchanged |
| Purchased packs | `credits_*`, pooled lot | Available to Free and subscribed organisations; separate from allowances | The answer to "I need credits now" |
| Reconciliation | `reconcileRecentPayments`, R-opt `billing_subscription_check` (3700), `reconcile_balances`, `reconcile_lots` | Re-applies missed invoices and re-observes live subscriptions daily | R-opt applies acceptance too, so a missed schedule event is caught |
| Portal | `lib/payments/catalog.ts` v1 | Cancel at period end; `subscription_update` disabled | **Keep disabled** (§8.2) |
| Permissions | D27 **[Approved]** | Owners and administrators pay and manage billing | Same rule for change requests |
| Notifications | D31 test transports; D73 open | Staff review alerts only for 7.4a | Customer notices for changes need D73 |

**Constraints this assessment must keep:**
- **Stage 7.1/7.2 credit architecture:** lots, triggers, `LOT_DRIFT`, D59, D60; switches off.
- **Stage 7.3a–c catalogue rules:** sellable versus recognised, fixed commercial terms, price-link guard.
- **Stage 7.4a protections:** protected terms, the hold, non-standard invoices, R-opt.

---

## 4. Individual assessments

Each assessment follows the twelve points of the instruction. "Recommended" means **[Proposed]**.

### 4.1 D7: customer plan switching

1. **Problem.** A customer on one tier cannot move to another. The only route today is to cancel and buy a new subscription after the current one ends, which leaves a gap and a new anchor. Live tier sales need a switching path. The register entry for D7 still names "monthly ↔ annual"; with annual deferred (D64-B), D7 now means switching between the four monthly tiers, and to and from Free.

2. **Options.**

| | Option | How |
|---|---|---|
| **S1** | No switching (keep v1) | Cancel at period end, then subscribe again |
| **S2** | Stripe portal v2 with "Switch plan" | Immediate upgrade with proration; downgrade at period end (portal schedule) |
| **S3** | **In-app request, effective at next renewal (recommended)** | The server records the request and attaches a Stripe subscription schedule (phase 2 = new price from the period end). No proration |
| **S4** | In-app immediate upgrade with proration, downgrade at renewal | Server `subscriptions.update` with `proration_behavior = always_invoice` and `payment_behavior = pending_if_incomplete`; downgrade by schedule |

3. **Advantages and disadvantages.**

| | Advantages | Disadvantages |
|---|---|---|
| S1 | Nothing to build | Gap between subscriptions; new anchor; old lots expire (D60); poor experience; not acceptable for live tier sales |
| S2 | Stripe-hosted UI | Portal changes arrive unannounced, just like Dashboard edits, so the 7.4a protection cannot tell a customer's switch from an operator mistake. Upgrades are immediate (D65 problem, §4.2). Downgrades create schedules the application did not create. Portal behaviour is configured, not coded, so it is harder to test |
| **S3** | Every change is authorised by the application before Stripe sees it. Full list-price invoices only. No top-up lot. Fits D60, D76-A and 7.4a without loosening them. Downgrades and upgrades are symmetrical and unexploitable | An upgrade gives more credits only from the next period. The customer must buy a pack for an immediate need. Needs a small in-app UI |
| S4 | Immediate extra credits | Needs a same-period top-up (new lot source), proration accounting (T10), pending-update handling (O5) and an abuse cap (§4.2). Largest risk |

4. **Customer experience.** With S3, the customer sees the following:
   - "Your plan changes to Professional on 10 March 2027. Until then you keep Basic and your 10 credits for this period."
   - They can cancel the request at any time before that date.
   - The 7.3b credits page already lists the catalogue tiers, so the same page can offer "Change plan".
   - Immediate needs are met by packs (£1.29 a credit).

   This is the common pattern for simple credit plans. It is less immediate than S4 for upgrades, but it is predictable.

5. **Revenue.**
   - With S3, revenue per period always equals the list price of that period's tier.
   - An upgrade's extra revenue starts at the next renewal. Nothing is lost to proration credits on downgrades.
   - Customers who need credits now buy packs at £1.29, more than the tier's marginal £0.20–£0.40, so immediate needs are not under-priced.
   - S4 brings the upgrade revenue forward by a few pounds at most (proration), at a large risk (§4.2).

6. **Accounting and VAT.** With S3:
   - no proration lines, no negative lines and no customer credit balance;
   - VAT treatment, under whatever T1–T9 decide, is the same as for a normal renewal.

   S2 and S4 create proration invoices and, on immediate downgrades, customer credit balances. Both need T10 **[Accountant]**.

7. **Stripe.** With S3, the server needs:
   - `subscription_schedules.create({from_subscription})`;
   - `subscription_schedules.update`, with phase 1 the current price until the current period end and phase 2 the new price, monthly;
   - `subscription_schedules.release` or cancellation to withdraw a request.

   **Stripe's guidance [verified from Stripe documentation]:** while a schedule is attached, change the subscription through the schedule, not the Subscriptions API. Store the schedule id; `subscription_schedule.*` events report releases and completions. The portal stays v1 (switching disabled).

   **Not yet verified, so the specification must prove it in test mode:**
   - that phase 2 keeps the billing-cycle anchor for a month-to-month change;
   - how a portal cancellation behaves while a schedule is attached.

8. **Credit ledger and reservations.**
   - No credit function changes.
   - The current lot keeps its count and expiry (D60).
   - The next period's allowance is granted at the new tier's `credits_per_period`, because the change is accepted before the renewal invoice is recorded (fetch-on-event reads the subscription first).
   - Reservations and generation jobs hold credits on existing lots and are untouched.

9. **Security, fraud and abuse.**
   - Only owners and administrators may request a change (D27), checked in the server action and in SQL.
   - A request names a **sellable** tier only; legacy and annual targets are refused.
   - At most one open request per subscription; a new one replaces the old.
   - The request is refused while a 7.4a change is pending, the subscription is not `active`, cancellation is scheduled, or the period ends within a cutoff (P8).
   - Because credits follow paid periods only, repeated switching gains nothing: each period's credits are exactly that period's paid tier.

10. **Edge cases.**

| Case | Handling under S3 |
|---|---|
| Upgrade, then downgrade before the boundary | The second request supersedes the first; one schedule update; only the last target applies |
| Request then cancel request | Schedule released; nothing changes |
| Request, then the customer cancels the subscription | Cancellation wins: the request is withdrawn and the schedule released. Behaviour under the portal's cancel to be verified in test mode |
| Request within minutes of the period end | Refused inside the cutoff (P8) to avoid racing Stripe's renewal; the customer retries after renewal |
| Stripe applies phase 2 but the renewal fails | `past_due`; change accepted; no credits until paid (O5) |
| Schedule event lost | R-opt re-reads the subscription daily, and the invoice path observes first, so the change is accepted when its price appears |
| Stripe reports a different price than requested | Not accepted. 7.4a review, held, as today |
| Renewal invoice recorded before acceptance (unexpected ordering) | The new period would receive the old tier's credits. **Mitigation:** acceptance runs inside the same observation that precedes `record_invoice_paid`. If it still happens, the mismatch is non-standard (price is not the stored product) and goes to review; nothing extra is granted |
| Free → paid | Unchanged: a new subscription via checkout. The signup lot is unaffected |
| Paid → Free | Cancel at period end (portal v1, **[Implemented]**). Lots keep their expiry (D60); purchased credits remain |
| Reactivation after the end | A new subscription with a new anchor (D28 rules); old lots per D60 |
| Undo a scheduled cancellation | Portal v1 behaviour, unchanged. Requests are possible again afterwards |

11. **Recommended:** **S3.** Portal v1 stays as it is.
12. **Owner decision:** P1 (switching model S3) and P2 (in-app request, portal stays v1), §11.

### 4.2 D65: credit top-ups and proration

1. **Problem.** When a customer upgrades, should they receive more credits at once, should they pay at once, and how is double crediting prevented?

2. **Options.**

| | Option | Credits now | Money now |
|---|---|---|---|
| **T0** | **No mid-period change (follows from S3; recommended)** | None; next period at the new tier | None; next renewal at list price |
| T1 | Full top-up, capped (earlier recommendation (a)) | `max(0, new − already granted in period k)` | Stripe proration (`always_invoice`) |
| T2 | Proportional top-up | `floor((new − old) × remaining fraction)`, matched to the prorated charge | Stripe proration |
| T3 | Reset the period (new anchor, full new allowance) | New tier in full | Full new price minus unused credit |

3. **Advantages and disadvantages.**

| | Advantages | Disadvantages |
|---|---|---|
| **T0** | No new lot source. No proration accounting. No abuse. Reuses everything | No immediate extra allowance (packs instead) |
| T1 | Simple to explain | **Exploitable** (§7, E2: 35 credits for £0.30). Needs a second grant per period (new lot source) |
| T2 | Fair; credits track money | Rounding, fraction source, new lot source, T10, refunds per top-up (O6). Small revenue (E3) |
| T3 | One allowance per period | **Conflicts with D76-A** (anchor never moved automatically) and with 7.4a. Discards the current lot's period. Rejected |

4. **Customer experience.**
   - T0: "More credits from your next renewal; buy a pack if you need some now."
   - T2: "You paid £1.50 and received 5 credits now." This is accurate, but rounding produces odd numbers.

5. **Revenue.**
   - T0: none lost; packs at £1.29 cover immediate demand.
   - T1: material leakage (E2).
   - T2: about £0.20–£0.40 per extra credit, below the pack price, but consistent with the tier ladder.

6. **Accounting and VAT.**
   - T0 needs nothing new.
   - T1 and T2 need **[Accountant]** answers:
     - VAT on proration invoices, including the net of a negative "unused time" line and a positive "remaining time" line;
     - the credit note particulars;
     - whether credits sold at variable implied prices change voucher treatment (T2);
     - revenue recognition of a top-up that expires at the period end (T10).

7. **Stripe.**
   - T0 uses schedules (§4.1).
   - T1 and T2 need the following:
     - `proration_behavior = always_invoice`;
     - `payment_behavior = pending_if_incomplete`, so the price changes only after payment **[verified: Stripe applies a pending update only if payment succeeds, and recommends this for upgrades]**;
     - handling of `customer.subscription.pending_update_applied` and of pending-update expiry;
     - classification of the proration invoice as a **top-up invoice**, not as 7.4a non-standard.

8. **Credit ledger and reservations.**
   - T0 changes nothing.
   - T1 and T2 need a top-up lot source outside `(subscription_id, period_index)`: a new table and trigger, or a widened key. Either touches the Stage 7.1 lot invariants (T-L2, `LOT_DRIFT`) and needs the full D-R3-4 and `LOT_DRIFT` campaign. Each top-up lot expires with period k's lot, and each is keyed by invoice id to prevent double grants.
   - **Unused allowance carry-forward:** a plan change never changes carry-forward. With `credit_rollover` off, a lot expires at its period end whatever the plan. If rollover is ever turned on, D60 keeps each lot's expiry.

9. **Abuse.**
   - T1: buy a near-free top-up at the end of each period and schedule the downgrade back (E2).
   - T2: limited to rounding, about 1 credit per change. Needs a rate limit.
   - T0: none.

10. **Edge cases (T1 and T2 only).** Several upgrades in one period, upgrade then downgrade then upgrade, refund of one top-up invoice, pending update expiring, proration invoice paid after the period ended.

11. **Recommended:** **T0.** Keep T2 as a documented later option (a possible "7.4c"), only after T10 and only if customer demand justifies a new lot source. **Reject T1 and T3.**

12. **Owner decision:** P3 (no proration and no top-up; reject T1 and T3) and P4 (packs as the route to immediate credits), §11.

**Double-credit prevention under T0 [Implemented mechanisms, reused]:**
- one allowance per `(subscription_id, period_index)` (unique constraint);
- grants only when `paid_through` covers the period;
- `credits_per_period` read at grant time;
- one change request accepted once (request status plus a unique accepted-request key);
- event idempotency (`stripe_events`) and per-object review rows (7.4a).

### 4.3 O3: legacy subscriber switching

1. **Problem.** About 5 credits a month at £2 (monthly) or £1.50 effective (annual) is cheaper than any tier. D61 **[Approved]** keeps legacy subscribers on their price indefinitely and forbids moving, repricing or cancelling them automatically. Should they be able to move voluntarily, and how is an annual prepayment respected?

2. **Options.**

| | Option |
|---|---|
| L1 | Legacy plans are frozen; no switching at all; leaving means cancelling |
| **L2** | **Voluntary switch to any tier, effective at the next renewal: the monthly renewal for `plan_monthly`, the annual renewal for `plan_annual` (recommended)** |
| L3 | Voluntary switch at any time with proration of the annual prepayment |
| L4 | Migration campaign (offer or nudge) |

3. **Advantages and disadvantages.**
   - L1 is safest but blocks customers who want more credits (Basic and above). They can still buy packs.
   - **L2** respects the prepayment: the annual subscriber keeps 5 credits a month to the end of the paid year. It needs no refund or credit of prepaid value, and it is identical to S3 at a different boundary.
   - L3 needs a refund or credit of the unused annual value (E6: up to £16.50), proration of a yearly price, and T10. Avoid it.
   - L4 is a marketing decision and is out of scope. It could create pressure that D61 meant to avoid.

4. **Customer experience.**
   - **Explicit confirmation:** "Your £2/month plan is no longer sold. If you change, you cannot return to it." The customer must type or tick to confirm.
   - The confirmation shows the new price and credits, and the effective date.
   - For an annual subscriber, the effective date is the end of the paid year.

5. **Revenue.**
   - Every move from a legacy plan is a price increase for the same or more credits: £2 → £5 for 5 credits (Starter), or £7 for 10 (Basic).
   - Because the switch is voluntary, the business gains revenue and the customer gains credits; nothing is forced.
   - Downgrade from a legacy plan does not exist (no lower paid plan); leaving is cancellation.

6. **Accounting and VAT.**
   - Monthly legacy needs nothing new.
   - Annual legacy under L2 needs no partial-year adjustment.
   - The recognition of the annual prepayment month by month is T10 regardless of switching **[Accountant]**.

7. **Stripe.**
   - **Monthly legacy:** the same schedule as S3.
   - **Annual legacy:** phase 2 starts at the end of the annual period, with a monthly tier price. The interval changes from year to month.
   - The anchor day stays the same: the annual term ends on a monthly boundary of the stored anchor. This must be proven in test mode, because 7.4a treats an interval change as protected.

8. **Credit ledger.**
   - **Monthly legacy:** unchanged: 5 a period until the switch, then the tier's credits.
   - **Annual legacy:** `paid_through` already covers 12 monthly periods, each granted 5 at its start. The first tier invoice extends `paid_through` from the annual end.
   - The acceptance path must allow the authorised interval change (year → month) **only** for a recorded legacy-annual request at its term end.

9. **Abuse and safety.**
   - **Accidental repricing:**
     - only an explicit request by an owner or administrator can move a legacy subscriber;
     - nothing is automatic;
     - any legacy price change not matching a request is still held by 7.4a.
   - **Return to a legacy plan:** impossible, because legacy prices are not sellable. The UI must say so before confirmation.

10. **Edge cases.**
   - An annual subscriber requests a switch 11 months early: allowed, effective at the annual end. They can withdraw it at any time before then.
   - A refund of the annual invoice before the switch: D6 applies to the current monthly lot; the request is withdrawn (P12).
   - `cancel_at_period_end` on an annual plan: a request is refused while cancellation is scheduled.

11. **Recommended:** **L2**, with the irreversibility confirmation. No migration campaign.
12. **Owner decision:** P9 (legacy switching L2) and P10 (wording of the irreversibility confirmation, **[Legal]** review), §11.

### 4.4 O4: downgrade timing

1. **Problem.** When does a lower tier take effect, and what happens to credits the customer already has?

2. **Options.**

| | Option |
|---|---|
| **W1** | **At the next renewal (recommended; same as S3)** |
| W2 | Immediately, with a proration credit to the customer's Stripe balance |
| W3 | Immediately, with no money back and the current lot reduced |

3. **Advantages and disadvantages.**
   - **W1:** no money moves backwards; the customer keeps what they paid for; consistent with D60.
   - W2: a customer balance (a liability), proration credit lines, and T10 **[Accountant]**. Credits for the remaining period would have to be cut, which conflicts with D60 ("lots keep their original expiry"; counts are not reduced). Exploitable: upgrade at the end of the period, use the credits, downgrade immediately for a credit.
   - W3: takes paid-for credits away. Customer-hostile and likely unfair **[Legal]**.

4. **Customer experience.** "Your plan changes to Starter on 10 March 2027. You keep your 40 Business credits until then."

5. **Revenue.** W1 keeps the current period's revenue. W2 refunds part of it.

6. **Accounting and VAT.** W1 needs nothing new. W2 needs credit notes and balance accounting.

7. **Stripe.** A schedule phase at the period end. This is also how Stripe's own portal schedules downgrades.

8. **Credit ledger.**
   - **Remaining subscription credits:** keep their count and expiry (D60).
   - **Purchased credits:** never affected by any plan change.
   - **Signup credits:** never affected.
   - **Reservations and generation jobs:** unaffected, because nothing is reduced.

9. **Abuse.** With W1 and T0, repeated changes give nothing: each period's credits match that period's paid tier. A limit on open requests (one per subscription) and on changes per period (P7) stops UI or API churn.

10. **Edge cases.**
   - Downgrade, then upgrade before the boundary: the last request wins.
   - Downgrade requested while a refund or dispute is open on the current period: allowed; D6 and D8 act on the current lot only.

11. **Recommended:** **W1.**
12. **Owner decision:** P5 (downgrades at renewal; current credits kept per D60), §11.

### 4.5 O5: failed upgrade payments

1. **Problem.** No unpaid credit may ever be granted, and a failed payment must not silently flip plans.

2. **Options.**

   **Under T0 (recommended):**
   - **F1:** the first invoice at the new tier is an ordinary renewal; on failure, the existing failed-payment path applies.
   - F2: revert to the old tier on failure (a server-side schedule change). Rejected: it moves money and plan without the customer.

   **Under T1/T2 (not recommended):**
   - F3: `payment_behavior = pending_if_incomplete`: the plan changes only if the proration invoice is paid. A top-up is granted only on `invoice.paid` for that invoice.

3. **F1 behaviour [Implemented path, reused].**
   - `invoice.payment_failed` → `record_payment_failed`; status `past_due`.
   - No allowance: `paid_through` is not extended, so `allocate_current_allowance` grants nothing.
   - The previous period's lot has already expired at its period end (rollover off), so the customer can use purchased credits only.
   - Stripe retries according to its dunning settings.
   - On a later `invoice.paid`, the period containing "now" is granted (no back-grant for missed periods) **[Implemented]**.
   - If Stripe finally cancels, the subscription ends; nothing is owed.
   - **Plan state:** the change has been accepted at the boundary (the customer asked for it), so the stored plan is the new tier even while `past_due`. No credits flow until paid.

4. **Customer experience.**
   - The existing `renewal_failed` e-mail template (D31, test transport) tells the customer what happened.
   - A notice specific to the new tier is D73.

5. **Revenue.** Unchanged from any failed renewal.

6. **Accounting and VAT.** Unchanged.

7. **Stripe.**
   - Dunning settings: retries and the final action (cancel or mark unpaid) are a Stripe account setting **[Owner]**. They already apply to renewals today.
   - Under F3, pending updates expire, and not all attributes or payment methods support them **[verified, Stripe documentation]**, so the specification must confirm support for the tier prices.

8. **Credit ledger.**
   - Grants are keyed by period, and `paid_through` gates every grant.
   - Duplicate `invoice.paid` events are idempotent (`stripe_events`, unique allowance).
   - Reconciliation re-applies a paid invoice whose event was missed.

9. **Abuse.** None: no credit before payment.

10. **Edge cases.** Payment succeeds after the next period has started: the grant is for the current period only, as today. Card replaced in the portal: unchanged.

11. **Recommended:** **F1.** Keep F3 documented for any future T2 variant.
12. **Owner decision:** P6 (failed first payment at a new tier follows the existing failed-renewal path; the plan is not reverted), §11. Stripe dunning settings are an operational setting to confirm before live use.

### 4.6 O6: upgrade invoice refunds

1. **Problem.** A refund must remove only what the refunded money paid for, and never credits from unrelated paid periods or packs.

2. **Options under T0 (recommended).** There is no separate "upgrade invoice". The first invoice at the new tier is a renewal at list price, so the existing D6 and D8 rules apply **[Approved, Implemented]**:

| Event | Effect |
|---|---|
| Full refund of that invoice | Void the **unused** credits of that period's lot only. Consumed credits are not reversed; a shortfall is recorded (D6). `paid_through` is truncated to the start of that period, or to the refund time if that is later (existing behaviour) |
| Partial refund | Review (D6) |
| Dispute opened | Hold that payment's unused credits (D8) |
| Dispute won | Credits released |
| Dispute lost | Held credits removed; used credits recorded as a shortfall |
| Earlier periods and their lots | Untouched (C4 protection, 7.4a) |
| Purchased packs | Untouched: separate payments, pooled lot, own D6 rule |
| The plan | Unchanged by a refund. Whether to cancel the subscription after a refund is a staff decision (existing) |

3. **Under T1/T2 (if ever chosen):**
   - a proration invoice would carry its own top-up lot;
   - a full refund voids that top-up's unused credits only (D6 per lot);
   - a partial refund goes to review;
   - a dispute holds that lot.

   Today (7.4a), a proration invoice made outside the application is non-standard with 0 credits; its refund or dispute touches nothing **[Implemented]**.

4. **Customer experience.** As today for renewals.

5. **Revenue.** As today.

6. **Accounting and VAT.** As today **[Accountant]** for refunds in general (T8: credit notes).

7. **Stripe.** No new handling.

8. **Credit ledger.** No change.

9. **Abuse.** Pay for a tier, use the credits, then dispute the charge. D8 recovers unused credits only and records the shortfall. This risk is unchanged from today; it is mitigated operationally (Radar and dispute evidence) **[Owner]**.

10. **Edge cases.**
   - Refund after a downgrade has been scheduled: only the refunded period's lot is affected; the request stands unless staff withdraw it.
   - A refund of the last annual legacy invoice with a pending tier request: D6 on the current lot; the request is withdrawn automatically (P12), to avoid moving a customer who is being refunded.

11. **Recommended:** keep D6 and D8 unchanged; refunds never touch other periods or packs; a pending change request is withdrawn on a full refund of the current period.
12. **Owner decision:** P11 (refunds and disputes per D6/D8 unchanged) and P12 (withdraw an open change request on a full refund or a lost dispute of the current period), §11.

### 4.7 T10: accounting treatment of proration (and of allowances generally)

This section **does not give accounting advice** and invents no approval. It lists what needs an accountant **[Accountant]**.

1. **Problem.** Proration creates mid-period invoices, negative lines, credit notes and possibly customer credit balances. Credits are prepaid entitlements whose revenue recognition (on grant, on use, on expiry) is T10.

2. **Matters requiring confirmation:**

| # | Question | Needed for |
|---|---|---|
| A1 | When is subscription revenue recognised: over the billing period, on credit use, or on expiry of the period's lot? (T10) | Any model, including T0 |
| A2 | Are included credits and pack credits vouchers (single- or multi-purpose), and when is VAT due? (T2) | Any model |
| A3 | Legacy annual £18: monthly recognition, and treatment if a refund occurs mid-term | O3 |
| A4 | Proration invoices: VAT on the net amount, credit-note particulars for the negative line, invoice wording (T8) | **Only T1/T2/W2** |
| A5 | Customer credit balances from immediate downgrades: liability, refund obligation on closure | **Only W2** |
| A6 | Top-up credits sold at variable implied prices (T2): recognition and VAT | **Only T2** |
| A7 | Expired allowance credits: is breakage recognised at expiry? | Any model (with D62 and the rollover switch) |
| A8 | Price increases on a voluntary legacy switch: any invoicing particular | O3 |

3. **How allowances should be represented [Proposed, subject to A1/A2].** In the ledger they already exist per lot, with grant, consumption, expiry, void and hold (`credit_transactions`, `credit_grants`). An accounting export can be built from the ledger without schema change, once A1 is answered.

4. **Policies to avoid until confirmed:**
   - immediate upgrades with proration (T1, T2);
   - immediate downgrades with balance credits (W2);
   - mid-term annual proration (L3);
   - any automatic refund of unused allowance.

5. **Recommended:** adopt T0, W1 and L2. They add no new accounting event type beyond today's full-price invoice, refund and dispute. Obtain A1–A3, A7 and A8 before live payments, as T1–T10 already require. A4–A6 become relevant only if a proration variant is ever proposed.

6. **Owner decision:** P13 (send A1–A8 to the accountant; T0/W1/L2 proceed to specification without waiting for A4–A6), §11.

---

## 5. Comparison of policy options

| Concern | S1 no switching | S2 portal v2 | **S3 in-app at renewal (recommended)** | S4 in-app immediate upgrade |
|---|---|---|---|---|
| Customer can change tier | No (cancel and re-subscribe) | Yes | Yes | Yes |
| Extra credits immediately | – | Yes (T1/T2) | No (packs) | Yes (T1/T2) |
| Mid-period invoices | No | Yes | **No** | Yes |
| New credit-lot source | No | Yes | **No** | Yes |
| 7.4a protection kept intact | Yes | Weakened (cannot tell portal from Dashboard) | **Yes (authorised requests)** | Yes, if the request is recorded first |
| Abuse exposure | None | T1: high | **None** | T1: high; T2: low |
| Accounting complexity | None | High (A4–A6) | **None new** | High |
| Implementation size | None | Medium | **Small–medium** | Large |
| Live tier sales unblocked (with legal and tax) | Weakly | Yes | **Yes** | Yes |

---

## 6. Recommended commercial policy [Proposed; not approved]

1. **Switching.**
   - Owners and administrators can change between Starter, Basic, Professional and Business in the application.
   - The change takes effect at the start of the next billing period.
   - One open request per subscription; it can be changed or withdrawn until a cutoff before the period end.
2. **No proration, no top-up.**
   - Every invoice is a full list-price invoice for one period of one tier.
   - The current period keeps its tier and credits.
   - Immediate needs are met by credit packs, available to every customer.
3. **Downgrades** follow the same rule. Credits already granted keep their count and expiry (D60). Purchased and signup credits are never affected by plan changes.
4. **Free.**
   - Free → paid is a new subscription (as today).
   - Paid → Free is cancellation at the period end (as today).
   - Signup credits are unaffected.
5. **Legacy.**
   - Legacy subscribers keep their price indefinitely.
   - They may voluntarily move to a tier at the next renewal: monthly for £2, the annual renewal for £18.
   - They must first confirm that the legacy plan cannot be chosen again.
   - No migration campaign; no automatic move.
6. **Failed payments** follow the existing renewal path. No credit before payment; no automatic revert.
7. **Refunds and disputes** follow D6/D8 unchanged, per period; a full refund or lost dispute of the current period withdraws a pending change request.
8. **Everything else is held.** Any change Stripe reports that does not match an authorised request is still held and reviewed (7.4a).
9. **Notifications (D73):**
   - in-app display of the scheduled change;
   - customer e-mails for "change requested", "change withdrawn" and "change applied" as templates on test transports until D31.

---

## 7. Worked financial examples (test-mode prices; 30-day period for illustration)

**E1. Upgrade Basic → Professional, requested on day 10 (recommended T0).**
- Current period: paid £7.00; 10 credits; unchanged.
- At renewal: invoice £10.00 (regular); 20 credits.
- If 4 more credits are needed now: 4 × £1.29 = £5.16 in packs (or one 5-pack at £6.45).
- Total for the two periods: £7.00 + £10.00 = £17.00 for 30 subscription credits.

**E2. The capped full top-up (T1) exploited: Starter → Business on day 29 of 30.**
- Stripe proration charge: (£14.00 − £5.00) × 1/30 = **£0.30**.
- T1 top-up: 40 − 5 = **35 credits**, at £0.30 / 35 = **£0.0086 a credit**.
- Downgrade back to Starter scheduled at the period end: the next period costs £5.00.
- **Monthly repeat:** £5.30 for 40 credits, against £14.00 for Business. A loss of £8.70 a month per customer.
- **Pack equivalent of 35 credits:** 35 × £1.29 = £45.15.

**E3. Proportional top-up (T2), for comparison.**
- **Basic → Professional on day 15:**
  - proration (£10.00 − £7.00) × 15/30 = £1.50;
  - top-up floor(10 × 15/30) = 5 credits, £0.30 a credit (the tier step's marginal rate).
- **Starter → Business on day 29:**
  - £0.30;
  - floor(35 × 1/30) = floor(1.17) = **1 credit**, £0.30 a credit.
  - Fair, but it needs a new lot source and T10 for a few pounds of revenue.

**E4. Downgrade Business → Starter, requested on day 5 (W1).**
- The current 40 credits remain until the period end (rollover off: they expire then; D60 unchanged).
- Next period: £5.00, 5 credits.
- No refund and no balance credit.

**E5. Legacy monthly £2 → Basic (L2).**
- Requested mid-period: the current period keeps 5 credits at £2.
- From the renewal: £7.00 for 10 credits.
- The £2 plan cannot be chosen again: an increase of £5.00 a month for 5 more credits, accepted explicitly.

**E6. Legacy annual £18 paid on 10 March 2027; switch to Starter requested on 20 July 2027 (L2).**
- 10 March 2027 – 10 March 2028: 12 monthly periods of 5 credits = 60 credits, all paid.
- The switch takes effect on 10 March 2028: £5.00 a month, 5 credits. Same credits, higher price; the customer must confirm.
- Unused prepaid value on 20 July: about 7.7 months × £1.50 = £11.55. It is **not** refunded or credited under L2, because the customer keeps the full year's monthly credits.
- Under L3 (rejected), it would have to be credited, which needs T10.

**E7. Full refund of the first Professional invoice (after E1) with 6 credits used.**
- That period's lot: 20 granted, 6 consumed. 14 unused are voided; the 6 are recorded as a shortfall, not reversed (D6).
- The earlier Basic periods and any purchased pack: untouched.
- `paid_through`: truncated to the later of that period's start and the refund time (existing behaviour).
- An open change request: withdrawn (P12).

**E8. Failed first payment at the new tier (after E1).**
- Invoice £10.00 fails; status `past_due`; no lot for the new period.
- The Basic lot expired at its period end (rollover off).
- The customer can generate with purchased credits only.
- Paid on retry on day 6: the lot for the current period (20 credits, the same period) is granted, no back-grant beyond it.
- Never paid: Stripe ends the subscription per dunning; no credit was granted.

**E9. Upgrade then downgrade inside one period (S3).**
- Day 3: Starter → Business requested.
- Day 20: Business → Basic requested; it supersedes the first request.
- At renewal: Basic £7.00, 10 credits.
- Credits in the current period: 5 (Starter), unchanged. No money moved mid-period.

---

## 8. Cross-decision consistency assessment

### 8.1 Checked interactions

| Area | Recommendation | Consistent with | Conflict? |
|---|---|---|---|
| Subscription lifecycle | Changes at period boundaries only | Cancellation at the period end (v1), D28, reactivation as a new subscription | None. A scheduled cancellation and a change request are mutually exclusive (P7) |
| Stripe invoices | Only full list-price renewals at the stored, or accepted, tier | 7.4a `classifyInvoice` (regular) | None, provided acceptance precedes `record_invoice_paid` (same observation) |
| Allowance periods | Monthly periods from the unchanged anchor | D76-A | **To verify in test mode:** a schedule phase at the period end keeps the anchor (monthly → monthly; annual → monthly at the term end) |
| Lots and expiry | No new lot source; D59 and D60 unchanged | Stage 7.1/7.2 | None |
| Rollover (off) | Unaffected | `credit_rollover` off | If turned on later, D60 keeps lot expiry; no conflict |
| Purchased packs | The route to immediate credits | D64-C, D6 | None |
| Refunds and disputes | D6/D8 per period | 7.4a C4 protection | None. P12 adds a request withdrawal |
| Failed payments | Existing path | `record_payment_failed` | None |
| Reconciliation | R-opt and invoice reconciliation apply acceptance too | 3700 | None |
| Legacy | L2 at the next (annual) renewal | D61 | The interval change for annual must be accepted only for a recorded request (7.4a protects interval) |
| Notifications | Templates on test transports | D31, D73 | D73 must be decided for live use |
| Audit | Request, withdrawal, acceptance audited; held changes reviewed | 7.4a audit actions | None |

### 8.2 Conflicts found and how the recommendation resolves them

1. **Earlier D65 (a) versus the catalogue.** The capped full top-up is exploitable (E2). Resolved by T0.
2. **Portal v2 versus 7.4a.** A portal switch is indistinguishable from an unauthorised Dashboard change, so either every customer switch is held (unusable) or 7.4a must accept unannounced changes (weakens it). Resolved by in-app requests recorded **before** Stripe is changed; portal v1 is kept.
3. **D60 versus immediate downgrades.** D60 forbids reducing existing lots; an immediate downgrade would have to. Resolved by W1.
4. **D76-A versus anchor resets (T3).** Resolved by rejecting T3.
5. **Annual legacy interval versus 7.4a.** Resolved by limiting the authorised interval change to recorded legacy-annual requests at the term end.

**Open dependency:** two Stripe behaviours (the anchor under a schedule phase, and portal cancellation with a schedule) must be confirmed in a separately authorised test-mode run before the specification is finalised.

---

## 9. Technical implementation implications (for a later specification; nothing here is authorised)

**Reused unchanged:**
- `sync_subscription`;
- `allocate_current_allowance`, `ensure_allowance_locked`, `expire_allowances`;
- lots and triggers;
- `hold_credit` and consumption;
- `record_invoice_paid`, `record_invoice_non_standard`;
- refunds (`void_allowance_for_refund`) and disputes;
- `record_payment_failed`;
- packs and checkout;
- R-opt, reconciliation, portal v1.

**Database (one forward migration, guarded rollback, as in 3700) [Proposed]:**
- **Table `subscription_change_requests`.** Request rows and status events, append-only like `subscription_changes`:
  - organisation, subscription, from and to product, effective-at (the stored period end), requested by;
  - Stripe schedule id;
  - status: requested, superseded, withdrawn, applied, failed;
  - RLS: organisation members read; admin-only details as for `payments`.
- **Request function** (`security definer`, owners and administrators per D27). It checks:
  - the target is a sellable monthly tier and differs from the current one;
  - the subscription is `active`;
  - no cancellation is scheduled and no 7.4a change is pending;
  - the period does not end within the cutoff;
  - one open request per subscription.
- **Withdraw function**, and automatic withdrawal on a full refund or lost dispute of the current period (P12). That is a branch in the refund and dispute paths; it is the only touch to them, and it writes no credit.
- **An acceptance branch in `observe_subscription`.** A reported difference is accepted when:
  - an open request exists;
  - the reported price is the request's target;
  - Stripe's current period starts at or after the request's effective-at;
  - the anchor is unchanged.

  Accepting it writes `credit_product_id` and `credits_per_period` (and `interval` for a legacy-annual request) and marks the request applied, with an audit entry `billing.subscription_change_applied`. Anything else follows the 7.4a path unchanged. Static tests must show the 7.4a body is unchanged except for that branch.

**Application [Proposed]:**
- A server action with D27 checks (server and SQL). It records the request first, then creates or updates the schedule with an idempotency key derived from the request id. On a Stripe error the request is marked failed and nothing is applied.
- Webhooks: `subscription_schedule.released`, `.canceled`, `.completed`, `.updated` are recorded and reconcile request status. No credit effect.
- A UI on the credits page: "Change plan", the pending change, withdraw, and the legacy irreversibility confirmation.
- Notification templates (test transports).

**Tests [Proposed]:**
- upgrade and downgrade at the boundary;
- grant of the new credits exactly once;
- superseded and withdrawn requests;
- the cutoff;
- an unmatched price → 7.4a review;
- legacy monthly and annual (interval change accepted only with a request);
- a failed first invoice;
- refund and dispute with request withdrawal;
- replays and concurrency;
- R-opt acceptance after a lost event;
- RLS and permissions (viewers and editors refused);
- static body-identity checks;
- the migration harness, rollback refusal and D-R3-4 regression;
- a stripe-mock contract for schedules;
- **a separately authorised test-mode run proving the anchor and portal-cancellation behaviour**.

**Migration and rollback risks.**
- **Low.** One new table and three or four functions; one branch in `observe_subscription` and one each in refund and dispute.
- The rollback must refuse once any request exists.

**Performance.**
- One indexed lookup in `observe_subscription` only when a difference exists.
- No change on consumption, hold or grant paths.
- D-R3-4 is rerun as regression.

---

## 10. Accounting and legal questions requiring external confirmation

**[Accountant]:** A1–A8 (§4.7), within T1–T10 (`docs/billing/tax-questions.md`). Before live payments: A1, A2, A3, A7, A8. Only if a proration variant is ever chosen: A4–A6.

**[Legal] (within D30, before live payments):**

| # | Question |
|---|---|
| G1 | Is a customer-requested change to a higher-priced tier a new contract or a variation, and does it trigger a new 14-day cancellation right or waiver (UK CCRs, EU CRD)? |
| G2 | Disclosure and consent wording for a change taking effect at the next renewal, including the effective date and the new price |
| G3 | Legacy irreversibility confirmation: is it fair and sufficient? Must the legacy price be honoured if the customer withdraws within any cooling-off period? |
| G4 | The DMCC Act 2024 subscription regime: notices before renewal at a new price, and ease of cancellation |
| G5 | Withdrawal of a pending change request on refund or dispute (P12): customer notice wording |
| G6 | Credit expiry and the "no proration" disclosure: is it fair to keep the current tier until renewal? |

---

## 11. Exact owner decisions required (none is approved by this document)

| # | Decision | Recommendation | Alternatives | Resolves |
|---|---|---|---|---|
| **P1** | Plan switching model | **S3:** change at the next renewal, upgrades and downgrades alike | S1 none; S2 portal v2; S4 immediate upgrade | D7 |
| **P2** | Where changes are made | **In the application** (owners and administrators, D27); portal stays v1 (no switching) | Portal v2 | D7 |
| **P3** | Proration and top-ups | **T0:** no proration, no mid-period invoice, no top-up. Reject T1 (capped full top-up, exploitable) and T3 (anchor reset) | T2 proportional (later, after T10) | D65 |
| **P4** | Immediate credit needs | Met by existing credit packs at the approved prices | – | D65 |
| **P5** | Downgrade timing | **W1:** at the next renewal; current credits keep count and expiry (D60) | W2, W3 | O4 |
| **P6** | Failed first payment at a new tier | **F1:** existing failed-renewal path; no credit before payment; no automatic revert | F2 revert | O5 |
| **P7** | Request rules | One open request per subscription; latest replaces earlier; withdraw any time before the cutoff; refused while cancellation is scheduled, a 7.4a change is pending, or the status is not `active` | Other limits | D7 |
| **P8** | Cutoff before the period end | **1 hour** (technical safety against racing the renewal) | 24 hours; none | D7 |
| **P9** | Legacy switching | **L2:** voluntary, to any tier; effective at the next monthly renewal (£2) or the next annual renewal (£18); no mid-term proration; no campaign | L1 frozen; L3 prorated | O3 |
| **P10** | Legacy irreversibility confirmation | Required, explicit, wording subject to G3 | – | O3 |
| **P11** | Refunds and disputes | D6 and D8 unchanged, per period; never touch other periods or packs | – | O6 |
| **P12** | Pending request on refund or dispute | Withdrawn automatically on a full refund or lost dispute of the current period, with audit and notice | Leave in place | O6 |
| **P13** | Accounting questions | Send A1–A8 to the accountant; T0/W1/L2 proceed to specification meanwhile; no proration variant before A4–A6 | Wait for all | T10 |
| **P14** | Test-mode verification run | Authorise a separate Stripe test-mode run (after the `livemode:false` check) to prove the anchor under a schedule phase (monthly and annual → monthly) and portal cancellation with a schedule attached | Skip (the specification would carry the risk) | §8.2 dependency |

**Related, still open and not decided here:**
- D73 (customer notifications; recommended for 7.4b: in-app display plus test-transport templates);
- D30 and D31;
- T1–T10;
- N10 (production blocker for any admin write path);
- live price re-approval and Business benchmarking (D64-A);
- D5/D66 (purchased-credit wording).

---

## 12. Proposed implementation sequence for Stage 7.4b (after approval only)

1. Owner decisions P1–P14 (individually). Accountant questions A1–A8 sent (P13).
2. A separately authorised Stripe test-mode verification run (P14). The `livemode:false` check comes first.
3. The Stage 7.4b specification: the request table, the acceptance branch, the server action, schedule events, UI, notices, tests, rollback. It is specification only, and awaits approval.
4. Implementation, in this order:
   1. reproduce today's behaviour, where a customer change is held;
   2. migration and rollback;
   3. acceptance branch;
   4. server action and schedules;
   5. UI;
   6. tests, regression and D-R3-4;
   7. one CI run;
   8. the report.
5. Independent audit, then owner acceptance.
6. Live sales of the tiers still need D30, D31, T1–T10, live price re-approval, N10/Admin Console and D-R3-5/S10/S11.

---

## 13. Outstanding risks and dependencies

| Risk or dependency | Effect | Mitigation |
|---|---|---|
| A Stripe schedule phase changes the anchor (unverified) | 7.4a would hold every switch, or periods would misalign | P14 test-mode run before the specification is final; acceptance requires an unchanged anchor |
| Portal cancellation while a schedule is attached (unverified) | A request could survive a cancellation | P14; request refused while cancellation is scheduled; schedule events reconcile status |
| Event ordering at the boundary | The new period could get the old credits | Acceptance in the same observation before `record_invoice_paid`; otherwise non-standard review, never extra credits |
| Customer expects immediate credits on upgrade | Support load | Clear UI wording; packs offered alongside |
| Legacy irreversibility complaints | Reputational or legal | P10 confirmation; G3 legal review; no campaign |
| D73/D31 not decided | No live customer notices | Test transports only; live use blocked anyway |
| T10/A1–A8 not answered | Live accounting not ready | Live payments are blocked until T1–T10 anyway |
| N10 open | No admin write path for staff actions | 7.4b adds no admin write path; staff resolution stays the 7.4a SQL runbook |
| R5 pre-existing test failure | None on 7.4b | Tracked separately |

---

## 14. Implementation authorisation status

- **This document is an assessment.** None of P1–P14 is approved. D7, D65, O3, O4, O5, O6 and T10 remain **open**.
- **Stage 7.4b is not authorised.** No specification is prepared, and none will be without a separate request.
- No Stripe call, test-mode run (P14) or portal change is authorised.
- **Unchanged:**
  - application code, migrations, database state, Stripe objects and configuration;
  - prices, credit quantities and the credit-lot architecture;
  - switches `credit_rollover` and `signup_credits` (both **off**);
  - production infrastructure.
- ADR 0006 stays Proposed.

---

## 15. Owner decision record (2026-12-17)

The owner's instruction is "Formal Owner Approval of Stage 7.4b Commercial Decisions", on assessment commit `b77f1b9`. It is a decision record only.

| # | Decision | Status | Owner's wording and precisions |
|---|---|---|---|
| P1 | Switching model | **Approved** | S3: upgrades and downgrades take effect at the next renewal; no immediate plan changes |
| P2 | Where changes happen | **Approved** | Requested inside the application by organisation owners or administrators; Stripe Customer Portal plan switching stays disabled |
| P3 | Proration and top-ups | **Approved** | T0: no mid-period proration, no mid-period invoices for plan changes, no immediate top-ups from plan changes. The capped full top-up and automatic billing-period resets are rejected. Any future proportional top-up needs a separate owner decision and accountant review |
| P4 | Immediate credit needs | **Approved** | The existing credit-pack purchasing system |
| P5 | Downgrade timing | **Approved** | At the next renewal; credits already granted keep their original quantity and expiry (D60) |
| P6 | Failed payment after a plan change | **Approved** | Existing failed-renewal behaviour: no credits before successful payment, no automatic reversion, recovery and reconciliation unchanged |
| P7 | Change request rules | **Approved** | One open request per subscription. The latest valid request supersedes the previous one. Withdrawal is possible before the cutoff. Requests are refused if cancellation is scheduled, a 7.4a change is pending, or the subscription is not active |
| P8 | Cutoff | **Approved** | Requests and withdrawals are permitted until one hour before the current period ends; after that, refused until the next period |
| P9 | Legacy switching | **Approved** | Voluntary: £2 monthly at the next monthly renewal; £18 annual at the next annual renewal. No mid-term proration, refunds or migration campaigns. Legacy terms are unchanged unless the customer voluntarily requests a change |
| P10 | Legacy irreversibility confirmation | **Approved, with a legal qualification** | Explicit customer confirmation before leaving a legacy plan, including that the legacy price cannot be selected again. **The final customer-facing wording remains subject to legal review under D30; this approval is not legal approval of the wording** |
| P11 | Refunds and disputes | **Approved** | D6 and D8 unchanged. Only the relevant period's allowance is affected; other periods are untouched; purchased packs are separate and unaffected by plan changes |
| P12 | Pending request after a refund or dispute | **Approved** | Withdrawn automatically after a full refund, or a lost dispute, of the current billing period. Recorded in the audit history. A customer notice follows once the notification policy (D73) is approved |
| P13 | Accountant review | **Approved** | All of A1–A8 are sent to the accountant. The no-proration model may proceed to technical specification without A4–A6. All applicable accounting and tax questions must be resolved before live payments are authorised. **No accountant answer has been received; nothing here is accountant-approved** |
| P14 | Stripe test-mode verification run | **NOT approved** | Needs a separate explicit owner authorisation. No Stripe API call, subscription schedule, portal configuration, product, price or subscription change, and no test-mode billing experiment |

**Effect on the open decisions:**
- **Resolved as commercial policy:**
  - D7 (P1, P2, P7, P8);
  - D65 (P3, P4);
  - O3 (P9, P10);
  - O4 (P5);
  - O5 (P6);
  - O6 (P11, P12).
- **T10 is not resolved.** Only the consultation is approved (P13).
- **External matters stay open:**
  - legal: D30 with questions G1–G6, D31, D73;
  - accountant: T1–T10, A1–A8.

**Authorisation status:**
- **Stage 7.4b implementation is not authorised.** No application code, migration, database function, database state, Stripe configuration, deployment or feature activation.
- A technical specification is not started; it needs a separate instruction.
- The two Stripe behaviours in §8.2 stay unverified until P14 is authorised.

**Unchanged:**
- switches `credit_rollover` and `signup_credits` (**off**);
- AI disabled;
- final PDF generation disabled;
- Stripe test mode only;
- no production deployment.
