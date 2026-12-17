# ADR 0006 — Commercial and billing revision (Milestone 7)

- **Status:** Proposed — Awaiting Owner Approval
- **Date:** 2026-12-16
- **Proposed by:** Stage 7.0 review (`docs/reviews/milestone-7-stage-0-decision-report.md`), based on the Milestone 7 proposal (`docs/reviews/milestone-7-commercial-billing-proposal.md`, commit `8baf308`).
- **Would amend, once accepted:**
  - [ADR 0002](../../decisions/0002-approved-architecture-decisions.md) §1 (customer routes and prices) and §6 ("allowance is always consumed first");
  - CLAUDE.md §3 and §4A;
  - `docs/billing/credit-engine.md` §2–§4 and §8.
- **Does not change:**
  - [ADR 0003](../../decisions/0003-generation-charging-privacy-and-preservation.md) (what is charged);
  - [ADR 0004](../../decisions/0004-corrections-versus-material-changes.md) (corrections);
  - [ADR 0005](../../decisions/0005-final-generation-eligibility.md) (eligibility);
  - D6 and D8 (refund and dispute policy);
  - D27, D28 and D29;
  - D37 (generation off);
  - the AI gate.
- **Amended:** 2026-12-16, §4 (purchased lots and legacy migration), §7 and §13, to align with the Stage 7.1 legacy migration specification (`docs/reviews/milestone-7-stage-1-legacy-migration-spec.md`, findings M1 and M2). The amendment does not change the status.
- **Owner decisions recorded 2026-12-16 (Stage 7.2):** D59 option A, D60 option A, D62 (12 months from grant) and D63 (three credits, once per organisation, creator verified, lazy grant; CAPTCHA before launch; pre-existing organisations eligible only where the original creator is reliably identified, never a later owner; all plans) are approved. See `docs/decisions/0001-open-decisions.md` and `docs/reviews/milestone-7-stage-2-specification.md`. The ADR's status does not change: its other items stay proposals.
- **Owner decisions recorded 2026-12-17 (Stage 7.3b commercial):** D61 (retire £2/£18 from sale, keep recognised, grandfather), D64-A (tiers in §3 approved for Stripe test-mode implementation only; live prices need re-approval; Business subject to benchmarking), D64-B (annual billing deferred) and D64-C (packs unchanged) are approved. CLAUDE.md §3 was amended accordingly. See `docs/decisions/0001-open-decisions.md` and `docs/reviews/milestone-7-stage-3b-commercial-decision-assessment.md`. Stage 7.3b implementation is not authorised. **The ADR's status does not change:** its other items stay proposals.
- **Location note:** ADRs 0001–0005 live in `docs/decisions/`. This file is placed where the Stage 7.0 brief asked for it. On acceptance it should move to `docs/decisions/0006-commercial-billing-revision.md` so all ADRs stay in one place (report §13).

Nothing in this ADR is approved. Every rule below is a proposal or recommendation until the owner accepts it, item by item, in the report's approval checklist (§16). Until then the existing model stays authoritative and implemented:

- £2/month or £18/year;
- 5 credits per allowance period, expiring at period end;
- free customers with no credits;
- a placeholder byte quota.

## 1. Context

The owner proposed a new commercial model for Milestone 7: a Free plan with 3 one-time credits, four monthly tiers, one-period rollover of subscription credits, unchanged credit packs, and a file-count storage model with a £10/year extended-storage add-on.

Several parts contradict decisions that are approved and implemented. The Milestone 7 proposal (§2.4, C1–C10) identified these and Stage 7.0 verified them.

The proposal's worked rollover example contradicted its own consumption rule (C1). The owner has since given the corrected example, which this ADR adopts (§6).

## 2. Existing decisions and constraints (verified)

