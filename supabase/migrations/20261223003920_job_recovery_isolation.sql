-- R-1: job recovery isolation. One expired job, or one expired reservation, that cannot be processed no longer
-- rolls back the recovery of every other organisation's work.
--
-- Approved specification: docs/reviews/r1-job-isolation-specification.md. Owner decisions Q1 to Q5 and Option A
-- (23 December 2026): docs/reviews/r1-job-isolation-owner-decisions.md. Number 3900 stays reserved (OD-2b).
--
-- * Each job and each reservation is handled in its own subtransaction. An error in its own data ends and
--   records that job only; a lock conflict leaves it for the next pass.
-- * A genuine LOT_DRIFT (PL001; D-R3-3, Option A) and every database-wide fault still stop the whole pass.
-- * Option A: before the existing recovery functions run, the record named by the payload must belong to the
--   job. Those functions find it from the payload, and a wrong but readable id raises no error.
-- * No credit, lot or ledger row is ever changed by the isolation. A held credit stays held until the sweep
--   returns it, and its generation stays open meanwhile, so it cannot be repeated without a credit.
--
-- Unchanged: claim_jobs, lock_job_ordered, fail_job, fail_job_internal, on_job_dead, release_reservation_locked,
-- commit_generation, every credit function and every policy. No existing row is changed.

-- ---------------------------------------------------------------------------
-- What could not be recovered: identifiers and codes only, never a message or a payload value
-- ---------------------------------------------------------------------------
create table app.job_recovery_failures (
  subject_type text not null check (subject_type in ('job', 'reservation')),
  subject_id uuid not null,
  organisation_id uuid references public.organisations (id) on delete cascade,
  kind text,
  stage text not null check (stage in ('lease_recovery', 'reservation_sweep')),
  sqlstate text not null check (sqlstate ~ '^[0-9A-Z]{5}$'),
  occurrences integer not null default 1 check (occurrences >= 1),
  first_seen_at timestamptz not null default app.now(),
  last_seen_at timestamptz not null default app.now(),
  primary key (subject_type, subject_id)
);
create index job_recovery_failures_organisation_idx on app.job_recovery_failures (organisation_id);
create index job_recovery_failures_last_seen_idx on app.job_recovery_failures (last_seen_at);
alter table app.job_recovery_failures enable row level security;
revoke all on table app.job_recovery_failures from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Rules
-- ---------------------------------------------------------------------------
-- A closed list: an unknown error is treated as a fault of the database, not of the job, so that a faulty
-- release cannot end healthy jobs one after another.
create function app.recovery_error_action(p_sqlstate text) returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_sqlstate = 'PL001' then 'stop'
    when left(p_sqlstate, 2) in ('21', '22', '23') or p_sqlstate in ('P0001', 'P0002') then 'isolate'
    when left(p_sqlstate, 2) = '40' or p_sqlstate = '55P03' then 'skip'
    else 'stop'
  end;
$$;
revoke all on function app.recovery_error_action(text) from public, anon, authenticated, service_role;

-- Option A. True when the record that recovery would change belongs to this job. Both identities compared are
-- stored ones (the job row and the target row). data_requests has no link to its job, so its organisation decides.
-- The id is read first, so an unreadable one always raises 22P02, whatever plan the lookup gets.
create function app.recovery_target_owned(j public.jobs) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_id uuid := (j.payload ->> case j.kind when 'pif_generation' then 'generation_job_id'
                                          when 'pif_export' then 'export_id'
                                          when 'data_export' then 'request_id' end)::uuid;
begin
  return case j.kind
    when 'pif_generation' then exists (
      select 1 from public.generation_jobs g
       where g.id = v_id and g.organisation_id = j.organisation_id and g.job_id = j.id)
    when 'pif_export' then exists (
      select 1 from public.pif_exports e
       where e.id = v_id and e.organisation_id = j.organisation_id and e.job_id = j.id)
    when 'data_export' then exists (
      select 1 from public.data_requests r
       where r.id = v_id and r.organisation_id = j.organisation_id and r.kind = 'data_export')
    else true
  end;
