# OD-2b allowance restoration — owner decision pack (specification Rev. 3.3)

**Status: OWNER DECISIONS RECORDED (2026-12-17); see §10.** R-D1, R-D2, R-D3 (in principle) and R-D4a (technical specification only) are approved. **R-D4b is NOT APPROVED.** §1 to §9 are kept as they were presented to the owner; the recommendations and wording in them were proposals at the time.

| Item | Value |
|---|---|
| Specification | `docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`, Rev. 3.3 (`d303c86`) |
| Review status | Independent review completed; findings F-OD2B-01 to F-OD2B-05 resolved |
| Decisions in this pack | R-D1, R-D2, R-D3, R-D4a; R-D4b is explained separately (§6) |
| Prepared | 2026-12-17, documentation only |

**R-D4a approves the technical design. R-D4b authorises implementation. They are separate decisions.**

---

## 1. Executive summary

**The problem.** Very rarely, a renewal invoice that should have counted as a normal renewal is recorded as non-standard. The customer then pays but receives no monthly credits for that period.

**What is already decided:**
- the payment record is never rewritten (OD-2a);
- the remedy is a dedicated allowance-restoration mechanism (OD-2b option B).

**What Rev. 3.3 specifies:**
- Two different administrators propose and approve each restoration.
- The restored credits are ordinary monthly credits.
- A later refund or dispute of that payment acts on exactly those credits.

**Even after R-D4a and R-D4b:**
- Stage 7.4b's own implementation must be authorised first, because restoration depends on its migration 3800.
- Until N10 is closed, the mechanism is limited to development and test.

---

## 2. R-D1 — restoring periods that have already ended

**Background.** Approval restores the allowance of every period in the payment's entitlement window that has started. If that period has also ended, a normal allowance for it would already have expired.

| | **(i) Restore only periods still running** | **(ii) Also restore ended periods, expiring one allowance period after restoration** |
|---|---|---|
| Customer impact | If approval comes after the period ended, the customer receives nothing for it although they paid. A late approval on a monthly plan restores nothing (`NOTHING_TO_RESTORE`) | The customer receives the credits paid for, with a usable expiry |
| Ledger | Normal allowance entry | Same entry type, recorded as `expiry_rule = 'extended'`; no new type of credit |
| Expiry | Normal | These credits outlive their original period. A regular customer's unused credits for that period would already have expired. The restored customer never had the chance to use them |
| Abuse | Lowest | Bounded by several controls: restorations are staff-initiated, need two administrators, never exceed the allowance actually paid for, and are refused once a refund or dispute is recorded. A late approval on a legacy annual plan could restore several months together, limited by R-D2 |
| Accounting | Normal (A1, A7) | Treatment of credits that expire after their original period, including breakage, needs the accountant's confirmation (A7) |
| Operational complexity | Lower | One extra expiry rule and test (I-9) |

**Proposed recommendation: (ii).** The failure was in the platform's processing, and the quantity is capped at the missed allowance. The accounting treatment is not yet confirmed.

**Proposed decision wording:**

> "R-D1: Approved — option (ii). Ended entitlement periods may be restored, with credits expiring one allowance period after restoration, subject to the accountant's confirmation under A7."

---

## 3. R-D2 — time limit for proposing a restoration

**The proposal: 120 days after the payment's `paid_at`.** Proposals after that are refused by check E8 with `TOO_LATE`.

**What the 120 days is, and is not:**
- It is a **proposed operational limit**. It is **not** a verified Stripe or card-network requirement.
- The rationale given in the specification's first revision has **not been independently validated** and is not relied on here.
- No legal, accounting or Stripe validation is implied.
- Older cases go to **staff review outside this mechanism**.
- The limit takes effect only if the owner explicitly approves it.

| Option | Customer recovery | Record reliability | Staff workload | Refund and dispute exposure |
|---|---|---|---|---|
| 60 days | Shortest; a late discovery may miss it | Highest | Lowest | Restored credits follow any later refund or dispute (design) |
| **120 days (proposed)** | Covers more late discoveries | Good | Moderate | As above |
| 180 days or more | Widest | Lower: older evidence and changed terms are harder to check | Higher | As above; more restored months for annual plans under R-D1 (ii) |

