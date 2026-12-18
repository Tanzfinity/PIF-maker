# Stage 7.4b Option O-1 — fresh-session independent review (Milestone 7.4b)

**Date:** 2026-12-18
**Review baseline:** `0c7c3acc718b05f839f06bc7a7142eb8bdc028d0` (branch `claude/trusting-newton-z6kose`)
**Authorisation:** read-only. This file is the only change made by this review.

**Status (unchanged by this review):** D-R3-4 **21/22 — FAILED** (one-session `expiry` fails the relative limit) — Option B **verified as passed** (32/32 limit checks, 8 requests per regular `invoice.paid`) — O-1 **preserve unchanged** (no concrete O-1 defect found) — **Stage 7.4b NOT ACCEPTED** — **production NOT AUTHORISED**.

---

## 0. Summary

| Question | Verdict | Basis |
| --- | --- | --- |
| O-1 implementation (3850, 3860, webhook) | **Preserve unchanged.** No concrete O-1 defect found. | Source review §5; CI run 50368192283 (`0a1f02f`) confirmed green via the GitHub API. |
| SQL classifier vs TypeScript oracle | **Equivalent for every input the oracle can express**; the SQL is stricter in three intended places (incomplete lines, pending 7.4a change under lock, null stored currency). | Rule-by-rule comparison §5.2. |
| Option B (criterion 10) | **Verified: 32/32 limit checks pass.** Every per-round and pooled nearest-rank p95 reproduced exactly from raw samples. | §6.1, own script. |
| 9 → 8 requests | **Verified** from the raw trace (7,200/800 = 9 on 7.4a; 6,400/800 = 8 on O-1), and asserted by a CI test (O-T7). | §6.2. |
| D-R3-4 `expiry` | **FAILED (of record; never to be marked passed).** Cause: **inconclusive.** A regression caused by O-1 is mechanistically implausible (the `expiry` function and every table it touches are unchanged by 3850/3860), but the raw samples needed to test variability do not exist. | §7. |
| O-4 sizes | **Deviation confirmed for the 22 D-R3-4 measurements** (100 and 8 × 25, n = 270 and 360) against the owner-recorded O-4 sizes (400 and 8 × 50) and against every earlier D-R3-4 run of record. Option B itself used the approved sizes. Option A used 200 one-session workload cycles. | §8. |
| A/A and creation order | Identical code on identical twins produces per-round p95 differences up to +8.84 ms and pooled mean differences whose intervals exclude 0. The effect is confounded with run position; creation order alone does not explain it. | §9. |
| CI coverage of O-1 | Forward migration and the database-level O-1 tests run in CI. Migration apply/rollback/re-apply (O-T1, O-T2), the differential (O-T6), the C1 race (O-T9b), atomicity (O-T10) and multiple-open-request cases (O-T11 twins) **do not**. | §11. |

New findings not raised by the earlier same-session documents: **FR-06** (P-D3 arithmetic double-counts a nested function; the O-1 server-time increase is about +0.55 ms, not +0.42 ms) and **FR-09** (sampling evidence that O-1 raises server-side CPU per invoice under 8-session load). FR-10 adds a 7.4b variant to the known F-14 issue. Everything else was established independently, although some of it agrees with earlier findings.

---

## 1. Independence statement

- I am a fresh-context agent. I had no access to the implementation conversation. The implementing session spawned me on the owner's instruction. I am the same underlying model family as that session, so this review is independent in context, not in model.
- I read the earlier documents (the step 9 performance report, its "independent audit" and the "second-party review") only to test their claims. Every finding below was re-derived from source, migrations, rollbacks, tests, workflows or the archived raw evidence. Where I agree with an earlier finding, I say so and give my own evidence.
- I did not run any measurement, start any database, run any database-backed test, recreate any checkout, contact Stripe, send e-mail, call AI services or change any switch. My only online action was a read-only `gh run view` for CI run 50368192283.
- **Labels used:** **Verified** (checked by me against code or raw data), **Hypothesis** (plausible, not proven), **Unverified** (claimed elsewhere, not checkable from what is available).

---

## 2. Commits and files inspected

**Commits**

| Commit | Role |
| --- | --- |
| `0c7c3ac` | review baseline (HEAD); `0a1f02f..0c7c3ac` changes documentation and evidence only (verified with `git diff --stat`) |
| `0a1f02f` | step 9 runner correction (protocol §7); CI run 50368192283: **success, attempt 1, head SHA `0a1f02f9…`** (verified via the GitHub API) |
| `48dc566` | step 9 protocol freeze |
| `90bf521`, `11c26d5`, `af81590`, `5ff7b50`, `ccd12f9`, `3f53444` | O-1 migration 3860, application change and tests |
| `7a5a584`, `f9af4cf` | migration 3850 and its webhook integration |
| `2ec84d5` | 7.4a measurement baseline (O1-D7); hashes of its `fake-stripe.ts`, `webhook.ts` and `package-lock.json` equal the worktree record (verified) |

