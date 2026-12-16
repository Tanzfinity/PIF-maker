# Milestone 7: Commercial and Billing Revision: assessment, specification and implementation plan

**Status:** proposal only, awaiting owner review. Nothing here has been implemented.
**Date:** 2026-12-16
**Branch:** `claude/trusting-newton-z6kose`, base commit `10f9128`

This document plans Milestone 7. It is **not** an implementation.

- **What was changed:** no code, migration, database schema, Stripe catalogue, workflow, configuration, infrastructure or existing documentation. The only change is this document.
- **What stays as it is:** D37 (final generation off), AI disabled, and Stripe test mode only.
- **Prices and allowances:** the prices and allowances below are the owner's **proposed** baseline from the Milestone 7 brief. They are not yet approved and are not in the code.
- **Legal and tax matters:** nothing here is a legal or tax conclusion. Items for a lawyer or accountant are marked as such (§15).

Notation:

- **Verified:** checked against the repository at `10f9128` (file, migration or function named).
- **Not verified:** could not be checked here; the reason is given.
- **Proposed:** a recommendation that needs approval.

---

## 1. Executive summary

**What is being proposed**

The brief replaces the approved commercial model with a new one.

- **Current model** (CLAUDE.md §3, ADR 0002, implemented in Milestone 4):
  - one £2 monthly or £18 annual plan with 5 credits per period, which expire at period end;
  - free customers with no credits;
  - credit packs, and a byte-based storage quota placeholder.
- **Proposed model:**
  - a **Free plan with 3 one-time signup credits**;
  - **four monthly tiers**: Starter £5 / 5, Basic £7 / 10, Professional £10 / 20, Business £14 / 40;
  - **one-period rollover** of subscription credits;
  - unchanged credit packs;
  - **organisation-level file-count storage**: 50 files standard, 500 with a **£10/year extended-storage add-on**.

**Main findings**

1. **The existing engine is a strong base.** Milestone 4 delivered the main safeguards, and all of them carry over:
   - verified webhooks and an idempotent, append-only ledger;
   - serialised, per-organisation credit transactions;
   - reservations with release on failure;
   - D6 refunds and D8 dispute holds;
   - fan-out reconciliation (Stage 4.6) and lock order (Stage 4.4).

   Most of Milestone 7 **extends** this engine. It does not replace it.
2. **One structural change is needed: credit lots.** Today there are two kinds of balance:
   - per-period `subscription_allowances` rows;
   - a single pooled purchased balance in `credit_balances`.

   Rollover, a one-time signup grant, and exact oldest-expiring-first consumption all need each grant to be its own **lot**, with its own source, grant date, expiry date, amount and consumption history (§4). This touches the core credit functions (`app.hold_credit`, `app.consume_reservation_locked`, `app.release_reservation_locked`, `app.expire_allowances`, `public.refund_purchase`, `public.record_dispute`, `public.reconcile_balances`). It is the riskiest part of the milestone. It should first land as a **behaviour-preserving refactor** (Stage 7.1), before any commercial rule changes.
3. **The brief's rollover example contradicts its own rule** (conflict **C1**, §3.3):
   - the rule is "oldest-expiring credits are consumed first";
   - the worked example (8 rollover credits expire after 15 of 28 are used) only works if the **newest** credits are consumed first.

   The owner must decide which is intended. This proposal follows the stated rule.
4. **Several approved decisions would be reversed** and need an ADR (proposed ADR 0006) and changes to CLAUDE.md:
   - free customers never receive credits (ADR 0002);
   - no accumulation or rollover (CLAUDE.md §4);
   - the £2 / £18 plans and the annual plan;
   - plan switching disabled (D7 recommendation).
5. **The storage model needs new rules.** Today there is a byte quota only:
   - `app.storage_used_bytes` with a 250 MiB placeholder (D3);
   - no file count;
   - allowed formats PDF, PNG, JPEG, CSV, DOCX and XLSX.

   The brief lists PDF, DOC, DOCX, XLS and XLSX. That **adds** legacy binary Office formats (higher malware and macro risk) and **omits** PNG, JPEG and CSV, which customers can upload today (conflict **C6**).
