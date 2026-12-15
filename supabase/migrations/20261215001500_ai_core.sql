-- Milestone 3: AI Core (docs/security/ai-data-processing.md, docs/architecture/ai-core.md).
--
-- 1. Authorisation of an AI run: role, current consent for the data scope and disclosure version,
--    document eligibility (available, not excluded, never a CPSR in M3 (P7), confidential
--    documents only under the formulation scope).
-- 2. Budgeted run records: a run is reserved before the provider is called (fair-use limits are
--    passed in from configuration, D3 placeholders), and finished with metadata only.
-- 3. Storing results re-checks authorisation in the same transaction, so a consent withdrawn while
--    the provider was working discards the result.
-- 4. AI suggestions: proposals with source evidence. Nothing becomes an authoritative record until
--    a person accepts it, and acceptance never silently replaces an existing value.
-- AI outputs and usage rows never contain document text beyond the short source quotes that back
-- a suggestion (shown to the same organisation only).

create type public.ai_suggestion_status as enum ('proposed', 'accepted', 'rejected', 'superseded');
create type public.ai_suggestion_target as enum ('section_field', 'ingredient', 'note');

-- ---------------------------------------------------------------------------
-- 1. Usage events: metadata about each run (no content)
-- ---------------------------------------------------------------------------
alter table public.ai_usage_events
  add column scope public.ai_consent_scope,
  add column provider text check (char_length(provider) <= 40),
  add column provider_called boolean not null default false,
  add column injection_suspected boolean not null default false,
  add column actor_user_id uuid references auth.users (id) on delete set null,
  add column finished_at timestamptz,
  add constraint ai_usage_events_outcome_check check (outcome ~ '^[a-z_]{1,40}$'),
  add constraint ai_usage_events_engine_check check (engine ~ '^[a-z_]{1,40}$'),
  add constraint ai_usage_events_tokens_check check (input_tokens >= 0 and output_tokens >= 0 and cost_micro_gbp >= 0);
create index ai_usage_events_budget_idx on public.ai_usage_events (organisation_id, created_at)
  where provider_called;

-- Cache lookups are scoped to the organisation: one organisation never receives a result produced
-- for another, even for identical bytes.
drop index if exists public.document_extractions_cache_idx;
create index document_extractions_cache_idx
  on public.document_extractions (organisation_id, input_sha256, engine, prompt_version, model);
alter table public.document_extractions
  add column consent_id uuid references public.organisation_ai_consents (id),
  add column usage_event_id uuid references public.ai_usage_events (id),
  add constraint document_extractions_engine_check check (engine ~ '^[a-z_]{1,40}$'),
  add constraint document_extractions_output_size check (octet_length(output::text) <= 200000);
-- Customers no longer change extraction status directly: decisions go through decide_ai_suggestion.
revoke update on public.document_extractions from authenticated;
drop policy if exists extractions_update on public.document_extractions;

-- ---------------------------------------------------------------------------
-- 2. Suggestions
-- ---------------------------------------------------------------------------
create table public.ai_suggestions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  pif_record_id uuid,
  formulation_id uuid,
  extraction_id uuid,
  source_document_id uuid,
  engine text not null check (engine ~ '^[a-z_]{1,40}$'),
  target public.ai_suggestion_target not null,
  target_step smallint check (target_step between 1 and 7),
  target_field text check (target_field ~ '^[a-z_]{1,60}$'),
  label text not null check (char_length(label) between 1 and 200),
  proposed jsonb not null check (octet_length(proposed::text) <= 20000),
  -- The value of the target when the suggestion was made. Acceptance refuses if it has changed.
  base_value jsonb,
  -- [{document_id, page, quote}] — quotes are verified against the source text before storing.
  evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array'
                                              and octet_length(evidence::text) <= 20000),
  confidence numeric(4, 3) check (confidence between 0 and 1),
  flags text[] not null default '{}',
  status public.ai_suggestion_status not null default 'proposed',
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  decision_replaced_existing boolean,
  created_at timestamptz not null default now(),
  foreign key (pif_record_id, organisation_id) references public.pif_records (id, organisation_id) on delete cascade,
  foreign key (formulation_id, organisation_id)
    references public.product_formulations (id, organisation_id) on delete cascade,
  foreign key (source_document_id, organisation_id)
    references public.pif_documents (id, organisation_id) on delete cascade,
  foreign key (extraction_id) references public.document_extractions (id) on delete cascade,
  check ((target = 'section_field') = (target_step is not null and target_field is not null)),
  check (target <> 'section_field' or pif_record_id is not null),
  check (target <> 'ingredient' or formulation_id is not null),
  check ((status in ('accepted', 'rejected')) = (decided_at is not null))
);
create index ai_suggestions_record_idx on public.ai_suggestions (pif_record_id, status);
create index ai_suggestions_org_idx on public.ai_suggestions (organisation_id, created_at desc);
create index ai_suggestions_document_idx on public.ai_suggestions (source_document_id);

