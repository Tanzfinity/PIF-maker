# Milestone 7, Stage 7.3b: commercial catalogue decision assessment (D61, D64)

- **Status:** Assessment complete. **Owner decisions recorded 2026-12-17** (§11). **Stage 7.3b implementation is NOT AUTHORISED.**
- **Date:** 2026-12-17
- **Starting point:** branch `claude/trusting-newton-z6kose` at `cfcb972` (Stage 7.3a closure); working tree clean.
- **ADR 0006:** stays **Proposed**. This document does not change ADR 0006, `docs/decisions/0001-open-decisions.md` or CLAUDE.md.
- **Labels:** [V] verified in the repository; [R] recommendation; [E] estimate that must be confirmed (Stripe, accountant or market data).
- **No implementation was done:**
  - no code, migration, function, permission or switch changed;
  - no Stripe call, hosted operation or deployment;
  - no customer data processed.

---

## 1. Executive recommendation

1. **D61: retire the £2/month and £18/year plans from new sales, but keep them recognised.**
   - Set `sellable = false`; keep `active = true` for as long as any subscription or record refers to them.
   - Any legacy subscriber keeps the old price and 5 credits per period until they cancel (grandfathering).
   - This is the mechanism Stage 7.3a built and tested.
2. **D64: approve the four monthly tiers already proposed in ADR 0006 §3 for test-mode implementation:**

   | Tier | Price | Credits per month |
   |---|---:|---:|
   | Starter | £5 | 5 |
   | Basic | £7 | 10 |
   | Professional | £10 | 20 |
   | Business | £14 | 40 |

   - Keep the four credit packs exactly as they are (£1.29 per credit).
   - The Free route is unchanged: 3 one-time signup credits, already approved (D63).
3. **Do not offer annual billing in the first tier release.** Indicative annual prices are designed (§4.4) so they can be added later without architectural change, after plan switching (D7/D65) and revenue recognition (T10) are settled.
4. **Do not let the tiers go live before Stage 7.4 (plan switching, D7/D65).** Without it, a customer can only change tier by cancelling and waiting for the period to end (§3.6).
5. **The prices are low-risk to approve now and expensive to change only after live launch.** Stage 7.3b runs in Stripe test mode. A price can be replaced before launch with a new test price and one catalogue row. The real commitment is the separate live-launch approval, which also depends on T1–T5 (VAT and B2B pricing) and could force a catalogue change.

---

## 2. Current position [V]

| Item | Current state | Source |
|---|---|---|
| Approved catalogue | £2/month or £18/year, 5 credits per monthly allowance period; packs 1/5/10/25 at £1.29/£6.45/£12.90/£32.25 | CLAUDE.md §3 ("implement exactly"); ADR 0002 §1; migration 1700 rows |
| Annual plan mechanics | Billed yearly; credits granted monthly (12 × 5), never 60 up front | CLAUDE.md §4A; `app.period_bounds`, `app.ensure_allowance_locked` |
| Offered versus recognised | `sellable` gates new checkouts (application check and `record_checkout_session`); `active` keeps a Stripe price recognised by webhooks and reconciliation (`product_for_stripe_price`) | Migration 3400, Stage 7.3a (accepted) |
| Credits per period | Copied from the product into `subscriptions.credits_per_period` by `sync_subscription` | Migration 0600 |
| One live subscription per organisation | A new subscription checkout is refused (`SUBSCRIPTION_EXISTS`) while any subscription is not `canceled`/`incomplete_expired`, including one cancelled at period end | `record_checkout_session` |
| Plan switching | Disabled in the Customer Portal (`subscription_update: { enabled: false }`); cancellation at period end only | `lib/payments/catalog.ts`; D7 open |
| Signup credits | 3 per eligible organisation, once, after e-mail verification; expire 12 months after grant; switch `signup_credits` **off** | D62, D63; Stage 7.2 |
| Rollover | One-period rollover of subscription lots implemented behind `credit_rollover`, **off** | D59, D60; Stage 7.2 |
| Live customers | **None.** Payments have only ever run in Stripe test mode; live keys are refused | `lib/config.ts`; CLAUDE.md §20 |
| Customer-facing prices | Credits page only (no marketing pricing page exists yet); text hard-codes "5 PIF credits every month" | `app/(dashboard)/dashboard/credits/page.tsx` |
| ADR 0006 proposal | Free 3 (one-time), Starter £5/5, Basic £7/10, Professional £10/20, Business £14/40, monthly only; packs unchanged; £10/year storage add-on (D67) | ADR 0006 §3 |

