-- Migration 20261224003925: explicit service_role reads.
--
-- Five tables were created after migration 0500 without a statement for service_role. Their access
-- therefore depended on the platform's automatic grants, which newer Supabase projects do not give.
-- From here on it is explicit:
--   public.pif_exports   SELECT (export worker and package check)
--   public.ai_suggestions, public.checkout_sessions, public.credit_grants,
--   public.signup_credit_grants   no direct access; SECURITY DEFINER functions only
-- No other role, table, policy or default privilege changes. One DO block: all or nothing.

do $m3925$
declare
  v_tables constant text[] := array['public.ai_suggestions', 'public.checkout_sessions',
    'public.credit_grants', 'public.signup_credit_grants', 'public.pif_exports'];
  v_privs constant text[] := array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
    'REFERENCES', 'TRIGGER', 'MAINTAIN'];
  -- Everything that must stay the same: every other table, sequence and column grant, the grants of
  -- other roles on the five tables, row-level security, policies and default privileges.
  v_rest constant text := $q$
    select md5(string_agg(x, E'\n' order by x)) from (
      select concat_ws('|', 'object', c.oid, a.grantor, a.grantee, a.privilege_type, a.is_grantable) as x
        from pg_class c
        cross join lateral aclexplode(coalesce(c.relacl,
          acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner))) a
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
         and not (c.oid = any ($1) and a.grantee = 'service_role'::regrole)
      union all
      select concat_ws('|', 'column', t.attrelid, t.attnum, a.grantor, a.grantee, a.privilege_type, a.is_grantable)
        from pg_attribute t join pg_class c on c.oid = t.attrelid
        cross join lateral aclexplode(t.attacl) a
       where c.relnamespace = 'public'::regnamespace
         and not (c.oid = any ($1) and a.grantee = 'service_role'::regrole)
      union all
      select concat_ws('|', 'rls', c.oid, c.relrowsecurity, c.relforcerowsecurity)
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      union all
      select concat_ws('|', 'policy', p.polrelid, p.polname, p.polcmd, p.polpermissive, p.polroles::text,
                       pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
        from pg_policy p join pg_class c on c.oid = p.polrelid
       where c.relnamespace = 'public'::regnamespace
      union all
      select concat_ws('|', 'default', d.defaclrole, d.defaclnamespace, d.defaclobjtype, d.defaclacl::text)
        from pg_default_acl d
    ) s
  $q$;
  v_oids oid[];
  v_before text;
  v_after text;
  v_direct text;
  t text;
  p text;
begin
  -- Preconditions ------------------------------------------------------------------------------
  perform set_config('lock_timeout', '5s', true);
  if to_regclass('app.m3890_service_role_grants') is null
     or to_regclass('app.job_recovery_failures') is null then
    raise exception 'M3925_PRECONDITION: migrations 3890 and 3920 must be applied first';
  end if;
  foreach t in array v_tables loop
    if to_regclass(t) is null then
      raise exception 'M3925_PRECONDITION: table % does not exist', t;
    end if;
    if (select c.relowner <> 'postgres'::regrole or not c.relrowsecurity
          from pg_class c where c.oid = to_regclass(t)) then
      raise exception 'M3925_PRECONDITION: table % is not owned by postgres or has no row-level security', t;
    end if;
    v_oids := v_oids || to_regclass(t)::oid;
  end loop;
  execute v_rest into v_before using v_oids;

  -- The change ---------------------------------------------------------------------------------
  revoke all on public.ai_suggestions, public.checkout_sessions, public.credit_grants,
                public.signup_credit_grants, public.pif_exports from service_role;
  grant select on public.pif_exports to service_role;

  -- Postconditions: effective rights, then direct grants, then everything else --------------------
  foreach t in array v_tables loop
    foreach p in array v_privs loop
      if has_table_privilege('service_role', t, p) is distinct from (t = 'public.pif_exports' and p = 'SELECT') then
        raise exception 'M3925_POSTCONDITION: unexpected effective % for service_role on %', p, t;
      end if;
      if has_table_privilege('service_role', t, p || ' WITH GRANT OPTION') then
        raise exception 'M3925_POSTCONDITION: service_role may pass on % on %', p, t;
      end if;
      if has_table_privilege('anon', t, p) then
        raise exception 'M3925_POSTCONDITION: anon holds % on %', p, t;
      end if;
      if has_table_privilege('authenticated', t, p) is distinct from (p = 'SELECT') then
        raise exception 'M3925_POSTCONDITION: unexpected effective % for authenticated on %', p, t;
      end if;
    end loop;
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] loop
      if has_any_column_privilege('service_role', t, p)
           is distinct from (t = 'public.pif_exports' and p = 'SELECT') then
        raise exception 'M3925_POSTCONDITION: unexpected column % for service_role on %', p, t;
      end if;
    end loop;
  end loop;

  select string_agg(format('%s:%s:%s', c.relname, a.privilege_type, a.is_grantable), ',' order by c.relname)
    into v_direct
    from pg_class c cross join lateral aclexplode(c.relacl) a
   where c.oid = any (v_oids) and a.grantee = 'service_role'::regrole;
  if v_direct is distinct from 'pif_exports:SELECT:f' then
    raise exception 'M3925_POSTCONDITION: direct grants are %', coalesce(v_direct, 'none');
  end if;
  if exists (select 1 from pg_class c cross join lateral aclexplode(c.relacl) a
              where c.oid = any (v_oids) and a.grantee = 0) then
    raise exception 'M3925_POSTCONDITION: PUBLIC holds a grant on one of the five tables';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = 'service_role'::regrole) then
    raise exception 'M3925_POSTCONDITION: service_role is a member of another role';
  end if;

  execute v_rest into v_after using v_oids;
  if v_after is distinct from v_before then
    raise exception 'M3925_POSTCONDITION: something outside the approved scope changed';
  end if;
end $m3925$;