| Item | Where | Status |
|---|---|---|
| Two routes; free customers **never** receive an allowance; £2/£18 | ADR 0002 §1; `docs/decisions/0001-open-decisions.md` resolved #1 | Approved, implemented |
| Two balances, **allowance consumed first** | ADR 0002 §6; `app.hold_credit` (migration 1800) | Approved, implemented |
| Allowance expires at period end; no accumulation; 5 per period; annual = 12 × 5 | CLAUDE.md §4A; `app.expire_allowances`, `app.ensure_allowance_locked` (migration 0600) | Approved, implemented |
| Only a new major version costs 1 credit | ADR 0003 §1; `request_generation` (migration 1900) | Approved, implemented |
| Pack refunds remove unused credits proportionally | D6; `public.refund_purchase` (1800) | Approved, implemented |
| Dispute holds | D8; `public.record_dispute`, `app.dispute_hold` (1800) | Approved, implemented |
| Owners and admins pay; duplicate subscriptions to review; 30-minute checkout | D27, D28, D29 | Approved, implemented |
| Plan switching | D7, open; portal `subscription_update.enabled = false` (`lib/payments/catalog.ts`) | Open |
| Purchased credits: no expiry; wording | D5, open; "while the account exists" (`credit-engine.md` §1) | Open |
| Storage quota values | D3 placeholders: `STORAGE_QUOTA_DEFAULT_BYTES` = 250 MiB, `UPLOAD_MAX_FILE_BYTES` = 25 MiB (`lib/config.ts`) | Open |
| Hosted malware scanner | D4, open; ClamAV in dev and CI only | Open |
| CAPTCHA | D12, open; `lib/security/captcha.ts` prepared, not active | Open |
| Retention and deletion | D18, open | Open |
| Legal review for live payments | D30, open | Open |
| Live e-mail provider | D31, open | Open |
| Admin SQL trusts the passed admin id; no MFA check in SQL | N10, open; e.g. `public.admin_adjust_credits` checks `app.is_platform_admin(p_admin)` only | Open |
| Stripe test mode only; live keys refused | `lib/config.ts` (`ALLOW_LIVE_PAYMENTS`) | Approved restriction |

## 3. Decision (proposed): commercial model

| Plan | Price (tax-inclusive, proposed) | Credits | Nature |
|---|---:|---:|---|
| Free | £0 | 3 | One-time signup grant (not an allowance) |
| Starter | £5.00 / month | 5 per billing period | Subscription |
| Basic | £7.00 / month | 10 per billing period | Subscription |
| Professional | £10.00 / month | 20 per billing period | Subscription |
| Business | £14.00 / month | 40 per billing period | Subscription |

**Unchanged rules**

- Credit packs: £1.29 / £6.45 / £12.90 / £32.25 for 1 / 5 / 10 / 25 credits.
- Charging: ADR 0003.
- Every plan has the same functionality.

**Retiring the old plans**

- The £2 monthly and £18 annual plans stop being **offered**. They are never deleted (§9.3).
- No annual tier is proposed for v1 (D61). **2026-12-17:** retirement approved (D61); annual tier billing deferred (D64-B). The tier table above is approved for test-mode implementation only (D64-A).

**Storage**

- **Standard:** 50 uploaded files per organisation.
- **Extended:** £10/year add-on with 500 uploaded files in total. This replaces the 50; it is not 550.
- Byte limits are configured separately (D68).

## 4. Credit-lot architecture

Each grant is a **lot** in a new table `credit_grants`. The lot carries:

- id and organisation;
- source: `subscription` and `purchased_pool` in Stage 7.1. Later stages add `signup` (7.2), `admin_grant` (7.9) and, only if D77 is approved, `purchase`. There is no `legacy_migration` source;
- source reference (allowance; for the pooled lot, the organisation);
- amounts: `granted`, `consumed`, `held`, `expired`, `restricted`, `revoked`;
- `granted_at`;
- `expires_at` (null = no time-based expiry);
- `idempotency_key` (unique);
- the creating actor.

**Derived fields**

- `remaining = granted − consumed − held − expired − restricted − revoked`.
- A check constraint keeps it ≥ 0.

**Ledger and consumption history**

