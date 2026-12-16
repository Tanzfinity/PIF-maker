-- Milestone 6 Stage 4.1: claim deadlines (REL-M1, REL-N3; docs/reviews/milestone-6-stage-4-proposal.md).
--
-- Before: claim_jobs only ORDERED candidates by whether their lease fitted the caller's remaining
-- budget, so a job whose timeout exceeded the remaining time was still claimed when nothing
-- shorter was due. Its lease then outlived the function invocation and the job could only finish
-- through lease expiry and the reaper.
--
-- After:
--   1. claim_jobs(p_worker, p_limit, p_kinds, p_within_seconds) claims ONLY jobs whose
--      timeout_seconds <= p_within_seconds (the caller's true remaining budget minus a safety
--      margin). The filter is behind the flag strict_claim_filter (on); switching it off restores
--      the Milestone 2 ordering behaviour. p_within_seconds null means "no budget" (tests, tools).
--   2. app.job_max_timeout_seconds() = 45: the longest lease any job may ask for. The drain budget
--      (JOB_DRAIN_BUDGET_SECONDS 50) minus the margin (JOB_CLAIM_MARGIN_SECONDS 5) must be at least
--      this, which lib/config.ts validates, so every job fits a fresh invocation and none starves.
--   3. enqueue_job refuses a timeout outside 1..45 (JOB_TIMEOUT_OUT_OF_RANGE) and defaults to 45.
--   4. Jobs not yet finished that carry a longer timeout (from before this migration) are
--      normalised to 45 so they remain claimable. Finished rows are left untouched.

insert into app.feature_flags (key, enabled, note) values
  ('strict_claim_filter', true, 'Stage 4.1: claim_jobs claims only jobs whose lease fits the remaining budget')
on conflict (key) do nothing;

create function app.job_max_timeout_seconds() returns integer
language sql immutable set search_path = ''
as $$ select 45 $$;
revoke all on function app.job_max_timeout_seconds() from public, anon, authenticated;
grant execute on function app.job_max_timeout_seconds() to service_role;

update public.jobs set timeout_seconds = app.job_max_timeout_seconds()
 where status in ('queued', 'retry_scheduled', 'running')
   and timeout_seconds > app.job_max_timeout_seconds();

create or replace function public.enqueue_job(
  p_kind text, p_org uuid, p_payload jsonb, p_key text,
  p_run_after timestamptz default null, p_max_attempts integer default 3, p_timeout_seconds integer default 45
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  if p_timeout_seconds is null or p_timeout_seconds < 1 or p_timeout_seconds > app.job_max_timeout_seconds() then
    raise exception 'JOB_TIMEOUT_OUT_OF_RANGE' using errcode = '22023',
      detail = format('timeout %s s is outside 1..%s s', p_timeout_seconds, app.job_max_timeout_seconds());
  end if;
  insert into public.jobs (kind, organisation_id, payload, idempotency_key, run_after, max_attempts, timeout_seconds)
  values (p_kind, p_org, coalesce(p_payload, '{}'), p_key, coalesce(p_run_after, app.now()),
          p_max_attempts, p_timeout_seconds)
  on conflict (idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.jobs where idempotency_key = p_key;
  end if;
  return v_id;
end;
$$;
revoke all on function public.enqueue_job(text, uuid, jsonb, text, timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.enqueue_job(text, uuid, jsonb, text, timestamptz, integer, integer) to service_role;

drop function public.claim_jobs(text, integer, text[], integer);

create function public.claim_jobs(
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

revoke all on function public.claim_jobs(text, integer, text[], integer) from public, anon, authenticated;
grant execute on function public.claim_jobs(text, integer, text[], integer) to service_role;
