# Milestone 7 Stage 4b, Option O-1 — step 9 second-party technical and performance review

**Date:** 2026-12-18
**Type:** read-only review. No implementation authorised.
**Commit reviewed:** `326e6e48a598fef1bd68d36128826b195eef9197`, which holds the previous audit and the step 9 report (`69a3de4`).

**Fixed facts (unchanged by this review):**
- Option B passed.
- D-R3-4 stands at **21/22, failed**. The one-session `expiry` result is never to be read as passed.
- O-1 stays unchanged unless a concrete defect is shown. None is shown here.
- Stage 7.4b is not accepted. Production is not authorised.

---

## 1. Independence statement

**This is not a second-party review.** The brief asks for a reviewer who did not implement O-1, design or run step 9, or write the previous audit. The author of this document is the same agent session that did all four. I cannot truthfully say otherwise, and the owner should not count this document as the independent second-party review the brief describes.

**What was done to reduce self-confirmation:**
- every claim of the previous audit was re-checked from primary sources: repository files, the raw evidence and the decision register;
- the archive was extracted afresh into a new directory;
- the analysis looked for alternative explanations, not for confirmation.

Where this review disagrees with the previous audit, it says so (§5: F-01, F-03 and the concurrent sample counts).

**Recommendation:** a genuinely separate reviewer, whether a person or a fresh session with no access to this conversation, should still review O-1 and the step 9 evidence before acceptance.

## 2. Exact commits and files inspected

**Commits:**

| Commit | Role | Check |
|---|---|---|
| `326e6e4` | HEAD at start; working tree clean | — |
| `69a3de4` | step 9 report | ancestor of HEAD |
| `3f53444` | O-1 tests | ancestor of HEAD; CI 50361157914 success, attempt 1 |
| `2ec84d5` | 7.4a baseline | ancestor of HEAD |
| `48dc566` | step 9 freeze | ancestor of HEAD |
| `0a1f02f` | zombie correction | ancestor of HEAD; CI 50368192283 success, attempt 1 |

CI results were read with `gh api` in the previous audit. They were not re-queried here.

**Documents:**
- `docs/reviews/milestone-7-stage-4b-option-o1-step9-independent-audit.md`
- `docs/reviews/milestone-7-stage-4b-option-o1-step9-performance-report.md`
- `docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md`
- `docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md`
- `docs/decisions/0001-open-decisions.md` (O-4 entry, line 457)
- the Stage 7.4a and 7.4b implementation reports (perf settings, §11 and lines 349–373)
- `CLAUDE.md`

The specification was consulted only for the classification rules; it was not re-reviewed in full.

**Code:**
- `supabase/migrations/20261218003860_invoice_write_classification.sql`
- `supabase/migrations/20261218003850_invoice_read_context.sql`
- `record_invoice_paid` in 3700 and 3800 (extracted and diffed)
- `subscription_terms_for_invoice` in 3800
- `supabase/rollback/20261218003850_invoice_read_context.down.sql`
- `lib/payments/webhook.ts`: `applyInvoicePaid`, `completeInvoiceLines`, `extractInvoiceInput` and `classifyInvoice`

**Harnesses and CI:**
- `tests/migration/perf-rev3.test.ts`, `tests/migration/harness.ts` (`createDb`, `asService`, `svc`) and `tests/migration/perf-invoice-e2e.test.ts` (twin setup)
- `scripts/o1-step9/run-pairs.mjs` and `step9-diag.sh` (archived)
- `.github/workflows/ci.yml`, `.github/workflows/soak.yml`, `vitest.config.mts` and `package.json` test scripts
- the list of O-1 test files

**Evidence:**
- the step 9 archive (§3);
- local copies of `perf-7.4b-vs-7.4a.json`, the 3800-only run. That file is **not committed**; the implementation report §11 says "local, not committed". Its configuration matches the committed report text.

## 3. Evidence and checksum verification

| Check | Result |
|---|---|
| `sha256sum -c docs/reviews/evidence/o1-step9/ARCHIVE.sha256` | **OK** |
| Fresh extraction, `sha256sum -c MANIFEST.sha256` | **150/150 OK** |
| `perf-7.4b-vs-7.4a.json` (3800-only run) | not in the repository; its integrity cannot be verified against a committed hash. Its values match the 7.4b implementation report §11 |

## 4. Review methodology

