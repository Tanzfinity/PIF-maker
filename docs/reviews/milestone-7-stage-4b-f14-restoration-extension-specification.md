# Milestone 7 Stage 4b — F-14 historical allowance restoration: extension to OD-2b (technical specification)

**Status: SPECIFICATION ONLY — DESIGN AWAITING OWNER APPROVAL (X-D0); IMPLEMENTATION NOT AUTHORISED.**
- **Origin.** Owner decision **F14-Q3** (2026-12-19), recorded in the same commit as this document in `docs/decisions/0001-open-decisions.md` and in the F-14 decision pack §15.
- **What it extends.** The approved OD-2b allowance-restoration specification Rev. 3.3 (`docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`; technical content as of `d303c86`, approved by R-D4a). That document is **not changed**. This document specifies **deltas** to it. Where a delta replaces an OD-2b rule, it says so and names the rule.
- **Not authorised:**
  - R-D4b (implementation);
  - migration 3900;
  - any SQL, application code, test, database change or Stripe call (including test mode);
  - hosted operation, deployment or switch change;
  - actual restoration or production use.
- **Production use stays blocked until** the accountant's position (§9) is documented, the owner has approved any resulting policy, and N10 is closed.
- **Baseline:** branch `claude/trusting-newton-z6kose` at `a4133c2`. No OD-2b object exists in the repository (no migration 3900, no restoration table, function, trigger or test).

**Evidence markers.** As in OD-2b:
- **[SRC]**: verified in the source at `a4133c2`;
- **[NEW]**: proposed here;
- **[X-Dn]**: needs an owner decision (§15);
- **[EXT]**: external dependency;
- **[DOC]**: stated in a cited project document, not source code;
- **[TI]**: technical inference from the source, not executed.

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
- Add a **verified-trigger rule** (TK-1 for 7.4a, TK-2 for FR-10), with a database evidence snapshot that is re-checked at approval.
- Replace E11 with **E11-F**, which also admits a window that a later regular renewal has passed, but only when that renewal explains `paid_through` exactly (§5.3).
- Add a proposal expiry, wider remedy-detection (E9-F), and a basis field.
- **Everything else is OD-2b unchanged:**
  - two-person proposal and approval;
  - the stored entitlement window;
  - provenance through T-R;
  - the terminal guard T-G;
  - refund and dispute parity;
  - R-D1 expiry;
  - the R-D2 limit;
  - the R-D3 label;
  - no reclassification (OD-2a).

**Not covered** (§3.3):
- E-2 (non-standard rows refunded before redelivery);
- E-3 (regular rows);
- rows already funded by an F-14 redelivery (H2);
- `subscription_ended` resolutions (X-D2);
- **anchor-drift cases** (an anchor change resolved `stored_terms_kept` whose invoice period no longer falls on stored period boundaries). Pack §2.5 calls `stored_terms_kept` plausibly the most realistic F-14 trigger. Most of these cases are therefore **not restorable by this mechanism** and go to staff review, unless the owner approves a stored-period mapping (X-D10; review V-06);
- every case with insufficient evidence.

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
| **E-2** | A non-standard row refunded, partly refunded or disputed (before or after any redelivery) | **Excluded.** E1 (`status = 'paid'`) and E3 refuse it; OD-2b's terminal rules define no treatment for it |
| **E-3** | Regular rows refunded or lost in dispute, then redelivered | Out of scope (F14-Q5) |
| **AD — anchor drift** | TK-1 case whose trigger is an anchor change resolved `stored_terms_kept`, and whose invoice line period does not start on a stored boundary (E5-F) or whose window already contains an allowance created after the drift (E12) | **Not covered** by this design; staff review outside the mechanism. X-D10 |
| **N — genuinely non-standard** | Proration, multiple or missing lines, foreign price, amount or currency not matching the terms of the period | Never restorable (OD-2b E2, E5) |

### 3.2 Historical scope

- "Historical" means any row of class R recorded before a correction of the invoice path (C-a or otherwise) exists, and any later one.
- **[DOC] No production data exists** (CLAUDE.md status: production not authorised). All such rows are in development and test databases. There, OD-2b option A (`admin_adjust_credits`) remains the only usable remedy until R-D4b, and only for rows §9.5 admits (pack §8.5).

