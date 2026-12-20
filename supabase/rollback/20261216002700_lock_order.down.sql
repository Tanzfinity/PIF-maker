-- Rollback for 20261216002700_lock_order.sql (forward-only: apply as a new migration).
-- Restores, exactly, the definitions in force before 2700 (taken with pg_get_functiondef from a
-- database at migration 2600) and removes app.lock_job_ordered. Restoring them restores the
-- deadlock between commit_generation and the job-failure paths that 2700 fixes (see
-- tests/integration/jobs/lock-order.test.ts), so roll back only together with the code that
-- needs it. Documents committed under 2700 are unaffected.
--
-- N10 guard (migration 20261219003880): this rollback re-creates public.cancel_job(uuid, uuid, text)
-- with a caller-supplied administrator and the service_role default grants. It must never run on a
-- database where N10 is applied or was applied and rolled back (app.cancel_job_impl exists), because
-- that would re-open the AV-2 path. Development and test databases only may override it with
--   select set_config('pif.allow_pre_n10_rollback', 'development', true);
do $$
begin
  if (to_regprocedure('app.cancel_job_impl(uuid, uuid, text)') is not null
      or to_regprocedure('app.require_platform_admin_session(interval)') is not null)
     and coalesce(current_setting('pif.allow_pre_n10_rollback', true), '') <> 'development' then
    raise exception 'N10_GUARD: rollback of 2700 would restore a p_admin service-role path removed by '
      'migration 20261219003880. Development databases only: set pif.allow_pre_n10_rollback to development.';
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.commit_generation(p_generation_job_id uuid, p_lease uuid, p_storage_path text, p_sha256 text, p_size_bytes bigint, p_render jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  g public.generation_jobs;
  j public.jobs;
  v public.pif_versions;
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
  if j.status <> 'running' or j.lease_token is distinct from p_lease then
    raise exception 'STALE_LEASE: job is no longer owned by this worker' using errcode = 'P0001';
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
$function$

;

CREATE OR REPLACE FUNCTION public.fail_job(p_job_id uuid, p_lease uuid, p_code text, p_detail text, p_retryable boolean DEFAULT true)
 RETURNS job_status
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j public.jobs;
begin
  select * into j from public.jobs where id = p_job_id for update;
  if not found or j.status <> 'running' or j.lease_token is distinct from p_lease then
    return null; -- stale lease: another worker owns the job now
  end if;
  return app.fail_job_internal(j, p_code, p_detail, p_retryable);
end;
$function$

;

CREATE OR REPLACE FUNCTION public.reap_expired_leases()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  j public.jobs;
  v_count integer := 0;
begin
  for j in select * from public.jobs where status = 'running' and locked_until < app.now()
           for update skip locked loop
    perform app.fail_job_internal(j, 'LEASE_EXPIRED', 'worker lease expired', true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$

;

CREATE OR REPLACE FUNCTION app.reap_expired_leases_bounded(p_limit integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$

;

CREATE OR REPLACE FUNCTION public.cancel_job(p_job_id uuid, p_admin uuid, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j public.jobs;
begin
  if not app.is_platform_admin(p_admin) then
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
  end if;
  if char_length(coalesce(trim(p_reason), '')) < 3 then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  update public.jobs set status = 'cancelled', last_error_code = 'CANCELLED'
   where id = p_job_id and status in ('queued', 'retry_scheduled')
  returning * into j;
  if j.id is null then return false; end if;
  perform app.on_job_dead(j, 'cancelled');
  perform app.audit(j.organisation_id, p_admin, 'admin', 'job.cancelled', 'jobs', j.id::text,
    jsonb_build_object('reason', p_reason, 'kind', j.kind));
  return true;
end;
$function$

;

CREATE OR REPLACE FUNCTION app.requeue_job_impl(p_job_id uuid, p_admin uuid, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  select * into j from public.jobs where id = p_job_id for update;
  if not found or j.status not in ('dead', 'cancelled') then
    return false;
  end if;
  if j.kind = 'pif_generation' then
    select * into g from public.generation_jobs where id = (j.payload ->> 'generation_job_id')::uuid for update;
    perform app.lock_balance(g.organisation_id);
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
$function$

;

CREATE OR REPLACE FUNCTION public.release_reservation(p_reservation_id uuid, p_reason text, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_org uuid;
begin
  select organisation_id into v_org from public.credit_reservations where id = p_reservation_id;
  if v_org is null then return false; end if;
  perform app.lock_balance(v_org);
  return app.release_reservation_locked(p_reservation_id, p_reason, p_key);
end;
$function$

;

CREATE OR REPLACE FUNCTION public.sweep_expired_reservations()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select cr.id, cr.organisation_id from public.credit_reservations cr
     where cr.status = 'held' and cr.expires_at < app.now()
       and not exists (select 1 from public.generation_jobs g join public.jobs j on j.id = g.job_id
                        where g.reservation_id = cr.id and j.status in ('queued', 'running', 'retry_scheduled'))
  loop
    perform app.lock_balance(r.organisation_id);
    if app.release_reservation_locked(r.id, 'reservation expired', 'release:' || r.id) then
      update public.generation_jobs set status = 'failed', error_code = 'RESERVATION_EXPIRED', completed_at = app.now()
       where reservation_id = r.id and status in ('queued', 'running');
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.claim_jobs(p_worker text, p_limit integer DEFAULT 1, p_kinds text[] DEFAULT NULL::text[], p_within_seconds integer DEFAULT NULL::integer)
 RETURNS SETOF jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$

;

drop function if exists app.lock_job_ordered(uuid, boolean);