**Consequence of "no live customers".** D61's grandfathering and migration questions are a policy for the future. Today they affect only Stripe **test** subscriptions. No real customer is moved, repriced or notified by any option in this document.

---

## 3. D61: existing £2 and £18 products

### 3.1 Options

| Option | Description | Assessment |
|---|---|---|
| **A (recommended)** | Both plans not sellable, still active (recognised). Legacy subscribers keep their price and 5 credits per period until they cancel | Uses the accepted 7.3a mechanism unchanged. No customer is repriced. Reversible |
| B | Retire, then migrate legacy subscribers to Starter (£5) with advance notice | A price increase for an existing contract: notice, the right to cancel and fairness review (legal L13). No benefit while there are no live customers |
| C | Keep £2/£18 on sale next to the tiers | £2 for 5 credits undercuts Starter (£5 for 5) and every pack. The tiers would not sell, and the ladder would be confusing |
| D | Set `active = false` | **Rejected.** A renewal on an unrecognised price goes to review and grants no credits (`webhook.ts`, "price is not one of our plans"). This breaks paying customers |
| E | Retire monthly only and keep the £18 annual on sale | £18 for 60 credits is £0.30 per credit before fees, below every tier. It contradicts the tier ladder |

### 3.2 What happens under Option A

| Question | Answer |
|---|---|
| Why retire? | The £2 plan nets about £1.44 per month after VAT (if registered) and card fees, for up to 5 PIFs (§4.5). It cannot carry support, rendering, storage and future AI costs. CLAUDE.md §11 already calls the margin thin. It also cannot coexist with a tier ladder (Option C) |
| Existing subscribers | Unaffected: same price, same 5 credits per monthly period, same renewal date, same cancellation rights |
| Existing Stripe price IDs | Must stay recognised: `credit_products.active = true` and `stripe_price_id` kept. `product_for_stripe_price` keeps returning `plan_monthly`/`plan_annual` |
| Renewals | Continue unchanged: `invoice.paid` → `sync_subscription` → allowance lot with `credits_per_period = 5`. Tested in Stage 7.3a (cases 6–8) |
| Credits and allowances | Unchanged. Annual legacy subscribers keep 12 × 5 monthly lots. Rollover, when activated, applies by the same rule as any subscription lot |
| Plan changes or resubscription | No in-place change until D7/D65 (Stage 7.4). A legacy subscriber can buy packs at any time. To move to a tier they cancel and, once the period ends, subscribe to a sellable tier. They **cannot** resubscribe to £2/£18 |
| Cancelled subscriptions | Stay cancelled. Lots keep their original expiry (D60). Purchased and signup credits are unaffected. Documents stay accessible |
| Invoices, payments, reconciliation | Intact. Rows are never deleted. `payments.credit_product_id` keeps pointing at the legacy rows. Reconciliation recognises legacy prices through `active` |
| Reversible? | Yes. `sellable` can be set back to `true` at any time because `active` stays `true` (constraint `sellable ⇒ active`). The retirement is one audited update, not a deletion |
| Checkout sessions open at retirement | Covered by 7.3a: refused before Stripe (R1), refused at recording with the session expired (R2), serialised by the row lock (R3), or completed, credited and flagged once for review (R4) |
| Webhook risks | None new. Recognition does not read `sellable`. Duplicate deliveries stay idempotent |
| Stripe test-account prices | Not archived as part of D61. Archiving (O6) is a later, separate decision. Stripe keeps existing subscriptions on an archived price active, but there is no need to archive before tiers are verified |

### 3.3 Benefits and risks

- **Benefits:**
  - no repricing of any contract;
  - no change to the credit engine;
  - mechanism already tested (R1–R4);
  - reversible.
- **Risks:**
  - legacy and tier subscribers coexist in reports. Mitigation: the product key on each subscription identifies the plan;
  - a legacy subscriber who cancels cannot return to £2. That is the intent, and should be stated in the cancellation wording (L9);
  - no in-place migration path until Stage 7.4.

