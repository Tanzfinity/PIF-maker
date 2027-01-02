-- Migration 20270102004020: final PIFs covered by the product plans, without credits (owner approval of 2 January 2027).
--
-- While the switch product_limits (migration 4000) is ON, a new major version needs a place in the plan, or one of the
-- free account's PIFs, and no credit: none is checked, held or used. The place is checked by the triggers of 4000,
-- which are not changed. While the switch is OFF every decision is that of migration 3930.
--
-- * A version covered by the plan is stored as what it is: charge_type 'plan'. So INV-7 and INV-8 hold as they are: it
--   can never have a credit, and a version of type 'credit' still needs exactly one.
-- * It settles its product details like a paid version (INV-3). Later minor revisions and corrections stay free,
--   whichever way the switch stands then, and versions made with credits keep counting too.
-- * The decision is part of the preview token. A switch turned between the review and the request is refused with
--   CLASSIFICATION_CHANGED: nobody is charged for something they were shown as included.
-- * Without a credit the daily limit for generations of a PIF applies, as it does to free revisions.
-- * An attempt that runs while the switch is turned ends under the decision it was accepted with.
--
-- Three functions of 3930 are replaced. Unchanged: holding, using and returning credits, the ledger, lots, commit,
-- recovery, requeue, cancel, new copies and the job queue. Final PDF generation (D37) is not switched on here.
-- One transaction. No row changes.

do $check$
begin
  perform set_config('lock_timeout', '5s', true);
  lock table public.pif_versions in access exclusive mode;
  if (select string_agg(p.proname || ':' || md5(p.prosrc), ',' order by p.proname collate "C") from pg_catalog.pg_proc p
       where p.pronamespace = 'app'::regnamespace
         and p.proname in ('classify_generation', 'preview_generation_impl', 'request_generation_impl'))
     is distinct from concat_ws(',',
       'classify_generation:ecdfd2cde5a4633824d7d29e27586168',
       'preview_generation_impl:81bd12b1db232c2d1ef628858813ea74',
       'request_generation_impl:a43c8227ec1ecff3529268e06b4d1954') then
    raise exception 'M4020_LEVEL: the generation functions are not those of migration 20261225003930';
  end if;
end $check$;

-- The new value is not used in this transaction (PostgreSQL does not allow that): the rules below name the others.
alter type public.charge_type add value 'plan';

-- A minor version always has the version it is based on; a major one, paid or in the plan, is number x.0.
alter table public.pif_versions
  drop constraint pif_versions_check,
  drop constraint pif_versions_check1,
  add constraint pif_versions_check
    check (charge_type not in ('free_minor_revision', 'free_correction') or base_version_id is not null),
  add constraint pif_versions_check1
    check (charge_type in ('free_minor_revision', 'free_correction') or minor_no = 0);

-- INV-3: product details are settled once per PIF, by a credit, by the plan or by a correction.
drop index public.pif_versions_details_paid_once;
create unique index pif_versions_details_paid_once on public.pif_versions (pif_record_id, material_hash)
  where generated_at is not null and charge_type <> 'free_minor_revision';