**Recomputation:** all recomputation used the archived raw per-sample JSON, with scripts written outside the repository and Python run with `-I`. The scripts covered:
- nearest-rank p95, per round and pooled, for Option B, P-D1 and P-D2;
- a bootstrap of mean differences (different seed and resample count from the original);
- a per-round split of mean differences into a database term and a run-position term.

**D-R3-4:** only pooled summaries exist, so the analysis there is:
- comparison across all 22 operations, in both the step 9 run and the 3800-only run;
- an order-statistic bound on the p95's sampling uncertainty, which is **approximate** and labelled as such.

**Code:** read directly. No test, measurement or database was run.

## 5. Findings and severity

| ID | Severity | Verdict on the previous audit's finding | Evidence | Explanation | Impact | Action | Owner |
|---|---|---|---|---|---|---|---|
| F-00 | **High** | **Confirmed, and more serious than stated.** This review has the same limitation | §1 | Auditor, reviewer, implementer and operator are one session | No independent assurance exists yet for O-1 or for step 9 | Commission a genuinely separate review before any acceptance | Yes |
| F-01 | **High** | **Confirmed, with two corrections** | Step 9 `drr34` config: `cycles_single` 100, `cycles_per_session` 25, so n = 270 and 360. 3800-only run: 400 and 50, so n = **1,170 and 960**. The previous audit said 1,200 concurrent; that is wrong. Register line 457: O-4 approved "400 one-session and 8 × 50 eight-session cycles", in the same entry that says step 9 covers "the 22 D-R3-4 measurements". Frozen protocol line 103: "3 rounds as built into the file" | The D-R3-4 run used about 23 % of the one-session and 38 % of the concurrent samples of the run of record. Read against the register, this is **probably a deviation from the owner-approved sizes**, not merely a drafting gap; at least the frozen protocol and the recorded approval disagree. The previous audit missed the register wording | Weak power; not comparable with the cited 3800 pass. **The result stays 21/22, failed.** A deviation that weakens a test does not turn a failure into a pass | The owner decides how the deviation is recorded. Any future run fixes 400 / 8 × 50 explicitly | Yes |
| F-02 | Medium | **Confirmed** | `saveEvidence` writes pooled p50, p95 and p99 per operation only; no raw samples, no per-round values | The expiry p95 cannot be reconstructed, bootstrapped or checked per round. The protocol's "every round" wording cannot be evaluated for D-R3-4 | Statistical verification of the failure is impossible; only bounds are possible (§6.3) | Keep raw samples and per-round results | Yes |
| F-03 | Medium | **Partly confirmed; the attribution is not supported.** Creation order is confirmed. The "second-created penalty" is a **hypothesis**, confounded and probably not transferable | §7 | Creation order is confounded with run position and, in P-D1, with the PostgREST instance. The `perf-rev3` data itself shows no general penalty on the second-created side | Cannot be used to explain the expiry failure | Balance the order with an even number of rounds or ABBA; randomise creation order; add an A/A control inside `perf-rev3` | Yes |
| F-04 | Low | **Confirmed** | `drr34/attempt-1/drr34.runner.jsonl`: one `precheck` event (CPU 1.8 %, no competing process) before a single 118 s process covering 12 batches | The owner condition "before each batch" was not met for D-R3-4 | Contention between batches cannot be excluded or shown | A pre-check per internal batch | Yes |
| F-05 | Low | **Confirmed**; its effect on `expiry` is unlikely | §6.4 | The measured side runs one extra read-only call per subscription cycle | Small and plausible only for `subscription_hold`; very unlikely for `expiry` | Make the workload symmetric, or time `terms_lookup` in its own phase | Yes |
| F-06 | Low | **Confirmed** | `ci.yml` runs `test:unit`, `test:db` and `test:e2e`. The `migration` project is defined only when `M7_MIGRATION` is set (`vitest.config.mts` line 62) and is never set in CI | O-T6 (725 differential cases), the O-T10 twins, `stage74b-o1` and `stage74b-read-context` rest on local runs only | Reproducibility of O-1's strongest correctness evidence | §10 | Yes |
| F-08 | Informational | **Confirmed** | `trigger_function_stats: []` in the step 9 JSON | Function tracking is off on the perf databases | No server-side timing for the `expiry` path | Enable it in the harness | Yes |
| N-1 | Medium | **New** | `perf-rev3` run order per mode: twin→rev3, rev3→twin, twin→rev3 | With 3 rounds, the measured database runs second in its pair in 2 of 3 rounds of each mode. The same is true of P-D1 (`aa2`) and P-D2 (`o1`) | A systematic order effect cannot be cancelled by 3 alternating rounds | An even number of rounds, or an ABBA design | Yes |
| N-2 | Low | **New** | Step 9 report and previous audit §5.9 | The report compares the step 9 expiry result with the 3800-only result without stating the different sample sizes. The previous audit corrected this but quoted the concurrent size wrongly (1,200 instead of 960) | Accuracy of the record | Record the correction here; do not edit the earlier documents without owner approval | No |

