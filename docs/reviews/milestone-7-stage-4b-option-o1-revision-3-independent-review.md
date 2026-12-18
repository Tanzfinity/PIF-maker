# Milestone 7 — Stage 7.4b: Option O-1 specification revision 3 — focused independent review

**Document reviewed:** `docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md`, revision 3 (commit `c0bd59c0dbb46241dae0fbda3c2c806e08974408`, branch `claude/trusting-newton-z6kose`).

**Previous reviews:** revision 1, `4a21795` (conditions C-1 to C-8); revision 2, `929d509` (findings R2-01 to R2-10).

**Implementation baseline inspected:** `39e04be`, read with `git show 39e04be:<path>` only:
- `lib/payments/webhook.ts`, `lib/payments/emails.ts`, `lib/payments/stripe.ts`, `tests/support/fake-stripe.ts`;
- migrations `20261215000100`, `0400`, `0600`, `1700`, `3300`, `3700`, `3800`, `3850`;
- the 3800 and 3850 rollbacks and `tests/migration/stage74b-read-context.test.ts`;
- Stripe typings in `node_modules/stripe` 23.3.0.

**Date:** 2026-12-18

**Reviewer's position:** I did not write the specification. Its revision history, resolution tables and author notes are treated as claims to verify, not as evidence.

---

## 1. Overall verdict

**APPROVE WITH CONDITIONS.**

Revision 3 resolves the substance of R2-01, R2-03, R2-07, R2-09 and R2-10.

**Request counts.**
- The corrected counts are right: regular paid 9 → 8, failed 8 → 7, non-standard first recording 9 + k → 8, non-standard duplicate 8 + k → 7.
- The O-1 first-recording count is **8**, not 8 + k.

**Currency rule.** It is now exactly equivalent to the oracle, and DV-1 is not an active exception anywhere.

**Remaining defects.** They are all in the text of the specification, not in the approved design. One is Medium:
- **N-01:** the pagination consistency check does not catch a line listing that is shorter than the embedded page. That contradicts the specification's own statement that inconsistent data can never produce a regular class.

Several Low defects remain in:
- the optional request counts (N-02, N-03);
- the error-text table (N-04);
- the O-T6 harness (N-05, N-06);
- the clamp semantics (N-07);
- the long-invoice workload and test (N-08).

None of these requires a change to the approved design (O1-D0 to O1-D11). They are corrections to make before O1-D10 is considered (§6).

This review does not authorise implementation and does not accept Stage 7.4b (§7).

---

## 2. Findings R2-01 to R2-10