### 3.4 Exact owner approval required (D61)

> "D61 approved, option A: `plan_monthly` and `plan_annual` stop being offered (`sellable = false`) and stay recognised (`active = true`) while any subscription or record refers to them. Legacy subscribers keep their price and credits until they cancel. No forced migration. No archiving of Stripe test prices as part of this decision."

---

## 4. D64: proposed commercial catalogue

### 4.1 Approved versus proposed

| Element | Status |
|---|---|
| Free route: 3 signup credits, once, 12-month expiry, separate category | **Approved** (D62, D63). Switch off |
| One credit per eligible new final PIF version; drafts, edits, uploads, checks, previews, re-renders free | **Approved** (ADR 0003, 0004, 0005). Not changed |
| Soonest-expiring first; lots keep their expiry on cancellation or downgrade | **Approved** (D59, D60). Not changed |
| Purchased credits separate, no time expiry | **Implemented**. Wording is D5/D66 (open) |
| Packs £1.29 / £6.45 / £12.90 / £32.25 | **Approved** (CLAUDE.md §3). Recommended unchanged |
| Four tier prices and credit amounts | **Proposed** (ADR 0006 §3). **Not approved** |
| Annual tier billing | **Proposed: deferred** |
| Rollover activation | Implemented, off. **Separate owner decision** (§5.2) |
| Storage add-on | D67, **not part of 7.3b** |

### 4.2 Proposed tier catalogue [R]

Every tier has the same functionality: drafts, wizard, uploads, completeness checks, previews, downloads, history, AI within fair use when enabled, standard storage and unlimited team members. Tiers differ **only** in monthly credits. This keeps the offer simple to understand and to support.

| Tier | Monthly price (incl. any VAT) | Annual price | Credits per month | Price per credit | Target customer | Main restrictions | Upgrade trigger |
|---|---:|---|---:|---:|---|---|---|
| Free | £0 | – | 3 once (12-month expiry) | – | Trying the product; very occasional need | No monthly credits; packs only after the 3 | Needs a 4th PIF, or a regular cadence |
| Starter | £5.00 | Deferred (indicative £50) | 5 | £1.00 | One brand, a small range, occasional new versions | 5 per month (10 available with rollover) | Regularly buys packs or needs more than 5 |
| Basic | £7.00 | Deferred (indicative £70) | 10 | £0.70 | Small brand with a growing range | 10 per month | Needs more than 10 per month |
| Professional | £10.00 | Deferred (indicative £100) | 20 | £0.50 | Established brand or small manufacturer with frequent reformulation | 20 per month | Needs more than 20 per month |
| Business | £14.00 | Deferred (indicative £140) | 40 | £0.35 | Consultants, Responsible Person service providers, contract manufacturers managing several brands | 40 per month; no enterprise tier in v1 | More than 40: packs, or a future enterprise offer |

**Credit packs (separate; unchanged; available to every route):**

| Pack | Price | Per credit |
|---:|---:|---:|
| 1 | £1.29 | £1.29 |
| 5 | £6.45 | £1.29 |
| 10 | £12.90 | £1.29 |
| 25 | £32.25 | £1.29 |

### 4.3 Pricing rationale

- **A coherent ladder.** Each step up costs less per additional credit:
  - Starter → Basic: +£2 for +5 credits (£0.40 per extra credit);
  - Basic → Professional: +£3 for +10 (£0.30);
  - Professional → Business: +£4 for +20 (£0.20).

  Upgrading is always better value than staying and buying packs. There is no tier where a customer is better off on the tier below.
- **Packs stay above every tier per credit (£1.29 vs £1.00–£0.35).** This keeps subscriptions attractive for regular use. Packs remain the right answer for occasional use and for Free customers. Starter breaks even against packs at four credits a month (4 × £1.29 = £5.16).
- **An affordable entry point for independent brands.** £5 per month stays in the "small tools" range. Starter at £1.00 per credit is cheaper than a pack, so a small brand is not pushed to Business pricing.
- **Value for consultants.** Business at £0.35 per credit suits people producing many PIF versions for several brands. A PIF is a small fraction of the fee such a customer charges, so this segment is probably less price-sensitive. Business is the most likely tier to be **under-priced** (§4.6).
- **Predictable recurring revenue.** Credits are granted per period, so revenue arrives monthly while usage varies. Rollover (one period, capped at 2× the tier) smooths usage without unbounded liability.
- **No arbitrary changes proposed.** No competitor or market price data was gathered for this assessment. The ladder above is the owner's ADR 0006 proposal, checked here for internal consistency and unit economics. A short benchmark of comparable tools is recommended before **live** launch (not before test-mode 7.3b).

