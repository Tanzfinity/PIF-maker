-- Milestone 7, Stage 7.2: subscription credit rollover and signup credits.
-- Specification: docs/reviews/milestone-7-stage-2-specification.md (approved; decisions D59, D60,
-- D62, D63, B1 and B2).
--
--   * Rollover: every allowance carries an immutable expires_at, fixed when it is created. With the
--     switch credit_rollover on, a new allowance expires at the end of the FOLLOWING period;
--     otherwise at its own period end (D60). Consumption is soonest-expiring first (D59).
--   * Signup credits: a separate inventory (signup_credit_grants, credit source 'signup'), three
--     credits once per organisation, granted lazily to the organisation of a verified original
--     creator (D63, B1, B2), expiring 12 months after grant (D62).
--   * Lots stay written only by triggers. T-A, T-L1 and T-R learn the new data; a fifth trigger
--     (T-S) mirrors the signup inventory. T-L2 (purchased pool, LOT_DRIFT PL001) is NOT changed: its
--     WHEN clause keeps every signup and subscription row out.
--   * Both switches are inserted OFF. With both off, behaviour equals Stage 7.1 (spec §6.2).
--   * No ledger row is written or changed. The only change to existing rows is the backfill of the
--     two new columns (allowance expires_at = period_end; organisation created_by where the original
--     creator is reliably identified), with the tables' user triggers disabled for the backfill so
--     no counter, revision, change-history row or lot is touched.
--
-- Transaction: the Supabase CLI runs this file and its history row as one implicit transaction
-- (Stage 7.1 R3-0). No transaction-control statement; locks and timeouts are taken in the leading DO
-- block; any failed check raises and rolls back everything.

-- ---------------------------------------------------------------------------
-- Steps 0-1: timeouts and table locks (balance table first: runtime lock order)
-- ---------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('statement_timeout', '120s', true);
  perform set_config('TimeZone', 'UTC', true);
  lock table public.credit_balances, public.subscription_allowances, public.credit_transactions,
             public.credit_reservations, public.credit_grants, public.organisations
    in share row exclusive mode;
end $$;

create function pg_temp.m72_assert_empty(p_check text, p_sql text) returns void
language plpgsql
as $$
declare
  v_rows jsonb;
begin
  execute 'select jsonb_agg(to_jsonb(q)) from (select * from (' || p_sql || ') s limit 20) q' into v_rows;
  if v_rows is not null then
    raise exception 'M7_2_CHECK_FAILED %: %', p_check, v_rows using errcode = 'P0001';
  end if;
end;
$$;

