-- Rollback of 20261216003300_credit_rollover_signup.sql (Stage 7.2 specification §7.2).
--
-- PRE-ACTIVATION ROLLBACK ONLY. It refuses (M7_2_ROLLBACK_CHECK_FAILED), changing nothing, unless both
-- reconciliations are clean, both Stage 7.2 switches are off, no signup credit data exists and every
-- allowance still expires at its own period end. After activation, recovery is a forward-fix
-- migration approved by the owner (D-R3-5 / M-R2 stay open); this file never removes credits.
--
-- It restores the exact Stage 7.1 (3100) definitions of the lot functions and triggers and the exact
-- 0600/1800/0200 definitions of the credit functions, then removes every 3300 object. It keeps
-- organisations.created_by (data), every ledger, audit, allowance and lot row, and the 3200 enum
-- values (enum values cannot be dropped). One transaction (the CLI's implicit transaction when applied
-- as a migration; wrap it in BEGIN/COMMIT when run with psql).

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('statement_timeout', '120s', true);
  perform set_config('TimeZone', 'UTC', true);
  lock table public.credit_balances, public.subscription_allowances, public.credit_transactions,
             public.credit_reservations, public.credit_grants, public.organisations
    in share row exclusive mode;
end $$;

-- Preconditions.
do $$
declare v_rows jsonb;
begin
  select jsonb_agg(x) into v_rows from (
    select 'reconcile_balances' as check_name, to_jsonb(r) as detail from public.reconcile_balances() r
    union all select 'reconcile_lots', to_jsonb(r) from public.reconcile_lots() r
    union all select 'switch on', to_jsonb(f.key) from app.feature_flags f
               where f.key in ('credit_rollover', 'signup_credits') and f.enabled
    union all select 'signup grant', to_jsonb(s.id) from public.signup_credit_grants s
    union all select 'signup ledger', to_jsonb(t.id) from public.credit_transactions t where t.source = 'signup'
    union all select 'signup reservation', to_jsonb(r.id) from public.credit_reservations r where r.source = 'signup'
    union all select 'signup lot', to_jsonb(g.id) from public.credit_grants g where g.source = 'signup'
    union all select 'rolled-over allowance', to_jsonb(a.id) from public.subscription_allowances a
               where a.expires_at <> a.period_end
    limit 20) x;
  if v_rows is not null then
    raise exception 'M7_2_ROLLBACK_CHECK_FAILED precondition: %', v_rows using errcode = 'P0001';
  end if;
end $$;

-- T-S goes first: no signup lot can be written from here on.
drop trigger credit_lot_sync_signup on public.signup_credit_grants;
drop function app.lot_sync_signup();

