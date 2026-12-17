# Milestone 7, Stage 7.4b — allowance restoration (OD-2b option B): technical specification

**Status: SPECIFICATION — TECHNICAL SPECIFICATION APPROVED BY THE OWNER (R-D4a, 2026-12-17); IMPLEMENTATION NOT AUTHORISED.**
- Rev. 3.3 has completed independent review, and findings F-OD2B-01 to F-OD2B-05 are resolved. This status line was updated in documentation-only changes; no further review was performed.
- Owner decisions of 2026-12-17:
  - **R-D1** approved: Option II, subject to the accountant's confirmation under A7;
  - **R-D2** approved: 120 days, as an operational limit;
  - **R-D3** approved in principle, with final wording subject to D30;
  - **R-D4a** approved: technical specification only, with technical content as of `d303c86` and documentation-only updates in `9a435a4`.
- **R-D4b is NOT APPROVED:** implementation is **not authorised** and needs a separate, explicit authorisation. Stage 7.4b migration 3800 also needs its own authorisation first.
- The §16 table below shows the decisions as they were proposed.
- Owner decision pack: `docs/reviews/milestone-7-stage-4b-allowance-restoration-owner-decision-pack.md`.
- No code, SQL, migration, test, database, Stripe object, switch or infrastructure was changed to produce this document.

| Item | Value |
|---|---|
| Origin | Owner decisions of 2026-12-17: OD-2a (historical payments are never rewritten or automatically reclassified) and OD-2b (option B: dedicated allowance restoration, separate specification; option A, the purchased-credit adjustment, in development and test mode only) |
| Depends on | Stage 7.4b specification (`docs/reviews/milestone-7-stage-4b-technical-specification.md`), especially §9.5 and the terms history `subscription_terms` (migration 3800) |
| Proposed migration | `20261217003900_allowance_restoration.sql` (after 3800), with a guarded rollback |
| Revision | **Rev. 3.3** (2026-12-17): resolves F-OD2B-05. H4 is tightened: a `charge_refund` call needs a recorded full refund, and a recorded lost dispute is no substitute. The combined-transaction fixture and a negative test are added (§9.4, I-27, §17). No design change. **Rev. 3.2** (`d9d734a`): resolves F-OD2B-04. The algorithm of `app.set_restoration_terminal` is made explicit, so that the recorded lost-dispute state takes precedence inside one transaction while the first committed event wins across transactions (§5.1, §5.2, §8, §9.1, §9.4, §10.3, I-27, S-R4, §17). No design change. **Rev. 3.1** (`7a4b80f`): review clarification. Terminal-state precedence is made explicit and deterministic (§9.4), and the earlier statement that a lost dispute also records a full refund is corrected: that was the superseded 1700 behaviour (§3, §9.1, §10.3, I-27). No design change. **Rev. 3** (`a8ce87e`): resolves F-OD2B-03 (no allowance after a terminal refund or lost dispute; §3.2, §5.1, §7A.5, §9.1, §9.3, §10.3, §14, §17) and corrects the Rev. 2 §9.3 observation, which was inaccurate. Rev. 2 (`c7b1f8f`): F-OD2B-01 (entitlement provenance of future allowances) and F-OD2B-02 (R-D4 split into R-D4a and R-D4b). Rev. 1: `66a4402` |

**Evidence markers:**
- **[SRC]**: verified in the source at `d303c86` (the Rev. 3.3 commit; the source references are unchanged since `d9d734a`);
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

