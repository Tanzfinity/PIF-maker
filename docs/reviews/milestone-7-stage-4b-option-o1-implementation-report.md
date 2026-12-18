# Stage 7.4b Option O-1 — Implementation report, steps 1–8

**Status:** O1-D10 APPROVED — O-1 IMPLEMENTATION AUTHORISED — STEPS 1–8 COMPLETED — O1-D7 AND O-4 AWAITING OWNER DECISION — PERFORMANCE ACCEPTANCE PENDING — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

**Authority and baseline:**
- authority: O1-D10, approval recorded in `35033f4` (`milestone-7-stage-4b-option-o1-d10-owner-decision.md` §11);
- specification: revision 6 (`9022374`);
- application pin: `39e04be`;
- environment: local disposable databases and Stripe fakes only.

**Next:** the decision pack for step 9 is `milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md`.

---

## 1. Commits

| Commit | Content |
|---|---|
| `35033f4` | Owner approval of O1-D10 recorded (documentation) |
| `90bf521` | Migration 3860, its rollback, the 3850 rollback guard, the `stripe.ts`/`webhook.ts` integration, fake Stripe line listing, tests O-T3 to O-T5, O-T7, O-T8, O-T12, O-T13 |
| `11c26d5` | O-T6 differential harness (R and N twins, PostgREST per side, reference 3850 invoice path); shared generator. CI failed at "Lint, format, typecheck" (formatting); fixed in `af81590` |
| `af81590` | O-T6 scenario suite, marker rules, O-T14 static and pin checks. CI run 50355006366: **success** |
| `5ff7b50` | O-T9b C1 race, O-T10 failure atomicity and pagination error, O-T11 multiple open requests (twins) |
| `ccd12f9` | O-T11 structural refusals and pre-lock FORBIDDEN; O-T9 (a), (c), (d), (e) |
| `3f53444` | O-T1 migration, refusals, rollback, re-application; O-T2 3850 rollback guard |
| this commit | This report, the decision pack, register and status |

## 2. Files changed since `35033f4` (25 files)

**Production:**
- `supabase/migrations/20261218003860_invoice_write_classification.sql`, new: the five functions;
- `supabase/rollback/20261218003860_invoice_write_classification.down.sql`, new;
- `supabase/rollback/20261218003850_invoice_read_context.down.sql`: O1-D5 guard, +5 lines;
- `lib/payments/webhook.ts`: invoice path calls the two public functions; currency `toUpperCase()` during extraction (DV-1); line completion;
- `lib/payments/stripe.ts`: `listInvoiceLines`.

**Tests:**
- `tests/integration/db/`: `o1-classify`, `o1-oracle`, `o1-webhook` and `o1-inputs`; `invoice-read-context-webhook` adjusted to the new path;
- `tests/migration/`: `o1-differential`, `o1-twins`, `o1-twin-cases` and `stage74b-o1`;
- `tests/o1diff/`: scenarios, snapshot, setup and `webhook-r`;
- `tests/support/`: `o1-env`, `o1-gen`, `o1-invoices`, `reference/invoice-path-3850.ts` and `fake-stripe.ts`;
- `tests/unit/o1-static.test.ts`;
- `vitest.o1-diff.config.mts`.

No other application file, migration, switch, catalogue value or Stripe object was changed.

## 3. Migration and rollback (O-T1, O-T2)

All run by the Supabase CLI on throwaway clones (`tests/migration/stage74b-o1.test.ts`): **18/18, first run.**

**Apply 3860 on 3850:**
- exactly the five functions are added;
- the schema dump is otherwise identical;
- rows are unchanged;
- the version is recorded.

**Refusals change nothing.** Each was checked with a schema, function, row and version snapshot before and after:
- 3860 on a 3800-only schema;
- each of the three switches on;
- each of the five names present under another signature;
- the 3860 rollback without 3860.

**Rollback and re-application:**
- the 3860 rollback restores the 3850 schema and functions exactly, with rows unchanged;
- re-application gives identical function definitions;
- then the 3860, 3850 and 3800 rollbacks succeed in that order;
- 3900 is never touched.

**O-T2, the O1-D5 guard.** The 3850 rollback refuses in each of these cases:
- the paid function only;
- the failed function only;
- both;
- a paid-named function under another signature;
- a failed-named function under another signature.

Each was checked through the CLI and again in one session. The snapshot was identical, and no `pif.m3850_rb_defs` setting was left. The existing `stage74b-read-context` assertions pass (7/7).

