-- Rollback of 20261223003910_ai_processing_prohibited. DEVELOPMENT ONLY.
--
-- It restores the definitions of migrations 0700, 1500 and 1600 word for word, which RE-OPENS the
-- database half of AI processing of customer documents. That contradicts ADR 0003 Amendment 1 to §3,
-- so it must never run on a database that holds customer data. The application still refuses.
-- No row is changed. Documents uploaded while 3910 was applied keep ai_excluded = true.
--
-- Guard: refuses unless the transaction states that this is a development database:
--   select set_config('pif.allow_pre_3910_rollback', 'development', true);
--
-- One transaction.

do $$
begin
  if to_regprocedure('app.guard_suggestion_acceptance()') is null then
    raise exception 'M3910_ROLLBACK: migration 20261223003910 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3910_rollback', true), '') <> 'development' then
    raise exception 'M3910_ROLLBACK_REFUSED: this rollback re-opens AI processing of customer documents in the '
      'database (ADR 0003 Amendment 1 to §3). In a development database only, set '
      'pif.allow_pre_3910_rollback to development in this transaction.';
  end if;
end $$;

drop trigger ai_suggestions_guard_acceptance on public.ai_suggestions;
drop function app.guard_suggestion_acceptance();
alter table public.pif_documents alter column ai_excluded set default false;
grant update (ai_excluded) on public.pif_documents to authenticated;
comment on column public.pif_documents.ai_excluded is null;
comment on function app.ai_document_ineligible(uuid) is null;

create or replace function app.ai_document_ineligible(p_document uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select d.kind in ('cpsr', 'generated_pif') from public.pif_documents d where d.id = p_document),
                  true);
$$;

create or replace function app.guard_job_documents() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_doc uuid;
begin
  if new.kind in ('document_scan', 'pif_generation', 'data_export') then
    return new;
  end if;
  foreach v_doc in array app.job_document_ids(new.payload) loop
    if exists (select 1 from public.pif_documents where id = v_doc and kind in ('cpsr', 'generated_pif')) then
      raise exception 'AI_DOCUMENT_INELIGIBLE: this document can never be processed by AI' using errcode = 'P0001';
    end if;
  end loop;
  return new;
end;
$$;

create or replace function public.ai_authorise(
  p_org uuid, p_actor uuid, p_scope public.ai_consent_scope, p_document uuid, p_disclosure_version text
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.organisation_ai_consents;
  d public.pif_documents;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if p_document is not null then
    select * into d from public.pif_documents where id = p_document and organisation_id = p_org;
    if not found then
      return jsonb_build_object('allowed', false, 'reason', 'DOCUMENT_NOT_FOUND');
    end if;
    -- M3 (P7): CPSRs and generated PIFs are never sent to an AI service.
    if d.kind in ('cpsr', 'generated_pif') then
      return jsonb_build_object('allowed', false, 'reason', 'DOCUMENT_INELIGIBLE');
    end if;
    if d.status <> 'available' then
      return jsonb_build_object('allowed', false, 'reason', 'DOCUMENT_NOT_AVAILABLE');
    end if;
    if d.ai_excluded then
      return jsonb_build_object('allowed', false, 'reason', 'DOCUMENT_EXCLUDED');
    end if;
    -- Confidential formulation documents need the separate formulation consent.
    if d.confidentiality = 'confidential_formulation' and p_scope <> 'formulation_data' then
      return jsonb_build_object('allowed', false, 'reason', 'SCOPE_MISMATCH');
    end if;
  end if;
  select * into c from public.organisation_ai_consents
   where organisation_id = p_org and scope = p_scope and withdrawn_at is null;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'NO_CONSENT');
  end if;
  if c.disclosure_version is distinct from p_disclosure_version then
    return jsonb_build_object('allowed', false, 'reason', 'CONSENT_OUTDATED');
  end if;
  return jsonb_build_object('allowed', true, 'consent_id', c.id);
end;
$$;

