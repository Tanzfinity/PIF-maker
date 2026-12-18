# Milestone 7 — Stage 7.4b: Option O-1 specification revision 4 — focused independent review

**Document reviewed:** `docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md`, revision 4 (commit `7a8267c8bf457da9e6ba8178f7366de0a4674d84`, branch `claude/trusting-newton-z6kose`).

**Baselines:**
- revision 3: `c0bd59c0dbb46241dae0fbda3c2c806e08974408`;
- focused independent review of revision 3: `7e7b54e721a655d9d0f6495772f67200bd5e7a9f` (`docs/reviews/milestone-7-stage-4b-option-o1-revision-3-independent-review.md`, findings N-01 to N-14);
- implementation baseline cited by the specification: `39e04be`, read only with `git show 39e04be:<path>`:
  - `lib/payments/webhook.ts`, `lib/payments/emails.ts`, `lib/payments/stripe.ts`;
  - migrations `20261215000400`, `20261215000600`, `20261215001700`, `20261216003100`, `20261217003700`, `20261217003800`, `20261218003850`.
- Governance: `docs/decisions/0001-open-decisions.md` (register) and `CLAUDE.md` §20.

**Date:** 2026-12-18

**Read-only statement.** I did not write the specification. Its resolution table (lines 74–96) and the revision-4 commit message are treated as claims, not evidence. I compared the actual revision-4 passages (`git diff c0bd59c 7a8267c`) with the revision-3 findings and with the source at `39e04be`. Nothing was executed except `git` read commands. No file other than this report was created or changed, and nothing was committed.

---

## 1. Verdict summary

**APPROVE WITH CONDITIONS.**

- All eight conditions of the revision-3 review (N-01 to N-08) are resolved in substance: **8 PASS**, none PARTIAL or FAIL.
- **N-01 (Medium) is closed.** I could find no combination of `has_more`, fetched line count and id consistency that marks a truncated invoice complete **and** lets it become regular (§3.1). One structural property makes this robust: with the embedded `has_more = true` and at least one embedded line, a "complete" paginated list always has at least two lines, so rule 5 can never return regular.
- No approved decision was changed (§5).
- There are **three new Low findings** (R4-01 to R4-03). All three are in the test or error text, not in the design:
  - one ledger column is missing from the O-T6 list;
  - "nothing written" is imprecise for a Stripe error during line completion, which runs after the observation's writes;
  - one O-T6 "unchanged from the fixture" clause is wrong for first-sight invoices.

  There are also five Informational items (R4-04 to R4-08).
- None of the new findings affects classification safety, allowance safety, locking or the request-count criterion.

| Finding | Severity (rev. 3 review) | Status | Main sections checked |
|---|---|---|---|
| N-01 Pagination completeness | Medium | **PASS** | §5.2, §5.4, §12.5 steps 2–5, §12.5 "Fake Stripe", §13 O-T5, O-T6, §18 item 6 |
| N-02 Duplicate-subscription accounting | Low | **PASS** | §0, §1.1 row 3a, §13 O-T7, Appendix A |
| N-03 Optional requests | Low | **PASS** | Appendix A (optional table), §13 O-T7, §18 item 4 |
| N-04 §12.3 error rows | Low | **PASS** (Informational residual R4-07) | §12.3 paid and failed tables, "Sources" |
| N-05 O-T6 compared state | Low | **PASS** (Low residual R4-01, R4-03) | §13 O-T6 "Compared after each scenario" |
| N-06 Reference identity | Low | **PASS** (Informational residual R4-06) | §13 O-T6 "Pin and identity checks" |
| N-07 Numeric clamp | Low | **PASS** (Informational note R4-08) | §4.1.1 classes A and W, §4.3 step 7, §13 O-T11, O-T6 generator |
| N-08 Long-invoice workload | Low | **PASS** | §6.4, §13 O-T9(d), §14.1 |

---

## 2. Scope

**In scope:** the findings N-01 to N-08 and the editorial items N-09 to N-14, the governance statements, and consistency between the specification, the register and CLAUDE.md.

**Out of scope:** a general audit of Stage 7.4b, and reopening matters that earlier reviews resolved. Matters closed by the revision-2 or revision-3 reviews are reopened only where a specific technical reason is given.

`git show --stat 7a8267c` shows that only three Markdown files changed:
- `CLAUDE.md` (+1 line);
- `docs/decisions/0001-open-decisions.md` (1 line changed);
- the specification (+121 / −54).