### 4.4 Annual billing (D64 part B)

| Option | Description | Assessment |
|---|---|---|
| **A (recommended)** | Monthly tiers only at first; annual added later | Avoids annual proration and refunds before D7/D65, avoids a 12-month deferred-revenue profile before T10, and gives the simplest disclosures |
| B | Annual from launch at 10 × monthly ("two months free"): £50 / £70 / £100 / £140, with credits granted monthly (12 × tier) | Technically supported now: the annual mechanics already grant monthly. Commercially attractive for cash flow and retention. But it adds annual refund and cancellation cases (L5–L8), annual proration once switching exists, and T10 |

- The annual discount is a retention and cash-flow choice, not a cost saving. Card fees saved are about £2.35 per year on Starter against a £10 discount [E].
- Whatever is chosen, an annual plan **never** grants 12 months of credits up front (CLAUDE.md §4A).

### 4.5 Unit economics [E]

These figures are estimates. Card fees use the repository estimate of 20p + 1.5% (`credit-engine.md` §11); UK standard cards only, and EU or premium cards cost more. "If VAT" assumes the price includes 20% VAT (one sixth of gross; T1 is open). They are not verified against current Stripe pricing.

| Product | Gross | Card fee | Fee share | Net, no VAT | Net, if VAT | Net per credit, if VAT |
|---|---:|---:|---:|---:|---:|---:|
| Legacy £2/month (5) | £2.00 | £0.23 | 11.5 % | £1.77 | £1.44 | £0.29 |
| Legacy £18/year (60) | £18.00 | £0.47 | 2.6 % | £17.53 | £14.53 | £0.24 |
| Starter (5) | £5.00 | £0.28 | 5.5 % | £4.73 | £3.89 | £0.78 |
| Basic (10) | £7.00 | £0.31 | 4.4 % | £6.70 | £5.53 | £0.55 |
| Professional (20) | £10.00 | £0.35 | 3.5 % | £9.65 | £7.98 | £0.40 |
| Business (40) | £14.00 | £0.41 | 2.9 % | £13.59 | £11.26 | £0.28 |
| Pack 1 | £1.29 | £0.22 | 17.0 % | £1.07 | £0.86 | £0.86 |
| Pack 5 | £6.45 | £0.30 | 4.6 % | £6.15 | £5.08 | £1.02 |
| Pack 10 | £12.90 | £0.39 | 3.1 % | £12.51 | £10.36 | £1.04 |
| Pack 25 | £32.25 | £0.68 | 2.1 % | £31.57 | £26.19 | £1.05 |

**Variable cost per PIF**

| Cost | Figure |
|---|---|
| AI | Target £0.05–£0.08 per completed PIF (CLAUDE.md §7); AI is off today |
| Hosted rendering and storage | Not yet measured (S3-U5, D36) |
| Fixed costs (support, hosting, legal) | Not modelled here |

**Reading**

- Every tier is positive per credit even at full use with VAT and the AI target. Business is the thinnest: about £0.28 − £0.08 ≈ £0.20 per fully used credit, before rendering, storage and support.
- The tiers are a large improvement on the legacy £2 plan for every tier except Business, whose net per credit at full use is about the same as legacy (£0.28 vs £0.29).
- The 1-credit pack loses about 17% to the fixed card fee. It is still positive. Keep it for simplicity (it is approved), but do not promote it.
- Do not plan on unused credits (breakage) as profit. Rollover and expiry disclosures (L-items) and revenue recognition (T10) treat unused credits carefully.

### 4.6 Sensitivities and the alternatives considered