-- Step 0: preconditions (spec §7.1).
do $$
begin
  if to_regclass('public.credit_grants') is null then
    raise exception 'M7_2_PRECONDITION: Stage 7.1 (migration 3100) is not applied' using errcode = 'P0001';
  end if;
  if not exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'credit_source' and e.enumlabel = 'signup') then
    raise exception 'M7_2_PRECONDITION: migration 3200 is not applied' using errcode = 'P0001';
  end if;
  if exists (select 1 from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_2_PRECONDITION: a Stage 7.2 switch already exists and is on' using errcode = 'P0001';
  end if;
  perform pg_temp.m72_assert_empty('M7_2_PRECONDITION reconcile_balances', $q$ select * from public.reconcile_balances() $q$);
  perform pg_temp.m72_assert_empty('M7_2_PRECONDITION reconcile_lots', $q$ select * from public.reconcile_lots() $q$);
end $$;

-- ---------------------------------------------------------------------------
-- Step 2: definition snapshot (functions this file must not change; Q10 method)
-- ---------------------------------------------------------------------------
create function pg_temp.m72_defs() returns table (fn text, def_md5 text)
language sql stable
as $$
  select p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('app', 'public') and p.prokind = 'f'
    and (n.nspname, p.proname) not in (
      ('app', 'hold_credit'), ('app', 'release_reservation_locked'), ('app', 'consume_reservation_locked'),
      ('app', 'expire_allowances'), ('app', 'allocate_current_allowance'), ('app', 'ensure_allowance_locked'),
      ('app', 'credit_available'), ('public', 'ensure_current_allowance'), ('public', 'get_credit_summary'),
      ('app', 'lot_sync_allowance'), ('app', 'lot_stamp_ledger'), ('app', 'lot_stamp_reservation'),
      ('app', 'lot_check_supplied'), ('app', 'ledger_grant_id'), ('public', 'reconcile_lots'),
      ('public', 'reconcile_balances'), ('app', 'credit_grants_guard'), ('app', 'credit_grants_ownership'),
      ('app', 'create_organisation_with_owner'),
      -- new in this file
      ('app', 'signup_eligible'), ('app', 'grant_signup_credits_locked'), ('app', 'expire_signup_grants'),
      ('app', 'signup_lot'), ('app', 'lot_sync_signup'), ('app', 'signup_credit_grants_guard'),
      ('app', 'allowance_period_guard'), ('app', 'organisations_creator_guard'), ('app', 'feature_flag_audit'),
      ('app', 'signup_available'));
$$;
create temp table m72_fn_pre on commit drop as select * from pg_temp.m72_defs();

-- ---------------------------------------------------------------------------
-- Step 3: feature switches (spec §6), both OFF; every later change is audited
-- ---------------------------------------------------------------------------
insert into app.feature_flags (key, enabled, note) values
  ('credit_rollover', false,
   'Stage 7.2: new subscription allowances expire at the end of the following period (D60). Owner-approved change only'),
  ('signup_credits', false,
   'Stage 7.2: one-time signup credits for verified original creators (D62, D63). Owner-approved change only')
on conflict (key) do nothing;

create function app.feature_flag_audit() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.audit(null, null, 'system', 'feature_flag.changed', 'app.feature_flags', new.key,
    jsonb_build_object('key', new.key, 'old_enabled', old.enabled, 'new_enabled', new.enabled,
                       'database_user', current_user));
  return null;
end;
$$;
create trigger feature_flags_audit after update on app.feature_flags
  for each row when (old.enabled is distinct from new.enabled) execute function app.feature_flag_audit();

-- ---------------------------------------------------------------------------
-- Step 4: allowance expiry (spec §3.2). Backfill with the table's user triggers disabled: counters,
-- updated_at and lots are not touched (every lot already carries expires_at = period_end).
-- ---------------------------------------------------------------------------
alter table public.subscription_allowances add column expires_at timestamptz;
alter table public.subscription_allowances disable trigger user;
update public.subscription_allowances set expires_at = period_end;
alter table public.subscription_allowances enable trigger user;
alter table public.subscription_allowances alter column expires_at set not null;
alter table public.subscription_allowances
  add constraint subscription_allowances_expires_at_check check (expires_at >= period_end);
comment on column public.subscription_allowances.expires_at is
  'When the allowance''s unused credits expire, fixed at creation (D60): period_end, or the end of the '
  'following period when credit_rollover was on. Never changed.';
create index subscription_allowances_active_expiry_idx
  on public.subscription_allowances (organisation_id, expires_at) where status = 'active';

create function app.allowance_period_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.expires_at is distinct from old.expires_at or new.period_start is distinct from old.period_start
     or new.period_end is distinct from old.period_end or new.period_index is distinct from old.period_index then
    raise exception 'IMMUTABLE: allowance period cannot change' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger subscription_allowances_period_guard before update on public.subscription_allowances
  for each row execute function app.allowance_period_guard();

-- ---------------------------------------------------------------------------
-- Step 5: original organisation creator (spec §3.3, B1)
-- ---------------------------------------------------------------------------
alter table public.organisations add column if not exists created_by uuid;
comment on column public.organisations.created_by is
  'The user who created the organisation (Stage 7.2, D63/B1). Set at creation; for older organisations '
  'only where the membership row written in the creating transaction identifies one user. Never changed.';

-- Reliable identification only: the single membership row written in the creating transaction
-- (create_organisation_with_owner writes both rows with the same now()). Never the current owner.
alter table public.organisations disable trigger user;
update public.organisations o
   set created_by = m.user_id
  from (select m.organisation_id, min(m.user_id::text)::uuid as user_id
          from public.organisation_members m
          join public.organisations x on x.id = m.organisation_id and m.created_at = x.created_at
         group by m.organisation_id
        having count(*) = 1) m
 where o.id = m.organisation_id and o.created_by is null;
alter table public.organisations enable trigger user;

create function app.organisations_creator_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.created_by is distinct from old.created_by then
    raise exception 'IMMUTABLE: organisation creator cannot change' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger organisations_creator_guard before update on public.organisations
  for each row execute function app.organisations_creator_guard();

create or replace function app.create_organisation_with_owner(p_user uuid, p_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid;
begin
  insert into public.organisations (name, created_by) values (p_name, p_user) returning id into v_org;
  insert into public.organisation_members (organisation_id, user_id, role) values (v_org, p_user, 'owner');
  -- credit_balances row is created by trigger on organisations (billing migration).
  return v_org;
end;
$$;

-- ---------------------------------------------------------------------------
-- Step 6: signup credit inventory (spec §3.3)
-- ---------------------------------------------------------------------------
create table public.signup_credit_grants (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null unique references public.organisations (id) on delete restrict,
  creator_user_id uuid not null unique,
  granted integer not null check (granted = 3),
  consumed integer not null default 0 check (consumed >= 0),
  held integer not null default 0 check (held >= 0),
  expired integer not null default 0 check (expired >= 0),
  status public.allowance_status not null default 'active',
  granted_at timestamptz not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (consumed + held + expired <= granted),
  check (expires_at = timezone('UTC', timezone('UTC', granted_at) + interval '12 months'))
);
comment on table public.signup_credit_grants is
  'Stage 7.2 signup credits (D62, D63): at most one row per organisation and per original creator. '
  'Written only by the credit functions; mirrored to credit_grants by trigger T-S.';

create function app.signup_credit_grants_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: signup credit grants cannot be deleted' using errcode = 'P0001';
  end if;
  if new.organisation_id is distinct from old.organisation_id or new.creator_user_id is distinct from old.creator_user_id
     or new.granted is distinct from old.granted or new.granted_at is distinct from old.granted_at
     or new.expires_at is distinct from old.expires_at then
    raise exception 'IMMUTABLE: signup credit grant identity cannot change' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger signup_credit_grants_integrity before update or delete on public.signup_credit_grants
  for each row execute function app.signup_credit_grants_guard();
create trigger signup_credit_grants_updated_at before update on public.signup_credit_grants
  for each row execute function app.set_updated_at();

alter table public.signup_credit_grants enable row level security;
revoke all on public.signup_credit_grants from anon, authenticated;
grant select on public.signup_credit_grants to authenticated;
create policy signup_credit_grants_select on public.signup_credit_grants for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));