There are **no Critical findings**, and **no defect in O-1** (§8).

## 6. Independent expiry analysis

### 6.1 Is the sample-size discrepancy correctly identified?

**Yes for one session: 270 against 1,170.** The concurrent comparison is 360 against **960**, not 1,200. The cause is that the run used the harness defaults: `CYCLES` = `M7_PERF_CYCLES` or 100, and `CONC_CYCLES` = `M7_PERF_CONC_CYCLES` or 25 (`perf-rev3.test.ts` lines 70 and 73). The 7.4a and 3800 runs set 400 and 50 (7.4a report line 349; 7.4b report §11).

### 6.2 Is the percentile calculation correct?

**Yes.** `pct` is nearest rank: `a[min(n−1, ceil(p/100·n)−1)]`, on a copied and sorted array.
- For n = 270, p95 is the 257th value, so the 14 values above it decide it.
- p99 is the 268th value.

### 6.3 Do the missing raw samples prevent meaningful verification?

**They prevent verification. Only a bound is possible.** For n = 270, a distribution-free 95 % interval for the true 0.95 quantile spans about ranks 250 to 264. That comes from the binomial with mean 256.5 and standard deviation 3.6.

Reported tails:
- twin: p95 4.64 ms at rank 257, p99 6.42 ms at rank 268;
- measured side: 5.85 ms and 8.12 ms at the same ranks.

Interpolating linearly between those ranks, which is an assumption and not verified, gives roughly 0.16–0.21 ms per rank. That puts each p95's own sampling uncertainty at about ±1 ms. The observed difference, +1.21 ms, is therefore within the combined sampling uncertainty of the two p95s.

This shows only that the measurement **cannot distinguish** a +26 % effect from zero. It does not show that the true effect is zero.

### 6.4 Are the earlier comparison runs comparable?

**Only in workload, not in power or host state.**

| | Step 9 (3860) | 3800-only run |
|---|---|---|
| Twin | 3100–3700 | 3100–3700 |
| Measured database | + 3800, 3850, 3860 | + 3800 |
| SQL executed by the workload | identical (below) | identical |
| `terms_lookup` on measured side only | yes | yes |
| Samples, one session / concurrent | 270 / 360 | 1,170 / 960 |
| Twin one-session expiry p95 | 4.64 ms | 3.24 ms |

**Why the executed SQL is identical:**
- The harness never calls the 3850 or 3860 functions.
- 3800's `record_invoice_paid` differs from 3700's only by an optional `p_product_key` lookup. The harness calls it with six arguments, so that branch never runs (diffed).
- So 3850 and 3860 add only catalogue entries to what the measured database executes.

**The host was slower in step 9:** twin p95s were about 40–75 % higher than in the 3800-only run for every one-session operation, for example allocation 4.90 → 7.62 ms and expiry 3.24 → 4.64 ms.

### 6.5 Cross-operation pattern

These are pooled summaries, recomputed from the two JSON files. One-session p50 change, measured against twin:

| Operation | Step 9 | 3800-only |
|---|---|---|
| expiry | **+5.3 %** | −4.5 % |
| subscription hold | **+6.2 %** | −5.1 % |
| other nine operations | −5.0 % to +0.5 % | −3.1 % to −0.5 % |

**Concurrent expiry p50:** +5.0 % in step 9 and +7.5 % in the 3800-only run. Concurrent expiry p95: +0.6 % and +9.1 %.

**Reading:**
- There is no general penalty on the measured (second-created) side. Most operations are slightly faster there in both runs. This argues against F-03 as an explanation.
- The two operations that rose in step 9 are the ones in the subscription and expiry phases, the phases where the workloads differ (`terms_lookup`).
- Concurrent expiry p50 was higher on the measured side in **both** runs. A small, real, phase-specific difference cannot be excluded. Its size (5–8 % at p50) is well below the 25 % limit.

