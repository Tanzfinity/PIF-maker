# Milestone 7 Stage 4b, Option O-1 — step 9 independent performance audit and expiry anomaly investigation

**Date:** 2026-12-18
**Authorisation:** read-only investigation only.
**Object:** step 9 (report `docs/reviews/milestone-7-stage-4b-option-o1-step9-performance-report.md`, commit `69a3de4`).
**Formal result (unchanged by this audit):** D-R3-4 **21/22**. The performance gate is **failed**.

O-1 IMPLEMENTATION PRESERVED — OPTION B PASSED — D-R3-4 PERFORMANCE GATE FAILED (21/22) — INDEPENDENT AUDIT COMPLETED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

---

## 1. Executive summary

**Verdict: B — measurement variability is likely, and the gate is still failed.**

The one failed measurement is the one-session `expiry` p95: 4.64 → 5.85 ms. That is +1.21 ms (within 5 ms) but +26.1 % (above 25 %).

**No mechanism for a real regression was found:**
- The operation timed as `expiry` is `public.ensure_current_allowance`. Its whole call graph was last defined in 3300.
- Migrations 3700, 3800, 3850 and 3860 replace none of these functions.
- They add no trigger, index or policy on any table that `expiry` reads or writes.
- Concurrent `expiry` in the same run was flat (+0.6 %).
- The same measurement against 3800 alone passed (+1.1 %).

**But the failure cannot be shown to be noise:**
- The D-R3-4 harness keeps no raw samples and no per-round results. The failing p95 cannot be recomputed or bootstrapped, and is **unverified** beyond the summary the harness wrote (F-02).
- The main new finding (**F-01, High**) is about sample size. The 22 measurements ran at the harness defaults: 100 one-session cycles and 8 × 25 concurrent, giving 270 and 360 samples per side. The runs of record that the step 9 report compares against used 400 and 8 × 50, giving 1,170 and 1,200 samples. This includes the 3800-only result (3.24 → 3.27 ms) and the 7.4a result.
- At 270 samples, the p95 is decided by about the 14 slowest samples. The Stage 7.2 report had already noted that this size makes the tails noisier.
- The step 9 measurement is therefore not comparable in power to the runs it is set against.
- That is an error in how the step 9 protocol was drafted. It does not change the result.

**Other conditions favour noise:**
- The A/A control (P-D1) shows a systematic shift between two identical databases: the second-created twin is slower by 0.97 to 1.44 ms in mean, with intervals that exclude 0.
- In the D-R3-4 harness, the measured database is always created second (F-03).
- That is a credible, **unconfirmed** source of bias in the same direction as the failure.

**Option B:**
- Independently recomputed from raw samples: 16 of 16 p95 comparisons pass both limits, which is the report's 32 of 32 limit checks.
- The bootstrap intervals were reproduced.
- 8 requests per regular `invoice.paid` is confirmed from the trace.

**O-1 code:** the review found no defect. **Recommendation: preserve O-1 unchanged.** No engineering change to O-1 or to `ensure_current_allowance` is justified by this evidence.

The justified corrective work is in the **measurement harness and protocol** (§13). Any further verification needs a new owner decision.

**Independence limitation (F-00):** this audit was carried out in the same session that implemented O-1 and ran step 9. It is a structured self-audit against the raw evidence, not a review by a separate party.

## 2. Scope and independence statement

**In scope:**
- the step 9 evidence archive;
- the frozen protocol and the step 9 report;
- the D-R3-4 harness and the step 9 runner and analysis scripts;
- migrations 3700, 3800, 3850 and 3860 and the rollbacks of 3850 and 3860;
- the `ensure_current_allowance` call graph;
- earlier D-R3-4 evidence;
- the O-1 test files, and CI status for the O-1 commits.

**Method:** read-only inspection, plus recomputation from the raw JSON samples.
- Scripts were written to the session scratchpad, outside the repository.
- The archive was extracted into its own scratch directory.
- Nothing was measured anew.