create or replace function public.begin_ai_run(
  p_org uuid, p_actor uuid, p_engine text, p_scope public.ai_consent_scope, p_consent uuid,
  p_provider text, p_model text, p_prompt_version text, p_document uuid, p_record uuid, p_limits jsonb,
  p_estimated_cost_micro_gbp bigint
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_month_start timestamptz := date_trunc('month', app.now());
  v_runs integer;
  v_hour integer;
  v_committed bigint;
  v_subscriber boolean;
  v_max integer;
  v_ceiling bigint := (p_limits ->> 'cost_ceiling_micro_gbp')::bigint;
  v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  -- Fail closed on missing configuration.
  if p_estimated_cost_micro_gbp is null or p_estimated_cost_micro_gbp < 0 or v_ceiling is null
     or (p_limits ->> 'runs_per_hour') is null then
    raise exception 'AI_BUDGET_EXCEEDED: AI limits are not configured' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('ai_budget'), hashtext(p_org::text));
  select exists (select 1 from public.subscriptions where organisation_id = p_org
                  and status in ('active', 'trialing', 'past_due')) into v_subscriber;
  v_max := (p_limits ->> case when v_subscriber then 'runs_per_month_subscriber' else 'runs_per_month_free' end)::integer;
  select count(*),
         coalesce(sum(case when outcome = 'in_progress'
                           then greatest(reserved_cost_micro_gbp, cost_micro_gbp) else cost_micro_gbp end), 0)
    into v_runs, v_committed
    from public.ai_usage_events
   where organisation_id = p_org and provider_called and created_at >= v_month_start;
  select count(*) into v_hour from public.ai_usage_events
   where organisation_id = p_org and provider_called and created_at >= app.now() - interval '1 hour';
  if v_max is null or v_runs >= v_max or v_committed + p_estimated_cost_micro_gbp > v_ceiling then
    raise exception 'AI_BUDGET_EXCEEDED: monthly AI allowance used' using errcode = 'P0001';
  end if;
  if v_hour >= (p_limits ->> 'runs_per_hour')::integer then
    raise exception 'AI_RATE_LIMITED: too many AI requests this hour' using errcode = 'P0001';
  end if;
  insert into public.ai_usage_events (organisation_id, actor_user_id, engine, scope, outcome, provider, model,
    prompt_version, document_id, pif_record_id, consent_id, provider_called, reserved_cost_micro_gbp)
  values (p_org, p_actor, p_engine, p_scope, 'in_progress', p_provider, p_model, p_prompt_version, p_document,
    p_record, p_consent, true, p_estimated_cost_micro_gbp)
  returning id into v_id;
  return v_id;
end;
$$;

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

create or replace function public.record_ai_consent(
  p_org uuid, p_actor uuid, p_scope public.ai_consent_scope, p_disclosure_version text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  c public.organisation_ai_consents;
  v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'admin');
  if coalesce(char_length(p_disclosure_version), 0) not between 1 and 60 then
    raise exception 'INVALID_INPUT: disclosure version' using errcode = 'P0001';
  end if;
  select * into c from public.organisation_ai_consents
   where organisation_id = p_org and scope = p_scope and withdrawn_at is null for update;
  if found and c.disclosure_version = p_disclosure_version then return c.id; end if;
  if found then
    update public.organisation_ai_consents set withdrawn_at = app.now(), withdrawn_by = p_actor where id = c.id;
  end if;
  insert into public.organisation_ai_consents (organisation_id, scope, disclosure_version, accepted_by, accepted_at)
  values (p_org, p_scope, p_disclosure_version, p_actor, app.now()) returning id into v_id;
  perform app.audit(p_org, p_actor, 'user', 'ai.consent_given', 'organisation_ai_consents', v_id::text,
    jsonb_build_object('scope', p_scope, 'disclosure_version', p_disclosure_version,
                       'replaced_outdated', c.id is not null));
  return v_id;
end;
$$;