| Alternative | Why not recommended now |
|---|---|
| Raise Business (for example £16–£19 for 40) | Plausible for the consultant segment, but no market evidence was gathered. Revisit with a benchmark before live launch; changing a test-mode price before launch is cheap |
| Volume discount on packs | Would narrow the gap that makes subscriptions attractive. Packs are approved as they are |
| Fewer tiers (two or three) | Simpler. But the four-step ladder is consistent (§4.3) and already proposed |
| Feature-gated tiers (storage, seats, AI per tier) | Adds rules, support and disclosure work. Storage is handled by the separate add-on (D67); AI per tier is deferred (D72) |
| Seat limits | Not needed: the organisation is the unit of billing and of data isolation. Sharing an organisation between unrelated businesses exposes each one's data, which limits it naturally |

### 4.7 Credit model implications (all within approved rules)

| Topic | Effect of the proposal |
|---|---|
| Subscription credits | Tier credits are granted per monthly period as today (`credits_per_period` from the product) |
| Expiry and rollover | With `credit_rollover` off: credits expire at period end, as today. With it on: one extra period, capped at 2× the tier. The switch is a separate decision (§5.2) |
| Purchased credits | Unchanged: separate pooled lot, no time expiry, used after expiring lots (D59) |
| Signup credits | Unchanged: 3, once, 12 months, separate category, all routes (D63 B2) |
| Free customers | No monthly allowance; signup credits, then packs |
| Upgrade and downgrade | **Not available in place until Stage 7.4** (D7, D65). Recommended later: upgrades at once with a prorated invoice and a capped top-up on payment; downgrades at period end. Existing lots keep their expiry (D60) |
| Cancellation | At period end. No new lots; existing lots keep their expiry; purchased and signup credits unaffected; documents accessible |
| Abuse and sharing | Signup-credit farming (CAPTCHA D12 before public launch; one grant per organisation by its verified creator); pack refund abuse (D6 removes unused credits); dispute abuse (D8 holds); upgrade churn (Stage 7.4 cap and `tier_churn_review`); rollover bounded at 2× |

---

## 5. Technical impact (Stage 7.3b only, if authorised)

### 5.1 Smallest safe implementation scope [R]

| Area | Change | Unchanged |
|---|---|---|
| `credit_products` | Migration 3500 (one transaction): insert `plan_starter`, `plan_basic`, `plan_professional`, `plan_business` (`kind = subscription`, `interval = month`, inclusive, `sellable = true`, `stripe_price_id` null until `sync_stripe_prices`). Set `sellable = false` on `plan_monthly`/`plan_annual` with an `app.audit` row. Postconditions on exact amounts | `active` on every row; packs; constraint and functions from 3400 |
| Recognition | None | `product_for_stripe_price` (filters on `active`) |
| Stripe (test account only) | New prices with lookup keys `pif_<key>_v2` through `scripts/stripe-setup.mts` / `ensureCatalog`. Needs a separate explicit authorisation for that test-mode run | v1 prices not modified or archived (O6 later); live mode refused |
| Application | `pricing.ts` (`ProductKey`, defaults, env overrides); `catalog.ts` lookup keys; server-action allow-list (`_actions/billing.ts`); `emails.ts` plan names; credits page copy (credits from the product, tier name, expiry or rollover wording matching the switch) | Checkout flow and both 7.3a guards; webhook handlers |
| Checkout and webhooks | Work for new keys through the same paths; credits come from the product row | Idempotency, signature verification, R1–R4 |
| Renewals and allowances | Tier subscribers get `credits_per_period` of 10/20/40 through `sync_subscription` and the existing T-A lot trigger | Lot triggers (T-A, T-L1, T-L2, T-R, T-S), `LOT_DRIFT` `PL001`, ledger |
| Customer Portal | None in 7.3b (switching stays off until D7/D65) | Cancel at period end |
| Reconciliation | None | Reconciliation recognises tier prices through `active` |
| Existing records | None | Legacy subscriptions, payments and allowances |
| Tests | Catalogue exact-match test updated to the approved rows (a justified change of reference data, assessment C9); Stripe contract test for `_v2` keys (C7); tier subscribe, renew and credit amounts; legacy renewal after retirement; packs unchanged | Stage 7.1, 7.2 and 7.3a suites keep their expected values |