alter table public.ai_suggestions enable row level security;
grant select on public.ai_suggestions to authenticated;
create policy ai_suggestions_select on public.ai_suggestions for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));

-- Section fields an AI suggestion may target. Identifiers, the notification reference and the
-- safety notes are never AI targets.
create or replace function app.ai_section_field_allowed(p_step smallint, p_field text) returns boolean
language sql immutable set search_path = ''
as $$
  select (p_step, p_field) in (
    (1::smallint, 'name'), (1::smallint, 'brand'), (1::smallint, 'category'), (1::smallint, 'product_type'),
    (1::smallint, 'intended_purpose'), (1::smallint, 'description'),
    (2::smallint, 'manufacturer_name'), (2::smallint, 'manufacturer_address'), (2::smallint, 'manufacturer_country'),
    (4::smallint, 'method'), (4::smallint, 'manufacturing_site'), (4::smallint, 'gmp_statement'),
    (4::smallint, 'gmp_standard'),
    (6::smallint, 'claims'), (6::smallint, 'animal_testing_statement'));
$$;
alter table public.ai_suggestions add constraint ai_suggestions_field_allowed
  check (target <> 'section_field' or app.ai_section_field_allowed(target_step, target_field));

-- ---------------------------------------------------------------------------
-- 3. Authorisation
-- ---------------------------------------------------------------------------
-- Returns {allowed, consent_id, reason}. Reasons: NO_CONSENT, CONSENT_OUTDATED, SCOPE_MISMATCH,
-- DOCUMENT_NOT_FOUND, DOCUMENT_NOT_AVAILABLE, DOCUMENT_EXCLUDED, DOCUMENT_INELIGIBLE.
-- The platform switch is checked by the server before this is called.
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

