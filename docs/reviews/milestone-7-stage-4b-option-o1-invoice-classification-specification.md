# Milestone 7 — Stage 7.4b: Option O-1 specification (invoice classification inside the write call)

**Status: SPECIFICATION — REVISION 6.**
- **Design approved by the owner, with conditions:** O1-D0, 2026-12-18, subject to conditions C-1 to C-8 of the first independent review.
- **Revision 3** corrected the findings R2-01 to R2-10 of the independent review of revision 2, and removed DV-1 by owner decision (exact currency equivalence, §5.2).
- **Revision 4** corrects the findings N-01 to N-08 of the focused independent review of revision 3, and the unambiguous editorial items among N-09 to N-14. No approved decision changes.
- **Revision 5** corrects the three Low findings R4-01 to R4-03 of the focused independent review of revision 4. Documentation only; no approved decision changes.
- **Revision 6** corrects O-T10 (owner finding): the subscription observation's own allowance and ledger effects (`app.ensure_allowance_locked`) are part of the expected state after a line-pagination error, distinct from the failed invoice's own effects. Documentation only; no approved decision changes.
- **Review status:** the focused independent review of revision 4 (`483c9da`) returned APPROVE WITH CONDITIONS, the conditions being R4-01 to R4-03. Revisions 5 and 6 await owner verification; neither has itself been independently reviewed.
- **Not authorised:** implementation (O1-D10) and the measurement checkout (O1-D7).
- **Stage 7.4b:** NOT ACCEPTED.

This is a design document. Nothing in it has been implemented, tested or measured.

**Date:** 2026-12-18

**Baselines:**
- approved 7.4b specification: `2ec84d55661a349fd95a9a4626644b403949a613`;
- approved performance-correction specification: `5be6926`;
- implementation: `39e04be` (application `f9af4cf`; migrations up to `20261218003850`);
- independent audit and performance investigation: `9c0ebbd`;
- O-1 specification, revision 1: `1dccf6a42e57f0a425997de5fefb828bed8e355b`;
- independent design review of revision 1: `4a21795ad0a6d96570a43a56bac290c35206458b` (`docs/reviews/milestone-7-stage-4b-option-o1-independent-design-review.md`);
- O-1 specification, revision 2: `935a5e0fb926e35dbab888f04391ae160dcbc00f`;
- independent review of revision 2: `929d509bb8fe2f4ca8b7cb09d9f3b6f070f4ae91` (`docs/reviews/milestone-7-stage-4b-option-o1-revision-2-independent-review.md`);
- O-1 specification, revision 3: `c0bd59c0dbb46241dae0fbda3c2c806e08974408`;
- focused independent review of revision 3: `7e7b54e721a655d9d0f6495772f67200bd5e7a9f` (`docs/reviews/milestone-7-stage-4b-option-o1-revision-3-independent-review.md`);
- O-1 specification, revision 4: `7a8267c8bf457da9e6ba8178f7366de0a4674d84`;
- focused independent review of revision 4: `483c9da1822cda160befb7d84bee63643a86a34b` (`docs/reviews/milestone-7-stage-4b-option-o1-revision-4-independent-review.md`).

**Context:**
- The 3850 correction is implemented, but Option B fails D-R3-4 in two 8-session first-sight rounds (implementation report §12).
- The investigation measured two things:
  - a systematic added cost of +0.7 to +2.2 ms mean;
  - per-round 8-session noise with a standard deviation of about 2.9 ms.
- It identified O-1 (one fewer round trip) as the technically justified correction (investigation §2.8).

## Revision history

| Revision | Commit | Content |
|---|---|---|
| 1 | `1dccf6a` | First specification of O-1a |
| — | `4a21795` | Independent design review of revision 1: **APPROVE WITH CONDITIONS** (C-1 to C-8; findings F-01 to F-17; discrepancies P-1 to P-13) |
| 2 | `935a5e0` | Owner design decisions recorded (O1-D0 to O1-D6, O1-D8, O1-D9, O1-D11; §17). C-1 to C-8 addressed (table below). Pre-existing findings F-13 and F-14 recorded as separate unresolved issues, outside O-1 |
| — | `929d509` | Independent review of revision 2: **APPROVE WITH CONDITIONS**. C-1, C-2, C-4, C-6 PASS; C-3, C-5, C-7, C-8 PARTIAL. Findings R2-01 to R2-10. DV-1 to be decided by the owner or corrected |
| 3 | `c0bd59c` | **Owner decision: DV-1 rejected** as an exception; exact currency equivalence is required. The client normalises the currency with JavaScript `toUpperCase()` during extraction, and SQL compares it exactly (§4.1, §5.1, §5.2). R2-01 to R2-10 corrected (table below) |
| — | `7e7b54e` | Focused independent review of revision 3: **APPROVE WITH CONDITIONS**. R2-01, R2-03, R2-07, R2-09, R2-10 PASS; R2-02, R2-04, R2-05, R2-06, R2-08 PARTIAL. New findings N-01 (Medium), N-02 to N-08 (Low), N-09 to N-14 (Informational). Conditions: correct N-01 to N-08 |
| 4 | `7a8267c` | N-01 to N-08 corrected; N-09, N-10, N-11, N-13 and N-14 corrected; N-12 noted (table below). Documentation only. No approved decision changed |
| — | `483c9da` | Focused independent review of revision 4: **APPROVE WITH CONDITIONS**. N-01 to N-08 PASS. New findings R4-01 to R4-03 (Low), R4-04 to R4-08 (Informational). Conditions: correct R4-01 to R4-03 (documentation only) |
| 5 | `102e1e0` | R4-01 to R4-03 corrected (table below). R4-04 to R4-08 not changed (Informational, not blocking). Documentation only. No approved decision changed |
| 6 | this commit | O-T10 corrected (owner finding, below): the observation-owned allowance allocation, expiry and ledger effects of `app.ensure_allowance_locked` are separated from the failed invoice's own effects; the test procedure is a snapshot after observation followed by a comparison. Wording in §7.2, §7.4, §12.5 step 5 and §18 item 6 aligned. Documentation only. No approved decision changed |

### Resolution of the first review's conditions (revision 2; as corrected by revision 3)

| Condition | Finding | Resolution in revision 2 | Sections |
|---|---|---|---|
| **C-1** Null-safe classification | F-01, F-07 | The SQL classifier is normative and null-safe throughout. It uses `IS DISTINCT FROM` / `IS NOT DISTINCT FROM`, and treats `''` as falsy exactly where TypeScript does. A missing or empty price can never be regular. Precedence is unchanged. F-07 is resolved by replicating JavaScript semantics: `null === null` matches. The named O-T4 cases are added. Revision 3 makes the currency rule exactly equivalent too (DV-1 removed) | §5.1, §5.2, §13 (O-T4, O-T5) |
| **C-2** Line completeness | F-02, P-7 | The "100 = Stripe's page" premise is removed: the embedded page holds the first 10 lines by default. The client paginates `lines` when `has_more` is true, up to a fixed bound of 1,000 lines. Completeness is passed explicitly (`lines_complete`). An incomplete list is recorded as non-standard `multiple_or_missing_lines`, never regular and never `INVALID_INPUT`. There is no line cap in SQL. The fake models `has_more` and line pagination. Revision 3 (R2-04) states the bound as at most 10 pages of 100 and adds termination and consistency guards | §4.1, §5.1, §7.4, §12.1, §12.5, §13 |
| **C-3** Structural errors versus anomalies | F-03 | `INVALID_INPUT` is limited to a closed list of structural errors (S1–S7). Anomalies the classifier handles (line count, completeness, prorations, prices, currency mismatch, amount mismatch, null currency or total) are classified and **recorded** as non-standard, with the payment row and charge link, so refunds and disputes stay traceable. Revision 3 (R2-01) adds the inputs the unchanged write functions refuse (W1–W5), which stay pre-existing permanent failures | §4.1, §4.1.1, §7.4 |
| **C-4** Shared SQL implementation | F-05, P-13 | One internal helper, `app.subscription_invoice_context`, performs the common steps for both public functions: validation, organisation check, lock and locked re-read, C-2 read, multiple-request check, deferral and terms. Classification exists in exactly one function and is used only by the paid path. The failed path keeps the balance lock (Option A, O1-D4) | §4.2, §4.3, §4.4, §8 |
| **C-5** Stronger differential tests | F-06 | Added: an extraction-inclusive oracle over at least 5,000 generated Stripe-shaped invoices, with defined dimensions and distributions; a differential O-T6 harness comparing complete normalised state between a 3850 database driven by a verbatim reference copy of the 3850 invoice path and a 3860 database driven by the O-1 path; the missing cases. Fault injection uses only test-created triggers in disposable databases. There is no production fault hook. Revision 3 (R2-05) makes the reference copy self-contained and lists the compared state table by table | §13 |
| **C-6** Low-severity corrections | F-07 to F-12 | Classifier STABLE (F-08). `app.billed_product_key` SECURITY INVOKER (F-08). Locked re-read raises `NOT_FOUND` (F-09). The unreachable terms fallback is removed and fails safe (F-09). Operator-visible error texts preserved, with the remaining intended changes listed (F-09, P-9). Normative `new Date(x).toISOString()` formatting with byte-for-byte payload comparison (F-10). 3850 guard by function name, in the first `do` block, before `set_config`, with an unchanged-database test (F-11). READ COMMITTED asserted at the start of each public function, with tests (F-12) | §4, §5, §6.2, §11.3, §12.3, §13 |
| **C-7** Request counts | F-04 | O1-D11 recorded: eight PostgREST requests for regular `invoice.paid`, seven for `invoice.payment_failed`. Required, not sufficient. Applied in §0, §8, §13 (O-T7), §14, §18 and Appendix A. D-R3-4 unchanged. Non-standard counts corrected in revision 3 (R2-02) | §0, §8, §13, §14, §17, §18, App. A |
| **C-8** Specification corrections | P-1 to P-11 | Every citation, count and description corrected (table §1.4). The revision-2 P-5 count was itself wrong and is corrected in revision 3 (R2-02) | §1.4 and throughout |

### Resolution of the revision-2 review findings (revision 3)

| Finding | Severity | Resolution in revision 3 | Sections |
|---|---|---|---|
| **R2-01** Anomalies the unchanged write functions refuse | Medium | The claim "every data anomaly is recorded" is withdrawn. Inputs are now split into four classes: structural errors (S1–S7); anomalies the classifier handles and the write functions record; inputs the unchanged write functions refuse (W1–W5: non-integer or out-of-range amounts, a payment currency that does not fit `char(3)`, negative amounts on paths that do not clamp, other column constraints); and what genuine Stripe data can contain. W1–W5 are pre-existing, identical on 3850, unreachable from Stripe-typed data, and tested as "500, nothing written, identical to 3850". No write function is changed | §4.1, §4.1.1, §7.4, §13 O-T5, O-T6, O-T11, §18 |
| **R2-02** Non-standard request counts | Medium | Counts now include the handler-level `alertReview` request for every needs-review outcome. A first-time non-standard paid invoice is 9 + k today and **8** after O-1. The k product lookups move inside the single database call and are no longer PostgREST requests. The duplicate case, the observation alert, the duplicate-subscription notice and the reconciliation boundary are defined separately. *Revision 4 corrects the optional requests (N-02, N-03)* | §0, §1.1, §1.4 P-5, §8, §13 O-T7, App. A |
| **R2-03** DV-1 | Low (governance) | **Removed by owner decision.** The extraction normalises the currency to `(inv.currency ?? '').toUpperCase()`, exactly the oracle's own expression. SQL compares it with the stored currency using exact `IS DISTINCT FROM`, with no `upper()`, regular expression, collation or locale dependence. The oracle is unchanged. The ten required currency cases are named | §4.1, §5.1 rule 7, §5.2, §13 O-T4, O-T5 |
| **R2-04** Pagination termination | Low | *Completeness rule tightened in revision 4 (N-01).* At most 10 pages of at most 100 lines (hard bounds); stop and mark incomplete on an empty page with `has_more`, a repeated cursor, a repeated line id, an oversized page, or a listing inconsistent with the embedded lines. A Stripe error leaves the list unavailable: 500, retried, nothing written (*scoped in revision 5, R4-02: no invoice-derived write; observation writes stay*). Incomplete lists are never regular. The oracle domain is redefined: exact equivalence on complete lists; a stated fail-closed rule on incomplete lists | §5.2, §5.4, §12.5, §13 |
| **R2-05** O-T6 reference copy | Low | The full dependency closure is named and copied verbatim from `39e04be`, with a byte-identity check. The invoice-only reference dispatcher, the reference handler (begin, alert, finish) and the reconciliation driver are defined. R and N use the same `embeddedLineLimit`. The compared state is listed table by table | §13 O-T6 |
| **R2-06** Error-text table | Low | §12.3 rewritten: exact texts for the paid and the failed path, existing and new errors, the new `NOT_FOUND` cases, and a precise mapping rule (prefix match after the `rpc` prefix, not a substring) | §12.3 |
| **R2-07** S4 "today" column | Low | Corrected: today a null line `end` is recorded (C-2 checks only starts; `paid_through` is unchanged through `greatest`). O-1 refuses it. Unreachable, because Stripe's line `period.end` is non-nullable. The validation rule is unchanged | §4.1 |
| **R2-08** Long invoices under the lock | Info | Workload for a 1,000-line invoice documented (up to about 2,000 indexed lookups under the balance lock); bounded; O-T9(d) includes a 1,000-line invoice | §6.4, §13 O-T9 |
| **R2-09** Unused helper argument | Info | `p_stripe_invoice_id` removed from the helper. The public functions check it with their other arguments | §4.2–§4.4, §11.1 |
| **R2-10** Editorial | Info | `v_terms`, `v_cls` and the uuid extraction defined; the "shared textually" wording corrected; signatures, arguments and return values aligned throughout | §4.2–§4.4 |

### Resolution of the revision-3 review findings (revision 4)

