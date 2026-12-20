-- Rollback of 20261220003890_service_role_least_privilege (Batch 1). DEVELOPMENT ONLY.
--
-- This rollback restores the exact pre-3890 privileges recorded in app.m3890_service_role_grants,
-- which RE-OPENS N10 findings M-1 (service_role table writes, including later tables through the
-- default privileges), M-2 (direct audit writes and audit deletion) and M-3 (service_role EXECUTE on
-- app.is_platform_admin). It also drops public.platform_admin_session_status(), which the
-- application's platform-admin gate needs (the gate then denies everyone: fail closed).
--
-- Guard: refuses unless the transaction states that this is a development database:
--   select set_config('pif.allow_pre_3890_rollback', 'development', true);
--
-- Roll this back before 20261219003880 (whose rollback refuses while 3890 is applied).
-- One transaction.

do $$
begin
  if to_regclass('app.m3890_service_role_grants') is null
     or to_regprocedure('public.platform_admin_session_status()') is null then
    raise exception 'M3890_ROLLBACK: migration 20261220003890 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3890_rollback', true), '') <> 'development' then
    raise exception 'M3890_ROLLBACK_REFUSED: this rollback re-opens M-1, M-2 and M-3. In a development '
      'database only, set pif.allow_pre_3890_rollback to development in this transaction.';
  end if;
end $$;

drop function public.platform_admin_session_status();
drop trigger audit_logs_no_delete on public.audit_logs;

do $$
declare
  r record;
  g text;
begin
  for r in select * from app.m3890_service_role_grants loop
    g := case when r.grantable then ' with grant option' else '' end;
    if r.kind = 'table' then
      if to_regclass(format('public.%I', r.object)) is not null then
        execute format('grant %s on public.%I to service_role%s', r.privilege, r.object, g);
      end if;
    elsif r.kind = 'column' then
      if to_regclass(format('public.%I', r.object)) is not null
         and exists (select 1 from pg_attribute a where a.attrelid = format('public.%I', r.object)::regclass
                      and a.attname = r.column_name and not a.attisdropped) then
        execute format('grant %s (%I) on public.%I to service_role%s', r.privilege, r.column_name, r.object, g);
      end if;
    elsif r.kind = 'default' then
      if r.object = '' then
        execute format('alter default privileges for role postgres grant %s on tables to service_role%s', r.privilege, g);
      else
        execute format('alter default privileges for role postgres in schema %I grant %s on tables to service_role%s',
                       r.object, r.privilege, g);
      end if;
    elsif r.kind = 'execute' then
      execute format('grant execute on function %s to service_role%s', r.object, g);
    end if;
  end loop;
end $$;

drop table app.m3890_service_role_grants;

-- Postconditions.
do $$
begin
  if to_regprocedure('public.platform_admin_session_status()') is not null
     or to_regclass('app.m3890_service_role_grants') is not null
     or exists (select 1 from pg_trigger where tgname = 'audit_logs_no_delete') then
    raise exception 'M3890_ROLLBACK_POSTCONDITION: a 3890 object remains';
  end if;
end $$;
