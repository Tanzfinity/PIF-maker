# Milestone 7 — Stage 7.4b: Option O-1 specification revision 2 — independent re-review

**Status: REVIEW ONLY.** Not a design approval, an implementation authorisation or an acceptance. No code, SQL, migration, rollback, test, workflow, configuration or switch was changed.
**Date:** 2026-12-18

## 1. Commit and branch reviewed

| Item | Value |
|---|---|
| Document reviewed | `docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md`, revision 2 |
| Commit reviewed | `935a5e0fb926e35dbab888f04391ae160dcbc00f` |
| Branch | `claude/trusting-newton-z6kose` |
| HEAD observed at start | `935a5e0` (`git log -4`: `935a5e0`, `4a21795`, `1dccf6a`, `9c0ebbd`); `git status --short` empty (clean tree) |
| Previous review | `4a21795` (`...-option-o1-independent-design-review.md`, F-01 to F-17, C-1 to C-8, P-1 to P-13) |
| Code baseline ("today") | `lib/payments/webhook.ts` identical at `f9af4cf`, `39e04be` and HEAD (`git diff --stat` empty); migrations up to `20261218003850` |

## 2. Reviewer independence and method

- **Reviewer:** an independent AI review agent (Claude), started by the coordinating Claude Code session, which authored revision 2. The reviewer received only the review brief and the repository, not the author's reasoning or notes. The reviewer did not author or edit the specification.
- **Method:** reading the specification, the previous review, the register, the application and SQL sources, and read-only git (`log`, `status`, `diff --stat`, `show`). The revision 2 resolution table was **not** taken as evidence. Each claim was checked against the code.
- **Not done:** no tests, benchmarks, migrations, rollbacks or database operations. No worktree, checkout or copy. No Stripe, hosted-service or network calls. No commit.

## 3. Files and source areas inspected

- **Application.**
  - `lib/payments/webhook.ts`: `rpc` 60–64, handler 69–112 (needs-review alert at 97), `alertReview` 114–124, `dispatch` 128–170, `singleOpen` 388–391, `observeSubscription` 432–532, `paymentJsonFromInvoice` 545–564, `linePrice`/`isProration` 576–587, `classifyInvoice` 599–619, `billedProductKey` 622–630, `invoiceContext` 639–656, deferral 660–674, `applyInvoicePaid` 676–767, `applyInvoiceFailed` 769–800, reconciliation 870–955.
  - `lib/payments/emails.ts` `queueBillingEmail` (37–52).
  - `lib/payments/stripe.ts`: `StripeApi` (27–), `retrieveInvoice` (82), paging loops, `isoFromUnix` (149–150), `idOf` (153–154).
- **Library:** `node_modules/stripe` 23.3.0: `Invoices.listLineItems` (esm 789) and `lines: ApiList<InvoiceLineItem>` (`Invoices.d.ts:325`).
- **Fake:** `tests/support/fake-stripe.ts` 239–340. The default line has no `amount` or `parent`, and `lines` has no `has_more`.
- **Migrations.**
  - 3800: `subscription_terms_at` (283–306), `subscription_terms_for_invoice` (309–331), `plan_change_lock` (337–352), the request functions (400–416), `observe_subscription` (938–1111, incl. 993), `record_invoice_paid` / `record_invoice_non_standard` / `record_payment_failed` (1114–1271), `record_charge_refund` (1277–).
  - 3850: the whole file.
  - 3700: `subscription_change_pending`, `subscription_terms` (152–169), the `observe` lock (198–208).
  - 0600: `lock_balance` (21–32), `upsert_payment` (272–315), and the pre-3800 `record_payment_failed`.
  - 0100: `app.now()` (72–77).
  - 0400: `credit_products`, `subscriptions` and `payments` constraints.
  - Default privileges: 0500:18–20, 0600:774–778, 2200:91–93.
- **Rollbacks:** `20261218003850_invoice_read_context.down.sql` (whole); `20261217003800_plan_changes.down.sql` (1–45).
- **Tests and CI (source only):**
  - `tests/unit/classify-invoice.test.ts`;
  - the file list of `tests/integration/db/`;
  - `tests/migration/stage74b-read-context.test.ts` (1–60) and `perf-invoice-e2e.test.ts` (fixture list);
  - `.github/workflows/ci.yml`. The migration-harness tests are local-only (`M7_MIGRATION=1`) and are not part of CI.