end;
$$;
revoke all on function app.recovery_target_owned(public.jobs) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Ends one job that recovery cannot process, and records it
-- ---------------------------------------------------------------------------
-- Finds related rows by their link to the job, never by the payload. Never touches a balance, reservation,
-- allowance, lot or ledger row. Returns false when the job is left for the next pass.
-- Locks: a generation job, job or export that is busy is never waited for (skip locked). Saving the failure
-- record can wait: for the organisation's row (foreign key check) while another transaction holds it for update,
-- or for the same failure record while another pass writes it. The caller's lock and statement timeouts apply.
create function app.dead_letter_unrecoverable(p_job uuid, p_sqlstate text) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  j public.jobs;
  g public.generation_jobs;
  v_org uuid;
  v_export uuid;
  v_state text;
begin
  select organisation_id into v_org from public.jobs where id = p_job;
  -- Approved lock order: generation job, then job (the balance is not needed).
  select * into g from public.generation_jobs where job_id = p_job and organisation_id = v_org
     for update skip locked;
  if not found and exists (select 1 from public.generation_jobs where job_id = p_job and organisation_id = v_org) then
    return false;
  end if;
  select * into j from public.jobs where id = p_job for update skip locked;
  if j.id is null or j.status <> 'running' or j.locked_until >= app.now() then
    return false;
  end if;
  select id into v_export from public.pif_exports
   where job_id = p_job and organisation_id = v_org and status = 'queued' for update skip locked;
  if not found and exists (select 1 from public.pif_exports
                            where job_id = p_job and organisation_id = v_org and status = 'queued') then
    return false;
  end if;

  update public.jobs
     set status = 'dead', lease_token = null, locked_by = null, locked_until = null, dead_at = app.now(),
         last_error_code = 'RECOVERY_FAILED',
         last_error_detail = 'recovery could not process this job (error code ' || p_sqlstate || ')'
   where id = j.id;
  -- While a credit is held the generation stays open: closed, it could be requested again without a credit.
  -- The sweep returns the credit and closes the generation together.
  update public.generation_jobs
     set status = 'dead', error_code = 'RECOVERY_FAILED', completed_at = app.now()
   where id = g.id and status in ('queued', 'running')
     and not exists (select 1 from public.credit_reservations r
                      where r.status = 'held' and (r.id = g.reservation_id or r.pif_version_id = g.pif_version_id));
  update public.pif_exports set status = 'failed', error_code = 'RECOVERY_FAILED', completed_at = app.now()
   where id = v_export;
  insert into app.job_recovery_failures (subject_type, subject_id, organisation_id, kind, stage, sqlstate)
  values ('job', j.id, j.organisation_id, j.kind, 'lease_recovery', p_sqlstate)
  on conflict (subject_type, subject_id) do update
     set sqlstate = excluded.sqlstate, occurrences = app.job_recovery_failures.occurrences + 1,
         last_seen_at = excluded.last_seen_at;
  return true;
exception when others then
  get stacked diagnostics v_state = returned_sqlstate;
  case app.recovery_error_action(v_state)
    when 'stop' then raise;
    when 'isolate' then
      -- Identifier and code only: the message can repeat a stored value.
      raise warning 'job recovery: job % could not be isolated (error code %)', p_job, v_state;
    else null;
  end case;
  return false;