-- As in 3930, except: the outcome 'plan', and the versions that settle product details.
create or replace function app.classify_generation(
  p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_existing public.pif_versions;
  v_latest public.pif_versions;
  v_attempt public.generation_jobs;
  v_outcome text;
  v_base uuid;
  v_items jsonb := coalesce(p_changes, '[]');
  v_stored jsonb := '[]';
  v_stranded uuid;
  v_match uuid;
  v_joins boolean := false;
  v_failed uuid;
  v_rules jsonb := '[]';
begin
  select * into v_latest from public.pif_versions
   where pif_record_id = p_record and generated_at is not null
   order by major_no desc, minor_no desc limit 1;

  -- Without a generated version there is no equal content and nothing is paid for (O1-a). The rules are needed for
  -- every outcome.
  if v_latest.id is not null then
    select * into v_existing from public.pif_versions
     where pif_record_id = p_record and content_hash = p_content_hash and generated_at is not null;
    select coalesce(jsonb_agg(distinct v.materiality_rules_version), '[]') into v_rules
      from public.pif_versions v
     where v.pif_record_id = p_record and v.generated_at is not null
       and v.charge_type in ('credit', 'plan', 'free_correction');
  end if;

  if v_existing.id is not null then
    v_outcome := 'identical';
  elsif v_latest.id is not null
        and exists (select 1 from public.pif_versions
                     where pif_record_id = p_record and generated_at is not null
                       and material_hash = p_material_hash
                       and charge_type in ('credit', 'plan', 'free_correction')) then
    v_outcome := 'free_minor_revision';
    v_base := v_latest.id;
  elsif v_latest.id is not null
        and jsonb_array_length(v_items) > 0
        and not exists (select 1 from jsonb_array_elements(v_items) i
                         where coalesce(i ->> 'classification', '') not in ('auto_spelling_correction', 'declared_correction')
                            or (i ->> 'classification' = 'declared_correction'
                                and char_length(coalesce(trim(i ->> 'reason'), '')) < 10)
                            or (i ->> 'classification' = 'declared_correction' and i ->> 'area' = 'formulation'
                                and coalesce((i ->> 'confirmed')::boolean, false) is not true)) then
    v_outcome := 'free_correction';
    v_base := v_latest.id;
    v_stored := v_items;
  else
    v_outcome := case when app.feature_enabled('product_limits') then 'plan' else 'credit' end;
    v_stored := v_items;
  end if;

  -- INV-1: at most one.
  select * into v_attempt from public.generation_jobs
   where pif_record_id = p_record and kind = 'version' and status in ('queued', 'running');
  -- C-4 (Q5): a free attempt that nothing can finish any more. Its queue job has ended, it holds no credit, and no
  -- other queue job names it. It does not count as active; the next request closes it under the locks.
  if v_attempt.id is not null and v_attempt.reservation_id is null then
    if exists (select 1 from public.pif_versions v where v.id = v_attempt.pif_version_id and v.charge_type <> 'credit')
       and not exists (select 1 from public.credit_reservations r
                        where r.pif_version_id = v_attempt.pif_version_id and r.status in ('held', 'consumed'))
       and exists (select 1 from public.jobs j
                    where j.id = v_attempt.job_id and j.status in ('succeeded', 'dead', 'cancelled'))
       and not exists (select 1 from public.jobs j
                        where j.status in ('queued', 'running', 'retry_scheduled') and j.kind = 'pif_generation'
                          and lower(j.payload ->> 'generation_job_id') = v_attempt.id::text) then
      v_stranded := v_attempt.id;
      v_attempt := null;
    end if;
  end if;

  -- The failed version whose attempt ended last, whatever its decision was.
  select v.id into v_failed from public.pif_versions v
   where v.pif_record_id = p_record and v.content_hash = p_content_hash and v.generated_at is null
     and v.id is distinct from v_attempt.pif_version_id
   order by (select max(greatest(g.created_at, g.completed_at)) from public.generation_jobs g
              where g.pif_version_id = v.id) desc nulls last, v.major_no desc, v.minor_no desc
   limit 1;

  -- Without a failed version and without an active attempt no version with this content is left to use (O1-b). With
  -- an active attempt the search always runs: the version to join is not among the failed ones.
  if v_outcome <> 'identical' and (v_failed is not null or v_attempt.id is not null) then
    -- A version with the same content and the same decision: the active one is joined, a failed one is used again.
    -- A failed major version that is older than the latest generated one stays history.
    select v.id into v_match from public.pif_versions v
     where v.pif_record_id = p_record and v.content_hash = p_content_hash and v.generated_at is null
       and v.material_hash = p_material_hash and v.charge_type::text = v_outcome
       and v.base_version_id is not distinct from v_base and v.material_changes = v_stored
       and (v_outcome not in ('credit', 'plan') or v_latest.id is null or v.major_no > v_latest.major_no)
     order by (v.id is not distinct from v_attempt.pif_version_id) desc, v.major_no desc, v.minor_no desc
     limit 1;
    v_joins := coalesce(v_match = v_attempt.pif_version_id, false);
  end if;

  return jsonb_build_object(
    'outcome', v_outcome,
    'existing_version_id', case when v_outcome = 'identical' then v_existing.id when not v_joins then v_match end,
    'existing_generated', v_outcome = 'identical',
    'base_version_id', v_base,
    'latest_version_id', v_latest.id,
    'latest_label', case when v_latest.id is not null then v_latest.major_no || '.' || v_latest.minor_no end,
    'change_items', v_stored,
    'active_attempt', case when v_attempt.id is not null then jsonb_build_object(
      'version_id', v_attempt.pif_version_id, 'generation_job_id', v_attempt.id, 'joins', v_joins) end,
    'stranded_attempt_id', v_stranded,
    'failed_version_id', v_failed,
    'paid_rules_versions', v_rules,
    'token', encode(extensions.digest(
      concat_ws('|', p_record, v_latest.id, p_content_hash, p_material_hash, v_outcome, v_items::text),
      'sha256'), 'hex'));
end;
$$;

/** What generating this PIF means for the plan, for the review. The rules are those of the request (migration 4000). */
create function app.generation_place(p_org uuid, p_record uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
  v_plan text := coalesce((select plan from app.organisation_plans where organisation_id = p_org), 'free');
  v_problem text;
begin
  select * into r from public.pif_records where id = p_record and organisation_id = p_org;
  begin
    perform app.require_product_place(p_org, r.product_id, 'pif', r.id, r.formulation_id);
  exception when raise_exception then
    v_problem := split_part(sqlerrm, ':', 1);
  end;
  return jsonb_build_object('plan', v_plan, 'limit', app.plan_products(v_plan), 'problem', v_problem,
    'counts', case when v_plan = 'free'
                then not exists (select 1 from app.product_usage(p_org) where kind = 'pif' and item_id = r.id)
                else not exists (select 1 from app.product_places(p_org) x join public.products p
                                   on p.id = r.product_id and x.main_id = coalesce(p.scent_of, p.id)) end);
end;
$$;
revoke all on function app.generation_place(uuid, uuid) from public, anon, authenticated, service_role;

-- As in 3930 while the switch is off.
create or replace function app.preview_generation_impl(
  p_org uuid, p_actor uuid, p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c jsonb;
  b jsonb;
  v_source public.credit_source;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if not exists (select 1 from public.pif_records where id = p_record and organisation_id = p_org) then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  -- The products of the plan decide: no credit is looked at, and the allowance is not touched.
  if app.feature_enabled('product_limits') then
    perform app.lock_balance(p_org);
    c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes);
    if c ->> 'outcome' = 'credit' then -- the switch was turned off in between
      raise exception 'CLASSIFICATION_CHANGED: the plans were switched off' using errcode = 'P0001';
    end if;
    return (c - 'stranded_attempt_id') || jsonb_build_object(
      'credit_required', false, 'credit_source', null,
      'active_attempt', case when jsonb_typeof(c -> 'active_attempt') = 'object'
                             then (c -> 'active_attempt') - 'generation_job_id' end,
      'token', (c ->> 'token') || '.none',
      'place', app.generation_place(p_org, p_record));
  end if;
  b := public.ensure_current_allowance(p_org);
  c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes);
  v_source := app.next_credit_source(p_org);
  return (c - 'stranded_attempt_id') || jsonb_build_object(
    'credit_required', c ->> 'outcome' = 'credit' and not coalesce((c #>> '{active_attempt,joins}')::boolean, false),
    'credit_source', v_source,
    'active_attempt', case when jsonb_typeof(c -> 'active_attempt') = 'object'
                           then (c -> 'active_attempt') - 'generation_job_id' end,
    'token', (c ->> 'token') || '.' || coalesce(v_source::text, 'none'),
    'balances', b);
end;
$$;

-- As in 3930, except: a version in the plan is a major version, holds no credit and counts for the daily limit.
create or replace function app.request_generation_impl(
  p_org uuid, p_actor uuid, p_record uuid, p_snapshot jsonb, p_content_hash text, p_material_hash text,
  p_rules_version text, p_changes jsonb, p_document_ids uuid[], p_classification_token text,
  p_confirm_charge boolean, p_key text, p_free_daily_limit integer default 10, p_reservation_minutes integer default 30
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
  c jsonb;
  v_outcome text;
  v_version uuid;
  v_new boolean;
  v_major integer;
  v_minor integer;
  v_res public.credit_reservations;
  v_gen uuid;
  v_attempt public.generation_jobs;
  v_reason text;
  v_source text := split_part(coalesce(p_classification_token, ''), '.', 2);
  v_fingerprint text;
begin
  perform app.require_role(p_org, p_actor, 'editor'); -- 1

  -- 1a: a known request key is answered without any lock. It only reads; the identity of a saved attempt never
  -- changes (INV-6). A key that is not found proves nothing, and one without a fingerprint (older than this
  -- migration) is left to step 3.
  v_fingerprint := encode(extensions.digest(jsonb_build_array(
    p_org, p_actor, p_record, 'version', p_content_hash, p_material_hash, p_rules_version, coalesce(p_changes, '[]'),
    coalesce(p_confirm_charge, false), v_source)::text, 'sha256'), 'hex');
  select * into v_attempt from public.generation_jobs where idempotency_key = p_key;
  if found and v_attempt.request_fingerprint is not null then
    if v_attempt.organisation_id <> p_org then
      raise exception 'FORBIDDEN' using errcode = '42501';
    end if;
    if v_attempt.kind <> 'version' or v_attempt.requested_by is distinct from p_actor
       or v_attempt.pif_record_id <> p_record or v_attempt.request_fingerprint <> v_fingerprint then
      raise exception 'REQUEST_KEY_REUSED: this request key belongs to another request' using errcode = 'P0001';
    end if;
    return jsonb_build_object('outcome', 'duplicate', 'generation_job_id', v_attempt.id,
                              'version_id', v_attempt.pif_version_id);
  end if;

  perform app.lock_balance(p_org); -- 2

  -- 3: the same request again gets its first answer, whatever happened since. Looked up again under the lock: the
  -- first press may have been saved while this one waited.
  select * into v_attempt from public.generation_jobs where idempotency_key = p_key;
  if found then
    if v_attempt.organisation_id <> p_org then
      raise exception 'FORBIDDEN' using errcode = '42501';
    end if;
    if v_attempt.kind <> 'version' or v_attempt.requested_by is distinct from p_actor
       or v_attempt.pif_record_id <> p_record
       or coalesce(v_attempt.request_fingerprint, v_fingerprint) <> v_fingerprint then
      raise exception 'REQUEST_KEY_REUSED: this request key belongs to another request' using errcode = 'P0001';
    end if;
    return jsonb_build_object('outcome', 'duplicate', 'generation_job_id', v_attempt.id,
                              'version_id', v_attempt.pif_version_id);
  end if;

  select * into r from public.pif_records where id = p_record and organisation_id = p_org for update; -- 4
  if not found then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.organisations o where o.id = p_org and o.deleted_at is not null) then -- 5
    raise exception 'ORGANISATION_DELETED: no new generation for a deleted organisation' using errcode = 'P0001';
  end if;
  if r.lifecycle_status = 'archived' then
    raise exception 'RECORD_ARCHIVED: no new generation for an archived PIF' using errcode = 'P0001';
  end if;

  c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes); -- 6
  if c ->> 'outcome' = 'identical' then -- 7: nothing is created or charged, so an old token does not matter
    return jsonb_build_object('outcome', 'identical', 'version_id', c -> 'existing_version_id', 'charged', false);
  end if;

  -- C-4: close a free attempt that nothing can finish any more, after reading it again under the locks.
  if c ->> 'stranded_attempt_id' is not null then
    select * into v_attempt from public.generation_jobs where id = (c ->> 'stranded_attempt_id')::uuid for update;
    perform 1 from public.jobs where id = v_attempt.job_id for update;
    c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes);
    if (c ->> 'stranded_attempt_id')::uuid = v_attempt.id then
      update public.generation_jobs set status = 'dead', error_code = 'RECOVERY_FAILED', completed_at = app.now()
       where id = v_attempt.id;
      perform app.audit(p_org, null, 'system', 'pif.generation_attempt_closed', 'pif_versions',
        v_attempt.pif_version_id::text, jsonb_build_object('generation_job_id', v_attempt.id, 'job_id', v_attempt.job_id));
    end if;
  end if;

  if jsonb_typeof(c -> 'active_attempt') = 'object' then -- 8
    if (c #>> '{active_attempt,joins}')::boolean then
      return jsonb_build_object('outcome', 'in_progress', 'version_id', c #> '{active_attempt,version_id}',
        'generation_job_id', c #> '{active_attempt,generation_job_id}', 'charged', false);
    end if;
    raise exception 'GENERATION_IN_PROGRESS: another version of this PIF is being generated' using errcode = 'P0001';
  end if;

  if exists ( -- 9
    select 1 from unnest(coalesce(p_document_ids, '{}')) as d(id)
     where not exists (select 1 from public.pif_documents x
                        where x.id = d.id and x.organisation_id = p_org
                          and (x.pif_record_id is null or x.pif_record_id = p_record)
                          and x.status = 'available' and x.kind <> 'generated_pif')
  ) then
    raise exception 'INVALID_DOCUMENTS: a referenced document is not an available document of this PIF' using errcode = 'P0001';
  end if;
  v_reason := app.generation_ineligibility(r, p_snapshot, p_document_ids);
  if v_reason is not null then
    raise exception 'NOT_ELIGIBLE: %', v_reason using errcode = 'P0001';
  end if;

  if c ->> 'token' is distinct from split_part(p_classification_token, '.', 1) then -- 10
    raise exception 'CLASSIFICATION_CHANGED: the record changed since the preview' using errcode = 'P0001';
  end if;
  v_outcome := c ->> 'outcome';
  if v_outcome = 'credit' then
    if exists (select 1 from jsonb_array_elements_text(c -> 'paid_rules_versions') as x(v)
                where x.v is distinct from p_rules_version) then
      raise exception 'RULES_VERSION_CHANGED: details paid for under other materiality rules cannot be compared' using errcode = 'P0001';
    end if;
    if not coalesce(p_confirm_charge, false) then -- 11
      raise exception 'CONFIRMATION_REQUIRED: generating this version uses 1 credit' using errcode = 'P0001';
    end if;
  end if;

  v_version := (c ->> 'existing_version_id')::uuid; -- 12
  v_new := v_version is null;
  if v_new then
    if v_outcome <> 'credit'
       and not public.consume_rate_limit('free_generation:' || p_record, 86400, p_free_daily_limit) then
      raise exception 'RATE_LIMITED: free generations for this PIF are limited per day' using errcode = 'P0001';
    end if;
    if v_outcome in ('credit', 'plan') then
      select coalesce(max(major_no), 0) + 1 into v_major from public.pif_versions where pif_record_id = p_record;
      v_minor := 0;
    else
      select pv.major_no into v_major from public.pif_versions pv where pv.id = (c ->> 'base_version_id')::uuid;
      select coalesce(max(minor_no), 0) + 1 into v_minor from public.pif_versions
       where pif_record_id = p_record and major_no = v_major;
    end if;
    insert into public.pif_versions (
      organisation_id, pif_record_id, major_no, minor_no, snapshot, content_hash, material_hash,
      materiality_rules_version, material_changes, charge_type, base_version_id, regulatory_profile_id,
      documentation_status, cpsr_status, referenced_document_ids, created_by)
    values (
      p_org, p_record, v_major, v_minor, p_snapshot, p_content_hash, p_material_hash, p_rules_version,
      c -> 'change_items', v_outcome::public.charge_type, (c ->> 'base_version_id')::uuid, r.regulatory_profile_id,
      r.documentation_status, r.cpsr_status, coalesce(p_document_ids, '{}'), p_actor)
    returning id into v_version;
  end if;

  if v_outcome = 'credit' then
    -- 13: a version created by this call is seen by nobody else and has no credit yet; INV-5 guards it.
    if not v_new then
      if exists (select 1 from public.credit_reservations
                  where pif_version_id = v_version and status in ('held', 'consumed')) then
        raise exception 'CREDIT_SETTLING: the credit of the last attempt has not been returned yet' using errcode = 'P0001';
      end if;
    end if;
    perform app.ensure_allowance_locked(p_org); -- 14
    v_res := app.hold_credit(p_org, p_actor, v_version, 'generation:' || p_key,
                             app.now() + make_interval(mins => p_reservation_minutes));
    if v_res.id is null then
      raise exception 'INSUFFICIENT_CREDITS: no subscription or purchased credit available' using errcode = 'P0001';
    end if;
    if v_res.source::text is distinct from v_source then
      raise exception 'CREDIT_SOURCE_CHANGED: another kind of credit would be used' using errcode = 'P0001';
    end if;
  end if;

  if v_new and v_outcome = 'free_correction' then -- 15
    -- A declared correction to the formulation invalidates the CPSR declaration (ADR 0004).
    if r.cpsr_status = 'uploaded_declared_signed' and exists (
         select 1 from jsonb_array_elements(c -> 'change_items') i
          where i ->> 'classification' = 'declared_correction' and i ->> 'area' = 'formulation') then
      update public.pif_records set cpsr_status = 'uploaded_pending_declaration', documentation_status = 'incomplete'
       where id = p_record;
    end if;
    -- Accountability: frequent declared corrections are flagged for review, never charged.
    if (select count(*) from public.pif_versions
         where pif_record_id = p_record and charge_type = 'free_correction'
           and created_at > app.now() - interval '90 days') > 3 then
      perform app.audit(p_org, p_actor, 'system', 'credit.correction_review_flag', 'pif_records', p_record::text,
        jsonb_build_object('version_id', v_version));
    end if;
  end if;

  v_gen := app.start_generation_job(p_org, p_actor, v_version, r.id, 'version', v_res.id, p_key, v_fingerprint); -- 16
  perform app.audit(p_org, p_actor, 'user', 'pif.generation_requested', 'pif_versions', v_version::text,
    jsonb_build_object('outcome', v_outcome, 'charged', v_res.id is not null, 'source', v_res.source));
  return jsonb_build_object('outcome', v_outcome, 'version_id', v_version, 'generation_job_id', v_gen,
                            'charged', v_res.id is not null, 'credit_source', v_res.source);
end;
$$;