- The ledger `credit_transactions` stays append-only (trigger `credit_transactions_append_only`).
- It gains a `grant_id`, so each lot's consumption history is its ledger rows.
- Reservations (`credit_reservations`) gain a `grant_id`.

**Lifecycle (unchanged)**

- Hold, commit and release are unchanged:
  - `request_generation` holds;
  - `commit_generation` consumes;
  - release happens on dead or cancelled jobs, with the D56 refusal while a job is live.
- The lock order is credit balance → generation job → job (migration 2700).
- `credit_balances` remains the per-organisation lock row and becomes a cache.

**Purchased credits (amended 2026-12-16)**

- **Stage 7.1 uses one pooled purchased-credit lot per organisation** (source `purchased_pool`). Pack purchases, positive administrative adjustments, refunds, dispute holds and releases, and negative adjustments all act on that one lot. This reproduces the existing M4 behaviour exactly: `refund_purchase` and `dispute_hold` take from the pooled `purchased_available` today.
- **Historical purchased-credit consumption is not attributed to individual payments.** The ledger never recorded which pack a used credit came from. The migration does not infer it, for example by first-in-first-out.
- Per-payment refund and dispute bookkeeping stays on `payments`: `credits_clawed_back`, `refund_shortfall` and `credits_restricted`, unchanged.
- **Per-payment purchase lots are deferred to D77.** They would change how D6 and D8 are applied when an organisation holds more than one pack (specification §0, M1). D77 is decided before Stage 7.7 and, if approved, applies to new purchases only.
- (Superseded text, kept for the record: "The pooled purchased balance is replaced by one lot per payment. This makes D6 and D8 exact per pack.")

**Legacy migration (amended 2026-12-16)**

- Each `subscription_allowances` row becomes one subscription lot with its counters and `expires_at = period_end`. Nothing is extended retroactively.
- Each organisation with purchased ledger history gets one pooled lot. Its values are derived from the ledger and checked against `credit_balances`.
- **No opening ledger rows are created.** The migration writes no ledger rows at all. Existing rows map to a lot by a deterministic rule (`app.ledger_grant_id`), and `grant_id` is set only on rows written after the migration.
- The full procedure, preconditions, postconditions and rollback are in the Stage 7.1 legacy migration specification.

**No transfer operation**

- There is **no** operation that moves credits between lots or balances.
- Rollover is represented only by a subscription lot's expiry date (§6).

## 5. Consumption order

When a credit is held, the server selects the active lot with remaining credits in this order:

1. `expires_at` ascending, with non-expiring lots last;
2. then `granted_at`;
3. then `id`.

The server locks that lot inside the organisation's balance lock.

- **Purchased lots never expire,** so they are always used after every expiring lot. This preserves the intent of ADR 0002 §6 ("allowance first") and generalises it to "soonest-expiring first".
- **Wording change:** a Free signup lot with an expiry (D62) can now be used before a subscription lot that expires later. The ADR 0002 §6 wording therefore changes, even though purchased credits are still used last.

## 6. Rollover and expiry rules

### 6.1 Expiry calculation

Period boundaries come from the existing calendar:

- `app.period_bounds`: period k = `[anchor + k months, anchor + (k+1) months)`;
- month arithmetic counts from the original anchor day, clamped to the end of the month.

The lot for subscription period k has `expires_at = end of period k+1 = anchor + (k+2) months`, clamped the same way.

- A lot expires when `app.now() >= expires_at` (the end is exclusive, as for allowances today).
- At expiry, the remaining credits become `expired`, with one `grant_expiry` ledger row.
- Held credits are not expired. If they are released later, they return to their lot and, if it has expired, expire at once (the existing rule).
- A lot that expires with 0 remaining writes no ledger row (nothing moved). Its status becomes `expired`.

**Accumulation bound.** At most two subscription lots are live at any time (periods k and k+1). Subscription credits available therefore never exceed 2 × the tier's credits. Unlimited accumulation is impossible by construction.