| Finding | Status | Evidence (specification section; source file:line at `39e04be`) |
|---|---|---|
| **R2-01** Input classes; W-class refusals | **PASS** (residuals N-07, N-09) | **Classes.** §4.1.1 now has four classes (S, A, W, D). The claim that "every anomaly is recorded" is withdrawn (§7.4 "Permanent 500s"). §18 item 5 and O-T11 require "500, nothing written, same text after the prefix, run on both". **W1–W5 checked against the code:** <br>• **W1, W2:** `app.upsert_payment` casts each amount with `::int` (`0600:290–292`); `record_invoice_paid` and `record_invoice_non_standard` cast the total again (`3800:1157, 1221`). <br>• **W3:** `payments.currency` is `char(3)` with no check constraint (`0400:98`), so `'EURX'` and `'ESSSS'` raise 22001. I evaluated `'eßß'.toUpperCase()` with node: `'ESSSS'`, 5 characters. <br>• **W4:** the amount checks are `>= 0` (`0400:94–96`). Only the non-standard path clamps (`webhook.ts:749–753`). <br>• **W5:** `customer_country` is `char(2)` (`0400:101`). <br>**Class A.** It is accurate: an empty payment currency (`''`) fits `char(3)`, and the reason values match `payments_non_standard_reason_check` (`3700:75–84`). <br>**O-T11.** It tests real behaviour and promises to record nothing that the write functions refuse. <br>**Residuals:** W1 is not exact for a negative non-integer amount on the non-standard path (N-07), and the W4 parenthetical is too narrow (N-09) |
| **R2-02** Request counts | **PARTIAL** | **Main counts traced independently and correct** (§2 of this review): regular paid 9/8, failed 8/7, non-standard first 9 + k / **8**, duplicate 8 + k / 7, deferred 6/6, and the reconciliation table. They agree across §0, §1.1, §1.4 P-5, §8, §13 O-T7, §18 item 4 and Appendix A. Under O-1 the k lookups run inside `app.billed_product_key` within the one RPC (§4.3 step 7, §4.5). <br>**Residuals:** <br>• the "+2 duplicate-subscription notice" observation alert inside the invoice paths is unreachable (N-02); <br>• Appendix A omits other optional requests made inside `observeSubscription` (N-03) |
| **R2-03** DV-1 / exact currency equivalence | **PASS** | **Rule.** §4.1 sends `(inv.currency ?? '').toUpperCase()` to SQL, and §5.1 rule 7 compares it with `is distinct from`, with no `upper()`. The oracle is unchanged (`webhook.ts:616`). The stored side satisfies `^[A-Z]{3}$` (`0400:11`), so `terms.currency.toUpperCase()` is the identity. <br>**Cases.** All ten O-T4 case-6 expectations match the JavaScript results I evaluated (§4.2). <br>**Register.** DV-1 is recorded as rejected (register, DV-1 table), O1-D2 is marked "refined", and no text keeps DV-1 as an active exception (`grep`: §0, §5.2 and §17.3 mention it only as removed). <br>**Informational:** N-10 (citation), N-12 |
| **R2-04** Pagination | **PARTIAL** | Present in §12.5: the bounds (10 × 100); guards (a) to (f); the consistency check; the error path (500, nothing written); the incomplete-list oracle domain (§5.2); and the fake's fault modes. <br>**Not closed:** a listing that is shorter than, or as long as, the embedded page passes the consistency check and is marked complete (N-01). Which lines are used for an incomplete list that is consistent but shorter than the embedded page is not stated (N-01) |
| **R2-05** O-T6 reference | **PARTIAL** | **Correct:** <br>• the copied closure covers every module-private identifier used by the copied functions (checked line by line, §4.4); <br>• the dispatcher handles invoices only; <br>• the reference handler contains `begin_stripe_event`, the handler-level `alertReview` and `finish_stripe_event` (`webhook.ts:86–108`; `dispatch(` occurs once, line 96); <br>• the reconciliation loop is byte-identical to line 914; <br>• R and N use the same `embeddedLineLimit`. <br>**Gaps:** <br>• `SupabaseClient` is not listed among the imports. This is harmless, because `tsc` would catch it; <br>• the byte check on imported exports does not cover their module-private dependencies (N-06); <br>• the compared state omits the credit ledger (N-05); <br>• R2-05's optional suggestion (prices of inactive plan products) was not adopted (N-14) |
| **R2-06** §12.3 error texts | **PARTIAL** | **Correct:** <br>• the mapping rule (strip the exact `rpc` prefix, then match by prefix, never by substring); <br>• the deferral and multiple-request texts are preserved; <br>• the S7 text is C-2's exact text (`3850:106`); <br>• the failed-path `NOT_FOUND` rows. <br>**Wrong or missing** (N-04): <br>• `record_invoice_non_standard: UNKNOWN_PRODUCT` does not exist (`3800:1169–1244` raises none); <br>• the `FORBIDDEN: payment belongs to another organisation` raised by `upsert_payment` (`0600:309–310`) is missing for the regular paid and the failed paths; <br>• "then the client stops" is wrong: the client falls back to the observation's terms (`webhook.ts:656`) |
| **R2-07** S4 null line end | **PASS** | **Today:** C-2 checks only the line starts (`3850:105`), so a null end is classified and recorded. `record_invoice_paid` sets `paid_through = greatest(coalesce(paid_through, null), null)` and leaves it unchanged (`3800:1160–1162`). The e-mail schema accepts a null `period_end` (`emails.ts`, `period_end: z.string().nullable().optional()`). **O-1** refuses it (S4). **Unreachable:** `InvoiceLineItem.Period.start` and `.end` are non-nullable `number` (`node_modules/stripe/cjs/resources/InvoiceLineItems.d.ts:107–116`) |
| **R2-08** Long invoices | **PARTIAL** | **Correct:** about 2,000 lookups (§6.4) = C-2's loop (`3850:110–117`, at most one per priced line until the first `plan_` match) plus `app.billed_product_key` (one per priced line with amount ≥ 0). `product_for_stripe_price` is a unique-key lookup (`1700:74–78`, `credit_products.stripe_price_id unique`, `0400:13`). <br>**Misleading:** "Today the same lookups run" — today only the embedded page (10 lines by default) is examined, so the worst case is about 20. <br>**Under-specified:** O-T9(d) does not fix the line prices and amounts that produce the workload, and it has no threshold (N-08) |
| **R2-09** Helper argument | **PASS** | The helper is `(uuid, text, jsonb, jsonb)` in §3, §4.2, §11.1 and the diagram (§2). The invoice id is checked by each public function (§4.3 step 2, §4.4 step 2; S1) |
| **R2-10** Editorial | **PASS** (residual N-11) | `v_ctx`, `v_terms`, `v_sub` (uuid cast), `v_cls` and `v_res` are defined (§4.3). The "shared textually" sentence is withdrawn. Signatures, arguments and return objects agree across §4.3, §4.4, §4.6, §11.1 and §12.1–§12.2. The declaration notation for `v_terms` and `v_sub` is ambiguous (N-11) |

