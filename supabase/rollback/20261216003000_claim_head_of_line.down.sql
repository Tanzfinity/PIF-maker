-- Rollback for 20261216003000_claim_head_of_line.sql (forward-only: apply as a new migration).
-- Restores the 2900 claim_jobs (one slot per candidate). Jobs already dead-lettered as
-- INVALID_PAYLOAD stay dead; they could never have run.

create or replace function public.claim_jobs(
  p_worker text, p_limit integer default 1, p_kinds text[] default null, p_within_seconds integer default null
)
returns setof public.jobs
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  j public.jobs;
  v_strict boolean := app.feature_enabled('strict_claim_filter');
  v_lanes boolean := app.feature_enabled('job_lanes');
  v_promote timestamptz := app.now() - make_interval(secs => app.lane_promote_seconds());
begin
  if app.feature_enabled('inline_reap') then
    perform app.reap_expired_leases_bounded(10);
  end if;
  if p_within_seconds is not null and p_within_seconds < 1 then
    return;
  end if;
  for c in
    select id, kind, (payload ->> 'generation_job_id')::uuid as generation_job_id from public.jobs
     where status in ('queued', 'retry_scheduled') and run_after <= app.now()
       and (p_kinds is null or kind = any (p_kinds))
       and (p_within_seconds is null or not v_strict or timeout_seconds <= p_within_seconds)
     order by (p_within_seconds is null or timeout_seconds <= p_within_seconds) desc,
              case when not v_lanes or run_after < v_promote then 0 else app.job_lane(kind) end,
              run_after, created_at
     limit greatest(p_limit, 0)
     for update skip locked
  loop
    if c.kind = 'pif_generation' then
      -- Never wait here while holding the job row: a commit in progress holds the balance and the
      -- generation job and then needs the job. Leave the job for a later claim instead.
      perform 1 from public.generation_jobs where id = c.generation_job_id for update skip locked;
      continue when not found;
    end if;
    update public.jobs t set
      status = 'running', attempts = t.attempts + 1, lease_token = gen_random_uuid(),
      locked_by = p_worker, locked_until = app.now() + make_interval(secs => t.timeout_seconds)
     where t.id = c.id
    returning t.* into j;
    if c.kind = 'pif_generation' then
      update public.generation_jobs
         set status = 'running', attempt_count = attempt_count + 1
       where id = c.generation_job_id;
    end if;
    return next j;
  end loop;
end;
$$;

revoke all on function public.claim_jobs(text, integer, text[], integer) from public, anon, authenticated;
grant execute on function public.claim_jobs(text, integer, text[], integer) to service_role;
