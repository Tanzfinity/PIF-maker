-- PIF Studio — Migration 7: Postgres job queue, PIF generation (charging decision, reservation,
-- commit, failure), re-renders, rate limits and AI consent.
-- docs/architecture/overview.md §4, docs/billing/credit-engine.md §5–§6, ADR 0003 and ADR 0004.

-- ---------------------------------------------------------------------------
-- Rate limiting (fixed windows)
-- ---------------------------------------------------------------------------
create or replace function public.consume_rate_limit(p_key text, p_window_seconds integer, p_max integer)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_window timestamptz := to_timestamp(floor(extract(epoch from app.now()) / p_window_seconds) * p_window_seconds);
  v_count integer;
begin
  insert into public.rate_limit_buckets (key, window_start, count) values (p_key, v_window, 1)
  on conflict (key, window_start) do update set count = public.rate_limit_buckets.count + 1
  returning count into v_count;
  return v_count <= p_max;
end;
$$;

-- ---------------------------------------------------------------------------
-- Job queue
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_job(
  p_kind text, p_org uuid, p_payload jsonb, p_key text,
  p_run_after timestamptz default null, p_max_attempts integer default 3, p_timeout_seconds integer default 60
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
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

-- Claim due jobs. SKIP LOCKED lets concurrent workers claim disjoint sets.
create or replace function public.claim_jobs(p_worker text, p_limit integer default 1, p_kinds text[] default null)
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
       order by run_after, created_at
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

create or replace function public.complete_job(p_job_id uuid, p_lease uuid, p_result jsonb default null)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update public.jobs set status = 'succeeded', result = p_result, completed_at = app.now(),
         lease_token = null, locked_by = null, locked_until = null
   where id = p_job_id and status = 'running' and lease_token = p_lease;
  return found;
end;
$$;

-- What happens when a job can never succeed. For PIF generation: return the reserved credit.
create or replace function app.on_job_dead(j public.jobs, p_status public.generation_status) returns void
language plpgsql security definer set search_path = ''
as $$
declare g public.generation_jobs;
begin
  if j.kind <> 'pif_generation' then return; end if;
  select * into g from public.generation_jobs where id = (j.payload ->> 'generation_job_id')::uuid for update;
  if not found then return; end if;
  update public.generation_jobs set status = p_status, error_code = coalesce(j.last_error_code, error_code),
         completed_at = app.now()
   where id = g.id;
  if g.reservation_id is not null then
    perform app.lock_balance(g.organisation_id);
    perform app.release_reservation_locked(g.reservation_id, 'generation ' || p_status::text,
      'release:' || g.reservation_id);
  end if;
end;
$$;

create or replace function app.fail_job_internal(j public.jobs, p_code text, p_detail text, p_retryable boolean)
returns public.job_status
language plpgsql security definer set search_path = ''
as $$
declare v_status public.job_status;
begin
  if p_retryable and j.attempts < j.max_attempts then
    v_status := 'retry_scheduled';
    update public.jobs set status = v_status, lease_token = null, locked_by = null, locked_until = null,
           last_error_code = p_code, last_error_detail = left(p_detail, 500),
           run_after = app.now() + make_interval(secs => least(900, 15 * power(2, j.attempts - 1)::integer))
     where id = j.id;
    if j.kind = 'pif_generation' then
      update public.generation_jobs set status = 'queued', error_code = p_code
       where id = (j.payload ->> 'generation_job_id')::uuid;
    end if;
  else
    v_status := 'dead';
    update public.jobs set status = v_status, lease_token = null, locked_by = null, locked_until = null,
           last_error_code = p_code, last_error_detail = left(p_detail, 500), dead_at = app.now()
     where id = j.id
     returning * into j;
    perform app.on_job_dead(j, 'dead');
  end if;
  return v_status;
end;
$$;

-- Report a failed attempt. Error detail must never contain document content (truncated, 500 chars).
create or replace function public.fail_job(p_job_id uuid, p_lease uuid, p_code text, p_detail text, p_retryable boolean default true)
returns public.job_status
language plpgsql security definer set search_path = ''
as $$
declare j public.jobs;
begin
  select * into j from public.jobs where id = p_job_id for update;
  if not found or j.status <> 'running' or j.lease_token is distinct from p_lease then
    return null; -- stale lease: another worker owns the job now
  end if;
  return app.fail_job_internal(j, p_code, p_detail, p_retryable);
end;
$$;

-- Expired leases count as failed attempts (the worker died or timed out).
create or replace function public.reap_expired_leases() returns integer
language plpgsql security definer set search_path = ''
as $$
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
$$;

-- ---------------------------------------------------------------------------
-- PIF generation: charging decision (docs/billing/credit-engine.md §5)
-- ---------------------------------------------------------------------------

-- Deterministic classification. The hashes and change items are computed server-side by the
-- versioned materiality rules (lib/regulatory/materiality); this function decides the charge.
create or replace function app.classify_generation(
  p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_existing public.pif_versions;
  v_latest public.pif_versions;
  v_outcome text;
  v_base uuid;
  v_items jsonb := coalesce(p_changes, '[]');
begin
  select * into v_latest from public.pif_versions
   where pif_record_id = p_record and generated_at is not null
   order by major_no desc, minor_no desc limit 1;

  select * into v_existing from public.pif_versions
   where pif_record_id = p_record and content_hash = p_content_hash;

  if v_existing.id is not null then
    v_outcome := 'identical';
  elsif v_latest.id is null then
    v_outcome := 'credit';
  elsif exists (select 1 from public.pif_versions
                 where pif_record_id = p_record and generated_at is not null
                   and material_hash = p_material_hash
                   and charge_type in ('credit', 'free_correction')) then
    v_outcome := 'free_minor_revision';
    v_base := v_latest.id;
  elsif jsonb_array_length(v_items) > 0
        and not exists (select 1 from jsonb_array_elements(v_items) i
                         where i ->> 'classification' not in ('auto_spelling_correction', 'declared_correction')
                            or (i ->> 'classification' = 'declared_correction'
                                and char_length(coalesce(trim(i ->> 'reason'), '')) < 10)
                            or (i ->> 'classification' = 'declared_correction' and i ->> 'area' = 'formulation'
                                and coalesce((i ->> 'confirmed')::boolean, false) is not true)) then
    v_outcome := 'free_correction';
    v_base := v_latest.id;
  else
    v_outcome := 'credit';
  end if;

  return jsonb_build_object(
    'outcome', v_outcome,
    'existing_version_id', v_existing.id,
    'existing_generated', v_existing.generated_at is not null,
    'existing_charge_type', v_existing.charge_type,
    'base_version_id', v_base,
    'latest_version_id', v_latest.id,
    'latest_label', case when v_latest.id is not null then v_latest.major_no || '.' || v_latest.minor_no end,
    'change_items', case when v_outcome in ('credit', 'free_correction') then v_items else '[]'::jsonb end,
    'token', encode(extensions.digest(
      concat_ws('|', p_record, v_latest.id, p_content_hash, p_material_hash, v_outcome, v_items::text),
      'sha256'), 'hex'));
end;
$$;

-- Preview (free, no side effects): what generating now would cost, and why.
create or replace function public.preview_generation(
  p_org uuid, p_actor uuid, p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v jsonb;
  b jsonb;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if not exists (select 1 from public.pif_records where id = p_record and organisation_id = p_org) then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  v := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes);
  b := public.ensure_current_allowance(p_org);
  return v || jsonb_build_object(
    'credit_required', v ->> 'outcome' = 'credit'
       or (v ->> 'outcome' = 'identical' and not (v ->> 'existing_generated')::boolean
           and v ->> 'existing_charge_type' = 'credit'
           and not exists (select 1 from public.credit_reservations
                            where pif_version_id = (v ->> 'existing_version_id')::uuid and status in ('held', 'consumed'))),
    'balances', b);
end;
$$;

create or replace function app.start_generation_job(
  p_org uuid, p_actor uuid, p_version uuid, p_kind public.generation_kind, p_reservation uuid, p_key text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_gen uuid := gen_random_uuid();
  v_job uuid;
begin
  v_job := public.enqueue_job('pif_generation', p_org, jsonb_build_object('generation_job_id', v_gen),
                              'pif_generation:' || v_gen, null, 3, 120);
  insert into public.generation_jobs (id, organisation_id, pif_version_id, kind, reservation_id, job_id,
                                      idempotency_key, requested_by)
  values (v_gen, p_org, p_version, p_kind, p_reservation, v_job, p_key, p_actor);
  return v_gen;
end;
$$;

-- Request generation. Charges at most one credit, only for a new major version that the user
-- explicitly confirmed with the token from preview_generation.
create or replace function public.request_generation(
  p_org uuid, p_actor uuid, p_record uuid,
  p_snapshot jsonb, p_content_hash text, p_material_hash text, p_rules_version text,
  p_changes jsonb, p_document_ids uuid[], p_classification_token text, p_confirm_charge boolean,
  p_key text, p_free_daily_limit integer default 10, p_reservation_minutes integer default 30
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
  c jsonb;
  v_outcome text;
  v_version uuid;
  v_major integer;
  v_minor integer;
  v_res public.credit_reservations;
  v_gen uuid;
  v_existing public.generation_jobs;
  v_charge public.charge_type;
  v_needs_credit boolean := false;
begin
  perform app.require_role(p_org, p_actor, 'editor');

  -- Idempotent replay of the same request.
  select * into v_existing from public.generation_jobs where idempotency_key = p_key;
  if found then
    if v_existing.organisation_id <> p_org then
      raise exception 'FORBIDDEN' using errcode = '42501';
    end if;
    return jsonb_build_object('outcome', 'duplicate', 'generation_job_id', v_existing.id,
                              'version_id', v_existing.pif_version_id);
  end if;

  perform app.lock_balance(p_org);
  select * into r from public.pif_records where id = p_record and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;

  c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes);
  if c ->> 'token' is distinct from p_classification_token then
    raise exception 'CLASSIFICATION_CHANGED: the record changed since the preview' using errcode = 'P0001';
  end if;
  v_outcome := c ->> 'outcome';

  if v_outcome = 'identical' then
    v_version := (c ->> 'existing_version_id')::uuid;
    if (c ->> 'existing_generated')::boolean then
      return jsonb_build_object('outcome', 'identical', 'version_id', v_version, 'charged', false);
    end if;
    select * into v_existing from public.generation_jobs
     where pif_version_id = v_version and status in ('queued', 'running');
    if found then
      return jsonb_build_object('outcome', 'in_progress', 'version_id', v_version,
                                'generation_job_id', v_existing.id, 'charged', false);
    end if;
    -- A previous attempt for this exact content failed. Retrying never charges twice:
    -- a credit version needs a credit only if its earlier reservation was released.
    select pv.charge_type into v_charge from public.pif_versions pv where pv.id = v_version;
    v_needs_credit := v_charge = 'credit'
      and not exists (select 1 from public.credit_reservations where pif_version_id = v_version and status in ('held', 'consumed'));
  else
    if v_outcome <> 'credit' then
      if not public.consume_rate_limit('free_generation:' || p_record, 86400, p_free_daily_limit) then
        raise exception 'RATE_LIMITED: free generations for this PIF are limited per day' using errcode = 'P0001';
      end if;
      v_charge := v_outcome::public.charge_type;
      select pv.major_no into v_major from public.pif_versions pv where pv.id = (c ->> 'base_version_id')::uuid;
      select coalesce(max(minor_no), 0) + 1 into v_minor from public.pif_versions
       where pif_record_id = p_record and major_no = v_major;
    else
      v_charge := 'credit';
      v_needs_credit := true;
      select coalesce(max(major_no), 0) + 1 into v_major from public.pif_versions where pif_record_id = p_record;
      v_minor := 0;
    end if;
    insert into public.pif_versions (
      organisation_id, pif_record_id, major_no, minor_no, snapshot, content_hash, material_hash,
      materiality_rules_version, material_changes, charge_type, base_version_id, regulatory_profile_id,
      documentation_status, cpsr_status, referenced_document_ids, created_by)
    values (
      p_org, p_record, v_major, v_minor, p_snapshot, p_content_hash, p_material_hash, p_rules_version,
      c -> 'change_items', v_charge, (c ->> 'base_version_id')::uuid, r.regulatory_profile_id,
      r.documentation_status, r.cpsr_status, coalesce(p_document_ids, '{}'), p_actor)
    returning id into v_version;
  end if;

  if v_needs_credit then
    if not coalesce(p_confirm_charge, false) then
      raise exception 'CONFIRMATION_REQUIRED: generating this version uses 1 credit' using errcode = 'P0001';
    end if;
    perform app.ensure_allowance_locked(p_org);
    v_res := app.hold_credit(p_org, p_actor, v_version, 'generation:' || p_key,
                             app.now() + make_interval(mins => p_reservation_minutes));
    if v_res.id is null then
      raise exception 'INSUFFICIENT_CREDITS: no subscription or purchased credit available' using errcode = 'P0001';
    end if;
  end if;

  -- A declared correction to the formulation invalidates the CPSR declaration (ADR 0004).
  if v_outcome = 'free_correction' and exists (
       select 1 from jsonb_array_elements(c -> 'change_items') i
        where i ->> 'classification' = 'declared_correction' and i ->> 'area' = 'formulation')
     and r.cpsr_status = 'uploaded_declared_signed' then
    update public.pif_records set cpsr_status = 'uploaded_pending_declaration', documentation_status = 'incomplete'
     where id = p_record;
  end if;

  -- Accountability: frequent declared corrections are flagged for review, never charged.
  if v_outcome = 'free_correction' and (
       select count(*) from public.pif_versions
        where pif_record_id = p_record and charge_type = 'free_correction'
          and created_at > app.now() - interval '90 days') > 3 then
    perform app.audit(p_org, p_actor, 'system', 'credit.correction_review_flag', 'pif_records', p_record::text,
      jsonb_build_object('version_id', v_version));
  end if;

  v_gen := app.start_generation_job(p_org, p_actor, v_version, 'version', v_res.id, p_key);
  perform app.audit(p_org, p_actor, 'user', 'pif.generation_requested', 'pif_versions', v_version::text,
    jsonb_build_object('outcome', v_outcome, 'charged', v_res.id is not null, 'source', v_res.source));
  return jsonb_build_object('outcome', v_outcome, 'version_id', v_version, 'generation_job_id', v_gen,
                            'charged', v_res.id is not null, 'credit_source', v_res.source);
end;
$$;

-- Re-render an existing generated version (technical correction / template fix). Always free.
create or replace function public.request_rerender(
  p_org uuid, p_actor uuid, p_version uuid, p_key text, p_free_daily_limit integer default 10
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.pif_versions;
  g public.generation_jobs;
  v_gen uuid;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  select * into g from public.generation_jobs where idempotency_key = p_key;
  if found then
    return jsonb_build_object('outcome', 'duplicate', 'generation_job_id', g.id);
  end if;
  select * into v from public.pif_versions where id = p_version and organisation_id = p_org for update;
  if not found or v.generated_at is null then
    raise exception 'NOT_FOUND: generated PIF version' using errcode = 'P0002';
  end if;
  select * into g from public.generation_jobs where pif_version_id = p_version and status in ('queued', 'running');
  if found then
    return jsonb_build_object('outcome', 'in_progress', 'generation_job_id', g.id);
  end if;
  if not public.consume_rate_limit('free_generation:' || v.pif_record_id, 86400, p_free_daily_limit) then
    raise exception 'RATE_LIMITED: free generations for this PIF are limited per day' using errcode = 'P0001';
  end if;
  v_gen := app.start_generation_job(p_org, p_actor, p_version, 'rerender', null, p_key);
  return jsonb_build_object('outcome', 'rerender', 'generation_job_id', v_gen, 'charged', false);
end;
$$;

-- Commit a successful render. The credit is consumed here and only here.
create or replace function public.commit_generation(
  p_generation_job_id uuid, p_lease uuid, p_storage_path text, p_sha256 text, p_size_bytes bigint
) returns uuid
language plpgsql security definer set search_path = ''
as $$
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
    size_bytes, sha256, status, source_type, pif_version_id, rendition_no, uploaded_by)
  values (
    g.organisation_id, v.pif_record_id, 'generated_pif', 'generated', p_storage_path,
    'PIF-v' || v.major_no || '.' || v.minor_no || '-r' || v_rendition || '.pdf', 'application/pdf',
    p_size_bytes, p_sha256, 'available', 'system', v.id, v_rendition, g.requested_by)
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
  return v_doc;
end;
$$;

-- Release reservations whose generation can no longer finish (backstop).
create or replace function public.sweep_expired_reservations() returns integer
language plpgsql security definer set search_path = ''
as $$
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
$$;

-- ---------------------------------------------------------------------------
-- Admin job operations (audited)
-- ---------------------------------------------------------------------------
create or replace function public.requeue_job(p_job_id uuid, p_admin uuid, p_reason text) returns boolean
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
$$;

create or replace function public.cancel_job(p_job_id uuid, p_admin uuid, p_reason text) returns boolean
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
  update public.jobs set status = 'cancelled', last_error_code = 'CANCELLED'
   where id = p_job_id and status in ('queued', 'retry_scheduled')
  returning * into j;
  if j.id is null then return false; end if;
  perform app.on_job_dead(j, 'cancelled');
  perform app.audit(j.organisation_id, p_admin, 'admin', 'job.cancelled', 'jobs', j.id::text,
    jsonb_build_object('reason', p_reason, 'kind', j.kind));
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- AI consent (docs/security/ai-data-processing.md)
-- ---------------------------------------------------------------------------
create or replace function public.record_ai_consent(
  p_org uuid, p_actor uuid, p_scope public.ai_consent_scope, p_disclosure_version text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'admin');
  select id into v_id from public.organisation_ai_consents
   where organisation_id = p_org and scope = p_scope and withdrawn_at is null;
  if v_id is not null then return v_id; end if;
  insert into public.organisation_ai_consents (organisation_id, scope, disclosure_version, accepted_by)
  values (p_org, p_scope, p_disclosure_version, p_actor) returning id into v_id;
  perform app.audit(p_org, p_actor, 'user', 'ai.consent_given', 'organisation_ai_consents', v_id::text,
    jsonb_build_object('scope', p_scope, 'disclosure_version', p_disclosure_version));
  return v_id;
end;
$$;

create or replace function public.withdraw_ai_consent(p_org uuid, p_actor uuid, p_scope public.ai_consent_scope)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'admin');
  update public.organisation_ai_consents set withdrawn_at = app.now(), withdrawn_by = p_actor
   where organisation_id = p_org and scope = p_scope and withdrawn_at is null;
  if found then
    perform app.audit(p_org, p_actor, 'user', 'ai.consent_withdrawn', 'organisation_ai_consents', null,
      jsonb_build_object('scope', p_scope));
  end if;
  return found;
end;
$$;

-- Database half of the AI gate. The platform switch AI_EXTERNAL_PROCESSING_ENABLED is checked
-- in lib/ai/gate.ts before this is consulted.
create or replace function public.ai_processing_allowed(p_org uuid, p_scope public.ai_consent_scope, p_document uuid default null)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select c.id from public.organisation_ai_consents c
   where c.organisation_id = p_org and c.scope = p_scope and c.withdrawn_at is null
     and (p_document is null or exists (
           select 1 from public.pif_documents d
            where d.id = p_document and d.organisation_id = p_org and not d.ai_excluded
              and d.status = 'available'))
   limit 1;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in (
       'consume_rate_limit', 'enqueue_job', 'claim_jobs', 'complete_job', 'fail_job', 'reap_expired_leases',
       'preview_generation', 'request_generation', 'request_rerender', 'commit_generation',
       'sweep_expired_reservations', 'requeue_job', 'cancel_job', 'record_ai_consent',
       'withdraw_ai_consent', 'ai_processing_allowed')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end;
$$;
revoke all on all functions in schema app from public;
grant execute on function app.has_org_role(uuid, public.member_role) to authenticated, service_role;
grant execute on function app.shares_org_with(uuid) to authenticated;
grant execute on function app.now() to authenticated, service_role;
