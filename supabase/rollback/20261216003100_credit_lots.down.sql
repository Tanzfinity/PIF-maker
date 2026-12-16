-- Rollback for 20261216003100_credit_lots.sql (Milestone 7, Stage 7.1).
-- Specification: docs/reviews/milestone-7-stage-1-spec-revision-3.md §10 (Revision 3.3, approved).
--
-- Apply as a NEW forward migration (house convention): copy this file into supabase/migrations
-- under a new, later timestamp and run `supabase migration up`. The Supabase CLI runs it and its
-- history row as one transaction (spec §5.1, R3-0), so it contains no transaction-control
-- statement and no top-level LOCK TABLE or SET LOCAL: locks and timeouts are taken in the
-- leading DO block. If any check fails, nothing changes.
--
-- Revision 3 replaces no credit-writing function, so this script restores only the two read-only
-- reconciliation functions. It is available only while global reconciliation is clean (M-R1): with
-- any drift it refuses and changes nothing. It repairs nothing and writes, changes or removes no
-- ledger row. Lots are derived state: credit_balances, subscription_allowances and the ledger hold
-- everything needed, and a dropped grant_id is re-derived by app.ledger_grant_id on re-apply.
-- DROP COLUMN fires no row trigger and does not alter any other column of a ledger row.

-- ---------------------------------------------------------------------------
-- 1. Timeouts and the same table locks as the forward migration (runtime lock order), plus lots
-- ---------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('statement_timeout', '120s', true);
  perform set_config('TimeZone', 'UTC', true);
  lock table public.credit_balances, public.payments, public.subscription_allowances,
             public.credit_reservations, public.credit_transactions, public.credit_grants in exclusive mode;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Precondition: reconcile_balances v2 (with its lot scopes) and reconcile_lots report nothing
-- ---------------------------------------------------------------------------
do $$
declare
  v_rows jsonb;
begin
  select jsonb_agg(to_jsonb(d)) into v_rows
    from (select * from public.reconcile_balances(null) union all select * from public.reconcile_lots(null) limit 20) d;
  if v_rows is not null then
    raise exception 'M7_ROLLBACK_CHECK_FAILED precondition reconcile: %', v_rows using errcode = 'P0001';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. The four lot triggers (T-A, T-L1, T-L2, T-R)
-- ---------------------------------------------------------------------------
drop trigger credit_lot_sync_allowance on public.subscription_allowances;
drop trigger credit_lot_stamp_ledger on public.credit_transactions;
drop trigger credit_lot_apply_ledger on public.credit_transactions;
drop trigger credit_lot_stamp_reservation on public.credit_reservations;

-- ---------------------------------------------------------------------------
-- 4. The 3000 definitions of the two reconciliation functions, verbatim from their latest migration
--    (same signatures, so existing privileges are kept by CREATE OR REPLACE)
-- ---------------------------------------------------------------------------