---

## 3. New findings

Labels: **VD** verified defect · **AMB** ambiguity · **UNV** unverified claim · **REC** recommendation.

### N-01 — Medium — VD — Pagination consistency check misses a short listing (§12.5 step 3, §5.4)

**What the specification says.**
- §12.5 step 3 compares only the first `min(embedded, obtained)` ids.
- Line 928 states: "No case of incomplete, truncated, inconsistent or bounded data can produce a regular class."

**The failing case.**
1. Suppose the embedded page has 10 lines with `has_more = true`.
2. The listing returns one page of 1 line with `has_more = false`, and that line has the same id as embedded line 1.
3. Rule (a) marks the list complete, and the consistency check compares one id and passes.
4. The result is `lines_complete = true` with `n = 1`. If that line matches the stored terms, the invoice is **regular**: an allowance is granted and `paid_through` moves.

The same happens with any complete listing of at most `embedded` lines. A list with `has_more = true` necessarily holds more lines than the embedded page.

**Reachability.** Not with consistent Stripe data, because finalised invoice lines are immutable. But the guard exists precisely for inconsistent listings, and the specification claims fail-closed behaviour for them.

**Also unstated.** When paging stops incomplete but consistent (for example, an empty first page, guard (c)), the specification does not say whether the visible lines are the obtained lines (0 here) or the embedded lines (10). That choice changes the period and the billed product.

**Required correction.**
- When the embedded list has `has_more = true`, completeness also requires `obtained > embedded`; otherwise set `lines_complete = false`.
- State which lines are used for every incomplete outcome. For example: the longer of the embedded and the obtained lists, or always the embedded lines when fewer were obtained.
- Add both cases to the fake's fault modes, the O-T5 generator and §18 item 6.

### N-02 — Low — VD — The "+2 duplicate-subscription" observation alert is unreachable on the invoice paths (§1.1 row 3a, Appendix A, O-T7)

**What the code does.**
- `observeSubscription` returns `none(review(DUPLICATE_SUBSCRIPTION, org))` with `terms: null` (`webhook.ts:437, 462`).
- `applyInvoicePaid` and `applyInvoiceFailed` therefore return at `if (!o.terms) return o.outcome;` (`webhook.ts:685, 776`), **before** their own `alertReview` (`688, 778`).
- The duplicate-subscription notice is sent by the **handler-level** `alertReview` (`webhook.ts:97, 121–123`). That path never reaches C-2, so its count is the same today and with O-1: begin, org, C-1, two `enqueue_job`, finish = 6.
- The only observation alert that reaches the invoice-level `alertReview` is `TERMS_CHANGED` (`webhook.ts:527–530`), with `held = true`. A paid invoice is then never regular: it is `change_pending` or `proration`.

**Consequence.** O-T7 ("+2 for the duplicate-subscription notice on both paths") demands an assertion that no implementation can satisfy.

**Required correction.**
- The invoice-level observation alert is +1 and arises only from `TERMS_CHANGED`.
- The duplicate-subscription case is a separate 6/6 row at the handler level.