-- Stage 7.1 lot functions and triggers, exactly as in 3100.
-- app.credit_grants_guard: exact definition from 20261216003100_credit_lots.sql
create or replace function app.credit_grants_guard() returns trigger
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
-- app.credit_grants_ownership: exact definition from 20261216003100_credit_lots.sql
create or replace function app.credit_grants_ownership() returns trigger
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
-- app.lot_sync_allowance: exact definition from 20261216003100_credit_lots.sql
create or replace function app.lot_sync_allowance() returns trigger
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
-- app.lot_check_supplied: exact definition from 20261216003100_credit_lots.sql
create or replace function app.lot_check_supplied(p_grant uuid, p_org uuid, p_source public.credit_source,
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
-- app.lot_stamp_ledger: exact definition from 20261216003100_credit_lots.sql
create or replace function app.lot_stamp_ledger() returns trigger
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
-- app.lot_stamp_reservation: exact definition from 20261216003100_credit_lots.sql
create or replace function app.lot_stamp_reservation() returns trigger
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
-- app.ledger_grant_id: exact definition from 20261216003100_credit_lots.sql
create or replace function app.ledger_grant_id(t public.credit_transactions) returns uuid
language sql stable set search_path = ''
as $$
  select coalesce(t.grant_id,
    case when t.source = 'subscription'
         then (select g.id from public.credit_grants g where g.allowance_id = t.allowance_id)
         else (select g.id from public.credit_grants g
                where g.organisation_id = t.organisation_id and g.source = 'purchased_pool') end);
$$;

-- Credit functions, exactly as before 3300.
-- app.expire_allowances: exact definition from 20261215000600_credit_functions.sql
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
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
-- app.allocate_current_allowance: exact definition from 20261215000600_credit_functions.sql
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
    perform app.write_ledger(p_org, null, 'subscription_allocation', 'subscription',
      s.credits_per_period, 0, 0, 0, 'alloc:' || s.id || ':' || k, v_id,
      p_stripe_object => s.stripe_subscription_id);
  end if;
  return v_id;
end;
$$;
-- app.ensure_allowance_locked: exact definition from 20261215000600_credit_functions.sql
create or replace function app.ensure_allowance_locked(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.expire_allowances(p_org);
  perform app.allocate_current_allowance(p_org);
  perform app.refresh_allowance_cache(p_org);
end;
$$;
-- app.hold_credit: exact definition from 20261215001800_disputes_and_billing_email.sql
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
begin
  select * into a from public.subscription_allowances
   where organisation_id = p_org and status = 'active'
     and period_start <= app.now() and period_end > app.now()
     and granted - consumed - held - expired - restricted > 0
   order by period_end limit 1 for update;
  if found then
    insert into public.credit_reservations
      (organisation_id, source, allowance_id, pif_version_id, expires_at, idempotency_key, created_by)
    values (p_org, 'subscription', a.id, p_version, p_expires_at, p_key, p_actor)
    returning * into r;
    update public.subscription_allowances set held = held + 1 where id = a.id;
    perform app.write_ledger(p_org, p_actor, 'reservation', 'subscription', -1,
      app.allowance_available(a), a.held, a.held + 1, 'reserve:' || p_key, a.id, r.id,
      p_version => p_version);
    perform app.refresh_allowance_cache(p_org);
    return r;
  end if;

  select * into b from public.credit_balances where organisation_id = p_org;
  if b.purchased_available > 0 then
    insert into public.credit_reservations
      (organisation_id, source, pif_version_id, expires_at, idempotency_key, created_by)
    values (p_org, 'purchased', p_version, p_expires_at, p_key, p_actor)
    returning * into r;
    update public.credit_balances
       set purchased_available = purchased_available - 1, purchased_held = purchased_held + 1
     where organisation_id = p_org;
    perform app.write_ledger(p_org, p_actor, 'reservation', 'purchased', -1,
      b.purchased_available, b.purchased_held, b.purchased_held + 1, 'reserve:' || p_key,
      p_reservation => r.id, p_version => p_version);
    return r;
  end if;
  return null;
end;
$$;
-- app.release_reservation_locked: exact definition from 20261215000600_credit_functions.sql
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
    perform app.write_ledger(r.organisation_id, null, 'release', 'subscription', 1,
      app.allowance_available(a), a.held, a.held - 1, p_key, a.id, r.id,
      p_version => r.pif_version_id, p_reason => p_reason);
    if a.status <> 'active' or a.period_end <= app.now() then
      -- The period ended while the credit was held: it expires now (no accumulation).
      update public.subscription_allowances set expired = expired + 1 where id = a.id;
      perform app.write_ledger(r.organisation_id, null, 'subscription_expiry', 'subscription', -1,
        1, a.held - 1, a.held - 1, p_key || ':expire', a.id, r.id, p_reason => 'period ended while held');
    end if;
    perform app.refresh_allowance_cache(r.organisation_id);
  else
    select * into b from public.credit_balances where organisation_id = r.organisation_id;
    update public.credit_balances
       set purchased_available = purchased_available + 1, purchased_held = purchased_held - 1
     where organisation_id = r.organisation_id;
    perform app.write_ledger(r.organisation_id, null, 'release', 'purchased', 1,
      b.purchased_available, b.purchased_held, b.purchased_held - 1, p_key,
      p_reservation => r.id, p_version => r.pif_version_id, p_reason => p_reason);
  end if;
  update public.credit_reservations set status = 'released', settled_at = app.now() where id = r.id;
  return true;
end;
$$;
-- app.consume_reservation_locked: exact definition from 20261215000600_credit_functions.sql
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
    perform app.write_ledger(r.organisation_id, p_actor, 'pif_generation', 'subscription', 0,
      app.allowance_available(a), a.held, a.held - 1, 'consume:' || r.id, a.id, r.id,
      p_version => r.pif_version_id);
    perform app.refresh_allowance_cache(r.organisation_id);
  else
    select * into b from public.credit_balances where organisation_id = r.organisation_id;
    update public.credit_balances set purchased_held = purchased_held - 1
     where organisation_id = r.organisation_id;
    perform app.write_ledger(r.organisation_id, p_actor, 'pif_generation', 'purchased', 0,
      b.purchased_available, b.purchased_held, b.purchased_held - 1, 'consume:' || r.id,
      p_reservation => r.id, p_version => r.pif_version_id);
  end if;
  update public.credit_reservations set status = 'consumed', settled_at = app.now() where id = r.id;
end;
$$;
-- app.credit_available: exact definition from 20261215001800_disputes_and_billing_email.sql
create or replace function app.credit_available(p_org uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  select exists (select 1 from public.subscription_allowances
                  where organisation_id = p_org and status = 'active'
                    and period_start <= app.now() and period_end > app.now()
                    and granted - consumed - held - expired - restricted > 0)
      or (select purchased_available > 0 from public.credit_balances where organisation_id = p_org);
$$;
-- public.ensure_current_allowance: exact definition from 20261215000600_credit_functions.sql
create or replace function public.ensure_current_allowance(p_org uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare b public.credit_balances;
begin
  perform app.lock_balance(p_org);
  perform app.ensure_allowance_locked(p_org);
  select * into b from public.credit_balances where organisation_id = p_org;
  return jsonb_build_object(
    'organisation_id', p_org,
    'subscribed', (app.entitled_subscription(p_org)).id is not null,
    'allowance_available', b.allowance_available,
    'purchased_available', b.purchased_available,
    'purchased_held', b.purchased_held);
end;
$$;
-- public.get_credit_summary: exact definition from 20261215001800_disputes_and_billing_email.sql
create or replace function public.get_credit_summary(p_org uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v jsonb;
  s public.subscriptions;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  v := public.ensure_current_allowance(p_org);
  select * into s from public.subscriptions
   where organisation_id = p_org and status not in ('canceled', 'incomplete_expired')
   order by created_at desc limit 1;
  return v || jsonb_build_object(
    'subscription_status', s.status,
    'interval', s.interval,
    'cancel_at_period_end', s.cancel_at_period_end,
    'next_billing_date', case when s.cancel_at_period_end then null else s.current_period_end end,
    'subscription_period_end', s.current_period_end,
    'purchased_restricted', (select purchased_restricted from public.credit_balances where organisation_id = p_org),
    'allowance_restricted', (select coalesce(sum(restricted), 0) from public.subscription_allowances
                              where organisation_id = p_org and status = 'active'),
    'current_allowance_ends', (select max(period_end) from public.subscription_allowances
                                where organisation_id = p_org and status = 'active'));
end;
$$;
-- app.create_organisation_with_owner: exact definition from 20261215000200_tenancy.sql
create or replace function app.create_organisation_with_owner(p_user uuid, p_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid;
begin
  insert into public.organisations (name) values (p_name) returning id into v_org;
  insert into public.organisation_members (organisation_id, user_id, role) values (v_org, p_user, 'owner');
  -- credit_balances row is created by trigger on organisations (billing migration).
  return v_org;
end;
$$;

-- Stage 7.1 reconciliation, exactly as in 3100.
-- public.reconcile_lots: exact definition from 20261216003100_credit_lots.sql
create or replace function public.reconcile_lots(p_org uuid default null)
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
-- public.reconcile_balances: exact definition from 20261216003100_credit_lots.sql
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

-- Remove the remaining 3300 objects (no data: the preconditions proved the signup objects empty).
drop function app.signup_lot(uuid);
drop function app.signup_eligible(uuid);
drop function app.grant_signup_credits_locked(uuid);
drop function app.expire_signup_grants(uuid);
drop function app.signup_available(public.signup_credit_grants);
alter table public.credit_grants drop constraint credit_grants_signup_link;
alter table public.credit_grants drop constraint credit_grants_signup_expiry;
alter table public.credit_grants drop column signup_grant_id;
drop table public.signup_credit_grants;
drop function app.signup_credit_grants_guard();

drop trigger subscription_allowances_period_guard on public.subscription_allowances;
drop function app.allowance_period_guard();
drop index public.subscription_allowances_active_expiry_idx;
alter table public.subscription_allowances drop constraint subscription_allowances_expires_at_check;
alter table public.subscription_allowances drop column expires_at;

-- organisations.created_by is kept (data); its guard is removed with the code that relied on it.
drop trigger organisations_creator_guard on public.organisations;
drop function app.organisations_creator_guard();

drop trigger feature_flags_audit on app.feature_flags;
drop function app.feature_flag_audit();
delete from app.feature_flags where key in ('credit_rollover', 'signup_credits') and not enabled;

-- Postcondition: the Stage 7.1 reconciliations are clean.
do $$
declare v_rows jsonb;
begin
  select jsonb_agg(x) into v_rows from (
    select to_jsonb(r) as detail from public.reconcile_balances() r
    union all select to_jsonb(r) from public.reconcile_lots() r limit 20) x;
  if v_rows is not null then
    raise exception 'M7_2_ROLLBACK_CHECK_FAILED postcondition reconcile: %', v_rows using errcode = 'P0001';
  end if;
end $$;