**Terminal states (F-OD2B-03).** A full refund or lost dispute marks the restoration `terminal_state` once, in the same transaction. Trigger T-G then prevents any further allowance in its window, whatever `paid_through` later says. An open or won dispute is not terminal.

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
- two triggers on `subscription_allowances`: T-R (link, after insert) and T-G (terminal guard, before insert);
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
| **Entitlement requires `paid_through` in the future.** `allocate_current_allowance` first calls `app.entitled_subscription(org)`, which returns a subscription only if `status in ('active','trialing')` **and `paid_through > app.now()`**. `app.now()` is the transaction time unless a test clock override is set | 0600 lines 85–93; 0100 line 72 |
| `paid_through` is written in only two ways: extended by `record_invoice_paid` (`greatest(paid_through, period_end)`) and truncated by the refund and lost-dispute paths (`least(paid_through, greatest(now, period_start))`). Nothing records that a payment has been terminally refunded except the payment's own `status` / `dispute_status` | 0600, 1700, 1800, 3700 |
| Refund and dispute functions do **not** call allocation; allocation runs in later transactions (`ensure_allowance_locked`) under the same balance lock | 1700, 1800, 3700 |
| A credit lot (`credit_grants`, source `subscription`) is created and kept in step **only** by trigger T-A (`credit_lot_sync_allowance`, after insert or update). `subscription_allowances_period_guard` (before update) protects period fields | 3100 line 683; 3300 line 143 |
| A full refund of a **regular** invoice: `void_allowance_for_refund` sets `paid_through := least(paid_through, greatest(now, period_start))`, then voids the **active** allowances in the payment's range. A **non-standard** invoice voids nothing and leaves `paid_through` | 3700 lines 514–563 |
| A dispute of a **regular** invoice: `app.dispute_hold` restricts the unused part of the **active** allowances that exist in the range when the dispute opens. `app.dispute_release` releases (won) or releases and expires (lost) **every** allowance in the range, including allowances created after the dispute opened, then (lost) truncates `paid_through` as for a refund. **Non-standard**: nothing | 3700 lines 567–730 |
| `record_dispute` and `record_charge_refund` take `app.lock_balance(org)` first. **A lost dispute does not run the refund path.** In the current `record_dispute` (1800, which supersedes 1700), a lost dispute calls `app.dispute_hold` (if no earlier state) and `app.dispute_release(p_remove => true)`, after setting `dispute_status = 'lost'`. It does not call `record_charge_refund` or `void_allowance_for_refund`, and it leaves `amount_refunded_minor` and the refund status unchanged. The superseded 1700 version did call `record_charge_refund`. Refunds and disputes reach the database as **separate webhook events** (`charge.refunded` → `record_charge_refund`; `charge.dispute.*` → `record_dispute`), each in its own transaction | 1700 lines 367, 420, 442 (superseded); 1800 lines 203, 405–460; `lib/payments/webhook.ts` lines 147–153, 632–690 |
| `app.is_platform_admin(p_user)` checks `platform_admins` only; caller identity and MFA are not verified (N10) | 0200 |
| A non-standard payment carries `non_standard_reason` ∈ {`proration`, `change_pending`, `multiple_or_missing_lines`, `price_not_stored_product`, `currency_mismatch`, `amount_mismatch`} | 3700; `lib/payments/webhook.ts` |

### 3.1 Root cause of F-OD2B-01

Rev. 1 restored the started periods and extended `paid_through`, but identified the payment's allowances only through `allowance_restoration_items` written at approval. Because future allowances are created lazily by normal allocation (row 3), they were funded by the restored payment but **linked to nothing**.

The regular branch attributes such allowances by date range. Rev. 1's restoration branch attributed by item list, which was frozen at approval. So for a restored legacy annual payment, a later full refund or lost dispute would have voided only the first restored month and left up to 11 later monthly allowances active. That is credit without payment, and a breach of D6 and D8.

### 3.2 Root cause of F-OD2B-03

**The finding's premise, checked against the source.** After a full refund or lost dispute inside the payment's range, `paid_through` becomes the refund time `T`. Every later allocation then finds `paid_through > app.now()` false, so `app.entitled_subscription` returns nothing and **no allowance is created** (§3, rows 4–5). Rev. 2 §9.3 overlooked this condition and wrongly described an allocation after truncation; it is corrected in §9.3.

**The real gap.** Rev. 2 relied on truncation alone, and truncation is only a **timestamp, not a terminal state**:
- `paid_through` can later be extended again by `record_invoice_paid` (`greatest`), for example by an anomalous regular invoice whose range overlaps the window, or by a late payment of any invoice ending after `now()`.
- In test environments, a clock override set backwards revives it.

If that happens while a window period still has no allowance, allocation would create one. T-R would link it to a restoration whose payment was already refunded or lost, and no refund or dispute processing would ever run on it again. Nothing in the database prevents this: neither the restoration nor the allowance records that the payment's entitlement has **ended for good**.

---

## 4. Design overview [NEW]

