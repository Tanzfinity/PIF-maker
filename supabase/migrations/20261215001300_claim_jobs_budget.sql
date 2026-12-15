-- Milestone 2 fix: the drain loop claimed the oldest due job whatever its timeout, then stopped
-- when that job's timeout exceeded the remaining budget. One long job at the head of the queue
-- therefore let each worker run process a single job, starving short jobs such as malware scans.
-- claim_jobs now accepts the remaining budget and claims jobs whose lease fits inside it FIRST.
-- Longer jobs are still claimed when nothing shorter is due, exactly as before, so Milestone 1
-- behaviour is unchanged (for example, a generation job without a handler still dies and releases
-- its credit). Generation jobs (120 s) exceed the worker budget (50 s); that is recorded for
-- Milestone 5 in docs/architecture/implementation-plan.md.

drop function public.claim_jobs(text, integer, text[]);

create function public.claim_jobs(
  p_worker text, p_limit integer default 1, p_kinds text[] default null, p_prefer_within_seconds integer default null
)
returns setof public.jobs
language plpgsql security definer set search_path = ''
as $$
declare j public.jobs;
begin
  for j in
    with due as (
      select id from public.jobs
       where status in ('queued', 'retry_scheduled') and run_after <= app.now()
         and (p_kinds is null or kind = any (p_kinds))
       order by (p_prefer_within_seconds is null or timeout_seconds <= p_prefer_within_seconds) desc,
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