**Independence:** the author of this audit is the same agent session that implemented O-1 (steps 1–8), wrote the frozen protocol and ran step 9.
- The audit challenges its own earlier conclusions: it recomputes from raw data rather than from the report, and records its own errors as findings (F-01, F-04, F-07).
- It cannot provide the independence of a separate reviewer.
- The owner should treat it as a self-audit (F-00).

## 3. Exact commits and source files examined

**Commits:**

| Commit | Content |
|---|---|
| `69a3de4` | HEAD at the start of the audit; working tree clean |
| `2ec84d5` | 7.4a fixture |
| `3f53444` | O-1 tests; CI 50361157914 **success**, attempt 1 (verified with `gh api`) |
| `48dc566` | step 9 freeze |
| `0a1f02f` | zombie correction; CI 50368192283 **success**, attempt 1 (verified) |

All five commits are ancestors of HEAD.

**Files examined (SHA-256, first 16 hex characters):**

| File | SHA-256 |
|---|---|
| `docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md` | `286886b81ad696d2` |
| `docs/reviews/milestone-7-stage-4b-option-o1-step9-performance-report.md` | `415237484398941b` |
| `supabase/migrations/20261218003850_invoice_read_context.sql` | `e5216bcb9754d2b2` |
| `supabase/migrations/20261218003860_invoice_write_classification.sql` | `849115ba62cdea91` |
| `supabase/rollback/20261218003850_invoice_read_context.down.sql` | `e215be9dcf2cbfdb` |
| `supabase/rollback/20261218003860_invoice_write_classification.down.sql` | `721aa44c10c0d0c4` |
| `scripts/o1-step9/run-pairs.mjs` | `7cb82450ae50c69c` (protocol §7; at `48dc566` it was `b0afffa4…`, as protocol §1 records) |
| `scripts/o1-step9/analyse.py` | `eb5451bf…` (matches the protocol) |
| `scripts/o1-step9/rest.mjs` | `b6dc0c97…` (matches) |
| `tests/migration/perf-rev3.test.ts` | `b63d8485…` (matches) |
| `tests/migration/perf-invoice-e2e.test.ts` | `74641a01…` (matches) |
| `tests/migration/perf-terms-paired.test.ts` | `108e7f85…` (matches) |

**Also read:**
- migrations `…000600_credit_functions.sql` and `…003300_credit_rollover_signup.sql`, for the `expiry` call graph;
- migrations 3700 and 3800, for triggers, indexes and redefined functions;
- `.github/workflows/ci.yml`;
- the O-1 test files `tests/migration/stage74b-o1.test.ts`, `tests/integration/db/o1-{classify,inputs,oracle,webhook}.test.ts` and `tests/unit/o1-static.test.ts`;
- the O-1 implementation report;
- the O1-D7/O-4 decision pack;
- the Stage 7.2 report;
- earlier perf JSON (`perf-7.4b-vs-7.4a.json` and `perf-7.4a-vs-7.3c.json`, local copies outside the repository).

## 4. Evidence archive integrity and hash verification

- `sha256sum -c ARCHIVE.sha256`: **OK** (`step9-evidence.tar.gz`, `e7f212a84d519e7b3fa0d2cec30a2f2644ba4c9b24d9a96ab2abf7070ff85ce6`).
- `MANIFEST.sha256`: **150/150 OK** after extraction.

**Contents:**
- D-R3-4: summary JSON, console and pre-check.
- Option A: attempt 2 of record, plus attempt 1, marked invalid.
- Option B: attempt 1 (invalid round 1) and attempt 2 of record, with 12 raw batch JSON files.
- P-D1: attempt 1, attempt 2 and the combined series.
- P-D2, P-D3 and P-D4, and the request trace.
- environment, setup logs and the diagnostic scripts.

**Gaps:**
- The Option A attempt 1 runner `jsonl` was deleted during step 9. Its pre-check content is preserved as `precheck.json` (F-07).
- The D-R3-4 JSON holds pooled p50, p95 and p99 per operation only (F-02).

## 5. Expiry anomaly investigation

### 5.1 What `expiry` measures