## 4. Database, security and permissions

| Test | Result |
|---|---|
| O-T3: signatures, definer/invoker, volatility, `search_path`; no PUBLIC; `anon`/`authenticated` denied; `app.` helpers refused to `service_role`; `INVALID_ISOLATION` under repeatable read and serializable, nothing written | `o1-classify` 17/17 (with O-T4) |
| O-T11 S: S1–S7 on both paths, plus paid S1/S2 and failed S1; exact text, code 22023, nothing written (counts and fingerprints of every touched table) | 41 cases pass (`o1-inputs`) |
| NOT_FOUND on both paths, P0002, exact text, nothing written | pass |
| FORBIDDEN (42501) for another organisation's subscription; **no row or transaction-id lock** (`pg_locks` from a second session, transaction kept open); positive control for the owning organisation shows the `credit_balances` RowShareLock and a transaction id; both paths | pass |
| FORBIDDEN on another organisation's payment row (regular, non-standard, failed), nothing written | pass |
| O-T15: `reconcile_balances()` and `reconcile_lots()` return 0 rows after `o1-webhook` and `o1-inputs` | pass |

## 5. O-T1 to O-T15

| Test | Where | Result |
|---|---|---|
| O-T1, O-T2 | migration harness | 18/18 (§3) |
| O-T3, O-T4 | `o1-classify` | 17/17. The 64 failing-condition subsets with tax off and `stripe_tax`, plus named cases 1–11b, match the oracle (11b is SQL-only, as specified) |
| O-T5 | `o1-oracle` | 2/2. The generated run (`O1_CASES` default 5,000) earlier gave 5,073 cases and 0 disagreements |
| O-T6 | differential (§6) | 0 differences |
| O-T7 | `o1-webhook` | pass (§7) |
| O-T8 | `o1-webhook` | deferral boundary ±1 ms and 24 h, paid and failed, U-1; millisecond truncation: pass |
| O-T9 (a) | `o1-inputs` | 8 concurrent deliveries give one payment, one allowance, one allocation |
| O-T9 (b), C1 race | twins | **reproduced on R (3850):** an acceptance committed between the context read and the write leaves the invoice `non_standard / price_not_stored_product` while the terms of the period are already `plan_basic`. **N (3860):** the same interleaving gives `regular / plan_basic`. Function level, both lock orders: serialised by the balance lock, and the result equals that serial order |
| O-T9 (c) | `o1-inputs` | a 7.4a change made pending concurrently; the invoice waits on the lock and is `change_pending` |
| O-T9 (d) | `o1-inputs` | informational (§9) |
| O-T9 (e) | `o1-inputs` | paid/failed, same and different invoices, both orders, `lock_timeout` 10 s: no deadlock; equal to serial application on an identical fixture |
| O-T10 | twins (N) | trigger raising on the `payments` insert and, separately, on the allowance insert: 500; the canonical snapshot (O-T6 mapping) is identical apart from the `stripe_events` row; the retry records once. Pagination error, variants (a) (legacy annual: the observation allocates month 2) and (b) (renewed, unpaid: no allocation): 500; state equals the post-observation snapshot; the retry records once; a further redelivery changes nothing |
| O-T11 | `o1-inputs`, twins, scenarios | S (§4); class A recorded non-standard; clamp −0.5 → 0; W1–W5 give 500 with nothing written and the same text after the prefix on R and N; more than one open request gives 500 and `plan_change_requests: multiple open requests` on R and N, nothing written |
| O-T12 | `o1-webhook`, scenarios | duplicates, reconciliation replay, F-13 and F-14 pinned (characterisation only) |
| O-T13 | `o1-webhook` | historical terms: pass |
| O-T14 | `o1-static` (unit) | 12/12. SQL body rules and helper order; TypeScript declaration identity against pin `39e04be` within the permitted lists; `emails.ts` closure and reference copies byte-identical |
| O-T15 | §4 | pass |

**Earlier failed attempts, not hidden (all corrected in the tests, never in the product):**
- Scenario trials: wrong fixture periods; a vacuous review count, now counting jobs; F-14 resolution outcome.
- Full differential runs 1 to 3: grant assertion, `has_more` reason masking, file order between sides, and three concurrency tests listed as nondeterministic, each with its reason.
- `o1-twin-cases` run 1: 6 of 10 failed. Canonical id numbering shifted because of the new event row, the variant (a) fixture did not allocate, and the O-T11 copy collided with the schedule-owner index. Run 2: 10/10.
- `o1-inputs` run 1: 51 of 53 failed, on a wrong balance column name and a lock call as the wrong role. Run 2: 53/53.

