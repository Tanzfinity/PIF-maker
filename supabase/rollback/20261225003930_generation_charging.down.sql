-- Rollback of 20261225003930_generation_charging. DEVELOPMENT ONLY.
--
-- It restores the functions of migrations 600, 700, 1100, 1800 and 1900 word for word, which RE-OPENS every charging
-- defect that migration 3930 closes: the same product details can cost two credits, and a failed version can decide what a
-- later request costs.
--
-- * It deletes the request fingerprints and the PIF id of the attempts. No other row is changed.
-- * Roll the application back first. After real use the only safe direction is a forward correction.
--
-- It refuses when the development setting is missing, a later migration is applied, a version is being generated, or
-- a PIF has two versions with the same content (normal after a correction of a failed version: the old key cannot
-- return). The setting:
--   set pif.allow_pre_3930_rollback = 'development';
-- It is a statement by the person running this file: nothing here can detect what the database is used for.
--
-- The guard and the whole rollback are ONE statement, on purpose: psql -f continues with the next statement after
-- an error (unless ON_ERROR_STOP is set). Never add a statement outside this block. A refusal, or any later error,
-- changes nothing, in every client. psql -f still exits with code 0 after an error: read its output, or set
-- ON_ERROR_STOP.
--
-- Apply before the rollbacks of earlier migrations (newest first).

do $rollback$
begin
  if to_regprocedure('app.next_credit_source(uuid)') is null then
    raise exception 'M3930_ROLLBACK: migration 20261225003930 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3930_rollback', true), '') <> 'development' then
    raise exception 'M3930_ROLLBACK_REFUSED: this rollback re-opens the charging defects closed by migration 3930. '
      'In a development database only, set pif.allow_pre_3930_rollback to development in this transaction.';
  end if;
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    if exists (select 1 from supabase_migrations.schema_migrations where version > '20261225003930') then
      raise exception 'M3930_ROLLBACK_REFUSED: a later migration is applied; roll it back first';
    end if;
  end if;
  perform set_config('lock_timeout', '5s', true);
  lock table public.credit_balances in access exclusive mode;
  lock table public.pif_versions in access exclusive mode;
  lock table public.credit_reservations in access exclusive mode;
  lock table public.generation_jobs in access exclusive mode;
  if exists (select 1 from public.generation_jobs where kind = 'version' and status in ('queued', 'running')) then
    raise exception 'M3930_ROLLBACK_REFUSED: a version is being generated';
  end if;
  if exists (select 1 from public.pif_versions group by pif_record_id, content_hash having count(*) > 1) then
    raise exception 'M3930_ROLLBACK_REFUSED: a PIF has two versions with the same content';
  end if;

  drop trigger generation_jobs_identity on public.generation_jobs;
  drop trigger pif_versions_generated_charge on public.pif_versions;
  drop trigger credit_reservations_used_credit_kept on public.credit_reservations;
  drop trigger credit_reservations_live_credit on public.credit_reservations;
  drop function app.guard_attempt_identity();
  drop function app.check_generated_charge();
  drop function app.check_live_credit();
  drop function public.generation_request_result(uuid, uuid, uuid, text);
  drop function app.start_generation_job(uuid, uuid, uuid, uuid, public.generation_kind, uuid, text, text);
  drop function app.next_credit_source(uuid);

  drop index public.credit_reservations_one_live_per_version;
  create unique index credit_reservations_one_held_per_version
    on public.credit_reservations (pif_version_id) where status = 'held';
  drop index public.pif_versions_record_content_idx;
  drop index public.pif_versions_content_generated_once;
  drop index public.pif_versions_details_paid_once;
  alter table public.pif_versions
    add constraint pif_versions_pif_record_id_content_hash_key unique (pif_record_id, content_hash);
  drop index public.generation_jobs_one_active_version_attempt;
  drop index public.generation_jobs_version_record_fk_idx;
  create index generation_jobs_pif_version_id_organisation_id_fk_idx
    on public.generation_jobs (pif_version_id, organisation_id);
  alter table public.generation_jobs
    drop constraint generation_jobs_version_record_fkey,
    add constraint generation_jobs_pif_version_id_organisation_id_fkey
    foreign key (pif_version_id, organisation_id) references public.pif_versions (id, organisation_id);
  alter table public.pif_versions drop constraint pif_versions_id_organisation_id_pif_record_id_key;
  alter table public.generation_jobs drop column request_fingerprint, drop column pif_record_id;

-- Not indented: the definitions below are those of migrations 600, 700, 1100, 1800 and 1900, word for word. The
-- allowance is that of 1800: the one of 600 would count credits that are on hold for a dispute.

create or replace function app.entitled_subscription(p_org uuid) returns public.subscriptions
language sql stable security definer set search_path = ''
as $$
  select s.* from public.subscriptions s
  where s.organisation_id = p_org
    and s.status in ('active', 'trialing')
    and s.paid_through is not null and s.paid_through > app.now()
  order by s.created_at desc limit 1;
$$;