No code, SQL, migration, test, workflow or configuration file changed.

---

## 3. Detailed assessment of N-01 to N-08

### 3.1 N-01 — Pagination completeness and fail-closed behaviour — PASS

**The rule as written** (§12.5 step 3, lines 957–958). Let `E` be the embedded lines (`e` of them, `has_more = true`) and `O` the obtained lines (`o` of them).
- **Complete** only if all three hold:
  - paging stopped at (a), a page with `has_more = false`;
  - `o > e`;
  - the first `e` ids of `O` equal the ids of `E` in order.
- **Otherwise incomplete.** The lines used are `O` if `o > e` with the prefix matching, otherwise `E`.

**Requirement-by-requirement check:**

| Requirement | Where | Result |
|---|---|---|
| `has_more = true` needs `o > e` **and** an exact ordered prefix | §12.5 step 3, "Complete" | Met. The comparison is of ids, in order, over the first `e` positions |
| Shorter and equal-length listings are incomplete even if the ids match | §12.5 step 3; table P-1, P-2 | Met: both give "incomplete, `E`" |
| The lines used for every incomplete outcome are unambiguous | §12.5 step 3 "Otherwise incomplete"; §5.2 input domain; §5.4 last bullet | Met. There are only two outcomes: `O` (consistent and longer, for example at bound (b)) or `E` (everything else, including empty, short, equal-length and inconsistent listings). §5.2 and §5.4 refer back to step 3 |
| The lines used are safe | §5.1 rule 5; §5.4 | Met. `lines_complete = false` forces non-regular whichever lines are used |
| P-1 to P-5 cover the cases | §12.5 table; fake fault modes; O-T5 "always included"; §18 item 6 | Met. The table covers short, equal, longer-consistent, empty-first-page and longer-inconsistent listings. The guards (b) to (f) are separately in the fake and the O-T5 `has_more` dimension |
| Incomplete data is never regular and grants nothing | §5.1 rule 5 (`n <> 1 or not complete`), §5.4, §12.5 "What `lines_complete = false` means", §18 item 6 | Met |
| A Stripe error means unavailable data: 500, retry, no classification | §12.5 step 5, "Incomplete versus unavailable", §7.2 | Met as to classification and the invoice write. See R4-02 on the wording "nothing written" |
| Page bound, repeated cursor, repeated id, empty page and oversized page fail closed | §12.5 step 2 (b)–(f) | Met |

**Search for a combination that still marks a truncated invoice complete.** I tried each of these:

1. **Paging stopped at the page bound, but the true listing is longer.** (b) applies, so the list is incomplete. The lines used are `O`, the 1,000 obtained lines, so the result is never regular. Safe.
2. **The last page obtained has `has_more = true`.** This is only possible at (b) or (c), and both give incomplete. Safe.
3. **Embedded `has_more = false`, but Stripe holds more lines.** The client trusts Stripe's own `has_more`, exactly as today. This is not a truncation the client can detect, and it is outside the pagination guard's purpose. Acceptable and unchanged.
4. **A short or equal listing (`o ≤ e`) with matching ids.** P-1 and P-2 give incomplete with `E`. This is the revision-3 defect, and it is now closed.
5. **A long listing (`o > e`) whose prefix differs.** P-5 gives incomplete with `E`. Safe.
6. **A long consistent listing that ends at (a).** It is complete with `o ≥ e + 1 ≥ 2` lines, so rule 5 gives `multiple_or_missing_lines` (or proration or change pending). It can never be regular.

   **Structural consequence.** With `e ≥ 1`, *no* paginated invoice can be regular. Regularity can only come from an invoice whose embedded list has `has_more = false`, as today. Any residual ambiguity in the pagination text therefore cannot grant an allowance or move `paid_through`.
7. **A final page with `has_more = false` that is also oversized (f), or repeats a line id (e).** "Stop at the first of" does not say which condition wins when (a) and (e) or (f) occur on the same page. §18 item 6 says each guard gives `lines_complete = false`, which implies the guards win. Either way `o > e ≥ 1`, so there is no regularity impact. This is Informational, R4-04.
8. **An embedded page with `e = 0` and `has_more = true`.** This is outside Stripe's model: the embedded list always carries the first lines. The rule accepts a one-line listing as complete, which could then be regular. It is reachable only with a fake embedded limit of 0. O-T6 forbids limits below 2, but O-T5 does not state a minimum. Informational, R4-05.