**Files (read in full or in the relevant part)**

- Migrations: `supabase/migrations/20261218003850_invoice_read_context.sql` (all), `20261218003860_invoice_write_classification.sql` (all), `20261217003800_plan_changes.sql` (lock order, `record_invoice_paid`, `record_invoice_non_standard`, `record_payment_failed`, triggers), `20261217003700_subscription_change_safety.sql` (constraints, lock order), `20261215000600_credit_functions.sql` (`app.lock_balance`, `app.upsert_payment`), `20261215000400_billing_operations.sql` (uniqueness, currency constraint).
- Rollbacks: `supabase/rollback/20261218003860_invoice_write_classification.down.sql`, `20261218003850_invoice_read_context.down.sql`, and the U-2 guard in `20261217003800_plan_changes.down.sql`.
- Application: `lib/payments/webhook.ts` (dispatch 144–148, observation 427–523, `classifyInvoice` 590–612, `completeInvoiceLines` 633–668, `extractInvoiceInput` 683–700, `applyInvoicePaid` 740–803, `applyInvoiceFailed` 805–838, reconciliation 920–960).
- Tests: `tests/migration/perf-rev3.test.ts`, `perf-invoice-e2e.test.ts`, `stage74b-o1.test.ts` (structure), `checks.ts` (`saveEvidence`); `tests/integration/db/o1-classify.test.ts`, `o1-webhook.test.ts` (O-T7, O-T12, F-14 pin), `o1-oracle.test.ts`, `o1-inputs.test.ts` (structure); `tests/unit/o1-static.test.ts`, `classify-invoice.test.ts` (structure); `tests/o1diff/*` (structure).
- CI: `.github/workflows/ci.yml`, `.github/workflows/soak.yml`, `vitest.config.mts`, `package.json` scripts.
- Protocol and decisions: `docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md`, `milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md`, `docs/decisions/0001-open-decisions.md` (O-4 line 457, F-13 line 481, F-14 line 482), `milestone-7-stage-4b-option-o1-step9-performance-report.md`, `milestone-7-stage-4b-implementation-report.md` §11.
- Evidence: all 150 files of `docs/reviews/evidence/o1-step9/step9-evidence.tar.gz`; raw per-sample JSON for Option B, P-D1, P-D2, P-D3 and the trace was analysed with my own scripts.

---

## 3. Evidence verification

| Check | Result |
| --- | --- |
| `sha256(step9-evidence.tar.gz)` vs `ARCHIVE.sha256` | **match** (`e7f212a8…ff85ce6`) |
| Extraction | into a new empty scratch directory; my scripts kept in a separate directory and run with `python3 -I` |
| `MANIFEST.sha256` (150 entries) from inside the extracted folder | **150/150 OK**; 150 files present |
| Frozen-file hashes (protocol §1) against HEAD | **all 12 match**, including `run-pairs.mjs` at its post-correction hash `7cb82450…` |
| Worktree record (`worktree-copy.txt`) | harness copy hash equals the frozen file; `harness.ts` and `vitest.config.mts` are byte-identical at `2ec84d5` and HEAD (verified with `git diff`) |
| `environment.txt` | records `HEAD 48dc566`; Option B attempt 2 started at 19:09:40Z, 26 s after `0a1f02f` was committed (19:09:14Z). Between the two commits only the runner and protocol changed (verified), so the application under test is the same |
| P-D1 `combined/` | rounds 1–2 byte-identical to `attempt-1`, round 3 byte-identical to `attempt-2` (verified with `cmp`) |
| D-R3-4 raw data | **absent.** `drr34/perf-7.4b-o1-vs-7.4a.json` holds pooled p50/p95/p99 per operation only (`saveEvidence`, `tests/migration/checks.ts:123–127`) |

---

## 4. Independent findings

Severity: Critical / High / Medium / Low / Informational. "Owner" means owner approval is needed for the recommended action.

