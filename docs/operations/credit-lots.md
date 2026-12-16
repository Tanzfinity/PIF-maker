# Credit lots and LOT_DRIFT (Stage 7.1)

Migration `20261216003100_credit_lots.sql` (Revision 3.3). The approved incident procedure is
`docs/reviews/milestone-7-stage-1-spec-revision-3.md` §11.1 (D-R3-3, Option A). This page is the
operations entry point; the specification text governs.

## What writes the lots

Only four triggers, never a function body and never a person:

| Trigger | Table and timing | Maintains |
|---|---|---|
| `credit_lot_sync_allowance` (`app.lot_sync_allowance`) | `subscription_allowances`, AFTER INSERT OR UPDATE | the subscription lot, as an exact copy of its allowance |
| `credit_lot_stamp_ledger` (`app.lot_stamp_ledger`) | `credit_transactions`, BEFORE INSERT | `grant_id` of every new ledger row |
| `credit_lot_apply_ledger` (`app.lot_apply_ledger`) | `credit_transactions`, AFTER INSERT, purchased rows | the pooled purchased lot, after the LOT_DRIFT checks |
| `credit_lot_stamp_reservation` (`app.lot_stamp_reservation`) | `credit_reservations`, BEFORE INSERT | `grant_id` of every new reservation |

## Recognising LOT_DRIFT

- SQLSTATE `PL001`, message `LOT_DRIFT: purchased credit lot does not match the credit balance`.
- DETAIL `check=<D1|D2|D3|D5|D6|D7> organisation=<uuid> grant=<uuid> ledger_key=<key> type=<type> expected=<n> found=<n>`.
- HINT `Do not repair manually. Run public.reconcile_lots and report to the owner.`
- The customer sees only the generic "Something went wrong. Please try again." (`UNEXPECTED`).
- The failed call is rolled back entirely. While the drift persists, every purchased-credit
  operation of that organisation fails, and so do the multi-organisation batches that touch it
  (`sweep_expired_reservations`, `claim_jobs` through its lease reaper, `reap_expired_leases`):
  this stop-the-line effect is the approved Option A.

## First steps (read-only)

```sql
select * from public.reconcile_balances(:'org');
select * from public.reconcile_lots(:'org');
```

Then follow §11.1.2–11.1.8 of the specification: identify the organisation without exposing
another's data, compare ledger, balances, reservations and lots (C-a to C-h), establish the cause,
and report to the owner.

## Never

- Never update `credit_balances`, `credit_grants`, `subscription_allowances` or the ledger by hand.
- Never insert artificial ledger rows, and never use an administrative adjustment to correct drift
  (it is itself rejected while drift exists).
- Never disable a lot trigger or bypass LOT_DRIFT to resume processing.
- The rollback script (`supabase/rollback/20261216003100_credit_lots.down.sql`) refuses while any
  reconciliation reports drift (M-R1). Recovery method M-R2 is deferred (D-R3-5, S11 open).
- Alerting on `PL001` (S10) is not implemented; D47 is open.
