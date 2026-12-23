-- Rollback of 20261223003920_job_recovery_isolation. DEVELOPMENT ONLY.
--
-- It restores the recovery and sweep functions of migration 2700 and the health report of migration 2800 word
-- for word, which RE-OPENS R-1: one job that cannot be recovered blocks the recovery of every organisation, and
-- a job can again change a record that belongs to another organisation.
--
-- * It deletes the failure records. Export app.job_recovery_failures first if they are needed.
-- * Jobs already ended (RECOVERY_FAILED) stay dead. The restored sweep still returns their held credits.
--
-- Guard: refuses unless the session or transaction states that this is a development database:
--   set pif.allow_pre_3920_rollback = 'development';
-- It is a statement by the person running this file: nothing here can detect what the database is used for.
--
-- The guard and the whole rollback are ONE statement, on purpose. psql -f continues with the next statement after
-- an error (unless ON_ERROR_STOP is set), so a guard in a statement of its own does not stop the rest. Keep it so:
-- never add a statement outside this block. A refusal, or any later error, changes nothing, in every client.
-- psql -f still exits with code 0 after an error: read its output, or set ON_ERROR_STOP.
--
-- Apply before the rollbacks of earlier migrations (newest first).

do $rollback$
begin
  if to_regclass('app.job_recovery_failures') is null then
    raise exception 'M3920_ROLLBACK: migration 20261223003920 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3920_rollback', true), '') <> 'development' then
    raise exception 'M3920_ROLLBACK_REFUSED: this rollback re-opens R-1 and deletes the recovery failure records. '
      'In a development database only, set pif.allow_pre_3920_rollback to development in this transaction.';
  end if;

-- Not indented: the definitions below are those of migrations 2700 and 2800, word for word.

create or replace function public.reap_expired_leases()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  j public.jobs;
  v_count integer := 0;
begin
  for v_id in select id from public.jobs where status = 'running' and locked_until < app.now() order by locked_until loop
    j := app.lock_job_ordered(v_id, false);
    continue when j.id is null or j.status <> 'running' or j.locked_until >= app.now();
    perform app.fail_job_internal(j, 'LEASE_EXPIRED', 'worker lease expired', true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create or replace function app.reap_expired_leases_bounded(p_limit integer)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  j public.jobs;
  v_count integer := 0;
begin
  for v_id in select id from public.jobs
               where status = 'running' and locked_until < app.now()
               order by locked_until
               limit greatest(p_limit, 0) loop
    j := app.lock_job_ordered(v_id, false);
    continue when j.id is null or j.status <> 'running' or j.locked_until >= app.now();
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

create or replace function public.sweep_expired_reservations()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select cr.id, cr.organisation_id from public.credit_reservations cr
     where cr.status = 'held' and cr.expires_at < app.now()
     order by cr.expires_at, cr.id
  loop
    -- Loops over many organisations: never wait while holding locks; a busy one is swept next run.
    perform 1 from public.credit_balances where organisation_id = r.organisation_id for update skip locked;
    continue when not found;
    perform 1 from public.generation_jobs where reservation_id = r.id for update skip locked;
    continue when exists (select 1 from public.generation_jobs where reservation_id = r.id)
              and not found;
    -- Re-checked under the locks (D56): a queued, running or retrying job still needs its credit.
    continue when exists (select 1 from public.generation_jobs g join public.jobs j on j.id = g.job_id
                           where g.reservation_id = r.id and j.status in ('queued', 'running', 'retry_scheduled'));
    if app.release_reservation_locked(r.id, 'reservation expired', 'release:' || r.id) then
      -- A generation row whose job ended outside the queue is closed as failed.
      update public.generation_jobs set status = 'failed', error_code = 'RESERVATION_EXPIRED', completed_at = app.now()
       where reservation_id = r.id and status in ('queued', 'running');
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

create or replace function public.job_queue_health(p_scan_review_days integer default 7) returns jsonb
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
        left join public.jobs j on j.id = g.job_id), '[]'::jsonb),
    -- D57: uploads still waiting for the scanner after the review threshold (manual review).
    'awaiting_scan_over_review', coalesce((
      select jsonb_agg(jsonb_build_object('document_id', id, 'reason', reason, 'waiting_days', days)
               order by since)
        from (select id, coalesce(scan_result ->> 'reason', 'no_scanner') as reason,
                     coalesce((scan_result ->> 'since')::timestamptz, created_at) as since,
                     floor(extract(epoch from app.now() - coalesce((scan_result ->> 'since')::timestamptz, created_at))
                           / 86400)::bigint as days
                from public.pif_documents
               where status = 'quarantined' and storage_bucket = 'quarantine'
                 and scan_result ->> 'verdict' = 'unavailable'
                 and coalesce((scan_result ->> 'since')::timestamptz, created_at)
                     < app.now() - make_interval(days => greatest(p_scan_review_days, 1))
               order by 3 limit 50) s), '[]'::jsonb)
  );
$$;

drop function app.recover_expired_job(uuid, boolean);
drop function app.dead_letter_unrecoverable(uuid, text);
drop function app.recovery_target_owned(public.jobs);
drop function app.recovery_error_action(text);
drop table app.job_recovery_failures;

end $rollback$;