-- ---------------------------------------------------------------------------
-- 4. Run records and budgets
-- ---------------------------------------------------------------------------
-- Records a run that did not call the provider (refusal, cache hit, unreadable input).
create or replace function public.record_ai_event(
  p_org uuid, p_actor uuid, p_engine text, p_scope public.ai_consent_scope, p_outcome text,
  p_document uuid default null, p_record uuid default null, p_consent uuid default null,
  p_cache_hit boolean default false
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  insert into public.ai_usage_events (organisation_id, actor_user_id, engine, scope, outcome, document_id,
    pif_record_id, consent_id, cache_hit, finished_at)
  values (p_org, p_actor, p_engine, p_scope, p_outcome, p_document, p_record, p_consent, p_cache_hit, app.now())
  returning id into v_id;
  return v_id;
end;
$$;

-- Reserves one provider call against the organisation's fair-use budget. p_limits:
-- {runs_per_month_free, runs_per_month_subscriber, runs_per_hour, cost_ceiling_micro_gbp}
-- (configuration; the values are D3 placeholders). Serialised per organisation, so concurrent
-- runs cannot both slip under a limit. Raises AI_BUDGET_EXCEEDED or AI_RATE_LIMITED.
create or replace function public.begin_ai_run(
  p_org uuid, p_actor uuid, p_engine text, p_scope public.ai_consent_scope, p_consent uuid,
  p_provider text, p_model text, p_prompt_version text, p_document uuid, p_record uuid, p_limits jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_month_start timestamptz := date_trunc('month', app.now());
  v_runs integer;
  v_hour integer;
  v_cost bigint;
  v_subscriber boolean;
  v_max integer;
  v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform pg_advisory_xact_lock(hashtext('ai_budget'), hashtext(p_org::text));
  select exists (select 1 from public.subscriptions where organisation_id = p_org
                  and status in ('active', 'trialing', 'past_due')) into v_subscriber;
  v_max := (p_limits ->> case when v_subscriber then 'runs_per_month_subscriber' else 'runs_per_month_free' end)::integer;
  select count(*), coalesce(sum(cost_micro_gbp), 0) into v_runs, v_cost from public.ai_usage_events
   where organisation_id = p_org and provider_called and created_at >= v_month_start;
  select count(*) into v_hour from public.ai_usage_events
   where organisation_id = p_org and provider_called and created_at >= app.now() - interval '1 hour';
  if v_max is null or v_runs >= v_max or v_cost >= (p_limits ->> 'cost_ceiling_micro_gbp')::bigint then
    raise exception 'AI_BUDGET_EXCEEDED: monthly AI allowance used' using errcode = 'P0001';
  end if;
  if v_hour >= (p_limits ->> 'runs_per_hour')::integer then
    raise exception 'AI_RATE_LIMITED: too many AI requests this hour' using errcode = 'P0001';
  end if;
  insert into public.ai_usage_events (organisation_id, actor_user_id, engine, scope, outcome, provider, model,
    prompt_version, document_id, pif_record_id, consent_id, provider_called)
  values (p_org, p_actor, p_engine, p_scope, 'in_progress', p_provider, p_model, p_prompt_version, p_document,
    p_record, p_consent, true)
  returning id into v_id;
  return v_id;
end;
$$;

-- Finishes a reserved run with metadata only.
create or replace function public.finish_ai_run(
  p_event uuid, p_outcome text, p_input_tokens integer, p_output_tokens integer, p_cost_micro_gbp bigint,
  p_latency_ms integer, p_injection_suspected boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.ai_usage_events
     set outcome = p_outcome, input_tokens = greatest(coalesce(p_input_tokens, 0), 0),
         output_tokens = greatest(coalesce(p_output_tokens, 0), 0),
         cost_micro_gbp = greatest(coalesce(p_cost_micro_gbp, 0), 0), latency_ms = p_latency_ms,
         injection_suspected = coalesce(p_injection_suspected, false), finished_at = app.now()
   where id = p_event and outcome = 'in_progress';
  if not found then
    raise exception 'NOT_FOUND: AI run not in progress' using errcode = 'P0002';
  end if;
end;
$$;

-- Usage summary for the organisation's own settings page and the server's budget display.
create or replace function public.ai_usage_summary(p_org uuid, p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v jsonb;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  select jsonb_build_object(
    'runs_this_month', count(*) filter (where provider_called),
    'cache_hits_this_month', count(*) filter (where cache_hit),
    'refusals_this_month', count(*) filter (where outcome like 'refused_%'),
    'blocked_this_month', count(*) filter (where outcome in ('blocked_assertion', 'schema_invalid')),
    'cost_micro_gbp_this_month', coalesce(sum(cost_micro_gbp), 0),
    'input_tokens_this_month', coalesce(sum(input_tokens), 0),
    'output_tokens_this_month', coalesce(sum(output_tokens), 0),
    'subscriber', exists (select 1 from public.subscriptions s where s.organisation_id = p_org
                           and s.status in ('active', 'trialing', 'past_due')))
    into v
    from public.ai_usage_events
   where organisation_id = p_org and created_at >= date_trunc('month', app.now());
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Storing results (authorisation re-checked in the same transaction)
-- ---------------------------------------------------------------------------
-- p_extraction: {engine, model, prompt_version, input_sha256, output, field_confidences} or null.
-- p_suggestions: [{target, target_step, target_field, label, proposed, evidence, confidence, flags,
--                  formulation_id}] — base_value is read here, not trusted from the caller.
-- Returns {stored, extraction_id, suggestions} or {stored:false, reason}.
create or replace function public.store_ai_result(
  p_org uuid, p_actor uuid, p_scope public.ai_consent_scope, p_disclosure_version text,
  p_event uuid, p_document uuid, p_record uuid, p_extraction jsonb, p_suggestions jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_auth jsonb;
  v_consent uuid;
  v_extraction uuid;
  v_item jsonb;
  v_step smallint;
  v_field text;
  v_base jsonb;
  v_form uuid;
  v_count integer := 0;
begin
  -- Lock the consent row so a concurrent withdrawal is ordered before or after this store.
  perform 1 from public.organisation_ai_consents
   where organisation_id = p_org and scope = p_scope and withdrawn_at is null for update;
  v_auth := public.ai_authorise(p_org, p_actor, p_scope, p_document, p_disclosure_version);
  if not (v_auth ->> 'allowed')::boolean then
    return jsonb_build_object('stored', false, 'reason', v_auth ->> 'reason');
  end if;
  v_consent := (v_auth ->> 'consent_id')::uuid;
  if p_record is not null and not exists (
       select 1 from public.pif_records where id = p_record and organisation_id = p_org) then
    raise exception 'NOT_FOUND: record' using errcode = 'P0002';
  end if;
  if jsonb_typeof(coalesce(p_suggestions, '[]')) <> 'array' or jsonb_array_length(coalesce(p_suggestions, '[]')) > 300 then
    raise exception 'INVALID_INPUT: suggestions' using errcode = 'P0001';
  end if;

  if p_extraction is not null and p_document is not null then
    insert into public.document_extractions (organisation_id, document_id, engine, model, prompt_version,
      input_sha256, output, field_confidences, consent_id, usage_event_id)
    values (p_org, p_document, p_extraction ->> 'engine', p_extraction ->> 'model', p_extraction ->> 'prompt_version',
      p_extraction ->> 'input_sha256', p_extraction -> 'output', p_extraction -> 'field_confidences', v_consent, p_event)
    returning id into v_extraction;
    -- Earlier unconfirmed proposals from the same document and engine are superseded.
    update public.document_extractions set status = 'superseded'
     where document_id = p_document and engine = p_extraction ->> 'engine' and status = 'proposed'
       and id <> v_extraction;
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_suggestions, '[]')) loop
    v_step := nullif(v_item ->> 'target_step', '')::smallint;
    v_field := nullif(v_item ->> 'target_field', '');
    v_form := nullif(v_item ->> 'formulation_id', '')::uuid;
    v_base := null;
    if v_item ->> 'target' = 'section_field' then
      if p_record is null or not app.ai_section_field_allowed(v_step, v_field) then
        raise exception 'INVALID_INPUT: suggestion target not allowed' using errcode = 'P0001';
      end if;
      select s.data -> v_field into v_base from public.pif_sections s
       where s.pif_record_id = p_record and s.step = v_step and s.organisation_id = p_org;
    elsif v_item ->> 'target' = 'ingredient' then
      if p_scope <> 'formulation_data' or v_form is null or not exists (
           select 1 from public.product_formulations where id = v_form and organisation_id = p_org) then
        raise exception 'INVALID_INPUT: ingredient suggestion needs a formulation and formulation consent'
          using errcode = 'P0001';
      end if;
    end if;
    -- Older proposals for the same target from the same source are superseded.
    update public.ai_suggestions set status = 'superseded'
     where organisation_id = p_org and status = 'proposed'
       and source_document_id is not distinct from p_document
       and engine = v_item ->> 'engine'
       and target = (v_item ->> 'target')::public.ai_suggestion_target
       and target_step is not distinct from v_step and target_field is not distinct from v_field
       and pif_record_id is not distinct from p_record
       and created_at < now() -- never a proposal stored earlier in this same run
       and (v_item ->> 'target' <> 'ingredient' or proposed ->> 'inci_name' = v_item -> 'proposed' ->> 'inci_name')
       and (v_item ->> 'target' <> 'note' or label = left(v_item ->> 'label', 200));
    insert into public.ai_suggestions (organisation_id, pif_record_id, formulation_id, extraction_id,
      source_document_id, engine, target, target_step, target_field, label, proposed, base_value, evidence,
      confidence, flags)
    values (p_org, p_record, v_form, v_extraction, p_document, v_item ->> 'engine',
      (v_item ->> 'target')::public.ai_suggestion_target, v_step, v_field, left(v_item ->> 'label', 200),
      v_item -> 'proposed', v_base, coalesce(v_item -> 'evidence', '[]'),
      (v_item ->> 'confidence')::numeric,
      coalesce(array(select jsonb_array_elements_text(coalesce(v_item -> 'flags', '[]'))), '{}'));
    v_count := v_count + 1;
  end loop;

  perform app.audit(p_org, p_actor, 'user', 'ai.result_stored', 'ai_usage_events', p_event::text,
    jsonb_build_object('suggestions', v_count, 'document_id', p_document, 'scope', p_scope));
  return jsonb_build_object('stored', true, 'extraction_id', v_extraction, 'suggestions', v_count);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Human decision on a suggestion
-- ---------------------------------------------------------------------------
-- Accepting writes the value (or the person's edited value) to its target. It never silently
-- replaces existing data:
--   * if the target changed since the suggestion was made -> STALE_SUGGESTION;
--   * if the target already holds a different, non-empty value -> CONFIRM_REPLACE, unless the
--     person explicitly confirmed replacing it (p_replace_existing).
-- Notes (summaries, classifications, consistency findings) are only acknowledged.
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

-- Confirmation stamps keep the actor passed by a server function (auth.uid() is null there).
create or replace function app.stamp_extraction_confirmation() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'confirmed' then
      new.confirmed_by := coalesce(auth.uid(), new.confirmed_by);
      new.confirmed_at := coalesce(new.confirmed_at, now());
    elsif old.status = 'confirmed' then
      new.confirmed_by := null;
      new.confirmed_at := null;
    end if;
  end if;
  return new;
end;
$$;


-- Consent under the current disclosure version. A consent given under an older version is
-- closed (recorded as withdrawn by the same admin) and replaced, so the history shows both.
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

-- Consent withdrawal: unchanged contract, but pending proposals stay visible (they were produced
-- with consent); new runs are refused at once by ai_authorise.

-- ---------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in (
       'ai_authorise', 'record_ai_event', 'begin_ai_run', 'finish_ai_run', 'ai_usage_summary',
       'store_ai_result', 'decide_ai_suggestion')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end;
$$;
grant execute on function app.ai_section_field_allowed(smallint, text) to authenticated, service_role;