- **Documents:** `docs/decisions/0001-open-decisions.md` (U-1/U-2 record, D-R3-4, O1-D0 to O1-D11, F-13, F-14) and `git diff --stat 1dccf6a 935a5e0`.

## 4. Conditions C-1 to C-8

| Condition | Verdict | Evidence |
|---|---|---|
| **C-1** Null-safe classification | **PASS** (DV-1 handled separately, §7) | See below |
| **C-2** Line completeness | **PASS** (minor gap R2-04) | See below |
| **C-3** Structural errors vs anomalies | **PARTIAL** | R2-01, R2-07 |
| **C-4** Shared SQL implementation | **PASS** | See below |
| **C-5** Differential tests | **PARTIAL** | R2-05; DV-1 slice of O-T5 is not an equivalence test (R2-03) |
| **C-6** Low-severity corrections | **PASS** (minor R2-06) | See below |
| **C-7** Request counts | **PARTIAL** | Regular 9→8 and failed 8→7 verified; the non-standard counts are wrong (R2-02) |
| **C-8** Specification corrections | **PARTIAL** | P-1 to P-4 and P-6 to P-11 verified; the P-5 "correction" is wrong (R2-02); §12.3 is internally inconsistent (R2-06) |

**C-1, checked rule by rule against `webhook.ts:599–619`.**

| Rule | Result |
|---|---|
| 1 | `price(e) is not distinct from tp` equals JS `===` on `string \| null`. `tp` is always a present key, because C-2 builds terms with `jsonb_build_object` (3800:327), so `undefined` cannot arise |
| 2 | "Element 1" equals `lines[0]`. The invoice-period fallback applies only when `n = 0`, as in TS |
| 3, 4 | Identical |
| 5 | `n <> 1 or not complete` is a strict superset of TS. Because of the §12.5 bound, `lines_complete = false` implies `n = 1,000` |
| 6 | `coalesce(tp,'') = ''` equals JS `!tp` for `string \| null`. `is distinct from` equals `!==`. At that point `n = 1`, so the first element exists. **F-01 is closed:** a null or `''` line price against a non-empty `tp` gives `price_not_stored_product` |
| 7 | See DV-1 (§7) |
| 8 | `coalesce(total::numeric, 0) is distinct from amount_minor::numeric` equals `(inv.total ?? 0) !== amount_minor`. `amount_minor` is `integer not null` (0400:10). Numeric equality matches JS number equality, including `-0` |

- **Precedence:** 3→4→5→6→7→8 matches TS.
- **The pending-change step** (§4.3 step 5) reproduces the `CHANGE_PENDING` catch (730–734), now atomically.
- **E-1 (F-07):** replicated.

**C-2.**
- `listLineItems` exists in stripe 23.3.0, and the embedded list type carries `has_more`.
- No extra call is made unless `has_more` is true.
- The bound of 1,000 never refuses an invoice; reaching it gives `lines_complete = false`, which gives `multiple_or_missing_lines`. An incomplete list is therefore never regular.
- A paging error gives 500 and a retry, exactly like a `retrieveInvoice` error today. It is bounded by Stripe's retry window and the 72 h reconciliation window, so it is not new.
- The recorded payment keeps the charge link, so refunds and disputes stay traceable (§7.4).
- **Gap:** the loop has no page bound or no-progress guard (R2-04).

**C-4.**
- §4.2 places validation, the organisation check, lock and locked re-read, C-2 call, multiple-request rule, deferral and terms in one helper.
- Both public functions call it. The failed path therefore takes `lock_balance` and then the subscription row (O1-D4 = A).
- The lock order matches every function spot-checked: 0600:328–330, 1700:576–578, 3700:206–207, 3800:346–348, 403–415, 972–973 and 1127–1129. No new order, so no new deadlock cycle.
- The split of argument validation is not duplication: the helper checks the common arguments (S1, S3–S7), and the paid function checks `p_payment`, `p_held` and `p_tax_mode` (S1, S2).
- An invoker helper called from a definer function runs with the owner's rights. C-2 is owned by the same owner and granted to `service_role` only, so the call works.
- **`p_stripe_invoice_id`** is only null-checked in the helper (R2-09).