create function app.signup_available(s public.signup_credit_grants) returns integer
language sql immutable
as $$ select s.granted - s.consumed - s.held - s.expired; $$;

-- ---------------------------------------------------------------------------
-- Step 7: lot model changes (spec §3.4, §5)
-- ---------------------------------------------------------------------------
alter table public.credit_grants add column signup_grant_id uuid unique references public.signup_credit_grants (id);
alter table public.credit_grants
  add constraint credit_grants_signup_link check ((source = 'signup') = (signup_grant_id is not null)),
  add constraint credit_grants_signup_expiry check (source <> 'signup' or expires_at is not null);

create or replace function app.credit_grants_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: credit lots cannot be deleted' using errcode = 'P0001';
  end if;
  if new.organisation_id is distinct from old.organisation_id or new.source is distinct from old.source
     or new.allowance_id is distinct from old.allowance_id or new.subscription_id is distinct from old.subscription_id
     or new.signup_grant_id is distinct from old.signup_grant_id
     or new.granted_at is distinct from old.granted_at or new.expires_at is distinct from old.expires_at then
    raise exception 'IMMUTABLE: credit lot identity cannot change' using errcode = 'P0001';
  end if;
  if old.source = 'subscription' and new.granted <> old.granted then
    raise exception 'IMMUTABLE: subscription lot granted cannot change' using errcode = 'P0001';
  end if;
  if old.source = 'signup' and new.granted <> old.granted then
    raise exception 'IMMUTABLE: signup lot granted cannot change' using errcode = 'P0001';
  end if;
  if old.source = 'purchased_pool' and new.granted < old.granted then
    raise exception 'IMMUTABLE: pooled lot granted cannot decrease' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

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
    if not found or v_org is distinct from new.organisation_id or v_sub is distinct from new.subscription_id
       or new.signup_grant_id is not null then
      raise exception 'LOT_OWNERSHIP_MISMATCH: lot does not match its allowance' using errcode = 'P0001';
    end if;
  elsif new.source = 'signup' then
    select s.organisation_id into v_org from public.signup_credit_grants s where s.id = new.signup_grant_id;
    if not found or v_org is distinct from new.organisation_id
       or new.subscription_id is not null or new.allowance_id is not null then
      raise exception 'LOT_OWNERSHIP_MISMATCH: lot does not match its signup grant' using errcode = 'P0001';
    end if;
  elsif new.subscription_id is not null or new.allowance_id is not null or new.signup_grant_id is not null then
    raise exception 'LOT_OWNERSHIP_MISMATCH: a pooled lot has no subscription, allowance or signup grant'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- T-A: the lot takes the allowance's own expiry (was period_end).