```
staff A: collect Stripe evidence (read-only) ─▶ propose_allowance_restoration ─▶ 'proposed' (window + plan; no credit)
staff B (≠ A): approve_allowance_restoration ─▶ re-check under locks ─▶ status 'approved' (records txid)
       ├▶ inserts allowances of started periods ─▶ T-A creates lots; T-R links each (origin 'restored')
       └▶ paid_through := window end
later, normal allocation in a later month of the window ─▶ inserts the allowance ─▶ T-A lot; T-R links it (origin 'allocated')
full refund / dispute of the payment ─▶ acts on exactly the linked allowances (§9)
full refund / lost dispute ─▶ restoration terminal_state set ─▶ T-G skips any later allowance insert in the window (§7A.5)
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
| **`terminal_state`** text null | `refunded` \| `dispute_lost`; set **once**, only on an `approved` row, only through `app.set_restoration_terminal` (§9.4), in the same transaction as the refund or lost-dispute processing; never cleared or overwritten (F-OD2B-03) |
| **`terminal_at`**, **`terminal_event`**, **`terminal_key`** | time; the event recorded as ending the entitlement (`charge_refund` \| `dispute_lost`); and its identifier (the refund key `refund:<charge>:<amount>`, or `payments.stripe_dispute_id`) |

**Terminal consistency checks** (table constraints):
- **all or nothing:** `terminal_state`, `terminal_at`, `terminal_event` and `terminal_key` are either all null or all non-null;
- **pairing:** `terminal_state = 'refunded'` ⇔ `terminal_event = 'charge_refund'`, and `terminal_state = 'dispute_lost'` ⇔ `terminal_event = 'dispute_lost'`;
- **approved only:** they are non-null only when `status = 'approved'`.

A partially populated terminal state cannot be stored.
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
- The one exception is a guard-trigger-checked update of `allowance_restorations` that sets `status` from `proposed` to `approved`, `rejected` or `cancelled` once, with `decided_*`, `*_paid_through` and `approved_txid` set once; and, on an `approved` row only, `terminal_state`, `terminal_at`, `terminal_event` and `terminal_key` set once from null, all four in the same statement (the guard refuses any update that changes a non-null terminal column, or sets only some of them). All other columns are immutable, including the window, and no column is ever cleared.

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

### 7A.5 Trigger T-G `app.restoration_guard_allowance` (before insert on `subscription_allowances`) — F-OD2B-03

**Purpose:** a database-enforced guarantee that no allowance is ever created in the window of a restoration whose payment is terminally refunded or lost, whatever `paid_through` says.

1. Look up the `approved` restoration of `NEW.subscription_id` whose window contains `NEW.period_start`. If there is none, or its `terminal_state is null`, return `NEW` (the insert proceeds and T-R links it).
2. Otherwise return **`NULL`**: PostgreSQL skips the row. No allowance, lot (T-A is after insert and does not fire), link or ledger entry is created.
   - `allocate_current_allowance` already handles "no row inserted" (`returning id into v_id` is null, so it writes no ledger), so it stays unchanged.
   - The org's other credit operations continue normally.

**Why skip and not raise.** Allocation runs inside every credit operation and webhook (`ensure_allowance_locked`). Raising would block all of the organisation's credits until staff intervened. Skipping fails closed **for that window only**.

**Visibility.** T-G writes no audit row, because allocation is attempted on every credit operation in that month. The daily sweep reports any subscription that is entitled while its current period lies in a terminal window (§12), and staff review it.

**Cost.** One indexed lookup on the window index per allowance insert (at most once per period per subscription), shared with T-R. Covered by P-1.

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
| 9 | Minimum tests | §14 (I-14 to I-22 added; I-23 to I-29 for F-OD2B-03) |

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
| `app.set_restoration_terminal(p_payment, p_event, p_key)` → `{transitioned, terminal_state}` | The only writer of the terminal columns. Algorithm H1–H8 in §9.4: it takes the locks, validates the event, **selects the state from the payment's recorded dispute state** (not simply from `p_event`), writes all four terminal columns in one set-once update, and writes one audit record only on a transition | Called only from the §9.1 restored blocks, after the payment's own status update |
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
| Full refund (D6) (`charge.refunded` reaching the full amount) | Each **active** linked allowance: unused credits voided (ledger `subscription_expiry`, key `<refund key>:<allowance>`), status `voided`. `paid_through := least(paid_through, greatest(now(), payment.period_start))` (regular rule). **New:** after the payment row is updated, `app.set_restoration_terminal(payment, 'charge_refund', <refund key>)`. It records `refunded`, or `dispute_lost` if a lost dispute is already recorded on the payment (§9.4 H5), so T-G blocks every later allowance in the window |
| Partial refund | Unchanged existing behaviour: `partially_refunded` plus staff review; nothing voided |
| Dispute opened (D8) | Unused credits of each **active** linked allowance that exists at that moment are restricted |
| Dispute open (until resolved) | Not terminal. Allocation continues in the window (regular D8 parity); new allowances are linked by T-R and are subject to the later outcome |
| Dispute won | All linked allowances: restricted credits released. **Not terminal:** `paid_through` is not changed, so the remaining window periods are granted normally up to `window_end`, the entitlement the payment still pays for. If a full refund had already made the restoration terminal, the win does not clear it |
| Dispute lost | All linked allowances, including those allocated while the dispute was open: released and expired, active ones voided; then `paid_through` truncated. **New:** `app.set_restoration_terminal(payment, 'dispute_lost', <Stripe dispute id>)` (§9.4); `record_dispute` has already recorded `dispute_status = 'lost'` [SRC]. This is the lost-dispute path itself, not a refund |

**Parity, not new policy.** Regular D8 does not hold allowances allocated while a dispute is open; they are removed if the dispute is lost. Restored payments behave identically. Changing that would be a D8 decision and is not made here.

### 9.2 Regular payments (exclusion guard)

The regular range loops in the same three functions gain one predicate, `and not exists (select 1 from public.allowance_restoration_items i where i.allowance_id = a.id)`. A regular payment therefore never acts on an allowance linked to a restoration, even in a future anomaly where a regular invoice's range overlapped a restoration window.

- In every case allowed by E10–E13 the predicate is a no-op.
- Regular allowances are never linked, so regular behaviour is unchanged.

**Static tests:**
- **S-R1:** each function body equals its 3800 body plus exactly the marked restoration block.
- **S-R2:** the regular branch equals its 3800 body plus exactly the exclusion predicate.

### 9.3 Terminal states and regular-payment observations (F-OD2B-03)

**Correction of Rev. 2.** Rev. 2 said a later allocation could create the current period's allowance after a mid-period refund. That is wrong for the normal flow: after truncation `paid_through = T <= app.now()`, so `app.entitled_subscription` returns nothing and allocation stops (§3.2).

**Guarantees for restored payments (Rev. 3):**

| # | Requirement | How it is met |
|---|---|---|
| 1 | Fully refunded restored payment generates no further usable allowance | `terminal_state` set in the refund transaction (`refunded`, or `dispute_lost` where §9.4 P3/P4 apply); T-G skips every later insert in the window, independently of `paid_through` |
| 2 | Lost dispute generates no further usable allowance | `terminal_state = 'dispute_lost'`; same T-G guard |
| 3 | Existing linked allowances treated correctly | §9.1 voids, releases or removes every linked allowance (after the INV-R check) in the same transaction that sets the terminal state |
| 4 | Open dispute | Regular D8 parity: hold at opening, allocation continues, outcome applied to all linked allowances |
| 5 | Dispute won | Release; not terminal; only the window periods the payment still pays for (up to `window_end`, subject to the normal `paid_through` rule) are granted later |
| 6 | Monthly and legacy annual | Monthly: the single window period is either linked and voided, or never created. Annual: months after the terminal event are never created, even if `paid_through` were re-extended |
| 8 | No allowance escapes processing | An allowance in a window exists only if it was inserted before the terminal state, and is then linked by T-R and processed by §9.1 in the terminal transaction. After the terminal state, T-G prevents insertion. Both happen under the balance lock (§10.3) |

**Regular payments: same issue?** Partly, and it is **not changed here** (requirement 9).
- **O-1 (residual, regular).** Regular payments rely on the same truncation. In the normal flow it is sufficient, for the reason above. A regular refunded payment has no terminal guard, so if `paid_through` were later re-extended over its range (an overlapping regular invoice, which Stripe does not normally produce, since proration is non-standard; or a test clock moved backwards), allocation could create an allowance in the refunded range. Range attribution would then make it look like the refunded payment's, without processing. Closing this for regular payments would need an equivalent guard keyed by payment (an architectural change to the regular path) and is a **separate owner decision**. It is not part of OD-2b.
- **O-2 (pre-existing D6 behaviour, regular).** The truncation `least(paid_through, greatest(now(), period_start))` also applies when an **old** invoice is refunded after its period has ended. It then ends the entitlement that a **later** invoice paid for (`paid_through := now()`). Whether D6 intends this is a **separate owner decision**. Restored payments follow the regular rule by parity, so this specification neither fixes nor worsens it.

### 9.4 Terminal-state precedence (Rev. 3.1 clarification)

**Event sequence in the existing design [SRC].** A full refund and a lost dispute are two different Stripe events, handled by two different functions in two different transactions (§3):
- a lost dispute runs `record_dispute` → `app.dispute_release(p_remove => true)`;
- a refund runs `record_charge_refund` → `void_allowance_for_refund`.

The current `record_dispute` never executes the refund path. The opposite statement in Rev. 2 and Rev. 3 described the superseded 1700 function and is corrected here. Both functions take `app.lock_balance(org)` first, so the two transactions for one payment are serialised.

**Rule.** The precedence is technical, not commercial: both states have identical credit effects (§9.1) and both activate T-G for the whole window.

| # | Rule |
|---|---|
| P1 | A full refund on a non-terminal restoration records `refunded` (`charge_refund`, refund key), **unless** a lost dispute is already recorded on the payment (P4) |
| P2 | A lost dispute on a non-terminal restoration records `dispute_lost` (`dispute_lost`, `payments.stripe_dispute_id`) |
| P3 | **Across separate transactions: the first committed terminal event wins.** Both paths take the organisation balance lock first, so the transactions are serialised. The second finds the restoration terminal and changes nothing (H6). This is **not** a general dispute-priority rule: a refund committed before a later lost dispute stays `refunded` |
| P4 | **Within one transaction: a recorded lost dispute takes precedence.** The helper selects the state from `payments.dispute_status` as recorded when it runs (H5), not from `p_event`. Any **valid** call (H4) in a transaction where `dispute_status = 'lost'` is already recorded therefore yields `dispute_lost`. This includes a valid refund-path call, for which the payment must also record a full refund, made before the dispute-path call. The recorded lost dispute affects only **which** state is selected (H5). It never makes an otherwise invalid event valid (H4). No current function combines the two paths (S-R4). Any future combined path must record the dispute state before its first helper call; S-R4 checks this ordering. `record_dispute` already updates the payment before calling `dispute_hold` or `dispute_release` [SRC 1800] |
| P5 | Every transition writes **one** audit record `billing.allowance_restoration_terminal` with: restoration id, payment id, Stripe invoice and charge ids, state, triggering event, its identifier (refund key or Stripe dispute id) and the time |
| P6 | A later event on an already terminal restoration writes no terminal audit. It is still recorded by its own existing audit (`credit.allowance_voided`, `credit.dispute_removed`, `billing.dispute_*`) |

**Helper algorithm `app.set_restoration_terminal(p_payment, p_event, p_key)`** (deterministic; runs inside the caller's transaction):

| Step | Action |
|---|---|
| H1 Locks | `perform app.lock_balance(org)` (a row lock on `credit_balances` that the caller already holds; re-taking it in the same transaction is a no-op). Then `payments` row `FOR UPDATE`, then the payment's `approved` restoration `FOR UPDATE`. This is the §10.3 order. Concurrent calls for the same organisation are serialised by the first lock |
| H2 Restoration | Exactly one `approved` restoration must exist for `p_payment`; otherwise raise `NOT_FOUND` (the helper is called only from restored blocks, so this indicates corruption) |
| H3 Event validation | `p_event` must be `charge_refund` or `dispute_lost`; `p_key` must be non-empty. Otherwise raise `INVALID_TERMINAL_EVENT` |
| H4 Event/state consistency | Each event is validated against its **own** evidence. **`charge_refund`** requires `payments.amount_refunded_minor >= payments.amount_total_minor` (a recorded full refund); a recorded lost dispute does **not** substitute for it. **`dispute_lost`** requires `payments.dispute_status = 'lost'`, a non-empty `payments.stripe_dispute_id`, and `p_key = payments.stripe_dispute_id`. Any other combination raises `INVALID_TERMINAL_EVENT` before anything is written (no terminal column, no audit record): the caller's transaction rolls back, and the webhook is retried and then goes to staff (fail closed). H4 runs before H6, so an invalid call is refused even on an already terminal restoration |
| H5 State selection | If `payments.dispute_status = 'lost'`: (`dispute_lost`, `dispute_lost`, `payments.stripe_dispute_id`), **whatever `p_event` is**. Otherwise, the call is a valid `charge_refund` (H4): (`refunded`, `charge_refund`, `p_key`). H5 runs only after H4 has passed |
| H6 Already terminal | If the restoration's `terminal_state` is not null: change nothing, write no audit, return `{transitioned: false, terminal_state: <existing>}` |
| H7 Atomic write | One statement: `update allowance_restorations set terminal_state, terminal_at = app.now(), terminal_event, terminal_key where id = … and terminal_state is null`, setting all four columns at once. It is protected by the §5.1 checks and the §5.2 guard |
| H8 Audit | Only if H7 updated a row: one `billing.allowance_restoration_terminal` audit record (P5), in the same transaction. Return `{transitioned: true, terminal_state}` |

Because H1 to H8 run in one transaction under the balance lock:
- the four columns and the audit record commit or roll back together;
- two concurrent calls can never both transition;
- a repeated call finds H6.

**Combined sequences (all idempotent; no credit adjustment repeated):**

| Sequence | Result |
|---|---|
| Lost dispute, then a full-refund event for the same charge | Lost transaction: linked allowances released, expired and voided; `paid_through` truncated; `dispute_lost` set. Refund transaction: `amount_refunded_minor` is still 0, so `record_charge_refund` proceeds as today. `void_allowance_for_refund` finds no **active** linked allowance, so it writes no ledger entry and voids 0. The truncation is unchanged, because `paid_through` is already earlier. Payment status → `refunded`, existing behaviour. `set_restoration_terminal` makes no change, so the state stays `dispute_lost` |
| Full refund, then lost dispute | Refund transaction: voids and sets `refunded`. Lost transaction: `dispute_release` finds nothing restricted or available on the voided allowances (writes only when `n > 0`); no change; the state stays `refunded` |
| Replay of the lost-dispute webhook | `record_dispute` returns `duplicate` (previous state `lost`): nothing runs |
| Replay of the refund webhook | `record_charge_refund` returns `duplicate` (`amount_refunded_minor` already equals the total), and `void_allowance_for_refund` also checks its audit key: nothing runs |
| Dispute won | Not terminal (§9.1); never clears an existing terminal state |
| Hypothetical combined transaction (the payment records both a full refund and `dispute_status = 'lost'`; refund-path call first) | First call: H4 passes on the recorded full refund; H5 selects `dispute_lost` with the dispute id; one audit record. Second call (dispute path): H6, no change. Final state `dispute_lost` |

Both states activate T-G for the **entire window** (§7A.5 checks `terminal_state is not null`, not its value), so no later allowance is created in either case.

**Owner decision?** None needed. Which label is recorded does not change credits, refunds, dispute handling or customer outcome; it only records which event ended the entitlement first. D6, D8, O-1 and O-2 are unchanged.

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
| No allowance after a terminal event | `terminal_state` (set once) + T-G (§7A.5); `allocate_current_allowance` unchanged, because a skipped insert yields no ledger and no lot |

### 10.2 Link invariant (INV-R)

For every `approved` restoration, the allowances of its subscription with `period_start` in its window are exactly its item rows. This is maintained by:
- E12 (none exists at approval);
- T-R (every later insert is linked in the same transaction);
- the item PK (no allowance linked twice);
- the immutable window.

It is checked by `app.assert_restoration_links` before any refund or dispute action and by the daily integrity sweep (read-only, reports only; D54 pattern).

### 10.3 Lock order, concurrency and idempotency

**Lock order:**
1. `app.lock_balance(org)` (mandatory and first in **every** path, existing and new);
2. `subscriptions` row `FOR UPDATE`;
3. `payments` row `FOR UPDATE`;
4. `allowance_restorations` row `FOR UPDATE`.

New functions follow steps 1 to 4 in order (a function may skip a level it does not need, as `set_restoration_terminal` skips 2). The existing 3700 refund and dispute bodies keep their inner row order:
- `void_allowance_for_refund` updates the subscription before the payment;
- `dispute_release` locks the payment before updating the subscription.

This cannot deadlock, because every path first holds the same organisation balance lock [SRC].

| Concurrent pair | Outcome |
|---|---|
| Approval vs allocation (`ensure_allowance_locked`) | Both hold the balance lock. If allocation commits first it cannot create a window allowance, because `paid_through <= window_start`. If the approval commits first, later allocation inserts are linked by T-R |
| Approval vs refund or dispute | Balance lock. If the refund or dispute commits first, E3 fails the approval. If it commits after, §9.1 applies to the linked allowances |
| Allocation vs full refund or lost dispute | Balance lock (existing). If allocation commits first, its allowance is linked (T-R) and processed by the refund in its own transaction. If the refund commits first, `terminal_state` is set before commit, so every later allocation finds T-G blocking and `paid_through` truncated. There is no interleaving in which an allowance is inserted after the terminal state without being blocked |
| Refund or lost dispute retried, or both arriving for one payment (separate events, serialised by the balance lock) | §9.4 P3: the first committed terminal event wins. The state is set once, through H6 and H7, with one audit record. Later and replayed events change neither the state nor credits. Existing refund and dispute idempotency is unchanged |
| Two helper calls in one transaction | §9.4 P4 and H5: a recorded lost dispute wins regardless of call order; H6 makes the second call a no-op |
| Dispute won vs allocation | Not terminal; normal allocation and T-R linking |
| Retried allocation in a terminal window | T-G skips again; no row, no ledger, no audit; idempotent |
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
- a daily read-only report of entitled subscriptions whose current period lies in a terminal restoration window (T-G is skipping allocation there), and of restorations whose `terminal_state` disagrees with their payment's status (refunded / dispute lost);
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
| **I-23** | Monthly restoration; current allowance deliberately not yet allocated; full refund mid-period; then allocation attempts | `terminal_state = 'refunded'`; no allowance created; no ledger; balance unchanged |
| **I-24** | As I-23 but `paid_through` re-extended afterwards by a fixture regular invoice overlapping the window (and, separately, by a test clock moved backwards) | T-G skips; no allowance in the window; the sweep reports the entitled terminal window |
| **I-25** | Annual restoration; dispute lost in month 4; test clock advanced to months 5–12 with `paid_through` forced past `window_end` | No allowance for months 5–12; `terminal_state = 'dispute_lost'` |
| **I-26** | Dispute won in month 4 | Not terminal; months 5–12 allocated and linked normally up to `window_end` |
| **I-27** | Annual restoration with linked allowances (one held by the dispute). (a) Lost dispute, then a full-refund event for the same charge; (b) the reverse order; (c) each webhook replayed; (d) direct SQL test of the helper in **one** transaction: approved restoration; payment fixture recording a full refund (`amount_refunded_minor = amount_total_minor`) **and** `dispute_status = 'lost'` with a `stripe_dispute_id`; call `set_restoration_terminal(payment, 'charge_refund', <refund key>)` first, then `(payment, 'dispute_lost', <dispute id>)`, then once more with `charge_refund`; (e) negative case in a separate transaction: approved non-terminal restoration; payment with `dispute_status = 'lost'` and a `stripe_dispute_id` but **no** full refund (`amount_refunded_minor < amount_total_minor`); call `set_restoration_terminal(payment, 'charge_refund', <refund key>)` | (a) separate transactions, lost first: `dispute_lost`. (b) separate transactions, refund first: `refunded` (first committed wins, not dispute priority). In both, each linked allowance is voided or expired exactly once (ledger entries counted per allowance), the second event writes no `subscription_expiry` or `dispute_*` ledger entry, and there is exactly one `billing.allowance_restoration_terminal` audit. (c) `duplicate`; nothing changed. (d) The first call returns `transitioned: true` with `dispute_lost`. The final row has `terminal_state = 'dispute_lost'`, `terminal_event = 'dispute_lost'`, `terminal_key` equal to the Stripe dispute id, and `terminal_at` set (all four consistent). The second and third calls return `transitioned: false` and leave all four columns unchanged. Exactly one terminal audit record exists. A direct `update` of any terminal column is refused by the guard. After cases (a) to (d), allocation attempts with `paid_through` forced past `window_end` create no allowance. (e) The call raises `INVALID_TERMINAL_EVENT`. All four terminal columns stay null, no `billing.allowance_restoration_terminal` audit record exists, and nothing else is written |
| **I-28** | Concurrency: allocation vs full refund in both commit orders | Either linked and voided, or never created; never an active linked allowance after the terminal state |
| **I-29** | Regular payment refund, with and without restorations present | Identical to 3800 behaviour (T-G and T-R inert for unlinked windows) |
| S-R1, S-R2 | Static body identity (§9.2) | As stated |
| S-R4 | `record_dispute` calls neither `record_charge_refund` nor `void_allowance_for_refund`. In every function that calls `app.set_restoration_terminal`, the `payments` update recording the dispute state or refund comes before the call. The terminal columns are written only by `app.set_restoration_terminal` (§9.4 P4, H4, H7) | As stated |
| S-R3 | `allocate_current_allowance`, `entitled_subscription`, T-A and the period guard unchanged from 3800 | As stated |
| M-1, M-2 | Migration pre/post conditions; rollback refused once any restoration exists | As stated |
| P-1 | D-R3-4 performance on allocation, refund and dispute paths (T-G and T-R added) | Both limits |

---

## 15. Implementation sequence and rollback (only under R-D4b)

1. **Migration 3900:**
   - tables, guards, RLS and triggers T-G and T-R;
   - the functions;
   - the restoration block and exclusion predicate in the three refund/dispute functions;
   - a guarded rollback, refused once any `allowance_restorations` row exists, that restores the 3800 bodies and drops T-G and T-R before first use.
2. Server evidence helper (read-only `retrieveInvoice`).
3. Staff tooling (script or server action).
4. Tests (§14) and docs (`schema.md`, `credit-engine.md`, the `jobs.md` runbook, the register).
5. Independent audit, then owner acceptance.

**Dependencies:**
- needs Stage 7.4b migration 3800 (`subscription_terms`);
- may be implemented with Stage 7.4b or immediately after it;
- either way only under its **own** R-D4b instruction.

---

## 16. Owner decisions required by this specification (as proposed; decided 2026-12-17, see the status block)

| # | Decision | Recommendation |
|---|---|---|
| **R-D1** | Restoring allowance periods that have already ended | (ii) restore with expiry one allowance period after restoration; the fault was in our processing, and the quantity is capped at the missed allowance |
| **R-D2** | Time limit for proposing a restoration | Proposed: 120 days after the payment's `paid_at`. This is a **proposed operational limit**, not a verified Stripe or card-network requirement. The Rev. 1 rationale for it has not been independently validated, and no legal, accounting or Stripe validation is implied. Older cases go to staff review outside this mechanism. The limit needs the owner's explicit approval |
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
| Allowance created after a terminal refund or lost dispute (F-OD2B-03) | `terminal_state` set in the terminal transaction; T-G blocks any later insert in the window, independently of `paid_through` (§7A.5, §9.3) |
| Inconsistent terminal state or audit (F-OD2B-04, F-OD2B-05) | Single helper H1–H8: each event validated against its own evidence (a lost dispute never substitutes for a full refund, H4); state chosen from the recorded dispute state only after validation (H5); one set-once statement for all four columns; consistency checks (§5.1); guard (§5.2); audit only on transition; I-27(d), S-R4 |
| T-G skipping allocation silently | Deliberately scoped to terminal windows; daily read-only report; staff review |
| **Observation O-1** (regular payments; §9.3) | No terminal guard for regular refunded payments if `paid_through` is later re-extended over their range. Separate owner decision; not changed here |
| **Observation O-2** (regular payments; §9.3) | Refunding an old invoice after its period truncates the entitlement of a later invoice. Separate owner decision on D6 intent; not changed here |

**This mechanism remains unimplemented. The specification is not approved (R-D4a) and implementation is not authorised (R-D4b). V1 execution and production are not authorised.**