### 6.6 Is "likely measurement variability" justified?

**Partly.** No code-level mechanism exists:
- `ensure_current_allowance` and every function it calls were last defined in 3300;
- no trigger, index or policy was added on `subscriptions`, `subscription_allowances`, `credit_balances`, `credit_lots` or `credit_transactions` (re-checked);
- the executed SQL is identical to the passing 3800-only run.

The failing p95 is within its own sampling uncertainty (§6.3). But:
- a code path that looks unchanged is not proof that nothing changed;
- the failure cannot be reconstructed;
- §6.5 shows a consistent, small phase-specific shift that is not fully explained.

The honest conclusion is **likely variability, not confirmed**.

### 6.7 Alternatives the previous audit overlooked

1. **Run-position imbalance (N-1).** With 3 alternating rounds, the measured database is second in its pair in 2 of 3 rounds. In a shared PostgreSQL cluster, the second batch follows the first batch's WAL, checkpoint and autovacuum activity.
2. **Deviation from the approved sizes (F-01).** The register's O-4 wording.
3. **Harness timing boundary.** `perf-rev3` times `svc`, which is five round trips on a direct `pg` connection: `begin`, two `set_config` calls, the function and `commit` (`harness.ts` lines 162–181). It is not PostgREST. Timings include Node event-loop delay, which was not recorded for this run.
4. **Phase-specific state from `terms_lookup`.** It is read-only, so it leaves no dead tuples, but it lengthens the subscription phase, which shifts background work relative to the `expiry` burst. Speculative.

## 7. A/A and creation-order analysis

**Creation order in `perf-rev3`:** confirmed. `createDb('perf_twin')` runs before `createDb('perf_rev3')` (lines 261–262). Both are copies of template `m7_base`, and then migrations are applied, twin first.

**P-D1 method:**
- `aa1` and `aa2` carry the same O-1 schema, created in `SET` order by the setup phase (`perf-invoice-e2e.test.ts` around line 140). The order is inferred from code; no log records it.
- Each has **its own PostgREST instance**: ports 54413 and 54414 (`step9-diag.sh` line 4). So database identity is also confounded with the PostgREST process.

**Raw results recomputed:** these match the previous audit and the step 9 report.
- 2 of 16 p95 checks fail (concurrent round 2).
- One-session mean difference `aa2` − `aa1`: renewal +0.97 ms, interval [+0.68, +1.27]; first sight +1.44 ms, interval [+1.17, +1.72].

**Is the difference statistically supported?** As a difference between the two **series**, yes: the intervals exclude 0. As a **creation-order** effect, no.

Split per round, on the model round 1 = D + P, round 2 = D − P, round 3 = D + P (D for database, P for position):

| Series | Mode | Database term D | Position term P |
|---|---|---|---|
| P-D1 | one session, renewal | +0.73 | +0.73 |
| P-D1 | one session, first sight | +1.09 | +1.08 |
| P-D1 | concurrent | +2.5 / +3.4 | −2.7 / −4.0 |
| P-D2 | concurrent | — | +5.4 / +4.6 |

With 3 rounds this split has no residual degrees of freedom. **It is descriptive only.** It shows that the A/A shift is at least as consistent with run position as with creation order. P-D1's round 3 also comes from a later attempt.

**Transfer to D-R3-4:** weak.
- P-D1 measures an end-to-end webhook through PostgREST, with a separate PostgREST per side. `perf-rev3` measures direct SQL calls.
- `perf-rev3`'s own data shows no general measured-side penalty (§6.5).

**Verdict on F-03:** creation order is a **confirmed property of the harness**; its bias is an **unconfirmed hypothesis**, confounded with run position (N-1) and, in P-D1, with the PostgREST instance.

## 8. O-1 security and correctness review