**C-6.**
- The classifier is STABLE, and `billed_product_key` is INVOKER.
- The locked re-read raises `NOT_FOUND`.
- The terms fallback is removed. It is unreachable: `subscription_terms_for_invoice` returns null only for an unstored subscription (3800:318–320), and `subscription_terms_at` always yields a row (3800:290–302).
- **Timestamps:** `new Date('…T09:00:00+00:00').toISOString()` gives `…T09:00:00.000Z`, the same bytes as `isoFromUnix` for whole seconds.
- **The 3850 guard** is by name, before `set_config`, in the first `do` block.
- **READ COMMITTED** is asserted in both public functions. That suffices, because the helper has no API grant and `app` is not exposed.
- The deferral and multiple-requests texts are preserved by client mapping.

**C-7.** Recounted from the code:

| Path | Today | After O-1 |
|---|---|---|
| Regular `invoice.paid` with e-mail: begin, `org_for_stripe_customer`, C-1, observe, C-2, `record_invoice_paid`, link, `enqueue_job`, finish | **9** | **8** |
| `invoice.payment_failed` | **8** | **7** |
| Deferred | 6 | 6 |

All of these agree with the register amendment O1-D11 (register line 417 and table). The non-standard count is wrong (R2-02).

## 5. Findings

| Id | Severity | Section | Summary | Blocks baseline? |
|---|---|---|---|---|
| R2-01 | Medium | §4.1, §7.4, §13 O-T11, §18 item 5 | "Every data anomaly is recorded; the only permanent 500s are structural" is false given the unchanged write functions | **Yes** (documentation correction) |
| R2-02 | Medium | §0, §1.4 P-5, App. A, §13 O-T7 | Non-standard request counts omit the handler's `alertReview` enqueue | **Yes** (documentation correction) |
| R2-03 | Low (governance) | §5.1 row 7, §5.2 DV-1, §13 O-T5 | DV-1 is not consistent with O1-D2 as worded, and its description is partly inaccurate | **Yes**, until the owner decides or it is corrected |
| R2-04 | Low | §12.5, §5.2 | The pagination loop has no page bound or no-progress guard. The oracle statement relies on `incomplete ⇒ n = 1,000` | No; correct in the same revision |
| R2-05 | Low | §13 O-T6 | The "verbatim" reference copy is not self-contained (private helpers, entry point, reconciliation) | No; correct in the same revision |
| R2-06 | Low | §12.3 | The error-text table contradicts itself (S7 "helper text") and omits failed-path rows | No; correct in the same revision |
| R2-07 | Low | §4.1 S4 | The "today" column is wrong for a null line `end`, which today is recorded, not rejected | No; correct in the same revision |
| R2-08 | Informational | §6.4 | Lock hold with long invoices: up to about 2,000 `product_for_stripe_price` lookups under the balance lock | No |
| R2-09 | Informational | §4.2 | `p_stripe_invoice_id` is passed to the helper but used only for the S1 null check | No |
| R2-10 | Informational | §4.3 | Pseudo-code and wording slips: `v_terms` and `v_ctx.subscription_id` are undefined; "only statement shared textually" is inexact | No |

### R2-01 — Medium — Anomalies that the unchanged write functions refuse

**Section:** §4.1 (the "never rejected" list includes "any currency string" and "non-integer numbers"); §7.4 ("The only permanent 500s are the structural errors"); O-T11 ("each data anomaly of §7.4 is recorded … never 500"); §18 item 5.

**Explanation.** O-1 passes `paymentJsonFromInvoice(inv)` (545–564) to the unchanged `record_*` functions. These raise on data, permanently:
- **Non-integer amounts.** `app.upsert_payment` casts `(p_payment->>'amount_*_minor')::int` (0600:290–292), as do `record_invoice_paid` and `record_invoice_non_standard` (3800:1157, 1221). A non-integer `total` therefore raises 22P02 on every path.
- **Long currency strings.** `payments.currency` is `char(3)` (0400:98), and the payment currency is `(inv.currency ?? 'gbp').toUpperCase()`. A 4-letter string, or `'ß'` / ligature strings that grow when upper-cased, raise 22001.
- **Negative totals** on the regular `stripe_tax` path or on the failed path, which do not clamp, violate `amount_*_minor >= 0` (0400:94–96).
- **Integer overflow** above 2^31−1.

None of these is reachable from Stripe API-typed data, which has integer amounts and ISO currency codes. They are pre-existing and identical on 3850, so this is not a billing-integrity regression. But the normative claim is false, and O-T11 and §18 item 5 as written cannot pass without changing existing functions, which is out of scope.

