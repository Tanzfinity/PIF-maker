-- Pre-Milestone 4 AI safeguards (owner decisions after Milestone 3 acceptance, 2026-12-15).
--
-- 1. D24: CPSRs (and generated PIFs) can never enter AI processing. Enforced at every database
--    boundary an AI run passes through: job creation, run start, cache use, stored extractions and
--    stored suggestions. Independent of consent scope and of the per-document exclusion switch.
-- 2. D25: the monthly cost ceiling is enforced with a worst-case cost reservation taken before the
--    provider is called, so concurrent or large runs cannot overshoot it. Usage reporting
--    distinguishes runs, documents processed and tasks.
-- 3. Evidence invalidation: AI-derived values whose source document is replaced, has a removal
--    request, or is otherwise unavailable are marked as such. Nothing is deleted; the marking is
--    recomputed if the document becomes available again (for example a cancelled removal).

-- ---------------------------------------------------------------------------
-- 1. D24: CPSR exclusion
-- ---------------------------------------------------------------------------
-- True when a document must never be processed by AI. Fails closed: an unknown id is ineligible.
create or replace function app.ai_document_ineligible(p_document uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select d.kind in ('cpsr', 'generated_pif') from public.pif_documents d where d.id = p_document),
                  true);
$$;

-- Document ids referenced by a job payload ({document_id} or {document_ids: [...]}).
create or replace function app.job_document_ids(p_payload jsonb) returns uuid[]
language plpgsql immutable set search_path = ''
as $$
declare
  v uuid[] := '{}';
  e jsonb;
