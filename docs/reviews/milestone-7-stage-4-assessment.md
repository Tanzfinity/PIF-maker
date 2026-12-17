# Milestone 7, Stage 7.4: technical assessment (read-only)

**Status: assessment only. Stage 7.4 implementation is not authorised.** Nothing was implemented,
migrated, configured or deployed for this document. No Stripe object was read or changed.
Prepared 2026-12-17 after the Stage 7.3c closure (`docs/reviews/milestone-7-stage-3c-closure.md`).

## 0. Summary and recommendation

The roadmap (`milestone-7-commercial-billing-proposal.md` §13) names Stage 7.4 "Plan changes": portal
v2, schedules and an upgrade top-up. Reading the current code shows a more basic dependency first.

**The application already reacts to plan, price and anchor changes made in Stripe, and does so
silently and incorrectly.** Such changes can be made from the Stripe Dashboard, by a mistaken portal
configuration, or by any future switching path. `public.sync_subscription` (0600) overwrites:
- `credit_product_id`;
- `interval`;
- `billing_cycle_anchor`;
- `credits_per_period`.

It does this on every `customer.subscription.*` event, with no record of the change. Allowance
periods are derived from `billing_cycle_anchor` (`app.period_index_at`, monthly). A moved anchor
therefore re-indexes the subscription's periods: it can grant nothing for months, or overlap lots.
A prorated invoice is sent to review **before** it is recorded as a payment. Its charge is then
unknown when a refund or dispute arrives.

**Recommendation (§10):** split Stage 7.4.

- **Stage 7.4a, "subscription change safety" (recommended next; small; needs only D76):**
  - detect and record every product, price, interval or anchor change reported by Stripe;
  - fail closed for anchor changes (review, no grant; D76 option a);
  - record (not grant) payments for prorated or otherwise non-standard subscription invoices, so refunds and disputes stay associated;
  - leave the customer-facing switching path disabled.
- **Stage 7.4b, "plan switching" (D7/D65):** portal v2 or an in-app flow, upgrade top-ups and
  downgrade schedules. This starts only after 7.4a is accepted and the owner has decided D7, D65,
  D76, O2–O6 (§9), with the accounting input T10.

7.4a is a dependency of 7.4b, and is valuable on its own: it closes a present correctness gap that
does not depend on switching being offered.

## 1. Current architecture and reusable functions

| Area | Object (migration or file) | Behaviour today | Reuse for 7.4 |
|---|---|---|---|
| Subscription state | `public.sync_subscription` (0600) | Upsert by `stripe_subscription_id`; **on conflict overwrites** product, interval, anchor, period bounds, cancel flags, `credits_per_period` | Keep as is. Add a change check before it (§4) |
| Period calendar | `app.period_index_at`, `app.period_bounds` (0600) | Monthly periods from `billing_cycle_anchor`, also for legacy annual | Unchanged; the anchor must not move silently |
| Allowance grant | `app.allocate_current_allowance` (3300) | One allowance per `(subscription_id, period_index)` (unique), `granted = credits_per_period` at grant time; only if `paid_through` covers the period | Unchanged in 7.4a. A same-period top-up (7.4b) cannot be a second row under this key (§5) |
| Expiry and consumption | `app.expire_allowances`, `app.hold_credit` (3300); lots and triggers (3100/3300) | Soonest-expiring first across allowances and signup; purchased last; lots written only by triggers | Unchanged |
| Invoices | `applyInvoicePaid` (`lib/payments/webhook.ts`), `public.record_invoice_paid` (1700) | Syncs subscription first. Invoice total must equal the plan price (tax off) or **review before any payment row**. Sets `paid_through` | 7.4a: record non-standard invoices as payments without a grant |
| Failed payments | `applyInvoiceFailed`, `record_payment_failed` | Recorded; no grant; `past_due`; a later paid invoice is recovered | Unchanged |
| Refunds | `record_charge_refund` (1700) by charge | D6: full invoice refund voids that period's allowance; partial → review | Needs the charge on file (7.4a) |
| Disputes | `record_dispute` (1800) by charge | D8 holds and releases | Same |
| Recognition | `product_for_stripe_price` (1700) + price-link guard (3600) | Current linked prices only; links fixed once used | Unchanged |
| Duplicates | `live_subscription_conflict`, D28 | Second live subscription → review, nothing cancelled | Unchanged |
| Portal | `lib/payments/catalog.ts` portal `v1` | `subscription_update: { enabled: false }`; cancel at period end | 7.4b: a new `v2` configuration (v1 left as is) |
| Webhook idempotency | `stripe_events` (1700), B7 storm test | Each event processed once; retries safe | Unchanged; new handlers must be idempotent by Stripe object id |
| Reconciliation | `reconcile_balances`, `reconcile_lots`, daily sweep (2300/2400), `reconcileRecentPayments` | Drift audited, never repaired | Unchanged; prorated invoices currently reappear as unreconciled → reviewed once |
| Permissions | D27 (owners and admins pay), `require_role`, RLS | Enforced in the server action and in SQL | Any switching entry point needs the same |
| Admin | `lib/auth/admin.ts` (`aal2`), `admin_adjust_credits` | N10 open: admin SQL functions trust the passed admin id | No admin write path in 7.4a/7.4b |

