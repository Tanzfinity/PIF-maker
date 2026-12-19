# Milestone 7 Stage 4b — F-14 historical allowance restoration: extension to OD-2b (technical specification)

**Status: SPECIFICATION ONLY — DESIGN AWAITING OWNER APPROVAL (X-D0, decided together with X-D11); IMPLEMENTATION NOT AUTHORISED.**
- **Origin.** Owner decision **F14-Q3** (2026-12-19), recorded in the same commit as this document in `docs/decisions/0001-open-decisions.md` and in the F-14 decision pack §15.
- **What it extends.** The approved OD-2b allowance-restoration specification Rev. 3.3 (`docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`; technical content as of `d303c86`, approved by R-D4a). That document is **not changed**. This document specifies **deltas** to it. Where a delta replaces an OD-2b rule, it says so and names the rule.
- **Not authorised:**
  - R-D4b (implementation);
  - migration 3900;
  - any SQL, application code, test, database change or Stripe call (including test mode);
  - hosted operation, deployment or switch change;
  - actual restoration or production use.
- **Production use stays blocked until** the accountant's position (§9) is documented, the owner has approved any resulting policy, and N10 is closed.
- **Revision:** Rev. 6, documentation only: the **Condition 1** corrections that the sixth (independent, fresh-context) review of Rev. 5 required, namely D-5 to D-8, the trust analysis of `platform_admins` and `admin_adjust_credits` (D-1, D-2), and the missing §15.1 row (D-3) (§22). The **previous revision is Rev. 5** (`be5cdda`, §21). Rev. 1 was `dc97523`; Rev. 2 was `e696d6b` (§18); Rev. 3 was `0292470` (§19); Rev. 4 was `63ca9d3` (§20). Rev. 6 was then reviewed, uncommitted, by a seventh (independent, fresh-context) review, which returned APPROVE WITH CONDITIONS with findings G-01 to G-10; Rev. 6 as it now stands includes the corrections of G-01 to G-09 and the treatment of G-10 (§23). An eighth (independent, fresh-context) review of the G-corrections returned APPROVE WITH CONDITIONS with findings H2-01 to H2-08; H2-01 to H2-03 were corrected. A ninth (independent, fresh-context) review of those corrections returned APPROVE WITH CONDITIONS: H2-02 and H2-03 fully resolved, H2-01 partly resolved, with findings H3-01 and H3-02, which were then corrected. A tenth (independent, fresh-context, read-only) verification found H3-01 fully resolved and H3-02 partly resolved (finding H4-01), which was corrected; an eleventh (independent, fresh-context, read-only) verification found H4-01, H3-01 and H3-02 resolved, with no blocking finding and informational observations H5-01 to H5-04 (§23). Rev. 6 is **not committed** (no brief authorises a commit) and **not approved**; the recording of the tenth and eleventh verifications (H5-01) is **not independently verified**, and Condition 1 is **not** confirmed complete.
- **Baseline:** branch `claude/trusting-newton-z6kose`. Rev. 1 was checked against the source at `a4133c2`; Rev. 2 against `dc97523`, Rev. 3 against `e696d6b`, Rev. 4 against `0292470`, Rev. 5 against `63ca9d3` and Rev. 6 against `75fccec`. The source of all of them (migrations, rollbacks, `lib/`, `app/`, tests) is identical to `a4133c2`. No OD-2b object exists in the repository (no migration 3900, no restoration table, function, trigger or test).
- **Finding identifiers.** The fourth review's report numbers its findings F-01 to F-17. This document writes them **RF-01 to RF-17** ("review finding"), so that they cannot be confused with the project's separately named issues **F-13** (an open issue, register) and **F-14** (the billing defect this document addresses). In particular, RF-13 (the Stripe Tax listing) is **not** the project's F-13. The fifth (focused) review, of Rev. 4, numbers its findings **N-01 to N-12**, always with a hyphen, and this document keeps those identifiers. Review finding **N-10** is **not** the project's production blocker **N10**. The sixth review, of Rev. 5, numbers its findings **D-1 to D-17**, always with a hyphen. They are **not** the project's decisions D1 to D78 (for example, finding D-5 is not decision D5, and D-7 is not D7). The seventh review, of the uncommitted Rev. 6, numbers its findings **G-01 to G-10**; no project item uses those labels.
- **Status of every safeguard (Rev. 6).** Everything this document proposes is **design only and enforced nowhere in the source**: E5-B, E11-F, TK-1, TK-2, the evidence hashes and their canonicalisation, two-person approval, the proposed RLS and grants, the controls C-1 to C-7, and tests X-1 to X-53. There is no migration 3900. Where this document describes a control **as it exists today**, it is marked [SRC].

**Evidence markers.** As in OD-2b:
- **[SRC]**: verified in the source at `a4133c2` (unchanged at `dc97523`, `e696d6b`, `0292470`, `63ca9d3` and `75fccec`);
- **[NEW]**: proposed here;
- **[X-Dn]**: needs an owner decision (§15);
- **[EXT]**: external dependency;
- **[DOC]**: stated in a cited project document, not source code;
- **[TI]**: technical inference from the source, not executed;
- **[UA]**: unverified assumption, to be established by a mandatory acceptance test before production.

"3300", "3700", "3800" and "3860" denote migrations `20261216003300`, `20261217003700`, `20261217003800` and `20261218003860`. "OD-2b §n" refers to the Rev. 3.3 specification. "Pack §n" refers to `docs/reviews/milestone-7-stage-4b-f14-billing-integrity-decision-pack.md`.

---

## 1. Summary

**Problem (pack §1–§3).** A subscription renewal invoice can be recorded `non_standard` only because of a **transient** condition:
- a 7.4a change awaiting review (`change_pending`), or
- a plan change not yet accepted (`price_not_stored_product`, the FR-10 variant).

The row then grants nothing. Today it is funded only if the invoice happens to be delivered again after the condition clears (F-14). Under the recommended correction C-a (F14-Q2, open), it is never funded. Either way, a customer can pay a regular renewal and receive no allowance.

**Why OD-2b does not reach these cases as approved.** OD-2b's database checks already admit `change_pending` (E2). Three gaps stop it from covering verified F-14 cases:
1. The only operational procedure in development and test, OD-2 option A (Stage 7.4b specification §9.5, step 1), requires a `plan_change_requests` row. A pure 7.4a `change_pending` row has none (pack review R-03).
2. **E11** (`paid_through <= window_start`) refuses every monthly case proposed after the **next** renewal was paid, because that renewal extends `paid_through` past the window [SRC 3800 lines 1160–1162]. With the 120-day limit (R-D2), that is most monthly cases (§5.3).
3. OD-2b has **no evidence rule tying the classification to its trigger**. Owner safeguard 8 requires that a case is not eligible merely because it is `non_standard`.

**The extension, in short:**
- Add a **verified-trigger rule** (TK-1 for 7.4a, TK-2 for FR-10), with a database evidence snapshot whose hash the **database** computes at proposal and again at approval (§4.3, §5.5). The hold time is anchored to its audit row and corroborated by a Stripe event row (§4.4). The trigger set uses one small stored margin, δ_C, and no processing-interval bound (§4.1). Every rule fails closed when its evidence cannot be established.
- **Derive the eligibility basis in the database** from the payment's recorded reason (§5.0). Every `change_pending` and `price_not_stored_product` case is evaluated under the F-14 rules; the proposer cannot choose another path. For these two reasons this **replaces** the OD-2b rule set that R-D4a approved: wider in one respect (E11-F), narrower in several, so some cases OD-2b would have admitted are refused (§5.0, §15.1 part B). The owner decides this (X-D11) **together with** X-D0.
- Replace E11 with **E11-F**, which also admits a window that a later regular renewal has passed, but only when later payments or approved restorations explain `paid_through` exactly (§5.3).
- Re-run the existing SQL invoice classifier on the stored Stripe evidence lines (E5-C), through a specified SQL mapping to its input, with line completeness required before classification (§5.5).
- **Bind the Stripe evidence to the payment in the database** (E5-B, review N-01, Rev. 5). The evidence's invoice id, subscription, customer, `livemode`, status, amounts and currency must match the stored values. This is checked at proposal and again at approval, for both bases (§5.5).
- Add a proposal expiry (E14), a stale-expiry check at approval (E15), wider remedy detection (E9-F), and a fixed check order (§5.1).
- State plainly which integrity properties are application conventions rather than database-enforced, and the controls required before implementation and before production (§4.5). This includes two existing paths the design does not control (Rev. 6, D-1 and D-2; §4.5):
  - administrator identity: the database checks only that a caller-supplied user id is in `platform_admins`, so two-person approval does **not** today establish two distinct people; N10 is a prerequisite for relying on X-D5 as an effective control and for production (§8.2, G-08);
  - the existing single-administrator credit path `admin_adjust_credits`, which is not linked to any payment and could remedy the same payment a second time after a restoration.
- **Everything else is OD-2b unchanged**, apart from the deltas that §5.0 lists under X-D11:
  - two-person proposal and approval;
  - the stored entitlement window;
  - provenance through T-R;
  - the terminal guard T-G;
  - refund and dispute parity;
  - R-D1 expiry;
  - the R-D2 limit;
  - the R-D3 label;
  - no reclassification (OD-2a).

**Not covered** (§3.3, §15.1):
- E-2: non-standard rows refunded, partly refunded or disputed before approval (whether or not they were redelivered);
- E-3 (regular rows);
- rows already funded by an F-14 redelivery (H2);
- any subscription on which a change was resolved `subscription_ended` (X-D2);
- **anchor-drift cases** (an anchor change resolved `stored_terms_kept` whose invoice period no longer falls on stored period boundaries). Pack §2.5 calls `stored_terms_kept` plausibly the most realistic F-14 trigger. Most of these cases are therefore **not restorable by this mechanism** (X-D10; review V-06);
- a terms change inside the window;
- cases that OD-2b's rules would have admitted but the F-14 rules refuse (X-D11; §15.1 part B);
- every case **paid with Stripe Tax on** (`payments.tax_mode = 'stripe_tax'`; RF-13, N-06; §15.1 part C). E5-C reads the payment's own `tax_mode` (§5.5), so a case paid with tax off is not affected by a later switch [TI];
- every case with insufficient evidence.

**Customer-remedy gap (reviews W-03 and H-2; must be visible before X-D0).** This design provides **no production restoration mechanism** for the cases below. A customer who paid a regular renewal can be left **without the expected allowance**, with no approved remedy, until the owner approves a separate remedy or policy. The full list, with the rule that excludes each case and whether the exclusion is confirmed or depends on an open decision, is in §15.1:
- anchor-drift cases (class AD; X-D10);
- subscriptions with a `subscription_ended` resolution (X-D2);
- cases outside the 120-day R-D2 limit (X-D7);
- cases refunded, partly refunded or disputed before approval (E-2);
- broken-chain cases under E11-F, including the empty chain (§5.3; X-D12);
- cases whose hold-time provenance or trigger set cannot be established (§4.1, §4.4; X-D3);
- renewals billed at a requested plan's price whose plan-change request **stalled** instead of being accepted (A24; Rev. 6, D-3, sequence corrected under G-01). Such a row is usually written `change_pending` and refused by TK-1c or E6, E5 or E5-C. When the delivery's observation saw no difference (`synced`), it is written `price_not_stored_product` and refused by TK-2b (H2-01). OD-2b's §6.2 line-price check refuses both, in the application. A proration line (rule 3), or several, missing or incomplete lines without a hold (rule 5), make it case A19 instead; a held invoice with several lines is written `change_pending`, the usual A24 route (H3-01);
- a terms change inside the window (TK-1e);
- **every** F-14 case **paid with Stripe Tax on** (`payments.tax_mode = 'stripe_tax'`), because no tax-on restoration rule is defined (E5-C; RF-13, N-06; a production blocker and open policy issue, §15.1 part C). Tax is **off** today (`TAX_MODE=off`), and no restoration policy for tax-on cases has been decided;
- cases previously admissible under OD-2b and excluded by the replacement rule set (X-D11; §15.1 part B). These include `od2b` cases whose Stripe evidence fails validation V or the payment binding E5-B (A22, A23; Rev. 5);
- every other case that fails an eligibility or evidence check.

**OD-2b option A** (`admin_adjust_credits`) is approved for **development and test only**. It is **not** a production customer remedy. "Staff review" in this document means that staff record and examine the case. It does **not** provide a funded, guaranteed or approved alternative remedy.

---

## 2. Approved inputs and constraints

| Input | Effect here |
|---|---|
| **F14-Q3 (approved 2026-12-19)** | Direction and safeguards 1–10 (recorded wording in the register). This document maps each safeguard in §13 |
| OD-2a | The payment row (class, reason, amounts, references) is never changed |
| OD-2b option B, R-D1 (ii) subject to A7, R-D2 120 days, R-D3 subject to D30, R-D4a | Reused unchanged except where §5 names a delta |
| R-D4b | **Not approved.** Nothing here may be implemented without it |
| N10 | Production blocker; §8.2 |
| D6, D8, D59, D60, D76-A, O-1/C-1/C-2, D-R3-4, V-DR34-2, step 9 (21/22) | Unchanged |
| F14-Q1, Q2, Q4–Q10 | **Open.** This extension works with or without C-a (§11) |
| O-1 and O-2 observations (OD-2b §9.3), E-3 | Not addressed. §7.3 records how E11-F makes O-2 more reachable for restored payments, without deciding it |

---

## 3. Case classes

### 3.1 Definitions

| Class | Description | Treatment |
|---|---|---|
| **R — restorable F-14 case** | A paid subscription-invoice row recorded `non_standard` with reason `change_pending` (TK-1) or `price_not_stored_product` (TK-2). The trigger is verified (§4), the facts match the terms of the invoice's own period, nothing has funded the window, and there is no refund or dispute | This extension |
| **H2 — already funded by F-14** | An F-14 row whose redelivery already extended `paid_through` and created an allowance (pack §2) | **Out of scope.** E12 refuses it [DOC OD-2b E12]. Whether such allowances should be brought under refund and dispute processing is X-D6 |
| **E-2** | A non-standard row refunded, partly refunded or disputed before approval, whether or not it was redelivered | **Excluded.** E3 refuses it with `REFUND_OR_DISPUTE`; E3 runs before the status check E1b (§5.1). OD-2b's terminal rules define no treatment for it |
| **E-3** | Regular rows refunded or lost in dispute, then redelivered | Out of scope (F14-Q5) |
| **AD — anchor drift** | TK-1 case whose trigger is an anchor change resolved `stored_terms_kept`, and whose invoice line period does not start on a stored boundary (E5-F) or whose window already contains an allowance created after the drift (E12) | **Not covered** by this design; no production remedy (§15.1). X-D10 |
| **N — genuinely non-standard** | Proration, multiple or missing lines, foreign price, amount or currency not matching the terms of the period | Never restorable (OD-2b E2, E5) |

### 3.2 Historical scope

- "Historical" means any row of class R recorded before a correction of the invoice path (C-a or otherwise) exists, and any later one.
- **[DOC] No production data exists** (CLAUDE.md status: production not authorised). All such rows are in development and test databases. There, OD-2b option A (`admin_adjust_credits`) remains the only usable remedy until R-D4b, and only for rows §9.5 admits (pack §8.5).

### 3.3 What "missed because of the F-14 processing defect" means operationally

A row is in class R only when all of these hold:
1. **The trigger was transient and has cleared**, and the clearing is recorded (TK-1 for `change_pending`, TK-2 for `price_not_stored_product`).
2. **The invoice is a regular renewal for the terms of its own period**: one line, the terms' price, no proration, amount and currency as the terms say (E5 plus the Stripe evidence of OD-2b §6.2).
3. **Nothing has funded the window**: E10, E11-F, E12 and E13.

The label `non_standard`, and even the reason code, is never sufficient on its own (safeguard 8).

---

## 4. Trigger verification [NEW]

### 4.1 TK-1 — Stage 7.4a hold (`change_pending`)

**[SRC] How the row arises.** A row carries `change_pending` only if, in the delivery that created it:
- `observe_subscription` returned `held`, which needs an unresolved `subscription_changes` row (3800 lines 1106–1109); or
- step 5 found `app.subscription_change_pending` true under the write lock (3860 lines 298–302).

So some change was unresolved shortly before the **non-standard write**. The observation runs in an earlier transaction than the write (pack §2.5, R-12). Step 5 runs inside the write transaction, after the lock is taken (3860 line 214). A change can therefore cause the hold even when the transaction that detected it **started after** the write transaction started, provided it committed before the write took the lock (review M-2).

**Hold time `H` (review V-01, V-02).** `payments.created_at` is **not** the hold time:
- when `invoice.payment_failed` was recorded first, `record_payment_failed` inserted the row as `failed` (3800 lines 1247–1270);
- the later paid non-standard write then **updates** that row in place (3800 lines 1218–1226), so `created_at` keeps the failure time (dunning).

`H` is therefore defined as the `created_at` of the payment's **`billing.non_standard_invoice` audit row** (target `payments`, id = the payment). That row is written in the same transaction as the non-standard write (3800 line 1239), and `audit_logs.created_at` defaults to `now()` (0400 line 253). A repeat delivery returns `duplicate` before the audit (3800 lines 1205–1207), so the source paths write **exactly one** such row per payment. Its provenance is checked by §4.4; if the checks fail, the case fails closed.

**One clock domain; start times, not commit times.** Every TK comparison between stored timestamps uses `now()`-based columns only:
- `subscription_changes.detected_at`;
- `subscription_change_resolutions.resolved_at`;
- `audit_logs.created_at`;
- `stripe_events.received_at` (default `now()`, 0400 line 129);
- `payments.created_at`;
- `subscription_terms.created_at` (default `now()`, 3800 line 229).

In PostgreSQL, `now()` is the **start time of the transaction**. None of these columns is a commit time, and no commit time is recorded (the server setting `track_commit_timestamp` is not relied on). `app.now()`-based values (`plan_change_requests.applied_at`, `payments.paid_at`, `stripe_events.processed_at`) are never compared with them. In development and test, `app.now()` follows the clock override (0100 lines 72–76). Comparisons with the current time are listed in §5.4.

If no audit row passes §4.4: `TRIGGER_NOT_VERIFIED`.

**Delivery, observation and `L` (review W-06, corrected by M-1).** The observation `O` of the delivery that wrote the row is not recorded. Bounds from stored rows:
- `public.begin_stripe_event` inserts the event row (`object_id` = the Stripe object id, here the invoice id; `received_at = now()`) **before** the delivery is dispatched (`lib/payments/webhook.ts` lines 85–95). A retry of the same event finds the row (`on conflict do nothing`) and only increments `attempts`, so `received_at` keeps the **first** receipt (1700 lines 213, 218–243).
- If the row was written by a webhook delivery of a paid event, `O` is at or after that event's `received_at`.
- The write happens after the observation, so `O <= H`.

`L` is the **earliest** `received_at` of the corroborating paid events of §4.4 (P-5). Taking the earliest one can only enlarge `C`.

**Gap: the event row is not tied to the writing delivery (review M-1).** Rev. 2 said that a row written by the reconciliation batch has no matching Stripe event row. **That was wrong.** The reconciliation batch (`applyReconcileBatch`, `lib/payments/webhook.ts` lines 951–958) calls `applyInvoicePaid` without an event, to heal **missed or failed** deliveries. An event row of an earlier failed delivery of the same invoice can therefore exist, and P-5 can pass. The real gap is that **nothing in the stored data ties an event row to the delivery that wrote the payment record**. For a reconciliation-written row, the observation may precede the event's receipt, so `L <= O` is **not** established. The consequence is bounded by TK-1g (below): an incomplete `C` cannot make an ineligible case eligible. The gap is recorded under X-D3.

**No processing-interval bound (review H-1).** Rev. 2 required `H − L <= Δ`. **Rev. 3 removes that rule.** Reasons:
- **It refused legitimate cases.** While an open plan-change request's boundary is at or before the invoice period start and less than 24 hours have passed, the write raises `PLAN_CHANGE_IN_TRANSITION` and Stripe retries the delivery (3860 lines 236–245). Retries keep the first `received_at`, so rows written after such a deferral have `H − L` of about 24 hours or more, and a Δ of minutes refused them.
- **No evidenced security risk requires it.** The only fail-open consequence of an incomplete `C` was the `subscription_ended` exclusion (X-D2). TK-1g closes it for the whole subscription, independently of timing.

Removing the bound does **not** change what `C` must contain. It only stops refusing long processing intervals.

**Trigger-set margin δ_C [X-D3].** One small margin, used **only** to delimit `C`:
- **lower side:** a resolution belongs to `C` if `resolved_at > L − δ_C`. This covers a resolution transaction that started shortly before `L` and committed after the observation (the R-12 race and the start-time effect);
- **upper side:** a change belongs to `C` if `detected_at <= H + δ_C`. This covers a detection transaction that started after the write transaction but committed before step 5 took the lock (review M-2);
- **value:** a constant fixed in the migration (5 minutes is a **proposal only**; X-D3). Each proposal stores the value it used (`trigger_margin`, §8.1) and the hashed snapshot includes it. Approval uses the **stored** value, never a later constant (§5.4).

**What δ_C protects, and what it does not prove.** It protects the completeness of `C` against the gap between a transaction's recorded start time and its unrecorded commit or lock acquisition, **up to δ_C**. It does **not** prove:
- that a change in `C` actually caused the hold;
- that no change outside `C` was unresolved at the observation (a transaction that waited longer than δ_C, or a reconciliation observation before `L`);
- anything about processing time.

**Rule TK-1.** All must hold. Failure code: `TRIGGER_NOT_VERIFIED` unless stated.

| # | Check |
|---|---|
| TK-1a | `payments.non_standard_reason = 'change_pending'` |
| TK-1b | **Trigger set.** `H` and `L` are established by §4.4. `C` = the `subscription_changes` rows of the subscription with `detected_at <= H + δ_C` and either no resolution or `resolved_at > L − δ_C`. `C` must be non-empty |
| TK-1c | **Every change in `C` is resolved**, with outcome `stripe_reverted` or `stored_terms_kept` (`stored_terms_kept` is allowed only for anchor changes, 3700 lines 423–426). An unresolved change in `C`: `CHANGE_PENDING` (as E6) |
| TK-1d | No change of the subscription is pending now (OD-2b E6, unchanged) |
| TK-1e | **Terms continuity.** No `subscription_terms` row of the subscription has `effective_from` in `(window_start, window_end)`. A plan change inside the window means the period was not a single-terms renewal: `TERMS_MISMATCH`, and no restoration through this mechanism (§15.1) |
| TK-1f | `restoration.trigger_change_ids` stores the ids of `C`, `trigger_margin` stores δ_C, and the evidence snapshot (§4.3) stores each change and resolution row |
| TK-1g | [NEW, review M-2; X-D2] **No change of the subscription, at any time, has a resolution with outcome `subscription_ended`.** Otherwise `TRIGGER_EXCLUDED`. Rev. 2 checked this only inside `C`; looking at the whole subscription means no timing residual can bypass X-D2 |

**Why not simply "a change existed".** Without the lower bound `L − δ_C`, any long-resolved change would satisfy TK-1b. With it, the evidence matches the only way the code can produce `change_pending`.

**What an incomplete `C` can and cannot do (reviews H-1, M-1, M-2).** TK-1g looks at the whole subscription, TK-1d and E6 look at the current state, and E5, E5-F and E5-C do not depend on `C`. Therefore a change missing from `C`:
- **cannot** make an ineligible case eligible;
- can leave `C` empty, which **refuses** the case (fail closed; §15.1);
- can be left out of `trigger_change_ids` and the evidence record;
- can be left out of the X-D5 segregation check (its resolver is not compared with the approver).

The last two are the residual. It is recorded under X-D3 together with ways to reduce it, none of which is decided here:
- (i) an enforced upper bound, not greater than δ_C, on the duration of every transaction that writes `subscription_changes` or `subscription_change_resolutions`;
- (ii) commit timestamps (`track_commit_timestamp`), not available retroactively;
- (iii) recording the delivering event id with the non-standard write. This would change the invoice path, so it is **not** proposed here.

**`stored_terms_kept` (pack review R-02).** Stripe was not reverted; staff accepted the anchor difference (D76-A) and the stored terms stand. The invoice must still match the stored terms of its period (E5 plus the Stripe evidence). If Stripe's new anchor means the invoice line period does not start on a stored period boundary, the period-index computation would not fit the window. That case is refused: `TERMS_MISMATCH` (E5-F, §5.1). After an anchor drift, the next renewal can also create the stored period whose start lies inside the window (3300 lines 556–583), so E12 refuses as well. **Most `stored_terms_kept` cases are therefore class AD, not class R** (§3.1, X-D10).

### 4.2 TK-2 — plan change accepted after the hold (FR-10 variant)

| # | Check |
|---|---|
| TK-2a | `payments.non_standard_reason = 'price_not_stored_product'` |
| TK-2b | `H` is established by §4.4. A `plan_change_requests` row of the subscription with `status = 'applied'`, `effective_at <= payments.period_start`, `applied_at` and `applied_source` not null, and `to_stripe_price_id` equal to the invoice line price in the Stripe evidence. Its `subscription_terms` row (`request_id` = the request) has **`created_at > H`** |
| TK-2c | `app.subscription_terms_at(subscription, payments.period_start)` is that `subscription_terms` row (`source = 'plan_change'`). The terms used are the accepted plan's, never the current stored value |
| TK-2d | TK-1d, TK-1e and TK-1g apply (no pending change; no further terms change inside the window; no `subscription_ended` resolution) |
| TK-2e | The request id is stored in OD-2b's existing `plan_change_request_id` column; the request row and its terms row are in the snapshot |

**Why `subscription_terms.created_at` (review M-4).** Rev. 2 used the `billing.plan_change_applied` audit row, which `service_role` can insert with any `created_at` (§4.5). `subscription_terms` is revoked from `service_role` for every write and rejects update and delete by trigger (3800 lines 240–256). Its row is inserted in the acceptance transaction itself (3800 lines 796–798).

**Start-time effect, fail closed [TI].** `created_at` and `H` are both transaction start times. The write reads the period's terms under the write lock (3860 lines 214, 227). An acceptance that **committed** before that read would have produced a regular row, not this one. An acceptance whose transaction **started** at or before `H` but committed after the read therefore fails TK-2b and is refused. That is the only effect of the start-time semantics here, and it fails closed (§15.1).

**No processing-interval bound (review H-1).** Because of the deferral (3860 lines 236–245), `H` is normally at least 24 hours after `effective_at`. No bound on `H − L` or on `H − effective_at` is applied. Neither is needed: TK-2's evidence is the order "accepted after the hold", which TK-2b checks directly.

**Check order (TK-2):** TK-2a, then TK-2b (`TRIGGER_NOT_VERIFIED`), then TK-2c (`TERMS_MISMATCH`, at the position given in §5.1). `stalled`, `withdrawn`, `failed` and `closed` requests do not qualify: they fail TK-2b with `TRIGGER_NOT_VERIFIED`, because TK-2b runs before any terms check.

FR-10's real-world reachability is unconfirmed (pack §3). TK-2 exists so that a verified case, if one ever occurs, has the same remedy.

### 4.3 Database evidence snapshot [NEW]

**Built and hashed by the database (review M-3).** One SQL function, `app.f14_db_evidence(p_payment, p_margin)` [NEW], builds the snapshot `db_evidence` (jsonb) from rows read under the §8.3 locks. It is called at proposal and again at approval. The database computes the hash itself:

`db_evidence_sha256 = encode(sha256(convert_to(db_evidence::text, 'UTF8')), 'hex')`, where `db_evidence` is already in the canonical form below.

No hash computed by the application is stored or trusted. Approval rebuilds the snapshot under the same locks, with the **stored** `trigger_margin`, and requires an identical hash. The Stripe evidence is hashed the same way, after the canonicalisation of §5.5.

