# Milestone 7, Stage 7.4b — allowance restoration (OD-2b option B): technical specification

**Status: SPECIFICATION — AWAITING INDEPENDENT REVIEW AND OWNER APPROVAL.**
- The specification is **not approved** (R-D4a is open).
- Implementation is **not authorised** (R-D4b is open).
- No code, SQL, migration, test, database, Stripe object, switch or infrastructure was changed to produce this document.

| Item | Value |
|---|---|
| Origin | Owner decisions of 2026-12-17: OD-2a (historical payments are never rewritten or automatically reclassified) and OD-2b (option B: dedicated allowance restoration, separate specification; option A, the purchased-credit adjustment, in development and test mode only) |
| Depends on | Stage 7.4b specification (`docs/reviews/milestone-7-stage-4b-technical-specification.md`), especially §9.5 and the terms history `subscription_terms` (migration 3800) |
| Proposed migration | `20261217003900_allowance_restoration.sql` (after 3800), with a guarded rollback |
| Revision | **Rev. 2** (2026-12-17): resolves independent-review findings F-OD2B-01 (entitlement provenance of future allowances; §5, §6, §7A, §9) and F-OD2B-02 (R-D4 split into R-D4a and R-D4b; §16). Rev. 1: `66a4402` |

**Evidence markers:**
- **[SRC]**: verified in the source at `66a4402`;
- **[NEW]**: proposed here;
- **[R-Dn]**: needs owner approval (§16);
- **[EXT]**: external dependency.

---

## 1. Summary

**The problem.** Rarely, a subscription renewal invoice that should have been regular is recorded as **non-standard**. Stage 7.4b makes this unlikely through acceptance before classification, classification by period and the 24-hour retry window. A non-standard invoice grants no credits, and by OD-2a it is never reclassified.

**The remedy.** Staff get a dedicated, audited way to restore the subscription entitlement that payment bought. The approval records the payment's **entitlement window**: the allowance periods the payment pays for. It then does two things:
- restores the allowances of periods that have already started;
- lets every later period of the window be granted by the normal allocation process.

**Provenance (F-OD2B-01).** Every allowance in the window is linked to the restoration, whether restored at approval or allocated later. The link is a unique row written in the same transaction as the allowance itself. A later full refund or dispute of the payment therefore affects **all and only** the allowances linked to it, exactly as for a regular invoice (D6, D8). Allowances funded by any other payment are never touched.

**What the restored credits are.** They are ordinary allowance credits:
- they are consumed first (D59);
- they expire like an allowance (D60, `credit_rollover`).

**Nothing is rewritten.**
- The payment keeps `billing_class = 'non_standard'`.
- The ledger, credit lots and audit log are append-only.
- The restoration and its links are new, linked records.

**Controls.**
- **Four-eyes:** proposal and approval are separate calls by two different platform administrators.
- **N10:** the identity and MFA requirement stays a production blocker.

**Size:**
- two append-only tables;
- one link trigger on `subscription_allowances`;
- four functions;
- a marked block in each of three 7.4a-guarded refund/dispute functions;
- one read-only evidence helper.

No new ledger type, credit source or lot source is introduced.

---

## 2. Approved inputs and scope