### N-03 — Low — VD — Appendix A omits optional requests inside `observeSubscription`

**What is missing.** Besides the review alert, `observeSubscription` can make these PostgREST requests on an invoice path:
- `queueBillingEmail('subscription_ended')` or `('cancellation_scheduled')`, one `enqueue_job` each (`webhook.ts:515–525`);
- `withdraw_plan_change`, plus `enqueue_job` for the release when the outcome is `withdrawn` (`webhook.ts:504–512`).

**Reachability.** These are realistic. For example, a `payment_failed` event processed after Stripe has cancelled the subscription, or an invoice event for a subscription set to cancel at period end.

**Effect.**
- They are identical today and with O-1, so the saving of one request is unaffected.
- But Appendix A says it "defines" the optional requests, and O-T7 asserts "exactly 8". The assertion is therefore fixture-dependent.

**Required correction.** List these requests as optional, and require O-T7 fixtures for the 8 and 7 criterion that trigger none of them, or that count them explicitly.

### N-04 — Low — VD — §12.3 rows that do not match the SQL

1. **Unknown product key row:** `record_invoice_non_standard: UNKNOWN_PRODUCT: <key>` is not raised anywhere. `record_invoice_non_standard` resolves the product with `coalesce(v_product, s.credit_product_id)` (`3800:1197–1204`) and raises no `UNKNOWN_PRODUCT`. The only paid-path source is `record_invoice_paid` (`3800:1147`).
2. **Missing rows: `FORBIDDEN: payment belongs to another organisation`.** It is raised by `app.upsert_payment` (`0600:309–310`), which is reached from:
   - `record_invoice_paid` (today `record_invoice_paid: FORBIDDEN: …`);
   - `record_payment_failed` (today `record_payment_failed: FORBIDDEN: …`).

   The paid table lists only the `record_invoice_non_standard` text, and the failed table has no such row.
3. **"Subscription not stored" (paid):** "null terms, then the client stops" is wrong. `invoiceContext` returns `c.terms ?? fallback` (`webhook.ts:656`) and processing continues to `record_invoice_paid`. The case is unreachable either way.
4. **"Another organisation's subscription" rows (informational):** on the webhook and reconciliation paths, `observe_subscription` raises `FORBIDDEN` first (`3800:993`; `webhook.ts:472`). So the C-2 and O-1 rows are reached only by direct calls (O-T11). Say so, as is done for other unreachable rows.

### N-05 — Low — VD — The O-T6 compared state omits the credit ledger

**What is written.** `ensure_allowance_locked` → `allocate_current_allowance` calls `app.write_ledger(..., 'subscription_allocation', ...)` (`3300:545–580`).

**What is missing.** The immutable ledger (`credit_transactions`) is therefore written on every regular paid invoice, but it is not in the O-T6 list (§13, "Compared after each scenario"). The list compares balances, lots and allowances, but not the ledger rows, their idempotency keys or their Stripe references.

**Recommendation.** Also add `subscription_terms`, `plan_change_requests` and `subscription_changes`, which O-1 must not write. That cheaply proves the absence of writes.

### N-06 — Low — VD (claim overstated) — The O-T6 byte checks do not prove what is claimed

§13 states that the imported exports are byte-identical between `39e04be` and the O-1 tree. That checks only the text of each export, not the module-private code it calls in the O-1 module. For example:
- `observeSubscription` calls the O-1 module's `rpc`, `singleOpen`, `orgForCustomer`, `metadataOrg`, `releasedScheduleEvidence` and `enqueueScheduleRelease` (`webhook.ts:432–532`);
- `queueBillingEmail` depends on `billingEmailPayloadSchema` and the template list.

If the O-1 change touched any of these (for example, error mapping added to the shared `rpc`), R would silently run modified code, and the byte checks would still pass.

**Required correction:** either
- extend the byte check to the transitive closure of each imported export; or
- require the O-1 diff to leave every non-invoice declaration of `webhook.ts`, `emails.ts` and `stripe.ts` byte-identical (a declaration-level diff check).

Also list the `SupabaseClient` type import.

### N-07 — Low — AMB — Clamp semantics on the non-standard path (§4.3 step 7; W1)

