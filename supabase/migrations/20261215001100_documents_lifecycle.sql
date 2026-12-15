-- PIF Studio — Migration 11 (Milestone 2): document lifecycle, CPSR status, audited downloads,
-- deletion requests, data requests and retention policy configuration.
-- docs/reviews/milestone-1-technical-review.md §2 and D18 (owner decision, Milestone 2 approval):
--   * no irreversible organisation-wide deletion, no permanent deletion of PIF documentation;
--   * deletion REQUESTS are recorded, the bytes are retained pending a retention policy that a
--     legal professional has reviewed;
--   * account closure is a request that waits for that review; data export is available.

-- ---------------------------------------------------------------------------
-- 1. Document columns
-- ---------------------------------------------------------------------------
alter table public.pif_documents
  add column scan_completed_at timestamptz,
  add column last_verified_at timestamptz,
  add column deletion_requested_at timestamptz,
  add column deletion_requested_by uuid references auth.users (id) on delete set null,
  add column deletion_reason text check (char_length(deletion_reason) <= 500),
  add constraint pif_documents_deletion_reason check (deletion_requested_at is null or deletion_reason is not null);
-- A document has at most one live replacement (a rejected or withdrawn replacement does not
-- count); the replacement may itself be replaced later, forming a chain.
create unique index pif_documents_supersedes_idx on public.pif_documents (supersedes_id)
  where supersedes_id is not null and status in ('quarantined', 'available') and deletion_requested_at is null;

-- Rows are never deleted by customers (D18). Declarations, links and deletion requests go through
-- audited functions. Customers keep editing provenance and AI-exclusion fields only.
revoke delete on public.pif_documents from authenticated;
drop policy if exists pif_documents_delete on public.pif_documents;
revoke update on public.pif_documents from authenticated;
grant update (source_type, source_name, source_reference, ai_excluded) on public.pif_documents to authenticated;

create trigger pif_documents_change_history after insert or update on public.pif_documents
  for each row execute function app.record_change();

-- ---------------------------------------------------------------------------
-- 2. CPSR status of a PIF record, derived from its documents
-- ---------------------------------------------------------------------------
-- The current CPSR is the newest available, not deletion-requested CPSR of the record that has
-- not been superseded by an available replacement.
create or replace function app.current_cpsr(p_record uuid) returns public.pif_documents
language sql stable security definer set search_path = ''
as $$
  select d.* from public.pif_documents d
   where d.pif_record_id = p_record and d.kind = 'cpsr' and d.status = 'available'
     and d.deletion_requested_at is null
     and not exists (select 1 from public.pif_documents n
                      where n.supersedes_id = d.id and n.status = 'available' and n.deletion_requested_at is null)
   order by d.uploaded_at desc, d.id
   limit 1;
$$;

