# Milestone 7, Stage 7.1: validation stopped at R5 (in-flight calls across the 3100 commit)

**Date:** 2026-12-16. **Status:** validation stopped under the owner's discrepancy rule; awaiting
owner instructions. Stage 7.1 is **not** accepted. Migration 3100 and its rollback are unchanged
since the checkpoint (`05ab8e6`; SHA-256 `5d833ce2…aaad` and `b066949c…31b3`).

## 1. What was run before the stop

| Run | Result | Evidence |
|---|---|---|
| R1d (L1–L7, legitimate voids) | 3/3 tests pass with R1e. Accepted: L1, L3, L5, L7 by (α); L2, L4 by (β) only. L6 stays expired. No precondition fires. Ledger unchanged; postconditions hold | `evidence/milestone-7-stage-1-r1d-r1e.json` |
| R1e (L8) | Refused at `P3c allowance status` part (iii). Database identical; no lot object; no leftover session | same |
| R3 (F1–F6) | 7/7 pass. Each injection exits non-zero with its tag (F6: `M7_CHECK_FAILED Q2 subscription lots equal allowances`). Schema dump, function definitions, data fingerprints and migration versions are byte-identical. No lot object, no 3100 row, no lock, no idle-in-transaction session. Each retry with the unmodified 3100 succeeds with 11 lots and all postconditions | `evidence/milestone-7-stage-1-r3.json` |
| Static checks (§5.2) on 3100 and the rollback | 15/15 pass (unit project) | `tests/unit/migration-3100-static.test.ts` |
| R5 smoke, 200 organisations (harness check, not the specified 5,000 run) | Apply exit 0 in about 3.2 s under 20 load sessions; probes (i) 55P03 after 5.6 s and (ii) 57014 both pass, database unchanged, retry succeeds; **reconciliation after the apply fails (§2)** | `evidence/milestone-7-stage-1-r5-smoke-200.json` |
| R5 in-flight reproduction | **Fails** deterministically (§2) | `evidence/milestone-7-stage-1-r5-inflight.json` |

Not run: R5 at 5,000 organisations and the 25,000 informational run; R6; the CI retry. The smoke
JSON's per-step attribution is shifted one step back for statements whose text starts with a step
header. Its "10" row (about 1.5 s) is step 11 (postconditions), and its "2" row is step 3. The
harness is now corrected.

## 2. Finding

**Spec requirement (§10.4 R5):** load sessions only wait, never fail, and after the apply
`reconcile_balances` v2 and `reconcile_lots` return 0 rows.

**Observed (smoke, 200 organisations):**
- 20 load operations were blocked by the apply, one per session.
- 0 load operations failed.
- After the apply, `reconcile_balances` v2 reported 12 organisations, each with `lot_available`
  1 below the ledger.

**Deterministic reproduction** (`tests/migration/r5-inflight.test.ts`):
- A dry-run copy of 3100 sleeps 3 s after its step 0–1 lock block (harness-only, like the R3
  injections).
- While it holds the locks, one call each is made; each waits about 2.1 s, then succeeds.

| Call | `credit_balances` after | Pool lot after | Reconciliation |
|---|---|---|---|
| `grant_purchased_credits` (1 credit) | purchased_available 6 | remaining 5 | drift +1 |
| `refund_purchase` (1 credit) | purchased_available 24 | remaining 25 | drift −1 |
| `request_generation` | available 24, held 1 | remaining 24, held 1 | consistent |

**Cause.** The call enters the 3000 body of its public function. Its first statement on a locked
table waits for the migration. After the commit, PostgreSQL continues that same call with the body
it started. Functions it calls by name are looked up when called, so they resolve to their 3100
versions.
- `grant_purchased_credits` and `refund_purchase` change `credit_balances` and payments in their
  own bodies. Their 3000 bodies have no `app.lot_apply`. The new `app.write_ledger` stamps the
  ledger row with the lot id, so the ledger moves while the lot does not.
- `request_generation` holds through `app.hold_credit`, called by name, so the new version updates
  the lot.

**Scope.** Affected: any credit-writing call that begins before the 3100 commit and waits on its
locks. Not affected: calls after the commit, or calls that finish before the lock is taken (they
hold row locks and the migration waits for them). The other 3000 public functions that change
balances in their own body are presumed to be affected in the same way, but only the three above
were exercised. With no concurrent credit traffic during the apply (R1–R4), the problem does not
occur.

## 3. Options for the owner (none implemented)

1. **Operational:** apply 3100 only while credit-writing traffic is stopped (maintenance mode;
   webhooks and workers paused, Stripe retries webhooks), then verify reconciliation. This needs no
   SQL change, but the window and the pause become part of the runbook (D42).
2. **Specification change (§11.1):** move every lot update into a function the old bodies also
   call by name, so in-flight 3000 bodies still update the lots. This changes the approved design
   and needs a new revision and a re-run of R1–R5.
3. **Reject in-flight old bodies:** after the commit, make old bodies fail instead of writing,
   e.g. by a check in the new `app.write_ledger` that the caller updated the lot. Load operations
   would then fail instead of waiting, which contradicts R5's "never fail", so this also needs a
   specification decision.

No repair of the drift is proposed: it would mean changing balances or lots outside the credit
functions, or writing ledger rows, both excluded.