| ID | Severity | Finding | Evidence | Impact | Recommended action | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| **FR-01** | **High** (process) | The 22 D-R3-4 measurements ran at the harness defaults, **100 one-session cycles and 8 × 25** (n = 270 and 360 per side). The register records O-4 as "400 one-session and 8 × 50 eight-session cycles", with step 9 covering the 22 measurements. Every earlier D-R3-4 run of record used 400 and 50 or 60. The frozen protocol gave the command without size variables ("3 rounds as built into the file"). The report lists sizes in §4 but omits them from its §2 table of irregularities, which claims to be complete. | `perf-rev3.test.ts:70,73`; `drr34` JSON `config`; protocol line 103; register line 457; `milestone-7-stage-2-report.md:200`, `…4a-implementation-report.md:349`, `…4b-implementation-report.md:220`; performance report lines 62, 151 | The failed measurement had about 4.3× fewer samples than its predecessors, so the p95 standard error was roughly 2× larger (√(1170/270) ≈ 2.08). The verdict is not changed: a fail stays a fail. | Record the deviation formally. Any re-verification must be a **new**, owner-approved, frozen run with explicit sizes and a pre-stated treatment of its result. It must not replace step 9. | Yes |
| **FR-02** | Medium | The D-R3-4 harness keeps no raw samples and no per-round values; function tracking was off (`trigger_function_stats: []`). | `checks.ts:123–127`; `perf-rev3.test.ts:333–360`; `drr34` JSON | The failed `expiry` p95 cannot be reconstructed, bootstrapped or examined per round. There is no server-side timing for `expiry`. | Before any further D-R3-4 run, persist per-sample arrays per round and enable `track_functions = 'pl'` on both databases. | Yes (harness change) |
| **FR-03** | Medium (process) | Protocol §7 changed the pre-batch check after the freeze (defunct processes no longer counted). This was done by the implementing session without a recorded owner approval, although O-4 was approved "without modification". The change is technically sound, does not touch the timed workload, and was committed and disclosed before the repeat. The Option B series of record depends on it: a zombie was present before 11 of 12 batches (verified in `optionB/attempt-2/optionB.runner.jsonl`). | decision pack line 116; `git diff 48dc566 0a1f02f -- scripts/o1-step9/run-pairs.mjs`; runner logs | Formally, the Option B result rests on an unratified instrument change. | The owner ratifies or rejects protocol §7 explicitly. | Yes |
| **FR-04** | Low | D-R3-4: one standalone pre-check (CPU 1.8 %) before a single 118 s vitest process that ran all 12 batches. The owner's condition required confirmation "before each batch". | `drr34/attempt-1/drr34.runner.jsonl` (1 event); `drr34/console.log` | No evidence of interference, but no per-batch evidence of its absence either. | Per-batch checks in any future run (requires splitting `perf-rev3` batches or an in-process check). | With FR-01 |
| **FR-05** | Low | Option A ran 200 one-session workload cycles (400 probe-only, 8 × 50). If the O-4 sizes govern every step 9 measurement, as the register wording suggests, this is a second size deviation. | `optionA/perf-7.4b-o1-terms-paired.json` `config`; `perf-terms-paired.test.ts:37–42` | Affects U-3 evidence only (no gate). | Clarify in the record whether O-4 sizes applied to Option A. | Yes (U-3) |
| **FR-06** | Low (documentation; new) | P-D3 arithmetic double-counts. `pg_stat_user_functions.total_time` includes nested calls. On `m7_e2e_3850`, `invoice_classification_context` total (0.371 ms) = self (0.240) + `subscription_terms_for_invoice` (0.131), and the call counts (1,200 each) show the latter ran only nested. The report's 3850 "sum 4.431" adds 0.131 twice. The correct 3850 figure is **4.300 ms**; O-1 `record_subscription_invoice_paid` is 4.849 ms, so the server-time increase is **≈ +0.55 ms**, not "+0.42 ms (specification estimate +0.43)". Excluding the shared `record_invoice_paid` (3.929 vs 3.804), the O-1 wrapper costs 1.045 ms against 0.371 ms (**≈ +0.67 ms**). The same-session audit repeats "+0.42 ms". | `pd3/function-stats.txt`; performance report lines 246–248 | Diagnostic only; no gate changes. It weakens the claim that the measurement "matches the specification estimate". | Correct the statement in any later record. | No |
| **FR-07** | Medium (CI) | The `migration` vitest project exists only when `M7_MIGRATION` is set, and CI never sets it. O-T1/O-T2 (apply, refusals, rollback, re-apply, rollback order), O-T6 (725-case differential), O-T9b (C1 race), O-T10 (atomicity) and O-T11 multi-open twins never run in CI. The `tests/o1diff` suite has its own config and is not in CI either. No rollback script is exercised in CI. | `vitest.config.mts:62`; `.github/workflows/ci.yml:48–74`; test location map §11 | A regression in a rollback script, in the guard order, or in the C1-race protection would not be caught automatically. | See §11 recommendations. | Yes (CI scope/cost) |
| **FR-08** | Low (measurement design) | Systematic asymmetries in both harnesses. The measured database is always created second (`perf-rev3.test.ts:261–262`; `perf-invoice-e2e.test.ts:139` with `TWINS` order 74a → 74b). `perf-rev3` times an extra `subscription_terms_for_invoice` call on the measured side only (line 174). Run position alternates over only 3 rounds. | cited lines | Bias direction is against the new side in every comparison of record. Magnitude is unknown (§9). | Randomise or counterbalance creation order; drop the asymmetric probe from the gate run or run it on both sides; use more, shorter rounds. | Yes (method change) |
| **FR-09** | Informational (new) | In the Option B batches, the pg_stat_activity sampler shows more active PostgREST backends on O-1. Most of the extra samples are "CPU (no wait event)", with no row-lock waits. My estimate of server-active time per invoice call is +0.2 to +1.5 ms (one session) and +1.7 to +4.5 ms (8 sessions) on O-1, in all six round comparisons. | `optionB/attempt-2/*.json` `pg_stat_activity` | **Hypothesis-grade** (10 ms sampling proxy). It is consistent with FR-06: O-1 saves a round trip but does more server work per call. The end-to-end p95 result is unaffected (§6). | Capture server-side timing (P-D3-style) on the Option B twins in any later run. | No |
| **FR-10** | Medium (pre-existing; billing integrity) | Known open issue **F-14**, confirmed in code: `record_invoice_paid` (3800 lines 1114–1165) has no guard for an existing `non_standard` paid row. `app.upsert_payment` returns that row, `paid_through` is extended and the allowance is ensured, while the row stays `non_standard` (whose refunds and disputes touch no allowance). **Extension (hypothesis, not reproduced):** besides the 7.4a hold-then-clear path recorded in the register, the same outcome looks reachable on the 7.4b path. Stripe retries `invoice.paid` and `invoice.payment_succeeded` independently after the 500 deferrals. One retry after the 24 h window would be recorded as `price_not_stored_product`. If acceptance then happens, the other retry would classify regular. That would grant automatically what OD-2a/OD-2b reserve for the dual-approved restoration process. Not introduced by O-1: 3850 has the same behaviour. The CI "F-14 pinned" test does not actually exercise hold-then-clear (`o1-webhook.test.ts:513–524`). | cited lines; register line 482 | Possible automatic grant outside OD-2b controls; possible refund/dispute mismatch. | Add a targeted test for both variants before Stage 7.4b acceptance. The owner decides F-14 with this variant in view. | Yes |
| **FR-11** | Low | Stripe id seeds were not fixed (O-4 §3.3). This was disclosed in protocol §4 **before** the run, with the reason (O1-D7 forbids changing the 7.4a fake). | protocol line 115 | Negligible: ids are opaque strings of similar length. | Note only. | No |
| **FR-12** | Informational | `classifyInvoice` (the TypeScript oracle) is exported from the production module but is now test-only (no runtime caller). | `grep` of `lib/`, `app/`, `components/` | Drift risk only. | Consider moving it under `tests/support` later. | No |

