-- Rollback for 20261216002900_billing_fanout_lanes.sql (forward-only: apply as a new migration).
-- A faster, partial rollback needs no migration:
--   update app.feature_flags set enabled = false where key in ('billing_fanout', 'job_lanes');
-- (billing_fanout off: billing_daily does all the work in one job again; job_lanes off: due order.)
-- This restores the 2700 claim_jobs and removes the planner and lane functions. Batch jobs already
-- queued stay in the queue; with the 2900 code rolled back they have no handler and end as dead
-- after their attempts (nothing is charged or granted by them). The flags are switched off, not
-- deleted.

CREATE OR REPLACE FUNCTION public.claim_jobs(p_worker text, p_limit integer DEFAULT 1, p_kinds text[] DEFAULT NULL::text[], p_within_seconds integer DEFAULT NULL::integer)
 RETURNS SETOF jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c record;
  j public.jobs;
  v_strict boolean := app.feature_enabled('strict_claim_filter');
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
$function$

;

drop function if exists public.plan_billing_batches(date, integer);
drop function if exists app.lane_promote_seconds();
drop function if exists app.job_lane(text);
update app.feature_flags set enabled = false where key in ('billing_fanout', 'job_lanes');