6. **The add-on cannot share the plan subscription without schema and Stripe changes.**
   - The database allows one live subscription per organisation (`subscriptions_one_live_per_org`).
   - Stripe's classic billing mode needs all items of a subscription to share one interval. Monthly plus annual is possible only with Stripe's "flexible" billing mode (checked in Stripe's documentation).

   Recommendation: a **separate annual add-on subscription** with its own entitlement table (§5, §6).
7. **The Admin Console is still not built.** Milestone 7 should provide the database functions, views and audit events it will use. It should not build the console (§9), and should keep N10 (admin functions must enforce identity and MFA) as an explicit dependency.

**Recommendation:** approve the decisions in §16, then implement in eleven sequential stages (7.0–7.10, §13). Each stage has its own CI gate. The order is:

1. decisions;
2. the lot refactor with no behaviour change;
3. rollover and the signup grant;
4. the catalogue;
5. plan changes;
6. storage limits;
7. the storage add-on;
8. refunds, disputes and reconciliation;
9. customer experience;
10. admin interfaces;
11. regression and report.

---

## 2. Existing architecture assessment

### 2.1 Files and objects inspected

| Area | Inspected (verified at `10f9128`) |
|---|---|
| Brief and decisions | `CLAUDE.md`; `docs/decisions/0001-open-decisions.md`, `0002-…`, `0003-…`, `0004-…`, `0005-…` |
| Billing design | `docs/billing/credit-engine.md`, `docs/billing/stripe.md`, `docs/billing/tax-questions.md`, `docs/compliance/billing-consumer-disclosures.md` |
| Acceptance evidence | `docs/reviews/milestone-4-report.md` (§5 Stripe test-mode run 5/5; §7 billing 33, Stripe contract 4, RLS 21; CI run 49622702727), `docs/reviews/milestone-2-report.md` (D3), `docs/reviews/milestone-6-stage-4-report.md` (billing fan-out, lanes) |
| Pricing and Stripe code | `lib/payments/pricing.ts`, `catalog.ts`, `checkout.ts`, `webhook.ts`, `stripe.ts`, `tax.ts`, `jobs.ts`, `emails.ts`; `app/api/stripe/webhook`; `app/(dashboard)/dashboard/credits/page.tsx`; `app/(dashboard)/dashboard/_actions/billing.ts` |
| Credit code | `lib/credits/index.ts`, `errors.ts` |
| Storage code | `lib/storage/inspect.ts` (`ALLOWED_TYPES`), `lib/storage/index.ts`, `lib/documents/service.ts`, `lib/documents/scan.ts`, `lib/config.ts` (D3 limits), `.env.example` |
| Admin | `lib/auth/admin.ts` (`platformAdminDecision`, `aal2`), `lib/auth/session.ts`, `public.platform_admins`, `app.is_platform_admin` |
| Migrations | `0100` foundation (enums), `0200` tenancy, `0400` billing tables, `0600` credit functions, `0700`/`0800`/`1900` generation, `1000` (quota function), `1100` (upload intent, `data_requests`), `1700` Stripe, `1800` disputes and billing e-mail, `2700` lock order, `2900` billing fan-out |

### 2.2 What exists today

**Tables** (migration `20261215000400_billing_operations.sql` unless stated otherwise)

| Object | Purpose | Notes |
|---|---|---|
| `credit_products` | Catalogue: `key`, `kind` (`subscription` / `credit_pack`), `credits > 0`, `amount_minor`, `interval`, `stripe_price_id` (unique), `tax_behavior`, `active` | `CHECK ((kind='subscription') = (interval is not null))`. `credits > 0` blocks a 0-credit storage product |
| `subscriptions` | One row per Stripe subscription: `status`, `interval`, `billing_cycle_anchor`, `current_period_*`, `cancel_at_period_end`, `entitlement_start`, `paid_through`, `credits_per_period` (default 5) | Unique index `subscriptions_one_live_per_org` (status not in `canceled`, `incomplete_expired`) |
| `subscription_allowances` | One row per subscription period: `period_index`, `granted`, `consumed`, `held`, `expired`, `restricted` (1800), `status` (`active`/`expired`/`voided`) | `UNIQUE (subscription_id, period_index)`. `CHECK (consumed+held+expired+restricted <= granted)` |
| `credit_balances` | Per-organisation lock row: `purchased_available`, `purchased_held`, `purchased_restricted` (1800), `allowance_available` (cache) | Created by trigger `organisations_credit_balance` |
| `credit_reservations` | `source`, `allowance_id`, `pif_version_id`, `status` (`held`/`consumed`/`released`), `expires_at`, `idempotency_key` unique | Partial unique `credit_reservations_one_held_per_version` |
| `credit_transactions` | Append-only ledger (trigger `credit_transactions_append_only`), `type` enum `ledger_type` (+ `dispute_hold`, `dispute_release` in 1800), `source` (`subscription`/`purchased`), before/after values, `idempotency_key` unique, `reason` required for `admin_adjustment` and `refund` | `CHECK ((source='subscription') = (allowance_id is not null))` |
| `payments` | Per payment: Stripe ids, status, amounts, tax fields, location evidence, `credits_granted`, `credits_clawed_back`, `refund_shortfall`, `credits_restricted` (1800) | `kind` enum `payment_kind` (`subscription_invoice`, `credit_pack`) |
| `stripe_events` | Event log keyed by Stripe event id; status incl. `needs_review` (1700) | |
| `checkout_sessions` (1700) | Open checkout tracking | Partial unique `checkout_sessions_one_open_subscription` |
| `platform_admins` (0200) | Platform administrators | `aal2` enforced in the app (`lib/auth/admin.ts`), not in SQL (N10) |
| `organisations.storage_quota_bytes` (0200/1000) | Optional per-organisation byte quota; default from `STORAGE_QUOTA_DEFAULT_BYTES` (250 MiB, placeholder) | |

**Functions** (latest definition in brackets)

- **Allowance:**
  - `public.ensure_current_allowance` and `app.ensure_allowance_locked` [0600];
  - `app.expire_allowances`, `app.period_bounds`, `app.period_index_at`, `app.entitled_subscription`, `app.allocate_current_allowance` [0600].
- **Credit movement:**
  - `app.hold_credit` [1800]: allowance first, then purchased;
  - `app.consume_reservation_locked` [0600];
  - `public.release_reservation` [2700], D56 `RESERVATION_IN_USE`;
  - `app.write_ledger`, `app.lock_balance`, `app.credit_available` [1800].
- **Stripe:**
  - `public.grant_purchased_credits` [0600];
  - `public.sync_subscription` [0600]: plan from `credit_products` and `credits_per_period := p.credits`;
  - `public.record_invoice_paid` [1700];
  - `public.record_payment_failed`, `record_pack_payment_pending`, `record_pack_payment_failed`, `record_checkout_session`, `close_checkout_session`, `link_stripe_customer`, `org_for_stripe_customer`, `product_for_stripe_price`, `sync_stripe_prices`, `live_subscription_conflict`, `subscription_checkout_allowed` [1700].
- **Refunds and disputes:**
  - `public.refund_purchase`, `public.record_charge_refund`, `public.void_allowance_for_refund`, `public.record_dispute`, `app.dispute_hold`, `app.dispute_release` [1700/1800].
- **Reconciliation:**
  - `public.reconcile_balances` [1800], `public.record_reconciliation`, `public.known_stripe_payments`;
  - `public.plan_billing_batches`, `public.subscribed_organisations` [2900].
- **Admin and reporting:**
  - `public.admin_adjust_credits(p_org, p_admin, p_quantity, p_reason, p_key)` [0600];
  - `public.get_credit_summary` [1800];
  - `public.record_billing_review`, `public.record_billing_email`, `public.billing_email_recipients` [1800].
- **Generation:**
  - `public.request_generation` [1900] and `public.commit_generation` [2700];
  - lock order credit balance → generation job → job.
- **Storage:**
  - `public.create_upload_intent` [1100]: role check, size check, `pg_advisory_xact_lock('quota:'||org)`, `app.storage_used_bytes` [1000] (sum of `size_bytes` of every `pif_documents` row except `generated_pif`, **whatever its status**);
  - `public.record_upload_completed` [1100].

**Application**

- `lib/payments/pricing.ts`: six product keys (`plan_monthly`, `plan_annual`, `credits_1/5/10/25`) with environment overrides (`PRICE_<KEY>_MINOR`, `STRIPE_PRICE_<KEY>`).
- `lib/payments/catalog.ts`:
  - idempotent catalogue creation by lookup key `pif_<key>`; refuses live mode;
  - refuses to change a mismatched price;
  - portal configuration `v1` with cancel at period end, `subscription_update.enabled = false`.
- `lib/storage/inspect.ts` `ALLOWED_TYPES`: PDF, PNG, JPEG, CSV, DOCX, XLSX, with magic-byte verification.
- `/dashboard/credits` has four cards: Subscription, Buy PIF credits, Payments, Credit history.
- The billing e-mail templates are in `lib/email/templates.ts`. Transports are `none` or `mailpit` only (D31).

### 2.3 Reuse, extend, replace

| Component | Verdict | Reason |
|---|---|---|
| Webhook verification, `stripe_events`, fetch-on-event, idempotent handlers | **Reuse** | Order-independent and replay-safe; proven by 33 billing tests and the real test-mode run |
| Ledger table, append-only trigger, idempotency keys, `app.write_ledger` | **Extend** | Add a `grant_id` column, new `ledger_type` values and a `source` value; keep the immutability and before/after checks |
| `credit_balances` as the per-organisation lock row | **Reuse** | Keep it as the serialisation point; its columns become a cache |
| `subscription_allowances` | **Extend** | Keep it as the record of a period's entitlement (the idempotency of `(subscription_id, period_index)` is valuable). Each row produces one subscription lot |
| Pooled `purchased_available/held/restricted` | **Replace** with per-payment lots | Exact refunds per pack, oldest-expiring order and full traceability need lots |
| `app.hold_credit`, `consume_reservation_locked`, `release_reservation_locked`, `expire_allowances` | **Replace** (rewritten over lots, same signatures and error codes) | Ordering and expiry rules change |
| `request_generation` / `commit_generation` / D56 | **Reuse** | They call the credit primitives and need no logic change; lock order is kept |
| Allowance period calendar (`app.period_bounds`, `period_index_at`) | **Reuse** | Already matches Stripe monthly periods (anchor-day clamping) |
| `sync_subscription` | **Extend** | Tier from price; record tier changes; credits per period from the tier |
| D6 refunds, D8 disputes | **Extend** | Same policy, applied per lot instead of pooled |
| Reconciliation and fan-out (2900) | **Extend** | Per-lot invariants; add-on reconciliation |
| `credit_products` | **Extend** | Add storage add-on kind, tier rank and catalogue version; relax `credits > 0` for storage |
| `lib/payments/pricing.ts`, `catalog.ts` | **Extend** | New keys and lookup keys; portal v2 with plan switching |
| Storage quota (`create_upload_intent`, `storage_used_bytes`) | **Extend** | Add file count, an entitlement-aware limit and a counting rule (§5) |
| `ALLOWED_TYPES` / magic-byte checks | **Extend, decision needed** | DOC/XLS need OLE2 detection and macro policy (C6) |
| Credits page | **Extend** | Lots, expiry dates, storage card |
| Admin | **New interfaces only** | Views and functions for the future console; no UI |

### 2.4 Conflicts with existing functionality and approved decisions

| # | Conflict | Where it is approved today | Proposed resolution |
|---|---|---|---|
| C1 | The rollover worked example consumes newest credits first; the stated rule is oldest-expiring first | Brief only | Owner decides (§3.3). This proposal implements oldest-expiring first |
| C2 | Free customers receive 3 credits | ADR 0002 and CLAUDE.md §3 ("Free customers never receive the monthly allowance") | New ADR 0006; the signup grant is a separate source, not an allowance |
| C3 | Rollover for one period | CLAUDE.md §4 ("unused credits expire at period end; no accumulation"), `credit-engine.md` §3 | ADR 0006; bounded at 2 × the monthly allowance |
| C4 | £2 monthly and £18 annual plans removed; four tiers | CLAUDE.md §3, §10, `pricing.ts`, the Stripe test catalogue | ADR 0006. Retire the old prices (deactivate, never delete). The annual plan is not in the brief; its fate is decision D61 |
| C5 | Plan switching needed between tiers | D7 (open; recommendation "keep switching disabled for v1"), portal `subscription_update.enabled = false` | D7 must be decided: proposed immediate upgrades and downgrades at period end |
| C6 | Formats: the brief lists PDF/DOC/DOCX/XLS/XLSX; the code allows PDF/PNG/JPEG/CSV/DOCX/XLSX | `lib/storage/inspect.ts` | Keep the existing six. Adding DOC/XLS is decision D70 (malware and macro risk; no hosted scanner yet, D4) |
| C7 | File-count storage vs byte quota placeholder | D3 (placeholders), `STORAGE_QUOTA_DEFAULT_BYTES` | Both limits apply (§5) |
| C8 | One live subscription per organisation | `subscriptions_one_live_per_org`, D28 duplicate logic | Separate add-on table; D28 is limited to the plan family |
| C9 | Purchased credits "while the account remains in good standing" vs "while the account exists" | `credit-engine.md` §1, D5 (open) | Legal wording decision D66; no behaviour change proposed |
| C10 | `storage_used_bytes` counts rejected, quarantined and superseded files | Migration 1000 | Counting rule decision D69 (§5.3) |

---

## 3. Proposed commercial specification

Everything in this section is the **owner's proposed baseline**, reproduced without change. Items marked "decision" need approval.

### 3.1 Plans

| Plan | Price (tax-inclusive, proposed) | Credits | Recurring? |
|---|---:|---:|---|
| Free | £0 | 3 | **One-time signup grant**, never renewed |
| Starter | £5.00 / month | 5 / month | Yes |
| Basic | £7.00 / month | 10 / month | Yes |
| Professional | £10.00 / month | 20 / month | Yes |
| Business | £14.00 / month | 40 / month | Yes |

- All plans keep the same functionality (drafts, wizard, uploads, completeness checks, previews, downloads, history and AI within fair use). Paid plans differ in generation capacity.
- **AI fair-use tiers** (`AI_RUNS_PER_MONTH_FREE` / `_SUBSCRIBER`, placeholders D25) stay two-level unless the owner asks for per-tier budgets (D72).
- **No annual plan is listed** in the brief. Whether annual billing of tiers is offered is decision D61.

### 3.2 Charging (unchanged, ADR 0003/0004/0005)

- The only charge is **1 credit** for a final PIF PDF of a **new major version**.
- Everything in the brief's free list is free today. It is implemented by `request_generation` cases 1–3 and the free re-render path (`credit-engine.md` §5).
- Milestone 7 changes **no** charging rule, materiality rule or eligibility rule.

### 3.3 Rollover

The rules as stated in the brief:

- Subscription credits roll over for **one** extra billing period.
- Rollover credits expire at the end of that period.
- Oldest-expiring credits are consumed first.
- Unlimited accumulation is prohibited.

**Conflict C1: the worked example.** In Month 1, 20 are granted and 12 used, so 8 roll over. In Month 2, 20 more are granted, giving 28 available, and 15 are used.

| Interpretation | Month 2 consumption | Expires end of Month 2 | Rolls into Month 3 |
|---|---|---|---|
| **A. Oldest-expiring first (the stated rule; recommended)** | 8 from the Month 1 lot, then 7 from the Month 2 lot | 0 | 13 (Month 2 lot) |
| B. Newest first (what the example's numbers need) | 15 from the Month 2 lot | 8 (Month 1 lot) | 5 (Month 2 lot) |

- **A** is customer-favourable and matches the rule and CLAUDE.md §4C ("subscription credit first", which generalises to "soonest-expiring first").
- **B** is unusual and should be disclosed if chosen.
- The lot design supports both by changing one `ORDER BY`. The decision is **D59**.

**Bound on accumulation.** With one-period rollover, subscription credits available never exceed **2 × the current tier's monthly credits** (for example Business: 80). Purchased and signup credits are separate.

**When rollover ends early** (decision D60, options in §7). Options for the rollover lot when the subscription ends:

- **(a) Recommended:** it keeps its nominal expiry (end of the following period), even if the subscription has ended or downgraded. The customer paid for those credits.
- **(b)** It expires when the subscription's paid entitlement ends.

### 3.4 Credit packs

The packs are unchanged:

| Pack | Price |
|---|---:|
| 1 credit | £1.29 |
| 5 credits | £6.45 |
| 10 credits | £12.90 |
| 25 credits | £32.25 |

Rules:

- Prices are tax-inclusive.
- Packs are tracked separately from subscription credits.
- Packs are available to Free and paid organisations.
- The "do not expire while the account is in good standing" wording is decision D66.

### 3.5 Storage

| Entitlement | Price | Uploaded files per organisation | Byte limit |
|---|---|---:|---|
| Standard (all organisations, including Free) | included | 50 | Configurable; value is decision D68 |
| Extended (annual add-on) | £10.00 / year (proposed, tax-inclusive) | **500 in total** (replaces 50; it is not 550) | Configurable; value is decision D68 |

Rules:

- Generated PIF PDFs and export packages do not count.
- Customer originals stay separate (`kind <> 'generated_pif'`, buckets `quarantine` / `documents` vs generated and export buckets).
- SHA-256 records and originals are never changed (Stage 2/3 integrity sweep remains).

---

## 4. Credit engine architecture

### 4.1 Model: credit lots

A **lot** is one grant of credits from one source, with its own life.

```
                     ┌──────────────────────────── credit_grants (lot) ───────────────────────────┐
  source             │ id, organisation_id, source, origin ids, granted_at, expires_at (nullable) │
  signup        ───► │ granted, consumed, held, expired, restricted, revoked                       │
  subscription  ───► │ CHECK consumed+held+expired+restricted+revoked <= granted                   │
  purchase      ───► │ available = granted − consumed − held − expired − restricted − revoked     │
  admin_grant   ───► └─────────────────────────────────────────────────────────────────────────────┘
                              │ 1..n                                 ▲
                              ▼                                      │ every movement
                     credit_reservations (grant_id)          credit_transactions (grant_id, append-only)
```

**Proposed table `public.credit_grants`**

| Column | Type / rule |
|---|---|
| `id` | uuid PK |
| `organisation_id` | FK `organisations`, `on delete restrict` |
| `source` | enum `credit_grant_source`: `signup`, `subscription`, `purchase`, `admin_grant`, `legacy_migration` |
| `subscription_id`, `allowance_id` | for `subscription`; FK; `UNIQUE (allowance_id)` (one lot per period) |
| `payment_id` | for `purchase`; FK; `UNIQUE (payment_id)` (one lot per pack payment) |
| `granted_at` | timestamptz, server time |
| `expires_at` | timestamptz **nullable** (null = no time-based expiry: purchase, and signup if D62 says so) |
| `granted` | int > 0 |
| `consumed`, `held`, `expired`, `restricted`, `revoked` | int ≥ 0 (`revoked` = refund or dispute loss) |
| `status` | `active` / `exhausted` / `expired` / `voided` (derived; kept for indexing) |
| `idempotency_key` | text `UNIQUE NOT NULL` (`signup:{org}`, `alloc:{sub}:{k}`, `purchase:{session}`, `admin:{key}`) |
| `created_by` | actor (null for system or Stripe) |

**Constraints**

- `CHECK (consumed + held + expired + restricted + revoked <= granted)`.
- `CHECK ((source = 'subscription') = (allowance_id is not null))`.
- `CHECK ((source = 'purchase') = (payment_id is not null))`.
- `CHECK (source <> 'subscription' or expires_at is not null)`.

**Index for consumption order**

- `(organisation_id, expires_at NULLS LAST, granted_at, id) WHERE status = 'active'`.

**Signup grant uniqueness**

- `UNIQUE (organisation_id) WHERE source = 'signup'`.
- Plus the creator-level rule in §4.3.

**Changes to existing tables**

- `credit_reservations.grant_id` (FK, NOT NULL for new rows; existing `allowance_id` kept for history).
- `credit_transactions.grant_id` (nullable FK; no FK cascade).
- New `ledger_type` values:
  - `signup_grant`;
  - `grant_expiry`. The existing `subscription_expiry` stays valid for historic rows; new rows use `grant_expiry` for all sources.
- New `credit_source` value: `signup`.
- The ledger check `(source='subscription') = (allowance_id is not null)` is relaxed to a `grant_id`-based check for new rows. The existing rows are not modified (append-only).
- `credit_balances`: columns stay as a **cache** maintained in the same transaction. They are never the source of truth. Reconciliation checks the cache against lots, and lots against the ledger.

### 4.2 Operations (all `SECURITY DEFINER`, `search_path=''`, service role only unless stated)

Every operation:

- starts with `app.lock_balance(org)`, which keeps the existing lock order **balance → generation job → job**;
- then runs `app.ensure_credit_state(org)`;
- writes exactly one ledger row per lot movement, each with a deterministic idempotency key.

| # | Requirement | Function (proposed) | Rule |
|---|---|---|---|
| 1 | Free signup grant | `public.grant_signup_credits(org, actor)` | Called once from the organisation-creation path when the eligibility rule (§4.3) holds. Key `signup:{org}`. Creates a lot (`granted=3`, `expires_at` per D62) and a `signup_grant` ledger row |
| 2 | Recurring grant | `app.ensure_credit_state(org)` (replaces `ensure_allowance_locked`) | As today: entitled period k (`paid_through`, `entitlement_start`), `subscription_allowances` row `(sub, k)`, plus a lot with `expires_at = end of period k+1` and `granted = tier credits at grant time` |
| 3 | One-period rollover | (implicit) | There is no rollover transaction. A lot simply lives for two periods, so nothing is "moved". This avoids a class of double-count bugs |
| 4 | Expiry | `app.expire_grants(org)` inside `ensure_credit_state` | For each active lot with `expires_at <= app.now()`: `expired += available` and one `grant_expiry` row (key `expire:{grant}`). **Held credits are not expired**: on release they return to their lot and, if it has expired, expire at once (the existing rule) |
| 5 | Purchased packs | `public.grant_purchased_credits` (same signature) | Creates one lot per payment, key `purchase:{session}`. `credit_balances` cache updated |
| 6 | Oldest-expiring first | `app.hold_credit` (rewritten) | `SELECT … FROM credit_grants WHERE org AND status='active' AND available > 0 ORDER BY expires_at NULLS LAST, granted_at, id LIMIT 1 FOR UPDATE`. D59-B would change only the order |
| 7 | Reservation | `app.hold_credit` | `held+1` on the chosen lot; reservation row with `grant_id`; `reservation` ledger row |
| 8 | Failed generation release | `app.release_reservation_locked` | `held−1` on the same lot; if the lot has expired, `expired+1` with a `grant_expiry` row; D56 refusal while the job is live is unchanged |
| 9 | Idempotent charging | `app.consume_reservation_locked` | `held−1, consumed+1` on the reservation's lot. `commit_generation`'s replay guard (2700) is unchanged. Partial unique `credit_reservations_one_held_per_version` stays |
| 10 | Refunds and disputes | `refund_purchase`, `record_dispute`, `void_allowance_for_refund` (rewritten) | Applied to **the payment's own lot** (pack) or the period's lot (subscription). D6/D8 policies unchanged; shortfall as today. A subscription refund or dispute does not touch the previous period's lot |
| 11 | Upgrade or downgrade | `public.sync_subscription` + `app.ensure_credit_state` | §7.3: an upgrade (once its proration invoice is paid) creates a **top-up lot** for the difference, key `alloc:{sub}:{k}:tier:{price}`, with the same expiry as period k's lot. A downgrade applies from the next period. Existing lots are never reduced |
| 12 | Cancellation and reactivation | `sync_subscription` | Cancellation stops future periods (as today). Existing lots follow D60. Reactivation creates a new Stripe subscription with a new anchor; there is no back-grant |
| 13 | Billing-period changes | `app.period_bounds` | The calendar is anchored on `billing_cycle_anchor`. A changed anchor (Stripe `billing_cycle_anchor=now` on a plan change, or a new subscription) starts a new period index sequence; the `(subscription_id, period_index)` uniqueness and `entitlement_start` prevent a second grant for an overlapping window (test-pinned) |
| 14 | Duplicate or delayed webhooks | Existing `stripe_events` and fetch-on-event | All grants are keyed on Stripe object ids, so a delayed `invoice.paid` for an old period grants only if that period is still entitled and not yet granted. It never grants an already-ended period, because `ensure_credit_state` only creates the period containing `now()` (as today) |

### 4.3 Signup grant eligibility (abuse control, decision D63)

Three credits have real value: at £1.29 a credit, a new account is worth £3.87 of generation. The risk is free accounts created in bulk to farm credits.

Proposed rule:

- one signup grant per **organisation**;
- and at most one per **verified user** as creator (the grant happens on the first organisation created by a user with a confirmed e-mail);
- plus the existing registration throttling;
- plus a CAPTCHA (D12, still open) **before public launch**.

The grant is recorded on the creator (`profiles.signup_grant_used_at`). The decision whether to also check e-mail domains or payment fingerprints is the owner's. Credits from the signup grant are **not refundable** and have no monetary value (terms wording, legal review).

### 4.4 Preventing double consumption, negative balances, duplicate grants and wrong expiry

| Risk | Prevention (in the database) | Detection |
|---|---|---|
| Two concurrent generations consuming the same credit | Per-organisation `FOR UPDATE` on `credit_balances` (the existing serialisation), then `FOR UPDATE` on the chosen lot; one held reservation per version (partial unique index) | Concurrency test: 20 parallel requests against 1 available credit → exactly 1 reservation, 19 `INSUFFICIENT_CREDITS`; reconciliation |
| Negative balance | `CHECK (… <= granted)` and `>= 0` per lot; ledger `available_after >= 0`; cache checks kept | Reconciliation (lots vs ledger vs cache) |
| Duplicate grant | `UNIQUE (allowance_id)`, `UNIQUE (payment_id)`, signup partial unique, `credit_grants.idempotency_key` unique, `credit_transactions.idempotency_key` unique | Webhook replay and out-of-order tests; 10-connection `ensure_credit_state` race test (exists today for allowances; extend to lots) |
| Duplicate charge | One `held` reservation per version; `commit_generation` replay guard (2700); consumption keyed by reservation | Existing generation tests and the Stage 4 B-tests, rerun on lots |
| Wrong expiry | `expires_at` set once, at grant time, from `app.period_bounds` (server clock `app.now()`, test clock in tests); expiry is idempotent (`expire:{grant}`); boundary is `expires_at <= now()` (exclusive end, as for allowances) | Boundary tests at T−1 µs, T and T+1 µs; DST and month-end tests (31 Jan anchor) |
| Credit expired while held | Held credits are excluded from expiry; release after expiry expires at once | Test: hold across the boundary, then release → expired, not available |
| Cache drift | Cache updated in the same transaction | Daily `billing_ledger_check` (fan-out lane) |

### 4.5 Transaction boundaries

- **One customer action = one transaction.** For example, `request_generation` locks the balance, ensures state, holds a credit, and creates the version, generation job and queue job.
- **One webhook = one transaction per handler** (unchanged).
- **The expiry sweep is not a separate job.** Expiry happens inside `ensure_credit_state`, which every credit operation, every balance read (`get_credit_summary`), `invoice.paid`, and the `billing_allowance_batch` backstop already call. Correctness does not depend on cron (CLAUDE.md §8).

### 4.6 RLS

- **`credit_grants`:** `SELECT` for members of the organisation (any role, like `credit_transactions` today). No `INSERT`, `UPDATE` or `DELETE` grants to `authenticated` or `anon`. Writes go only through definer functions, which are revoked from PUBLIC (SEC-L5 default from Stage 2).
- **Permission matrix test (Stage 2):** extended to the new tables and functions. A new table without an entry fails CI (existing mechanism).
- **Platform admin read paths:** through service-role functions only (§9).

### 4.7 Migration of existing data

There is no production data: only synthetic, local and CI data, and the Stripe test account. The migration still has to be correct.

- One `subscription` lot per existing `subscription_allowances` row. Counts are copied and `expires_at` = that period's end, so existing allowances keep the **old** no-rollover expiry.
- Purchased credits are split by payment where the arithmetic is exact. The remainder becomes one `legacy_migration` lot (`expires_at` null).
- Ledger rows are not rewritten. Each new lot gets one `legacy_migration` opening row (quantity 0, `metadata.opening = …`) so reconciliation can start from the lot.
- Reversible rollback script in `supabase/rollback/` (house rule since Stage 2).

---

## 5. Storage entitlement architecture

### 5.1 Model

```
organisation ──► storage_entitlements (0..n rows, one per add-on subscription)
                    tier: extended, status, paid_through, grace_until, stripe_subscription_id
             ──► effective limits = app.storage_limits(org)
                    → { tier: standard|extended|extended_grace, file_limit, byte_limit,
                        max_file_bytes, files_used, bytes_used, over_limit }
```

**Proposed table `public.storage_entitlements`**

| Column | Notes |
|---|---|
| `id`, `organisation_id` | |
| `stripe_subscription_id` | unique |
| `credit_product_id` | the add-on product |
| `status` | Stripe status mirror |
| `current_period_start/end`, `cancel_at_period_end` | |
| `paid_through` | moved only by a paid invoice, as for plans |
| `grace_days` | snapshot of the configured value at grant time |

`grace_until` is derived as `paid_through + grace_days`, not stored, so it cannot drift.

**Uniqueness and limits**

- Partial unique: one live add-on per organisation.
- The limits come from configuration (environment, validated in `lib/config.ts`), not from SQL constants:
  - `STORAGE_STANDARD_FILE_LIMIT=50`, `STORAGE_EXTENDED_FILE_LIMIT=500`;
  - `STORAGE_STANDARD_BYTE_LIMIT`, `STORAGE_EXTENDED_BYTE_LIMIT` (D68);
  - `UPLOAD_MAX_FILE_BYTES` (existing, 25 MiB, also the bucket limit);
  - `STORAGE_ADDON_GRACE_DAYS=30`;
  - `UPLOAD_CONCURRENCY_PER_ORG` (new; placeholder 5).
- The server passes them to the database as it does for the byte quota today (D3 pattern). `organisations.storage_quota_bytes` stays as an admin per-organisation override.

### 5.2 Enforcement point

Enforcement is in `public.create_upload_intent`. It is already serialised by `pg_advisory_xact_lock('quota:'||org)`.

- **Count** = documents counted by the rule in §5.3.
- **Refusals:**
  - `FILE_LIMIT_REACHED` when `count + 1 > file_limit`;
  - `QUOTA_EXCEEDED` (existing) for bytes;
  - `FILE_TOO_LARGE` (existing);
  - `TYPE_NOT_ALLOWED` (existing, `lib/storage/inspect.ts`);
  - `UPLOAD_CONCURRENCY` when the organisation has more than N rows in `quarantined` with no completed upload in the last 15 minutes. This bounds intent spam.
- **Not enforced** in: downloads, `signedDownloadUrl`, generation, exports, the scan job, the integrity sweep or deletion requests. **Being over a limit never blocks reading or downloading anything.**

### 5.3 Counting rule (decision D69)

The rule is that originals are never deleted or overwritten. A CPSR **Replace** therefore keeps the old original (`supersedes_id`).

| Option | Counts | Effect |
|---|---|---|
| **A (recommended)** | `status in ('quarantined','available')` and not superseded by an available replacement and `deletion_requested_at is null` | Replacing a document is count-neutral, so customers can always keep their CPSR current; rejected uploads (malware, type mismatch) never count |
| B | Every original ever stored | Simple, but a customer at the limit could not replace an expired CPSR, which works against keeping the PIF accurate |

Bytes are counted on the **same** set under A, or on all retained originals, which reflects the real storage cost. This is also part of D69.

`app.storage_used_bytes` today sums every non-generated row **including rejected ones** (C10). The proposal is to change it to the D69 set.

### 5.4 Formats (decision D70)

- **Keep:** PDF, PNG, JPEG, CSV, DOCX, XLSX (existing, magic-byte verified).
- **DOC and XLS** (OLE2 Compound File, `D0 CF 11 E0`) can carry VBA macros, and there is no hosted malware scanner yet (D4: hosted uploads stay quarantined). If the owner wants them:
  - detect OLE2 and the stream names to tell DOC and XLS apart (PowerPoint and MSG share the container);
  - keep them quarantined until a scanner with macro detection is configured;
  - never open, convert or render them server-side;
  - serve them as attachment downloads only.
- **Recommendation:** add DOC and XLS **only after** D4. The brief's omission of PNG, JPEG and CSV is treated as unintended. Removing them would strand existing uploads.

### 5.5 Expiry, grace and lifecycle

| Event | Storage behaviour (proposed) |
|---|---|
| Add-on paid | `paid_through` = invoice period end; limit 500 at once |
| Renewal paid (also during grace) | `paid_through` moves forward; grace ends; limit 500 |
| Annual payment failed | Stripe retries per its dunning settings (not verified: the account's retry schedule is a Dashboard setting). Entitlement continues until `paid_through + grace_days`. A `storage_renewal_failed` e-mail is sent |
| Add-on cancelled (at period end) | Extended until `paid_through`, then 30-day grace, then standard |
| Plan subscription cancelled | **No effect** on storage (independent products) |
| Plan downgrade or upgrade | **No effect** on storage |
| Grace ended, files > 50 | **New uploads refused** (`FILE_LIMIT_REACHED`, with a message naming the add-on). Viewing, downloading, exporting, generating and replacing (under D69-A) continue. **Nothing is deleted** |
| Already above 50 when M7 ships | Grandfathered: no deletion, uploads blocked until under the limit or the add-on is bought. In practice there is no production data, so this is a contract for the future |
| Refund of the add-on | Entitlement ends at once (`paid_through` pulled back to the refund time); a 30-day grace still applies (decision D71); nothing deleted |
| Dispute lost | As refund |
| Account closure | Governed by D18 (deletion and retention; open). Milestone 7 deletes nothing. A closure request stops renewals (Stripe cancel at period end) and records a `data_requests` row (existing) |
| Admin override | `organisations.storage_quota_bytes` (exists) plus new `storage_file_limit_override`, both audited with a reason |

---

## 6. Stripe catalogue and integration design

### 6.1 Catalogue (test mode only)

New product keys. Lookup keys are `pif_<key>_v2`, so they never collide with the immutable v1 prices.

| Key | Kind | Amount (minor) | Interval | Credits / files | Tax behaviour |
|---|---|---:|---|---|---|
| `plan_starter` | subscription | 500 | month | 5 / month | inclusive |
| `plan_basic` | subscription | 700 | month | 10 / month | inclusive |
| `plan_professional` | subscription | 1000 | month | 20 / month | inclusive |
| `plan_business` | subscription | 1400 | month | 40 / month | inclusive |
| `credits_1/5/10/25` | credit_pack | 129 / 645 / 1290 / 3225 | – | 1/5/10/25 | inclusive (existing prices reused; unchanged) |
| `storage_extended` | storage_addon | 1000 | year | 500 files | inclusive |

**Rules**

- No Stripe identifiers are invented. Ids are created by `scripts/stripe-setup.mts`, written to environment variables (`STRIPE_PRICE_PLAN_STARTER`, …, `STRIPE_PRICE_STORAGE_EXTENDED`) and registered in `credit_products` through `public.sync_stripe_prices` (existing).
- **Internal mapping:**
  - Stripe price id → `credit_products.key` (`product_for_stripe_price`, existing) → entitlement (tier credits, tier rank, file limit).
  - The webhook never trusts metadata for entitlements (existing rule). Metadata `product_key` is checked against the line-item price.
- **v1 prices** (`plan_monthly`, `plan_annual`): set `active=false` in `credit_products` and archive in the Stripe test account. They are never deleted, because historic payments reference them.
- **`catalog.ts`:**
  - keeps refusing live mode (`balance.livemode`) and refusing to change a mismatched price;
  - adds a check that every created object reports `livemode: false`.

### 6.2 Checkout

| Flow | Mode | Rule |
|---|---|---|
| Free → paid plan | `subscription` | Allowed when no live **plan** subscription exists (D28 limited to the plan family). Owners and admins only (D27) |
| Pack | `payment` | Unchanged; Free and paid |
| Storage add-on | `subscription` (annual) | Allowed when no live add-on exists; separate from the plan |

Tax parameters still come from `lib/payments/tax.ts` (`TAX_MODE=off` default). The display shows tax-inclusive prices with the T1-dependent statement (legal and tax review).

### 6.3 Subscription changes and Customer Portal

- **Portal configuration `v2`** (new metadata value; v1 is left as is), checked against Stripe's portal documentation:
  - `subscription_update.enabled = true`;
  - `products` limited to the four plan prices;
  - `proration_behavior = always_invoice` for upgrades;
  - `schedule_at_period_end` conditions for downgrades (`decreasing_item_amount`);
  - cancel at period end as today.
- The add-on is excluded from `subscription_update`.
- **Caveat (from Stripe's documentation):** portal-scheduled downgrades attach a **subscription schedule**. Server-side updates must not overwrite it. The app must therefore never update a plan subscription directly while a schedule exists (guarded, tested).
- **Alternative if D7 keeps switching off:** cancel and re-subscribe. Credits are lost or preserved per D60, and this is worse for customers.

### 6.4 Webhooks (additions)

| Event | Plan subscription | Storage add-on |
|---|---|---|
| `customer.subscription.created/updated` | `sync_subscription`: tier from the current price; record a tier change (`subscription_tier_changes` row) | `sync_storage_entitlement` |
| `customer.subscription.deleted` | As today; lots follow D60 | Status `canceled`; grace starts from `paid_through` |
| `invoice.paid` | As today; for `billing_reason = subscription_update` with a positive proration, grant the upgrade top-up lot (§7.3) | Move `paid_through` |
| `invoice.payment_failed` | As today | `storage_renewal_failed` e-mail; no change to `paid_through` |
| `subscription_schedule.*` | Recorded for display (pending downgrade) | – |
| `charge.refunded`, `charge.dispute.*` | As today, per lot | End the entitlement early (§5.5) |

**Routing.** Handlers route on the **price's product kind**, read from `credit_products` after fetch-on-event. An invoice whose lines mix plan and add-on prices is refused to review (`needs_review`), because separate subscriptions make that impossible in normal operation.

### 6.5 Idempotency, failures and reconciliation

- **Idempotency keys** for new grants: `alloc:{sub}:{k}:tier:{price}` (top-up) and `storage:{invoice}`.
- **Reconciliation fan-out (2900).** `billing_reconcile_batch` already re-applies paid Invoices without a `payments` row; it covers add-on invoices once `payment_kind` gets `storage_addon`. New check `billing_storage_check`: every live add-on in Stripe has a matching row and the same `paid_through`. Drift is audited, never repaired.

### 6.6 Live-mode guard

The following are unchanged and are tested again in Stage 7.3:

- `ALLOW_LIVE_PAYMENTS` unset;
- `livemode=true` events refused at the endpoint;
- `catalog.ts` refuses live;
- no live tax settings.

---

## 7. Subscription lifecycle

### 7.1 Three separate entitlements

| | Subscription credits | Purchased credits | Signup credits | Storage |
|---|---|---|---|---|
| Source | Plan tier, per period | Pack payment | Organisation creation (once) | Add-on, or standard |
| Expiry | End of following period (D60 when the plan ends) | None while the account is in good standing (D66) | D62 | Grace then standard limit |
| Affected by plan cancel | Future grants stop | No | No | No |
| Affected by add-on cancel | No | No | No | Yes |

### 7.2 Lifecycle table

| Event | Credits | Storage | Documents and PIFs |
|---|---|---|---|
| Free registration | Signup lot of 3 (§4.3) | Standard | – |
| Free → paid | Period 0 lot on first paid invoice (as today); signup lot remains | Unchanged | Unchanged |
| Upgrade (e.g. Basic → Professional) | Immediate (prorated invoice). On `invoice.paid`, a top-up lot of `new − old` credits for the current period (e.g. 10), expiring with period k's lot. Next period: 20 | Unchanged | Unchanged |
| Downgrade (e.g. Business → Starter) | At period end (schedule). Next period: 5. Existing lots keep their counts and expiry | Unchanged | Unchanged |
| Cancellation (at period end) | Current lots stay usable; no new period; rollover per D60 | Unchanged | Unchanged, downloads free |
| End of period | Next lot only if `paid_through` covers it | – | – |
| Failed renewal (`past_due`) | No new lot; existing lots usable until their expiry (as today) | – | Unchanged |
| Payment recovered | Lot for the period containing `now()` (as today: no back-grant for missed periods) | – | – |
| Reactivation (new subscription) | New anchor, period 0 lot; old lots per D60 | – | – |
| Refund (plan invoice) | Full: that period's lot voided for its unused credits (D6 rule, now per lot; the previous period's rollover lot is untouched). Partial: review | – | Unchanged |
| Dispute | D8 per lot (hold, release, remove) | Add-on: as refund on loss | Unchanged |
| Organisation closure | D18; no deletion in M7; renewals stopped | D18 | D18 (10-year retention guidance) |

**Access guarantee.** No billing state blocks:

- reading or downloading PIFs, CPSRs or originals;
- exports;
- data requests.

Only charged generation needs a credit, and only uploads need storage headroom. This is already true for reads and downloads (verified: downloads do not call credit or subscription functions). Stage 7.10 E2E tests make it a regression test.

### 7.3 Upgrade top-up arithmetic (proposed)

`top_up = max(0, credits(new tier) − credits already granted for period k across all lots of that subscription)`. Each top-up uses a different key, so:

- repeated upgrades within one period never grant more than the highest tier reached;
- downgrade then upgrade in one period grants nothing new until the tier exceeds what was already granted.

---

## 8. Customer billing experience

`/dashboard/credits` is reorganised into **Plan**, **Credits**, **Storage** and **Billing history**. It keeps the existing visual language (CLAUDE.md §13 palette; the current card components) and does not redesign other areas.

| Section | Shows | Source |
|---|---|---|
| Plan | Tier, monthly price, next billing date, monthly allowance, pending downgrade or cancellation, buttons "Change plan" (portal flow) and "Cancel" (portal) | `subscriptions`, schedule |
| Credits: summary | **Available now** (total); then three plainly labelled rows: "Included credits: X (Y expire on 31 Jan)", "Purchased credits: X (do not expire)", "Welcome credits: X" (signup); credits on hold (disputes) | `get_credit_summary` v2 over lots |
| Credits: expiry list | Each expiring lot: amount left, granted date, expiry date; "used first" marker on the soonest-expiring lot | `credit_grants` |
| Credits: buy | Packs, tax-inclusive prices | `pricing.ts` |
| Credits: history | Ledger with plain descriptions (granted, used for PIF vX.0, released after failed generation, expired, refunded) | `credit_transactions` |
| Storage | "N of 50 files used" and bytes used of limit (bar), extended status, renewal date, grace end date if in grace, "Add extended storage" | `app.storage_limits` |
| Billing history | Payments, receipts and invoices (Stripe hosted invoice links via the portal) | `payments`, portal |

**Wording rules**

- Never imply a PIF is safe, compliant or approved. The existing wording detector runs on the new strings.
- Every expiry date is shown in the organisation's locale with the time zone stated.

---

## 9. Admin Console integration

Scope in Milestone 7: **interfaces only, no UI.**

**Read views** (`admin_billing_*`, service role, invoked only through admin server code that has passed `platformAdminDecision`, i.e. `aal2`):

- organisation subscription and payment status;
- lots and ledger;
- purchased history;
- storage entitlement and usage;
- add-on status;
- refunds and disputes;
- reconciliation drift;
- failed and `needs_review` `stripe_events`;
- e-mail delivery records;
- audit history.

**Write functions** (each requires reason code + free text ≥ 10 characters + idempotency key, writes `audit_logs`):

- `admin_adjust_credits` (exists): extended to target a lot, or to create an `admin_grant` lot with an optional expiry;
- `admin_set_storage_override`;
- `admin_extend_storage_grace`;
- `admin_resolve_billing_review`.

**Dependency N10.** Today admin SQL functions trust the passed admin id. Before any of these are reachable from a deployed console:

- every privileged entry point must check `platform_admins` membership **and** an `aal2` claim in SQL;
- organisation owners never get platform privileges;
- the reason-code list is decision D74.

---

## 10. Security and financial integrity assessment

| # | Failure scenario | Prevention | Detection |
|---|---|---|---|
| S1 | Forged or replayed webhook grants credits | Signature verification on raw body, endpoint secret, live events refused, `stripe_events` unique id, fetch-on-event | Existing tests; reconciliation |
| S2 | Out-of-order events (`updated` before `created`, `invoice.paid` before checkout) | Fetch-on-event; idempotent upserts; grants keyed on Stripe ids | Out-of-order replay tests (extend to tiers and add-on) |
| S3 | Customer manipulates tier (client sends a product key for a higher tier, or edits metadata) | Server resolves price from key; entitlement from line-item price only; RLS gives no write path | Contract tests; amount-mismatch → review (existing) |
| S4 | Upgrade without paying (proration invoice unpaid) | Top-up lot only on `invoice.paid` | Lifecycle test: failed proration invoice → no top-up |
| S5 | Repeated up/down switching to farm credits | Top-up capped at the highest tier granted in the period (§7.3) | Property test over random switch sequences; admin flag on more than N changes per period |
| S6 | Concurrent generation double-spend | Balance row lock + lot lock + one held reservation per version | 20-way race test; reconciliation |
| S7 | Ledger tampering | Append-only trigger for all roles incl. `service_role`; no grants | Existing immutability test extended to `credit_grants` (UPDATE allowed only through definer functions; no DELETE) |
| S8 | Lot counters changed outside functions | No table grants; definer functions only; SEC-L5 no PUBLIC EXECUTE | Permission matrix test |
| S9 | Signup-grant farming | §4.3 rules, throttling, CAPTCHA (D12) | Admin report: signup grants per day, per creator, per IP-hash |
| S10 | Refund after consuming credits | D6: only unused credits removed; shortfall recorded and audited | `credit.refund_shortfall` audit, admin review list |
| S11 | Dispute abuse (credits used, then dispute) | D8 holds on unused; shortfall recorded | Dispute alert e-mail (existing) |
| S12 | Storage limit bypass by racing intents | Per-organisation advisory lock (existing); concurrency cap | 20-way upload intent race test at the limit |
| S13 | Size lie (declared size < actual) | Existing double size check (completion and scan) | Existing tests |
| S14 | Malicious DOC/XLS | Not allowed until D4/D70; magic-byte check | Scanner tests |
| S15 | Storage entitlement manipulation (client claims extended) | Limit computed server-side from `storage_entitlements` | RLS and contract tests |
| S16 | Cross-organisation access to billing data | RLS on every new table; explicit organisation selection (Stage 1) | RLS isolation tests for `credit_grants`, `storage_entitlements`, tier changes |
| S17 | Sensitive billing data exposure | No card data stored (Stripe-hosted); e-mail payloads carry ids only (existing); admin views exclude addresses | Log scrubbing test; template tests |
| S18 | Admin misuse | Reason codes, audit, `aal2`, N10 | Audit review in console |
| S19 | Live-mode activation by mistake | `ALLOW_LIVE_PAYMENTS` unset; live refused in code and at the endpoint | Startup check test |
| S20 | Wrong expiry from clock skew | Database clock only (`app.now()`), never the client | Boundary tests |

---

## 11. Database and migration proposal

All migrations are additive and reversible (rollback script each). They are numbered after `20261216003000`.

| Migration (proposed) | Content |
|---|---|
| `…3100_credit_lots.sql` | Enum values (`credit_grant_source`, `ledger_type` + `signup_grant`, `grant_expiry`; `credit_source` + `signup`); `credit_grants`; `grant_id` on `credit_reservations` and `credit_transactions`; data migration (§4.7); rewritten `hold_credit`, `consume_reservation_locked`, `release_reservation_locked`, `expire_grants`, `ensure_credit_state` (kept compatible: `ensure_current_allowance` becomes a wrapper); `get_credit_summary` v2; `reconcile_balances` v2. **Rules unchanged:** lots expire at period end (no rollover yet) |
| `…3200_rollover_signup.sql` | Feature flags `credit_rollover`, `signup_grant` (default **off**); lot expiry = end of k+1 when on; `grant_signup_credits`; `profiles.signup_grant_used_at` |
| `…3300_catalogue_v2.sql` | `credit_product_kind` + `storage_addon`; `credit_products` add `tier_rank`, `file_limit`, `catalogue_version`; relax `credits > 0` to `(kind = 'storage_addon') = (credits = 0)`; `payment_kind` + `storage_addon`; v2 rows inactive until price ids are synced |
| `…3400_plan_changes.sql` | `subscription_tier_changes` (append-only: subscription, from, to, effective_at, stripe event); top-up logic in `ensure_credit_state`; D28 limited to plan family |
| `…3500_storage_limits.sql` | `app.storage_limits`, D69 counting, `create_upload_intent` file-count and concurrency checks, override column |
| `…3600_storage_addon.sql` | `storage_entitlements`, `sync_storage_entitlement`, storage handlers for invoice, refund and dispute |
| `…3700_refund_dispute_lots.sql` | Refund and dispute functions per lot; reconciliation checks for add-on |
| `…3800_admin_billing_views.sql` | Admin read views and write functions (N10 enforcement inside) |

**Indexes**

- `credit_grants (organisation_id, expires_at nulls last, granted_at, id) where status='active'`;
- `credit_grants (subscription_id)`, `(payment_id)`;
- `credit_transactions (grant_id)`;
- `storage_entitlements (organisation_id) where status not in (…)`;
- the foreign-key index rule from Stage 2 (every FK indexed, test-enforced).

---

## 12. Testing and acceptance plan

The baseline must stay green: unit 371, db 444, e2e 28, plus Stripe contract and the opt-in test-mode run.

| Area | Tests | Measurable acceptance |
|---|---|---|
| Unit | Pricing v2 keys and overrides; tier table; formatters; expiry-date display; top-up arithmetic | All prices in pence match §3; override validation rejects < 0 and > 1,000,000 |
| DB: lots | Grant, hold, consume, release, expire per source; check constraints; boundary T−1 µs / T / T+1 µs; month-end anchors (31 Jan, 29 Feb); release after expiry | 0 negative counters across 10,000 random operation sequences (property test); every movement has exactly one ledger row |
| DB: rollover | Brief example under D59-A and D59-B; 3-period chain; bound ≤ 2 × tier | Exact numbers from §3.3 |
| DB: signup | Once per organisation; once per creator; flag off → none; concurrent org creation | 10 concurrent creations by one user → 1 grant |
| DB: concurrency | 20 parallel generations on 1 credit; 10 parallel `ensure_credit_state`; lock-order deadlock test (Stage 4.4 style, 200 iterations) | 1 reservation; 0 deadlocks; 0 duplicates |
| RLS and permissions | New tables in the permission matrix; isolation A/B; no PUBLIC EXECUTE | Matrix test passes; organisation B reads 0 rows of A |
| Stripe contract | Every new call accepted by stripe-mock (portal v2, schedules, add-on checkout) | All calls validated |
| Webhook replay | Every handled event ×2, shuffled, for tiers, upgrades, downgrades and add-on | Final state identical to in-order single delivery |
| Lifecycle | Each row of §7.2 | Expected lots and ledger per row |
| Refund and dispute | D6/D8 per lot; refund of the period with rollover; add-on refund and dispute | Previous period's lot untouched; shortfall recorded |
| Storage | 50th upload ok, 51st refused; replace at limit (D69-A) ok; rejected not counted; bytes limit; per-file limit; concurrency cap; 20-way intent race; over-limit still downloads | Exact boundary results; 0 uploads accepted beyond the limit under race |
| Add-on | Purchase, renewal, failed renewal, grace day 29/30/31, renewal during grace, cancellation, refund | Limit 500 → 500 → 50 at exactly `paid_through + 30 d` |
| Dashboard E2E | Plan, credits with expiry, storage, history; buy pack (stripe-mock path); over-limit message | Visible values equal DB values |
| Admin interfaces | Views refuse non-admin and non-`aal2`; writes need reason; audit written | N10 tests pass |
| Reconciliation | Corrupt a lot counter and a cache → drift reported, nothing repaired | Drift row per corruption |
| Failure injection | Kill between grant and ledger (transaction rollback); webhook 500 then retry; Stripe API timeout at fetch-on-event | No partial state; retry applies once |
| Real Stripe test mode | Opt-in run extended: tier subscribe, upgrade, downgrade, add-on, pack | All pass; `livemode: false` asserted |
| Regression | Full suite; Stage 4 B-tests (B2, B8 generation with credits) | All green in CI |

---

## 13. Staged implementation roadmap

Each stage ends with the full local gate and green CI before the next starts (as in Milestone 6).

| Stage | Objective | Scope | DB | App | Stripe (test) | Security | Tests | Acceptance | Depends on | Risks | Excluded |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **7.0** | Decisions and ADR | ADR 0006; CLAUDE.md §3/§4 and `credit-engine.md` updates prepared for approval | – | – | – | – | – | Owner approval of §16 | – | Unclear policy | Any code |
| **7.1** | Credit lots, no behaviour change | Lots for allowance and purchase; rewritten primitives | 3100 | Summary reader | – | Permission matrix | All existing billing tests unchanged + lot tests | 444+ db green with **no** expected-value edits in existing tests | 7.0 | Core credit regression | Rollover, tiers |
| **7.2** | Rollover and signup | Flags off by default; enabled in tests | 3200 | Org creation hook | – | Signup abuse | Rollover, signup suites | §12 rows pass | 7.1, D59, D60, D62, D63 | Wrong expiry | Tiers |
| **7.3** | Catalogue v2 | Four tiers, add-on product, v1 retired | 3300 | `pricing.ts`, `catalog.ts`, checkout | Create v2 prices; archive v1 | Live guard | Contract, unit | Test catalogue matches §6.1 exactly | 7.0, D61, D64 | Price mismatch | Plan switching |
| **7.4** | Plan changes | Portal v2, schedules, top-up | 3400 | Portal session flow | Portal v2 config | S4, S5 | Lifecycle, property | §7.2 rows pass | 7.3, D7 | Schedule overwrite | – |
| **7.5** | Storage limits | File count, bytes, D69, concurrency | 3500 | Upload errors and messages | – | S12–S15 | Storage suite | Boundary tests | 7.0, D68–D70 | Blocking legitimate replacements | Add-on |
| **7.6** | Storage add-on | Annual subscription, grace | 3600 | Checkout, storage card | Add-on checkout | S15 | Add-on suite | Grace boundaries exact | 7.3, 7.5, D71 | Grace drift | – |
| **7.7** | Refunds, disputes, reconciliation | Per-lot D6/D8; add-on; drift checks | 3700 | Handlers | – | S10, S11 | Refund and dispute suites | All pass | 7.1–7.6 | Shortfall errors | Refund button |
| **7.8** | Customer experience and e-mails | Credits page v2; new templates (`plan_changed`, `downgrade_scheduled`, `credits_expiring` (D73), `storage_renewal_failed`, `storage_grace_started`, `storage_grace_ending`) | – | UI, templates | – | Wording check | E2E, template tests | §8 shown correctly | 7.1–7.7, D31 (transport stays test-only) | Confusing labels | Live e-mail |
| **7.9** | Admin interfaces | Views and functions; N10 | 3800 | Admin server helpers (no UI) | – | S18 | Admin tests | N10 closed for billing entry points | 7.7, D74 | Privilege gaps | Console UI |
| **7.10** | Regression and report | Full gate, CI, opt-in Stripe test-mode run, report | – | – | Test-mode run | Review | All | Report with evidence | All | – | Next milestone |

**Recommended order:** 7.0 → 7.1 → 7.2 → 7.3 → 7.4 → 7.5 → 7.6 → 7.7 → 7.8 → 7.9 → 7.10.

- Stage 7.5 does not depend on the credit work. If the owner prefers, it can come after 7.1, but keeping it sequential is simpler to review.
- Commercial policy (7.0) is decided before any code.
- The lot refactor (7.1) changes no behaviour, so the accepted Milestone 4 evidence still applies before any rule changes.

**Explicitly excluded from Milestone 7:**

- the Admin Console UI;
- hosted Supabase or Vercel;
- production or preview deployment;
- live Stripe;
- a live e-mail provider;
- enabling D37 or AI;
- regulatory rule changes;
- the landing page or marketing site;
- D36 and D47.

---

## 14. Risks and dependencies

| Risk | Impact | Mitigation |
|---|---|---|
| Regression in the core credit engine during the lot refactor | High (financial) | 7.1 is behaviour-preserving with existing tests unchanged; property tests; reconciliation |
| Owner chooses D59-B (newest first) | Customer confusion | Clear disclosure; one-line change |
| Plan switching through portal schedules overwritten by server updates | Wrong tier | Never update a scheduled subscription server-side; test |
| Free-credit farming | Revenue loss | D63 + D12 CAPTCHA before launch |
| DOC/XLS malware | Security | D70 after D4 |
| Storage cost exceeds £10 per year for heavy users | Margin | Byte limit D68; monitoring |
| Unit economics at £5 for 5 credits | Margin | `credit-engine.md` §11 note: card fees about 20p + 1.5% (not verified for current rates; confirm with Stripe) |
| Legal terms not ready | Blocks live payments (not M7) | D30 remains blocking |
| Annual plan removal | Existing test subscriptions | Test data only; v1 archived |

**Dependencies outside Milestone 7:**

| Decision | Topic | Blocks |
|---|---|---|
| D4 | Scanner | DOC/XLS |
| D12 | CAPTCHA | Public signup grant |
| D18 | Closure and deletion | – |
| D30 | Legal | – |
| D31 | E-mail | – |
| N10 | Admin MFA in SQL | – |
| T1–T10 | Tax | – |

---

## 15. Legal and commercial decisions register

### 15.1 Existing owner-approved decisions (unchanged by this proposal unless listed in 15.3)

- **ADR 0003:** charging only for new major versions; downloads free.
- **ADR 0004:** corrections.
- **ADR 0005:** eligibility.
- **D6:** pack refunds, proportional removal of unused credits.
- **D8:** dispute holds.
- **D27:** owners and admins pay.
- **D28:** duplicate subscriptions.
- **D29:** checkout expiry.
- **D37:** generation off.
- **Stripe test mode only.**
- **Prices are tax-inclusive** (ADR 0002).
- **`TAX_MODE=off`.**

### 15.2 Proposed technical recommendations (need confirmation, not policy)

| # | Recommendation |
|---|---|
| R1 | Credit lots (§4) with a behaviour-preserving first stage |
| R2 | Rollover as two-period lots, not transfers |
| R3 | Separate annual add-on subscription (not Stripe flexible mixed-interval) |
| R4 | Retire v1 prices by deactivation, never deletion |
| R5 | Storage limits in configuration, enforced in `create_upload_intent` |
| R6 | Admin interfaces in M7; UI in the Admin Console milestone |

### 15.3 Decisions requiring owner approval

| # | Question | Options / recommendation | Category |
|---|---|---|---|
| D59 | Consumption order (C1) | **A: oldest-expiring first (recommended)** / B: newest first per the example | Com, Owner |
| D60 | Rollover lot when the plan ends or downgrades | **(a) keep nominal expiry (recommended)** / (b) expire at end of paid entitlement | Com, Legal, Owner |
| D61 | Annual billing of tiers; fate of the £18 annual plan | Recommend no annual tiers in v1; retire `plan_annual` | Com, Owner |
| D62 | Signup credits expiry | No expiry / 12 months / other | Com, Legal, Owner |
| D63 | Signup grant eligibility | Per organisation + per verified creator + CAPTCHA (recommended) | Com, Priv, Owner |
| D64 | Approve the tier prices and credits | As §3.1 | Com, Owner |
| D7 | Plan switching | **Immediate upgrade with proration; downgrade at period end (recommended)** | Com, Owner |
| D65 | Proration of upgrades | Stripe proration invoiced immediately (recommended) / none | Com, Tax, Owner |
| D66 | Purchased credit expiry wording and treatment on closure ("good standing" definition) | Keep no expiry; define good standing narrowly (not closed, not terminated for breach) | Legal, Com, Owner (extends D5) |
| D67 | Add-on price £10/year and tax treatment | As proposed | Com, Tax, Owner |
| D68 | Byte limits (standard and extended) | Owner sets; placeholders only | Com, Owner (extends D3) |
| D69 | Storage counting rule | **A (recommended)** | Com, Owner |
| D70 | DOC/XLS support; PNG/JPEG/CSV retained | Keep the existing six; DOC/XLS after D4 | Tech, Owner |
| D71 | Grace after refund or dispute loss of the add-on | 30 days (recommended) / none | Com, Legal, Owner |
| D72 | AI fair-use budgets per tier | Keep two levels / per tier | Com, Owner (with D25) |
| D73 | "Credits expiring" reminder e-mail | Recommended; timing 7 days before | Com, Owner |
| D74 | Admin reason codes for financial actions | List proposed in Stage 7.9 | Owner |

### 15.4 Matters requiring accountant or legal review (no conclusion drawn here)

| # | Matter | Reviewer |
|---|---|---|
| L-A | VAT and tax-inclusive treatment of four tiers, packs and the add-on; UK and EU place of supply; OSS (T1–T10) | Accountant |
| L-B | UK subscription terms (DMCC Act 2024 subscription regime, L13), EU consumer rules; renewal reminders for the **annual add-on** | Lawyer |
| L-C | Cancellation and renewal disclosures; 14-day right and waiver for subscriptions, packs and the add-on (L5–L12) | Lawyer |
| L-D | Rollover and expiry disclosures; whether expiry of paid-for credits is fair (unfair-terms review) | Lawyer |
| L-E | Purchased credit treatment on account closure; whether a refund of unused purchased credits is owed | Lawyer, Accountant |
| L-F | Free signup credits: no monetary value, not refundable | Lawyer |
| L-G | Subscription refunds (full and partial) | Lawyer |
| L-H | Storage add-on cancellation and grace period wording | Lawyer |
| L-I | Data retention and deletion after cancellation and closure; access to PIFs for 10 years (D18, D10, D48) | Privacy specialist, Lawyer |
| L-J | Billing e-mail and invoice content requirements (VAT invoices, trader identity L2) | Accountant, Lawyer |
| L-K | Revenue recognition of credits with rollover and of the annual add-on | Accountant |

---

## 16. Owner approval checklist

Approve or amend each item before Stage 7.0 closes:

- [ ] **D64:** four tiers and credits (£5/5, £7/10, £10/20, £14/40) and Free with 3 signup credits.
- [ ] **D59:** consumption order (C1): oldest-expiring first, or newest first.
- [ ] **D60:** rollover when the plan ends or downgrades.
- [ ] **D61:** annual billing and retirement of `plan_annual` / `plan_monthly`.
- [ ] **D62, D63:** signup credit expiry and eligibility.
- [ ] **D7, D65:** plan switching and proration.
- [ ] **D66:** purchased credit "good standing" wording (with legal review).
- [ ] **D67:** £10/year add-on.
- [ ] **D68:** byte limits.
- [ ] **D69:** counting rule.
- [ ] **D70:** formats.
- [ ] **D71:** grace after refund or dispute.
- [ ] **D72, D73, D74.**
- [ ] **ADR 0006** to supersede the conflicting parts of ADR 0002 and CLAUDE.md §3/§4 (C2–C5).
- [ ] **Stage plan 7.0–7.10** and the exclusions in §13.
- [ ] Confirmation that the restrictions stay in force:
  - Stripe test mode only;
  - no live payments;
  - no hosted infrastructure, deployment or paid services;
  - D37 and AI off;
  - no regulatory or CPSR changes.

**Not done in this task:** no implementation, migration, source change, Stripe change, deployment or data processing.
