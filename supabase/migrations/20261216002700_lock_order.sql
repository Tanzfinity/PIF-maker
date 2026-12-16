-- Milestone 6 Stage 4.4: one lock order for PIF generation, and duplicate-output guards.
--
-- Approved order (authorisation condition 3): credit balance -> generation job -> job.
-- commit_generation already used it. The failure paths used the reverse (job -> generation job ->
-- balance): fail_job, the cron reaper, the inline reaper inside claim_jobs, cancel_job and
-- requeue_job. A worker committing while its job was being failed or reaped ended in a deadlock
-- (40P01), reproduced in tests/integration/jobs/lock-order.test.ts before this migration.
--
-- * app.lock_job_ordered takes the three locks in the approved order. A single-job caller waits
--   (fail_job, cancel_job, requeue_job). A caller that loops over many jobs never waits while it
--   holds locks: it skips a job whose rows are busy (reapers, reservation sweep); the job is
--   picked up by the next run. Other job kinds keep their job-only locking.
-- * claim_jobs locks the job (skip locked, as before) and then the generation job with SKIP
--   LOCKED: it never waits for a commit in progress; it leaves that job for a later claim.
-- * commit_generation refuses an expired lease (LEASE_EXPIRED, retryable) even before it is
--   reaped, and replays: the same path and SHA-256 after a successful commit return the existing
--   document (a lost response, B6). The unique index on (storage_bucket, storage_path) stays.
-- * D56: a reservation whose generation job is queued, running or waiting to retry is never
--   released by release_reservation (RESERVATION_IN_USE) or the expiry sweep. The dead-letter path
--   (app.on_job_dead) still releases, and so does the sweep when the job ended outside the queue.

create or replace function app.lock_job_ordered(p_job_id uuid, p_wait boolean)
returns public.jobs
language plpgsql security definer set search_path = ''
as $$
declare
  j public.jobs;
  v_kind text;
  v_gen uuid;
  v_org uuid;
begin
  select kind, (payload ->> 'generation_job_id')::uuid into v_kind, v_gen from public.jobs where id = p_job_id;
  if not found then return null; end if;
  if v_kind = 'pif_generation' then
    select organisation_id into v_org from public.generation_jobs where id = v_gen;
    if v_org is not null then
      if p_wait then
        perform app.lock_balance(v_org);
        perform 1 from public.generation_jobs where id = v_gen for update;
      else
        perform 1 from public.credit_balances where organisation_id = v_org for update skip locked;
        if not found then
          if not exists (select 1 from public.credit_balances where organisation_id = v_org) then
            raise exception 'NOT_FOUND: organisation % has no credit balance', v_org using errcode = 'P0002';
          end if;
          return null;
        end if;
        perform 1 from public.generation_jobs where id = v_gen for update skip locked;
        if not found then return null; end if;
      end if;
    end if;
  end if;
  if p_wait then
    select * into j from public.jobs where id = p_job_id for update;
  else
    select * into j from public.jobs where id = p_job_id for update skip locked;
  end if;
  return j;
end;
$$;
revoke all on function app.lock_job_ordered(uuid, boolean) from public, anon, authenticated;
grant execute on function app.lock_job_ordered(uuid, boolean) to service_role;

create or replace function public.fail_job(p_job_id uuid, p_lease uuid, p_code text, p_detail text, p_retryable boolean default true)
returns public.job_status
language plpgsql security definer set search_path = ''
as $$
declare j public.jobs;
begin
  j := app.lock_job_ordered(p_job_id, true);
  if j.id is null or j.status <> 'running' or j.lease_token is distinct from p_lease then
    return null; -- stale lease: another worker owns the job now
  end if;
  return app.fail_job_internal(j, p_code, p_detail, p_retryable);
end;
$$;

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
$$;

