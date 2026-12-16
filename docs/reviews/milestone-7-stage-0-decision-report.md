# Milestone 7, Stage 7.0: decision and implementation-readiness report

- **Status:** Stage 7.0 deliverable, awaiting owner review. **No decision in this report is approved** unless it is marked "Confirmed existing decision", which means it was approved before Milestone 7.
- **Date:** 2026-12-16
- **Branch:** `claude/trusting-newton-z6kose`
- **Base:** `8baf308` (the Milestone 7 proposal)
- **Companion:** proposed ADR `docs/architecture/adr/0006-commercial-billing-revision.md` (Proposed — Awaiting Owner Approval)
- **Scope of this stage:** documentation only. No implementation was performed (§17).

**Finding classes** (as requested):

| Class | Meaning |
|---|---|
| [1] | Existing implemented behaviour |
| [2] | Previously approved owner decision |
| [3] | New proposal |
| [4] | Technical recommendation |
| [5] | Unresolved owner decision |
| [6] | Legal or accounting review requirement |

**Decision status values** (as requested):

- Confirmed existing decision
- Proposed recommendation
- Awaiting owner approval
- Requires legal/accounting review
- Deferred

---

## 1. Executive summary

1. **C1 is corrected.** Credits are consumed oldest-expiring first.
   - In the owner's Professional example, the 8 Month 1 credits are used first, **nothing expires at the end of Month 2, and 13 credits roll into Month 3** (§2).
   - Rollover is represented only by lot expiry dates. There is no transfer operation.
   - The Milestone 7 proposal already listed this as option A with the same numbers (`milestone-7-commercial-billing-proposal.md` §3.3). That document is not edited by this stage. Its option B is withdrawn by this report and by ADR 0006 §6.
2. **The repository was re-verified.** Five findings change the plan:
   - **F1 [1]: organisations are created before e-mail confirmation.** `app.handle_new_user` (trigger `on_auth_user_created` on `auth.users`, migration 0200) creates the profile and organisation at sign-up. A signup grant "at organisation creation" would go to unverified addresses. **Recommendation [4]:** grant lazily, on the first credit read or operation after the creator's e-mail is confirmed (§5, D63).
   - **F2 [1]: old plans cannot simply be deactivated.**
     - `public.product_for_stripe_price` returns only `active` products (migration 1700).
     - `lib/payments/webhook.ts` sends an unrecognised plan price to review with "price is not one of our plans" and grants nothing.
     - Setting `credit_products.active = false` on `plan_monthly` / `plan_annual` would therefore stop credits for any remaining subscription on those prices.
     - **Recommendation [4]:** separate "offered" (a new `sellable` flag) from "recognised" (§8, D61).
   - **F3 [1]: plan subscriptions are single-item only.** The webhook refuses a plan subscription with anything other than exactly one item ("unexpected subscription items"). An add-on item on the plan subscription would be refused even before Stripe's interval rules apply. This confirms the separate add-on subscription (§8).
   - **F4 [1]: storage counts rejected and replaced files.** `app.storage_used_bytes` (migration 1000) sums `size_bytes` for **every** non-generated `pif_documents` row, including rejected, quarantined, superseded and deletion-requested ones (§7, D69).
   - **F5 [1]: admin SQL does not check MFA.** `public.admin_adjust_credits` (migration 0600) checks `app.is_platform_admin(p_admin)` on the id it is **given**, and does not check MFA. This confirms N10 (§11).
3. **The roadmap needs one structural correction.** Replacing the pooled purchased balance in Stage 7.1 means the refund, dispute and reconciliation functions **must** be rewritten in 7.1, or 7.1 cannot preserve behaviour. Stage 7.7 then only extends them to the new cases (§14).
4. **Few decisions block Stage 7.1.** 7.1 changes no behaviour: with today's lots, oldest-expiring-first gives exactly "allowance first". It needs only:
   - approval of the lot architecture (ADR 0006 §4–§5);
   - approval of the legacy-data migration approach;
   - approval of the Stage 7.1 scope.

   Commercial values (prices, credits, file counts) block later stages, not 7.1 (§16).
5. **Purchased credits.** Recommended: no time-based expiry, untouched by subscription events, frozen (never deleted) under suspension, and removed only by refund, lost dispute, audited fraud or error correction, or closure as legal review decides. "While the account exists" and "while in good standing" are not equivalent (§9). A suspension mechanism does not exist today (new D75).
6. **AI budgets per tier: defer** (D72 → Deferred). AI stays off, and budgets are not a commercial entitlement (§10).
7. **Location of ADR 0006.** It was created at the path the brief asked for, `docs/architecture/adr/`. ADRs 0001–0005 are in `docs/decisions/`, and CLAUDE.md points there. Moving it on acceptance is recommended (§13).

---

## 2. C1 rollover correction

### 2.1 Rules (as given by the owner)

- Each subscription grant is a separate lot with its own source, grant date, amount and expiry.
- Unused subscription credits stay available for one extra billing period.
- Consumption is oldest-expiring first.
- Credits expire only at the end of their lifetime.
- There is no unlimited accumulation.

### 2.2 Lot expiry calculation and ordering (precise)

**Period boundaries.** The existing calendar is reused [1]: `app.period_bounds` / `app.period_index_at` (migration 0600). Period k of a subscription is `[anchor + k months, anchor + (k+1) months)`. Months count from the original anchor day, clamped to the end of the month (31 Jan → 28/29 Feb → 31 Mar).

**Lot expiry** [3]. The lot for period k has `expires_at = anchor + (k+2) months` (clamped), which is the end of period k+1.

- It is **expired** when `app.now() >= expires_at`. The end is exclusive, identical to today's allowance expiry.
- At expiry, `remaining` moves to `expired` with one `grant_expiry` ledger row (key `expire:{grant}`).
- If `remaining = 0`, no row is written and only the status changes.
- Held credits are not expired. A release after expiry returns the credit to its lot and expires it at once [1, existing rule in `credit-engine.md` §6].

**Ordering** [3]. `ORDER BY expires_at ASC NULLS LAST, granted_at ASC, id ASC` over active lots with `remaining > 0`.

- Purchased lots (`expires_at` null) always come last.
- Within one tie the order is stable.

**Bound** [3]. Only the lots of periods k and k+1 can be live at once. Subscription credits available are at most 2 × the tier's credits (Business: 80; Professional: 40).

### 2.3 The corrected example (to be used consistently everywhere)

Professional, 20 credits per period.

| Step | Lot M1 (exp. end M2) | Lot M2 (exp. end M3) | Lot M3 (exp. end M4) | Available |
|---|---:|---:|---:|---:|
| M1 grant | 20 | – | – | 20 |
| M1 use 12 | 8 | – | – | 8 |
| M2 grant | 8 | 20 | – | **28** |
| M2 use 15: 8 from M1 (expires first), 7 from M2 | 0 | 13 | – | 13 |
| End of M2: M1 expires with 0 remaining | 0 | 13 | – | **13 roll over; 0 expire** |
| M3 grant | – | 13 | 20 | 33 |
| *(continuation)* M3 use 5, all from M2 | – | 8 | 20 | 28 |
| End of M3: M2 expires | – | 0 (**8 expired**) | 20 | 20 |

**Check:** granted 60 = used 32 (12 + 15 + 5) + expired 8 + remaining 20. ✔

### 2.4 Rollover in each lifecycle event

All of these need approval. The recommended default is listed first.

