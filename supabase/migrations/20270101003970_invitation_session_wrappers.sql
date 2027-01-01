-- Migration 20270101003970: team invitations from the signed-in session (decision D79, finding N8).
--
-- Migration 2100 made create_invitation, accept_invitation and revoke_invitation service-role
-- functions that are told who is acting. These wrappers let the application call them with the
-- customer's own session instead:
--   public.invite_member         create an invitation (replaces an open one for the same address)
--   public.withdraw_invitation   withdraw an open invitation
--   public.join_organisation     accept an invitation
--   public.invitation_state      read-only: what the accept page should say about a link
-- The person acting is always auth.uid(); no function takes an actor. The 2100 functions are
-- called unchanged, so their checks stay: token hash, confirmed invited address, expiry, single
-- use, role and audit. Added here:
--   * only an owner may invite an administrator (D79);
--   * at most 20 new invitations an hour for each organisation;
--   * two invitations created at the same moment for one address leave one open (N8).
--
-- The 2100 functions keep their service_role grant: existing database tests use it, and it is the
-- way back if this migration is rolled back. The application no longer needs it.
-- No table, policy, row or existing function changes. One transaction.

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('app.m3890_service_role_grants') is null
     or to_regprocedure('public.create_invitation(uuid, uuid, text, public.member_role, text, integer)') is null
     or to_regprocedure('public.accept_invitation(uuid, text)') is null
     or to_regprocedure('public.revoke_invitation(uuid, uuid, uuid)') is null then
    raise exception 'M3970_PRECONDITION: migrations 2100 and 3890 must be applied first';
  end if;
  if to_regprocedure('app.session_user_id()') is not null
     or exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
                 and p.proname in ('invite_member', 'withdraw_invitation', 'join_organisation', 'invitation_state')) then
    raise exception 'M3970_PRECONDITION: 3970 objects already present';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Who is acting: the signed-in customer, or a refusal. Same role check as migration 3880.
-- ---------------------------------------------------------------------------
create function app.session_user_id() returns uuid
language plpgsql stable security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('role', true), '') <> 'authenticated'
     or coalesce(auth.jwt()->>'role', '') <> 'authenticated'
     or auth.uid() is null then
    raise exception 'FORBIDDEN: a signed-in user is required' using errcode = '42501';
  end if;
  return auth.uid();
end $$;