### 3.3 What "missed because of the F-14 processing defect" means operationally

A row is in class R only when all of these hold:
1. **The trigger was transient and has cleared**, and the clearing is recorded (TK-1 or TK-2).
2. **The invoice is a regular renewal for the terms of its own period**: one line, the terms' price, no proration, amount and currency as the terms say (E5 plus the Stripe evidence of OD-2b §6.2).
3. **Nothing has funded the window**: E10, E11-F, E12 and E13.

The label `non_standard`, and even the reason code, is never sufficient on its own (safeguard 8).

---

## 4. Trigger verification [NEW]

### 4.1 TK-1 — Stage 7.4a hold (`change_pending`)

**[SRC] How the row arises.** A row carries `change_pending` only if, in the delivery that created it:
- `observe_subscription` returned `held`, which needs an unresolved `subscription_changes` row (3800 lines 1106–1109); or
- step 5 found `app.subscription_change_pending` true under the write lock (3860 lines 298–302).

So some change was unresolved shortly before the **non-standard write**. The observation runs in an earlier transaction than the write (pack §2.5, R-12).

**Hold time `H` (review V-01, V-02).** `payments.created_at` is **not** the hold time:
- when `invoice.payment_failed` was recorded first, `record_payment_failed` inserted the row as `failed` (3800 lines 1247–1270);
- the later paid non-standard write then **updates** that row in place (3800 lines 1218–1226), so `created_at` keeps the failure time (dunning).

`H` is therefore defined as the `created_at` of the payment's **earliest `billing.non_standard_invoice` audit row** (target `payments`, id = the payment). That row is written in the same transaction as the non-standard write (3800 line 1239), and `audit_logs.created_at` defaults to `now()` (0400 line 253).

**One clock domain.** Every TK comparison uses `now()`-based columns only:
- `subscription_changes.detected_at`;
- `subscription_change_resolutions.resolved_at`;
- `audit_logs.created_at`.

`app.now()`-based values (`plan_change_requests.applied_at`, `payments.paid_at`) are never compared with them. In development and test, `app.now()` follows the clock override (0100 lines 72–76).

If no such audit row exists: `TRIGGER_NOT_VERIFIED`.

**Rule TK-1.** All must hold. Failure code: `TRIGGER_NOT_VERIFIED` unless stated.

| # | Check |
|---|---|
| TK-1a | `payments.non_standard_reason = 'change_pending'` |
| TK-1b | **Trigger set.** `C` = the `subscription_changes` rows of the subscription with `detected_at <= H` and either no resolution or `resolved_at > H − Δ`. `C` must be non-empty. Δ is a fixed bound on one webhook delivery's processing time (observation to write) [X-D3; proposed 5 minutes]. A change resolved before `H − Δ` cannot explain the hold, so it is not in `C`. Because `C` contains **every** change that could explain the hold, an excluded outcome on any of them (TK-1c) refuses the case |
| TK-1c | **Every change in `C` is resolved**, with outcome `stripe_reverted` or `stored_terms_kept` (`stored_terms_kept` is allowed only for anchor changes, 3700 lines 423–426). Any `subscription_ended` outcome in `C`: `TRIGGER_EXCLUDED` (X-D2) |
| TK-1d | No change of the subscription is pending now (OD-2b E6, unchanged) |
| TK-1e | **Terms continuity.** No `subscription_terms` row of the subscription has `effective_from` in `(window_start, window_end)`. A plan change inside the window means the period was not a single-terms renewal; it goes to staff review |
| TK-1f | `restoration.trigger_change_ids` stores the ids of `C`, and the evidence snapshot (§4.3) stores each change and resolution row |

**Why not simply "a change existed".** Without the Δ bound, any long-resolved change would satisfy the rule. With it, the evidence matches the only way the code can produce `change_pending`. The R-12 race (a resolution committed between observation and write) is covered: such a resolution falls inside `[H − Δ, H]`.

