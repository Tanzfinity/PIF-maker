-- Rollback of 20270101003975_owner_only_admins_and_history_actor. DEVELOPMENT ONLY.
--
-- Administrators can make administrators again, and changes through server functions are recorded
-- without a person again. No row changes.
--
-- Guard: refuses unless the transaction states that this is a development database:
--   select set_config('pif.allow_pre_3975_rollback', 'development', true);

do $$
begin
  if position('app.verified_actor' in pg_get_functiondef('app.require_role(uuid, uuid, public.member_role)'::regprocedure)) = 0 then
    raise exception 'M3975_ROLLBACK: migration 20270101003975 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3975_rollback', true), '') <> 'development' then
    raise exception 'M3975_ROLLBACK_REFUSED: in a development database only, set pif.allow_pre_3975_rollback '
      'to development in this transaction.';
  end if;
end $$;

alter policy members_update on public.organisation_members
  using (app.has_org_role(organisation_id, 'admin')
         and (role <> 'owner' or app.has_org_role(organisation_id, 'owner')))
  with check (app.has_org_role(organisation_id, 'admin')
              and (role <> 'owner' or app.has_org_role(organisation_id, 'owner')));

create or replace function app.require_role(p_org uuid, p_user uuid, p_min_role public.member_role)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_user is null or coalesce(app.member_role(p_org, p_user) >= p_min_role, false) is not true then
    raise exception 'FORBIDDEN: actor lacks role % in organisation', p_min_role using errcode = '42501';
  end if;
end;
$$;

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
     coalesce(v_fields, '{}'), v_old_changed, v_new_changed, auth.uid());
  return null;
end;
$$;