| Item | Finding |
|---|---|
| SQL is the sole runtime classifier | **Confirmed.** `classifyInvoice` is exported from `lib/payments/webhook.ts` but called only from `tests/unit/classify-invoice.test.ts`, `tests/integration/db/o1-oracle.test.ts`, `tests/support/o1-invoices.ts` and `tests/support/reference/invoice-path-3850.ts`. `applyInvoicePaid` calls `record_subscription_invoice_paid` and does no classification in TypeScript |
| Facts extraction | `extractInvoiceInput` passes the price, period, proration flag and amount per line, plus currency (upper-cased, per DV-1), total, invoice period and `lines_complete`. No classification rule is applied |
| Privileges | `record_subscription_invoice_paid` and `_failed`: `SECURITY DEFINER`, `search_path = ''`, EXECUTE revoked from `public`, `anon` and `authenticated`, granted to `service_role`. `app.subscription_invoice_context`, `app.classify_subscription_invoice` and `app.billed_product_key`: `SECURITY INVOKER`, empty `search_path`, EXECUTE revoked from all including `service_role`. The 3850 functions are `STABLE INVOKER` and service-role only. Postconditions assert these |
| Organisation isolation | The owner is read from `subscriptions` by Stripe id **before** any lock; a mismatch raises `FORBIDDEN` (42501); the row is re-read `FOR UPDATE` with both keys after `lock_balance(p_org)` |
| Lock order | `lock_balance(org)`, then `subscriptions FOR UPDATE`, then the existing write function, which takes the same locks again (re-entrant). The C-2 context is read after the lock. `READ COMMITTED` is enforced |
| Caller-supplied `p_held` | Can only add a hold. A pending 7.4a change is re-checked under the lock (`subscription_change_pending`), so a caller cannot remove a hold |
| Idempotency and transactions | Writes go through the unchanged `record_invoice_paid`, `record_invoice_non_standard` and `record_payment_failed`, so there is no new write path. The event wrapper `begin_stripe_event` / `finish_stripe_event` is unchanged. `observe_subscription` and the invoice write are separate transactions, as specified; the invoice write re-reads under its own lock |
| Pagination and failure | `completeInvoiceLines` returns `complete: true` only when the listing ended **and** extends the embedded lines. Every other exit (page bound, repeated id or cursor, oversized page, empty page with `has_more`) gives `complete: false`, which SQL classifies as `multiple_or_missing_lines`: a non-standard payment with no credits. A Stripe error propagates before the database call |
| Amount clamp | `greatest(x::numeric, 0)` matches `Math.max(x, 0)` (null → 0) |
| Rollback guards | The 3850 rollback refuses while either O-1 function exists. The 3860 rollback file exists but was not re-read here. The 3800 guard (U-2) was not re-read |
| Requests | **Confirmed from the archived trace:** 7.4a makes 9 distinct RPCs × 800 calls; O-1 makes 8 (`begin_stripe_event`, `org_for_stripe_customer`, `subscription_observation_context`, `observe_subscription`, `record_subscription_invoice_paid`, `link_payment_charge`, `enqueue_job`, `finish_stripe_event`) |
| Billing-integrity or isolation defect | **None found.** Not re-executed: the functional tests and the O-T6 differential |

**Verdict: preserve O-1 unchanged.** No concrete defect was shown.

## 9. Option B assessment

**Independently recomputed** from `optionB/attempt-2`, 12 batch files:

| Mode | Per round | Pooled |
|---|---|---|
| One session | n = 390 per side | 1,170 |
| 8 sessions | n = 320 per side | 960 |

- 16 p95 comparisons, all passing both limits, which is the **32/32 limit checks** reported.
- Pooled added p95: −0.19, −0.80, −0.25 and −0.97 ms.
- Largest per-round relative increase: +2.2 %.

**Bootstrap of one-session mean differences** (`74b` − `74a`, seed 7, 4,000 resamples):

| Scenario | Difference | Interval | Report |
|---|---|---|---|
| renewal | −0.70 | [−0.99, −0.42] | same |
| first sight | −0.56 | [−0.84, −0.29] | same |

Both reproduce. The 10,000-resample p95 intervals were not re-run.

**Pre-batch checks:** 12/12 recorded, none competing, CPU 0.9–4.0 %. A state-Z zombie was present before 11 of 12 batches (corrected instrument `0a1f02f`).

**Validity of the comparison with 7.4a:**
- the comparison is valid as an end-to-end client-latency comparison under the approved protocol;
- the 7.4a side runs the archived `2ec84d5` application;
- the per-round position split for Option B shows no material position effect (P ≈ −0.1 to +0.03 ms one-session).

**Verdict: independently verified, within the limits of a same-session re-check.**

## 10. CI coverage recommendations (F-06)