**O-T6 consistency.**
- With `embeddedLineLimit ≥ 2` (line 1080), the cases P-1, P-2, P-4 and P-5 use `E` in N.
- R (3850) classifies the same `E`, which has two or more lines, as non-regular.
- The statement that "N and R must be identical" for those cases is therefore correct.

**Conclusion.** N-01 is resolved. The absolute claim "no case of incomplete, truncated, inconsistent or bounded data can produce a regular class" is now true as written.

### 3.2 N-02 — Duplicate-subscription accounting — PASS

**Traced at `39e04be`.**
1. `observeSubscription` reaches the duplicate check after `retrieveSubscription` (Stripe), `org_for_stripe_customer` (`orgForCustomer`, line 178, one request) and C-1 (line 448, one request).
2. It returns `none(review(DUPLICATE_SUBSCRIPTION, org))` with `terms: null` (lines 437, 462).
3. `applyInvoicePaid` and `applyInvoiceFailed` return at `if (!o.terms) return o.outcome` (lines 685, 776). That is before the invoice-level `alertReview` (688, 778) and before C-2.
4. `handleStripeWebhook` then calls the handler-level `alertReview` (line 97). It queues `billing_review_alert` and, because `reason === DUPLICATE_SUBSCRIPTION` and the organisation is set, `duplicate_subscription` (lines 114–123). Each `queueBillingEmail` is one `enqueue_job` request (`emails.ts:43`).

The count is begin, org, C-1, two `enqueue_job`, finish = **6**. O-1 changes nothing before `o.terms` is checked, so the count is **6 with O-1** as well. The specification (Appendix A, "Handler-level case"; §0 last bullet; O-T7) states exactly this.

**`TERMS_CHANGED`.**
- The only observation outcome that is `needs_review` **and** carries terms is `review(TERMS_CHANGED)` with `reviewRecorded: true` and `held: true` (lines 527–531). The `in_transition` and `synced` outcomes are `processed`.
- §1.1 row 3a and the first row of Appendix A describe it as the only reachable invoice-level observation alert: one `enqueue_job`, because the reason is not the duplicate text.
- The invoice is then `change_pending` or `proration`, never regular.

**Confusion with the handler alert.** The two alerts cannot be confused.
- The invoice-level alert uses `objectId = subId` and depends on the observation.
- The handler-level alert uses the invoice id and depends on the invoice outcome.

O-T7's "+1 on both paths; the paid invoice is then non-standard" correctly means the baseline non-standard count plus one.

### 3.3 N-03 — Optional requests — PASS

Each Appendix A optional row was checked against `webhook.ts` at `39e04be`:

| Row | Source | Verified |
|---|---|---|
| Observation alert | 688, 778; condition 527–530 | ✓ |
| `subscription_ended` | 515–516 (`sub.status === 'canceled'`) | ✓, one `enqueue_job` |
| `cancellation_scheduled` | 517–525 (`cancel_at_period_end` or `cancel_at !== null`) | ✓, one `enqueue_job` |
| `withdraw_plan_change` | 504–510 (an open request whose schedule is detached before the boundary) | ✓, one request |
| Release job | 511, `enqueueScheduleRelease` (420–428, one `enqueue_job`), only when `withdrawn` | ✓ |
| `CHANGE_PENDING` retry | 698 and 730–734 | ✓; 0 under O-1, because the check is inside the single call |

`releasedScheduleEvidence` (401–417) is a Stripe call only and is correctly not counted.

**The O-T7 fixtures are deterministic** for the 8 and 7 criterion:
- active, not cancelled and not set to cancel, which excludes both observation e-mails;
- no open request, which excludes the withdrawal, its release job and any deferral;
- observation `synced`, which excludes the observation alert and any duplicate.

"First sight and renewal" gives `subscription_create` and `subscription_cycle`, so the e-mail request is present, as the count of 8 assumes. Each optional request has its own counted case.

**Counts re-traced:**
- 9 → 8 and 8 → 7 (regular paid and failed);
- 9 + k (+1) → 8 and 8 + k (+1) → 7 (non-standard);
- 6 → 6 (deferred);
- 5 → 5 (`in_transition`);
- reconciliation 7 → 6, 8 + k → 7, 6 + k → 5 (`tally`, lines 919–946).

All of these match the specification.

### 3.4 N-04 — §12.3 error mapping — PASS