## 2. What happens today when a plan changes in Stripe (no code change; traced from source)

| Change made in Stripe | Webhook path | Result | Severity |
|---|---|---|---|
| Upgrade with proration (e.g. Basic → Professional) | `customer.subscription.updated` → `sync_subscription` overwrites product and `credits_per_period` = 20; the prorated `invoice.paid` (amount ≠ 1000) → review | Current period lot stays 10 (no top-up); next period 20. **Proration payment not recorded**; a later refund or dispute of that charge cannot be associated (review) | Medium: money taken, no credits, no payment row |
| Downgrade at period end (schedule) | Price changes at the boundary; renewal invoice at the new price | Next period lot at the lower tier; correct by coincidence. No record of the change | Low |
| Interval change (legacy annual → monthly tier) | Stripe normally resets the anchor; `sync_subscription` overwrites `billing_cycle_anchor` and `interval` | **Period indices are recomputed from the new anchor.** Existing `(subscription, k)` rows collide (`on conflict do nothing`, so the customer gets nothing for those periods) or overlap the old calendar | **High** (D76) |
| Anchor reset (`billing_cycle_anchor = now`) | Same | Same as above | **High** |
| Price that is not ours | `applySubscription` → review | No sync; correct | – |
| Legacy price → tier price | `product_for_stripe_price` recognises both | Treated as an upgrade or downgrade as above; no rule decides it (O3) | Medium |

None of these paths is reachable through the application today: the portal has
`subscription_update` disabled and checkout refuses a second subscription. They are reachable from
the Stripe Dashboard, from a mistaken portal configuration, and from any future switching path.

## 3. Outstanding requirements (by the twelve areas in the instruction)