**Today.** `Math.max(x, 0)` is applied before the write (`webhook.ts:750–752`). A **negative non-integer** amount (for example −0.5) becomes 0, and the invoice is recorded.

**O-1.** §4.3 step 7 writes "`greatest(value, 0)`" without a type:
- If the implementation casts to `int` first, −0.5 raises 22P02 (a new refusal).
- If it uses `numeric`, the result is 0, identical to today.

W1 ("a non-integer amount … 22P02") is therefore inaccurate for this sub-case.

**Required correction:** specify the clamp in `numeric`, exactly mirroring `Math.max`. Make W1 exclude negative non-integers on the non-standard path, and add them to O-T11 and O-T6.

### N-08 — Low — AMB / REC — The long-invoice workload is new under O-1, and O-T9(d) does not pin it

**The comparison in §6.4 is misleading.** It says that "today the same lookups run partly without the lock and partly as PostgREST requests". Today the client sees only the embedded page (10 lines by default; P-7), so today's worst case is about 20 lookups. The roughly 2,000-lookup case exists only because O-1 adds pagination, and it runs entirely under the organisation's balance lock.

**The test is under-specified.** O-T9(d) says "1,000-line non-standard invoice with no `plan_` match". That is satisfied by null-priced lines, which perform no lookup at all.

**Required correction.**
- Specify 1,000 lines with distinct non-empty, non-plan prices and amounts ≥ 0, which forces the full workload.
- Report the lock hold time and the waiting time of a concurrent same-organisation operation.
- State whether any limit applies, or that the result is informational only.
- Correct the §6.4 sentence.

### N-09 — Informational — VD — W4 parenthetical (§4.1.1)

"Possible only with `stripe_tax`" is true only for a negative **total** on the regular path. A negative **subtotal** or **tax** can reach the unclamped regular path with tax mode `off`, because rule 8 compares only the total. That is still class W and still unreachable from Stripe. Reword it.

### N-10 — Informational — VD — Citation slips

- §4.1 cites rule 7 at `webhook.ts:615`. It is at **616**; line 615 is rule 6.
- §1.2 gives `applyInvoiceFailed` as lines 769–800. It ends at **797**.

### N-11 — Informational — AMB — Local-variable notation (§4.3)

`v_terms jsonb := v_ctx->'terms'` and `v_sub uuid := …` read as PL/pgSQL declaration initialisers. Those are evaluated at block entry, when `v_ctx` is still null. Step 3 says "then set", so the intent is clear, but the notation should be "declared; assigned after step 3".

### N-12 — Informational — REC — Edges of exact string equivalence

Exact equality holds because:
- the default database collation is deterministic (bytewise `texteq`);
- the JSON round trip is lossless in UTF-8.

Strings that `jsonb` cannot store (U+0000, lone surrogates) are refused at the RPC boundary. The same happens today, because the payment currency is in `p_payment`. They are unreachable from Stripe's ISO codes. Optionally mention this under class W or class D.

### N-13 — Informational — VD — Editorial and governance wording

- §5.2 ("the ten currency cases … prove it") and §11.3 ("O-T2 proves it") are present tense for tests that do not exist. The status block correctly says nothing has been tested; use "must prove".
- In the register, the O1-D10 bullet still begins "It needs an independent re-review of specification revision 2 first", followed by the update. This is consistent but awkward.

### N-14 — Informational — REC — Generator coverage (R2-05 optional item)

The O-T5 generator does not include prices of **inactive** plan products:
- `product_for_stripe_price` counts only `active` products (`1700:74–78`), so C-2 skips such lines for the period selection;
- `classifyInvoice` compares raw price ids.

This is the most likely place for the period-line rule and the classifier to diverge. Add it, at about 5 %.

---

## 4. Specific assessments

### 4.1 Request-count correction, including "8 or 8 + k"

**Tracing method.** I traced the PostgREST boundaries in `39e04be`. Each `rpc()` call and each `queueBillingEmail` call is one `db.rpc` HTTP request (`webhook.ts:60–64`; `emails.ts:43`). Stripe calls are not counted.

