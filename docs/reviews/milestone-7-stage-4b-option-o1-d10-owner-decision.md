# Milestone 7 — Stage 7.4b: O1-D10 owner decision (implementation authorisation for Option O-1)

**Status: O1-D10 APPROVED BY THE OWNER (2026-12-18).**
- The owner approved the decision of §2 exactly as worded, with the scope of §3, the exclusions of §4, the safeguards of §5, the performance gate of §6, the stop conditions of §7 and the sequence of §8 (owner approval, §11).
- Prepared in commit `2b615dd`; approval recorded in the following documentation commit.
- **O1-D7 and O-4 are NOT approved.** The performance gate (§6, specification §18 criterion 10) is not yet complete; work stops before step 9 with a decision pack for O1-D7 and O-4.
- Stage 7.4b is NOT ACCEPTED. Production is not authorised.

O1-D10 APPROVED — CONTROLLED LOCAL IMPLEMENTATION AUTHORISED — O1-D7 AND O-4 NOT APPROVED — PERFORMANCE GATE NOT YET COMPLETE — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

**Date:** 2026-12-18

---

## 1. Baseline

| Item | Value |
|---|---|
| Specification | `docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md` |
| Specification baseline | **Revision 6**, commit `90223744177b92dad2642fdee38620069807854c` |
| Owner verification | Revision 6 verified by the owner (2026-12-18). It includes the revision-4 review conditions R4-01 to R4-03 (revision 5, `102e1e0`) and the O-T10 clarification of observation-owned allowance and ledger effects (revision 6) |
| Review history | Design review `4a21795`; revision-2 review `929d509`; revision-3 review `7e7b54e`; revision-4 review `483c9da` (APPROVE WITH CONDITIONS; conditions R4-01 to R4-03) |
| Code baseline | `39e04be` (application `f9af4cf`; migrations up to `20261218003850`) |
| Approved design decisions | O1-D0 (with conditions C-1 to C-8), O1-D1 to O1-D6, O1-D8, O1-D9, O1-D11, DV-1 rejected (exact currency equivalence). Register: `docs/decisions/0001-open-decisions.md` |

**Checks made when preparing this document (read-only):**
- Branch `claude/trusting-newton-z6kose`; HEAD is `9022374` (revision 6), and the working tree is clean.
- No later commit changes the specification. `git log -- <specification>` ends at `9022374`.
- `git diff 39e04be HEAD -- lib supabase tests app components .github package.json` is empty. The code, migrations and tests are exactly the baseline the specification was written against.
- The specification's §17.2 row for O1-D10 still describes revision 5 as "awaiting owner verification". This is a stale status note, not a technical defect. It is left unchanged so that the baseline commit stays as verified, and this document and the register take precedence on decision status.

---

## 2. Proposed decision

> **O1-D10 — Authorise controlled implementation of Option O-1 against specification revision 6 (`9022374`).**
>
> The owner authorises the implementation and local verification of Option O-1 exactly as specified in revision 6. The scope is limited to §3 of this document, under the safeguards of §5, the performance gate of §6, the stop conditions of §7 and the sequence of §8.
>
> This authorisation:
> - covers only local, disposable databases and Stripe fakes;
> - does not change any approved design decision, D-R3-4 or its thresholds, or the acceptance criteria of specification §18;
> - excludes everything listed in §4;
> - does **not** authorise production, preview deployment, hosted database migration, live Stripe, customer e-mail or live AI processing;
> - does not accept Stage 7.4b. Acceptance needs the independent audit and a separate owner acceptance (§18 criterion 12).

**Owner response (2026-12-18):** approved as worded. On the blocker of §9.1 the owner chose Option 1: O1-D10 now; O1-D7 and O-4 are separate decisions, to be presented in a decision pack before step 9.

---

## 3. Authorised scope (if approved)

All work is strictly against revision 6. Section references are to the specification.

### 3.1 Database migration

`supabase/migrations/20261218003860_invoice_write_classification.sql` (§11.1; O1-D1).
- **Preconditions** `M7_4B_O1_PRECONDITION`:
  - the 3800 objects and both 3850 functions exist;
  - none of the five new names exists under any signature;
  - all three switches are off;
  - the md5 of every listed existing function is recorded.
- **Creates exactly five functions**, with the signatures, attributes and grants of the §11.1 table:
  - `public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)` and `public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)`: VOLATILE, SECURITY DEFINER, `search_path = ''`, execute for `service_role` only;
  - `app.subscription_invoice_context(uuid, text, jsonb, jsonb)`: the shared helper for the paid and failed paths (C-4, O1-D9). VOLATILE, SECURITY INVOKER;
  - `app.classify_subscription_invoice(jsonb, jsonb, jsonb, boolean, text)`: the sole run-time classifier (O1-D2). STABLE, SECURITY INVOKER, null-safe rules of §5.1;
  - `app.billed_product_key(jsonb)`: STABLE, SECURITY INVOKER.
