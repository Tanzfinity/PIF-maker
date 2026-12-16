-- Milestone 6 Stage 4.3: liveness and queue health (REL-M3, REL-L3, REL-N5;
-- docs/reviews/milestone-6-stage-4-proposal.md, Stage 4 authorisation condition 1).
--
-- 1. Inline reaping. Before it claims, claim_jobs reaps at most 10 expired leases
--    (FOR UPDATE SKIP LOCKED, oldest lease first), behind the flag inline_reap. A job whose worker
--    died is therefore recovered by the next ordinary dispatch, without waiting for the cron
--    backstop, and is due at once (it has already waited out its lease); the cron reaper
--    (reap_expired_leases, with the usual retry backoff) stays unchanged. Two workers can never reap the same job:
--    the row lock is skipped by the second, and the reaped row is no longer 'running'.
--    A stale worker that is still alive keeps its old lease token, which complete_job, fail_job,
--    commit_generation and record_pif_export all refuse.
-- 2. A partial index on jobs (locked_until) where status = 'running' for both reapers.
-- 3. job_queue_health(): read-only, service role only, no customer content (kinds, error codes,
--    counts, ages and job/reservation ids only).

insert into app.feature_flags (key, enabled, note) values
  ('inline_reap', true, 'Stage 4.3: claim_jobs reaps up to 10 expired leases before claiming')
on conflict (key) do nothing;

create index jobs_running_lease_idx on public.jobs (locked_until) where status = 'running';

create function app.reap_expired_leases_bounded(p_limit integer) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  j public.jobs;
  v_count integer := 0;
begin
  for j in select * from public.jobs
            where status = 'running' and locked_until < app.now()
            order by locked_until
            limit greatest(p_limit, 0)
            for update skip locked loop
    perform app.fail_job_internal(j, 'LEASE_EXPIRED', 'worker lease expired', true);
    -- The job already waited out its whole lease: no further backoff, so the claim that follows
    -- in the same call can take it over (bounded by max_attempts, so a job that keeps killing its
    -- worker still ends as dead after its last attempt).
    update public.jobs set run_after = app.now() where id = j.id and status = 'retry_scheduled';
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.reap_expired_leases_bounded(integer) from public, anon, authenticated;
grant execute on function app.reap_expired_leases_bounded(integer) to service_role;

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
  if app.feature_enabled('inline_reap') then
    perform app.reap_expired_leases_bounded(10);
  end if;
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
revoke all on function public.claim_jobs(text, integer, text[], integer) from public, anon, authenticated;
grant execute on function public.claim_jobs(text, integer, text[], integer) to service_role;

-- Queue health for the cron tick (warning codes in the log) and the future Admin Console.
-- "Retried" counts jobs whose latest attempt was a retry (attempts > 1) and that changed in the
-- window; the queue keeps no per-attempt history, so a job retried twice counts once.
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
