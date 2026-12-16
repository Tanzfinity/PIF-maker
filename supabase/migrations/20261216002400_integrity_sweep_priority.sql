-- Milestone 6, Stage 2 follow-up: D54 (provisional) integrity sweep prioritisation and run metrics.
--
-- The batch stays global (one limit across all organisations, INTEGRITY_SWEEP_BATCH, default 50) and
-- now has three tiers, in this order:
--   flagged   documents already marked integrity_failed: re-checked and reported only. Their status,
--             timestamps and bytes are never changed by the sweep (no automatic repair or
--             restoration; a person decides).
--   recent    available documents uploaded within p_recent_days and not yet re-verified since the
--             upload check (last_verified_at <= scan_completed_at), or whose record changed after
--             their last verification within that window (updated_at > last_verified_at).
--   rotation  every other available document, least recently verified first, so every document is
--             re-verified over time.
-- flagged + recent together take at most half the batch (rounded up), so the rotation always keeps
-- at least half and can never be starved by a burst of uploads or a set of persistent failures.
--
-- Run metrics (duration, documents and bytes checked, failures, storage usage) go into the audit row
-- written by record_integrity_sweep. Nothing here deletes or modifies a stored object.

drop function if exists public.integrity_sweep_batch(integer, uuid);

create or replace function public.integrity_sweep_batch(
  p_limit integer, p_org uuid default null, p_recent_days integer default 7
)
returns table (
  id uuid, organisation_id uuid, storage_bucket text, storage_path text, sha256 text,
  size_bytes bigint, reason text
)
language sql stable security definer set search_path = ''
as $$
  with params as (
    select least(greatest(coalesce(p_limit, 1), 1), 500) as lim,
           now() - make_interval(days => least(greatest(coalesce(p_recent_days, 7), 0), 90)) as since
  ),
  flagged as (
    select d.id, 1 as tier, d.updated_at as k
      from public.pif_documents d
     where d.status = 'integrity_failed' and d.sha256 is not null
       and (p_org is null or d.organisation_id = p_org)
  ),
  recent as (
    select d.id, 2 as tier, greatest(d.uploaded_at, d.updated_at) as k
      from public.pif_documents d, params p
     where d.status = 'available'
       and (p_org is null or d.organisation_id = p_org)
       and ((d.uploaded_at >= p.since and d.last_verified_at <= d.scan_completed_at)
            or (d.updated_at >= p.since and d.updated_at > d.last_verified_at))
  ),
  priority as (
    select x.id, x.tier
      from (select * from flagged union all select * from recent) x
     order by x.tier, x.k desc, x.id
     limit (select ceil(lim / 2.0)::int from params)
  ),
  rotation as (
    select d.id, 3 as tier
      from public.pif_documents d
     where d.status = 'available'
       and (p_org is null or d.organisation_id = p_org)
       and not exists (select 1 from priority q where q.id = d.id)
     order by d.last_verified_at asc nulls first, d.id
     limit (select lim from params) - (select count(*) from priority)
  ),
  picked as (select * from priority union all select * from rotation)
  select d.id, d.organisation_id, d.storage_bucket, d.storage_path, d.sha256, d.size_bytes,
         case p.tier when 1 then 'flagged' when 2 then 'recent' else 'rotation' end
    from picked p join public.pif_documents d on d.id = p.id
   order by p.tier, d.id;
$$;

-- Storage usage and the size of the sweep's population, for the run record (no content, no paths).
create or replace function public.integrity_sweep_stats(p_org uuid default null)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'documents_available',
      (select count(*) from public.pif_documents
        where status = 'available' and (p_org is null or organisation_id = p_org)),
    'documents_integrity_failed',
      (select count(*) from public.pif_documents
        where status = 'integrity_failed' and (p_org is null or organisation_id = p_org)),
    'storage', coalesce((
      select jsonb_object_agg(bucket_id, jsonb_build_object('objects', n, 'bytes', b))
        from (select o.bucket_id, count(*) as n, coalesce(sum((o.metadata ->> 'size')::bigint), 0) as b
                from storage.objects o
               where o.bucket_id in ('quarantine', 'documents', 'generated', 'exports')
                 and (p_org is null or o.name like p_org::text || '/%')
               group by o.bucket_id) s), '{}'::jsonb));
$$;

drop function if exists public.record_integrity_sweep(integer, integer, integer, integer, jsonb);

-- One audit row per run. p_metrics carries the run measurements (validated keys only).
create or replace function public.record_integrity_sweep(
  p_checked integer, p_failed integer, p_missing integer, p_unreadable integer, p_report jsonb,
  p_metrics jsonb default '{}'::jsonb
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m jsonb := coalesce(p_metrics, '{}'::jsonb);
  n text;
begin
  foreach n in array array['duration_ms', 'batch_limit', 'bytes_checked', 'flagged_checked',
                           'flagged_still_failing', 'flagged_now_matching', 'recent_checked',
                           'rotation_checked', 'stopped_at_deadline'] loop
    if m ? n and jsonb_typeof(m -> n) not in ('number', 'boolean') then
      raise exception 'INVALID_INPUT: metric %', n using errcode = '22023';
    end if;
  end loop;
  perform app.audit(null, null, 'system', 'integrity.sweep_completed', null, null,
    jsonb_build_object(
      'checked', p_checked, 'failed', p_failed, 'missing', p_missing, 'unreadable', p_unreadable,
      'unreferenced_originals', coalesce((p_report -> 'unreferenced_originals' ->> 'count')::int, 0),
      'unreferenced_exports', coalesce((p_report -> 'unreferenced_exports' ->> 'count')::int, 0),
      'stale_quarantine', coalesce((p_report -> 'stale_quarantine' ->> 'count')::int, 0),
      'duration_ms', m -> 'duration_ms',
      'batch_limit', m -> 'batch_limit',
      'bytes_checked', m -> 'bytes_checked',
      'flagged_checked', m -> 'flagged_checked',
      'flagged_still_failing', m -> 'flagged_still_failing',
      'flagged_now_matching', m -> 'flagged_now_matching',
      'recent_checked', m -> 'recent_checked',
      'rotation_checked', m -> 'rotation_checked',
      'stopped_at_deadline', m -> 'stopped_at_deadline',
      'stats', p_report -> 'stats'));
end;
$$;

revoke all on function public.integrity_sweep_batch(integer, uuid, integer) from public, anon, authenticated;
revoke all on function public.integrity_sweep_stats(uuid) from public, anon, authenticated;
revoke all on function public.record_integrity_sweep(integer, integer, integer, integer, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.integrity_sweep_batch(integer, uuid, integer) to service_role;
grant execute on function public.integrity_sweep_stats(uuid) to service_role;
grant execute on function public.record_integrity_sweep(integer, integer, integer, integer, jsonb, jsonb)
  to service_role;
