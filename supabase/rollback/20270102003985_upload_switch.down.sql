-- Rollback of 20270102003985_upload_switch. DEVELOPMENT ONLY.
--
-- Removes the off switch for uploads: uploads are always possible again. No customer row changes.
--
-- Guard: refuses unless the transaction states that this is a development database:
--   select set_config('pif.allow_pre_3985_rollback', 'development', true);

do $$
begin
  if to_regprocedure('app.require_uploads_available()') is null then
    raise exception 'M3985_ROLLBACK: migration 20270102003985 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3985_rollback', true), '') <> 'development' then
    raise exception 'M3985_ROLLBACK_REFUSED: in a development database only, set pif.allow_pre_3985_rollback '
      'to development in this transaction.';
  end if;
end $$;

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

drop function public.uploads_switched_on();
drop function app.require_uploads_available();
delete from app.feature_flags where key = 'uploads';