| Finding | Severity | Resolution in revision 4 | Sections |
|---|---|---|---|
| **N-01** Short listing passes the consistency check | Medium | When the embedded list has `has_more = true`, completeness now also requires **more** obtained lines than embedded lines, with the embedded ids as an exact prefix. A listing no longer than the embedded page is incomplete even if every id matches. The lines used for every incomplete outcome are fixed: the obtained lines only if they are consistent and more numerous than the embedded lines, otherwise the embedded lines. Five named cases added (P-1 to P-5). Unavailable data (a Stripe error) stays distinct: 500, retried, nothing written (*scoped in revision 5, R4-02: no invoice-derived write; observation writes stay*) | §5.2, §5.4, §12.5, §13 (fake, O-T5, O-T6), §18 item 6 |
| **N-02** Duplicate-subscription alert on the invoice paths | Low | The "+2" was unreachable: a duplicate subscription returns before the invoice-level alert, and its two `enqueue_job` requests come from the handler-level alert. It is now a separate row, 6 today and 6 with O-1. The only reachable invoice-level observation alert is `TERMS_CHANGED` (held, never regular), +1 on both paths | §1.1, §0, §13 O-T7, App. A |
| **N-03** Optional requests inside `observeSubscription` | Low | Listed: `subscription_ended` and `cancellation_scheduled` e-mails, `withdraw_plan_change` and its release job, and the observation alert. All are identical today and with O-1. O-T7 fixtures for the 8/7 criterion must trigger none of them; each is counted separately in its own case | App. A, §13 O-T7 |
| **N-04** §12.3 rows | Low | Non-existent `record_invoice_non_standard: UNKNOWN_PRODUCT` removed; `FORBIDDEN: payment belongs to another organisation` added for the regular paid and the failed path (`app.upsert_payment`); "the client stops" corrected (the client falls back to the observation's terms); subscription-`FORBIDDEN` rows marked reachable only by direct call. Every row re-checked against its source | §12.3 |
| **N-05** Ledger missing from O-T6 | Low | `credit_transactions` added (every column except `id` and `created_at`), and `subscription_terms`, `plan_change_requests`, `subscription_changes`, `subscription_change_resolutions` as tables O-1 must not write. Credit lots named by their table, `credit_grants` | §13 O-T6 |
| **N-06** Byte checks overstated | Low | Replaced by a declaration-level diff check: every top-level declaration and import of `webhook.ts` and `stripe.ts` outside a closed list of permitted changes must be byte-identical to `39e04be`, and `emails.ts` with its transitive `lib/` imports must be byte-identical as files. The `SupabaseClient` type import is listed | §13 O-T6 |
| **N-07** Clamp semantics | Low | The non-standard clamp is specified in `numeric`, mirroring `Math.max(x, 0)` before the `::int` cast. A negative non-integer amount on the non-standard path becomes 0 and is recorded (class A), as today; W1 is narrowed accordingly. Cases added to O-T11 and O-T6 | §4.1.1, §4.3 step 7, §13 |
| **N-08** Long-invoice workload | Low | §6.4 corrected: the ~2,000-lookup case is new under O-1 (today's worst case is about 20 lookups, on the embedded page). O-T9(d) fixture specified (1,000 lines, distinct non-empty non-plan prices, amounts ≥ 0). It reports execution time, lock hold time and the wait of a concurrent same-organisation operation. No threshold is approved, so the result is informational and goes to the owner | §6.4, §13 O-T9 |
| N-09 W4 wording | Info | Corrected: a negative subtotal or tax can reach the unclamped regular path with either tax mode | §4.1.1 |
| N-10 Citations | Info | Rule 7 at `webhook.ts:616`; `applyInvoiceFailed` lines 769–797 | §1.2, §4.1 |
| N-11 Variable notation | Info | `v_terms` and `v_sub` are declared without initialisers and assigned after step 3 | §4.3 |
| N-12 Edges of string equality | Info | Noted under class D: exact equality relies on the deterministic default collation of `text` equality and a lossless JSON round trip; strings `jsonb` cannot hold are refused at the RPC boundary, as today | §4.1.1 |
| N-13 Tense; register wording | Info | "prove(s)" for future tests changed to "must prove"; the register's O1-D10 bullet updated | §5.2, §11.3, register |
| N-14 Inactive plan prices | Info | Added to the O-T5 generator (5 %) | §13 |

### Resolution of the revision-4 review findings (revision 5)

| Finding | Severity | Resolution in revision 5 | Sections |
|---|---|---|---|
| **R4-01** `credit_transactions.grant_id` missing from the O-T6 column list | Low | `grant_id` added to the explicit list, mapped through the seeded id generator like the other identifiers. It was added by migration 3100 and is set by the lot triggers on every new ledger row. The rule "every column except `id` and `created_at`" and the ledger comparison scope are unchanged | §13 O-T6 |
| **R4-02** "Nothing written" for a Stripe error during line completion | Low | Line completion runs **after** the subscription observation, so the observation's writes may already be committed. The wording now states the exact guarantee: the Stripe error propagates, the webhook answers 500 and Stripe retries; no invoice classification is completed; no invoice-derived payment, charge link, allowance or `paid_through` change is committed; the observation's committed writes stay and are not rolled back. The comparison with a `retrieveInvoice` error (which runs **before** the observation) is replaced by an explicit distinction. A page-level Stripe error is **excluded** from the O-T6 R-versus-N scenarios (R never pages, so the fault cannot occur in R) and is tested on N alone in O-T10. No design change | §7.2, §12.5 step 5 and "Incomplete versus unavailable", §13 O-T6, O-T10, §18 item 6 |
| **R4-03** O-T6 "unchanged from the fixture" clause | Low | Removed. Every invoice event observes the subscription, which may legitimately write `subscription_terms` (the `initial` row on first sight), `subscription_changes`, `plan_change_requests` and audit rows. The four tables must be **identical in R and N** after every scenario, which is what proves O-1 adds no write to them. A fixture-level "unchanged" assertion is kept only for scenarios whose preconditions exclude observation writes (stated in O-T6) | §13 O-T6 |

### Owner finding on O-T10 (revision 6)

Revision 5's O-T10 asserted "no allowance" and "no invoice-derived ledger row" after a line-pagination error. That is imprecise: the observation itself calls `app.ensure_allowance_locked`, which can legitimately allocate an allowance and write ledger rows before line completion runs. Revision 6 states the observation-owned effects (§7.2 "Observation-owned allowance and ledger effects") and rewrites O-T10 as a snapshot-and-compare procedure. Only the failed invoice's own effects must be absent. No design change.

---

## Contents

- [0. Summary](#0-summary)
- [1. Existing workflow](#1-existing-workflow)
- [2. Proposed architecture](#2-proposed-architecture)
- [3. Affected functions and call paths](#3-affected-functions-and-call-paths)
- [4. Function designs](#4-function-designs)
- [5. Classification inside the database](#5-classification-inside-the-database)
- [6. Transactions, snapshots, locking and security](#6-transactions-snapshots-locking-and-security)
- [7. Idempotency, retries, anomalies and billing state](#7-idempotency-retries-anomalies-and-billing-state)
- [8. `invoice.paid` and `invoice.payment_failed`](#8-invoicepaid-and-invoicepayment_failed)
- [9. First sight, initial terms and historical classification](#9-first-sight-initial-terms-and-historical-classification)
- [10. Concurrency risks and failure modes](#10-concurrency-risks-and-failure-modes)
- [11. Migration, rollback and permissions](#11-migration-rollback-and-permissions)
- [12. Application integration](#12-application-integration)
- [13. Tests](#13-tests)
- [14. Performance measurement plan](#14-performance-measurement-plan)
- [15. Changes to the approved Stage 7.4b design](#15-changes-to-the-approved-stage-74b-design)
- [16. Risks](#16-risks)
- [17. Owner decisions](#17-owner-decisions)
- [18. Acceptance criteria](#18-acceptance-criteria)
- [19. Boundaries](#19-boundaries)
- [Appendix A. Request counts](#appendix-a-request-counts)
- [Appendix B. Sources inspected](#appendix-b-sources-inspected)

---

## 0. Summary

**Feasibility.** Classification can be done inside the existing write operation without weakening the billing, security, transaction or idempotency guarantees. The design changes in §15 are approved by the owner, subject to C-1 to C-8 (O1-D0).

**What O-1 does.**
- Two new public database functions record a subscription invoice in **one request**: one for paid invoices and one for failed invoices.
- Before the call, the client completes the invoice lines if Stripe marks them incomplete (§12.5) and extracts the inputs, normalising the currency with JavaScript `toUpperCase()` exactly as the oracle does (§4.1). Extraction applies no classification rule.
- Both public functions call **one shared internal helper** (§4.2). Inside one READ COMMITTED transaction, the helper:
  1. validates the structure of the inputs;
  2. checks the organisation;
  3. takes the organisation's balance lock and locks the subscription row;
  4. reads the invoice's own period, the open plan-change request and the terms of that period (the existing C-2 function);
  5. applies the deferral rule.
- The paid function then classifies the invoice (one SQL classifier, §5) and calls the **existing, unchanged** `record_invoice_paid` or `record_invoice_non_standard`.
- The failed function calls the **existing, unchanged** `record_payment_failed`.
- The invoice paths therefore lose the separate C-2 request.

**Request counts** (O1-D11; required, not sufficient):

| Path | Today (3850) | After O-1 |
|---|---:|---:|
| `invoice.paid`, regular with e-mail (the Option B path) | 9 | **8** |
| `invoice.payment_failed` | 8 | **7** |
| `invoice.paid`, non-standard, first recording (handler alert included) | 9 + k (+1 if `CHANGE_PENDING` was hit) | 8 |
| `invoice.paid`, non-standard, duplicate | 8 + k (+1 if `CHANGE_PENDING` was hit) | 7 |

- k is the number of `product_for_stripe_price` requests made by `billedProductKey` today (§1.4 P-5). Under O-1 the same lookups run inside the single database call, so they are not PostgREST requests.
- The O1-D11 criterion (8 and 7) concerns the two regular rows. The non-standard rows are specified so that O-T7 tests them; they are not proof that every path saves the same.
- The counting boundary and the optional requests (the `TERMS_CHANGED` observation alert, the observation e-mails, the plan-change withdrawal and its release job) are defined in Appendix A. They are the same today and with O-1. A duplicate subscription is a separate handler-level case (6 requests in both).

**Unchanged:**
- C-1, C-2 and `observe_subscription` (O1-D6);
- the event ledger;
- `link_payment_charge` (O1-D8), e-mail queueing and outcomes;
- the existing write and rule functions;
- the switches (off).

**Main design changes (approved with conditions, §17):**
- The classification rules (7.4a §A.1) move from TypeScript into SQL. The TypeScript classifier stays as the independent test oracle (O1-D2).
- The deferral check uses the database clock (O1-D3).
- The invoice-period reads run under the balance lock.
- The failed-invoice path takes the balance lock (O1-D4 = A).
- The 3850 rollback gains a name-based guard (O1-D5).
- The client paginates invoice lines when Stripe marks them incomplete, within hard bounds (C-2, R2-04).
- The client normalises the invoice currency with JavaScript `toUpperCase()` during extraction; SQL compares it exactly (owner decision removing DV-1).

**Expected effect (an estimate, not a measurement).** About −1.9 ms at p50 with one session and about −3.4 ms with eight, compared with 3850 (§14.4). That is larger than the measured systematic cost.
- The one-session estimate is credible.
- The eight-session magnitude is uncertain (review F-15).

**Known measurement risk.** Even with zero true overhead, the per-round D-R3-4 check can fail from noise (§14.5). The modelled figure (about 35 % for at least one of 12 per-round checks) is **indicative only**: it rests on six A/A values, and its plausible range runs from a few per cent to over half. This is stated before measurement. It is not a reason to change any threshold.

---

## 1. Existing workflow

Current code is at `39e04be`: `lib/payments/webhook.ts` (unchanged since `f9af4cf`) and migrations up to 3850.

### 1.1 `invoice.paid` (`applyInvoicePaid`, `webhook.ts` lines 676–767)

| # | Step | PostgREST requests |
|---|---|---|
| 1 | `begin_stripe_event` (event ledger, duplicate check) | 1 |
| 2 | `retrieveInvoice` (Stripe API; `expand: ['payments']`; `lines` **not** paginated, `has_more` not read) | — |
| 3 | `observeSubscription`: `retrieveSubscription` (Stripe), then `org_for_stripe_customer`, C-1 `subscription_observation_context`, `observe_subscription` | 3 |
| 3a | `alertReview` inside `applyInvoicePaid`, only when the **observation** needs review and returned terms. Reachable only for `TERMS_CHANGED` (held; the invoice is then never regular). One `enqueue_job`. A duplicate subscription returns with no terms before this step (`webhook.ts:685`); its alert is the handler-level one (Appendix A). Other optional requests inside `observeSubscription` are listed in Appendix A | (1) |
| 4 | `invoiceContext`: C-2 `invoice_classification_context` gives the period line, the open request and the terms of the period; `singleOpen` throws if more than one request is open | 1 |
| 5 | `deferIfAwaitingAcceptance` (TypeScript, application clock `deps.now?.() ?? new Date()`) | — |
| 6 | `classifyInvoice` (TypeScript, pure; 7.4a §A.1) | — |
| 7a | Regular: `record_invoice_paid`. If it raises `CHANGE_PENDING`, fall through to 7b (catch at lines 730–734) | 1 |
| 7b | Non-standard: `billedProductKey`, then `record_invoice_non_standard` (amounts clamped at lines 749–753) | k + 1 |
| 8 | `link_payment_charge` | 1 |
| 9 | Regular, `subscription_create` or `subscription_cycle`: `queueBillingEmail` (`enqueue_job`) | 1 |
| 10 | Handler-level `alertReview` (`webhook.ts:97`), when the **invoice outcome** is `needs_review` (a newly recorded non-standard invoice): one `enqueue_job` | (1) |
| 11 | `finish_stripe_event` | 1 |

The Option B path (regular, with an e-mail, no review alert) takes **9 requests**: steps 1, 3 (three), 4, 7a, 8, 9 and 11.

### 1.2 `invoice.payment_failed` (`applyInvoiceFailed`, lines 769–797)

Steps 1–5 as above, then:
- `record_payment_failed`;
- `queueBillingEmail('renewal_failed')` (no period in the payload);
- `finish_stripe_event`.

That is **8 requests**.

### 1.3 Database side

**C-2** (`invoice_classification_context`, 3850) is STABLE, SECURITY INVOKER, empty `search_path`, `service_role` only. It runs in its own transaction, without the balance lock.
- **Period line.** It skips null and empty prices. It calls `product_for_stripe_price` per line **until** the first line whose key starts with `plan_`, then stops (`exit`). `product_for_stripe_price` counts only `active` products. Proration lines and negative amounts are not skipped.
- **Other reads.** The open-request read (by Stripe subscription id), then `subscription_terms_for_invoice`.
- **Organisation check.** C-2 makes none itself. The `FORBIDDEN` (42501) for another organisation comes from `subscription_terms_for_invoice`, which it calls.

**The write functions** (3800 lines 1114–1271; unchanged by 3850) are SECURITY DEFINER:

| Function | Locks taken | Missing subscription |
|---|---|---|
| `record_invoice_paid` | `app.lock_balance(org)`, then the subscription row `for update` (organisation-filtered). Raises `CHANGE_PENDING` if `app.subscription_change_pending` | `NOT_FOUND` (P0002) |
| `record_invoice_non_standard` | the same; then the payment row `for update` | `NOT_FOUND` (P0002) |
| `record_payment_failed` | **none**; plain organisation-filtered read | no error; records no period |

**`app.now()`** (foundation lines 72–77) is `coalesce(app.clock_override.fixed_now, now())`. `now()` is the transaction start time, fixed before any lock wait.

### 1.4 Corrections to revision 1 (C-8)

| # | Revision 1 said | Correct (verified at `39e04be`) |
|---|---|---|
| P-1 | Fallback expression at "line 645" | `webhook.ts:647` (`lines[0]?.period.start ?? inv.period_start`) |
| P-2 | `CHANGE_PENDING` catch at "lines 734–738" | `webhook.ts:730–734` |
| P-3 | Amount clamps at "lines 753–757" | `webhook.ts:749–753` |
| P-4 | C-2 "calls `product_for_stripe_price` per line" | Skips null and empty prices; calls it per line only **until the first `plan_` match** (§1.3) |
| P-5 | Non-standard today "9 + one request per priced line" | **9 + k** for a first recording, **8 + k** for a duplicate. k is the number of lines with a non-empty price and `amount >= 0` examined by `billedProductKey` **up to and including the first `plan_` match** (all such lines if none matches). **Plus one** if the regular class first hit `CHANGE_PENDING`. The 9 includes the handler-level `alertReview` request for the `needs_review` outcome (`webhook.ts:97`). A duplicate returns `processed`, so it has no handler alert. *Revision 2 gave "8 + k" for the first recording, which omitted that request; corrected in revision 3 (R2-02).* |
| P-6 | `FORBIDDEN` "as C-2 does today" | Raised by `subscription_terms_for_invoice` inside C-2. Earlier in the same webhook, `observe_subscription` raises it too (3800:993–995) |
| P-7 | Cap of 100 lines = "Stripe's default line page" | The embedded `lines` list holds the first 10 lines by default and carries `has_more`. The line-items endpoint pages at most 100 per request. The current retrieval does not paginate. Resolved by §4.1 and §12.5 (C-2) |
| P-8 | "null `stripe_price_id` never matches", described as "same" as TypeScript | In TypeScript, `linePrice(l) === terms.stripe_price_id` is true when both are null. Resolved by replicating it (§5.2, F-07) |
| P-9 | Other errors differ only "by the function name in the prefix" | The multiple-open-requests text was thrown by the client (`plan_change_requests: multiple open requests`, `webhook.ts:389`), not by an RPC. Revision 2 preserves it exactly (§12.3) |
| P-10 | C-2 server time "0.43 / 0.63 ms per call" | These D2 figures include `track_functions` overhead. The §14.4 estimate is therefore slightly conservative |
| P-11 | Twin `m7_e2e_74b` is "3700 + 3800 + 3850 + 3860" | The fixture is the Stage 7.2 file set plus 3400–3700, 3800 and 3850 (plus 3860 for O-1) |

P-12 (the "exactly nine" acceptance text) is resolved by O1-D11 (§17), and P-13 (U-1 scope) by O1-D9 (§17).

---

## 2. Proposed architecture

```
observeSubscription  (unchanged: org, C-1, observe_subscription)
        │  committed
        ▼
client: complete the invoice lines if has_more (Stripe reads only, bounded, §12.5);
        extract facts, currency normalised with toUpperCase() (no classification rule, §4.1)
        ▼
record_subscription_invoice_paid(...)                one request, one transaction
   assert READ COMMITTED
   check arguments specific to this function
   app.subscription_invoice_context(...)            ← shared with the failed path (§4.2)
      validate structure · organisation check · lock_balance(org) → subscription row
      C-2 read (period line, open request, terms of the period)   ← reused, not restated
      multiple-request check · deferral rule (database clock) · terms
   app.classify_subscription_invoice(...)           ← the only classifier (§5)
   pending 7.4a change → change_pending
   regular      → public.record_invoice_paid(...)            (existing, unchanged)
   non-standard → app.billed_product_key(...) →
                  public.record_invoice_non_standard(...)    (existing, unchanged)
        ▼
link_payment_charge, e-mail queueing, finish_stripe_event  (unchanged)
```

`invoice.payment_failed` uses `record_subscription_invoice_failed`. It asserts READ COMMITTED, checks its own arguments, calls the same helper (including the lock, O1-D4 = A), then calls `public.record_payment_failed` (existing, unchanged).

### 2.1 Design alternatives considered

| Variant | Description | Verdict |
|---|---|---|
| **O-1a (approved with conditions)** | Classification in SQL. The existing write functions are composed, not changed | Approved (O1-D0). One source of rules, applied atomically under the lock |
| O-1b | Optimistic: the client classifies against the terms from `observe_subscription` and sends the expected terms. The write call checks them and raises `TERMS_CHANGED`. The client then falls back to C-2 and writes again | Rejected. It needs a second validation path in SQL that restates the rules anyway, and a two-path client whose fallback costs one more request than today. It is harder to prove equivalent |
| O-1c | O-1a, and also fold `link_payment_charge` into the call (7 requests) | Not included (O1-D8) |

---

## 3. Affected functions and call paths

| Object | Change |
|---|---|
| `public.record_subscription_invoice_paid(...)` | **new** (§4.3) |
| `public.record_subscription_invoice_failed(...)` | **new** (§4.4) |
| `app.subscription_invoice_context(uuid, text, jsonb, jsonb)` | **new**, shared internal helper (§4.2, C-4) |
| `app.classify_subscription_invoice(...)` | **new**, pure, STABLE (§5) |
| `app.billed_product_key(jsonb)` | **new**, read-only, SECURITY INVOKER (§4.5) |
| `public.invoice_classification_context` (C-2) | unchanged; **called inside** the helper instead of over HTTP |
| `public.subscription_observation_context` (C-1) | unchanged |
| `record_invoice_paid`, `record_invoice_non_standard`, `record_payment_failed`, `subscription_terms_for_invoice`, `product_for_stripe_price`, `observe_subscription`, `app.subscription_terms_at`, `app.subscription_change_pending`, `app.subscription_terms` | unchanged (definitions checked by md5 pre- and postconditions) |
| `lib/payments/stripe.ts` | the `StripeApi` interface gains one read, `listInvoiceLines(id, startingAfter)`, over `client.invoices.listLineItems` (§12.5) |
| `lib/payments/webhook.ts` `applyInvoicePaid`, `applyInvoiceFailed` | complete the lines, extract, call the new functions. `invoiceContext`, `deferIfAwaitingAcceptance`, `billedProductKey` and `singleOpen` are no longer used on these paths |
| `lib/payments/webhook.ts` (new, pure) `extractInvoiceInput`, `completeInvoiceLines` | extraction (including the currency normalisation) and bounded line completion; no classification rule (§4.1, §12.5) |
| `lib/payments/webhook.ts` `classifyInvoice` | no longer used at run time; kept, **unchanged**, as the test oracle (O1-D2) |
| `tests/support/fake-stripe.ts` | models the embedded line page, `has_more` and line pagination (§12.5) |
| Reconciliation (`applyReconcileBatch` → `applyInvoicePaid`, line 914) | follows automatically; no separate change |
| `supabase/rollback/20261218003850_invoice_read_context.down.sql` | guard: refuse while any function named `record_subscription_invoice_paid` or `record_subscription_invoice_failed` exists (O1-D5, §11.3) |

---

## 4. Function designs

Migration number **`20261218003860`** (O1-D1). Migration 3900 stays reserved for OD-2b.

### 4.1 Common input shapes and structural validation

The client builds these inputs from the Stripe invoice it retrieved (and from completed line pages, §12.5), never from the webhook payload. The client **extracts** facts and applies **no** rule.

```
p_lines   jsonb  -- array, in invoice order; each element is an object:
                 --   {"price": string|null, "start": string, "end": string,
                 --    "proration": boolean, "amount": number}
                 -- price: idOf(l.pricing?.price_details?.price), as is ('' kept as '')
                 -- start, end: isoFromUnix(l.period.start / l.period.end)
                 -- proration: isProration(l); amount: l.amount ?? 0
p_invoice jsonb  -- {"currency": string, "total": number|null,
                 --  "period_start": string|null, "period_end": string|null,
                 --  "lines_complete": boolean}
                 -- currency: (inv.currency ?? '').toUpperCase()   (always a string)
                 -- total: inv.total ?? null; periods: isoFromUnix(inv.period_start / period_end)
                 -- lines_complete: true only if every line was obtained (§12.5)
```

**Currency normalisation (owner decision on DV-1, 2026-12-18).**
- The client sends `(inv.currency ?? '').toUpperCase()`: JavaScript's own `String.prototype.toUpperCase()`, the exact expression of the oracle's rule 7 (`webhook.ts:616`), applied to the invoice side.
- This is **input extraction, not classification**. It decides nothing: it produces the value that the oracle's rule 7 compares. The SQL classifier receives this normalised value and is the only run-time classifier (§5.2). The client makes no classification decision.
- SQL compares the received value with the stored currency **exactly** (§5.1 rule 7). It applies no `upper()`, `lower()`, regular expression, collation or locale conversion, so the result does not depend on the database locale or collation.
- The stored side needs no normalisation: `credit_products.currency` is `char(3) not null check (currency ~ '^[A-Z]{3}$')`, so the oracle's `terms.currency.toUpperCase()` is the identity on every stored value (E-6, §5.2).
- `paymentJsonFromInvoice` (unchanged) still builds the **payment row's** currency as `(inv.currency ?? 'gbp').toUpperCase()`. That is a separate field with its own default and is not an input to classification.

**Structural validation** (C-3). `INVALID_INPUT` (errcode 22023) is raised **only** for this closed list. Each item is a programming error in our own extraction code or a missing required argument, never a property of an unusual invoice:

| # | Structural error | Today's behaviour for the same input |
|---|---|---|
| S1 | `p_org` or `p_stripe_subscription_id` is null (checked by the helper); `p_stripe_invoice_id` or `p_payment` is null, and on the paid path `p_held` or `p_tax_mode` (checked by each public function, §4.3, §4.4) | client never sends them null |
| S2 | `p_tax_mode` is not `'off'` or `'stripe_tax'` (the `TaxMode` values, `lib/payments/tax.ts`) | client never sends another value |
| S3 | `p_lines` is not a JSON array, or an element is not an object | not representable today |
| S4 | A line's `start` or `end` is missing, null or does not parse as a timestamp | **Null `start`:** today C-2 raises `INVALID_INPUT` (500; `array_position(p_line_starts, null)`). **Null `end` with a valid `start`:** today C-2 checks starts only, so the invoice is classified and **recorded**; a regular write passes the null end to `record_invoice_paid`, whose `greatest(paid_through, null)` leaves `paid_through` unchanged. O-1 refuses both. **Unreachable:** Stripe's line `period.start` and `period.end` are non-nullable integers. The validation rule is not changed (R2-07) |
| S5 | A line's `proration` is not a JSON boolean, or `price` is neither a string nor null, or `amount` is not a JSON number | not representable today |
| S6 | `p_invoice` is not an object; `lines_complete` is not a boolean; `currency` is not a string; `total` is neither a number nor null; `period_start` or `period_end` is present and not null but does not parse | not representable today (extraction always sends a string currency) |
| S7 | No line and `period_start` null, so the C-2 fallback start is null | today C-2 raises the same `INVALID_INPUT` (500) |

There is **no line-count cap and no currency format check** in validation. Every rule that today reads `lines[0]` or the invoice period reads the same values from these inputs (§5.2).

#### 4.1.1 The four classes of input (R2-01)

Revision 2 said that every other property of an invoice is "never rejected". That was too broad: the existing write functions, which O-1 composes and does not change, refuse some values. Inputs fall into four classes:

| Class | What | O-1 behaviour | Compared with 3850 |
|---|---|---|---|
| **S** — structural errors | S1–S7 above. Programming errors in our extraction or missing arguments | `INVALID_INPUT` (22023), 500, nothing written | S7 and a null line start fail today too; the others are not representable today |
| **A** — recordable anomalies | A line count other than 1; an incomplete line list; prorations; null, empty or other prices; a currency mismatch (any normalised currency, including `''`), where the **payment** currency still fits `char(3)`; an amount mismatch between integers; a null or zero `total`; negative line amounts; a negative total, subtotal or tax on the **non-standard paid** path, including a negative non-integer (clamped to 0 in `numeric`, §4.3 step 7, as `Math.max` does today) | Classified and recorded (§7.4) | Identical classification (§5.2) and identical recorded amounts |
| **W** — inputs the unchanged write functions legitimately refuse | **W1** an amount (`amount_subtotal_minor`, `amount_tax_minor` or `amount_total_minor`) that is still a non-integer when it reaches `app.upsert_payment`, which casts with `::int` (22P02): any non-integer amount on the regular paid path and the failed path, and a **positive** non-integer amount on the non-standard path. A negative non-integer on the non-standard path is clamped to 0 first and is class A. **W2** an amount outside `integer` (22003). **W3** a payment currency that does not fit `char(3)` after `(inv.currency ?? 'gbp').toUpperCase()`: four or more letters, or characters whose upper case is longer (for example `'eßß'` → `'ESSSS'`) (22001). **W4** a negative subtotal, tax or total where amounts are not clamped: the regular paid path and the failed path (`payments` check `>= 0`, 23514). On the regular path a negative **total** is possible only with `stripe_tax` (with `off`, rule 8 requires the total to equal the stored amount); a negative **subtotal** or **tax** can occur with either tax mode, because rule 8 compares only the total. **W5** any other `payments` column constraint, such as `customer_country` longer than `char(2)` (22001) | The write raises, the transaction aborts, 500, **nothing written**; Stripe and reconciliation retry and fail the same way | **Identical**: these refusals belong to `upsert_payment` and the `payments` table, which O-1 does not change. The error text differs only by the `rpc` prefix (§12.3) |
| **D** — Stripe's data model | Amounts are integers in minor units; `currency` is a three-letter lower-case ISO code; line periods are non-nullable | — | Makes S4, S7 and W1–W5 unreachable with real Stripe data. Tests reach them only with synthetic inputs. Exact currency equality relies on PostgreSQL's deterministic default `text` equality and a lossless UTF-8 JSON round trip; strings that `jsonb` cannot hold (U+0000, lone surrogates) are refused at the RPC boundary, as today (N-12) |

- The classifier itself accepts W-class values (non-integer totals compare by `numeric` value, E-5). O-T5 therefore tests them at the classifier level, and O-T11 tests the write-level contract.
- O-1 does **not** modify the write functions to accept W-class values. Changing the payment contract is outside O-1.

### 4.2 `app.subscription_invoice_context` — the shared helper (C-4)

```sql
create function app.subscription_invoice_context(
  p_org uuid,
  p_stripe_subscription_id text,
  p_lines jsonb,
  p_invoice jsonb
) returns jsonb
  -- {"subscription_id": uuid, "period_start": timestamptz (the C-2 period start),
  --  "terms": jsonb (terms of the invoice's own period)}
language plpgsql volatile security invoker set search_path = ''
```

It is called only from the two public functions, which are SECURITY DEFINER, so it runs with the function owner's rights (§6.5). It has no grant to any API role.

It takes no invoice id (R2-09). Revision 2 passed `p_stripe_invoice_id` without using it. The invoice id is needed only by the write functions, so each public function checks it (S1) and passes it to its write.

**Body, in this order (normative).** Each step is written once, here, and in neither public function.

1. **Structure** (§4.1: S1 for `p_org` and `p_stripe_subscription_id`, then S3–S7). Raise `INVALID_INPUT` (22023) with the exact texts of §12.3.
2. **Organisation check before any lock:** `select organisation_id from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id`.
   - Not found: raise `NOT_FOUND: subscription % not synced for organisation` (P0002), the text of `record_invoice_paid`. Today's client reaches the write only when `observe_subscription` returned terms, so the subscription is stored.
   - Another organisation: raise `FORBIDDEN: subscription belongs to another organisation` (42501), the text of `subscription_terms_for_invoice`.
3. **Lock and locked re-read:** `perform app.lock_balance(p_org);` then `select * into s from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org for update`.
   - If no row is found, raise the same `NOT_FOUND` (P0002). This cannot happen today: subscriptions are never deleted and `organisation_id` is never updated. It is stated so that a future change fails closed instead of continuing without a lock.
   - The lock order is the one used by `record_invoice_paid` (§6.3).
4. **C-2 read:** `v_ctx := public.invoice_classification_context(p_org, p_stripe_subscription_id, <prices>, <starts>, <fallback>)`.
   - `<prices>` and `<starts>` are the `price` and `start` of every element of `p_lines`, in array order (`jsonb_array_elements … with ordinality`).
   - `<fallback>` is `coalesce(<start of element 1>, p_invoice->>'period_start')`, the expression of `webhook.ts:647`.
   - The call is a statement executed after step 3, so its snapshot is taken after the lock is held (§6.2).
5. **Multiple open requests:** if `(v_ctx->>'open_request_count')::int > 1`, raise `MULTIPLE_OPEN_REQUESTS: plan_change_requests: multiple open requests` (P0001). The client maps it back to today's exact text (§12.3).
6. **Deferral** (§5.3). If exactly one request is open and the rule holds, raise `PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted` (P0001). Nothing has been written, and the transaction aborts.
7. **Terms:** `v_terms := v_ctx->'terms'`.
   - If null, raise the same `NOT_FOUND` (P0002). This is unreachable: C-2 returns null terms only for an unstored subscription, and step 3 holds its row.
   - Revision 1's fallback through `app.subscription_terms(s, cur)` is **removed**. It was unreachable and needed an unstated `credit_products` read (F-09), so the function now fails safe instead.
8. Return `{subscription_id: s.id, period_start: v_ctx->'period_start', terms: v_terms}`.

The helper writes nothing. Steps 1–7 are the only place where the validation, the organisation check, the lock, the period selection, the open-request rule, the deferral rule and the terms selection exist.

### 4.3 `public.record_subscription_invoice_paid`

```sql
create function public.record_subscription_invoice_paid(
  p_org uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_lines jsonb,
  p_invoice jsonb,
  p_payment jsonb,
  p_held boolean,
  p_tax_mode text
) returns jsonb
language plpgsql volatile security definer set search_path = ''
```

**Body, in this order (normative):**

**Local variables** (R2-10):
- `v_ctx jsonb` — the helper's result;
- `v_terms jsonb` — declared without an initialiser; assigned `v_ctx->'terms'` in step 3, after the helper returns;
- `v_sub uuid` — declared without an initialiser; assigned `(v_ctx->>'subscription_id')::uuid` in step 3;
- `v_cls jsonb` — the classifier's result. `regular` means `(v_cls->>'regular')::boolean`; `reason` means `v_cls->>'reason'`; `period_start` and `period_end` mean `(v_cls->>'period_start')::timestamptz` and `(v_cls->>'period_end')::timestamptz` (a JSON null gives SQL null);
- `v_res jsonb` — the write function's result.

1. **Isolation (F-12):** if `current_setting('transaction_isolation') <> 'read committed'`, raise `INVALID_ISOLATION: read committed is required` (errcode 0A000). This is the first statement.
2. Paid-only arguments (S1, S2): `p_stripe_invoice_id`, `p_payment`, `p_held` and `p_tax_mode` are not null, and `p_tax_mode` is `'off'` or `'stripe_tax'`. Raise `INVALID_INPUT` (22023) with the texts of §12.3.
3. `v_ctx := app.subscription_invoice_context(p_org, p_stripe_subscription_id, p_lines, p_invoice)`; then set `v_terms` and `v_sub`. Errors propagate unchanged.
4. `v_cls := app.classify_subscription_invoice(p_lines, p_invoice, v_terms, p_held, p_tax_mode)` (§5).
5. **Pending 7.4a change:** if `v_cls` is regular and `app.subscription_change_pending(v_sub)`, then `v_cls := jsonb_build_object('regular', false, 'reason', 'change_pending', 'period_start', v_cls->'period_start', 'period_end', v_cls->'period_end')`.
   - This is the current `CHANGE_PENDING` catch (`webhook.ts:730–734`), now atomic. It applies only to a regular class.
   - Other non-standard reasons are kept, and `held` still precedes it inside the classifier.
   - The check runs under the lock taken in the helper, the same lock under which `observe_subscription` records 7.4a changes.
6. **Regular:** `v_res := public.record_invoice_paid(p_org, p_stripe_subscription_id, p_stripe_invoice_id, (v_cls->>'period_start')::timestamptz, (v_cls->>'period_end')::timestamptz, p_payment, v_terms->>'product_key')`. Return:
   ```
   {class: 'regular', payment_id: v_res->>'payment_id', product_key: v_terms->>'product_key',
    period_start: v_cls->'period_start', period_end: v_cls->'period_end'}
   ```
   `record_invoice_paid` keeps its own `CHANGE_PENDING` check. Under the held lock it cannot fire, because step 5 already ran.
7. **Non-standard:** call `public.record_invoice_non_standard` with:
   - the period from `v_cls`;
   - `p_payment` with `amount_subtotal_minor`, `amount_tax_minor` and `amount_total_minor` each replaced by `to_jsonb(greatest((p_payment->>key)::numeric, 0))` (N-07). The clamp is in **`numeric`**, exactly as `Math.max(x, 0)` on a JavaScript number today (`webhook.ts:750–752`): it does not round or cast. A negative value, integer or not, becomes 0. A non-negative value is kept as is, so a positive non-integer still reaches the `::int` cast in `app.upsert_payment` and fails there (W1), as today. The amounts are always JSON numbers (`paymentJsonFromInvoice` applies `?? 0`); integer conversion happens only in `app.upsert_payment`, unchanged;
   - `p_billed_product_key = app.billed_product_key(p_lines)` (§4.5);
   - `p_reason = v_cls.reason`;
   - `p_product_key = v_terms->>'product_key'`.

   Return `{class: 'non_standard', reason, status: v_res->>'status', payment_id, product_key, period_start, period_end}`.

Any exception aborts the whole transaction. Nothing is recorded, and the client answers 500 (§7.2).

**What the two public functions have in common.** Only guards: the isolation check (step 1) and null checks on their own arguments. These are not business logic. Every rule step (validation of the shared inputs, organisation check, lock, period, open requests, deferral, terms) is in the helper alone. Revision 2's phrase "the only statement the two public functions share textually" is withdrawn (R2-10).

### 4.4 `public.record_subscription_invoice_failed`

```sql
create function public.record_subscription_invoice_failed(
  p_org uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_lines jsonb,
  p_invoice jsonb,
  p_payment jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = ''
```

1. Isolation guard, as §4.3 step 1.
2. `p_stripe_invoice_id` and `p_payment` are not null (S1). Raise `INVALID_INPUT` (22023) with the text of §12.3.
3. `v_ctx := app.subscription_invoice_context(p_org, p_stripe_subscription_id, p_lines, p_invoice)`. This includes the balance lock and the locked subscription row (**O1-D4 = A**), the C-2 read and the deferral rule (U-1).
4. `v_id := public.record_payment_failed(p_org, p_stripe_subscription_id, p_stripe_invoice_id, p_payment, v_ctx->'terms'->>'product_key')`.
5. Return `{payment_id: v_id, product_key: v_ctx->'terms'->>'product_key'}`.

There is no classification and no grant, and `paid_through` is not moved. `record_payment_failed` and the `renewal_failed` notice are unchanged. The only change to this workflow is the shared helper, and with it the lock. That change is expressly approved (O1-D9, which includes O1-D4 = A).

### 4.5 `app.billed_product_key(p_lines jsonb) returns text`

STABLE, **SECURITY INVOKER** (F-08), `search_path = ''`, no grant to any API role. It is called only from the paid public function, so it runs with the owner's rights there.

It is a port of `billedProductKey` (`webhook.ts:622–630`):
- skip every element whose `price` is null or `''`, and every element whose `amount < 0`;
- for each remaining element in array order, `public.product_for_stripe_price(price)`;
- return the first key for which `starts_with(key, 'plan_')`, else null.

This deliberately differs from the C-2 period-line rule, exactly as today: the period line does not skip negative amounts, and the billed product does.

### 4.6 Return value contract and timestamp formatting (F-10)

The output of each public function is a JSON object with exactly the keys listed in §4.3 and §4.4. The client reads nothing else.

`period_start` and `period_end` are JSON-serialised `timestamptz` (for example `2030-03-03T09:00:00+00:00`). **Normative:** the client converts each with `new Date(x).toISOString()` before any use, giving for example `2030-03-03T09:00:00.000Z`.
- This is byte-for-byte the string today's code produces with `isoFromUnix(cls.period.start)`. The inputs are whole Unix seconds, and `timestamptz` keeps them exactly.
- The string goes into the e-mail job payload (`period_start`, `period_end`).
- O-T6 compares the payloads byte for byte.

A null period stays null, as `isoFromUnix(null)` does today.

---

## 5. Classification inside the database

### 5.1 `app.classify_subscription_invoice` (normative, null-safe; C-1)

```sql
create function app.classify_subscription_invoice(
  p_lines jsonb, p_invoice jsonb, p_terms jsonb, p_held boolean, p_tax_mode text
) returns jsonb   -- {"regular": bool, "reason": text|null,
                  --  "period_start": timestamptz|null, "period_end": timestamptz|null}
language plpgsql stable security invoker set search_path = ''
```

It is **STABLE**, not IMMUTABLE (F-08), because it casts text to `timestamptz`, which depends on session settings. It reads no table. No grant to any API role.

**Notation:**
- `L` = `p_lines` in array order; `n` = `jsonb_array_length(L)`;
- `price(e)` = `e->>'price'` (SQL null for a JSON null; `''` for an empty string);
- `proration(e)` = `(e->>'proration')::boolean`;
- `tp` = `p_terms->>'stripe_price_id'`;
- `complete` = `(p_invoice->>'lines_complete')::boolean`;
- `ic` = `p_invoice->>'currency'`: the invoice currency **already normalised** by extraction with JavaScript `toUpperCase()` (§4.1);
- `sc` = `p_terms->>'currency'`: the stored currency.

**The rules.** Every comparison is null-safe. "Falsy" means SQL null or `''`, which is exactly JavaScript's falsiness for a value of type `string | null`.

| # | TypeScript (today, `webhook.ts:599–619`) | SQL (O-1, normative) |
|---|---|---|
| 1 | `ownLine` = first line with `!isProration(l) && linePrice(l) === terms.stripe_price_id` | first `e` in `L` with `not proration(e) and price(e) is not distinct from tp`. **Includes** null = null (F-07) and `'' = ''`, as JavaScript `===` does |
| 2 | `ref = ownLine ?? lines[0]`; period = `ref.period`, else the invoice period | `ref` = the rule-1 element, else element 1 if `n >= 1`. The period is `(ref->>'start')::timestamptz`, `(ref->>'end')::timestamptz`, else `(p_invoice->>'period_start')::timestamptz`, `(p_invoice->>'period_end')::timestamptz` (null stays null) |
| 3 | `lines.some(isProration)` → `proration` | `exists (e in L where proration(e))` → `proration`. Checked first |
| 4 | `held` → `change_pending` | `p_held` → `change_pending`. §4.3 step 5 adds the database check after classification |
| 5 | `lines.length !== 1` → `multiple_or_missing_lines` | `n <> 1 or not complete` → `multiple_or_missing_lines` (C-2, §5.4) |
| 6 | `!terms.stripe_price_id \|\| linePrice(lines[0]) !== terms.stripe_price_id` → `price_not_stored_product` | `coalesce(tp, '') = '' or price(first element of L) is distinct from tp` → `price_not_stored_product`. A null or `''` line price against a non-empty stored price is distinct, so it **fails** (F-01) |
| 7 | `(inv.currency ?? '').toUpperCase() !== terms.currency.toUpperCase()` → `currency_mismatch` | `ic is distinct from sc` → `currency_mismatch`. An exact comparison: no `upper()`, regular expression, collation or locale conversion. The left side of the TypeScript rule is computed by extraction (§4.1); the right side is the identity on stored values (E-6). A missing stored currency (outside the oracle's domain) gives `currency_mismatch`, so it fails closed |
| 8 | `taxMode === 'off' && (inv.total ?? 0) !== terms.amount_minor` → `amount_mismatch` | `p_tax_mode = 'off' and coalesce((p_invoice->>'total')::numeric, 0) is distinct from (p_terms->>'amount_minor')::numeric` → `amount_mismatch` |
| 9 | otherwise regular | otherwise regular, with the rule-2 period |

**Precedence** is exactly 3 → 4 → 5 → 6 → 7 → 8 → 9, as today. The period of rule 2 is attached to every outcome.

**Why a missing price can never be regular:**
- Rule 6 fails whenever `tp` is falsy.
- When `tp` is non-empty, rule 6 also fails for every line price that is not exactly `tp`, including null and `''`.

The revision-1 text (`<>`, where `NULL <> x` is null and an `IF` treats it as false) is withdrawn.

### 5.2 Single source of rules and the oracle (O1-D2)

After O-1 the SQL function is the only run-time classifier. The client extracts inputs (§4.1), including the currency normalisation, and makes no classification decision.

`classifyInvoice` stays in `lib/payments/webhook.ts`, **unchanged**, exported and unused at run time, as the independent **test oracle**. Its existing unit tests (`tests/unit/classify-invoice.test.ts`) keep testing it.

**Equivalence definition.** For every invoice `inv`, terms, `held` and `taxMode`:

> `SQL(extract(complete(inv)), terms, held, taxMode)` must equal `classifyInvoice(complete(inv), terms, held, taxMode)` in `regular`, `reason`, `period_start` and `period_end`. Periods are compared as Unix seconds.

Here `complete(inv)` is the invoice with the lines the client obtained (§12.5), and `extract` is the client extraction of §4.1.

**Input domain** (R2-04):
- **Complete line lists** (`lines_complete = true`): exact equivalence, as above. This is every invoice without `has_more` and every paginated invoice obtained in full.
- **Incomplete line lists** (`lines_complete = false`, §12.5): the oracle has no notion of completeness, so it is not the reference. The expected SQL result is fixed instead: `proration` if a visible line is a proration; else `change_pending` if `held`; else `multiple_or_missing_lines`. Never regular. The visible lines are those §12.5 step 3 selects (the embedded lines unless more consistent lines were obtained). The period is the rule-2 period of the visible lines. Where the visible lines number two or more, the oracle gives the same result, and O-T5 asserts that too.
- **Missing stored currency:** outside the domain. The oracle throws a TypeError (`terms.currency.toUpperCase()` on null), and the stored value is `not null`. SQL gives `currency_mismatch` (O-T4 case 11, an SQL-only defence case).

**JavaScript semantics replicated deliberately** (each is a named O-T4 case):
- **E-1** (F-07): `null === null`. A null-priced non-proration line is `ownLine` when the stored price is null. Only the recorded period is affected: rule 6 still gives `price_not_stored_product`.
- **E-2:** `!''` is true. An empty stored price fails rule 6, and an empty line price matches an empty stored price in rule 1.
- **E-3:** `undefined` never arises: the extraction emits `null`, never omits a key, and `idOf` returns `null` for a missing price.
- **E-4:** `(inv.total ?? 0)` and `l.amount ?? 0`: null becomes 0, and no other value is coerced.
- **E-5:** numbers compare by value (`500 === 500.0`). SQL `numeric` equality gives the same result.
- **E-6:** currency. The oracle's `(inv.currency ?? '').toUpperCase()` is computed by extraction with the same JavaScript expression, so SQL receives exactly the oracle's left-hand value, including every non-ASCII mapping (`'ſek'` → `'SEK'`, `'ß'` → `'SS'`). The oracle's `terms.currency.toUpperCase()` equals `terms.currency` for every stored value (`^[A-Z]{3}$`). SQL's exact `is distinct from` is then JavaScript's `!==` on two strings.

**No deviation.** Revision 2's DV-1 (an SQL currency check stricter than the oracle for non-ASCII strings) is **removed** by owner decision (2026-12-18, register): exact equivalence is required. The ten currency cases of O-T4 case 6 must prove it.

### 5.3 Deferral rule (O1-D3)

| | Today (TypeScript, `webhook.ts:666–674`) | O-1 (SQL, in the helper) |
|---|---|---|
| Rule | `boundary <= periodStart*1000 && now < boundary + 24 h` | `date_trunc('milliseconds', effective_at) <= v_period_start and app.now() < date_trunc('milliseconds', effective_at) + interval '24 hours'` |
| Boundary | `new Date(effective_at).getTime()`, which drops digits beyond milliseconds | `date_trunc('milliseconds', effective_at)`, the same truncation for every time after 1970 |
| Period start | C-2 `period_start` (whole Unix seconds) | the same value, `v_ctx->>'period_start'` |
| Clock | `deps.now?.() ?? new Date()` (application clock) | `app.now()`: the transaction start time, overridable in tests by `setClock` |

**Consequences of the clock change:**
- In production the two clocks differ by the host clock skew. The 24-hour window shifts by that skew, which is irrelevant at this scale.
- `app.now()` is fixed at the start of the transaction, before the lock wait. A lock wait therefore cannot push an invoice across the boundary.
- In tests both clocks are already set together (`at()` in `plan-changes.test.ts:58–61`, `invoice-read-context-webhook.test.ts:61–64` and `perf-invoice-e2e.test.ts:206–209`).
- The OD-5 window (24 h) is unchanged.
- Other 7.4b rules (sweep, stalled detection) already use `app.now()`, so the time source becomes consistent with them.

### 5.4 Incomplete line lists (C-2)

- `lines_complete = false` means the client could not obtain every line, or could not trust the lines it obtained: the bound was reached, or a pagination guard fired (empty page with `has_more`, repeated cursor, repeated line id, or a listing inconsistent with the embedded lines; §12.5).
- Rule 5 then gives `multiple_or_missing_lines`, unless rule 3 (a visible proration) or rule 4 (held) applies first. The precedence is unchanged.
- An incomplete list cannot be regular, so no allowance can result from it.
- Today a list with `has_more` already has at least two lines in total, so it is never regular today either. Only its reason, period and billed product could be wrong. With pagination they are computed from all lines obtained.
- The period and billed product of an incomplete list come from the visible lines, chosen by §12.5 step 3. They are recorded on a **non-standard** payment, which grants nothing and does not move `paid_through`, and staff review it.

---

## 6. Transactions, snapshots, locking and security

### 6.1 Atomicity

Today the read (C-2), the classification (client) and the write (`record_*`) are three steps in two transactions.

O-1 makes them **one transaction**. Either the payment is recorded with the classification of the state read under the lock, or nothing is written.

### 6.2 Isolation and snapshots (F-12)

- Each public function asserts READ COMMITTED as its first statement (§4.3, §4.4). PostgREST runs each RPC in its own transaction at the database default, READ COMMITTED.
- Under REPEATABLE READ or SERIALIZABLE, the transaction snapshot would predate the lock wait, and `FOR UPDATE` could raise serialisation errors. The functions therefore refuse those levels (`INVALID_ISOLATION`, 0A000) and write nothing. O-T3 tests both levels.
- The public functions and the helper are **VOLATILE** PL/pgSQL. In READ COMMITTED every statement takes a fresh snapshot, including an assignment that evaluates a function call.
- The C-2 call (helper step 4) is a STABLE function. It uses the snapshot of its calling statement, which is taken **after** `lock_balance` returned. It therefore sees every acceptance committed by `observe_subscription` (by this event or by a concurrent event of the same organisation), because those take the same lock.
- This is **stronger** than today's guarantee. Today C-2 runs without the lock, so an acceptance committed between C-2 and the write is not seen by the classification.
- `app.subscription_change_pending` (§4.3 step 5) is likewise evaluated under the lock under which `observe_subscription` records changes.
- The 7.4b specification §D requirement (the C-2 read happens after `observe_subscription` has committed and is not reused from C-1) is kept: the call is issued after `observeSubscription` returns.

### 6.3 Lock order

**Paid:**
1. `app.lock_balance(org)` (the `credit_balances` row);
2. the `subscriptions` row `for update`;
3. reads of requests and terms (no locks);
4. inside the existing write functions, the same two locks again (re-entrant in the same transaction);
5. the `payments` row.

This is the documented 3800 order: "`lock_balance(org)` → subscription row → request rows → terms". The review verified that every inspected function takes `lock_balance` before any `subscriptions`, request or payment row lock (review §3 item 4). No new lock type is introduced and no lock is taken in a new order, so there is no new deadlock cycle.

**Failed (O1-D4 = A):** the same order. This is new for this path, since today `record_payment_failed` takes no lock. It introduces no new failure mode: `observe_subscription` already took `lock_balance(p_org)` earlier in the same webhook.

### 6.4 Lock hold time

The balance and subscription locks are now held during the C-2 read, the validation and the classification as well. Measured server time is about 0.43 ms per C-2 call with one session and 0.63 ms with eight (investigation D2, including `track_functions` overhead).

**Effect:**
- Only operations of the **same organisation** wait longer; different organisations are unaffected. The Option B workload uses a distinct organisation per cycle, so it does not measure this.
- Deferred invoices now take the lock on each Stripe retry before aborting (review F-16).

**Long invoices (R2-08).** The work under the lock grows with the line count:
- the C-2 loop calls `product_for_stripe_price` for each priced line until the first `plan_` match;
- on the non-standard path, `app.billed_product_key` does the same for each priced line with `amount >= 0`;
- the classifier scans the lines (rules 1, 3 and 6) in memory.

For a 1,000-line invoice whose lines all carry distinct, non-empty, non-plan prices and amounts ≥ 0, that is up to about 2,000 indexed single-row lookups under the balance and subscription locks of one organisation.

**This workload is new under O-1** (N-08). Today the client sees only the embedded page (10 lines by default, P-7), so today's worst case is about 20 lookups: up to 10 in C-2, without the lock, and up to 10 `billedProductKey` requests. The larger case exists because O-1 adds pagination (§12.5) and runs both loops inside the locked transaction.

It is bounded by the limit of 10 pages of 100 lines, occurs only for unusual invoices, and delays only operations of the same organisation. No limit on its duration is approved: O-T9(d) measures it, the result is **informational**, and it goes to the owner if it shows unacceptable behaviour. It does not change D-R3-4, and no security, isolation or locking guarantee is relaxed for it.

Test O-T9(d) measures the effect directly.

### 6.5 Security

- **SECURITY DEFINER:** only the two public functions. They write through the existing definer functions, as `record_invoice_paid` does today. `search_path = ''`, and every reference is schema-qualified.
- **SECURITY INVOKER:** the helper, the classifier, `app.billed_product_key` and C-2.
  - Called from a definer function, each runs with the definer's rights, which is equivalent to `service_role` for these tables.
  - The performance-correction rationale for C-2 being invoker ("cannot do anything its caller could not") still holds for direct `service_role` calls. Inside O-1 the caller is a `service_role`-only definer function (review §3 item 8).
- **Execution grants:**
  - public functions: `revoke all … from public, anon, authenticated`, then `grant execute … to service_role`;
  - `app.` helpers: `revoke all … from public, anon, authenticated, service_role`. `app` is not exposed by PostgREST.
- **Organisation isolation:**
  - Helper step 2 (`FORBIDDEN` for another organisation's subscription) runs before any lock or write. This is stricter than `observe_subscription`, which locks before raising.
  - Every later statement is keyed by `p_org` or by the subscription row locked for `p_org`.
  - The open-request read stays keyed by Stripe subscription id, exactly as in C-1, C-2 and the pre-3850 code, and runs only after the subscription is proven to belong to `p_org`. **U-6 stays open and unchanged**; O-1 does not widen it (review §3 item 7).
- **RLS:** unchanged. Definer functions bypass RLS as the existing `record_*` functions do. No policy is added or changed.
- **Input trust:** the inputs come from the Stripe API objects the server retrieved: the signature-verified event, then `retrieveInvoice` and, if needed, `listInvoiceLines`. They are validated structurally (§4.1) and never interpolated into dynamic SQL.

---

## 7. Idempotency, retries, anomalies and billing state

### 7.1 Duplicates

| Case | Handling |
|---|---|
| The same event delivered twice | `begin_stripe_event` returns `duplicate` before any of this; unchanged |
| The same invoice seen twice (`invoice.paid` and `invoice.payment_succeeded`, or reconciliation) | The existing functions decide, unchanged. `record_invoice_paid` uses `app.upsert_payment`: one payment per `stripe_invoice_id`, `paid_through` with `greatest`, idempotent allowance granting. `record_invoice_non_standard` returns `duplicate` without a second review and never reclassifies a regular payment |
| Concurrent deliveries of the same invoice | Serialised by `lock_balance(org)`; the second sees the first's payment |
| Paid and failed for the same invoice, in either order | Already safe through the unique `payments.stripe_invoice_id` (review §3 item 5). Under O1-D4 = A, also serialised by the lock |

### 7.2 Retries

| Situation | Behaviour |
|---|---|
| `PLAN_CHANGE_IN_TRANSITION`, `MULTIPLE_OPEN_REQUESTS`, `INVALID_INPUT`, `INVALID_ISOLATION`, `FORBIDDEN`, `NOT_FOUND`, `UNKNOWN_PRODUCT`, a W-class write refusal (§4.1.1) or any other database error | The transaction aborts, nothing is written, and the webhook answers 500, so Stripe retries. Same outcome as today |
| A Stripe error while completing the lines (§12.5): the line list is unavailable | The error propagates: 500, Stripe retries, and reconciliation applies the invoice later. Line completion runs **after** `observeSubscription` (§12.1 step 2), so the observation's writes may already be committed: for example the `subscriptions` update, the `initial` `subscription_terms` row on first sight, a `subscription_changes` record, a plan-change withdrawal and its release job, audit rows, queued e-mails or alerts, and the allowance and ledger effects of `app.ensure_allowance_locked` (below the table). These are **not** rolled back; they are the observation's own idempotent writes, exactly as after a deferral today. What is guaranteed: no invoice classification is completed, and no invoice-derived write is committed (for the failed invoice: no payment row, no charge link, no allowance allocation, no credit-ledger row and no `paid_through` change). This differs from a `retrieveInvoice` error, which happens **before** the observation (`webhook.ts:677` and `770` at `39e04be`, against `683` and `774`): there the invoice handler has written nothing apart from the event's own processing record (`begin_stripe_event`, `finish_stripe_event`), which every 500 writes |
| `link_payment_charge` fails after the write committed | Same as today: 500, then on retry the write takes the duplicate path and the link is retried |

**Observation-owned allowance and ledger effects (revision 6).** At `39e04be`, `observe_subscription` (`20261218003800`) calls `app.ensure_allowance_locked(p_org)` on every observation of a stored subscription, and on first sight `public.sync_subscription` (`20261215000600`) calls it. `app.ensure_allowance_locked` (`20261216003300`) runs, under the balance lock:
- `app.expire_allowances`: every allowance of the organisation past its `expires_at` is marked expired, with a `subscription_expiry` ledger row for its unused credits;
- `app.allocate_current_allowance`: if `app.entitled_subscription` finds a subscription with status `active` or `trialing` and `paid_through > now`, and the current period `k` starts on or after `entitlement_start` and before `paid_through`, and no allowance exists for `(subscription, k)`, it inserts that allowance with a `subscription_allocation` ledger row (idempotency key `alloc:<subscription>:<k>`). Such an allocation can only cover a period that an **earlier** regular invoice has already paid: the failed invoice has not moved `paid_through`;
- the signup steps, only when an active signup grant exists or the `signup_credits` switch is on (the switch stays off, so in practice only the expiry of an existing grant, with its ledger row);
- `app.refresh_allowance_cache`, which updates `credit_balances`.

These are observation-owned effects. They stay committed after a line-pagination error. They are not effects of the failed invoice, which must produce none of its own: no payment, no charge link, no allowance allocation for the period it pays, no credit-ledger row and no `paid_through` change.

### 7.3 Billing state transitions

All of these are made by the existing functions, unchanged:
- payment status `pending`/`failed` → `paid`;
- `paid_through`;
- allowance creation (`ensure_allowance_locked`, `ensure_current_allowance`);
- non-standard marking (`billing_class`, `non_standard_reason`);
- the audit event `billing.non_standard_invoice`.

O-1 adds no state, table, column, trigger, credit source or e-mail.

### 7.4 Unusual invoices are recorded, never lost (C-2, C-3)

For every class-A invoice (§4.1.1) that is not deferred, O-1 writes a `payments` row in the same transaction:
- regular, or non-standard with its reason;
- or `failed` on the failed path.

The client then links the charge with `link_payment_charge`. Therefore:
- **Refunds and disputes** of that charge find the payment (`record_charge_refund` and the dispute functions attribute through the payment and its charge link). `PAYMENT_NOT_YET_RECORDED` cannot persist for such an invoice.
- **Non-standard invoices** are reviewed through the existing paths (`needs_review` outcome; `record_billing_review` in reconciliation). They never grant an allowance and never move `paid_through` (7.4a §E).
- **Incomplete line lists** (bound reached or a pagination guard fired, §12.5) are recorded `multiple_or_missing_lines` (unless a visible proration or `held` comes first), with the period, terms and billed product computed from the visible lines, and reviewed by staff.
- **Transient failures** (Stripe errors, deferral, database errors) commit no invoice-derived write (no payment, charge link, allowance allocation, credit-ledger row or `paid_through` change for the invoice) and are retried by Stripe and by reconciliation, as today. Writes of the subscription observation that ran before the failure stay committed, including its own allowance and ledger effects (§7.2; R4-02, revision 6).

**Permanent 500s** are of two kinds only:
- the structural errors S1–S7 (§4.1): programming errors, or input that also fails today (a null line start, S7). A null line end, recorded today, is refused by O-1 (S4), and is unreachable with Stripe data;
- the W-class write refusals W1–W5 (§4.1.1), which fail identically today because the write functions are unchanged.

None of them is reachable with Stripe's data model (class D).

---

## 8. `invoice.paid` and `invoice.payment_failed`

| Aspect | `invoice.paid` | `invoice.payment_failed` |
|---|---|---|
| New function | `record_subscription_invoice_paid` | `record_subscription_invoice_failed` |
| Validation, organisation check, lock, period, open request, deferral, terms | the shared helper `app.subscription_invoice_context` | the **same** helper (U-1, C-4) |
| Balance lock | yes | yes (O1-D4 = A) |
| Classification | yes (§5, the only classifier) | none (as today) |
| Write | `record_invoice_paid` or `record_invoice_non_standard` (existing) | `record_payment_failed` (existing) |
| After the call (client, unchanged) | `link_payment_charge`; e-mail by `billing_reason`; outcome; review for non-standard | `renewal_failed` e-mail; outcome `payment failed` |
| Requests (O1-D11) | 9 → **8** | 8 → **7** |

**U-1 compatibility (O1-D9).** U-1 approved the failed path using the same C-2 helper, so that the period selection and historical terms logic cannot diverge. O-1 satisfies it:
- C-2 is called from one place, the shared helper, by both paths.
- The deferral rule, the open-request rule and the terms selection likewise exist once.
- There is therefore no second implementation that could drift.
- O1-D9 expressly includes the lock that the helper adds to the failed path (O1-D4 = A).
- O-T14 checks statically that neither public function restates any of these steps.

---

## 9. First sight, initial terms and historical classification

- **First sight.** `observe_subscription` creates the subscription and its initial `subscription_terms` row (`source = 'initial'`, `effective_from = entitlement_start`) and **commits** before the new call. The new call then finds the subscription in helper step 2 and the initial terms through C-2. This is unchanged and ordered as today.
- **Invoice period before `effective_from`.** `app.subscription_terms_at` (3800) returns the first row, as today and as covered by the 3850 tests.
- **Historical classification.** Every invoice is classified against the terms of its **own** period (`subscription_terms_for_invoice`), as today. O-1 reads the terms history and never writes it. A late or reconciled invoice for an old period still gets the old period's terms.
- **Plan change acceptance.** Acceptance still happens only inside `observe_subscription` (3800). O-1 reads its result under the lock (§6.2). It never accepts, withdraws or changes a request.

---

## 10. Concurrency risks and failure modes

| # | Scenario | Today | O-1 | Risk |
|---|---|---|---|---|
| C1 | An acceptance commits between the C-2 read and the write | The classification uses the pre-acceptance state (narrow window) | Impossible: the read happens under the same lock as the acceptance | Reduced |
| C2 | Two deliveries of the same invoice at once | Serialised by the lock inside `record_*`; the second is a duplicate | Same; the lock is taken earlier | None |
| C3 | Two different invoices of the same organisation at once | Serialised in the write | Serialised for slightly longer (§6.4) | Low |
| C4 | A 7.4a change becomes pending between observation and write | `CHANGE_PENDING` raised; the client records non-standard in a second request | Detected in the same transaction and recorded non-standard | Reduced |
| C5 | Deadlock | Existing order | Same order (§6.3); no new lock order | None new |
| C6 | `lock_timeout` or `statement_timeout` | Applies to `record_*` | Applies to a slightly longer transaction | Low; measured in O-T9 |
| C7 | Failed path concurrent with the paid path for the same invoice or organisation | No lock on the failed path; the order is decided by commit order and `upsert_payment` | Serialised by the lock (O1-D4 = A) | Stricter |
| C8 | More than one open request (data error) | Client throws, 500 | Database raises, 500, with the same `stripe_events.error` text (§12.3) | None |
| C9 | Database error inside the new function | — | Partial state impossible (one transaction) | None |
| C10 | Divergence between the SQL classifier and the TypeScript oracle | — | A wrong class would grant or withhold an allowance | **Main implementation risk**; mitigated by C-1 null-safe rules and O-T4 to O-T6 |
| C11 | Non-READ COMMITTED session | — | Refused, nothing written | None |
| C12 | Invoice with more lines than the embedded page | Classified on a truncated list (reason, period, billed product may be wrong; never regular) | Lines completed up to 10 pages of 100; beyond that, or when a pagination guard fires, recorded non-standard with `lines_complete = false` (§12.5) | Reduced |

---

## 11. Migration, rollback and permissions

### 11.1 Migration `supabase/migrations/20261218003860_invoice_write_classification.sql`

**Preconditions** (raise `M7_4B_O1_PRECONDITION`):
- the 3800 objects and both 3850 functions exist;
- no function named in the table below exists, under any signature (checked by `pg_proc.proname` and namespace);
- `plan_changes`, `credit_rollover` and `signup_credits` are off;
- the md5 of `pg_get_functiondef` is recorded for all of these:
  - `public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)`
  - `public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)`
  - `public.record_payment_failed(uuid, text, text, jsonb, text)`
  - `public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)`
  - `public.subscription_observation_context(uuid, text, text)`
  - `public.subscription_terms_for_invoice(uuid, text, timestamptz)`
  - `public.product_for_stripe_price(text)`
  - `app.subscription_terms(public.subscriptions, public.credit_products)`
  - `app.subscription_change_pending(uuid)`
  - `app.subscription_terms_at(uuid, timestamptz)`
  - `app.lock_balance(uuid)`
  - `public.observe_subscription` (13 arguments, as in the 3850 lists)

**Creates exactly five functions:**

| Function | Attributes | Grants |
|---|---|---|
| `public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)` | VOLATILE, SECURITY DEFINER, `search_path=''` | execute: `service_role` only |
| `public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)` | VOLATILE, SECURITY DEFINER, `search_path=''` | execute: `service_role` only |
| `app.subscription_invoice_context(uuid, text, jsonb, jsonb)` | VOLATILE, SECURITY INVOKER, `search_path=''` | none to API roles |
| `app.classify_subscription_invoice(jsonb, jsonb, jsonb, boolean, text)` | **STABLE**, SECURITY INVOKER, `search_path=''` | none to API roles |
| `app.billed_product_key(jsonb)` | STABLE, **SECURITY INVOKER**, `search_path=''` | none to API roles |

The migration creates no table, column, index, trigger, policy, type or switch, and changes no existing function.

**Postconditions** (raise `M7_4B_O1_POSTCONDITION`):
- exactly one signature per new name, with the exact argument lists;
- no PUBLIC entry (`aclexplode`);
- anon and authenticated cannot execute the two public functions; `service_role` can;
- the three `app.` functions are not executable by anon, authenticated or `service_role` directly;
- `prosecdef`, `provolatile` and `proconfig` are as listed;
- every recorded md5 is unchanged;
- the switches are still off.

### 11.2 Rollback `supabase/rollback/20261218003860_invoice_write_classification.down.sql`

- **Order:** the application first, then the database. The O-1 application needs 3860. The 3850 application (`f9af4cf`) needs only 3850.
- **Refuses** (`M7_4B_O1_ROLLBACK_CHECK_FAILED`) unless all five functions exist and the 3800 and 3850 objects exist. The check is in the first `do` block, before any `set_config` or drop.
- **Drops** the five exact signatures: no `if exists`, no `cascade`. The two public functions are dropped first, then the helper, then the classifier and `app.billed_product_key`.
- **Postconditions:** no function of the five names remains, every recorded md5 is unchanged, and the switches are off.
- **One transaction:** the CLI's implicit transaction. When run with psql it must be wrapped in `BEGIN`/`COMMIT`, as stated in the file header, like the 3850 rollback.

### 11.3 Guard on the 3850 rollback (O1-D5, F-11)

The 3860 functions call C-2, and SQL function bodies are not dependency-tracked. Without a guard, rolling back 3850 would leave 3860 functions that fail at run time.

**Normative change to `supabase/rollback/20261218003850_invoice_read_context.down.sql`:**
- In its **first** `do` block, as the **first** check, **before** `perform set_config('pif.m3850_rb_defs', …)`, add:
  ```sql
  if exists (select 1 from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('record_subscription_invoice_paid', 'record_subscription_invoice_failed')) then
    raise exception 'M7_4B_PERF_ROLLBACK_CHECK_FAILED: roll back 20261218003860 first (O-1 invoice write functions exist)';
  end if;
  ```
- This tests by **function name in `public`, under any signature**, as the 3850 migration's own precondition does.
- The refusal is raised before any statement that changes the database, so a refusal leaves the database unchanged. O-T2 must prove it with a schema and row snapshot taken before and after.
- Nothing else in the file changes. The existing assertions in `tests/migration/stage74b-read-context.test.ts`, which reads this file (line 26), must still hold. The test is extended, not weakened.
- **Rollback chain:** the 3800 rollback already refuses while 3850 exists (U-2, `3800.down.sql:24–28`). The order 3860 → 3850 → 3800 is therefore enforced transitively, and the 3800 rollback needs no change. 3860 can never survive a 3800 rollback, which would re-create `record_invoice_paid`, `record_invoice_non_standard` and `record_payment_failed` with their pre-3800 signatures.

### 11.4 C-1 and C-2 after O-1 (O1-D6)

C-2 is still used, now inside the database. C-1 is unchanged. Nothing from 3850 becomes unused, so no clean-up migration is needed.

---

## 12. Application integration

### 12.1 `applyInvoicePaid`

1. Unchanged up to and including `observeSubscription`, the `inTransition` check and `alertReview`.
2. **Complete the lines** (§12.5). This uses Stripe reads only, and only when `inv.lines.has_more` is true.
3. **Extract** `p_lines` and `p_invoice` (§4.1) with a new pure function, `extractInvoiceInput(inv, lines, linesComplete)`. It uses only the existing extraction helpers (`linePrice`, `isProration`, `isoFromUnix`), `?? null` / `?? 0`, and the currency normalisation `(inv.currency ?? '').toUpperCase()`, as listed in §4.1. That normalisation is extraction: it computes the value the oracle's rule 7 compares and decides nothing. No classification rule is applied in the client.
4. One call: `record_subscription_invoice_paid(org, subId, inv.id, p_lines, p_invoice, paymentJsonFromInvoice(inv, taxMode), o.held, taxMode)`.
5. **Regular result:**
   - `link_payment_charge`;
   - e-mail by `billing_reason`, with `plan = result.product_key` and the period from the result formatted per §4.6;
   - `processed(org)`, as today.
6. **Non-standard result:**
   - `link_payment_charge`;
   - if `status = 'duplicate'`, `processed(org, 'invoice already recorded')`;
   - else `review('non-standard subscription invoice: ' + reason, org)`, as today.
7. Removed from this path: the `CHANGE_PENDING` catch, `invoiceContext`, `singleOpen`, `deferIfAwaitingAcceptance` and `billedProductKey`.

### 12.2 `applyInvoiceFailed`

1. The same observation steps, line completion and extraction.
2. One call: `record_subscription_invoice_failed(org, subId, inv.id, p_lines, p_invoice, paymentJsonFromInvoice(inv, taxMode))`.
3. Then the `renewal_failed` e-mail with `plan = result.product_key` and `amount_minor = inv.amount_due ?? inv.total ?? 0`, and `processed(org, 'payment failed')`, as today.

### 12.3 Errors and operator-visible text (F-09, P-9, R2-06)

**How errors become text today.** The `rpc` helper (`webhook.ts:60–64`) throws `` `${fn}: ${error.message}` ``, where `error.message` is the database exception's message. The handler stores the thrown message in `stripe_events.error` (`webhook.ts:106–107`). A message thrown by client code (not by `rpc`) is stored as is.

**Mapping rule (normative).** `applyInvoicePaid` and `applyInvoiceFailed` catch an error from the new call and inspect its message as follows:
1. Strip exactly the prefix `record_subscription_invoice_paid: ` (or `record_subscription_invoice_failed: `). If the message does not start with that prefix, re-throw it unchanged.
2. If the remainder **starts with** `PLAN_CHANGE_IN_TRANSITION:`, throw `new Error('PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted')`.
3. If the remainder **starts with** `MULTIPLE_OPEN_REQUESTS:`, throw `new Error('plan_change_requests: multiple open requests')`.
4. Otherwise re-throw the original error unchanged.

Matching is by prefix at the start of the remainder, never by substring, so an error whose text merely contains one of these words (for example a subscription id) is not mapped.

**Paid path (`invoice.paid`, `invoice.payment_succeeded`):**

| Condition | Text stored today (3850) | Text stored with O-1 | Kind |
|---|---|---|---|
| Deferral | `PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted` (client) | **identical** (mapped) | preserved exactly |
| More than one open request | `plan_change_requests: multiple open requests` (client, `webhook.ts:389`) | **identical** (mapped) | preserved exactly |
| Another organisation's subscription | `invoice_classification_context: FORBIDDEN: subscription belongs to another organisation` | `record_subscription_invoice_paid: FORBIDDEN: subscription belongs to another organisation` | prefix only. **Reached only by a direct call.** On the webhook and reconciliation paths `observe_subscription` raises the same text first (`3800:993`), stored as `observe_subscription: FORBIDDEN: …`, unchanged by O-1 |
| Subscription not stored | unreachable: `observe_subscription` stores the subscription first. If C-2 returned null terms, `invoiceContext` would fall back to the observation's terms (`webhook.ts:656`) and continue to `record_invoice_paid`, which raises `record_invoice_paid: NOT_FOUND: subscription <id> not synced for organisation` | `record_subscription_invoice_paid: NOT_FOUND: subscription <id> not synced for organisation` (helper step 2) | prefix only; unreachable |
| No credit balance row | `record_invoice_paid: NOT_FOUND: organisation <id> has no credit balance` (`app.lock_balance`) | `record_subscription_invoice_paid: NOT_FOUND: organisation <id> has no credit balance` | prefix only; unreachable (every organisation has a balance row) |
| No fallback start (S7) | `invoice_classification_context: INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required` | `record_subscription_invoice_paid: INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required` (the helper raises C-2's exact text) | prefix only |
| Null line start (S4) | the same C-2 text as S7 | `record_subscription_invoice_paid: INVALID_INPUT: line <n> has no valid period` | **new text** |
| Null line end with a valid start (S4) | none: recorded | `record_subscription_invoice_paid: INVALID_INPUT: line <n> has no valid period` | **new error** (unreachable with Stripe data) |
| Unknown product key (regular path only) | `record_invoice_paid: UNKNOWN_PRODUCT: <key>` (`3800:1147`). `record_invoice_non_standard` raises no `UNKNOWN_PRODUCT`: it falls back to the subscription's product (`3800:1197–1204`) | `record_subscription_invoice_paid: UNKNOWN_PRODUCT: <key>` | prefix only |
| Non-standard write argument errors | `record_invoice_non_standard: INVALID_INPUT: reason <r>` / `…: INVALID_INPUT: invoice is required` | `record_subscription_invoice_paid:` + the same text | prefix only; unreachable (the classifier emits only valid reasons, and the invoice id is checked first) |
| Another organisation's payment row, regular path | `record_invoice_paid: FORBIDDEN: payment belongs to another organisation` (raised by `app.upsert_payment`, `0600:309–310`) | `record_subscription_invoice_paid:` + the same text | prefix only |
| Another organisation's payment row, non-standard path | `record_invoice_non_standard: FORBIDDEN: payment belongs to another organisation` (`3800:1209`) | `record_subscription_invoice_paid:` + the same text | prefix only |
| W1–W5 write refusals (§4.1.1) | `record_invoice_paid: <PostgreSQL message>` or `record_invoice_non_standard: <PostgreSQL message>` | `record_subscription_invoice_paid: <the same PostgreSQL message>` | prefix only |

**Failed path (`invoice.payment_failed`):**

| Condition | Text stored today (3850) | Text stored with O-1 | Kind |
|---|---|---|---|
| Deferral | `PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted` (client) | **identical** (mapped) | preserved exactly |
| More than one open request | `plan_change_requests: multiple open requests` (client) | **identical** (mapped) | preserved exactly |
| Another organisation's subscription | `invoice_classification_context: FORBIDDEN: subscription belongs to another organisation` | `record_subscription_invoice_failed: FORBIDDEN: subscription belongs to another organisation` | prefix only. Reached only by a direct call, as on the paid path |
| Another organisation's payment row | `record_payment_failed: FORBIDDEN: payment belongs to another organisation` (`app.upsert_payment`) | `record_subscription_invoice_failed:` + the same text | prefix only |
| Subscription not stored | none: `record_payment_failed` raises no error and records no period | `record_subscription_invoice_failed: NOT_FOUND: subscription <id> not synced for organisation` | **new error**. Unreachable with today's client, which calls the write only after `observe_subscription` stored the subscription |
| No credit balance row | none (no lock today) | `record_subscription_invoice_failed: NOT_FOUND: organisation <id> has no credit balance` | **new error** (O1-D4 = A); unreachable |
| No fallback start (S7) | `invoice_classification_context: INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required` | `record_subscription_invoice_failed:` + the same text | prefix only |
| Null line start or end (S4) | as the paid path | `record_subscription_invoice_failed: INVALID_INPUT: line <n> has no valid period` | **new text / new error** (as the paid path) |
| W1–W5 write refusals | `record_payment_failed: <PostgreSQL message>` | `record_subscription_invoice_failed: <the same PostgreSQL message>` | prefix only |

**New errors with no counterpart today** (both paths; none occurs with today's client). Exact texts, all errcode 22023 unless stated:

| Where | Exact message |
|---|---|
| Both public functions, step 1 | `INVALID_ISOLATION: read committed is required` (0A000) |
| Helper, S1 | `INVALID_INPUT: organisation and subscription are required` |
| Helper, S3 | `INVALID_INPUT: lines must be an array of objects` |
| Helper, S4 | `INVALID_INPUT: line <n> has no valid period` (n counted from 1) |
| Helper, S5 | `INVALID_INPUT: line <n> has an invalid price, proration or amount` |
| Helper, S6 | `INVALID_INPUT: invoice facts are malformed` |
| Helper, S7 | `INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required` (C-2's own text, so the stored text matches today's after the prefix) |
| Paid function, S1 | `INVALID_INPUT: invoice, payment, held and tax mode are required` |
| Paid function, S2 | `INVALID_INPUT: tax mode <value>` |
| Failed function, S1 | `INVALID_INPUT: invoice and payment are required` |
| Helper, step 5 | `MULTIPLE_OPEN_REQUESTS: plan_change_requests: multiple open requests` (P0001; mapped, never stored) |
| Helper, step 6 | `PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted` (P0001; mapped, never stored) |

**Sources.** Every "today" text was checked against `39e04be`: `3800:1131`, `1138`, `1147`, `1183`, `1186`, `1192`, `1209` (write functions), `0600:28` (`app.lock_balance`), `0600:309–310` (`app.upsert_payment`), `3850:106` (C-2), `3800:323` (`subscription_terms_for_invoice`), `webhook.ts:389`, `672`, `684`, `775` (client texts).

**Why the prefixes differ.** The operation is now one database call, so `rpc` names that call. No message text after the prefix is invented for a pre-existing condition. Nothing in the application or in operations parses these prefixes (audit §1.3 C). O-T6 compares `stripe_events.error` byte for byte, modulo exactly the "prefix only" rows of these tables. O-T11 asserts every exact text.

### 12.4 Unchanged

- C-1 and `observeSubscription`;
- checkout, refunds, disputes and schedules;
- the 7.4a subscription-change flow;
- reconciliation (it calls `applyInvoicePaid`);
- every e-mail template;
- the switches.

### 12.5 Line completeness (C-2)

**Stripe facts relied on:**
- A retrieved invoice's `lines` is a list object holding the first lines (10 by default) and `has_more`.
- `GET /v1/invoices/{id}/lines` (`client.invoices.listLineItems`, present in `stripe` 23.3.0) returns the full list in pages of up to 100, with `starting_after`.

**Normative client behaviour (`completeInvoiceLines(inv)`, R2-04):**
1. If `inv.lines.has_more` is not true, the embedded lines are the list and `lines_complete = true`. **No extra call.** Every regular invoice and the Option B path are in this case.
2. Otherwise, page through `listInvoiceLines(inv.id, startingAfter)` with `limit: 100`, from the start (no cursor), keeping the lines in order; `startingAfter` for the next page is the last line id of the previous page. Stop at the first of:
   - **(a) end of listing:** a page with `has_more = false`. The listing is complete only if step 3 also holds;
   - **(b) page bound:** 10 pages obtained with `has_more` still true → `lines_complete = false`;
   - **(c) empty page with `has_more = true`** → `lines_complete = false` (this also guards a listing that would never advance; the existing list loops in `stripe.ts` stop on an empty page for the same reason);
   - **(d) repeated cursor:** the next `starting_after` (the last line id of the page) equals one already used → `lines_complete = false`;
   - **(e) repeated line id:** a line id already obtained appears again → `lines_complete = false`; the repeated line is not added;
   - **(f) truncation:** a page holding more than 100 lines → `lines_complete = false`; only its first 100 lines are kept.
3. **Completeness and the lines used (N-01).** Let `E` be the embedded lines (their count `e`, with `has_more = true`) and `O` the obtained lines (count `o`).
   - **Complete** only if paging stopped at (a), **and** `o > e`, **and** the first `e` ids of `O` equal the ids of `E` in order. Then `lines_complete = true` and the lines used are `O`. An embedded page with `has_more = true` is a strict prefix of the full list, so a full list must be longer.
   - **Otherwise incomplete:** `lines_complete = false`. The lines used are `O` if `o > e` and the first `e` ids of `O` equal the ids of `E`; otherwise `E`. In particular a listing no longer than the embedded page, an empty listing, or an inconsistent listing always gives `E`.
   - Named cases (each in the fake and in O-T5):

     | Case | Listing | Result | Lines used |
     |---|---|---|---|
     | P-1 | ends (`has_more = false`) with fewer lines than `E`, ids matching | incomplete | `E` |
     | P-2 | ends with exactly `e` lines, ids matching | incomplete | `E` |
     | P-3 | ends with more than `e` lines, first `e` ids matching | **complete** | `O` |
     | P-4 | first page empty with `has_more = true` (guard (c)) | incomplete | `E` |
     | P-5 | more than `e` lines, an id in the first `e` differs | incomplete | `E` |
4. At most **10 pages of at most 100 lines**: at most 1,000 lines and at most 10 Stripe calls per invoice. `INVOICE_LINE_PAGES_MAX = 10` and `INVOICE_LINE_PAGE_SIZE = 100` are fixed constants, not configuration. They are not validation caps: reaching them is recorded, not refused.
5. **Unavailable lines:** a Stripe error while paging propagates. The webhook answers 500 and Stripe retries (§7.2). Unavailable data is never classified at all, and no invoice-derived write is committed: no payment row, no charge link, no allowance allocation, no credit-ledger row and no `paid_through` change for the invoice. Because line completion runs after `observeSubscription`, the observation's own writes may already be committed and are not rolled back, including any allowance expiry or allocation and ledger rows written by `app.ensure_allowance_locked` (§7.2). This is unlike a `retrieveInvoice` error, which happens before the observation.

**Incomplete versus unavailable.** *Incomplete but available* data (step 3, "otherwise incomplete") is classified and recorded non-standard. *Unavailable* data (step 5) is not classified, commits no invoice-derived write, and is retried; writes the subscription observation already committed stay.

**What `lines_complete = false` means (fail-safe).** The SQL classifier never makes such an invoice regular (§5.1 rule 5, §5.4). It is recorded non-standard (`multiple_or_missing_lines`, unless a visible proration or `held` comes first), grants no allowance and does not move `paid_through`. No case of incomplete, truncated, inconsistent or bounded data can produce a regular class.

**Request counts.** Line pagination adds Stripe calls only, never a PostgREST request.

**Fake Stripe (`tests/support/fake-stripe.ts`):**
- The embedded `lines` holds at most `embeddedLineLimit` lines (default 10), with `has_more` set accordingly.
- `listInvoiceLines` pages all lines with `limit` and `starting_after`.
- Tests can set a smaller embedded limit and page size, a Stripe error on page n, and invoices with more than the bound.
- Fault modes for the guards: an empty page with `has_more = true`; a page that repeats the previous page (repeated cursor); a page that repeats a line id; an oversized page; a listing whose first lines differ from the embedded lines; a listing that ends with fewer lines than, or exactly as many lines as, the embedded page (P-1, P-2).
- The existing fixtures (one or a few lines) are unaffected.

---

## 13. Tests

The test numbering (O-T) is new. Every test runs on local synthetic data only, in disposable databases. **No production function contains a fault hook, test flag or test-only branch**; fault injection uses triggers or wrappers created by the test in a disposable database and removed with it.

| Id | Test | Type |
|---|---|---|
| O-T1 | **Migration and rollback:** apply 3860 on 3850; the schema dump differs only by the five functions; rows unchanged; rollback restores the exact schema; re-apply. Refusals that change nothing: 3860 on a 3800-only schema, a switch on, any of the five names already present under another signature, rollback without 3860 | migration harness |
| O-T2 | **Guard (O1-D5):** the 3850 rollback refuses with either O-1 public function present, with both, and with a function of either name under a **different signature**. A schema and row snapshot before and after each refusal is identical, and no `pif.m3850_rb_defs` setting is left. Then the 3860 rollback, the 3850 rollback and the 3800 rollback succeed in that order. The existing `stage74b-read-context` assertions still pass | migration harness |
| O-T3 | **Permissions, attributes and isolation:** exact signatures; definer/invoker as in §11.1; volatility (classifier STABLE); `search_path`; no PUBLIC; anon and authenticated get "permission denied" on the public functions; the `app.` helpers are not callable through PostgREST or by `service_role` directly. **Isolation:** each public function called inside `begin isolation level repeatable read` and `serializable` raises `INVALID_ISOLATION` (0A000) and writes nothing (payments, subscriptions, allowances and audit counts unchanged) | db + static |
| O-T4 | **Classification table:** every row and reason of §5.1, and every pair of reasons to prove the precedence (3 > 4 > 5 > 6 > 7 > 8). Named cases below | db |
| O-T5 | **Extraction-inclusive oracle:** Stripe-shaped invoices → `completeInvoiceLines` (fake) → `extractInvoiceInput` → SQL, compared with `classifyInvoice` on the same completed invoice. Also compares the C-2 period line and start (against the 3850 `invoiceContext` rule), `app.billed_product_key` (against `billedProductKey`) and the deferral decision (against `deferIfAwaitingAcceptance`, with the same fixed clock). Complete lists: **zero disagreements**, no exception. Incomplete lists: the fixed expected result of §5.2, with the visible lines chosen by §12.5 step 3 (cases P-1 to P-5 always included), and agreement with the oracle where two or more lines are visible. Non-integer totals are tested here, at the classifier level only (they are W1 at the write level). Dimensions and distributions below; at least **5,000** cases (≥ 2,000 required); seeds recorded | db + unit |
| O-T6 | **Differential end-to-end harness:** below | db |
| O-T7 | **Request traces (O1-D11; boundary in Appendix A):** `invoice.paid` regular, first sight and renewal: **exactly 8** PostgREST requests; `invoice_classification_context`, `record_invoice_paid`, `record_invoice_non_standard` and `product_for_stripe_price` are never called over HTTP. `invoice.payment_failed`: **exactly 7**. Non-standard first recording, including the handler alert: **8** (today 9 + k, also traced). Non-standard duplicate: **7** (today 8 + k). **Fixtures for these criteria are deterministic (N-03):** the subscription is active, not cancelled and not set to cancel; there is no open plan-change request; the observation is `synced`. No optional request of Appendix A occurs. **Separate cases, each counted explicitly:** the `TERMS_CHANGED` observation alert (+1 on both paths; the paid invoice is then non-standard); `subscription_ended` and `cancellation_scheduled` (+1 each); `withdraw_plan_change` (+1) and its release job (+1); a duplicate subscription (6 today and 6 with O-1). Reconciliation counts per the last table of Appendix A. An invoice with `has_more` adds Stripe line calls and no PostgREST request | db (fetch trace) |
| O-T8 | **Deferral boundary (U-1 included), paid and failed:** database clock at boundary + 24 h − 1 ms → 500 with exactly the current `stripe_events.error` text, nothing written; at + 24 h and + 24 h + 1 s → processed; period at boundary − 1 s and + 1 s; an `effective_at` with sub-millisecond digits (truncation, §5.3); the trace shows the new function, not the old path | db |
| O-T9 | **Concurrency:** (a) 8 concurrent deliveries of the same invoice → one payment, one allowance, the others duplicate; (b) an acceptance by `observe_subscription` and an invoice of the same organisation interleaved by advisory-lock barriers → the invoice is classified with the accepted terms (the C1 race, reproduced against 3850 first); (c) a 7.4a change made pending concurrently → `change_pending` atomically; (d) the lock wait for the same organisation, measured and reported, including a **1,000-line invoice that forces the full lookup workload (N-08)**: 10 pages of 100 lines, every line with a distinct, non-empty price that belongs to no `plan_` product, amounts ≥ 0, no proration. It reports the execution time of the public function, the time the balance lock is held, and the wait of a concurrent operation of the same organisation started while the lock is held. **Informational:** no threshold is approved; the result goes to the owner, and D-R3-4 does not apply to it; (e) **paid and failed events of the same invoice and of different invoices of the same organisation, concurrently, both orders** → no deadlock, no lock timeout, and the final state equals the state after the same events applied serially in commit order | db |
| O-T10 | **Failure atomicity:** a test-created trigger in a disposable database raises on the `payments` insert (and, separately, on the allowance insert) → no payment, no allowance, no `paid_through` change, no audit event; the trigger is dropped and the retry succeeds. **Stripe error during line pagination (N only; R4-02, revision 6).** Procedure: (1) **Expected observation state.** Deliver the subscription event for the fixture's subscription, or call `observe_subscription` as the invoice path would, with the fake's state at the time of the invoice, so that every observation-owned effect (§7.2 "Observation-owned allowance and ledger effects": any allowance expiry or allocation and its `credit_transactions` rows, `credit_balances`, `subscription_terms`, `subscription_changes`, `plan_change_requests`, audit rows, jobs) has happened. Snapshot `payments`, `credit_transactions`, `subscription_allowances`, `credit_grants`, `credit_balances`, `subscriptions` (including `paid_through`), `jobs`, `audit_logs` and the four observation-owned tables. (2) **Fault.** The fake raises on page n of `listInvoiceLines` for an invoice with `has_more = true`; deliver its `invoice.paid` event. (3) **Assert:** the webhook answers 500 and `stripe_events` records the failure for retry; the state equals the snapshot of step 1 (compared as in O-T6: ids mapped, `created_at` and `updated_at` excluded) apart from that `stripe_events` row: in particular no `payments` row or charge link for the invoice, no allowance for the period the invoice pays, no `credit_transactions` row beyond the snapshot, no `paid_through` change and no invoice job. Because step 1 already ran the observation, a repeat observation in step 2 finds nothing to do, so equality is exact. (4) **Retry.** Remove the fault and redeliver the same event: the invoice is recorded exactly once, with its expected class, payment row, charge link, allowance and ledger rows (for a regular renewal) and `paid_through`; a further redelivery takes the duplicate path and changes nothing. **Variants:** (a) a fixture with an eligible observation-side allocation (an entitled subscription whose current period, already paid by an earlier regular invoice, has no allowance): step 1 must show the `subscription_allocation` row and its allowance, and step 3 must show them unchanged and no second allocation; (b) a fixture without one (no entitled subscription, or the current period's allowance already exists): this precondition is stated in the fixture, and step 1 shows no allocation. Neither variant asserts that the observation can never allocate an allowance or write a ledger row | db |
| O-T11 | **Inputs, by class (§4.1.1):** **S** — each structural case S1–S7 → `INVALID_INPUT` with its exact §12.3 text, nothing written. **A** — each class-A anomaly is **recorded** non-standard with a payment row and a charge link, never 500. **A, clamp (N-07)** — a non-standard paid invoice with a negative non-integer subtotal, tax and total (for example −0.5) is recorded with 0 for each, identical to 3850. **W** — each W1–W5 case (a non-integer amount on the regular or failed path, and a positive non-integer on the non-standard path; an amount beyond `integer`; a currency such as `'eurx'` or `'eßß'` whose upper case exceeds `char(3)`; a negative total on the regular `stripe_tax` path and on the failed path; a `customer_country` longer than two characters) → 500, **nothing written**, and the same outcome and the same text after the `rpc` prefix as on 3850 (run on both). Another organisation's subscription → `FORBIDDEN` (42501) before any lock (no row lock taken, verified with `pg_locks` from a second session); unknown subscription → `NOT_FOUND` on both paths; more than one open request → 500 with the exact current text, nothing written; every row of the §12.3 tables asserted | db |
| O-T12 | **Idempotency, duplicates and reconciliation:** `invoice.paid` then `invoice.payment_succeeded`; the same event twice; reconciliation replay of paid and non-standard invoices; a non-standard duplicate → no second review. **Pinned pre-existing behaviour (characterisation, not endorsement):** failed-then-paid regular leaves the period null and the failed row's product (F-13); a non-standard `change_pending` invoice re-delivered after the hold clears extends `paid_through` and grants while the row stays non-standard (F-14). Both are asserted identical on 3850 and 3860 | db |
| O-T13 | **Historical terms:** an invoice for a period before a plan change, delivered after the acceptance, is classified against the old terms; at the boundary the new terms apply; a period before the first terms row uses the first row; first sight uses the `initial` row | db |
| O-T14 | **Static:** exact signatures; no `like`; no dynamic SQL; no DDL in bodies; each public function's first statement is the isolation guard and it calls the helper exactly once; **neither public function contains** the organisation check, `lock_balance`, the C-2 call, the open-request rule, the deferral rule or the terms selection (they exist only in the helper); the classifier is called only by the paid function; the guard is the first check in the first `do` block of the 3850 rollback, before `set_config`; no table, index or trigger statements; no fault hook or test identifier in any 3860 body | unit |
| O-T15 | **Balance and lot reconciliation:** `reconcile_balances()` and `reconcile_lots()` return 0 rows after every db and performance run | db, perf |

**Named O-T4 cases** (each for tax mode `off` and `stripe_tax` where the amount matters):
1. One line, **null price**; currency and amount matching; stored price non-empty → `price_not_stored_product` (F-01).
2. One line, **empty-string price**; otherwise matching → `price_not_stored_product` (F-01).
3. Stored price **null**: a null-priced line and a priced line → `price_not_stored_product`, with the period of the **null-priced** non-proration line (E-1, F-07).
4. Stored price null; the only line has a null price → `price_not_stored_product`, period of that line.
5. Stored price `''`; a line priced `''` → `price_not_stored_product`, period of that line (E-2).
6. **Currency, exact equivalence** (owner decision on DV-1). Each case runs through `extractInvoiceInput` and the SQL classifier, and its expected result is the oracle's result exactly, including the reason when other rules also fail:
   1. lower-case code equal to the stored code (`'gbp'` / `GBP`) → regular (other facts matching);
   2. upper-case code (`'GBP'` / `GBP`) → regular;
   3. mixed-case code (`'gBp'` / `GBP`) → regular;
   4. null invoice currency → normalised `''` → `currency_mismatch`;
   5. empty invoice currency (`''`) → `currency_mismatch`;
   6. non-ASCII characters: `'ſek'` with stored `SEK` → normalised `'SEK'` → **regular** (as the oracle); `'ıNR'` with stored `INR` → regular; `'gbр'` (Cyrillic `р`) with stored `GBP` → `currency_mismatch`;
   7. characters whose upper case changes length: `'ß'` → `'SS'`, `'eßß'` → `'ESSSS'` → `currency_mismatch` (classifier level; at the write level `'eßß'` is W3, O-T11);
   8. matching and mismatching normalised currencies: `'eur'` against `EUR` (regular) and against `GBP` (`currency_mismatch`);
   9. a currency mismatch together with an amount mismatch (tax mode `off`) → `currency_mismatch` (rule 7 precedes rule 8), in SQL and in the oracle;
   10. missing stored currency and missing invoice currency: an invoice currency of null against a stored `GBP` → `currency_mismatch`; a stored currency of null is outside the oracle's domain (case 11b).
7. `total` null (against amount 0 and non-zero); `total` 0; a non-integer `total`.
8. Proration plus held (proration wins); held plus two lines (held wins); two lines plus a wrong price (lines win); a wrong price plus a wrong currency (price wins); a wrong currency plus a wrong amount (currency wins).
9. A regular class with a pending 7.4a change → `change_pending`, same period; a non-standard class with a pending change keeps its reason.
10. Zero lines (invoice period used); two lines; a negative-amount line; a line period different from the invoice period.
11. (a) `lines_complete = false` with one visible line (→ `multiple_or_missing_lines`), with a visible proration (→ `proration`) and with `held` (→ `change_pending`); never regular. (b) **SQL-only defence case:** terms with a null `currency` → `currency_mismatch`. The oracle throws a TypeError here and the stored column is `not null`, so this case has no oracle comparison.

**O-T5 generator: dimensions and distributions.** Each case draws independently:

| Dimension | Values (probability) |
|---|---|
| Line count | 0 (5 %), 1 (60 %), 2–3 (20 %), 4–15 (10 %), 101–1,050 (5 %, crossing the embedded page, the 100-line pages and the 10-page bound) |
| `has_more` handling | complete embedded (by construction when ≤ 10), paginated to completion, bound reached, each pagination guard of §12.5 (empty page, repeated cursor, repeated line id, oversized page, inconsistent listing), and the short or equal-length listings P-1 and P-2 |
| Line price | the stored price (45 %), another plan's price (15 %), the price of an **inactive** plan product (5 %, N-14), a non-plan price (10 %), null (10 %), `''` (5 %), price as an object `{id}` rather than a string (10 %) |
| Proration | none (75 %); subscription-item proration (10 %); invoice-item proration (10 %); both parent kinds on different lines (5 %) |
| Line amount | equal to the stored amount (50 %), other positive (20 %), 0 (10 %), negative (15 %), null (5 %) |
| Line period | equal to the invoice period (70 %), different (30 %) |
| Stored terms price | non-empty (85 %), null (10 %), `''` (5 %) |
| Currency | `gbp` (55 %), `GBP` (5 %), mixed case (5 %), another ISO code (10 %), null (5 %), `''` (5 %), malformed ASCII (5 %), non-ASCII including `ſ`, `ı`, `ß` and Cyrillic look-alikes (10 %) |
| Total | the stored amount (60 %), another value (25 %), 0 (5 %), null (5 %), non-integer (5 %; classifier level only) |
| Payment amounts (write level, O-T6 only) | as Stripe (90 %); negative non-integer subtotal, tax or total on a non-standard invoice (10 %, clamped to 0, N-07) |
| `held` | false (85 %), true (15 %) |
| Tax mode | `off` (70 %), `stripe_tax` (30 %) |
| Open request (for deferral) | none (60 %); one, with the boundary before, at, or after the period start, and the clock inside or outside 24 h (40 %) |

At least 200 cases per reason are guaranteed by stratified top-up, and the named O-T4 cases are always included.

**O-T6 differential harness (C-5, R2-05):**
- **Two disposable databases built from the same fixture:**
  - **R** (reference): at 3850, driven by a **reference copy** of the 3850 invoice path;
  - **N** (new): at 3860, driven by the O-1 production code.
- **Reference module** `tests/support/reference/invoice-path-3850.ts`. It is self-contained: every declaration that the 3850 invoice path needs and that `webhook.ts` does not export is copied **verbatim** from `lib/payments/webhook.ts` at `39e04be`:
  - values and functions: `rpc`, `processed`, `review`, `NO_EVENT`, `linePrice`, `isProration`, `invoiceSubscriptionId`, `singleOpen`, `invoiceContext`, `deferIfAwaitingAcceptance`, `billedProductKey`, `applyInvoicePaid`, `applyInvoiceFailed`, `alertReview`, `DUPLICATE_SUBSCRIPTION`, `tally`;
  - types: `OpenPlanChange`, `InvoiceContext`, `InvoiceLine`.
  - also copied: `DEFERRAL_WINDOW_MS`, so that the reference does not depend on whether O-1 keeps it;
  - the type import `import type { SupabaseClient } from '@supabase/supabase-js'`, used by `rpc` (N-06).
- **Imported, not copied:** `observeSubscription`, `paymentJsonFromInvoice`, `classifyInvoice`, `dispatch` and the types `Outcome`, `EventContext`, `StoredTerms`, `WebhookDeps` from `webhook.ts`; `queueBillingEmail` from `emails.ts`; `idOf`, `isoFromUnix` and the Stripe types from `stripe.ts`.
- **Pin and identity checks** (a static test; it reads git objects with `git show 39e04be:<path>`, which is not a checkout). Revision 3 compared only the text of each imported export, which does not cover the module-private code an export calls (for example `observeSubscription` → `rpc`, `orgForCustomer`, `releasedScheduleEvidence`; `queueBillingEmail` → its payload schema). Revision 4 replaces it with a **declaration-level diff check** (N-06):
  1. **Copied declarations:** each is byte-identical to its text at `39e04be`.
  2. **`lib/payments/webhook.ts` and `lib/payments/stripe.ts`:** both versions are parsed with the TypeScript compiler API into top-level declarations (functions, `const`/`let`, types, interfaces, classes) and import statements. The test fails unless:
     - every declaration at `39e04be` that is not in the permitted lists below exists in the O-1 tree with byte-identical text (leading comments excluded, whitespace not normalised);
     - every import statement of `39e04be` is present unchanged, or extended by added specifiers only;
     - **permitted to change:** `applyInvoicePaid`, `applyInvoiceFailed` (`webhook.ts`); `StripeApi` and `createStripeApi` (`stripe.ts`, to add `listInvoiceLines`);
     - **permitted to be removed:** `invoiceContext`, `deferIfAwaitingAcceptance`, `billedProductKey`, `InvoiceContext`, `DEFERRAL_WINDOW_MS` (`webhook.ts`);
     - **permitted to be added:** new declarations whose names did not exist at `39e04be` (for example `extractInvoiceInput`, `completeInvoiceLines`, the error mapping of §12.3 and the pagination constants). An unchanged declaration cannot reference them, because its text is unchanged.
  3. **`lib/payments/emails.ts` and every module it imports transitively under `lib/`:** byte-identical as whole files.
  4. **Failure** means any other difference. The test reports the declaration name and the first differing byte. A failure invalidates O-T6 until the permitted lists are changed by a reviewed specification change; the lists are not edited to make the test pass.
  - The reference module compiles under `tsc --strict` with no unresolved name, which shows that the closure is complete.
- **Reference handler and dispatcher.**
  - `referenceDispatch(event, deps)` routes `invoice.paid` and `invoice.payment_succeeded` to the reference `applyInvoicePaid`, and `invoice.payment_failed` to the reference `applyInvoiceFailed`, with the same `EventContext` as production `dispatch`. Every other event type goes to production `dispatch`. It is the only new code in the module.
  - `referenceHandleStripeWebhook` is `handleStripeWebhook` at `39e04be` with exactly one substitution, `dispatch(` → `referenceDispatch(`. The byte check applies that one substitution and then compares. It therefore includes the handler-level `begin_stripe_event`, `alertReview` and `finish_stripe_event`, as N does.
  - **Reconciliation driver:** R runs the invoice loop of `applyReconcileBatch` (`for (const id of invoices) await tally(deps, result, id, () => applyInvoicePaid(id, deps));`, byte-identical to `39e04be`) with the reference `tally` and `applyInvoicePaid`. N runs production `applyReconcileBatch(deps, [], invoices)`.
- **Determinism:**
  - fake Stripe ids from a seeded generator;
  - the same fixed database and application clock;
  - the same event sequence on both databases;
  - **the same `embeddedLineLimit`** in the fakes of R and N (default 10, Stripe's own default; never below 2 in O-T6, because with one embedded line today's code could classify a truncated list as regular). R never pages (the 3850 code does not call `listInvoiceLines`); N pages when `has_more` is true. This is the only behavioural difference in the fixtures, and it is listed.
- **Scenarios:** every invoice case of the existing suites (`plan-changes`, `plan-changes-db`, `subscription-changes`, `billing`, `invoice-read-context*`), the O-T4 named cases, the O-T12 sequences, reconciliation replays and 500 O-T5 cases.
  - **Excluded: a Stripe error during line pagination** (R4-02). R never calls `listInvoiceLines`, so the fault cannot be injected into R: R would record the invoice from its embedded lines while N answers 500 and is retried. An R-versus-N comparison of that case would compare unlike executions, so no O-T5 case or other scenario in O-T6 carries a page-level Stripe fault. The guarantees of §12.5 step 5 are tested on N alone in O-T10.
- **Compared after each scenario,** table by table (ids mapped through the seeded generator; `created_at` and `updated_at` excluded; rows ordered by their natural key):
  - `payments`: every other column, including `status`, `billing_class`, `non_standard_reason`, `product_key`, amounts (including clamped amounts, N-07), currency, period and charge link;
  - `credit_transactions` (the immutable ledger, N-05): every column except `id` and `created_at` — `organisation_id`, `actor_user_id`, `type`, `source`, `quantity`, `available_before`, `available_after`, `held_before`, `held_after`, `allowance_id`, `reservation_id`, `payment_id`, `pif_version_id`, `grant_id` (the row's lot, added by migration 3100 and set by the lot triggers; R4-01), `stripe_object_id`, `idempotency_key`, `reason`, `metadata`. Identifiers (`allowance_id`, `reservation_id`, `payment_id`, `pif_version_id`, `grant_id`, `organisation_id`, `actor_user_id`) are mapped through the seeded generator like every other id;
  - `stripe_events`: `status`, `organisation_id` and `error`, byte for byte modulo the "prefix only" rows of §12.3;
  - `jobs`: kind, state and **payload byte for byte** (e-mail payloads, review alerts, OD-7 keys);
  - `credit_balances`: every balance column;
  - credit lots (`credit_grants`) and `subscription_allowances`: every column;
  - `subscriptions`: `paid_through` and status;
  - `audit_logs`: action, target and metadata;
  - **observation-owned tables:** `subscription_terms`, `plan_change_requests`, `subscription_changes` and `subscription_change_resolutions` (every column; ids mapped) must be **identical in R and N** after every scenario. They are not required to be unchanged from the fixture: every invoice event observes the subscription, and the shared observation code may legitimately write them (the `initial` `subscription_terms` row on first sight, a `subscription_changes` record on `TERMS_CHANGED`, a plan-change withdrawal). Because R and N run the same observation code, R-versus-N equality is what shows that O-1 adds no write to them (R4-03). An additional "unchanged from the fixture" assertion applies only to scenarios whose fixture has an already observed subscription whose stored terms and observation state match the fake Stripe subscription, no open plan-change request and no attached schedule, and whose events are invoice events only;
  - the returned webhook status and outcome, and the reconciliation result object.
- **Expected differences**, each listed and asserted, nothing else tolerated:
  - request counts (O-T7);
  - the C1 race (O-T9b);
  - `has_more` invoices: N records the lines chosen by §12.5 step 3, R the embedded ones. Neither is ever regular; the reason, period and billed product may differ only for these. For P-1, P-2, P-4 and P-5, N also uses the embedded lines, so N and R must be identical;
  - the "prefix only" error rows of §12.3, and the "new text / new error" rows, which only synthetic S4 and failed-path cases reach.

**Negative control.** Every new test is first run against the 3850 code where that makes sense (O-T6, O-T9b, O-T12, O-T13). It must pass there for behaviour that is unchanged, and fail there only for what O-1 changes (request counts, the C1 race, line completion). Each result is recorded.

---

## 14. Performance measurement plan

### 14.1 Criteria (unchanged)

D-R3-4: added p95 ≤ 5 ms **and** relative p95 slowdown ≤ 25 %, both, in every round and pooled.
- No failed round is discarded.
- No selective re-run.
- No threshold change.

### 14.2 Measurements of record

**Option B,** exactly as in the verification report §5.1 and the implementation report §12:
- twin `m7_e2e_74a`: the Stage 7.2 file set plus 3400–3700, with the 7.4a application at `2ec84d5`;
- twin `m7_e2e_74b`: the same plus 3800, 3850 and 3860, with the O-1 application;
- renewal and first sight; one session (400 cycles) and 8 sessions (8 × 50); 10 warm-up cycles;
- 3 alternating rounds (a→b, b→a, a→b);
- bootstrap intervals;
- the request trace must show **8** requests per regular `invoice.paid` (O1-D11), which is required but not sufficient.

The 7.4a application can only be run from a detached checkout of `2ec84d5` with the harness copied in. This needs the separate measurement authorisation **O1-D7**, which is **not approved**. The review's precise scope for such an authorisation (review §6.2) is the reference.

**Also required:**
- **Option A:** paired lookup, as before. The U-3 interpretation stays the owner's.
- **The 22 standard D-R3-4 measurements** (`perf-rev3.test.ts`).

**Method (O-4).** The method stays the current one unless the owner approves a different, fixed method **before** the formal measurement. A method chosen after seeing results would amount to selective re-running. O-4 stays open.

### 14.3 Diagnostic measurements (labelled; not of record)

| Id | Measurement | Purpose |
|---|---|---|
| P-D1 | A/A noise floor (O-1 against O-1 on two identical databases, same method as investigation D1) | measures the noise of this run's environment |
| P-D2 | O-1 against current 3850 (both 7.4b databases; only the application and 3860 differ) | measures the saving of O-1 directly; does not need the 7.4a checkout |
| P-D3 | Server-side function timing (`track_functions` on a disposable twin only) | compares the new functions' time with C-2 plus `record_invoice_paid` |
| P-D4 | Same-organisation lock wait | O-T9(d) |

**Distinguishing noise from overhead.**
- A real overhead or saving shows in the **pooled mean and median shift** and its bootstrap interval, compared with P-D1's A/A shift, which is about 0.
- A per-round p95 difference within the A/A range (investigation D1: −4.3 to +4.0 ms for 8 sessions) is not by itself evidence of overhead.
- **This is used for diagnosis only. It never turns a failed round into a pass.**

### 14.4 Expected effect (estimate, not a measurement)

Based on the trace in implementation report §13 and investigation D2:

| | One session | 8 sessions |
|---|---|---|
| Round trip of C-2 saved (client p50) | 2.29 ms | 4.06 ms |
| C-2 server time moved into the write call (D2, including `track_functions` overhead, P-10) | +0.43 ms | +0.63 ms |
| Net saving against 3850 at p50 | about −1.9 ms | about −3.4 ms |
| Measured systematic cost of 3850 against 7.4a (pooled mean) | +1.3 to +1.7 ms | +0.7 to +2.2 ms |
| Expected O-1 against 7.4a (mean) | about −0.2 to −0.6 ms | about −1.2 to −2.7 ms |

**Credibility (review F-15):**
- **One session: credible.** Request latency there is mostly fixed round-trip cost.
- **Eight sessions: direction credible, magnitude uncertain.** The 4.06 ms includes queueing on a busy host, so the saving is not strictly additive. O-1 also adds work: validation, classification, the isolation guard, the helper call and JSON building.
- **p95** is not predictable from p50 sums.

### 14.5 Known measurement risk (indicative)

The investigation's per-round A/A p95 standard deviations recompute to 2.60 ms with one session and 2.86 ms with eight (review §5).

**Model estimate:**
- If O-1's true effect were 0 ms at p95, a single round would exceed +5 ms with a probability of about 3 % (one session) and about 4 % (8 sessions).
- Across the **12** per-round checks (4 scenarios × 3 rounds), at least one fails with a probability of about **35 %**. At a true −1 ms it is about **16 %**.

**These figures are indicative only:**
- Each standard deviation rests on six values; its 95 % interval is roughly 0.62× to 2.45× the estimate.
- The A/A pairs used one application, while the formal comparison uses two.
- The pooled checks are not modelled.

This is the O-4 question (methodology), which stays the owner's. This specification does not change it and does not propose relaxing D-R3-4. If a round fails, the stop conditions apply as before.

---

## 15. Changes to the approved Stage 7.4b design

| # | Change | Approved design | Consequence | Owner decision |
|---|---|---|---|---|
| D-1 | Classification rules move from TypeScript (7.4a §A.1) into SQL | 7.4a, 7.4b §9 | One run-time source in SQL; the TypeScript version is the test oracle. Risk of divergence (C10), mitigated by C-1 and O-T4 to O-T6 | O1-D2 |
| D-2 | C-2 is called inside the write transaction, under the balance lock, from one shared helper | performance-correction §C.2, §G.3 ("separate request after `observe_subscription`") | The approved ordering is kept. The snapshot is stronger (§6.2). Different call site | O1-D0, O1-D9 |
| D-3 | The deferral check uses `app.now()` | 7.4b §5.4, OD-5 | Same rule and window; database time source (§5.3) | O1-D3 |
| D-4 | The failed path takes the balance lock | 7.4b §9.2; U-1 "no other change to the failed workflow" | Stricter serialisation with paid invoices of the same organisation | O1-D4 = A, O1-D9 |
| D-5 | The `CHANGE_PENDING` defence is handled atomically instead of by a second request | 7.4a | Same outcome; one transaction | O1-D0 |
| D-6 | The billed product is computed in the database | 7.4a non-standard path | Same rule; fewer requests on non-standard paths | O1-D0 |
| D-7 | The 3850 rollback gains a name-based guard | U-2 pattern | An approved rollback file is modified | O1-D5 |
| D-8 | Two public write functions are added to the API surface | — | `service_role` only | O1-D0 |
| D-9 | The request-count criterion becomes 8 (`invoice.paid` regular) and 7 (`invoice.payment_failed`) | Register, U-1/U-2 record: "exactly nine" | Required, not sufficient; D-R3-4 unchanged | O1-D11 |
| D-10 | Invoice lines are completed by pagination when `has_more` is true (bounded); incomplete lists are recorded non-standard | 7.4a classification on the embedded lines | More correct reasons, periods and billed products for long invoices; never regular when incomplete | O1-D0 (C-2) |

No owner decision on pricing, credits, the plan-change policy (P1–P13), OD-1 to OD-8, D76, D78, U-1 (beyond O1-D9), U-2, U-3, U-4 or U-6 is changed.

---

## 16. Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | The SQL classifier diverges from the TypeScript rules, so a wrong grant or a withheld grant | Low with tests | High (billing integrity) | Normative null-safe SQL (C-1); O-T4 named cases; O-T5 extraction-inclusive oracle; O-T6 differential harness; independent re-review |
| R2 | Longer lock hold for the same organisation | Certain (small) | Low | O-T9(d); per organisation only |
| R3 | The clock change at the deferral boundary | Low | Low | O-T8 at ±1 ms, +1 s and sub-millisecond boundaries |
| R4 | The performance target is still not met because of noise (§14.5) or an unexpected cost | Medium | Stage not accepted | P-D1/P-D2 diagnostics; stop conditions apply |
| R5 | The rollback chain is broken by an operator | Low | Medium | Name-based guard (O1-D5); O-T2 |
| R6 | Error text changes visible to operators | Low | Low | Two texts preserved exactly; the remaining prefix changes listed (§12.3) |
| R7 | Larger review surface (a SQL port of rules and a helper) | Certain | Medium (review cost) | Small, pure classifier; normative table §5.1; independent re-review |
| R8 | The open-request read scales with all open requests (R-9, investigation D3), now under the lock | Low today | Medium at scale | Unchanged by O-1; O-3 (index) is a separate option, not included |
| R9 | Line pagination adds Stripe calls for long invoices | Low (rare invoices) | Low | Only when `has_more` is true; bounded to 10 pages of 100; guards against empty, repeated, oversized and inconsistent pages (§12.5); errors retried as today |
| R10 | A W-class value (§4.1.1) makes an invoice fail permanently | Very low (not reachable with Stripe's data model) | Medium (the payment is not recorded until fixed) | Unchanged from today; O-T11 pins it; changing the write contract is outside O-1 |

---

## 17. Owner decisions

### 17.1 Recorded (2026-12-18)

These decisions are recorded in `docs/decisions/0001-open-decisions.md`. They approve the **design** only.

| Id | Owner decision |
|---|---|
| **O1-D0** | **Approved conditionally:** O-1a is the design, subject to all eight independent-review conditions C-1 to C-8. Design approval only, not implementation authorisation |
| **O1-D1** | **Approved:** migration `20261218003860`. Migration 3900 stays reserved for OD-2b |
| **O1-D2** | **Approved:** SQL is the sole run-time invoice classifier. The TypeScript classifier is kept as an independent test oracle. The differential tests must prove equivalence. **Refined 2026-12-18 (DV-1 rejected):** equivalence includes the currency rule exactly; the application normalises the invoice currency with JavaScript `toUpperCase()` during extraction, and SQL compares exactly (§4.1, §5.1, §5.2) |
| **O1-D3** | **Approved:** `app.now()` for the deferral rule |
| **O1-D4** | **Option A approved:** both the paid and the failed invoice functions take the organisation balance lock |
| **O1-D5** | **Approved:** the 3850 rollback refuses while either new O-1 public function exists, regardless of its signature |
| **O1-D6** | **Approved:** C-1 and C-2 stay unchanged |
| **O1-D8** | **Approved:** `link_payment_charge` stays a separate operation |
| **O1-D9** | **Approved:** calling C-2 inside the database transaction satisfies U-1, provided the paid and failed paths use one shared internal implementation for the common classification and validation steps. This decision expressly includes O1-D4 Option A |
| **O1-D11** | **Approved:** the request-count criterion requires eight PostgREST requests for regular `invoice.paid` and seven for `invoice.payment_failed`. The counts are necessary but not sufficient. D-R3-4 is unchanged |

### 17.2 Not approved

| Id | Decision | Status |
|---|---|---|
| **O1-D7** | Temporary detached checkout of `2ec84d5` as the 7.4a measurement fixture for Option B | **Not approved.** A separate, future measurement authorisation. Review §6.2 gives its precise scope |
| **O1-D10** | Implementation authorisation: migration 3860, its rollback, the 3850 rollback guard, the application change, the fake, the tests and the measurements | **Not approved.** Revision 3 was reviewed (`7e7b54e`, APPROVE WITH CONDITIONS), and revision 4 was reviewed (`483c9da`, APPROVE WITH CONDITIONS; conditions R4-01 to R4-03). Revision 5 corrects R4-01 to R4-03 and awaits owner verification. O1-D10 remains a separate owner decision |

### 17.3 Still open

- **U-3** (25 % relative threshold for Option A), **U-4** (production latency measurement), **U-6** (organisation checks on the open-request and stored-subscription reads).
- **O-4** (measurement methodology): open until a fixed method is approved before formal performance testing.
- **F-13** and **F-14**: separate unresolved technical issues, recorded in the register. They are outside O-1, which neither implements nor changes them. O-T12 pins their current behaviour.

**Decided by the owner on 2026-12-18 (not an open item):** DV-1 is rejected as an exception. Exact currency equivalence is required (§4.1, §5.2, register).

---

## 18. Acceptance criteria

An implementation of this specification would be acceptable only if **all** of the following hold:

1. Migration 3860 and its rollback meet §11, with all pre- and postconditions passing. O-T1 and O-T2 pass, including the unchanged-database refusal.
2. Permissions, attributes and the isolation guard are as in §11.1 and §6.2 (O-T3).
3. Classification equivalence holds **exactly**, with no deviation: O-T4 all cases, including the ten currency cases; O-T5 zero disagreements on complete lists and the fixed expected result on incomplete lists; O-T6 identical state table by table apart from the listed expected differences, with the pin and byte-identity checks passing.
4. The traces show exactly **8** requests for regular `invoice.paid` (first sight and renewal) and **7** for `invoice.payment_failed` (O-T7, O1-D11), on the deterministic fixtures of O-T7. Required, not sufficient. The non-standard counts (8 recorded, 7 duplicate), each optional request and the reconciliation counts match Appendix A.
5. Deferral, concurrency, failure atomicity, input, idempotency and historical tests pass (O-T8 to O-T13). Every class-A anomaly is recorded; every W-class input behaves exactly as on 3850 (500, nothing written); every structural error raises its exact text; every row of §12.3 holds.
6. Line completion meets §12.5: the page bound, each guard and the completeness rule give `lines_complete = false`; cases P-1 to P-5 give exactly the result and lines of the §12.5 table; no incomplete list is ever regular or grants an allowance; a Stripe error during line pagination answers 500 and commits no invoice-derived write (no payment, charge link, allowance allocation, credit-ledger row or `paid_through` change for the invoice), while the observation's writes made before it stay, including its own allowance and ledger effects; the clean retry records the invoice exactly once (O-T10).
7. The static checks pass (O-T14), including the single-implementation checks (C-4).
8. Reconciliation finds 0 rows everywhere (O-T15).
9. CI passes.
10. Option B with 3 rounds passes **both** D-R3-4 limits in **every** round and pooled, in all four scenarios. Option A is reported. The 22 D-R3-4 measurements stay within both limits.
11. All three switches stay off. There is no hosted database, Stripe, deployment, e-mail or AI operation.
12. An independent review and owner acceptance follow.

If criterion 10 fails, the result is reported as a failure and work stops. There is no workaround.

---

## 19. Boundaries

This document changes no code, SQL, migration, rollback, test, workflow, configuration or switch. Nothing in it has been implemented, executed or measured; every test, trace and measurement it names is a requirement for a future implementation. It implements none of O-1, O-2, O-3 or O-4, does not touch the hourly sweep, and resolves none of U-3, U-4, U-6, F-13 or F-14.

No Stripe operation, hosted database access, deployment, e-mail, AI call or benchmark was made, and no checkout was created. Pricing, billing rules and other owner decisions are unchanged.

---

## Appendix A. Request counts

**What is counted (R2-02).** PostgREST requests (`db.rpc` calls, each one HTTP request) made while processing one event. Stripe API calls, including line pagination (§12.5), are not counted. Calls made **inside** the database by a function (for example `product_for_stripe_price` inside `app.billed_product_key`) are not requests.

**Boundary.** For a webhook, from `begin_stripe_event` (included) to `finish_stripe_event` (included), in `handleStripeWebhook`. This includes the handler-level `alertReview` (`webhook.ts:97`), which queues one `enqueue_job` request for every `needs_review` outcome. For reconciliation, see the last table.

**Optional requests, added on top where they occur.** They are not part of the baseline counts below, and the O-T7 fixtures for the 8/7 criterion trigger none of them (N-03). Real events can include them, so not every invoice event takes exactly the baseline count.

| Optional request | Where (`webhook.ts`, `39e04be`) | When | Today | O-1 |
|---|---|---|---|---|
| Observation alert (`alertReview` → `enqueue_job`) | `applyInvoicePaid` 688, `applyInvoiceFailed` 778 | The observation needs review **and** returned terms: only `TERMS_CHANGED` (528–530). The invoice is then held and never regular | +1 | +1 |
| `subscription_ended` e-mail (`enqueue_job`) | `observeSubscription` 515–516 | The subscription status is `canceled` | +1 | +1 |
| `cancellation_scheduled` e-mail (`enqueue_job`) | 517–525 | Set to cancel at period end, or `cancel_at` set | +1 | +1 |
| `withdraw_plan_change` | 504–510 | An open request whose schedule is no longer attached before the boundary | +1 | +1 |
| Release job (`enqueue_job` via `enqueueScheduleRelease`) | 511 | The withdrawal returned `withdrawn` | +1 | +1 |
| `CHANGE_PENDING` retry | 698–734 | The class was regular and the write raised `CHANGE_PENDING` | +1 | 0 (detected inside the call) |

**Handler-level case, separate (N-02).** A duplicate live subscription: `observeSubscription` returns `review(DUPLICATE_SUBSCRIPTION)` with no terms (462), so `applyInvoicePaid` and `applyInvoiceFailed` return at 685 and 776 before their own alert and before C-2. The handler-level `alertReview` (97, 121–123) then queues two jobs. Count: begin, org, C-1, `enqueue_job` (review alert), `enqueue_job` (customer notice), finish = **6 today and 6 with O-1**. A review that stops in `observeSubscription` before C-1 (unattributable subscription, unexpected items) is likewise identical in both. An observation `in_transition` throws the deferral text before C-2 (684, 775): begin, org, C-1, observe, finish = 5 in both.

| Path | Today (3850) | O-1 |
|---|---|---|
| `invoice.paid` regular with e-mail | begin, org, C-1, observe, **C-2**, `record_invoice_paid`, link, enqueue, finish = **9** | begin, org, C-1, observe, **`record_subscription_invoice_paid`**, link, enqueue, finish = **8** |
| `invoice.paid` regular without e-mail (other billing reasons) | 8 | 7 |
| `invoice.paid` non-standard, **first recording** (outcome `needs_review`) | begin, org, C-1, observe, C-2, [`record_invoice_paid` → `CHANGE_PENDING`: +1], k × `product_for_stripe_price`, `record_invoice_non_standard`, link, **handler alert**, finish = **9 + k** (+1) | begin, org, C-1, observe, new function, link, **handler alert**, finish = **8** |
| `invoice.paid` non-standard, **duplicate** (outcome `processed`, "invoice already recorded") | as above without the handler alert = **8 + k** (+1) | **7** |
| `invoice.payment_failed` | begin, org, C-1, observe, C-2, `record_payment_failed`, enqueue, finish = **8** | begin, org, C-1, observe, **`record_subscription_invoice_failed`**, enqueue, finish = **7** |
| `invoice.paid`, deferred | begin, org, C-1, observe, C-2, finish (500) = **6** | begin, org, C-1, observe, new function (aborts), finish (500) = **6** |

k is as defined in §1.4 P-5. Under O-1 the k lookups run inside the single database call (`app.billed_product_key`), so they are not PostgREST requests. *Note on the brief for revision 3:* it gave the O-1 first-recording count as "8 + k"; the correct count is **8**, because k leaves the request count.

**Reconciliation boundary.** `reconcileRecentPayments` → `findUnreconciledPayments` (Stripe lists plus one `known_stripe_payments` request per run) → `applyReconcileBatch` → `tally` → `applyInvoicePaid` directly. There is no `begin_stripe_event` or `finish_stripe_event`. For one invoice, counted from `applyInvoicePaid` to the end of `tally`:

| Path | Today (3850) | O-1 |
|---|---|---|
| Regular with e-mail | org, C-1, observe, C-2, write, link, enqueue = **7** | **6** |
| Non-standard, first recording | org, C-1, observe, C-2, [+1], k, write, link, then `record_billing_review` and `alertReview` = **8 + k** (+1) | org, C-1, observe, new function, link, `record_billing_review`, `alertReview` = **7** |
| Non-standard, duplicate | org, C-1, observe, C-2, [+1], k, write, link = **6 + k** (+1) | **5** |

The shared `known_stripe_payments` request per run is the same in both. O-T7 measures the webhook boundary as the criterion (O1-D11) and reports the reconciliation counts.

## Appendix B. Sources inspected

- `lib/payments/webhook.ts` at `39e04be`:
  - lines 30–64: `Outcome`, `NO_EVENT`, `review`, `processed`, `rpc`;
  - lines 69–126: entry point, errors, `alertReview` (handler-level call at line 97), `DUPLICATE_SUBSCRIPTION`;
  - lines 332–391: `StoredTerms`, `InvoiceContext`, `singleOpen`;
  - lines 432–532: `observeSubscription`;
  - lines 541–800: invoice paths, `paymentJsonFromInvoice`, `linePrice`, `isProration`, `classifyInvoice`, `billedProductKey`, `invoiceContext`, deferral;
  - lines 870–950: reconciliation (`findUnreconciledPayments`, `applyReconcileBatch`, `tally`).
- `lib/payments/emails.ts`: `queueBillingEmail` (one `enqueue_job` request).
- `supabase/migrations/20261215000600_credit_functions.sql`: `app.upsert_payment` (`::int` casts, currency).
- `lib/payments/stripe.ts`: `STRIPE_API_VERSION`, `retrieveInvoice` (line 82), `isoFromUnix`, `idOf`.
- `node_modules/stripe` 23.3.0: `invoices.listLineItems`.
- Stripe API documentation: invoice line items endpoint and embedded `lines` list (first 10 lines, `has_more`, pages of up to 100).
- `tests/support/fake-stripe.ts`: invoice and line shapes (lines 240–300).
- `supabase/migrations/20261217003800_plan_changes.sql`:
  - `app.subscription_terms_at`, `subscription_terms_for_invoice` (lines 283–331);
  - `observe_subscription` (lines 938–1111);
  - `record_invoice_paid`, `record_invoice_non_standard`, `record_payment_failed` (lines 1114–1271).
- `supabase/migrations/20261218003850_invoice_read_context.sql` and its rollback.
- `supabase/migrations/20261215000600_credit_functions.sql`: `app.lock_balance` (lines 21–31).
- `supabase/migrations/20261215000100_foundation.sql`: `app.now()` (lines 72–77).
- `supabase/migrations/20261215000400_billing_operations.sql`: `credit_products` (currency constraint, `amount_minor`, `stripe_price_id`).
- `supabase/migrations/20261217003700_subscription_change_safety.sql`: `app.subscription_change_pending`, `app.subscription_terms`.
- `docs/reviews/milestone-7-stage-4b-performance-correction-specification.md` (`5be6926`).
- `docs/reviews/milestone-7-stage-4b-performance-correction-implementation-report.md` (`39e04be`).
- `docs/reviews/milestone-7-stage-4b-independent-audit-and-performance-investigation.md` (`9c0ebbd`).
- `docs/reviews/milestone-7-stage-4b-option-o1-independent-design-review.md` (`4a21795`).
- `docs/reviews/milestone-7-stage-4b-option-o1-revision-2-independent-review.md` (`929d509`).
- `docs/decisions/0001-open-decisions.md` (U-1 to U-6, D-R3-4).