`perf-rev3.test.ts` `runBatch`:
1. After the purchased cycles and the subscription cycles, the clock is set to T0 + 1 month, 13:00.
2. `ensure_current_allowance(org)` is timed once per organisation created in the batch. In concurrent mode, each session's list is timed in parallel.

### 5.2 Definitions

`public.ensure_current_allowance` was last defined in `20261216003300`. Its steps:
1. `app.lock_balance`;
2. `app.ensure_allowance_locked`, which runs `expire_allowances`, then `allocate_current_allowance`, then the signup steps (only when an active grant exists or `signup_credits` is on; it is off), then `refresh_allowance_cache`;
3. reads of `credit_balances` and active `signup_credit_grants`;
4. JSON built with `app.entitled_subscription` and `app.signup_available`.

**Where each function was last defined:**

| Function | Last defined in |
|---|---|
| `allocate_current_allowance` | 3300 |
| `expire_allowances` | 3300 |
| `expire_signup_grants` | 3300 |
| `grant_signup_credits_locked` | 3300 |
| `refresh_allowance_cache` | 1800 |
| `entitled_subscription` | 0600 |
| `lock_balance` | 0600 |

**The full set of functions (re)defined by 3700, 3800, 3850 and 3860** contains **none** of them, and none of `feature_enabled`, `period_bounds`, `period_index_at` or `write_ledger`.

### 5.3 Triggers, indexes, permissions, dependencies

- **Triggers:**
  - 3700 adds triggers only on `subscription_changes` and `subscription_change_resolutions`;
  - 3800 adds them only on `plan_change_requests` and `subscription_terms`;
  - 3850 and 3860 add none; their postconditions assert this.
- **No trigger on the expiry tables:** no migration from 3700 to 3860 creates a trigger on `subscriptions`, `subscription_allowances`, `credit_balances`, `credit_lots` or `credit_transactions`.
- **Indexes:** 3700 and 3800 index only their own new tables. 3700 alters `public.payments`, which `expiry` does not touch. 3850 and 3860 add no index.
- **Permissions:** 3850 and 3860 grant only their new functions, to `service_role`, and revoke from `public`, `anon` and `authenticated`. `ensure_current_allowance` is unchanged.

### 5.4 Indirect effects of 3850 and 3860

**Catalogue:** seven extra functions. Planner and lookup cost from this is negligible and **unmeasured**.

**Data difference between the sides:**
- On the measured side, each subscription cycle also runs a timed `subscription_terms_for_invoice` (`terms_lookup`). The twin does not (F-05).
- The allocation runs the 3800 `record_invoice_paid`. That writes data the 3700 twin does not write, which changes buffer and cache state before `expiry`.
- Both differences were present, unchanged, in the 3800-only run that passed. 3850 and 3860 add nothing to this workload, because the D-R3-4 harness never calls the O-1 functions.
- **The D-R3-4 measured database therefore runs the same SQL in step 9 as in the passing 3800-only run.** Only the catalogue differs.

### 5.5 Data volume, statistics, cache

- Each batch creates new organisations. Data grows equally on both sides across the 12 batches, apart from the rows from 3800 and `terms_lookup`.
- No `ANALYZE` or `VACUUM` is issued by the harness. Autovacuum timing is uncontrolled.
- `trigger_function_stats` is empty, because function tracking was not enabled for the perf databases (F-08). No per-function server time is available for `expiry`.
- **Cache equivalence cannot be verified** from the evidence.

### 5.6 Harness boundaries

- The `expiry` timing is a PostgREST RPC round trip measured in Node. It includes client and event-loop time.
- Expiry is measured in a burst straight after 100 subscription cycles, so tail samples are exposed to WAL, checkpoint and autovacuum work triggered by that burst.
- This affects both sides, but not necessarily equally in any one batch.

### 5.7 Sample sizes and percentile method

- **Percentile:** nearest rank, `a[min(n−1, ceil(0.95·n)−1)]`. For n = 270 that is the 257th value, so p95 is decided by the 14 slowest samples. Correctly implemented.
- **Sizes:** step 9 ran with `cycles_single` 100 and `cycles_per_session` 25 (evidence `config`): 270 one-session and 360 concurrent samples per side.