**Required correction:**
- State these pre-existing permanent failures.
- Restrict "recorded, never refused" to anomalies the classifier handles.
- Have O-T11 and O-T6 assert, for these inputs, "500, nothing written, `stripe_events.error` as on 3850".
- Keep non-integer totals in O-T5 (classifier only) but out of the "recorded" assertion.

### R2-02 — Medium — Non-standard request counts

**Section:** §0 table ("8 + k … | 7"); §1.4 P-5 ("Non-standard invoices queue no e-mail, which is why the base is 8"); Appendix A; O-T7 ("Non-standard: **7**").

**Explanation.** A newly recorded non-standard invoice returns `review(...)` (766). `handleStripeWebhook` then calls `alertReview` (97), which calls `queueBillingEmail` and so `enqueue_job` (`emails.ts:43`): one PostgREST request. The correct counts:

| Non-standard invoice | Today | O-1 |
|---|---:|---:|
| First recording | **9 + k** (+1 after `CHANGE_PENDING`) | **8** |
| Duplicate (`processed`) | 8 + k | 7 |

Revision 1's base of 9 was correct for the first recording; the P-5 "correction" made it wrong. O-T7 as written would fail against a correct implementation. O1-D11 (regular and failed) is unaffected.

**Required correction:** fix §0, P-5, Appendix A and O-T7. Distinguish a recorded from a duplicate non-standard invoice, and note the separate observation `alertReview`.

### R2-03 — Low (governance) — DV-1

See §7.

**Required:** one of the following, before the baseline:
- **(a)** an explicit owner decision accepting DV-1 as a documented qualification of O1-D2;
- **(b)** a correction that achieves exact equivalence.

Also correct the description, as listed in §7.

### R2-04 — Low — Pagination termination and the oracle domain

**Section:** §12.5 step 2 ("until `has_more` is false or 1,000 lines").

**Explanation.**
- The loop does not bound pages. A page with `has_more: true` and no data has no `starting_after` to advance with. The existing list loops guard this with `res.data.length === 0` (`stripe.ts:97, 113, 140`).
- Without the guard, the loop either spins or ends with `lines_complete = false` and `n < 1,000`. The latter breaks §5.2's statement that "both sides then see more than one line". O-T4 case 11 (incomplete with one visible line) is likewise outside the oracle's domain.

**Correction:**
- Bound the loop at 10 pages.
- Treat no progress as incomplete.
- State that for `lines_complete = false` the expected class is always `multiple_or_missing_lines` (after rules 3 and 4), and that case 11 is an SQL-only defence case.

### R2-05 — Low — O-T6 reference copy

**Section:** §13 O-T6.

**Explanation.** The six copied functions depend on module-private items of `webhook.ts`:
- `rpc`, `processed`, `review`, `NO_EVENT`, `linePrice`, `isProration`, `invoiceSubscriptionId`;
- the `OpenPlanChange` and `InvoiceContext` types.

R must also be driven through an entry point that performs `begin_stripe_event`, the handler-level `alertReview` and `finish_stripe_event`. `handleStripeWebhook`, `dispatch` and `applyReconcileBatch` would call the new path. Without these, "verbatim" is not achievable as specified, and the `stripe_events`, job-row and reconciliation comparisons are undefined for R.

**Correction:**
- Specify the full reference closure: either copy the helpers verbatim too, with a byte-identity check, or name the exports that are permitted.
- Specify a reference invoice-only dispatcher and a reconciliation driver.
- State that R and N use the same `embeddedLineLimit`, so that R reproduces production truncation.
- **Optional:** include prices of inactive plan products in the generator, because the C-2 period line skips them.

The 39e04be pin is correct: the file is unchanged from `f9af4cf` to HEAD.

### R2-06 — Low — §12.3 error texts

**Explanation.**
- The header says "only the `rpc` prefix changes; the text after it is unchanged", but the S7 row says "(helper text)". Today's text is C-2's `INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required` (3850).
- The failed-path rows are missing: `record_payment_failed: …` becomes `record_subscription_invoice_failed: …`, and the new path can raise `NOT_FOUND` (subscription, and `lock_balance`), which today's failed path cannot.
- The mapping rule is not specified. It should match the message prefix after the `rpc` prefix, not a substring.

**Correction:** make the table complete and consistent.

### R2-07 — Low — §4.1 S4 "today" column