**`stored_terms_kept` (pack review R-02).** Stripe was not reverted; staff accepted the anchor difference (D76-A) and the stored terms stand. The invoice must still match the stored terms of its period (E5 plus the Stripe evidence). If Stripe's new anchor means the invoice line period does not start on a stored period boundary, the period-index computation would not fit the window. That case is refused: `TERMS_MISMATCH` (E5-F, §5.2). After an anchor drift, the next renewal can also create the stored period whose start lies inside the window (3300 lines 556–583), so E12 refuses as well. **Most `stored_terms_kept` cases are therefore class AD, not class R** (§3.1, X-D10).

### 4.2 TK-2 — plan change accepted after the hold (FR-10 variant)

| # | Check |
|---|---|
| TK-2a | `payments.non_standard_reason = 'price_not_stored_product'` |
| TK-2b | A `plan_change_requests` row of the subscription with `status = 'applied'`, `effective_at <= payments.period_start`, its `billing.plan_change_applied` audit row created after `H` (both `now()`-based; `applied_at` is `app.now()`-based and is not used), and `to_stripe_price_id` equal to the invoice line price in the Stripe evidence |
| TK-2c | `app.subscription_terms_at(subscription, payments.period_start)` is the `subscription_terms` row inserted for that request (`request_id` = the request, `source = 'plan_change'`). The terms used are the accepted plan's, never the current stored value |
| TK-2d | TK-1d and TK-1e apply (no pending change; no further terms change inside the window) |
| TK-2e | The request id is stored in OD-2b's existing `plan_change_request_id` column; the request row is in the snapshot |

**Check order (TK-2):** TK-2a, then TK-2b (`TRIGGER_NOT_VERIFIED`), then TK-2c (`TERMS_MISMATCH`). `stalled`, `withdrawn`, `failed` and `closed` requests do not qualify: the plan was not applied, so the period's terms are the old ones and E5 fails in any case.

FR-10's real-world reachability is unconfirmed (pack §3). TK-2 exists so that a verified case, if one ever occurs, has the same remedy.

### 4.3 Database evidence snapshot [NEW]

At proposal, the function builds `db_evidence` (jsonb) from rows read under the §8.3 locks. **Only immutable evidence is hashed (review V-05):**
- the payment's identity (id, Stripe invoice id, organisation, subscription), `amount_total_minor`, currency, `period_start`, `period_end`, `billing_class`, `non_standard_reason`, `credit_product_id`;
- `H` and the id of the audit row that defines it;
- the trigger rows (`C` with their resolutions, or the plan-change request with its applied audit row);
- the `subscription_terms` row of the period.

Mutable state (`paid_through`, allowances and their counters, later payments, refund and dispute fields) is **not** hashed. Approval re-runs E1–E14 on it under the locks instead. Hashing it would refuse most approvals through routine activity (lazy allocation, consumption, month-end expiry, the next renewal), without adding safety.

It stores `db_evidence_sha256`. At approval, the function rebuilds the snapshot under the same locks and requires an **identical hash**, as OD-2b already requires for the Stripe evidence (`evidence_sha256`). A change to the hashed evidence refuses the approval (`EVIDENCE_CHANGED`), for example a new resolution in `C` or a changed terms row. A change to mutable state refuses it through the re-run check that it breaks:
- a refund or dispute: E3;
- a new 7.4a change: E6;
- a redelivery that funded the window: E12 or E11-F.

Either way the proposal is left for a new decision.

---

## 5. Eligibility deltas to OD-2b §6.1

### 5.1 Table of checks (F-14 basis)

`basis = 'f14'` is a new column [NEW]. OD-2b's original 7.4b-ordering cases keep `basis = 'od2b'` and the Rev. 3.3 rules exactly, unless X-D1 extends E11-F to them.