**Unknown product key.**
- `UNKNOWN_PRODUCT` is raised only by `record_invoice_paid` (`3800:1147`).
- `record_invoice_non_standard` falls back to `coalesce(v_product, s.credit_product_id)` (`3800:1197–1204`).

The row now reads "regular path only" and explains the fallback. ✓

**Another organisation's payment row.**
- `app.upsert_payment` raises `FORBIDDEN: payment belongs to another organisation` (42501; `0600:309–310`).
- It is called by `record_invoice_paid` (`3800:1152`) and `record_payment_failed` (`3800:1268`).
- `record_invoice_non_standard` raises the same text itself (`3800:1209`), and also through `upsert_payment` (`3800:1229`).

Separate rows now exist for the regular paid, non-standard and failed paths, with the correct prefixes. ✓

**Missing subscription or terms.**
- `subscription_terms_for_invoice` returns null when the subscription is absent (`3800:318–321`).
- `invoiceContext` then uses `c.terms ?? fallback` (`webhook.ts:656`) and continues, and the write raises `NOT_FOUND` (`3800:1131`).

The corrected row says this and marks it unreachable. ✓

**Rows reached only by a direct call.**
- On the webhook and reconciliation paths, `observe_subscription` raises the subscription `FORBIDDEN` first (`3800:992–993`).
- Both tables mark the C-2 and O-1 subscription `FORBIDDEN` rows "reached only by a direct call". ✓

**Mapping rule.** The rule strips the exact `rpc` prefix and then matches by prefix, never by substring (lines 875–882). That is consistent with:
- `rpc` (`webhook.ts:60–64`);
- the new P0001 texts (`MULTIPLE_OPEN_REQUESTS:`, `PLAN_CHANGE_IN_TRANSITION:`);
- the "prefix only" rows.

The `FORBIDDEN` texts start with `FORBIDDEN:` and are never remapped. ✓

**Sources line.** Every cited line holds the stated text:
- `3800:1131`, `1138`, `1147`, `1183`, `1186`, `1192`, `1209`;
- `0600:28`, `0600:309–310`;
- `3850:106`;
- `3800:323`;
- `webhook.ts:389`, `672`, `684`, `775`. ✓

The residual is Informational and concerns only unreachable rows (R4-07).

### 3.5 N-05 — O-T6 compared state — PASS (Low residuals)

**Added and correct.**
- **Ledger:** `credit_transactions`, with `idempotency_key`, `stripe_object_id`, `payment_id` and `allowance_id` (table at `0400`).
- **Lots:** named as `credit_grants` (`3100:295`).
- **Other compared tables:** `subscription_allowances`, `credit_balances`, `subscriptions` (`paid_through` and status), `audit_logs`, `jobs` (payload byte for byte), `payments` (including clamped amounts) and `stripe_events.error`.
- **Tables O-1 must not write:** `subscription_terms` (`3800:219`), `plan_change_requests` (`3800:84`), `subscription_changes` (`3700:92`) and `subscription_change_resolutions` (`3700:118`). All names exist. `record_billing_review` writes only `audit_logs` (`1700:487–498`), which is compared.

**Residual 1, R4-01 (Low).** The governing rule is "every column except `id` and `created_at`", but the explicit list that follows omits `grant_id`.
- `3100:449` added this column.
- The lot triggers set it on every new ledger row (`3100:560–567`, `670–674`).
- `grant_id` is the ledger row's link to its lot. An implementer coding the explicit list would not compare it.

**Residual 2, R4-03 (Low).** Requiring the four tables to be identical in R and N is the sufficient and correct check. The added clause "in scenarios without a subscription event, unchanged from the fixture" is not right for invoice-only scenarios:
- An invoice event observes the subscription.
- On first sight, `observe_subscription` inserts the `initial` `subscription_terms` row (`3800:985–987`).
- A `TERMS_CHANGED` observation inserts `subscription_changes`.
- A withdrawal writes `plan_change_requests`.

So the clause either fails in valid scenarios or is vacuous.

### 3.6 N-06 — Reference implementation identity — PASS (Informational residual)

**Names checked at `39e04be`.** All exist with the stated kind:

