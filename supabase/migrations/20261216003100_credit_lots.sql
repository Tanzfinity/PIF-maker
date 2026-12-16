-- Milestone 7, Stage 7.1: credit lots for legacy credit data.
-- Specification: docs/reviews/milestone-7-stage-1-legacy-migration-spec.md (revision 2.3, approved).
--
--   * One lot per subscription allowance and ONE pooled purchased lot per organisation with purchased
--     history (M1, D77 deferred). No opening ledger rows (M2): this file writes no ledger row.
--   * Historical ledger rows are never changed. They map to lots by a deterministic rule
--     (app.ledger_grant_id). Rows written after this migration carry grant_id directly.
--   * Every reservation is assigned to its lot (credit_reservations.grant_id, NOT NULL).
--   * The credit primitives dual-write the lots and the existing columns, under the same locks,
--     with the same signatures, return values, error codes and ledger rows.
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
-- Step 9: credit primitives, dual-writing lots and the existing columns (spec §2.5, §11.1)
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
    values (p_org, 'purchased_pool', now(), 0, 'exhausted', jsonb_build_object('created_by_function', true))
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

-- Apply counter deltas to one lot. A pooled lot's status is derived; a subscription lot's status
-- follows its allowance (p_status). Caller holds the balance lock.
create function app.lot_apply(
  p_grant uuid, p_granted integer default 0, p_consumed integer default 0, p_held integer default 0,
  p_expired integer default 0, p_restricted integer default 0, p_revoked integer default 0,
  p_status text default null
) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  update public.credit_grants set
    granted = granted + p_granted, consumed = consumed + p_consumed, held = held + p_held,
    expired = expired + p_expired, restricted = restricted + p_restricted, revoked = revoked + p_revoked,
    status = case
      when source = 'purchased_pool' then
        case when (granted + p_granted) - (consumed + p_consumed) - (held + p_held) - (expired + p_expired)
                  - (restricted + p_restricted) - (revoked + p_revoked) = 0
                  and held + p_held = 0 and restricted + p_restricted = 0
             then 'exhausted' else 'active' end
      else coalesce(p_status, status) end
  where id = p_grant
  returning id into v_id;
  if v_id is null then
    raise exception 'LOT_MISSING: credit lot % not found', p_grant using errcode = 'P0001';
  end if;
end;
$$;