end;
$$;
revoke all on function app.dead_letter_unrecoverable(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Recovers one expired job
-- ---------------------------------------------------------------------------
-- p_immediate: the job already waited out its whole lease, so no further backoff (inline recovery in claim_jobs).
create function app.recover_expired_job(p_job uuid, p_immediate boolean) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  s public.jobs;
  j public.jobs;
  v_state text;
begin
  begin -- subtransaction: everything below is undone if this job fails
    select * into s from public.jobs where id = p_job;
    if s.id is null or s.status <> 'running' or s.locked_until >= app.now() then
      return false;
    end if;
    if app.recovery_target_owned(s) then
      j := app.lock_job_ordered(p_job, false);
      -- The payload that was checked is the payload the functions below use.
      if j.id is null or j.status <> 'running' or j.locked_until >= app.now()
         or (j.kind, j.organisation_id, j.payload) is distinct from (s.kind, s.organisation_id, s.payload) then
        return false;
      end if;
      perform app.fail_job_internal(j, 'LEASE_EXPIRED', 'worker lease expired', true);
      if p_immediate then
        update public.jobs set run_after = app.now() where id = j.id and status = 'retry_scheduled';
      end if;
      return true;
    end if;
    v_state := 'JT001'; -- job target: the named record is missing or belongs to another job or organisation
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    case app.recovery_error_action(v_state)
      when 'stop' then raise; -- the same code, message, detail and hint
      when 'skip' then return false;
      else null;
    end case;
  end;
  return app.dead_letter_unrecoverable(p_job, v_state);
end;
$$;
revoke all on function app.recover_expired_job(uuid, boolean) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The passes: same order, limits and return value; only the loop bodies change
-- ---------------------------------------------------------------------------
create or replace function public.reap_expired_leases()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_count integer := 0;
begin
  for v_id in select id from public.jobs where status = 'running' and locked_until < app.now() order by locked_until loop
    if app.recover_expired_job(v_id, false) then
      v_count := v_count + 1;
    end if;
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
  v_count integer := 0;
begin
  for v_id in select id from public.jobs
               where status = 'running' and locked_until < app.now()
               order by locked_until
               limit greatest(p_limit, 0) loop
    if app.recover_expired_job(v_id, true) then
      v_count := v_count + 1;
    end if;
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
  v_state text;
  v_count integer := 0;
begin
  for r in
    select cr.id, cr.organisation_id from public.credit_reservations cr
     where cr.status = 'held' and cr.expires_at < app.now()
     order by cr.expires_at, cr.id
  loop
    begin -- subtransaction: this reservation only
      -- Loops over many organisations: a busy balance or generation job is not waited for, but swept next run.
      -- Writes with a foreign key (ledger, failure record) can still wait for a locked organisation row.
      perform 1 from public.credit_balances where organisation_id = r.organisation_id for update skip locked;
      if not found then
        if not exists (select 1 from public.credit_balances where organisation_id = r.organisation_id) then
          raise exception 'NOT_FOUND: organisation has no credit balance' using errcode = 'P0002';
        end if;
        continue;
      end if;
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
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      case app.recovery_error_action(v_state)
        when 'stop' then raise; -- PL001 and database-wide faults stop the whole sweep
        when 'isolate' then
          -- The credit stays held. It is tried again on every sweep, so it recovers once the cause is corrected.
          begin -- subtransaction: a record that cannot be saved must not stop the sweep of the others
            insert into app.job_recovery_failures (subject_type, subject_id, organisation_id, stage, sqlstate)
            values ('reservation', r.id, r.organisation_id, 'reservation_sweep', v_state)
            on conflict (subject_type, subject_id) do update
               set sqlstate = excluded.sqlstate, occurrences = app.job_recovery_failures.occurrences + 1,
                   last_seen_at = excluded.last_seen_at;
          exception when others then
            get stacked diagnostics v_state = returned_sqlstate;
            case app.recovery_error_action(v_state)
              when 'stop' then raise; -- the same rules: PL001 and database-wide faults stop the whole sweep
              when 'isolate' then
                -- Identifier and code only: the message can repeat a stored value.
                raise warning 'reservation sweep: failure of % could not be recorded (error code %)', r.id, v_state;
              else null;
            end case;
          end;
        else null;
      end case;
    end;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Queue health: one added section, recovery_failures
-- ---------------------------------------------------------------------------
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
               order by 3 limit 50) s), '[]'::jsonb),
    -- R-1: every credit the sweep could not return (first), then jobs recovery ended in the last 24 hours.
    'recovery_failures', coalesce((
      select jsonb_agg(jsonb_build_object('subject_type', subject_type, 'subject_id', subject_id, 'kind', kind,
               'stage', stage, 'code', sqlstate, 'occurrences', occurrences,
               'first_seen_at', first_seen_at, 'last_seen_at', last_seen_at)
               order by subject_type desc, last_seen_at desc, subject_id)
        from (select f.* from app.job_recovery_failures f
               where (f.subject_type = 'job' and f.last_seen_at > app.now() - interval '24 hours')
                  or (f.subject_type = 'reservation' and exists (
                        select 1 from public.credit_reservations r where r.id = f.subject_id and r.status = 'held'))
               order by f.subject_type desc, f.last_seen_at desc, f.subject_id limit 50) x), '[]'::jsonb)
  );
$$;
