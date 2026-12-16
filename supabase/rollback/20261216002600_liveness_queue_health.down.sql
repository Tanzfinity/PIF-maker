-- Rollback for 20261216002600_liveness_queue_health.sql (forward-only: apply as a new migration).
-- A faster, partial rollback needs no migration:
--   update app.feature_flags set enabled = false where key = 'inline_reap';
-- Restores the 2500 claim_jobs (no inline reaping) and removes the health function, the bounded
-- reaper and the partial index. The cron reaper (reap_expired_leases) is unchanged throughout.

create or replace function public.claim_jobs(
  p_worker text, p_limit integer default 1, p_kinds text[] default null, p_within_seconds integer default null
)
returns setof public.jobs
language plpgsql security definer set search_path = ''
as $$
declare
  j public.jobs;
  v_strict boolean := app.feature_enabled('strict_claim_filter');
begin
  if p_within_seconds is not null and p_within_seconds < 1 then
    return;
  end if;
  for j in
    with due as (
      select id from public.jobs
       where status in ('queued', 'retry_scheduled') and run_after <= app.now()
         and (p_kinds is null or kind = any (p_kinds))
         and (p_within_seconds is null or not v_strict or timeout_seconds <= p_within_seconds)
       order by (p_within_seconds is null or timeout_seconds <= p_within_seconds) desc,
                run_after, created_at
       limit greatest(p_limit, 0)
       for update skip locked
    )
    update public.jobs t set
      status = 'running', attempts = t.attempts + 1, lease_token = gen_random_uuid(),
      locked_by = p_worker, locked_until = app.now() + make_interval(secs => t.timeout_seconds)
    from due where t.id = due.id
    returning t.*
  loop
    if j.kind = 'pif_generation' then
      update public.generation_jobs
         set status = 'running', attempt_count = attempt_count + 1
       where id = (j.payload ->> 'generation_job_id')::uuid;
    end if;
    return next j;
  end loop;
end;
$$;

drop function public.job_queue_health();
drop function app.reap_expired_leases_bounded(integer);
drop index public.jobs_running_lease_idx;
delete from app.feature_flags where key = 'inline_reap';
