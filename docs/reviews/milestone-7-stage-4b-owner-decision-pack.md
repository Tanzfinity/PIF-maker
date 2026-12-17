# Milestone 7, Stage 7.4b — owner decision pack

**Status: OWNER DECISIONS RECORDED (2026-12-17).** The owner approved OD-1, OD-2a, OD-2b (option B), OD-3 to OD-8 and the D78 scope (§8). The recommendations below are kept as prepared. These approvals do **not** authorise Stage 7.4b implementation, V1 execution, live Stripe operations, hosted migrations, production deployment or customer e-mail delivery.

| Item | Value |
|---|---|
| Date | 2026-12-17 |
| Branch | `claude/trusting-newton-z6kose` |
| Specification | `docs/reviews/milestone-7-stage-4b-technical-specification.md` (F-7.4b-01 and F-7.4b-02 resolved; D73/D78 corrected) |
| Register | `docs/decisions/0001-open-decisions.md` |

**Labels:**
- **Previously approved**: an owner decision already recorded.
- **Recommended — awaiting owner approval**: Claude's technical recommendation; the decision is the owner's.
- **Deferred**: not needed now.
- **External dependency**: needs legal, accounting or a provider.
- **Production blocker**: must be resolved before live use.

## 1. Executive summary

- The specification is consistent after the F-7.4b-01, F-7.4b-02 and D73 corrections.
- Eight specification decisions (OD-1 to OD-8, with OD-2 split into OD-2a and OD-2b) and one new policy decision (**D78**, general billing notifications) await the owner.
- **Needed before implementation:** OD-1, OD-4, OD-5, OD-6 and the implementation authorisation.
- **Can wait without compromising safe implementation:** OD-2, OD-3, OD-7 and D78. The safe default (in-app status, staff alerts, no customer e-mail) applies until then.
- **Needed before Stage 7.4b acceptance:** OD-8 (V1).
- **New finding (OD-2b):** the existing staff adjustment restores lost allowance credits as **purchased** credits, which behave differently. The owner must decide whether that is acceptable for production; it is not inferred here.

## 2. Fixed (previously approved; not reopened)

| Item | Status |
|---|---|
| P1–P13 (changes at renewal; owner/admin in-app requests; portal switching off; no proration, mid-period invoice or top-up; packs for immediate needs; D60 downgrade; failed-renewal behaviour; one open request, supersede, withdraw, cutoff; legacy switching with confirmation; D6/D8 unchanged; P12 withdrawal; P13 accountant route) | Previously approved |
| D59, D60, D6, D8, D76-A, Stage 7.4a safeguards, billing-anchor preservation | Previously approved |
| F-P14-1 to F-P14-6 resolutions, strict matching (A2), F-7.4b-01 recovery, F-7.4b-02 single current owner | Specified; part of the specification under review |
| Stripe test mode only; `credit_rollover` and `signup_credits` off; AI and final PDF generation disabled | Previously approved restrictions |

## 3. Decision table

| # | Exact decision | Recommendation | Label | Blocks |
|---|---|---|---|---|
| OD-1 | Approve Option A: after acceptance, release the Stripe schedule by an asynchronous, idempotent job | Option A | Recommended — awaiting owner approval | Development; acceptance (V1-a) |
| OD-2a | Approve that a wrongly classified non-standard invoice is never reclassified, and that staff remedy it by the §9.5 procedure | No reclassification | Recommended — awaiting owner approval | Production operations |
| OD-2b | Choose the credit form of the OD-2 remedy for production | Dev/test: existing purchased-credit adjustment. Production: owner's choice | Recommended (dev/test only) — owner decision for production | Production |
| OD-3 | Approve in-app status only for customers until D78 is approved; staff alerts immediately | In-app only | Recommended — awaiting owner approval | Notification step only |
| OD-4 | Define the P12 "current period" as the regular subscription-invoice payment whose period start equals the stored current period start | As stated | Recommended — awaiting owner approval | Development |
| OD-5 | Set the retry window for renewal invoices awaiting acceptance to 24 hours after the effective date | 24 h | Recommended — awaiting owner approval | Development |
| OD-6 | Approve that unmatched Stripe changes fail closed and go to staff review | Fail closed | Recommended — awaiting owner approval | Development |
| OD-7 | Change the `cancellation_scheduled` key to `subscription:canceled_at`, so a new cancellation is notified and repeats are not | As stated, subject to V1-d | Recommended — awaiting owner approval | Neither development nor acceptance; production with D78 |
| OD-8 | Make V1 (V1-a to V1-e) mandatory before Stage 7.4b acceptance, under a separate Stripe test-mode authorisation | Mandatory before acceptance | Recommended — awaiting owner approval | Acceptance |
| D78 | Approve a general billing and subscription lifecycle notification policy (scope in §5) | Proposal in §5 | Open — awaiting owner decision; External dependency (D30, D31) | Production |