| Path | Today (traced) | O-1 (traced against §4, §12) | Specification |
|---|---|---|---|
| `invoice.paid` regular with e-mail | begin 86, org 439, C-1 448, observe 472, C-2 648, `record_invoice_paid` 698, link 707, enqueue 720, finish 98 = **9** | C-2 and the write become one call = **8** | 9 / 8 ✓ |
| `invoice.payment_failed` | begin, org, C-1, observe, C-2 780, `record_payment_failed` 783, enqueue 790, finish = **8** | **7** | 8 / 7 ✓ |
| Non-standard paid, first recording | begin, 3, C-2, [`record_invoice_paid` → `CHANGE_PENDING` +1 only if the class was regular], **k** × `product_for_stripe_price` (754 → 626), `record_invoice_non_standard` 739, link 759, **handler** `alertReview` (97; `review(...)` at 766, one enqueue because the note is not `DUPLICATE_SUBSCRIPTION`), finish = **9 + k** (+1) | begin, 3, new function, link, handler alert, finish = **8** | 9 + k / 8 ✓ |
| Non-standard paid, duplicate | as above without the alert (`processed`, 765) = **8 + k** (+1) | **7** | 8 + k / 7 ✓ |
| Deferred | begin, 3, C-2, finish = 6 | begin, 3, new function, finish = 6 | ✓ |
| Reconciliation (from `applyInvoicePaid` to the end of `tally`) | regular 7; non-standard first 8 + k (+1) with `record_billing_review` (933) and `alertReview` (939); duplicate 6 + k (+1) | 6; 7; 5 | ✓ |

**8 or 8 + k.** **8 is correct.**
- Under O-1, `app.billed_product_key` (§4.5) is called by `record_subscription_invoice_paid` (§4.3 step 7) inside the same transaction, as plain SQL function calls. Its k `product_for_stripe_price` calls are not HTTP requests.
- The brief's "8 + k" double-counts lookups that no longer cross PostgREST. The specification says so explicitly (Appendix A, note).

**Consistency.** The counts agree across §0, §1.1, §1.4 P-5, §8, §13 O-T7, §18 item 4 and Appendix A. k is defined consistently: priced lines with amount ≥ 0, where a null amount counts as 0 (`webhook.ts:625`), up to and including the first `plan_` match.

**Residuals.** The O1-D11 criterion (8 and 7) is correct. Only the description of optional requests needs correcting (N-02, N-03).

### 4.2 Exact currency equivalence

**The data path, verified.**
- **Extraction:** `(inv.currency ?? '').toUpperCase()` goes into `p_invoice.currency` (§4.1).
- **Classifier:** `ic = p_invoice->>'currency'`, `sc = p_terms->>'currency'`; rule 7 is `ic is distinct from sc` (§5.1). No `upper()`, collation or locale function is applied.
- **Stored side:** `sc` comes from `subscription_terms_for_invoice` → `credit_products.currency` (`3800:326–328`). That column is `char(3) not null check (currency ~ '^[A-Z]{3}$')` (`0400:11`), so it has no padding and is upper-case ASCII. The oracle's `terms.currency.toUpperCase()` is therefore the identity.
- **Oracle:** `classifyInvoice` is unchanged (`webhook.ts:616`), and SQL is the sole run-time classifier (§5.2).
- **Payment currency:** it stays separate (`webhook.ts:554`, default `'gbp'`).

**The ten O-T4 case-6 cases.** Evaluated with `node -e` on pure string expressions:

| Case | JavaScript `(x ?? '').toUpperCase()` | Expected (stored) | Specification | Agrees |
|---|---|---|---|---|
| 1 `'gbp'` | `GBP` | regular (`GBP`) | regular | ✓ |
| 2 `'GBP'` | `GBP` | regular | regular | ✓ |
| 3 `'gBp'` | `GBP` | regular | regular | ✓ |
| 4 null | `''` | mismatch | mismatch | ✓ |
| 5 `''` | `''` | mismatch | mismatch | ✓ |
| 6 `'ſek'` / `'ıNR'` / `'gbр'` (Cyrillic) | `SEK` / `INR` / `GBР` (U+0420) | regular (`SEK`) / regular (`INR`) / mismatch (`GBP`) | same | ✓ |
| 7 `'ß'` / `'eßß'` | `SS` / `ESSSS` | mismatch; `'eßß'` is W3 at write level (payment currency `ESSSS`, 5 characters > `char(3)`) | same | ✓ |
| 8 `'eur'` vs `EUR` / `GBP` | `EUR` | regular / mismatch | same | ✓ |
| 9 currency and amount both wrong | — | `currency_mismatch` (rule 7 before rule 8) | same | ✓ |
| 10 null invoice currency; stored null | `''` | mismatch; stored null outside the domain (the oracle throws a TypeError; the column is `not null`) | same, with 11b SQL-only | ✓ |