1. **D7/D65 plan switching:** undecided. D7 is open ("keep disabled for v1" unconfirmed), and D65 is awaiting the owner (recommendation (a): prorate at once and top up on payment, capped at the highest paid tier in the period). Blocks live sales of the tiers.
2. **Upgrades and downgrades:** proposal §7.2. Upgrade takes effect immediately with a top-up lot `max(0, new − already granted for period k)` (§7.3). Downgrade takes effect at period end with existing lots unchanged. Neither is implemented.
3. **Price changes and proration:** proration invoices are not recorded today (§2). `proration_behavior` must be explicit (`always_invoice` for upgrades, none for downgrades). Accounting treatment T10 is open.
4. **Allowance transitions:** the top-up needs a second same-period grant. That needs a schema change (§5) touching the 7.1/7.2 lot triggers (T-L2), so it is the riskiest part.
5. **Period boundaries:** the anchor must never move silently (D76 a). Upgrade top-ups expire with period k's lot. Downgrades apply only from period k+1.
6. **Legacy compatibility:** legacy £2/£18 subscribers keep their price unless they choose to change (D61). Whether a legacy subscriber may switch to a tier, and how an annual prepayment is credited, is undecided (O3).
7. **Failed payments and recovery:** unchanged. A failed prorated upgrade invoice must grant no top-up and must not revert the plan silently. Stripe's `payment_behavior` is undecided (O5).
8. **Refunds, cancellations, disputes:** D6/D8 apply per lot. A refunded upgrade invoice would void the top-up's unused credits (needs an explicit rule, O6). Cancellation is unchanged (at period end).
9. **Reconciliation and idempotency:** each new grant is keyed by Stripe invoice id (`topup:<invoice>`), and each change record by Stripe event or subscription-schedule id. Reconciliation needs to cover the new rows.
10. **Permissions and ownership:** only owners and admins (D27) can open the portal or change plans, enforced in the server action and in SQL. RLS on any new table follows the `subscriptions` pattern (members read, server writes).
11. **Admin Console dependency:** reviews from 7.4a/7.4b need an operator view and resolution path (proposal §9; D74; N10 open). Until then they sit in `audit_logs` (`billing.review_required`), as all billing reviews do today.
12. **Outstanding decisions and launch blockers:** §9 and `docs/billing/stripe.md` §10. These include D7/D65, D76, T1–T10, D30 (legal, including mid-contract changes and cancellation rights), D31 (e-mail), D73 (plan-change notices), live re-approval of the D64-A prices with Business benchmarking, D-R3-5/S10/S11, and N10.

## 4. Proposed Stage 7.4a scope (subscription change safety)

**In scope:**
1. **Change detection.** Before `sync_subscription` overwrites a row, compare the stored product, price, interval and anchor with Stripe's. Done by a new SQL function called from `applySubscription`, under the balance lock.
   - **Product or price change:** record a `subscription_changes` row (old and new product, Stripe event id, detected at) and continue the sync. Future periods use the new tier's credits, as today, but the change is now recorded and reviewed once (`billing.review_required`, reason "plan changed outside the application").
   - **Anchor or interval change (D76 a):** record the change and send it to review. **Do not overwrite the anchor**, and grant nothing for periods the old and new calendars dispute. Status, cancel flags and `paid_through` keep syncing.
2. **Non-standard subscription invoices.** A paid invoice whose total differs from the plan price is recorded as a `payments` row with `credits_granted = 0` and its charge linked, then reviewed once. Today it is reviewed without a payment row. `paid_through` is updated only from a regular cycle invoice. This keeps refunds and disputes associated (D6/D8) without granting anything.
3. **No customer-facing change:** portal v1 unchanged, no switching UI, no new Stripe object.

**Out of scope for 7.4a:** top-ups, portal v2, schedules, notifications (D73), admin resolution UI.

## 5. Database changes

**Stage 7.4a (one migration, forward-only additions):**
- **Table `public.subscription_changes`:**
  - `id`, `organisation_id`, `subscription_id`, `stripe_event_id unique`, `change_kind` (`product`, `interval`, `anchor`);
  - `old_*`/`new_*` values, `detected_at`, `review_status`;
  - RLS: members read their own organisation's rows; writes by the server only;
  - append-only (update and delete refused by trigger, as for `audit_logs`).
- **New `security definer` function** `public.record_subscription_change(…)`: idempotent on the Stripe event id; returns whether the anchor may be synced.
- **New function** `public.record_invoice_unmatched(…)`: inserts the payment row with no grant; idempotent on the invoice id. `record_invoice_paid` is not replaced.
- **No change** to `sync_subscription`, allowance, lot, ledger, refund, dispute or reconciliation functions. The anchor is protected by the caller passing the stored anchor when a change is under review. That needs a small TypeScript change, not a SQL rewrite.

**Stage 7.4b (later, higher risk):** a same-period top-up. Options:
- **(i)** a separate `subscription_topups` lot source with its own lot trigger, outside `(subscription_id, period_index)`;
- **(ii)** widen the allowance key to `(subscription_id, period_index, grant_seq)`.

(i) leaves T-L2 and the 7.1 lot invariants untouched and is recommended. Either needs the full D-R3-4 performance check and LOT_DRIFT tests.

## 6. Stripe changes