## 4. Decisions in detail

### OD-1 — schedule lifecycle

| Aspect | Content |
|---|---|
| Alternatives | Option B: keep the schedule and edit its phases for later changes |
| Technical | One Stripe path, verified in P14. A schedule is attached only while it has a current owner (F-7.4b-02). Option B needs a second path that edits a schedule after the plan has switched [UNV] |
| Financial and customer | None either way. If the release fails, new change requests are refused (`PROCESSING`) until it is confirmed |
| Security and integrity | A failed release changes no terms or credits; it is fail-closed and needs reconciliation or staff |
| Dependencies | V1-a confirms that a release keeps the price, anchor and period. If V1-a fails, Option B needs a new owner decision |
| Blocks | Development (core design); acceptance through V1-a |

### OD-2 — remedy for a wrongly classified non-standard invoice

| Aspect | Content |
|---|---|
| Alternatives | (a) No reclassification plus a staff adjustment (recommended); (b) a new privileged reclassification function (rejected: it would rewrite payment history and the 7.4a non-standard rule) |
| Technical | No new code for (a). The cases should be rare, because renewal invoices are retried while a change is confirmed (OD-5) |
| Procedure (spec §9.5) | 1. Identify from the existing review alert. Confirm in Stripe, read-only, that the invoice is paid, single-line, ours and without proration.<br>2. Check it against `subscription_terms_at` for its own period; it must have qualified as regular.<br>3. Exclude any refunded or disputed payment.<br>4. Entitlement = the missing allowance periods that have started in the invoice period × that period's credits.<br>5. Record one `admin_adjust_credits` call per period, keyed `od2:<payment>:<period>`, with a full reason.<br>6. Duplicates are stopped by the unique ledger key and by excluding periods that already have an allowance.<br>7. Payment history, `paid_through`, allowances and the ledger are never rewritten.<br>8. Prepared by one member of staff and verified and run by a second platform administrator. This is procedural only; four-eyes control is not enforced.<br>9. Platform administrators only. |
| OD-2b gap | The existing mechanism grants **purchased** credits, not allowance credits:<br>- they never expire;<br>- they are used after allowance credits;<br>- they survive cancellation;<br>- a later refund or dispute of the original payment does not void or hold them automatically, so staff must reverse them manually, and a reversal cannot take the balance below zero;<br>- `paid_through` is not extended.<br>A dedicated allowance-restoration function would avoid this but is new architecture and needs its own specification. **Owner decision; not inferred.** |
| Financial and customer | Restores the customer's lost quantity. With purchased credits the customer gets slightly more value (no expiry). Accounting treatment: A2 |
| Security and integrity | Ledger, credit lots, D6/D8 and LOT_DRIFT are untouched; the remedy is an additional audited entry. **N10:** `admin_adjust_credits` trusts the caller's admin id and does not check MFA, so it **does not** meet the production platform-admin requirements |
| Dependencies | N10; A2; OD-2b |
| Blocks | Production (procedure, credit form and N10). Not development |

### OD-3 — customer e-mails before D78