No Critical finding. No finding shows a concrete defect in O-1 (3850, 3860 or the O-1 webhook code).

---

## 5. O-1 implementation review

### 5.1 Billing correctness (Verified by reading)

- **Additive only.** 3850 creates two STABLE, SECURITY INVOKER, empty-`search_path` read functions. 3860 creates five functions. Neither migration creates or alters any table, column, index, trigger, policy, type or row (verified by listing all DDL). Both record `md5(pg_get_functiondef)` of every function they compose before and after, and fail if any changed (3850:42–50, 186–195; 3860:51–66, 433–449).
- **Write path.** `record_subscription_invoice_paid` (3860:262–324) checks isolation (read committed), validates arguments and calls the shared helper. The helper does the structure checks, the organisation check, the lock, the C-2 read, the open-request rule, the deferral and the terms. The function then classifies, re-checks a pending 7.4a change under the lock, and composes the unchanged `record_invoice_paid` or `record_invoice_non_standard`. Non-standard amounts are clamped at 0 in numeric before the composed call.
- **Terms of the invoice's own period.** C-2 resolves the period start from the first line whose price maps to an active `plan_` product, and falls back to the first line or the invoice period. The terms come from `subscription_terms_for_invoice` at that start. For a regular invoice (exactly one line, priced at the stored product), classification and terms point to the same line.
- **Deferral (OD-5, OD-6).** The invoice is deferred while `boundary ≤ period_start` and `now < boundary + 24 h`. After 24 h it proceeds. Unaccepted terms then give `price_not_stored_product`, i.e. non-standard with no credits (fail closed). See FR-10 for the interaction with a later retry.
- **No new credit source.** Credits are granted only inside the unchanged `record_invoice_paid` → `ensure_current_allowance`.
- **Option B harness correctness.** Every timed call must return 200 `processed` (`perf-invoice-e2e.test.ts:329, 352`). A first-time non-standard invoice returns `needs_review` and would fail the batch, so every timed O-1 call was classified **regular**. Therefore the O-1 speed is not an artefact of skipping allocation.

### 5.2 SQL classifier vs TypeScript oracle (rule by rule; Verified by reading)