| # | F-14 rule | Relation to OD-2b |
|---|---|---|
| E1 | Unchanged: `subscription_invoice`, `non_standard`, `status = 'paid'` | Same (excludes E-2) |
| E2-F | Reason ∈ {`change_pending`, `price_not_stored_product`} **and** TK-1 or TK-2 passes | Narrows E2 and adds the trigger rule |
| E3 | Unchanged: no refund, no dispute id, no restricted credits | Same |
| E4 | Unchanged, plus the N10 identity rule (§8.2) | Same |
| E5-F | E5, plus: the invoice line period start equals a stored period boundary, `app.period_bounds(anchor, k).period_start` for some `k`; and the line period end equals the boundary of `k + 1` (monthly) or `k + 12` (annual), matching the terms' interval | Tightens E5 (anchor drift, annual length) |
| E6 | Unchanged | Same |
| E7 | Unchanged | Same |
| E8 | Unchanged: 120 days after `paid_at` (R-D2), checked at proposal **and** approval | Same |
| E9-F | E9, plus: no `admin_adjustment` ledger entry of the organisation whose idempotency key or reason contains the payment id or the Stripe invoice id | Widens E9 (best effort: `reason` is free text, 0400 line 228). Staff also confirm the option-A history in the evidence step |
| E10 | Unchanged | Same |
| **E11-F** | §5.3 | **Replaces E11 for `basis = 'f14'`** |
| E12 | Unchanged: no allowance of the subscription with `period_start` in the window, in any status | Same (excludes H2) |
| E13 | Unchanged | Same |
| E14 [NEW] | The proposal has not expired (§6, X-D4) | New |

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
- (b) the interval `[window_end, paid_through)` is covered **exactly and without gaps** by a chain of **explaining periods**, each starting where the previous one ends (the first at `window_end`, the last ending at `paid_through`). An explaining period is either:
  - a **regular** payment of the subscription with status `paid`, `partially_refunded` or `disputed`; or
  - the window of an **`approved`, non-terminal** restoration of the subscription (review V-04: two consecutive held renewals can then be restored in either order).

  That is, `paid_through` beyond the window is fully explained by later regular renewals or approved restorations, with no gap (review V-03).

**Otherwise:** `ENTITLEMENT_OVERLAP`. The case goes to staff review outside the mechanism. Examples:
- a later renewal was refunded and `paid_through` truncated to a time inside or after the window;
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
- **Annual windows rarely reach (b).** A later annual renewal comes 12 months after `window_start`, beyond the 120-day R-D2 limit. If a plan change at the annual boundary produced a monthly invoice earlier, OD-2b §7A.4 already shows that it starts at `window_end`.

---

## 6. Workflow [NEW where marked]