**Explanation.** Today C-2 checks only the line starts (3850, `array_position(p_line_starts, null)`). A line with a null `end` classifies, and is recorded with `p_period_end` null: `paid_through` is unchanged by `greatest`. O-1 refuses it (S4). It is unreachable, because Stripe's `period.end` is non-nullable. The table should say "today recorded; O-1 refuses (unreachable from Stripe)", or S4 should be limited to `start`.

### R2-08 to R2-10 — Informational

- **R2-08.** C-2 (3850 loop) and `billed_product_key` each call `product_for_stripe_price` per priced line until the first `plan_` key. With 1,000 lines and no plan match, that is about 2,000 indexed reads under the balance lock. This is bounded and rare, but §6.4 should mention it, and O-T9(d) may include a long invoice.
- **R2-09.** Either use `p_stripe_invoice_id` in the helper (for example in error context) or drop it.
- **R2-10.** Editorial: define `v_terms := v_ctx->'terms'` and the uuid extraction in §4.3; reword the "shared textually" sentence.

## 6. Architecture, security, billing integrity and rollback

- **Organisation isolation.**
  - `FORBIDDEN` is raised before any lock (helper step 2), and later reads are keyed by `p_org` or the locked row.
  - `subscriptions.stripe_subscription_id` is unique (0400:23).
  - U-6 is unchanged and not widened.
- **Privileges.**
  - The public functions are definer, with empty `search_path` and `service_role` only.
  - The `app.` functions are invoker, with no API grant.
  - Default privileges already deny PUBLIC EXECUTE: 0500:20 (`public`), 0600:778 (`app`), 2200:93 (role-wide).
  - `authenticated` has USAGE on `app` (0100:7), so the explicit revokes in §6.5 are required and correct.
  - The postconditions check PUBLIC, anon, authenticated and `service_role`.
- **Atomicity and concurrency.**
  - **One transaction.** The C-2 read runs under the lock, so the C1 race is closed.
  - Under READ COMMITTED with VOLATILE callers, the snapshot reasoning holds, and the isolation guard enforces it.
  - `app.now()` is the transaction start, so a lock wait cannot cross the deferral boundary.
  - **Paid and failed** on the same invoice are safe through `payments.stripe_invoice_id` uniqueness and now also serialised by the lock.
- **Duplicates, retries and deferral.** Unchanged in substance: `begin_stripe_event`, `upsert_payment` `on conflict`, and `record_invoice_non_standard` `duplicate`. A deferred invoice aborts with nothing written.
- **Historical terms, ledger, refunds, disputes.**
  - Terms come from `subscription_terms_for_invoice` for the C-2 period, as today.
  - No new credit source, table or state.
  - The payment row and charge link are written for every classified invoice.
  - F-13 and F-14 are preserved and pinned (O-T12); this is verified for F-14 (3800:1151–1165).
- **Reconciliation.** It follows through `applyInvoicePaid` (914). `known_stripe_payments` is unchanged, so F-13 stays.
- **Migration and rollback.**
  - 3860 preconditions: the 3850 objects exist, no name collisions under any signature, switches off, md5 of 12 functions.
  - 3860 postconditions: exact signatures and attributes.
  - The 3860 rollback refuses before any change and drops exact signatures without `cascade`.
  - **Chain 3860 → 3850 → 3800:** the 3850 rollback refuses by name (new guard, first check, before `set_config`), and the 3800 rollback refuses on the 3850 signatures (3800.down:25–28). Transitive and sound. The 3800 rollback needs no change.
- **Compatibility.** 7.4a (`CHANGE_PENDING`, D76-A) and 7.4b (deferral, terms history, acceptance only in `observe_subscription`) are preserved. Option A changes the failed path only by the lock, under O1-D9.
- **No accepted guarantee is weakened.** R2-01 and R2-07 concern the accuracy of the specification's claims, not a regression; R2-07 is the only behavioural difference, and it is unreachable.
- **Performance design.**
  - The saving rests on one removed round trip (trace-based). The 8/7 counts are consistent.
  - The SQL work moved is C-2's existing work plus a small classifier, so it is not excessive (R2-08 for long invoices).
  - The longer lock hold is considered (§6.4, O-T9(d)).
  - D-R3-4 is unchanged (§14.1, §18 item 9). No performance acceptance is claimed (§0, §14.4: estimates only).
  - O-4 remains open; no method is proposed here.

## 7. DV-1 assessment

