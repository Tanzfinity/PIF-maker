-- Milestone 7, Stage 7.1: credit lots for legacy credit data.
-- Specification: docs/reviews/milestone-7-stage-1-spec-revision-3.md (Revision 3.3, approved),
-- which amends docs/reviews/milestone-7-stage-1-legacy-migration-spec.md (revision 2.3).
--
--   * One lot per subscription allowance and ONE pooled purchased lot per organisation with purchased
--     history (M1, D77 deferred). No opening ledger rows (M2): this file writes no ledger row.
--   * Historical ledger rows are never changed. They map to lots by a deterministic rule
--     (app.ledger_grant_id). Rows written after this migration carry grant_id, set by a trigger.
--   * Every reservation is assigned to its lot (credit_reservations.grant_id, NOT NULL).
--   * Revision 3: this file replaces NO credit-writing function. After the backfill, lots are written
--     only by four triggers (T-A, T-L1, T-L2, T-R) on subscription_allowances, credit_transactions and
--     credit_reservations. T-L2 rejects a purchased ledger row when the pooled lot disagrees with the
--     purchased balance (LOT_DRIFT, SQLSTATE PL001); it never repairs. Q10 proves inside this
--     transaction that no inventory function definition changed.
--
-- Transaction: the Supabase CLI (3.6.0) runs this file and its history row as one implicit
-- transaction (spec §5.1, confirmed empirically by R3-0). The file therefore contains no
-- transaction-control statement and no top-level LOCK TABLE or SET LOCAL: locks and timeouts are
-- taken in the leading DO block. Any failed check raises and rolls back everything.

-- ---------------------------------------------------------------------------
-- Steps 0-1: timeouts and table locks (balance table first: runtime lock order)
-- ---------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('statement_timeout', '120s', true);
  perform set_config('TimeZone', 'UTC', true);
  lock table public.credit_balances, public.payments, public.subscription_allowances,
             public.credit_reservations, public.credit_transactions in exclusive mode;
end $$;

-- Check runner for this transaction only: raises with the check name and up to 20 offending rows.
create function pg_temp.m7_assert_empty(p_check text, p_sql text) returns void
language plpgsql
as $$
declare
  v_rows jsonb;
begin
  execute 'select jsonb_agg(to_jsonb(q)) from (select * from (' || p_sql || ') s limit 20) q' into v_rows;
  if v_rows is not null then
    raise exception 'M7_CHECK_FAILED %: %', p_check, v_rows using errcode = 'P0001';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Step 2: column guard C0 and preconditions P1-P6 (spec §8.1, §8.2)
