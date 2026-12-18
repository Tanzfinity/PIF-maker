# Stage 7.4b Option O-1, step 9: performance verification evidence report

**Date:** 2026-12-18.

**Authority:**
- O1-D7 and O-4, approved by the owner on 2026-12-18. Decision pack: `docs/reviews/milestone-7-stage-4b-option-o1-d7-o4-decision-pack.md` §6.
- Frozen protocol: `docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md`. Frozen at `48dc566`; correction in its §7 at `0a1f02f`. Both were pushed before the measurements they govern.
- CI run 50368192283 on `0a1f02f` passed on its first attempt. Run 50367173883 on `48dc566` was cancelled by the push of `0a1f02f`.

**Scope:**
- Local disposable databases, local PostgREST and fake Stripe only.
- Switches `plan_changes`, `credit_rollover` and `signup_credits` were **off** throughout. The harness asserted this before every Option B batch, and it was re-checked after cleanup.
- No hosted database, deployment, live Stripe, customer e-mail, live AI or paid service was used.
- No migration 3900 and no OD-2b work.

## 0. Result

| Gate | Result |
|---|---|
| **Option B against 7.4a** (criterion 10; 12 per-round and 4 pooled checks, each against both limits) | **32 of 32 limit checks pass.** All 12 batches of the series of record are valid. |
| **Request count** (O1-D11: 8 for a regular `invoice.paid` on O-1) | **8** (6,400 requests over 800 calls, one session and eight sessions). 7.4a uses 9. |
| **22 standard D-R3-4 measurements** | **FAILED: 21 of 22 pass.** One-session `expiry`: p95 4.64 → 5.85 ms. That is +1.21 ms (within 5 ms) and **+26.1 % (above 25 %)**. |
| Option A (reported; U-3 is the owner's) | 8-session workload `W_inc` p95 is 5.43 ms pooled; per round 5.43, 5.28 and 5.89 ms. |
| P-D1 to P-D4 (diagnostic) | done; §6 |

**The step 9 performance gate is FAILED.** D-R3-4 needs every measurement to pass, and one valid measurement does not.

Under the owner's conditions this failure is final for this run:
- it was not re-run;
- it was not averaged away;
- no other comparison was substituted for it;
- the A/A diagnostic is not used to excuse it.

Work stops here for the independent technical audit and the owner's decision.

**Status:** O1-D7 APPROVED — O-4 APPROVED — STEP 9 EXECUTED — PERFORMANCE GATE FAILED (D-R3-4 21/22) — PERFORMANCE ACCEPTANCE NOT GRANTED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.

## 1. Environment

| Item | Value |
|---|---|
| Host | this container: 4 vCPU, 15 GB RAM, Linux 6.18.44 |
| Database | PostgreSQL 17.12 (local Supabase stack) |
| PostgREST | `postgrest/postgrest:v16.7`, one container per twin, called directly (no gateway) |
| Node / Vitest | v22.23.5 / 5.1.2 |
| Branch side | `48dc566` for the formal Option B; `0a1f02f` for everything after the correction. The application code is the same in both: the only changes are the runner and the protocol document. |
| 7.4a side | detached worktree of `2ec84d5` (O1-D7), `npm ci` from its own lockfile (449 packages) |
| Bootstrap | 10,000 resamples per side, seed 20261218; nearest-rank percentiles |

**Worktree copy (O1-D7).**

The only file copied into the worktree was `tests/migration/perf-invoice-e2e.test.ts`. Its SHA-256 there was `74641a01…3c3b1b`, equal to the frozen file. The worktree's own files `harness.ts` (`cdae35db…d930b4`) and `vitest.config.mts` (`fe2db804…13547c4`) were already byte-identical to the branch.

The 7.4a side ran its own files, unchanged:
- `tests/support/fake-stripe.ts` (`a8f51b3c…f4a0b8`);
- `lib/payments/webhook.ts` (`96113c8e…5ca7`).

Nothing in the worktree was modified or committed.

## 2. Protocol adherence and every irregularity

Every invalid or discarded run is listed below. No valid batch was re-run, and no sample was removed.

| # | Run | What happened | Handling |
|---|---|---|---|
| 1 | Option B attempt 1 | Round 1 single `74a` ran (valid). The pre-batch check before round 1 single `74b` found `[vitest-watchdog] <defunct>`: a zombie of side a's finished vitest, not yet reaped. Host CPU was 3.5 %. | Round 1 invalid by the rule. Instrument corrected (defunct processes are recorded, not counted; protocol §7, `0a1f02f`) **before** the repeat. Round 1 repeated **once**. The series of record is `attempt-2`: round 1 is the repeat, rounds 2 and 3 are their first attempts. The valid attempt-1 batch is kept in the evidence and is not of record. The zombie then appeared before 11 of the 12 batches, which shows the correction was necessary. |
| 2 | Option A attempt 1 | I chained the pre-check and the vitest run in one shell. The check matched that parent shell's own command line ("vitest") and reported a competing workload (CPU 2.7 %, no other process, no active backend). The run went ahead anyway. | Treated as invalid by the rule. Data kept as `attempt-1-invalid`. Repeated **once** with a standalone pre-check (passed). The repeat is reported. |
| 3 | P-D1 (A/A) round 3 | The check before round 3 concurrent `aa2` measured host CPU at 15.5 % over 2 s (limit 15 %), right after the previous 8-session batch. No foreign process, no active backend. | Round 3 invalid by the rule. Repeated **once** (all 4 batches passed). The reported P-D1 uses rounds 1–2 of attempt 1 and round 3 of attempt 2. |
| 4 | P-D3 attempt 1 | Same chained-shell match as #2. No batch ran. In the same call the `track_functions` setting was refused for role `postgres`. | Nothing measured. Settings applied as `supabase_admin`, then the batch ran from its script file alone. |
| 5 | P-D4 pre-check | Same chained-shell match. No measurement ran. | Standalone pre-check passed, then P-D4 ran. |
| 6 | Stripe id seeds (O-4 §3.3) | The 7.4a fake has no seed. Seeding it would mean changing the detached checkout, which O1-D7 forbids. | Stated in the frozen protocol §4 before the run: random ids on both sides, as in the method of record. The bootstrap seed is fixed and all raw samples are kept. |

**Every 22-measurement and Option B run of record had a passing standalone pre-check.**

**Lesson recorded.** Items 2, 4 and 5 were my procedural errors: I chained commands in one shell. They show the check works, and they caused no valid data to be dropped or re-run. Subsequent runs used separate calls or script files.

## 3. Option B against 7.4a (formal, of record)

Sides:
- **a:** `m7_e2e_74a`, migrations up to 3700, `2ec84d5` application.
- **b:** `m7_e2e_74b`, + 3800, 3850 and 3860, O-1 application.

Every timed call returned 200 `processed`. Reconciliation was 0 balance rows and 0 lot rows in every batch.

**One session, renewal (ms):**

| | n a/b | a p50 | a p95 | a mean | b p50 | b p95 | b mean | added p95 | relative | ≤ 5 ms | ≤ 25 % |
|---|---|---|---|---|---|---|---|---|---|---|---|
| round 1 | 390/390 | 28.59 | 35.03 | 29.01 | 27.80 | 34.98 | 28.24 | −0.06 | −0.2 % | pass | pass |
| round 2 | 390/390 | 28.57 | 34.80 | 29.07 | 28.14 | 33.34 | 28.52 | −1.46 | −4.2 % | pass | pass |
| round 3 | 390/390 | 29.17 | 35.38 | 29.57 | 28.28 | 35.41 | 28.77 | +0.03 | +0.1 % | pass | pass |
| pooled | 1170/1170 | 28.77 | 35.03 | 29.21 | 28.07 | 34.84 | 28.51 | −0.19 | −0.5 % | pass | pass |

Bootstrap 95 %: p95 difference [−1.52, +0.69] ms; mean difference [−0.99, −0.42] ms.

**One session, first sight (ms):**

| | n a/b | a p50 | a p95 | a mean | b p50 | b p95 | b mean | added p95 | relative | ≤ 5 ms | ≤ 25 % |
|---|---|---|---|---|---|---|---|---|---|---|---|
| round 1 | 390/390 | 27.55 | 34.59 | 28.17 | 27.09 | 34.01 | 27.37 | −0.59 | −1.7 % | pass | pass |
| round 2 | 390/390 | 27.26 | 33.40 | 27.75 | 27.04 | 31.82 | 27.15 | −1.58 | −4.7 % | pass | pass |
| round 3 | 390/390 | 27.60 | 33.40 | 28.20 | 27.46 | 34.12 | 27.91 | +0.72 | +2.2 % | pass | pass |
| pooled | 1170/1170 | 27.43 | 34.06 | 28.04 | 27.18 | 33.26 | 27.48 | −0.80 | −2.3 % | pass | pass |

Bootstrap 95 %: p95 difference [−1.83, +0.21] ms; mean difference [−0.84, −0.29] ms.

**Eight sessions, renewal (ms):**

| | n a/b | a p50 | a p95 | a mean | b p50 | b p95 | b mean | added p95 | relative | ≤ 5 ms | ≤ 25 % |
|---|---|---|---|---|---|---|---|---|---|---|---|
| round 1 | 320/320 | 54.57 | 77.09 | 55.73 | 56.31 | 74.77 | 57.39 | −2.32 | −3.0 % | pass | pass |
| round 2 | 320/320 | 51.01 | 72.20 | 52.61 | 53.30 | 70.62 | 53.68 | −1.58 | −2.2 % | pass | pass |
| round 3 | 320/320 | 54.08 | 76.07 | 55.95 | 54.70 | 74.59 | 55.48 | −1.48 | −1.9 % | pass | pass |
| pooled | 960/960 | 53.67 | 74.36 | 54.76 | 54.62 | 74.11 | 55.52 | −0.25 | −0.3 % | pass | pass |

Bootstrap 95 %: p95 difference [−3.93, +1.93] ms; mean difference [−0.24, +1.77] ms.

**Eight sessions, first sight (ms):**

| | n a/b | a p50 | a p95 | a mean | b p50 | b p95 | b mean | added p95 | relative | ≤ 5 ms | ≤ 25 % |
|---|---|---|---|---|---|---|---|---|---|---|---|
| round 1 | 320/320 | 53.69 | 73.59 | 53.74 | 54.54 | 73.92 | 55.30 | +0.32 | +0.4 % | pass | pass |
| round 2 | 320/320 | 49.70 | 69.85 | 51.04 | 50.96 | 65.03 | 51.18 | −4.82 | −6.9 % | pass | pass |
| round 3 | 320/320 | 53.14 | 71.42 | 54.11 | 51.14 | 69.93 | 51.39 | −1.49 | −2.1 % | pass | pass |
| pooled | 960/960 | 52.57 | 71.31 | 52.96 | 52.09 | 70.34 | 52.63 | −0.97 | −1.4 % | pass | pass |

Bootstrap 95 %: p95 difference [−4.30, +1.73] ms; mean difference [−1.27, +0.59] ms.

**Per batch:**
- Host CPU was 32.5–33.2 % (one session) and 84.1–86.1 % (eight sessions).
- Event-loop p95 was 1.70–2.48 ms.
- Measured phases were 33.9–35.3 s (one session) and 8.6–9.5 s (eight sessions).
- The full table is in `optionB/attempt-2/analysis.md` in the evidence.

**Reading.** For one session, O-1 is faster than 7.4a on the mean. The bootstrap intervals exclude 0: −0.42 to −0.99 ms for renewal and −0.29 to −0.84 ms for first sight. This agrees with the specification's estimate (§14.4: −0.2 to −0.6 ms). For eight sessions, the intervals include 0.

**Request trace (O1-D11; separate traced batches, not of record):**

| Side | Calls | Requests | Per call | Endpoints |
|---|---|---|---|---|
| 7.4a (`2ec84d5`) | 800 + 800 | 7,200 + 7,200 | **9** | `begin_stripe_event`, `org_for_stripe_customer`, `product_for_stripe_price`, `live_subscription_conflict`, `observe_subscription`, `record_invoice_paid`, `link_payment_charge`, `enqueue_job`, `finish_stripe_event` |
| O-1 | 800 + 800 | 6,400 + 6,400 | **8** | `begin_stripe_event`, `org_for_stripe_customer`, `subscription_observation_context`, `observe_subscription`, `record_subscription_invoice_paid`, `link_payment_charge`, `enqueue_job`, `finish_stripe_event` |

Each 800 is 400 cycles × 2 timed calls, including warm-up. Each row covers one one-session and one eight-session batch.

## 4. The 22 standard D-R3-4 measurements (of record): FAILED

Command: `M7_MIGRATION=1 M7_PERF_O1=1 npx vitest run --project migration tests/migration/perf-rev3.test.ts`.
- Twin: 3100–3700, switches off.
- Measured: 3100–3700 + 3800, 3850 and 3860, switches off.
- Rounds: 3 alternating; 100 one-session cycles; 8 × 25 eight-session cycles; 10 warm-up cycles.
- The standalone pre-check passed.
- Reconciliation after the run: 0 rows.

| Operation | One session p95 before → after | added | relative | verdict | Eight sessions p95 before → after | added | relative | verdict |
|---|---|---|---|---|---|---|---|---|
| admin_adjustment | 4.47 → 4.05 | −0.42 | −9.3 % | pass | 10.63 → 10.74 | +0.11 | +1.1 % | pass |
| allocation | 7.62 → 7.73 | +0.11 | +1.4 % | pass | 20.47 → 19.54 | −0.93 | −4.5 % | pass |
| commit | 8.43 → 7.51 | −0.91 | −10.8 % | pass | 15.96 → 17.96 | +2.00 | +12.5 % | pass |
| dispute_hold | 5.56 → 5.53 | −0.03 | −0.5 % | pass | 12.68 → 13.49 | +0.81 | +6.4 % | pass |
| dispute_release | 5.65 → 5.69 | +0.04 | +0.7 % | pass | 12.73 → 12.55 | −0.18 | −1.4 % | pass |
| **expiry** | **4.64 → 5.85** | **+1.21** | **+26.1 %** | **FAIL (relative)** | 11.73 → 11.80 | +0.07 | +0.6 % | pass |
| grant | 5.14 → 5.08 | −0.05 | −1.1 % | pass | 11.58 → 12.70 | +1.12 | +9.7 % | pass |
| purchased_hold | 9.96 → 9.63 | −0.33 | −3.3 % | pass | 19.41 → 20.27 | +0.86 | +4.4 % | pass |
| refund | 4.62 → 4.15 | −0.47 | −10.1 % | pass | 10.58 → 10.88 | +0.29 | +2.8 % | pass |
| release | 5.50 → 5.76 | +0.26 | +4.7 % | pass | 12.72 → 12.05 | −0.66 | −5.2 % | pass |
| subscription_hold | 9.46 → 10.10 | +0.64 | +6.8 % | pass | 23.95 → 22.94 | −1.01 | −4.2 % | pass |

**Result: 21 of 22 pass both limits. One-session `expiry` fails the 25 % relative limit.** Its p99 was 6.42 → 8.12 ms (+26.4 %).

Facts for the audit. These are not an excuse, and they do not change the verdict:
- 3850 and 3860 only **create** new functions (`subscription_observation_context`, `invoice_classification_context`, `app.classify_subscription_invoice`, `app.billed_product_key`, `app.subscription_invoice_context`, `record_subscription_invoice_paid` and `record_subscription_invoice_failed`).
- Neither replaces `ensure_current_allowance` (the operation timed as `expiry`) nor adds a trigger.
- The same expiry measurement passed against 3800 alone in the Stage 7.4b implementation (3.24 → 3.27 ms, +1.1 %).

Whether this is noise or a real effect is not established. The diagnostics do not decide it, and under D-R3-4 the gate fails either way.

**Terms lookup (reported as measured; added latency against 5 ms):**
- one session: p95 2.99 ms (pass);
- eight sessions: p95 8.52 ms (**above 5 ms**).

This is not one of the 22. The earlier 7.4b figure was 6.75 ms.

## 5. Option A (reported; U-3 is the owner's decision)

Command: `M7_MIGRATION=1 M7_DIAG_O1=1 npx vitest run --project migration tests/migration/perf-terms-paired.test.ts`. It uses paired per-cycle increments, run on the O-1 schema.

| Mode | W_inc p50 / p95 / p99 (ms) | S_inc p50 / p95 / p99 (ms) | n |
|---|---|---|---|
| workload, one session | 0.27 / 1.59 / 3.34 | 0.23 / 0.53 / 1.39 | 570 |
| probe only, one session | 0.21 / 0.74 / 1.62 | 0.18 / 0.32 / 0.57 | 1170 |
| workload, 8 sessions | 0.30 / **5.43** / 7.87 | 0.27 / 2.57 / 4.44 | 960 |
| probe only, 8 sessions | 0.26 / 2.13 / 2.98 | 0.22 / 0.99 / 1.41 | 960 |

**Per round, 8-session workload W_inc p95:** 5.43, 5.28 and 5.89 ms.

The invalid attempt 1 (§2 #2) measured 5.59, 4.39 and 5.80 ms per round, and 4.77 ms pooled. Earlier figures:
- 7.4b on 3800: 4.86 ms pooled; per round 4.66, 4.47 and 5.89 ms.

Whether a 5 ms or 25 % limit applies to Option A is U-3, which is open.

## 6. Diagnostics (not of record; never turn a failure into a pass)

### P-D1: A/A, O-1 against O-1 on two identical databases

This uses the same protocol as Option B, with branch code on both sides.

| Scenario | Per-round added p95 (ms) | Pooled added p95 | Bootstrap p95 diff | Bootstrap mean diff |
|---|---|---|---|---|
| one session, renewal | +2.48, +0.28, +2.66 | +1.60 | [+0.82, +2.69] | [+0.67, +1.28] |
| one session, first sight | +3.58, −0.40, +1.56 | +1.87 | [+0.97, +2.65] | [+1.17, +1.72] |
| 8 sessions, renewal | −0.38, **+5.81**, +0.06 | +1.80 | [−1.16, +4.60] | [+0.52, +2.60] |
| 8 sessions, first sight | −2.08, **+8.84**, −0.90 | +2.80 | [−0.70, +4.81] | [+1.00, +3.02] |

Two identical databases running identical code would fail D-R3-4 in 2 of 12 per-round checks (8 sessions, round 2).

They also show a systematic pooled **mean** shift of +0.7 to +3.0 ms between the twins, with bootstrap intervals that exclude 0. The second-created twin was slower, and the cause is not identified. This measures this environment's noise and twin-to-twin variation. It is context for the auditor only.

### P-D2: O-1 against 3850 (both 7.4b databases; only the invoice path and 3860 differ)

| Scenario | Per-round added p95 (ms) | Pooled added p95 | Bootstrap p95 diff | Bootstrap mean diff |
|---|---|---|---|---|
| one session, renewal | +0.59, −3.57, +2.40 | −1.04 | [−2.16, +0.40] | [−0.83, −0.06] |
| one session, first sight | +1.28, −2.78, −1.16 | −1.12 | [−2.62, −0.37] | [−0.78, −0.05] |
| 8 sessions, renewal | +4.71, −8.12, **+12.55** | +4.57 | [+1.37, +7.92] | [−0.38, +1.82] |
| 8 sessions, first sight | +3.10, −6.58, **+8.07** | +3.31 | [+0.70, +6.35] | [−1.72, +0.33] |

**One session:** O-1 saves time against 3850 on the mean, with intervals excluding 0.

**Eight sessions:**
- The pooled mean difference interval includes 0.
- The p95 difference is positive: O-1 is worse at the tail.
- Round 3 has +12.55 and +8.07 ms.

The specification (§14.4) called the 8-session magnitude uncertain. The run-to-run swings (round 2 −8.12, round 3 +12.55) are of the size seen in P-D1.

### P-D3: server-side function timing

One one-session batch per side; `track_functions = 'pl'` on the two P-D2 twins only. Means per call, in ms:

| 3850 path | mean total | O-1 path | mean total |
|---|---|---|---|
| `invoice_classification_context` (C-2) | 0.371 | `record_subscription_invoice_paid` (includes all below) | **4.849** |
| `subscription_terms_for_invoice` | 0.131 | `app.subscription_invoice_context` | 0.643 |
| `record_invoice_paid` | 3.929 | `app.classify_subscription_invoice` | 0.084 |
| **sum** | **4.431** | `record_invoice_paid` (inside) | 3.804 |

- O-1 moves about **+0.42 ms** of server time into the single write call (specification estimate +0.43 ms) and saves one PostgREST round trip.
- `observe_subscription` (1.77 and 1.73 ms) and `subscription_observation_context` (0.42 and 0.40 ms) are unchanged.
- The O-1 counters read 1,199 rather than 1,200 because statistics from open PostgREST connections had not all been flushed when they were read.

### P-D4: same-organisation lock wait (O-T9 d, informational; no threshold approved)

A 1,000-line invoice, 30 runs:

| Measure | p50 (ms) | p95 (ms) |
|---|---|---|
| execution | 27.23 | 33.03 |
| before lock | 7.44 | 8.33 |
| lock-hold estimate | 19.22 | 26.65 |
| concurrent wait (10 runs) | 18.25 | 34.77 |

In steps 1–8 these were 26.08/33.08, 7.35/10.03, 18.97/25.03 and 19.67/25.23.

## 7. Cleanup and verification (O1-D7)

The O1-D7 cleanup was done after the measurements:
- the copied harness was deleted;
- `git worktree remove --force` and `git worktree prune` were run;
- every `m7_e2e_*` twin was dropped (teardown, both sets), and `perf-rev3` and `perf-terms-paired` dropped their own databases;
- all six `pif-o1s9-*-rest` containers were removed;
- the PostgREST env files existed only inside a private temporary directory for the duration of `docker run`, and none is left.

Verified afterwards:
- `git worktree list` shows the main tree only;
- HEAD = branch = `origin/claude/trusting-newton-z6kose` = `0a1f02f`;
- no commit came from the worktree;
- the working tree is clean except the new evidence directory added by this report;
- no `m7_e2e_*`, `perf_*` or twin database is left (`m7_base` is the pre-existing harness template);
- only the stack, stripe-mock and ClamAV containers run;
- the three switches are off.

## 8. Evidence

`docs/reviews/evidence/o1-step9/` holds:
- `step9-evidence.tar.gz`, with its SHA-256 in `ARCHIVE.sha256`;
- `MANIFEST.sha256`, with the SHA-256 of all 150 files.

The archive contains:
- every batch JSON with all samples, including invalid attempts;
- every vitest log, with the key redacted;
- the runner logs with every pre-batch check and the exact command;
- the analysis Markdown and JSON;
- the D-R3-4 and Option A JSON;
- the P-D3 function statistics and the P-D4 output;
- the environment record and the worktree hashes.

Before archiving, the evidence was checked: it contains no service-role key, no JWT-shaped string and no Stripe secret key.

To reproduce the statistics: `python3 -I scripts/o1-step9/analyse.py <dir> <a> <b>`.

## 9. What stands

- **D-R3-4 is unchanged; the step 9 performance gate is failed.** No re-run, no threshold change, no exclusion.
- U-3 (Option A threshold), U-4, U-6, F-13 and F-14 stay open.
- Switches stay **off**.
- No migration 3900 and no OD-2b.
- No hosted migration, deployment, live Stripe or customer e-mail.
- **Next:** independent technical audit of this report and the evidence, then the owner's decision. No further measurement is run without a new owner instruction.

**Status:** O1-D7 APPROVED — O-4 APPROVED — STEP 9 EXECUTED — PERFORMANCE GATE FAILED (D-R3-4 21/22) — PERFORMANCE ACCEPTANCE NOT GRANTED — STAGE 7.4b NOT ACCEPTED — PRODUCTION NOT AUTHORISED.