| Rule | Oracle (`webhook.ts:590–612`) | SQL (`3860:73–122`) | Equivalent? |
| --- | --- | --- | --- |
| Reference line | first non-proration line with price `===` stored price, else `lines[0]`, else invoice period | same; `is not distinct from` (null = null, as JS `===`) | yes |
| 3 proration | any line `isProration` | any `proration` true (the client computes it with the same `isProration`) | yes |
| 4 held | `held` | `p_held`, **plus** `app.subscription_change_pending` under the lock | SQL stricter (intended, C1) |
| 5 lines | `lines.length !== 1` | `v_n <> 1` **or** `not lines_complete` | SQL stricter (pagination, intended) |
| 6 price | `!stripe_price_id` or `linePrice(lines[0]) !== stripe_price_id` | `coalesce(v_tp,'') = ''` or `lines[0].price is distinct from v_tp` | yes |
| 7 currency | `upper(inv) !== upper(terms)` | client-uppercased invoice currency vs stored currency, exact | yes: stored currency is `char(3)` with check `^[A-Z]{3}$` (`billing_operations.sql:11`); a null stored currency makes the oracle throw while SQL returns `currency_mismatch` (tested, `o1-classify.test.ts:350`) |
| 8 amount | tax off and `(total ?? 0) !== amount_minor` | tax off and `coalesce(total,0) is distinct from amount_minor::numeric` | yes (numeric equality; `500.0` = `500` in both) |

Precedence is 3 > 4 > 5 > 6 > 7 > 8 in both. In CI, `o1-classify.test.ts` tests all 64 subsets of the six conditions, in both tax modes, against the oracle, and `o1-oracle.test.ts` (O-T5) runs generated cases on the completed lines. I did not run either test. Their presence in the CI `db` project is verified, and run 50368192283 passed.

### 5.3 Isolation, permissions, locking (Verified by reading)

- **Grants:** the two public functions are executable by `service_role` only; the three `app.` helpers by no API role (3860:364–377). The postconditions assert no PUBLIC entry, no `anon` or `authenticated` execute, and exact definer/invoker, volatility and `search_path` (3860:400–432). 3850 is the same (139–144, 159–185).
- **Organisation:** `stripe_subscription_id` is unique (`billing_operations.sql:23`). The owner is checked **before** any lock (FORBIDDEN, 3860:203–211), so another organisation's balance is never locked. The locked re-read filters on both organisation and id. `app.upsert_payment` and `record_invoice_non_standard` refuse a payment row of another organisation.
- **Lock order:** `lock_balance(org)` → subscription `FOR UPDATE` → payments. This is the same order as `observe_subscription`, `record_invoice_paid`, `record_invoice_non_standard` and `plan_change_lock` (3700:206–207, 341–343; 3800:346–348, 972–973, 1127–1129, 1188–1190). I found no inversion.
- **C1 race:** classification and the pending-change check run under the lock, in the same transaction as the write. The race window of the 3850 client-side path is closed by construction. The empirical reproduction (O-T9b) is not in CI (FR-07).

### 5.4 Idempotency, webhook handling, rollback (Verified by reading)

- Event dedup (`begin_stripe_event`/`finish_stripe_event`) is unchanged. Payment rows are unique per `stripe_invoice_id`. A repeated non-standard invoice returns `duplicate`, and a regular row is never reclassified as non-standard (3800:1206–1216). The reverse direction is FR-10.
- Invoice data is re-fetched from Stripe by id, never taken from the payload. Line pagination fails closed (`completeInvoiceLines` returns `complete:false` on any guard; a Stripe error propagates as 500 for retry).
- **Rollbacks:**
  - 3860 refuses unless all five functions and the 3800/3850 objects exist. It drops exact signatures with no `IF EXISTS` or `CASCADE`, and re-verifies the composed definitions.
  - 3850 refuses while either public 3860 function exists (O1-D5).
  - 3800 refuses while 3850 exists (U-2).
  - Both O-1 rollbacks state "application first".
  - Minor: the 3850 guard checks only the two public 3860 names, not the `app.` helpers. Only an already-inconsistent state could pass it. Informational.

---

## 6. Independent Option B assessment

### 6.1 Recomputed p95 (nearest rank, `a[ceil(0.95·n) − 1]`), all samples, no exclusion

Sizes verified per batch: one session 400 cycles (n = 390), 8 sessions × 50 (n = 320), 10 warm-up cycles, reconciliation 0/0, exit code 0, pre-check not competing. Order verified from the runner log: r1 a→b, r2 b→a, r3 a→b.

