-- PIF Studio — Migration 10 (Milestone 2): optimistic concurrency, PIF record set-up,
-- membership audit, storage quota and the draft completeness rules.
-- docs/database/schema.md §11 (Milestone 2 changes).

-- ---------------------------------------------------------------------------
-- 1. Optimistic concurrency (autosave must never silently overwrite newer changes)
-- ---------------------------------------------------------------------------
-- A customer write (role `authenticated`) must send revision = the revision it read + 1. A stale
-- or blind write (revision unchanged, or based on an older read) fails with CONFLICT. Writes made
-- by the server's own SECURITY DEFINER functions bump the revision automatically.
-- SECURITY INVOKER on purpose: current_user must be the caller, not the function owner.
create or replace function app.enforce_revision() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if new.revision is distinct from old.revision + 1 then
      raise exception 'CONFLICT: changed by someone else since it was loaded (current revision %)', old.revision
        using errcode = 'P0001';
    end if;
  else
    new.revision := old.revision + 1;
  end if;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['organisations', 'responsible_persons', 'products', 'product_formulations',
                           'pif_sections'] loop
    execute format('alter table public.%I add column revision integer not null default 0 check (revision >= 0)', t);
    execute format('create trigger %I_revision before update on public.%I
                      for each row execute function app.enforce_revision()', t, t);
  end loop;
end;
$$;
grant update (revision) on public.organisations, public.responsible_persons, public.products,
  public.product_formulations to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Storage quota: configuration, not a hardcoded commercial limit (D3)
-- ---------------------------------------------------------------------------
-- The platform default comes from server configuration (STORAGE_QUOTA_DEFAULT_BYTES, a
-- placeholder until D3 is decided). The column is now only an optional per-organisation
-- override set by an administrator. Usage is computed, never stored.
alter table public.organisations alter column storage_quota_bytes drop not null;
alter table public.organisations alter column storage_quota_bytes drop default;
update public.organisations set storage_quota_bytes = null;
alter table public.organisations drop column storage_used_bytes;

create or replace function app.storage_used_bytes(p_org uuid) returns bigint
language sql stable security definer set search_path = ''
as $$
  select coalesce(sum(size_bytes), 0)::bigint from public.pif_documents
   where organisation_id = p_org and kind <> 'generated_pif';
$$;


-- Change history ignores bookkeeping columns (revision counter, autosave timestamp), so an
-- autosave records only the fields that actually changed.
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

-- ---------------------------------------------------------------------------
-- 3. Membership audit (role changes are security events)
-- ---------------------------------------------------------------------------
create or replace function app.audit_membership() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_type public.actor_type := case when auth.uid() is null then 'system' else 'user' end;
begin
  if not exists (select 1 from public.organisations where id = v_org) then
    return null; -- organisation deleted in the same statement
  end if;
  if tg_op = 'INSERT' then
    perform app.audit(v_org, auth.uid(), v_type,
      'member.added', 'organisation_members', new.user_id::text, jsonb_build_object('role', new.role));
  elsif tg_op = 'UPDATE' and new.role is distinct from old.role then
    perform app.audit(v_org, auth.uid(), v_type,
      'member.role_changed', 'organisation_members', new.user_id::text,
      jsonb_build_object('from', old.role, 'to', new.role));
  elsif tg_op = 'DELETE' then
    perform app.audit(v_org, auth.uid(), v_type,
      'member.removed', 'organisation_members', old.user_id::text, jsonb_build_object('role', old.role));
  end if;
  return null;
end;
$$;
create trigger organisation_members_audit after insert or update or delete on public.organisation_members
  for each row execute function app.audit_membership();
create trigger organisation_members_change_history after insert or update or delete on public.organisation_members
  for each row execute function app.record_change();
create trigger organisations_change_history after update on public.organisations
  for each row execute function app.record_change();

-- ---------------------------------------------------------------------------
-- 4. PIF records: profile check, sections created by the database
-- ---------------------------------------------------------------------------
create or replace function app.prepare_pif_record() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  p public.regulatory_profiles;
begin
  select * into p from public.regulatory_profiles where id = new.regulatory_profile_id;
  if not found or p.market <> new.market or p.status = 'retired' then
    raise exception 'INVALID_PROFILE: the regulatory profile does not match the market' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger pif_records_prepare before insert on public.pif_records
  for each row execute function app.prepare_pif_record();

-- Seven sections, step 1 pre-filled from the product record.
create or replace function app.create_pif_sections() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  pr public.products;
begin
  select * into pr from public.products where id = new.product_id;
  insert into public.pif_sections (organisation_id, pif_record_id, step, data, updated_by)
  select new.organisation_id, new.id, s,
         case s
           when 1 then jsonb_strip_nulls(jsonb_build_object(
             'name', pr.name, 'brand', pr.brand, 'category', pr.category, 'product_type', pr.product_type,
             'intended_purpose', pr.intended_purpose, 'description', pr.description))
           when 2 then jsonb_strip_nulls(jsonb_build_object('responsible_person_id', new.responsible_person_id))
           when 3 then jsonb_strip_nulls(jsonb_build_object('formulation_id', new.formulation_id))
           else '{}'::jsonb
         end,
         auth.uid()
    from generate_series(1, 7) s;
  return null;
end;
$$;
create trigger pif_records_sections after insert on public.pif_records
  for each row execute function app.create_pif_sections();

-- Wizard sections: bounded size; the Responsible Person (step 2) and formulation (step 3) chosen
-- in a section are mirrored onto the record, validated against the record's own product.
alter table public.pif_sections add constraint pif_sections_data_size check (octet_length(data::text) <= 200000);

create or replace function app.stamp_section() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;
create trigger pif_sections_stamp before update on public.pif_sections
  for each row execute function app.stamp_section();

create or replace function app.sync_section_to_record() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_rp uuid;
  v_form uuid;
  v_product uuid;
begin
  begin
    v_rp := nullif(new.data ->> 'responsible_person_id', '')::uuid;
    v_form := nullif(new.data ->> 'formulation_id', '')::uuid;
  exception when invalid_text_representation then
    raise exception 'INVALID_REFERENCE: not a valid identifier' using errcode = 'P0001';
  end;
  if new.step = 2 then
    if v_rp is not null and not exists (
         select 1 from public.responsible_persons
          where id = v_rp and organisation_id = new.organisation_id and archived_at is null) then
      raise exception 'INVALID_REFERENCE: Responsible Person not found' using errcode = 'P0001';
    end if;
    update public.pif_records set responsible_person_id = v_rp, last_autosaved_at = now()
     where id = new.pif_record_id and organisation_id = new.organisation_id;
  elsif new.step = 3 then
    select product_id into v_product from public.pif_records where id = new.pif_record_id;
    if v_form is not null and not exists (
         select 1 from public.product_formulations
          where id = v_form and organisation_id = new.organisation_id and product_id = v_product) then
      raise exception 'INVALID_REFERENCE: formulation does not belong to this product' using errcode = 'P0001';
    end if;
    update public.pif_records set formulation_id = v_form, last_autosaved_at = now()
     where id = new.pif_record_id and organisation_id = new.organisation_id;
  else
    update public.pif_records set last_autosaved_at = now()
     where id = new.pif_record_id and organisation_id = new.organisation_id;
  end if;
  return null;
end;
$$;
create trigger pif_sections_sync after update on public.pif_sections
  for each row execute function app.sync_section_to_record();

-- Sections are created and kept by the database; customers edit data, completion and revision.
revoke insert, update, delete on public.pif_sections from authenticated;
grant update (data, completed, revision) on public.pif_sections to authenticated;
-- Record links are set through the sections (validated above); customers only move between steps.
revoke update on public.pif_records from authenticated;
grant update (current_step) on public.pif_records to authenticated;

-- Ingredients are written only through save_formulation_ingredients (revision-checked, atomic).
revoke insert, update, delete on public.ingredients from authenticated;
-- Formulations are created through create_formulation (numbering, optional copy).
revoke insert on public.product_formulations from authenticated;

-- ---------------------------------------------------------------------------
-- 5. Formulation functions (service role only; caller's role checked inside)
-- ---------------------------------------------------------------------------
create or replace function public.create_formulation(
  p_org uuid, p_actor uuid, p_product uuid, p_label text, p_copy_from uuid default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_no integer;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform 1 from public.products where id = p_product and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: product' using errcode = 'P0002';
  end if;
  if p_copy_from is not null and not exists (
       select 1 from public.product_formulations
        where id = p_copy_from and organisation_id = p_org and product_id = p_product) then
    raise exception 'NOT_FOUND: formulation to copy' using errcode = 'P0002';
  end if;
  select coalesce(max(version_no), 0) + 1 into v_no from public.product_formulations where product_id = p_product;
  insert into public.product_formulations (organisation_id, product_id, version_no, version_label)
  values (p_org, p_product, v_no, nullif(left(trim(coalesce(p_label, '')), 50), ''))
  returning id into v_id;
  if p_copy_from is not null then
    insert into public.ingredients (organisation_id, formulation_id, position, trade_name, inci_name, cas_no,
      concentration_value, concentration_unit, concentration_original, function, supplier_name)
    select p_org, v_id, position, trade_name, inci_name, cas_no, concentration_value, concentration_unit,
           concentration_original, function, supplier_name
      from public.ingredients where formulation_id = p_copy_from order by position;
  end if;
  return v_id;
end;
$$;

-- Saves the whole ingredient list of a draft formulation atomically. p_items is the complete
-- list in order; rows with an "id" are updated, rows without are inserted, missing rows deleted.
-- Fails with CONFLICT if the formulation changed since p_expected_revision was read.
create or replace function public.save_formulation_ingredients(
  p_org uuid, p_actor uuid, p_formulation uuid, p_expected_revision integer, p_items jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  f public.product_formulations;
  v_item jsonb;
  v_pos integer := 0;
  v_keep uuid[] := '{}';
  v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 300 then
    raise exception 'INVALID_INPUT: ingredients must be a list of at most 300 items' using errcode = 'P0001';
  end if;
  select * into f from public.product_formulations where id = p_formulation and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: formulation' using errcode = 'P0002';
  end if;
  if f.revision <> p_expected_revision then
    raise exception 'CONFLICT: changed by someone else since it was loaded (current revision %)', f.revision
      using errcode = 'P0001';
  end if;
  -- Identify rows to keep first, so a removed row is deleted before positions are rewritten.
  select coalesce(array_agg((e ->> 'id')::uuid), '{}') into v_keep
    from jsonb_array_elements(p_items) e where nullif(e ->> 'id', '') is not null;
  delete from public.ingredients where formulation_id = p_formulation and not (id = any (v_keep));
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_id := nullif(v_item ->> 'id', '')::uuid;
    if v_id is null then
      insert into public.ingredients (organisation_id, formulation_id, position, trade_name, inci_name, cas_no,
        concentration_value, concentration_unit, concentration_original, function, supplier_name)
      values (p_org, p_formulation, v_pos, v_item ->> 'trade_name', v_item ->> 'inci_name', v_item ->> 'cas_no',
        (v_item ->> 'concentration_value')::numeric, coalesce(v_item ->> 'concentration_unit', '%'),
        v_item ->> 'concentration_original', v_item ->> 'function', v_item ->> 'supplier_name');
    else
      update public.ingredients set position = v_pos, trade_name = v_item ->> 'trade_name',
             inci_name = v_item ->> 'inci_name', cas_no = v_item ->> 'cas_no',
             concentration_value = (v_item ->> 'concentration_value')::numeric,
             concentration_unit = coalesce(v_item ->> 'concentration_unit', '%'),
             concentration_original = v_item ->> 'concentration_original',
             function = v_item ->> 'function', supplier_name = v_item ->> 'supplier_name'
       where id = v_id and formulation_id = p_formulation
         and (position, trade_name, inci_name, cas_no, concentration_value, concentration_unit,
              concentration_original, function, supplier_name)
             is distinct from
             (v_pos, v_item ->> 'trade_name', v_item ->> 'inci_name', v_item ->> 'cas_no',
              (v_item ->> 'concentration_value')::numeric, coalesce(v_item ->> 'concentration_unit', '%'),
              v_item ->> 'concentration_original', v_item ->> 'function', v_item ->> 'supplier_name');
      if not found and not exists (select 1 from public.ingredients where id = v_id and formulation_id = p_formulation) then
        raise exception 'NOT_FOUND: ingredient' using errcode = 'P0002';
      end if;
    end if;
    v_pos := v_pos + 1;
  end loop;
  update public.product_formulations set updated_at = now() where id = p_formulation
  returning revision into f.revision;
  return f.revision;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Completeness results (deterministic checker runs on the server, lib/regulatory/completeness)
-- ---------------------------------------------------------------------------
create or replace function public.record_completeness(
  p_org uuid, p_record uuid, p_rules_version text, p_supplied boolean, p_results jsonb
) returns public.documentation_status
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
  v_status public.documentation_status;
begin
  select * into r from public.pif_records where id = p_record and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  -- "All required documentation supplied" is presence only, and impossible without a declared CPSR.
  v_status := case when p_supplied and r.cpsr_status = 'uploaded_declared_signed'
                   then 'documentation_supplied' else 'incomplete' end;
  delete from public.validation_results where pif_record_id = p_record and pif_version_id is null;
  insert into public.validation_results (organisation_id, pif_record_id, rule_id, rule_code, severity, outcome,
                                         message, evidence_refs)
  select p_org, p_record, ru.id, x ->> 'code', (x ->> 'severity')::public.rule_severity,
         (x ->> 'outcome')::public.validation_outcome, left(x ->> 'message', 500),
         coalesce(x -> 'evidence', '[]'::jsonb)
    from jsonb_array_elements(p_results) x
    left join public.regulatory_rules ru on ru.profile_id = r.regulatory_profile_id and ru.code = x ->> 'code';
  if r.documentation_status is distinct from v_status then
    update public.pif_records set documentation_status = v_status where id = p_record;
  end if;
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Draft regulatory rules v1 (presence only; status draft until qualified review, D13)
-- ---------------------------------------------------------------------------
-- These rules check that information and documents are PRESENT. They do not assess content,
-- safety or compliance. Wording follows docs/compliance/regulatory-risks.md §4.
with rules (code, section, severity, rule_type, params, guidance) as (values
  ('PRODUCT.NAME', 'product', 'blocking', 'field_present', '{"step":1,"path":"name"}', 'Enter the product name.'),
  ('PRODUCT.CATEGORY', 'product', 'blocking', 'field_present', '{"step":1,"path":"category"}', 'Enter the product category.'),
  ('PRODUCT.INTENDED_PURPOSE', 'product', 'blocking', 'field_present', '{"step":1,"path":"intended_purpose"}', 'Describe the intended purpose and how the product is used.'),
  ('PRODUCT.DESCRIPTION', 'product', 'warning', 'field_present', '{"step":1,"path":"description"}', 'Add a product description.'),
  ('BUSINESS.RESPONSIBLE_PERSON', 'business', 'blocking', 'custom', '{"check":"responsible_person_complete"}', 'Choose the Responsible Person and make sure their name, address and country are entered.'),
  ('BUSINESS.MANUFACTURER', 'business', 'blocking', 'field_present', '{"step":2,"path":"manufacturer_name"}', 'Enter the manufacturer.'),
  ('BUSINESS.NOTIFICATION', 'business', 'info', 'field_present', '{"step":2,"path":"notification_reference"}', 'Record the product notification reference when you have one.'),
  ('FORMULATION.INGREDIENTS', 'formulation', 'blocking', 'custom', '{"check":"formulation_has_ingredients"}', 'Choose a formulation with at least one ingredient (INCI name).'),
  ('FORMULATION.CONCENTRATIONS', 'formulation', 'warning', 'custom', '{"check":"ingredient_concentrations"}', 'Enter a concentration for every ingredient.'),
  ('MANUFACTURING.METHOD', 'manufacturing', 'blocking', 'field_present', '{"step":4,"path":"method"}', 'Describe the method of manufacture.'),
  ('MANUFACTURING.GMP_STATEMENT', 'manufacturing', 'blocking', 'field_present', '{"step":4,"path":"gmp_statement"}', 'Enter a statement on Good Manufacturing Practice.'),
  ('MANUFACTURING.GMP_EVIDENCE', 'manufacturing', 'warning', 'document_present', '{"kind":"gmp"}', 'Upload supporting GMP evidence if you have it.'),
  ('SAFETY.CPSR', 'safety', 'blocking', 'custom', '{"check":"cpsr_declared"}', 'Upload the Cosmetic Product Safety Report prepared by a qualified safety assessor and confirm the declaration. The platform records that it is present; it does not review its content.'),
  ('SAFETY.STABILITY', 'safety', 'warning', 'document_present', '{"kind":"stability"}', 'Upload stability data if it is held separately from the CPSR.'),
  ('SAFETY.MICRO', 'safety', 'warning', 'document_present', '{"kind":"micro"}', 'Upload microbiological data if it is held separately from the CPSR.'),
  ('SAFETY.PACKAGING', 'safety', 'warning', 'document_present', '{"kind":"packaging"}', 'Upload packaging compatibility information if it is held separately from the CPSR.'),
  ('CLAIMS.EVIDENCE', 'claims', 'blocking', 'custom', '{"check":"claims_evidence_if_claims"}', 'If you make claims, upload the evidence for them.'),
  ('CLAIMS.ANIMAL_TESTING', 'claims', 'blocking', 'field_present', '{"step":6,"path":"animal_testing_statement"}', 'Enter the information on animal testing.')
)
insert into public.regulatory_rules (profile_id, code, section, severity, rule_type, params, guidance_md)
select p.id, r.code, r.section, r.severity::public.rule_severity, r.rule_type::public.rule_type, r.params::jsonb,
       r.guidance
  from public.regulatory_profiles p cross join rules r
 where p.version = 1
on conflict (profile_id, code) do nothing;

-- ---------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------
revoke all on function public.create_formulation(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.save_formulation_ingredients(uuid, uuid, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.record_completeness(uuid, uuid, text, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.create_formulation(uuid, uuid, uuid, text, uuid) to service_role;
grant execute on function public.save_formulation_ingredients(uuid, uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.record_completeness(uuid, uuid, text, boolean, jsonb) to service_role;
revoke all on all functions in schema app from public;
grant execute on function app.has_org_role(uuid, public.member_role) to authenticated, service_role;
grant execute on function app.shares_org_with(uuid) to authenticated;
grant execute on function app.now() to authenticated, service_role;