**Earlier runs compared against:**

| Run | Configuration | Samples | One-session expiry p95 |
|---|---|---|---|
| 7.4b vs 7.4a (3800) | 400 / 50 | 1,170 | 3.24 → 3.27 |
| 7.4a vs 7.3c | 400 / 50 | 1,170 | 2.67 → 2.57 |
| Stage 7.2 final | — | 1,170 / 1,200 | 3.34 → 3.31 |

- The 7.2 report §7.4 notes that 270 samples "makes the tails noisier".
- The step 9 protocol's D-R3-4 command set no size variable ("3 rounds as built into the file"), so the defaults applied. The O-4 sizes of 400 and 8 × 50 were written for Option B only (F-01).

### 5.8 Background contention

- One pre-check before the single 118 s D-R3-4 process: CPU 1.8 %, no competing process, no zombie, load average about 1.2–1.4.
- There is no check between the 12 internal batches (F-04).

### 5.9 Comparability with the 3800 result

The step 9 report §(D-R3-4) cites the 3800-only pass (3.24 → 3.27 ms) as context. That run had 4.3 times as many one-session samples. The baseline p95 has also moved between sessions:

| Run | Baseline one-session expiry p95 (ms) |
|---|---|
| 7.1 | 2.36 |
| 7.2 | 3.34 |
| 7.4a | 2.67 |
| 3800 | 3.24 |
| step 9 | **4.64** |

This shows host state and sample size moving the absolute level by about a factor of 2. The citation is accurate but not like-for-like.

### 5.10 Earlier expiry failures

The superseded first Stage 7.2 run (at 270 samples) failed concurrent `expiry` at +30 %. That run did change the expiry path: the 7.2 signup steps sit in `ensure_allowance_locked`, and the later correction changed exactly that path. **It is not evidence of pure noise and is not used as such.**

## 6. A/A variability investigation (P-D1)

**Method:**
- Two twins, `aa1` and `aa2`, both carrying the same O-1 schema and application.
- The same protocol as Option B: 400 and 8 × 50 cycles, 3 alternating rounds.
- Series of record: rounds 1–2 from attempt 1, and round 3 from attempt 2, after an objective repeat for CPU of 15.5 % against the 15 % limit.

**Independent recomputation from raw samples:** matches the report.

**Per-round checks:** 2 of 16 p95 comparisons fail, both concurrent round 2:
- renewal 70.87 → 76.68 (+5.81 ms);
- first sight 66.07 → 74.91 (+8.84 ms).

**Pooled one-session mean difference (`aa2` − `aa1`), independent bootstrap, seed 7, 4,000 resamples:**

| Scenario | Mean difference | 95 % interval | Report |
|---|---|---|---|
| renewal | +0.97 ms | [+0.68, +1.27] | [+0.67, +1.28] |
| first sight | +1.44 ms | [+1.17, +1.72] | [+1.17, +1.72] |

**Interpretation:**
- **Random variability.** Concurrent per-round p95 differs by up to ±9 ms between identical databases, so per-round concurrent checks are close to their noise floor.
- **Systematic environment difference.** The second-created twin is slower by about 3.5–5 % in mean, which is statistically clear. The cause is not identified (candidates: physical placement, OID and catalogue order, PostgREST instance, cache warm order). **Not confirmed.**
- **Actual performance difference.** None can exist between identical schemas, so P-D1 bounds what the environment alone can produce.

**Consistency with expiry:**
- In `perf-rev3`, the twin is always created first and the measured database second (`createDb('perf_twin')` then `createDb('perf_rev3')`, lines 261–262).
- A second-created penalty would bias every D-R3-4 comparison against the measured side.
- **Caveat:** P-D1 uses the end-to-end harness, not `perf-rev3`, so its effect size does not transfer directly. The direction matches the failure. The size needed for +26 % at p95 is larger than P-D1's +4.7 % and +5.7 % pooled one-session p95. With only 270 samples this cannot be resolved.

