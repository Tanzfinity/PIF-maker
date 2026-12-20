-- N10-1: platform administrator identity (Option A+), migration 20261219003880.
-- docs/reviews/n10-1-platform-admin-identity-specification.md; owner decisions OQ-1 to OQ-7 and
-- the N10-1 implementation authorisation (S0-1 to S0-9).
--
-- The five privileged functions no longer take a caller-supplied administrator id (p_admin) and are
-- no longer executable by service_role. Each becomes an `authenticated` wrapper that derives the
-- administrator from the live Supabase Auth session (aal2 session row, pinned verified TOTP factor,
-- fresh TOTP for credit adjustments), records admin.privileged_call and calls the unchanged body,
-- moved to app.*_impl. platform_admins becomes owner-written only, with a pinned factor and an
-- append-only history.
--
-- S0-1: Supabase default privileges grant service_role EXECUTE on new public functions and broad
-- rights on new public tables, and `revoke ... from public` does not remove them. Every grant below
-- is therefore explicit, and the postconditions check EFFECTIVE privileges.
--
-- One transaction (the CLI's implicit transaction).

-- ---------------------------------------------------------------------------
-- Preconditions: 3860 applied; the five old signatures present; no N10 object present. Records the
-- bodies this migration must move without change.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'record_subscription_invoice_paid'
                  and pronamespace = 'public'::regnamespace) then
    raise exception 'N10_PRECONDITION: migration 20261218003860 must be applied first';
  end if;
  if to_regprocedure('public.admin_adjust_credits(uuid, uuid, integer, text, text)') is null
     or to_regprocedure('public.cancel_job(uuid, uuid, text)') is null
     or to_regprocedure('public.requeue_job(uuid, uuid, text)') is null
     or to_regprocedure('app.requeue_job_impl(uuid, uuid, text)') is null
     or to_regprocedure('public.resolve_subscription_change(uuid, uuid, text, text)') is null
     or to_regprocedure('public.resolve_stalled_plan_change(uuid, uuid, text)') is null then
    raise exception 'N10_PRECONDITION: one of the five privileged functions is missing';
  end if;
  if to_regprocedure('app.require_platform_admin_session(interval)') is not null
     or to_regclass('public.platform_admin_changes') is not null
     or exists (select 1 from pg_proc where pronamespace = 'app'::regnamespace and proname in
                ('admin_adjust_credits_impl', 'cancel_job_impl', 'requeue_job_gate_impl',
                 'resolve_subscription_change_impl', 'resolve_stalled_plan_change_impl')) then
    raise exception 'N10_PRECONDITION: N10 objects already present';
  end if;
  perform set_config('pif.m3880_defs', (
    select jsonb_object_agg(p.oid::regprocedure::text, md5(p.prosrc))::text
      from pg_proc p
     where p.oid in ('public.admin_adjust_credits(uuid, uuid, integer, text, text)'::regprocedure,
                     'public.cancel_job(uuid, uuid, text)'::regprocedure,
                     'public.requeue_job(uuid, uuid, text)'::regprocedure,
                     'app.requeue_job_impl(uuid, uuid, text)'::regprocedure,
                     'public.resolve_subscription_change(uuid, uuid, text, text)'::regprocedure,
                     'public.resolve_stalled_plan_change(uuid, uuid, text)'::regprocedure,
                     'app.is_platform_admin(uuid)'::regprocedure)), true);
end $$;

-- ---------------------------------------------------------------------------
-- 1. Move the five bodies unchanged to app.*_impl and close every API path to them.
-- ---------------------------------------------------------------------------
alter function public.admin_adjust_credits(uuid, uuid, integer, text, text) rename to admin_adjust_credits_impl;
alter function public.admin_adjust_credits_impl(uuid, uuid, integer, text, text) set schema app;
alter function public.cancel_job(uuid, uuid, text) rename to cancel_job_impl;
alter function public.cancel_job_impl(uuid, uuid, text) set schema app;
alter function public.requeue_job(uuid, uuid, text) rename to requeue_job_gate_impl;
alter function public.requeue_job_gate_impl(uuid, uuid, text) set schema app;
alter function public.resolve_subscription_change(uuid, uuid, text, text) rename to resolve_subscription_change_impl;
alter function public.resolve_subscription_change_impl(uuid, uuid, text, text) set schema app;
alter function public.resolve_stalled_plan_change(uuid, uuid, text) rename to resolve_stalled_plan_change_impl;
alter function public.resolve_stalled_plan_change_impl(uuid, uuid, text) set schema app;