### 6.2 Correct worked example (Professional, 20 per period)

| Step | Lot M1 (expires end of M2) | Lot M2 (expires end of M3) | Lot M3 (expires end of M4) | Available |
|---|---:|---:|---:|---:|
| Month 1: grant 20 | 20 | – | – | 20 |
| Month 1: use 12 (all from M1) | 8 | – | – | 8 |
| Month 2: grant 20 | 8 | 20 | – | 28 |
| Month 2: use 15 (8 from M1, which expires first; then 7 from M2) | 0 | 13 | – | 13 |
| End of Month 2: M1 expires | 0 (0 expired) | 13 | – | 13 |
| Month 3: grant 20 | – | 13 | 20 | 33 |

- **No credits expire at the end of Month 2. Thirteen credits roll over into Month 3.**
- **Continuation, for checking:** if 5 are used in Month 3, they come from M2 (13 → 8). At the end of Month 3, M2 expires with **8** expired. M3 (20) rolls into Month 4.
- **Arithmetic check:** 20 + 20 + 20 granted = 12 + 15 + 5 used + 8 expired + 20 remaining.

### 6.3 Rollover in lifecycle events (recommended defaults; all need approval, report §2.3)

| Event | Recommended default |
|---|---|
| Downgrade | Takes effect at the next period. Existing lots keep their amount and expiry |
| Upgrade | Takes effect at once after the prorated invoice is paid. A top-up lot for the difference, with the same expiry as the current period's lot (§10) |
| Cancellation (at period end) | No new lots. Existing lots keep their nominal expiry (D60 option a, approved) |
| Subscription expiry or deletion | As cancellation |
| Failed renewal | No new lot until paid; existing lots keep their expiry |
| Reactivation (new subscription) | New calendar from the new anchor; old lots unaffected |
| Refund of a period's invoice | That period's lot only (D6 rule); the earlier rolled-over lot is untouched |
| Dispute | D8 per lot of the disputed payment |
| Billing-date (anchor) change | Not supported in v1: sent to review, no grant (§10) |
| Partial first period | Full grant for period 0 (as today); no pro-rata credits |
| Purchased lots | No time-based expiry (§7) |
| Signup lot | 12 months from grant, fixed at grant (D62, approved) |
| Account closure | Per D18 and D66; nothing deleted by Milestone 7 |

## 7. Purchased-credit policy (proposed; owner and legal approval required)

- **Expiry:** purchased credits have **no time-based expiry**.
- **Not affected by:** subscription cancellation, subscription expiry, or failed subscription payments.
- **Removed only by:**
  - a refund (D6), taken from the organisation's pooled purchased lot exactly as today (§4);
  - a lost dispute (D8);
  - an audited administrative adjustment for proven fraud or error, with a reason code;
  - account closure, with the treatment decided under D66 and legal review L-E.
- **Suspension:** a platform suspension for abuse may **freeze** use. A freeze makes credits unusable but never deletes them. No suspension mechanism exists today. It is decision D75.
- **Wording:** "while the account exists" is the precise technical statement. "While the account is in good standing" is broader and needs a definition. Final wording is D66 (extends D5) with legal review.
- **Records:** financial records (ledger and payments) are kept for accounting retention even after customer data deletion (D18; legal review L-I).

## 8. Storage entitlement architecture

**Tables and limits**

- New table `storage_entitlements`: one row per add-on subscription, holding status and `paid_through`. The grace end (`paid_through` + configured days) is derived, not stored.
- Effective limits come from `app.storage_limits(org)`. The configured values are file limits 50 and 500, a byte limit per tier (D68), the per-file maximum (`UPLOAD_MAX_FILE_BYTES`, existing) and an upload concurrency limit. The existing `organisations.storage_quota_bytes` stays as the admin override.

**Enforcement**

- Limits are enforced only when an upload starts, in `public.create_upload_intent`, under the existing per-organisation advisory lock (migration 1100).
- Reading, downloading, exporting and generating are never blocked by storage state.
- Nothing is ever deleted because an entitlement ends.