create or replace function app.refresh_cpsr_status(p_record uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.pif_documents;
  v_status public.cpsr_status;
begin
  if p_record is null then return; end if;
  c := app.current_cpsr(p_record);
  v_status := case
    when c.id is null then 'missing'
    when c.cpsr_signed_declaration then 'uploaded_declared_signed'
    else 'uploaded_pending_declaration' end;
  update public.pif_records
     set cpsr_status = v_status,
         documentation_status = case when v_status = 'uploaded_declared_signed' then documentation_status
                                     else 'incomplete' end
   where id = p_record
     and (cpsr_status is distinct from v_status
          or (v_status <> 'uploaded_declared_signed' and documentation_status <> 'incomplete'));
end;
$$;

create or replace function app.on_document_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.kind = 'cpsr' then
    perform app.refresh_cpsr_status(new.pif_record_id);
    if tg_op = 'UPDATE' and old.pif_record_id is distinct from new.pif_record_id then
      perform app.refresh_cpsr_status(old.pif_record_id);
    end if;
  end if;
  return null;
end;
$$;
create trigger pif_documents_status after insert or update on public.pif_documents
  for each row execute function app.on_document_change();

-- The CPSR declaration is stamped with the declaring user: auth.uid() for a customer write, else
-- the actor recorded by the audited server function (declare_cpsr). Re-created from migration 3
-- with only that change.
-- guard_pif_document without its declaration block (moved to stamp_cpsr_declaration below).
create or replace function app.guard_pif_document() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Confidential kinds default to confidential and AI-excluded.
    if new.kind in ('cpsr', 'formula_sheet') then
      new.confidentiality := 'confidential_formulation';
      new.ai_excluded := true;
    end if;
    new.uploaded_at := now();
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.kind = 'generated_pif' then
      raise exception 'IMMUTABLE: generated PIF documents cannot be deleted' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.pif_versions v where old.id = any (v.referenced_document_ids)) then
      raise exception 'DOCUMENT_REFERENCED: document is part of a generated PIF version' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if new.storage_bucket is distinct from old.storage_bucket and old.status = 'quarantined'
     and new.storage_bucket = 'documents' then
    null; -- promotion out of quarantine (path change allowed once, hash must already match)
  elsif new.storage_bucket is distinct from old.storage_bucket
     or new.storage_path is distinct from old.storage_path then
    raise exception 'IMMUTABLE: document storage location cannot change' using errcode = 'P0001';
  end if;
  if old.sha256 is not null and new.sha256 is distinct from old.sha256 then
    raise exception 'IMMUTABLE: document hash cannot change' using errcode = 'P0001';
  end if;
  if new.size_bytes is distinct from old.size_bytes and old.sha256 is not null then
    raise exception 'IMMUTABLE: document size cannot change' using errcode = 'P0001';
  end if;
  if new.kind is distinct from old.kind
     or new.original_filename is distinct from old.original_filename
     or new.uploaded_at is distinct from old.uploaded_at
     or new.uploaded_by is distinct from old.uploaded_by
     or new.pif_version_id is distinct from old.pif_version_id
     or new.rendition_no is distinct from old.rendition_no
     or new.organisation_id is distinct from old.organisation_id then
    raise exception 'IMMUTABLE: document identity fields cannot change' using errcode = 'P0001';
  end if;
  if old.signature_present is not null and (
       new.signature_present is distinct from old.signature_present
       or new.signature_info is distinct from old.signature_info) then
    raise exception 'IMMUTABLE: recorded signature metadata cannot change' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create or replace function app.stamp_cpsr_declaration() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.cpsr_signed_declaration is distinct from old.cpsr_signed_declaration then
    if auth.uid() is not null then
      new.cpsr_declared_by := auth.uid();
    end if;
    new.cpsr_declared_at := case when new.cpsr_signed_declaration then now() end;
    if not new.cpsr_signed_declaration then new.cpsr_declared_by := null; end if;
  elsif new.cpsr_declared_by is distinct from old.cpsr_declared_by
     or new.cpsr_declared_at is distinct from old.cpsr_declared_at then
    raise exception 'IMMUTABLE: declaration details cannot change' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger pif_documents_stamp_declaration before update on public.pif_documents
  for each row execute function app.stamp_cpsr_declaration();