| Group | Names |
|---|---|
| Copied | `rpc` 60, `processed` 54, `review` 49, `NO_EVENT` 45, `linePrice` 576, `isProration` 578, `invoiceSubscriptionId` 541, `singleOpen` 388, `invoiceContext` 639, `deferIfAwaitingAcceptance` 667, `billedProductKey` 622, `applyInvoicePaid` 676, `applyInvoiceFailed` 769, `alertReview` 114, `DUPLICATE_SUBSCRIPTION` 126, `tally` 919, `DEFERRAL_WINDOW_MS` 660; types `OpenPlanChange` 358, `InvoiceContext` 379, `InvoiceLine` 574; the `SupabaseClient` type import (line 18) |
| Imported | `observeSubscription` 432, `paymentJsonFromInvoice` 545, `classifyInvoice` 599, `dispatch` 128; types `Outcome`, `EventContext`, `StoredTerms`, `WebhookDeps` (all exported); `queueBillingEmail` (`emails.ts:37`); `idOf`, `isoFromUnix` (`stripe.ts:149–153`) |

**Closure of module-private code.**
- The private helpers that the imported exports call are not in any permitted list, so they must stay byte-identical:
  - in `webhook.ts`: `orgForCustomer` 176, `metadataOrg` 181, `TERMINAL` 329, `unixOfIso` 393, `releasedScheduleEvidence` 401, `enqueueScheduleRelease` 420, `TERMS_CHANGED` 430;
  - in `stripe.ts`: `LIST_LIMIT`, `LIST_MAX_PAGES`.
- `rpc` cannot change, so error mapping cannot be put into the shared helper. This closes the revision-3 hole.

**Imports.**
- `webhook.ts` imports only `./emails`, `@supabase/supabase-js` (a type) and `./stripe`.
- `stripe.ts` imports only `stripe`.
- `emails.ts` imports `@/lib/jobs/errors`, `@/lib/jobs/faults`, `@/lib/email/templates` and `@/lib/email/transport`. These, with their own `lib/` imports, are covered as whole files (rule 3).

The full `lib/` closure of the reference path is therefore covered.

**Permitted lists.** They are closed and explicit:
- **Change:** `applyInvoicePaid`, `applyInvoiceFailed`, `StripeApi`, `createStripeApi`.
- **Removal:** `invoiceContext`, `deferIfAwaitingAcceptance`, `billedProductKey`, `InvoiceContext`, `DEFERRAL_WINDOW_MS`. The reference copies each of these, so it does not depend on whether they remain.
- **Addition:** only new names. Rule 4 says the lists are not edited to make the test pass.

**Does the check prevent unrelated changes from invalidating the comparison?** Yes, for every declaration and import.
- Changes to `createStripeApi` cannot affect R, because O-T6 runs against the fake Stripe API in both R and N.
- **One gap in wording (R4-06, Informational).** The described parse extracts "declarations and import statements". Rule 4 ("any other difference" fails) implies that other top-level statements are compared too, but the method does not say so. Examples are a top-level expression statement that mutates `TERMINAL`, an `export { … }` list, a re-export, a new side-effect import or `export default`. State it explicitly.

### 3.7 N-07 — Numeric clamp — PASS

**§4.3 step 7.** Each amount is replaced by `to_jsonb(greatest((p_payment->>key)::numeric, 0))`. The clamp is in `numeric`, with no rounding or cast. Integer conversion stays in `app.upsert_payment` (`0600:290–292`, `::int`).

| Input (JSON number, as `JSON.stringify` emits it) | Today: `Math.max(x, 0)` then `::int` | O-1: `greatest(x::numeric, 0)` then `::int` | Equal |
|---|---|---|---|
| −0.5 (negative fraction) | 0, recorded | 0, recorded | ✓ |
| −5 (negative integer) | 0 | 0 | ✓ |
| 0 | 0 | 0 | ✓ |
| −0 | `Math.max(-0, 0)` = +0, serialised `0` | SQL `numeric` has no −0, so 0 | ✓ |
| 0.5 (positive fraction) | 0.5, then 22P02 at `::int` (W1) | 0.5, then 22P02 at `::int` with the same message text | ✓ |
| 1e21 | 22003 (W2) | 22003 | ✓ |
| null or absent (unreachable; `?? 0`) | `Math.max(null, 0)` = 0 | `greatest(null, 0)` = 0, because `greatest` ignores nulls | ✓ |

**W1** now excludes negative non-integers on the non-standard path (§4.1.1). Class A includes them. Both statements are accurate.

**Tests.**
- **O-T11:** the "A, clamp" case (−0.5 recorded as 0, identical to 3850), and W1 for a positive non-integer on the non-standard path and any non-integer on the regular and failed paths.
- **O-T6:** the generator's "Payment amounts (write level)" dimension (10 % negative non-integers), and `payments` amounts including the clamped amounts.