**Fail-closed defence.** A null stored currency gives `currency_mismatch` in SQL, because `'' is distinct from null` and `x is distinct from null` are both true.

**Verdict.** Exact equivalence holds by construction. The ten cases are correct.

**Owner decision.** I cannot verify that the owner personally made the DV-1 decision. I verified only that it is recorded consistently in the register, §17 and CLAUDE.md.

### 4.3 Pagination safety

**Verified.**
- **Bounds:** at most 10 pages of 100 lines (§12.5 step 4), as fixed constants.
- **Cursor:** `starting_after` is the last line id of the previous page (§12.5 (d)). The loop starts with no cursor.
- **Guards:** an empty page with `has_more`, a repeated cursor, a repeated line id, an oversized page, the page bound and a mismatch with the embedded lines all give `lines_complete = false`. A repeated cursor implies a repeated line id; both stop paging. They are consistent with each other.
- **Stripe error:** propagates, giving 500, a retry, nothing written (§7.2, §12.5 step 5).
- **Classification of incomplete lists:** never regular in SQL, because rule 5 is `n <> 1 or not complete` (§5.1).
- **Oracle domain for incomplete lists:** the fixed result, with oracle agreement where two or more lines are visible. I checked that the oracle gives the same result there, because rules 3 → 4 → 5 apply to the visible lines.

**Not safe as written.** Completeness rule (a) combined with the min-length consistency check lets a short listing be complete and regular (N-01). The specification's absolute claim (line 928) is therefore not yet true.

**Incomplete-versus-error distinction.** It is correct:
- An unavailable list writes nothing and is retried.
- An incomplete list is recorded non-standard and staff review it.

**Conclusion.** Safe once N-01 is corrected and the choice of visible lines is stated.

### 4.4 O-T6 reference completeness

**Closure check.** I checked every identifier used by the copied functions in `webhook.ts`:

| Copied function | Identifiers used | Where they come from |
|---|---|---|
| `applyInvoicePaid` (676–767) | `invoiceSubscriptionId`, `processed`, `observeSubscription`, `alertReview`, `invoiceContext`, `deferIfAwaitingAcceptance`, `paymentJsonFromInvoice`, `classifyInvoice`, `rpc`, `isoFromUnix`, `queueBillingEmail`, `billedProductKey`, `review`, `NO_EVENT`, `WebhookDeps`, `EventContext`, `Outcome` | all copied or imported |
| `invoiceContext` | `StoredTerms`, `InvoiceContext`, `OpenPlanChange`, `linePrice`, `singleOpen` | all copied or imported |
| `deferIfAwaitingAcceptance` | `DEFERRAL_WINDOW_MS` | imported |
| `tally` | `rpc`, `alertReview` | copied |
| `alertReview` | `queueBillingEmail`, `DUPLICATE_SUBSCRIPTION` | imported, copied |
| `linePrice`, `isProration` | `InvoiceLine`, `idOf` | copied, imported |
| `rpc` | `SupabaseClient` | **not listed** (a type import; `tsc` would catch it) |

**Dispatcher and handler.**
- The dispatcher handles invoices only, and everything else goes to production `dispatch` (which is exported, line 128).
- The handler is a single substitution: `dispatch(` occurs once in `handleStripeWebhook`, at line 96. It includes begin, alert and finish.
- The reconciliation driver is byte-identical to line 914. It should also state that the result object is built as at line 909.
- The same `embeddedLineLimit` is used for R and N.

**Remaining weaknesses.**
- The imported-export check does not isolate the reference from O-1 changes to the private helpers those exports call (N-06).
- The compared state omits the ledger (N-05).