-- ---------------------------------------------------------------------------
-- 3. Upload, scan and promotion (service role only; caller's role checked inside)
-- ---------------------------------------------------------------------------
-- Creates the document row BEFORE any bytes exist. The storage key is derived from the
-- server-generated id, never from the filename (which is stored as data only).
create or replace function public.create_upload_intent(
  p_org uuid, p_actor uuid, p_record uuid, p_kind public.document_kind, p_filename text, p_mime text,
  p_size bigint, p_source_type public.document_source_type, p_source_name text, p_source_reference text,
  p_supersedes uuid, p_quota_bytes bigint, p_max_file_bytes bigint
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  v_path text;
  v_used bigint;
  v_prev public.pif_documents;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if p_kind = 'generated_pif' then
    raise exception 'INVALID_INPUT: generated PIFs are not uploaded' using errcode = 'P0001';
  end if;
  if p_size is null or p_size <= 0 or p_size > p_max_file_bytes then
    raise exception 'FILE_TOO_LARGE: the file exceeds the upload size limit' using errcode = 'P0001';
  end if;
  if p_record is not null and not exists (
       select 1 from public.pif_records where id = p_record and organisation_id = p_org) then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;

  if p_supersedes is not null then
    select * into v_prev from public.pif_documents where id = p_supersedes and organisation_id = p_org for update;
    if not found then
      raise exception 'NOT_FOUND: document to replace' using errcode = 'P0002';
    end if;
    if v_prev.kind <> p_kind or v_prev.pif_record_id is distinct from p_record or v_prev.status <> 'available'
       or v_prev.deletion_requested_at is not null then
      raise exception 'INVALID_REPLACEMENT: replace an available document of the same type and PIF'
        using errcode = 'P0001';
    end if;
    if exists (select 1 from public.pif_documents where supersedes_id = p_supersedes
                and status in ('quarantined', 'available') and deletion_requested_at is null) then
      raise exception 'INVALID_REPLACEMENT: this document already has a replacement' using errcode = 'P0001';
    end if;
  elsif p_kind = 'cpsr' and p_record is not null and (app.current_cpsr(p_record)).id is not null then
    raise exception 'USE_REPLACE: this PIF already has a CPSR; use Replace so the original is kept'
      using errcode = 'P0001';
  end if;

  -- Quota (D3: configured value passed by the server). Serialised per organisation.
  perform pg_advisory_xact_lock(hashtextextended('quota:' || p_org::text, 0));
  v_used := app.storage_used_bytes(p_org);
  if p_quota_bytes is not null and v_used + p_size > p_quota_bytes then
    raise exception 'QUOTA_EXCEEDED: storage quota reached (% of % bytes used)', v_used, p_quota_bytes
      using errcode = 'P0001';
  end if;

  v_path := p_org::text || '/' || v_id::text || '/original';
  insert into public.pif_documents (id, organisation_id, pif_record_id, kind, storage_bucket, storage_path,
    original_filename, mime_type, size_bytes, uploaded_by, source_type, source_name, source_reference, supersedes_id)
  values (v_id, p_org, p_record, p_kind, 'quarantine', v_path, left(p_filename, 255), left(p_mime, 255), p_size,
    p_actor, p_source_type, nullif(left(trim(coalesce(p_source_name, '')), 200), ''),
    nullif(left(trim(coalesce(p_source_reference, '')), 200), ''), p_supersedes);
  perform app.audit(p_org, p_actor, 'user',
    case when p_supersedes is null then 'document.upload_requested' else 'document.replacement_requested' end,
    'pif_documents', v_id::text,
    jsonb_build_object('kind', p_kind, 'size', p_size, 'record', p_record, 'supersedes', p_supersedes));
  return jsonb_build_object('document_id', v_id, 'bucket', 'quarantine', 'path', v_path);
end;
$$;

-- The browser finished uploading: queue the security scan.
create or replace function public.record_upload_completed(p_org uuid, p_actor uuid, p_document uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
  v_job uuid;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  select * into d from public.pif_documents where id = p_document and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: document' using errcode = 'P0002';
  end if;
  if d.status <> 'quarantined' or d.storage_bucket <> 'quarantine' then
    raise exception 'INVALID_STATE: document is not awaiting upload' using errcode = 'P0001';
  end if;
  v_job := public.enqueue_job('document_scan', p_org, jsonb_build_object('document_id', p_document),
                              'document_scan:' || p_document, null, 5, 45);
  perform app.audit(p_org, p_actor, 'user', 'document.uploaded', 'pif_documents', p_document::text,
    jsonb_build_object('kind', d.kind));
  return v_job;
end;
$$;

-- Result of the scan job (lib/jobs/document-scan.ts). Outcomes:
--   promoted          clean: copied to `documents` under {org}/{id}/{sha256}, re-hashed, available
--   rejected          malware found, file type not allowed, or too large; never served
--   awaiting_scanner  no scanner configured (hosted, D4): stays quarantined, never marked clean
--   integrity_failed  the promoted copy did not hash to the scanned bytes
create or replace function public.record_scan_outcome(
  p_document uuid, p_outcome text, p_sha256 text, p_size bigint, p_detected_mime text,
  p_signature_present boolean, p_signature_info jsonb, p_signature_integrity public.signature_integrity,
  p_scan jsonb, p_new_path text
) returns public.document_status
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
begin
  select * into d from public.pif_documents where id = p_document for update;
  if not found then
    raise exception 'NOT_FOUND: document' using errcode = 'P0002';
  end if;
  if d.status <> 'quarantined' then
    return d.status; -- already decided (job retried after success)
  end if;
  if p_sha256 is not null and p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_INPUT: sha256' using errcode = 'P0001';
  end if;

  if p_outcome = 'promoted' then
    if p_scan ->> 'verdict' is distinct from 'clean' or p_sha256 is null then
      raise exception 'INVALID_INPUT: only a clean scan with a hash can be promoted' using errcode = 'P0001';
    end if;
    if p_new_path is distinct from (d.organisation_id::text || '/' || d.id::text || '/' || p_sha256) then
      raise exception 'INVALID_INPUT: promoted path must be {org}/{id}/{sha256}' using errcode = 'P0001';
    end if;
    update public.pif_documents
       set storage_bucket = 'documents', storage_path = p_new_path, sha256 = p_sha256, size_bytes = p_size,
           mime_type = coalesce(p_detected_mime, mime_type), signature_present = p_signature_present,
           signature_info = p_signature_info, signature_integrity = coalesce(p_signature_integrity, 'unknown'),
           scan_result = p_scan, scan_completed_at = now(), last_verified_at = now(), status = 'available'
     where id = p_document;
    perform app.audit(d.organisation_id, null, 'system', 'document.promoted', 'pif_documents', p_document::text,
      jsonb_build_object('sha256', p_sha256, 'size', p_size, 'engine', p_scan ->> 'engine',
                         'signature_present', p_signature_present));
    return 'available';
  elsif p_outcome = 'rejected' then
    update public.pif_documents set status = 'rejected', scan_result = p_scan, scan_completed_at = now(),
           sha256 = coalesce(sha256, p_sha256)
     where id = p_document;
    perform app.audit(d.organisation_id, null, 'system', 'document.rejected', 'pif_documents', p_document::text,
      jsonb_build_object('reason', p_scan ->> 'reason', 'engine', p_scan ->> 'engine'));
    return 'rejected';
  elsif p_outcome = 'awaiting_scanner' then
    update public.pif_documents set scan_result = p_scan, sha256 = coalesce(sha256, p_sha256)
     where id = p_document;
    perform app.audit(d.organisation_id, null, 'system', 'document.awaiting_scanner', 'pif_documents',
      p_document::text, '{}'::jsonb);
    return 'quarantined';
  elsif p_outcome = 'integrity_failed' then
    update public.pif_documents set status = 'integrity_failed', scan_result = p_scan, scan_completed_at = now()
     where id = p_document;
    perform app.audit(d.organisation_id, null, 'system', 'document.integrity_failed', 'pif_documents',
      p_document::text, jsonb_build_object('stage', 'promotion'));
    return 'integrity_failed';
  end if;
  raise exception 'INVALID_INPUT: unknown outcome %', p_outcome using errcode = 'P0001';
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. CPSR declaration (required again for every replacement: it is a new document row)
-- ---------------------------------------------------------------------------
create or replace function public.declare_cpsr(
  p_org uuid, p_actor uuid, p_document uuid, p_assessor_name text, p_confirm boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if p_confirm is not true then
    raise exception 'CONFIRMATION_REQUIRED: confirm the declaration' using errcode = 'P0001';
  end if;
  if char_length(trim(coalesce(p_assessor_name, ''))) < 2 then
    raise exception 'INVALID_INPUT: enter the safety assessor''s name' using errcode = 'P0001';
  end if;
  select * into d from public.pif_documents where id = p_document and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: document' using errcode = 'P0002';
  end if;
  if d.kind <> 'cpsr' or d.status <> 'available' or d.deletion_requested_at is not null then
    raise exception 'INVALID_STATE: only an available CPSR can be declared' using errcode = 'P0001';
  end if;
  if d.cpsr_signed_declaration then
    raise exception 'INVALID_STATE: this CPSR is already declared' using errcode = 'P0001';
  end if;
  update public.pif_documents
     set cpsr_signed_declaration = true, cpsr_assessor_name = left(trim(p_assessor_name), 200),
         cpsr_declared_by = p_actor
   where id = p_document;
  perform app.audit(p_org, p_actor, 'user', 'cpsr.declared', 'pif_documents', p_document::text,
    jsonb_build_object('assessor_name', left(trim(p_assessor_name), 200), 'record', d.pif_record_id,
                       'sha256', d.sha256));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Downloads and integrity verification
-- ---------------------------------------------------------------------------
-- Authorises a download and audits it. The server then re-hashes the stored bytes and only
-- issues a short-lived signed URL if they still match (record_integrity_check).
create or replace function public.authorise_document_download(p_org uuid, p_actor uuid, p_document uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  select * into d from public.pif_documents where id = p_document and organisation_id = p_org;
  if not found then
    raise exception 'NOT_FOUND: document' using errcode = 'P0002';
  end if;
  if d.status <> 'available' then
    raise exception 'NOT_AVAILABLE: this document cannot be downloaded (%)', d.status using errcode = 'P0001';
  end if;
  perform app.audit(p_org, p_actor, 'user', 'document.downloaded', 'pif_documents', p_document::text,
    jsonb_build_object('sha256', d.sha256));
  return jsonb_build_object('bucket', d.storage_bucket, 'path', d.storage_path, 'sha256', d.sha256,
    'size', d.size_bytes, 'filename', d.original_filename, 'mime_type', d.mime_type);
end;
$$;

create or replace function public.record_integrity_check(p_document uuid, p_ok boolean, p_context text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
begin
  select * into d from public.pif_documents where id = p_document for update;
  if not found then
    raise exception 'NOT_FOUND: document' using errcode = 'P0002';
  end if;
  if p_ok then
    update public.pif_documents set last_verified_at = now() where id = p_document;
  else
    update public.pif_documents set status = 'integrity_failed' where id = p_document and status = 'available';
    -- Alert: platform administrators review audit rows with this action (admin area, Milestone 6).
    perform app.audit(d.organisation_id, null, 'system', 'document.integrity_failed', 'pif_documents',
      p_document::text, jsonb_build_object('stage', left(coalesce(p_context, 'unknown'), 50),
                                           'expected_sha256', d.sha256));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Deletion requests (D18: recorded and reversible; bytes retained; no permanent deletion)
-- ---------------------------------------------------------------------------
create or replace function public.request_document_deletion(p_org uuid, p_actor uuid, p_document uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if char_length(trim(coalesce(p_reason, ''))) < 3 then
    raise exception 'INVALID_INPUT: give a reason' using errcode = 'P0001';
  end if;
  select * into d from public.pif_documents where id = p_document and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: document' using errcode = 'P0002';
  end if;
  if d.kind = 'generated_pif' or exists (select 1 from public.pif_versions v where d.id = any (v.referenced_document_ids)) then
    raise exception 'RETAINED: this document is part of a generated PIF version and must be kept' using errcode = 'P0001';
  end if;
  if d.deletion_requested_at is not null then
    return;
  end if;
  update public.pif_documents
     set deletion_requested_at = now(), deletion_requested_by = p_actor, deletion_reason = left(trim(p_reason), 500)
   where id = p_document;
  perform app.audit(p_org, p_actor, 'user', 'document.deletion_requested', 'pif_documents', p_document::text,
    jsonb_build_object('reason', left(trim(p_reason), 500), 'kind', d.kind, 'sha256', d.sha256));
  perform app.refresh_cpsr_status(d.pif_record_id);
end;
$$;

create or replace function public.cancel_document_deletion(p_org uuid, p_actor uuid, p_document uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.pif_documents;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  select * into d from public.pif_documents where id = p_document and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: document' using errcode = 'P0002';
  end if;
  if d.deletion_requested_at is null then
    return;
  end if;
  if d.supersedes_id is not null and exists (
       select 1 from public.pif_documents where supersedes_id = d.supersedes_id and id <> d.id
          and status in ('quarantined', 'available') and deletion_requested_at is null) then
    raise exception 'INVALID_STATE: another replacement of the same document is in use' using errcode = 'P0001';
  end if;
  update public.pif_documents set deletion_requested_at = null, deletion_requested_by = null, deletion_reason = null
   where id = p_document;
  perform app.audit(p_org, p_actor, 'user', 'document.deletion_cancelled', 'pif_documents', p_document::text, '{}');
  perform app.refresh_cpsr_status(d.pif_record_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Data requests: export (available) and account closure (recorded, awaits legal review)
-- ---------------------------------------------------------------------------
create type public.data_request_kind as enum ('data_export', 'account_closure');
create type public.data_request_status as enum (
  'received', 'processing', 'completed', 'failed', 'cancelled', 'awaiting_legal_review'
);

create table public.data_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  kind public.data_request_kind not null,
  status public.data_request_status not null default 'received',
  requested_by uuid references auth.users (id) on delete set null,
  reason text check (char_length(reason) <= 1000),
  export_path text,
  export_sha256 text check (export_sha256 ~ '^[0-9a-f]{64}$'),
  export_size_bytes bigint,
  export_expires_at timestamptz,
  error_code text,
  completed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id),
  check (kind = 'data_export' or export_path is null)
);
create unique index data_requests_one_open_export on public.data_requests (organisation_id)
  where kind = 'data_export' and status in ('received', 'processing');
create unique index data_requests_one_open_closure on public.data_requests (organisation_id)
  where kind = 'account_closure' and status in ('received', 'awaiting_legal_review');
create index data_requests_org_idx on public.data_requests (organisation_id, created_at desc);
create trigger data_requests_updated_at before update on public.data_requests
  for each row execute function app.set_updated_at();
alter table public.data_requests enable row level security;
grant select on public.data_requests to authenticated;
create policy data_requests_select on public.data_requests for select to authenticated
  using (app.has_org_role(organisation_id, 'admin'));

-- Retention policy configuration. Every entry starts as pending_legal_review with no automatic
-- deletion; approving one needs the reviewer's identity (D18).
create table public.retention_policies (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z_]+$'),
  scope text not null,
  description text not null,
  proposed_minimum text,
  legal_basis text,
  automatic_action text not null default 'none' check (automatic_action in ('none')),
  status text not null default 'pending_legal_review' check (status in ('pending_legal_review', 'approved')),
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'approved' or (reviewed_by is not null and reviewed_at is not null))
);
create trigger retention_policies_updated_at before update on public.retention_policies
  for each row execute function app.set_updated_at();
alter table public.retention_policies enable row level security;
grant select on public.retention_policies to authenticated;
create policy retention_policies_select on public.retention_policies for select to authenticated using (true);

insert into public.retention_policies (key, scope, description, proposed_minimum, legal_basis) values
  ('pif_documentation', 'PIF records, uploaded originals (including CPSRs) and generated PIFs',
   'Kept and accessible to the Responsible Person. Deletion requests are recorded; the files are not deleted.',
   'At least 10 years after the last batch of the product is placed on the market',
   'Regulation (EC) No 1223/2009 Art. 11(1); UK Cosmetics Regulation (to be confirmed by legal review)'),
  ('billing_records', 'Payments, invoices, credit ledger',
   'Kept for the statutory accounting and tax period.', 'To be confirmed by an accountant', 'To be confirmed'),
  ('audit_and_security_logs', 'Audit logs, change history',
   'Kept to evidence who changed what and when.', 'To be confirmed', 'To be confirmed'),
  ('account_personal_data', 'Profile and contact details after account closure',
   'Anonymised where no retention duty applies.', 'To be confirmed', 'UK GDPR / GDPR (to be confirmed)'),
  ('rejected_uploads', 'Uploads rejected by the security scan',
   'Kept in the private quarantine bucket and never served.', 'To be confirmed', 'To be confirmed');

create or replace function public.request_data_export(p_org uuid, p_actor uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'admin');
  insert into public.data_requests (organisation_id, kind, requested_by) values (p_org, 'data_export', p_actor)
  returning id into v_id;
  perform public.enqueue_job('data_export', p_org, jsonb_build_object('request_id', v_id),
                             'data_export:' || v_id, null, 3, 45);
  perform app.audit(p_org, p_actor, 'user', 'data_export.requested', 'data_requests', v_id::text, '{}');
  return v_id;
exception when unique_violation then
  raise exception 'ALREADY_REQUESTED: an export is already being prepared' using errcode = 'P0001';
end;
$$;

create or replace function public.record_export_result(
  p_request uuid, p_ok boolean, p_path text, p_sha256 text, p_size bigint, p_error text, p_expires_at timestamptz
) returns void
language plpgsql security definer set search_path = ''
as $$
declare r public.data_requests;
begin
  select * into r from public.data_requests where id = p_request and kind = 'data_export' for update;
  if not found then
    raise exception 'NOT_FOUND: export request' using errcode = 'P0002';
  end if;
  if p_ok then
    update public.data_requests set status = 'completed', export_path = p_path, export_sha256 = p_sha256,
           export_size_bytes = p_size, export_expires_at = p_expires_at, completed_at = now(), error_code = null
     where id = p_request;
  else
    update public.data_requests set status = 'failed', error_code = left(p_error, 100), completed_at = now()
     where id = p_request;
  end if;
  perform app.audit(r.organisation_id, null, 'system',
    case when p_ok then 'data_export.completed' else 'data_export.failed' end, 'data_requests', p_request::text,
    jsonb_build_object('sha256', p_sha256, 'size', p_size, 'error', p_error));
end;
$$;

create or replace function public.mark_export_processing(p_request uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.data_requests;
begin
  update public.data_requests set status = 'processing'
   where id = p_request and kind = 'data_export' and status in ('received', 'processing')
  returning * into r;
  if not found then
    return null;
  end if;
  return jsonb_build_object('organisation_id', r.organisation_id, 'requested_by', r.requested_by);
end;
$$;

create or replace function public.authorise_export_download(p_org uuid, p_actor uuid, p_request uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.data_requests;
begin
  perform app.require_role(p_org, p_actor, 'admin');
  select * into r from public.data_requests where id = p_request and organisation_id = p_org and kind = 'data_export';
  if not found then
    raise exception 'NOT_FOUND: export' using errcode = 'P0002';
  end if;
  if r.status <> 'completed' or r.export_expires_at <= now() then
    raise exception 'NOT_AVAILABLE: this export is not available' using errcode = 'P0001';
  end if;
  perform app.audit(p_org, p_actor, 'user', 'data_export.downloaded', 'data_requests', p_request::text, '{}');
  return jsonb_build_object('path', r.export_path, 'sha256', r.export_sha256, 'size', r.export_size_bytes);
end;
$$;

-- Account closure: recorded and acknowledged; nothing is deleted until the retention policy has
-- been legally reviewed (D18). Owners only.
create or replace function public.request_account_closure(p_org uuid, p_actor uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'owner');
  insert into public.data_requests (organisation_id, kind, status, requested_by, reason)
  values (p_org, 'account_closure', 'awaiting_legal_review', p_actor, nullif(left(trim(coalesce(p_reason, '')), 1000), ''))
  returning id into v_id;
  perform app.audit(p_org, p_actor, 'user', 'account_closure.requested', 'data_requests', v_id::text, '{}');
  return v_id;
exception when unique_violation then
  raise exception 'ALREADY_REQUESTED: an account closure request is already open' using errcode = 'P0001';
end;
$$;

create or replace function public.cancel_account_closure(p_org uuid, p_actor uuid, p_request uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'owner');
  update public.data_requests set status = 'cancelled', cancelled_at = now()
   where id = p_request and organisation_id = p_org and kind = 'account_closure'
     and status in ('received', 'awaiting_legal_review');
  if not found then
    raise exception 'NOT_FOUND: open closure request' using errcode = 'P0002';
  end if;
  perform app.audit(p_org, p_actor, 'user', 'account_closure.cancelled', 'data_requests', p_request::text, '{}');
end;
$$;

-- Private bucket for data exports (ZIP). Never public; served by 60-second signed URLs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('exports', 'exports', false, 52428800, array['application/zip'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in (
       'create_upload_intent', 'record_upload_completed', 'record_scan_outcome', 'declare_cpsr',
       'authorise_document_download', 'record_integrity_check', 'request_document_deletion',
       'cancel_document_deletion', 'request_data_export', 'record_export_result', 'mark_export_processing',
       'authorise_export_download', 'request_account_closure', 'cancel_account_closure')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end;
$$;
grant all on public.data_requests, public.retention_policies to service_role;
revoke all on all functions in schema app from public;
grant execute on function app.has_org_role(uuid, public.member_role) to authenticated, service_role;
grant execute on function app.shares_org_with(uuid) to authenticated;
grant execute on function app.now() to authenticated, service_role;