**Not needed:** no new table, enum value, ledger type, trigger, credit function body or RLS policy.

### 5.2 Related decisions kept separate (not 7.3b)

| Decision | Topic | Stage |
|---|---|---|
| Rollover activation (`credit_rollover`) | Recommended **on at the same time as tiers go live**, not in 7.3b | Owner decision at launch |
| D7, D65 | Plan switching and proration | Stage 7.4; **before tiers go live** |
| D67, D68 | Storage add-on and limits | Stages 7.5 and 7.6 |
| D5, D66 | Purchased-credit wording | Before live payments |

### 5.3 Rollback and integrity

- **Rollback (non-destructive, recommended):**
  - set the four tiers `sellable = false` and the legacy plans `sellable = true`;
  - recognition is untouched throughout;
  - tier rows are deleted only if no subscription, checkout session or payment refers to them (the 3400 precondition pattern). Otherwise they stay.
- **Historical integrity:**
  - no `credit_products` row that a payment, subscription or checkout session refers to is ever deleted or re-priced;
  - Stripe prices are immutable; a price change means a new price and a new row or key.
- **Accepted baselines:** Stage 7.3a, 7.1 and 7.2 objects stay unchanged.

---

## 6. Customer migration implications

| Customer | Effect |
|---|---|
| Legacy monthly or annual subscriber (test mode only today) | Keeps price and credits; can buy packs; moves to a tier only by cancelling and subscribing after the period ends, until Stage 7.4 |
| Free organisation | Sees the four tiers and packs; signup credits per D63 once the switch is on |
| New customer | Chooses a tier or packs |
| Cancelled legacy subscriber | Cannot return to £2/£18; may subscribe to a tier; keeps purchased and signup credits and documents |

**Communications.** None are needed while there are no live customers. If live legacy subscribers ever exist, no notice is needed under D61 option A, because nothing changes for them. Option B would need a price-change notice (L13).

---

## 7. Risk and compliance assessment (professional review required; no compliance claimed)

| Area | Matter | Review |
|---|---|---|
| VAT and inclusive pricing | Whether prices include VAT, registration, EU OSS from the first sale, B2B reverse charge, ex-VAT business prices (T5 could require separate prices) | Accountant: T1–T9 |
| Revenue recognition | Prepaid credits, rollover, unused purchased credits, annual billing | Accountant: T10 |
| Consumer price transparency | Total price including taxes, what each tier includes, credits per month, expiry or rollover, that packs are separate | Lawyer: L3, L4 |
| Subscription cancellation | Automatic renewal, cancel at period end, the 14-day right to cancel and its loss for digital content | Lawyer: L5–L7 |
| Renewal communications | Reminders and notices, especially for any annual plan | Lawyer: L13, L14; D73 |
| Credit expiry disclosures | Subscription expiry or rollover; signup 12 months; purchased no expiry ("while the account exists") | Lawyer: L-D, L-E, L-F; D5, D66 |
| Refunds and disputes | Pack refunds remove unused credits (D6); dispute holds (D8); subscription refunds wording | Lawyer: L8; D6 and D8 unchanged |
| UK and EU customers | Northern Ireland treatment (T6), GBP-only pricing for EU customers (T9), location evidence (T7) | Accountant |
| Trader identity and terms | Legal name, address, terms, privacy | Lawyer: L2; D30 |

Other production blockers stay open: D-R3-5 / M-R2, S10 / D47, S11, D12 (CAPTCHA), D18, D30, D31, N10 and the Admin Console.

---

## 8. Implementation sequence (none of it started)

| Step | Content | Depends on |
|---|---|---|
| 1. Commercial decisions | D61, D64 (tiers, packs, annual) | Owner |
| 2. Documentation | Owner-approved CLAUDE.md §3 amendment; ADR 0006 §3 and §9.3 accepted in part; register entries for D61 and D64; consumer-disclosure drafts updated (wording only) | Step 1 |
| 3. Stripe test catalogue | Run `scripts/stripe-setup.mts` in **test mode** for the `_v2` prices; no archiving | Separate explicit authorisation |
| 4. Database and application | Migration 3500 plus rollback; the application changes in §5.1 | Steps 1–3 |
| 5. Targeted regression | Billing, credits, reconciliation, RLS and static checks; the C7 and C9 tests | Step 4 |
| 6. CI | One run of the existing workflow | Step 5 |
| 7. Independent audit | Owner or independent review before acceptance | Step 6 |

