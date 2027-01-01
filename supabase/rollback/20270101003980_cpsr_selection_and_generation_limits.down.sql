-- Rollback of 20270101003980_cpsr_selection_and_generation_limits. DEVELOPMENT ONLY.
--
-- Restores the two functions of migration 3930 word for word and drops what 3980 created. A withheld
-- CPSR makes the earlier one count again. Declarations that were cleared stay cleared.
--
-- Guard: refuses unless the transaction states that this is a development database:
--   select set_config('pif.allow_pre_3980_rollback', 'development', true);
--
-- Roll this back before 20261225003930.

do $$
begin
  if to_regclass('app.cpsr_formula_declarations') is null then
    raise exception 'M3980_ROLLBACK: migration 20270101003980 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3980_rollback', true), '') <> 'development' then
    raise exception 'M3980_ROLLBACK_REFUSED: in a development database only, set pif.allow_pre_3980_rollback '
      'to development in this transaction.';
  end if;
end $$;

drop trigger generation_jobs_attempt_limit on public.generation_jobs;
drop trigger pif_records_keep_declared on public.pif_records;
drop trigger pif_records_cpsr_formula on public.pif_records;
drop trigger product_formulations_cpsr_formula on public.product_formulations;
drop trigger pif_documents_cpsr_recheck on public.pif_documents;
drop trigger pif_documents_cpsr_formula on public.pif_documents;
drop function public.generation_switched_on();
drop function app.limit_generation_attempts();
drop function app.keep_cpsr_declared();
drop function app.on_formula_change();
drop function app.check_cpsr_formula(uuid);
drop function app.stamp_cpsr_formula();
drop function app.formula_fingerprint(uuid);
drop table app.cpsr_formula_declarations;

create or replace function app.current_cpsr(p_record uuid) returns public.pif_documents
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_cpsr public.pif_documents;
begin
  select d.* from public.pif_documents d
   where d.pif_record_id = p_record and d.kind = 'cpsr' and d.status = 'available'
     and d.deletion_requested_at is null
     and not exists (select 1 from public.pif_documents n
                      where n.supersedes_id = d.id and n.status = 'available' and n.deletion_requested_at is null)
   order by d.uploaded_at desc, d.id
   limit 1
    into v_cpsr;
  if not found then
    return null; -- as the SQL function did, and not a row of empty fields
  end if;
  return v_cpsr;
end;
$$;

create or replace function app.generation_ineligibility(
  r public.pif_records, p_snapshot jsonb, p_document_ids uuid[]
) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_checked timestamptz;
  v_changed timestamptz;
  v_cpsr public.pif_documents;
  v_profile public.regulatory_profiles;
  v_snapshot_docs uuid[];
  v_ids uuid[] := coalesce(p_document_ids, '{}');
begin
  select checked_at into v_checked from app.completeness_checks where pif_record_id = r.id;
  v_changed := greatest(
    r.updated_at,
    (select max(updated_at) from public.pif_sections where pif_record_id = r.id),
    (select updated_at from public.product_formulations where id = r.formulation_id),
    (select max(updated_at) from public.ingredients where formulation_id = r.formulation_id),
    (select updated_at from public.responsible_persons where id = r.responsible_person_id),
    (select max(updated_at) from public.pif_documents where pif_record_id = r.id and kind <> 'generated_pif'));
  if v_checked is null or v_checked < v_changed then
    return 'stale_completeness';
  end if;
  if r.documentation_status <> 'documentation_supplied' then
    return 'documentation_incomplete';
  end if;
  if r.cpsr_status <> 'uploaded_declared_signed' then
    return 'cpsr_not_declared';
  end if;
  v_cpsr := app.current_cpsr(r.id);
  if v_cpsr.id is null or not v_cpsr.cpsr_signed_declaration or not (v_cpsr.id = any (v_ids)) then
    return 'cpsr_not_included';
  end if;
  select * into v_profile from public.regulatory_profiles where id = r.regulatory_profile_id;
  if p_snapshot ->> 'market' is distinct from r.market::text
     or p_snapshot ->> 'regulatoryProfileId' is distinct from r.regulatory_profile_id::text
     or p_snapshot ->> 'regulatoryProfileVersion' is distinct from v_profile.version::text then
    return 'snapshot_mismatch';
  end if;
  select coalesce(array_agg(distinct e.v::uuid order by e.v::uuid), '{}'::uuid[]) into v_snapshot_docs
    from jsonb_array_elements_text(jsonb_path_query_array(p_snapshot, '$.documents[*].id')) as e(v);
  if v_snapshot_docs is distinct from
     (select coalesce(array_agg(distinct u.id order by u.id), '{}'::uuid[]) from unnest(v_ids) as u(id)) then
    return 'snapshot_mismatch';
  end if;
  -- (select v_ids) hides the number of ids from the planner, so that the plan can be kept. Same ids, same answer.
  if exists (select 1 from public.pif_documents d where d.id = any ((select v_ids)::uuid[])
              and (d.sha256 is null or d.deletion_requested_at is not null)) then
    return 'documents_unavailable';
  end if;
  return null;
end;
$$;

do $$
declare
  v_record uuid;
begin
  for v_record in select distinct pif_record_id from public.pif_documents
                   where kind = 'cpsr' and pif_record_id is not null order by 1 loop
    perform app.refresh_cpsr_status(v_record);
  end loop;
end $$;