**Counting (D69, recommended option A):** an original counts while it is quarantined or available, is not superseded by an available replacement, and has no deletion request.

- Rejected uploads do not count.
- Replacing a document does not change the count.
- Today's `app.storage_used_bytes` (migration 1000) counts every non-generated row, including rejected ones. That changes under D69.

**Formats (D70)**

- The existing six stay: PDF, PNG, JPEG, CSV, DOCX, XLSX (`lib/storage/inspect.ts`, `quarantine` bucket allow-list in migration 0500).
- DOC and XLS are not enabled before a hosted scanner (D4) and an approved macro policy.

**Lifecycle**

- Add-on paid: 500 files.
- Failed renewal or cancellation: 500 until `paid_through`, then a grace period (30 days proposed), then 50.
- Over the limit: new uploads refused; everything else continues.
- Plan subscription changes do not affect storage.

## 9. Stripe subscription architecture

### 9.1 Separate subscriptions

The storage add-on is a **separate annual Stripe subscription**, not an item on the monthly plan subscription.

- Stripe's documentation states that in classic billing mode all items of a subscription must share one interval. Monthly plus annual on one subscription needs the "flexible" billing mode (mixed-interval subscriptions), checked in Stripe's documentation for this review.
- The existing webhook refuses any plan subscription that does not have exactly one item (`lib/payments/webhook.ts`, "unexpected subscription items").
- The existing plan path therefore stays single-item and well-tested.

### 9.2 Plan family vs add-on family

- `subscriptions` (and `subscriptions_one_live_per_org`) stays the **plan** family.
- `storage_entitlements` holds the add-on.
- D28 duplicate detection applies per family.
- Webhooks route on the product kind of the fetched price.

### 9.3 Catalogue v2 (test mode only)

- New prices with new lookup keys (`pif_<key>_v2`):
  - four plan prices;
  - the existing pack prices, reused;
  - one annual storage price.
- **Old prices stay recognised.** `public.product_for_stripe_price` returns only `active` products (migration 1700). The webhook sends an unrecognised plan price to review and grants nothing (`lib/payments/webhook.ts`, "price is not one of our plans"). Old prices must therefore **stay recognised** while any subscription uses them. Proposed: separate "offered at checkout" from "recognised for existing subscriptions" (a `sellable` flag), rather than setting `active = false`.
- Nothing is deleted in Stripe or the database.

### 9.4 Unchanged

- Checkout, fetch-on-event, idempotent handlers and reconciliation fan-out (migration 2900) stay.
- Test mode only and `livemode = false`; live keys refused (`lib/config.ts`).
- `TAX_MODE = off`; prices are tax-inclusive.

## 10. Plan-change rules (proposed; requires D7)

**Where changes happen**

- Plan changes happen **only through the Stripe Customer Portal** (a v2 configuration). The server never updates a plan subscription.
- This is what keeps the app from overwriting a downgrade the portal has scheduled. The portal implements a scheduled downgrade with a subscription schedule, which a direct update can overwrite (Stripe documentation).

**Upgrades**

- Upgrades are immediate, with proration invoiced at once (D65).
- The top-up lot is granted on `invoice.paid` for that invoice. The tier is taken from the **invoice line's price**, not from the subscription's current state, so a delayed event cannot grant for a tier the customer has since left.
- `top_up = max(0, credits(tier on the paid invoice) − credits already granted for period k)`.
- The idempotency key is `alloc:{subscription}:{k}:tier:{price}`.
- Granted credits in a period therefore never exceed the highest **paid** tier in that period.

**Downgrades**

- Downgrades are scheduled for period end through the portal.
- The next period's lot uses the tier in effect at its start.

**Anchor changes**

- A changed `billing_cycle_anchor` on an existing subscription goes to review and grants nothing (v1).

**Until D7 is approved and tested,** the portal keeps `subscription_update.enabled = false`.

