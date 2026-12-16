-- Rollback for 20261216002800_job_kinds_recovery.sql (forward-only: apply as a new migration).
-- Restores the 2700 dead-letter hook (no data_export or document_scan handling) and the 2600
-- queue health function, and removes the e-mail delivery record. Removing app.email_deliveries
-- removes the per-e-mail markers: e-mails sent before the rollback are still unique per job key
-- (email:<template>:<object>), as before 2800. Application code from 2800 calls
-- begin_email_delivery and mark_email_accepted, so roll back only together with that code.
-- Documents marked scanner_error keep their scan metadata; they are still quarantined and are
-- re-queued by the daily rescan as before (verdict 'unavailable').

CREATE OR REPLACE FUNCTION app.on_job_dead(j jobs, p_status generation_status)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;

drop function if exists public.mark_email_accepted(text, integer, text, text, boolean);
drop function if exists public.begin_email_delivery(text, uuid, text, text, text);
drop table if exists app.email_deliveries;

drop function if exists public.job_queue_health(integer);
create function public.job_queue_health() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'generated_at', app.now(),
    'oldest_due', coalesce((
      select jsonb_agg(jsonb_build_object('kind', kind, 'due', n, 'oldest_age_seconds', age) order by age desc)
        from (select kind, count(*) as n,
                     floor(extract(epoch from app.now() - min(run_after)))::bigint as age
                from public.jobs
               where status in ('queued', 'retry_scheduled') and run_after <= app.now()
               group by kind) d), '[]'::jsonb),
    'running_past_lease', coalesce((
      select jsonb_agg(jsonb_build_object('job_id', id, 'kind', kind, 'attempts', attempts,
               'overdue_seconds', floor(extract(epoch from app.now() - locked_until))::bigint)
               order by locked_until)
        from (select id, kind, attempts, locked_until from public.jobs
               where status = 'running' and locked_until < app.now()
               order by locked_until limit 50) r), '[]'::jsonb),
    'retried_24h', coalesce((
      select jsonb_agg(jsonb_build_object('kind', kind, 'code', code, 'jobs', n) order by n desc)
        from (select kind, coalesce(last_error_code, 'NONE') as code, count(*) as n
                from public.jobs
               where attempts > 1 and updated_at > app.now() - interval '24 hours'
               group by 1, 2) x), '[]'::jsonb),
    'dead_24h', coalesce((
      select jsonb_agg(jsonb_build_object('kind', kind, 'code', code, 'jobs', n) order by n desc)
        from (select kind, coalesce(last_error_code, 'NONE') as code, count(*) as n
                from public.jobs
               where status = 'dead' and dead_at > app.now() - interval '24 hours'
               group by 1, 2) x), '[]'::jsonb),
    'held_reservations_over_30m', coalesce((
      select jsonb_agg(jsonb_build_object('reservation_id', r.id, 'generation_job_id', g.id,
               'job_id', g.job_id, 'job_status', j.status,
               'age_seconds', floor(extract(epoch from app.now() - r.created_at))::bigint)
               order by r.created_at)
        from (select id, created_at from public.credit_reservations
               where status = 'held' and created_at < app.now() - interval '30 minutes'
               order by created_at limit 50) r
        left join public.generation_jobs g on g.reservation_id = r.id
        left join public.jobs j on j.id = g.job_id), '[]'::jsonb)
  );
$$;
revoke all on function public.job_queue_health() from public, anon, authenticated;
grant execute on function public.job_queue_health() to service_role;