- **Behaviour:**
  - the balance lock on both paths (O1-D4 Option A);
  - the READ COMMITTED guard `INVALID_ISOLATION` (§6.2);
  - C-2 called inside the transaction (O1-D6, O1-D9);
  - the deferral rule on `app.now()` (O1-D3);
  - exact currency comparison (DV-1);
  - the input classes S, A, W and D (§4.1.1);
  - the numeric clamp of §4.3 step 7;
  - the error texts of §12.3.
- **Must not change anything else:** no table, column, index, trigger, policy, type or switch, and no change to any existing function. The md5 postconditions enforce this.

*Naming note:* the owner's brief named the file `20261218003860_option_o1_invoice_classification.sql`. Revision 6 §11.1 and §11.2 name it `20261218003860_invoice_write_classification.sql`. The approved baseline governs, so the specification's name is proposed (§9.2).

### 3.2 Rollbacks

- **3860 rollback** `supabase/rollback/20261218003860_invoice_write_classification.down.sql` (§11.2):
  - it refuses (`M7_4B_O1_ROLLBACK_CHECK_FAILED`) unless all five functions and the 3800 and 3850 objects exist;
  - the check is in the first `do` block, before any `set_config` or drop;
  - it drops the five exact signatures, with no `if exists` and no `cascade`;
  - its postconditions confirm that no function of the five names remains, the md5s are unchanged and the switches are off;
  - it runs in one transaction;
  - it restores the exact pre-3860 schema and leaves 3850 intact.
- **Guard on the 3850 rollback** `supabase/rollback/20261218003850_invoice_read_context.down.sql` (§11.3, O1-D5):
  - its first check, before any `set_config`, refuses (`M7_4B_PERF_ROLLBACK_CHECK_FAILED`) while any function named `record_subscription_invoice_paid` or `record_subscription_invoice_failed` exists in `public`, under any signature;
  - nothing else in the file changes.
- **Order:** application first, then 3860 → 3850 → 3800. The 3800 rollback is unchanged and already refuses while 3850 exists.
- **Tests (O-T1, O-T2):** every refusal case, each with a schema and row snapshot before and after showing that nothing changed. `tests/migration/stage74b-read-context.test.ts` is extended, never weakened.

### 3.3 Application and webhook integration (§12)

Files touched:
- `lib/payments/webhook.ts`: `applyInvoicePaid` and `applyInvoiceFailed`; the new pure functions `extractInvoiceInput` and `completeInvoiceLines`; the error mapping of §12.3; the pagination constants.
- `lib/payments/stripe.ts`: `StripeApi` and `createStripeApi` gain `listInvoiceLines`.
- `tests/support/fake-stripe.ts`: the embedded line page, `has_more`, pagination and fault modes (§12.5).

Requirements:
- **Unchanged behaviour:** the event lifecycle and idempotency, `link_payment_charge` as a separate call (O1-D8), refund and dispute attribution, historical terms, reconciliation, and the e-mail behaviour by `billing_reason`. No new e-mail or customer notification.
- **Classification:** SQL is the run-time classifier. `classifyInvoice` stays unchanged as the test oracle and is not used at run time.
- **Line completion:** the guards and limits of §12.5. Incomplete line lists are never regular.
- **Write ownership:** a line-pagination error keeps the observation's own writes, including its allowance and ledger effects, and commits no invoice-derived write (§7.2, §12.5 step 5).
- **Code identity:** the declaration-level identity check of O-T6 limits code changes to the permitted lists.

### 3.4 Tests

Every test of §13, with no weakening and no change to the acceptance criteria:
- **O-T1, O-T2:** migration and rollbacks, including the refusals with an unchanged database.
- **O-T3:** permissions, attributes and the isolation guard.
- **O-T4:** classification table, reason precedence and the ten currency cases.
- **O-T5:** at least 5,000 generated, extraction-inclusive oracle cases, with pagination cases P-1 to P-5.
- **O-T6:** the differential R-versus-N harness, including the pin and declaration-level identity checks and the listed expected differences.
- **O-T7:** PostgREST request traces: 8 for regular `invoice.paid` and 7 for `invoice.payment_failed`, plus the non-standard, optional and reconciliation counts of Appendix A.
- **O-T8:** deferral boundaries.
- **O-T9:** concurrency, the C1 race and the 1,000-line workload. The workload result is informational, with no threshold.
- **O-T10:** failure atomicity, and the line-pagination failure and clean retry, with the observation-state snapshot.
- **O-T11:** input classes S, A, W and D, and the clamp.
- **O-T12:** idempotency, duplicates and reconciliation, with F-13 and F-14 pinned as characterisation only.
- **O-T13:** historical terms.
- **O-T14:** static checks.
- **O-T15:** balance and lot reconciliation.
- **Negative control:** the controls against 3850 named in §13.
- **Regression:** the existing suites and CI.