## 11. Security and financial integrity

**Unchanged controls**

- Verified webhooks.
- Grants keyed on Stripe ids.
- Per-organisation serialisation.
- Lot and ledger check constraints (no negatives).
- Unique keys (no duplicate grants).
- One held reservation per version (no double charge).
- The `commit_generation` replay guard.
- Append-only ledger.
- No table grants; definer functions only; no PUBLIC EXECUTE (migration 2200).
- Permission-matrix and RLS isolation tests.
- Daily reconciliation that reports drift and never repairs.

**Admin functions**

- Every administrative financial function must check platform-admin identity **and** MFA (`aal2`) inside SQL before the Admin Console is operational (N10).
- Each needs a reason code and free text, and is audited.
- Organisation owners never get platform privileges.

## 12. Consequences

- **Positive:**
  - more tiers;
  - fairer unused-credit handling;
  - exact per-pack refunds;
  - file-count storage that is easy to explain;
  - every movement traceable to a lot.
- **Negative:**
  - The core credit functions are rewritten. Mitigation: Stage 7.1 changes no behaviour, and the existing tests keep their expected values.
    **Amended 2026-12-16 (Stage 7.1 specification Revision 3, proposed):** in Stage 7.1 the core credit functions are **not** rewritten. Four row triggers maintain the lots, so credit calls in progress during the migration stay consistent (`docs/reviews/milestone-7-stage-1-spec-revision-3.md`). Later stages that change credit function bodies follow that document's rule S4.
  - Two subscription families to reconcile.
  - Signup credits create an abuse surface (D63, D12).
  - More customer-facing disclosures (L-B, L-C, L-D).
- **Documents to update once accepted:**
  - ADR 0002 §1 and §6, superseded in part (the ADR itself stays as the historical record);
  - CLAUDE.md §3 and §4A;
  - `credit-engine.md`, `stripe.md`;
  - `docs/compliance/billing-consumer-disclosures.md` (L3, L4, L9);
  - the decision register.

## 13. Alternatives considered

| Alternative | Why not recommended |
|---|---|
| Rollover by transferring unused credits into a "rollover balance" | Extra movement type, a double-count risk, and no gain over expiry dates |
| Newest-first consumption (the original example's numbers) | Contradicts the stated rule; less favourable to customers |
| One mixed-interval subscription (flexible billing mode) | Needs a new billing mode and multi-item handling throughout the tested plan path |
| Keep pooled purchased balance, add lots only for subscriptions | Two models to reconcile. **Amended 2026-12-16:** Stage 7.1 keeps the pooled purchased semantics, but as one `purchased_pool` lot in the same lot model, so there is still one model. Per-payment lots are D77 |
| Server-side plan changes via the API | Risk of overwriting portal-scheduled downgrades; more code |
| Set old prices `active = false` | Would send any remaining subscription on them to review (§9.3) |
| Count every stored original (D69-B) | A customer at the limit could not replace an outdated CPSR |

## 14. Unresolved decisions

- D7.
- D64 is resolved in part and D61 in full (approved 2026-12-17: D61, D64-A for test mode, D64-B deferred, D64-C); D65–D75 stay open (D75 is added by Stage 7.0). D59, D60, D62 and D63 were approved on 2026-12-16 for Stage 7.2.
- D77 (per-payment purchase lots; added by the Stage 7.1 specification).
- D3 values (via D68).
- D4 (for DOC/XLS).
- D12.
- D18.
- D30.
- D31.
- N10.
- T1–T10.
- Legal matters L-A to L-K.

See `docs/reviews/milestone-7-stage-0-decision-report.md` §4 and §16.

## 15. Required owner approvals

Before Stage 7.1 starts, the owner approves:

- this ADR's architecture (§4–§6, §8–§11);
- the decisions the report marks "blocks 7.1".

Commercial values (prices, credits, limits) can be approved later, before the stage that uses them. Live billing additionally needs D30, T1–T10 and the owner's separate approval to activate live payments.
