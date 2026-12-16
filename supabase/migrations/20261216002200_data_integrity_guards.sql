-- Milestone 6, Stage 2A: data integrity and database privileges.
--   SEC-L3  append-only tables cannot be truncated; audit and history rows cannot be deleted or
--           changed through the API roles. Retention, when approved (D18), gets its own function.
--   SEC-L4  two owners demoting or removing each other at the same time can no longer leave an
--           organisation without an owner.
--   SEC-L5  new functions are no longer executable by PUBLIC by default; existing app functions
--           lose their PUBLIC grant.
--   PERF-L1 every foreign key has a supporting index.
-- No data is changed or deleted.

-- ---------------------------------------------------------------------------
-- SEC-L3: append-only records
-- ---------------------------------------------------------------------------
create or replace function app.reject_truncate() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'IMMUTABLE: TRUNCATE on %.% is not allowed', tg_table_schema, tg_table_name
    using errcode = 'P0001';
end;
$$;
revoke all on function app.reject_truncate() from public;

do $$
declare
  t text;
begin
  -- Ledger, audit, history, versions and the payment record. A statement trigger fires for every
  -- role, the table owner included.
  foreach t in array array['audit_logs', 'change_history', 'credit_transactions', 'pif_versions',
                           'payments', 'stripe_events'] loop
    execute format('create trigger %I before truncate on public.%I for each statement execute function app.reject_truncate()',
                   t || '_no_truncate', t);
  end loop;
end;
$$;

-- No API role needs TRUNCATE on any table (PostgREST cannot issue it; server code never does).
do $$
declare
  t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke truncate on public.%I from anon, authenticated, service_role', t);
  end loop;
end;
$$;
alter default privileges for role postgres in schema public revoke truncate on tables from anon, authenticated, service_role;

-- Audit and history rows are written only by SECURITY DEFINER functions and triggers (owner
-- postgres) and are never changed or deleted by the API roles. The ledger and versions already have
-- row triggers against UPDATE and DELETE; the grants are removed as a second line.
revoke update, delete on public.audit_logs, public.change_history, public.credit_transactions
  from anon, authenticated, service_role;
revoke delete on public.pif_versions from anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- SEC-L4: at least one owner, also under concurrency
-- ---------------------------------------------------------------------------
-- The check runs at commit (deferred constraint trigger). Locking the organisation row first makes
-- concurrent membership changes of one organisation check one after the other: the second sees the
-- first one's committed change and is refused if no owner would remain. FOR NO KEY UPDATE does not
-- block inserts that only reference the organisation.
create or replace function app.keep_one_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(old.organisation_id, new.organisation_id);
begin
  perform 1 from public.organisations where id = v_org for no key update;
  -- Skip when the whole organisation is being deleted (cascade).
  if not found then
    return null;
  end if;
  if not exists (
    select 1 from public.organisation_members where organisation_id = v_org and role = 'owner'
  ) then
    raise exception 'LAST_OWNER: an organisation must keep at least one owner' using errcode = 'P0001';
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- SEC-L5: no default EXECUTE for PUBLIC in schema app
-- ---------------------------------------------------------------------------
-- A schema-level default can only add privileges, so the PUBLIC grant is removed role-wide: new
-- functions created by postgres in any schema are executable only by roles granted explicitly
-- (schema public already grants service_role by default; every migration grants the rest by hand).
alter default privileges for role postgres revoke execute on functions from public;

do $$
declare
  f regprocedure;
begin
  -- Existing app functions still executable by PUBLIC (trigger functions and internal helpers).
  -- Roles that need one keep their explicit grant (e.g. ai_section_field_allowed in a CHECK).
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'app'
       and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- PERF-L1: indexes for every foreign key (deletes and joins on the referenced side)
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  v_name text;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conrelid, c.conname,
           (select string_agg(quote_ident(a.attname), ', ' order by k.n)
              from unnest(c.conkey) with ordinality k(att, n)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.att) as cols
      from pg_constraint c join pg_namespace n on n.oid = c.connamespace
     where c.contype = 'f' and n.nspname = 'public'
       and not exists (
         select 1 from pg_index i
          where i.indrelid = c.conrelid
            and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey
            and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] <@ c.conkey)
     order by 1, 3
  loop
    v_name := left(replace(r.conname, '_fkey', '') || '_fk_idx', 63);
    execute format('create index %I on %s (%s)', v_name, r.tbl, r.cols);
  end loop;
end;
$$;