**Canonical form before hashing (Rev. 6, sixth review D-7) [NEW; proposed, not implemented].** The hash is taken over the **text** of a jsonb value, and equal jsonb values do not always have equal text. In particular, a jsonb number keeps the scale it was written with: `'100'::jsonb = '100.0'::jsonb` is true, but their text forms `100` and `100.0` differ [TI; PostgreSQL numeric semantics, to be confirmed by X-47]. Without a canonical form, a value that is equal but written differently would change the hash and give a false `EVIDENCE_CHANGED`. That would refuse a genuine case (an availability failure, not an integrity failure). The design therefore requires a single canonical form, produced only by the database:
- **Fixed key set and version.** A jsonb object with a fixed key set and a version key (`"v": 1`). The set of keys is part of the specification; adding a key is a new version.
- **Numbers.** Every number is produced by `to_jsonb()` of an SQL `bigint` value: amounts, counts, integer microseconds and Unix seconds. None is produced from an SQL `numeric` with a scale. Its text is therefore the plain integer form, with no fraction, exponent, leading zeros, `+` sign or `-0` [TI; X-47]. Sources:
  - **columns:** values from `integer`, `bigint` and `timestamptz` columns, converted as stated here. No hashed column is of type `numeric`, `real` or `double precision` [SRC: the hashed tables' definitions]; if one is ever added to the snapshot, this specification must first give it a rule;
  - **numbers inside jsonb columns (G-05):** the only one hashed is `audit_logs.metadata ->> 'amount_total_minor'` (P-3). Rev. 6 first said no number was copied from jsonb, which was wrong for this field. It is **rebuilt**, never copied: `jsonb_typeof` must be `'number'` and its value integral and within `bigint` range, and it is hashed as `to_jsonb((metadata ->> 'amount_total_minor')::numeric::bigint)`. Otherwise P-3 fails (`TRIGGER_NOT_VERIFIED`). P-3 compares the rebuilt value with `payments.amount_total_minor` as a number. The Stripe evidence numbers are rebuilt in the same way (§5.5).
- **Audit metadata.** The `metadata` object is **not** hashed whole. Only the three P-3 fields are hashed, each rebuilt: `stripe_invoice_id` and `reason` as JSON strings (`jsonb_typeof` must be `'string'`), and `amount_total_minor` as above. Any other metadata key is ignored. A missing or wrongly typed P-3 field fails P-3.
- **Booleans.** `to_jsonb()` of an SQL `boolean`: the JSON literals `true` and `false`, never strings or numbers. A null boolean column is JSON `null` (see Nulls).
- **Enumerations.** Values of PostgreSQL enum types (for example `payment_status`, `tax_mode`, `billing_interval`, `actor_type`) and of text columns restricted by a check constraint are written as JSON strings of their label (`value::text`), never as an ordinal.
- **Arrays.** A SQL array column (for example `plan_change_requests.expected_fields`, `text[]`) is written as a JSON array (`to_jsonb(array)`), with its elements in the **stored** element order and each element by the rule for its type. The stored order is fixed: the table's check constraint allows only the sorted sets (3800 lines 125–126). A null array is JSON `null`; an empty array is `[]`. Arrays the design itself builds (for example `trigger_change_ids`) are sorted ascending by `uuid::text` before they are stored or hashed.
- **Timestamps.** Integer microseconds since the Unix epoch, UTC (`(extract(epoch from t) * 1000000)::bigint`), never text. The session `TimeZone` and `DateStyle` therefore cannot change the text. Intervals (δ_C) are integer microseconds in the same way.
- **Strings.** Text is a JSON string. `uuid` ids are lower-case uuid strings (`uuid::text`); text ids (for example `stripe_events.id`) are copied as JSON strings. No Unicode normalisation is applied, so strings are compared code point by code point; a source value that changed its encoding would change the hash, which fails closed.
- **Nulls.** A nullable key is always present, and an absent value is written as JSON `null`. Absence of a key is never used to mean null, so "missing" and "null" cannot hash alike or differently by accident.
- **Key order and white space.** PostgreSQL's jsonb stores object keys in one normalised order (shorter keys first, then byte order), removes duplicate keys (the last value wins), and its text output has fixed spacing. The text of two jsonb objects with the same keys and canonical values is therefore identical [TI; X-47]. The specification does not rely on the order in which a function builds the keys.
- **Array order.** Arrays of rows have a fixed order: by the row's own time column, then `id`. That is `created_at` for audit rows, `received_at` for `stripe_events` rows, `detected_at` for `subscription_changes` rows and `resolved_at` for `subscription_change_resolutions` rows (Rev. 6 said `created_at` for all of them, which those tables do not have; G-05). Other rows are ordered by `id`. Ties on time are broken by `id` (`uuid` order, or text order for `stripe_events.id`).
- **Duplicate keys in received evidence.** jsonb keeps the last of duplicate keys, so a duplicate in the received Stripe evidence is removed before V sees it [TI]. This cannot add a key, and V checks the remaining set exactly; the effect is that a received duplicate is not detected. Recorded as an informational limitation.
- **Text stability across PostgreSQL versions.** The design assumes that the jsonb text output of these canonical values is the same on every PostgreSQL major version the project uses [TI]. X-47 must be re-run after any major-version upgrade before a stored hash is compared.
- **Reproducibility between the application and the database.** Only the database canonicalises and hashes. The application never computes a hash that is stored or compared, so the two need not reproduce each other's text. If OD-2b's `p_evidence_sha256` argument is kept, it is compared only with the database's own value (§5.5). Any hash the application shows to staff is informational and is not trusted.

**What exists today.** Nothing in this section exists in the source. No canonicalisation function, snapshot or hash exists. Whether the forms above are byte-stable is [TI] until test X-47 (extended in Rev. 6) is written and run under R-D4b.

**Hashed: values no source path changes once the row exists (reviews V-05, W-02, W-10).** How far each is *enforced* is set out in §4.5.
- **Payment:** `id`, `stripe_invoice_id`, `organisation_id`, `subscription_id`, `kind`, `amount_total_minor`, `amount_subtotal_minor` and `amount_tax_minor` [Rev. 5, N-01], `currency`, `tax_mode` (review M-3), `period_start`, `period_end`, `billing_class`, `non_standard_reason`, `credit_product_id`, `created_at`. The non-standard write is the last source writer of these fields (3800 lines 1205–1234; OD-2a). In the dunning path, its update (lines 1218–1227) leaves `amount_subtotal_minor`, `amount_tax_minor` and `currency` as the earlier failed-payment write stored them; no later source path changes them [SRC].
- **Stripe identities of the payment [Rev. 5, N-01]:** `subscriptions.stripe_subscription_id` of the row `payments.subscription_id`, and `organisations.stripe_customer_id` of `payments.organisation_id`. E5-B compares the evidence with these stored values (§5.5).
  - The first is the subscription upsert's conflict key and is never changed by a source path (0600 line 252).
  - The second is set once by the customer-link function (1700 lines 92–96).
  - Neither is protected against a direct `service_role` update (§4.5).
- **Hold provenance:** `H`, `L`; the audit row (`id`, `created_at`, `actor_type`, `organisation_id`, and the metadata fields of P-3); each corroborating paid event row (`id`, `type`, `object_id`, `livemode`, `received_at`); the failed-payment event row of P-4, if used.
- **Derivation:** `trigger_margin` (δ_C), `basis`, `trigger_kind`, `payment_reason`.
- **TK-1:** every column of the rows of `C` (`subscription_changes`) and of their resolution rows (`subscription_change_resolutions`). Both tables are append-only.
- **TK-2:** the request's immutable column tuple (the tuple that `app.plan_change_requests_guard` makes immutable, 3800 lines 160–171); its `status` (`applied`, terminal, 3800 line 199) and `status_reason`; its applied columns `applied_at`, `applied_source` and `applied_stripe_event_id`; and every column of its `subscription_terms` row.
- **Period terms:** every column of the `subscription_terms` row in force at `payments.period_start`.

**Applied columns of the request (review L-7).** `app.plan_change_requests_guard` makes `applied_at`, `applied_source` and `applied_stripe_event_id` set-once **only when non-null** (3800 lines 160–196). A null value can therefore be set later. The only writer sets all three in the update that sets `applied` (3800 lines 799–801); `applied_stripe_event_id` is null when the acceptance had no Stripe event. Rules:
- TK-2b requires `applied_at` and `applied_source` to be non-null at proposal.
- The values read at proposal are hashed, **including** a null `applied_stripe_event_id`. Null counts as a final value: any later change, including null → value, gives `EVIDENCE_CHANGED`.
- `status_reason` cannot change once the request is `applied`: the guard allows a reason change only together with a status change (3800 lines 206–207), and `applied` is terminal.
- Control C-5 (§4.5) would make the applied columns writable only in the transition to `applied`.

**Not hashed: mutable state, revalidated under the approval locks.**

| Mutable state | Revalidated by | Refusal code |
|---|---|---|
| Refund and dispute fields of the payment (`amount_refunded_minor`, `stripe_dispute_id`, `dispute_status`, `credits_restricted`) and its `status` | E3, then E1b (§5.1 order) | `REFUND_OR_DISPUTE`, or `NOT_ELIGIBLE` for any other status |
| New 7.4a changes of the subscription | E6 (TK-1d) | `CHANGE_PENDING` |
| A `subscription_ended` resolution of any change of the subscription | TK-1g | `TRIGGER_EXCLUDED` |
| `paid_through` | E11-F | `ENTITLEMENT_OVERLAP` |
| Later payments (a later regular renewal, a refund of it) | E10, E11-F chain (§5.3) | `ENTITLEMENT_OVERLAP` |
| Allowances in the window (a redelivery that funded it) | E12 | `ENTITLEMENT_OVERLAP` |
| Other restorations of the subscription | E13; E11-F chain (approved non-terminal only) | `ENTITLEMENT_OVERLAP` |
| Option-A adjustments | E9-F | `ALREADY_REMEDIED` |
| Expiry facts of the planned periods | E15 (§6) | `EXPIRY_CHANGED` |
| Mutable lifecycle columns of the TK-2 request (`schedule_owned_from`, `schedule_owned_until`, `stripe_released_at`, `closed_stripe_event_id`, `status_changed_at`) | Not used: an asynchronous schedule release after acceptance (OD-1) is a legitimate transition and changes no eligibility fact | — |

So routine activity between proposal and approval (lazy allocation, consumption, month-end expiry, the next regular renewal, an asynchronous schedule release) **does not** change the hash. Each relevant change is caught by the specific check above, with that check's code.

**`EVIDENCE_CHANGED`** [code defined by this extension] is raised when the rebuilt snapshot's hash differs from the stored one (the Stripe evidence: §5.5). Rev. 2 said that no row can join `C` after `H`. **That was wrong (review M-2).** A row can change the rebuilt snapshot in these ways:
- a change whose detection transaction started at or before `H + δ_C` but committed after the proposal now falls in `C`;
- a paid event row with `received_at <= H` inserted after the proposal changes `L`;
- a hashed column was altered, which no source path does, but which `service_role` can do for `payments` and `stripe_events` rows (§4.5);
- an implementation defect.

In every case the approval is refused and nothing is written. The proposal is left for a new decision.

### 4.4 Hold-time provenance (review W-08) [NEW]

`service_role` can insert into `audit_logs` (only update and delete are revoked, 2200 lines 53–54), including an explicit `created_at`. A trusted role alone is therefore **not** proof that the hold happened at `H`. `H` is accepted only when all of the following hold; otherwise `TRIGGER_NOT_VERIFIED`.

| # | Check |
|---|---|
| P-1 | **Exactly one** `audit_logs` row has `action = 'billing.non_standard_invoice'`, `target_table = 'payments'` and `target_id` = the payment id. Zero or more than one: refused. The source writes it once per payment (§4.1), so a second row is evidence of tampering or a defect |
| P-2 | That row has `actor_type = 'stripe'`, `actor_user_id` null, and `organisation_id` = the payment's organisation (3800 line 1239: `app.audit(p_org, null, 'stripe', ...)`) |
| P-3 | Its `metadata` has `stripe_invoice_id` = `payments.stripe_invoice_id`, `reason` = `payments.non_standard_reason`, and `amount_total_minor` = `payments.amount_total_minor` (3800 lines 1240–1241) |
| P-4 | **Payment linkage.** Either `payments.created_at = H` (the row was inserted in the same transaction as the audit: `upsert_payment` inserts with `created_at = now()`), or `payments.created_at < H` **and** a `stripe_events` row of type `invoice.payment_failed` with `object_id` = the invoice id and `received_at <= payments.created_at` exists (the dunning path: `record_payment_failed` inserted the row first, 3800 lines 1247–1270). Any other relation: refused |
| P-5 | **Corroborating paid event.** At least one `stripe_events` row with `object_id` = the invoice id, `type` ∈ {`invoice.paid`, `invoice.payment_succeeded`} (the types that run `applyInvoicePaid`, `lib/payments/webhook.ts` lines 144–146), `livemode = false` until live payments are authorised, and `received_at <= H`. `L` is the earliest such `received_at` (§4.1) |

Rev. 2's P-6 (`H − L <= Δ`) is **removed** (review H-1; §4.1).

**What this does and does not prove.** The checks tie `H` to the only code path that writes the row, to the payment's own fields, and to a separately recorded Stripe event. A forgery would need consistent, coordinated rows in three tables. They do **not** prove:
- that the corroborating event's delivery is the one that wrote the row (review M-1; §4.1);
- authenticity against a holder of `service_role`, who can insert audit rows and write `payments` and `stripe_events` rows freely (§4.5).

**Forgery by a holder of `service_role` (RF-05).** Anyone who holds the `service_role` key can create a fully consistent fake F-14 case using only functions and table privileges that the key is already authorised to use: for example, `record_invoice_paid`, `record_invoice_non_standard` and `record_payment_failed` (executable by `service_role`, 3800 lines 1400–1419), `begin_stripe_event` (1700 lines 533–555), and direct inserts into `payments`, `stripe_events` and `audit_logs` (§4.5) [SRC]. The provenance checks P-1 to P-5, the evidence hashes and the classification detect **inconsistent or defective** evidence. They do **not** detect deliberate, consistent forgery, and they do **not** authenticate the real-world origin of a case. The relevant protections are N10 and the custody of the `service_role` key (control C-6, §4.5). A control that would narrow this surface (revoking that role's direct execution of the lower-level invoice writers) is recorded for X-D13 only and is **not** specified or implemented by this revision.

The integrity of `service_role` (key custody, N10) remains an assumption, stated here rather than implied. A row with **no** corroborating paid event at or before `H` (for example, a reconciliation-written row for an invoice with no event row) fails P-5 and is refused (§15.1).

### 4.5 Trust surface and required controls (review M-4) [NEW]

**What the database enforces today [SRC].**

| Table | What `service_role` may do today | Row guard |
|---|---|---|
| `audit_logs` | Insert, including an explicit `created_at`. Update and delete revoked (2200 lines 53–54) | Truncate rejected (2200 lines 30–33) |
| `payments` | Insert, update and delete (`grant all`, 0500 line 14); only truncate revoked (2200 lines 37–48) | **None** for rows; truncate rejected (2200 lines 30–33) |
| `stripe_events` | As `payments` | **None** for rows; truncate rejected |
| `subscription_changes`, `subscription_change_resolutions` | Select only (3700 lines 141–142) | Update and delete rejected by trigger |
| `plan_change_requests` | Select only (3800 lines 240–256) | `app.plan_change_requests_guard`; delete rejected |
| `subscription_terms` | Select only (3800 lines 240–256) | Update and delete rejected by trigger |
| `platform_admins` [Rev. 6, D-1] | Insert, update and delete (`grant all on all tables … to service_role`, 0500 line 14). No grant or policy for `anon` or `authenticated` (0500 line 78) | **None.** No audit trigger and no change-history trigger: `platform_admins` is in neither trigger list (0400 lines 358–366; 1000 lines 135–137). The table records `granted_by` and `granted_at` (0200 lines 74–78), and both are writable by `service_role` |

**Consequence, stated plainly.** That `stripe_events` and `payments` rows are not changed after their source writes is an **application convention**. It is **not** enforced against `service_role`. The same holds for the absence of forged `audit_logs` rows. This specification therefore:
- anchors TK-2b on `subscription_terms.created_at`, which `service_role` cannot write (§4.2);
- treats the hashed `payments`, `stripe_events` and `audit_logs` values as **trusted inputs**, protected between proposal and approval by the hash but **not** against a deliberate, consistent change before the proposal.

**Controls.**

| # | Control | What can be specified now | What needs later work |
|---|---|---|---|
| C-1 | Row guard on `stripe_events`: reject update of `id`, `type`, `object_id`, `livemode` and `received_at`; reject delete. The source updates only `attempts`, `status`, `organisation_id`, `error` and `processed_at` (1700 lines 240, 254–258) [TI] | Columns and rule (here) | Implementation and migration authorisation; permission-matrix and regression tests |
| C-2 | Row guard on `payments`: reject change of the identity columns at any time, and of the other hashed columns of §4.3 once the row is `non_standard` and paid. Refund and dispute columns stay writable | Columns and rule (here) | Implementation; regression of every payment writer (failed→paid update, refunds, disputes); D-R3-4 on the affected paths under the FR-Q2 rule |
| C-3 | Revoke direct insert, update and delete on `payments` and `stripe_events` from `service_role`; writes only through `security definer` functions. [TI] A search of `lib/` and `app/` finds only reads of these tables | Rule (here) | Confirmation of every writer at implementation; security test; owner approval (it changes grants of earlier stages) |
| C-4 | Revoke insert on `audit_logs` from `service_role`; writes only through `app.audit` | Rule (here) | As C-3 |
| C-5 | `plan_change_requests`: the applied columns writable only in the update that sets `applied` (L-7) | Rule (here) | A change to the 3800 guard; separate authorisation |
| C-6 | N10 (administrator identity and `aal2` derived from the session) and custody of the `service_role` key | Requirement (§8.2) | N10 implementation; operational evidence of key custody, rotation and access |
| C-7 | Optional: retrieve the Stripe Event object during evidence collection, to corroborate the event row | Option only | Stripe keeps events for a limited time only [EXT, unverified], so older rows cannot use it; needs Stripe authorisation |

**When.**
- **Before implementation (R-D4b):** the implementation plan specifies C-1 to C-5 in detail, or records the owner's decision not to adopt one of them.
- **Before production:** C-1 to C-4 implemented and tested, and the key-custody evidence of C-6 in place, unless the owner accepts that residual in writing; and N10 implemented. **N10 (part of C-6) is an unconditional production blocker:** no written acceptance of a residual, or any other owner acceptance under X-D13, replaces it (H2-02). Any written acceptance under X-D13 can cover only C-1 to C-4 and the key-custody evidence of C-6, never N10.
- These choices are owner decision **X-D13** [NEW]. Nothing here authorises a change to existing tables, grants or guards.

**Administrator identity: `platform_admins` (Rev. 6, sixth review D-1).** The facts as the source stands today [SRC]:
- **Who can create or change an administrator.** No migration function and no application path writes `platform_admins`. A search of `lib/` and `app/` finds only reads (`lib/auth/admin.ts` lines 16–20). The table can be written only by `service_role` (direct insert, update or delete under the blanket grant) or by the database owner. A holder of the `service_role` key can therefore make any user id an administrator, or remove one.
- **Audit.** Changes to `platform_admins` are **not audited**: there is no trigger, and no `app.audit` call writes them. `granted_by` and `granted_at` are ordinary columns that the writer supplies.
- **Caller-supplied identity.** `app.is_platform_admin(p_user)` (0200 lines 116–120) only checks that the id **it is given** is in the table. Every service-only function that checks an administrator takes that id from its caller: for example `admin_adjust_credits` (`p_admin`, 0600 lines 508–515), `resolve_subscription_change` (3700) and `resolve_stalled_plan_change` (`p_admin`, 3800 lines 905–912, which states "N10: the admin id is supplied by the caller"). The proposed restoration functions do the same (OD-2b §8). The database has no way to tell which person made the call.
- **What the application does today.** `requirePlatformAdmin` (`lib/auth/session.ts` lines 70–77, with `lib/auth/admin.ts` lines 13–27) takes the user from the verified session, requires membership of `platform_admins` and requires `aal2`. That binds **a server request** to a signed-in user. It does not bind the **database call**: a caller holding `service_role` can pass any administrator id.

**Consequence for two-person approval.** The proposed check `decided_by <> proposed_by` (OD-2b, and §8.2) compares **two user ids supplied by the caller**. It proves that two different ids were passed. It does **not** prove that two different people acted. Three cases defeat it today:
- one operator with access to `service_role` passes two administrator ids;
- one person controls two administrator accounts (each with its own second factor);
- a `service_role` key holder inserts a second administrator row and then uses it.

**What a genuinely distinct second administrator requires.** These are requirements of the design, not existing controls; how they are met is for N10 and X-D5 to settle:
- the administrator id used by each restoration function is **derived from the authenticated database session** (an `aal2` claim), never passed as an argument (N10);
- the proposer and the approver are two **distinct natural persons**, each with their own account and second factor. The owner must decide how this is established and evidenced, for example by a maintained register of administrator accounts and the person each belongs to; this document defines no mechanism;
- changes to `platform_admins` are audited, or otherwise controlled, so that an administrator cannot be created for one approval without trace. No such control exists or is specified here.

**N10 is a prerequisite (Rev. 6).** N10 is **not implemented**. It is a prerequisite for:
- **X-D5:** the resolver-segregation check compares caller-supplied ids too, so it cannot be relied on until N10 covers the restoration functions and the resolve functions (§8.2);
- **production:** no restoration may be approved in production until N10 is implemented for the propose and approve functions and the distinct-person requirement above is met. N10 is an **unconditional production blocker**; no written acceptance of a residual waives it (H2-02). How the distinct-person requirement is established remains an open owner point (§15).

Until then, two-person approval is a **procedural** control in development and test only.

**The manual credit path: `admin_adjust_credits` (Rev. 6, sixth review D-2).** The facts as the source stands today [SRC]:
- `public.admin_adjust_credits(p_org, p_admin, p_quantity, p_reason, p_key)` (0600 lines 508–540) lets **one** platform administrator add or remove **purchased** credits for an organisation. It requires a reason of at least three characters and a non-zero quantity, takes the balance lock, writes an `admin_adjustment` ledger row keyed by `p_key` and an `admin` audit row (`credit.admin_adjustment`).
- It is executable by `service_role` only (0600 lines 755–770). No application server action calls it today: a search of `lib/` and `app/` finds only the ledger label on the credits page (`app/(dashboard)/dashboard/credits/page.tsx` line 31).
- It has **no payment link**: no payment, invoice or restoration argument, and no check against any restoration. Its only duplicate protection is the idempotency key: a repeat with the **same** key returns `duplicate`; a **different** key creates another adjustment.
- It takes its administrator id from the caller, like the functions above (D-1).
- OD-2b option A uses this function with keys beginning `od2:<payment_id>:` (development and test only).

**Relationship to the restoration process.** Two independent paths can credit an organisation for the same missed allowance:
- **before** a restoration: E9-F looks for an earlier adjustment (the `od2:` key, and on a best-effort basis the payment or invoice in another key or reason) and refuses with `ALREADY_REMEDIED` (§5.1). This is proposed, not implemented;
- **after** an approved restoration: **nothing** stops one administrator from adding purchased credits for the same payment. The two-person control of the restoration does not bound the total remedy per payment. This is the D-2 residual, and this revision does not close it.

**Required audit and reconciliation controls (requirements, not existing controls).** Before production:
- the daily read-only reconciliation must report every `admin_adjustment` in an organisation that has an approved or proposed restoration, with the adjustment's key, reason, quantity, administrator and time, for staff review. Its content and purpose are specified in §6 step 8 (G-07);
- the owner must decide **whether a later adjustment for a payment already covered by a restoration is blocked or only flagged**. No decision identifier is assigned here; the decision is listed in §15 as an open owner point, related to X-D13 but outside its defined scope (C-1 to C-7), which is unchanged (G-10). If blocking is chosen, it needs its own specification and authorisation, because it changes `admin_adjust_credits`, a function of an earlier stage.

Nothing in this subsection implements, changes or authorises a control.

---

## 5. Eligibility deltas to OD-2b §6.1

### 5.0 Deterministic basis (review W-01) and replacement of the OD-2b rule set (review H-2) [NEW]

**Rev. 1 defect.** Rev. 1 let the proposer pass `p_basis` (default `'od2b'`). Under OD-2b E2, a `change_pending` row then passed E1–E13 with no trigger evidence, skipping TK-1b/c, TK-1e, E5-F, E9-F and E14. That weakened safeguard 8.

**Rule.** The proposer supplies **no** basis. `propose_allowance_restoration` and `approve_allowance_restoration` have **no** basis parameter. The database derives the basis from authoritative rows, under the §8.3 locks, and stores it:

| `payments.non_standard_reason` | Additional source-verifiable criterion | Derived basis | Rules applied |
|---|---|---|---|
| `change_pending` | none | **`f14`** (always) | §4 TK-1 and the §5.1 F-14 set |
| `price_not_stored_product` | none | **`f14`** (always) | §4 TK-2 and the §5.1 F-14 set |
| `amount_mismatch`, `currency_mismatch` | **OD-2 criterion** (below) met | **`od2b`** | OD-2b Rev. 3.3 E1–E13, with the procedural deltas listed below |
| `amount_mismatch`, `currency_mismatch` | OD-2 criterion not met | — | Refused: `NOT_ELIGIBLE` |
| `proration`, `multiple_or_missing_lines`, any other value, or null | — | — | Refused: `NOT_ELIGIBLE` (OD-2b E2) |

**OD-2 criterion, made precise (review L-4).** Stage 7.4b specification §9.5, step 1, asks for a plan-change request with status `applied` or `stalled` and `effective_at` at or before the invoice period start. Rev. 3 binds it to **one** request:
- `R` = the subscription's `plan_change_requests` row with the greatest `effective_at <= payments.period_start` (ties: the latest `requested_at`, then the greatest `id`);
- the criterion holds if `R.status` ∈ {`applied`, `stalled`};
- `R.id` is stored in `plan_change_request_id`.

So an older applied request cannot qualify a period that a later request (for example, one that was withdrawn) governs.

**Role of E5 (review L-4).** The OD-2 criterion only decides **which rule set** evaluates the row. It does not decide eligibility. E5 does: it requires the terms in force at `payments.period_start` (`app.subscription_terms_at`) to match the payment's product, amount and currency. A `stalled` request inserts no `subscription_terms` row, so the period keeps the old terms. A payment charged at the new price then fails E5 (`TERMS_MISMATCH`) [TI]. Keeping `stalled` in the criterion follows §9.5; in practice E5 refuses such rows.

**Fail closed, no fallback.** An `f14` case that fails any F-14 check is refused with that check's code. It is **never** re-evaluated under `od2b`. There is no input, default or retry path by which a `change_pending` or `price_not_stored_product` case reaches the OD-2b rules.

**Defence in depth.**
- The restoration row stores `basis` and a copy of the payment's reason (`payment_reason`). Table constraints tie them, and `trigger_kind`, to each other (§8.1, review L-3).
- Approval re-derives the basis from the payment row and the request rows. A difference from the stored basis or reason refuses the approval (`NOT_ELIGIBLE`). The reason is also in the hashed snapshot (§4.3).
- The OD-2 criterion is evaluated under the same locks as every other check.

**Replacement of the OD-2b rule set (owner-visible; X-D11, decided together with X-D0; review H-2).** Rev. 2 described X-D11 as a narrowing that "never widens eligibility". **That was wrong.** For payments with reason `change_pending` or `price_not_stored_product`, this design **replaces** the rule set that R-D4a approved (OD-2b E1–E13 as written) with the F-14 rule set of §4, §5.1–§5.5 and §6. For `amount_mismatch` and `currency_mismatch`, it adds the OD-2 gate before OD-2b's own rules. The replacement is:
- **wider** in one respect: E11-F (b) admits windows after a later paid renewal, which OD-2b E11 refuses;
- **narrower** in several: trigger evidence (TK-1, TK-2), provenance (§4.4), stored period boundaries (E5-F), terms continuity (TK-1e), the whole-subscription `subscription_ended` exclusion (TK-1g), classification of the stored evidence lines (E5-C), the database binding of the evidence to the payment (E5-B, both bases; Rev. 5), validation V and `lines_complete = true` also for `od2b` rows (Rev. 5; §15.1 A22), remedy detection (E9-F), proposal expiry (E14), stale expiry (E15, `f14` rows only), and the OD-2 gate for amount and currency mismatches;
- **procedurally different**, for both bases: a fixed check order (§5.1), `app.now()` as the clock for every comparison with the current time (§5.4), evidence hashes computed by the database with approval receiving the re-collected Stripe evidence (§5.5), and new columns and constraints (§8.1).

**Consequence.** Some cases that the rules approved by R-D4a would have admitted are refused here. They are listed in §15.1 part B, each marked as confirmed or as depending on an open decision.

**No silent amendment.** OD-2b Rev. 3.3 and R-D4a are **not** amended by this document. The replacement takes effect only if the owner approves X-D11 **together with** X-D0 (§15).

Two-person approval and every other OD-2b control apply to both bases unchanged.

### 5.1 Table of checks (F-14 basis) and check order

These checks apply whenever the derived basis is `f14`. Rows with the derived basis `od2b` are evaluated under OD-2b's E1–E13 after the OD-2 gate of §5.0. If X-D11 is approved, the procedural deltas of §5.0 (check order, clock, database-computed hashes) apply to them too, because one function implements both bases. E11-F applies to them only if X-D1 extends it.

**Evidence checks for both bases (review N-09, Rev. 5).** Validation V, the `lines_complete = true` check and E5-B (§5.5) apply to `od2b` rows too, because both bases store the same `stripe_evidence` column. Mapping M, the S3–S7 re-check, the terms non-null check and E5-C apply to `f14` rows only. §5.5 ("Scope by basis") states this per check; §15.1 (A22, A23) lists the `od2b` cases it refuses.

| # | F-14 rule | Relation to OD-2b |
|---|---|---|
| E1a | Payment exists, `kind = 'subscription_invoice'`, `billing_class = 'non_standard'`: otherwise `NOT_ELIGIBLE` | First half of E1 |
| E1b | `status = 'paid'`: otherwise `NOT_ELIGIBLE`. Runs **after** E3 (review L-1) | Second half of E1 |
| E2-F | Reason ∈ {`change_pending`, `price_not_stored_product`}, **and** the check matching the reason passes: TK-1 for `change_pending`, TK-2 for `price_not_stored_product` | Narrows E2 and adds the trigger rule |
| E3 | No refund, no dispute id, no restricted credits (OD-2b E3), **and** `status` not in {`refunded`, `partially_refunded`, `disputed`}: otherwise `REFUND_OR_DISPUTE` | Same checks, plus the status, so that every refunded or disputed row gets this code |
| E4 | Unchanged, plus the N10 identity rule (§8.2) | Same |
| E5-F | E5, plus: the invoice line period start equals a stored period boundary, `app.period_bounds(anchor, k).period_start` for some `k`; and the line period end equals the boundary of `k + 1` (monthly) or `k + 12` (annual), matching the terms' interval. Equality is exact, under an unverified assumption about Stripe's period arithmetic (§5.4) | Tightens E5 (anchor drift, annual length) |
| E5-B [NEW, Rev. 5] | **The Stripe evidence belongs to this payment (review N-01).** Runs after validation V and the `lines_complete` check. Every binding of §5.5 must hold against the stored values: invoice id, subscription, customer, `livemode`, status, total, subtotal, tax and currency. Applies to **both** bases. Otherwise `EVIDENCE_MISMATCH` | New. It puts in the database the parts of the OD-2b §6.2 pre-check that concern the payment's identity and amounts, and adds bindings that OD-2b does not check |
| E5-C [NEW] | **Classification from the stored evidence lines (review W-07, M-3).** `app.classify_subscription_invoice` (3860 lines 73–122), run by the database on classifier input that it builds by mapping M from the Stripe evidence content it validated and hashed (§5.5; `lines_complete` must be true before classification), with the period's terms and `payments.tax_mode` (which must be `'off'`), returns `regular = true`, with `period_start` and `period_end` equal to the payment's. Otherwise `NOT_ELIGIBLE` (`TERMS_MISMATCH` for a period difference). See §5.5 | New; reuses the only run-time classifier |
| E6 | Unchanged | Same |
| E7 | Unchanged | Same |
| E8 | Unchanged: 120 days after `paid_at` (R-D2), checked at proposal **and** approval against `app.now()` (§5.4) | Same |
| E9-F | E9, plus: no `admin_adjustment` ledger entry of the organisation whose idempotency key or reason contains the payment id or the Stripe invoice id | Widens E9 (best effort: `reason` is free text, 0400 line 228). Staff also confirm the option-A history in the evidence step |
| E10 | Unchanged | Same |
| **E11-F** | §5.3 | **Replaces E11 for `basis = 'f14'`** |
| E12 | Unchanged: no allowance of the subscription with `period_start` in the window, in any status | Same (excludes H2) |
| E13 | Unchanged | Same |
| E14 [NEW] | At approval: the proposal has not expired (`app.now() < expires_at`; §6, X-D4) | New |
| E15 [NEW] | At approval: the expiry classification of every planned period is unchanged since the proposal (§6, review W-04) | New |

**Check order (review L-1).** Rev. 2 specified no order, so E1 (`status = 'paid'`) refused partly refunded and disputed rows with `NOT_ELIGIBLE` before E3 could give `REFUND_OR_DISPUTE`. Rev. 3 fixes the order. The **first** failing check gives the code:

1. **E4**: `FORBIDDEN`.
2. **Idempotency and liveness.** At proposal: the same key returns the existing row; another live (`proposed` or `approved`) restoration of the **same payment** gives `ALREADY_PROPOSED`. At approval: an `approved` row gives `duplicate`; a `rejected` or `cancelled` row is refused, as OD-2b specifies.
3. **E1a**: `NOT_ELIGIBLE`.
4. **E3**: `REFUND_OR_DISPUTE`. It runs before E1b, so refunded, partly refunded and disputed rows receive this code.
5. **E1b**: `NOT_ELIGIBLE` (any other status, for example `failed`).
6. **Basis derivation and E2** (reason domain, OD-2 gate; at approval, the stored basis and reason must equal the derived ones): `NOT_ELIGIBLE`.
7. **E14** (approval only): `PROPOSAL_EXPIRED`. Then **E8**: `TOO_LATE`.
8. **TK-1 or TK-2**, whichever matches the reason, including §4.4 and excluding TK-1e and TK-2c: `TRIGGER_NOT_VERIFIED`, `TRIGGER_EXCLUDED`, or `CHANGE_PENDING` (TK-1c).
8a. **Stripe evidence** (both bases; at proposal and at approval; Rev. 5). Validation V and the `lines_complete = true` check (§5.5) give `NOT_ELIGIBLE`. Then **E5-B** gives `EVIDENCE_MISMATCH`.
   - At proposal, this runs before the database computes the evidence hash.
   - At approval, it runs on the re-collected content before step 9 compares hashes.
   - `od2b` rows have no step 8, so for them it follows step 7.
   - The rest of RF-08 (the order inside TK-1 and TK-2) stays open.
9. **Evidence hashes** (approval only): the rebuilt `db_evidence` and the re-collected Stripe evidence must have the stored hashes: `EVIDENCE_CHANGED`.
10. **E6**: `CHANGE_PENDING`.
11. **E5**, then **E5-F**, then **TK-1e** or **TK-2c**: `TERMS_MISMATCH`.
12. **E5-C** (`f14` only): `NOT_ELIGIBLE` (`TERMS_MISMATCH` for a period difference).
13. **E9-F**: `ALREADY_REMEDIED`.
14. **E10**, **E11-F**, **E12**, **E13**: `ENTITLEMENT_OVERLAP`. An overlapping **other** restoration of the subscription is E13.
15. **E7**: `NOTHING_TO_RESTORE`.
16. **E15** (approval only): `EXPIRY_CHANGED`.

The order changes only which code is reported. It does not change whether a case is eligible: every check must pass.

### 5.2 Window

As OD-2b §5.1:
- `window_start = greatest(payment.period_start, entitlement_start)`;
- `window_end = payment.period_end`.

E5-F guarantees that the window covers exactly one monthly period, or exactly twelve monthly indices for a legacy annual invoice. **An annual invoice is never treated as one allowance** (§7).

### 5.3 E11-F — overlap rule when a later renewal has been paid

**Why OD-2b E11 is too strict here [SRC].**
- In a held monthly case, the next renewal invoice (regular) runs `record_invoice_paid`, which sets `paid_through := greatest(..., next_period_end)` (3800 lines 1160–1162).
- From then on, `paid_through > window_start`, and E11 refuses with `ENTITLEMENT_OVERLAP`.
- The window itself is still unfunded: E10 holds (the next invoice starts at `window_end`) and E12 holds (allocation created only the then-current period, outside the window).
- OD-2b §6.1 assumed `paid_through` still equals `window_start` ("the webhook did not run `record_invoice_paid`"). That assumption fails once any later renewal is paid. This is also latent in OD-2b's own cases (X-D1).

**Rule E11-F.** Pass if **either**:
- (a) `paid_through is null or paid_through <= window_start` (OD-2b E11); **or**
- (b) `paid_through > window_end`, and the interval `[window_end, paid_through)` is covered **exactly, without gaps or overlaps**, by a non-empty chain of **explaining periods** (review V-03, W-09).

**Explaining periods.** Only these count; each is a half-open interval `[start, end)` of the same subscription:

| Kind | Required evidence | Why it is safe to include |
|---|---|---|
| A **regular** payment, `kind = 'subscription_invoice'`, `billing_class = 'regular'`, status `paid`, and **`amount_refunded_minor < amount_total_minor`** | Its `period_start`, `period_end`, and the refund amount | `record_invoice_paid` extended `paid_through` to its `period_end`; with no full refund, nothing has truncated it |
| The same, status `partially_refunded`, and `amount_refunded_minor < amount_total_minor` | As above | A partial refund does not truncate `paid_through` and voids no allowance (only a full refund runs `void_allowance_for_refund`, 3700 lines 514–563; D6) |
| The same, status `disputed`, `dispute_status` ∈ {`open`, `won`}, and `amount_refunded_minor < amount_total_minor` | As above, and the dispute state | An open dispute restricts unused credits only; a won dispute releases them. Without a full refund, neither truncates `paid_through` (3700 lines 567–730; D8) |
| The window of an `approved` restoration of the subscription with `terminal_state` null | Its `window_start`, `window_end` | Its approval set `paid_through` to at least its `window_end` (§5.3, approval delta); no terminal event has ended it (review V-04: two consecutive held renewals can then be restored in either order) |

**Why the refund amount is required for every status (review L-2).** Rev. 2 said that an open or won dispute never truncates `paid_through`. That is not true when a **full refund** is recorded while the dispute is open:
- the full refund runs `void_allowance_for_refund`, which truncates `paid_through` (3700 lines 543–544);
- `record_charge_refund` then sets the status back to `disputed` because the dispute is open (3800 lines 1323–1326);
- a later win sets the status to `status_before_dispute`, recorded as `paid` when the dispute opened (3800 lines 1366–1367).

So a fully refunded payment whose `paid_through` was truncated can read `disputed` (open or won) or even `paid`. The condition `amount_refunded_minor < amount_total_minor` excludes it whatever its status.

**Not explaining:** any payment with `amount_refunded_minor >= amount_total_minor`, whatever its status; status `refunded`; `disputed` with `dispute_status = 'lost'` (the lost path truncates `paid_through`, 3700 `dispute_release`); any `non_standard` payment; any `proposed`, `rejected`, `cancelled` or terminal restoration. Excluding lost disputes is a fail-closed choice: such a period cannot honestly explain `paid_through`.

**Chain algorithm (deterministic).** Start with `cursor = window_end`.
1. Find the explaining periods whose `start = cursor`.
2. None: **gap**, refuse. More than one: **duplicate or overlap**, refuse.
3. Exactly one: if its `end > paid_through`, it **overshoots** (`paid_through` was truncated inside it), refuse. Otherwise set `cursor = end`.
4. Stop with a pass when `cursor = paid_through`.

In addition, any explaining period that overlaps `[window_end, paid_through)` without being part of the chain refuses the case.

**Empty chain (review W-09).** `paid_through = window_end` exactly satisfies neither (a) nor (b). It is **refused** (`ENTITLEMENT_OVERLAP`). It can arise, for example, from an F-14 redelivery after the window ended (`paid_through` extended to `window_end`, no allowance created), or from a later renewal fully refunded before its period started (truncation to its `period_start`). Admitting it would need a specific evidence rule. That rule is **not** specified here, and the case is in the customer-remedy gap (§15.1; owner decision X-D12).

**Precision.** All comparisons are exact `timestamptz` equality or ordering, with no tolerance (§5.4).

**Otherwise:** `ENTITLEMENT_OVERLAP`, and no restoration through this mechanism (§15.1). Examples:
- a later renewal was refunded or lost in dispute, and `paid_through` truncated to a time inside or after the window;
- `paid_through` was moved by an F-14 redelivery (H2);
- a gap between periods (review V-03);
- a later held renewal not yet restored (restore it first, or restore in period order).

**Interaction with the later held renewal (V-04).** With two consecutive held renewals P1 and P2:
- restoring P1 first sets `paid_through` to P1's `window_end`, and P2 then passes rule (a);
- restoring P2 first sets `paid_through` to P2's `window_end`, and P1 then passes rule (b) through P2's approved window.

**Approval delta (OD-2b §8, step 3).** `paid_through := greatest(paid_through, window_end)`, with `previous_paid_through` and `new_paid_through` recorded as before. Under (a) this is OD-2b's extension. Under (b) it leaves `paid_through` unchanged. It never shortens a later payment's entitlement.

**Why (b) is safe [TI]:**
- **Allocation never creates a window allowance by itself under (b).** `allocate_current_allowance` only creates the period current at `app.now()` [SRC 3300 lines 556–583]. Under (b), now is at or after `window_end`, because a later renewal was already paid and a monthly window has ended. So no window period is current.
- **Approval creates the started window periods itself.** It inserts them through the OD-2b approval path; T-R links them and T-G guards them.
- **Annual windows cannot reach (b) under R-D2 (review W-12).** A later renewal of a legacy annual subscription starts at `window_end`, 12 months after `window_start`, which is beyond the 120-day R-D2 limit (E8). This includes a plan change at the annual boundary, whose monthly invoice also starts at `window_end` (OD-2b §7A.4). (b) would become reachable only if X-D7 changed the limit; then up to 12 ended months would be restored at once (AX-2, AX-3).

### 5.4 Clock sources, stored margins and period arithmetic (reviews W-13, W-09, L-5, L-6)

**Rule (review L-5).** Two kinds of time comparison, each with one clock:
- **Comparisons between stored timestamps** use columns of one domain only. The TK rules use `now()`-based columns (transaction start times, §4.1).
- **Comparisons with the current time** always use `app.now()`. It equals `now()` in production; in development and test it follows the clock override (0100 lines 72–76). Allocation and entitlement (`allocate_current_allowance`, `app.entitled_subscription`, 0600 lines 85–93) already use `app.now()`. Using the same clock keeps restoration consistent with them and lets the test clock of X-41 and X-50 move every such check.

| Check | Values compared | Clock |
|---|---|---|
| TK-1, TK-2, §4.4 | `detected_at`, `resolved_at`, `audit_logs.created_at`, `stripe_events.received_at`, `payments.created_at`, `subscription_terms.created_at` | Stored `now()` values only, compared with each other |
| δ_C (TK-1b) | The margin added to `H` and subtracted from `L` | A constant fixed in the migration; stored per proposal in `trigger_margin` and hashed; approval uses the stored value |
| E8 (R-D2, 120 days) | `payments.paid_at + 120 days` against the current time | `app.now()`. `paid_at` is the Stripe-supplied paid time or `app.now()` (`upsert_payment`, 0600 line 302), or `app.now()` on the failed→paid update (3800 line 1220) |
| E14 and the proposal expiry | `expires_at = least(app.now() + 14 days, paid_at + 120 days)`, computed at proposal; approval requires `app.now() < expires_at` | `app.now()` for both; the R-D2 cap uses the same `paid_at` value as E8 |
| E15 and the R-D1 expiry | Which periods have started, which are current (`period_end > app.now()`) and which have ended; `expires_at = app.now() + one allowance period` for an ended period | `app.now()` at approval. **Delta:** OD-2b §7 writes `now()`. The two differ only under the test clock override; the choice is listed under X-D11 (§5.0) |
| Refund and lost-dispute truncation | `least(paid_through, greatest(app.now(), period_start))` | `app.now()` (3700 lines 543–544), unchanged |
| E5-F, E10–E13, E11-F chain | Period boundaries, windows, `paid_through` | Stored values; exact equality and ordering |

**Precision.** `timestamptz` has microsecond resolution. No tolerance is applied anywhere: a boundary that differs by any amount is a gap, an overlap or a mismatch, and is refused.

**Period arithmetic: not assumed to match Stripe (review L-6).**
- **[SRC]** `app.period_bounds(anchor, k)` computes `anchor + k months` and `anchor + (k + 1) months` with the session time zone fixed to UTC (`set "TimeZone" = 'UTC'`, `make_interval(months => k)`, 0600 lines 78–82). Each boundary is computed from the anchor, not by repeated addition. PostgreSQL clamps a day that does not exist in the target month to that month's last day.
- **[UA]** Stripe's own computation of invoice line periods, especially for anchors on the 29th, 30th or 31st, at month ends, in leap years, and around daylight-saving changes, is **not** assumed to give the same instants. The exact equality of E5-F and of the E11-F chain therefore rests on an **unverified assumption**.
- **Effect.** Where the two differ, E5-F or the chain refuses the case (fail closed). Such cases are listed in §15.1 part A.
- **Mandatory later acceptance tests (X-48).** These are **not** authorised to run now. They must pass before production:
  - anchors on the 28th, 29th, 30th and 31st, over at least 13 consecutive periods;
  - month-end anchors, and February in a leap year (2028) and a non-leap year;
  - anchors and boundaries next to the Europe/London and Europe/Berlin daylight-saving changes, with different session time zones;
  - exact equality at window boundaries, and refusal for a one-microsecond difference;
  - comparison of `app.period_bounds` with real Stripe test-mode invoice periods on a test clock. This needs a separate Stripe test-mode authorisation.

### 5.5 Classification from the evidence lines; evidence hashes computed by the database (reviews W-07, M-3) [NEW]

**Why classify again.** The classifier gives `change_pending` (rule 4) precedence over `multiple_or_missing_lines`, `price_not_stored_product`, `currency_mismatch` and `amount_mismatch` (rules 5–8, 3860 lines 104–117). A `change_pending` row can therefore hide a genuinely non-standard invoice. The payment row cannot show the line count or completeness.

**Canonical Stripe evidence (reviews M-3, RF-03).** The OD-2b column `stripe_evidence` holds a jsonb object of a fixed shape, version 1. Its top-level keys are exactly `v`, `invoice`, `lines_complete` and `lines`:

| Key | Type (JSON) | Meaning |
|---|---|---|
| `v` | number, the integer `1` | Shape version |
| `invoice.id`, `invoice.status`, `invoice.customer`, `invoice.subscription` | string | Canonical names; the Stripe source of each is in the source table below |
| `invoice.livemode` | boolean | Canonical name; source below |
| `invoice.currency` | string matching `^[A-Z]{3}$` | Stripe's currency, upper-cased in the helper with the invoice path's own expression (below) |
| `invoice.amount_total`, `invoice.amount_subtotal`, `invoice.amount_tax` | integer, never null | Minor units. Canonical names, **not** Stripe field names: see the source table. `amount_tax` is a derived value that the proposed derivation never leaves null (G-03, below) |
| `invoice.period_start`, `invoice.period_end` [added in Rev. 4] | integer, never null | Unix seconds |
| `lines_complete` | boolean, never null | Whether the line pagination completed (below) |
| `lines` | non-empty array of objects, in Stripe's order | One element per invoice line |
| `lines[i].id` | string | Canonical name; source below |
| `lines[i].price` | string or JSON null | The line price id |
| `lines[i].proration` | boolean, never null | Whether the line is a proration |
| `lines[i].period_start`, `lines[i].period_end` | integer, never null | Unix seconds |
| `lines[i].amount` | integer, never null | Minor units |
| `lines[i].quantity` | integer or JSON null | Source below |

"Integer" means a JSON number whose value is integral and fits `bigint`.

**Canonical keys and the Stripe fields they come from (Rev. 6, sixth review D-6; N-02).** The keys above are **canonical names chosen by this specification**. Several of them are **not** Stripe field names. Rev. 5 said some keys were "as Stripe supplies them", which was inaccurate. The table below separates three things:
- the Stripe field of the **pinned API version** `2026-11-18.endive` (`lib/payments/stripe.ts` line 11), as typed by the installed `stripe` package 23.3.0 (`node_modules/stripe/esm/resources/Invoices.d.ts` and `InvoiceLineItems.d.ts`, read only) [SRC: types only; Stripe's run-time payloads are not checked here, EXT];
- the value the **existing invoice path** reads or derives, and where it stores it [SRC];
- the **proposed** source of each canonical key. N-02 stays **open** for every row: the table records the source that matches the invoice path where one exists, and marks the rows where none does. It does not close N-02.

No source helper exists yet. Everything in the "canonical key" and "proposed source" columns is a proposal.

| Canonical key | Stripe field (pinned version) | Existing invoice path [SRC] | Stored column | Proposed source (N-02 open) |
|---|---|---|---|---|
| `invoice.id` | `Invoice.id` | `inv.id`, passed as `p_stripe_invoice_id` (`lib/payments/webhook.ts` line 764) | `payments.stripe_invoice_id` | Proposed: `Invoice.id` |
| `invoice.status` | `Invoice.status` (typed nullable) | Read only: `inv.status !== 'paid'` stops the handler (line 744); not stored | none | Proposed: `Invoice.status`; V refuses null |
| `invoice.subscription` | **No top-level `subscription` field** on `Invoice` in this version. The id is at `Invoice.parent.subscription_details.subscription` (string or expanded object) | `invoiceSubscriptionId(inv)` reads that path (lines 532–534) | `subscriptions.stripe_subscription_id` (via `payments.subscription_id`) | Proposed: the same path and `idOf` reduction as `invoiceSubscriptionId` |
| `invoice.customer` | `Invoice.customer` (string, `Customer`, `DeletedCustomer` or null) | **Not read** by the invoice path. The organisation comes from the **subscription's** `customer` (`sub.customer`, line 430) via `org_for_stripe_customer` | `organisations.stripe_customer_id` | **Open (N-02).** The Rev. 5 requirement "the field the invoice write used" cannot apply, because the write uses none. Candidate: the id of `Invoice.customer` |
| `invoice.livemode` | `Invoice.livemode` (boolean) | **Not read.** The webhook uses the **event's** `livemode` (lines 81, 89), stored on `stripe_events` | `stripe_events.livemode` only | **Open (N-02).** Candidate: `Invoice.livemode`; E5-B compares it with the P-5 event rows for `f14` |
| `invoice.currency` | `Invoice.currency` (lower-case ISO code) | Stored as `(inv.currency ?? 'gbp').toUpperCase()` (line 545); the classifier input uses `(inv.currency ?? '').toUpperCase()` (line 693) | `payments.currency` | Proposed: the classifier expression (line 693), so a missing currency becomes `''` and V refuses it |
| `invoice.amount_total` | `Invoice.total` | `paymentJsonFromInvoice` gives `inv.total ?? 0` (line 544); classifier input `inv.total ?? null` (line 694). For a non-standard row, which every F-14 row is, `record_subscription_invoice_paid` then clamps it to `greatest(x, 0)` before the write (3860 lines 312–318), and the column requires `>= 0` (0400 line 96) | `payments.amount_total_minor` (the clamped value) | Proposed: `Invoice.total`, **not** clamped; V refuses null |
| `invoice.amount_subtotal` | `Invoice.subtotal` | `inv.subtotal ?? 0` (line 542), then clamped to `greatest(x, 0)` for a non-standard row (3860 lines 312–318); column `>= 0` (0400 line 94) | `payments.amount_subtotal_minor` (the clamped value) | Proposed: `Invoice.subtotal`, **not** clamped; V refuses null |
| `invoice.amount_tax` | **No single Stripe field.** Derived from `Invoice.total_taxes` (an array, or null) | The sum of `total_taxes[].amount`, with a null array or amount counted as 0 (lines 538–543), then clamped to `greatest(x, 0)` for a non-standard row (3860 lines 312–318); column `>= 0` (0400 line 95) | `payments.amount_tax_minor` (the clamped value) | Proposed, as a **derived** value: the same sum, **not** clamped. Not a Stripe field. Because a null array or amount counts as 0, the derivation **never produces null** (G-03) |
| `invoice.period_start`, `invoice.period_end` | `Invoice.period_start`, `Invoice.period_end` (Unix seconds) | Converted to ISO text for the classifier input (lines 695–696) | none (the payment period comes from the line, via the classifier) | Proposed: as the invoice path |
| `lines` | `Invoice.lines.data`, completed by `listInvoiceLines` | `completeInvoiceLines` (lines 632–668) | none | Proposed: the same function |
| `lines_complete` | none (derived) | `complete` from `completeInvoiceLines` | none | Proposed: derived |
| `lines[i].id` | `InvoiceLineItem.id` | Used for pagination (lines 650, 659) | none | Proposed: as the invoice path |
| `lines[i].price` | `InvoiceLineItem.pricing.price_details.price` | `linePrice` (line 567) | none | Proposed: `linePrice` |
| `lines[i].proration` | `InvoiceLineItem.parent.subscription_item_details.proration` or `.invoice_item_details.proration` | `isProration` (lines 569–578), which returns `false` when neither is `true` | none | Proposed: `isProration` (never null) |
| `lines[i].period_start`, `lines[i].period_end` | `InvoiceLineItem.period.start`, `.period.end` | Converted to ISO text (lines 686–687) | `payments.period_start`, `period_end` (via the classifier result) | Proposed: as the invoice path |
| `lines[i].amount` | `InvoiceLineItem.amount` (typed non-null) | `l.amount ?? 0` (line 689) | none | Proposed: `InvoiceLineItem.amount`, **without** the `?? 0` fallback, so V refuses a missing amount |
| `lines[i].quantity` | `InvoiceLineItem.quantity` (number or null) | Not read | none | Proposed; recorded only |

**The clamp is existing behaviour, not a safeguard (G-04).** The `greatest(…, 0)` clamp is part of today's F-14 write path (3860, Stage 7.4b O-1). It is not proposed or changed here. The canonical evidence keeps Stripe's own, unclamped values. If Stripe reports a negative total, subtotal or tax for an invoice that was written `non_standard`, the stored value is `0` and E5-B refuses the case with `EVIDENCE_MISMATCH` (fail closed) [TI]. No rule of this design depends on the clamp.

**`lines[i].type` removed from version 1 (G-02).** Rev. 6 first kept a line key `type` that validation V required as a non-null string, while the source table gave it no source. A genuine case could therefore not satisfy V without an invented value. The pinned SDK types show no top-level `type` on `InvoiceLineItem`; the nested `parent.type` and `pricing.type` that they declare are not read by the invoice path, and are **not** adopted here. Because no rule compares or classifies `type`, it is **removed** from canonical version 1: a line object has exactly the keys `id`, `price`, `proration`, `period_start`, `period_end`, `amount` and `quantity`. If a later revision needs a line type, it must name a verified source under N-02 and introduce a new shape version.

**Keys whose source is a candidate only.** `invoice.customer` and `invoice.livemode` are required by V (non-null string and boolean) and bound by E5-B, but their sources are still candidates under N-02. The shape is implementable for these two keys only once N-02 confirms a source that a genuine Stripe invoice always supplies; until then, a genuine case could fail V or E5-B on them (fail closed).

**What stays open under N-02 (not resolved here).** The sources of `invoice.customer` and `invoice.livemode`; confirmation that Stripe's run-time payloads match the SDK types [EXT]; and whether expandable fields (`customer`, `subscription`) are always reduced to an id in the same way. N-02 must be closed before R-D4b. `id`, `status`, `customer`, `subscription`, `livemode`, `quantity`, `amount_subtotal` and `amount_tax` are **not** passed to the classifier. Rule E5-B (Rev. 5, below) binds `id`, `status`, `customer`, `subscription`, `livemode`, `currency`, `amount_total`, `amount_subtotal` and `amount_tax` to the payment in the database. `quantity` is recorded only.

**Relationship to the O-1 extraction (RF-03; corrects Rev. 3).** Rev. 3 said that the helper builds this object "with the same extraction that feeds the invoice write (O-1)". **That is not established, and it is withdrawn.** The accurate position:
- **Different input.** The invoice path never stores the `p_lines` and `p_invoice` it classified. The restoration evidence is a **later, separate retrieval** of the invoice from Stripe (OD-2b §6.2, read-only `retrieveInvoice`), so E5-C classifies the invoice as Stripe returns it at evidence collection, not the input the write saw. That a paid invoice's line data does not change in between is an **unverified assumption** [UA]. The hash pins the content only between proposal and approval.
- **Different shape.** The invoice path sends ISO-8601 text times (`isoFromUnix`, `lib/payments/stripe.ts` lines 165–166) and a nullable `total`. The canonical evidence keeps Unix-second integers and requires a non-null `amount_total`. The mapping below converts one into the other.
- **Shared code is a requirement, not a fact.** The invoice path's extraction is `completeInvoiceLines` and `extractInvoiceInput` (`lib/payments/webhook.ts` lines 632–700), which use the module-private helpers `linePrice` and `isProration` (lines 567–578) and the currency expression `(inv.currency ?? '').toUpperCase()` (line 693). No restoration helper exists. Under R-D4b, the helper **must** derive `price`, `proration`, line periods and `lines_complete` with those same functions (exported for reuse, not re-implemented) and `currency` with that same expression. That is an application change under R-D4b.
- **Equivalence not demonstrated.** A test under R-D4b (X-52) must show, for the same Stripe invoice object, that the classifier returns the same `regular`, `reason` and period instants for `mapping M(canonical evidence)` as for the `extractInvoiceInput` output. Until then, equivalence is a requirement only.

**Mapping M: canonical evidence → classifier input [NEW, RF-03].** The classifier `app.classify_subscription_invoice(p_lines jsonb, p_invoice jsonb, p_terms jsonb, p_held boolean, p_tax_mode text)` (3860 lines 73–122) reads exactly these keys:
- from each `p_lines` element: `price` (rules 1 and 6), `proration` (rules 1 and 3), `start` and `end` (the period it returns);
- from `p_invoice`: `period_start` and `period_end` (the period when there is no line), `lines_complete` (rule 5), `currency` (rule 7) and `total` (rule 8).

The invoice path also validates `amount` on each line (S5). The database builds both arguments from the **validated** canonical content, in SQL, never from application-supplied classifier input:

| Classifier input | Built from | Conversion |
|---|---|---|
| `p_lines` | `lines`, in array order (`with ordinality`) | One object per line with exactly the five keys below |
| `p_lines[i].price` | `lines[i].price` | Copied as JSON (string or null) |
| `p_lines[i].proration` | `lines[i].proration` | Copied as a JSON boolean |
| `p_lines[i].start` | `lines[i].period_start` | `to_char(to_timestamp(s) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')` as a JSON string |
| `p_lines[i].end` | `lines[i].period_end` | The same conversion |
| `p_lines[i].amount` | `lines[i].amount` | Copied as a JSON number |
| `p_invoice.currency` | `invoice.currency` | Copied exactly. **No** SQL `upper()` or other normalisation; exact equality as approved under DV-1 |
| `p_invoice.total` | `invoice.amount_total` | Copied as a JSON number (never null) |
| `p_invoice.period_start`, `p_invoice.period_end` | `invoice.period_start`, `invoice.period_end` | The time conversion above |
| `p_invoice.lines_complete` | `lines_complete` | Copied as a JSON boolean |

The time conversion is independent of the session `TimeZone` and `DateStyle` settings. Its text differs from the invoice path's (`…T00:00:00Z` against `…T00:00:00.000Z`), but it denotes the same instant. The classifier only casts it to `timestamptz`, and E5-C compares the returned periods as `timestamptz` [TI].

**The database validates and hashes it.**
- **Validation V, before hashing and before mapping.** Exact key sets at every level, and the types of the table above, checked with `jsonb_typeof` (which is `'null'` for JSON null and SQL null for an absent key, so neither passes a `'boolean'` or `'number'` test). Additionally: `v = 1`, a non-empty `lines` array, and integral `bigint`-range values for every integer. Any failure: `NOT_ELIGIBLE`.
- **`lines_complete` must be `true` (RF-03).** It is checked as `jsonb_typeof(lines_complete) = 'boolean' and (lines_complete)::boolean is true` **before** the classifier runs. Missing, null or `false` is refused with `NOT_ELIGIBLE`.
  - The reason: rule 5 is `v_n <> 1 or not (p_invoice ->> 'lines_complete')::boolean` (3860 line 108). With one line and a missing or null `lines_complete`, that expression is SQL null, the `elsif` does not fire, and classification continues to rules 6–8. It could therefore return `regular = true` for an invoice whose completeness is unknown (fail-open).
  - The invoice path is protected by S6 (`jsonb_typeof(p_invoice -> 'lines_complete') is distinct from 'boolean'` raises `INVALID_INPUT`, 3860 line 188). The restoration path must be protected before classification in the same way.
- **The invoice path's structural validation, applied again after mapping.** The mapped `p_lines` and `p_invoice` must pass the invoice path's structural checks **S3–S7** (O-1 specification §4.1; 3860 lines 172–199): lines an array of objects; each line's `start` and `end` valid timestamp strings; `proration` a boolean; `price` a string or null; `amount` a number; `p_invoice` an object; `lines_complete` a boolean; `currency` a string; `total` a number or null; `period_start` and `period_end` null or valid; and not (no line and no `period_start`). A failure is refused with `NOT_ELIGIBLE`.
  - V makes these hold by construction; they are applied as defence in depth, so that the restoration classifier never receives input that the invoice path would refuse.
  - **Open implementation point (before R-D4b).** S3–S7 are implemented today **inside** `app.subscription_invoice_context` (3860 lines 151–257). That function also takes the balance lock, reads the C-2 context, raises `PLAN_CHANGE_IN_TRANSITION` and selects terms, so the restoration functions cannot call it for validation alone. The implementation plan must choose, under X-D8:
    - (i) factor S3–S7 into a pure helper that both paths call. That changes a 3860 function, so it needs its own authorisation and the O-1 regression (O-T6 differential, request counts);
    - (ii) a restoration validator that implements S3–S7 word for word, plus a test asserting identical acceptance and refusal on the S3–S7 fixture cases.
  - This revision does not choose.
- **Terms inputs.** Before classification, the terms object (below) must have non-null `stripe_price_id`, `currency` and `amount_minor`; otherwise `TERMS_MISMATCH`. Classifier rules 6–8 compare against these values. A null value makes rule 6 refuse and rule 8 non-standard, so it cannot pass in practice [TI]; the explicit check makes it fail closed by construction.
- **Result.** The result is accepted only if `(result ->> 'regular')::boolean is true`, `result ->> 'reason'` is null, and the returned `period_start` and `period_end`, cast to `timestamptz`, are **not distinct from**, and not null, the payment's `period_start` and `period_end`. Any SQL null in the result is therefore a refusal, never a pass.
- **Canonicalisation before hashing (Rev. 6, D-7) [NEW; proposed, not implemented].** After validation V, the database **rebuilds** the evidence in the canonical form of §4.3 instead of hashing the jsonb it received. Every integer key is rebuilt as `to_jsonb((value)::numeric::bigint)`, so `100`, `100.0` and `1e2` all give the text `100` [TI; X-47]. Booleans are rebuilt as JSON booleans, strings are copied as JSON strings, and the nullable keys (`lines[i].price`, `lines[i].quantity`) are always present, as a value or JSON `null`. The rebuilt object is what is **stored** in `stripe_evidence`, **hashed**, mapped and classified. Two retrievals that differ only in number formatting therefore give the same hash and do not raise a false `EVIDENCE_CHANGED`.
- **Hash.** The database computes `evidence_sha256 = encode(sha256(convert_to(stripe_evidence::text, 'UTF8')), 'hex')` over the canonical object and stores that value. If OD-2b's `p_evidence_sha256` argument is kept, it is only compared with the computed value; a difference is refused with `NOT_ELIGIBLE`. **No application-supplied hash is stored or trusted.**
- **Approval.** OD-2b's approval function receives only a hash. Rev. 3 requires it to receive the **re-collected evidence content** (`p_evidence jsonb`, an OD-2b signature delta, §8.1). The database validates that content, computes its hash, and requires equality with the stored hash (`EVIDENCE_CHANGED`).
- **What the database classifies.** At proposal, the content it stored and hashed. At approval, the re-collected content whose recomputed hash matched. The classified content and the hashed content are always the same object.

**Rule E5-B: the evidence belongs to the payment (review N-01) [NEW, Rev. 5].**

**Why.** In Rev. 4, only the §6.2 server pre-check tied the evidence to the payment, so the binding existed in the application alone. Evidence from a **different invoice of the same subscription and period**, with the same line period, price and amount, would have passed validation V and E5-C. (Rev. 5 justified E5-B by "the rule that the database repeats every check". That rule was overstated; §8.1 now lists which checks run where, Rev. 6, D-8.)

**When it runs.** E5-B closes that gap in the database:
- at proposal and at approval;
- for **both** bases;
- after validation V and the `lines_complete` check, and before E5-C (§5.1, step 8a).

If it fails, the result is `EVIDENCE_MISMATCH` [a code defined by this extension], and nothing is written.

| Evidence key | Authoritative stored value | Database rule |
|---|---|---|
| `invoice.id` | `payments.stripe_invoice_id` of the restoration's payment (a unique column, 0400 line 90) | The stored value is non-null, and the two are equal. Because the column is unique, no other invoice can pass, including another invoice of the same subscription and period |
| `invoice.subscription` | `subscriptions.stripe_subscription_id` of the row `payments.subscription_id` (unique and not null, 0400 line 23) | `payments.subscription_id` is non-null; that subscription row belongs to the payment's organisation; and the two are equal |
| `invoice.customer` | `organisations.stripe_customer_id` of `payments.organisation_id` (0200 line 26; set once, 1700 lines 92–96) | The stored value is non-null, and the two are equal |
| `invoice.livemode` | **No per-payment column exists.** `livemode` is stored only on `stripe_events` rows | (i) Both bases: the value must be `false` while live payments are not authorised. This moves the OD-2b §6.2 condition into the database. (ii) `f14` rows also: it must equal `stripe_events.livemode` of **every** corroborating paid event row of P-5 (§4.4). `od2b` rows have no P-5 rows, so only (i) applies to them |
| `invoice.status` | Stripe's invoice status | It must be `'paid'`. The payment's own `status` is checked separately by E3 and E1b. Whether Stripe keeps an invoice `paid` after a refund is [EXT, unverified]. If it does not, E5-B refuses the case, which fails closed; E3 refuses refunded rows anyway |
| `invoice.amount_total` | `payments.amount_total_minor` (as clamped by the existing non-standard write, G-04) | Equal |
| `invoice.amount_subtotal` | `payments.amount_subtotal_minor` (clamped, G-04) | Equal |
| `invoice.amount_tax` | `payments.amount_tax_minor` (clamped, G-04) | Equal |
| `invoice.currency` | `payments.currency` (`char(3)`, compared as text) | Exactly equal. There is no normalisation in SQL (DV-1) |

**How E5-B behaves:**
- **Fail closed.** Each comparison runs only on values that are non-null:
  - validation V already guarantees this for the evidence;
  - E5-B checks it explicitly for the stored values.

  The outcomes:
  - a missing key, a JSON null or a wrong type: refused by V (`NOT_ELIGIBLE`);
  - a null stored value, a missing subscription row, or any inequality: `EVIDENCE_MISMATCH`.

  Comparisons use `is not distinct from` on these non-null values, so none can evaluate to SQL null and pass.
- **At approval.** E5-B runs again on the re-collected content. It reads:
  - the subscription row and the payment row, both held `FOR UPDATE` (§8.3 lock order, unchanged);
  - the organisation row, read in the same transaction.

  Every stored value it uses is in the hashed `db_evidence` (§4.3). A change between proposal and approval is therefore also caught at step 9 (`EVIDENCE_CHANGED`). The re-collected content must also have the stored `evidence_sha256` (step 9).
- **No period binding at invoice level.** The invoice-level `period_start` and `period_end` are **not** compared with the payment's period. For subscription invoices, they need not coincide with the line period from which the invoice path set `payments.period_start` and `period_end` [EXT, unverified]. The period is bound instead:
  - for `f14` rows, by E5-C's result check;
  - for `od2b` rows, by OD-2b's own rules.
- **Dunning path.** A row first written by `record_payment_failed` keeps the subtotal, tax and currency of that earlier write (3800 lines 1218–1227; §4.3). If Stripe's values differ at evidence collection, E5-B refuses the case [TI]. This fails closed and is listed under A23 (§15.1).
- **Stripe source fields stay open (N-02).** E5-B is defined on the canonical keys and the stored columns. The source table above ("Canonical keys and the Stripe fields they come from", Rev. 6, D-6) records, for each key, the Stripe field of the pinned API version and the proposed source. It does **not** close N-02, which remains a pre-R-D4b item.
  - The requirement on N-02, where it can apply: each key is filled from the field that the invoice write itself used for the stored column. Today those are `invoiceSubscriptionId` and `paymentJsonFromInvoice` (`lib/payments/webhook.ts` lines 532–545) [SRC].
  - **Where it cannot apply (Rev. 6).** For `invoice.customer` and `invoice.livemode`, the invoice write reads **no** invoice field: the organisation comes from the subscription's customer, and `livemode` from the Stripe event. For these two keys, N-02 must choose a source explicitly. Rev. 5's single requirement did not cover them.
  - A different choice is expected to make E5-B refuse genuine cases rather than admit a wrong one, because the invoice-id binding does not depend on it [TI]. N-02 must still be settled before R-D4b.
- **The application check is supplementary.** The §6.2 server pre-check may still compare these values to give staff early feedback. The database rule is authoritative and does not depend on it.
- **What E5-B does not prove.** It does not prove that the content came from Stripe (authenticity: §4.5 and the end of this section). A holder of the `service_role` key can supply consistent content (§4.4, RF-05).
- **Nothing is weakened.** E5-B only adds a check. These stay as specified:
  - the classifier rules, validation V and the evidence hashes;
  - the payment immutability conventions and controls (§4.5);
  - two-person approval;
  - the refund, dispute and terminal protections.

**Scope by basis (review N-09) [Rev. 5].** Rev. 4 did not say which evidence checks apply to `od2b` rows.

| Check | `f14` rows | `od2b` rows |
|---|---|---|
| Validation V (canonical shape, §5.5) | Yes | **Yes.** Both bases store the same `stripe_evidence` column (§8.1) |
| `lines_complete = true` | Yes | **Yes.** Rev. 5 states this explicitly |
| E5-B | Yes | **Yes** |
| Hashes computed by the database | Yes | Yes |
| Mapping M, S3–S7 re-check, terms non-null check, E5-C | Yes | **No.** OD-2b E5 and its §6.2 rules apply instead |

**Which missing or null values have which effect (review N-09).** Not every null has the same effect. Validation V rejects every value its table marks "never null", and also a missing key. It accepts a JSON null only for `lines[i].price` and `lines[i].quantity`.

| Evidence value | What the invoice path and the classifier do with it | Validation V | Effect on `f14` rows | Effect on `od2b` rows, against OD-2b's rules |
|---|---|---|---|---|
| `invoice.amount_total` null | The payment stores `inv.total ?? 0` (`lib/payments/webhook.ts` line 544). With tax off, rule 8 coalesces a null total to 0 and returns `amount_mismatch` | Refused | Refused. E5-C would refuse it anyway, so nothing changes | OD-2b's database checks read only the stored amount. Its §6.2 pre-check does not say whether a null total matches a stored 0. OD-2b **may** have admitted it [TI]; now refused (A22) |
| `lines[i].amount` null | The invoice path's extraction turns a missing amount into `0` (`l.amount ?? 0`, `lib/payments/webhook.ts` line 689), so S5 never sees a null from it (Rev. 6 correction, D-6; Rev. 5 said S5 refuses). S5 would refuse a null (`INVALID_INPUT`). The classifier does not read it | Refused | Refused. Not expected for a genuine row, because the SDK types the field as a non-null number [SRC types; EXT at run time] | OD-2b does not read it, so it **would** admit; now refused (A22) |
| `lines[i].proration` missing or null | The invoice path's `isProration` always returns a boolean (`false` unless a Stripe proration flag is `true`, lines 569–578), so S5 never sees a null from it (Rev. 6 correction, D-6). S5 would refuse one. The classifier would skip the line in rule 1 and not count it in rule 3 | Refused | Refused (it could otherwise pass) | OD-2b §6.2 requires "no proration" without saying how a null is read, so it **may** admit; now refused (A22) |
| `lines[i].period_end` null | S4 refuses | Refused | Refused | OD-2b compares only the line start, so it **would** admit; now refused (A22) |
| `invoice.amount_subtotal` null | Not a classifier input. The payment stores `inv.subtotal ?? 0` (line 542) | Refused | Refused (new) | Not read by OD-2b, so it **would** admit; now refused (A22) |
| `invoice.amount_tax` null (G-03) | Not a classifier input. The proposed derivation counts a null `total_taxes` array or amount as 0 (lines 538–543), so it **cannot produce** a null | Refused, as a malformed shape only | Not a case class: content built by the proposed helper never has it. Refused only if the content was not built by the derivation (a defect or forged input), which fails closed | Not a case class (no change). Not listed in A22 |
| `invoice.period_start` or `period_end` null | S7 accepts null. The classifier uses them only when there is no line, and V forbids an empty `lines` array | Refused | Refused (new) | **Would** admit; now refused (A22) |
| `lines_complete` false, null or missing | False: rule 5 returns `multiple_or_missing_lines`. Null: falls through rule 5 (RF-03) | Missing or null refused by V; false refused by the `lines_complete` check | Refused | OD-2b requires exactly one line, not completeness, so it **may** admit; now refused (A22) |
| `invoice.customer` or `invoice.subscription` missing or null | Not classifier inputs | Refused | Refused | OD-2b does not read them, so it **would** admit where §6.2 passes; now refused (A22) |
| `invoice.id`, `invoice.status` or `invoice.livemode` missing or null | Not classifier inputs | Refused | Refused | OD-2b §6.2 retrieves the invoice by id and checks status and `livemode` in the application only. A null is not expected from a retrieval [TI]; now refused in the database |
| `invoice.currency` null or not three upper-case letters | The payment stores `(inv.currency ?? 'gbp').toUpperCase()` (line 545) | Refused | Refused | OD-2b compares the currency with the payment row in the application only, so a null currency stored as `GBP` **may** pass; now refused (A22) |
| `lines[i].price` null | Accepted by S5 and by the classifier; rule 6 returns `price_not_stored_product` | **Accepted** | Refused by E5-C (unchanged) | Refused by OD-2b's own price rule (§6.2); nothing changes |
| `lines[i].quantity` null | Not read | **Accepted** | No effect | No effect |

All the refusals above are **deliberate and fail closed**. The values the classifier tolerates (a null `price`, a null `lines_complete` with one line, a null `proration`) are exactly those V, or the `lines_complete` check, must reject or leave to a later rule. Otherwise a case could pass on incomplete evidence.

**Rule E5-C.** At proposal **and** at approval, the database calls `app.classify_subscription_invoice` (the only run-time classifier, 3860 line 12) with:
- `p_lines` and `p_invoice`: built by mapping M from that validated and hashed content, after validation V, the `lines_complete = true` check and the S3–S7 checks above;
- `p_terms`: the terms object returned by `public.subscription_terms_for_invoice(organisation, stripe subscription id, payments.period_start)` (3800 line 309). This is the same function that `public.invoice_classification_context` uses for the invoice write (3850 line 132). The returned product, interval and credits must match the hashed `subscription_terms` row of the period; otherwise `TERMS_MISMATCH`;
- `p_held = false`: the transient hold is the condition being remedied;
- `p_tax_mode`: **`payments.tax_mode`** (0400 line 99), never a value from the evidence. It is part of the hashed `db_evidence` (§4.3). It must be `'off'`; otherwise `NOT_ELIGIBLE`.
  - **No tax-on rule is defined (RF-13).** With tax on, classifier rule 8 skips the amount check entirely (3860 lines 114–116). OD-2b E5 refers to "the subtotal rule of `classifyInvoice`", but neither the TypeScript `classifyInvoice` (`lib/payments/webhook.ts` lines 590–610) nor the SQL classifier contains a subtotal rule.
  - Consequence: **every F-14 case paid while Stripe Tax is on is unrestorable** by this design. That is a production blocker and open policy issue (§15.1 part C).
  - Stripe Tax is **off** today (`TAX_MODE=off`, ADR 0002). Nothing here says or implies that it is enabled.

It accepts the result only as stated under "Result" above: `regular` is true, `reason` is null, and the returned period is not distinct from, and not null, `payments.period_start` / `period_end`.

**Consistency.**
- Both hashes are computed by the database, from content it validated, under the approval locks.
- The terms row and the tax mode are in the hashed `db_evidence`.
- The classifier is pure and reads no table.

So proposal and approval classify the same inputs identically, and there is **one** classification policy. No TypeScript or second SQL classifier is used for eligibility. The authoritative database checks are E5-B (both bases) and E5-C (`f14` rows).

**The OD-2b §6.2 checks are not repeated in the database for `od2b` rows (Rev. 6, sixth review D-8).** For `f14` rows, E5-C repeats the §6.2 line checks in the database: exactly one line, the line price, no proration, and the line period. For `od2b` rows, E5-C does not run. Four §6.2 checks therefore exist **only in the application** (the server helper), as OD-2b Rev. 3.3 specifies:
- exactly one line;
- the line price equal to the terms product's Stripe price;
- no proration;
- the line period start equal to `payments.period_start`.

For `od2b` rows these four are the **only** enforcement of those facts, not a supplementary pre-check. They must not be described as database-enforced. Whether to move them into the database for `od2b` rows (for example, by applying mapping M and E5-C to both bases) is left open; this revision does not change the `od2b` rule set beyond what Rev. 5 specified. §8.1 lists every check by layer.

**Authenticity limit.** The database cannot verify that the evidence content came from Stripe. That rests on the server helper and on the integrity of `service_role` (§4.5, controls C-6 and C-7).

---

## 6. Workflow [NEW where marked]

| Step | Actor and layer | What happens | Enforcement |
|---|---|---|---|
| 1. Evidence collection | Staff A, server helper | `collectRestorationEvidence` (OD-2b §6.2, read-only Stripe `retrieveInvoice`; `livemode` false until live is authorised), **plus** a read-only call to `public.f14_restoration_candidate(p_payment)` [NEW] that returns the TK result, the windows and the DB snapshot preview | Server: staff session, platform admin, `aal2` (N10). DB: `service_role` only |
| 2. Eligibility validation | DB | `propose_allowance_restoration(...)` derives the basis (§5.0; no basis argument exists), validates the evidence shape, requires `lines_complete = true`, binds the evidence to the payment (E5-B) and computes both hashes itself (§4.3, §5.5), and runs the checks of that basis in the order of §5.1 under the §8.3 locks: for `f14`, E1–E13 with TK-1 for `change_pending` or TK-2 for `price_not_stored_product`, §4.4 and E5-C (E14 and E15 apply at approval only) | DB functions; the UI is not trusted |
| 3. Proposal | Staff A | Inserts `proposed` with: window, `planned_periods`, `planned_expiry_rules` [NEW], `credits_per_period`, `expiry_rule`, the derived `basis` and `payment_reason`, `trigger_kind` (`tk1_7_4a` / `tk2_plan_change`), `trigger_change_ids`, `trigger_margin`, `plan_change_request_id`, both evidence hashes (computed by the database) and `expires_at` [NEW]. **Grants nothing.** Audit `billing.allowance_restoration_proposed` (adds basis and trigger) | Idempotency key unique; partial unique index on `payment_id` (one live restoration) |
| 4. Second-person approval | Staff B | `approve_allowance_restoration` | DB: `p_admin <> proposed_by` (OD-2b) and, [NEW], `p_admin` not the resolver of any change in `trigger_change_ids` (X-D5; segregation recommended). Server: separate authenticated `aal2` session |
| 5. Revalidation | DB, inside step 4 | Re-derives the basis (must equal the stored one), re-runs every check of that basis (for both bases, validation V, `lines_complete` and E5-B on the re-collected content; for `f14`, the full §5.1 order, including E14, E15, TK, §4.4 and E5-C), receives the re-collected Stripe evidence content and recomputes its hash (must equal the stored one), rebuilds `db_evidence` with the stored `trigger_margin` (same hash), and recomputes periods (⊆ `planned_periods`) and their expiry classification (E15) under the locks | Any difference raises with its code; nothing written |
| 6. Atomic restoration and audit | DB, same transaction | OD-2b §8 steps (1)–(4), with the §5.3 `paid_through` delta. Started periods inserted; T-A lots; T-R links (`restored`); ledger `subscription_allocation` key `restore:<restoration_id>:<k>`; audits `billing.allowance_restoration_approved` and `credit.allowance_restored` (adds basis and trigger ids) | One transaction under the balance lock |
| 7. Customer-visible record | App | Credits page and ledger show "Restored allowance" with expiry (R-D3; wording D30). No e-mail (D78, OD-3) | Existing RLS: organisation admins read their restorations |
| 8. Reconciliation and monitoring | Daily read-only jobs | OD-2b §12 reports, plus: F-14 candidates not yet proposed and older than 30 days (from the pack's detection probe, if F14-Q4 is approved); proposals near expiry; `LINK_DRIFT`; terminal windows; **and [Rev. 6, D-2, G-07] the administrative-adjustment report:** every `admin_adjustment` ledger entry of an organisation that has a proposed or approved restoration, with its key, reason, quantity, administrator and time. Its purpose: identify administrative adjustments; reconcile them against restoration activity of the same organisation; flag any adjustment that may remedy the same payment again (the payment or Stripe invoice id in its key or reason, or an adjustment after an approval whose quantity matches restored credits [TI, heuristic]); and keep the result in the audit trail. Every flagged row is an exception for staff investigation; the report changes nothing | Read-only (D54 pattern); staff alerts. **Proposed, not implemented:** no such report exists today |

**Expiry of proposals [NEW, X-D4] (one mechanism; review V-07).**
- **Scope.** `expires_at` is set only on `basis = 'f14'` rows: `least(app.now() + 14 days, paid_at + 120 days)` at proposal, so never later than the R-D2 limit (§5.4). It stays null on `od2b` rows, whose R-D4a behaviour is unchanged unless X-D4 extends it.
- **Approval** when `app.now() >= expires_at` fails with `PROPOSAL_EXPIRED` (E14).
- **New proposal for the same payment.** If the live row is an expired `f14` proposal, `propose_allowance_restoration` closes it **in the same transaction** with the transition `proposed → cancelled`, actor `system` (a new, guarded transition; `decided_by` null, `decision_note = 'expired'`, audit `billing.allowance_restoration_expired`). It then inserts the new proposal with fresh evidence. No sweep is needed.
- **Why not an index predicate.** PostgreSQL index predicates may use only immutable functions, and `now()` is not immutable. The partial unique index therefore keeps the OD-2b predicate (`status in ('proposed','approved')`).
- The OD-2b §5.2 guard needs this one extra transition (system cancellation of an expired `f14` proposal); it is listed in §8.1.

**Expiry facts between proposal and approval (review W-04) [NEW, E15].** OD-2b §7 decides, per started period, whether it is **current** (`period_end > now()`: normal expiry) or **ended** (R-D1 (ii): `expires_at = now() + one allowance period`, `expiry_rule = 'extended'`). For `f14` rows this extension evaluates both with `app.now()` (§5.4; a delta under X-D11). A period current at proposal can end before approval. Applying the proposal-time `normal` rule to it would insert credits that are already expired.
- **Stored at proposal:** `planned_periods` and, in the same order, `planned_expiry_rules` (`normal` or `extended` per period) [NEW]. The OD-2b `expiry_rule` column is kept as specified by OD-2b. For a row whose periods mix both rules (possible for a legacy annual window), it holds `extended` if any planned period is extended, and `planned_expiry_rules` is authoritative.
- **Recalculated at approval** (`app.now()`, §5.4): which periods have started, which are current and which have ended, and every `expires_at` value. No proposal-time expiry date is ever reused.
- **Deterministic action:** approval is **refused** (`EXPIRY_CHANGED`, a code defined by this extension) if any planned period's classification differs from `planned_expiry_rules`, or if a period of the window has started since the proposal (the recomputed started set is then not a subset of `planned_periods`, which OD-2b §8 already refuses; for `f14` rows that refusal carries this code). Nothing is written. Staff A may cancel the proposal and propose again with fresh evidence; the new proposal is reviewed under the classification that then applies. Periods that have not started at approval are not created then; normal allocation creates them later and T-R links them, as OD-2b specifies.
- **R-D1 is unchanged:** ended periods are restored only under R-D1 (ii), subject to A7. The check only prevents a stale classification from being applied. It does not change which rule applies to which period.
- **Typical trigger:** a monthly case proposed under E11-F (a) while its period is still current, and approved after `window_end`. The 14-day proposal expiry (X-D4) makes this reachable for any proposal made in the last 14 days of a period. Under E11-F (b) every monthly period has already ended at proposal, so E15 does not change the outcome there.

**Rejection and cancellation:** unchanged (OD-2b §8).

---

## 7. Annual subscriptions (R-01)

**The case.** A held legacy annual renewal (£18, 5 credits a month) leaves 12 monthly allowances (60 credits) unfunded. Nothing else moves `paid_through` until the next annual renewal (pack review R-01).

**How the extension restores them (OD-2b §7A.4, unchanged mechanism):**
1. **Window.** Twelve monthly indices from the stored anchor, exactly `[payment.period_start, payment.period_end)`. E5-F checks that the line spans 12 periods.
2. **Approval.**
   - Inserts the allowances of the indices that have **started**: at most 5 at day 120 of R-D2 (indices 0 to 4).
   - **Ended** ones are restored only under R-D1 (ii), with `expires_at = now() + one allowance period` and `expiry_rule = 'extended'` (subject to A7).
   - The current one gets the normal expiry.
3. **Later months.**
   - `paid_through := greatest(paid_through, window_end)`.
   - The remaining indices are created by **normal lazy allocation** in their own month, at normal expiry. T-R links them (`allocated`).
   - No later month is created at approval. **No month is created twice:** unique `(subscription_id, period_index)`, E12, and the restore ledger key.
4. **No extension beyond the window.**
   - `window_end` is immutable, and approval never sets `paid_through` past `window_end` (the `greatest` only keeps a larger value already explained by later regular payments or approved restorations, E11-F).
   - Months after `window_end` need their own payment.
5. **Terminal control.** A full refund or lost dispute of the annual payment:
   - voids or removes every linked month (OD-2b §9.1);
   - sets `terminal_state`;
   - from then on T-G blocks every later month of the window, whatever `paid_through` says (OD-2b §7A.5).

   Nothing bypasses this.
6. **Open owner and accounting points, not decided here:**
   - several ended months restored at once with extended expiry (R-D1 (ii) is approved subject to A7, plus A3 for annual recognition);
   - R-D2 is **approved** at 120 days. Historical annual cases discovered later than that are refused (`TOO_LATE`) and have **no production remedy** (§15.1). Whether historical F-14 cases deserve a different limit is X-D7.

---

## 8. Database and migration design (proposal; no migration created)

### 8.1 Reuse versus new objects

| Object | Change [NEW] |
|---|---|
| `public.allowance_restorations` (OD-2b §5.1) | New columns:<br>• `basis` text not null, **no default**; written only by the propose function from the derivation of §5.0;<br>• `payment_reason` text not null (copy of `payments.non_standard_reason`);<br>• `trigger_kind` text null;<br>• `trigger_change_ids` uuid[] null;<br>• `trigger_margin` interval null (δ_C used by the proposal, §4.1);<br>• `db_evidence` jsonb and `db_evidence_sha256` text;<br>• `planned_expiry_rules` text[] not null, recorded for both bases, enforced by E15 on `f14` rows only (E15 does not apply to `od2b` rows, and no decision here proposes extending it; N-07);<br>• `expires_at` timestamptz.<br>Constraints: see "Constraint layers" below. The §5.2 guard gains one transition: `proposed → cancelled` by `system` for an expired `f14` row (`decided_by` null). All new columns are immutable under the OD-2b §5.2 guard. `plan_change_request_id` is reused for TK-2 and for the OD-2 criterion of `od2b` rows. `stripe_evidence` follows the canonical shape of §5.5 |
| `public.allowance_restoration_items` | None |
| Triggers T-R, T-G | None. They act per window, whatever the basis |
| `propose_allowance_restoration` | **No basis parameter** (review W-01). `p_evidence` must have the §5.5 shape, with `lines_complete` true, and must pass E5-B (both bases); the database computes `evidence_sha256`; `p_evidence_sha256`, if kept, is only compared. Derives the basis (§5.0); runs the §5.1 checks in order; computes `db_evidence` and its hash, `planned_expiry_rules` and `expires_at`; handles the expired-proposal transition (§6) |
| `approve_allowance_restoration` | **Signature delta (review M-3):** receives the re-collected evidence content (`p_evidence jsonb`) instead of only a hash, and computes and compares its hash. Re-derives and compares the basis; runs validation V, `lines_complete` and E5-B on the re-collected content (both bases), E14, E15, the `db_evidence` rebuild and hash comparison, E5-C, the X-D5 segregation check, and the `greatest` `paid_through` delta (§5.3) |
| `app.f14_db_evidence(p_payment, p_margin)` | Builds the canonical snapshot (§4.3). `stable`, `security definer`, revoked from all API roles; called only by the two functions and the candidate function |
| `app.f14_trigger_margin()` | Returns the δ_C constant fixed by the migration (X-D3). `immutable`; revoked from all API roles. Changing it needs a migration; existing proposals keep their stored value |
| `public.f14_restoration_candidate(p_payment)` | Read-only, `stable`, `service_role` only. Returns the TK result, the window, the E-check results and the snapshot preview; writes nothing |
| Refund and dispute blocks (OD-2b §9.1, §9.2), `set_restoration_terminal`, `assert_restoration_links` | None |
| `allocate_current_allowance`, `ensure_allowance_locked`, `record_invoice_paid`, `record_subscription_invoice_paid`, the classifier, the webhook | **None.** The extension adds nothing to the invoice path |
| `payments`, `stripe_events`, `audit_logs`, `plan_change_requests` | **None in this design.** Controls C-1 to C-5 (§4.5) would change them; they need their own authorisation (X-D13) |

**Constraint layers (review L-3).** Each rule is enforced at the strongest layer that can express it.

*Database table constraints on `allowance_restorations`* (checked on every insert and update, for every role, the owner included):
- `basis in ('od2b', 'f14')`.
- `payment_reason in ('change_pending', 'price_not_stored_product', 'amount_mismatch', 'currency_mismatch')`. `proration`, `multiple_or_missing_lines` and null cannot be stored, so no implication below can pass vacuously.
- `(basis = 'f14') = (payment_reason in ('change_pending', 'price_not_stored_product'))`.
- `(trigger_kind is not distinct from 'tk1_7_4a') = (payment_reason = 'change_pending')` and `(trigger_kind is not distinct from 'tk2_plan_change') = (payment_reason = 'price_not_stored_product')`. With the previous constraint, `trigger_kind` is null exactly on `od2b` rows.
- `(trigger_change_ids is not null and cardinality(trigger_change_ids) >= 1) = (trigger_kind is not distinct from 'tk1_7_4a')`.
- `(trigger_margin is not null and trigger_margin > interval '0') = (trigger_kind is not distinct from 'tk1_7_4a')`.
- `(plan_change_request_id is not null) = (basis = 'od2b' or trigger_kind is not distinct from 'tk2_plan_change')`. An `od2b` row must name its qualifying request (§5.0).
- `(db_evidence is not null and db_evidence_sha256 is not null and expires_at is not null) = (basis = 'f14')`.
- `db_evidence_sha256 ~ '^[0-9a-f]{64}$'` and `evidence_sha256 ~ '^[0-9a-f]{64}$'`.
- `cardinality(planned_expiry_rules) = cardinality(planned_periods)` and `planned_expiry_rules <@ array['normal', 'extended']`.
- Foreign key `plan_change_request_id → plan_change_requests (id)`, as in OD-2b.

*Guard trigger* (OD-2b §5.2, extended): every new column is immutable after insert; the only new transition is the system cancellation of an expired `f14` proposal.

*Function-level checks* (cross-row facts a table check cannot express), in the two functions, under the §8.3 locks:
- `payment_reason` equals the payment's `non_standard_reason`;
- the trigger changes and the request belong to the restoration's subscription and organisation;
- the OD-2 latest-request rule (§5.0);
- the hashes equal the database's own recomputation;
- E5-B: the evidence's invoice id, subscription, customer, `livemode`, status, amounts and currency equal the stored values (§5.5; Rev. 5, N-01);
- every check of §5.1, in order.

*Application validation* (server helper and staff UI): mostly pre-checks for staff feedback, which the database repeats. **Not every check is repeated** (Rev. 6, sixth review D-8; corrects Rev. 1 to Rev. 5, which said "the database repeats every check"). Some checks exist **only** in the application, and the table below says which.

**Where each check runs (Rev. 6, D-8).** Every row describes the **proposed design**. **None of it is implemented**: no restoration function, helper, table or test exists in the source. The last column names the existing source control a row relies on, where there is one.

| Check | Application (server helper, server action) | Database (restoration functions, constraints) | Layer | Existing control relied on [SRC] |
|---|---|---|---|---|
| Basis derivation, OD-2 criterion, basis re-derivation at approval (§5.0) | — | Yes | Database only | — |
| Table constraints and guard transitions (above) | — | Yes | Database only | — |
| E1–E15 and E11-F, TK-1, TK-2, provenance P-1 to P-5 (§4, §5.1) | Candidate preview only (§6 step 1; read-only, not trusted) | Yes | Database (the preview is informational) | — |
| Validation V, `lines_complete = true`, canonicalisation and both hashes (§4.3, §5.5) | — | Yes, both bases | Database only | — |
| E5-B (invoice id, subscription, customer, `livemode`, status, amounts, currency) | Partly, in the §6.2 pre-check (status, `livemode`, total, currency) | Yes, both bases | Both (the database is authoritative) | — |
| Mapping M, S3–S7 re-check, terms non-null check, E5-C (`f14` rows) | §6.2 pre-check: one line, price, no proration, line start | Yes, `f14` rows | Both for `f14` rows | `app.classify_subscription_invoice` (3860 lines 73–122), reused unchanged |
| One line, line price, no proration, line period start (`od2b` rows) | §6.2 pre-check | **No** | **Application only** (OD-2b Rev. 3.3 §6.2) | — |
| Evidence retrieved from Stripe (authenticity) | `collectRestorationEvidence` (read-only `retrieveInvoice`) | No; the database cannot verify the origin (§5.5) | **Application only** | Stripe API client (`lib/payments/stripe.ts`) |
| Administrator is the signed-in user, with `aal2` | Server action via `requirePlatformAdmin` | No; the database receives a caller-supplied id (§4.5, N10) | **Application only** until N10 | `requirePlatformAdmin` (`lib/auth/session.ts` lines 70–77) |
| Administrator id is in `platform_admins` | Yes | Yes (`app.is_platform_admin` on the supplied id) | Both | `app.is_platform_admin` (0200 lines 116–120) |
| Proposer ≠ approver; resolver segregation (X-D5) | Separate `aal2` session for the approver | Yes, on caller-supplied ids | Both. Establishes distinct administrator ids only, not distinct authenticated identities or natural persons, until N10 and the distinct-person requirement are met (§4.5, §13 row 2) | — |
| Refund, dispute and terminal handling after approval | — | Yes (OD-2b §9) | Database only | 7.4a refund and dispute functions (3700), with OD-2b's proposed blocks |

So "application only" means: if the application check is skipped or wrong, nothing in the database catches it. For `od2b` rows this applies to the four line checks; for every row it applies to evidence authenticity and, until N10, to the identity of the administrator.

**Permissions and access controls (review L-3).** As OD-2b §5.3, made explicit for the new objects:
- RLS enabled on both restoration tables. The only policy is `select` for `app.has_org_role(organisation_id, 'admin')`, as for `subscription_changes`.
- `revoke all` on both tables from `public`, `anon`, `authenticated` and `service_role`; then `grant select` to `authenticated` (filtered by the policy) and to `service_role`. No API role receives insert, update, delete or truncate. Rows are written only by the `security definer` functions (owner `postgres`).
- A truncate-rejection trigger on both tables, as for the other append-only billing tables (2200 lines 30–33).
- Functions: `public.propose_allowance_restoration`, `public.approve_allowance_restoration` and `public.f14_restoration_candidate` executable by `service_role` only; every `app.*` helper revoked from all API roles (SEC-L5: no default PUBLIC EXECUTE).
- The Stage 6 permission matrix test is extended with the new tables, columns and functions (test X-38 (d), X-51).

### 8.2 Two-person approval and N10

**In the database:**
- `decided_by <> proposed_by` (OD-2b table check, plus the function check);
- the X-D5 resolver check;
- both functions require a platform admin.

**In the service layer:**
- staff tooling calls the functions only from a server action;
- the action reads the staff user from the authenticated session, requires `aal2` and platform-admin membership, and never accepts an administrator id from the request body.

**N10 (production blocker; not implemented).** Today, `app.is_platform_admin(p_admin)` trusts the id passed by `service_role` and checks no MFA [SRC 0200 lines 116–120; OD-2b §3, §12]. Before production, both functions must derive the administrator from the database session, with an `aal2` assurance claim, through the N10 mechanism. Until then: development and test only.

**What `decided_by <> proposed_by` would and would not establish (Rev. 6, sixth review D-1).** The proposed check (not implemented) compares two caller-supplied ids. It would establish that two different administrator **ids** were used. It does **not** establish two different **people**: one operator holding `service_role`, one person with two administrator accounts, or an administrator row inserted for the purpose all defeat it (§4.5, "Administrator identity"). `platform_admins` itself is writable by `service_role` and is not audited (§4.5). Two-person approval is therefore a **procedural** control until N10 is implemented and the distinct-person requirement of §4.5 is met.

**X-D5 depends on N10 too (review V-08).** `subscription_change_resolutions.resolved_by` is also a caller-supplied id (`resolve_subscription_change`, 3700 lines 401–441), as is the staff id of `resolve_stalled_plan_change`. Segregation is meaningful only once N10 covers those functions as well.

**N10, X-D5 and R-D4b: what is required when (Rev. 6, corrected under G-08).** N10 is **not implemented**. The existing framework makes N10 a **production blocker** (header; register), and does not make it a condition of R-D4b. This design does not change that. Separately:
- **Before X-D5 can be approved.** N10 is **not** required for the owner to decide X-D5 as a design rule (the resolver segregation check is applied, §6 step 4). Approving it before N10 would approve a **procedural** control: the check compares caller-supplied ids only, so it does not establish that the approver is a different person from the resolver.
- **Before X-D5 can be relied on as an effective control.** N10 is required, covering the propose and approve functions and the resolve functions (`resolve_subscription_change`, `resolve_stalled_plan_change`), together with the distinct-person requirement of §4.5.
- **Before R-D4b.** Not required by the existing framework; R-D4b would authorise implementation in development and test only. Whether the owner wants N10, or the distinct-person mechanism, in place **before** R-D4b is **not** settled by any existing decision. It is recorded as an open owner point (§15), without a new identifier.
- **Before production.** **Mandatory, without exception.** Production use of restoration requires N10 for the propose, approve and resolve functions and the distinct-person requirement of §4.5. No owner acceptance of a residual, under X-D13 or otherwise, waives N10 (H2-02).

### 8.3 Locks, idempotency and concurrency

- **Lock order:** OD-2b §10.3, unchanged — `lock_balance(org)`, then subscription `FOR UPDATE`, then payment `FOR UPDATE`, then restoration `FOR UPDATE`.
- **Rows read under the locks:** the trigger rows (`subscription_changes`, resolutions, `plan_change_requests`, `subscription_terms`). Their writers all take `lock_balance(org)` first:
  - `observe_subscription` (3800 line 972);
  - `resolve_subscription_change` (3700 line 422);
  - `try_accept_plan_change`, via `observe_subscription`;
  - every other writer of `plan_change_requests`, through `app.plan_change_lock`, which takes `lock_balance` first (3800 lines 337–346).

  So proposal and approval serialise with them.
- **Idempotency:** the OD-2b mechanisms — the proposer's key; one live restoration per payment; the `restore:<id>:<k>` ledger key; `duplicate` on repeated approval; E9-F.

**Races (all handled by serialisation and re-validation):**

| Pair | Outcome |
|---|---|
| Approval vs redelivery of the invoice (no C-a) | Redelivery first: `upsert_payment` returns the existing row unchanged, so the hashed evidence is unchanged; but the redelivery extends `paid_through` and may create the window allowance, so E12 or E11-F refuses the approval (`ENTITLEMENT_OVERLAP`); the row becomes H2. Approval first: the redelivery finds `paid_through >= window_end` and the window allowance existing, so nothing more |
| Approval vs a new 7.4a change | E6 refuses |
| Approval vs refund or dispute | OD-2b §10.3: E3 refuses (`REFUND_OR_DISPUTE`; refund and dispute fields are not hashed), or §9.1 applies after approval |
| Approval vs an asynchronous schedule release of the TK-2 request | Serialised (`app.plan_change_lock`). The release changes only lifecycle columns that are not hashed (§4.3), so the approval is unaffected |
| Two approvals, or approval vs reject or cancel | Restoration row lock; first wins |
| Approval vs a later renewal being paid | Serialised. If the renewal commits first, the approval re-runs E11-F on the new `paid_through`; under (b) it can still pass. The hashed evidence is unaffected (§4.3) |

### 8.4 RLS, grants and audit

- RLS and grants as OD-2b §5.3, made explicit for the new objects in §8.1 ("Permissions and access controls").
- Audits as OD-2b §12, with `basis`, `trigger_kind`, `trigger_change_ids` and both hashes added to the payload.
- New audit `billing.allowance_restoration_expired`, written by `propose_allowance_restoration` in the transaction that cancels an expired `f14` proposal (§6). There is no sweep.

### 8.5 Migration and rollback

- **Placement [X-D8].**
  - Recommended: fold these deltas into migration 3900 itself when R-D4b is given, so that there is one restoration schema.
  - Alternative: a follow-up migration after 3900.
  - 3900 stays reserved and unauthorised; no file is created.
- **Pre- and postconditions:** OD-2b §15 pattern. 3800 and 3860 applied. Switches off. md5 baselines of `record_invoice_paid`, `allocate_current_allowance`, `ensure_allowance_locked` and the refund and dispute functions. A postcondition asserts that each is unchanged except the OD-2b-marked blocks (S-R1 to S-R3).
- **Rollback:** OD-2b rule — refused once any `allowance_restorations` row exists (of either basis). It drops the new columns and functions with the OD-2b objects. Prerequisites:
  - no restoration row;
  - no item row;
  - no `restore:` ledger key.
- **Rollback order (review V-09):**
  - The F14-Q2 (C-a) migration, if any, is independent of this extension.
  - **Where OD-2b's blocks live (review W-15).** OD-2b's §9.1/§9.2 blocks are in the 7.4a functions `void_allowance_for_refund`, `app.dispute_hold` and `app.dispute_release` (3700), not in `record_charge_refund` or `record_dispute`, which call them.
  - **Existing rollbacks do not protect 3900 explicitly.** The 3800 rollback recreates `record_charge_refund` and `record_dispute` without checking their current bodies (`supabase/rollback/20261217003800_plan_changes.down.sql` lines 332, 382). Its guard (lines 31–36) looks only at plan-change requests and plan-change terms, which a database with only TK-1 restorations does not have.
  - The 3860 → 3850 → 3800 chain contains no 3900 check (3860 down lines 14–47). The only protection today is incidental: dropping `subscription_terms` fails on OD-2b's foreign keys.
  - The 3700 rollback recreates `void_allowance_for_refund`, `dispute_hold` and `dispute_release` (3700 down lines 62, 105, 157), which would remove OD-2b's blocks. Its "non-standard payments exist" data guard (line 25) refuses it whenever any restoration exists, because every restoration references a non-standard payment; that protection is incidental, not explicit.
  - **Required:** an explicit "refuse while any 3900 object exists" guard on the 3800 rollback, and preferably at the head of the chain (3860) and on the 3700 rollback. Adding them changes existing rollback files and needs its own authorisation.

---

## 9. Accounting and legal dependencies [EXT]

None of these is answered here. **Production use is blocked** until the accountant's answers are documented and the owner has approved any resulting policy.

| # | Question for the accountant | Relation |
|---|---|---|
| AX-1 | Attribution and recognition of restored allowance credits: to the original non-standard payment and its periods, or to the restoration date? | A1, T10 |
| AX-1b | Voucher status and VAT timing of restored allowance credits (as for normal allowance credits) | A2, T2 |
| AX-2 | Ended periods restored with extended expiry under R-D1 (ii): treatment, including breakage at the extended expiry. Under E11-F (b) every restored monthly period has ended, so the extended expiry becomes the **dominant** path, not the exception | A7 (R-D1 condition) |
| AX-3 | Legacy annual: up to 12 monthly allowances restored or later allocated from one held £18 payment; monthly recognition and the period between payment and restoration | A3 |
| AX-4 | Refund or lost dispute of a restored payment: voiding of linked months, and the O-2 effect (truncation can end a later regular payment's entitlement, §10.3) | A3, D6, D8 |
| AX-5 | The interval in which a paid period had no allowance (hold to restoration): any liability or disclosure | A1 |
| AX-6 | Evidence and audit records sufficient as accounting support (the two hashes, trigger rows, approvals), and their retention | Retention policy |
| AX-7 | Already-funded F-14 allowances (H2) and E-2 rows whose payment was refunded: treatment, as context for X-D6 | F14-Q1/Q2 |

**Legal:** the customer label and explanation (R-D3) stay subject to D30. No customer e-mail before D78.

---

## 10. Refund and dispute safety

### 10.1 What is preserved (OD-2b, unchanged)

| Property | How |
|---|---|
| Terminal state | `terminal_state` set once, by `app.set_restoration_terminal` only (H1–H8), in the refund or lost-dispute transaction |
| Full refund requirement | H4: `charge_refund` needs `amount_refunded_minor >= amount_total_minor` |
| Lost-dispute evidence | H4: `dispute_status = 'lost'` with the matching `stripe_dispute_id` |
| First terminal commit wins | P3, balance-lock serialisation; P4 within one transaction |
| No allowance after a terminal event | T-G skips any insert in the window, independently of `paid_through` |
| No double restoration | One live restoration per payment; E12; E13; ledger key; E9-F |
| No reclassification | The payment row is never written (OD-2a); `payments_non_standard_grants_nothing` still holds |

### 10.2 What the extension adds

- **E-2 excluded** (E3). A refund or dispute **before approval**, full or partial, fails E3 (`REFUND_OR_DISPUTE`) at approval. E3 runs before the status check E1b, so a full refund also receives this code (§5.1). Refund and dispute fields are mutable state and are **not** in the evidence hash (§4.3); they are revalidated under the approval locks. Approval is refused.
- **After approval,** F-14 restorations are ordinary OD-2b restorations for refund and dispute purposes. The basis does not change any refund or dispute path.

### 10.3 Consequence of E11-F, recorded and not decided

Under E11-F (b), a restored monthly payment `P1` precedes a later regular payment `P2` whose period has started. A full refund or lost dispute of `P1` then runs the regular truncation `paid_through := least(paid_through, greatest(app.now(), P1.period_start))` (OD-2b §9.1) [SRC 3700 lines 543–544].

**Account consequences (review W-05):**
- **Entitlement end.** `paid_through` becomes `app.now()`, which is inside `P2`'s paid period.
- **`P2`'s credits stay usable.** `P2`'s current allowance is **not** voided, because it is not linked to `P1`. Its credits can still be consumed until that allowance's normal expiry. Ledger, lots and allowance stay consistent (`reconcile_balances` and `reconcile_lots` unaffected).
- **No further allocation** follows until another payment extends `paid_through`. If `P2` were an annual payment, its later months would not be allocated; under R-D2 this combination cannot arise from (b) (§5.3), but it can arise for OD-2b cases if X-D1 extends E11-F.
- **Customer-visible status.** `app.entitled_subscription` returns nothing for the rest of `P2`'s period (0600 lines 85–93), so the credits summary shows the organisation as **not subscribed** (3300 line 813), although `P2` is paid and its credits remain.
- **Recovery.** The next regular renewal extends `paid_through` again, and allocation resumes.
- **Concurrency.** A refund or dispute and an approval are serialised by the balance lock; E3 and E11-F are re-run (§8.3).

**Not decided here.** Whether a paid later period should keep its entitlement status, whether customers should be told, and the accounting treatment are **open**: owner decision **X-D9** (with O-2) and accountant question AX-4. This is the existing **O-2** behaviour (OD-2b §9.3), reached through refund and dispute parity, and now reachable in a common restoration case. It is **not** changed by this design. X-D9 is listed as a **pre-production** decision (§15.2), not only an accountant question.

---

## 11. Relationship to C-a (F14-Q2, open) and the invoice path

- The extension **does not depend on C-a** and changes nothing in the invoice path.
- **Without C-a,** a redelivery before approval turns an R row into H2. Approval fails closed (§8.3). A redelivery after approval is harmless.
- **With C-a,** R rows stay R until restored. C-a and this extension are complementary: C-a stops unlinked funding; the extension provides the linked, controlled remedy.
- **Recommendation (engineering):** decide F14-Q2 before production use of this extension, so that its candidate set is stable.

---

## 12. Performance

- **Invoice path:** no change. No PostgREST request is added to regular `invoice.paid` (8, O1-D11) or `invoice.payment_failed` (7). C-1 and C-2 are unchanged.
- **Allocation, refund and dispute paths:**
  - the extension adds **no** trigger or predicate beyond OD-2b's T-R, T-G and §9.1/§9.2 blocks;
  - those are already subject to OD-2b P-1 (D-R3-4, both limits);
  - the new columns are read only by staff functions.
- **Staff functions:** proposal and approval are rare, under the balance lock. Their extra reads (trigger rows, snapshot) are indexed by subscription. They are not on any D-R3-4 measured path.
- **Required after a separately authorised implementation:**
  - OD-2b P-1, i.e. D-R3-4 on the allocation, refund and dispute paths with T-R and T-G present, under a protocol frozen and approved by the owner (FR-Q2 rule; thresholds and methodology unchanged);
  - a request-count check that the invoice path is unchanged.

  V-DR34-2 and step 9 are not reopened. If C-a is implemented too, F14-Q7 governs its separate verification.

---

## 13. Safeguard mapping (F14-Q3)

| # | Safeguard | Where |
|---|---|---|
| 1 | Payment evidence and eligibility verified | §4, §5; Stripe evidence (OD-2b §6.2) plus DB evidence (§4.3), both re-hashed at approval. **Coverage limit:** anchor-drift cases (class AD) are not restorable here (X-D10) |
| 2 | Proposal and separate approval by two authorised people | §6 steps 3–4; §8.2. **Proposed, not implemented.** The proposed database check compares two **administrator user ids supplied by the caller**. It does not show two different **authenticated identities** (the database cannot see which session called it) or two different **natural persons**, so it is **not** an enforced two-person mechanism (§4.5, D-1). The proposed service-layer check binds each request to one authenticated `aal2` session, but cannot tell whether two accounts belong to one person. A genuinely enforced two-person approval needs N10 (identity derived from the database session) and the distinct-person requirement of §4.5. Until then it is a procedural control, in development and test only. N10 is mandatory before production (§8.2) |
| 3 | Idempotent and concurrency-safe | §8.3; OD-2b §10.3. Integrity of the trusted inputs: §4.5 (X-D13) |
| 4 | No silent rewriting of payments | §10.1; OD-2a; the payment row is never written |
| 5 | No automatic restoration | Staff-initiated only; no job proposes or approves; the monitoring is read-only |
| 6 | Expiry, consumption, refund, dispute, ledger and audit controls effective | §10; D59/D60 unchanged; OD-2b T-G/T-R/§9; E15 (no stale expiry). The controls are unchanged, but the O-2 consequence is more reachable (§10.3, X-D9) |
| 7 | Restored allowance linked to payment and period | `payment_id` and window on the restoration; item rows per allowance (T-R) |
| 8 | Not eligible merely because `non_standard` | §3.3; deterministic basis (§5.0: every `change_pending` and `price_not_stored_product` case is evaluated under the F-14 rules, with no proposer choice; X-D11); E2-F with the trigger check matching the reason (TK-1 or TK-2) and §4.4 provenance; TK-1g; E5-F; E5-C (classification of the stored evidence lines, hashed by the database); E10–E12 |
| 9 | Accountant confirmation before production | §9 |
| 10 | Customer language under legal review | §6 step 7; R-D3/D30 |

---

## 14. Future test matrix (to be written only under R-D4b; none created or run here)

| # | Test | Expected |
|---|---|---|
| X-1 | Eligible monthly TK-1 (`stripe_reverted`), proposed before the next renewal | Restored; one linked allowance; `paid_through = window_end`; payment row unchanged |
| X-2 | Same, proposed after the next renewal was paid (E11-F (b)) | Restored; `paid_through` unchanged; ended period under R-D1 (ii) extended expiry; P2 allowance untouched |
| X-3 | Eligible legacy annual TK-1; approval in month 3; clock advanced to months 4–12 | 3 started months restored (ended ones extended); months 4–12 allocated and linked `allocated`; 12 allowances total, no duplicate; nothing after `window_end` |
| X-4 | Pure 7.4a `change_pending` with no plan-change request | Eligible via TK-1 (the case OD-2 §9.5 rejects) |
| X-5 | `stored_terms_kept` anchor resolution, line period on stored boundaries | Eligible |
| X-5b | `stored_terms_kept` where the line period is off the stored boundaries | `TERMS_MISMATCH` |
| X-6 | R-12 race: resolution committed between observation and write (`resolved_at` after `L − δ_C`) | Eligible |
| X-6b | Only changes resolved at or before `L − δ_C` (`C` empty) | `TRIGGER_NOT_VERIFIED` |
| X-7 | `subscription_ended` in the trigger set; and a `subscription_ended` resolution of another change of the subscription, outside `C`, before and after the window | `TRIGGER_EXCLUDED` in every case (TK-1g) |
| X-8 | TK-2: request `applied` after the hold (terms row `created_at > H`), terms row matches | Eligible; `plan_change_request_id` set |
| X-8b | TK-2 with a `stalled`, `withdrawn`, `failed` or `closed` request | `TRIGGER_NOT_VERIFIED` (TK-2b runs before TK-2c) |
| X-8c | TK-2 where the acceptance transaction started at or before `H` (terms row `created_at <= H`); and where `applied_source` is null | `TRIGGER_NOT_VERIFIED` |
| X-9 | Ineligible non-standard reasons (`proration`, `multiple_or_missing_lines`; `amount_mismatch` and `currency_mismatch` without the OD-2 criterion; foreign price) | `NOT_ELIGIBLE` |
| X-10 | Insufficient evidence: Stripe invoice differs, missing trigger rows, terms gap | Refused; nothing written |
| X-11 | Full refund before proposal; partial refund; dispute open, won, lost before proposal (E-2) | `REFUND_OR_DISPUTE` in every case (E3 before E1b) |
| X-12 | Refund (full, partial) or dispute (open, lost) committing between proposal and approval; and racing approval (both commit orders) | Refund or dispute first: `REFUND_OR_DISPUTE` (E3, which runs before E1b, including for a full refund); the evidence hash is unchanged. Approval first: post-approval §9.1 with `terminal_state` |
| X-13 | Duplicate proposal (same key; different key) | Same row / `ALREADY_PROPOSED` |
| X-14 | Duplicate approval; concurrent approvals | One grant; `duplicate` |
| X-15 | (a) A live restoration already exists for the same payment; (b) another restoration of the subscription has an overlapping window; (c) H2 (allowance already in window) | (a) `ALREADY_PROPOSED`. (b), (c) `ENTITLEMENT_OVERLAP` |
| X-16 | Redelivery of the invoice before and after approval (without C-a) | Before: approval refused, row H2. After: no change |
| X-17 | Cross-organisation payment or subscription | `FORBIDDEN` |
| X-18 | Caller not a platform admin; wrong role | `FORBIDDEN` |
| X-19 | Missing MFA (`aal1`) in the service layer; and, after N10, in the DB function | Refused at both layers |
| X-20 | Approver = proposer; approver = resolver of a trigger change (X-D5) | `FORBIDDEN` |
| X-21 | Approval after `expires_at`; after R-D2 120 days | `PROPOSAL_EXPIRED` / `TOO_LATE` |
| X-22 | Rejected or cancelled proposal approved | Refused |
| X-23 | OD-2b terminal interaction on an F-14 restoration: I-15, I-16, I-23 to I-28 equivalents, annual and monthly | As OD-2b |
| X-24 | Option-A adjustment present (`od2:` key, or another key naming the payment or invoice) | `ALREADY_REMEDIED` |
| X-25 | No payment reclassification: the payment row is byte-identical before and after every case | Unchanged |
| X-26 | Ledger and allowance invariants after every case: `reconcile_balances`, `reconcile_lots` empty; INV-R; LOT_DRIFT clean; no unlinked allowance in any approved window | Hold |
| X-27 | Mutable state changed between proposal and approval, hash unchanged in every sub-case: (a) a new 7.4a change detected; (b) a later regular renewal paid; (c) a redelivery of the held invoice that extended `paid_through` (and created the window allowance if the window was current) | (a) `CHANGE_PENDING` (E6). (b) Evaluated through E11-F: passes under (b) if the chain explains the new `paid_through`, otherwise `ENTITLEMENT_OVERLAP`; never `EVIDENCE_CHANGED`. (c) `ENTITLEMENT_OVERLAP` (E12 if the allowance exists, otherwise E11-F); the row becomes H2 |
| X-27b | Hashed evidence altered between proposal and approval (for example, a test that changes an immutable evidence row with triggers disabled, or a second `billing.non_standard_invoice` audit row inserted) | `EVIDENCE_CHANGED`, or `TRIGGER_NOT_VERIFIED` (P-1) |
| X-28 | Migration pre/postconditions; rollback refused with any restoration row (either basis); allowed before first use | As stated |
| X-29 | Invoice path unchanged: request counts 8 and 7; O-T6 differential zero differences | Unchanged |
| X-30 | E11-F (b) negative cases: later renewal refunded; `paid_through` explained by no payment; a gap between the window and the next explaining period; a later held renewal not yet restored | `ENTITLEMENT_OVERLAP` |
| X-31 | O-2 consequence (§10.3): refund of a restored P1 after P2 started | Documents the behaviour under X-D9, including `subscribed = false` in the credits summary |
| X-32 | Annual held invoice whose line does not span 12 periods | `TERMS_MISMATCH` |
| X-33 | Dunning: `invoice.payment_failed` recorded first, the change detected later, then paid non-standard (`change_pending`) | `H` from the audit row; eligible (review V-01) |
| X-33b | Dunning with an earlier change X (`stripe_reverted`) and the causing change Y (`subscription_ended`) | `TRIGGER_EXCLUDED` (TK-1g) |
| X-34 | Two consecutive held monthly renewals P1, P2: restore P1 then P2; and P2 then P1 | Both orders succeed; no gap or duplicate (review V-04) |
| X-35 | Anchor drift after `stored_terms_kept`: off-boundary line; and an allowance created in the window after the drift | `TERMS_MISMATCH` / `ENTITLEMENT_OVERLAP` (class AD) |
| X-36 | Test clock override active: the TK comparisons use only `now()`-based columns | Same result with and without the override (review V-02) |
| X-37 | Expired `f14` proposal, then a new proposal for the same payment | Old row `cancelled` by `system` in the same transaction; new row live; `od2b` rows never expire |
| X-38 | **Basis bypass impossible (W-01).** (a) The propose and approve functions have no basis parameter (catalogue check of their signatures). (b) A `change_pending` row whose TK-1 fails (no `C`, `subscription_ended`, terms change inside the window, off-boundary line, option-A adjustment present, proposal expired): refused with the F-14 code, and no `od2b` row is created by any call. (c) The same for `price_not_stored_product` with TK-2 failing. (d) Direct writes: an insert or update by `service_role` (refused by privilege); and, as the owner role, rows violating each table constraint of §8.1 (`basis = 'od2b'` with `change_pending`; `f14` with `amount_mismatch`; `payment_reason = 'proration'`; `trigger_kind` inconsistent with the reason; `od2b` or TK-2 without `plan_change_request_id`; TK-1 without trigger ids or margin; `planned_expiry_rules` of the wrong length) | (a) No such parameter. (b), (c) F-14 codes; no restoration row. (d) Refused in every case |
| X-39 | `amount_mismatch` / `currency_mismatch` with and without the OD-2 plan-change criterion | With: basis `od2b`, OD-2b rules. Without: `NOT_ELIGIBLE` |
| X-40 | Stored basis or `payment_reason` differs from the re-derived one at approval (constructed with triggers disabled) | `NOT_ELIGIBLE` |
| X-41 | **Stale expiry (W-04).** Monthly case proposed under E11-F (a) while its period is current; clock moved past `window_end`; approval. Then cancel and re-propose. Also an annual window where one planned month ends between proposal and approval | Approval `EXPIRY_CHANGED`, nothing written. Re-proposal records `extended`; its approval restores with `expires_at = now() + one allowance period` |
| X-42 | **Trigger set and delivery (W-06, H-1, M-1, M-2).** (a) Row written after the 24-hour plan-change deferral, `H − L` about 24 hours. (b) Row written by the reconciliation batch: with an event row of an earlier failed delivery, and with no event row. (c) A change whose detection transaction started after the write transaction and committed before step 5 took the lock, within δ_C. (d) The same beyond δ_C, resolved `stripe_reverted`, and resolved `subscription_ended`. (e) A resolution whose transaction started before `L − δ_C` and committed after the observation (lock-wait construction) | (a) Eligible if every other check passes (no processing-interval bound). (b) With the event row: P-5 passes and `C` is computed from `L`; the result follows TK-1b to TK-1g, and the recorded gap (§4.1) is documented. Without: `TRIGGER_NOT_VERIFIED`. (c) The change is in `C`. (d) `stripe_reverted`: outside `C` (refused if `C` is then empty); `subscription_ended`: `TRIGGER_EXCLUDED` (TK-1g). (e) Documents the residual: the change is outside `C`, with no eligibility effect other than an empty `C` |
| X-43 | **Classification from evidence lines (W-07, L-1).** `change_pending` row: (a) payment amount or currency different from the terms; (b) evidence with two lines; lines incomplete; a foreign line price while the payment row matches the terms; `payments.tax_mode` not `off` | (a) `TERMS_MISMATCH` (E5 runs before E5-C). (b) `NOT_ELIGIBLE` (E5-C) |
| X-44 | **Provenance (W-08).** Audit row: missing; two rows; wrong `actor_type`, organisation, target table or id; metadata invoice, reason or amount different; `payments.created_at > H`; `created_at < H` without a failed-payment event; no paid event; paid event `livemode = true`; paid event received after `H` | `TRIGGER_NOT_VERIFIED` in every case |
| X-45 | **Chain precision (W-09).** Empty chain (`paid_through = window_end`); a lost-dispute later renewal in the chain; a partially refunded and an open-dispute renewal in the chain; two explaining periods starting at the same time; a period overshooting `paid_through`; a boundary differing by one microsecond; a terminal restoration window in the chain | Empty, lost, duplicate, overshoot, one-microsecond and terminal cases: `ENTITLEMENT_OVERLAP`. Partially refunded and open-dispute: pass. Also (L-2): a later renewal fully refunded while its dispute was open (status `disputed`), and the same after the dispute was won (status `paid`): `ENTITLEMENT_OVERLAP` |
| X-46 | **Lifecycle and applied columns (W-10, L-7).** TK-2 case; between proposal and approval (a) the asynchronous schedule release sets `stripe_released_at` and `schedule_owned_until`; (b) a null `applied_stripe_event_id` is set | (a) Approval passes; hash unchanged. (b) `EVIDENCE_CHANGED` |
| X-47 | **Canonical hashes (M-3).** The same evidence under different session `TimeZone` and `DateStyle` settings; an application-supplied hash that differs from the database's; evidence with an unknown key, a missing key or a non-integer amount; re-collected evidence at approval that differs; E5-C with evidence claiming a tax mode different from `payments.tax_mode`. **Extended in Rev. 6 (D-7):** the same evidence submitted at proposal and at approval with integer values written as `100`, `100.0`, `1e2` and `1.00e2`; the same with a nullable key given as JSON `null`, and with that key absent; the stored `stripe_evidence` and `db_evidence` text checked for fraction, exponent or `-0` forms | Same hash in every setting; refused (`NOT_ELIGIBLE`) for a differing supplied hash and a malformed shape; `EVIDENCE_CHANGED` at approval; E5-C uses `payments.tax_mode`. **Rev. 6:** the number variants give the same stored text and the same hash, so no `EVIDENCE_CHANGED`; a non-integral value (for example `100.5`) is refused by V; an absent nullable key is refused by V, a JSON `null` is accepted; no stored number has a fraction or exponent |
| X-48 | **Period arithmetic (L-6; acceptance test before production).** The cases of §5.4: anchors on the 28th to 31st, month ends, leap and non-leap February, daylight-saving dates with different session time zones, exact boundary equality, one-microsecond differences, and comparison with Stripe test-clock invoices (separate Stripe authorisation) | Boundaries equal exactly where expected; any difference refused |
| X-49 | **OD-2 criterion (L-4).** `amount_mismatch` row where the latest request at the period start is `applied`; is `stalled`; is `withdrawn` while an older one is `applied` | Basis `od2b`, OD-2b rules; `od2b` then `TERMS_MISMATCH` (E5); `NOT_ELIGIBLE` |
| X-50 | **Clock (L-5).** Test clock override moved: E8, E14, E15 and the R-D1 `expires_at` follow `app.now()`; the TK comparisons do not change (X-36) | As stated |
| X-51 | **Permissions and controls (L-3, M-4).** `service_role` and `authenticated` cannot insert, update, delete or truncate the restoration tables; the new functions are executable by `service_role` only. If X-D13 adopts C-1 to C-4: `service_role` updates of guarded `stripe_events` and `payments` columns and direct inserts into `audit_logs` are refused | As stated |
| X-52 | **Mapping M and null fall-through (RF-03).** (a) For a set of Stripe invoice fixtures (one regular line; two lines; a proration; a foreign price; a null price; a currency and an amount mismatch), the classifier result for `mapping M(canonical evidence)` equals its result for `extractInvoiceInput` output (`regular`, `reason`, period instants). (b) One line with `lines_complete` missing, JSON null, or `false`. (c) Evidence where a line's `proration` is missing or JSON null; `amount_total` null; a time or amount that is a non-integral number; a lower-case currency. (d) Mapped input that the invoice path's S3–S7 checks refuse. (e) Terms with a null `stripe_price_id`, `currency` or `amount_minor`. (f) `payments.tax_mode = 'stripe_tax'` | (a) Identical results. (b) to (d) `NOT_ELIGIBLE`, with the classifier never called for (b) and (c). (e) `TERMS_MISMATCH`. (f) `NOT_ELIGIBLE` |
| X-53 | **Evidence bound to the payment (N-01) and `od2b` evidence scope (N-09); Rev. 5.** For an `f14` and an `od2b` row, at proposal and at approval:<br>(a) evidence of **another** invoice of the same subscription and period, with the same line period, price and amount, and only the `invoice.id` different;<br>(b) in turn a different `subscription`, `customer`, `status` (`open`), `livemode` (`true`), `amount_total`, `amount_subtotal`, `amount_tax` or `currency`;<br>(c) a payment whose `subscription_id` is null, or whose organisation has a null `stripe_customer_id`;<br>(d) an `f14` row whose evidence `livemode` differs from that of one P-5 event row;<br>(e) the stored customer id changed between proposal and approval (constructed);<br>(f) for an `od2b` row, evidence with a null `amount_subtotal`, line `amount` or invoice `period_start`, a null line `proration`, a null `amount_total`, or `lines_complete` false or null;<br>(g) evidence with a null line `price` and with a null `quantity`;<br>(h) [Rev. 6, G-03] a `total_taxes` array that is null or has a null amount, through the proposed helper; and, separately, constructed content with `amount_tax` null or absent;<br>(i) [Rev. 6, G-02] a line object with an extra key `type` | (a) to (c) `EVIDENCE_MISMATCH`, nothing written. (d) `EVIDENCE_MISMATCH`. (e) `EVIDENCE_MISMATCH` or `EVIDENCE_CHANGED`, whichever check runs first; never approved. (f) `NOT_ELIGIBLE` (validation V or `lines_complete`). (g) V accepts both: the null price is refused by E5-C (`f14`) or by OD-2b's price rule (`od2b`); the null quantity has no effect. (h) The helper gives `amount_tax = 0`, never null; the constructed null or absent key is refused by V (`NOT_ELIGIBLE`). (i) Refused by V (unknown key) |

---

## 15. Owner decisions arising (none is decided here)

| ID | Decision | Recommendation |
|---|---|---|
| **X-D0** | Approve this extension specification as a design only (as R-D4a was for OD-2b). It authorises no implementation. **Linked with X-D11** (below): the two are decided together. It should be taken with the customer-remedy gap of §15.1, parts A to C, explicitly acknowledged, and with the decision-scope table below (§15, RF-01) | After the owner has seen §15.1, §15.2 and the decision-scope table, and any further independent review the owner requires. Rev. 5 was reviewed by the sixth review (§22); Rev. 6 was reviewed, uncommitted, by the seventh review (§23); its corrections for G-01 to G-09 were reviewed by the eighth review, and the resulting H2 corrections by the ninth review (§23); the H3-01 and H3-02 corrections and the H4-01 correction were checked by the tenth and eleventh verifications and found resolved (§23); Condition 1 is **not** confirmed complete |
| **X-D1** | E11-F (§5.3) replaces E11 for F-14 cases. Should it also apply to OD-2b's own (`basis = 'od2b'`) cases, which have the same latent limitation? | Yes for both, because the reason is identical; otherwise most monthly OD-2b cases after the next renewal are unrestorable |
| **X-D2** | Changes resolved `subscription_ended` | Exclude every case of a subscription on which **any** change, at any time, was resolved `subscription_ended` (TK-1g; widened in Rev. 3 from the trigger set to the whole subscription, so that no timing residual can bypass it). **Consequence:** no production remedy for such cases (§15.1) |
| **X-D3** | Trigger-set evidence (§4.1, §4.4): (a) no processing-interval bound (Rev. 2's `H − L <= Δ` removed, review H-1), with the corroborating paid event (P-5) and `L` still required; (b) the value of the margin δ_C, fixed in the migration and stored per proposal; (c) the recorded gap that an event row is not tied to the delivery that wrote the payment record, so for reconciliation-written rows `L <= O` is not established (review M-1); (d) the residual incompleteness of `C` beyond δ_C, which with TK-1g affects only the evidence record and the X-D5 segregation check, and the options to reduce it | (a) Yes; part of the X-D11 rule set, so recorded by a joint approval of X-D0 and X-D11 (N-07, decision-scope table below). (b) 5 minutes is a **proposal only**: it should cover the time between a transaction's start and its lock acquisition or commit on these short functions; it is not a processing-time bound. (c), (d) Accept as recorded residuals with no eligibility effect, or require option (i) or (ii) of §4.1 before production |
| **X-D4** | Proposal expiry (`f14` rows only; whether `od2b` rows should expire too). This includes the new system transition `proposed → cancelled` with `decided_by` null, which amends the R-D4a-approved OD-2b §5.2 guard (review W-14) | 14 days, never past the R-D2 limit; `od2b` unchanged unless decided |
| **X-D5** | Segregation: the approver may not be the administrator who resolved a trigger change | Yes (applies to the changes in `C`, see X-D3 (d)). It can be decided as a design rule before N10, but only as a **procedural** control. **N10 is a prerequisite (Rev. 6, D-1, G-08)** for relying on it as an effective control and for production, covering the propose, approve and resolve functions. Until then the check compares caller-supplied ids only and does not establish distinct people (§4.5, §8.2) |
| **X-D6** | H2 rows (already funded by an F-14 redelivery, unlinked from refund and dispute processing) | Separate decision. Not addressed by F14-Q3. The detection probe (F14-Q4) would list them |
| **X-D7** | Historical F-14 cases older than R-D2's 120 days | Keep R-D2 (refused, `TOO_LATE`). **Consequence:** no production remedy (§15.1). Any different limit is a new decision |
| **X-D8** | Migration placement, including the OD-2b deltas this extension makes (the §5.2 guard transition of X-D4, the replacement rule set of X-D11, the approval signature delta of §5.5, and the function changes of §8.1) | Fold into 3900 at R-D4b |
| **X-D9** | O-2 reachability under E11-F (§10.3): a refund of a restored period ends the entitlement status of a paid later period while its credits stay usable | Separate decision with O-2, **before production**; accountant AX-4 |
| **X-D10** | Anchor-drift cases (class AD; `stored_terms_kept`), probably the most common F-14 trigger: no remedy in this mechanism, or a separately specified mapping from Stripe's drifted periods to stored periods | Keep excluded in this design; a mapping only under a new specification. **Consequence until decided:** no production remedy (§15.1) |
| **X-D11** | **Replacement of the OD-2b rule set** for `change_pending` and `price_not_stored_product`, and the OD-2 gate for `amount_mismatch` and `currency_mismatch` (§5.0, review H-2). Wider than R-D4a's rules in E11-F; narrower in trigger, provenance, boundary, terms continuity, `subscription_ended`, classification, evidence binding (E5-B), remedy detection and expiry; procedurally different in check order, clock and evidence hashing. The OD-2 gate and the **procedural deltas apply to `od2b` rows too** (RF-04): the fixed check order (§5.1), `app.now()` for every comparison with the current time (§5.4), evidence hashes computed by the database with approval receiving the re-collected Stripe evidence content (§5.5, an approval signature delta), and the new columns and table constraints, including the required `plan_change_request_id` (§8.1).<br><br>**Evidence checks also apply to `od2b` rows (N-09):** validation V, the `lines_complete = true` check and E5-B (§5.5, "Scope by basis"). Some `od2b` cases with missing or inconsistent evidence are therefore refused (§15.1 A22, A23).<br><br>**What does not apply to `od2b` rows (N-07):**<br>• E11-F, only if X-D1 extends it;<br>• E14, only if X-D4 extends it;<br>• E15 never; no decision here proposes extending it;<br>• mapping M, S3–S7 and E5-C.<br><br>**Some cases admissible under R-D4a's rules are refused** (§15.1 part B) | Approve **together with** X-D0, with §15.1 part B acknowledged. It closes the basis bypass (W-01) |
| **X-D12** | Empty E11-F chain (`paid_through = window_end`, §5.3) | Keep refused unless a specific evidence rule is specified and approved. **Consequence:** no production remedy for such cases (§15.1) |
| **X-D13** [NEW] | Integrity controls C-1 to C-7 (§4.5, review M-4): which are required before implementation and before production, and in which migration. C-1 to C-5 change tables, grants or guards of earlier stages | Specify C-1 to C-5 in the R-D4b implementation plan; C-1 to C-4 implemented and tested, and C-6 closed, before production |

**What a joint approval of X-D0 and X-D11 would and would not decide (RF-01).** **None of X-D1 to X-D13 is decided now.** The table states what the owner's approval of X-D0 together with X-D11 would record for each, if the owner approves without saying otherwise:
- **"Adopted with X-D0 + X-D11"**: the recommendation is part of the rule set that X-D11 describes (§5.0, §5.1), so the design cannot be approved without it. Approval would record it as decided with the recommendation shown. An owner who wants a different answer must say so in the same decision; the specification is then revised first, as for X-D11.
- **"Remains open"**: approval would **not** decide it. The design works with the default stated, and the decision stays open in the register until the owner takes it, at the point shown.

| ID | Effect of approving X-D0 together with X-D11 | Design default, or recommendation adopted | Decide before |
|---|---|---|---|
| X-D1 | **Remains open** | E11-F applies to `f14` rows only; `od2b` rows keep OD-2b E11 | R-D4b |
| X-D2 | **Adopted with X-D0 + X-D11** | TK-1g: every case of a subscription with any `subscription_ended` resolution is refused (listed in X-D11's narrowings) | — |
| X-D3 (a) | **Adopted with X-D0 + X-D11** (Rev. 5, N-07) | No processing-interval bound, with P-5 and `L` still required. TK-1 and TK-2 are written without such a bound (§4.1, §4.2), so the design cannot be approved without (a) | — |
| X-D3 (b) to (d) | **Remain open** | (b) δ_C = 5 minutes, as a proposal only; (c) and (d) recorded as residuals, **not** accepted | (b) R-D4b; (c), (d) production |
| X-D4 | **Adopted with X-D0 + X-D11** | `f14` proposals expire after 14 days, never past the R-D2 limit, with the system transition `proposed → cancelled` (an OD-2b §5.2 guard delta); `od2b` rows do not expire (E14 is listed in X-D11's narrowings) | — |
| X-D5 | **Remains open** | The resolver segregation check is applied (§6 step 4); it is meaningful only once N10 covers the resolve functions | R-D4b, as a design rule; it can be approved before N10 only as a procedural control. **N10 is a prerequisite** for relying on it as an effective control and for production (Rev. 6, §8.2, G-08). Whether N10 must precede R-D4b is an open owner point (§15) |
| X-D6 | **Remains open** | H2 rows are out of scope; nothing is done with them | Separate decision (F14-Q4 probe) |
| X-D7 | **Remains open** | R-D2 (approved) applies: cases older than 120 days are refused (`TOO_LATE`) | Separate decision |
| X-D8 | **Remains open** | Fold the deltas into migration 3900; includes the S3–S7 validation choice of §5.5 | R-D4b |
| X-D9 | **Remains open** | The existing O-2 behaviour, unchanged (§10.3) | Production |
| X-D10 | **Adopted with X-D0 + X-D11** | Anchor-drift cases are excluded in this design (E5-F, listed in X-D11's narrowings); a mapping is possible only under a new specification and decision | — |
| X-D11 | **Adopted with X-D0** (the two are one decision) | §5.0 basis derivation and the replacement rule set | — |
| X-D12 | **Adopted with X-D0 + X-D11** | The empty E11-F chain is refused (part of E11-F as written); an evidence rule is possible only under a new specification and decision | — |
| X-D13 | **Remains open** | No control is implemented. The `payments`, `stripe_events` and `audit_logs` values are treated as trusted inputs (§4.5); forgery by a `service_role` holder is not detected (§4.4, RF-05) | Detail at R-D4b; C-1 to C-4 and C-6 before production |

Approving X-D0 and X-D11 therefore decides X-D2, X-D3 (a), X-D4, X-D10, X-D11 and X-D12 only. It leaves X-D1, X-D3 (b) to (d), X-D5, X-D6, X-D7, X-D8, X-D9 and X-D13 open, and it does not touch R-D4b or any decision outside this list. Rev. 4 listed X-D3 as wholly open although part (a) is in the X-D11 rule set (N-07). Rev. 5 splits it; no decision is taken.

**E14 and E15 are separate (N-07).** E14 (proposal expiry) is covered by X-D4. E15 (stale expiry at approval) is not covered by X-D4. E15 is part of the X-D11 rule set for `f14` rows, listed among its narrowings (§5.0), and does not apply to `od2b` rows. Rev. 4's wording "unless X-D1 or X-D4 extends them" wrongly suggested that X-D4 could extend E15. No decision here proposes that.

**X-D0 and X-D11 are linked (review H-2).** The basis derivation is part of the design that X-D0 would approve; the design contains no other basis rule. The available outcomes are:

| Outcome | Effect |
|---|---|
| Approve X-D0 and X-D11 together | The design is approved as a design only; the replacement of §5.0 is part of it; the exclusions of §15.1 parts A to C are acknowledged; X-D2, X-D3 (a), X-D4, X-D10 and X-D12 are recorded as in the decision-scope table; every other decision stays open |
| Reject both | Nothing in this document is approved. OD-2b Rev. 3.3 stays as approved by R-D4a, with the gaps described in §1 |
| Return for revision | Nothing is approved |
| Approve X-D0 but reject X-D11 | **Not available.** It would leave the basis of `change_pending` and `price_not_stored_product` rows undefined. If the owner wants a different basis rule, the specification must be revised first |

**Still required, unchanged:** R-D4b, N10 (including the resolve functions, §8.2), A1–A8 and AX-1 to AX-7, D30, D78, F14-Q1, Q2 and Q4–Q10.

**Open owner points recorded in Rev. 6, without new decision identifiers.** The Condition 1 brief does not allow new decision identifiers, so these are listed here and in the register. The owner may number them.
- **Manual adjustments after a restoration (D-2, G-10).** Should a later `admin_adjust_credits` call for an organisation and payment already covered by a proposed or approved restoration be **blocked**, or only **flagged** by the daily reconciliation? Design default until decided: flagged only, by the report of §6 step 8. No blocking control exists or is specified. Decide before production. This point is **related to** X-D13 (both concern trust in existing paths), but it is **not part of** X-D13, whose scope stays controls C-1 to C-7 as written; Rev. 6 first said "attached to X-D13", which implied a wider scope (G-10).
- **N10 before R-D4b (G-08).** Whether N10, or the distinct-person mechanism of §4.5, must be in place before R-D4b, or only before production as the existing framework requires (§8.2). Decide before R-D4b.
- **Distinct natural persons (D-1; related to N10 and X-D5, not part of either decision's defined scope).** How the two administrators of a restoration are shown to be different people, and whether changes to `platform_admins` must be audited or otherwise controlled (§4.5). No mechanism is specified. Decide before production.
- **Stalled plan-change rows (D-3, G-01; §15.1 A24).** Whether customers in A24 (renewals billed at a requested plan's price whose request stalled, whether the row was written `change_pending` or `price_not_stored_product`) receive any remedy, and on what basis. No remedy is specified or promised. Decide before production.

### 15.1 Customer-remedy gap (reviews W-03, H-2) — to be acknowledged before X-D0

This design provides **no production restoration mechanism** for the cases below. Each is refused fail-closed; none is restored, compensated or otherwise remedied by this design. A customer who paid can therefore be left **without the expected allowance** until the owner approves a separate remedy or policy.

"Confirmed" means the exclusion follows from the rules as specified, if X-D0 and X-D11 are approved. "Depends on" names the open decision that could change it.

**What "OD-2b would admit" means (RF-02).** The case passes OD-2b Rev. 3.3's database checks E1–E13 and its §6.2 server pre-check, as written and approved by R-D4a. That is a statement about the **rules**, read from their text [TI]. It is **not** a statement that a production remedy existed. Under OD-2b, only option A (`admin_adjust_credits`) is usable, in development and test only, and only for rows that the Stage 7.4b specification §9.5 admits. OD-2b Rev. 3.3 and R-D4a are not amended by this table.

**Part A — every case class this design does not restore (RF-02: retitled; Rev. 3 called it "cases neither rule set restores", which was wrong for several rows).** The F-14 rule set refuses every row (fail closed). The column "OD-2b would admit" shows whether the rules R-D4a approved would have admitted the case. Rows marked **YES** or **partly** are also listed in part B. Where OD-2b would admit a case only under narrow conditions, the column states them (N-08, Rev. 5).

| # | Case | F-14 rules admit | OD-2b would admit | Excluding rule | Status |
|---|---|---|---|---|---|
| A1 | Anchor drift after `stored_terms_kept` (class AD): line period off the stored boundaries, no allowance yet in the window | NO | **YES**, if OD-2b E11 also passes (no later renewal paid): OD-2b E5 checks product, amount and currency only, and §6.2 compares the line start with `payments.period_start`, which the classifier set from that line | E5-F | Depends on X-D10 (part B) |
| A2 | Anchor drift: an allowance created in the window after the drift | NO | NO (OD-2b E12) | E12 | Confirmed; X-D10 |
| A3 | Any change of the subscription resolved `subscription_ended`, at any time (including a later, unrelated one) | NO | **YES**: no OD-2b rule looks at resolutions; E6 looks only at unresolved changes | TK-1g | Depends on X-D2 (part B) |
| A4 | Older than 120 days after payment | NO | NO (OD-2b E8) | E8 (R-D2) | Confirmed (R-D2 approved); X-D7 could change it |
| A5 | Refunded, partly refunded or disputed before approval (E-2), whether or not redelivered | NO | NO (OD-2b E3) | E3 | Confirmed; no decision proposed (AX-7 context) |
| A6 | Broken E11-F chain: a refunded or lost later renewal, a later renewal fully refunded during an open dispute, a gap, an overshoot, an unexplained `paid_through` | NO | NO: OD-2b E11 refuses every `paid_through > window_start` | E11-F | Confirmed; X-D1 (scope only) |
| A7 | H2: window already funded by an F-14 redelivery | NO | NO (OD-2b E12, or E11) | E12, E11-F | Confirmed; X-D6 |
| A8 | Empty E11-F chain (`paid_through = window_end`) | NO | NO: OD-2b E11 (`window_end > window_start`) | E11-F | Depends on X-D12 (both rule sets refuse today) |
| A9 | Hold-time provenance not established: no audit row or more than one; an inconsistent audit row; P-4 linkage fails; **no corroborating paid event at or before `H`** (including a reconciliation-written row for an invoice with no event row) | NO | **YES**: OD-2b has no provenance rule | §4.4 (P-1 to P-5) | Confirmed under X-D11 (part B) |
| A10 | Empty trigger set `C` (no change detected by `H + δ_C` that was unresolved after `L − δ_C`) | NO | **YES**: OD-2b has no trigger rule | TK-1b | Under X-D11; extent depends on X-D3 (δ_C) (part B) |
| A11 | TK-2: the plan-change acceptance whose transaction started at or before `H` (terms row `created_at <= H`) | NO | **YES**: OD-2b E5 uses the terms in force at `payments.period_start`, which are the accepted plan's | TK-2b | Confirmed (start-time effect, §4.2) (part B) |
| A12 | Terms change inside the window | NO | **YES, only narrowly** (N-08). OD-2b E5 checks only the terms in force at `payments.period_start`, so it does not refuse on this ground. OD-2b E10 to E12 must still pass. A terms row effective inside the window normally comes with a regular renewal for the new terms; once that renewal is paid, E10 (overlap) or E11 (`paid_through > window_start`) refuses the case [TI]. OD-2b admits it only where no paid regular payment overlaps the window and `paid_through` has not passed `window_start` | TK-1e | Confirmed; no decision proposed (part B) |
| A13 | **[UA] period arithmetic:** Stripe's line period differs from `app.period_bounds` by any amount (§5.4) | NO | **YES** where only E5-F refuses: OD-2b compares the line start with `payments.period_start`, never with a stored boundary. NO where the case also needs the E11-F chain (OD-2b E11 refuses it) | E5-F, E11-F | Confirmed fail-closed; scope known only after X-48 (part B) |
| A14 | Legacy annual invoice whose line does not span exactly 12 stored periods | NO | **YES**: OD-2b checks neither the line end nor its length | E5-F | Confirmed (part B) |
| A15 | An `admin_adjustment` names the payment or invoice in its key or reason, without the `od2:` key | NO | **YES**: OD-2b E9 checks only the `od2:` key | E9-F | Confirmed under X-D11, best effort (part B) |
| A16 | `amount_mismatch` or `currency_mismatch` row whose latest plan-change request at the period start is not `applied` or `stalled` | NO | **YES, only narrowly** (N-08). OD-2b E2 admits these reasons with no gate, but OD-2b E5 must also pass: the terms that `app.subscription_terms_at` now returns for `payments.period_start` must match the payment's product, amount and currency. The row was classified a mismatch against the terms then in force for that period, so E5 can pass only if those terms changed after the payment was written (for example, a terms row recorded later with an earlier `effective_from`) [TI]. Otherwise OD-2b E5 refuses it too | OD-2 gate (§5.0) | Confirmed under X-D11 (part B) |
| A17 | `change_pending` or `price_not_stored_product` row (`f14`): stored evidence fails validation V, `lines_complete` is not true, the mapped input fails S3–S7, or E5-C refuses, although the §6.2 server pre-check passed. (For `od2b` rows, see A22) | NO | **YES**: OD-2b has only the §6.2 pre-check | §5.5, E5-C | Confirmed under X-D11; expected to be none for a genuine, complete one-line invoice [TI] (part B) |
| A18 | Proposal expired (E14) or expiry classification changed (E15) | NO for that proposal; a new proposal is possible within R-D2 | **YES**: OD-2b has neither check | E14, E15 | **Not permanent.** E14 is decided by X-D4; E15 is part of the X-D11 rule set, not of X-D4 (N-07) (part B) |
| A19 | Genuinely non-standard: proration, several or missing lines, a foreign price, amount or currency not matching the period's terms | NO | NO (OD-2b E2, E5 and the §6.2 pre-check) | E2-F, E5, E5-C | Confirmed: correctly excluded |
| A20 | Any other failed eligibility or evidence check | NO | Depends on the check | The failing check | Confirmed |
| A21 | Every case paid while Stripe Tax is on | NO | Not determinable (part C) | E5-C tax rule (§5.5) | Production blocker; open policy issue (part C) |
| A22 | **[Added in Rev. 5, N-09]** `od2b` row (`amount_mismatch` or `currency_mismatch` that passes the OD-2 gate) whose Stripe evidence fails validation V or the `lines_complete = true` check. Examples:<br>• a null or missing `amount_subtotal`, invoice `period_start` or `period_end`, line `amount` or `period_end`, `customer` or `subscription` (`amount_tax` is not listed: its derivation never produces null, G-03);<br>• a null line `proration`;<br>• a null `amount_total` (stored as 0);<br>• a null currency (stored as `GBP`);<br>• `lines_complete` false, null or missing.<br>The full per-value table is in §5.5 | NO | **YES** where OD-2b's §6.2 pre-check passes: OD-2b's database checks do not read the evidence, and its pre-check does not test these values [TI]. Not for a null line `price` (OD-2b's price rule refuses it) | Validation V; the `lines_complete` check (§5.5) | **Deliberate and fail-closed.** Confirmed under X-D11 (part B). V accepts a null line `price` or `quantity`; these are not refused by V |
| A23 | **[Added in Rev. 5, N-01]** Either basis: the evidence does not match the payment under E5-B. That is, it differs in invoice id, subscription, customer, `livemode`, status, `amount_total`, `amount_subtotal`, `amount_tax` or currency; or the stored subscription or customer is null; or (`f14`) its `livemode` differs from a P-5 event row | NO | **Partly.** OD-2b's §6.2 pre-check (in the application only) refuses a different `livemode`, status, total or currency. It does not compare subscription, customer, subtotal or tax, so a case differing only in those passes OD-2b [TI]. A genuine retrieval by `stripe_invoice_id` should not produce such a difference, except subtotal or tax in the dunning path (§5.5) | E5-B | **Deliberate and fail-closed.** Confirmed under X-D11 (part B) |
| A24 | **[Added in Rev. 6, sixth review D-3; sequence corrected under seventh-review G-01 and eighth-review H2-01]** **Stalled plan change: renewal billed at the requested price.**<br><br>**Situation.** An owner or administrator requested a plan change at renewal. The request was `open`, with `effective_at` at or before the invoice period start. Stripe billed the renewal at a line price that is **not** the price of the stored terms in force for that period; those are still the old plan's terms, because no acceptance inserted a `subscription_terms` row. The acceptance was never recorded, and the sweep later marked the request `stalled` (`status_reason = 'not_applied_by_stripe'`, when `effective_at + 24 h` has passed; 3800 lines 878–889). A `stalled` request can only become `closed` (3800 lines 199–202), never `applied`. (If Stripe billed the old price, the invoice matches the stored terms and is written `regular`; that case is not in this row. A `change_pending` row whose line price equals the stored price is an ordinary TK-1 case, not this row.)<br><br>**How the payment row is written** [SRC for each step; TI for the sequence as a whole]:<br>• **Deferral.** While the request is `open` and `effective_at + 24 h` has not passed, the write raises `PLAN_CHANGE_IN_TRANSITION` and the delivery is retried (3860 lines 236–245). The deferral ends at `effective_at + 24 h` whether or not the hourly sweep has run (3860 line 241; sweep condition 3800 line 881). The row can therefore be written while the request is still `open`, before it is marked `stalled`; the order of the sweep and the write is not fixed.<br>• **Application-level deferral [H2-01].** Separately, when every acceptance check passes but Stripe's `current_period_start` is still before `effective_at`, `app.try_accept_plan_change` returns `in_transition` (3800 lines 781–783) and `observe_subscription` writes nothing (3800 line 1030). The invoice handler then throws `PLAN_CHANGE_IN_TRANSITION` **before** any database write (`webhook.ts` lines 484–490, 748). This deferral has **no time limit**. It ends only when an observation stops returning `in_transition`: for example when Stripe's period advances (acceptance can then succeed, and the case is not A24), or when the request is no longer `open`, for example after the sweep marks it `stalled` (`try_accept_plan_change` then returns `not_applicable`, 3800 lines 759–762). So its end can depend on the sweep. Whether a renewal invoice can reach this path is **not verified** [TI].<br>• **What decides the reason [H2-01].** The classifier receives `p_held` from the observation that **the same delivery** made before the write (`webhook.ts` lines 517–522, 768), not from the state at the time of the write. It evaluates rule 3 (any proration line), then rule 4 (`p_held`), then rule 5 (not exactly one line, or lines incomplete), then rule 6 (line price not the stored terms price) (3860 lines 104–111). Step 5 of the write (3860 lines 298–302) acts **only** on a row the classifier has already returned as `regular`. It never changes a non-standard reason, so it has **no effect on A24 rows**.<br>• **Usual route: reason `change_pending`.** Before the write, the invoice handler observes the subscription (`lib/payments/webhook.ts` line 747). When Stripe reports the new price, `app.try_accept_plan_change` returns `mismatch` (3800 lines 786–790) while the request is `open`, or `not_applicable` once it is no longer `open` (3800 lines 759–762). Either way `observe_subscription` records the difference in `subscription_changes` and returns `held` (3800 lines 1062–1109), and the handler passes `p_held = true`. Rule 4 is evaluated before rule 6, so, unless a proration line triggers rule 3 first, the row is written with reason **`change_pending`**.<br>• **Narrow route: reason `price_not_stored_product` [corrected under H2-01].** Rule 6 is reached when **that delivery's observation returned `synced`** (`p_held = false`), the invoice has exactly one complete line with no proration, and the line price is not the stored terms price. Whether a change is pending at the time of the write does not affect the reason. The source allows at least these sub-cases [TI]:<br>&nbsp;&nbsp;(i) **no difference recorded:** the observation saw the stored price, because Stripe did not yet, or no longer, report the new price on the subscription (for example after a recorded difference was resolved and Stripe reverted, or when the delivery is processed late or through reconciliation), while the invoice line carries the new price;<br>&nbsp;&nbsp;(ii) **a difference appeared after a `synced` observation:** another transaction recorded a difference after this delivery's observation and before its write. The row is still `price_not_stored_product`; step 5 does not act on it.<br>A difference that Stripe still reports after a resolution is recorded again as a new occurrence (3800 lines 1062–1085; only anchor differences resolved `stored_terms_kept` are skipped), which holds the next observation again. `resolve_stalled_plan_change` cannot close the request while a 7.4a change is pending (3800 lines 922–924). This specification does **not** establish which sub-cases occur in practice, or that the list is complete; any other way of reaching rule 6 with a stalled request is covered by the same refusal (TK-2b), because that refusal depends only on the request's status.<br>• **Not A24 [H2-01].** A proration line gives reason `proration` (rule 3), and several, missing or incomplete lines without a hold give `multiple_or_missing_lines` (rule 5). Both are case **A19** (genuinely non-standard), not A24, even when a plan-change request stalled.<br>How often any route or sub-case occurs is **not known** (no production data; condition 2).<br><br>**Evidence available.** The payment row and its `billing.non_standard_invoice` audit row; on the usual route, the `subscription_changes` row and any resolution; the request row (`open`, `stalled` or `closed`, with its immutable tuple including `to_stripe_price_id`); the `billing.plan_change_mismatch`, `billing.plan_change_stalled` and `billing.review_required` audit rows where written; the Stripe invoice (line price and amount). **Missing:** any `subscription_terms` row for the price billed, so there are **no stored terms** saying which credits per period that price entitles the customer to; and no recorded acceptance of the plan change | NO, on both routes. The basis is always `f14` (§5.0).<br>• **`change_pending` route (TK-1).** While the recorded difference is unresolved: TK-1c (`CHANGE_PENDING`), and E6. If it was resolved `subscription_ended`: TK-1g (`TRIGGER_EXCLUDED`). If the trigger set is empty: TK-1b (`TRIGGER_NOT_VERIFIED`). If it was resolved `stripe_reverted` (a price difference cannot be resolved `stored_terms_kept`, 3700 lines 423–426): E5 refuses where the payment's product, the billed plan (3800 lines 1196–1203), differs from the old terms product (`TERMS_MISMATCH`) [TI]; and E5-C refuses in every case, because the evidence line price is not the stored terms price, so the classifier with `p_held = false` returns rule 6 (`NOT_ELIGIBLE`).<br>• **`price_not_stored_product` route (TK-2), every sub-case.** TK-2b requires a request with `status = 'applied'`, so an `open`, `stalled` or `closed` request fails it (`TRIGGER_NOT_VERIFIED`, §4.2), whatever produced the row. The OD-2 gate does not apply; it concerns only `amount_mismatch` and `currency_mismatch` | **NO**, on both routes. OD-2b §6.2 requires the invoice line price to equal the terms product's Stripe price. By the definition of this row it does not, so no proposal can be made. That check runs **in the application only** (§5.5, §8.1). OD-2b's database checks also refuse many of these cases (E6 while a change is pending; E5 where the payment's product is the billed plan [TI]), but the §6.2 refusal does not depend on them. Under Stage 7.4b §9.5, OD-2 option A admits a `stalled` request, but option A is development and test only | `change_pending` route: TK-1c or E6, TK-1g, TK-1b, E5, E5-C. `price_not_stored_product` route: TK-2b | **Excluded** under the proposed design (confirmed for the rules; the sequence that produces each route is TI). **Indeterminate as policy:** which allowance, if any, the customer is owed (old plan, new plan or none) is not established by any stored terms. **Outstanding:** an owner policy decision (listed in §15 as an open owner point, no identifier assigned), and, if a remedy is wanted, a **separate** remedy and specification; this design provides none and promises none. **Not in part B**, because OD-2b's rules (its §6.2 line-price check) refuse it too |

**Part B — OD-2b would admit; the F-14 rule set refuses (the exclusions of the replacement, X-D11).** These are the Part A rows marked YES. They are **excluded only if X-D11 is approved**; until then nothing is approved and OD-2b Rev. 3.3 stands as R-D4a approved it.

| Part A row | Case | Excluding rule | Status |
|---|---|---|---|
| A1 | Anchor drift, off-boundary line, no allowance yet in the window, before any later renewal | E5-F | Under X-D11; depends on X-D10 |
| A3 | Subscription with any `subscription_ended` resolution | TK-1g | Under X-D11; depends on X-D2 |
| A9 | `change_pending` and `price_not_stored_product` rows without §4.4 provenance, including no corroborating paid event at or before `H` | §4.4 | Confirmed under X-D11 |
| A10 | `change_pending` rows with an empty trigger set | TK-1b | Under X-D11; extent depends on X-D3 |
| A11 | **[Added in Rev. 4]** `price_not_stored_product` rows whose plan-change acceptance started at or before `H` | TK-2b | Confirmed under X-D11 |
| A12 | Terms change inside the window, in the narrow case OD-2b E10 to E12 would pass (N-08) | TK-1e | Confirmed under X-D11 |
| A13 | **[Added in Rev. 4]** [UA] period-arithmetic mismatch where only E5-F refuses | E5-F | Confirmed under X-D11; scope known only after X-48 |
| A14 | **[Added in Rev. 4]** Annual invoice whose line does not span exactly 12 stored periods | E5-F | Confirmed under X-D11 |
| A15 | `admin_adjustment` naming the payment or invoice without the `od2:` key | E9-F | Confirmed under X-D11 (best effort) |
| A16 | `amount_mismatch` or `currency_mismatch` without the OD-2 criterion, in the narrow case OD-2b E5 would pass (N-08) | OD-2 gate | Confirmed under X-D11 |
| A17 | `f14` row whose evidence fails V, `lines_complete`, S3–S7 or E5-C although §6.2 passed | §5.5, E5-C | Confirmed under X-D11 |
| A18 | Expired proposal or changed expiry classification | E14, E15 | Not permanent; E14 decided by X-D4; E15 is part of X-D11 (N-07) |
| A22 | **[Added in Rev. 5]** `od2b` row whose evidence fails validation V or `lines_complete` (for example, a null subtotal, line amount, invoice period or `amount_total`; not tax, whose derivation counts a null tax array or amount as 0 and never produces null, G-03, H2-03) | Validation V; `lines_complete` | Deliberate, fail-closed; confirmed under X-D11 |
| A23 | **[Added in Rev. 5]** Either basis: evidence not bound to the payment (E5-B), where the difference is only in subscription, customer, subtotal or tax | E5-B | Deliberate, fail-closed; confirmed under X-D11 |

The replacement is also **wider** in one respect: E11-F (b) admits windows after a later paid renewal, which OD-2b E11 refuses. That is not an exclusion and is not listed.

**Part C — production blocker independent of the rule-set comparison: Stripe Tax (RF-13).** RF-13 is a finding of the fourth review. It is **not** the project's separately named open issue F-13.

| Case | F-14 rules admit | OD-2b would admit | Reason | Status |
|---|---|---|---|---|
| **Every F-14 (`f14`) case** paid while Stripe Tax is on (`payments.tax_mode = 'stripe_tax'`) | NO (E5-C requires `'off'`, §5.5) | **Not determinable.** OD-2b E5 refers to "the subtotal rule of `classifyInvoice`", which neither the TypeScript nor the SQL classifier contains. The same gap therefore affects `od2b` rows, whose E5 has no defined tax-on rule either | No tax-on restoration rule is defined. The SQL classifier skips the amount check with tax on (3860 lines 114–116), so E5-C could not distinguish a regular amount from a wrong one | **Production blocker and open policy issue.** Stripe Tax is **off** today (`TAX_MODE=off`, ADR 0002), so no case exists now. Enabling tax collection already awaits T1–T10. Before it is enabled, a tax-on restoration rule must be specified and approved, or the owner must accept in writing that every F-14 case paid with tax on has no remedy |

- **OD-2b option A** (`admin_adjust_credits`, keyed `od2:`) is approved for **development and test only**. It is **not** an approved production customer remedy.
- **Staff review** of a refused case records and examines it. It is **not** a funded, guaranteed or approved alternative remedy, and nothing in this document should be read as promising one.
- No production data exists today (§3.2), so the gap is prospective. It becomes real if production is authorised before the owner decides a remedy for these classes.

### 15.2 What blocks X-D0 and what remains before implementation

| Group | Items | Status in Rev. 6 |
|---|---|---|
| **X-D0 conditions** (fifth review, of Rev. 4) | N-01: database binding of the evidence to the payment. N-07: decision-scope consistency (X-D3 (a), E15 and X-D4, register, pack §18 count). N-09: evidence checks on `od2b` rows and the part B row. Recommended: N-06 (Stripe Tax wording) and N-08 (narrow conditions for A12 and A16) | Corrected in Rev. 5 (§1, §4.3, §5.1, §5.5, §6, §8.1, §14, §15, §15.1; register; `CLAUDE.md`). Rev. 5 recorded the pack §18 count in the register and §21 only. **Pack §18 itself was corrected afterwards, in a separate authorised edit, by commit `75fccec`** (Rev. 6 correction, D-5). Reviewed by the sixth review (§22) |
| **Condition 1** (sixth review, of Rev. 5) | D-5 stale cross-references; D-6 Stripe field names (with N-02); D-7 hash canonicalisation; D-8 application-only checks; D-1 and D-2 in the trust analysis (`platform_admins`, `admin_adjust_credits`); D-3 the missing §15.1 row | Corrected in Rev. 6 (header, §1, §4.3, §4.5, §5.5, §8.1, §8.2, §14 X-47, §15, §15.1 A24, §15.2, §16, §21, §22; register). Reviewed, uncommitted, by the seventh review (§23): APPROVE WITH CONDITIONS, Condition 1 only partly met. **Not committed** |
| **Seventh-review findings** (of the uncommitted Rev. 6) | G-01 A24 sequence; G-02 `lines[i].type` without a source; G-03 `amount_tax` null rule; G-04 clamp omitted; G-05 canonical-form gaps; G-06 stale statuses; G-07 reconciliation report missing from §6 step 8; G-08 X-D5 and N10 timing; G-09 §13 safeguard 2 wording; G-10 (informational) X-D13 attachment | Corrected in Rev. 6 (§1, §4.3, §4.5, §5.5, §6, §8.2, §13, §14, §15, §15.1, §15.2, §23; register). **Not committed; reviewed by the eighth review (§23), whose H2 findings and the later H3 findings are corrected there** |
| **Conditions 2 to 5** (sixth review) | 2: tell the owner the expected coverage before X-D0 (an approved read-only probe, F14-Q4, or an explicit statement that it is unknown). 3: before R-D4b, D-9 (evidence re-fetch at approval), D-11 (idempotency-key replay), D-12 (E11-F on `dispute_status`), D-13 (3900 rollback guards on 3860, 3850 and 3800), D-10 (RLS column scope), N-02 to N-05 and N-10 to N-12, and the order of C-a relative to 3900 (D-4). 4: before production, N10 with the distinct-person binding, accountant and legal confirmations, and a live-mode specification. 5: a focused re-review of the Rev. 6 passages | **Open; not addressed in Rev. 6.** Coverage is **unknown**: no production data exists and the F14-Q4 probe is not approved (condition 2) |
| **Informational** (sixth review) | D-14 (N-04 terms reliance), D-15 (`paid_at` not hashed; RF-06), D-16 (TK-2 path accurate), D-17 (live-mode re-specification) | Recorded (§22); not addressed |
| **X-D0 conditions** (fourth review) | RF-01 decision scope; RF-02 §15.1 classification; RF-03 evidence mapping and null fall-through; RF-04 register wording of X-D11. Recommended: the RF-05 forgery sentence and the RF-13 Stripe Tax listing | Corrected in Rev. 4 (§4.4, §5.1, §5.5, §15, §15.1; register). Reviewed by the fifth review (§21), which found RF-01 to RF-04 substantively resolved |
| **X-D0 blockers** (third review) | H-1 processing-interval bound; H-2 X-D11 framing and exclusions; M-1 reconciliation claim; M-2 trigger-set cut-off; M-3 evidence hashes computed by the database; M-4 trust surface | Corrected in Rev. 3 (§4.1–§4.5, §5.0, §5.5, §15, §15.1). Reviewed by the fourth review (§20), which raised RF-01 to RF-17 on Rev. 3 |
| **Earlier X-D0 blockers** | W-01 deterministic basis; W-02 evidence-hash consistency; W-03 explicit customer-remedy gap | Corrected in Rev. 2. The third review examined Rev. 2 and raised H-2 on the framing of W-01 and M-2 on W-02's `EVIDENCE_CHANGED` reasoning; both are corrected in Rev. 3 |
| **Pre-implementation corrections** (before R-D4b) | L-1 to L-8 (third review); W-04 to W-11 (second review) | L-1 to L-8 corrected in Rev. 3; W-04 to W-11 in Rev. 2. Later reviews (§19 to §23) read the revisions that contain them, but **no review was dedicated to confirming these corrections** |
| **Pre-implementation corrections** (fourth review, before R-D4b) | RF-05 control C-8 (revoke `service_role` execution of the lower-level invoice writers) and X-D13 placed under N10 and C-6; RF-06 hash `payments.paid_at` and add it to C-2; RF-07 lost disputes excluded from the chain whatever the status; RF-08 check order inside TK-1 and TK-2 and the position of evidence validation; RF-09 expired proposals cancelled before the liveness check and excluded from E13; RF-10 ordering columns, null representation, integral numbers in the hashed snapshot; RF-11 evidence bound to the payment (invoice id, subscription, customer, amounts, `livemode`, status); RF-12 exact signatures, grants, overload drops and rollback | **Open; not addressed in Rev. 4 or Rev. 5**, except RF-11: its database rule is now E5-B (N-01, Rev. 5), and its source-field part continues as N-02 |
| **Pre-implementation corrections** (fifth review, before R-D4b) | N-02: Stripe source fields for the pinned API version (E5-B states only the requirement); N-03: time-range bounds in validation V; N-04: the E5-C terms values come from the current `credit_products` row, which is not hashed (hash them, or state the reliance on the 3500 and 3600 guards); N-05: the 3860 rollback guard to be required, not only preferred | **Open; not addressed in Rev. 5** |
| **Pre-implementation decisions** | X-D13 (which controls, which migration); X-D3 (δ_C value); X-D1, X-D5, X-D8 (including the S3–S7 validation choice of §5.5) | Open |
| **Pre-production** | X-D9 (O-2); X-D3 (c), (d) residuals; X-D13 controls implemented; N10 (including resolve functions); accountant A1–A8 and AX-1 to AX-7; D30; D78; F14-Q2 (recommended); the §15.1 classes; **the Stripe Tax gap (RF-13, §15.1 part C)**; acceptance tests X-48 (needs separate Stripe test-mode authorisation) | Open |
| **Informational** (fourth review) | RF-14 §7 "at most 5 months" with dunning; RF-15 §8.3 "becomes H2" overgeneralised; RF-16 rows written before O-1; RF-17 TK-1g breadth | **Not addressed in Rev. 4 or Rev. 5** (§20) |
| **Informational** (fifth review) | N-10 to N-12. N-12 asks to add the 3860 and `observe_subscription` entry points to the RF-05 examples, and to list C-8 as "recorded, not specified" in the §4.5 table and under X-D13 | **Not addressed in Rev. 5** (§21) |

---

## 16. Boundaries

This document (Rev. 1 to Rev. 6) was produced by read-only inspection. Rev. 6 also read the type declarations of the installed `stripe` package (`node_modules/stripe`) without changing them. No application code, SQL, migration (3900 or any other), rollback, test, database, Stripe object, hosted service, deployment, switch, customer e-mail or paid service was touched. No allowance was restored.

---

## 17. Fresh-context review

**Nature.** After the first draft, a review agent was started with a fresh context. It received:
- this specification;
- the approved OD-2b specification and its owner decision pack;
- the F-14 decision pack;
- the Stage 7.4b specification (§9.5);
- the register;
- the relevant migrations, rollback scripts, webhook and job sources, and the F-14 tests and report;
- a neutral brief.

It did not receive the preparer's conclusions beyond what the document states. **This is a fresh-context model review. It is not a human review, an independent-model review or a certification.** It was read-only and executed nothing. The preparer checked every High and Medium finding against the source before correcting the document.

**Verdict:** APPROVE WITH CONDITIONS. V-01 was to be corrected, and V-02 to V-07 corrected or recorded for decision, before X-D0. The reviewer confirmed:
- that OD-2b's E11 is too strict after the next renewal;
- the allocation behaviour;
- the R-12 window;
- the lock serialisation of all trigger-row writers;
- the unchanged invoice path (8 and 7 requests);
- the annual no-duplicate and no-extension properties;
- that no approved decision is silently changed, except two points now corrected (V-07) or flagged (X-D1, X-D8).

| ID | Severity | Finding | Disposition |
|---|---|---|---|
| V-01 | High | `payments.created_at` is not the hold time after dunning (failed row updated in place, 3800 lines 1218–1226). Eligible cases were wrongly refused, and X-D2 could be bypassed | **Corrected:** hold time `H` from the `billing.non_standard_invoice` audit row (§4.1); `C` includes every explaining change; tests X-33, X-33b |
| V-02 | Medium | Mixed clock domains (`applied_at` is `app.now()`; `created_at` is `now()`) | **Corrected:** `now()` columns only; TK-2b uses the applied audit row; X-36 |
| V-03 | Medium | E11-F (b) admitted a gap although the text said it refused one | **Corrected:** contiguous chain required (§5.3); X-30 |
| V-04 | Medium | Two consecutive held renewals: restoring P2 first made P1 unrestorable | **Corrected:** approved non-terminal restoration windows count in the chain; X-34 |
| V-05 | Medium | Hashing mutable state would refuse most approvals | **Corrected:** only immutable evidence is hashed; mutable state is re-checked by E1–E14 (§4.3, §8.3) |
| V-06 | Medium | `stored_terms_kept` anchor-drift cases, probably the most common trigger, are mostly not restorable | **Recorded for decision:** class AD (§1, §3.1, §4.1, §13); X-D10; X-35 |
| V-07 | Medium | Expiry: invalid index predicate; the sweep is not equivalent; `od2b` rows would have expired | **Corrected:** one mechanism (in-transaction system cancellation), `f14` rows only (§6, §8.1); X-D4; X-37 |
| V-08 | Low | X-D5 compares with an unverified `resolved_by` | **Recorded:** N10 must also cover the resolve functions (§8.2, §15) |
| V-09 | Low | Rollback analysis incomplete (3800, 3860 chain, 3700) | **Corrected:** §8.5 |
| V-10 | Low | A2 missing; extended expiry dominant under E11-F (b) | **Corrected:** AX-1b, AX-2 |
| V-11 | Low | O-2 also makes the credits summary show "not subscribed" | **Corrected:** §10.3, X-31 |
| V-12 | Low | Line references, markers ([TI], [DOC]), Δ rationale, `plan_change_lock` citation, X-8b check order | **Corrected** |
| V-13 | Info | F14-Q3 not yet recorded in the register and pack at review time | **Corrected:** recorded in the same commit |
| V-14 | Info | E9-F free-text matching is best effort | **Corrected:** §5.1 |

**Limitations:**
- One reviewer and one pass; **the corrections were not re-reviewed**.
- Static reading only. PostgreSQL behaviour (index predicates, clock domains) and Stripe dunning and period semantics were not executed or checked against live documentation.
- OD-2b §9.1–§9.4, `lib/payments/jobs.ts` and the F-14 test file were read only in part by the reviewer.
- A further independent review of the corrected text is advisable before X-D0.

---

## 18. Second fresh-context review and Rev. 2 corrections

**Review.** A second fresh-context review of Rev. 1 (`dc97523`) was run read-only, with a neutral brief and without the preparer's conclusions. It is a **model-based review by one reader in one pass**: not a human, legal or accounting review, and not a certification. It executed nothing. Its report was delivered in the working session and is **not** stored in the repository; its findings are summarised here.

**Verdict:** APPROVE WITH CONDITIONS, for X-D0 (design approval only). No Critical or High finding. It confirmed V-01 to V-05 and V-07 to V-14 as resolved against the source (V-05 only partly, see W-02 and W-10), and V-06 as disclosed and open (X-D10). Conditions before X-D0: W-01, W-02, and W-03 made explicit to the owner.

**Revision history.**

| Rev. | Commit | Change |
|---|---|---|
| 1 | `dc97523` | First specification after F14-Q3; corrected for V-01 to V-14 (§17) |
| 2 | `e696d6b` | Corrections W-01 to W-11 below; informational W-12 to W-16 also applied. Reviewed by the third review (§19); not approved |

**Corrections (Rev. 2).**

| ID | Severity | Group | Finding | Correction (sections) |
|---|---|---|---|---|
| W-01 | Medium | **X-D0 blocker** | The proposer chose the basis (`p_basis`, default `'od2b'`), so a `change_pending` case could skip the F-14 trigger and boundary checks | Basis derived in the database from the payment's reason; `change_pending` and `price_not_stored_product` always `f14`; `od2b` only with the OD-2 criterion; no basis parameter; table check and approval re-derivation; no fallback. New X-D11 (described as narrowing OD-2b E2; reframed as a replacement in Rev. 3, §19). Tests X-38 to X-40 (§1, §5.0, §5.1, §6, §8.1, §13, §15) |
| W-02 | Medium | **X-D0 blocker** | Leftover text (§10.2, X-12, X-27, §8.3 row 1) treated mutable changes as hash changes | Hashed and mutable sets listed separately with the revalidating check and code; `EVIDENCE_CHANGED` only for hashed evidence; X-27 split into new change (E6), later renewal (E11-F) and redelivery (E11-F/E12); X-27b added (§4.3, §8.3, §10.2, §14) |
| W-03 | Medium | **X-D0 blocker** | No production remedy for the excluded classes, the most realistic trigger among them | Explicit customer-remedy gap in §1 and §15.1; option A stated as development and test only; "staff review" defined as no remedy (§1, §3.1, §5.3, §7, §15, §15.1) |
| W-04 | Low | Pre-implementation | `expiry_rule` could be stale at approval | `planned_expiry_rules` stored; classification and dates recomputed at approval; refusal `EXPIRY_CHANGED` and re-proposal; R-D1 unchanged; X-41 (§5.1 E15, §6, §8.1) |
| W-05 | Low | Pre-implementation | X-D9 consequence on a paid later period | Consequences described; X-D9 open and listed as pre-production (§10.3, §13, §15, §15.2) |
| W-06 | Low | Pre-implementation | Δ was an assumption that could fail open | Event-anchored lower bound `L`, enforced `H − L <= Δ`, fail closed (including reconciliation-written rows); residual resolution-transaction assumption stated with options; X-D3 rewritten, Δ not decided; X-42 (§4.1, §4.4, §15) |
| W-07 | Low | Pre-implementation | `change_pending` can hide a multi-line or otherwise non-standard invoice | E5-C: the existing SQL classifier re-run on the hashed evidence lines with `p_held = false`; same extraction as the invoice path; one policy; X-43 (§5.1, §5.5) |
| W-08 | Low | Pre-implementation | `H` could be forged by an audit insert | Provenance checks P-1 to P-6 (single row, actor, organisation, target, metadata, payment linkage, corroborating Stripe event); residual `service_role` trust stated; X-44 (§4.1, §4.4) |
| W-09 | Low | Pre-implementation | E11-F gaps: empty chain, precision, lost disputes | Deterministic chain algorithm; explaining statuses with evidence and justification; lost disputes excluded; empty chain refused (X-D12); exact comparisons; X-45 (§5.3, §5.4) |
| W-10 | Low | Pre-implementation | Mutable request lifecycle columns were hashed | Only the guard-immutable tuple, terminal `applied` status and set-once applied columns are hashed; release columns excluded; X-46 (§4.3, §8.3) |
| W-11 | Low | Pre-implementation | Stale wording (X-6b, §8.4 sweep) | Corrected; other stale passages updated (§8.4, §14, §7) |
| W-12 | Info | — | Annual windows cannot reach (b) under R-D2; up to 5 started months | Corrected (§5.3, §7) |
| W-13 | Info | — | Clock domains of E8, E14, R-D1 and truncation unstated | §5.4 |
| W-14 | Info | — | The system cancellation amends the R-D4a guard | Named in X-D4 and X-D8 |
| W-15 | Info | — | V-09 wording on where OD-2b's blocks live | §8.5 |
| W-16 | Info | — | Header baseline differed from the reviewed commit | Header |

**New refusal codes defined by this extension** (in addition to OD-2b's `NOT_ELIGIBLE`, `REFUND_OR_DISPUTE`, `FORBIDDEN`, `TERMS_MISMATCH`, `CHANGE_PENDING`, `NOTHING_TO_RESTORE`, `TOO_LATE`, `ALREADY_REMEDIED`, `ENTITLEMENT_OVERLAP`, `ALREADY_PROPOSED` and `LINK_DRIFT`): `TRIGGER_NOT_VERIFIED`, `TRIGGER_EXCLUDED`, `EVIDENCE_CHANGED`, `PROPOSAL_EXPIRED` (Rev. 1) and `EXPIRY_CHANGED` (Rev. 2).

**Limitations of Rev. 2.**
- The corrections were made by the preparer and have **not** been re-reviewed. A focused independent check of the changed passages is advisable before X-D0.
- Static reading only; nothing was executed. Dunning, R-12, anchor drift, E-2, the lock-wait residual of §4.1 and the reconciliation path remain [TI].
- The second review's report is not stored in the repository; this section is the record of it.

---

## 19. Third fresh-context review and Rev. 3 corrections

**Review.** A third fresh-context review of Rev. 2 (`e696d6b`) was run read-only, with a neutral brief and without the preparer's conclusions. It is a **model-based review by one reader in one pass**: not a human, legal or accounting review, and not a certification. It executed nothing. Its report was delivered in the working session and is **not** stored in the repository; its findings are summarised here.

**Verdict:** APPROVE WITH CONDITIONS, and "not suitable for X-D0 as it stands". Conditions C-1 to C-6 before X-D0 correspond to H-1, H-2 and M-1 to M-4. L-1 to L-8 were to be corrected in Rev. 3. The preparer checked the source facts behind H-1, M-1, M-2, M-4, L-2 and L-7 before correcting the document.

**Corrections (Rev. 3).**

| ID | Severity | Finding | Correction (sections) |
|---|---|---|---|
| H-1 | High | `H − L <= Δ` refused legitimate cases: rows written after the 24-hour plan-change deferral (3860 lines 236–245) have `H − L` of about 24 hours, because retries keep the first `received_at` | Rule removed from TK-1b, TK-2b and P-6. One margin δ_C kept for the trigger set only, stored per proposal, with what it protects and does not prove. TK-1g closes the only fail-open consequence. X-D3 rewritten; X-42 rewritten (§4.1, §4.2, §4.4, §5.4, §14, §15, §15.1) |
| H-2 | High | X-D11 was described as a narrowing that "never widens eligibility"; it replaces the OD-2b rule set, is wider in E11-F, and excludes cases OD-2b admitted | X-D11 reframed as a replacement; consequences listed in §15.1 part B, marked confirmed or decision-dependent; X-D0 and X-D11 linked, with "approve X-D0, reject X-D11" not available; OD-2b and R-D4a not amended (§1, §5.0, §15, §15.1) |
| M-1 | Medium | Rev. 2 claimed that reconciliation-written rows have no matching Stripe event row | Claim removed. The real gap is stated: the event row is not tied to the delivery that wrote the payment; recorded under X-D3 (c); X-42 (b) corrected (§4.1, §4.4, §14, §15) |
| M-2 | Medium | `detected_at <= H` could omit a change detected after `H` but committed first, failing open against X-D2; §4.3 said no row can join `C` after `H`; start times treated as commit times | Upper bound `H + δ_C`; X-D2 enforced on the whole subscription (TK-1g); §4.3 corrected; start-time semantics stated throughout (§4.1, §4.2, §4.3, §15) |
| M-3 | Medium | Hashes were supplied by the application; the tax mode came from the evidence | The database validates canonical content and computes both hashes, at proposal and approval; approval receives the re-collected content; it classifies exactly the content it hashed; `p_tax_mode` from `payments.tax_mode`; canonical fields and hash procedure defined (§4.3, §5.5, §8.1, X-47) |
| M-4 | Medium | Immutability of `stripe_events` and `payments` presented as if enforced; TK-2b relied on an audit row `service_role` can insert | Trust surface table; controls C-1 to C-7 with what can be specified now and what needs later work; new X-D13; TK-2b anchored on `subscription_terms.created_at` (§4.2, §4.4, §4.5, §15) |
| L-1 | Low | E1 refused refund and dispute cases before E3; X-15 and X-43 expected the wrong codes | Check order fixed (E3 before the status check E1b); X-11, X-12, X-15, X-43 corrected (§5.1, §10.2, §14) |
| L-2 | Low | "Neither truncates `paid_through`" was wrong when a full refund happens during an open dispute | Every explaining payment needs `amount_refunded_minor < amount_total_minor`; interaction explained (3800 lines 1323–1326, 1366–1367); X-45 extended (§5.3) |
| L-3 | Low | Table constraints incomplete (`proration` vacuous pass, `trigger_kind` not tied to the reason, `od2b` without its request); permissions unstated | Constraint layers (table, guard, function, application) and permissions stated; X-38 (d) and X-51 (§8.1) |
| L-4 | Low | OD-2 criterion imprecise; E5's role unexplained | Bound to the latest request at or before the period start; E5 explained as the eligibility control (§5.0, X-49) |
| L-5 | Low | Clock of E15, R-D1 and the expiry cap unclear; Δ not stored per proposal | `app.now()` for every comparison with the current time (a delta from OD-2b §7, under X-D11); δ_C stored per proposal (§5.4, §6, §8.1, X-50) |
| L-6 | Low | Equality of PostgreSQL and Stripe month arithmetic assumed | Marked [UA]; mismatches fail closed; mandatory later acceptance tests X-48 (§5.4, §15.1) |
| L-7 | Low | Applied columns could be set later because set-once applies only to non-null values | Null hashed as a final value; TK-2b requires `applied_at` and `applied_source`; `status_reason` immutability stated; control C-5 (§4.3, §4.5, X-46) |
| L-8 | Low | Wording: E-2 inconsistent; "terms change inside the window" missing from §1 and the register; §5.1 "exactly"; "TK-1 or TK-2" | Corrected (§1, §3.1, §5.1, §15.1; register) |
| Info | — | 3800 rollback guard lines; terms object source | §8.5 (lines 31–36); §5.5 (`subscription_terms_for_invoice`, used by `invoice_classification_context`) |

**Revision history.**

| Rev. | Commit | Change |
|---|---|---|
| 1 | `dc97523` | First specification after F14-Q3; corrected for V-01 to V-14 (§17) |
| 2 | `e696d6b` | Corrections W-01 to W-11 (§18) |
| 3 | `0292470` | Corrections H-1, H-2, M-1 to M-4 and L-1 to L-8 above. Reviewed by the fourth review (§20); not approved |

**New owner decision:** X-D13 (integrity controls). **No new refusal code:** a mismatch of the re-collected Stripe evidence at approval uses `EVIDENCE_CHANGED`.

**Limitations of Rev. 3.**
- The corrections were made by the preparer and have **not** been re-reviewed. A focused fresh-context review of the changed passages is required before X-D0.
- Static reading only; nothing was executed. The canonical-hash determinism (X-47), the period arithmetic (X-48), the lock-wait and start-time constructions (X-42), dunning, anchor drift and E-2 remain [TI] or [UA].
- The third review's report is not stored in the repository; this section is the record of it.

---

## 20. Fourth (focused) fresh-context review and Rev. 4 corrections

**Review.** A focused fresh-context review of Rev. 3 (`0292470`) was run read-only, with a neutral brief and without the preparer's conclusions. It is a **model-based review by one reader in one pass**: not a human, legal or accounting review, and not a certification. It executed nothing. Its report was delivered in the working session and is **not** stored in the repository; its findings are summarised here. Its findings are written RF-01 to RF-17 (header: "Finding identifiers").

**Verdict:** APPROVE WITH CONDITIONS, with no Critical or High finding.
- **Before X-D0 and X-D11:** RF-01 to RF-04. Recommended in the same revision: the RF-05 sentence and the RF-13 listing.
- **Before R-D4b:** RF-05 (control C-8) to RF-12, X-D3 and X-D13.
- **Before production:** RF-13, N10 and C-6, C-1 to C-4, X-D9, the accountant and legal items, and X-48 with Stripe test clocks.

The reviewer confirmed:
- H-1 resolved;
- the M-1 account accurate;
- M-2 closed by TK-1g, in reasoning only (not executed);
- the M-4 grant analysis correct;
- the X-D0/X-D11 link sound, with OD-2b Rev. 3.3 and R-D4a not silently amended.

The preparer checked RF-03 against the source (3860 lines 84–117, and the structural checks at lines 172–199) and RF-05's grants (3800 lines 1400–1419; 1700 lines 533–555) before correcting the document.

**Corrections (Rev. 4).**

| ID | Severity | Finding | Correction (sections) |
|---|---|---|---|
| RF-01 | Medium | Approving X-D0 and X-D11 implicitly adopted rules still listed as open decisions; the owner could not tell what the approval fixes | Decision-scope table: for each of X-D1 to X-D13, either "adopted with X-D0 + X-D11" (X-D2, X-D4, X-D10, X-D12, and X-D11 itself, because their recommendations are part of X-D11's rule set) or "remains open" with the design default and when it must be decided (X-D1, X-D3, X-D5, X-D6, X-D7, X-D8, X-D9, X-D13). None is decided now. The outcomes table states the effect (§15) |
| RF-02 | Medium | §15.1 part A was titled "cases neither rule set restores" but included cases OD-2b would admit. Part B lacked three cases | Part A retitled and numbered, with columns "F-14 rules admit", "OD-2b would admit" (YES/NO, with the reason) and the dependency. The meaning of "OD-2b would admit" is defined as a reading of the rules, not a past remedy. Part B lists every YES row, adding A11 (TK-2 acceptance started at or before `H`), A13 ([UA] period arithmetic) and A14 (annual line length) (§15.1) |
| RF-03 | Medium | The canonical evidence did not match the classifier's input keys (`start`/`end`, `total`, `p_invoice.lines_complete`). No mapping was given. A missing or null `lines_complete` makes rule 5 evaluate to SQL null and fall through, which could pass a case. The "same extraction as O-1" claim was false | Canonical shape typed key by key, with the invoice period added. Mapping M from that shape to `p_lines` and `p_invoice`, built in SQL. Validation V before mapping. `lines_complete` required to be true **before** classification. The invoice path's S3–S7 checks applied to the mapped input (implementation route open under X-D8). Non-null terms inputs required. The result is accepted only on `regular is true` with exact, non-null periods. The O-1 claim is withdrawn, with the real relationship stated (a later retrieval, a different shape, shared code required under R-D4b, equivalence not demonstrated). New test X-52 (§5.1, §5.5, §14) |
| RF-04 | Low | The register described X-D11 without the `amount_mismatch`/`currency_mismatch` gate and the procedural changes to `od2b` rows | Register X-D11 entry rewritten to match §15; §15 X-D11 row lists the procedural deltas that apply to `od2b` rows and those that do not |
| RF-05 (sentence only) | Medium | A holder of `service_role` can fabricate a fully consistent case through functions and privileges it already has. The provenance checks do not prevent fabrication | Sentence in §4.4. Control C-8 is **not** specified or implemented here; it stays a pre-R-D4b item under X-D13 (§15.2) |
| RF-13 (listing only) | Low | No tax-on E5-C rule is defined, so every F-14 case paid with tax on is unrestorable | §15.1 part C as a production blocker and open policy issue; §1; §5.5. Stripe Tax is stated to be off today |

**Not addressed in Rev. 4** (listed in §15.2):
- **Before R-D4b:** RF-05 (control C-8 and the placement of X-D13), RF-06 to RF-12.
- **Informational:** RF-14 to RF-17.

**Revision history.**

| Rev. | Commit | Change |
|---|---|---|
| 1 | `dc97523` | First specification after F14-Q3; corrected for V-01 to V-14 (§17) |
| 2 | `e696d6b` | Corrections W-01 to W-11 (§18) |
| 3 | `0292470` | Corrections H-1, H-2, M-1 to M-4 and L-1 to L-8 (§19) |
| 4 | `63ca9d3` | Corrections RF-01 to RF-04, the RF-05 sentence and the RF-13 listing above. Reviewed by the fifth review (§21); not approved |

**No new owner decision and no new refusal code.** No owner decision changed. X-D0 to X-D13 remain **open**.

**Limitations of Rev. 4.**
- The corrections were made by the preparer and have **not** been re-reviewed. A fresh-context review of the changed passages is required before X-D0.
- Static reading only; nothing was executed. Mapping M, validation V, the time conversion and the classifier equivalence (X-52) are specified, not tested. The "OD-2b would admit" column is a reading of OD-2b's text [TI].
- The fourth review's report is not stored in the repository; this section is the record of it.

---

## 21. Fifth (focused) fresh-context review and Rev. 5 corrections

**Review.** A focused fresh-context review of Rev. 4 (`63ca9d3`) was run read-only, with a neutral brief and without the preparer's conclusions. It is a **model-based review by one reader in one pass**: not a human, legal or accounting review, and not a certification. It executed nothing. Its report was delivered in the working session and is **not** stored in the repository; its findings are summarised here. Its findings are numbered N-01 to N-12 (header, "Finding identifiers"). Review finding N-10 is not the project's N10.

**Verdict:** APPROVE WITH CONDITIONS, with no Critical or High finding. RF-01 to RF-04 were found substantively resolved.
- **Before X-D0 and X-D11:** N-01 (Medium), N-07 and N-09 (Low). Recommended: N-06 and N-08 (Low).
- **Before R-D4b:** control C-8 and RF-06 to RF-12; N-02 to N-05; X-D13, X-D3 (b), X-D1, X-D5 and X-D8; authorisations for the rollback files and migration 3900.
- **Before production:** a tax-on rule for `f14` and `od2b` rows, or the owner's written acceptance; N10 and C-6; C-1 to C-4; X-D9; X-D3 (c) and (d); A1–A8 and AX-1 to AX-7; D30; D78; F14-Q2; X-48 and X-52; live-mode gates; acknowledgement of the remedy gap; Stage 7.4b acceptance.

**What the preparer checked against the source before correcting** [SRC]:
- the `payments` columns (0400 lines 83–117; 3700 lines 75–84);
- `subscriptions.stripe_subscription_id` (0400 line 23; upsert key, 0600 line 252);
- `organisations.stripe_customer_id` (0200 line 26; set once, 1700 lines 92–96);
- `stripe_events.livemode` (0400 line 123);
- the invoice payment write (`lib/payments/webhook.ts` lines 532–545);
- the dunning update (3800 lines 1218–1227);
- the classifier and its structural checks (3860 lines 73–122 and 172–199);
- OD-2b §6.1 and §6.2.

**Corrections (Rev. 5).**

| ID | Severity | Finding | Correction (sections) |
|---|---|---|---|
| N-01 | Medium | Only the §6.2 server pre-check tied the Stripe evidence to the payment, contradicting §8.1. A different invoice of the same subscription and period would have passed E5-C. Rev. 4 had wrongly deferred this as RF-11 | New database rule **E5-B**, applied at proposal and at approval, for both bases. It compares invoice id, subscription, customer, `livemode`, status, total, subtotal, tax and currency with named stored values:<br>• `livemode`: no per-payment column exists, so the value must be false, and for `f14` rows equal to every P-5 event row;<br>• fail-closed rules for null, missing and malformed values;<br>• the stored identities and amounts added to the hashed `db_evidence`.<br><br>New refusal code `EVIDENCE_MISMATCH`. The source-field mapping is **not** fixed (N-02 stays open); only the requirement on it is stated. New test X-53 (§1, §4.3, §5.1 step 8a, §5.5, §6, §8.1, §14, §15.1 A23) |
| N-07 | Low | Decision-scope inconsistencies:<br>• X-D3 (a) is in the X-D11 rule set but was listed as open;<br>• "unless X-D1 or X-D4 extends them" wrongly covered E15;<br>• the register's wording was looser than the specification's;<br>• pack §18 says "X-D0 to X-D10" | X-D3 split: (a) is "Adopted with X-D0 + X-D11"; (b) to (d) remain open. The summary and outcomes now name X-D2, X-D3 (a), X-D4, X-D10, X-D11 and X-D12. The E14/E15 wording is corrected: E15 is f14-only, X-D4 covers E14 only, and no extension of E15 is proposed. The register entries are aligned.<br><br>**Pack §18** is outside the files this revision may edit. It is **not changed**. The specification now defines X-D0 to X-D13 (X-D11 and X-D12 from Rev. 2, X-D13 from Rev. 3). This document and the register are authoritative; correcting the pack needs a separate, authorised edit (§15, §8.1, A18; register).<br><br>*Later note (Rev. 6, D-5):* that separate edit was made. Commit `75fccec` corrected pack §18 after Rev. 5. The sentence "It is **not changed**" above is true of Rev. 5 only |
| N-09 | Low | It was not stated whether validation V, `lines_complete` and E5-C apply to `od2b` rows. The `od2b` cases refused by the new evidence validation were missing from part B and from X-D11 | "Scope by basis" table: V, `lines_complete` and E5-B apply to both bases; mapping M, S3–S7 and E5-C apply to `f14` rows only. A per-value table distinguishes the nulls the classifier tolerates from those V must reject. New part A and part B row A22, stating that the refusal is deliberate and fail-closed. X-D11 (§15 and register) names the narrowing (§5.1, §5.5, §15, §15.1) |
| N-06 | Low (recommended) | §1 and `CLAUDE.md` said "every case once Stripe Tax is on" | Now "every case **paid with** Stripe Tax on (`payments.tax_mode = 'stripe_tax'`)". Tax is still stated to be off, and the tax-on policy is still undecided (§1; `CLAUDE.md`) |
| N-08 | Low (recommended) | Part A said OD-2b would admit A12 and A16 without the narrow conditions under which that holds | A12: only where OD-2b E10 to E12 also pass. A16: only where OD-2b E5 passes, which requires terms changed after the write. Part B rows qualified (§15.1) |

**Not addressed in Rev. 5** (listed in §15.2):
- **Before R-D4b:** N-02 to N-05, RF-05 (control C-8), RF-06 to RF-10 and RF-12, and the remaining part of RF-08 (the order inside TK-1 and TK-2).
- **Informational:** N-10 to N-12 and RF-14 to RF-17.

**Revision history.**

| Rev. | Commit | Change |
|---|---|---|
| 1 | `dc97523` | First specification after F14-Q3; corrected for V-01 to V-14 (§17) |
| 2 | `e696d6b` | Corrections W-01 to W-11 (§18) |
| 3 | `0292470` | Corrections H-1, H-2, M-1 to M-4 and L-1 to L-8 (§19) |
| 4 | `63ca9d3` | Corrections RF-01 to RF-04, the RF-05 sentence and the RF-13 listing (§20) |
| 5 | `be5cdda` | Corrections N-01, N-07, N-09, N-06 and N-08 above. Reviewed by the sixth review (§22); not approved. (Rev. 5 recorded its own commit as "this commit"; the hash is filled in by Rev. 6, D-5) |

**New refusal code:** `EVIDENCE_MISMATCH` (E5-B). **No new owner decision.** No owner decision changed. X-D0 to X-D13 remain **open**. The split of X-D3 records what a future joint approval would cover; it decides nothing.

**Limitations of Rev. 5.**
- The corrections were made by the preparer and have **not** been re-reviewed. A focused fresh-context review of the changed passages is required before X-D0.
- Static reading only; nothing was executed. E5-B, the scope table and the per-value table are specified, not tested.
- The "OD-2b would admit" entries for A12, A16, A22 and A23 are readings of OD-2b's text [TI]. Two points are [EXT, unverified]: Stripe's invoice status after a refund, and the relation between the invoice-level and line periods.
- The fifth review's report is not stored in the repository; this section is the record of it.

---

## 22. Sixth (independent, fresh-context) review and Rev. 6 Condition 1 corrections

**Review.** An independent fresh-context review of Rev. 5, at repository state `75fccec`, was run read-only. It ran no database, SQL, test or Stripe call. It is a **model-based review by one reader in one pass**: not a human, legal or accounting review, and not a certification. Its report was delivered in the working session and is **not** stored in the repository; its findings are summarised here. Its findings are numbered D-1 to D-17 (header, "Finding identifiers"); they are not the project's decisions D1 to D78.

**Verdict:** APPROVE WITH CONDITIONS, for the specification as a design only, with no Critical or High finding. The reviewer found the specification's claims about the existing source accurate where checked, and the design fail-closed. It confirmed that no restoration object exists in the source, so every safeguard is proposed only. If the owner gives more weight to the unmeasured coverage (condition 2), the reviewer said INSUFFICIENT EVIDENCE would be a defensible result for X-D0 itself.

**Label mapping.** The brief for that review used labels that do not exist in the repository (for example "X-D44") or that mean something else here (W-numbers paired with X-D decisions). The reviewer reviewed the subjects the brief described, using this repository's terminology. This revision does the same, and creates no identifier from those labels.

**Conditions.**
1. **Before X-D0 and X-D11 can rely on the design:** correct D-5 to D-8; add `platform_admins` and the `admin_adjust_credits` path to the trust analysis (D-1, D-2); add the missing §15.1 row (D-3). **Addressed in Rev. 6 (below).**
2. Before X-D0 is decided: tell the owner the expected coverage, from an approved read-only probe or by stating that it is unknown. **Open.** Coverage is unknown (§15.2); the F14-Q4 probe is not approved and was not run.
3. Before R-D4b: D-9 to D-13, N-02 to N-05, N-10 to N-12, and the order of C-a relative to 3900 (D-4). **Open.**
4. Before production: N10 with distinct-person binding, accountant and legal confirmations, live-mode specification. **Open.**
5. A focused re-review of the passages changed under condition 1. **Open.**

**Findings and their disposition in Rev. 6.**

| ID | Severity | Finding | Disposition in Rev. 6 (sections) |
|---|---|---|---|
| D-1 | Medium | Two-person approval compares caller-supplied ids; `platform_admins` is writable by `service_role` and unaudited; the trust table omitted it | **Condition 1 part corrected:** `platform_admins` added to the trust table; administrator identity, audit, caller-supplied identity, consequences for two-person approval and the requirements for a distinct second administrator stated; N10 made a stated prerequisite for X-D5 and production (§1, §4.5, §8.2, §15). **Not implemented:** N10 and any control on `platform_admins` |
| D-2 | Medium | `admin_adjust_credits` lets one administrator add credits after a restoration; no payment link | **Condition 1 part corrected:** the function, its key-only idempotency, the absence of a payment link, its relation to restoration, the double-remedy residual and the required reconciliation report stated; blocking or flagging recorded as an open owner point (§1, §4.5, §15). **No control exists or is specified** |
| D-3 | Medium | Remedy coverage narrow and unmeasured; a §15.1 row missing for stalled `price_not_stored_product` rows | **Row added** (§1, §15.1 A24, §15 open owner point); its trigger sequence was later corrected under seventh-review G-01 (§23). **Coverage measurement open** (condition 2) |
| D-4 | Medium | F-14 itself (no `billing_class` guard in `record_invoice_paid`) is still live; over-grants survive refunds and disputes | **Open** (condition 3; F14-Q2). Not part of Condition 1 |
| D-5 | Low | Stale statements that pack §18 was not edited; Rev. 5 recorded as "this commit" | **Corrected:** §15.2, §21 (later note and commit `be5cdda`), header; register |
| D-6 | Low | Canonical key names presented as Stripe fields of the pinned API | **Corrected:** canonical keys separated from Stripe fields of `2026-11-18.endive` and from the invoice path's values; `invoice.customer`, `invoice.livemode` and `lines[i].type` recorded as having no source in the invoice path; two inexact per-value rows corrected (§5.5). Later, under G-02 to G-04 (§23): `lines[i].type` removed from version 1, the `amount_tax` null rule made consistent, and the existing clamp recorded. **N-02 remains open** |
| D-7 | Low | Equal numbers can hash differently (`100` against `100.0`), giving a false `EVIDENCE_CHANGED` | **Corrected in the design:** canonical form before hashing (numbers via `bigint`, timestamps, strings, nulls, key and array order, reproducibility); X-47 extended (§4.3, §5.5, §14). **Proposed, not implemented** |
| D-8 | Low | "The database repeats every check" is false for `od2b` rows | **Corrected:** wording replaced; table of checks by layer; the four `od2b` line checks marked application-only (§5.5, §8.1) |
| D-9 | Low | Approval must re-fetch the evidence from Stripe | Open (condition 3) |
| D-10 | Low | Proposed RLS would show internal columns to organisation administrators | Open (condition 3) |
| D-11 | Low | An idempotency-key replay with another payment returns the wrong row | Open (condition 3) |
| D-12 | Low | E11-F should use `dispute_status`, not only `status` | Open (condition 3; relates to RF-07) |
| D-13 | Low | No 3900 guard on the 3860, 3850 and 3800 rollbacks | Open (condition 3; relates to N-05) |
| D-14 to D-17 | Info | N-04 terms reliance; `paid_at` not hashed (RF-06); TK-2 path accurate; live mode needs re-specification | Recorded; not addressed |

**What the preparer checked against the source before correcting** [SRC]:
- `platform_admins` (0200 lines 74–78), its grants (0500 lines 14, 78), the absence of audit and history triggers (0400 lines 358–366; 1000 lines 135–137) and of writers in `lib/` and `app/`;
- `app.is_platform_admin` (0200 lines 116–120), `requirePlatformAdmin` (`lib/auth/session.ts` lines 70–77) and `platformAdminDecision` (`lib/auth/admin.ts` lines 13–27);
- `admin_adjust_credits` (0600 lines 508–540), its grant (0600 line 763), and the absence of application callers;
- the pinned API version (`lib/payments/stripe.ts` line 11), the installed `stripe` 23.3.0 types for `Invoice` and `InvoiceLineItem`, and the invoice path (`lib/payments/webhook.ts` lines 81–89, 430, 532–545, 567–578, 632–696, 744, 764);
- the `payments` amount columns (`integer`, 0400 lines 94–96);
- the plan-change sweep, the `stalled` transitions and `resolve_stalled_plan_change` (3800 lines 199–202, 864–930), the deferral (3860 lines 236–245) and the product written by the non-standard path (3800 lines 1196–1203);
- OD-2b Rev. 3.3 §6.1 and §6.2.

**Revision history.**

| Rev. | Commit | Change |
|---|---|---|
| 1 | `dc97523` | First specification after F14-Q3; corrected for V-01 to V-14 (§17) |
| 2 | `e696d6b` | Corrections W-01 to W-11 (§18) |
| 3 | `0292470` | Corrections H-1, H-2, M-1 to M-4 and L-1 to L-8 (§19) |
| 4 | `63ca9d3` | Corrections RF-01 to RF-04, the RF-05 sentence and the RF-13 listing (§20) |
| 5 | `be5cdda` | Corrections N-01, N-07, N-09, N-06 and N-08 (§21). Reviewed by the sixth review (this section) |
| 6 | **not committed** | Condition 1 corrections above (D-5 to D-8; D-1 and D-2 in the trust analysis; D-3 row A24), then the seventh review's G-01 to G-09 corrections and the G-10 clarification (§23). Then the eighth review's H2-01 to H2-03 corrections, the ninth review's H3-01 and H3-02 corrections, the tenth verification's H4-01 correction and the record of the tenth and eleventh verifications (H5-01) (§23). Working-tree change only: no brief authorises a commit or push. **G-corrections reviewed (eighth review); H2 corrections reviewed (ninth review: H2-02, H2-03 resolved, H2-01 partly, completed under H3-01); H3 and H4-01 corrections found resolved (tenth and eleventh verifications); H5-01 record not independently verified; not approved** |

**No new refusal code, no new owner decision identifier and no owner decision changed.** X-D0 to X-D13 remain **open**. Three open owner points are recorded in §15 without identifiers: manual adjustments after a restoration, distinct natural persons, and stalled plan-change rows. A fourth, N10 before R-D4b, was added under G-08 (§23).

**Limitations of Rev. 6.**
- The corrections were made by the preparer. The seventh review (§23) reviewed them and found Condition 1 only partly met. The G-corrections were then reviewed by the eighth review, and its H2 corrections by the ninth review (§23); the H3-01, H3-02 and H4-01 corrections that followed were found resolved by the tenth and eleventh verifications (§23), which are static, single-pass and model-based. Condition 5 stays open. Condition 1 is not confirmed complete.
- Static reading only; nothing was executed. The canonical form (§4.3), the source table (§5.5) and the stalled-row sequence (A24) are specified or inferred, not tested. Stripe's run-time payloads were not compared with the SDK types [EXT].
- The sixth review's report is not stored in the repository; this section is the record of it.

## 23. Seventh (independent, fresh-context) review of the uncommitted Rev. 6, and its corrections

**Review.** An independent fresh-context review of the **uncommitted** Rev. 6 (working tree on `75fccec`) was run read-only, with a neutral brief. It ran no database, SQL, test or Stripe call and changed no file. It is a **model-based review by one reader in one pass**: not a human, legal or accounting review, and not a certification. Its report was delivered in the working session and is **not** stored in the repository; its findings are summarised here, numbered **G-01 to G-10**.

**Verdict:** APPROVE WITH CONDITIONS, with no Critical or High finding. Condition 1 was found **only partly met**: D-5, D-7 and D-8 substantially resolved; D-6 partly; the trust analysis (D-1, D-2) accurate against the source; A24 defensible as an exclusion but its trigger sequence not supported by the source. Every decision status was found unchanged, and no new decision identifier.

**Findings and their disposition.**

| ID | Severity | Finding | Disposition (sections) |
|---|---|---|---|
| G-01 | Medium | A24's sequence conflicts with the source: classifier rule 4 (`change_pending`) precedes rule 6, and `observe_subscription` holds the invoice when Stripe reports the new price, so the usual stalled row is `change_pending`; `price_not_stored_product` arises only after the change was resolved before the write. The deferral ends at `effective_at + 24 h` whatever the sweep. OD-2b's refusal follows from §6.2, not "normally" | **Corrected:** A24 rewritten with both routes, the refusing rule for each, the deferral and sweep order, and the firm §6.2 refusal; §1 bullet, §15 open owner point and register aligned. Exclusion, indeterminate policy and "not in part B" kept. Frequency of each route **unknown** |
| G-02 | Medium | V requires a non-null `lines[i].type`, but no source supplies it | **Corrected:** `type` removed from canonical version 1; the SDK's nested `parent.type` and `pricing.type` recorded as not adopted; X-53 (i) added. `invoice.customer` and `invoice.livemode` stated as implementable only once N-02 confirms a source. **N-02 stays open** (§5.5, §14) |
| G-03 | Low | `amount_tax` cannot be null under its proposed derivation, yet was listed as a refusable case | **Corrected:** per-value table split; `amount_tax` removed from A22 and X-53 (f); X-53 (h) added. V's refusal of a null kept as a shape check for content not built by the derivation (§5.5, §14, §15.1) |
| G-04 | Low | The source table omitted the existing `greatest(…, 0)` clamp of the non-standard write | **Corrected:** clamp recorded for total, subtotal and tax with the column checks (3860 lines 312–318; 0400 lines 94–96), as existing F-14 behaviour, not a safeguard; E5-B compares with the clamped stored values (§5.5) |
| G-05 | Low | Canonical form: "no number copied from jsonb" was false for P-3 metadata; no rule for arrays, enums, booleans in the snapshot | **Corrected in the design:** jsonb-sourced number rebuilt through `bigint`; metadata hashed field by field; booleans, enumerations and arrays specified; row-order columns corrected per table; duplicate keys and PostgreSQL-version stability recorded as limitations (§4.3). **Proposed, not implemented or tested** |
| G-06 | Low | Stale "Rev. 5 has not been re-reviewed" in the X-D0 row; stale "Not re-reviewed" statuses in §15.2 | **Corrected:** X-D0 row and §15.2 statuses (§15, §15.2). No decision status changed |
| G-07 | Low | The `admin_adjustment` report required in §4.5 was missing from §6 step 8 | **Corrected:** report and its purpose added to §6 step 8, marked proposed; §4.5 points to it |
| G-08 | Low | X-D5 versus N10 timing ambiguous | **Clarified:** X-D5 can be decided before N10 only as a procedural control; N10 is required to rely on it and before production; N10 before R-D4b is not required by the existing framework and is recorded as an open owner point (§8.2, §15) |
| G-09 | Low | §13 safeguard 2 implied database enforcement of distinct people | **Corrected:** distinguishes administrator ids, authenticated identities, natural persons and an enforced mechanism; marked proposed; D-1 limitation and N10 kept (§13, §8.1) |
| G-10 | Info | The manual-adjustment point was "attached to X-D13" without changing X-D13's scope | **Clarified:** related to X-D13 but outside its defined scope (C-1 to C-7), which is unchanged (§4.5, §15, register) |

**What the preparer checked against the source before correcting** [SRC]: 3860 lines 73–122 (rule order), 236–245 (deferral), 298–302 (step 5) and 312–318 (clamp); 3800 lines 199–202, 759–762 and 786–790 (`try_accept_plan_change`), 878–889 (sweep), 922–924 (`resolve_stalled_plan_change`), 1062–1109 (`observe_subscription` recording and `held`) and 1196–1203; 3700 line 423; `lib/payments/webhook.ts` lines 517–522, 538–545, 747 and 768; 0400 lines 94–96; the column types of `subscription_changes`, `subscription_change_resolutions`, `subscription_terms`, `stripe_events` and `plan_change_requests`.

**No new refusal code, no new owner decision identifier and no owner decision changed.** X-D0 to X-D13 remain **open**. The open owner points without identifiers are now four: manual adjustments after a restoration, N10 before R-D4b, distinct natural persons, and stalled plan-change rows.

**Limitations.** Static reading only; nothing was executed. The A24 sequence, the canonical form and the source table are inferred or specified, not tested. At the time of the seventh review the G-corrections had not been re-reviewed; they were reviewed by the eighth review below. Conditions 2 to 5 of the sixth review remain open.

**Eighth (independent, fresh-context) review of the G-corrections, and H2 corrections.** A further read-only review of the uncommitted Rev. 6 after the G-corrections returned APPROVE WITH CONDITIONS, with no Critical, High or Medium finding (findings H2-01 to H2-08; its report is not stored in the repository). It found G-02, G-04 to G-10 resolved and G-01 and G-03 partly resolved. Rev. 6 now corrects:
- **H2-01 (Low):** A24 (§15.1). Rule 6 depends on the delivery's own observation (`p_held`), not on what is pending at the write; step 5 acts only on rows already classified `regular` and has no effect on A24 rows (the earlier sentence saying it did is removed); the narrow route now covers the cases where no difference was recorded and where a difference appeared after a `synced` observation; proration rows, and several-line rows without a hold, are placed in A19 (the qualifier "without a hold" was missing from §1 and the register until H3-01); the application-level `in_transition` deferral, which has no time limit and can end through the sweep, is described. The database deferral, the refusal rules, the firm OD-2b §6.2 refusal and the exclusion are unchanged. §1 and the register are aligned.
- **H2-02 (Low):** the wording that let the owner waive N10 for production (§4.5, §8.2) is removed. N10 is stated as an unconditional production blocker; the X-D13 written-acceptance wording (§4.5 "When") is limited to C-1 to C-4 and the key-custody evidence of C-6.
- **H2-03 (Low):** the null-tax example is removed from part B row A22 and from the register's N-09 bullet.

H2-04 to H2-08 (informational) are **not addressed**. The H2 corrections are **not committed**; they were reviewed by the ninth review below. No owner decision, refusal code or decision identifier was added or changed.

**Ninth (independent, fresh-context) review of the H2 corrections, and H3 corrections.** A read-only review of the uncommitted Rev. 6 after the H2 corrections returned APPROVE WITH CONDITIONS, with no Critical, High or Medium finding (its report is not stored in the repository). It found H2-02 and H2-03 fully resolved and H2-01 partly resolved, with two findings:
- **H3-01 (Low):** the A24 summaries in §1 and in the register's D-3 bullet said that proration or several lines make the case A19, without the qualifier "without a hold". Rule 4 precedes rule 5 (3860 lines 104–111), so a held invoice with several lines is written `change_pending`, the usual A24 route. **Corrected:** both summaries now match the §15.1 A24 row. Rule order, A24 and A19 classification, exclusions and refusal rules are unchanged.
- **H3-02 (Low):** status statements in the header, the §22 revision row and limitations, and the §23 limitations still said the G-corrections were not re-reviewed. **Corrected** to record the eighth and ninth reviews.

Its informational observations I-01 (TK-2b refusal wording in the A24 row), I-02 (X-D13 rows stricter about C-6 than §4.5) and I-03 (wording of §4.5 "When") are **not addressed**. The H3 corrections are **not committed**; they were checked by the tenth verification below. Condition 1 is **not** confirmed complete. No owner decision, refusal code or decision identifier was added or changed.

**Tenth (independent, fresh-context, read-only) verification of the H3 corrections, and the H4-01 correction.** It returned APPROVE WITH CONDITIONS, with no Critical, High or Medium finding (its report is not stored in the repository). It found:
- **H3-01:** fully resolved; checked against the rule order of 3860 lines 104–111.
- **H3-02:** partly resolved, because of one finding:
  - **H4-01 (Low):** the "When" column of the X-D0 row (§15) still said the G-corrections had **not** been re-reviewed, contradicting the header, §22, §23 and the register. **Corrected:** that one sentence now records the seventh, eighth and ninth reviews. No other wording was changed in that correction.
- **Informational, not addressed:** H4-02 (the §15.2 seventh-review row does not repeat "not independently verified"), H4-03 (the finding-identifier note in the header does not define the H2-, H3- and I- labels), H4-04 (§22 condition 1 reads "Addressed in Rev. 6").

**Eleventh (independent, fresh-context, read-only) verification of H4-01 and of Rev. 6 as a whole, and the H5-01 record.** It returned APPROVE WITH CONDITIONS, with **no blocking finding** (its report is not stored in the repository). It found:
- **H4-01:** resolved, and independently verified by this verification.
- **H3-01:** fully resolved (it read the 3860 rule order itself); **H3-02:** resolved. The four "not re-reviewed" statements in the limitations of §18 to §21 are historical records of those revisions and stay unchanged.
- **Whole document:** consistent (review sequence, the five revision commits, finding identifiers, tables, Condition 1 wording); governance preserved; repository state intact.
- **Informational observations (not blocking):**
  - **H5-01:** the tenth verification and the H4-01 correction were not recorded here or in the register, so the documents understated the verification position for H3-01. **Recorded** by this paragraph and the one above; the current-status statements (header, X-D0 row, §22) are aligned.
  - **H5-02:** §22 condition 1 reads "Addressed in Rev. 6 (below)"; read alone it could be taken as completion, but §22's limitations and this section state that Condition 1 is not confirmed complete. **Not changed:** the qualification in the same section prevents a misleading reading (same point as H4-04).
  - **H5-03:** the §22 revision row's "completed under H3-01" for H2-01 is the preparer's description; it is qualified in the same cell and agrees with the tenth and eleventh verifications. **Not changed.**
  - **H5-04:** the CLAUDE.md status log has no Rev. 6 entry. **Deferred:** CLAUDE.md is outside this revision's authorised files; an entry is to be added at commit time, under its own authorisation.

**Evidence limits of the tenth and eleventh verifications.** Both were static, single-pass, model-based reads of the working tree. The **tenth** verification relied on the results of the eighth and ninth reviews as supplied to it. The **eleventh** relied on the results of the eighth and ninth reviews and of the tenth verification as supplied to it. None of these review reports is stored in the repository, and none was re-examined. What is recorded here about the tenth verification, including its scope and limitations, comes from the account of it supplied to the eleventh verification and to the preparer, not from a re-examined report. What each verification checked directly is stated in its record above (for example, both read the 3860 rule order). The eleventh verification stated that hosted Supabase, switch and Stripe state was **not** checked; the switches were checked only as seeded in the repository migrations. It also stated that whether I-01 to I-03 are unchanged since the ninth review **cannot be established**, because that working-tree state was not preserved. The H5-01 record itself (this paragraph, the paragraph above and the aligned status statements) is **not independently verified**. Condition 1 is **not** confirmed complete; Conditions 2 to 5 remain open. No owner decision, refusal code or decision identifier was added or changed.