-- Ledger rows carry their lot. Same signature; the lot follows the deterministic mapping rule.
create or replace function app.write_ledger(
  p_org uuid, p_actor uuid, p_type public.ledger_type, p_source public.credit_source,
  p_quantity integer, p_available_before integer, p_held_before integer, p_held_after integer,
  p_key text, p_allowance uuid default null, p_reservation uuid default null,
  p_payment uuid default null, p_version uuid default null, p_stripe_object text default null,
  p_reason text default null, p_metadata jsonb default '{}'
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_grant uuid;
begin
  if p_source = 'subscription' then
    select g.id into v_grant from public.credit_grants g where g.allowance_id = p_allowance;
  else
    select g.id into v_grant from public.credit_grants g
     where g.organisation_id = p_org and g.source = 'purchased_pool';
  end if;
  if v_grant is null then
    raise exception 'LOT_MISSING: no credit lot for ledger row %', p_key using errcode = 'P0001';
  end if;
  insert into public.credit_transactions (
    organisation_id, actor_user_id, type, source, quantity, available_before, available_after,
    held_before, held_after, allowance_id, reservation_id, payment_id, pif_version_id,
    stripe_object_id, idempotency_key, reason, metadata, grant_id)
  values (
    p_org, p_actor, p_type, p_source, p_quantity, p_available_before, p_available_before + p_quantity,
    p_held_before, p_held_after, p_allowance, p_reservation, p_payment, p_version,
    p_stripe_object, p_key, p_reason, coalesce(p_metadata, '{}'), v_grant)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function app.expire_allowances(p_org uuid, p_reason text default null) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  a public.subscription_allowances;
  v_unused integer;
  v_count integer := 0;
begin
  for a in
    select * from public.subscription_allowances
    where organisation_id = p_org and status = 'active' and period_end <= app.now()
    for update
  loop
    v_unused := app.allowance_available(a);
    if v_unused > 0 then
      perform app.write_ledger(p_org, null, 'subscription_expiry', 'subscription', -v_unused,
        v_unused, a.held, a.held, 'expire:' || a.id, a.id, p_reason => p_reason);
    end if;
    update public.subscription_allowances
       set expired = expired + v_unused, status = 'expired'
     where id = a.id;
    perform app.lot_apply(app.allowance_lot(a.id), p_expired => v_unused, p_status => 'expired');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create or replace function app.allocate_current_allowance(p_org uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  k integer;
  v_start timestamptz;
  v_end timestamptz;
  v_id uuid;
begin
  s := app.entitled_subscription(p_org);
  if s.id is null then return null; end if;
  k := app.period_index_at(s.billing_cycle_anchor, app.now());
  if k < 0 then return null; end if;
  select pb.period_start, pb.period_end into v_start, v_end from app.period_bounds(s.billing_cycle_anchor, k) pb;
  if v_start < s.entitlement_start or v_start >= s.paid_through then
    return null;
  end if;
  insert into public.subscription_allowances
    (organisation_id, subscription_id, period_index, period_start, period_end, granted)
  values (p_org, s.id, k, v_start, v_end, s.credits_per_period)
  on conflict (subscription_id, period_index) do nothing
  returning id into v_id;
  if v_id is not null then
    insert into public.credit_grants
      (organisation_id, source, subscription_id, allowance_id, granted_at, expires_at, granted, status)
    values (p_org, 'subscription', s.id, v_id, now(), v_end, s.credits_per_period, 'active');
    perform app.write_ledger(p_org, null, 'subscription_allocation', 'subscription',
      s.credits_per_period, 0, 0, 0, 'alloc:' || s.id || ':' || k, v_id,
      p_stripe_object => s.stripe_subscription_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.grant_purchased_credits(
  p_org uuid, p_product_key text, p_checkout_session_id text, p_payment jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p public.credit_products;
  v public.payments;
  b public.credit_balances;
  v_key text := 'purchase:' || p_checkout_session_id;
begin
  select * into p from public.credit_products where key = p_product_key and kind = 'credit_pack' and active;
  if not found then
    raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
  end if;
  if coalesce(p_payment ->> 'currency', 'GBP') <> p.currency then
    raise exception 'AMOUNT_MISMATCH: currency' using errcode = 'P0001';
  end if;
  if coalesce(p_payment ->> 'tax_mode', 'off') = 'off'
     and coalesce((p_payment ->> 'amount_total_minor')::int, -1) <> p.amount_minor then
    raise exception 'AMOUNT_MISMATCH: expected % minor units', p.amount_minor using errcode = 'P0001';
  end if;

  b := app.lock_balance(p_org);
  if exists (select 1 from public.credit_transactions where idempotency_key = v_key) then
    select * into v from public.payments where stripe_checkout_session_id = p_checkout_session_id;
    return jsonb_build_object('payment_id', v.id, 'credits', v.credits_granted, 'duplicate', true);
  end if;

  v := app.upsert_payment(p_org, 'credit_pack', 'paid', p.id, null, p_checkout_session_id, null, p_payment);
  update public.payments set status = 'paid', credits_granted = p.credits,
         paid_at = coalesce(paid_at, app.now())
   where id = v.id;
  update public.credit_balances set purchased_available = purchased_available + p.credits
   where organisation_id = p_org;
  perform app.lot_apply(app.pool_lot(p_org), p_granted => p.credits);
  perform app.write_ledger(p_org, null, 'purchase_allocation', 'purchased', p.credits,
    b.purchased_available, b.purchased_held, b.purchased_held, v_key,
    p_payment => v.id, p_stripe_object => p_checkout_session_id);
  return jsonb_build_object('payment_id', v.id, 'credits', p.credits, 'duplicate', false);
end;
$$;

create or replace function public.refund_purchase(p_payment_id uuid, p_credits integer, p_amount_refunded_minor integer, p_reason text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v public.payments;
  b public.credit_balances;
  v_refundable integer;
  v_remove integer;
  v_shortfall integer;
  v_release integer;
  v_lot uuid;
begin
  select * into v from public.payments where id = p_payment_id;
  if not found or v.kind <> 'credit_pack' then
    raise exception 'NOT_FOUND: credit pack payment %', p_payment_id using errcode = 'P0002';
  end if;
  b := app.lock_balance(v.organisation_id);
  if exists (select 1 from public.credit_transactions where idempotency_key = p_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  select * into v from public.payments where id = p_payment_id for update;
  v_lot := app.pool_lot(v.organisation_id);

  -- D8: this payment's credits held for a dispute are released first and then removed with the
  -- rest, so a refund during a dispute never misses them.
  v_release := least(greatest(p_credits, 0), v.credits_restricted);
  if v_release > 0 then
    update public.credit_balances
       set purchased_restricted = purchased_restricted - v_release,
           purchased_available = purchased_available + v_release
     where organisation_id = v.organisation_id;
    perform app.lot_apply(v_lot, p_restricted => -v_release);
    perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'purchased', v_release,
      b.purchased_available, b.purchased_held, b.purchased_held, p_key || ':release',
      p_payment => v.id, p_reason => 'Released for refund');
    update public.payments set credits_restricted = credits_restricted - v_release where id = v.id;
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    select * into v from public.payments where id = v.id;
  end if;

  v_refundable := v.credits_granted - v.credits_clawed_back - v.refund_shortfall;
  v_remove := least(greatest(p_credits, 0), v_refundable, b.purchased_available);
  v_shortfall := least(greatest(p_credits, 0), v_refundable) - v_remove;

  update public.credit_balances set purchased_available = purchased_available - v_remove
   where organisation_id = v.organisation_id;
  perform app.lot_apply(v_lot, p_revoked => v_remove);
  update public.payments set
    credits_clawed_back = credits_clawed_back + v_remove,
    refund_shortfall = refund_shortfall + v_shortfall,
    amount_refunded_minor = least(amount_total_minor, amount_refunded_minor + greatest(p_amount_refunded_minor, 0)),
    status = case when least(amount_total_minor, amount_refunded_minor + greatest(p_amount_refunded_minor, 0)) >= amount_total_minor
                  then 'refunded'::public.payment_status else 'partially_refunded'::public.payment_status end
  where id = v.id;
  perform app.write_ledger(v.organisation_id, null, 'refund', 'purchased', -v_remove,
    b.purchased_available, b.purchased_held, b.purchased_held, p_key,
    p_payment => v.id, p_reason => p_reason,
    p_metadata => jsonb_build_object('requested', p_credits, 'shortfall', v_shortfall));
  if v_shortfall > 0 then
    perform app.audit(v.organisation_id, null, 'stripe', 'credit.refund_shortfall', 'payments', v.id::text,
      jsonb_build_object('shortfall', v_shortfall, 'reason', p_reason));
  end if;
  return jsonb_build_object('removed', v_remove, 'shortfall', v_shortfall, 'duplicate', false);
end;
$$;

create or replace function public.void_allowance_for_refund(
  p_payment_id uuid, p_reason text, p_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  a public.subscription_allowances;
  v_voided integer := 0;
  v_unused integer;
begin
  select * into v from public.payments where id = p_payment_id;
  if not found or v.kind <> 'subscription_invoice' then
    raise exception 'NOT_FOUND: subscription invoice payment %', p_payment_id using errcode = 'P0002';
  end if;
  perform app.lock_balance(v.organisation_id);
  if exists (select 1 from public.audit_logs where action = 'credit.allowance_voided' and target_id = p_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  update public.subscriptions set paid_through = least(paid_through, greatest(app.now(), v.period_start))
   where id = v.subscription_id;
  for a in
    select * from public.subscription_allowances
     where subscription_id = v.subscription_id and status = 'active'
       and period_start >= v.period_start and period_start < v.period_end
     for update
  loop
    v_unused := app.allowance_available(a);
    if v_unused > 0 then
      perform app.write_ledger(v.organisation_id, null, 'subscription_expiry', 'subscription', -v_unused,
        v_unused, a.held, a.held, p_key || ':' || a.id, a.id, p_payment => v.id, p_reason => p_reason);
    end if;
    update public.subscription_allowances set expired = expired + v_unused, status = 'voided' where id = a.id;
    perform app.lot_apply(app.allowance_lot(a.id), p_expired => v_unused, p_status => 'voided');
    v_voided := v_voided + v_unused;
  end loop;
  update public.payments set status = 'refunded', amount_refunded_minor = amount_total_minor where id = v.id;
  perform app.refresh_allowance_cache(v.organisation_id);
  perform app.audit(v.organisation_id, null, 'stripe', 'credit.allowance_voided', 'payments', p_key,
    jsonb_build_object('payment_id', v.id, 'voided', v_voided, 'reason', p_reason));
  return jsonb_build_object('voided', v_voided, 'duplicate', false);
end;
$$;

create or replace function public.admin_adjust_credits(
  p_org uuid, p_admin uuid, p_quantity integer, p_reason text, p_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare b public.credit_balances;
begin
  if not app.is_platform_admin(p_admin) then
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
  end if;
  if char_length(coalesce(trim(p_reason), '')) < 3 then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  if p_quantity = 0 then
    raise exception 'INVALID_QUANTITY' using errcode = 'P0001';
  end if;
  b := app.lock_balance(p_org);
  if exists (select 1 from public.credit_transactions where idempotency_key = p_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if b.purchased_available + p_quantity < 0 then
    raise exception 'INSUFFICIENT_CREDITS: adjustment would make the balance negative' using errcode = 'P0001';
  end if;
  update public.credit_balances set purchased_available = purchased_available + p_quantity
   where organisation_id = p_org;
  perform app.lot_apply(app.pool_lot(p_org), p_granted => greatest(p_quantity, 0),
                        p_revoked => greatest(-p_quantity, 0));
  perform app.write_ledger(p_org, p_admin, 'admin_adjustment', 'purchased', p_quantity,
    b.purchased_available, b.purchased_held, b.purchased_held, p_key, p_reason => p_reason);
  perform app.audit(p_org, p_admin, 'admin', 'credit.admin_adjustment', 'credit_balances', p_org::text,
    jsonb_build_object('quantity', p_quantity, 'reason', p_reason));
  return jsonb_build_object('purchased_available', b.purchased_available + p_quantity, 'duplicate', false);
end;
$$;

-- Hold one credit: the current subscription lot first (earliest expiry), then the pooled lot.
-- Caller holds the balance lock and has run ensure_allowance_locked. Returns NULL when no credit
-- is available.
create or replace function app.hold_credit(p_org uuid, p_actor uuid, p_version uuid, p_key text, p_expires_at timestamp with time zone)
 RETURNS credit_reservations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  a public.subscription_allowances;
  b public.credit_balances;
  r public.credit_reservations;
  g public.credit_grants;
begin
  select gl.* into g from public.credit_grants gl
    join public.subscription_allowances al on al.id = gl.allowance_id
   where gl.organisation_id = p_org and gl.source = 'subscription' and gl.status = 'active'
     and al.period_start <= app.now() and gl.expires_at > app.now()
     and app.lot_remaining(gl) > 0
   order by gl.expires_at, gl.granted_at, gl.id limit 1 for update of gl;
  if found then
    select * into a from public.subscription_allowances where id = g.allowance_id for update;
    insert into public.credit_reservations
      (organisation_id, source, allowance_id, pif_version_id, expires_at, idempotency_key, created_by, grant_id)
    values (p_org, 'subscription', a.id, p_version, p_expires_at, p_key, p_actor, g.id)
    returning * into r;
    update public.subscription_allowances set held = held + 1 where id = a.id;
    perform app.lot_apply(g.id, p_held => 1);
    perform app.write_ledger(p_org, p_actor, 'reservation', 'subscription', -1,
      app.allowance_available(a), a.held, a.held + 1, 'reserve:' || p_key, a.id, r.id,
      p_version => p_version);
    perform app.refresh_allowance_cache(p_org);
    return r;
  end if;

  select * into b from public.credit_balances where organisation_id = p_org;
  select * into g from public.credit_grants
   where organisation_id = p_org and source = 'purchased_pool' for update;
  if found and app.lot_remaining(g) > 0 then
    insert into public.credit_reservations
      (organisation_id, source, pif_version_id, expires_at, idempotency_key, created_by, grant_id)
    values (p_org, 'purchased', p_version, p_expires_at, p_key, p_actor, g.id)
    returning * into r;
    update public.credit_balances
       set purchased_available = purchased_available - 1, purchased_held = purchased_held + 1
     where organisation_id = p_org;
    perform app.lot_apply(g.id, p_held => 1);
    perform app.write_ledger(p_org, p_actor, 'reservation', 'purchased', -1,
      b.purchased_available, b.purchased_held, b.purchased_held + 1, 'reserve:' || p_key,
      p_reservation => r.id, p_version => p_version);
    return r;
  end if;
  return null;
end;
$$;

-- True when a credit could be held right now (caller holds the lock). Reads the lots.
create or replace function app.credit_available(p_org uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  select exists (select 1 from public.credit_grants g
                   join public.subscription_allowances a on a.id = g.allowance_id
                  where g.organisation_id = p_org and g.source = 'subscription' and g.status = 'active'
                    and a.period_start <= app.now() and g.expires_at > app.now()
                    and app.lot_remaining(g) > 0)
      or exists (select 1 from public.credit_grants g
                  where g.organisation_id = p_org and g.source = 'purchased_pool'
                    and app.lot_remaining(g) > 0);
$$;

-- Return a held credit to its lot. Caller holds the balance lock.
create or replace function app.release_reservation_locked(p_reservation uuid, p_reason text, p_key text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.credit_reservations;
  a public.subscription_allowances;
  b public.credit_balances;
begin
  select * into r from public.credit_reservations where id = p_reservation for update;
  if not found or r.status <> 'held' then
    return false;
  end if;
  if r.source = 'subscription' then
    select * into a from public.subscription_allowances where id = r.allowance_id for update;
    update public.subscription_allowances set held = held - 1 where id = a.id;
    perform app.lot_apply(r.grant_id, p_held => -1);
    perform app.write_ledger(r.organisation_id, null, 'release', 'subscription', 1,
      app.allowance_available(a), a.held, a.held - 1, p_key, a.id, r.id,
      p_version => r.pif_version_id, p_reason => p_reason);
    if a.status <> 'active' or a.period_end <= app.now() then
      -- The period ended while the credit was held: it expires now (no accumulation).
      update public.subscription_allowances set expired = expired + 1 where id = a.id;
      perform app.lot_apply(r.grant_id, p_expired => 1);
      perform app.write_ledger(r.organisation_id, null, 'subscription_expiry', 'subscription', -1,
        1, a.held - 1, a.held - 1, p_key || ':expire', a.id, r.id, p_reason => 'period ended while held');
    end if;
    perform app.refresh_allowance_cache(r.organisation_id);
  else
    select * into b from public.credit_balances where organisation_id = r.organisation_id;
    update public.credit_balances
       set purchased_available = purchased_available + 1, purchased_held = purchased_held - 1
     where organisation_id = r.organisation_id;
    perform app.lot_apply(r.grant_id, p_held => -1);
    perform app.write_ledger(r.organisation_id, null, 'release', 'purchased', 1,
      b.purchased_available, b.purchased_held, b.purchased_held - 1, p_key,
      p_reservation => r.id, p_version => r.pif_version_id, p_reason => p_reason);
  end if;
  update public.credit_reservations set status = 'released', settled_at = app.now() where id = r.id;
  return true;
end;
$$;

-- Consume a held credit (successful generation). Caller holds the balance lock.
create or replace function app.consume_reservation_locked(p_reservation uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.credit_reservations;
  a public.subscription_allowances;
  b public.credit_balances;
begin
  select * into r from public.credit_reservations where id = p_reservation for update;
  if r.status <> 'held' then
    raise exception 'RESERVATION_NOT_HELD' using errcode = 'P0001';
  end if;
  if r.source = 'subscription' then
    select * into a from public.subscription_allowances where id = r.allowance_id for update;
    update public.subscription_allowances set held = held - 1, consumed = consumed + 1 where id = a.id;
    perform app.lot_apply(r.grant_id, p_held => -1, p_consumed => 1);
    perform app.write_ledger(r.organisation_id, p_actor, 'pif_generation', 'subscription', 0,
      app.allowance_available(a), a.held, a.held - 1, 'consume:' || r.id, a.id, r.id,
      p_version => r.pif_version_id);
    perform app.refresh_allowance_cache(r.organisation_id);
  else
    select * into b from public.credit_balances where organisation_id = r.organisation_id;
    update public.credit_balances set purchased_held = purchased_held - 1
     where organisation_id = r.organisation_id;
    perform app.lot_apply(r.grant_id, p_held => -1, p_consumed => 1);
    perform app.write_ledger(r.organisation_id, p_actor, 'pif_generation', 'purchased', 0,
      b.purchased_available, b.purchased_held, b.purchased_held - 1, 'consume:' || r.id,
      p_reservation => r.id, p_version => r.pif_version_id);
  end if;
  update public.credit_reservations set status = 'consumed', settled_at = app.now() where id = r.id;
end;
$$;

create or replace function app.dispute_hold(p_payment uuid, p_dispute text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  b public.credit_balances;
  a public.subscription_allowances;
  v_unused integer;
  v_hold integer := 0;
  v_not_held integer := 0;
  v_u integer;
begin
  select * into v from public.payments where id = p_payment for update;
  if v.kind = 'credit_pack' then
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    v_unused := greatest(v.credits_granted - v.credits_clawed_back - v.refund_shortfall - v.credits_restricted, 0);
    v_hold := least(v_unused, b.purchased_available);
    v_not_held := v_unused - v_hold;
    if v_hold > 0 then
      update public.credit_balances
         set purchased_available = purchased_available - v_hold,
             purchased_restricted = purchased_restricted + v_hold
       where organisation_id = v.organisation_id;
      perform app.lot_apply(app.pool_lot(v.organisation_id), p_restricted => v_hold);
      perform app.write_ledger(v.organisation_id, null, 'dispute_hold', 'purchased', -v_hold,
        b.purchased_available, b.purchased_held, b.purchased_held, 'dispute_hold:' || p_dispute || ':' || v.id,
        p_payment => v.id, p_stripe_object => p_dispute, p_reason => 'Payment dispute opened');
    end if;
  else
    for a in
      select * from public.subscription_allowances
       where subscription_id = v.subscription_id and status = 'active'
         and period_start >= v.period_start and period_start < v.period_end
       for update
    loop
      v_u := app.allowance_available(a);
      if v_u > 0 then
        update public.subscription_allowances set restricted = restricted + v_u where id = a.id;
        perform app.lot_apply(app.allowance_lot(a.id), p_restricted => v_u);
        perform app.write_ledger(v.organisation_id, null, 'dispute_hold', 'subscription', -v_u,
          v_u, a.held, a.held, 'dispute_hold:' || p_dispute || ':' || a.id, a.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => 'Payment dispute opened');
        v_hold := v_hold + v_u;
      end if;
    end loop;
    perform app.refresh_allowance_cache(v.organisation_id);
  end if;
  update public.payments set credits_restricted = credits_restricted + v_hold where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe', 'credit.dispute_hold', 'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'held', v_hold, 'used_or_reserved_not_held', v_not_held));
  return jsonb_build_object('held', v_hold, 'not_held', v_not_held);
end;
$$;

create or replace function app.dispute_release(p_payment uuid, p_dispute text, p_remove boolean) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  b public.credit_balances;
  a public.subscription_allowances;
  n integer;
  v_released integer := 0;
  v_removed integer := 0;
  v_used integer := 0;
  v_key text := 'dispute_' || case when p_remove then 'lost' else 'won' end || ':' || p_dispute;
  v_reason text := case when p_remove then 'Payment dispute lost' else 'Payment dispute won' end;
begin
  select * into v from public.payments where id = p_payment for update;
  if v.kind = 'credit_pack' then
    n := v.credits_restricted;
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    if n > 0 then
      update public.credit_balances
         set purchased_restricted = purchased_restricted - n, purchased_available = purchased_available + n
       where organisation_id = v.organisation_id;
      perform app.lot_apply(app.pool_lot(v.organisation_id), p_restricted => -n);
      perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'purchased', n,
        b.purchased_available, b.purchased_held, b.purchased_held, v_key || ':release:' || v.id,
        p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
      v_released := n;
    end if;
    if p_remove then
      if n > 0 then
        perform app.lot_apply(app.pool_lot(v.organisation_id), p_revoked => n);
        perform app.write_ledger(v.organisation_id, null, 'refund', 'purchased', -n,
          b.purchased_available + n, b.purchased_held, b.purchased_held, v_key || ':remove:' || v.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
        update public.credit_balances set purchased_available = purchased_available - n
         where organisation_id = v.organisation_id;
        v_removed := n;
      end if;
      v_used := greatest(v.credits_granted - v.credits_clawed_back - v.refund_shortfall - n, 0);
      update public.payments
         set credits_clawed_back = credits_clawed_back + n, refund_shortfall = refund_shortfall + v_used
       where id = v.id;
      if v_used > 0 then
        perform app.audit(v.organisation_id, null, 'stripe', 'credit.refund_shortfall', 'payments', v.id::text,
          jsonb_build_object('shortfall', v_used, 'reason', v_reason, 'stripe_dispute_id', p_dispute));
      end if;
    end if;
  else
    for a in
      select * from public.subscription_allowances
       where subscription_id = v.subscription_id
         and period_start >= v.period_start and period_start < v.period_end
       for update
    loop
      n := a.restricted;
      if n > 0 then
        update public.subscription_allowances set restricted = 0 where id = a.id;
        perform app.lot_apply(app.allowance_lot(a.id), p_restricted => -n);
        perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'subscription', n,
          app.allowance_available(a), a.held, a.held, v_key || ':release:' || a.id, a.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
        v_released := v_released + n;
      end if;
      select * into a from public.subscription_allowances where id = a.id;
      if p_remove or a.status <> 'active' then
        n := app.allowance_available(a);
        if n > 0 then
          perform app.write_ledger(v.organisation_id, null, 'subscription_expiry', 'subscription', -n,
            n, a.held, a.held, v_key || ':expire:' || a.id, a.id,
            p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
          update public.subscription_allowances set expired = expired + n where id = a.id;
          perform app.lot_apply(app.allowance_lot(a.id), p_expired => n);
          v_removed := v_removed + n;
        end if;
        if p_remove and a.status = 'active' then
          update public.subscription_allowances set status = 'voided' where id = a.id;
          perform app.lot_apply(app.allowance_lot(a.id), p_status => 'voided');
        end if;
      end if;
    end loop;
    if p_remove then
      update public.subscriptions set paid_through = least(paid_through, greatest(app.now(), v.period_start))
       where id = v.subscription_id;
    end if;
    perform app.refresh_allowance_cache(v.organisation_id);
  end if;
  update public.payments set credits_restricted = 0 where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe',
    case when p_remove then 'credit.dispute_removed' else 'credit.dispute_released' end,
    'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'released', v_released, 'removed', v_removed,
                       'used_not_reversed', v_used));
  return jsonb_build_object('released', v_released, 'removed', v_removed, 'used_not_reversed', v_used);
end;
$$;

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
-- Step 11: postconditions Q1-Q8, Q6b and global totals (spec §8.3, §9)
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

  perform pg_temp.m7_assert_empty('Q9 global totals', $q$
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
end $$;

-- ---------------------------------------------------------------------------
-- Step 12: privileges (SEC-L5: service role only)
-- ---------------------------------------------------------------------------
revoke all on function app.lot_remaining(public.credit_grants) from public, anon, authenticated;
revoke all on function app.pool_lot(uuid) from public, anon, authenticated;
revoke all on function app.allowance_lot(uuid) from public, anon, authenticated;
revoke all on function app.lot_apply(uuid, integer, integer, integer, integer, integer, integer, text) from public, anon, authenticated;
revoke all on function app.ledger_grant_id(public.credit_transactions) from public, anon, authenticated;
revoke all on function app.credit_grants_guard() from public, anon, authenticated;
revoke all on function app.credit_grants_ownership() from public, anon, authenticated;
revoke all on function public.reconcile_lots(uuid) from public, anon, authenticated;
grant execute on function public.reconcile_lots(uuid) to service_role;