**Note (R4-08, Informational).** The equivalence holds for every JSON number and for null. It differs only for non-number JSON values. For example, a string `"abc"` or `""` becomes `NaN` and then `null` (recorded as 0 today) but raises 22P02 in SQL; a boolean behaves the same way. `paymentJsonFromInvoice` produces numbers because Stripe types them as numbers, not because of `?? 0`, which replaces only null and undefined. These values are class D (unreachable). A sentence there would make the claim exact.

### 3.8 N-08 — Long-invoice workload — PASS

**§6.4 now says the case is new under O-1.** That is correct.
- Today the client sees only the embedded page (default 10 lines).
- So today's worst case is about 20 lookups: up to 10 in C-2's loop (`3850:110–117`), without the lock, and up to 10 `billedProductKey` requests (`webhook.ts:622–630`).

**The O-T9(d) fixture forces the stated workload.** It has 10 pages of 100 lines, distinct non-empty prices that belong to no `plan_` product, amounts ≥ 0 and no proration.
- C-2's loop skips only null or empty prices and stops only at a `plan_` match. With none, it calls `product_for_stripe_price` for all 1,000 lines.
- `app.billed_product_key` skips null prices and negative amounts. With neither present, it calls the function for all 1,000 lines.
- The list is complete (`o = 1000 > e`) with `n ≠ 1`, so the invoice is non-standard and `app.billed_product_key` runs (§4.3 step 7).
- That gives about 2,000 indexed lookups under the balance and subscription locks.

**What is reported.** The public function's execution time, the time the balance lock is held, and the wait of a concurrent operation of the same organisation started while the lock is held.

**Informational status.** No threshold is approved, the result goes to the owner, and "D-R3-4 does not apply". §14.1 (D-R3-4) is unchanged in the diff, and §6.4 states that no guarantee is relaxed. No threshold is introduced or altered.

**Minor wording point (folded into R4-07).** §18 item 5 requires O-T8 to O-T13 to "pass". For O-T9(d), "pass" can only mean "measured and reported", which is consistent with its informational status.

---

## 4. N-09 to N-14 (brief)

| Item | Result |
|---|---|
| N-09 W4 wording | Corrected. §4.1.1 W4 now distinguishes a negative total (only possible with `stripe_tax`) from a negative subtotal or tax (possible with either tax mode) |
| N-10 Citations | Corrected: rule 7 is cited at `webhook.ts:616` (§4.1), and `applyInvoiceFailed` at 769–797 (§1.2). No stale `:615` or `769–800` remains |
| N-11 Variable notation | Corrected: `v_terms` and `v_sub` are declared without initialisers and assigned in step 3 (§4.3) |
| N-12 String-equality edges | Noted under class D (§4.1.1) |
| N-13 Tense; register | "must prove" in §5.2 and §11.3. The register's O1-D10 bullet has been rewritten as a review history |
| N-14 Inactive plan prices | Added to the O-T5 generator at 5 %. The stored price drops to 45 %, so the line-price distribution still sums to 100 % |

---

## 5. Governance and consistency

| Item | Status | Evidence |
|---|---|---|
| O1-D0 to O1-D6, O1-D8, O1-D9, O1-D11 | Unchanged and approved as recorded | Spec §17.1 is not in the revision-4 diff. The register's O-1 table (lines 440–449) is unchanged; the only register change is the O1-D10 bullet |
| Exact currency equivalence (DV-1 rejected) | Still required | §4.1 (now cites `webhook.ts:616`), §5.1 rule 7, §5.2 "No deviation … must prove", §17.3 note, register DV-1 table |
| D-R3-4 | Unchanged | §14.1 is not in the diff: both limits, every round and pooled, no discards and no re-runs. §6.4 and O-T9(d) say that D-R3-4 does not apply to the informational long-invoice result and is not changed |
| O1-D7, O1-D10 | Not approved | Spec status block and §17.2. Register: O1-D10 "**Not approved.**" plus the review history. CLAUDE.md last line |
| U-3, U-4, U-6, O-4, F-13, F-14 | Open and separate | Spec §17.3 and §19 unchanged. Register unchanged. CLAUDE.md last line |
| Authorisation | None given | Status block ("Not authorised: implementation (O1-D10) and the measurement checkout (O1-D7)"), §19 (no Stripe operation, hosted database, deployment, e-mail, AI call or benchmark), §18 item 11 |
| Switches | Off | Unchanged (§0, §11, §18 item 11) |
| Consistency across specification, register and CLAUDE.md | Consistent | All three state: revision 4 addresses N-01 to N-08; a focused check is required; O1-D7 and O1-D10 are not approved; Stage 7.4b NOT ACCEPTED; production not authorised |
| Files changed by `7a8267c` | Markdown only | `git show --stat` |