| Mode, scenario | r1 added / rel | r2 added / rel | r3 added / rel | pooled a → b p95 | pooled added / rel |
| --- | --- | --- | --- | --- | --- |
| 1 session, renewal | −0.06 / −0.2 % | −1.46 / −4.2 % | +0.03 / +0.1 % | 35.03 → 34.84 | −0.19 / −0.5 % |
| 1 session, first sight | −0.59 / −1.7 % | −1.58 / −4.7 % | +0.72 / +2.2 % | 34.06 → 33.26 | −0.80 / −2.3 % |
| 8 sessions, renewal | −2.32 / −3.0 % | −1.58 / −2.2 % | −1.48 / −1.9 % | 74.36 → 74.11 | −0.25 / −0.3 % |
| 8 sessions, first sight | +0.32 / +0.4 % | −4.82 / −6.9 % | −1.49 / −2.1 % | 71.31 → 70.34 | −0.97 / −1.4 % |

**32/32 limit checks pass** (16 comparisons × 2 limits). Every value equals the step 9 report. The largest added p95 is +0.72 ms and the largest relative change +2.2 %.

My own bootstrap (2,000 resamples, independent seed) of the pooled mean difference: one-session renewal −0.70 [−0.97, −0.43] ms, first sight −0.56 [−0.85, −0.29] ms. O-1 is faster on the mean in **all three rounds** regardless of order. The 8-session mean intervals include 0.

### 6.2 Request counts (from the trace JSON)

| Side | Calls (incl. warm-up) | Requests | Per call | Endpoints |
| --- | --- | --- | --- | --- |
| 7.4a, one session and 8 sessions | 800 each | 7,200 each | **9** | begin, org, `product_for_stripe_price`, `live_subscription_conflict`, observe, `record_invoice_paid`, link, enqueue, finish |
| O-1, one session and 8 sessions | 800 each | 6,400 each | **8** | begin, org, `subscription_observation_context`, observe, `record_subscription_invoice_paid`, link, enqueue, finish |

**Verified.** The trace counts every PostgREST request made through the handler's client (`perf-invoice-e2e.test.ts:185–200`). CI test O-T7 (`o1-webhook.test.ts`) asserts the exact 8-request sequence for first sight and renewal, and 7 for `invoice.payment_failed`.

### 6.3 Workload symmetry and server-side evidence

- Both sides ran the same harness file (hash verified). Each side used its own application and fake. That is the object of comparison. In this workload every invoice has one line, so the O-1 pagination path makes no listing call.
- The database differs (74b adds 3800, 3850 and 3860) and is always created second (FR-08).
- No server-side function timing exists for the Option B twins. The only server-side proxy is the activity sampler (FR-09). It suggests that O-1 does more server work per call while saving one round trip, which agrees in direction with P-D3 (FR-06).

**Assessment: Option B passed. Verified.**

---

## 7. Expiry performance assessment

**Recorded facts (verified against `drr34` JSON):**
- n = 270/270;
- p50 3.36 → 3.54 ms (+5.3 %);
- **p95 4.64 → 5.85 ms (+1.21 ms, +26.13 %)**;
- p99 6.42 → 8.12 ms (+26.4 %);
- verdict object `relative_le_25pct: false`, `added_le_5ms: true`, `pass: false`;
- 8-session `expiry` 11.73 → 11.80 ms (+0.6 %, pass).

**The D-R3-4 result is 21/22 and FAILED. It stays failed.**

**What the code shows (Verified):**
- `ensure_current_allowance`, the timed `expiry` call, was last defined in 3300 (`20261216003300_credit_rollover_signup.sql:799`). Neither 3700, 3800, 3850 nor 3860 redefines it.
- 3850 and 3860 add only functions that the `expiry` call never invokes.
- The new triggers in 3800 are on its own new tables (`plan_change_requests`, `subscription_terms`).
- So the measured `expiry` code path is identical on both databases. They differ in catalogue size, the 3800 tables and foreign keys, and the data the earlier phases wrote, which includes the asymmetric `terms_lookup` probe.
- O-1 cannot have changed the `expiry` code path. 3800 is in the comparison too. Its own D-R3-4 run (reported 3.24 → 3.27 ms at n = 1,170) passed, but that evidence was "local, not committed" and I could not verify it (**Unverified**).

**What the data can and cannot show:**
- With no raw samples (FR-02), no confidence interval, per-round value or distribution comparison is possible.
- At n = 270 the p95 is the 257th order statistic: the result depends on the 14 slowest calls.
- The whole distribution moved somewhat (p50 +5 %), not only the tail.
- The A/A data (§9) show that identical code produces systematic differences of several per cent at the single-session tail, but on a different harness (end-to-end via PostgREST, ~30 ms operations). They cannot be transferred to a ~4.6 ms direct-SQL operation.

**Classification: inconclusive.** The mechanistic evidence makes an O-1-caused regression unlikely and is compatible with variability and the harness asymmetries (FR-08). However, the evidence needed to show that it *is* variability was not retained. This review does not mark the measurement as passed and does not recommend averaging, excluding or substituting it.

---

## 8. O-4 protocol deviation assessment