-- ---------------------------------------------------------------------------
do $$
begin
  perform pg_temp.m7_assert_empty('C0 credit_transactions columns', $q$
    select 1 as unexpected_columns
    where (select array_agg(column_name::text order by column_name::text collate "C")
           from information_schema.columns
           where table_schema = 'public' and table_name = 'credit_transactions')
       is distinct from array['actor_user_id','allowance_id','available_after','available_before','created_at',
                              'held_after','held_before','id','idempotency_key','metadata','organisation_id',
                              'payment_id','pif_version_id','quantity','reason','reservation_id','source',
                              'stripe_object_id','type']
  $q$);

  perform pg_temp.m7_assert_empty('P1 reconcile_balances', $q$
    select * from public.reconcile_balances()
  $q$);

  perform pg_temp.m7_assert_empty('P2 subscription ledger rows', $q$
    select t.id from public.credit_transactions t
    left join public.subscription_allowances a on a.id = t.allowance_id
    where t.source = 'subscription' and (a.id is null or a.organisation_id <> t.organisation_id)
  $q$);

  perform pg_temp.m7_assert_empty('P3a allowance counters', $q$
    with l as (
      select t.allowance_id,
             count(*) filter (where t.type = 'subscription_allocation')                              as alloc_rows,
             coalesce(sum(t.quantity) filter (where t.type = 'subscription_allocation'), 0)          as granted,
             coalesce(sum(t.held_before - t.held_after) filter (where t.type = 'pif_generation'), 0) as consumed,
             coalesce(sum(t.held_after - t.held_before), 0)                                          as held,
             coalesce(-sum(t.quantity) filter (where t.type = 'subscription_expiry'), 0)             as expired,
             coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0) as restricted,
             coalesce(sum(t.quantity), 0)                                                            as available
      from public.credit_transactions t
      where t.source = 'subscription'
      group by t.allowance_id)
    select a.id, a.status from public.subscription_allowances a
    left join l on l.allowance_id = a.id
    where l.allowance_id is null
       or l.alloc_rows <> 1
       or (a.granted, a.consumed, a.held, a.expired, a.restricted)
          is distinct from (l.granted, l.consumed, l.held, l.expired, l.restricted)
       or a.granted - a.consumed - a.held - a.expired - a.restricted <> l.available
  $q$);

  perform pg_temp.m7_assert_empty('P3b ledger row shapes', $q$
    select t.id from public.credit_transactions t
    where (t.source::text, t.type::text) not in (
            ('purchased','purchase_allocation'), ('purchased','admin_adjustment'), ('purchased','reservation'),
            ('purchased','release'), ('purchased','pif_generation'), ('purchased','dispute_hold'),
            ('purchased','dispute_release'), ('purchased','refund'),
            ('subscription','subscription_allocation'), ('subscription','reservation'), ('subscription','release'),
            ('subscription','pif_generation'), ('subscription','subscription_expiry'),
            ('subscription','dispute_hold'), ('subscription','dispute_release'))
       or t.held_after - t.held_before <> case t.type when 'reservation' then 1
                                                       when 'release' then -1
                                                       when 'pif_generation' then -1 else 0 end
       or (t.type = 'reservation'    and t.quantity <> -1)
       or (t.type = 'release'        and t.quantity <>  1)
       or (t.type = 'pif_generation' and t.quantity <>  0)
       or (t.type in ('reservation','release','pif_generation') and t.reservation_id is null)
  $q$);

  perform pg_temp.m7_assert_empty('P3c allowance status', $q$
    select a.id, 'i' as part from public.subscription_allowances a
    where a.status <> 'active' and a.granted - a.consumed - a.held - a.expired - a.restricted <> 0
    union all
    select a.id, 'ii' from public.subscription_allowances a
    where a.status = 'expired' and a.period_end > app.now()
    union all
    select a.id, 'iii' from public.subscription_allowances a
    where a.status = 'voided' and not exists (
      select 1
      from public.payments p
      join public.audit_logs l
        on  l.organisation_id = a.organisation_id
        and l.actor_type      = 'stripe'
        and l.target_table    = 'payments'
        and (   (l.action = 'credit.allowance_voided' and l.metadata ->> 'payment_id' = p.id::text)
             or (l.action = 'credit.dispute_removed'  and l.target_id = p.id::text))
      where p.kind            = 'subscription_invoice'
        and p.organisation_id = a.organisation_id
        and p.subscription_id = a.subscription_id
        and a.period_start   >= p.period_start
        and a.period_start   <  p.period_end
        and (
          exists (
            select 1 from public.credit_transactions t
            where t.type            = 'subscription_expiry'
              and t.allowance_id    = a.id
              and t.payment_id      = p.id
              and t.organisation_id = a.organisation_id
              and t.created_at      = l.created_at
              and t.idempotency_key = case l.action
                    when 'credit.allowance_voided' then l.target_id || ':' || a.id::text
                    else 'dispute_lost:' || (l.metadata ->> 'stripe_dispute_id') || ':expire:' || a.id::text
                  end)
          or l.created_at > a.created_at))
    union all
    select t.id, 'iv' from public.credit_transactions t
    join public.subscription_allowances a on a.id = t.allowance_id
    left join public.payments p on p.id = t.payment_id
    where t.type = 'subscription_expiry' and t.payment_id is not null
      and (   p.id is null
           or p.kind <> 'subscription_invoice'
           or p.organisation_id <> a.organisation_id
           or p.subscription_id is distinct from a.subscription_id
           or not (a.period_start >= p.period_start and a.period_start < p.period_end))
    union all
    select a.id, 'v' from public.subscription_allowances a
    where a.status = 'voided'
      and exists (select 1 from public.credit_transactions t
                  where t.idempotency_key = 'expire:' || a.id::text)
  $q$);

  perform pg_temp.m7_assert_empty('P4 purchased rows without balance', $q$
    select t.id from public.credit_transactions t
    left join public.credit_balances b on b.organisation_id = t.organisation_id
    where t.source = 'purchased' and b.organisation_id is null
  $q$);

  perform pg_temp.m7_assert_empty('P4b purchased balance without history', $q$
    select b.organisation_id from public.credit_balances b
    where (b.purchased_available, b.purchased_held, b.purchased_restricted) <> (0, 0, 0)
      and not exists (select 1 from public.credit_transactions t
                      where t.organisation_id = b.organisation_id and t.source = 'purchased')
  $q$);

  perform pg_temp.m7_assert_empty('P5a subscription reservations', $q$
    select r.id from public.credit_reservations r
    left join public.subscription_allowances a on a.id = r.allowance_id
    where r.source = 'subscription' and (a.id is null or a.organisation_id <> r.organisation_id)
  $q$);

  perform pg_temp.m7_assert_empty('P5b reservation ledger rows', $q$
    select r.id from public.credit_reservations r
    cross join lateral (
      select count(*) as n,
             count(*) filter (where t.organisation_id = r.organisation_id and t.source = r.source
                                and t.allowance_id is not distinct from r.allowance_id) as n_match
      from public.credit_transactions t
      where t.reservation_id = r.id and t.type = 'reservation') x
    where x.n <> 1 or x.n_match <> 1
  $q$);

  perform pg_temp.m7_assert_empty('P5c reservation settlement rows', $q$
    select r.id from public.credit_reservations r
    cross join lateral (
      select count(*) filter (where t.type = 'pif_generation') as gen,
             count(*) filter (where t.type = 'release')        as rel
      from public.credit_transactions t where t.reservation_id = r.id) x
    where (x.gen, x.rel) is distinct from (case r.status when 'consumed' then (1::bigint, 0::bigint)
                                                         when 'released' then (0::bigint, 1::bigint)
                                                         else (0::bigint, 0::bigint) end)
  $q$);

  perform pg_temp.m7_assert_empty('P5d purchased reservation without balance', $q$
    select r.id from public.credit_reservations r
    left join public.credit_balances b on b.organisation_id = r.organisation_id
    where r.source = 'purchased' and b.organisation_id is null
  $q$);

  perform pg_temp.m7_assert_empty('P5e purchased reservation without granting history', $q$
    select r.id from public.credit_reservations r
    where r.source = 'purchased'
      and not exists (select 1 from public.credit_transactions t
                      where t.organisation_id = r.organisation_id and t.source = 'purchased'
                        and (t.type = 'purchase_allocation' or (t.type = 'admin_adjustment' and t.quantity > 0)))
  $q$);

  perform pg_temp.m7_assert_empty('P6 held reservations', $q$
    select b.organisation_id from public.credit_balances b
    where b.purchased_held <> (select count(*) from public.credit_reservations r
                               where r.organisation_id = b.organisation_id and r.source = 'purchased' and r.status = 'held')
    union all
    select a.organisation_id from public.subscription_allowances a
    where a.held <> (select count(*) from public.credit_reservations r where r.allowance_id = a.id and r.status = 'held')
  $q$);
end $$;

-- ---------------------------------------------------------------------------
-- Step 3: snapshot S (spec §8.2)
-- ---------------------------------------------------------------------------
create temp table m7_ledger_pre on commit drop as
select t.organisation_id,
       count(*) as ledger_rows,
       encode(sha256(convert_to(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), 'UTF8')), 'hex')
         as ledger_fp
from public.credit_transactions t
group by t.organisation_id;

create temp table m7_ledger_pre_global on commit drop as
select count(*) as ledger_rows,
       encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), ''),
                                'UTF8')), 'hex') as ledger_fp
from public.credit_transactions t;