**Trivial pre-existing wording difference.** The register's O1-D10 scope omits "the fake", which the specification's §17.2 includes. It has no effect.

**Owner decisions.** I can verify only that the owner decisions are recorded consistently, not that the owner personally made them.

---

## 6. New findings

There are no Critical, High or Medium findings.

### R4-01 — Low — The O-T6 ledger list omits `credit_transactions.grant_id` (§13 O-T6, line 1084)

**The problem.** The rule says "every column except `id` and `created_at`", but the explicit list that follows omits `grant_id`.
- That column was added by `3100:449` (`references public.credit_grants`).
- The lot triggers fill it on every new ledger row (`3100:560–567`, `670–674`).
- It is the ledger row's link to its lot. A subscription allocation written by `ensure_allowance_locked` carries it.

**Correction.** Add `grant_id` to the list, mapped like the other ids. Alternatively, state that the list is illustrative and the rule governs.

### R4-02 — Low — "Nothing written" for a Stripe error during line completion is imprecise (§7.2 row 2, §12.5 step 5, §18 item 6; interaction with O-T6)

**Where line completion runs.** It runs **after** `observeSubscription` and the observation alert (§12.1 step 1–2). By then `observe_subscription` has already committed its writes:
- it always updates `subscriptions` and calls `ensure_allowance_locked` (`3800`, inside `observe_subscription`);
- it may write a change record or withdraw a request;
- the optional e-mails may already be queued.

**Why the comparison is wrong.** The specification equates a line-completion error with "a `retrieveInvoice` error today" and says "nothing is written". But `retrieveInvoice` runs **before** the observation (`webhook.ts:677` versus 683). The accurate comparison is a C-2 failure or a deferral today. What is true is that no invoice classification, payment, allowance or `paid_through` change results.

**Consequences.**
- As worded, §18 item 6 ("a Stripe error writes nothing") would fail against a correct implementation if tested with a database snapshot.
- O-T6 does not list a page-level Stripe error as an expected R and N difference. R never pages, so it would record the invoice while N returns 500. Such a scenario must either be excluded from O-T6 or listed as an expected difference.

**Correction.** Scope the statements to "no invoice-derived write; the observation's own idempotent writes are unaffected", as for a deferral. Either exclude page-error faults from O-T6 or list them as an expected difference. Moving line completion before the observation would also achieve this, but that is a design choice for the author, not a requirement of this review.

### R4-03 — Low — The O-T6 "unchanged from the fixture" clause is wrong for invoice-only scenarios (§13 O-T6, line 1091)

**The problem.** Every invoice event observes the subscription, so invoice-only scenarios do write these tables:
- on first sight, `observe_subscription` inserts the `initial` `subscription_terms` row (`3800:985–987`);
- `TERMS_CHANGED` inserts `subscription_changes`;
- a detached schedule leads to `withdraw_plan_change`, which updates `plan_change_requests`.

The clause "in scenarios without a subscription event, unchanged from the fixture" therefore either fails in valid scenarios or is vacuous.

**Why this is enough.** Requiring the four tables to be identical in R and N already proves that O-1 writes none of them, because R and N share the observation code.

**Correction.** Keep the R = N equality. Either drop the clause or scope it to scenarios with a pre-synced subscription, observation `synced` and no open request.

### R4-04 — Informational — Precedence of (a) over (e) and (f) on the same page (§12.5 step 2)

A final page with `has_more = false` may also repeat a line id (e) or hold more than 100 lines (f). "Stop at the first of" does not say which wins. §18 item 6 implies the guards win.

There is no regularity impact, because `o > e ≥ 1` (§3.1 item 7). State that the guards (e) and (f) take precedence over (a), so that O-T5 is deterministic.

### R4-05 — Informational — Embedded page with zero lines and `has_more = true` (§12.5 step 3)

With `e = 0`, a one-line listing is "complete" and can be regular. This is outside Stripe's model and is reachable only with a fake embedded limit of 0. O-T6 forbids limits below 2, but the fake and O-T5 state no minimum.