| Item | Approved (register line 457; decision pack §3.1) | Executed | Assessment |
| --- | --- | --- | --- |
| Option B sizes | 400; 8 × 50; 10 warm-up | 400; 8 × 50; 10 (verified per batch) | conforms |
| D-R3-4 sizes | register: "400 one-session and 8 × 50" for step 9, which "covers … the 22 D-R3-4 measurements"; decision pack §3.1 states sizes in the Option B table only | **100; 8 × 25** (n 270/360) | **deviation (FR-01)**: the register wording supports the owner's reading. The decision-pack text is ambiguous. The frozen protocol did not state sizes, so it neither conflicted visibly nor carried them through. |
| Option A sizes | as above if O-4 applies | 200 workload / 400 probe; 8 × 50 | possible deviation (FR-05) |
| Pre-batch check before each batch | required | Option B: 12/12; D-R3-4: 1 check for 12 batches | partial (FR-04) |
| Protocol "without modification" | required | §7 correction after attempt 1 | unratified modification (FR-03) |
| Fixed Stripe id seeds | required | not possible under O1-D7; disclosed before the run | disclosed deviation (FR-11) |
| No outlier removal, at most one repeat | required | complied (Option B round 1, P-D1 round 3, Option A once each; all invalid data kept) | conforms |

**Effect on the verdict:** none in the permissive direction. The smaller samples make a false failure more likely, but D-R3-4 and the owner's conditions forbid re-running or averaging, so **21/22 FAILED stands**. Whether to authorise a new, separately frozen D-R3-4 verification at 400/8 × 50 is an owner decision. It would be a new measurement, reported beside step 9 and not instead of it.

---

## 9. A/A variability and creation-order effects

Recomputed from raw P-D1 samples (aa1 created first, aa2 second; identical O-1 code and schema):

| Scenario | per-round added p95 (ms) | pooled added p95 | per-round mean diff (aa2 − aa1) |
| --- | --- | --- | --- |
| 1 session, renewal | +2.48, +0.28, +2.66 | +1.60 (+4.7 %) | +1.80, **0.00**, +1.12 |
| 1 session, first sight | +3.58, −0.40, +1.56 | +1.87 (+5.7 %) | +3.60, **+0.01**, +0.72 |
| 8 sessions, renewal | −0.38, **+5.81**, +0.06 | +1.80 | −0.49, **+5.15**, +0.07 |
| 8 sessions, first sight | −2.08, **+8.84**, −0.90 | +2.80 | −1.42, **+7.37**, +0.07 |

- Two identical databases fail D-R3-4 in **2 of 12** per-round checks (30/32 limit checks; verified). The pooled one-session p95 difference intervals exclude 0 (my bootstrap: [+0.82, +2.68] and [+0.96, +2.60] ms).
- **Creation order alone does not explain the pattern.**
  - One session: aa2 is slower when it runs second (rounds 1 and 3) and equal when it runs first (round 2).
  - 8 sessions: aa2 is much slower only in round 2, when it runs first.
  - Creation order, run position, the preceding batch and the PostgREST instance are confounded, and three rounds cannot separate them.
- P-D2 (3850 then O-1) shows the same instability: 8-session per-round p95 differences of −8.12 to +12.55 ms.
- Option B shows no such penalty for the second-created side: O-1 (created second) is faster on the one-session mean in every round.

**Conclusion:**
- The environment has between-database differences of the same order as the D-R3-4 limits for end-to-end operations.
- With three rounds, any per-round check has a material false-failure rate (decision pack §3.5 put it at about 35 % across 12 checks at a true effect of 0).
- This is context only. It does not excuse the `expiry` failure.

---

## 10. Security and billing-integrity findings

- **No new attack surface.** Customer roles cannot execute any O-1 function, the `app.` helpers are unreachable from the API, and SECURITY DEFINER is limited to the two service-role entry points with an empty `search_path` (Verified).
- **Trust boundary.** `p_held`, `p_tax_mode`, the line facts and the organisation come from the server-side webhook (service role), after signature verification and a Stripe re-fetch. The database re-derives the organisation check, the pending-change state and the terms under the lock. `p_tax_mode` is caller-supplied but validated to `off`/`stripe_tax`. That is acceptable for a service-role-only function. Informational.
- **Isolation level** is enforced (read committed) in both write functions.
- **No customer e-mail is added.** The regular-invoice e-mail templates are the existing ones, and plan-change notices stay unqueueable before D78 (not re-verified in this review).
- **FR-10 (F-14 and its 7.4b variant)** is the only billing-integrity concern I found. It is pre-existing, not introduced by O-1, and should be resolved or explicitly accepted before Stage 7.4b acceptance.
- **F-13** (failed-then-paid row completeness) is pre-existing and open. I did not re-analyse it beyond reading the register and `record_invoice_paid`.
- **N10** remains a production blocker (out of O-1 scope).

---

## 11. CI coverage and recommendations