### 3.5 Performance verification (mandatory gate)

As §14 and §18 criterion 10. See §6 and the blocker in §9.1.

---

## 4. Explicitly excluded

Not authorised by O1-D10, and not to be settled by assumption or folded into O-1:
- **O1-D7:** the detached checkout of `2ec84d5` and therefore the formal Option B measurement against 7.4a (but see §9.1);
- **O-4** (measurement methodology); **U-3**, **U-4**, **U-6**;
- **F-13** and **F-14** (pinned by O-T12, not changed);
- OD-2b allowance restoration and migration 3900 (R-D4b not approved);
- any change to the approved O-1 design, to D-R3-4 or to its thresholds;
- any change to pricing, billing policy, credit rules or entitlements;
- any change to historical billing records;
- live Stripe products, prices, checkouts or subscriptions, and any real Stripe call;
- hosted Supabase migrations; preview or production deployment;
- paid services or infrastructure; customer e-mail; live AI processing;
- any change to the `plan_changes`, `credit_rollover` or `signup_credits` switches.

---

## 5. Safeguards

- All three switches stay **off**, and the migration preconditions and postconditions assert it.
- **Stripe:** test mode only, through the fake. No real Stripe call and no live object.
- **Databases:** only the local, disposable databases of the existing development environment. No hosted database.
- **No** deployment, paid service, customer e-mail or AI call.
- **No** change to approved credit rules, subscription entitlements or historical billing records.
- Work stays in this repository on branch `claude/trusting-newton-z6kose`. Nothing is stored on the owner's computer.

---

## 6. Performance acceptance (unchanged D-R3-4)

For every applicable operation, **both** must hold in **every** required round and pooled:
1. relative p95 slowdown ≤ 25 %;
2. added p95 ≤ 5 ms.

**Required measurements (§14.2):**
- **Option B:** end-to-end `invoice.paid` against 7.4a. Renewal and first sight, one session and 8 sessions, 3 alternating rounds, bootstrap intervals.
- **Option A:** reported; its threshold interpretation, U-3, stays with the owner.
- **The 22 standard D-R3-4 measurements** (`perf-rev3.test.ts`).
- **Diagnostics P-D1 to P-D4 (§14.3):** labelled, never of record. They never turn a failed round into a pass.

**Rules:**
- No failed round is discarded.
- There is no selective re-run, no threshold change, no excluded operation and no partial-run claim.
- The O1-D11 request counts are required but never sufficient.
- If any required condition fails, work stops and the exact measurements are reported. No optimisation beyond the approved design is attempted. A separate correction proposal goes to the owner.

---

## 7. Stop conditions

Stop the affected work and report to the owner, with the exact issue and a recommended resolution, if any of these occurs:
1. revision 6 cannot be implemented without changing a previously approved decision (O1-D0 to O1-D6, O1-D8, O1-D9, O1-D11, DV-1) or D-R3-4;
2. the implementation would need a material architectural change, or a change to the permitted lists of the O-T6 identity check;
3. the work would exceed the scope of §3, or need anything in §4;
4. a genuine defect is found in revision 6. It is reported, not silently corrected;
5. any performance condition of §6 fails (§18: "there is no workaround");
6. a test cannot be made to pass without weakening it or changing an acceptance criterion.

Ordinary technical decisions within the specification are made without interrupting the owner.

---

## 8. Implementation sequence (after approval)

1. Baseline verification and source inventory, at `39e04be` and HEAD.
2. Migration 3860, its rollback and the 3850 rollback guard.
3. Database function, permission and isolation tests (O-T1 to O-T4).
4. Application and webhook integration, and the fake (§12).
5. Differential and generated-case testing (O-T5, O-T6).
6. Pagination, failure and retry testing (O-T10, O-T11).
7. Concurrency and idempotency testing (O-T8, O-T9, O-T12, O-T13, O-T15).
8. PostgREST request-count verification (O-T7).
9. Performance: Option A, the 22 D-R3-4 measurements and diagnostics; Option B only once §9.1 is resolved.
10. Full regression suite and CI (O-T14 included).
11. Independent source and diff audit.
12. Final implementation report, then owner acceptance.

---

## 9. Remaining blockers and discrepancies

### 9.1 Blocker: the decisive performance gate needs O1-D7 and O-4