| Aspect | Content |
|---|---|
| Alternatives | Send the plan-change e-mails to customers on test transports with draft wording |
| Technical | Templates built and tested; customer sending held back until D78 (and D31 for live delivery) |
| Customer | The credits page shows requested, withdrawn, applied and failed states immediately. A change dropped by a portal cancellation (F-P14-1) is visible only in the app until D78 |
| Security and integrity | No billing state depends on e-mail |
| Dependencies | D78, D31, D30 |
| Blocks | Notification step only |

### OD-4 — "current period" for P12

| Aspect | Content |
|---|---|
| Alternatives | Any payment of the subscription; or including non-standard payments |
| Technical and integrity | Only a full refund or lost dispute of the regular payment for the period now running withdraws the pending request. The hook writes no credits; D6 and D8 are unchanged |
| Customer | A refund of an older period does not cancel a pending change |
| Blocks | Development (database step) |

### OD-5 — retry window

| Aspect | Content |
|---|---|
| Alternatives | A shorter window (1–6 h: earlier reviews, more fallback to OD-2) or a longer one (slower alerts) |
| Financial and customer | New-period credits can be delayed by up to the window if Stripe reports late; no invoice is lost |
| Blocks | Development (one value) |

### OD-6 — mismatch handling

| Aspect | Content |
|---|---|
| Alternatives | Accept automatically on a price match (rejected: weakens audit condition A2 and 7.4a) |
| Security and integrity | Dashboard or unknown changes stay held and reviewed (7.4a) |
| Customer | A stalled request means no new-period credits until staff resolve it; needs a staff response time |
| Blocks | Development |

### OD-7 — cancellation e-mail key

| Aspect | Content |
|---|---|
| Alternatives | Keep `subscription:endsAt`, which suppresses a second notice for the same end date after reactivation |
| Technical | Changes existing behaviour outside the 7.4b core; can ship separately. Assumes Stripe sets a new `canceled_at` per cancellation [UNV], checked in V1-d |
| Customer | The customer is told about each genuinely new cancellation, never twice about the same one |
| Dependencies | D78, D31, V1-d |
| Blocks | Production only |

### OD-8 — V1 verification

| Aspect | Content |
|---|---|
| Scope | V1-a release during phase 2<br>V1-b create with `cancel_at` set<br>V1-c portal cancellation in phase 2<br>V1-d webhook → database runs, including `canceled_at`<br>V1-e anchors on the 29th–31st and 29 February |
| Prerequisites | An implemented test build; a separate Stripe test-mode authorisation; schedule events added to the test webhook endpoint; for V1-c, temporarily allowing the portal hosts in this environment again |
| Alternatives | Skip V1 (not advised: OD-1 would rest on untested Stripe behaviour) |
| Blocks | Acceptance |

## 5. D78 — general billing and subscription lifecycle notification policy (new; open)

**Why it is needed.** D73 is the "credits expiring" reminder only. The 7.4b specification and earlier 7.4 documents relied on "D73" for general billing notices. The Stage 7.0 proposal to broaden D73 was never approved, so a separate decision is needed. D78 is the next free identifier (D77 is per-payment purchase lots).

**Scope for the owner to decide:**

| Topic | Proposed content (recommendation, not approved) |
|---|---|
| Customer e-mails | The existing billing templates (`subscription_started`, `subscription_renewed`, `renewal_failed`, `cancellation_scheduled`, `subscription_ended`, `refund_confirmed`, `pack_purchased`, `duplicate_subscription`) and the 7.4b plan-change events (requested, replaced, withdrawn, applied, failed). Also decide whether to notify when a portal cancellation drops a change, and on reactivation |
| In-app only | Processing, reconciling, stalled and refusal states |
| Delivery | Provider and sender under D31. Recipients: owners and administrators, or a billing contact (to decide). No addresses in job payloads |
| Consent and preferences | Service messages treated as necessary; any opt-out decided under D30 and privacy; no marketing |
| Idempotency | One delivery per template and object (existing `deliveryKey`), with OD-7 for cancellations |
| Delivery failure | Job retries, dead-letter and staff alert; no billing state depends on delivery; in-app status authoritative |
| Staff alerts | Separate (`billing_review_alert`) and unaffected |
| Until approved | In-app status plus staff alerts; customer e-mail for the new events disabled; existing templates unchanged on test transports only |