**In CI (`ci.yml`: `test:unit`, `test:db`, `test:e2e`; all migrations applied forward by `supabase start`):**
- O-T3 attributes, permissions and isolation level;
- O-T4 rules and precedence;
- O-T5 oracle;
- O-T7 request counts;
- O-T8 deferral;
- O-T9 (`o1-inputs`) concurrency;
- O-T11 pre-lock FORBIDDEN;
- O-T12/O-T13 on the O-1 side;
- O-T14 static checks;
- the 3850 read-context tests.

**Not in CI:**
- `tests/migration/**`: O-T1 and O-T2 apply, refusal, rollback, re-apply and guard order; O-T6 differential; O-T9b C1 race; O-T10 atomicity; O-T11 multiple open requests;
- `tests/o1diff/**`;
- all performance harnesses.

**Recommendations (owner to decide scope and cost):**
1. Add a CI step that runs the migration safety files explicitly (for example `M7_MIGRATION=1 npx vitest run --project migration tests/migration/stage74b-o1.test.ts tests/migration/stage74b-read-context.test.ts`), so every rollback script and guard is exercised on each push. They need the `m7_base` template, which adds setup time.
2. Run O-T9b and O-T10 (`o1-twin-cases`) in CI, or at minimum in a scheduled workflow. They protect the reason O-1 exists (the C1 race).
3. Put the O-T6 differential and `tests/o1diff` in a manual or nightly `workflow_dispatch` workflow, as `soak.yml` already does for soak tests.
4. Never put performance gates in shared CI runners. Keep them local and frozen, but persist raw samples (FR-02).
5. Replace the non-exercising "F-14 pinned" CI test with one that actually performs hold → clear → second delivery (FR-10).

---

## 12. Limitations and unresolved questions

- **Model independence:** same model family as the implementer; context-independent only (§1).
- **No execution:** I ran no test and no database. Statements that tests pass rest on CI run 50368192283 (verified as successful on `0a1f02f`, attempt 1) and on reading the tests, not on my own runs.
- **Unverifiable from evidence:** the 3800-only D-R3-4 figures (not committed); the step 9 claims about cleanup state (worktree, containers, databases); the CI job-level test counts (I read only the run conclusion).
- **Not reconstructable:** the `expiry` p95 distribution, per-round values and confidence interval (FR-02).
- **Hypotheses:** FR-09 (sampling proxy); the 7.4b variant of FR-10 (not reproduced). Whether acceptance still occurs after the 24 h deferral window was not traced end to end.
- **Open questions for the owner:**
  - (a) Did O-4's sizes apply to the 22 D-R3-4 measurements and to Option A?
  - (b) Ratify protocol §7?
  - (c) Authorise a new frozen D-R3-4 verification at 400/8 × 50 with raw-sample retention, function tracking, per-batch checks and counterbalanced creation order, with its treatment stated in advance?
  - (d) Is F-14, including the 7.4b variant, intended behaviour?
  - (e) Which O-1 migration tests should enter CI?

---

## 13. Final verdict and recommended next actions

| Item | Verdict |
| --- | --- |
| O-1 code (3850, 3860, webhook) | **Preserve unchanged.** No concrete O-1 defect demonstrated. |
| Option B | **Verified passed**: 32/32 limit checks; 9 → 8 requests verified. Formally subject to ratification of protocol §7 (FR-03). |
| D-R3-4 | **21/22 — FAILED.** One-session `expiry` +26.1 % (limit 25 %), +1.21 ms (limit 5 ms). **Not passed; not to be re-labelled.** |
| `expiry` cause | **Inconclusive.** O-1 causation is mechanistically implausible, but variability cannot be demonstrated from the retained evidence. |
| O-4 | **Deviation confirmed** for the D-R3-4 sizes (FR-01); other deviations FR-03, FR-04, FR-05 and FR-11 as stated. |
| Stage 7.4b | **NOT ACCEPTED.** |
| Production | **NOT AUTHORISED.** |

**Recommended next actions (all need owner decisions; none was taken by this review):**
1. Record FR-01 and FR-03 in the register. Decide (a) and (b) in §12.
2. If the owner wants the performance question resolved, authorise a **new** frozen D-R3-4 verification under an amended protocol: explicit 400/8 × 50 sizes, raw per-sample and per-round retention, `track_functions` on both databases, per-batch pre-checks, counterbalanced creation order, symmetric probes, and the treatment of a pass or fail stated in advance. Step 9 stays 21/22 FAILED in the record whatever that run shows.
3. Resolve F-14 with the 7.4b variant (FR-10) by a targeted test and an owner decision before Stage 7.4b acceptance.
4. Extend CI as in §11 items 1–3 and 5.
5. Correct the P-D3 statement (FR-06) in any later record.
6. Keep the switches off, and do not run a hosted migration, live Stripe, customer e-mail or deployment.