create or replace function app.refresh_allowance_cache(p_org uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
  update public.credit_balances b
     set allowance_available = coalesce((
       select sum(a.granted - a.consumed - a.held - a.expired - a.restricted)
       from public.subscription_allowances a
       where a.organisation_id = p_org and a.status = 'active'), 0)
   where b.organisation_id = p_org;
$$;

create or replace function app.generation_ineligibility(
  r public.pif_records, p_snapshot jsonb, p_document_ids uuid[]
) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_checked timestamptz;
  v_changed timestamptz;
  v_cpsr public.pif_documents;
  v_profile public.regulatory_profiles;
  v_snapshot_docs uuid[];
  v_ids uuid[] := coalesce(p_document_ids, '{}');
begin
  select checked_at into v_checked from app.completeness_checks where pif_record_id = r.id;
  v_changed := greatest(
    r.updated_at,
    (select max(updated_at) from public.pif_sections where pif_record_id = r.id),
    (select updated_at from public.product_formulations where id = r.formulation_id),
    (select max(updated_at) from public.ingredients where formulation_id = r.formulation_id),
    (select updated_at from public.responsible_persons where id = r.responsible_person_id),
    (select max(updated_at) from public.pif_documents where pif_record_id = r.id and kind <> 'generated_pif'));
  if v_checked is null or v_checked < v_changed then
    return 'stale_completeness';
  end if;
  if r.documentation_status <> 'documentation_supplied' then
    return 'documentation_incomplete';
  end if;
  if r.cpsr_status <> 'uploaded_declared_signed' then
    return 'cpsr_not_declared';
  end if;
  v_cpsr := app.current_cpsr(r.id);
  if v_cpsr.id is null or not v_cpsr.cpsr_signed_declaration or not (v_cpsr.id = any (v_ids)) then
    return 'cpsr_not_included';
  end if;
  select * into v_profile from public.regulatory_profiles where id = r.regulatory_profile_id;
  if p_snapshot ->> 'market' is distinct from r.market::text
     or p_snapshot ->> 'regulatoryProfileId' is distinct from r.regulatory_profile_id::text
     or p_snapshot ->> 'regulatoryProfileVersion' is distinct from v_profile.version::text then
    return 'snapshot_mismatch';
  end if;
  select coalesce(array_agg(distinct e.v::uuid order by e.v::uuid), '{}'::uuid[]) into v_snapshot_docs
    from jsonb_array_elements_text(jsonb_path_query_array(p_snapshot, '$.documents[*].id')) as e(v);
  if v_snapshot_docs is distinct from
     (select coalesce(array_agg(distinct u.id order by u.id), '{}'::uuid[]) from unnest(v_ids) as u(id)) then
    return 'snapshot_mismatch';
  end if;
  if exists (select 1 from public.pif_documents d where d.id = any (v_ids)
              and (d.sha256 is null or d.deletion_requested_at is not null)) then
    return 'documents_unavailable';
  end if;
  return null;
end;
$$;

create or replace function app.current_cpsr(p_record uuid) returns public.pif_documents
language sql stable security definer set search_path = ''
as $$
  select d.* from public.pif_documents d
   where d.pif_record_id = p_record and d.kind = 'cpsr' and d.status = 'available'
     and d.deletion_requested_at is null
     and not exists (select 1 from public.pif_documents n
                      where n.supersedes_id = d.id and n.status = 'available' and n.deletion_requested_at is null)
   order by d.uploaded_at desc, d.id
   limit 1;
$$;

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

create or replace function app.preview_generation_impl(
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

create or replace function app.request_generation_impl(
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
  v_reason text;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform app.require_generation_available();
  -- A replay of the same request returns its first result, whatever happened since.
  if exists (select 1 from public.generation_jobs where idempotency_key = p_key) then
    return app.request_generation_impl(p_org, p_actor, p_record, p_snapshot, p_content_hash, p_material_hash,
      p_rules_version, p_changes, p_document_ids, p_classification_token, p_confirm_charge, p_key,
      p_free_daily_limit, p_reservation_minutes);
  end if;
  if exists (
    select 1 from unnest(coalesce(p_document_ids, '{}')) as d(id)
     where not exists (select 1 from public.pif_documents x
                        where x.id = d.id and x.organisation_id = p_org
                          and (x.pif_record_id is null or x.pif_record_id = p_record)
                          and x.status = 'available' and x.kind <> 'generated_pif')
  ) then
    raise exception 'INVALID_DOCUMENTS: a referenced document is not an available document of this PIF' using errcode = 'P0001';
  end if;
  select * into r from public.pif_records where id = p_record and organisation_id = p_org;
  if not found then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  v_reason := app.generation_ineligibility(r, p_snapshot, p_document_ids);
  if v_reason is not null then
    raise exception 'NOT_ELIGIBLE: %', v_reason using errcode = 'P0001';
  end if;
  return app.request_generation_impl(p_org, p_actor, p_record, p_snapshot, p_content_hash, p_material_hash,
    p_rules_version, p_changes, p_document_ids, p_classification_token, p_confirm_charge, p_key,
    p_free_daily_limit, p_reservation_minutes);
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
  -- 45 s lease: below the 50 s drain budget, so a claimed render always fits one worker run.
  v_job := public.enqueue_job('pif_generation', p_org, jsonb_build_object('generation_job_id', v_gen),
                              'pif_generation:' || v_gen, null, 3, 45);
  insert into public.generation_jobs (id, organisation_id, pif_version_id, kind, reservation_id, job_id,
                                      idempotency_key, requested_by)
  values (v_gen, p_org, p_version, p_kind, p_reservation, v_job, p_key, p_actor);
  return v_gen;
end;
$$;

create or replace function app.request_rerender_impl(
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
revoke all on function app.start_generation_job(uuid, uuid, uuid, public.generation_kind, uuid, text)
  from public, anon, authenticated, service_role;

end $rollback$;
