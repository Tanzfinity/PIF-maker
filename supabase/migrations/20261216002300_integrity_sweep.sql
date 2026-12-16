-- Milestone 6, Stage 2C: integrity sweep (REC-M5) and orphan report (REL-L4, N5).
-- The sweep re-hashes a rotating batch of stored documents (least recently verified first, so every
-- object is covered over time) and records each result through record_integrity_check. The orphan
-- report counts storage objects that no record references and stale quarantine uploads.
-- Nothing is ever deleted or repaired here: findings are reported for a person to decide (N5).
-- No new table: results live on pif_documents.last_verified_at / status, in the audit log and in the
-- job result.

-- Documents due for re-verification, oldest verification first. p_org limits the batch to one
-- organisation (tests, and later targeted checks from the Admin Console).
create or replace function public.integrity_sweep_batch(p_limit integer, p_org uuid default null)
returns table (id uuid, organisation_id uuid, storage_bucket text, storage_path text, sha256 text)
language sql stable security definer set search_path = ''
as $$
  select d.id, d.organisation_id, d.storage_bucket, d.storage_path, d.sha256
    from public.pif_documents d
   where d.status = 'available'
     and (p_org is null or d.organisation_id = p_org)
   order by d.last_verified_at asc nulls first, d.id
   limit least(greatest(coalesce(p_limit, 1), 1), 500);
$$;

-- Counts (and a short sample of paths: ids only, no content) of:
--   unreferenced_originals  objects in documents/generated that no pif_documents row points to
--   unreferenced_exports    objects in exports that neither a PIF package nor a data export points to
--   stale_quarantine        quarantine objects older than p_stale_hours, by state of their record
create or replace function public.integrity_orphan_report(
  p_sample integer default 20, p_org uuid default null, p_stale_hours integer default 24
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_prefix text := case when p_org is null then '' else p_org::text || '/' end;
  v_sample integer := least(greatest(coalesce(p_sample, 0), 0), 100);
  v_originals jsonb;
  v_exports jsonb;
  v_quarantine jsonb;
begin
  with o as (
    select o.bucket_id, o.name from storage.objects o
     where o.bucket_id in ('documents', 'generated') and o.name like v_prefix || '%'
       and not exists (select 1 from public.pif_documents d
                        where d.storage_bucket = o.bucket_id and d.storage_path = o.name)
  )
  select jsonb_build_object('count', (select count(*) from o),
           'sample', coalesce((select jsonb_agg(jsonb_build_object('bucket', bucket_id, 'path', name))
                                 from (select * from o order by name limit v_sample) s), '[]'::jsonb))
    into v_originals;

  with o as (
    select o.name from storage.objects o
     where o.bucket_id = 'exports' and o.name like v_prefix || '%'
       and not exists (select 1 from public.pif_exports e where e.storage_path = o.name)
       and not exists (select 1 from public.data_requests r where r.export_path = o.name)
  )
  select jsonb_build_object('count', (select count(*) from o),
           'sample', coalesce((select jsonb_agg(jsonb_build_object('bucket', 'exports', 'path', name))
                                 from (select * from o order by name limit v_sample) s), '[]'::jsonb))
    into v_exports;

  with q as (
    select o.name, d.status
      from storage.objects o
      left join public.pif_documents d on d.storage_bucket = 'quarantine' and d.storage_path = o.name
     where o.bucket_id = 'quarantine' and o.name like v_prefix || '%'
       and o.created_at < now() - make_interval(hours => greatest(coalesce(p_stale_hours, 24), 1))
  )
  select jsonb_build_object(
           'count', (select count(*) from q),
           'awaiting_completion_or_scan', (select count(*) from q where status = 'quarantined'),
           'rejected', (select count(*) from q where status = 'rejected'),
           'no_record', (select count(*) from q where status is null),
           'other', (select count(*) from q where status not in ('quarantined', 'rejected')))
    into v_quarantine;

  return jsonb_build_object('unreferenced_originals', v_originals, 'unreferenced_exports', v_exports,
                            'stale_quarantine', v_quarantine);
end;
$$;

-- One audit row per sweep run: counts only (no paths, no content).
create or replace function public.record_integrity_sweep(
  p_checked integer, p_failed integer, p_missing integer, p_unreadable integer, p_report jsonb
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.audit(null, null, 'system', 'integrity.sweep_completed', null, null,
    jsonb_build_object(
      'checked', p_checked, 'failed', p_failed, 'missing', p_missing, 'unreadable', p_unreadable,
      'unreferenced_originals', coalesce((p_report -> 'unreferenced_originals' ->> 'count')::int, 0),
      'unreferenced_exports', coalesce((p_report -> 'unreferenced_exports' ->> 'count')::int, 0),
      'stale_quarantine', coalesce((p_report -> 'stale_quarantine' ->> 'count')::int, 0)));
end;
$$;

revoke all on function public.integrity_sweep_batch(integer, uuid) from public, anon, authenticated;
revoke all on function public.integrity_orphan_report(integer, uuid, integer) from public, anon, authenticated;
revoke all on function public.record_integrity_sweep(integer, integer, integer, integer, jsonb) from public, anon, authenticated;
grant execute on function public.integrity_sweep_batch(integer, uuid) to service_role;
grant execute on function public.integrity_orphan_report(integer, uuid, integer) to service_role;
grant execute on function public.record_integrity_sweep(integer, integer, integer, integer, jsonb) to service_role;