**Correction.** Either require `e ≥ 1` in the fake, or treat `e = 0` with `has_more = true` as incomplete (fail closed).

### R4-06 — Informational — Declaration-level check: name every top-level statement kind (§13 O-T6, rule 2)

The method parses "declarations and import statements". Rule 4's "any other difference" implies that other top-level statements are compared as well. State explicitly that every top-level statement is part of the comparison, for example:
- expression statements;
- `export { … }` lists and re-exports;
- `export default`;
- new or side-effect imports.

Without that, a top-level mutation of an unchanged declaration (for example `TERMINAL`) cannot slip past an implementation of the parse as described.

### R4-07 — Informational — Editorial residues

- **§5.4, first bullet.** The list of reasons for `lines_complete = false` omits the oversized page (f) and the new "listing not longer than the embedded page" rule (P-1, P-2). §12.5 is normative, so this has no effect on behaviour.
- **§12.3, paid table.** The "Subscription not stored" and "No credit balance row" rows give only the `record_invoice_paid:` prefix. For a non-standard invoice the text would carry `record_invoice_non_standard:` (`3800:1188`, `1192`). Both rows are unreachable and "prefix only", so this has no effect.
- **Appendix A.** It names "unattributable subscription, unexpected items" as reviews that stop before C-1. The "price is not one of our plans" review stops **after** C-1 (`webhook.ts:457`): begin, org, C-1, alert, finish = 5, identical in both.
- **§18 item 5.** "Pass" for O-T9(d) means measured and reported (§3.8).

### R4-08 — Informational — Clamp equivalence domain (§4.1.1 class D, §4.3 step 7)

`greatest(x::numeric, 0)` equals `Math.max(x, 0)` for every JSON number and for null. It differs only for non-number JSON values (strings, booleans), which are unreachable because Stripe types the amounts as numbers. The phrase "always JSON numbers (`paymentJsonFromInvoice` applies `?? 0`)" should rest on Stripe's typing (class D), because `?? 0` replaces only null and undefined.

---

## 7. Conditions before O1-D10 is considered

These are documentation-only corrections within the approved design. A further full independent review is **not** needed. An author's correction, with a note in the revision table, is enough, and the owner may check it against this list.

1. **R4-01:** add `grant_id` to the O-T6 `credit_transactions` column list, or state that the rule governs.
2. **R4-02:** scope "nothing written" for line-completion errors to invoice-derived writes (§7.2, §12.5 step 5, §18 item 6). Exclude page-error faults from O-T6, or list them as an expected difference.
3. **R4-03:** correct or drop the "unchanged from the fixture" clause in O-T6. Keep the R = N equality.
4. **R4-04 to R4-08** are recommended but not blocking.

**Unchanged from earlier reviews:**
- O1-D10 is an owner decision.
- O1-D7 needs its own authorisation before any Option B measurement.
- O-4 must be settled before formal measurement.

---

## 8. Suitability as the technical baseline for O1-D10

All eight revision-3 conditions (N-01 to N-08) pass.

**Revision 4 is suitable to become the technical specification baseline for a separate owner decision on O1-D10.** This is subject to the three Low documentation corrections in §7 (R4-01 to R4-03). The owner may either require them before the decision or attach them as conditions of the decision. None of them changes the design, the request-count criterion, D-R3-4 or any approved decision.

**Approving this specification is not implementation authorisation.**
- O1-D10 remains **not approved**, and O1-D7 remains **not approved**.
- This review authorises no implementation, migration, test, benchmark, checkout, Stripe operation, hosted database operation or deployment.
- Stage 7.4b remains **NOT ACCEPTED**, and production remains **not authorised**.

---

## 9. Method and limits

**What was done.**
- Read with `git show`, `git diff` and `git log` only: the specification at `7a8267c`, the diff from `c0bd59c`, the revision-3 review, the register, CLAUDE.md, and the source files and migrations at `39e04be`.
- No checkout or worktree was created.

**What was not done.**
- No code, SQL or test was run.
- No database, Supabase, Stripe, benchmark, `npm` or deployment operation was performed.
- No existing file was modified. This report is the only new file, and it is not committed.
- No owner decision was changed or treated as approved.

O-1 REVISION 4 — FOCUSED INDEPENDENT REVIEW COMPLETE — VERDICT: APPROVE WITH CONDITIONS — O1-D10 NOT APPROVED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
