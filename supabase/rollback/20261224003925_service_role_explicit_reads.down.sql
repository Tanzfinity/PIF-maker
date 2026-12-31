-- Rollback of 20261224003925_service_role_explicit_reads. DEVELOPMENT ONLY.
--
-- Restores the LOCAL state before 3925: service_role holds SELECT, REFERENCES, TRIGGER and MAINTAIN
-- on the five tables. This re-opens direct reads of four tables. It does not recreate the state of a
-- project without automatic grants. Hosted projects are corrected by a new migration, never by this.
--
-- Guard: refuses unless the transaction states that this is a development database:
--   select set_config('pif.allow_pre_3925_rollback', 'development', true);
--
-- Roll this back before 20261220003890. It may run while 20261225003930 is applied.

do $rollback$
declare
  v_tables constant text[] := array['public.ai_suggestions', 'public.checkout_sessions',
    'public.credit_grants', 'public.signup_credit_grants', 'public.pif_exports'];
  v_privs constant text[] := array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
    'REFERENCES', 'TRIGGER', 'MAINTAIN'];
  v_direct text;
  t text;
  p text;
begin
  if coalesce(current_setting('pif.allow_pre_3925_rollback', true), '') <> 'development' then
    raise exception 'M3925_ROLLBACK_REFUSED: this rollback re-opens direct service_role reads. In a '
      'development database only, set pif.allow_pre_3925_rollback to development in this transaction.';
  end if;
  perform set_config('lock_timeout', '5s', true);

  foreach t in array v_tables loop
    if to_regclass(t) is null then
      raise exception 'M3925_ROLLBACK: table % does not exist', t;
    end if;
  end loop;

  -- Migration 3925 leaves no object behind, so its exact end state is what shows that it is applied.
  select string_agg(format('%s:%s:%s', c.relname, a.privilege_type, a.is_grantable), ','
                    order by c.relname, a.privilege_type)
    into v_direct
    from pg_class c cross join lateral aclexplode(c.relacl) a
   where c.oid in (select to_regclass(x)::oid from unnest(v_tables) x)
     and a.grantee = 'service_role'::regrole;
  if v_direct is distinct from 'pif_exports:SELECT:f' then
    raise exception 'M3925_ROLLBACK: the state of migration 20261224003925 was not found; direct grants are %',
      coalesce(v_direct, 'none');
  end if;
  -- The same through PUBLIC, a role or a single column.
  foreach t in array v_tables loop
    foreach p in array v_privs loop
      if has_table_privilege('service_role', t, p) is distinct from (t = 'public.pif_exports' and p = 'SELECT')
         or (p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             and has_any_column_privilege('service_role', t, p)
                 is distinct from (t = 'public.pif_exports' and p = 'SELECT')) then
        raise exception 'M3925_ROLLBACK: the state of migration 20261224003925 was not found; unexpected % on %', p, t;
      end if;
    end loop;
  end loop;

  grant select, references, trigger, maintain on
    public.ai_suggestions, public.checkout_sessions, public.credit_grants,
    public.signup_credit_grants, public.pif_exports to service_role;

  foreach t in array v_tables loop
    foreach p in array v_privs loop
      if has_table_privilege('service_role', t, p)
           is distinct from (p in ('SELECT', 'REFERENCES', 'TRIGGER', 'MAINTAIN')) then
        raise exception 'M3925_ROLLBACK_POSTCONDITION: unexpected % for service_role on %', p, t;
      end if;
      if has_table_privilege('service_role', t, p || ' WITH GRANT OPTION') then
        raise exception 'M3925_ROLLBACK_POSTCONDITION: service_role may pass on % on %', p, t;
      end if;
    end loop;
  end loop;
end $rollback$;
