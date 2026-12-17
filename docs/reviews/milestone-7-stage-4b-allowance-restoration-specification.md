# Milestone 7, Stage 7.4b — allowance restoration (OD-2b option B): technical specification

**Status: SPECIFICATION — AWAITING INDEPENDENT REVIEW AND OWNER APPROVAL.** Implementation is **not authorised**. No code, migration, database, Stripe object, switch or infrastructure was changed to produce this document.

| Item | Value |
|---|---|
| Origin | Owner decisions of 2026-12-17: OD-2a (historical payments are never rewritten or automatically reclassified) and OD-2b (option B: dedicated allowance restoration, separate specification; option A, the purchased-credit adjustment, in development and test mode only) |
| Depends on | Stage 7.4b specification (`docs/reviews/milestone-7-stage-4b-technical-specification.md`), especially §9.5 and the terms history `subscription_terms` (migration 3800) |
| Proposed migration | `20261217003900_allowance_restoration.sql` (after 3800), with a guarded rollback |

**Evidence markers:**
- **[SRC]**: verified in the source at `eb90bbc`;
- **[NEW]**: proposed here;
- **[R-Dn]**: needs owner approval (§16);
- **[EXT]**: external dependency.

---

## 1. Summary

Rarely, a subscription renewal invoice that should have been regular is recorded as **non-standard**. Stage 7.4b makes this unlikely through acceptance before classification, classification by period and the 24-hour retry window. A non-standard invoice grants no credits, and by OD-2a it is never reclassified.

This specification gives staff a dedicated, audited way to **restore the missed subscription allowance itself**. The restored credits are allowance credits:
- they are consumed first (D59);
- they expire like an allowance (D60, `credit_rollover`);
- they are voided by a full refund (D6) and held or removed by a dispute (D8) of that same payment, exactly as if the invoice had been regular.

Nothing is rewritten:
- the payment keeps `billing_class = 'non_standard'`;
- the ledger, credit lots and audit log are append-only;
- the restoration is a new, linked record.

**Controls:**
- **Four-eyes:** proposal and approval are two separate database calls by two different platform administrators.
- **N10:** the identity and MFA requirement stays a production blocker.

**Size:**
- two append-only tables;
- four functions;
- one predicate-level change in each of three 7.4a-guarded refund/dispute functions;
- one read-only server helper that collects Stripe evidence.

No new ledger type, credit source or lot source is introduced.

---

## 2. Approved inputs and scope

| Input | Effect here |
|---|---|
| OD-2a (approved) | The payment row, its class, amounts and Stripe references are never changed |
| OD-2b option B (approved) | This mechanism; production remedy |
| OD-2b option A (approved for development and test only) | `admin_adjust_credits` keyed `od2:<payment>:<period>` (Stage 7.4b spec §9.5) remains usable in development and test only. A payment remedied that way cannot also be restored (§6, check E9) |
| P1–P13, D59, D60, D6, D8, D76-A, 7.4a, F-7.4b-01/02 | Unchanged |

**Out of scope:**
- restoring anything for genuinely non-standard invoices (proration, multiple lines, a foreign price);
- pack purchases;
- signup credits;
- an admin user interface (the Platform Admin Console is a later milestone; §12);
- customer e-mail (D78).

---

## 3. Existing behaviour relevant to this design [SRC]

| Fact | Source |
|---|---|
| An allowance is a `subscription_allowances` row: unique `(subscription_id, period_index)`, with `granted`, `consumed`, `held`, `expired`, `restricted`, `status` and `expires_at` (`expires_at >= period_end`) | 0400, 1800, 3300 |
| A credit lot (`credit_grants`, source `subscription`) is created and kept in step **only** by trigger T-A `app.lot_sync_allowance` on insert or update of an allowance | 3100, 3300 |
| A normal grant inserts the allowance and writes ledger type `subscription_allocation`, source `subscription`, with `allowance_id` and key `alloc:<sub>:<k>` | `app.allocate_current_allowance` (3300) |
| Expiry: `app.expire_allowances` expires any active allowance with `expires_at <= now()` under the balance lock | 3300 |
| Consumption: soonest-expiring first across allowances and signup credits, purchased credits last (D59) | `app.hold_credit` (3300) |
| A full refund of a **regular** invoice: `void_allowance_for_refund` truncates `paid_through` and voids the active allowances whose `period_start` lies in the payment period. A **non-standard** invoice voids nothing | 3700 lines 514–563 |
| A dispute of a **regular** invoice holds (`restricted`) the unused allowance of that period, releases it if won and removes it if lost. **Non-standard**: nothing is held | `app.dispute_hold` / `app.dispute_release` (3700) |
| A lost dispute also records a full refund | `record_dispute` → `record_charge_refund` (1800) |
| Refund and dispute functions take `app.lock_balance(org)` first | 1700 lines 367, 420; 1800 lines 203, 424 |
| `app.is_platform_admin(p_user)` checks `platform_admins` only; caller identity and MFA are not verified (N10) | 0200 |
| A non-standard payment carries `non_standard_reason` ∈ {`proration`, `change_pending`, `multiple_or_missing_lines`, `price_not_stored_product`, `currency_mismatch`, `amount_mismatch`} | 3700; `lib/payments/webhook.ts` |