create or replace function public.cancel_job(p_job_id uuid, p_admin uuid, p_reason text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare j public.jobs;
begin
  if not app.is_platform_admin(p_admin) then
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
  end if;
  if char_length(coalesce(trim(p_reason), '')) < 3 then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  j := app.lock_job_ordered(p_job_id, true);
  if j.id is null or j.status not in ('queued', 'retry_scheduled') then
    return false;
  end if;
  update public.jobs set status = 'cancelled', last_error_code = 'CANCELLED'
   where id = j.id
  returning * into j;
  perform app.on_job_dead(j, 'cancelled');
  perform app.audit(j.organisation_id, p_admin, 'admin', 'job.cancelled', 'jobs', j.id::text,
    jsonb_build_object('reason', p_reason, 'kind', j.kind));
  return true;
end;
$$;

create or replace function app.requeue_job_impl(p_job_id uuid, p_admin uuid, p_reason text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  j public.jobs;
  g public.generation_jobs;
  v_res public.credit_reservations;
  v_charge public.charge_type;
begin
  if not app.is_platform_admin(p_admin) then
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
  end if;
  if char_length(coalesce(trim(p_reason), '')) < 3 then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  j := app.lock_job_ordered(p_job_id, true);
  if j.id is null or j.status not in ('dead', 'cancelled') then
    return false;
  end if;
  if j.kind = 'pif_generation' then
    -- Balance and generation job are already locked, in that order, by lock_job_ordered.
    select * into g from public.generation_jobs where id = (j.payload ->> 'generation_job_id')::uuid;
    select charge_type into v_charge from public.pif_versions where id = g.pif_version_id;
    if g.kind = 'version' and v_charge = 'credit'
       and not exists (select 1 from public.credit_reservations where pif_version_id = g.pif_version_id and status in ('held', 'consumed')) then
      perform app.ensure_allowance_locked(g.organisation_id);
      v_res := app.hold_credit(g.organisation_id, p_admin, g.pif_version_id, 'requeue:' || j.id || ':' || j.attempts,
                               app.now() + interval '30 minutes');
      if v_res.id is null then
        raise exception 'INSUFFICIENT_CREDITS: cannot requeue without a credit' using errcode = 'P0001';
      end if;
    end if;
    update public.generation_jobs set status = 'queued', error_code = null, completed_at = null,
           reservation_id = coalesce(v_res.id, reservation_id)
     where id = g.id;
  end if;
  update public.jobs set status = 'queued', attempts = 0, run_after = app.now(), dead_at = null,
         last_error_code = null, last_error_detail = null
   where id = j.id;
  perform app.audit(j.organisation_id, p_admin, 'admin', 'job.requeued', 'jobs', j.id::text,
    jsonb_build_object('reason', p_reason, 'kind', j.kind));
  return true;
end;
$$;

create or replace function public.commit_generation(
  p_generation_job_id uuid, p_lease uuid, p_storage_path text, p_sha256 text, p_size_bytes bigint,
  p_render jsonb default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  g public.generation_jobs;
  j public.jobs;
  v public.pif_versions;
  d public.pif_documents;
  v_doc uuid;
  v_rendition integer;
begin
  select * into g from public.generation_jobs where id = p_generation_job_id;
  if not found then
    raise exception 'NOT_FOUND: generation job' using errcode = 'P0002';
  end if;
  perform app.lock_balance(g.organisation_id);
  select * into g from public.generation_jobs where id = p_generation_job_id for update;
  select * into j from public.jobs where id = g.job_id for update;
  -- Replay of a commit that already succeeded (its response was lost): the same object returns
  -- the same document. Nothing is charged, inserted or audited again.
  if g.status = 'succeeded' and g.output_document_id is not null then
    select * into d from public.pif_documents where id = g.output_document_id;
    if d.storage_path = p_storage_path and d.sha256 = p_sha256 then
      return d.id;
    end if;
  end if;
  if j.status <> 'running' or j.lease_token is distinct from p_lease then
    raise exception 'STALE_LEASE: job is no longer owned by this worker' using errcode = 'P0001';
  end if;
  if j.locked_until is null or j.locked_until <= app.now() then
    -- Not yet reaped, but the lease is over: a reaper may hand the job to another worker at any
    -- moment, so this worker must not commit. Retryable: the next attempt reuses the stored object.
    raise exception 'LEASE_EXPIRED: the lease ended before the commit' using errcode = 'P0001';
  end if;
  select * into v from public.pif_versions where id = g.pif_version_id;

  select coalesce(max(rendition_no), 0) + 1 into v_rendition from public.pif_documents where pif_version_id = v.id;
  insert into public.pif_documents (
    organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename, mime_type,
    size_bytes, sha256, status, source_type, pif_version_id, rendition_no, uploaded_by, render_metadata)
  values (
    g.organisation_id, v.pif_record_id, 'generated_pif', 'generated', p_storage_path,
    'PIF-v' || v.major_no || '.' || v.minor_no || '-r' || v_rendition || '.pdf', 'application/pdf',
    p_size_bytes, p_sha256, 'available', 'system', v.id, v_rendition, g.requested_by, p_render)
  returning id into v_doc;

  if v.generated_at is null then
    update public.pif_versions set generated_at = app.now() where id = v.id;
    update public.pif_records set lifecycle_status = 'generated' where id = v.pif_record_id and lifecycle_status = 'draft';
  end if;
  if g.reservation_id is not null then
    perform app.consume_reservation_locked(g.reservation_id, g.requested_by);
  end if;
  update public.generation_jobs set status = 'succeeded', output_document_id = v_doc, completed_at = app.now()
   where id = g.id;
  perform public.complete_job(j.id, p_lease, jsonb_build_object('document_id', v_doc));
  perform app.audit(g.organisation_id, g.requested_by, 'system', 'pif.generated', 'pif_documents', v_doc::text,
    jsonb_build_object('version_id', v.id, 'rendition', v_rendition, 'sha256', p_sha256,
                       'charged', g.reservation_id is not null));
  return v_doc;
end;
$$;

-- D56: never release a reservation that a queued or running generation still depends on.
create or replace function public.release_reservation(p_reservation_id uuid, p_reason text, p_key text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_org uuid;
begin
  select organisation_id into v_org from public.credit_reservations where id = p_reservation_id;
  if v_org is null then return false; end if;
  perform app.lock_balance(v_org);
  perform 1 from public.generation_jobs where reservation_id = p_reservation_id for update;
  -- In use = its queue job is still live. A generation row left 'queued' by a job that ended
  -- outside the queue does not keep the credit held (the sweep repairs that row).
  if exists (select 1 from public.generation_jobs g join public.jobs j on j.id = g.job_id
              where g.reservation_id = p_reservation_id and j.status in ('queued', 'running', 'retry_scheduled')) then
    raise exception 'RESERVATION_IN_USE: the generation using this credit is queued or running'
      using errcode = 'P0001';
  end if;
  return app.release_reservation_locked(p_reservation_id, p_reason, p_key);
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