## 6. Differential (O-T6)

The final run after the twin refactor matches the pre-refactor run:

| Measure | Result |
|---|---|
| Tests per side | 734 |
| Compared | 725 |
| Canonical rows | 15,130 |
| Differences | **0** |
| N failures | 0 |
| Not comparable | 3 (expected R failures: O-1-only behaviour) |
| Nondeterministic | 6 (listed with reasons: T-11, five concurrent deliveries, 50 × 10 shuffled, T-26 overlapping sweeps, T-19, T-10) |

**Negative controls:**
- currency upper-casing removed from N gives 964 differences;
- `billed_product_key` `< 0` changed to `<= 0` gives 63 differences in 46 tests.

Both mutations were restored and verified with `cmp` and `git diff`.

## 7. PostgREST request counts (O-T7, O1-D11)

| Path | Requests |
|---|---|
| Regular `invoice.paid` | **8** |
| `invoice.payment_failed` | **7** |
| Non-standard, first recording | 8 |
| Non-standard, duplicate | 7 |
| Deferred | 6 |
| Duplicate subscription | 6 (unchanged) |

- The optional requests (`TERMS_CHANGED`, ended or cancellation, withdraw and its job) add +1 each, as specified.
- `has_more` adds Stripe calls only, never a PostgREST request.
- No old-path function is requested over HTTP.

The counts are required, not sufficient.

## 8. Regression and CI

| Check | Result |
|---|---|
| Unit | 502/502 |
| `tsc` | clean |
| ESLint | clean |
| `prettier --check .` | clean |
| Production build | pass |
| Full db project | 685 passed, 1 failed, of 686 |
| Migration harness O-1 files | `stage74b-o1` 18/18; `o1-twin-cases` 10/10; `stage74b-read-context` 7/7; differential pass |

**The one failure:** `chaos/deadline.test.ts`, "a stalled worker … the new owner completes exactly once". In this long-lived local database, worker B's in-process render of the test's own job fails with `RENDER_FAILED`. It fails 3 times out of 3 when run alone.
- The test exercises the Stage 4 job runner and PDF renderer. No file it uses was changed by O-1.
- It **passed in CI** on `af81590` (run 50355006366), which contains all O-1 production code.
- It is reported as a local environment failure and was not changed.

**CI:** run 50361157914 on `3f53444` (the last code and test commit) passed on the first attempt. The documentation commit that follows is `[skip ci]`.

## 9. O-T9 (d), informational only

There is no threshold, and D-R3-4 does not apply.

**Workload:** 1,000 lines, distinct non-plan prices, amounts ≥ 0, no proration; 30 runs.

| Measure | p50 | p95 |
|---|---|---|
| Execution of `record_subscription_invoice_paid` | 26.1 ms | 33.1 ms |
| Before the lock (FORBIDDEN call with the same input) | 7.4 ms | 10.0 ms |
| Estimated lock hold (difference) | 19.0 ms | 25.0 ms |
| Wait of a concurrent same-organisation `lock_balance` (10 runs) | 19.7 ms | 25.2 ms |

## 10. Limitations

- **Step 9 was not run:** Option B, Option A, the 22 D-R3-4 measurements and the diagnostics P-D1 to P-D4.
- **Criterion 10 is not met and not marked complete.**
- All results are local (a 4 vCPU container, PostgreSQL 17.12, Node 22) with fake Stripe. Nothing was checked against real Stripe.
- Nondeterministic O-T6 tests are excluded from the comparison only, with reasons. They still run and pass on N.
- F-13 and F-14 are pinned as today's behaviour, not fixed.

## 11. Safeguards confirmed

- Switches `plan_changes`, `credit_rollover` and `signup_credits` stay **off** in the shared database and every twin. Tests turn `plan_changes` on only locally and per test, and off again.
- No production or preview deployment, hosted migration, live Stripe, customer e-mail, live AI or paid service.
- OD-2b and migration 3900 untouched.
- D-R3-4 unchanged.
- No secret printed or committed. The PostgREST env files are mode 600 and deleted after use.
- No approved decision was changed, and no stop condition of §7 was triggered.

**No O1-D7 or O-4 work was done:**
- no detached checkout of `2ec84d5`;
- no Option B comparison;
- no substitute comparison;
- no method was chosen.