---

## 4. Design overview [NEW]

```
staff A: collect Stripe evidence (read-only) ─▶ propose_allowance_restoration ─▶ restoration 'proposed' (computed plan, no credit)
staff B (≠ A): approve_allowance_restoration ─▶ re-checks everything under locks ─▶ inserts allowances + ledger (T-A creates lots)
                                                                                 └▶ restoration 'approved', items recorded, paid_through extended
staff B or A: reject / cancel ─▶ 'rejected' / 'cancelled' (no credit)
later full refund / dispute of that payment ─▶ restored allowances voided / held / removed exactly as for a regular invoice (§9)
```

---

## 5. Data model

### 5.1 `public.allowance_restorations`

| Column | Notes |
|---|---|
| `id` uuid PK; `organisation_id`, `subscription_id` | composite FK to `subscriptions (id, organisation_id)` |
| `payment_id` uuid not null → `payments(id)` | the non-standard invoice payment |
| `plan_change_request_id` uuid null → `plan_change_requests(id)` | the related request, when there is one (evidence only) |
| `terms_id` uuid not null → `subscription_terms(id)` | the terms in force for the payment's period (`app.subscription_terms_at`) |
| `stripe_evidence` jsonb not null | read-only snapshot (§6.2): invoice id, status, line count, line price, proration flags, line period, amount, currency, retrieval time |
| `evidence_sha256` text not null | hash of the canonical evidence JSON |
| `planned_periods` int[] not null | period indices computed at proposal |
| `credits_per_period` int not null > 0 | from `terms_id` |
| `expiry_rule` text not null | `normal` \| `extended` (R-D1) |
| `status` text not null | `proposed` \| `approved` \| `rejected` \| `cancelled` |
| `reason` text not null | 10–1000 characters |
| `proposed_by`, `proposed_at`, `decided_by`, `decided_at`, `decision_note` | `decided_by` ≠ `proposed_by` (check constraint) |
| `previous_paid_through`, `new_paid_through` | set at approval |
| `idempotency_key` text not null **unique** | the proposer's key |

**Constraints:**
- `unique (payment_id) where status in ('proposed','approved')`: one live restoration per payment;
- `check (decided_by is null or decided_by <> proposed_by)`;
- FK indexes on all FK leading columns.

### 5.2 `public.allowance_restoration_items`

| Column | Notes |
|---|---|
| `restoration_id` uuid → `allowance_restorations(id)` | |
| `allowance_id` uuid **unique** → `subscription_allowances(id)` | one allowance belongs to at most one restoration |
| `period_index`, `granted`, `expires_at` | copies for audit |

- Primary key: `(restoration_id, period_index)`.
- Written only by `approve_allowance_restoration`, in the same transaction as the allowance insert.

### 5.3 Protection

- Both tables are **append-only**: update and delete are refused (`app.reject_mutation`, `app.reject_truncate`).
- The one exception is a guard-trigger-checked update of `allowance_restorations`: `status` changes `proposed → approved | rejected | cancelled` once, with `decided_*` and `*_paid_through` set once. Every other column is immutable.
- **RLS:** `select` for `app.has_org_role(organisation_id, 'admin')`, as `subscription_changes`; no customer write grants.
- **Grants:** functions are executable by `service_role` only (SEC-L5 pattern).
- **Retention:** financial records, as `payments` (T-series [EXT]). Nothing is deleted.

---

## 6. Eligibility

### 6.1 Database-enforced checks (in both propose and approve; all must pass)