As required, **A/A is not used to invalidate D-R3-4.**

## 7. Option B implementation and performance assessment

**Recomputed from raw samples** (series of record `optionB/attempt-2`, nearest-rank p95, n = 390 per round one-session and 320 per round concurrent):

| Mode | Scenario | Per-round added p95 (ms) | Pooled added p95 (ms) | Result |
|---|---|---|---|---|
| one session | renewal | −0.06, −1.46, +0.03 | −0.19 | all pass |
| one session | first sight | −0.59, −1.58, +0.72 | −0.80 | all pass |
| 8 sessions | renewal | −2.32, −1.58, −1.48 | −0.25 | all pass |
| 8 sessions | first sight | +0.32, −4.82, −1.49 | −0.97 | all pass |

- **16 of 16 p95 comparisons pass both limits**, which is the report's 32 of 32 limit checks. The largest relative change is +2.2 %.
- **Independent bootstrap (one session, `74b` − `74a` mean):** renewal −0.70 [−0.99, −0.42], first sight −0.56 [−0.84, −0.29]. This matches the report.
- **Pre-batch checks:** 12 of 12 recorded, no competing workload, CPU 0.9–4.0 %. A defunct zombie was present before 11 batches (see §8).
- **Requests:** the trace in the archive shows 7,200/800 = 9 requests for 7.4a and 6,400/800 = **8 for O-1** (O1-D11 met).
- **Assessment:** Option B passes. O-1 removes one PostgREST round trip. The measured end-to-end saving (about 0.6–0.7 ms mean one-session) is consistent with that. In P-D3, server-side time rises by about +0.42 ms, because the combined function does more under one call. This is a net client-visible gain, not a server-time gain.

### 7.1 O-1 implementation review (objective C)

Reviewed in `20261218003860_invoice_write_classification.sql`:

**Security:**
- `record_subscription_invoice_paid` and `_failed` are `SECURITY DEFINER` with `search_path = ''`.
- EXECUTE goes to `service_role` only, revoked from `public`, `anon` and `authenticated`.
- The `app.*` helpers are `SECURITY INVOKER` with an empty `search_path`, and EXECUTE is revoked from everyone, including `service_role`.
- The postconditions assert these properties.

**Organisation isolation:**
- `app.subscription_invoice_context` resolves the subscription's owner **before any lock**, and raises `FORBIDDEN` (42501) on a mismatch.
- It re-reads `FOR UPDATE` with both keys after the lock.

**Lock order:**
- `app.lock_balance(org)`, then `subscriptions … FOR UPDATE`, then the existing `record_invoice_paid`. This is the same order as `record_invoice_paid`, and the re-entrant locks are harmless.
- `invoice_classification_context` is read after the lock (C-2).
- `READ COMMITTED` is enforced.

**SQL as the sole classifier:**
- `app.classify_subscription_invoice` implements rules 1–8. Rule 7 compares currency exactly (DV-1 rejected), and the application normalises case before the call.
- A null stored price fails closed to `price_not_stored_product`.
- The TypeScript oracle is used only in tests, per `o1-oracle`. The webhook path was not re-traced in this audit; the reliance is on the O-T5/O-T14 static tests.

**Pagination:**
- `lines_complete` must be a boolean. `false` yields `multiple_or_missing_lines` (non-standard, no credit).
- A Stripe error during pagination aborts before any invoice-derived write (O-T10). This is tested locally only (F-06).

**Idempotency and retry:** delegated to the unchanged `record_invoice_paid`, `record_invoice_non_standard` and `record_payment_failed`. No new write path.

**Rollback:**
- The 3860 rollback exists.
- The 3850 rollback refuses with `M7_4B_PERF_ROLLBACK_CHECK_FAILED` while either O-1 function exists (O1-D5).
- The 3800 rollback guard (U-2) was not re-read in this audit.

**Tests:**

| File | Tests |
|---|---|
| `stage74b-o1.test.ts` | 8 |
| `o1-classify` | 17 |
| `o1-inputs` | 8 |
| `o1-oracle` | 2 |
| `o1-webhook` | 23 |
| `o1-static` | unit |

