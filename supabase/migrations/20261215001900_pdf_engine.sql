-- PIF Studio — Migration 19: Milestone 5, final PIF generation and export packages.
--
-- 1. Completeness freshness: record_completeness stamps when it ran (app.completeness_checks).
-- 2. Generation eligibility (ADR 0005, owner instruction for Milestone 5): a final PIF is generated
--    only when all required documentation is supplied, the current CPSR is declared signed and
--    included, the completeness check is newer than every change, and the snapshot matches the
--    record's market, regulatory profile and documents. Otherwise nothing is created or charged.
-- 3. D21: a generation job's timeout is 45 s, inside the 50 s worker budget (measured renders take
--    a few seconds; docs/architecture/pdf-engine.md §6).
-- 4. commit_generation records render metadata (template, renderer, time, pages, duration).
-- 4a. A CPSR declaration reset (declared formulation correction) also clears the document's
--     declaration, so it must be confirmed again (fix; see section 2).
-- 5. PIF export packages (pif_exports): ZIP with the PIF PDF, byte-identical originals, document
--    index and SHA-256 manifest; built by a background job and stored immutably.
-- The generation switch itself is unchanged: final generation stays off until it is switched on
-- deliberately (docs/architecture/pdf-engine.md §9).

-- ---------------------------------------------------------------------------
-- 1. Completeness freshness
-- ---------------------------------------------------------------------------
-- Kept outside pif_records so a check does not touch the record (or its change history).
create table app.completeness_checks (
  pif_record_id uuid primary key references public.pif_records (id) on delete cascade,
  checked_at timestamptz not null,
  supplied boolean not null,
  rules_version text not null
);
revoke all on app.completeness_checks from public;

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
  insert into app.completeness_checks (pif_record_id, checked_at, supplied, rules_version)
  values (p_record, now(), p_supplied, p_rules_version)
  on conflict (pif_record_id) do update
    set checked_at = excluded.checked_at, supplied = excluded.supplied, rules_version = excluded.rules_version;
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Eligibility
-- ---------------------------------------------------------------------------
-- Returns null when the record may produce a final PIF from this snapshot, otherwise a reason code.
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
  if exists (select 1 from public.pif_documents d where d.id = any (v_ids)
              and (d.sha256 is null or d.deletion_requested_at is not null)) then
    return 'documents_unavailable';
  end if;
  return null;
end;
$$;

