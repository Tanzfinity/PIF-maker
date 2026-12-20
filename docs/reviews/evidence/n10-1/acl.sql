\pset footer off
select p.oid::regprocedure as fn, p.prosecdef as definer, p.proconfig as cfg,
  has_function_privilege('anon', p.oid, 'execute') anon,
  has_function_privilege('authenticated', p.oid, 'execute') authn,
  has_function_privilege('service_role', p.oid, 'execute') svc,
  p.proacl
from pg_proc p
where (p.pronamespace = 'public'::regnamespace and p.proname in ('admin_adjust_credits','cancel_job','requeue_job','resolve_subscription_change','resolve_stalled_plan_change'))
   or (p.pronamespace = 'app'::regnamespace and (p.proname like '%\_impl' or p.proname like '%platform_admin%' or p.proname in ('record_privileged_call','sha256_hex')))
order by 1::text;
select c.relname, r.rolname,
  has_table_privilege(r.rolname, c.oid, 'SELECT') sel, has_table_privilege(r.rolname, c.oid, 'INSERT') ins,
  has_table_privilege(r.rolname, c.oid, 'UPDATE') upd, has_table_privilege(r.rolname, c.oid, 'DELETE') del,
  has_table_privilege(r.rolname, c.oid, 'TRUNCATE') trn, has_table_privilege(r.rolname, c.oid, 'REFERENCES') ref,
  has_table_privilege(r.rolname, c.oid, 'TRIGGER') trg
from pg_class c cross join (values ('anon'),('authenticated'),('service_role')) r(rolname)
where c.oid in ('public.platform_admins'::regclass, 'public.platform_admin_changes'::regclass) order by 1,2;
select relname, relacl from pg_class where oid in ('public.platform_admins'::regclass,'public.platform_admin_changes'::regclass);
-- every function executable by an API role in schemas exposed or reachable
select p.oid::regprocedure fn, has_function_privilege('anon',p.oid,'execute') anon, has_function_privilege('authenticated',p.oid,'execute') authn
from pg_proc p where p.pronamespace in ('public'::regnamespace,'app'::regnamespace)
 and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute')) order by 1::text;