create temp table m7_pre on commit drop as
select o.id as organisation_id,
       b.purchased_available, b.purchased_held, b.purchased_restricted, b.allowance_available,
       coalesce((select sum(granted) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_granted,
       coalesce((select sum(consumed) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_consumed,
       coalesce((select sum(held) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_held,
       coalesce((select sum(expired) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_expired,
       coalesce((select sum(restricted) from public.subscription_allowances a where a.organisation_id = o.id), 0) as alw_restricted,
       (select count(*) from public.subscription_allowances a where a.organisation_id = o.id) as alw_rows,
       (select count(*) from public.credit_reservations r where r.organisation_id = o.id) as res_rows
from public.organisations o join public.credit_balances b on b.organisation_id = o.id;

-- Q10 snapshot (Revision 3 §7 step 11b): definition fingerprint of every §3.2 inventory function,
-- plus app.credit_available (replaced by Revision 2.3; Revision 3 keeps its 3000 definition).
create function pg_temp.m7_inventory() returns table (fn text, def_md5 text)
language sql stable
as $$
  select p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where (n.nspname = 'app' and p.proname in (
           'lock_balance', 'write_ledger', 'refresh_allowance_cache', 'allocate_current_allowance',
           'expire_allowances', 'ensure_allowance_locked', 'hold_credit', 'consume_reservation_locked',
           'release_reservation_locked', 'dispute_hold', 'dispute_release', 'upsert_payment', 'on_job_dead',
           'fail_job_internal', 'reap_expired_leases_bounded', 'request_generation_impl', 'requeue_job_impl',
           'preview_generation_impl', 'lock_job_ordered', 'create_credit_balance', 'credit_available'))
     or (n.nspname = 'public' and p.proname in (
           'grant_purchased_credits', 'refund_purchase', 'admin_adjust_credits', 'void_allowance_for_refund',
           'record_charge_refund', 'record_dispute', 'record_invoice_paid', 'sync_subscription',
           'ensure_current_allowance', 'get_credit_summary', 'preview_generation', 'request_generation',
           'requeue_job', 'commit_generation', 'release_reservation', 'fail_job', 'cancel_job',
           'reap_expired_leases', 'claim_jobs', 'sweep_expired_reservations', 'record_pack_payment_pending',
           'record_pack_payment_failed', 'record_payment_failed', 'link_payment_charge'));
$$;

create temp table m7_fn_pre on commit drop as select * from pg_temp.m7_inventory();

do $$
begin
  perform pg_temp.m7_assert_empty('Q10 inventory present', $q$
    select count(*) as functions from m7_fn_pre having count(*) <> 45
  $q$);
end $$;

-- ---------------------------------------------------------------------------
-- Step 4: schema (spec §2.1)
-- ---------------------------------------------------------------------------
create type public.credit_grant_source as enum ('subscription', 'purchased_pool');

create table public.credit_grants (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  source public.credit_grant_source not null,
  subscription_id uuid references public.subscriptions (id),
  allowance_id uuid references public.subscription_allowances (id),
  granted_at timestamptz not null,
  expires_at timestamptz,
  granted integer not null check (granted >= 0),
  consumed integer not null default 0 check (consumed >= 0),
  held integer not null default 0 check (held >= 0),
  expired integer not null default 0 check (expired >= 0),
  restricted integer not null default 0 check (restricted >= 0),
  revoked integer not null default 0 check (revoked >= 0),
  status text not null default 'active' check (status in ('active', 'exhausted', 'expired', 'voided')),
  created_by uuid,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (allowance_id),
  check (consumed + held + expired + restricted + revoked <= granted),
  check (source <> 'subscription' or expires_at is not null),
  check ((source = 'subscription') = (allowance_id is not null)),
  check ((subscription_id is null) = (allowance_id is null))
);
comment on table public.credit_grants is
  'Credit lots (Stage 7.1): one per subscription allowance and one pooled purchased lot per organisation. '
  'Written only by the credit functions, together with credit_balances and subscription_allowances.';
create unique index credit_grants_one_pool_per_org
  on public.credit_grants (organisation_id) where source = 'purchased_pool';
create index credit_grants_active_idx
  on public.credit_grants (organisation_id, expires_at nulls last, granted_at, id) where status = 'active';
create index credit_grants_organisation_id_idx on public.credit_grants (organisation_id);
create index credit_grants_subscription_id_idx on public.credit_grants (subscription_id);

-- Integrity: no deletion, identity fixed, subscription granted fixed, pool granted only grows.
create function app.credit_grants_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: credit lots cannot be deleted' using errcode = 'P0001';
  end if;
  if new.organisation_id is distinct from old.organisation_id or new.source is distinct from old.source
     or new.allowance_id is distinct from old.allowance_id or new.subscription_id is distinct from old.subscription_id
     or new.granted_at is distinct from old.granted_at or new.expires_at is distinct from old.expires_at then
    raise exception 'IMMUTABLE: credit lot identity cannot change' using errcode = 'P0001';
  end if;
  if old.source = 'subscription' and new.granted <> old.granted then
    raise exception 'IMMUTABLE: subscription lot granted cannot change' using errcode = 'P0001';
  end if;
  if old.source = 'purchased_pool' and new.granted < old.granted then
    raise exception 'IMMUTABLE: pooled lot granted cannot decrease' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger credit_grants_integrity before update or delete on public.credit_grants
  for each row execute function app.credit_grants_guard();

-- Ownership [C-5]: a subscription lot names an allowance of the same organisation AND subscription.
create function app.credit_grants_ownership() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid;
  v_sub uuid;
begin
  if new.source = 'subscription' then
    select a.organisation_id, a.subscription_id into v_org, v_sub
      from public.subscription_allowances a where a.id = new.allowance_id;
    if not found or v_org is distinct from new.organisation_id or v_sub is distinct from new.subscription_id then
      raise exception 'LOT_OWNERSHIP_MISMATCH: lot does not match its allowance' using errcode = 'P0001';
    end if;
  elsif new.subscription_id is not null or new.allowance_id is not null then
    raise exception 'LOT_OWNERSHIP_MISMATCH: a pooled lot has no subscription or allowance' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger credit_grants_ownership before insert or update on public.credit_grants
  for each row execute function app.credit_grants_ownership();
create trigger credit_grants_updated_at before update on public.credit_grants
  for each row execute function app.set_updated_at();

alter table public.credit_grants enable row level security;
revoke all on public.credit_grants from anon, authenticated;
grant select on public.credit_grants to authenticated;
create policy credit_grants_select on public.credit_grants for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));

-- ---------------------------------------------------------------------------
-- Step 5: subscription lots (spec §2.2)
-- ---------------------------------------------------------------------------
insert into public.credit_grants
  (organisation_id, source, subscription_id, allowance_id, granted_at, expires_at,
   granted, consumed, held, expired, restricted, revoked, status, metadata)
select a.organisation_id, 'subscription', a.subscription_id, a.id, a.created_at, a.period_end,
       a.granted, a.consumed, a.held, a.expired, a.restricted, 0, a.status::text,
       jsonb_build_object('migrated_from', 'subscription_allowances', 'migration', '3100')
from public.subscription_allowances a
on conflict (allowance_id) do nothing;

-- ---------------------------------------------------------------------------
-- Step 6: pooled purchased lots (spec §2.2, §2.5)
-- ---------------------------------------------------------------------------
insert into public.credit_grants
  (organisation_id, source, granted_at, expires_at,
   granted, consumed, held, expired, restricted, revoked, status, metadata)
select x.organisation_id, 'purchased_pool', x.granted_at, null,
       x.g, x.c, x.h, 0, x.r, x.v,
       case when x.g - x.c - x.h - x.r - x.v = 0 and x.h = 0 and x.r = 0 then 'exhausted' else 'active' end,
       jsonb_build_object('migrated_from', 'credit_balances', 'from_purchases', x.from_purchases,
                          'from_admin', x.from_admin, 'payments', x.payments, 'migration', '3100')
from (
  select t.organisation_id,
         coalesce(sum(t.quantity) filter (where t.type = 'purchase_allocation'), 0)
           + coalesce(sum(t.quantity) filter (where t.type = 'admin_adjustment' and t.quantity > 0), 0) as g,
         coalesce(sum(t.held_before - t.held_after) filter (where t.type = 'pif_generation'), 0) as c,
         coalesce(sum(t.held_after - t.held_before), 0) as h,
         coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0) as r,
         coalesce(-sum(t.quantity) filter (where t.type = 'refund'), 0)
           + coalesce(-sum(t.quantity) filter (where t.type = 'admin_adjustment' and t.quantity < 0), 0) as v,
         coalesce(sum(t.quantity) filter (where t.type = 'purchase_allocation'), 0) as from_purchases,
         coalesce(sum(t.quantity) filter (where t.type = 'admin_adjustment' and t.quantity > 0), 0) as from_admin,
         coalesce(jsonb_agg(distinct t.payment_id) filter (where t.payment_id is not null), '[]'::jsonb) as payments,
         -- Earliest real grant. An organisation whose purchased rows include no granting row (only a
         -- zero-quantity refund of an ungranted payment) falls back to its earliest purchased row.
         coalesce(min(t.created_at) filter (where t.type = 'purchase_allocation'
                                              or (t.type = 'admin_adjustment' and t.quantity > 0)),
                  min(t.created_at)) as granted_at
  from public.credit_transactions t
  where t.source = 'purchased'
  group by t.organisation_id) x
on conflict (organisation_id) where source = 'purchased_pool' do nothing;

-- ---------------------------------------------------------------------------
-- Step 7: reservations assigned to their lot (spec §2.4)
-- ---------------------------------------------------------------------------
alter table public.credit_reservations add column grant_id uuid;
update public.credit_reservations r set grant_id =
  case when r.source = 'subscription'
       then (select g.id from public.credit_grants g where g.allowance_id = r.allowance_id)
       else (select g.id from public.credit_grants g
              where g.organisation_id = r.organisation_id and g.source = 'purchased_pool') end
where r.grant_id is null;
alter table public.credit_reservations alter column grant_id set not null;
alter table public.credit_reservations
  add constraint credit_reservations_grant_id_fkey foreign key (grant_id) references public.credit_grants (id);
create index credit_reservations_grant_id_idx on public.credit_reservations (grant_id);

-- ---------------------------------------------------------------------------
-- Step 8: ledger grant_id (nullable; historical rows stay null and are never rewritten)
-- ---------------------------------------------------------------------------
alter table public.credit_transactions add column grant_id uuid references public.credit_grants (id);
create index credit_transactions_grant_id_idx on public.credit_transactions (grant_id);
comment on column public.credit_transactions.grant_id is
  'Credit lot of the row. Set on rows written after Stage 7.1; null on earlier rows, whose lot is '
  'derived by app.ledger_grant_id.';

-- ---------------------------------------------------------------------------
-- Step 9: lot helpers and the four lot triggers (Revision 3 §4). No credit-writing function is
-- replaced: every 3000 body stays in force, and its writes to the three tables fire these triggers.
-- The triggers are created after the backfill (steps 5-7), so no historical row is applied twice.
-- ---------------------------------------------------------------------------

-- Remaining credits of a lot.
create function app.lot_remaining(g public.credit_grants) returns integer
language sql immutable
as $$ select g.granted - g.consumed - g.held - g.expired - g.restricted - g.revoked; $$;

-- The organisation's pooled purchased lot, created (empty) on first use. Caller holds the balance lock.
create function app.pool_lot(p_org uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  select id into v_id from public.credit_grants
   where organisation_id = p_org and source = 'purchased_pool' for update;
  if v_id is null then
    insert into public.credit_grants (organisation_id, source, granted_at, granted, status, metadata)
    values (p_org, 'purchased_pool', now(), 0, 'exhausted', jsonb_build_object('created_by_trigger', true))
    returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- The lot of a subscription allowance.
create function app.allowance_lot(p_allowance uuid) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare v_id uuid;
begin
  select id into v_id from public.credit_grants where allowance_id = p_allowance;
  if v_id is null then
    raise exception 'LOT_MISSING: allowance % has no credit lot', p_allowance using errcode = 'P0001';
  end if;
  return v_id;
end;
$$;

-- Validates a lot supplied by the writer (no 3000 body supplies one): same organisation; a
-- subscription row names the lot of its own allowance; a purchased row names the pooled lot.
create function app.lot_check_supplied(p_grant uuid, p_org uuid, p_source public.credit_source,
                                       p_allowance uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
declare g public.credit_grants;
begin
  select * into g from public.credit_grants where id = p_grant;
  if not found or g.organisation_id <> p_org
     or (p_source = 'subscription' and (g.source <> 'subscription' or g.allowance_id is distinct from p_allowance))
     or (p_source = 'purchased' and g.source <> 'purchased_pool') then
    raise exception 'LOT_OWNERSHIP_MISMATCH: lot % does not belong to this row', p_grant using errcode = 'P0001';
  end if;
end;
$$;

-- LOT_DRIFT (Revision 3 §4.5.4): identifiers and counts only, never customer content.
create function app.lot_drift(p_check text, p_org uuid, p_grant uuid, p_key text, p_type text,
                              p_expected bigint, p_found bigint) returns void
language plpgsql set search_path = ''
as $$
begin
  raise exception using
    errcode = 'PL001',
    message = 'LOT_DRIFT: purchased credit lot does not match the credit balance',
    detail  = format('check=%s organisation=%s grant=%s ledger_key=%s type=%s expected=%s found=%s',
                     p_check, p_org, p_grant, p_key, p_type, coalesce(p_expected::text, 'null'),
                     coalesce(p_found::text, 'null')),
    hint    = 'Do not repair manually. Run public.reconcile_lots and report to the owner.';
end;
$$;

-- T-A: the subscription lot is an exact copy of its allowance (absolute copy, not deltas).
create function app.lot_sync_allowance() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.credit_grants
      (organisation_id, source, subscription_id, allowance_id, granted_at, expires_at,
       granted, consumed, held, expired, restricted, revoked, status)
    values (new.organisation_id, 'subscription', new.subscription_id, new.id, new.created_at, new.period_end,
            new.granted, new.consumed, new.held, new.expired, new.restricted, 0, new.status::text)
    on conflict (allowance_id) do nothing;
  else
    update public.credit_grants
       set consumed = new.consumed, held = new.held, expired = new.expired,
           restricted = new.restricted, status = new.status::text
     where allowance_id = new.id;
    if not found then
      raise exception 'LOT_MISSING: allowance % has no credit lot', new.id using errcode = 'P0001';
    end if;
  end if;
  return null;
end;
$$;

-- T-L1: every new ledger row names its lot (only NEW.grant_id is set, before the row exists).
create function app.lot_stamp_ledger() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.grant_id is null then
    if new.source = 'subscription' then
      new.grant_id := app.allowance_lot(new.allowance_id);
    else
      new.grant_id := app.pool_lot(new.organisation_id);
    end if;
  else
    perform app.lot_check_supplied(new.grant_id, new.organisation_id, new.source, new.allowance_id);
  end if;
  return new;
end;
$$;

-- T-L2: the pooled lot changes by exactly the purchased row's term of the step-6 aggregate, after
-- the LOT_DRIFT checks (Revision 3 §4.5.3, in that order). Never repairs.
create function app.lot_apply_ledger() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  g public.credit_grants;
  q integer := new.quantity;
  dh integer := new.held_after - new.held_before;
  v_granted integer;
  v_consumed integer;
  v_held integer;
  v_restricted integer;
  v_revoked integer;
  v_remaining integer;
  v_balance_restricted integer;
begin
  -- 2. Lot identity.
  select * into g from public.credit_grants where id = new.grant_id for update;
  if not found then
    raise exception 'LOT_MISSING: purchased ledger row % names no credit lot', new.idempotency_key
      using errcode = 'P0001';
  end if;
  if g.source <> 'purchased_pool' or g.organisation_id <> new.organisation_id then
    raise exception 'LOT_OWNERSHIP_MISMATCH: purchased ledger row % does not name its pooled lot',
      new.idempotency_key using errcode = 'P0001';
  end if;

  -- 3. Row shape.
  if not coalesce(case new.type::text
           when 'purchase_allocation' then q > 0  and dh = 0
           when 'admin_adjustment'    then q <> 0 and dh = 0
           when 'refund'              then q <= 0 and dh = 0
           when 'dispute_hold'        then q < 0  and dh = 0
           when 'dispute_release'     then q > 0  and dh = 0
           when 'reservation'         then q = -1 and dh = 1
           when 'release'             then q = 1  and dh = -1
           when 'pif_generation'      then q = 0  and dh = -1
           else false end, false) then
    raise exception 'LOT_UNMAPPED_TYPE: purchased ledger row % has type % with quantity % and held change %',
      new.idempotency_key, new.type, q, dh using errcode = 'P0001';
  end if;

  -- 4-6. Pre-existing drift.
  if g.expired <> 0 then
    perform app.lot_drift('D1', new.organisation_id, g.id, new.idempotency_key, new.type::text, 0, g.expired);
  end if;
  if app.lot_remaining(g) <> new.available_before then
    perform app.lot_drift('D2', new.organisation_id, g.id, new.idempotency_key, new.type::text,
                          new.available_before, app.lot_remaining(g));
  end if;
  if g.held <> new.held_before then
    perform app.lot_drift('D3', new.organisation_id, g.id, new.idempotency_key, new.type::text,
                          new.held_before, g.held);
  end if;

  -- 7. New counters (§4.2 mapping) and status.
  v_granted    := g.granted + case when new.type = 'purchase_allocation'
                                     or (new.type = 'admin_adjustment' and q > 0) then q else 0 end;
  v_revoked    := g.revoked + case when new.type = 'refund'
                                     or (new.type = 'admin_adjustment' and q < 0) then -q else 0 end;
  v_held       := g.held + dh;
  v_consumed   := g.consumed + case when new.type = 'pif_generation' then -dh else 0 end;
  v_restricted := g.restricted + case when new.type in ('dispute_hold', 'dispute_release') then -q else 0 end;
  v_remaining  := v_granted - v_consumed - v_held - g.expired - v_restricted - v_revoked;

  -- 8-10. The result must equal the balance after the row.
  if v_remaining <> new.available_after then
    perform app.lot_drift('D5', new.organisation_id, g.id, new.idempotency_key, new.type::text,
                          new.available_after, v_remaining);
  end if;
  if v_held <> new.held_after then
    perform app.lot_drift('D6', new.organisation_id, g.id, new.idempotency_key, new.type::text,
                          new.held_after, v_held);
  end if;
  select b.purchased_restricted into v_balance_restricted
    from public.credit_balances b where b.organisation_id = new.organisation_id;
  if v_balance_restricted is distinct from v_restricted then
    perform app.lot_drift('D7', new.organisation_id, g.id, new.idempotency_key, new.type::text,
                          v_balance_restricted, v_restricted);
  end if;

  -- 11. Write the lot (CHECK constraints and credit_grants_guard still apply).
  update public.credit_grants
     set granted = v_granted, consumed = v_consumed, held = v_held, restricted = v_restricted,
         revoked = v_revoked,
         status = case when v_remaining = 0 and v_held = 0 and v_restricted = 0 then 'exhausted' else 'active' end
   where id = g.id;
  return null;
end;
$$;

-- T-R: every new reservation names its lot (step-7 formula).
create function app.lot_stamp_reservation() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.grant_id is null then
    if new.source = 'subscription' then
      new.grant_id := app.allowance_lot(new.allowance_id);
    else
      new.grant_id := app.pool_lot(new.organisation_id);
    end if;
  else
    perform app.lot_check_supplied(new.grant_id, new.organisation_id, new.source, new.allowance_id);
  end if;
  return new;
end;
$$;

create trigger credit_lot_sync_allowance after insert or update on public.subscription_allowances
  for each row execute function app.lot_sync_allowance();
create trigger credit_lot_stamp_ledger before insert on public.credit_transactions
  for each row execute function app.lot_stamp_ledger();
create trigger credit_lot_apply_ledger after insert on public.credit_transactions
  for each row when (new.source = 'purchased') execute function app.lot_apply_ledger();
create trigger credit_lot_stamp_reservation before insert on public.credit_reservations
  for each row execute function app.lot_stamp_reservation();
-- ---------------------------------------------------------------------------
-- Step 10: ledger-to-lot mapping and reconciliation v2 (spec §2.3, §8.4)
-- ---------------------------------------------------------------------------

-- The lot of a ledger row: its own grant_id (rows after 7.1), otherwise the deterministic rule:
-- subscription rows -> the lot of their allowance; purchased rows -> the organisation's pooled lot.
create function app.ledger_grant_id(t public.credit_transactions) returns uuid
language sql stable set search_path = ''
as $$
  select coalesce(t.grant_id,
    case when t.source = 'subscription'
         then (select g.id from public.credit_grants g where g.allowance_id = t.allowance_id)
         else (select g.id from public.credit_grants g
                where g.organisation_id = t.organisation_id and g.source = 'purchased_pool') end);
$$;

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
  ), lot_ledger as (
    select app.ledger_grant_id(t) as grant_id,
           sum(t.quantity)::bigint as led_avail,
           sum(t.held_after - t.held_before)::bigint as led_held,
           coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0)::bigint as led_restricted
    from public.credit_transactions t
    where p_org is null or t.organisation_id = p_org
    group by 1
  ), lots as (
    select g.organisation_id, g.id,
           coalesce(l.led_avail, 0) as led_avail, coalesce(l.led_held, 0) as led_held,
           coalesce(l.led_restricted, 0) as led_restricted,
           app.lot_remaining(g)::bigint as avail, g.held::bigint as held, g.restricted::bigint as restricted
    from public.credit_grants g
    left join lot_ledger l on l.grant_id = g.id
    where p_org is null or g.organisation_id = p_org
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
    union all
    select g.organisation_id, 'lot_available:' || g.id, g.led_avail, g.avail from lots g where g.led_avail <> g.avail
    union all
    select g.organisation_id, 'lot_held:' || g.id, g.led_held, g.held from lots g where g.led_held <> g.held
    union all
    select g.organisation_id, 'lot_restricted:' || g.id, g.led_restricted, g.restricted from lots g where g.led_restricted <> g.restricted
  )
  select d.organisation_id, d.scope, d.led_avail, d.avail from drift d;
end;
$$;

-- Lots against the cached columns, allowances, reservations and the mapping rule. Reports drift,
-- never repairs. Separate from reconcile_balances so its result shape and scopes stay unchanged.
create function public.reconcile_lots(p_org uuid default null)
returns table (organisation_id uuid, scope text, ledger_value bigint, stored_value bigint)
language plpgsql security definer set search_path = ''
as $$
begin
  return query
  with pool as (
    select b.organisation_id, b.purchased_available::bigint as avail, b.purchased_held::bigint as held,
           b.purchased_restricted::bigint as restricted,
           coalesce(app.lot_remaining(g), 0)::bigint as lot_avail, coalesce(g.held, 0)::bigint as lot_held,
           coalesce(g.restricted, 0)::bigint as lot_restricted
    from public.credit_balances b
    left join public.credit_grants g on g.organisation_id = b.organisation_id and g.source = 'purchased_pool'
    where p_org is null or b.organisation_id = p_org
  ), sub as (
    select g.organisation_id, g.id, g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked, g.status,
           g.expires_at, g.subscription_id, a.id as a_id, a.granted as a_granted, a.consumed as a_consumed,
           a.held as a_held, a.expired as a_expired, a.restricted as a_restricted, a.status::text as a_status,
           a.period_end, a.subscription_id as a_subscription_id, a.organisation_id as a_org
    from public.credit_grants g
    join public.subscription_allowances a on a.id = g.allowance_id
    where g.source = 'subscription' and (p_org is null or g.organisation_id = p_org)
  ), drift as (
    select p.organisation_id, 'lot_vs_cache:purchased_available' as scope, p.lot_avail as lv, p.avail as sv
      from pool p where p.lot_avail <> p.avail
    union all
    select p.organisation_id, 'lot_vs_cache:purchased_held', p.lot_held, p.held from pool p where p.lot_held <> p.held
    union all
    select p.organisation_id, 'lot_vs_cache:purchased_restricted', p.lot_restricted, p.restricted
      from pool p where p.lot_restricted <> p.restricted
    union all
    select s.organisation_id, 'lot_vs_allowance:' || s.id, 1::bigint, 0::bigint from sub s
     where (s.granted, s.consumed, s.held, s.expired, s.restricted, s.revoked, s.status, s.expires_at,
            s.subscription_id, s.organisation_id)
           is distinct from (s.a_granted, s.a_consumed, s.a_held, s.a_expired, s.a_restricted, 0, s.a_status,
            s.period_end, s.a_subscription_id, s.a_org)
    union all
    select a.organisation_id, 'lot_missing:allowance:' || a.id, 0::bigint, 1::bigint
      from public.subscription_allowances a
     where (p_org is null or a.organisation_id = p_org)
       and not exists (select 1 from public.credit_grants g where g.allowance_id = a.id)
    union all
    select g.organisation_id, 'lot_status:' || g.id, 1::bigint, 0::bigint from public.credit_grants g
     where g.source = 'purchased_pool' and (p_org is null or g.organisation_id = p_org)
       and g.status <> case when app.lot_remaining(g) = 0 and g.held = 0 and g.restricted = 0
                            then 'exhausted' else 'active' end
    union all
    select t.organisation_id, 'ledger_unmapped:' || t.id, 0::bigint, 1::bigint from public.credit_transactions t
     where (p_org is null or t.organisation_id = p_org) and app.ledger_grant_id(t) is null
    union all
    select t.organisation_id, 'ledger_grant_mismatch:' || t.id, 1::bigint, 0::bigint
      from public.credit_transactions t
     where t.grant_id is not null and (p_org is null or t.organisation_id = p_org)
       and t.grant_id is distinct from (
             case when t.source = 'subscription'
                  then (select g.id from public.credit_grants g where g.allowance_id = t.allowance_id)
                  else (select g.id from public.credit_grants g
                         where g.organisation_id = t.organisation_id and g.source = 'purchased_pool') end)
    union all
    select r.organisation_id, 'reservation_lot:' || r.id, 1::bigint, 0::bigint
      from public.credit_reservations r join public.credit_grants g on g.id = r.grant_id
     where (p_org is null or r.organisation_id = p_org)
       and (g.organisation_id <> r.organisation_id
            or (r.source = 'subscription' and g.allowance_id is distinct from r.allowance_id)
            or (r.source = 'purchased' and g.source <> 'purchased_pool'))
    union all
    select g.organisation_id, 'lot_held_reservations:' || g.id,
           (select count(*) from public.credit_reservations r where r.grant_id = g.id and r.status = 'held'),
           g.held::bigint
      from public.credit_grants g
     where (p_org is null or g.organisation_id = p_org)
       and g.held <> (select count(*) from public.credit_reservations r where r.grant_id = g.id and r.status = 'held')
  )
  select d.organisation_id, d.scope, d.lv, d.sv from drift d;
end;
$$;

-- Nightly billing_ledger_check: records drift from reconcile_balances and reconcile_lots.
create or replace function public.record_reconciliation() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
  v_count integer := 0;
begin
  for d in select * from public.reconcile_balances(null)
           union all select * from public.reconcile_lots(null) loop
    perform app.audit(d.organisation_id, null, 'system', 'credit.reconciliation_drift', 'credit_balances',
      d.organisation_id::text, jsonb_build_object('scope', d.scope, 'ledger', d.ledger_value, 'stored', d.stored_value));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Step 11: postconditions Q1-Q8, Q6b, global totals (Q8c), lot triggers (Q9) and unchanged
-- inventory definitions (Q10) (spec §8.3, §9; Revision 3 §7)
-- ---------------------------------------------------------------------------
do $$
begin
  perform pg_temp.m7_assert_empty('Q1 one lot per allowance', $q$
    select a.id from public.subscription_allowances a
    left join public.credit_grants g on g.allowance_id = a.id where g.id is null
    union all
    select g.id from public.credit_grants g where g.source = 'subscription'
      and not exists (select 1 from public.subscription_allowances a where a.id = g.allowance_id)
  $q$);

  perform pg_temp.m7_assert_empty('Q2 subscription lots equal allowances', $q$
    select g.id from public.credit_grants g join public.subscription_allowances a on a.id = g.allowance_id
    where (g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked, g.expires_at,
           g.organisation_id, g.subscription_id, g.status::text)
       is distinct from (a.granted, a.consumed, a.held, a.expired, a.restricted, 0, a.period_end,
           a.organisation_id, a.subscription_id, a.status::text)
  $q$);

  perform pg_temp.m7_assert_empty('Q3 pooled lots equal purchased columns', $q$
    select p.organisation_id from m7_pre p
    left join public.credit_grants g on g.organisation_id = p.organisation_id and g.source = 'purchased_pool'
    where coalesce(g.granted - g.consumed - g.held - g.expired - g.restricted - g.revoked, 0) <> p.purchased_available
       or coalesce(g.held, 0) <> p.purchased_held
       or coalesce(g.restricted, 0) <> p.purchased_restricted
  $q$);

  perform pg_temp.m7_assert_empty('Q4 pooled lots', $q$
    select organisation_id from public.credit_grants where source = 'purchased_pool'
    group by organisation_id having count(*) > 1
    union all
    select g.organisation_id from public.credit_grants g where g.source = 'purchased_pool'
      and not exists (select 1 from public.credit_transactions t where t.organisation_id = g.organisation_id and t.source = 'purchased')
  $q$);

  perform pg_temp.m7_assert_empty('Q5 allowance totals', $q$
    select p.organisation_id from m7_pre p
    where (p.alw_granted, p.alw_consumed, p.alw_held, p.alw_expired, p.alw_restricted, p.alw_rows) is distinct from (
      select row(coalesce(sum(granted),0), coalesce(sum(consumed),0), coalesce(sum(held),0),
             coalesce(sum(expired),0), coalesce(sum(restricted),0), count(*))
      from public.credit_grants g where g.organisation_id = p.organisation_id and g.source = 'subscription')
  $q$);

  perform pg_temp.m7_assert_empty('Q6 ledger fingerprint', $q$
    select coalesce(p.organisation_id, n.organisation_id) as organisation_id from m7_ledger_pre p
    full join (select t.organisation_id, count(*) as ledger_rows,
                      encode(sha256(convert_to(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), 'UTF8')), 'hex') as ledger_fp
               from public.credit_transactions t group by t.organisation_id) n
      on n.organisation_id = p.organisation_id
    where (p.ledger_rows, p.ledger_fp) is distinct from (n.ledger_rows, n.ledger_fp)
    union all
    select null from m7_ledger_pre_global g
    where (g.ledger_rows, g.ledger_fp) is distinct from (
      select row(count(*), encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t) - 'grant_id')::text, E'\n' order by t.id), ''), 'UTF8')), 'hex'))
      from public.credit_transactions t)
  $q$);

  perform pg_temp.m7_assert_empty('Q6b ledger grant_id and columns', $q$
    select t.id from public.credit_transactions t where t.grant_id is not null
    union all
    select null where (select array_agg(column_name::text order by column_name::text collate "C") from information_schema.columns
                       where table_schema = 'public' and table_name = 'credit_transactions')
       is distinct from array['actor_user_id','allowance_id','available_after','available_before','created_at',
                              'grant_id','held_after','held_before','id','idempotency_key','metadata','organisation_id',
                              'payment_id','pif_version_id','quantity','reason','reservation_id','source',
                              'stripe_object_id','type']
  $q$);

  perform pg_temp.m7_assert_empty('Q7 reservation lots', $q$
    select r.id from public.credit_reservations r left join public.credit_grants g on g.id = r.grant_id
    where g.id is null or g.organisation_id <> r.organisation_id
       or (r.source = 'subscription' and g.allowance_id is distinct from r.allowance_id)
       or (r.source = 'purchased' and g.source <> 'purchased_pool')
    union all
    select g.id::uuid from public.credit_grants g
    where g.held <> (select count(*) from public.credit_reservations r where r.grant_id = g.id and r.status = 'held')
  $q$);

  perform pg_temp.m7_assert_empty('Q8 reconcile_balances v2', $q$
    select * from public.reconcile_balances()
  $q$);

  perform pg_temp.m7_assert_empty('Q8b reconcile_lots', $q$
    select * from public.reconcile_lots()
  $q$);

  perform pg_temp.m7_assert_empty('Q8c global totals', $q$
    select 1 where
      (select (coalesce(sum(purchased_available), 0)::numeric, coalesce(sum(purchased_held), 0)::numeric, coalesce(sum(purchased_restricted), 0)::numeric,
               coalesce(sum(alw_granted), 0)::numeric, coalesce(sum(alw_consumed), 0)::numeric, coalesce(sum(alw_held), 0)::numeric,
               coalesce(sum(alw_expired), 0)::numeric, coalesce(sum(alw_restricted), 0)::numeric, coalesce(sum(alw_rows), 0)::numeric,
               coalesce(sum(res_rows), 0)::numeric)
         from m7_pre)
      is distinct from
      (select (coalesce(sum(app.lot_remaining(g)) filter (where g.source = 'purchased_pool'), 0)::numeric,
               coalesce(sum(g.held) filter (where g.source = 'purchased_pool'), 0)::numeric,
               coalesce(sum(g.restricted) filter (where g.source = 'purchased_pool'), 0)::numeric,
               coalesce(sum(g.granted) filter (where g.source = 'subscription'), 0)::numeric,
               coalesce(sum(g.consumed) filter (where g.source = 'subscription'), 0)::numeric,
               coalesce(sum(g.held) filter (where g.source = 'subscription'), 0)::numeric,
               coalesce(sum(g.expired) filter (where g.source = 'subscription'), 0)::numeric,
               coalesce(sum(g.restricted) filter (where g.source = 'subscription'), 0)::numeric,
               count(*) filter (where g.source = 'subscription')::numeric,
               (select count(*) from public.credit_reservations)::numeric)
         from public.credit_grants g)
  $q$);

  perform pg_temp.m7_assert_empty('Q9 lot triggers', $q$
    with actual as (
      select c.oid::regclass::text as tbl, p.proname::text as fn, t.tgtype::int as tgtype,
             t.tgenabled::text as enabled, t.tgattr::text as cols, pg_get_triggerdef(t.oid) as def
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_proc p on p.oid = t.tgfoid
      join pg_namespace n on n.oid = p.pronamespace
      where not t.tgisinternal and n.nspname = 'app'
        and p.proname in ('lot_sync_allowance', 'lot_stamp_ledger', 'lot_apply_ledger', 'lot_stamp_reservation')
    ), expected (tbl, fn, tgtype, qual) as (values
      -- tgtype bits: ROW 1, BEFORE 2, INSERT 4, UPDATE 16
      ('subscription_allowances', 'lot_sync_allowance',    21, false),
      ('credit_transactions',     'lot_stamp_ledger',       7, false),
      ('credit_transactions',     'lot_apply_ledger',       5, true),
      ('credit_reservations',     'lot_stamp_reservation',  7, false))
    select coalesce(a.fn, e.fn) as fn, a.def from actual a
    full join expected e on e.fn = a.fn and e.tbl = a.tbl and e.tgtype = a.tgtype
    where a.fn is null or e.fn is null or a.enabled <> 'O' or a.cols <> ''
       or (e.qual and position('WHEN ((new.source = ''purchased''' in a.def) = 0)
       or (not e.qual and position(' WHEN ' in a.def) > 0)
    union all
    select fn, null from actual group by fn having count(*) <> 1
  $q$);

  perform pg_temp.m7_assert_empty('Q10 inventory definitions unchanged', $q$
    select coalesce(a.fn, b.fn) as fn from m7_fn_pre a full join pg_temp.m7_inventory() b on b.fn = a.fn
    where a.def_md5 is distinct from b.def_md5
  $q$);