begin
  if p_payload ? 'document_id' and jsonb_typeof(p_payload -> 'document_id') = 'string' then
    v := v || (p_payload ->> 'document_id')::uuid;
  end if;
  if jsonb_typeof(p_payload -> 'document_ids') = 'array' then
    for e in select * from jsonb_array_elements(p_payload -> 'document_ids') loop
      v := v || (e #>> '{}')::uuid;
    end loop;
  end if;
  return v;
end;
$$;

-- Jobs: only these non-AI kinds may reference a CPSR. Every other kind (including any future AI
-- job kind) is refused if its payload names a CPSR or a generated PIF.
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
create trigger jobs_guard_documents before insert or update of kind, payload on public.jobs
  for each row execute function app.guard_job_documents();

-- Run records: a run that calls the provider or reuses a cached result may not name an ineligible
-- document. Refusal events (no provider call) may, so refused attempts stay visible.
create or replace function app.guard_ai_usage_document() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.document_id is not null and (new.provider_called or new.cache_hit)
     and app.ai_document_ineligible(new.document_id) then
    raise exception 'AI_DOCUMENT_INELIGIBLE: this document can never be processed by AI' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger ai_usage_events_guard_document before insert or update of document_id, provider_called, cache_hit
  on public.ai_usage_events for each row execute function app.guard_ai_usage_document();

-- Extractions are AI output only (engine names of the AI Core).
create or replace function app.guard_extraction_document() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if app.ai_document_ineligible(new.document_id) then
    raise exception 'AI_DOCUMENT_INELIGIBLE: this document can never be processed by AI' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger document_extractions_guard_document before insert or update of document_id
  on public.document_extractions for each row execute function app.guard_extraction_document();

-- Suggestions: neither the source nor any evidence item may be an ineligible document.
create or replace function app.guard_suggestion_documents() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare e jsonb;
begin
  if new.source_document_id is not null and app.ai_document_ineligible(new.source_document_id) then
    raise exception 'AI_DOCUMENT_INELIGIBLE: this document can never be processed by AI' using errcode = 'P0001';
  end if;
  for e in select * from jsonb_array_elements(new.evidence) loop
    if jsonb_typeof(e -> 'document_id') <> 'string' or app.ai_document_ineligible((e ->> 'document_id')::uuid) then
      raise exception 'AI_DOCUMENT_INELIGIBLE: evidence must come from an eligible document' using errcode = 'P0001';
    end if;
  end loop;
  return new;
end;
$$;
create trigger ai_suggestions_guard_documents before insert or update of source_document_id, evidence
  on public.ai_suggestions for each row execute function app.guard_suggestion_documents();

-- A document's kind never changes after upload (closes "reclassify into a CPSR" and the reverse).
create or replace function app.forbid_document_kind_change() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.kind is distinct from old.kind then
    raise exception 'IMMUTABLE: a document''s kind cannot change after upload' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger pif_documents_kind_immutable before update of kind on public.pif_documents
  for each row execute function app.forbid_document_kind_change();

-- ---------------------------------------------------------------------------
-- 2. D25: cost reservation and usage reporting
-- ---------------------------------------------------------------------------
alter table public.ai_usage_events
  add column reserved_cost_micro_gbp bigint not null default 0 check (reserved_cost_micro_gbp >= 0);

drop function public.begin_ai_run(uuid, uuid, text, public.ai_consent_scope, uuid, text, text, text, uuid, uuid, jsonb);

-- p_estimated_cost_micro_gbp: the server's worst-case cost for this run (input upper bound plus the
-- maximum output tokens at the configured prices). It is reserved until the run finishes, so the
-- spent cost plus all open reservations can never pass the ceiling.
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
revoke all on function public.begin_ai_run(uuid, uuid, text, public.ai_consent_scope, uuid, text, text, text, uuid,
  uuid, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.begin_ai_run(uuid, uuid, text, public.ai_consent_scope, uuid, text, text, text, uuid,
  uuid, jsonb, bigint) to service_role;

-- Runs = provider calls (what the allowance counts); documents = distinct documents read by a
-- provider call that produced a stored result; tasks = runs per engine.
create or replace function public.ai_usage_summary(p_org uuid, p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v jsonb;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  select jsonb_build_object(
    'runs_this_month', count(*) filter (where provider_called),
    'documents_processed_this_month', count(distinct document_id)
        filter (where provider_called and outcome in ('ok', 'blocked_assertion')),
    'runs_by_task_this_month', coalesce((
        select jsonb_object_agg(engine, n) from (
          select engine, count(*) as n from public.ai_usage_events
           where organisation_id = p_org and provider_called and created_at >= date_trunc('month', app.now())
           group by engine) t), '{}'::jsonb),
    'cache_hits_this_month', count(*) filter (where cache_hit),
    'refusals_this_month', count(*) filter (where outcome like 'refused_%'),
    'blocked_this_month', count(*) filter (where outcome in ('blocked_assertion', 'schema_invalid')),
    'cost_micro_gbp_this_month', coalesce(sum(cost_micro_gbp), 0),
    'reserved_micro_gbp_open', coalesce(sum(reserved_cost_micro_gbp) filter (where outcome = 'in_progress'), 0),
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
-- 3. Evidence invalidation (policy: docs/architecture/ai-core.md §7)
-- ---------------------------------------------------------------------------
create type public.ai_evidence_state as enum ('current', 'source_replaced', 'source_removal_requested',
  'source_unavailable');

alter table public.ai_suggestions
  add column evidence_state public.ai_evidence_state not null default 'current',
  add column evidence_state_changed_at timestamptz;

-- The state of one source document as evidence.
create or replace function app.document_evidence_state(p_document uuid) returns public.ai_evidence_state
language sql stable security definer set search_path = ''
as $$
  select case
    when d.id is null then 'source_unavailable'
    when d.deletion_requested_at is not null then 'source_removal_requested'
    when d.status <> 'available' then 'source_unavailable'
    when exists (select 1 from public.pif_documents n where n.supersedes_id = d.id and n.status = 'available'
                  and n.deletion_requested_at is null) then 'source_replaced'
    else 'current' end::public.ai_evidence_state
  from (select p_document as pid) x left join public.pif_documents d on d.id = x.pid;
$$;

-- Worst state over a suggestion's source and evidence documents.
create or replace function app.suggestion_evidence_state(p_source uuid, p_evidence jsonb)
returns public.ai_evidence_state
language sql stable security definer set search_path = ''
as $$
  select coalesce(max(app.document_evidence_state(doc)), 'current')
    from (select p_source as doc where p_source is not null
          union
          select (e ->> 'document_id')::uuid from jsonb_array_elements(coalesce(p_evidence, '[]')) e
           where jsonb_typeof(e -> 'document_id') = 'string') docs;
$$;

create or replace function app.refresh_ai_evidence(p_document uuid) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
  v_org uuid;
begin
  if p_document is null then return 0; end if;
  with changed as (
    update public.ai_suggestions s
       set evidence_state = app.suggestion_evidence_state(s.source_document_id, s.evidence),
           evidence_state_changed_at = app.now()
     where (s.source_document_id = p_document
            or s.evidence @> jsonb_build_array(jsonb_build_object('document_id', p_document::text)))
       and s.evidence_state is distinct from app.suggestion_evidence_state(s.source_document_id, s.evidence)
    returning s.organisation_id)
  select count(*), min(organisation_id::text)::uuid into v_count, v_org from changed;
  if v_count > 0 then
    perform app.audit(v_org, null, 'system', 'ai.evidence_state_changed', 'pif_documents', p_document::text,
      jsonb_build_object('suggestions', v_count));
  end if;
  return v_count;
end;
$$;

create or replace function app.on_document_evidence_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.refresh_ai_evidence(new.id);
  -- A newer upload becoming available (or being withdrawn) changes the state of the one it replaces.
  perform app.refresh_ai_evidence(new.supersedes_id);
  return null;
end;
$$;
create trigger pif_documents_ai_evidence after update of status, deletion_requested_at on public.pif_documents
  for each row execute function app.on_document_evidence_change();

-- New suggestions start with the state of their evidence; acceptance requires current evidence.
create or replace function app.check_suggestion_evidence() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.evidence_state := app.suggestion_evidence_state(new.source_document_id, new.evidence);
  elsif new.status = 'accepted' and old.status = 'proposed' then
    new.evidence_state := app.suggestion_evidence_state(new.source_document_id, new.evidence);
    if new.evidence_state <> 'current' then
      raise exception 'SOURCE_UNAVAILABLE: the source document is no longer available' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
create trigger ai_suggestions_check_evidence before insert or update of status on public.ai_suggestions
  for each row execute function app.check_suggestion_evidence();

revoke all on function app.ai_document_ineligible(uuid), app.document_evidence_state(uuid),
  app.suggestion_evidence_state(uuid, jsonb), app.refresh_ai_evidence(uuid) from public, anon, authenticated;