| Question | Assessment |
|---|---|
| Accurately described? | **Mostly.** The safe direction is correct: if SQL says regular, the currency is three ASCII letters and `upper()` equals the stored `^[A-Z]{3}$` value, so TS agrees. Three inaccuracies need correcting. (1) The difference is not only "non-standard where the oracle says regular": both can be non-standard with different **reasons** (`currency_mismatch` in SQL against `amount_mismatch` in TS). (2) "Independent of the database locale" is true of the regex but not of `upper()`, which follows the database ctype. A `tr_TR` ctype would map `i` to `İ`. That is still fail-closed, but `upper(... collate "C")` would make the claim true. (3) The examples omit length-changing mappings (`'ß'` to `'SS'`, `'ﬃ'` to `'FFI'`), which are also DV-1 cases |
| Supported by the input contract? | **No.** §4.1 passes the currency "as is", with no case change. The assumption rests on an external fact (Stripe sends lower-case ISO codes), not on an enforced contract. Acceptable only because the deviation is fail-closed |
| Fail-closed? | **Yes.** It can never produce a regular class (and so an allowance) that TS would not. The invoice is recorded non-standard and reviewed |
| Consistent with O1-D2? | **Not as worded.** O1-D2: "the differential tests must prove equivalence". For DV-1 inputs, O-T5 expects the SQL result, which tests nothing |
| Accept or correct? | Acceptable as a documented deviation **only by explicit owner decision** qualifying O1-D2. **Correction options:** (a) owner acceptance plus the three description fixes, with O-T5 asserting "SQL non-standard" for DV-1 inputs; (b) exact equivalence: the extraction passes `(inv.currency ?? '').toUpperCase()` (the oracle's own normalisation), and SQL compares it exactly with the stored currency. This gives up the stricter behaviour and puts a normalisation step into the client; (c) exclude non-ASCII currencies from the O-T5 equivalence domain and test them separately. That still needs (a). The reviewer recommends (a). It is **not** silently waived here |

## 8. F-13, F-14 and open items

- **F-13 and F-14** are recorded separately in the register ("Separate unresolved technical issues", Open, Low, pre-existing) and in spec §17.3. They are outside O-1 and only pinned by O-T12.
- **U-3, U-4 and U-6** are open (register; §17.3). U-6 is not widened (§6.5).
- **O-4** is open (register; §14.2). No method is approved or proposed.
- **O1-D7 and O1-D10** are **not approved**.
- Nothing in revision 2 expands the O-1 scope to resolve these items.

## 9. Final verdict

**APPROVE WITH CONDITIONS.**

## 10. Suitability as implementation baseline

Revision 2 at `935a5e0` is **not yet suitable** as the implementation baseline as it stands. The design is sound: null-safe classification, the shared locked helper, completeness handling, the rollback chain and the security model hold against the code. It becomes suitable once the following documentation corrections are made in a revision 3, and checked by a focused delta review of those sections:

1. **R2-01:** correct §4.1, §7.4, O-T11, O-T6 and §18 item 5 so that the pre-existing permanent write failures are stated and tested as "500, nothing written, identical to 3850".
2. **R2-02:** correct the non-standard counts in §0, §1.4 P-5, Appendix A and O-T7: 9 + k becomes 8 for a recorded invoice; 8 + k becomes 7 for a duplicate.
3. **R2-03 (DV-1):** an explicit owner decision accepting DV-1 as a qualification of O1-D2 (or correction option (b)), and the three description fixes of §7.
4. **In the same revision (Low):**
   - R2-04: page bound and no-progress guard; the oracle statement for incomplete lists;
   - R2-05: the full reference closure, entry point and reconciliation driver;
   - R2-06: a complete §12.3 table;
   - R2-07: the S4 row.

This review authorises nothing. O1-D10 (implementation) and O1-D7 (measurement checkout) remain owner decisions. All switches remain off.

**Boundaries confirmation:**
- no code, SQL, migration, rollback, test, workflow, configuration or flag was changed;
- no test, benchmark, migration, rollback or database operation was run;
- no worktree, checkout or copy was made;
- no Stripe, hosted-service, deployment or network use took place.

This report is the only file created. It contains no secrets or personal data, and it was not committed.

O-1 REVISION 2 INDEPENDENT REVIEW COMPLETE — APPROVE WITH CONDITIONS — NO IMPLEMENTATION AUTHORISED — NO BENCHMARK OR DATABASE OPERATIONS — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