end $$;

-- ---------------------------------------------------------------------------
-- Step 12: privileges (SEC-L5: service role only; trigger functions cannot be called directly)
-- ---------------------------------------------------------------------------
revoke all on function app.lot_remaining(public.credit_grants) from public, anon, authenticated;
revoke all on function app.pool_lot(uuid) from public, anon, authenticated;
revoke all on function app.allowance_lot(uuid) from public, anon, authenticated;
revoke all on function app.lot_check_supplied(uuid, uuid, public.credit_source, uuid) from public, anon, authenticated;
revoke all on function app.lot_drift(text, uuid, uuid, text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function app.lot_sync_allowance() from public, anon, authenticated;
revoke all on function app.lot_stamp_ledger() from public, anon, authenticated;
revoke all on function app.lot_apply_ledger() from public, anon, authenticated;
revoke all on function app.lot_stamp_reservation() from public, anon, authenticated;
revoke all on function app.ledger_grant_id(public.credit_transactions) from public, anon, authenticated;
revoke all on function app.credit_grants_guard() from public, anon, authenticated;
revoke all on function app.credit_grants_ownership() from public, anon, authenticated;
revoke all on function public.reconcile_lots(uuid) from public, anon, authenticated;
grant execute on function public.reconcile_lots(uuid) to service_role;
