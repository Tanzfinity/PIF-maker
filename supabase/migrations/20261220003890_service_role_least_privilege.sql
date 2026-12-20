-- Batch 1, privileged-access integrity, migration 20261220003890.
-- Owner authorisation "PIF Studio — Authorised Implementation: Batch 1 + Batch 2" (2026-12-20);
-- N10 open findings M-1, M-2, M-3 and L-1 (docs/reviews/n10-1-implementation-report.md §14).
--
--   M-1  service_role loses INSERT, UPDATE and DELETE on every table and view in public (SELECT
--        stays), and postgres's default privileges no longer give them to later tables. Every
--        legitimate server write already goes through a SECURITY DEFINER function owned by
--        postgres, which keeps its rights; no SECURITY INVOKER function writes a table.
--   M-2  service_role can no longer write audit_logs or change_history directly (general revoke);
--        audit rows are written only by the definer app.audit and the definer change triggers.
--        A row-level BEFORE DELETE trigger refuses deletion of audit rows for every role.
--   M-3  service_role loses EXECUTE on app.is_platform_admin(uuid). Its only callers are the
--        definer app.*_impl bodies, which run as their owner.
--   L-1  public.platform_admin_session_status(): the application's platform-admin gate asks the
--        same database check as the five privileged wrappers (live aal2 session, pinned verified
--        TOTP factor), read-only, no caller-supplied identity, no audit row.
--
-- Migration 20261219003880 is not changed. Its API allow-list is re-checked here with the one
-- new function added. A development-only rollback restores the exact pre-3890 grants from the
-- snapshot recorded below (supabase/rollback/20261220003890_service_role_least_privilege.down.sql).
--
-- One transaction (the CLI's implicit transaction).

-- ---------------------------------------------------------------------------
-- Preconditions: 3880 applied; no 3890 object present.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('app.require_platform_admin_session(interval)') is null
     or to_regclass('public.platform_admin_changes') is null then
    raise exception 'M3890_PRECONDITION: migration 20261219003880 must be applied first';
  end if;
  if to_regprocedure('public.platform_admin_session_status()') is not null
     or to_regclass('app.m3890_service_role_grants') is not null
     or exists (select 1 from pg_trigger where tgname = 'audit_logs_no_delete'
                 and tgrelid = 'public.audit_logs'::regclass) then
    raise exception 'M3890_PRECONDITION: 3890 objects already present';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Snapshot of what this migration removes, for the development rollback only. Owner-only.
--    kind 'table'   : a table-level privilege on public.<object>
--    kind 'column'  : a column-level privilege on public.<object>(<column_name>)
--    kind 'default' : a default privilege of role postgres; object = 'public' (schema entry) or
--                     '' (global entry)
--    kind 'execute' : EXECUTE on app.is_platform_admin(uuid)
--    grantable      : the privilege was held WITH GRANT OPTION
-- ---------------------------------------------------------------------------
create table app.m3890_service_role_grants (
  kind text not null check (kind in ('table', 'column', 'default', 'execute')),
  object text not null,
  column_name text not null default '',
  privilege text not null,
  grantable boolean not null,
  primary key (kind, object, column_name, privilege)
);
revoke all on app.m3890_service_role_grants from public, anon, authenticated, service_role;

insert into app.m3890_service_role_grants (kind, object, privilege, grantable)
select 'table', c.relname, a.privilege_type, a.is_grantable
  from pg_class c
  cross join lateral aclexplode(c.relacl) a
 where c.relnamespace = 'public'::regnamespace
   and c.relkind in ('r', 'p', 'v', 'm', 'f')
   and a.grantee = 'service_role'::regrole
   and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE');

insert into app.m3890_service_role_grants (kind, object, column_name, privilege, grantable)
select 'column', c.relname, att.attname, a.privilege_type, a.is_grantable
  from pg_class c
  join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped
  cross join lateral aclexplode(att.attacl) a
 where c.relnamespace = 'public'::regnamespace
   and c.relkind in ('r', 'p', 'v', 'm', 'f')
   and a.grantee = 'service_role'::regrole
   and a.privilege_type in ('INSERT', 'UPDATE');

insert into app.m3890_service_role_grants (kind, object, privilege, grantable)
select 'default', case when d.defaclnamespace = 0 then '' else d.defaclnamespace::regnamespace::text end,
       a.privilege_type, a.is_grantable
  from pg_default_acl d
  cross join lateral aclexplode(d.defaclacl) a
 where d.defaclrole = 'postgres'::regrole
   and d.defaclobjtype = 'r'
   and (d.defaclnamespace = 0 or d.defaclnamespace = 'public'::regnamespace)
   and a.grantee = 'service_role'::regrole
   and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE');

insert into app.m3890_service_role_grants (kind, object, privilege, grantable)
select 'execute', 'app.is_platform_admin(uuid)', a.privilege_type, a.is_grantable
  from pg_proc p cross join lateral aclexplode(p.proacl) a
 where p.oid = 'app.is_platform_admin(uuid)'::regprocedure
   and a.grantee = 'service_role'::regrole and a.privilege_type = 'EXECUTE';

-- The set of public relations service_role may SELECT, to prove below that SELECT is unchanged.
select set_config('pif.m3890_select_before', coalesce((
  select string_agg(c.relname, ',' order by c.relname) from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and has_table_privilege('service_role', c.oid, 'SELECT')), ''), true);

-- ---------------------------------------------------------------------------
-- 2. M-1: no INSERT, UPDATE or DELETE for service_role on public relations, now or later.
--    REVOKE at table level also removes the matching column privileges.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
  loop
    execute format('revoke insert, update, delete on public.%I from service_role', r.relname);
  end loop;
end $$;
alter default privileges for role postgres in schema public revoke insert, update, delete on tables from service_role;
alter default privileges for role postgres revoke insert, update, delete on tables from service_role;

-- ---------------------------------------------------------------------------
-- 3. M-3: app.is_platform_admin is reachable only through the definer bodies that call it.
-- ---------------------------------------------------------------------------
revoke execute on function app.is_platform_admin(uuid) from service_role;

-- ---------------------------------------------------------------------------
-- 4. M-2: audit rows cannot be deleted by any role (UPDATE is already refused by
--    audit_logs_append_only; TRUNCATE by audit_logs_no_truncate).
-- ---------------------------------------------------------------------------
create trigger audit_logs_no_delete before delete on public.audit_logs
  for each row execute function app.reject_mutation();

-- ---------------------------------------------------------------------------
-- 5. L-1: read-only platform-admin session check for the application gate.
--    The same checks as the privileged wrappers (app.require_platform_admin_session without the
--    freshness requirement). Returns true or false; any other error propagates. VOLATILE so
--    PostgREST runs it in a read-write transaction (the helper takes FOR SHARE row locks); it
--    writes nothing.
-- ---------------------------------------------------------------------------
create function public.platform_admin_session_status() returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_platform_admin_session();
  return true;
exception
  when insufficient_privilege then
    return false;
end $$;
revoke all on function public.platform_admin_session_status() from public, anon, service_role;
grant execute on function public.platform_admin_session_status() to authenticated;
comment on function public.platform_admin_session_status() is
  'Batch 1 (L-1): true when the caller''s live session is a platform-admin aal2 session with the pinned TOTP factor; read-only, no audit row.';

-- ---------------------------------------------------------------------------
-- Postconditions (effective privileges).
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  v_after text;
begin
  -- M-1: no table- or column-level INSERT, UPDATE or DELETE for service_role in public.
  for r in
    select c.oid, c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
  loop
    if has_table_privilege('service_role', r.oid, 'INSERT')
       or has_table_privilege('service_role', r.oid, 'UPDATE')
       or has_table_privilege('service_role', r.oid, 'DELETE')
       or has_any_column_privilege('service_role', r.oid, 'INSERT')
       or has_any_column_privilege('service_role', r.oid, 'UPDATE') then
      raise exception 'M3890_POSTCONDITION: service_role keeps write access to public.%', r.relname;
    end if;
  end loop;
  -- SELECT unchanged.
  select coalesce(string_agg(c.relname, ',' order by c.relname), '') into v_after from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and has_table_privilege('service_role', c.oid, 'SELECT');
  if v_after is distinct from current_setting('pif.m3890_select_before', true) then
    raise exception 'M3890_POSTCONDITION: service_role SELECT privileges changed';
  end if;
  if has_table_privilege('service_role', 'public.platform_admin_changes', 'SELECT')
     or not has_table_privilege('service_role', 'public.platform_admins', 'SELECT') then
    raise exception 'M3890_POSTCONDITION: registry SELECT privileges differ from 3880';
  end if;
  -- M-1, later tables: no default privilege of postgres gives service_role table writes.
  if exists (select 1 from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
              where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'r'
                and (d.defaclnamespace = 0 or d.defaclnamespace = 'public'::regnamespace)
                and a.grantee = 'service_role'::regrole
                and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE')) then
    raise exception 'M3890_POSTCONDITION: a default privilege still gives service_role table writes';
  end if;
  -- ...and a table created now by postgres gets none (probe dropped again in this transaction).
  create table public.m3890_probe (id int);
  if has_table_privilege('service_role', 'public.m3890_probe', 'INSERT')
     or has_table_privilege('service_role', 'public.m3890_probe', 'UPDATE')
     or has_table_privilege('service_role', 'public.m3890_probe', 'DELETE') then
    raise exception 'M3890_POSTCONDITION: a new public table gives service_role write access';
  end if;
  drop table public.m3890_probe;

  -- M-2.
  if not exists (select 1 from pg_trigger where tgname = 'audit_logs_no_delete'
                  and tgrelid = 'public.audit_logs'::regclass and tgenabled = 'O') then
    raise exception 'M3890_POSTCONDITION: audit_logs delete trigger missing';
  end if;
  if exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) g(role)
              where has_table_privilege(g.role, 'public.audit_logs', 'INSERT')
                 or has_table_privilege(g.role, 'public.audit_logs', 'DELETE')
                 or has_table_privilege(g.role, 'public.change_history', 'INSERT')
                 or has_table_privilege(g.role, 'public.change_history', 'DELETE')) then
    raise exception 'M3890_POSTCONDITION: an API role can write audit or history rows directly';
  end if;

  -- M-3.
  if has_function_privilege('service_role', 'app.is_platform_admin(uuid)', 'execute')
     or has_function_privilege('authenticated', 'app.is_platform_admin(uuid)', 'execute')
     or has_function_privilege('anon', 'app.is_platform_admin(uuid)', 'execute') then
    raise exception 'M3890_POSTCONDITION: an API role can execute app.is_platform_admin';
  end if;

  -- L-1 function: definer, empty search_path, authenticated only, no PUBLIC entry, no argument.
  if not has_function_privilege('authenticated', 'public.platform_admin_session_status()', 'execute')
     or has_function_privilege('service_role', 'public.platform_admin_session_status()', 'execute')
     or has_function_privilege('anon', 'public.platform_admin_session_status()', 'execute')
     or exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                 where p.oid = 'public.platform_admin_session_status()'::regprocedure and a.grantee = 0)
     or not exists (select 1 from pg_proc p
                     where p.oid = 'public.platform_admin_session_status()'::regprocedure
                       and p.prosecdef and p.pronargs = 0
                       and p.proconfig @> array['search_path=""']) then
    raise exception 'M3890_POSTCONDITION: wrong definition or privileges on platform_admin_session_status';
  end if;

  -- 3880's S0-6 allow-list, re-checked with the one new function: in public and app,
  -- authenticated or anon may execute only these.
  for r in
    select p.oid, p.oid::regprocedure::text as sig from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
       and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
  loop
    if not (r.oid = any (array[
        'public.admin_adjust_credits(uuid, integer, text, text)'::regprocedure, 'public.cancel_job(uuid, text)'::regprocedure,
        'public.requeue_job(uuid, text)'::regprocedure, 'public.resolve_subscription_change(uuid, text, text)'::regprocedure,
        'public.resolve_stalled_plan_change(uuid, text)'::regprocedure,
        'public.platform_admin_session_status()'::regprocedure,
        'app.has_org_role(uuid, public.member_role)'::regprocedure, 'app.shares_org_with(uuid)'::regprocedure,
        'app.now()'::regprocedure, 'app.ai_section_field_allowed(smallint, text)'::regprocedure]::oid[])) then
      raise exception 'M3890_POSTCONDITION: unexpected API-executable function %', r.sig;
    end if;
  end loop;
  if exists (select 1 from pg_proc p
              where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
                and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
                and p.prosrc ~* 'set_config\s*\(\s*''request\.') then
    raise exception 'M3890_POSTCONDITION: an API-executable function sets request.* settings';
  end if;

  -- Regression guard (M-3 class): no function in public or app that an API role (anon,
  -- authenticated, service_role) can execute takes an administrator-identity argument
  -- (p_admin, p_admin_id, p_admin_user, p_admin_user_id, p_platform_admin...) or calls
  -- is_platform_admin. Detection is by argument name and by the text of the body; see
  -- docs/security/security-model.md for its limits (renamed arguments, indirect or dynamic calls).
  for r in
    select p.oid::regprocedure::text as sig from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
       and (has_function_privilege('service_role', p.oid, 'execute')
            or has_function_privilege('authenticated', p.oid, 'execute')
            or has_function_privilege('anon', p.oid, 'execute'))
       and (exists (select 1 from unnest(coalesce(p.proargnames, '{}'::text[])) n
                     where n ~* '^p_(platform_)?admin(_id|_user|_user_id)?$')
            or p.prosrc ~* 'is_platform_admin\s*\(')
  loop
    raise exception 'M3890_POSTCONDITION: API-executable function % takes an administrator identity or calls is_platform_admin', r.sig;
  end loop;
end $$;
