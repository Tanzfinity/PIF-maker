-- Milestone 6 Stage 4.9 finding: claim_jobs without head-of-line blocking.
--
-- Found during the Stage 4.9 regression: claim_jobs (since migration 2700) gave each candidate a
-- slot of the claim's limit before checking whether a pif_generation candidate could be taken.
-- * A generation whose row is locked by a commit in progress was skipped, and with limit 1 the
--   claim returned nothing although other jobs were due (the drain stopped early).
-- * A pif_generation job with no generation record (only a coding error can enqueue one: the
--   request functions always create both) was skipped for ever. Once promoted into the first lane
--   by age it would have taken every claim's only slot and stopped the whole queue.
-- * A generation_job_id that is not a UUID made the claim query itself fail for every caller.
-- Now a skipped generation uses no slot (up to 5 passes, each locking only the rows still needed), a job
-- without a generation record is dead-lettered as INVALID_PAYLOAD (it has no reservation, so no
-- credit is touched), and the id is read defensively. Order, lanes, ageing, the budget filter and
-- the lock order (job row, then generation row with SKIP LOCKED; balance never) are unchanged.
-- Each pass locks only as many rows as are still needed, so concurrent workers do not hide due
-- jobs from each other; a skipped generation's job row stays locked until the call ends.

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
  v_claimed integer := 0;
  v_pass integer;
  v_seen integer;
  v_skipped uuid[] := '{}';
begin
  if app.feature_enabled('inline_reap') then
    perform app.reap_expired_leases_bounded(10);
  end if;
  if p_within_seconds is not null and p_within_seconds < 1 then
    return;
  end if;
  if coalesce(p_limit, 0) < 1 then
    return;
  end if;
  -- Lock only as many candidates as are still needed (other workers skip locked rows, so locking
  -- more would hide due jobs from them). A generation that cannot be taken now uses no slot: it is
  -- remembered and the next pass looks further, at most 5 passes.
  for v_pass in 1..5 loop
    exit when v_claimed >= p_limit;
    v_seen := 0;
    for c in
      select id, kind,
             case when payload ->> 'generation_job_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (payload ->> 'generation_job_id')::uuid end as generation_job_id
        from public.jobs
       where status in ('queued', 'retry_scheduled') and run_after <= app.now()
         and (p_kinds is null or kind = any (p_kinds))
         and (p_within_seconds is null or not v_strict or timeout_seconds <= p_within_seconds)
         and not (id = any (v_skipped))
       order by (p_within_seconds is null or timeout_seconds <= p_within_seconds) desc,
                case when not v_lanes or run_after < v_promote then 0 else app.job_lane(kind) end,
                run_after, created_at
       limit p_limit - v_claimed
       for update skip locked
    loop
      v_seen := v_seen + 1;
      if c.kind = 'pif_generation' then
        -- Never wait here while holding the job row: a commit in progress holds the balance and the
        -- generation job and then needs the job. Leave the job for a later claim instead.
        perform 1 from public.generation_jobs where id = c.generation_job_id for update skip locked;
        if not found then
          -- No generation row at all (only a coding error can enqueue such a job): it can never
          -- run. Dead-letter it so it does not take every claim's slot. No generation row means no
          -- reservation, so nothing to release (on_job_dead would find nothing either).
          if not exists (select 1 from public.generation_jobs where id = c.generation_job_id) then
            update public.jobs set status = 'dead', lease_token = null, locked_by = null, locked_until = null,
                   last_error_code = 'INVALID_PAYLOAD',
                   last_error_detail = 'pif_generation job without a generation record', dead_at = app.now()
             where id = c.id;
          end if;
          v_skipped := v_skipped || c.id;
          continue;
        end if;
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
      v_claimed := v_claimed + 1;
      return next j;
    end loop;
    -- Nothing skipped in this pass means nothing more can be found by looking again.
    exit when v_seen = 0 or cardinality(v_skipped) = 0;
  end loop;
end;
$$;

revoke all on function public.claim_jobs(text, integer, text[], integer) from public, anon, authenticated;
grant execute on function public.claim_jobs(text, integer, text[], integer) to service_role;