With N-05 and N-06 fixed, the harness is a sound differential test. Its listed expected differences (counts, the C1 race, `has_more` invoices, the "prefix only" and "new" error rows) are complete for the design as specified.

---

## 5. Governance and scope

| Item | Status | Evidence |
|---|---|---|
| O1-D0 to O1-D6, O1-D8, O1-D9, O1-D11 | Accurately recorded; spec §17.1 matches the register table word for word in substance. O1-D2 is marked as refined by the DV-1 decision in both places | register, O-1 table; spec §17.1 |
| O1-D7, O1-D10 | **Not approved** in both | register "Not approved"; spec §17.2, status block |
| U-3, U-4, U-6, O-4, F-13, F-14 | Open and separate. F-13 and F-14 are pinned by O-T12 as characterisation, not endorsement | register; spec §17.3, §19 |
| D-R3-4 | Unchanged: both limits (≤ 5 ms added p95 and ≤ 25 %), in every round and pooled; no discarding and no re-runs | spec §14.1; register |
| Authorisation | The specification authorises no implementation, benchmark or checkout | §19 (no Stripe operation, hosted database access, deployment, e-mail, AI call, benchmark or checkout), §14.2 (O1-D7 not approved) |
| Stage 7.4b | NOT ACCEPTED | status block; register; CLAUDE.md last line |
| Production | Not authorised | register; CLAUDE.md |
| Switches | `plan_changes`, `credit_rollover`, `signup_credits` stay off. Migration 3860 has pre- and postconditions on all three (§11.1, §11.2) | §0, §11, §18 item 11 |
| Implementation implied? | No. "Nothing in it has been implemented, tested or measured." The only wording issue is the present-tense "prove" (N-13) | status block, §19 |

No governance defect was found.

---

## 6. Conditions before implementation authorisation (O1-D10)

These are documentation corrections within the approved design. A short focused check of the changed passages is sufficient; a full re-review is not needed unless the design changes.

1. **N-01:** require more obtained lines than embedded lines whenever the embedded list has `has_more`; define the lines used for every incomplete outcome; add both cases to the fake, O-T5 and §18 item 6.
2. **N-02, N-03:** correct §1.1 row 3a, Appendix A and O-T7 for the observation alert (+1, `TERMS_CHANGED` only; duplicate subscription is a separate 6/6 handler row). List the observation e-mail and withdrawal requests as optional, and fix O-T7's fixtures accordingly.
3. **N-04:** correct the §12.3 tables (remove the non-existent `record_invoice_non_standard: UNKNOWN_PRODUCT`; add the `upsert_payment` `FORBIDDEN` rows for the regular paid and failed paths; fix "the client stops"; mark the subscription-`FORBIDDEN` rows as reachable only by direct call).
4. **N-05, N-06:** add `credit_transactions` (and the no-write tables) to the O-T6 compared state. Strengthen the byte-identity rule so the reference cannot silently use changed private helpers. List the `SupabaseClient` import.
5. **N-07:** specify the non-standard clamp in `numeric` (mirroring `Math.max`); adjust W1 and add the case to O-T11 and O-T6.
6. **N-08:** correct §6.4's comparison with today, and specify the O-T9(d) invoice (non-empty, non-plan prices, amounts ≥ 0) and what is reported.
7. The Informational items N-09 to N-14 are recommended but not blocking.
8. Unchanged from earlier: O1-D10 itself is an owner decision. O1-D7 (the 7.4a measurement checkout) needs its own authorisation before any Option B measurement. O-4 must be fixed before formal measurement.

---

## 7. Statement of method and limits

- This review was **read-only**. I read the specification, the decision register, CLAUDE.md, both earlier reviews and the implementation at `39e04be` using `git show` (no checkout, no worktree). I also read the Stripe library typings in `node_modules`.
- The only things executed were pure `node -e` string evaluations of `String.prototype.toUpperCase()` (§4.2). No project code was run.
- **No** implementation, code change, SQL, migration, rollback, test, benchmark, database operation, Stripe or network call, checkout, configuration or switch change was made.
- No existing file was modified. This report is the only new file.
- This review does **not** authorise implementation (O1-D10), the measurement checkout (O1-D7) or any benchmark. It does **not** accept Stage 7.4b, which remains **NOT ACCEPTED**, and production remains **not authorised**.