| # | Check | Code if failed |
|---|---|---|
| E1 | Payment exists, `kind = 'subscription_invoice'`, `billing_class = 'non_standard'`, `status = 'paid'` | `NOT_ELIGIBLE` |
| E2 | `non_standard_reason` ∈ {`change_pending`, `price_not_stored_product`, `amount_mismatch`, `currency_mismatch`} (reasons that an ordering error can cause). Never `proration` or `multiple_or_missing_lines` | `NOT_ELIGIBLE` |
| E3 | `amount_refunded_minor = 0`, `stripe_dispute_id is null`, `credits_restricted = 0` (no refund or dispute of any kind) | `REFUND_OR_DISPUTE` |
| E4 | The payment's organisation and subscription match the restoration's; the actor is a platform admin | `FORBIDDEN` |
| E5 | `terms := app.subscription_terms_at(subscription, payment.period_start)`. The terms product equals `payment.credit_product_id`, and the product's amount and currency equal `amount_total_minor` and `currency` (tax off; with tax on, the subtotal rule of `classifyInvoice` applies) | `TERMS_MISMATCH` |
| E6 | No unresolved Stage 7.4a change for the subscription (`app.subscription_change_pending` false); same rule as `record_invoice_paid` | `CHANGE_PENDING` |
| E7 | At least one period is eligible under §7 | `NOTHING_TO_RESTORE` |
| E8 | The payment is within the restoration time limit (R-D2) | `TOO_LATE` |
| E9 | No option-A adjustment exists for this payment (no ledger key beginning `od2:<payment_id>:`) | `ALREADY_REMEDIED` |

### 6.2 Stripe evidence (server helper, read-only, before propose)

`collectRestorationEvidence(paymentId)` retrieves the invoice by `stripe_invoice_id`. It requires:
- `livemode === false` unless live payments are later authorised;
- `status = 'paid'`;
- exactly one line;
- that line's price equal to the terms product's Stripe price;
- no proration on the line;
- line period start equal to `payments.period_start`;
- total and currency equal to the payment row.

Any difference: no proposal. The evidence and its hash are stored, and approval re-collects the evidence and requires the **same hash**. It makes no Stripe write.

---

## 7. Entitlement calculation

- **Periods:** every monthly allowance index `k` from the stored `billing_cycle_anchor` (`app.period_index_at` / `app.period_bounds`, unchanged calendar) such that:
  - `period_start` lies in `[payment.period_start, payment.period_end)`;
  - `period_start <= now()` (the period has started; later periods are handled by the normal path after `paid_through` is extended);
  - `period_start >= subscription.entitlement_start`;
  - **no** `subscription_allowances` row exists for `(subscription_id, k)`.
