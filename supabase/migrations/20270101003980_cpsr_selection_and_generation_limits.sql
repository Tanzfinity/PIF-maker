-- Migration 20270101003980: release blockers before final generation (D37), database part.
--
-- 1. Which CPSR counts. Before: the newest available one that nothing available had replaced. So when a
--    newer CPSR was withheld after a failed integrity check, the earlier one counted again with its
--    earlier declaration, and a PIF could stay eligible on a report the customer had replaced. Now the
--    newest CPSR that was ever in use decides: if it is withheld, no CPSR counts until the customer
--    uploads one or asks for the withheld one to be deleted. Only the current CPSR can be in a new PIF.
-- 2. A declaration covers the formula it was made for. A change to an ingredient's name, concentration
--    or unit, an ingredient added or removed, or another formula version clears it, and the customer
--    confirms again. Supplier, function, notes and order do not. Never a charge.
-- 3. At most five attempts to generate the same version in 24 hours. Separate from the daily limit for
--    free generations, so that limit still never blocks a paid version. PROVISIONAL number.
-- 4. The worker can ask whether generation is switched on, so attempts that wait when it is switched
--    off end without a PDF and their credit is returned (lib/pdf/jobs.ts).
--
-- Needs migration 3930: two of its functions are replaced here. The switch itself is not changed.
-- No price, credit, ledger or job function changes. One transaction.

do $$
begin
  if to_regprocedure('app.next_credit_source(uuid)') is null then
    raise exception 'M3980_PRECONDITION: migration 3930 must be applied first';
  end if;
  if to_regclass('app.cpsr_formula_declarations') is not null then
    raise exception 'M3980_PRECONDITION: 3980 objects already present';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. The current CPSR
-- ---------------------------------------------------------------------------
-- storage_bucket = 'documents': it passed the scan and was in use. An upload that failed before that
-- never replaced anything. Mirrored by lib/pif/documents.ts.
create or replace function app.current_cpsr(p_record uuid) returns public.pif_documents
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_cpsr public.pif_documents;
begin
  select d.* from public.pif_documents d
   where d.pif_record_id = p_record and d.kind = 'cpsr' and d.status in ('available', 'integrity_failed')
     and d.storage_bucket = 'documents' and d.deletion_requested_at is null
     and not exists (select 1 from public.pif_documents n
                      where n.supersedes_id = d.id and n.status in ('available', 'integrity_failed')
                        and n.storage_bucket = 'documents' and n.deletion_requested_at is null)
   order by d.uploaded_at desc, d.id
   limit 1
    into v_cpsr;
  if not found or v_cpsr.status <> 'available' then
    return null;
  end if;
  return v_cpsr;
end;
$$;

-- As migration 3930, with one check added after the current CPSR.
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
  -- One CPSR per PIF: the current one. Another CPSR beside it would leave open which one the PIF relies on.
  if exists (select 1 from public.pif_documents d
              where d.pif_record_id = r.id and d.kind = 'cpsr' and d.id <> v_cpsr.id and d.id = any (v_ids)) then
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

-- ---------------------------------------------------------------------------
-- 2. The formula a CPSR declaration was made for
-- ---------------------------------------------------------------------------
-- A fingerprint, never the formula itself. Written by triggers only.
create table app.cpsr_formula_declarations (
  document_id uuid primary key references public.pif_documents (id) on delete cascade,
  formula_fingerprint text not null,
  declared_at timestamptz not null default now()
);
alter table app.cpsr_formula_declarations enable row level security;
revoke all on app.cpsr_formula_declarations from public, anon, authenticated, service_role;