- CI runs `test:unit`, `test:db` and `test:e2e`, and passed on `3f53444` and `0a1f02f`.
- The migration-project files (`stage74b-o1`, `o1-twins`, `o1-twin-cases`, the O-T6 differential) are **not** run by CI. Their results (725 differential tests, 0 differences) come from local runs only and were not re-executed by this audit (F-06).

**Unrelated regressions:** none identified. The one local `chaos/deadline` failure in the implementation report passed in CI.

**Conclusion:** no defect was found that would justify changing O-1.

## 8. Measurement protocol compliance and deviations

| Item | Assessment |
|---|---|
| Random Stripe ids instead of fixed seeds | Fixed seeds were impossible in the 7.4a fake. Disclosed in protocol §4 **before** the run, and the same on both sides. Ids are UUID-random keys; no timing effect is expected beyond index key distribution, and none was measured. Informational. |
| Option B round 1 repeat | A defunct watchdog process was flagged. The instrument was corrected (`0a1f02f`, committed before the repeat) to treat state-Z processes as non-competing, and the round was repeated once. A zombie uses no CPU, so the correction is sound. Strictly, though, the batch was invalidated by a check that was then changed. Disclosed. Informational. |
| Option A attempt 1 | The pre-check matched the operator's own shell. The batch ran and was then declared invalid and repeated once with a standalone check. This is an operator error, not an O-4 cause. The repeat is defensible, because a check that cannot see competing work is no check. Low (F-07). |
| P-D1 round 3 | CPU 15.5 % against 15 %: an objective cause, repeated once. Compliant. |
| P-D2 batch 9 | Pre-check CPU 14.8 %, just under the limit. Compliant, but marginal. Informational. |
| One repeat each | Satisfied everywhere. |
| D-R3-4 sizes | Defaults (270/360) instead of the 1,170/1,200 used in the runs of record. **F-01.** |
| D-R3-4 "every round" | The frozen protocol says D-R3-4 applies "in every round and pooled". The harness reports pooled values only, so per-round D-R3-4 checks were neither available nor evaluated. **F-02.** |
| D-R3-4 pre-check | One pre-check only, for 12 internal batches. The owner condition "before each batch" was not met for this run. **F-04.** |
| Evidence preservation | The Option A attempt 1 `jsonl` was deleted, and its content preserved as `precheck.json`. **F-07.** |

## 9. Option A diagnostic assessment (objective E)

**Results:**
- 8-session `W_inc` p95 5.43 ms pooled (per round 5.43, 5.28 and 5.89), against 5 ms. U-3 is open.
- `S_inc` p95 2.57 ms; probe-only `W_inc` p95 2.13 ms.
- The invalid attempt 1 read 4.77 ms pooled.
- P-D4 (O-T9 d, same subscription): execution p50/p95 27.2/33.0 ms; lock hold 19.2/26.7 ms; concurrent wait 18.3/34.8 ms.

**Workload and locks:**
- Option A measures the added server time of the invoice path under 8 parallel sessions on **different** organisations. Lock waits arise only within one organisation (`lock_balance`).
- P-D4 is the same-subscription worst case: a second webhook for the same organisation waits for the first's hold, about 19–27 ms.

**Billing and user-experience risk:**
- Low. Stripe webhooks for one subscription are rare and serialised by design.
- Tens of milliseconds of wait is far inside webhook time-outs.
- No credit correctness risk follows from latency: correctness comes from locks and idempotency, which are unchanged.

**Optimisation:**
- Not justified on this evidence alone.
- The margin above 5 ms (+0.43 ms) is of the same order as round-to-round variation (4.39–5.89 across both attempts).
- Whether Option A is a gate at all is U-3, an owner decision. This audit does not change its interpretation.

## 10. Statistical methodology assessment

**Correct:**
- Nearest-rank p95, pooling, a fixed bootstrap seed (20261218) and 10,000 resamples.
- All recomputations reproduced the reported values.