create or replace function public.decide_ai_suggestion(
  p_org uuid, p_actor uuid, p_suggestion uuid, p_accept boolean, p_replace_existing boolean default false,
  p_value jsonb default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.ai_suggestions;
  sec public.pif_sections;
  v_value jsonb;
  v_current jsonb;
  v_replaced boolean := false;
  v_existing uuid;
  v_pos integer;
  v_conc numeric;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  select * into s from public.ai_suggestions where id = p_suggestion and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: suggestion' using errcode = 'P0002';
  end if;
  if s.status <> 'proposed' then
    raise exception 'ALREADY_DECIDED: suggestion is %', s.status using errcode = 'P0001';
  end if;

  if not p_accept then
    update public.ai_suggestions set status = 'rejected', decided_by = p_actor, decided_at = app.now()
     where id = s.id;
    perform app.audit(p_org, p_actor, 'user', 'ai.suggestion_rejected', 'ai_suggestions', s.id::text,
      jsonb_build_object('target', s.target, 'step', s.target_step, 'field', s.target_field));
    return jsonb_build_object('status', 'rejected');
  end if;

  v_value := coalesce(p_value, s.proposed);
  if s.target = 'section_field' then
    if jsonb_typeof(v_value) <> 'string' or char_length(v_value #>> '{}') > 10000 then
      raise exception 'INVALID_INPUT: value must be text of at most 10000 characters' using errcode = 'P0001';
    end if;
    select * into sec from public.pif_sections
     where pif_record_id = s.pif_record_id and step = s.target_step and organisation_id = p_org for update;
    if not found then
      raise exception 'NOT_FOUND: section' using errcode = 'P0002';
    end if;
    v_current := sec.data -> s.target_field;
    if v_current is distinct from s.base_value then
      raise exception 'STALE_SUGGESTION: the field changed after this suggestion was made' using errcode = 'P0001';
    end if;
    if coalesce(v_current #>> '{}', '') <> '' and v_current is distinct from v_value then
      if not p_replace_existing then
        raise exception 'CONFIRM_REPLACE: the field already has a value' using errcode = 'P0001';
      end if;
      v_replaced := true;
    end if;
    update public.pif_sections set data = jsonb_set(data, array[s.target_field], v_value, true),
           updated_by = p_actor
     where id = sec.id;
  elsif s.target = 'ingredient' then
    if jsonb_typeof(v_value) <> 'object' or coalesce(v_value ->> 'inci_name', '') = ''
       or char_length(v_value ->> 'inci_name') > 500 then
      raise exception 'INVALID_INPUT: ingredient needs an INCI name' using errcode = 'P0001';
    end if;
    begin
      v_conc := nullif(v_value ->> 'concentration_value', '')::numeric;
    exception when invalid_text_representation then
      raise exception 'INVALID_INPUT: concentration must be a number' using errcode = 'P0001';
    end;
    perform 1 from public.product_formulations where id = s.formulation_id and organisation_id = p_org for update;
    select id into v_existing from public.ingredients
     where formulation_id = s.formulation_id and lower(inci_name) = lower(v_value ->> 'inci_name') limit 1;
    if v_existing is not null then
      if not p_replace_existing then
        raise exception 'CONFIRM_REPLACE: this ingredient is already in the formulation' using errcode = 'P0001';
      end if;
      update public.ingredients
         set concentration_value = v_conc,
             concentration_original = left(v_value ->> 'concentration_original', 100),
             concentration_unit = coalesce(nullif(v_value ->> 'concentration_unit', ''), concentration_unit),
             function = coalesce(left(v_value ->> 'function', 200), function),
             trade_name = coalesce(left(v_value ->> 'trade_name', 200), trade_name),
             source_extraction_id = s.extraction_id
       where id = v_existing;
      v_replaced := true;
    else
      select coalesce(max(position), -1) + 1 into v_pos from public.ingredients where formulation_id = s.formulation_id;
      insert into public.ingredients (organisation_id, formulation_id, position, trade_name, inci_name, cas_no,
        concentration_value, concentration_unit, concentration_original, function, supplier_name, source_extraction_id)
      values (p_org, s.formulation_id, v_pos, left(v_value ->> 'trade_name', 200), v_value ->> 'inci_name',
        left(v_value ->> 'cas_no', 50), v_conc, coalesce(nullif(v_value ->> 'concentration_unit', ''), '%'),
        left(v_value ->> 'concentration_original', 100), left(v_value ->> 'function', 200),
        left(v_value ->> 'supplier_name', 200), s.extraction_id);
    end if;
    update public.product_formulations set updated_at = now() where id = s.formulation_id;
  end if;

  update public.ai_suggestions
     set status = 'accepted', decided_by = p_actor, decided_at = app.now(), decision_replaced_existing = v_replaced
   where id = s.id;
  if s.extraction_id is not null then
    update public.document_extractions set status = 'confirmed', confirmed_by = p_actor, confirmed_at = app.now()
     where id = s.extraction_id and status = 'proposed';
  end if;
  perform app.audit(p_org, p_actor, 'user', 'ai.suggestion_accepted', 'ai_suggestions', s.id::text,
    jsonb_build_object('target', s.target, 'step', s.target_step, 'field', s.target_field,
                       'edited', p_value is not null, 'replaced_existing', v_replaced));
  return jsonb_build_object('status', 'accepted', 'replaced_existing', v_replaced);
end;
$$;