**Current state:**
- `ci.yml` runs unit, db and e2e tests.
- The `migration` vitest project is registered only when `M7_MIGRATION` is set, and CI never sets it.
- That project also contains the performance files (`perf-rev3`, `perf-invoice-e2e`, `perf-terms-paired`), which must not run as ordinary CI.

**Recommendation:** two parts, smallest first; both need owner approval.

1. **Per-push CI step, explicit file list:** after the db tests, in the existing job (the local Supabase stack is already running):
   ```bash
   M7_MIGRATION=1 npx vitest run --project migration tests/migration/stage74b-o1.test.ts tests/migration/stage74b-read-context.test.ts tests/migration/o1-twin-cases.test.ts
   ```
   An explicit list keeps the perf files out without new configuration. Their run time in CI is **not known**: it was not measured here.
2. **The O-T6 differential (725 cases, twin databases with a PostgREST per side):** heavier. Put it in a `workflow_dispatch` workflow on the pattern of `soak.yml`. Make it a required manual run before any acceptance decision that relies on O-1 correctness. A nightly schedule would need owner approval, because Actions minutes count on the private repository (as `soak.yml` already notes).

## 11. Limitations

- **Not independent (§1).**
- The D-R3-4 raw samples do not exist. The §6.3 bound rests on an interpolation assumption.
- The 3800-only perf JSON is not committed. Its values were checked against report text only.
- Not re-executed: functional tests, the O-T6 differential, rollbacks and CI. CI status was taken from the previous audit's `gh api` check.
- Not re-read: the 3800 rollback guard and the 3860 rollback.
- The per-round split (§7) has 1 degree of freedom: descriptive only.
- Twin creation order in P-D1 is inferred from code, not from a log.

## 12. Final verdict and recommended next decisions

| Item | Verdict |
|---|---|
| F-00 | Confirmed, **High**; this review shares the limitation |
| F-01 | Confirmed, **High**. Concurrent baseline n is 960, not 1,200. Probable deviation from the owner-approved O-4 sizes |
| F-02 | Confirmed, Medium |
| F-03 | Creation order confirmed. The bias is an **unconfirmed hypothesis**, confounded with run position and PostgREST instance, and not supported by `perf-rev3`'s own data |
| F-04 | Confirmed, Low |
| F-05 | Confirmed asymmetry, Low. Unlikely to explain `expiry`; also present in the passing 3800 run |
| F-06 | Confirmed, Low. Add an explicit-list CI step, and a manual workflow for the differential |
| F-08 | Confirmed, Informational |
| New | N-1 (run-position imbalance, Medium); N-2 (record accuracy, Low) |
| **Expiry failure** | **Inconclusive, leaning towards measurement variability.** No code mechanism exists; the difference is within the p95's sampling uncertainty at n = 270. There is a small, consistent phase-specific shift that is unexplained, and the failure cannot be reconstructed. **It remains a failed gate: 21/22.** |
| **O-1** | **Preserve unchanged.** No concrete defect shown |
| **Option B** | **Independently recomputed and verified** (32/32), within the independence limit |

**Owner decisions needed next:**
1. Whether to commission a **genuinely separate** review (F-00), and from whom.
2. How to record the D-R3-4 run against the O-4 approval: a deviation in sizes (F-01). The result stays failed either way.
3. Whether to authorise harness changes before any re-verification:
   - raw and per-round samples (F-02);
   - an even or ABBA round order (N-1);
   - randomised creation order, or an A/A control (F-03);
   - per-batch pre-checks (F-04);
   - a symmetric workload (F-05);
   - function tracking (F-08).
4. Whether to authorise one D-R3-4 re-verification under an amended, frozen protocol at 400 / 8 × 50, with D-R3-4 thresholds unchanged. It would be a new measurement; step 9 stays 21/22.
5. Whether to add the O-1 migration tests to CI, and the differential to a manual workflow (F-06).
6. U-3 (Option A status) stays open.

**Status:** O-1 IMPLEMENTATION PRESERVED — OPTION B PASSED — D-R3-4 PERFORMANCE GATE FAILED (21/22) — SAME-SESSION REVIEW COMPLETED; INDEPENDENT SECOND-PARTY REVIEW STILL OUTSTANDING — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

**Prohibited actions:**
- Only this file was added.
- No code, migration, rollback, test, harness, protocol, previous audit or decision record was changed.
- No measurement was run and no database was created.
- No deployment, hosted migration, Stripe, e-mail or AI call was made.
- No switch was changed.