| Step | Actor and layer | What happens | Enforcement |
|---|---|---|---|
| 1. Evidence collection | Staff A, server helper | `collectRestorationEvidence` (OD-2b §6.2, read-only Stripe `retrieveInvoice`; `livemode` false until live is authorised), **plus** a read-only call to `public.f14_restoration_candidate(p_payment)` [NEW] that returns the TK result, the windows and the DB snapshot preview | Server: staff session, platform admin, `aal2` (N10). DB: `service_role` only |
| 2. Eligibility validation | DB | `propose_allowance_restoration(..., p_basis => 'f14')` runs E1–E14 (F-14 set) under the §8.3 locks | DB functions; the UI is not trusted |
| 3. Proposal | Staff A | Inserts `proposed` with: window, `planned_periods`, `credits_per_period`, `expiry_rule`, `basis`, `trigger_kind` (`tk1_7_4a` / `tk2_plan_change`), `trigger_change_ids`, `plan_change_request_id`, both evidence hashes and `expires_at` [NEW]. **Grants nothing.** Audit `billing.allowance_restoration_proposed` (adds basis and trigger) | Idempotency key unique; partial unique index on `payment_id` (one live restoration) |
| 4. Second-person approval | Staff B | `approve_allowance_restoration` | DB: `p_admin <> proposed_by` (OD-2b) and, [NEW], `p_admin` not the resolver of any change in `trigger_change_ids` (X-D5; segregation recommended). Server: separate authenticated `aal2` session |
| 5. Revalidation | DB, inside step 4 | Re-runs E1–E14, re-collects the Stripe evidence (same hash), rebuilds `db_evidence` (same hash), and recomputes periods (⊆ `planned_periods`) under the locks | Any difference raises; nothing written |
| 6. Atomic restoration and audit | DB, same transaction | OD-2b §8 steps (1)–(4), with the §5.3 `paid_through` delta. Started periods inserted; T-A lots; T-R links (`restored`); ledger `subscription_allocation` key `restore:<restoration_id>:<k>`; audits `billing.allowance_restoration_approved` and `credit.allowance_restored` (adds basis and trigger ids) | One transaction under the balance lock |
| 7. Customer-visible record | App | Credits page and ledger show "Restored allowance" with expiry (R-D3; wording D30). No e-mail (D78, OD-3) | Existing RLS: organisation admins read their restorations |
| 8. Reconciliation and monitoring | Daily read-only jobs | OD-2b §12 reports, plus: F-14 candidates not yet proposed and older than 30 days (from the pack's detection probe, if F14-Q4 is approved); proposals near expiry; `LINK_DRIFT`; terminal windows | Read-only (D54 pattern); staff alerts |

**Expiry of proposals [NEW, X-D4] (one mechanism; review V-07).**
- **Scope.** `expires_at` is set only on `basis = 'f14'` rows: `proposed_at + 14 days` (proposed), never later than the R-D2 limit. It stays null on `od2b` rows, whose R-D4a behaviour is unchanged unless X-D4 extends it.
- **Approval** after `expires_at` fails with `PROPOSAL_EXPIRED` (E14).
- **New proposal for the same payment.** If the live row is an expired `f14` proposal, `propose_allowance_restoration` closes it **in the same transaction** with the transition `proposed → cancelled`, actor `system` (a new, guarded transition; `decided_by` null, `decision_note = 'expired'`, audit `billing.allowance_restoration_expired`). It then inserts the new proposal with fresh evidence. No sweep is needed.
- **Why not an index predicate.** PostgreSQL index predicates may use only immutable functions, and `now()` is not immutable. The partial unique index therefore keeps the OD-2b predicate (`status in ('proposed','approved')`).
- The OD-2b §5.2 guard needs this one extra transition (system cancellation of an expired `f14` proposal); it is listed in §8.1.

**Rejection and cancellation:** unchanged (OD-2b §8).

---

## 7. Annual subscriptions (R-01)

**The case.** A held legacy annual renewal (£18, 5 credits a month) leaves 12 monthly allowances (60 credits) unfunded. Nothing else moves `paid_through` until the next annual renewal (pack review R-01).

**How the extension restores them (OD-2b §7A.4, unchanged mechanism):**
1. **Window.** Twelve monthly indices from the stored anchor, exactly `[payment.period_start, payment.period_end)`. E5-F checks that the line spans 12 periods.
2. **Approval.**
   - Inserts the allowances of the indices that have **started**: at most about 4, given R-D2's 120 days.
   - **Ended** ones are restored only under R-D1 (ii), with `expires_at = now() + one allowance period` and `expiry_rule = 'extended'` (subject to A7).
   - The current one gets the normal expiry.
3. **Later months.**
   - `paid_through := greatest(paid_through, window_end)`.
   - The remaining indices are created by **normal lazy allocation** in their own month, at normal expiry. T-R links them (`allocated`).
   - No later month is created at approval. **No month is created twice:** unique `(subscription_id, period_index)`, E12, and the restore ledger key.
4. **No extension beyond the window.**
   - `window_end` is immutable, and approval never sets `paid_through` past `window_end` (the `greatest` only keeps a larger value already explained by later regular payments, E11-F).
   - Months after `window_end` need their own payment.
5. **Terminal control.** A full refund or lost dispute of the annual payment:
   - voids or removes every linked month (OD-2b §9.1);
   - sets `terminal_state`;
   - from then on T-G blocks every later month of the window, whatever `paid_through` says (OD-2b §7A.5).

   Nothing bypasses this.
6. **Open owner and accounting points, not decided here:**
   - several ended months restored at once with extended expiry (R-D1 (ii) is approved subject to A7, plus A3 for annual recognition);
   - R-D2 is **approved** at 120 days. Historical annual cases discovered later than that go to staff review outside the mechanism. Whether historical F-14 cases deserve a different limit is X-D7.

---

## 8. Database and migration design (proposal; no migration created)

### 8.1 Reuse versus new objects

| Object | Change [NEW] |
|---|---|
| `public.allowance_restorations` (OD-2b §5.1) | New columns:<br>• `basis` text not null default `'od2b'`, check in (`od2b`, `f14`);<br>• `trigger_kind` text null, check in (`tk1_7_4a`, `tk2_plan_change`), required when `basis = 'f14'`;<br>• `trigger_change_ids` uuid[] null, non-empty iff `tk1`;<br>• `db_evidence` jsonb and `db_evidence_sha256` text, not null when `basis = 'f14'`;<br>• `expires_at` timestamptz, null on `od2b` rows and not null on `f14` rows.<br>The §5.2 guard gains one transition: `proposed → cancelled` by `system` for an expired `f14` row (decided_by null). All new columns are immutable under the OD-2b §5.2 guard. `plan_change_request_id` is reused for TK-2 |
| `public.allowance_restoration_items` | None |
| Triggers T-R, T-G | None. They act per window, whatever the basis |
| `propose_allowance_restoration` | New parameter `p_basis` (default `'od2b'`). The F-14 branch runs §4–§5 |
| `approve_allowance_restoration` | Runs E14, the DB evidence re-hash, the X-D5 segregation check, and the `greatest` `paid_through` delta (§5.3) |
| `public.f14_restoration_candidate(p_payment)` | Read-only, `stable`, `service_role` only. Returns the TK result, the window, the E-check results and the snapshot preview; writes nothing |
| Refund and dispute blocks (OD-2b §9.1, §9.2), `set_restoration_terminal`, `assert_restoration_links` | None |
| `allocate_current_allowance`, `ensure_allowance_locked`, `record_invoice_paid`, `record_subscription_invoice_paid`, the classifier, the webhook | **None.** The extension adds nothing to the invoice path |

### 8.2 Two-person approval and N10

**In the database:**
- `decided_by <> proposed_by` (OD-2b table check, plus the function check);
- the X-D5 resolver check;
- both functions require a platform admin.

**In the service layer:**
- staff tooling calls the functions only from a server action;
- the action reads the staff user from the authenticated session, requires `aal2` and platform-admin membership, and never accepts an administrator id from the request body.

**N10 (production blocker).** Today, `app.is_platform_admin(p_admin)` trusts the id passed by `service_role` and checks no MFA [SRC 0200; OD-2b §3, §12]. Before production, both functions must derive the administrator from the database session, with an `aal2` assurance claim, through the N10 mechanism. Until then: development and test only.

**X-D5 depends on N10 too (review V-08).** `subscription_change_resolutions.resolved_by` is also a caller-supplied id (`resolve_subscription_change`, 3700 lines 401–441), as is the staff id of `resolve_stalled_plan_change`. Segregation is meaningful only once N10 covers those functions as well.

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
| Approval vs redelivery of the invoice (no C-a) | Redelivery first: it funds the window, so E12 (and E11-F) fail and the approval is refused (`EVIDENCE_CHANGED` or `ENTITLEMENT_OVERLAP`); the row becomes H2. Approval first: the redelivery finds `paid_through >= window_end` and the window allowance existing, so nothing more |
| Approval vs a new 7.4a change | E6 refuses |
| Approval vs refund or dispute | OD-2b §10.3: E3 refuses, or §9.1 applies after approval |
| Two approvals, or approval vs reject or cancel | Restoration row lock; first wins |
| Approval vs a later renewal being paid | Serialised. If the renewal commits first, the approval re-runs E11-F on the new `paid_through`; under (b) it can still pass. The hashed evidence is unaffected (§4.3) |

### 8.4 RLS, grants and audit

- RLS and grants as OD-2b §5.3: organisation admins read; no customer writes; functions `service_role` only.
- Audits as OD-2b §12, with `basis`, `trigger_kind`, `trigger_change_ids` and both hashes added to the payload.
- New audit `billing.allowance_restoration_expired` (sweep, if implemented that way).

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
  - **Existing rollbacks do not protect 3900 explicitly.** The 3800 rollback recreates `record_charge_refund` and `record_dispute` without checking their current bodies (`supabase/rollback/20261217003800_plan_changes.down.sql` lines 332, 382). Its guard (line 35) looks only at plan-change requests and plan-change terms, which a database with only TK-1 restorations does not have.
  - The 3860 → 3850 → 3800 chain contains no 3900 check (3860 down lines 14–47). The only protection today is incidental: dropping `subscription_terms` fails on OD-2b's foreign keys.
  - The 3700 rollback recreates `void_allowance_for_refund`, `dispute_hold` and `dispute_release` (3700 down lines 62, 105, 157). Only its "non-standard payments exist" data guard (line 25) protects them.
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

- **E-2 excluded** (E1, E3). A refund or dispute **before approval** changes the DB evidence hash and fails E3. Approval is refused.
- **After approval,** F-14 restorations are ordinary OD-2b restorations for refund and dispute purposes. The basis does not change any refund or dispute path.

### 10.3 Consequence of E11-F, recorded and not decided

Under E11-F (b), a restored monthly payment `P1` precedes a later regular payment `P2` whose period has started. A full refund or lost dispute of `P1` then runs the regular truncation `paid_through := least(paid_through, greatest(now(), P1.period_start))` (OD-2b §9.1) [SRC 3700 lines 543–544]:
- `paid_through` becomes `now()`, which is inside `P2`'s period;
- `P2`'s current allowance is **not** voided (it is not linked to `P1`);
- but no further allocation follows until another payment extends `paid_through`;
- `app.entitled_subscription` returns nothing for the rest of `P2`'s period (0600 lines 85–93), so the credits summary shows the organisation as **not subscribed** (3300 line 813), although `P2` is paid.

This is the existing **O-2** behaviour (OD-2b §9.3), now reachable in a common restoration case. It is **not** changed here. Owner decision X-D9 and accountant question AX-4.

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
| 2 | Proposal and separate approval by two authorised people | §6 steps 3–4; §8.2 (DB and service layer); N10 before production |
| 3 | Idempotent and concurrency-safe | §8.3; OD-2b §10.3 |
| 4 | No silent rewriting of payments | §10.1; OD-2a; the payment row is never written |
| 5 | No automatic restoration | Staff-initiated only; no job proposes or approves; the monitoring is read-only |
| 6 | Expiry, consumption, refund, dispute, ledger and audit controls effective | §10; D59/D60 unchanged; OD-2b T-G/T-R/§9 |
| 7 | Restored allowance linked to payment and period | `payment_id` and window on the restoration; item rows per allowance (T-R) |
| 8 | Not eligible merely because `non_standard` | §3.3; E2-F with TK-1/TK-2; E5-F; E10–E12 |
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
| X-6 | R-12 race: resolution committed between observation and write (inside Δ) | Eligible |
| X-6b | Only changes resolved before `created_at − Δ` | `TRIGGER_NOT_VERIFIED` |
| X-7 | `subscription_ended` in the trigger set | `TRIGGER_EXCLUDED` |
| X-8 | TK-2: request `applied` after the hold, terms row matches | Eligible; `plan_change_request_id` set |
| X-8b | TK-2 with a `stalled` request | `TRIGGER_NOT_VERIFIED` / `TERMS_MISMATCH` |
| X-9 | Ineligible non-standard reasons (`proration`, `multiple_or_missing_lines`, `amount_mismatch`, `currency_mismatch`, foreign price) | `NOT_ELIGIBLE` |
| X-10 | Insufficient evidence: Stripe invoice differs, missing trigger rows, terms gap | Refused; nothing written |
| X-11 | Full refund before proposal; partial refund; dispute open, won, lost before proposal (E-2) | `REFUND_OR_DISPUTE` / `NOT_ELIGIBLE` |
| X-12 | Refund or lost dispute committing between proposal and approval; and racing approval (both commit orders) | `EVIDENCE_CHANGED`/E3, or post-approval §9.1 with `terminal_state` |
| X-13 | Duplicate proposal (same key; different key) | Same row / `ALREADY_PROPOSED` |
| X-14 | Duplicate approval; concurrent approvals | One grant; `duplicate` |
| X-15 | Restoration already exists; overlapping window; H2 (allowance already in window) | `ENTITLEMENT_OVERLAP` |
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
| X-27 | DB evidence changed between proposal and approval (new 7.4a change, later renewal, `paid_through` moved) | `EVIDENCE_CHANGED` |
| X-28 | Migration pre/postconditions; rollback refused with any restoration row (either basis); allowed before first use | As stated |
| X-29 | Invoice path unchanged: request counts 8 and 7; O-T6 differential zero differences | Unchanged |
| X-30 | E11-F (b) negative cases: later renewal refunded; `paid_through` explained by no payment; a gap between the window and the next explaining period; a later held renewal not yet restored | `ENTITLEMENT_OVERLAP` |
| X-31 | O-2 consequence (§10.3): refund of a restored P1 after P2 started | Documents the behaviour under X-D9, including `subscribed = false` in the credits summary |
| X-32 | Annual held invoice whose line does not span 12 periods | `TERMS_MISMATCH` |
| X-33 | Dunning: `invoice.payment_failed` recorded first, the change detected later, then paid non-standard (`change_pending`) | `H` from the audit row; eligible (review V-01) |
| X-33b | Dunning with an earlier change X (`stripe_reverted`) and the causing change Y (`subscription_ended`) | `TRIGGER_EXCLUDED` (Y is in `C`) |
| X-34 | Two consecutive held monthly renewals P1, P2: restore P1 then P2; and P2 then P1 | Both orders succeed; no gap or duplicate (review V-04) |
| X-35 | Anchor drift after `stored_terms_kept`: off-boundary line; and an allowance created in the window after the drift | `TERMS_MISMATCH` / `ENTITLEMENT_OVERLAP` (class AD) |
| X-36 | Test clock override active: the TK comparisons use only `now()`-based columns | Same result with and without the override (review V-02) |
| X-37 | Expired `f14` proposal, then a new proposal for the same payment | Old row `cancelled` by `system` in the same transaction; new row live; `od2b` rows never expire |

---

## 15. Owner decisions arising (none is decided here)

| ID | Decision | Recommendation |
|---|---|---|
| **X-D0** | Approve this extension specification as a design only (as R-D4a was for OD-2b). It authorises no implementation | After the fresh-context review and any independent review the owner requires |
| **X-D1** | E11-F (§5.3) replaces E11 for F-14 cases. Should it also apply to OD-2b's own (`basis = 'od2b'`) cases, which have the same latent limitation? | Yes for both, because the reason is identical; otherwise most monthly OD-2b cases after the next renewal are unrestorable |
| **X-D2** | Changes resolved `subscription_ended` | Exclude; staff review outside the mechanism |
| **X-D3** | Δ, the bound for TK-1b | 5 minutes (one webhook delivery is bounded by the route's `maxDuration = 30` s, `app/api/stripe/webhook/route.ts` line 4, and the reconciliation batch, which also runs `applyInvoicePaid` (`lib/payments/webhook.ts` line 956), runs under the jobs route's `maxDuration = 60` s, `app/api/jobs/run/route.ts` line 9, so this leaves a wide margin) |
| **X-D4** | Proposal expiry (`f14` rows only; whether `od2b` rows should expire too) | 14 days, never past the R-D2 limit; `od2b` unchanged unless decided |
| **X-D5** | Segregation: the approver may not be the administrator who resolved a trigger change | Yes |
| **X-D6** | H2 rows (already funded by an F-14 redelivery, unlinked from refund and dispute processing) | Separate decision. Not addressed by F14-Q3. The detection probe (F14-Q4) would list them |
| **X-D7** | Historical F-14 cases older than R-D2's 120 days | Keep R-D2: staff review outside the mechanism. Any different limit is a new decision |
| **X-D8** | Migration placement | Fold into 3900 at R-D4b |
| **X-D9** | O-2 reachability under E11-F (§10.3) | Separate decision with O-2; accountant AX-4 |
| **X-D10** | Anchor-drift cases (class AD; `stored_terms_kept`), probably the most common F-14 trigger: staff review outside the mechanism, or a separately specified mapping from Stripe's drifted periods to stored periods | Staff review for now; a mapping only under a new specification |

**Still required, unchanged:** R-D4b, N10 (including the resolve functions, §8.2), A1–A8 and AX-1 to AX-7, D30, D78, F14-Q1, Q2 and Q4–Q10.

---

## 16. Boundaries

This document was produced by read-only inspection. No application code, SQL, migration (3900 or any other), rollback, test, database, Stripe object, hosted service, deployment, switch, customer e-mail or paid service was touched. No allowance was restored.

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