create or replace function public.request_generation(
  p_org uuid, p_actor uuid, p_record uuid,
  p_snapshot jsonb, p_content_hash text, p_material_hash text, p_rules_version text,
  p_changes jsonb, p_document_ids uuid[], p_classification_token text, p_confirm_charge boolean,
  p_key text, p_free_daily_limit integer default 10, p_reservation_minutes integer default 30
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
  v_reason text;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform app.require_generation_available();
  -- A replay of the same request returns its first result, whatever happened since.
  if exists (select 1 from public.generation_jobs where idempotency_key = p_key) then
    return app.request_generation_impl(p_org, p_actor, p_record, p_snapshot, p_content_hash, p_material_hash,
      p_rules_version, p_changes, p_document_ids, p_classification_token, p_confirm_charge, p_key,
      p_free_daily_limit, p_reservation_minutes);
  end if;
  if exists (
    select 1 from unnest(coalesce(p_document_ids, '{}')) as d(id)
     where not exists (select 1 from public.pif_documents x
                        where x.id = d.id and x.organisation_id = p_org
                          and (x.pif_record_id is null or x.pif_record_id = p_record)
                          and x.status = 'available' and x.kind <> 'generated_pif')
  ) then
    raise exception 'INVALID_DOCUMENTS: a referenced document is not an available document of this PIF' using errcode = 'P0001';
  end if;
  select * into r from public.pif_records where id = p_record and organisation_id = p_org;
  if not found then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  v_reason := app.generation_ineligibility(r, p_snapshot, p_document_ids);
  if v_reason is not null then
    raise exception 'NOT_ELIGIBLE: %', v_reason using errcode = 'P0001';
  end if;
  return app.request_generation_impl(p_org, p_actor, p_record, p_snapshot, p_content_hash, p_material_hash,
    p_rules_version, p_changes, p_document_ids, p_classification_token, p_confirm_charge, p_key,
    p_free_daily_limit, p_reservation_minutes);
end;
$$;

-- A declared formulation correction resets the record to "CPSR pending declaration" (ADR 0004,
-- migration 0700). The document's own declaration is cleared with it, so the customer must confirm
-- the CPSR again (declare_cpsr) and a later document change cannot silently restore the old
-- declaration through refresh_cpsr_status. Before Milestone 5 the reset left the document declared.
create or replace function app.on_cpsr_declaration_reset() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare c public.pif_documents;
begin
  if old.cpsr_status = 'uploaded_declared_signed' and new.cpsr_status = 'uploaded_pending_declaration' then
    c := app.current_cpsr(new.id);
    if c.id is not null and c.cpsr_signed_declaration then
      update public.pif_documents set cpsr_signed_declaration = false where id = c.id;
      perform app.audit(new.organisation_id, null, 'system', 'cpsr.declaration_reset', 'pif_documents', c.id::text,
        jsonb_build_object('record', new.id, 'reason', 'declared formulation correction'));
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.on_cpsr_declaration_reset() from public;
create trigger pif_records_cpsr_declaration_reset after update of cpsr_status on public.pif_records
  for each row execute function app.on_cpsr_declaration_reset();

-- ---------------------------------------------------------------------------
-- 3. D21: generation jobs fit inside one worker run
-- ---------------------------------------------------------------------------
create or replace function app.start_generation_job(
  p_org uuid, p_actor uuid, p_version uuid, p_kind public.generation_kind, p_reservation uuid, p_key text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_gen uuid := gen_random_uuid();
  v_job uuid;
begin
  -- 45 s lease: below the 50 s drain budget, so a claimed render always fits one worker run.
  v_job := public.enqueue_job('pif_generation', p_org, jsonb_build_object('generation_job_id', v_gen),
                              'pif_generation:' || v_gen, null, 3, 45);
  insert into public.generation_jobs (id, organisation_id, pif_version_id, kind, reservation_id, job_id,
                                      idempotency_key, requested_by)
  values (v_gen, p_org, p_version, p_kind, p_reservation, v_job, p_key, p_actor);
  return v_gen;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Commit with render metadata
-- ---------------------------------------------------------------------------
alter table public.pif_documents add column render_metadata jsonb
  check (render_metadata is null or jsonb_typeof(render_metadata) = 'object');

drop function public.commit_generation(uuid, uuid, text, text, bigint);
create function public.commit_generation(
  p_generation_job_id uuid, p_lease uuid, p_storage_path text, p_sha256 text, p_size_bytes bigint,
  p_render jsonb default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  g public.generation_jobs;
  j public.jobs;
  v public.pif_versions;
  v_doc uuid;
  v_rendition integer;
begin
  select * into g from public.generation_jobs where id = p_generation_job_id;
  if not found then
    raise exception 'NOT_FOUND: generation job' using errcode = 'P0002';
  end if;
  perform app.lock_balance(g.organisation_id);
  select * into g from public.generation_jobs where id = p_generation_job_id for update;
  select * into j from public.jobs where id = g.job_id for update;
  if j.status <> 'running' or j.lease_token is distinct from p_lease then
    raise exception 'STALE_LEASE: job is no longer owned by this worker' using errcode = 'P0001';
  end if;
  select * into v from public.pif_versions where id = g.pif_version_id;

  select coalesce(max(rendition_no), 0) + 1 into v_rendition from public.pif_documents where pif_version_id = v.id;
  insert into public.pif_documents (
    organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename, mime_type,
    size_bytes, sha256, status, source_type, pif_version_id, rendition_no, uploaded_by, render_metadata)
  values (
    g.organisation_id, v.pif_record_id, 'generated_pif', 'generated', p_storage_path,
    'PIF-v' || v.major_no || '.' || v.minor_no || '-r' || v_rendition || '.pdf', 'application/pdf',
    p_size_bytes, p_sha256, 'available', 'system', v.id, v_rendition, g.requested_by, p_render)
  returning id into v_doc;

  if v.generated_at is null then
    update public.pif_versions set generated_at = app.now() where id = v.id;
    update public.pif_records set lifecycle_status = 'generated' where id = v.pif_record_id and lifecycle_status = 'draft';
  end if;
  if g.reservation_id is not null then
    perform app.consume_reservation_locked(g.reservation_id, g.requested_by);
  end if;
  update public.generation_jobs set status = 'succeeded', output_document_id = v_doc, completed_at = app.now()
   where id = g.id;
  perform public.complete_job(j.id, p_lease, jsonb_build_object('document_id', v_doc));
  perform app.audit(g.organisation_id, g.requested_by, 'system', 'pif.generated', 'pif_documents', v_doc::text,
    jsonb_build_object('version_id', v.id, 'rendition', v_rendition, 'sha256', p_sha256,
                       'charged', g.reservation_id is not null));
  return v_doc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Export packages
-- ---------------------------------------------------------------------------
create type public.export_status as enum ('queued', 'ready', 'failed');

create table public.pif_exports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  pif_record_id uuid not null,
  pif_version_id uuid not null,
  document_id uuid not null references public.pif_documents (id),
  status public.export_status not null default 'queued',
  job_id uuid references public.jobs (id),
  storage_path text check (char_length(storage_path) between 1 and 1024),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint check (size_bytes >= 0),
  file_count integer check (file_count >= 0),
  manifest_sha256 text check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  error_code text check (char_length(error_code) <= 100),
  requested_by uuid references auth.users (id) on delete set null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'ready' or (storage_path is not null and sha256 is not null and size_bytes is not null)),
  foreign key (pif_version_id, organisation_id) references public.pif_versions (id, organisation_id),
  foreign key (pif_record_id, organisation_id) references public.pif_records (id, organisation_id)
);
create index pif_exports_org_idx on public.pif_exports (organisation_id, created_at desc);
create index pif_exports_version_idx on public.pif_exports (pif_version_id);
-- One package being built or ready per PIF rendition; a failed one can be requested again.
create unique index pif_exports_one_per_document on public.pif_exports (document_id) where status <> 'failed';
alter table public.pif_exports enable row level security;
grant select on public.pif_exports to authenticated;
create policy pif_exports_select on public.pif_exports for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
create trigger pif_exports_touch before update on public.pif_exports
  for each row execute function app.set_updated_at();

-- Request a package for a generated PIF rendition. Free (it is a download); rate-limited.
create or replace function public.request_pif_export(p_org uuid, p_actor uuid, p_document uuid, p_max_per_hour integer default 30)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
  e public.pif_exports;
  v_job uuid;
  v_id uuid := gen_random_uuid();
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  select * into d from public.pif_documents
   where id = p_document and organisation_id = p_org and kind = 'generated_pif' for update;
  if not found then
    raise exception 'NOT_FOUND: generated PIF' using errcode = 'P0002';
  end if;
  if d.status <> 'available' then
    raise exception 'NOT_AVAILABLE: this PIF cannot be exported (%)', d.status using errcode = 'P0001';
  end if;
  select * into e from public.pif_exports where document_id = p_document and status <> 'failed';
  if found then
    return jsonb_build_object('export_id', e.id, 'status', e.status, 'existing', true);
  end if;
  if not public.consume_rate_limit('pif_export:' || p_org, 3600, p_max_per_hour) then
    raise exception 'RATE_LIMITED: too many export packages requested in the last hour' using errcode = 'P0001';
  end if;
  v_job := public.enqueue_job('pif_export', p_org, jsonb_build_object('export_id', v_id), 'pif_export:' || v_id,
                              null, 3, 45);
  insert into public.pif_exports (id, organisation_id, pif_record_id, pif_version_id, document_id, job_id, requested_by)
  values (v_id, p_org, d.pif_record_id, d.pif_version_id, d.id, v_job, p_actor);
  perform app.audit(p_org, p_actor, 'user', 'pif_export.requested', 'pif_exports', v_id::text,
    jsonb_build_object('document_id', d.id));
  return jsonb_build_object('export_id', v_id, 'status', 'queued', 'existing', false);
end;
$$;

-- Called by the worker after the package is uploaded and verified.
create or replace function public.record_pif_export(
  p_export uuid, p_lease uuid, p_storage_path text, p_sha256 text, p_size_bytes bigint, p_file_count integer,
  p_manifest_sha256 text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e public.pif_exports;
  j public.jobs;
begin
  select * into e from public.pif_exports where id = p_export for update;
  if not found then
    raise exception 'NOT_FOUND: export' using errcode = 'P0002';
  end if;
  select * into j from public.jobs where id = e.job_id for update;
  if j.status <> 'running' or j.lease_token is distinct from p_lease then
    raise exception 'STALE_LEASE: job is no longer owned by this worker' using errcode = 'P0001';
  end if;
  update public.pif_exports
     set status = 'ready', storage_path = p_storage_path, sha256 = p_sha256, size_bytes = p_size_bytes,
         file_count = p_file_count, manifest_sha256 = p_manifest_sha256, completed_at = now(), error_code = null
   where id = e.id;
  perform public.complete_job(j.id, p_lease, jsonb_build_object('export_id', e.id));
  perform app.audit(e.organisation_id, e.requested_by, 'system', 'pif_export.ready', 'pif_exports', e.id::text,
    jsonb_build_object('sha256', p_sha256, 'size', p_size_bytes, 'files', p_file_count));
end;
$$;

create or replace function public.authorise_pif_package_download(p_org uuid, p_actor uuid, p_export uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e public.pif_exports;
  v public.pif_versions;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  select * into e from public.pif_exports where id = p_export and organisation_id = p_org;
  if not found then
    raise exception 'NOT_FOUND: export' using errcode = 'P0002';
  end if;
  if e.status <> 'ready' then
    raise exception 'NOT_AVAILABLE: this package is not ready (%)', e.status using errcode = 'P0001';
  end if;
  select * into v from public.pif_versions where id = e.pif_version_id;
  perform app.audit(p_org, p_actor, 'user', 'pif_export.downloaded', 'pif_exports', e.id::text,
    jsonb_build_object('sha256', e.sha256));
  return jsonb_build_object('bucket', 'generated', 'path', e.storage_path, 'sha256', e.sha256, 'size', e.size_bytes,
    'filename', 'PIF-package-v' || v.major_no || '.' || v.minor_no || '.zip');
end;
$$;

-- A dead export job marks its package failed (it can be requested again); generation keeps its
-- existing handling (release of the reserved credit).
create or replace function app.on_job_dead(j public.jobs, p_status public.generation_status) returns void
language plpgsql security definer set search_path = ''
as $$
declare g public.generation_jobs;
begin
  if j.kind = 'pif_export' then
    update public.pif_exports set status = 'failed', error_code = coalesce(j.last_error_code, 'FAILED'),
           completed_at = now()
     where id = (j.payload ->> 'export_id')::uuid and status = 'queued';
    return;
  end if;
  if j.kind <> 'pif_generation' then return; end if;
  select * into g from public.generation_jobs where id = (j.payload ->> 'generation_job_id')::uuid for update;
  if not found then return; end if;
  update public.generation_jobs set status = p_status, error_code = coalesce(j.last_error_code, error_code),
         completed_at = app.now()
   where id = g.id;
  if g.reservation_id is not null then
    perform app.lock_balance(g.organisation_id);
    perform app.release_reservation_locked(g.reservation_id, 'generation ' || p_status::text,
      'release:' || g.reservation_id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------
revoke all on function app.generation_ineligibility(public.pif_records, jsonb, uuid[]) from public;
do $$
declare f text;
begin
  foreach f in array array[
    'public.record_completeness(uuid, uuid, text, boolean, jsonb)',
    'public.request_generation(uuid, uuid, uuid, jsonb, text, text, text, jsonb, uuid[], text, boolean, text, integer, integer)',
    'public.commit_generation(uuid, uuid, text, text, bigint, jsonb)',
    'public.request_pif_export(uuid, uuid, uuid, integer)',
    'public.record_pif_export(uuid, uuid, text, text, bigint, integer, text)',
    'public.authorise_pif_package_download(uuid, uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