**Weaknesses:**
1. **p95 on 270 samples is a high-variance statistic.** A relative limit of 25 % at a baseline of about 4.6 ms means a 1.2 ms swing in the 14th-slowest sample fails the check.
2. **No raw or per-round output in `perf-rev3`.** This rules out bootstrap, per-round inspection and any check of the "every round" clause.
3. **Fixed creation order** confounds side with order (F-03).
4. **Asymmetric workload** on the measured side (`terms_lookup`, F-05).
5. **Multiplicity.** 22 measurements × 2 limits, plus per-round checks in Option B. The O-4 pack §3.3 already estimated about a 35 % chance of at least one per-round failure at zero true effect, for Option B alone. D-R3-4 adds 22 more tail checks, so with no true change at all, a gate failure somewhere is likely.

This is a property of the gate as designed. It is stated as context; it is not a reason to set the result aside.

## 11. Findings

| ID | Severity | Evidence | Technical explanation | Impact | Recommended action | Owner approval |
|---|---|---|---|---|---|---|
| F-00 | Medium | §2 | Auditor = implementer = step 9 operator | Reduced assurance; self-confirmation risk | A separate-party review of this audit and of O-1 before acceptance | Yes |
| F-01 | **High** | `drr34` config `cycles_single` 100, `cycles_per_session` 25; earlier runs 400/50 (1,170 samples); protocol §103 command without size variables | The D-R3-4 run used about a quarter of the sample size of the runs of record. The p95 rests on about 14 samples | The failing measurement has low power and is not comparable to the cited 3800 pass. The 21/22 result **stands as measured** | Any future D-R3-4 run states its sizes explicitly in the frozen protocol, matching the method of record (400 / 8 × 50) | Yes (a protocol amendment and any re-run) |
| F-02 | Medium | `perf-7.4b-o1-vs-7.4a.json` holds pooled summaries only | `saveEvidence` writes p50/p95/p99 only; per-round results are not computed | The expiry p95 is unverifiable; the protocol's "every round" clause cannot be evaluated for D-R3-4 | The harness keeps raw samples and per-round results | Yes (a test-file change) |
| F-03 | Medium | `perf-rev3.test.ts` lines 261–262; P-D1 bootstrap | The measured database is always created second; in A/A the second twin is about 1–1.4 ms slower in mean | A possible systematic bias against the measured side. **Hypothesis**, unconfirmed for this harness | Alternate or randomise creation order and record it, or add an A/A control inside `perf-rev3` | Yes |
| F-04 | Low | `drr34/attempt-1/drr34.runner.jsonl`: one pre-check | Twelve internal batches run in one process | The owner condition "check before each batch" was not met for D-R3-4 | Per-batch pre-checks inside the harness, or one process per batch | Yes |
| F-05 | Low | `perf-rev3.test.ts` lines 173–174 | The measured side runs `terms_lookup` between allocation and hold | Workload asymmetry; small cache and timing effect; present in the passing 3800 run too | Time it in a separate phase, or run an equivalent call on the twin | Yes |
| F-06 | Low | `ci.yml` runs unit/db/e2e only | Migration-project O-1 tests (O-T6 differential, O-T10 twins, `stage74b-o1`) are local-only evidence | Weaker reproducibility for O-1 correctness claims | Add them to CI, or record a CI-equivalent run | Yes (a CI change) |
| F-07 | Low | Step 9 report §4; archive | Operator shell self-matches (×3); the Option A attempt 1 runner `jsonl` was deleted, with content kept in `precheck.json` | Minor evidence-preservation and procedure deviations; no valid data lost | Pre-checks run only as standalone processes; never delete evidence files | No |
| F-08 | Informational | `trigger_function_stats` = `[]` | `track_functions` not enabled on the perf databases | No server-side function timing for the `expiry` path | Enable function tracking in the perf harness | Yes (a test-file change) |
| F-09 | Informational | P-D2 | 8-session p95 for O-1 against the 3850 reference fails in round 3 (+12.55 and +8.07 ms); mean intervals include 0 | Consistent with concurrent noise (compare P-D1 ±9 ms); not a gate | None beyond F-01 to F-03 | No |
| F-10 | Informational | Option A, P-D4 | `W_inc` p95 5.43 ms > 5 ms; same-organisation hold about 19–27 ms | Latency only; no correctness risk | U-3 decides the status; no optimisation is justified yet | Yes (U-3) |
| F-11 | Informational | `terms_lookup` concurrent p95 8.52 ms | Standalone RPC measurement, not one of the 22 | Reported as measured | Track under U-3/U-4 | No |