**After 7.3b and before any tier goes live:**
- Stage 7.4 (D7/D65);
- the rollover activation decision;
- T1–T10;
- the legal items;
- D30 and D31;
- the hosted prerequisites;
- separate approval of live payments.

---

## 9. Decisions for the owner

| # | Decision | Recommended | Alternatives |
|---|---|---|---|
| 1 | **D61:** retire £2/£18 from sale, keep recognised, grandfather legacy subscribers | **Approve option A** (§3.4) | B migrate with notice; C keep on sale |
| 2 | **D64-A:** tier prices and credits: Starter £5/5, Basic £7/10, Professional £10/20, Business £14/40, monthly, inclusive list prices | **Approve for test-mode implementation**; re-confirm before live launch after a benchmark and T1–T5 | Amend any value (Business is the main sensitivity) |
| 3 | **D64-B:** annual billing | **Defer** (option A) | Offer at 10 × monthly from launch (option B) |
| 4 | **D64-C:** credit packs unchanged (£1.29 per credit; 1/5/10/25) | **Confirm unchanged** | Volume discount (not recommended) |
| 5 | **CLAUDE.md §3:** authorise amending the "implement exactly" commercial model to the approved catalogue | Required before 7.3b | – |

Approving these items does **not** authorise Stage 7.3b implementation or any Stripe test-account action. Each needs its own instruction.

## 10. Must not change (in 7.3b or because of these decisions)

- Approved credit rules:
  - signup credits: 3, once, after verification, 12-month expiry, separate category;
  - soonest-expiring first;
  - lots keep their expiry on cancellation or downgrade;
  - purchased credits separate;
  - one credit per eligible new final PIF version;
  - free drafts, edits, uploads, checks, previews and eligible re-runs.
- Stage 7.3a:
  - migration 3400;
  - `sellable` / `active` semantics;
  - both checkout guards and the `FOR SHARE` lock;
  - recognition by `active`;
  - review and alert idempotency.
- Stages 7.1 and 7.2:
  - the lot triggers;
  - T-L2 byte-identical;
  - `LOT_DRIFT` `PL001`;
  - the append-only ledger;
  - reservation locking;
  - rollover and signup logic.
- Refund (D6), dispute (D8), reconciliation and webhook-signature rules.
- `active = false` is never used to retire a product that any subscription uses.
- No deletion of referenced catalogue rows or payment history; no modification of existing Stripe prices.
- Switches `credit_rollover` and `signup_credits` stay **off** until the owner decides otherwise.
- Stripe stays in test mode only; no live payments, hosted operations, deployments or paid services without separate approval.
- ADR 0006 stays Proposed until the owner accepts it, in whole or in part.

---

## 11. Owner decisions (recorded 2026-12-17)

| # | Status | Decision |
|---|---|---|
| D61 | **Approved** | Option A as in §3.4: not offered for new sales (`sellable = false`), recognised (`active = true`), legacy subscribers keep price and credits, no automatic migration, reversible, records intact. Not to be applied before Stage 7.3b is authorised |
| D64-A | **Approved for Stripe test-mode implementation** | Free £0 (3 one-time signup credits), Starter £5/5, Basic £7/10, Professional £10/20, Business £14/40, monthly. Credits-only differentiation. Not final live prices: re-approval before production. Business subject to further cost and market benchmarking before live launch |
| D64-B | **Approved: deferred** | Monthly only. No annual tier products or prices in 7.3b. The indicative annual prices in §4.4 are not approved |
| D64-C | **Approved** | Packs unchanged: £1.29 / £6.45 / £12.90 / £32.25 (1 / 5 / 10 / 25 credits), tax-inclusive subject to T1–T10 |
| CLAUDE.md §3 | **Authorised and completed** | §3 amended to the approved direction; the legacy text is kept and marked superseded for new sales |

- Stage 7.3b implementation, the Stripe test-account run and any change to catalogue values remain **not authorised**.
- ADR 0006 remains **Proposed**.
- Switches `credit_rollover` and `signup_credits` remain **off**.
