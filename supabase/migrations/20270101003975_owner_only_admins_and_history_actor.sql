-- Migration 20270101003975: two small corrections. Independent of migration 3930.
--
-- 1. Only an owner makes someone an administrator. Migration 3970 already applies this to
--    invitations; members_update (migration 0500) still let an administrator promote a member.
--    Unchanged: an administrator manages viewers and editors, may give another administrator a lower
--    role and may remove one; only owners touch owners.
-- 2. Change history names the person for changes made through server functions. Those run without a
--    customer session (auth.uid() is null), so formula and ingredient changes were recorded without a
--    person. app.require_role has just verified that person's membership; it now keeps the identity for
--    the rest of the transaction, and app.record_change uses it when there is no session. A signed-in
--    customer is always recorded as themselves. Rows already written stay as they are (append-only).
--
-- No table or row changes. One transaction.

do $$
begin
  if to_regprocedure('app.require_role(uuid, uuid, public.member_role)') is null
     or to_regprocedure('app.record_change()') is null
     or not exists (select 1 from pg_policies where schemaname = 'public'
                     and tablename = 'organisation_members' and policyname = 'members_update') then
    raise exception 'M3975_PRECONDITION: migrations 0200, 0500 and 1000 must be applied first';
  end if;
end $$;

alter policy members_update on public.organisation_members
  using (app.has_org_role(organisation_id, 'admin')
         and (role <> 'owner' or app.has_org_role(organisation_id, 'owner')))
  with check (app.has_org_role(organisation_id, 'admin')
              and (role in ('viewer', 'editor') or app.has_org_role(organisation_id, 'owner')));

create or replace function app.require_role(p_org uuid, p_user uuid, p_min_role public.member_role)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_user is null or coalesce(app.member_role(p_org, p_user) >= p_min_role, false) is not true then
    raise exception 'FORBIDDEN: actor lacks role % in organisation', p_min_role using errcode = '42501';
  end if;
  perform set_config('app.verified_actor', p_org || ' ' || p_user, true);
end;
$$;

-- As migration 1000, except for the actor.
create or replace function app.record_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'updated_at' - 'created_at' - 'revision' - 'last_autosaved_at' end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'updated_at' - 'created_at' - 'revision' - 'last_autosaved_at' end;
  v_fields text[];
  v_old_changed jsonb;
  v_new_changed jsonb;
  v_org uuid := coalesce((v_new ->> 'organisation_id')::uuid, (v_old ->> 'organisation_id')::uuid);
  v_verified text := coalesce(current_setting('app.verified_actor', true), '');
begin
  if tg_op = 'UPDATE' then
    select array_agg(key order by key),
           jsonb_object_agg(key, v_old -> key),
           jsonb_object_agg(key, v_new -> key)
      into v_fields, v_old_changed, v_new_changed
    from jsonb_object_keys(v_new) as key
    where (v_old -> key) is distinct from (v_new -> key);
    if v_fields is null then
      return null; -- no material column changed (e.g. only updated_at)
    end if;
  elsif tg_op = 'INSERT' then
    v_new_changed := v_new;
    select array_agg(k order by k) into v_fields from jsonb_object_keys(v_new) k;
  else
    v_old_changed := v_old;
    select array_agg(k order by k) into v_fields from jsonb_object_keys(v_old) k;
  end if;

  -- Skip rows whose organisation was deleted in the same statement (cascade).
  if not exists (select 1 from public.organisations where id = v_org) then
    return null;
  end if;

  insert into public.change_history
    (organisation_id, table_name, row_id, operation, changed_fields, old_values, new_values, actor_user_id)
  values
    (v_org, tg_table_name, coalesce((v_new ->> 'id')::uuid, (v_old ->> 'id')::uuid), lower(tg_op),
     coalesce(v_fields, '{}'), v_old_changed, v_new_changed,
     -- The verified person counts only for the organisation they were checked in.
     coalesce(auth.uid(),
              case when split_part(v_verified, ' ', 1) = v_org::text then split_part(v_verified, ' ', 2)::uuid end));
  return null;
end;
$$;