| Input | Effect here |
|---|---|
| OD-2a (approved) | The payment row, its class, amounts and Stripe references are never changed |
| OD-2b option B (approved) | This mechanism; production remedy |
| OD-2b option A (approved for development and test only) | `admin_adjust_credits` keyed `od2:<payment>:<period>` (Stage 7.4b spec §9.5) stays usable in development and test only. A payment remedied that way cannot also be restored (§6, E9) |
| OD-1 to OD-8, D78 scope, P1–P13, D59, D60, D6, D8, D76-A, 7.4a, F-7.4b-01/02 | Unchanged; nothing here reopens them |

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
| An allowance is a `subscription_allowances` row: unique `(subscription_id, period_index)`, with `granted`, `consumed`, `held`, `expired`, `restricted`, `status` and `expires_at`. **It has no payment column** | 0400, 1800, 3300 |
| Periods: `app.period_index_at(anchor, ts)` and `app.period_bounds(anchor, k)` give calendar-month periods from the stored `billing_cycle_anchor` (D76-A: never moved automatically) | 0600 lines 64–82 |
| **Future allowances are created lazily.** `app.allocate_current_allowance` (called by `app.ensure_allowance_locked` under the caller's balance lock) inserts only the **current** period `k`. It does so only when `period_start >= entitlement_start` and `period_start < paid_through`, with `ON CONFLICT (subscription_id, period_index) DO NOTHING`, and writes ledger `subscription_allocation` keyed `alloc:<sub>:<k>` | 3300 lines 545–583 |
| **A regular payment's entitlement is represented only by `paid_through` and its own period range.** `record_invoice_paid` sets `paid_through = greatest(paid_through, period_end)`. Allowances of later months of an annual payment appear through lazy allocation. Their link to the payment is implicit: same subscription, `period_start` in `[payment.period_start, payment.period_end)` | 3700 lines 473–511 |
| A credit lot (`credit_grants`, source `subscription`) is created and kept in step **only** by trigger T-A (`credit_lot_sync_allowance`, after insert or update). `subscription_allowances_period_guard` (before update) protects period fields | 3100 line 683; 3300 line 143 |
| A full refund of a **regular** invoice: `void_allowance_for_refund` sets `paid_through := least(paid_through, greatest(now, period_start))`, then voids the **active** allowances in the payment's range. A **non-standard** invoice voids nothing and leaves `paid_through` | 3700 lines 514–563 |
| A dispute of a **regular** invoice: `app.dispute_hold` restricts the unused part of the **active** allowances that exist in the range when the dispute opens. `app.dispute_release` releases (won) or releases and expires (lost) **every** allowance in the range, including allowances created after the dispute opened, then (lost) truncates `paid_through` as for a refund. **Non-standard**: nothing | 3700 lines 567–730 |
| `record_dispute` and `record_charge_refund` take `app.lock_balance(org)` first; a lost dispute also records a full refund | 1700 lines 367, 420; 1800 lines 203, 405–460 |
| `app.is_platform_admin(p_user)` checks `platform_admins` only; caller identity and MFA are not verified (N10) | 0200 |
| A non-standard payment carries `non_standard_reason` ∈ {`proration`, `change_pending`, `multiple_or_missing_lines`, `price_not_stored_product`, `currency_mismatch`, `amount_mismatch`} | 3700; `lib/payments/webhook.ts` |

### 3.1 Root cause of F-OD2B-01

Rev. 1 restored the started periods and extended `paid_through`, but identified the payment's allowances only through `allowance_restoration_items` written at approval. Because future allowances are created lazily by normal allocation (row 3), they were funded by the restored payment but **linked to nothing**.

The regular branch attributes such allowances by date range. Rev. 1's restoration branch attributed by item list, which was frozen at approval. So for a restored legacy annual payment, a later full refund or lost dispute would have voided only the first restored month and left up to 11 later monthly allowances active. That is credit without payment, and a breach of D6 and D8.

---

## 4. Design overview [NEW]

```
staff A: collect Stripe evidence (read-only) ─▶ propose_allowance_restoration ─▶ 'proposed' (window + plan; no credit)
staff B (≠ A): approve_allowance_restoration ─▶ re-check under locks ─▶ status 'approved' (records txid)
       ├▶ inserts allowances of started periods ─▶ T-A creates lots; T-R links each (origin 'restored')
       └▶ paid_through := window end
later, normal allocation in a later month of the window ─▶ inserts the allowance ─▶ T-A lot; T-R links it (origin 'allocated')
full refund / dispute of the payment ─▶ acts on exactly the linked allowances (§9)
```

---

## 5. Data model

### 5.1 `public.allowance_restorations`

| Column | Notes |
|---|---|
| `id` uuid PK; `organisation_id`, `subscription_id` | composite FK to `subscriptions (id, organisation_id)` |
| `payment_id` uuid not null → `payments(id)` | the non-standard invoice payment |
| `plan_change_request_id` uuid null → `plan_change_requests(id)` | the related request, when there is one (evidence only) |
| `terms_id` uuid not null → `subscription_terms(id)` | terms in force for the payment's period (`app.subscription_terms_at`) |
| **`window_start`, `window_end`** timestamptz not null | **the entitlement window** (§7A): `window_start = greatest(payment.period_start, subscription.entitlement_start)`, `window_end = payment.period_end`; `check (window_end > window_start)` |
| `stripe_evidence` jsonb not null; `evidence_sha256` text not null | read-only snapshot (§6.2) and its hash |
| `planned_periods` int[] not null | started period indices computed at proposal |
| `credits_per_period` int not null > 0 | from `terms_id` |
| `expiry_rule` text not null | `normal` \| `extended` (R-D1) |
| `status` text not null | `proposed` \| `approved` \| `rejected` \| `cancelled` |
| `reason` text not null | 10–1000 characters |
| `proposed_by`, `proposed_at`, `decided_by`, `decided_at`, `decision_note` | `check (decided_by is null or decided_by <> proposed_by)` |
| `previous_paid_through`, `new_paid_through` | set at approval |
| `approved_txid` xid8 null | `pg_current_xact_id()` of the approving transaction (§7A.2) |
| `idempotency_key` text not null **unique** | the proposer's key |

**Constraints:**
- `unique (payment_id) where status in ('proposed','approved')`: one live restoration per payment;
- the non-overlap of live windows of one subscription is enforced by the functions under the subscription row lock (§6, E13). A gist exclusion constraint is also possible but needs `btree_gist`; implementation chooses, and the result is the same;
- FK indexes;
- index `(subscription_id, window_start) where status = 'approved'` for T-R.

### 5.2 `public.allowance_restoration_items` (the provenance link)

| Column | Notes |
|---|---|
| `allowance_id` uuid **PK** → `subscription_allowances(id)` | an allowance is linked to **at most one** restoration |
| `restoration_id` uuid not null → `allowance_restorations(id)` | |
| `period_index` int not null | `unique (restoration_id, period_index)` |
| `origin` text not null | `restored` (inserted by the approval) \| `allocated` (inserted later by normal allocation) |
| `granted`, `expires_at`, `linked_at` | copies for audit |

- **Written only by trigger T-R** (§7A.2); no function or role inserts into it directly.
- Both tables are **append-only**: update and delete are refused (`app.reject_mutation`, `app.reject_truncate`).
- The one exception is a guard-trigger-checked update of `allowance_restorations` that sets `status` from `proposed` to `approved`, `rejected` or `cancelled` once, with `decided_*`, `*_paid_through` and `approved_txid` set once. All other columns are immutable, including the window.

### 5.3 Protection

- **RLS:** `select` for `app.has_org_role(organisation_id, 'admin')`, as for `subscription_changes`; no customer write grants.
- **Grants:** functions are executable by `service_role` only (SEC-L5 pattern).
- **Retention:** financial records, as for `payments` ([EXT]). Nothing is deleted.

---

## 6. Eligibility

### 6.1 Database-enforced checks (in both propose and approve; all must pass)

| # | Check | Code if failed |
|---|---|---|
| E1 | Payment exists, `kind = 'subscription_invoice'`, `billing_class = 'non_standard'`, `status = 'paid'` | `NOT_ELIGIBLE` |
| E2 | `non_standard_reason` ∈ {`change_pending`, `price_not_stored_product`, `amount_mismatch`, `currency_mismatch`}; never `proration` or `multiple_or_missing_lines` | `NOT_ELIGIBLE` |
| E3 | `amount_refunded_minor = 0`, `stripe_dispute_id is null`, `credits_restricted = 0` | `REFUND_OR_DISPUTE` |
| E4 | Payment organisation and subscription match the restoration; the actor is a platform admin | `FORBIDDEN` |
| E5 | `terms := app.subscription_terms_at(subscription, payment.period_start)`; terms product = `payment.credit_product_id`; product amount and currency = `amount_total_minor` and `currency` (tax off; with tax on, the subtotal rule of `classifyInvoice`) | `TERMS_MISMATCH` |
| E6 | No unresolved Stage 7.4a change (`app.subscription_change_pending` false) | `CHANGE_PENDING` |
| E7 | At least one started period in the window is restorable under §7 | `NOTHING_TO_RESTORE` |
| E8 | Within the restoration time limit (R-D2) | `TOO_LATE` |
| E9 | No option-A adjustment for this payment (no ledger key beginning `od2:<payment_id>:`) | `ALREADY_REMEDIED` |
| **E10** | No other payment of the subscription with `billing_class = 'regular'` and status `paid`, `partially_refunded` or `disputed` has a period range overlapping the window | `ENTITLEMENT_OVERLAP` |
| **E11** | `subscription.paid_through is null or paid_through <= window_start`: no other entitlement already funds any part of the window | `ENTITLEMENT_OVERLAP` |
| **E12** | **No** `subscription_allowances` row of the subscription has `period_start` in `[window_start, window_end)` (in any status) | `ENTITLEMENT_OVERLAP` |
| **E13** | No other live (`proposed` or `approved`) restoration of the subscription has an overlapping window | `ENTITLEMENT_OVERLAP` |

E10 to E13 make the window **exclusively** the restored payment's. A case that fails them is not handled by this mechanism. It stays with staff review outside it, and no policy is invented here.

**Why E11 and E12 hold in the target case.** In every eligible case the webhook did not run `record_invoice_paid`, so `paid_through` still equals the end of the previous paid period, which is the window start. Allocation therefore could never have created an allowance in the window (§3, row 3).

### 6.2 Stripe evidence (server helper, read-only, before propose)

`collectRestorationEvidence(paymentId)` retrieves the invoice by `stripe_invoice_id`. It requires:
- `livemode === false` unless live payments are later authorised;
- `status = 'paid'`;
- exactly one line;
- that line's price equal to the terms product's Stripe price;
- no proration;
- line period start equal to `payments.period_start`;
- total and currency equal to the payment row.

Any difference: no proposal. The evidence and its hash are stored, and approval re-collects the evidence and requires the **same hash**. The helper makes no Stripe write.

---

## 7. Entitlement calculation (started periods)

- **Started periods:** every index `k` (from the stored anchor) whose `period_start` lies in `[window_start, window_end)` and is `<= now()`. E12 guarantees that none has an allowance yet.
- **Quantity per period:** `terms.credits_per_period` (the terms of the payment's period, never the current stored value).
- **Expiry:**
  - **current period** (`period_end > now()`): the normal rule, i.e. `period_end`, or the next period's end when `credit_rollover` is on, exactly as `allocate_current_allowance`;
  - **ended period:** **R-D1**: (i) not restored, or (ii) restored with `expires_at = now() + one allowance period`, recorded as `expiry_rule = 'extended'`.
- **Periods not yet started** are **not** created at approval. They are granted by normal allocation in their own month (§7A) at that month's normal expiry, exactly as for a regular annual payment.

---

## 7A. Entitlement provenance (F-OD2B-01) [NEW]

### 7A.1 Alternatives considered

| Option | Description | Assessment |
|---|---|---|
| A. Item list frozen at approval (Rev. 1) | Refund and dispute act on the allowances inserted at approval | **Rejected:** misses lazily allocated later months (§3.1) |
| B. Window derived on demand | Refund and dispute act on all allowances of the subscription whose `period_start` is in the stored window, like the regular branch | Correct only while the window is exclusive. Nothing in the database enforces that one allowance belongs to one payment; a later anomaly could make two payments act on one allowance without detection |
| C. A `funding_payment_id` column on `subscription_allowances`, set by allocation | Every allowance carries its payer | Changes a hot credit table and `allocate_current_allowance`. Regular allowances would need a value too (backfill and new rules for every regular payment), which goes beyond OD-2b and changes the Stage 7.1/7.2 credit core |
| **D. Stored window + link rows written by a trigger (selected)** | The window is recorded, immutable and exclusive (E10–E13). Trigger T-R links **every** allowance inserted in it to the restoration, in the same transaction; one PK row per allowance. Refund and dispute act on the links and verify them against the window | Uses the existing lazy allocation **unchanged**, adds no column to the credit core, enforces "one allowance, at most one restoration" through a primary key, and detects drift fail-closed. Cost: one small trigger on a table written once a month per subscription |

Option D was selected because it is the only option that is both **complete** (later months are covered) and **enforced by the database** (uniqueness and drift detection), without changing how regular payments or allocation work.

### 7A.2 Trigger T-R `app.restoration_link_allowance` (after insert on `subscription_allowances`)

1. Look up the `approved` restoration of `NEW.subscription_id` whose window contains `NEW.period_start` (at most one, by E13 and the window index). If there is none, return. This is the case for all regular allowances, which are unaffected.
2. Insert `allowance_restoration_items (allowance_id, restoration_id, period_index, origin, granted, expires_at, linked_at)` with:
   - `origin = 'restored'` when `pg_current_xact_id() = restoration.approved_txid`, otherwise `'allocated'`;
   - no `ON CONFLICT`: a conflict is impossible for a fresh allowance id and would indicate corruption, so it raises.
3. Raise if the trigger runs while the restoration row is not `approved` (cannot happen; defence in depth).

**Placement and cost:**
- T-R runs in the inserting transaction, so an allowance and its link commit or roll back together.
- It does not modify the allowance row, so T-A (lots) and the period guard are unaffected.
- The approval sets the status to `approved` (and `approved_txid`) **before** inserting allowances, so T-R finds the restoration.
- Allocation's normal ledger entry (`alloc:<sub>:<k>`) and lot are unchanged.

### 7A.3 Answers to the review questions

| # | Question | Answer |
|---|---|---|
| 1 | How future allowances are associated with the payment | Normal lazy allocation inserts them in their own month; T-R links each to the restoration (and so to `payment_id`) in the same transaction, `origin = 'allocated'` |
| 2 | How refunds find every affected allowance | `app.restoration_allowance_ids(payment)`: all item rows of the payment's approved restoration, after the link check (§9.1) |
| 3 | How disputes hold, release and remove them | The same set, with the existing per-allowance regular steps (§9) |
| 4 | Why an allowance cannot be attributed to two payments | Item PK on `allowance_id` (one restoration); E13 (no overlapping restoration windows); E10–E12 (no regular payment or existing allowance in the window); and the regular-branch exclusion (§9.2), so a regular payment's range never acts on a linked allowance |
| 5 | Retries and concurrency | §10.3 |
| 6 | Monthly and legacy annual | §7A.4 |
| 7 | Historical and future allowances | `origin` (`restored` = created at approval, possibly with `extended` expiry; `allocated` = created later by normal allocation, normal expiry) and `linked_at` |
| 8 | Lots and ledger | §10.1 |
| 9 | Minimum tests | §14 (I-14 to I-22 added) |

### 7A.4 Monthly and legacy annual subscriptions

- **Monthly** (new tiers, legacy £2): the window is one period. Approval restores it, since it has started. No later period of the window exists. The next renewal invoice starts at `window_end`, outside the window, and is attributed as usual.
- **Legacy annual** (£18): the window covers 12 monthly indices. Approval restores the started ones, normally the first. T-R links the other 11 as normal allocation creates them month by month, while `paid_through` (= `window_end`) allows it.
- **7.4b plan change at the annual renewal:** the monthly invoice starts at `window_end`, so the windows do not overlap.
- **Cancellation at period end:** allocation stops when the subscription is no longer entitled. Allowances already linked stay linked.

---

## 8. Functions (all `security definer`, `search_path = ''`, `service_role` only)

| Function | Effect | Notes |
|---|---|---|
| `public.propose_allowance_restoration(p_payment, p_admin, p_evidence jsonb, p_evidence_sha256, p_reason, p_key)` → `{restoration_id, window, planned_periods, credits_per_period, duplicate}` | Runs E1–E13 under the locks of §10.3, computes the window and §7, and inserts `proposed`. **Grants nothing** | Same `p_key` returns the existing row. A second live restoration for the payment gives `ALREADY_PROPOSED`. Audit `billing.allowance_restoration_proposed` |
| `public.approve_allowance_restoration(p_restoration, p_admin, p_evidence_sha256, p_note)` → `{restored_periods, credits, duplicate}` | Under locks: re-runs E1–E13 and §7 (E13 ignoring this restoration itself). Requires `p_admin ≠ proposed_by`, the same evidence hash, and the recomputed periods ⊆ `planned_periods`. Then, in order: (1) set status `approved`, `approved_txid`, `decided_*`; (2) for each started period, insert the allowance (T-A creates the lot, T-R links it as `restored`) and write ledger `subscription_allocation`, source `subscription`, key `restore:<restoration_id>:<k>`, `allowance_id`, `p_payment => payment_id`; (3) `paid_through := window_end` (`previous_paid_through` and `new_paid_through` recorded; E11 makes this an extension); (4) `refresh_allowance_cache` | Already `approved` gives `duplicate`. Any failed re-check raises and nothing is written. Audit `billing.allowance_restoration_approved` and `credit.allowance_restored` |
| `public.reject_allowance_restoration(p_restoration, p_admin, p_note)` | `proposed → rejected` | `p_admin ≠ proposed_by`; note required |
| `public.cancel_allowance_restoration(p_restoration, p_admin, p_note)` | `proposed → cancelled` | |
| `app.restoration_allowance_ids(p_payment)` | Returns the item allowance ids of the payment's approved restoration (origins `restored` and `allocated`) | Used by §9 |
| `app.assert_restoration_links(p_restoration)` | Raises `LINK_DRIFT` (errcode `PL002`) unless the set of allowances of the subscription with `period_start` in the window equals the item set of the restoration | Used by §9 and by the daily integrity sweep (read-only report form) |

**Why `paid_through` becomes `window_end`.** `record_invoice_paid` would have set it for a regular invoice. It is what lets normal allocation grant the later months of the window. The payment row is not touched (OD-2a).

---

## 9. Refund and dispute relationships (D6, D8)

**Requirement (OD-2b B, F-OD2B-01):** a full refund or dispute of the restored payment affects all and only its linked allowances, including allowances allocated after approval, with the same per-allowance semantics as a regular invoice.

### 9.1 Restored payments (non-standard branch)

**Change [NEW].** In each of `void_allowance_for_refund`, `app.dispute_hold` and `app.dispute_release`, the 7.4a non-standard early return applies only when the payment has **no approved restoration**. When it has one:
1. call `app.assert_restoration_links(restoration)`; on `LINK_DRIFT` the call fails closed, so the webhook is retried, dead-lettered and goes to staff, and nothing is changed;
2. run the function's **existing regular per-allowance steps** over `app.restoration_allowance_ids(payment)` instead of the regular range predicate.

| Event | Effect on linked allowances (identical to a regular invoice) |
|---|---|
| Full refund (D6), including a lost dispute's refund | Each **active** linked allowance: unused credits voided (ledger `subscription_expiry`, key `<refund key>:<allowance>`), status `voided`. Then `paid_through := least(paid_through, greatest(now(), payment.period_start))`, which stops further allocation in the window |
| Partial refund | Unchanged existing behaviour: `partially_refunded` plus staff review; nothing voided |
| Dispute opened (D8) | Unused credits of each **active** linked allowance that exists at that moment are restricted |
| Dispute won | All linked allowances: restricted credits released |
| Dispute lost | All linked allowances, including those allocated while the dispute was open: released and expired, active ones voided; then `paid_through` truncated |

**Parity, not new policy.** Regular D8 does not hold allowances allocated while a dispute is open; they are removed if the dispute is lost. Restored payments behave identically. Changing that would be a D8 decision and is not made here.

### 9.2 Regular payments (exclusion guard)

The regular range loops in the same three functions gain one predicate, `and not exists (select 1 from public.allowance_restoration_items i where i.allowance_id = a.id)`. A regular payment therefore never acts on an allowance linked to a restoration, even in a future anomaly where a regular invoice's range overlapped a restoration window.

- In every case allowed by E10–E13 the predicate is a no-op.
- Regular allowances are never linked, so regular behaviour is unchanged.

**Static tests:**
- **S-R1:** each function body equals its 3800 body plus exactly the marked restoration block.
- **S-R2:** the regular branch equals its 3800 body plus exactly the exclusion predicate.

### 9.3 Observation (pre-existing, not changed)

**Behaviour.** A full refund truncates `paid_through` to `now()` when the refund falls inside the payment's period range. If the current period's allowance did not yet exist at that moment (lazy allocation), a later `allocate_current_allowance` can still create it, because its `period_start < paid_through`.

**Scope.** This is existing regular behaviour (3700), and restored payments inherit it by parity. Such an allowance in a window is linked by T-R and stays traceable to the refunded payment.

**Action.** It is reported for a separate owner decision and is not changed by this specification (§17).

---

## 10. Credit and billing integrity

### 10.1 Invariants preserved

| Protected item | How |
|---|---|
| No new credit source | Restored and later allocated credits are ordinary allowance credits: same table, lot source `subscription`, ledger type `subscription_allocation` |
| Lots only via triggers; LOT_DRIFT | Allowances are inserted and updated only through the normal table; T-A unchanged; T-R writes only the link table and never the allowance or lot |
| Allocation unchanged | `allocate_current_allowance` and its ledger key `alloc:<sub>:<k>` are not modified; future months use it as is |
| No double grant | Allowance unique key `(subscription_id, period_index)`; one live restoration per payment; ledger key `restore:<id>:<k>` unique; E9 excludes option-A remedies |
| One allowance, one payer | §7A.3, row 4 |
| No credit before payment | Only a `paid` payment with no refund or dispute (E1, E3) |
| D59, D60, rollover | Consumption and expiry functions unchanged; expiry per §7 |
| Payment history | Never changed (OD-2a). `payments_non_standard_grants_nothing` (3700) still holds: the payment's own `credits_granted` stays 0, and credits are linked through the restoration |
| 7.4a holds | Refused while a 7.4a change is pending (E6) |

### 10.2 Link invariant (INV-R)

For every `approved` restoration, the allowances of its subscription with `period_start` in its window are exactly its item rows. This is maintained by:
- E12 (none exists at approval);
- T-R (every later insert is linked in the same transaction);
- the item PK (no allowance linked twice);
- the immutable window.

It is checked by `app.assert_restoration_links` before any refund or dispute action and by the daily integrity sweep (read-only, reports only; D54 pattern).

### 10.3 Lock order, concurrency and idempotency

**Lock order (all paths):**
1. `app.lock_balance(org)`;
2. `subscriptions` row `FOR UPDATE`;
3. `payments` row `FOR UPDATE`;
4. `allowance_restorations` row `FOR UPDATE`.

| Concurrent pair | Outcome |
|---|---|
| Approval vs allocation (`ensure_allowance_locked`) | Both hold the balance lock. If allocation commits first it cannot create a window allowance, because `paid_through <= window_start`. If the approval commits first, later allocation inserts are linked by T-R |
| Approval vs refund or dispute | Balance lock. If the refund or dispute commits first, E3 fails the approval. If it commits after, §9.1 applies to the linked allowances |
| Allocation vs refund or dispute | Balance lock (existing). Either the allowance exists and is linked before the refund acts, or it is created after `paid_through` was truncated, as in §9.3 |
| Two approvals of one restoration | Restoration row lock; the second returns `duplicate` |
| Two proposals for one payment, or overlapping windows | Partial unique index on `payment_id`; E13 under the subscription row lock |
| Retried allocation | `ON CONFLICT (subscription_id, period_index) DO NOTHING`: no insert, so T-R does not fire again |
| Retried refund or dispute | Existing idempotency (audit key for refunds; dispute state and ledger keys for disputes), unchanged |

---

## 11. Accounting [EXT]

- Restored and later allocated credits are allowance credits for the paid periods, so they take the same treatment as normal allowances: A1 (recognition), A2 (voucher), A7 (breakage on expiry).
- **R-D1 (ii)** creates allowance credits that expire after the original period. The accountant should confirm the treatment (add to A7).
- No new invoice, credit note or payment is created.

---

## 12. Security, audit and operations

**Authority:**
- two **distinct** platform administrators (proposer ≠ approver), enforced in the database;
- the functions are `service_role` only and are called from server-side staff tooling; there is no customer-facing path.

**N10 (production blocker):**
- `app.is_platform_admin` trusts the supplied user id and does not check MFA.
- Before production, both functions must take the administrator identity from the authenticated session with `aal2`, through the mechanism N10 introduces.
- **Until N10 is closed this mechanism is development and test only.**

**Audit:**
- `billing.allowance_restoration_proposed`, `…_approved`, `…_rejected`, `…_cancelled`, `credit.allowance_restored`;
- each records the payment and Stripe invoice ids, window, periods, credits, expiry rule, terms id, evidence hash and both administrators;
- T-R adds `credit.allowance_restoration_linked` (restoration, allowance, origin) for `allocated` links.

**Monitoring:**
- a daily read-only report of `proposed` restorations older than 7 days;
- a daily read-only report of `LINK_DRIFT` findings and of regular payments that overlap an approved window (should be none);
- both raise staff alerts.

**Runbook:** add a section to `docs/operations/jobs.md` at implementation, covering `LINK_DRIFT` handling.

---

## 13. Customer experience and notification

- The credits page and ledger show restored and later allocated allowances as normal monthly allowances. A restored one is labelled per R-D3 (wording D30 [EXT]).
- No customer e-mail: D78 content is not approved, and OD-3 applies.
- Staff may contact the customer manually.

---

## 14. Tests (minimum, to be written only under R-D4b)

| # | Test | Expected |
|---|---|---|
| I-1 | Eligible `change_pending` monthly invoice: propose, then approve by a second admin | One allowance; one lot; ledger `subscription_allocation`; one item `restored`; `paid_through = window_end`; LOT_DRIFT clean |
| I-2 | Same admin approves | `FORBIDDEN`; nothing written |
| I-3 | Approve twice; concurrent approvals | One grant; `duplicate` |
| I-4 | Partial refund, full refund, open/won/lost dispute, `proration`, `multiple_or_missing_lines`, terms mismatch, 7.4a pending, option-A key present, too late | Refused with the stated codes |
| I-5 | No started period restorable (R-D1 (i), only ended periods) | `NOTHING_TO_RESTORE` |
| I-6 | `payments` row and `payments_non_standard_grants_nothing` | Unchanged |
| I-7 | Full refund after a monthly restoration | Linked allowance voided; `paid_through` truncated by the regular rule; other payments' allowances untouched |
| I-8 | Dispute open → won; open → lost after a monthly restoration | Hold then release; hold then remove, plus the refund path |
| I-9 | Ended period under R-D1 (i) / (ii) | Not restored / restored with extended expiry; expires on schedule |
| I-10 | `credit_rollover` on | Current-period expiry follows the rollover rule |
| I-11 | Consumption after restoration | D59 order |
| I-12 | Evidence hash differs at approval | Refused |
| I-13 | RLS: an org admin can read the organisation's own restorations and items; other organisations, editors and viewers cannot; no customer writes | As stated |
| **I-14** | Legacy annual restoration; advance the test clock 1, 5 and 11 months with normal allocation | Each month's allowance linked `allocated`; normal ledger key `alloc:`; normal expiry; INV-R holds |
| **I-15** | Full refund of the annual payment in month 5 | All active linked allowances (months 1–5) voided; no allowance created for months 6–12 (`paid_through` truncated); no unlinked allowance touched |
| **I-16** | Dispute opened in month 3, allocation in months 4–5, dispute lost in month 6 | Months 1–3 held at opening; months 1–6 released and removed at loss, including those allocated during the dispute; `paid_through` truncated |
| **I-17** | Same with dispute won | Restricted credits released; allowances allocated later remain active |
| **I-18** | E10–E13: overlapping regular payment, `paid_through > window_start`, allowance already in window, overlapping live restoration | `ENTITLEMENT_OVERLAP`; nothing written |
| **I-19** | A regular payment adjacent to the window (the next renewal) is refunded | Only its own range is voided; no linked allowance touched (§9.2) |
| **I-20** | Forced drift (fixture inserts an allowance in the window with T-R disabled), then refund | `LINK_DRIFT` (`PL002`); nothing changed; the sweep reports it |
| **I-21** | Concurrency: approval vs allocation; approval vs refund; allocation vs dispute lost | Outcomes of §10.3; no unlinked allowance in any window |
| **I-22** | Allocation retried for an existing period | No second insert, no second link |
| S-R1, S-R2 | Static body identity (§9.2) | As stated |
| S-R3 | `allocate_current_allowance`, T-A and the period guard unchanged from 3800 | As stated |
| M-1, M-2 | Migration pre/post conditions; rollback refused once any restoration exists | As stated |
| P-1 | D-R3-4 performance on allocation, refund and dispute paths (T-R added) | Both limits |

---

## 15. Implementation sequence and rollback (only under R-D4b)

1. **Migration 3900:**
   - tables, guards, RLS and trigger T-R;
   - the functions;
   - the restoration block and exclusion predicate in the three refund/dispute functions;
   - a guarded rollback, refused once any `allowance_restorations` row exists, that restores the 3800 bodies and drops T-R before first use.
2. Server evidence helper (read-only `retrieveInvoice`).
3. Staff tooling (script or server action).
4. Tests (§14) and docs (`schema.md`, `credit-engine.md`, the `jobs.md` runbook, the register).
5. Independent audit, then owner acceptance.

**Dependencies:**
- needs Stage 7.4b migration 3800 (`subscription_terms`);
- may be implemented with Stage 7.4b or immediately after it;
- either way only under its **own** R-D4b instruction.

---

## 16. Owner decisions required by this specification (none approved)

| # | Decision | Recommendation |
|---|---|---|
| **R-D1** | Restoring allowance periods that have already ended | (ii) restore with expiry one allowance period after restoration; the fault was in our processing, and the quantity is capped at the missed allowance |
| **R-D2** | Time limit for proposing a restoration | 120 days after the payment's `paid_at` |
| **R-D3** | Customer-visible label for a restored allowance | "Restored allowance", wording subject to D30 |
| **R-D4a** | **Approval of this technical specification** | After independent review. **Approving R-D4a authorises no code, SQL, migration, test, Stripe call or infrastructure change** |
| **R-D4b** | **Explicit implementation authorisation** | Needs a **separate, explicit owner instruction** after R-D4a, naming the scope (Stage 7.4b with or after migration 3800, test mode only). It does not follow from R-D4a, from approval of Stage 7.4b or from any other decision |

---

## 17. Risks and observations

| Risk | Mitigation |
|---|---|
| Restoration of a genuinely non-standard invoice | E2, E5 and Stripe evidence with hash re-check; two administrators |
| Later months not attributed to the payment (F-OD2B-01) | Stored window, T-R links, INV-R checked before every refund or dispute action (§7A, §9.1) |
| An allowance attributed to two payments | Item PK; E10–E13; regular-branch exclusion (§9.2) |
| Double remedy with option A | E9; option A only in development and test |
| Refund or dispute during approval | Lock order §10.3; E3 re-checked under locks |
| Changing 7.4a-guarded functions | Marked blocks; static tests S-R1 to S-R3 |
| Trigger on a credit table | After insert only; writes only the link table; no effect on regular allowances; P-1 performance test |
| Admin identity not verified (N10) | Development and test only until N10 is closed |
| Customer confusion | In-app label; staff contact; D78 later |
| **Observation O-1** (pre-existing; §9.3) | Allowance creation after a mid-period refund when the current allowance did not yet exist. Reported for a separate decision; not changed here |

**This mechanism remains unimplemented. The specification is not approved (R-D4a) and implementation is not authorised (R-D4b). V1 execution and production are not authorised.**