**Data retention is not a limiting factor.** Payments, terms and audit records are kept as financial records; nothing is deleted.

**Proposed recommendation:** 120 days, as an operational limit.

**Proposed decision wording:**

> "R-D2: Approved — a restoration may be proposed up to 120 days after the payment's `paid_at`. This is an operational limit; older cases go to staff review outside this mechanism."

---

## 4. R-D3 — customer-facing label

**The proposal: "Restored allowance".** It is shown on the credits page and in the ledger for restored credits. Months allocated later in the same window show as normal monthly allowances.

- **What the customer will understand:** monthly credits they should have received.
- **Confusion risk:**
  - with purchased credits: low, because those are labelled differently and never expire;
  - with an ordinary allowance: intended, because these credits *are* an ordinary allowance.
- **Explanatory text:** recommended, for example: "Monthly credits for a billing period that was not credited correctly. They are used and expire like your other monthly credits. Expires on [date]."
- **Legal and accounting:**
  - Whether the wording reads as compensation or an admission is for legal review (D30). **No legal approval exists.**
  - For accounting, these are allowance credits (A1, A2, A7).

**Proposed recommendation:** approve the label and explanatory text in principle, with final wording subject to D30.

**Proposed decision wording:**

> "R-D3: Approved in principle — label 'Restored allowance' with a short explanation and expiry date; final customer wording subject to legal review (D30)."

---

## 5. R-D4a — approval of the technical specification (Rev. 3.3)

**What would be approved: the design only.**

- **Architecture:**
  - two append-only tables (restorations, and links between allowances and restorations);
  - trigger T-R, which links each allowance to its restoration;
  - trigger T-G, which blocks new allowances once a restoration has ended;
  - four staff functions, a terminal-state helper, and a read-only check of the Stripe invoice.
- **Controls:** two different administrators, one proposing and one approving, enforced by the database; server-side tools only.
- **Eligibility (E1–E13), all checked again at approval under locks:**
  - the invoice is a paid, non-standard renewal for an eligible reason;
  - no refund or dispute, no pending 7.4a change and no earlier remedy exists;
  - the terms in force match;
  - the invoice evidence matches Stripe, with the same fingerprint at approval;
  - the entitlement window belongs to this payment alone.
- **Provenance (F-OD2B-01):** every allowance in the window is linked to the restoration, including months allocated later. An allowance can never belong to two payments.
- **Refunds and disputes:** they act on exactly the linked allowances, as for a regular invoice (D6, D8).
- **End states (F-OD2B-03 to F-OD2B-05):**
  - a full refund or lost dispute permanently marks the restoration as ended, and T-G then blocks later allowances;
  - across separate transactions the first committed event wins; within one transaction a recorded lost dispute wins;
  - each event is checked against its own evidence.
- **Idempotency and concurrency:** one organisation lock comes first in every path; duplicate requests return "duplicate"; the end state is set once, with one audit record.
- **Auditability:** every action and end-state change is audited. Daily read-only reports flag drift, stale proposals and blocked windows.
- **F-OD2B-02:** separates R-D4a from R-D4b.

**Proposed recommendation: approve the design.** It authorises no build.

**Proposed decision wording:**

> "R-D4a: Approved — the OD-2b allowance-restoration technical specification, Rev. 3.3 (`d303c86`), is approved as a design. This authorises no code, SQL, migration, test, Stripe operation, database change or deployment."

---

## 6. R-D4b — implementation authorisation (separate; not approved)

- **Status:** not approved, and not implied by R-D4a or by any other decision.
- **Prerequisites:** it should be considered only after R-D4a and R-D1 to R-D3 are decided.
- **Practical dependency:** Stage 7.4b's own implementation must also be authorised, because restoration needs migration 3800.
- **Recommendation:** a separate, later explicit instruction, after the owner has reviewed the accepted specification and the recorded decisions. It must state its scope and constraints.

**Illustrative wording for that later instruction (not for decision now):**

> "R-D4b: Implementation of the allowance-restoration specification Rev. 3.3 is authorised in Stripe test mode only, with or after Stage 7.4b migration 3800, under the stated tests. No production use until N10 is closed."

---

## 7. Matters kept separate from R-D1 to R-D4a

