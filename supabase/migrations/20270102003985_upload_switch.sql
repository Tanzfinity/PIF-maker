-- Migration 20270102003985: off switch for customer uploads (D87, approved design).
--
-- app.feature_flags gets the key 'uploads', switched OFF. While it is off, create_upload_intent
-- refuses with UPLOADS_UNAVAILABLE before it writes anything, so no new upload can start from any
-- code path. An upload that had already started can finish, and is still scanned before anyone can
-- open it. Stored documents, downloads and scans are not affected. Every change of the switch is
-- audited (trigger feature_flags_audit, migration 3300).
--
-- To switch uploads on or off (database owner only):
--   update app.feature_flags set enabled = true, updated_at = now() where key = 'uploads';
--
-- No table or customer row changes. One transaction.

do $$
begin
  if to_regprocedure('app.feature_enabled(text)') is null
     or to_regprocedure('public.create_upload_intent(uuid, uuid, uuid, public.document_kind, text, text, bigint, '
       'public.document_source_type, text, text, uuid, bigint, bigint)') is null then
    raise exception 'M3985_PRECONDITION: migrations 0800 and 1100 must be applied first';
  end if;
end $$;

insert into app.feature_flags (key, enabled, note) values
  ('uploads', false, 'Customer uploads (D87): switched on per environment once its malware scanner is verified');

create function app.require_uploads_available() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.feature_enabled('uploads') then
    raise exception 'UPLOADS_UNAVAILABLE: uploads are switched off' using errcode = 'P0001';
  end if;
end;
$$;

-- For the pages that offer an upload.
create function public.uploads_switched_on() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.feature_enabled('uploads'); $$;

-- As migration 1100, with the switch tested straight after the role.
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
  perform app.require_uploads_available();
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

revoke all on function app.require_uploads_available() from public, anon, authenticated, service_role;
revoke all on function public.uploads_switched_on() from public, anon, authenticated;
grant execute on function public.uploads_switched_on() to service_role;