-- public.reconcile_balances: verbatim from 20261215001800_disputes_and_billing_email.sql
create or replace function public.reconcile_balances(p_org uuid DEFAULT NULL::uuid)
 RETURNS TABLE(organisation_id uuid, scope text, ledger_value bigint, stored_value bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
begin
  return query
  with purchased as (
    select b.organisation_id,
           coalesce(sum(t.quantity), 0)::bigint as led_avail,
           coalesce(sum(t.held_after - t.held_before), 0)::bigint as led_held,
           coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0)::bigint as led_restricted,
           b.purchased_available::bigint as avail, b.purchased_held::bigint as held,
           b.purchased_restricted::bigint as restricted
    from public.credit_balances b
    left join public.credit_transactions t
      on t.organisation_id = b.organisation_id and t.source = 'purchased'
    where p_org is null or b.organisation_id = p_org
    group by b.organisation_id, b.purchased_available, b.purchased_held, b.purchased_restricted
  ), allowances as (
    select a.organisation_id, a.id,
           coalesce(sum(t.quantity), 0)::bigint as led_avail,
           coalesce(sum(t.held_after - t.held_before), 0)::bigint as led_held,
           coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0)::bigint as led_restricted,
           a.restricted::bigint as restricted,
           (a.granted - a.consumed - a.held - a.expired - a.restricted)::bigint as avail, a.held::bigint as held
    from public.subscription_allowances a
    left join public.credit_transactions t on t.allowance_id = a.id
    where p_org is null or a.organisation_id = p_org
    group by a.organisation_id, a.id
  ), drift as (
    select p.organisation_id, 'purchased_available' as scope, p.led_avail, p.avail from purchased p where p.led_avail <> p.avail
    union all
    select p.organisation_id, 'purchased_held', p.led_held, p.held from purchased p where p.led_held <> p.held
    union all
    select a.organisation_id, 'allowance_available:' || a.id, a.led_avail, a.avail from allowances a where a.led_avail <> a.avail
    union all
    select a.organisation_id, 'allowance_held:' || a.id, a.led_held, a.held from allowances a where a.led_held <> a.held
    union all
    select p.organisation_id, 'purchased_restricted', p.led_restricted, p.restricted from purchased p where p.led_restricted <> p.restricted
    union all
    select a.organisation_id, 'allowance_restricted:' || a.id, a.led_restricted, a.restricted from allowances a where a.led_restricted <> a.restricted
  )
  select d.organisation_id, d.scope, d.led_avail, d.avail from drift d;
end;
$$;

-- public.record_reconciliation: verbatim from 20261215000600_credit_functions.sql
create or replace function public.record_reconciliation() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
  v_count integer := 0;
begin
  for d in select * from public.reconcile_balances(null) loop
    perform app.audit(d.organisation_id, null, 'system', 'credit.reconciliation_drift', 'credit_balances',
      d.organisation_id::text, jsonb_build_object('scope', d.scope, 'ledger', d.ledger_value, 'stored', d.stored_value));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Trigger functions, reconcile_lots, the ledger-to-lot mapping and the lot helpers
-- ---------------------------------------------------------------------------
drop function app.lot_sync_allowance();
drop function app.lot_stamp_ledger();
drop function app.lot_apply_ledger();
drop function app.lot_stamp_reservation();
drop function app.lot_check_supplied(uuid, uuid, public.credit_source, uuid);
drop function app.lot_drift(text, uuid, uuid, text, text, bigint, bigint);
drop function public.reconcile_lots(uuid);
drop function app.ledger_grant_id(public.credit_transactions);
drop function app.pool_lot(uuid);
drop function app.allowance_lot(uuid);
drop function app.lot_remaining(public.credit_grants);

-- ---------------------------------------------------------------------------
-- 6. grant_id foreign keys, indexes and columns (DROP COLUMN fires no row trigger)
-- ---------------------------------------------------------------------------
alter table public.credit_reservations drop constraint credit_reservations_grant_id_fkey;
drop index public.credit_reservations_grant_id_idx;
alter table public.credit_reservations drop column grant_id;
alter table public.credit_transactions drop constraint credit_transactions_grant_id_fkey;
drop index public.credit_transactions_grant_id_idx;
alter table public.credit_transactions drop column grant_id;

-- ---------------------------------------------------------------------------
-- 7. The lot table, its guard and ownership functions, and the enum
-- ---------------------------------------------------------------------------
drop table public.credit_grants;
drop function app.credit_grants_guard();
drop function app.credit_grants_ownership();
drop type public.credit_grant_source;

-- ---------------------------------------------------------------------------
-- 8. Postcondition: the restored reconcile_balances reports nothing
-- ---------------------------------------------------------------------------
do $$
declare
  v_rows jsonb;
begin
  select jsonb_agg(to_jsonb(d)) into v_rows from (select * from public.reconcile_balances(null) limit 20) d;
  if v_rows is not null then
    raise exception 'M7_ROLLBACK_CHECK_FAILED postcondition reconcile_balances: %', v_rows using errcode = 'P0001';
  end if;
end $$;