No Critical finding. **No defect was found in O-1.**

## 12. Root-cause assessment

**Confirmed facts:**
- No function on the `expiry` path was changed by 3700 to 3860.
- No trigger, index or policy was added on `expiry` tables.
- The D-R3-4 measured database runs the same SQL workload as in the passing 3800-only run.
- The step 9 D-R3-4 run used 270 one-session samples against 1,170 in the runs of record.
- The failing p95 cannot be recomputed.
- A/A shows a statistically clear shift between identical databases of about 3.5–5 % in mean, and up to ±9 ms at concurrent per-round p95.
- The baseline expiry p95 varied from 2.36 to 4.64 ms across sessions.

**Hypotheses (not confirmed):**
1. Tail sampling noise at n = 270, with the p95 decided by about 14 samples. **Most likely.**
2. A creation-order bias against the second-created (measured) database.
3. Burst-related background work (WAL, checkpoint, autovacuum) landing unevenly in the one-session `expiry` window.
4. An effect of the larger catalogue (7 functions). Considered negligible; unmeasured.

**Genuine regression:** no mechanism was found, and the concurrent result (+0.6 %) argues against one. It cannot be excluded on the evidence held. That is why the verdict is B and not "noise confirmed".

## 13. Recommended corrective actions

None of these is implemented by this audit. Each needs owner approval.

1. **Preserve O-1 unchanged.** No change to `ensure_current_allowance` or O-1 is justified.
2. **Harness evidence (F-02, F-08):** `perf-rev3` keeps raw samples per batch and per round, and enables function tracking.
3. **Harness design (F-03, F-04, F-05):**
   - alternate or randomise database creation order and record it;
   - pre-check before every internal batch;
   - make the workload symmetric, or time `terms_lookup` separately.
4. **Protocol (F-01):** any future D-R3-4 verification states 400 / 8 × 50 cycles explicitly, frozen and committed before the run, with the treatment of its result stated in advance. **D-R3-4 thresholds stay unchanged.** The step 9 result stays 21/22 whatever a later run shows.
5. **CI (F-06):** add the O-1 migration-project tests, or a recorded CI-equivalent run.
6. **Independence (F-00):** have a separate party review O-1 and this audit.

## 14. Outstanding risks and limitations

- This audit is not independent of the implementer (F-00).
- The failing p95 is unverifiable from the evidence (F-02).
- **Not re-executed by this audit:** functional tests, the O-T6 differential and the rollbacks. The reliance is on CI for unit, db and e2e, and on local reports for the migration project.
- The 3800 rollback guard and the application webhook path were not re-read line by line in this audit.
- The cause of the A/A shift is unknown.
- U-3, U-4, U-6, F-13 and F-14 stay open. N10 and the production blockers stand.
- Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off**.

## 15. Final independent verdict

**B — measurement variability is likely, and the gate is still failed.**

- **D-R3-4:** **21/22, FAILED**, as measured and as formally recorded. Nothing in this audit changes that result.
- **Option B:** passed, 32 of 32 limit checks, independently recomputed.
- **O-1:** no defect found; preserve unchanged.
- **Stage 7.4b:** NOT ACCEPTED. Production is not authorised.

---

### Prohibited actions: confirmation

During this audit:
- No application code, migration, test, script, configuration, decision record, specification, protocol or step 9 report was modified. Only this file was added.
- No performance measurement was run or repeated, and no database was created.
- The detached 7.4a checkout was not recreated.
- No deployment, hosted migration, live Stripe, e-mail or AI call was made.
- No switch was changed.

Read-only `gh api` calls checked two CI runs.