| Event | Options | Implications | Recommended default |
|---|---|---|---|
| Downgrade | (a) at period end, existing lots keep expiry; (b) immediate, with credit for unused time | (b) needs refunds or credit notes and is complex | **(a)**. Next period's lot uses the lower tier; earlier lots unchanged (D60, D7) |
| Upgrade | (a) immediate, prorated invoice, top-up lot for the difference on payment; (b) from next period | (a) needs the top-up cap (§5 C5) | **(a)** (D7, D65) |
| Cancellation | (a) lots keep nominal expiry; (b) lots expire at end of paid entitlement | (b) removes credits the customer paid for; disclosure-sensitive | **(a)** (D60) |
| Subscription expiration or deletion | Same as cancellation | – | **(a)** (D60) |
| Failed renewal | (a) no new lot until paid; existing lots keep expiry; (b) suspend existing lots | (a) is today's rule for allowances [1] (`credit-engine.md` §3, `past_due`) | **(a)** |
| Reactivation | (a) new subscription, new calendar, old lots unaffected; (b) restore old calendar | (b) risks a double grant over the overlapping window | **(a)** |
| Refund (plan invoice) | (a) full refund voids that period's lot only (D6 rule per lot); (b) also void the rolled-over lot | (b) takes credits paid for by a different, unrefunded invoice | **(a)**. Partial refund → review (D6 [2]) |
| Dispute | D8 [2] applied to the disputed period's lot | – | **D8 per lot** |
| Changing billing dates (anchor) | (a) refuse to review, grant nothing; (b) re-base the calendar | (b) needs careful overlap rules; rare in v1 | **(a)** (new D76) |
| Partial first period | (a) full grant for period 0 (today [1]); (b) pro-rata | (b) complicates disclosure | **(a)** |
| Purchased credits | No time expiry | §9 | **No expiry** (D66) |
| Free signup credits | (a) no expiry; (b) expire after N months | (b) creates urgency; needs disclosure | Owner choice (D62); recommendation (b) 12 months, so dormant free accounts don't keep a liability forever (T10) |
| Account closure | Per D18 and D66 | Legal review L-E, L-I | Nothing is deleted in Milestone 7 |

---

## 3. Existing approved decisions: reconciliation

| Decision | Approved content | Verified implementation | Effect of Milestone 7 |
|---|---|---|---|
| ADR 0002 §1 [2] | £2/£18; free customers never get an allowance | `credit_products` keys; `app.entitled_subscription` | **Changed** if D64, D61 and C2 are approved: needs ADR 0006 acceptance |
| ADR 0002 §6 [2] | Allowance consumed first | `app.hold_credit` (1800) | **Generalised** to oldest-expiring first. Same result for allowance vs purchased; wording changes for signup lots with expiry (ADR 0006 §5) |
| CLAUDE.md §4A [2] | Expire at period end; no accumulation | `app.expire_allowances` (0600) | **Changed** to a one-period lifetime with a bound of 2× (C3) |
| ADR 0003 [2] | 1 credit per new major version; listed actions free | `request_generation` (1900) | Unchanged |
| ADR 0004/0005 [2] | Corrections, eligibility | 1900 | Unchanged |
| D6 [2] | Pack refunds proportional, only unused | `refund_purchase` (1800) | Unchanged policy; exact per lot |
| D8 [2] | Dispute holds | `record_dispute`, `app.dispute_hold` (1800) | Unchanged policy; per lot |
| D27/D28/D29 [2] | Payers, duplicate subscriptions, checkout expiry | 1700 | D28 applied per family (plan, add-on) |
| D37 [2] | Generation off | `app.feature_flags.pdf_generation` | Unchanged |
| D3 [5] | Quota placeholders (250 MiB, 25 MiB per file) | `lib/config.ts`, `create_upload_intent` (1100) | Replaced by D67/D68/D69 values once approved |
| D4 [5] | Hosted scanner open | ClamAV dev and CI only | Blocks DOC/XLS (D70) |
| D5 [5] | Purchased-credit dormancy wording | No expiry in code | Extended by D66 |
| D7 [5] | Plan switching | Portal switching disabled (`lib/payments/catalog.ts`) | Needed for tiers (C5) |
| D12 [5] | CAPTCHA | Prepared, inactive (`lib/security/captcha.ts`) | Needed before signup credits go public (D63) |
| D18 [5] | Deletion and retention | Requests recorded (`data_requests`, 1100); nothing deleted | Governs closure; no deletion in M7 |
| D30 [5][6] | Legal review for live payments | – | Blocks live billing |
| D31 [5] | Live e-mail provider | `none` / `mailpit` only | New templates use test transports only |
| N10 [5] | Admin SQL trusts the passed admin id; no MFA | F5 | Must close before any admin function is reachable (§11) |

**No earlier decision is silently reversed.**

- Every change to an approved item goes through ADR 0006, which is not yet accepted.
- ADRs 0002–0005 keep their status. ADR 0002 would be "superseded in part" only on acceptance, and stays as the historical record.

---

## 4. D59–D76 decision matrix

### 4.1 Identifier changes

The original identifiers are kept. Where a meaning is broadened, the reason is recorded.

| ID | Change | Reason |
|---|---|---|
| D60 | Now also covers downgrades | The brief asks for rollover rules on downgrades |
| D66 | Extends D5; D5 is not replaced | – |
| D67 | Now includes the file-count values 50 and 500 | The brief groups them |
| D68 | Now includes the per-file maximum | Same reason |
| D69 | Now names rejected and replaced files explicitly | Same reason |
| D71 | Broadened from "grace after refund or dispute" to the whole storage grace policy: cancellation, failed payment, refund, dispute | One coherent rule is safer than separate ones |
| D73 | Broadened to all billing notifications | Same reason |
| D74 | Broadened to reason codes, credit adjustments, refund and dispute adjustments, and reconciliation exceptions | Same reason |
| D75 | New: account suspension | – |
| D76 | New: billing-anchor changes | – |

### 4.2 Matrix: question, existing state, options, recommendation, status