create function app.formula_fingerprint(p_formulation uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select encode(extensions.digest(coalesce(string_agg(x.line, E'\n' order by x.line collate "C"), ''), 'sha256'), 'hex')
    from (select jsonb_build_array(
                   btrim(regexp_replace(lower(normalize(coalesce(nullif(btrim(i.inci_name), ''), i.trade_name, ''), nfc)),
                                        '[^[:alnum:]]+', ' ', 'g')),
                   coalesce(trim_scale(i.concentration_value)::text, lower(btrim(i.concentration_original))),
                   case when replace(lower(coalesce(i.concentration_unit, '%')), ' ', '') in ('', '%', '%w/w') then '%'
                        else replace(lower(i.concentration_unit), ' ', '') end)::text as line
            from public.ingredients i where i.formulation_id = p_formulation) x;
$$;

create function app.stamp_cpsr_formula() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_formulation uuid := (select formulation_id from public.pif_records where id = new.pif_record_id);
begin
  -- Wait for anyone who is changing the formula now, and keep them waiting until this is committed.
  -- Everywhere here: the formula first, then declared CPSRs, then the PIF.
  perform 1 from public.product_formulations where id = v_formulation for update;
  perform 1 from public.pif_records where id = new.pif_record_id for update;
  if v_formulation is distinct from (select formulation_id from public.pif_records where id = new.pif_record_id) then
    raise exception 'CONFLICT: another formula was chosen at the same time' using errcode = 'P0001';
  end if;
  insert into app.cpsr_formula_declarations (document_id, formula_fingerprint)
  values (new.id, app.formula_fingerprint(v_formulation))
  on conflict (document_id) do update
    set formula_fingerprint = excluded.formula_fingerprint, declared_at = now();
  return null;
end;
$$;
create trigger pif_documents_cpsr_formula after insert or update of cpsr_signed_declaration on public.pif_documents
  for each row when (new.kind = 'cpsr' and new.cpsr_signed_declaration) execute function app.stamp_cpsr_formula();

-- Clears the declaration of a PIF's current CPSR if it was made for another formula.
create function app.check_cpsr_formula(p_record uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
  c public.pif_documents;
begin
  perform 1 from public.pif_documents
    where pif_record_id = p_record and kind = 'cpsr' and cpsr_signed_declaration order by id for update;
  select * into r from public.pif_records where id = p_record for update;
  c := app.current_cpsr(p_record);
  if c.id is null or not c.cpsr_signed_declaration or exists (
       select 1 from app.cpsr_formula_declarations f
        where f.document_id = c.id and f.formula_fingerprint = app.formula_fingerprint(r.formulation_id)) then
    return;
  end if;
  -- pif_documents_status (migration 1100) then sets the PIF to "declaration pending".
  update public.pif_documents set cpsr_signed_declaration = false where id = c.id;
  perform app.audit(r.organisation_id, null, 'system', 'cpsr.declaration_reset', 'pif_documents', c.id::text,
    jsonb_build_object('record', r.id, 'reason', 'formula changed'));
end;
$$;

-- Every function that writes ingredients updates their formula last (migrations 1000 and 1500).
create function app.on_formula_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_record uuid;
begin
  if tg_table_name = 'pif_records' then
    perform app.check_cpsr_formula(new.id);
  elsif tg_table_name = 'pif_documents' then
    perform app.check_cpsr_formula(new.pif_record_id);
  else
    -- Whatever the status: a deletion request at the same moment can make a declared CPSR count again.
    for v_record in select id from public.pif_records where formulation_id = new.id order by id loop
      perform app.check_cpsr_formula(v_record);
    end loop;
  end if;
  return null;
end;
$$;
create trigger product_formulations_cpsr_formula after update on public.product_formulations
  for each row execute function app.on_formula_change();
create trigger pif_records_cpsr_formula after update of formulation_id on public.pif_records
  for each row when (old.formulation_id is distinct from new.formulation_id) execute function app.on_formula_change();
-- An earlier CPSR counts again only when the customer asks for the later one to be deleted; the formula may
-- have changed in between.
create trigger pif_documents_cpsr_recheck after update of deletion_requested_at on public.pif_documents
  for each row when (new.kind = 'cpsr' and old.deletion_requested_at is distinct from new.deletion_requested_at)
  execute function app.on_formula_change();

-- Migration 3930 clears the declaration when a declared formula correction is accepted. It was cleared when
-- the formula changed and given again for the corrected formula, so the customer is not asked twice.
create function app.keep_cpsr_declared() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  c public.pif_documents := app.current_cpsr(new.id);
begin
  if new.formulation_id is not null and c.cpsr_signed_declaration and exists (
       select 1 from app.cpsr_formula_declarations f
        where f.document_id = c.id and f.formula_fingerprint = app.formula_fingerprint(new.formulation_id)) then
    new.cpsr_status := old.cpsr_status;
    new.documentation_status := old.documentation_status;
  end if;
  return new;
end;
$$;
create trigger pif_records_keep_declared before update of cpsr_status on public.pif_records
  for each row when (old.cpsr_status = 'uploaded_declared_signed' and new.cpsr_status = 'uploaded_pending_declaration')
  execute function app.keep_cpsr_declared();

-- ---------------------------------------------------------------------------
-- 3. Limit for trying the same version again
-- ---------------------------------------------------------------------------
-- Runs inside the request, under its locks; a refusal undoes everything, so no credit stays reserved.
create function app.limit_generation_attempts() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (select count(*) from public.generation_jobs g
       where g.pif_version_id = new.pif_version_id and g.kind = 'version'
         and g.created_at > app.now() - interval '24 hours') >= 5 then
    raise exception 'ATTEMPT_LIMIT: this version was tried 5 times in 24 hours' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger generation_jobs_attempt_limit before insert on public.generation_jobs
  for each row when (new.kind = 'version') execute function app.limit_generation_attempts();

-- ---------------------------------------------------------------------------
-- 4. The switch, for the worker
-- ---------------------------------------------------------------------------
create function public.generation_switched_on() returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_generation_available(); -- migration 0800: the same test as every request
  return true;
exception when raise_exception then
  return false;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Privileges, and PIFs that already exist
-- ---------------------------------------------------------------------------
revoke all on function app.formula_fingerprint(uuid) from public, anon, authenticated, service_role;
revoke all on function app.stamp_cpsr_formula() from public, anon, authenticated, service_role;
revoke all on function app.check_cpsr_formula(uuid) from public, anon, authenticated, service_role;
revoke all on function app.keep_cpsr_declared() from public, anon, authenticated, service_role;
revoke all on function app.on_formula_change() from public, anon, authenticated, service_role;
revoke all on function app.limit_generation_attempts() from public, anon, authenticated, service_role;
revoke all on function public.generation_switched_on() from public, anon, authenticated;
grant execute on function public.generation_switched_on() to service_role;

-- A declaration made after the formula was last saved covers it. For any other, nobody can tell: the
-- customer confirms once more. PIFs whose newest CPSR is withheld get their true status.
insert into app.cpsr_formula_declarations (document_id, formula_fingerprint, declared_at)
select d.id, app.formula_fingerprint(r.formulation_id), d.cpsr_declared_at
  from public.pif_documents d
  join public.pif_records r on r.id = d.pif_record_id
  left join public.product_formulations f on f.id = r.formulation_id
 where d.kind = 'cpsr' and d.cpsr_signed_declaration and d.cpsr_declared_at is not null
   and (f.id is null or f.updated_at <= d.cpsr_declared_at);

do $$
declare
  v_record uuid;
begin
  for v_record in select distinct pif_record_id from public.pif_documents
                   where kind = 'cpsr' and pif_record_id is not null order by 1 loop
    perform app.refresh_cpsr_status(v_record);
    perform app.check_cpsr_formula(v_record);
  end loop;
end $$;