Label: Open — awaiting owner decision; External dependency (D30, D31); Production blocker.

## 6. Development, acceptance and production

**Development and test-mode implementation**
- Needed first: OD-1, OD-4, OD-5, OD-6 and an explicit implementation authorisation.
- Can stay open without compromising safety: OD-2a and OD-2b (the procedure is manual and the default changes nothing), OD-3, OD-7 and D78 (the safe default applies).

**Acceptance of Stage 7.4b**
1. Implementation complete, following the specification's order (steps 1 and 3 ship together; UI after the schedule handlers).
2. Tests T-1–T-22, S-1–S-4, M-1, M-2 and P-1 (D-R3-4, both limits) pass locally and in CI. Any failed attempt is disclosed; the R5 pre-existing failure is reported separately.
3. Independent technical audit.
4. V1 (OD-8) run under its own Stripe test-mode authorisation.
5. Owner acceptance.

**Production blockers (none is approved)**

| Item | Label |
|---|---|
| D30 legal review, G1–G6 and the P10 wording | External dependency; Production blocker |
| D31 e-mail provider and final wording | External dependency; Production blocker |
| D78 general billing notification policy | Open; Production blocker |
| D73 credits-expiry reminder | Open; production blocker for that feature only; not a 7.4b dependency |
| T1–T10 with A1, A2, A3, A7, A8 (A4–A6 only if proration is ever chosen) | External dependency; Production blocker |
| N10 platform-admin identity and MFA (affects `resolve_stalled_plan_change` and the OD-2 adjustment) | Production blocker |
| OD-2b credit form | Owner decision; Production blocker |
| Live price re-approval and Business benchmarking | Production blocker |
| Live Stripe objects, hosted migrations and infrastructure, deployment (each separately authorised) | Production blocker |
| Other open launch items in the register (privacy, security and infrastructure items listed for Milestone 7) | Production blocker |

## 7. Decisions requiring owner approval

1. OD-1 — schedule lifecycle.
2. OD-2a — no reclassification, with the §9.5 procedure.
3. OD-2b — credit form of the remedy for production.
4. OD-3 — in-app only until D78.
5. OD-4 — P12 current period.
6. OD-5 — 24-hour window.
7. OD-6 — fail closed.
8. OD-7 — cancellation e-mail key.
9. OD-8 — V1 mandatory before acceptance.
10. D78 — general billing notification policy.
11. Stage 7.4b implementation authorisation (separate; not given).

All recommendations are Claude's technical recommendations. Every decision above belongs to the platform owner.

## 8. Owner decisions (recorded 2026-12-17)

| # | Owner decision |
|---|---|
| OD-1 | **Approved:** Option A, asynchronous, idempotent schedule release |
| OD-2a | **Approved:** historical payment records are never rewritten or automatically reclassified |
| OD-2b | **Approved: option B**, dedicated allowance restoration, under a separate technical specification (`docs/reviews/milestone-7-stage-4b-allowance-restoration-specification.md`). Option A only in development and test mode |
| OD-3 | **Approved:** in-app status and staff alerts; customer billing e-mails disabled until D78 is approved |
| OD-4 | **Approved:** regular subscription invoice whose period start matches the stored current period start |
| OD-5 | **Approved:** 24-hour retry window |
| OD-6 | **Approved:** fail closed; staff review |
| OD-7 | **Approved:** cancellation-specific notification idempotency |
| OD-8 | **Approved:** V1 mandatory before Stage 7.4b acceptance |
| D78 | **Scope approved**, separate from D73; content open; customer e-mail delivery disabled until D30, privacy and D31 are resolved |

**Not authorised:** Stage 7.4b implementation, V1 execution, live Stripe operations, hosted migrations, production deployment, customer e-mail delivery.