**The conflict.** Specification §18 criterion 10 requires Option B with 3 rounds against the 7.4a application. That application is twin `m7_e2e_74a` at `2ec84d5`, and §14.2 states that it "can only be run from a detached checkout of `2ec84d5`", which is **O1-D7**. §14.2 also requires the measurement method (**O-4**) to be fixed by the owner **before** the formal measurement. The brief excludes O1-D7 and O-4, but requires the exact performance comparisons.

**Consequence.** With O1-D10 alone:
- steps 1 to 8 can be completed;
- Option A, the 22 D-R3-4 measurements and the diagnostics can be run;
- the formal Option B measurement cannot be run, so criterion 10 cannot be met and Stage 7.4b cannot be accepted. Work would stop at step 9.

**Recommendation** (for the owner's decision; nothing here decides it):
- **Option 1, recommended:** approve O1-D10 now, and decide O1-D7 and O-4 separately before step 9. O1-D7's scope is the design review's §6.2: a temporary detached checkout of `2ec84d5` used only as the 7.4a measurement fixture, then removed. Steps 1 to 8 proceed meanwhile.
- **Option 2:** approve O1-D10 together with O1-D7 and a fixed O-4 method now, so that the whole sequence can run without a pause.

The specification is not changed in either case. Criterion 10 cannot be replaced by a comparison without 7.4a, for example P-D2 against 3850: that would change an acceptance criterion and is excluded by §4.

### 9.2 Discrepancy: migration file name

The brief named `20261218003860_option_o1_invoice_classification.sql`. Revision 6 uses `20261218003860_invoice_write_classification.sql` and the matching rollback name. The migration number, which is what O1-D1 approves, is the same. This document proposes the specification's name.

**Owner action:** none, unless the owner prefers the brief's name. That would be a one-line specification amendment before implementation.

### 9.3 Clarification: rollback refusal rules

The brief asked for a rollback that preserves 3850 and refuses while either O-1 public function exists, regardless of signature. In revision 6 these are two artefacts with opposite conditions:
- **The 3860 rollback** refuses unless all five O-1 functions exist (it removes them).
- **The 3850 rollback** gains the O1-D5 guard and refuses while either O-1 public function exists, under any signature.

Both are in scope (§3.2), with the specification's rules and refusal tests. This is a clarification and needs no decision.

### 9.4 Other

- §17.2 of the specification has a stale status note (see §1). It is left unchanged.
- No other blocker was found. U-3, U-4, U-6, F-13 and F-14 do not block implementation: Option A is reported, U-4 is a production matter, U-6 is unchanged, and F-13 and F-14 are pinned.

---

## 10. What this document changes

Documentation only:
- this file;
- the O1-D10 entry in `docs/decisions/0001-open-decisions.md`;
- one status line in `CLAUDE.md`.

**Not changed:**
- no code, SQL, migration, rollback, test, workflow or configuration;
- the specification is not changed.

**Not performed:**
- no Stripe, database, checkout, benchmark or deployment operation.

---

## 11. Owner approval (2026-12-18)

The owner formally approved O1-D10 with this wording:

> **O1-D10 — Authorise controlled implementation of Option O-1 against specification revision 6 (`90223744177b92dad2642fdee38620069807854c`).** The owner authorises the implementation and local verification of Option O-1 exactly as specified in revision 6, limited to the scope of §3, under the safeguards of §5, the performance gate of §6, the stop conditions of §7 and the implementation sequence of §8 of this record. This authorisation covers only local disposable databases and Stripe fakes. It does not change any approved design decision, D-R3-4 or its thresholds, or the acceptance criteria of specification §18. It excludes all work listed in §4. It does not authorise production or preview deployment, hosted database migrations, live Stripe operations or real customer billing, customer e-mails, live AI processing, paid infrastructure or services, any feature-switch activation, OD-2b allowance restoration or migration 3900, or any unapproved design or architectural change. This approval does not accept Stage 7.4b.

**Conditions given with the approval:**
- Steps 1 to 8 of §8 are authorised, with every diagnostic and test that does not need O1-D7 or O-4.
- **Before step 9**, work stops and a decision pack for O1-D7 (the temporary detached checkout of `2ec84d5`) and O-4 (the measurement protocol) is presented. Neither is approved by this decision.
- No detached checkout, no formal Option B comparison, no unapproved measurement method, no substitute comparison, and acceptance criterion 10 is not marked complete.
- The migration file name is the specification's, `20261218003860_invoice_write_classification.sql` (§9.2).

O1-D10 APPROVED — CONTROLLED LOCAL IMPLEMENTATION AUTHORISED — O1-D7 AND O-4 NOT APPROVED — PERFORMANCE GATE NOT YET COMPLETE — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