- **7.4a:** none. No product, price or portal configuration is created or changed. Tests use the fake Stripe and stripe-mock. An optional, separately authorised test-mode run could change one test subscription's price from the Dashboard to observe real events.
- **7.4b (test mode only):**
  - a new portal configuration `v2` (metadata `v2`; v1 kept) with `subscription_update` limited to the four tier prices;
  - upgrades `always_invoice`;
  - downgrades scheduled at period end;
  - legacy prices excluded unless O3 allows them;
  - never update a subscription server-side while a schedule exists (proposal §6.3 caveat).

## 7. Security controls

- **Admin-only paths:** every new function is `security definer` with an empty `search_path`, and execute is revoked from public, anon and authenticated (tested), as in 3500/3600.
- **RLS on `subscription_changes`:** organisation isolation, with a cross-organisation denial test.
- **Fail closed:** an anchor change never grants, and an unmatched invoice never grants.
- **Idempotency:** every new write is keyed by Stripe event, invoice or schedule id.
- **Change paths:** no server-side subscription update. In 7.4b, plan changes only via a portal session created for owners and admins (D27).
- **Payment data:** no card data or customer e-mail is written to the new tables.
- **No new privileged admin write path while N10 is open.**

## 8. Focused regression tests (7.4a)

**New tests:**
| # | Scenario | Proves |
|---|---|---|
| 1 | Product change via `customer.subscription.updated` (Basic → Professional) | One `subscription_changes` row and one review; current period lot unchanged; next period lot 20; replay of the event changes nothing |
| 2 | Downgrade at the boundary | Change recorded; next lot at the lower tier; no review spam on replays |
| 3 | Anchor change | Recorded and reviewed; stored anchor unchanged; no allowance collision or overlap; status and cancel flags still sync |
| 4 | Interval change (legacy annual → monthly tier price) | Same as 3; legacy monthly allowance unchanged |
| 5 | Prorated `invoice.paid` (amount ≠ plan) | Payment row with 0 credits, charge linked, `paid_through` unchanged, one review |
| 6 | Refund of the prorated charge | Associated with that payment; no credit removed (none granted) |
| 7 | Dispute on the prorated charge | Associated; D8 holds nothing (none granted) |
| 8 | Failed prorated invoice | Recorded failed; no grant; no plan revert |
| 9 | Organisation isolation | Members see only their organisation's changes; customer roles cannot call the new functions |
| 10 | Legacy £2/£18 subscriber with no change | Byte-identical behaviour to today (renewal 5 credits, refunds, disputes) |

**Existing suites:**
- `billing.test.ts` in full (Stage 4 B7, Stage 7.3a/7.3b/7.3c describes);
- `credits.test.ts`, `reconciliation.test.ts`, `rls.test.ts`;
- the Stripe contract test;
- the migration harness for the new migration (apply, rollback, re-apply), plus 7.3a–7.3c;
- static checks (no `create or replace` of existing functions);
- CI once.

**No new performance campaign** is needed for 7.4a: no credit-writing path changes. The 7.4b top-up
needs D-R3-4.

## 9. Decisions requiring owner approval

| ID | Decision | Recommendation | Needed for |
|---|---|---|---|
| O1 | Formal acceptance of Stage 7.3b (its audit raised F2, now resolved) | Owner to confirm | Record keeping; before 7.4b |
| D76 | Billing-anchor and interval changes | **(a)** record and review, never re-base, grant nothing disputed | **7.4a** |
| O2 | Approve the split into 7.4a (change safety) and 7.4b (switching) | Approve | 7.4a |
| D7 | Offer plan switching at all in v1? | Yes, via Stripe portal v2, after 7.4a | 7.4b; live sales of tiers |
| D65 | Proration and upgrade top-up | **(a)** prorate and invoice at once; top-up on payment, capped at the highest paid tier in the period | 7.4b |
| O3 | May legacy £2/£18 subscribers switch to a tier? How is an annual prepayment treated? | Allow monthly legacy → tier as an ordinary upgrade or downgrade. Annual legacy: only at renewal (no mid-term proration) | 7.4b |
| O4 | Downgrade timing | At period end; existing lots keep counts and expiry | 7.4b |
| O5 | Failed upgrade payment | Stripe `payment_behavior = pending_if_incomplete` (plan changes only after payment); no top-up | 7.4b |
| O6 | Refund of an upgrade invoice | Void the unused top-up credits of that invoice only (D6 per lot) | 7.4b |
| T10 | Accounting and revenue treatment of proration | Accountant | 7.4b; live |
| D73 | Plan-change and downgrade-scheduled notices | Templates in test transports only until D31 | 7.4b (notices) |
| D30 | Legal review of mid-contract changes and cancellation rights | Before live | Live |