| ID | Exact question | Existing behaviour [1] / approved [2] | Options | Recommended | Status | Blocks 7.1? |
|---|---|---|---|---|---|---|
| D59 | In which order are credits consumed? | [2] allowance first, then purchased (`app.hold_credit`) | A oldest-expiring first; B newest first | **A** (matches the owner's corrected rule) | Awaiting owner approval (rule given in the brief; formal approval with ADR 0006) | No: 7.1 keeps current behaviour, which A reproduces |
| D60 | What happens to existing subscription lots on cancellation, expiry or downgrade? | [1] allowance expires at period end regardless | a keep nominal expiry; b expire at end of paid entitlement | **a** | Awaiting owner approval; legal L-D | No (blocks 7.2) |
| D61 | Are annual tier subscriptions offered; how are £2 and £18 retired? | [2] £2 and £18 approved; [1] prices `pif_plan_monthly` / `pif_plan_annual` in the test account | a no annual tiers in v1, old plans not sellable but recognised; b annual tiers (12 × monthly lots, as today's annual model) | **a**. Recognition kept via a `sellable` flag (F2) | Awaiting owner approval | No (blocks 7.3) |
| D62 | Do signup credits expire? | None exist | a no expiry; b 12 months; c other | **b** (owner's commercial call) | Awaiting owner approval; legal L-F, accounting T10 | No (blocks 7.2) |
| D63 | Who receives signup credits, and how is abuse prevented? | Org created at sign-up before confirmation (F1); registration throttling [1] (Stage 1) | a per organisation; b per verified creator; c per org + per verified creator + CAPTCHA | **c**, granted lazily once the creator's e-mail is confirmed; CAPTCHA (D12) required before public launch, not before test-mode work | Awaiting owner approval | No (blocks 7.2) |
| D64 | Approve the tier catalogue (£5/5, £7/10, £10/20, £14/40) and Free 3 | [2] £2/£18 | approve / amend | Owner decision; no technical objection. Unit economics in §8.4 | Awaiting owner approval; accounting T1–T5 | No (blocks 7.3) |
| D7 | May customers switch plans, and how? | [5] open; portal switching off | a portal only: immediate upgrade, downgrade at period end; b cancel and re-subscribe; c server-side API changes | **a** | Awaiting owner approval | No (blocks 7.4) |
| D65 | Proration and the upgrade top-up rule | None | a prorate and invoice at once, top-up on payment capped at the highest **paid** tier in the period; b no proration, change at renewal | **a** | Awaiting owner approval; accounting T10 | No (blocks 7.4) |
| D66 | Purchased credits: expiry, after cancellation, after closure, wording | [1] no expiry; "while the account exists"; [2] D6 refunds | §9 | §9 recommendation | Awaiting owner approval; requires legal review (L-E) | No (blocks live billing; wording before 7.8) |
| D67 | Add-on price (£10/year) and file counts (50 / 500, not 550) | None | approve / amend | Owner decision | Awaiting owner approval; accounting T2 | No (blocks 7.5, 7.6) |
| D68 | Per-file maximum and organisation byte limits | [1] 25 MiB per file (bucket limit, migration 0500); 250 MiB placeholder quota | Owner sets values | Keep 25 MiB per file. Byte limits must not exceed file count × per-file maximum (50 × 25 MiB = 1.22 GiB; 500 × 25 MiB = 12.2 GiB). The owner picks values at or below those, based on storage cost | Awaiting owner approval | No (blocks 7.5) |
| D69 | Which files count towards limits (incl. rejected and replaced)? | [1] all non-generated rows count (F4) | A quarantined + available, not superseded, no deletion request; B every retained original | **A** for file count; bytes counted on **all retained originals** (true cost), excluding rejected | Awaiting owner approval | No (blocks 7.5) |
| D70 | File-format policy | [1] PDF, PNG, JPEG, CSV, DOCX, XLSX (`lib/storage/inspect.ts`; bucket allow-list 0500) | a keep six; b add DOC/XLS after D4; c add DOC/XLS now | **a now, b later** | Awaiting owner approval; blocked by D4 for DOC/XLS | No |
| D71 | Storage grace: cancellation, failed payment, refund, dispute | None | a 30 days after `paid_through` in every case; b none after refund or dispute; c other length | **a** (simplest; no deletion either way) | Awaiting owner approval; legal L-H | No (blocks 7.6) |
| D72 | AI budgets per tier | [1] two levels (`AI_RUNS_PER_MONTH_FREE/_SUBSCRIBER`, placeholders, D25); AI off | defer / per tier now | **Defer** (§10) | Deferred | No |
| D73 | Expiry reminders and billing notifications | [1] nine templates (`stripe.md` §11), test transports only | a add `credits_expiring` (7 days before), plan-change, storage grace and renewal notices; b none | **a**, delivered only through the test transports until D31 | Awaiting owner approval; legal L13/L14 (renewal reminders) | No (blocks 7.8) |
| D74 | Admin reason codes, credit adjustments, refund and dispute adjustments, reconciliation exceptions | [1] `admin_adjust_credits` with free-text reason ≥ 3 chars; drift audited, never repaired | Proposed code list (§11.3) | §11.3 | Awaiting owner approval | No (blocks 7.9) |
| D75 (new) | May the platform suspend an organisation and freeze its credits? | None exists | a freeze (no deletion) with reason and audit; b no suspension in v1 | **a**, designed in 7.9, not used before legal review | Awaiting owner approval; legal L-E | No |
| D76 (new) | How are billing-anchor changes handled? | [1] calendar from `billing_cycle_anchor` | a review, no grant; b re-base | **a** | Proposed recommendation | No (blocks 7.4) |

### 4.3 Matrix: consequences

| ID | Technical | Financial | Security | Legal / accounting |
|---|---|---|---|---|
| D59 | One `ORDER BY` | A gives customers more value | None | Disclosure L3 |
| D60 | Lot expiry fixed at grant (a) vs recomputed on cancel (b) | (a) honours credits already paid | None | Unfair-terms review L-D |
| D61 | `sellable` flag; legacy prices kept mapped | Annual tiers mean a yearly cash/liability profile | None | T10 revenue recognition |
| D62 | `expires_at` on signup lot | Bounded liability | None | L-F, T10 |
| D63 | Lazy grant after confirmation; `profiles.signup_grant_used_at` | Farming loss bounded at 3 credits per verified creator | Account-farming surface; CAPTCHA (D12) | Privacy of any fingerprinting (avoid) |
| D64 | Catalogue v2 | Margins in §8.4 | None | T1–T5 inclusive pricing |
| D7 | Portal v2 config; no server updates | Upgrades bring prorated revenue | Credit-farming by switching (§5 C5) | L13 (DMCC) on changes |
| D65 | Top-up rule keyed by price | Proration revenue | Delayed events (§5 C5) | T10 |
| D66 | Closure handling; freeze state | Liability on balance sheet | Fraud removal needs audit | L-E, L-I, T10 |
| D67 | Add-on subscription family | £10/year vs storage cost | None | T2 |
| D68 | Config values | Storage cost cap | Abuse via large files | None |
| D69 | Counting query; index on status | Cost vs customer friendliness | Rejected uploads can't exhaust quota (A) | None |
| D70 | OLE2 detection if b | None | Macro malware (DOC/XLS) | None |
| D71 | Derived grace end | Small | None | L-H |
| D72 | None now | Protects AI cost ceiling | None | D11 privacy first |
| D73 | Templates and jobs | None | No addresses in payloads (existing rule) | L13/L14, L17 |
| D74 | Code enum, check constraints | Control of manual adjustments | Insider misuse | Audit retention L18 |
| D75 | Freeze column / status | None | Abuse response | L-E |
| D76 | Review path | Prevents double grants | None | None |

### 4.4 Other subjects named in the brief

| Subject | Covered by |
|---|---|
| Purchased-credit refunds | D6 [2], confirmed existing decision, unchanged |
| Credit-pack prices | Unchanged; no decision needed |
| Monthly pricing | D64 |
| File-count limits | D67 |

---

## 5. C2–C10 conflict resolution

### C2: Free signup credits

**What was approved**

- ADR 0002 §1: "Free customers **never** receive the monthly allowance."
- Register resolved #1: "No monthly allowance for free customers."

**What changes.** A one-time grant of 3, not an allowance. Strictly, this does not contradict "no monthly allowance". It does contradict the approved intent that free customers generate only with purchased credits. **It needs explicit acceptance in ADR 0006.**

**Commercially:**

- it lowers the barrier to a first PIF, which is a sensible acquisition tool;
- it costs up to 3 final generations per verified creator (render compute only while AI is off).

**Abuse risks** (F1 makes these concrete):

- the organisation already exists before e-mail confirmation;
- disposable addresses;
- scripted sign-ups (CAPTCHA not active, D12);
- one user creating many organisations (`public.create_organisation_with_owner` is service-role only today [1], so there is no customer path to extra organisations yet; a future one must respect the rule).

**Per organisation vs per verified owner.** Per organisation alone is farmable. Per verified creator binds the grant to a confirmed address.

**Recommendation [4]:** D63-c.

- Grant to the first organisation of a creator whose e-mail is confirmed.
- Grant lazily inside `ensure_credit_state`, so there is no new trigger on `auth.users`.
- Record the grant on the creator.
- Keep the registration throttling (Stage 1).
- Require CAPTCHA (D12) **before public launch**. It is not needed for test-mode implementation.
- Avoid device or card fingerprinting (privacy).

**Owner approval required.**

### C3: Credit rollover

**Approved original:** expire at period end, no accumulation (CLAUDE.md §4A; `app.expire_allowances`) [2][1].

**Reconciled:** a one-period lifetime per lot (§2), bounded at 2× the tier credits.

The one-additional-period limit is preserved and is a structural property: lots expire at `anchor + (k+2) months`. It is changed only if the owner explicitly decides otherwise.

### C4: Prices and old plans

**Existing customers and migration**

- Live payments were never enabled (`lib/config.ts` refuses live keys without `ALLOW_LIVE_PAYMENTS`), so **there are no real customers to migrate**.
- Only synthetic data and Stripe **test-mode** objects exist. These include the M4 test-mode run's subscriptions and test clocks, per `milestone-4-report.md` §5; their present state in the test account was not re-checked, because that would mean calling Stripe, which this stage avoids.

**Existing Stripe prices**

- They keep their lookup keys `pif_plan_monthly` and `pif_plan_annual` (`lib/payments/catalog.ts`).
- They are not deleted and not modified. Stripe prices are immutable, and `catalog.ts` refuses to change a mismatched price.

**Historical subscriptions and payments**

- These keep referencing their `credit_products` rows.
- Because of F2, the old products must stay **recognised**. Proposed: a `sellable` flag that removes them from checkout and pricing, while `active` keeps them mapped for webhooks and reconciliation.

**Existing entitlements.** Allowance rows migrate to lots with their **original** period-end expiry. No retroactive rollover.

**Grandfathering policy** (D61, for the future, if a legacy subscription exists when live billing starts):

- (a) Recommended: keep the legacy price until the customer changes plan or cancels. Credits stay 5 per period, and rollover applies from the next period.
- (b) Migrate to Starter with advance notice. This is a price change and is subject to legal review L13 (notice, the right to cancel).

**Refunds and cancellation.** Unchanged (D6, D8, cancel at period end).

**Communications.** The `subscription_*` templates gain the tier name. Price-change notices, if ever used, are legal review items.

**Approval.** Explicit owner approval is required for the final catalogue (D64), the annual plan (D61) and the migration policy.

### C5: Plan switching

**D7 existing state** [5]: the portal has switching disabled. The M4 recommendation was "keep for v1" and was never confirmed.

**Recommended rules (D7-a, D65-a):**

1. Plan changes are made **only in the Stripe Customer Portal** (v2 configuration). The server never calls the subscription update API on a plan subscription.
   - This is the reliable way to avoid overwriting a portal-scheduled downgrade. Stripe's documentation states that portal-scheduled downgrades attach a subscription schedule, and direct updates can overwrite it.
2. **Upgrades** are immediate with proration invoiced at once. The top-up lot is granted only on `invoice.paid` for that proration invoice.
3. **The tier for a top-up comes from the price on the paid invoice's lines,** not from the subscription's current price. A delayed `invoice.paid` (after a later downgrade) still grants only what that invoice paid for.
4. **Cap.** `top_up = max(0, credits(paid tier) − Σ credits granted for period k)`, keyed `alloc:{sub}:{k}:tier:{price}`. A repeated or replayed event finds the key and grants nothing.
5. **Downgrades** are scheduled at period end by the portal. `customer.subscription.updated` shows the pending schedule, recorded for display only. The next period's lot uses the tier on the paid renewal invoice.
6. **Internal synchronisation.** `sync_subscription` (0600) records each tier change in an append-only tier-change table. Entitlement comes only from paid invoices, never from `customer.subscription.updated` alone.

**Is the cap sufficient?** Partly. Alone, it allows this pattern: upgrade to Business, pay the prorated difference, receive the top-up, then downgrade at period end. That is **legitimate**: the customer paid for the higher tier for the rest of the period.

Without proration (D65-b) the cap would **not** be sufficient. A customer could switch up, collect credits and switch back before paying. That is why the top-up is tied to a **paid** proration invoice.

**Remaining risks** and their controls:

| Risk | Control |
|---|---|
| Upgrade, use credits, then dispute the proration charge | D8 holds on unused credits |
| Upgrade invoice paid, then refunded | D6 voids that top-up lot's unused credits |

**Detection:** an admin flag for more than 3 tier changes per period (D74 code `tier_churn_review`).

**Duplicate and delayed events:** handled by fetch-on-event [1], keys per price, and the rule that a lot is created only for the period containing `now()` [1].

**Not enabled** until D7 and D65 are approved and Stage 7.4's tests pass.

### C6: File formats

Assessed per format in §7.2.

- **No format is removed.**
- **DOC and XLS are not enabled** without D4 and a macro policy.

### C7: Storage quotas

- File count (D67) and bytes (D68) both apply.
- The D3 placeholders stay until those values are approved.
- Upload behaviour is not changed in Stage 7.0.

### C8: One live subscription per organisation

- `subscriptions_one_live_per_org` (migration 0400) is kept for the plan family.
- The add-on lives in `storage_entitlements` with its own one-live index.
- D28 applies per family.

### C9: Purchased-credit wording

See §9 (D66, D75).

### C10: Storage counting

`app.storage_used_bytes` counts rejected, quarantined, superseded and deletion-requested rows (F4). Treatment of each case:

| Case | Today | Correct? | Recommended (D69-A) |
|---|---|---|---|
| Rejected upload (malware, type mismatch) | Counted | **No**: the customer cannot use or replace it, and an attacker or a faulty client could exhaust the quota with rejected files | Not counted (file or bytes). The object stays in quarantine for evidence under the existing rules |
| Quarantined, awaiting scan | Counted | Yes, it will become available | Counted (otherwise intents could race past the limit) |
| Failed or abandoned upload (intent, no completion) | Counted (row exists) | Partly | Counted while recent; bounded by the concurrency limit; abandoned intents older than 24 h stop counting (Stage 7.5) |
| Superseded by a replacement | Counted | For bytes yes (real cost); for file count it blocks replacing an outdated CPSR at the limit | Not counted in file count; counted in bytes |
| Deletion requested | Counted | Depends on D18 | Not counted in file count; counted in bytes until physically removed (D18) |

---

## 6. Credit-lot architecture recommendation

**Lot fields** (all required by the brief):

| Field | Lot column |
|---|---|
| Unique identifier | `id` |
| Organisation | `organisation_id` |
| Source type | `source` |
| Source reference | `allowance_id` / `payment_id` / `idempotency_key` |
| Original amount | `granted` |
| Remaining amount | `remaining`, derived from `consumed`, `held`, `expired`, `restricted`, `revoked` |
| Grant timestamp | `granted_at` |
| Expiry or explicit non-expiring status | `expires_at`; null = non-expiring, with a check constraint that subscription lots always have one |
| Creation audit reference | `created_by`, plus the ledger row for the grant (and an `audit_logs` row for admin grants) |
| Consumption history | ledger rows by `grant_id` |

**Kinds of lot**

| Kind | Expiry | Key |
|---|---|---|
| Signup | D62 | `signup:{org}` |
| Monthly subscription | End of period k+1 | `alloc:{sub}:{k}` |
| Rollover | Not a separate lot: the same subscription lot during its second period | – |
| Purchase | None; one lot per payment | `purchase:{session}` |
| Administrative | Optional expiry; reason code required | `admin:{key}` |

> **Superseded in part (annotation added 2026-12-16; original text kept).** The "Purchase … one lot per payment" row is replaced for Stage 7.1 by one pooled purchased lot per organisation (`purchased_pool`). Per-payment lots are deferred to D77. See Addendum 2.

**Ledger** [1]

- `credit_transactions` stays append-only (trigger `credit_transactions_append_only`).
- New rows add `grant_id`. Old rows are never rewritten.
- New ledger types `signup_grant`, `grant_expiry`; new source value `signup`.

**Reservation lifecycle** [1], unchanged in behaviour:

| Step | Where | Change |
|---|---|---|
| Hold | `app.hold_credit` | Rewritten to choose a lot |
| Commit | `commit_generation` → `app.consume_reservation_locked` | Lot counters |
| Release | `app.release_reservation_locked`, `public.release_reservation` | D56 refusal kept |

- `request_generation` and `commit_generation` themselves do not change.
- Lock order: balance → generation job → job (2700) is kept. The lot row is locked after the balance row, so the order becomes balance → lot → generation job → job. The Stage 4.4 deadlock test (200 iterations) is rerun.

**Transaction boundaries** are unchanged: one customer action or webhook handler is one transaction.

**Prevention of the listed failures:**

| Failure | Prevented by |
|---|---|
| Duplicate charges | One held reservation per version (partial unique index) + `commit_generation` replay guard |
| Duplicate grants | Unique keys per allowance, payment and signup; ledger key unique |
| Negative balances | Lot check constraint + ledger `available_after >= 0` |
| Concurrent double consumption | Balance lock + lot `FOR UPDATE` |
| Expired-credit consumption | `hold_credit` filters `expires_at > app.now()` after `ensure_credit_state` expires lots in the same transaction |
| Unauthorised lot modification | No table grants; definer functions; permission matrix (2200) |
| Incorrect rollover | Expiry fixed at grant from `app.period_bounds`; boundary tests |
| Duplicate webhook grants | `stripe_events` + keys on Stripe ids |
| Inconsistent reservation and ledger state | Both written in the same transaction; reconciliation checks lots vs ledger vs cache |

**Stage 7.1 contract** [4]:

- **Same signatures and error codes** for `request_generation`, `commit_generation`, `release_reservation`, `grant_purchased_credits`, `refund_purchase`, `record_dispute`, `ensure_current_allowance` (kept as a wrapper), `get_credit_summary` (additive fields only) and `admin_adjust_credits`.
- **No existing test may have its expected values changed.**
- Allowed test changes: new tests only, plus mechanical changes where a test reads a column that becomes a cache, which must be listed in the 7.1 report with the reason.

**Legacy data migration** (needs approval):

- Allowance rows become lots with their original expiry.
- Purchased balance becomes one lot per payment where `credits_granted − credits_clawed_back − refund_shortfall` adds up exactly; any remainder becomes one `legacy_migration` lot.
- One zero-quantity opening ledger row per lot.
- A reversible rollback script.

> **Superseded (annotation added 2026-12-16; original text kept).** The two middle bullets are withdrawn. Purchased balances become one pooled lot per organisation, with no `legacy_migration` lot, and **no opening ledger rows** are created. See Addendum 2 and the Stage 7.1 specification §0 and §2.

---

## 7. Storage and file-format recommendation

### 7.1 Limits

| Limit | Today [1] | Recommended [4] |
|---|---|---|
| Per-file maximum | 25 MiB (`UPLOAD_MAX_FILE_BYTES`; bucket `quarantine` 26214400) | Keep (D68) |
| Organisation bytes | 250 MiB placeholder (`STORAGE_QUOTA_DEFAULT_BYTES`), admin override `organisations.storage_quota_bytes` | Two values, standard and extended (D68); override kept |
| File count | None | 50 / 500 (D67) |
| MIME | Six types, declared and magic bytes (`lib/storage/inspect.ts`; `lib/documents/scan.ts`) | Unchanged (D70) |
| Upload concurrency | Rate limit `UPLOADS_PER_HOUR` 60 | Add an open-intent limit per organisation (placeholder 5) |
| Quarantine accounting | Counted | Counted (§5 C10) |

All limits are checked in `create_upload_intent` under the existing advisory lock. Nothing changes in Stage 7.0.

### 7.2 Per-format assessment

| Format | Need | Validation today [1] | Macro / embedded risk | Scanning | Preview / download | Recommendation |
|---|---|---|---|---|---|---|
| PDF | Core (CPSR, reports) | MIME + `%PDF` magic; signature inspection without parsing (`inspect.ts`) | JavaScript, embedded files, launch actions | ClamAV in dev and CI; hosted: none (D4) → stays quarantined | Attachment download, 60 s signed URLs; never rendered server-side except own PDFs | Keep |
| DOCX | Common supplier documents | MIME + ZIP magic + OOXML part check | `.docm` macros disallowed by type; external relationships and OLE objects possible | As PDF | Attachment only; never opened server-side | Keep |
| XLSX | Formula sheets, specs | As DOCX | `.xlsm` disallowed; external links and DDE possible | As PDF | Attachment only | Keep |
| PNG | Labels, photos of evidence | MIME + magic | Low (parser bugs) | As PDF | Attachment | Keep (not in the brief's list; removing it would strand existing uploads) |
| JPEG | As PNG | MIME + magic | Low | As PDF | Attachment | Keep |
| CSV | Ingredient imports | MIME + text heuristics | Formula injection when opened in a spreadsheet (`=cmd…`) | As PDF | Attachment; the CSV import path already parses server-side as data | Keep |
| DOC | Older supplier documents | **Not supported**; would need OLE2 (`D0 CF 11 E0`) detection plus stream inspection, because the same container holds XLS, PPT and MSG | **VBA macros**, embedded OLE objects; historically the most abused format | Requires a hosted scanner with macro detection (D4) | Never opened or converted; attachment only | **Do not enable** until D4 and a macro policy (reject macro-bearing files) are approved |
| XLS | Older formula sheets | As DOC | As DOC (XLM 4.0 macros too) | As DOC | As DOC | As DOC |

Adding DOC or XLS would also require changing the `quarantine` bucket allow-list (migration 0500) and the error text in `lib/documents/errors.ts`. Neither is done in Stage 7.0.

### 7.3 Storage entitlement on cancellation, failed payment and refund (D71)

| Event | Recommended entitlement |
|---|---|
| Add-on cancelled | 500 files until `paid_through`, then 30 days' grace, then 50 |
| Add-on payment failed | Same as cancelled |
| Add-on refunded or dispute lost | `paid_through` pulled back to the event time, then 30 days' grace |

In every case:

- nothing is deleted;
- reading and downloading are never blocked;
- only new uploads above the limit are refused;
- a replacement is count-neutral under D69-A.

---

## 8. Stripe architecture recommendation

### 8.1 Constraints checked in Stripe's documentation (via Context7, this review)

| Constraint | Effect on the design |
|---|---|
| Classic billing mode needs every item on a subscription to share one interval; mixing monthly and yearly needs "flexible" billing mode | The add-on is a separate subscription |
| Portal plan switching requires a configured product catalogue; downgrades can be scheduled at period end through conditions, which attach a subscription schedule; direct updates can overwrite such schedules | Portal-only plan changes; no server-side updates |

### 8.2 Recommended design

| Area | Existing [1] | Recommended [4] |
|---|---|---|
| Plans | `plan_monthly`, `plan_annual` | `plan_starter/basic/professional/business`, monthly, tax-inclusive, lookup keys `pif_<key>_v2`; ids created by `scripts/stripe-setup.mts` in test mode only and stored in env + `credit_products` via `sync_stripe_prices` (no ids invented) |
| Free plan | Absence of a subscription | Unchanged; signup lot only |
| Packs | Four prices | Unchanged (reuse) |
| Add-on | – | `storage_extended`, yearly, separate subscription, `storage_entitlements` |
| Old prices | Active | Not sellable, still recognised (F2) |
| Checkout | `mode=subscription` / `payment`; D27/D28/D29 | Per family; add-on checkout allowed with or without a plan |
| Portal | v1: cancel at period end, no switching | v2: plan switching among four prices (after D7), downgrade at period end, proration invoiced; add-on cancel only |
| Webhooks | Fetch-on-event; plan path single-item | Route by product kind; add-on handlers; top-up on paid proration invoices |
| Refunds / disputes | D6/D8 | Per lot; add-on ends early with grace |
| Reconciliation | Fan-out batches of 50 (2900) | Add add-on check; lots vs ledger vs cache |
| Tax display | Inclusive, `TAX_MODE=off` | Unchanged; wording per T1 |

The existing restrictions are kept:

- test mode only;
- `livemode=false`;
- live keys refused;
- no live tax changes;
- no production checkout.

**No Stripe object was created or changed in Stage 7.0.**

### 8.3 Interaction between the add-on and the main subscription

- They are independent.
- Cancelling the plan does not touch storage, and the reverse also holds.
- One Stripe Customer per organisation is kept (`organisations.stripe_customer_id`), so both appear in the same portal and invoice history.

### 8.4 Unit economics (for information; not verified against current Stripe fees)

Using the estimate in `credit-engine.md` §11 (UK card fees roughly 20p + 1.5%), before VAT:

| Item | Gross | Approximate fee | Net |
|---|---:|---:|---:|
| Starter | £5 | ≈ £0.28 | ≈ £4.72 |
| Business | £14 | ≈ £0.41 | ≈ £13.59 |
| Add-on | £10 | ≈ £0.35 | ≈ £9.65 |

If VAT applies inside inclusive prices (T1), one sixth of each gross amount is VAT. The accountant confirms.

---

## 9. Purchased-credit policy recommendation (D66, D75)

**The two wordings are not equivalent.**

- **"While the account exists"** is objective: credits survive anything except closure.
- **"While the account is in good standing"** lets the platform remove credits on a judgement about standing, which needs a definition and is a stronger consumer-law risk (L-D, L-E).

| Situation | Recommended treatment |
|---|---|
| Subscription cancellation or expiry | Unaffected (existing [1]) |
| Failed subscription payment | Unaffected |
| Suspension (abuse, terms breach) | Credits **frozen**, not removed; reason and audit; unfrozen on reinstatement (D75; no mechanism exists yet) |
| Refund of the pack | D6 [2] |
| Chargeback | D8 [2] |
| Proven fraud | Removal only by an audited admin adjustment with a reason code (D74), after review |
| Account closure at the customer's request | Customer is told before closing; credits lapse or are refunded as the lawyer advises (L-E) |
| Customer data deletion | Personal data deleted per D18; ledger and payment records kept for the accounting retention period (L-I, T7) |
| Legal retention | Financial records retained; documents per D18 and the 10-year PIF guidance |

**Recommended wording basis:** "Purchased credits do not expire. They remain available while your account is open, including after a subscription ends. They may be frozen during a suspension and are removed only as described in the refund policy or if the account is closed." This is for the lawyer to review.

**Owner approval required** (D66, D75).

---

## 10. AI usage budget recommendation (D72)

**Recommendation: defer** (status *Deferred*).

**Existing safeguards stay intact:**

- `AI_EXTERNAL_PROCESSING_ENABLED` off by default;
- per-scope consent;
- confidential formulation data excluded by default;
- CPSRs never sent (D24);
- human confirmation;
- no AI safety assessment or certification;
- mock provider only.

**Existing budgets** are two levels (`lib/ai/server.ts`, `AI_RUNS_PER_MONTH_FREE` / `_SUBSCRIBER`, placeholders, D25). They are fair-use limits, not entitlements.

- Making them per tier now would advertise a capability that cannot be used (AI is off).
- It would create a commercial promise before D11 (DPA, retention, residency, transfers) and D26 (model and price) are resolved.

**Revisit** with D11, D25 and D26. Until then the pricing pages must not list AI amounts per tier.

---

## 11. Admin Console security review (N10)

### 11.1 Current state [1]

- `lib/auth/admin.ts`, `platformAdminDecision`: in the app, the user must be in `platform_admins` **and** at `aal2`.
- SQL admin functions (e.g. `public.admin_adjust_credits`, migration 0600) are service-role only. They check `app.is_platform_admin(p_admin)` against a **caller-supplied** id. There is no `aal` check in SQL (F5).
- No Admin Console UI or route exists (`app/` has no admin pages).

### 11.2 Requirements for Stage 7.9 (functions only; nothing is created in 7.0)

| Control | Requirement |
|---|---|
| Identity | The admin id comes from the verified JWT (`auth.uid()` in a session-bound call, or a signed assertion), never from a parameter |
| MFA | `auth.jwt() ->> 'aal' = 'aal2'` checked in SQL on every privileged entry point |
| Role | Membership in `platform_admins`; later, roles (read-only support vs finance) per D45 |
| Organisation isolation | Every function takes an explicit organisation id and writes only that organisation; no cross-organisation bulk writes except reconciliation reports |
| Financial permissions | Adjustments only through lot and ledger functions; no direct table access; amount caps per call (e.g. ±25 credits) with a second admin above the cap |
| Reason codes | Required, from an enum (§11.3), plus free text ≥ 10 characters |
| Audit | `audit_logs` row (append-only, trigger `audit_logs_append_only`) with admin id, `aal`, reason, before and after |
| Append-only records | Ledger and tier-change tables append-only; corrections are new rows |
| Emergency access | Break-glass account documented, `aal2` still required, every use alerted (alerting depends on D47; until then an audit row plus an e-mail via the test transport) |
| Privilege escalation | `platform_admins` writable only by migration or an owner-approved procedure; organisation owners never gain platform rights; permission-matrix test |
| Execution privileges | `revoke all from public, anon, authenticated`; grant only to the admin path's role; SEC-L5 default (2200) |

### 11.3 Proposed reason codes (D74)

| Code | Use |
|---|---|
| `goodwill_grant` | Goodwill credit |
| `service_failure_compensation` | Compensation for a service failure |
| `billing_error_correction` | Correcting a billing error |
| `fraud_removal` | Removing credits after proven fraud |
| `refund_shortfall_resolution` | Resolving a recorded refund shortfall |
| `dispute_resolution` | Resolving a dispute |
| `reconciliation_correction` | Correcting reconciliation drift |
| `migration_correction` | Correcting a data migration |
| `storage_override` | Overriding storage limits |
| `grace_extension` | Extending a storage grace period |
| `tier_churn_review` | Reviewing repeated tier changes |
| `test_data` | Test data (refused when live payments are on) |

---

## 12. Legal and accounting decision register

The IDs L-A to L-K are kept from the proposal. Each one maps to the existing detailed questions L1–L19 (`docs/compliance/billing-consumer-disclosures.md`) and T1–T10 (`docs/billing/tax-questions.md`), which are also kept.

**No conclusions are drawn here. No item blocks test-mode implementation. Every item blocks live billing.**

| ID | Commercial question | Technical implications | What the reviewer needs | Maps to | Blocks test mode | Blocks live |
|---|---|---|---|---|---|---|
| L-A | VAT on four tiers, packs and add-on at inclusive prices; place of supply; OSS | `TAX_MODE`, Stripe Tax, separate prices if ex-VAT for B2B | Prices, customer countries, B2B/B2C split, registration status | T1–T9 | No | Yes |
| L-B | UK (DMCC Act 2024 subscription regime) and EU consumer rules for tiers and the annual add-on | Reminder e-mails, cancellation flow, key-information screens | Flows, portal screens, templates | L13–L16 | No | Yes |
| L-C | Cancellation rights, 14-day right and waiver for subscriptions, packs, add-on and signup credits | Consent capture (not built until reviewed) | Checkout steps, what is supplied immediately | L5–L12 | No | Yes |
| L-D | Fairness of credit expiry and rollover (D59, D60, D62) | Lot expiry rules | §2 rules and examples | L3, L8 | No | Yes |
| L-E | Purchased credits on closure, suspension and fraud; refund of unused credits | D66, D75 | §9 | L8, L9, D5 | No | Yes |
| L-F | Signup credits: no monetary value, non-refundable, expiry | D62, D63 | Terms draft | L3 | No | Yes |
| L-G | Subscription refunds (full and partial), proration refunds | D6 rule per lot | §2.4, `stripe.md` §6 | L8 | No | Yes |
| L-H | Add-on cancellation and grace wording; access to documents above the limit | D71 | §7.3 | L5, L9 | No | Yes |
| L-I | Retention and deletion after cancellation and closure; 10-year PIF access; member rights | D18, D10, D48 | Data inventory, retention table | L18, D18 | No | Yes |
| L-J | Invoices and receipts content, trader identity, billing e-mails | Stripe invoice settings; D31 templates | Templates, Stripe invoice sample | L2, L17, T8 | No | Yes |
| L-K | Revenue recognition of credits with rollover, expiry and the annual add-on | Ledger exports by lot | Lot model, expiry rules | T10 | No | Yes |

---

## 13. Proposed ADR summary

`docs/architecture/adr/0006-commercial-billing-revision.md` is **Proposed — Awaiting Owner Approval**. It covers the 15 sections the brief requires:

1. Status.
2. Context.
3. Existing decisions (verified table).
4. Commercial model.
5. Credit-lot architecture.
6. Consumption order.
7. Rollover and expiry, including the corrected example.
8. Purchased-credit policy.
9. Storage.
10. Stripe (separate subscriptions; old prices recognised).
11. Plan changes (portal only; top-up from paid invoice lines).
12. Security.
13. Consequences.
14. Alternatives.
15. Unresolved decisions and required approvals.

It marks nothing accepted and does not change ADRs 0001–0005.

**Location issue:** ADRs 0001–0005 are in `docs/decisions/` and CLAUDE.md lists them there. Recommendation: on acceptance, move the file to `docs/decisions/0006-commercial-billing-revision.md` and add it to CLAUDE.md's ADR list. This is a documentation change, which needs your go-ahead.

**Also needed on acceptance:**

- A decision register update. This report is the proposed update: §4 and §16. `docs/decisions/0001-open-decisions.md` itself was **not** edited, because the brief limits this stage to two files.
- Updates to CLAUDE.md §3/§4, `credit-engine.md` and `stripe.md`.

---

## 14. Revised Stage 7.1–7.10 roadmap

### 14.1 Changes to the proposed sequence (with reasons)

1. **Refund, dispute and reconciliation functions move into 7.1.** `refund_purchase`, `record_dispute`, `app.dispute_hold`/`app.dispute_release`, `void_allowance_for_refund` and `reconcile_balances` read the pooled purchased columns that 7.1 replaces. Behaviour cannot be preserved without rewriting them. 7.7 keeps only the new cases (rollover lots, tiers, add-on).
2. **The `sellable` flag moves into 7.3** (F2), so retiring old plans never breaks recognition.
3. **The signup grant (7.2) waits for D63, and its trigger point changes** (F1): lazily after e-mail confirmation.
4. **Stage 7.5 (storage limits) is independent of the credit work.** It may run directly after 7.1 if you prefer. The default order is kept for simpler review.
5. **N10 enforcement is a precondition inside 7.9,** not an optional item.

### 14.2 Stage table

Every stage ends with:

- the full local gate: lint, format, typecheck, unit, db, build, no-faults, audit, e2e;
- **green CI**;
- a stage report;
- **your acceptance review** before the next stage starts.

| Stage | Objective and scope | Dependencies | DB changes | App changes | Stripe | Security controls | Tests | Acceptance criteria | Risks | Exclusions | Owner approval needed first |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **7.1** Credit lots, no behaviour change | Lots for allowance and purchase; rewrite hold, consume, release, expire, refund, dispute, reconcile, summary | 7.0 accepted | `credit_grants`; `grant_id` on reservations and ledger; enum values; data migration; rollback | Summary reader (additive) | None | Permission matrix; RLS read-only for members; no grants | All existing tests unchanged + lot invariants, property test (10,000 random ops), 20-way race, lock-order deadlock test (200 iterations) | db suite ≥ 444 green with **no** expected-value edits; reconciliation clean; CI green | Core financial regression | Rollover, signup, tiers, storage | ADR 0006 §4–§5 architecture; legacy migration approach; 7.1 scope |
| **7.2** Rollover and signup | Two-period lots; signup lot; flags `credit_rollover`, `signup_grant` default off | 7.1; D59, D60, D62, D63 | Flags; `profiles.signup_grant_used_at`; expiry rule | Lazy grant hook in `ensure_credit_state` | None | Signup eligibility; confirmed e-mail check | Example of §2.3 exactly; boundaries T−1 µs/T/T+1 µs; month-end anchors; 10 concurrent creations | Exact numbers; flags off = 7.1 behaviour | Wrong expiry | Tiers | D59, D60, D62, D63 |
| **7.3** Catalogue v2 | Tier and add-on products; `sellable`; checkout keys | 7.1; D61, D64, D67 | `credit_products` kind `storage_addon`, `tier_rank`, `file_limit`, `sellable`; relax `credits > 0` for add-on | `pricing.ts`, `catalog.ts`, checkout | Create v2 test prices via the script; old prices untouched | Live guard re-tested; amounts checked | Contract (stripe-mock), unit | Test catalogue exactly per approved D64/D67; legacy prices still recognised | Price mismatch | Switching | D61, D64, D67 |
| **7.4** Plan changes | Portal v2; tier-change table; top-up; anchor review | 7.3; D7, D65, D76 | Tier-change table (append-only); top-up logic | Portal session flow | Portal v2 config (test) | No server-side plan updates; paid-invoice-only top-ups | Lifecycle rows of §2.4; replay and out-of-order; property test over switch sequences | No grant without a paid invoice; cap holds | Schedule overwrite | Annual tiers | D7, D65, D76 |
| **7.5** Storage limits | File count, bytes, D69 counting, concurrency | 7.1 (logically independent); D67, D68, D69, D70 | `app.storage_limits`; counting function; override column | Upload error messages | None | Advisory lock; server-side limits | 50/51 boundary; replacement at limit; rejected not counted; 20-way race; downloads unaffected | Exact boundaries | Blocking legitimate replacements | DOC/XLS | D67, D68, D69, D70 |
| **7.6** Storage add-on | Annual subscription; grace | 7.3, 7.5; D71 | `storage_entitlements` | Add-on checkout; storage card | Add-on checkout and portal cancel (test) | Server-side entitlement | Purchase, renewal, failure, grace day 29/30/31, renewal in grace, refund | 500 → 50 exactly at `paid_through + grace` | Grace drift | – | D71 |
| **7.7** Refund, dispute, reconciliation extensions | Rollover lots, top-up lots, add-on cases; reconciliation of add-on | 7.2, 7.4, 7.6 | Function updates | Handlers | None | D6/D8 unchanged | Refund of a period with rollover; dispute on a top-up; add-on dispute | Previous lot untouched; shortfall recorded | Shortfall errors | Refund button | None beyond earlier |
| **7.8** Billing page and e-mails | Credits page v2; new templates | 7.1–7.7; D73; D66 wording draft | None | UI; templates | None | Wording detector; no addresses in payloads | E2E; template tests | §2.3 numbers shown correctly | Confusing labels | Live e-mail (D31) | D73 |
| **7.9** Admin database functions | Views and functions; N10 closed for them; D75 freeze | 7.7; D74, D75 | Admin functions with JWT identity and `aal2` checks | Admin server helpers (no UI) | None | §11.2 in full | Refusal without `aal2`; reason required; audit written; caps | N10 closed for all billing entry points | Privilege gaps | Console UI | D74, D75 |
| **7.10** Regression and report | Full gate; opt-in Stripe test-mode run; report | All | – | – | Test-mode run only | Review | All suites; Stage 4 B-tests with lots | Report with evidence; CI green | – | Next milestone | – |

---

## 15. Implementation dependencies

| Dependency | Needed for | Status |
|---|---|---|
| ADR 0006 acceptance (architecture) | 7.1 | Awaiting owner |
| D59, D60, D62, D63 | 7.2 | Awaiting owner |
| D61, D64, D67 | 7.3 | Awaiting owner |
| D7, D65, D76 | 7.4 | Awaiting owner |
| D68, D69, D70 | 7.5 | Awaiting owner |
| D71 | 7.6 | Awaiting owner |
| D73 (+ D66 draft wording) | 7.8 | Awaiting owner |
| D74, D75, N10 | 7.9 | Awaiting owner |
| D4 | DOC/XLS only | Open |
| D12 | Public launch of signup credits | Open |
| D18, D30, D31, T1–T10, L-A–L-K | Live billing | Open |

**Paid services.** None are required for Milestone 7 test-mode work. The Stripe test account, stripe-mock, ClamAV and Mailpit are already used.

---

## 16. Outstanding owner approvals and approval checklist

| ID | Recommended option | Other viable options | Consequences | Blocks 7.1? | Blocks later / live |
|---|---|---|---|---|---|
| ADR 0006 §4–§5 | Lots with oldest-expiring order; no transfer | Keep pooled purchased balance | Lots: exact refunds and traceability, a larger rewrite. Pooled: smaller, but approximate per-pack refunds and two models | **Yes** | All of M7 |
| Legacy migration approach (§6) | Allowance → lots with original expiry; purchased by payment + one legacy lot | One legacy lot for all purchased | Per payment: exact D6/D8 on old packs. Single lot: simpler, less exact | **Yes** | – |
| 7.1 scope incl. refund, dispute, reconcile (§14.1) | Approve | Keep the original split | Original split cannot preserve behaviour | **Yes** | – |
| D59 | Oldest-expiring first | Newest first | Newest first contradicts the corrected rule and the example | No | 7.2 |
| D60 | Lots keep nominal expiry on cancel, expiry or downgrade | Expire at end of paid entitlement | Second option takes credits paid for; disclosure risk | No | 7.2; live (L-D) |
| D61 | No annual tiers; old plans not sellable, still recognised | Annual tiers | Annual tiers add liability and revenue-recognition work | No | 7.3 |
| D62 | Signup credits expire after 12 months | No expiry | No expiry: permanent liability on dormant accounts | No | 7.2; live (L-F) |
| D63 | Per org + per verified creator, lazily after confirmation; CAPTCHA before launch | Per organisation only | Per organisation only is farmable | No | 7.2; public launch (D12) |
| D64 | Approve tiers as proposed | Amend | Sets catalogue v2 | No | 7.3 |
| D7 | Portal-only switching: upgrade now, downgrade at period end | Cancel and re-subscribe | Re-subscribing loses calendar continuity; worse UX | No | 7.4 |
| D65 | Proration invoiced; top-up on paid invoice, capped | No proration | Without proration the cap is not sufficient (§5 C5) | No | 7.4 |
| D76 | Anchor changes → review, no grant | Re-base calendar | Re-basing adds overlap logic | No | 7.4 |
| D66 | No time expiry; frozen under suspension; removal only by refund, lost dispute, audited fraud action or closure (legal) | "Good standing" wording | "Good standing" is broader and riskier | No | 7.8 wording; live (L-E) |
| D75 | Freeze mechanism, no deletion | No suspension in v1 | Without it, abuse can only be handled by removal | No | 7.9 |
| D67 | £10/year; 50 / 500 files | Amend | Sets add-on catalogue | No | 7.3, 7.5, 7.6 |
| D68 | 25 MiB per file; byte limits ≤ file count × 25 MiB, values chosen by the owner | Other values | Storage cost exposure | No | 7.5 |
| D69 | A: file count excludes rejected, superseded and deletion-requested; bytes count all retained originals except rejected | B: count all | B blocks replacing outdated CPSRs at the limit | No | 7.5 |
| D70 | Keep six formats; DOC/XLS only after D4 | Enable DOC/XLS now | Enabling now introduces macro malware risk with no hosted scanner | No | 7.5 |
| D71 | 30-day grace after `paid_through` in all cases | No grace after refund or dispute | Simplicity vs firmness | No | 7.6; live (L-H) |
| D72 | Defer | Per-tier budgets now | A per-tier promise of a disabled feature | No | – |
| D73 | Add expiry reminder (7 days), plan-change and storage notices; test transports only | None | Better transparency; legal L13/L14 | No | 7.8 |
| D74 | Reason codes in §11.3 | Amend | Controls manual financial actions | No | 7.9 |
| ADR file location | Move to `docs/decisions/` on acceptance | Keep in `docs/architecture/adr/` | Two ADR locations cause confusion | No | – |

**Legal and accounting:** L-A to L-K, L1–L19 and T1–T10. None block test-mode stages; all block live billing (§12).

---

## 17. Confirmation that no implementation was performed

In Stage 7.0:

- **No changes to code or the database:** no application source, migration, schema, function, trigger, RLS policy, test or workflow.
- **No changes to Stripe:** no product, price, subscription, portal configuration or test-account object, and no Stripe API call.
- **No changes to entitlements or uploads:** no credit balance, entitlement, storage quota or upload behaviour.
- **No changes to configuration or infrastructure:** no environment variable or configuration file, and nothing in Supabase (hosted or local schema) or Vercel. No deployment.
- **No changes to AI, payments or data:** no AI activation, no live payment functionality, and no customer data or original documents modified.

**Files created:** exactly two documentation files.

- `docs/architecture/adr/0006-commercial-billing-revision.md` (Proposed — Awaiting Owner Approval);
- `docs/reviews/milestone-7-stage-0-decision-report.md` (this report).

Stage 7.1 has not been started. It waits for your explicit approval of ADR 0006 and the decisions marked "Blocks 7.1".

---

## Addendum (2026-12-16): owner position after Stage 7.0

This addendum is appended. Sections 1–17 above are the historical record and are unchanged.

**Owner position (conditional approval):**

- The credit-lot architecture is approved **in principle**.
- The revised Stage 7.1 scope, including the refund, dispute and reconciliation rewrites, is approved **in principle**.
- Implementation authorisation depends on a dedicated legacy data migration specification. It is now provided in `docs/reviews/milestone-7-stage-1-legacy-migration-spec.md`.

**Unchanged:**

- ADR 0006 remains **Proposed — Awaiting Owner Approval**. It is not accepted.
- D59–D76 keep the status given in §4 and §16. None is approved by this addendum.
- Stage 7.1 has **not** started.

**Findings from the migration specification that affect this report** (recorded, not applied to the sections above):

- **M1.** Purchased credits are fungible in the current code:
  - refunds and dispute holds take from the pooled `purchased_available` (`public.refund_purchase`, `app.dispute_hold`, migration 1800);
  - consumption never recorded a payment.

  Stage 7.1 therefore keeps one pooled purchased lot per organisation, replacing "one lot per payment" in §6 and ADR 0006 §4. Per-payment lots become proposed decision **D77**, for before Stage 7.7.
- **M2.** The "zero-quantity opening ledger row per lot" in §6 is withdrawn. The migration writes no ledger rows; existing rows map to lots by a deterministic rule.

Both need your approval (specification §12.4).

---

## Addendum 2 (2026-12-16): Stage 7.1 specification corrections

This addendum is appended. Sections 1–17 and the first addendum are the historical record. The only edits to them are two dated "Superseded" annotations in §6, which leave the original text in place.

**Consistency amendments made (documentation only):**

- **ADR 0006 §4** now states:
  - Stage 7.1 uses **one pooled purchased-credit lot per organisation**;
  - **historical purchased-credit consumption is not attributed to individual payments**;
  - **per-payment purchase lots are deferred to D77**;
  - **no opening ledger rows are created**.

  Consistency lines were also amended in ADR §7, §13 and §14. The ADR stays **Proposed — Awaiting Owner Approval**.
- **§6 of this report:** the "one lot per payment", `legacy_migration` lot and opening-row statements are marked superseded (above).
- **Stage 7.1 specification:** revised with the owner's seven corrections (ledger fingerprint, subscription reconciliation, purchased reservation preconditions, dispute accounting trace, subscription ownership trigger, atomicity testing, scale and lock evidence). See its revision note.

**Unchanged:**

- ADR 0006 is not accepted.
- D59–D77 keep their status. None is approved by this addendum.
- Stage 7.1 has **not** started.