create or replace function app.lot_sync_allowance() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.credit_grants
      (organisation_id, source, subscription_id, allowance_id, granted_at, expires_at,
       granted, consumed, held, expired, restricted, revoked, status)
    values (new.organisation_id, 'subscription', new.subscription_id, new.id, new.created_at, new.expires_at,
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

-- T-S: mirrors the signup inventory exactly as T-A mirrors allowances.
create function app.lot_sync_signup() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.credit_grants
      (organisation_id, source, signup_grant_id, granted_at, expires_at,
       granted, consumed, held, expired, restricted, revoked, status)
    values (new.organisation_id, 'signup', new.id, new.granted_at, new.expires_at,
            new.granted, new.consumed, new.held, new.expired, 0, 0, new.status::text)
    on conflict (signup_grant_id) do nothing;
  else
    update public.credit_grants
       set consumed = new.consumed, held = new.held, expired = new.expired, status = new.status::text
     where signup_grant_id = new.id;
    if not found then
      raise exception 'LOT_MISSING: signup grant % has no credit lot', new.id using errcode = 'P0001';
    end if;
  end if;
  return null;
end;
$$;
create trigger credit_lot_sync_signup after insert or update on public.signup_credit_grants
  for each row execute function app.lot_sync_signup();

create function app.signup_lot(p_org uuid) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare v_id uuid;
begin
  select id into v_id from public.credit_grants where organisation_id = p_org and source = 'signup';
  if v_id is null then
    raise exception 'LOT_MISSING: organisation % has no signup credit lot', p_org using errcode = 'P0001';
  end if;
  return v_id;
end;
$$;

create or replace function app.lot_check_supplied(p_grant uuid, p_org uuid, p_source public.credit_source,
                                                  p_allowance uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
declare g public.credit_grants;
begin
  select * into g from public.credit_grants where id = p_grant;
  if not found or g.organisation_id <> p_org
     or (p_source = 'subscription' and (g.source <> 'subscription' or g.allowance_id is distinct from p_allowance))
     or (p_source = 'purchased' and g.source <> 'purchased_pool')
     or (p_source = 'signup' and g.source <> 'signup') then
    raise exception 'LOT_OWNERSHIP_MISMATCH: lot % does not belong to this row', p_grant using errcode = 'P0001';
  end if;
end;
$$;

-- T-L1: signup rows go to the organisation's signup lot, never to the purchased pool.
create or replace function app.lot_stamp_ledger() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.grant_id is null then
    if new.source = 'subscription' then
      new.grant_id := app.allowance_lot(new.allowance_id);
    elsif new.source = 'signup' then
      new.grant_id := app.signup_lot(new.organisation_id);
    else
      new.grant_id := app.pool_lot(new.organisation_id);
    end if;
  else
    perform app.lot_check_supplied(new.grant_id, new.organisation_id, new.source, new.allowance_id);
  end if;
  return new;
end;
$$;

-- T-R: same mapping for reservations.
create or replace function app.lot_stamp_reservation() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.grant_id is null then
    if new.source = 'subscription' then
      new.grant_id := app.allowance_lot(new.allowance_id);
    elsif new.source = 'signup' then
      new.grant_id := app.signup_lot(new.organisation_id);
    else
      new.grant_id := app.pool_lot(new.organisation_id);
    end if;
  else
    perform app.lot_check_supplied(new.grant_id, new.organisation_id, new.source, new.allowance_id);
  end if;
  return new;
end;
$$;

create or replace function app.ledger_grant_id(t public.credit_transactions) returns uuid
language sql stable set search_path = ''
as $$
  select coalesce(t.grant_id,
    case when t.source = 'subscription'
         then (select g.id from public.credit_grants g where g.allowance_id = t.allowance_id)
         when t.source = 'signup'
         then (select g.id from public.credit_grants g
                where g.organisation_id = t.organisation_id and g.source = 'signup')
         else (select g.id from public.credit_grants g
                where g.organisation_id = t.organisation_id and g.source = 'purchased_pool') end);
$$;

-- ---------------------------------------------------------------------------
-- Step 8: credit functions (spec §4.1, §4.2)
-- ---------------------------------------------------------------------------

-- §4.2: eligibility (read-only). No plan condition (B2); the recipient is the original creator (B1).
create function app.signup_eligible(p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select app.feature_enabled('signup_credits')
       and o.created_by is not null
       and exists (select 1 from auth.users u where u.id = o.created_by and u.email_confirmed_at is not null)
       and exists (select 1 from public.profiles p where p.id = o.created_by and p.deleted_at is null)
       and not exists (select 1 from public.signup_credit_grants g
                        where g.organisation_id = o.id or g.creator_user_id = o.created_by)
    from public.organisations o where o.id = p_org), false);
$$;

-- §4.2: the grant. The caller holds app.lock_balance(p_org). Unique keys on the organisation and on
-- the creator make a second grant impossible, whatever the concurrency.
create function app.grant_signup_credits_locked(p_org uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_creator uuid;
  v_now timestamptz := app.now();
  s public.signup_credit_grants;
begin
  if not app.signup_eligible(p_org) then
    return false;
  end if;
  select created_by into v_creator from public.organisations where id = p_org;
  insert into public.signup_credit_grants (organisation_id, creator_user_id, granted, granted_at, expires_at)
  values (p_org, v_creator, 3, v_now, timezone('UTC', timezone('UTC', v_now) + interval '12 months'))
  on conflict do nothing
  returning * into s;
  if s.id is null then
    return false;
  end if;
  perform app.write_ledger(p_org, null, 'signup_grant', 'signup', s.granted, 0, 0, 0, 'signup:' || p_org,
    p_metadata => jsonb_build_object('signup_grant_id', s.id, 'creator_user_id', v_creator,
                                     'expires_at', s.expires_at));
  perform app.audit(p_org, v_creator, 'system', 'credit.signup_granted', 'signup_credit_grants', s.id::text,
    jsonb_build_object('credits', s.granted, 'expires_at', s.expires_at));
  return true;
end;
$$;

-- §4.2: signup expiry, as expire_allowances. Held credits are not expired (release rule).
create function app.expire_signup_grants(p_org uuid) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  s public.signup_credit_grants;
  v_unused integer;
  v_count integer := 0;
begin
  for s in
    select * from public.signup_credit_grants
     where organisation_id = p_org and status = 'active' and expires_at <= app.now()
     for update
  loop
    v_unused := app.signup_available(s);
    if v_unused > 0 then
      perform app.write_ledger(p_org, null, 'grant_expiry', 'signup', -v_unused,
        v_unused, s.held, s.held, 'expire:signup:' || s.id, p_reason => 'signup credits expired');
    end if;
    update public.signup_credit_grants set expired = expired + v_unused, status = 'expired' where id = s.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- §4.1: allowance expiry at the allowance's own expires_at (was period_end).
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
    where organisation_id = p_org and status = 'active' and expires_at <= app.now()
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

-- §4.1: the single place rollover is decided; the switch is read once, at creation (D60).
create or replace function app.allocate_current_allowance(p_org uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  k integer;
  v_start timestamptz;
  v_end timestamptz;
  v_expires timestamptz;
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
  -- Performance (report §7): the allowance for this period usually exists already; return as the
  -- conflicting insert below would (null), without reading the rollover switch. The insert keeps
  -- its ON CONFLICT guard; the caller holds the balance lock.
  if exists (select 1 from public.subscription_allowances x
              where x.subscription_id = s.id and x.period_index = k) then
    return null;
  end if;
  v_expires := case when app.feature_enabled('credit_rollover')
                    then (app.period_bounds(s.billing_cycle_anchor, k + 1)).period_end
                    else v_end end;
  insert into public.subscription_allowances
    (organisation_id, subscription_id, period_index, period_start, period_end, granted, expires_at)
  values (p_org, s.id, k, v_start, v_end, s.credits_per_period, v_expires)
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

-- §4.1: every credit operation, balance read and webhook runs this under the balance lock.
create or replace function app.ensure_allowance_locked(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.expire_allowances(p_org);
  perform app.allocate_current_allowance(p_org);
  -- Performance (report §7): the signup steps run only when they can do something: an active signup
  -- grant exists (it must still expire after the switch is turned off, D62) or the switch is on (a
  -- grant may be due). Otherwise expire_signup_grants finds no row and signup_eligible is false, so
  -- skipping both changes nothing. The switch is read as app.feature_enabled reads it.
  if exists (select 1 from public.signup_credit_grants g where g.organisation_id = p_org and g.status = 'active')
     or exists (select 1 from app.feature_flags f where f.key = 'signup_credits' and f.enabled) then
    perform app.expire_signup_grants(p_org);
    perform app.grant_signup_credits_locked(p_org);
  end if;
  perform app.refresh_allowance_cache(p_org);
end;
$$;

-- §4.1: soonest-expiring first across subscription allowances and the signup lot; purchased last.
create or replace function app.hold_credit(p_org uuid, p_actor uuid, p_version uuid, p_key text,
                                           p_expires_at timestamp with time zone)
 returns public.credit_reservations
 language plpgsql
 security definer
 set search_path to ''
as $$
declare
  a public.subscription_allowances;
  s public.signup_credit_grants;
  b public.credit_balances;
  r public.credit_reservations;
  v_kind text;
  v_id uuid;
begin
  select c.kind, c.id into v_kind, v_id from (
    select 'subscription' as kind, x.id, x.expires_at, x.created_at as granted_at
      from public.subscription_allowances x
     where x.organisation_id = p_org and x.status = 'active'
       and x.period_start <= app.now() and x.expires_at > app.now()
       and x.granted - x.consumed - x.held - x.expired - x.restricted > 0
    union all
    select 'signup', y.id, y.expires_at, y.granted_at
      from public.signup_credit_grants y
     where y.organisation_id = p_org and y.status = 'active' and y.expires_at > app.now()
       and y.granted - y.consumed - y.held - y.expired > 0
  ) c
  order by c.expires_at, c.granted_at, c.id
  limit 1;

  if v_kind = 'subscription' then
    select * into a from public.subscription_allowances where id = v_id for update;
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
  elsif v_kind = 'signup' then
    select * into s from public.signup_credit_grants where id = v_id for update;
    insert into public.credit_reservations
      (organisation_id, source, pif_version_id, expires_at, idempotency_key, created_by)
    values (p_org, 'signup', p_version, p_expires_at, p_key, p_actor)
    returning * into r;
    update public.signup_credit_grants set held = held + 1 where id = s.id;
    perform app.write_ledger(p_org, p_actor, 'reservation', 'signup', -1,
      app.signup_available(s), s.held, s.held + 1, 'reserve:' || p_key,
      p_reservation => r.id, p_version => p_version);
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

-- §4.1: release; a credit released after its lot's expiry expires at once.
create or replace function app.release_reservation_locked(p_reservation uuid, p_reason text, p_key text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.credit_reservations;
  a public.subscription_allowances;
  s public.signup_credit_grants;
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
    if a.status <> 'active' or a.expires_at <= app.now() then
      -- The allowance expired while the credit was held: it expires now (no accumulation).
      update public.subscription_allowances set expired = expired + 1 where id = a.id;
      perform app.write_ledger(r.organisation_id, null, 'subscription_expiry', 'subscription', -1,
        1, a.held - 1, a.held - 1, p_key || ':expire', a.id, r.id, p_reason => 'period ended while held');
    end if;
    perform app.refresh_allowance_cache(r.organisation_id);
  elsif r.source = 'signup' then
    select s2.* into s from public.signup_credit_grants s2
      join public.credit_grants g on g.signup_grant_id = s2.id
     where g.id = r.grant_id
     for update of s2;
    update public.signup_credit_grants set held = held - 1 where id = s.id;
    perform app.write_ledger(r.organisation_id, null, 'release', 'signup', 1,
      app.signup_available(s), s.held, s.held - 1, p_key, p_reservation => r.id,
      p_version => r.pif_version_id, p_reason => p_reason);
    if s.status <> 'active' or s.expires_at <= app.now() then
      update public.signup_credit_grants set expired = expired + 1 where id = s.id;
      perform app.write_ledger(r.organisation_id, null, 'grant_expiry', 'signup', -1,
        app.signup_available(s) + 1, s.held - 1, s.held - 1, p_key || ':expire', p_reservation => r.id,
        p_reason => 'signup credits expired while held');
    end if;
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

-- §4.1: commit; signup branch added.
create or replace function app.consume_reservation_locked(p_reservation uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.credit_reservations;
  a public.subscription_allowances;
  s public.signup_credit_grants;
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
  elsif r.source = 'signup' then
    select s2.* into s from public.signup_credit_grants s2
      join public.credit_grants g on g.signup_grant_id = s2.id
     where g.id = r.grant_id
     for update of s2;
    update public.signup_credit_grants set held = held - 1, consumed = consumed + 1 where id = s.id;
    perform app.write_ledger(r.organisation_id, p_actor, 'pif_generation', 'signup', 0,
      app.signup_available(s), s.held, s.held - 1, 'consume:' || r.id, p_reservation => r.id,
      p_version => r.pif_version_id);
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

-- §4.1: the availability answer matches hold_credit.
create or replace function app.credit_available(p_org uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $$
  select exists (select 1 from public.subscription_allowances
                  where organisation_id = p_org and status = 'active'
                    and period_start <= app.now() and expires_at > app.now()
                    and granted - consumed - held - expired - restricted > 0)
      or exists (select 1 from public.signup_credit_grants
                  where organisation_id = p_org and status = 'active' and expires_at > app.now()
                    and granted - consumed - held - expired > 0)
      or (select purchased_available > 0 from public.credit_balances where organisation_id = p_org);
$$;

-- §4.1: additive keys signup_available and signup_expires_at.
create or replace function public.ensure_current_allowance(p_org uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b public.credit_balances;
  s public.signup_credit_grants;
begin
  perform app.lock_balance(p_org);
  perform app.ensure_allowance_locked(p_org);
  select * into b from public.credit_balances where organisation_id = p_org;
  select * into s from public.signup_credit_grants
   where organisation_id = p_org and status = 'active' and expires_at > app.now();
  return jsonb_build_object(
    'organisation_id', p_org,
    'subscribed', (app.entitled_subscription(p_org)).id is not null,
    'allowance_available', b.allowance_available,
    'purchased_available', b.purchased_available,
    'purchased_held', b.purchased_held,
    'signup_available', coalesce(app.signup_available(s), 0),
    'signup_expires_at', s.expires_at);
end;
$$;

-- §4.1: additive key subscription_lots (soonest first); current_allowance_ends unchanged.
create or replace function public.get_credit_summary(p_org uuid, p_actor uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $$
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
                                where organisation_id = p_org and status = 'active'),
    'subscription_lots', (select coalesce(jsonb_agg(jsonb_build_object(
                                    'available', app.allowance_available(a), 'expires_at', a.expires_at)
                                  order by a.expires_at, a.created_at, a.id), '[]'::jsonb)
                            from public.subscription_allowances a
                           where a.organisation_id = p_org and a.status = 'active'
                             and a.period_start <= app.now() and a.expires_at > app.now()));
end;
$$;

-- ---------------------------------------------------------------------------
-- Step 9: reconciliation (spec §5.4)
-- ---------------------------------------------------------------------------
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
           a.expires_at as a_expires_at, a.subscription_id as a_subscription_id, a.organisation_id as a_org
    from public.credit_grants g
    join public.subscription_allowances a on a.id = g.allowance_id
    where g.source = 'subscription' and (p_org is null or g.organisation_id = p_org)
  ), sig as (
    select g.organisation_id, g.id, g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked, g.status,
           g.expires_at, g.granted_at, s.granted as s_granted, s.consumed as s_consumed, s.held as s_held,
           s.expired as s_expired, s.status::text as s_status, s.expires_at as s_expires_at,
           s.granted_at as s_granted_at, s.organisation_id as s_org
    from public.credit_grants g
    join public.signup_credit_grants s on s.id = g.signup_grant_id
    where g.source = 'signup' and (p_org is null or g.organisation_id = p_org)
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
            s.a_expires_at, s.a_subscription_id, s.a_org)
    union all
    select s.organisation_id, 'lot_vs_signup:' || s.id, 1::bigint, 0::bigint from sig s
     where (s.granted, s.consumed, s.held, s.expired, s.restricted, s.revoked, s.status, s.expires_at,
            s.granted_at, s.organisation_id)
           is distinct from (s.s_granted, s.s_consumed, s.s_held, s.s_expired, 0, 0, s.s_status,
            s.s_expires_at, s.s_granted_at, s.s_org)
    union all
    select a.organisation_id, 'lot_missing:allowance:' || a.id, 0::bigint, 1::bigint
      from public.subscription_allowances a
     where (p_org is null or a.organisation_id = p_org)
       and not exists (select 1 from public.credit_grants g where g.allowance_id = a.id)
    union all
    select s.organisation_id, 'lot_missing:signup:' || s.id, 0::bigint, 1::bigint
      from public.signup_credit_grants s
     where (p_org is null or s.organisation_id = p_org)
       and not exists (select 1 from public.credit_grants g where g.signup_grant_id = s.id)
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
                  when t.source = 'signup'
                  then (select g.id from public.credit_grants g
                         where g.organisation_id = t.organisation_id and g.source = 'signup')
                  else (select g.id from public.credit_grants g
                         where g.organisation_id = t.organisation_id and g.source = 'purchased_pool') end)
    union all
    select r.organisation_id, 'reservation_lot:' || r.id, 1::bigint, 0::bigint
      from public.credit_reservations r join public.credit_grants g on g.id = r.grant_id
     where (p_org is null or r.organisation_id = p_org)
       and (g.organisation_id <> r.organisation_id
            or (r.source = 'subscription' and g.allowance_id is distinct from r.allowance_id)
            or (r.source = 'purchased' and g.source <> 'purchased_pool')
            or (r.source = 'signup' and g.source <> 'signup'))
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

create or replace function public.reconcile_balances(p_org uuid default null::uuid)
 returns table(organisation_id uuid, scope text, ledger_value bigint, stored_value bigint)
 language plpgsql
 security definer
 set search_path to ''
as $$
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
  ), signups as (
    select s.organisation_id, s.id,
           coalesce(sum(t.quantity), 0)::bigint as led_avail,
           coalesce(sum(t.held_after - t.held_before), 0)::bigint as led_held,
           (s.granted - s.consumed - s.held - s.expired)::bigint as avail, s.held::bigint as held
    from public.signup_credit_grants s
    left join public.credit_transactions t on t.organisation_id = s.organisation_id and t.source = 'signup'
    where p_org is null or s.organisation_id = p_org
    group by s.organisation_id, s.id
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
    select s.organisation_id, 'signup_available:' || s.id, s.led_avail, s.avail from signups s where s.led_avail <> s.avail
    union all
    select s.organisation_id, 'signup_held:' || s.id, s.led_held, s.held from signups s where s.led_held <> s.held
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

-- ---------------------------------------------------------------------------
-- Step 10: privileges (SEC-L5: no direct execution by API roles)
-- ---------------------------------------------------------------------------
revoke all on function app.feature_flag_audit() from public, anon, authenticated;
revoke all on function app.allowance_period_guard() from public, anon, authenticated;
revoke all on function app.organisations_creator_guard() from public, anon, authenticated;
revoke all on function app.signup_credit_grants_guard() from public, anon, authenticated;
revoke all on function app.signup_available(public.signup_credit_grants) from public, anon, authenticated;
revoke all on function app.lot_sync_signup() from public, anon, authenticated;
revoke all on function app.signup_lot(uuid) from public, anon, authenticated;
revoke all on function app.signup_eligible(uuid) from public, anon, authenticated;
revoke all on function app.grant_signup_credits_locked(uuid) from public, anon, authenticated;
revoke all on function app.expire_signup_grants(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Step 11: postconditions (spec §7.1 step 9)
-- ---------------------------------------------------------------------------
do $$
begin
  perform pg_temp.m72_assert_empty('S1 reconcile_balances', $q$ select * from public.reconcile_balances() $q$);
  perform pg_temp.m72_assert_empty('S2 reconcile_lots', $q$ select * from public.reconcile_lots() $q$);
  perform pg_temp.m72_assert_empty('S3 allowance expiry equals period end', $q$
    select a.id from public.subscription_allowances a
      left join public.credit_grants g on g.allowance_id = a.id
     where a.expires_at <> a.period_end or g.expires_at is distinct from a.expires_at
  $q$);
  perform pg_temp.m72_assert_empty('S4 no signup data', $q$
    select 'grant' as kind, id from public.signup_credit_grants
    union all select 'lot', id from public.credit_grants where source = 'signup'
    union all select 'ledger', id from public.credit_transactions where source = 'signup'
    union all select 'reservation', id from public.credit_reservations where source = 'signup'
  $q$);
  perform pg_temp.m72_assert_empty('S5 switches off', $q$
    select key from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled
    union all
    select 'missing' where (select count(*) from app.feature_flags where key in ('credit_rollover', 'signup_credits')) <> 2
  $q$);
  perform pg_temp.m72_assert_empty('S6 lot triggers', $q$
    with actual as (
      select c.oid::regclass::text as tbl, p.proname::text as fn, t.tgtype::int as tgtype,
             t.tgenabled::text as enabled, t.tgattr::text as cols, pg_get_triggerdef(t.oid) as def
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_proc p on p.oid = t.tgfoid
      join pg_namespace n on n.oid = p.pronamespace
      where not t.tgisinternal and n.nspname = 'app'
        and p.proname in ('lot_sync_allowance', 'lot_stamp_ledger', 'lot_apply_ledger', 'lot_stamp_reservation',
                          'lot_sync_signup')
    ), expected (tbl, fn, tgtype, qual) as (values
      ('subscription_allowances', 'lot_sync_allowance',    21, false),
      ('credit_transactions',     'lot_stamp_ledger',       7, false),
      ('credit_transactions',     'lot_apply_ledger',       5, true),
      ('credit_reservations',     'lot_stamp_reservation',  7, false),
      ('signup_credit_grants',    'lot_sync_signup',       21, false))
    select coalesce(a.fn, e.fn) as fn, a.def from actual a
    full join expected e on e.fn = a.fn and e.tbl = a.tbl and e.tgtype = a.tgtype
    where a.fn is null or e.fn is null or a.enabled <> 'O' or a.cols <> ''
       or (e.qual and position('WHEN ((new.source = ''purchased''' in a.def) = 0)
       or (not e.qual and position(' WHEN ' in a.def) > 0)
    union all
    select fn, null from actual group by fn having count(*) <> 1
  $q$);
  perform pg_temp.m72_assert_empty('S7 user triggers re-enabled', $q$
    select t.tgname from pg_trigger t
     where t.tgrelid in ('public.subscription_allowances'::regclass, 'public.organisations'::regclass)
       and not t.tgisinternal and t.tgenabled <> 'O'
  $q$);
  perform pg_temp.m72_assert_empty('S8 other definitions unchanged', $q$
    select coalesce(a.fn, b.fn) as fn from m72_fn_pre a full join pg_temp.m72_defs() b on b.fn = a.fn
     where a.def_md5 is distinct from b.def_md5
  $q$);
end $$;