revoke all on function app.admin_adjust_credits_impl(uuid, uuid, integer, text, text) from public, anon, authenticated, service_role;
revoke all on function app.cancel_job_impl(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app.requeue_job_gate_impl(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app.requeue_job_impl(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app.resolve_subscription_change_impl(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function app.resolve_stalled_plan_change_impl(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Registry: pinned TOTP factor, owner-only writes (OQ-3), append-only history.
-- ---------------------------------------------------------------------------
alter table public.platform_admins
  add column totp_factor_id uuid references auth.mfa_factors (id) on delete set null,
  add column pinned_at timestamptz,
  add constraint platform_admins_pin_consistent check ((totp_factor_id is null) = (pinned_at is null));
create index platform_admins_totp_factor_idx on public.platform_admins (totp_factor_id);

revoke all on table public.platform_admins from public, anon, authenticated, service_role;
grant select on table public.platform_admins to service_role;

create table public.platform_admin_changes (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  event text not null check (event in ('granted', 'revoked', 'pinned', 'unpinned', 'factor_deleted')),
  old_factor_sha256 text,
  new_factor_sha256 text,
  reason text,
  db_user text not null default session_user,
  occurred_at timestamptz not null default now()
);
create index platform_admin_changes_user_idx on public.platform_admin_changes (user_id, occurred_at desc);
alter table public.platform_admin_changes enable row level security;
revoke all on table public.platform_admin_changes from public, anon, authenticated, service_role;
create trigger platform_admin_changes_append_only before update or delete on public.platform_admin_changes
  for each row execute function app.reject_mutation();
create trigger platform_admin_changes_no_truncate before truncate on public.platform_admin_changes
  for each statement execute function app.reject_truncate();

create function app.sha256_hex(p uuid) returns text
language sql immutable set search_path = ''
as $$ select case when p is null then null else encode(pg_catalog.sha256(convert_to(p::text, 'UTF8')), 'hex') end $$;

-- A non-null pin must be a verified TOTP factor of the same user; pinned_at follows the pin,
-- including the null set by ON DELETE SET NULL when Auth deletes the factor.
create function app.platform_admin_pin_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.totp_factor_id is null then
    new.pinned_at := null;
    return new;
  end if;
  if tg_op = 'INSERT' or new.totp_factor_id is distinct from old.totp_factor_id then
    if not exists (select 1 from auth.mfa_factors f
                    where f.id = new.totp_factor_id and f.user_id = new.user_id
                      and f.factor_type = 'totp' and f.status = 'verified') then
      raise exception 'PIN_INVALID: the factor must be a verified TOTP factor of this user'
        using errcode = '22023';
    end if;
    new.pinned_at := now();
  end if;
  return new;
end $$;

create function app.platform_admin_history() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_reason text := nullif(current_setting('pif.platform_admin_reason', true), '');
  v_ri boolean := false;  -- caused by Auth deleting the factor or the user (a referential action)
begin
  -- The referential actions (ON DELETE SET NULL / CASCADE) fire this trigger at depth 1, like an owner
  -- statement, so the cause is read from the data: the referenced Auth row no longer exists.
  if tg_op = 'DELETE' then
    v_ri := not exists (select 1 from auth.users u where u.id = old.user_id);
  elsif tg_op = 'UPDATE' and old.totp_factor_id is not null and new.totp_factor_id is null then
    v_ri := not exists (select 1 from auth.mfa_factors f where f.id = old.totp_factor_id);
  end if;
  if tg_op = 'INSERT' then
    insert into public.platform_admin_changes (user_id, event, reason) values (new.user_id, 'granted', v_reason);
    if new.totp_factor_id is not null then
      insert into public.platform_admin_changes (user_id, event, new_factor_sha256, reason)
      values (new.user_id, 'pinned', app.sha256_hex(new.totp_factor_id), v_reason);
    end if;
  elsif tg_op = 'DELETE' then
    insert into public.platform_admin_changes (user_id, event, old_factor_sha256, reason)
    values (old.user_id, 'revoked', app.sha256_hex(old.totp_factor_id),
            coalesce(v_reason, case when v_ri then 'auth user deleted' end));
  elsif new.totp_factor_id is distinct from old.totp_factor_id then
    insert into public.platform_admin_changes (user_id, event, old_factor_sha256, new_factor_sha256, reason)
    values (new.user_id,
            case when new.totp_factor_id is not null then 'pinned'
                 when v_ri then 'factor_deleted' else 'unpinned' end,
            app.sha256_hex(old.totp_factor_id), app.sha256_hex(new.totp_factor_id),
            coalesce(v_reason, case when v_ri then 'auth factor deleted' end));
  end if;
  return null;
end $$;

create trigger platform_admins_pin_check before insert or update on public.platform_admins
  for each row execute function app.platform_admin_pin_check();
create trigger platform_admins_history after insert or update or delete on public.platform_admins
  for each row execute function app.platform_admin_history();

-- ---------------------------------------------------------------------------
-- 3. Owner-only registry functions (no API role). Recovery procedure: specification §8.
-- ---------------------------------------------------------------------------
create function app.platform_admin_reason(p_reason text) returns void
language plpgsql set search_path = ''
as $$
begin
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 500 then
    raise exception 'REASON_REQUIRED: a reason of 3 to 500 characters is required' using errcode = '22023';
  end if;
  perform set_config('pif.platform_admin_reason', btrim(p_reason), true);
end $$;

create function app.grant_platform_admin(p_user uuid, p_reason text, p_granted_by uuid default null) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.platform_admin_reason(p_reason);
  insert into public.platform_admins (user_id, granted_by) values (p_user, p_granted_by);
  perform set_config('pif.platform_admin_reason', '', true);
end $$;

create function app.revoke_platform_admin(p_user uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.platform_admin_reason(p_reason);
  delete from public.platform_admins where user_id = p_user;
  if not found then raise exception 'NOT_FOUND: not a platform administrator' using errcode = 'P0002'; end if;
  perform set_config('pif.platform_admin_reason', '', true);
end $$;

create function app.unpin_platform_admin_factor(p_user uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.platform_admin_reason(p_reason);
  update public.platform_admins set totp_factor_id = null where user_id = p_user and totp_factor_id is not null;
  if not found then raise exception 'NOT_PINNED: no pinned factor to remove' using errcode = 'P0002'; end if;
  perform set_config('pif.platform_admin_reason', '', true);
end $$;

create function app.pin_platform_admin_factor(p_user uuid, p_factor uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_row public.platform_admins;
  v_suspended_at timestamptz;
  v_created timestamptz;
begin
  perform app.platform_admin_reason(p_reason);
  select * into v_row from public.platform_admins where user_id = p_user for update;
  if not found then raise exception 'NOT_FOUND: not a platform administrator' using errcode = 'P0002'; end if;
  if v_row.totp_factor_id is not null then
    raise exception 'ALREADY_PINNED: suspend (unpin) before re-pinning' using errcode = '55000';
  end if;
  select f.created_at into v_created from auth.mfa_factors f
   where f.id = p_factor and f.user_id = p_user and f.factor_type = 'totp' and f.status = 'verified';
  if not found then
    raise exception 'PIN_INVALID: the factor must be a verified TOTP factor of this user' using errcode = '22023';
  end if;
  select max(c.occurred_at) into v_suspended_at from public.platform_admin_changes c
   where c.user_id = p_user and c.event in ('unpinned', 'factor_deleted');
  if v_suspended_at is not null and v_created <= v_suspended_at then
    raise exception 'PIN_STALE: the factor must be enrolled after the latest suspension' using errcode = '22023';
  end if;
  update public.platform_admins set totp_factor_id = p_factor where user_id = p_user;
  perform set_config('pif.platform_admin_reason', '', true);
end $$;

-- ---------------------------------------------------------------------------
-- 4. The security helper (specification §2.3). Every refusal is the same 42501 to the caller; the
-- reason code goes to the server log without identifiers.
-- ---------------------------------------------------------------------------
create function app.require_platform_admin_session(p_fresh_mfa interval default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_claims jsonb := auth.jwt();
  v_uid uuid;
  v_sid uuid;
  v_pin uuid;
  v_pin_locked uuid;
  v_code text;
begin
  -- 1. Role context (S0-8): the PostgREST role and the verified JWT role; never current_user.
  if coalesce(current_setting('role', true), '') <> 'authenticated'
     or coalesce(v_claims->>'role', '') <> 'authenticated' then
    v_code := 'role'; raise sqlstate 'N10XX';
  end if;
  -- 2. Identity and preliminary assurance level (S0-2: the JWT aal is not authoritative).
  v_uid := auth.uid();
  if v_uid is null or not pg_input_is_valid(coalesce(v_claims->>'session_id', ''), 'uuid')
     or coalesce(v_claims->>'aal', '') <> 'aal2' then
    v_code := 'claims'; raise sqlstate 'N10XX';
  end if;
  v_sid := (v_claims->>'session_id')::uuid;
  -- 3. Pinned factor (read), 4. factor row FOR SHARE, 5. registry row FOR SHARE and re-check.
  --    Factor before registry: the order of Auth's factor deletion and its ON DELETE SET NULL.
  select a.totp_factor_id into v_pin from public.platform_admins a where a.user_id = v_uid;
  if v_pin is null then v_code := 'not_pinned'; raise sqlstate 'N10XX'; end if;
  perform 1 from auth.mfa_factors f
   where f.id = v_pin and f.user_id = v_uid and f.factor_type = 'totp' and f.status = 'verified'
   for share;
  if not found then v_code := 'factor'; raise sqlstate 'N10XX'; end if;
  select a.totp_factor_id into v_pin_locked from public.platform_admins a where a.user_id = v_uid for share;
  if v_pin_locked is distinct from v_pin then v_code := 'pin_changed'; raise sqlstate 'N10XX'; end if;
  -- 6. Live session (authoritative): exists, same user, aal2, pinned factor, not expired (S0-2, S0-9).
  perform 1 from auth.sessions s
   where s.id = v_sid and s.user_id = v_uid and s.aal = 'aal2' and s.factor_id = v_pin
     and (s.not_after is null or s.not_after > now());
  if not found then v_code := 'session'; raise sqlstate 'N10XX'; end if;
  -- 7. Fresh TOTP (OQ-6): server-side amr evidence for this session; database now(), not app.now().
  if p_fresh_mfa is not null then
    perform 1 from auth.mfa_amr_claims c
     where c.session_id = v_sid and c.authentication_method = 'totp' and c.updated_at >= now() - p_fresh_mfa;
    if not found then v_code := 'stale_mfa'; raise sqlstate 'N10XX'; end if;
  end if;
  return v_uid;
exception
  when sqlstate 'N10XX' then
    raise log 'N10_DENY:%', v_code;
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
end $$;

-- OQ-7: one admin.privileged_call row in the caller's transaction, written before the business call.
create function app.record_privileged_call(p_admin uuid, p_fn text, p_org uuid, p_target jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_sid uuid := (auth.jwt()->>'session_id')::uuid;
  v_factor uuid;
begin
  select a.totp_factor_id into v_factor from public.platform_admins a where a.user_id = p_admin;
  perform app.audit(p_org, p_admin, 'admin', 'admin.privileged_call', 'function', p_fn,
    jsonb_build_object('fn', p_fn, 'aal', 'aal2', 'path', 'n10',
                       'session_sha256', app.sha256_hex(v_sid), 'factor_sha256', app.sha256_hex(v_factor),
                       'target', coalesce(p_target, '{}'::jsonb)));
end $$;

-- ---------------------------------------------------------------------------
-- 5. The five authenticated wrappers (no p_admin).
-- ---------------------------------------------------------------------------
create function public.admin_adjust_credits(p_org uuid, p_quantity integer, p_reason text, p_key text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_admin uuid;
begin
  v_admin := app.require_platform_admin_session(interval '15 minutes');
  perform app.record_privileged_call(v_admin, 'admin_adjust_credits', p_org,
    jsonb_build_object('organisation_id', p_org));
  return app.admin_adjust_credits_impl(p_org, v_admin, p_quantity, p_reason, p_key);
end $$;

create function public.cancel_job(p_job_id uuid, p_reason text) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_admin uuid;
begin
  v_admin := app.require_platform_admin_session(null);
  perform app.record_privileged_call(v_admin, 'cancel_job', null, jsonb_build_object('job_id', p_job_id));
  return app.cancel_job_impl(p_job_id, v_admin, p_reason);
end $$;

create function public.requeue_job(p_job_id uuid, p_reason text) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_admin uuid;
begin
  v_admin := app.require_platform_admin_session(null);
  perform app.record_privileged_call(v_admin, 'requeue_job', null, jsonb_build_object('job_id', p_job_id));
  return app.requeue_job_gate_impl(p_job_id, v_admin, p_reason);
end $$;

create function public.resolve_subscription_change(p_change uuid, p_outcome text, p_note text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_admin uuid;
begin
  v_admin := app.require_platform_admin_session(null);
  perform app.record_privileged_call(v_admin, 'resolve_subscription_change', null,
    jsonb_build_object('change_id', p_change));
  return app.resolve_subscription_change_impl(p_change, v_admin, p_outcome, p_note);
end $$;

create function public.resolve_stalled_plan_change(p_request uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_admin uuid;
begin
  v_admin := app.require_platform_admin_session(null);
  perform app.record_privileged_call(v_admin, 'resolve_stalled_plan_change', null,
    jsonb_build_object('request_id', p_request));
  return app.resolve_stalled_plan_change_impl(p_request, v_admin, p_note);
end $$;

-- ---------------------------------------------------------------------------
-- 6. Privileges (S0-1): explicit revokes from every API role and PUBLIC; the wrappers to
-- authenticated only.
-- ---------------------------------------------------------------------------
do $$
declare s text;
begin
  foreach s in array array[
    'app.sha256_hex(uuid)', 'app.platform_admin_pin_check()', 'app.platform_admin_history()',
    'app.platform_admin_reason(text)', 'app.grant_platform_admin(uuid, text, uuid)',
    'app.revoke_platform_admin(uuid, text)', 'app.unpin_platform_admin_factor(uuid, text)',
    'app.pin_platform_admin_factor(uuid, uuid, text)', 'app.require_platform_admin_session(interval)',
    'app.record_privileged_call(uuid, text, uuid, jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', s);
  end loop;
  foreach s in array array[
    'public.admin_adjust_credits(uuid, integer, text, text)', 'public.cancel_job(uuid, text)',
    'public.requeue_job(uuid, text)', 'public.resolve_subscription_change(uuid, text, text)',
    'public.resolve_stalled_plan_change(uuid, text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', s);
    execute format('grant execute on function %s to authenticated', s);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Postconditions: bodies unchanged; EFFECTIVE privileges (S0-1, S0-6); no p_admin public signature;
-- definer and search_path on every new function; no API-executable function sets request.* settings.
-- ---------------------------------------------------------------------------
do $$
declare
  v_before jsonb := current_setting('pif.m3880_defs')::jsonb;
  v_after jsonb;
  r record;
  v_wrappers text[] := array[
    'public.admin_adjust_credits(uuid, integer, text, text)', 'public.cancel_job(uuid, text)',
    'public.requeue_job(uuid, text)', 'public.resolve_subscription_change(uuid, text, text)',
    'public.resolve_stalled_plan_change(uuid, text)'];
  v_internal text[] := array[
    'app.admin_adjust_credits_impl(uuid, uuid, integer, text, text)', 'app.cancel_job_impl(uuid, uuid, text)',
    'app.requeue_job_gate_impl(uuid, uuid, text)', 'app.requeue_job_impl(uuid, uuid, text)',
    'app.resolve_subscription_change_impl(uuid, uuid, text, text)',
    'app.resolve_stalled_plan_change_impl(uuid, uuid, text)',
    'app.sha256_hex(uuid)', 'app.platform_admin_pin_check()', 'app.platform_admin_history()',
    'app.platform_admin_reason(text)', 'app.grant_platform_admin(uuid, text, uuid)',
    'app.revoke_platform_admin(uuid, text)', 'app.unpin_platform_admin_factor(uuid, text)',
    'app.pin_platform_admin_factor(uuid, uuid, text)', 'app.require_platform_admin_session(interval)',
    'app.record_privileged_call(uuid, text, uuid, jsonb)'];
  s text;
  priv text;
begin
  -- Bodies moved unchanged.
  select jsonb_object_agg(k, md5(p.prosrc)) into v_after
    from (values
      ('public.admin_adjust_credits(uuid,uuid,integer,text,text)', 'app.admin_adjust_credits_impl(uuid, uuid, integer, text, text)'),
      ('cancel_job(uuid,uuid,text)', 'app.cancel_job_impl(uuid, uuid, text)'),
      ('requeue_job(uuid,uuid,text)', 'app.requeue_job_gate_impl(uuid, uuid, text)'),
      ('app.requeue_job_impl(uuid,uuid,text)', 'app.requeue_job_impl(uuid, uuid, text)'),
      ('resolve_subscription_change(uuid,uuid,text,text)', 'app.resolve_subscription_change_impl(uuid, uuid, text, text)'),
      ('resolve_stalled_plan_change(uuid,uuid,text)', 'app.resolve_stalled_plan_change_impl(uuid, uuid, text)'),
      ('app.is_platform_admin(uuid)', 'app.is_platform_admin(uuid)')) m(k, now_sig)
    join pg_proc p on p.oid = m.now_sig::regprocedure;
  if (select array_agg(v order by v) from jsonb_each_text(v_before) e(k, v))
     is distinct from (select array_agg(v order by v) from jsonb_each_text(v_after) e(k, v)) then
    raise exception 'N10_POSTCONDITION: a moved body changed';
  end if;

  -- Wrappers: authenticated only; definer; empty search_path; no PUBLIC entry.
  foreach s in array v_wrappers loop
    if not has_function_privilege('authenticated', s, 'execute')
       or has_function_privilege('service_role', s, 'execute')
       or has_function_privilege('anon', s, 'execute')
       or exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = s::regprocedure and a.grantee = 0) then
      raise exception 'N10_POSTCONDITION: wrong EXECUTE privileges on %', s;
    end if;
  end loop;
  -- Internal functions: no API role, no PUBLIC.
  foreach s in array v_internal loop
    if has_function_privilege('authenticated', s, 'execute')
       or has_function_privilege('service_role', s, 'execute')
       or has_function_privilege('anon', s, 'execute')
       or exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = s::regprocedure and a.grantee = 0) then
      raise exception 'N10_POSTCONDITION: % is executable by an API role', s;
    end if;
  end loop;
  -- New definer functions: search_path ''.
  foreach s in array v_wrappers || v_internal[7:16] loop
    if not exists (select 1 from pg_proc p where p.oid = s::regprocedure
                    and p.proconfig @> array['search_path=""']) then
      raise exception 'N10_POSTCONDITION: % has no empty search_path', s;
    end if;
  end loop;
  foreach s in array v_wrappers || array['app.require_platform_admin_session(interval)',
      'app.record_privileged_call(uuid, text, uuid, jsonb)', 'app.platform_admin_history()',
      'app.platform_admin_pin_check()'] loop
    if not (select p.prosecdef from pg_proc p where p.oid = s::regprocedure) then
      raise exception 'N10_POSTCONDITION: % is not SECURITY DEFINER', s;
    end if;
  end loop;

  -- Tables: history closed to every API role; registry SELECT only for service_role.
  foreach priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
    if has_table_privilege('service_role', 'public.platform_admin_changes', priv)
       or has_table_privilege('authenticated', 'public.platform_admin_changes', priv)
       or has_table_privilege('anon', 'public.platform_admin_changes', priv)
       or has_table_privilege('authenticated', 'public.platform_admins', priv)
       or has_table_privilege('anon', 'public.platform_admins', priv)
       or (priv <> 'SELECT' and has_table_privilege('service_role', 'public.platform_admins', priv)) then
      raise exception 'N10_POSTCONDITION: wrong % privilege on the registry or its history', priv;
    end if;
  end loop;
  if not has_table_privilege('service_role', 'public.platform_admins', 'SELECT') then
    raise exception 'N10_POSTCONDITION: service_role lost SELECT on platform_admins (OQ-3 dependencies)';
  end if;

  -- No p_admin signature remains in public under the five names.
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('admin_adjust_credits', 'cancel_job', 'requeue_job',
                                'resolve_subscription_change', 'resolve_stalled_plan_change')
              and 'p_admin' = any (p.proargnames)) then
    raise exception 'N10_POSTCONDITION: a p_admin signature remains in public';
  end if;

  -- S0-6: in public and app, authenticated or anon may execute only the five wrappers and the four
  -- existing RLS helpers in app (app is not exposed by PostgREST).
  for r in
    select p.oid, p.oid::regprocedure::text as sig from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
       and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
  loop
    if not (r.oid = any (array[
        'public.admin_adjust_credits(uuid, integer, text, text)'::regprocedure, 'public.cancel_job(uuid, text)'::regprocedure,
        'public.requeue_job(uuid, text)'::regprocedure, 'public.resolve_subscription_change(uuid, text, text)'::regprocedure,
        'public.resolve_stalled_plan_change(uuid, text)'::regprocedure,
        'app.has_org_role(uuid, public.member_role)'::regprocedure, 'app.shares_org_with(uuid)'::regprocedure,
        'app.now()'::regprocedure, 'app.ai_section_field_allowed(smallint, text)'::regprocedure]::oid[])) then
      raise exception 'N10_POSTCONDITION: unexpected API-executable function %', r.sig;
    end if;
  end loop;
  -- No API-executable function sets request.* settings (claim forging).
  if exists (select 1 from pg_proc p
              where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
                and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
                and p.prosrc ~* 'set_config\s*\(\s*''request\.') then
    raise exception 'N10_POSTCONDITION: an API-executable function sets request.* settings';
  end if;
end $$;
