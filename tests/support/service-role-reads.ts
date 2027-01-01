/**
 * Shared by the tests of migration 20261224003925: the five tables, and read-only queries that describe who holds
 * which right. LOCAL databases only.
 */
import { readFileSync } from 'node:fs';

export const NAME = '20261224003925_service_role_explicit_reads';
export const MIGRATION = readFileSync(`supabase/migrations/${NAME}.sql`, 'utf8');
export const ROLLBACK = readFileSync(`supabase/rollback/${NAME}.down.sql`, 'utf8');
/** Reached through SECURITY DEFINER functions only. */
export const CLOSED = ['ai_suggestions', 'checkout_sessions', 'credit_grants', 'signup_credit_grants'];
export const EXPORTS = 'pif_exports';
export const FIVE = [...CLOSED, EXPORTS];

const five = `array[${FIVE.map((t) => `'public.${t}'::regclass::oid`).join(', ')}]`;

/** service_role on the five tables: effective rights, direct grants (* = may pass on) and columns with own grants. */
export const SERVICE_RIGHTS = `
  select c.relname as "table",
         (select coalesce(string_agg(p, ',' order by p), '') from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE',
           'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p where has_table_privilege('service_role', c.oid, p))
           as effective,
         (select coalesce(string_agg(a.privilege_type || case when a.is_grantable then '*' else '' end, ','
           order by a.privilege_type), '') from aclexplode(c.relacl) a where a.grantee = 'service_role'::regrole)
           as direct,
         (select count(*)::int from pg_attribute t where t.attrelid = c.oid and t.attacl is not null) as column_grants,
         (select coalesce(string_agg(p, ',' order by p), '') from unnest(array['SELECT', 'INSERT', 'UPDATE',
           'REFERENCES']) p where has_any_column_privilege('service_role', c.oid, p)) as any_column
    from pg_class c where c.oid = any (${five}) order by 1`;

const row = (direct: string, table: string) => ({
  table,
  effective: direct,
  direct,
  column_grants: 0,
  any_column: direct
    .split(',')
    .filter((p) => p === 'REFERENCES' || p === 'SELECT')
    .join(','),
});
const sorted = (rows: ReturnType<typeof row>[]) => rows.sort((a, b) => (a.table < b.table ? -1 : 1));
/** After 3925. */
export const AFTER = sorted([...CLOSED.map((t) => row('', t)), row('SELECT', EXPORTS)]);
/** Before 3925 on a project with automatic grants (the ordinary local stack). */
export const LOCAL_BEFORE = sorted(FIVE.map((t) => row('MAINTAIN,REFERENCES,SELECT,TRIGGER', t)));
/** Before 3925 on a project without automatic grants (staging). */
export const STAGING_BEFORE = sorted(FIVE.map((t) => row('MAINTAIN,REFERENCES,TRIGGER', t)));

/**
 * Everything 3925 must leave alone, one line each: grants on every other relation and column, and of every other role
 * on the five tables; owners; row-level security; policies; triggers; functions with their owner, security mode and
 * grants; default privileges; role memberships.
 */
export const REST = `
  select x from (
    select format('object %s %s %s %s %s', c.oid::regclass, a.grantor::regrole, a.grantee::regrole, a.privilege_type,
                  a.is_grantable) as x
      from pg_class c cross join lateral aclexplode(coalesce(c.relacl,
             acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner))) a
     where c.relnamespace in ('public'::regnamespace, 'app'::regnamespace) and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
       and not (c.oid = any (${five}) and a.grantee = 'service_role'::regrole)
    union all
    select format('column %s.%s %s', t.attrelid::regclass, t.attname, t.attacl)
      from pg_attribute t join pg_class c on c.oid = t.attrelid
     where c.relnamespace in ('public'::regnamespace, 'app'::regnamespace) and t.attacl is not null
    union all
    select format('table %s %s rls=%s force=%s', c.oid::regclass, c.relowner::regrole, c.relrowsecurity,
                  c.relforcerowsecurity)
      from pg_class c
     where c.relnamespace in ('public'::regnamespace, 'app'::regnamespace) and c.relkind in ('r', 'p', 'v', 'm', 'S')
    union all
    select format('policy %s %s %s %s %s using=%s check=%s', p.polrelid::regclass, p.polname, p.polcmd, p.polpermissive,
                  p.polroles::regrole[], pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
      from pg_policy p
    union all
    select format('trigger %s %s', pg_get_triggerdef(t.oid), t.tgenabled) from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
     where c.relnamespace in ('public'::regnamespace, 'app'::regnamespace) and not t.tgisinternal
    union all
    select format('function %s %s definer=%s %s %s', p.oid::regprocedure, p.proowner::regrole, p.prosecdef, p.proacl,
                  md5(p.prosrc))
      from pg_proc p where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
    union all
    select format('schema %s %s', n.nspname, n.nspacl) from pg_namespace n where n.nspname in ('public', 'app')
    union all
    select format('default %s %s %s %s', d.defaclrole::regrole, d.defaclnamespace, d.defaclobjtype, d.defaclacl)
      from pg_default_acl d
    union all
    select format('member %s of %s', m.member::regrole, m.roleid::regrole) from pg_auth_members m
  ) s order by x collate "C"`;