-- ---------------------------------------------------------------------------
-- 2. Create
-- ---------------------------------------------------------------------------
create function public.invite_member(
  p_org uuid, p_email text, p_role public.member_role, p_token_hash text,
  p_expires_in_seconds integer default 604800
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.session_user_id();
begin
  if p_role is null then
    raise exception 'INVALID_INPUT: role' using errcode = 'P0001';
  end if;
  -- Viewers and editors: administrators and owners. Administrators: owners only.
  perform app.require_role(p_org, v_user,
    case when p_role in ('viewer', 'editor') then 'admin' else 'owner' end::public.member_role);
  -- N8: one at a time for the same organisation and address (key as create_invitation stores it).
  perform pg_advisory_xact_lock(
    hashtextextended('invitation:' || p_org || ':' || lower(trim(coalesce(p_email, ''))), 0));
  -- Counts invitations that were created: a refused call rolls its own count back.
  if not public.consume_rate_limit('invitation:' || p_org, 3600, 20) then
    raise exception 'RATE_LIMITED: invitations' using errcode = 'P0001';
  end if;
  return public.create_invitation(p_org, v_user, p_email, p_role, p_token_hash, p_expires_in_seconds);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Withdraw (administrators and owners; revoke_invitation checks the role and the organisation)
-- ---------------------------------------------------------------------------
create function public.withdraw_invitation(p_org uuid, p_invitation uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.revoke_invitation(p_org, app.session_user_id(), p_invitation);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Accept
-- ---------------------------------------------------------------------------
create function public.join_organisation(p_token_hash text)
returns table (organisation_id uuid, role public.member_role)
language plpgsql security definer set search_path = ''
as $$
begin
  return query select a.organisation_id, a.role
                 from public.accept_invitation(app.session_user_id(), p_token_hash) a;
end $$;

-- ---------------------------------------------------------------------------
-- 5. What a link would do for this user, in the order accept_invitation checks it. It changes
--    nothing and accept_invitation decides again. The organisation and role are returned only when
--    the invitation is open and addressed to this user. The caller must hold the 256-bit token.
-- ---------------------------------------------------------------------------
create function public.invitation_state(p_token_hash text)
returns table (state text, organisation_name text, role public.member_role)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.session_user_id();
  i public.organisation_invitations;
  u auth.users;
  v_state text;
begin
  select * into i from public.organisation_invitations x where x.token_hash = p_token_hash;
  select * into u from auth.users x where x.id = v_user;
  v_state := case
    when i.id is null then 'invalid'
    when i.accepted_at is not null then 'used'
    when i.revoked_at is not null then 'withdrawn'
    when i.expires_at <= now() then 'expired'
    when u.email is null or lower(u.email) <> i.email then 'wrong_account'
    when u.email_confirmed_at is null then 'email_not_confirmed'
    when exists (select 1 from public.organisation_members m
                  where m.organisation_id = i.organisation_id and m.user_id = v_user) then 'already_member'
    else 'open'
  end;
  if v_state = 'open' then
    return query select v_state, o.name::text, i.role from public.organisations o where o.id = i.organisation_id;
  else
    return query select v_state, null::text, null::public.member_role;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Privileges: signed-in customers only (the platform's default privileges would otherwise give
--    service_role EXECUTE on new public functions).
-- ---------------------------------------------------------------------------
revoke all on function app.session_user_id() from public, anon, authenticated, service_role;
revoke all on function public.invite_member(uuid, text, public.member_role, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.withdraw_invitation(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.join_organisation(text) from public, anon, authenticated, service_role;
revoke all on function public.invitation_state(text) from public, anon, authenticated, service_role;
grant execute on function public.invite_member(uuid, text, public.member_role, text, integer) to authenticated;
grant execute on function public.withdraw_invitation(uuid, uuid) to authenticated;
grant execute on function public.join_organisation(text) to authenticated;
grant execute on function public.invitation_state(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Postconditions
-- ---------------------------------------------------------------------------
do $$
declare
  v_new constant oid[] := array[
    'public.invite_member(uuid, text, public.member_role, text, integer)'::regprocedure,
    'public.withdraw_invitation(uuid, uuid)'::regprocedure,
    'public.join_organisation(text)'::regprocedure,
    'public.invitation_state(text)'::regprocedure];
  r record;
begin
  -- The four wrappers and the helper: definer, empty search_path, no PUBLIC entry, no actor argument.
  for r in
    select p.oid, p.oid::regprocedure::text as sig, p.prosecdef, p.proconfig, p.proargnames,
           p.oid = any (v_new) as is_wrapper,
           exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as to_public
      from pg_proc p where p.oid = any (v_new || 'app.session_user_id()'::regprocedure::oid)
  loop
    if not r.prosecdef or r.proconfig is null or not r.proconfig @> array['search_path=""'] or r.to_public
       or has_function_privilege('anon', r.oid, 'execute')
       or has_function_privilege('service_role', r.oid, 'execute')
       or has_function_privilege('authenticated', r.oid, 'execute') is distinct from r.is_wrapper
       or coalesce(r.proargnames, '{}') && array['p_actor', 'p_user', 'p_user_id'] then
      raise exception 'M3970_POSTCONDITION: wrong definition or privileges on %', r.sig;
    end if;
  end loop;

  -- The 2100 functions stay closed to customers.
  for r in
    select p.oid, p.oid::regprocedure::text as sig from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('create_invitation', 'accept_invitation', 'revoke_invitation')
  loop
    if has_function_privilege('authenticated', r.oid, 'execute') or has_function_privilege('anon', r.oid, 'execute') then
      raise exception 'M3970_POSTCONDITION: % is executable by customers', r.sig;
    end if;
  end loop;

  -- The allow-list of migrations 3880 and 3890, re-checked with the four new functions.
  for r in
    select p.oid, p.oid::regprocedure::text as sig from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
       and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
  loop
    if not (r.oid = any (v_new || array[
        'public.admin_adjust_credits(uuid, integer, text, text)'::regprocedure, 'public.cancel_job(uuid, text)'::regprocedure,
        'public.requeue_job(uuid, text)'::regprocedure, 'public.resolve_subscription_change(uuid, text, text)'::regprocedure,
        'public.resolve_stalled_plan_change(uuid, text)'::regprocedure,
        'public.platform_admin_session_status()'::regprocedure,
        'app.has_org_role(uuid, public.member_role)'::regprocedure, 'app.shares_org_with(uuid)'::regprocedure,
        'app.now()'::regprocedure, 'app.ai_section_field_allowed(smallint, text)'::regprocedure]::oid[])) then
      raise exception 'M3970_POSTCONDITION: unexpected API-executable function %', r.sig;
    end if;
  end loop;
end $$;