| Item | Unresolved | Blocks | Decided by |
|---|---|---|---|
| O-1 | Regular refunded payments have no permanent end state. If `paid_through` (the date up to which allowances may be granted) were later moved forward over the refunded period, an allowance could be created there and never processed | Neither; a robustness gap | Owner (separate architecture decision) |
| O-2 | Refunding an old invoice after its period ends cuts back the entitlement a later invoice paid for | Should be settled before live payments | Owner (D6 intent) |
| N10 | Administrator functions trust the supplied admin id; no identity or MFA check | **Production use** of this mechanism and the Admin Console | Owner and implementation |
| D30 | Legal review, including customer wording | **Live payments**; final R-D3 wording | Legal professional |
| D31 | Live e-mail provider and wording | Live payments and hosted e-mail | Owner and privacy |
| D78 | Content of the general billing notification policy (scope approved) | Customer billing e-mail stays off | Owner, with D30 and D31 |
| T1–T10 / A1–A8 | VAT, revenue recognition and voucher status. A7 also covers R-D1 (ii) | **Live payments**; `TAX_MODE=off` | Accountant and tax adviser |
| Live pricing | Live re-approval of the tier prices; Business-tier benchmarking | **Live sales** | Owner |
| Production readiness | Hosted migrations, deployment, monitoring, and the V1 Stripe run before 7.4b acceptance (OD-8) | **Production** | Owner (separate authorisations) |

---

## 8. Risk assessment

| Risk | Rev. 3.3 status |
|---|---|
| Restoring the wrong invoice | **Addressed:** E1–E5, the Stripe evidence fingerprint and two administrators |
| Duplicate restoration | **Addressed:** one live restoration per payment, unique keys, and no earlier purchased-credit remedy (E9) |
| Refund or dispute conflicts | **Addressed:** link-based handling, permanent end states, a fixed precedence rule and test I-27 |
| Allowance provenance and expiry | **Addressed:** links and drift checks. The expiry of ended periods depends on **R-D1** |
| Concurrency and idempotency | **Addressed:** one organisation lock first, set-once updates and duplicate returns |
| Ledger integrity | **Addressed:** no new credit type, lots written only by the existing trigger, payment history unchanged |
| Privileged administrator actions | **Partly open:** the two-person rule is enforced, but identity and MFA are not checked until **N10** is closed |
| Customer communication and legal reading | **Open:** depends on D30 and R-D3; no customer e-mail until D78 |
| Regular-payment edge cases | **Open:** O-1 and O-2, outside OD-2b |

---

## 9. Readiness

- The design is ready for owner decision R-D4a.
- R-D1 to R-D3 can be decided now.
- R-D4b is not yet appropriate.
- Production use is blocked by N10.
- Live payments are blocked by D30, D31, T1–T10, live pricing and production readiness.

**No owner decision had been recorded when this pack was presented. Implementation is not authorised.**

---

## 10. Owner decisions (recorded 2026-12-17)

The owner's explicit decisions, as given:

| Decision | Owner decision (2026-12-17) | Status |
|---|---|---|
| R-D1 | Option II: ended entitlement periods may be restored, with credits expiring one allowance period after restoration | **Approved**, subject to the accountant's confirmation under A7 |
| R-D2 | A restoration may be proposed up to 120 days after the payment's `paid_at`. This is an operational limit; older cases go to staff review outside this mechanism | **Approved** |
| R-D3 | Customer-facing label "Restored allowance", with an explanation and the expiry date | **Approved in principle**; final customer wording subject to legal review (D30) |
| R-D4a | OD-2b Allowance Restoration Specification Rev. 3.3: technical content as of `d303c86`, documentation-only updates in `9a435a4` | **Approved: technical specification only.** Authorises no implementation, SQL, migration, database change, test, Stripe operation or deployment |
| R-D4b | Implementation authorisation | **NOT APPROVED.** Needs a separate, explicit implementation authorisation. Stage 7.4b migration 3800 also needs its own authorisation before implementation can depend on it |

All existing restrictions and dependencies stay in force, including N10 (production blocker), O-1, O-2, D30, D31, D78 and T1–T10/A1–A8. No live Stripe operation, production deployment, hosted migration, customer e-mail delivery or live AI processing is authorised.

**Implementation is not authorised.** Nothing was implemented, migrated, tested or deployed to record these decisions.