- **Quantity per period:** `terms.credits_per_period` (the terms of the payment's period, never the current stored value).
- **Expiry per period:**
  - **current period** (`period_end > now()`): the normal rule, i.e. `period_end`, or the next period's end when `credit_rollover` is on, exactly as `allocate_current_allowance`;
  - **ended period** (`period_end <= now()`): an allowance with `expires_at <= now()` would expire immediately, so the owner chooses **R-D1**:
    - (i) no restoration for ended periods;
    - (ii) restore with `expires_at = now() + one allowance period`, measured as the length of that period's bounds, recorded as `expiry_rule = 'extended'`.

---

## 8. Functions (all `security definer`, `search_path = ''`, `service_role` only)

| Function | Effect | Notes |
|---|---|---|
| `public.propose_allowance_restoration(p_payment, p_admin, p_evidence jsonb, p_evidence_sha256, p_reason, p_key)` → `{restoration_id, planned_periods, credits_per_period, duplicate}` | Runs E1–E9, computes §7 and inserts `proposed`. **Grants nothing** | Same `p_key` returns the existing row. A second live restoration for the payment → `ALREADY_PROPOSED`. Audit `billing.allowance_restoration_proposed` |
| `public.approve_allowance_restoration(p_restoration, p_admin, p_evidence_sha256, p_note)` → `{restored_periods, credits, duplicate}` | Under locks (§10.3): re-runs E1–E9 and §7. Requires `p_admin ≠ proposed_by`, the same evidence hash, and the recomputed periods ⊆ `planned_periods`. For each period: insert the allowance (T-A creates the lot); write ledger `subscription_allocation`, source `subscription`, key `restore:<restoration_id>:<k>`, `allowance_id`, `p_payment => payment_id`, reason; insert the item. Then `paid_through := greatest(paid_through, payment.period_end)` (recording previous and new values), `refresh_allowance_cache`, status `approved` | Already `approved` → `duplicate`. Any failed re-check → raise; nothing is written. Audit `billing.allowance_restoration_approved` and `credit.allowance_restored` |
| `public.reject_allowance_restoration(p_restoration, p_admin, p_note)` | `proposed → rejected` | `p_admin ≠ proposed_by`; note required |
| `public.cancel_allowance_restoration(p_restoration, p_admin, p_note)` | `proposed → cancelled` | Proposer or another admin |
| `app.restored_allowance_ids(p_payment)` | Returns the item allowance ids of the approved restoration | Used by §9 |

**Why `paid_through` is extended.** `record_invoice_paid` would have extended it for a regular invoice. It makes later periods of the same payment (for example, a legacy annual payment) grant normally through `allocate_current_allowance`. The payment row itself is not touched (OD-2a).

---

## 9. Refund and dispute relationships (D6, D8)

**Requirement (OD-2b B):** restored allowances follow the payment's refund and dispute exactly as the allowances of a regular invoice do.

**Change [NEW].** In each of the three 7.4a non-standard branches, the early return applies only when the payment has **no approved restoration**:
- `void_allowance_for_refund`;
- `app.dispute_hold`;
- `app.dispute_release`.

When it has one, the function runs its **existing regular per-allowance steps**, restricted to `app.restored_allowance_ids(payment)` instead of "allowances whose period start lies in the payment period":

| Event | Effect on restored allowances |
|---|---|
| Full refund (D6), including a lost dispute's refund | Unused credits voided (ledger `subscription_expiry`, key `<refund key>:<allowance>`), status `voided`; `paid_through := least(paid_through, greatest(now(), payment.period_start))` — the regular rule |
| Partial refund | Unchanged existing behaviour: `partially_refunded` plus staff review; nothing voided |
| Dispute opened (D8) | Unused credits restricted (held) |
| Dispute won | Released |
| Dispute lost | Removed (then the full-refund path above) |

**Why only restored ids.** Allowances of the same period range granted by another (regular) payment are never touched by this payment's refund or dispute.

**Static tests:**
- **S-R1:** the bodies of the three functions equal their 7.4b (3800) bodies except the marked restoration block.
- **S-R2:** the regular branch is unchanged byte for byte.

---

## 10. Credit and billing integrity

### 10.1 Invariants preserved

| Protected item | How |
|---|---|
| No new credit source | Restored credits are ordinary allowance credits: same table, same lot source (`subscription`), same ledger type (`subscription_allocation`) |
| Lots only via triggers; LOT_DRIFT | Allowances inserted and updated only through the normal table, so T-A keeps the lots in step; the ledger entry carries `allowance_id` as for a normal grant |
| No double grant | Allowance unique key `(subscription_id, period_index)`; unique `allowance_id` in items; one live restoration per payment; ledger key `restore:<id>:<k>` unique; E9 excludes option-A remedied payments |
| No credit before payment | Only for a payment with `status = 'paid'` and no refund or dispute |
| D59, D60, rollover | Consumption and expiry functions unchanged; expiry per §7 |
| Payment history | Never changed (OD-2a); `payments_non_standard_grants_nothing` still holds, because the payment's own `credits_granted` stays 0 and the credits are linked through the restoration |
| 7.4a holds | Refused while a 7.4a change is pending (E6) |

### 10.2 Constraint check

The constraint `payments_non_standard_grants_nothing` (3700) is preserved because restored credits are recorded on allowances and restoration items, not on `payments.credits_granted`. Test **I-6** proves it.

### 10.3 Lock order

1. `app.lock_balance(org)`;
2. `subscriptions` row `FOR UPDATE`;
3. `payments` row `FOR UPDATE`;
4. `allowance_restorations` row `FOR UPDATE`.

Refund and dispute functions take the balance lock first [SRC], so a refund or dispute arriving during approval is serialised: either it runs first and E3 fails the approval, or it runs after and §9 applies to the restored allowances.

---

## 11. Accounting [EXT]

- Restored credits are allowance credits for the paid period, so they follow the same treatment as normal allowances: A1 (recognition), A2 (voucher), A7 (breakage on expiry).
- **R-D1 (ii)** creates allowance credits that expire after the original period. The accountant should confirm the treatment (add to A7).
- No new invoice, credit note or payment is created.

---

## 12. Security, audit and operations

**Authority:**
- two **distinct** platform administrators (proposer ≠ approver), enforced in the database;
- the functions are `service_role` only and are called from server-side staff tooling (a CLI script or admin server action); there is no customer-facing path.

**N10 (production blocker):**
- `app.is_platform_admin` trusts the supplied user id and does not check MFA.
- Before production, both functions must take the administrator identity from the authenticated session, with `aal2`, through the mechanism N10 introduces.
- **Until N10 is closed this mechanism is development and test only.**

**Audit:**
- `billing.allowance_restoration_proposed`, `…_approved`, `…_rejected`, `…_cancelled`, `credit.allowance_restored`;
- each includes payment id, Stripe invoice id, periods, credits, expiry rule, terms id, evidence hash and both administrators;
- `audit_logs` is append-only.

**Monitoring:** a daily read-only count of `proposed` restorations older than 7 days raises a staff alert.

**Runbook:** add a section to `docs/operations/jobs.md` at implementation.

---

## 13. Customer experience and notification

- The credits page and ledger show the restored allowance as a normal monthly allowance, labelled "restored allowance" (wording D30 [EXT]).
- No customer e-mail: D78 content is not approved, and OD-3 applies.
- Staff may contact the customer manually.

---

## 14. Tests (minimum)

| # | Test | Expected |
|---|---|---|
| I-1 | Eligible `change_pending` invoice for the current period: propose, then approve by a second admin | One allowance at the terms' credits; one lot; ledger `subscription_allocation`; `paid_through` extended; LOT_DRIFT clean |
| I-2 | Same admin approves | `FORBIDDEN`; nothing written |
| I-3 | Approve twice; concurrent approvals | One grant; `duplicate` |
| I-4 | Payment with partial refund, full refund, open/won/lost dispute, `proration` reason, `multiple_or_missing_lines`, terms mismatch, 7.4a pending, option-A key present, too late | Refused with the stated codes |
| I-5 | Allowance for the period already exists | `NOTHING_TO_RESTORE` |
| I-6 | `payments` row and `payments_non_standard_grants_nothing` | Unchanged |
| I-7 | Full refund after restoration | Restored allowances voided; `paid_through` truncated by the regular rule; allowances of other payments untouched |
| I-8 | Dispute open → won; open → lost after restoration | Hold, release; hold, remove, plus the refund path |
| I-9 | Ended period under R-D1 (i) / (ii) | Not restored / restored with extended expiry; expires on schedule |
| I-10 | `credit_rollover` on | Current-period expiry follows the rollover rule |
| I-11 | Consumption after restoration | D59 order (soonest-expiring first; purchased last) |
| I-12 | Evidence hash differs at approval | Refused |
| I-13 | RLS: org admin can read own restorations; other orgs, editors and viewers cannot; no customer writes | As stated |
| S-R1, S-R2 | Static body identity (§9) | As stated |
| M-1, M-2 | Migration pre/post conditions; rollback refused once any restoration exists | As stated |
| P-1 | D-R3-4 performance regression (refund/dispute paths) | Both limits |

---

## 15. Implementation sequence and rollback

1. **Migration 3900:**
   - tables, guards and RLS;
   - the four functions;
   - the restoration block in the three refund/dispute functions;
   - the guarded rollback, refused once any `allowance_restorations` row exists, and restoring the 3800 bodies before first use.
2. Server evidence helper (read-only `retrieveInvoice`).
3. Staff tooling (script or server action).
4. Tests §14, docs (`schema.md`, `credit-engine.md`, `jobs.md` runbook, register).
5. Independent audit, then owner acceptance.

**Dependencies:**
- needs Stage 7.4b migration 3800 (`subscription_terms`);
- may be implemented in the same authorised implementation as 7.4b, or immediately after it;
- either way it needs its **own** implementation authorisation.

---

## 16. Owner decisions required by this specification (none approved)

| # | Decision | Claude's recommendation |
|---|---|---|
| **R-D1** | Restoring periods that have already ended | (ii) restore with expiry one allowance period after restoration; the fault was in our processing, and the quantity is still capped at the missed allowance |
| **R-D2** | Time limit for proposing a restoration | 120 days after the payment's `paid_at` (beyond typical refund and dispute windows; an older case uses staff judgement outside this mechanism) |
| **R-D3** | Customer-visible label for a restored allowance | "Restored allowance", wording subject to D30 |
| **R-D4** | Approval of this specification and its implementation authorisation | Separate from Stage 7.4b's |

---

## 17. Risks

| Risk | Mitigation |
|---|---|
| Restoration of a genuinely non-standard invoice | E2, E5 and Stripe evidence with hash re-check; two administrators |
| Double remedy with option A | E9; option A only in development and test |
| Refund or dispute during approval | Lock order §10.3; E3 re-checked under locks |
| Changing 7.4a-guarded functions | One marked block each; static tests S-R1/S-R2; regular branch byte-identical |
| Admin identity not verified (N10) | Development and test only until N10 is closed |
| Customer confusion | In-app label; staff contact; D78 later |

**Stage 7.4b and this mechanism remain unimplemented. Implementation, V1 execution and production are not authorised.**