## 10. Recommendation

**Proceed with Stage 7.4a (subscription change safety) next, subject to O2 and D76.**
- It closes a present correctness gap (§2: silent anchor re-indexing; prorated payments not recorded) without enabling any new customer capability.
- It needs no Stripe change and no credit-function change.
- It is the foundation the plan-switching design depends on.

**Do not start Stage 7.4b (plan switching) yet.** It depends on:
- 7.4a accepted;
- D7, D65, O3–O6 decided;
- T10 accounting input.

Its top-up design touches the lot model and needs the full performance and LOT_DRIFT campaign.
Live sales of the tiers stay blocked until 7.4b, D30, D31, T1–T10 and the live price re-approval
are done.

**Not chosen as next:**
- **Admin Console billing interfaces (7.9, N10).** Important, but larger and broader. 7.4a adds only review records of the kind that already exist. N10 must close before any admin write path.
- **Storage stages (7.5/7.6).** Independent of billing integrity; they need D67–D71.

## 11. Migration and rollback strategy (7.4a)

- **One forward migration:**
  - creates the new table, its RLS and append-only trigger, and the two functions;
  - replaces no existing function;
  - preconditions and postconditions as in 3500/3600 (switches off, recognition unchanged, no customer execute).
- **Rollback:**
  - pre-sale or pre-use only;
  - refuses, before dropping anything, if `subscription_changes` has rows or any payment was recorded by `record_invoice_unmatched`;
  - otherwise drops the new functions, trigger and table;
  - destroys no billing history.
- **Validation:** migration harness clone (apply, refused rollback, permitted rollback, re-apply), as in Stage 7.3c.

## 12. Dependencies, blockers and complexity

| Stage | Depends on | Blocked by | Complexity |
|---|---|---|---|
| 7.4a | 7.3c (accepted) | O2, D76 | **Small–medium.** One migration (1 table, 2 functions, RLS), about 40 lines of webhook TypeScript, about 10 database tests plus harness and static tests. No Stripe change |
| 7.4b | 7.4a accepted | D7, D65, O3–O6, T10 | **Medium–large.** Top-up lot source and lot trigger, portal v2, schedule safety, notices, D-R3-4 performance and LOT_DRIFT campaign, test-mode Stripe run |
| Live sales of the tiers | 7.4b | D30, D31, T1–T10, live price re-approval, N10/admin visibility, D-R3-5/S10/S11 | – |

## 13. Recommended sequence

1. Owner: O1, O2, D76.
2. Stage 7.4a specification, then implementation, audit and acceptance.
3. Owner: D7, D65, O3–O6; accountant: T10.
4. Stage 7.4b specification (top-up lot source first, then portal v2), then implementation, performance campaign, audit and acceptance.
5. Then 7.5–7.10 per the roadmap, with the Admin Console (N10, D74) before any live billing.

## 14. Unchanged by this assessment

- **Approved commercial decisions:**
  - Free £0 with three conditional signup credits;
  - Starter £5 / 5, Basic £7 / 10, Professional £10 / 20, Business £14 / 40, with the same features in every tier;
  - packs unchanged;
  - annual billing deferred;
  - legacy £2/£18 recognition and renewals kept;
  - no customer repriced, moved or cancelled.
- **Switches:** `credit_rollover` and `signup_credits` off. AI disabled. PDF restrictions unchanged.
- **ADR 0006** stays **Proposed**.
- **No code, migration, database state, Stripe object or configuration changed.**
