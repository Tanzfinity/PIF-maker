-- ADR 0003, Amendment 1 to §3 (AI privacy): customer documents and protected formulation
-- information are never processed by AI, by any provider, in any environment, whatever consent
-- exists. No customer field is approved for AI processing.
--
-- What changes:
--   1. every customer document is ineligible for AI (before: only CPSRs and generated PIFs);
--   2. no AI run can be authorised or started, and no result can be stored;
--   3. no new AI consent can be recorded (withdrawal stays available);
--   4. a stored AI suggestion can no longer be accepted (the database function can still reject
--      one, but no customer screen or action calls it: see D18);
--   5. job kinds starting with `ai_` are refused, and a job of another kind may name a customer
--      document in `document_id` or `document_ids` only if it is a known non-AI kind;
--   6. new documents are marked AI-excluded, and customers can no longer switch that off.
--
-- What does NOT change: no row is updated or deleted. Accepted values in products, sections and
-- ingredients, and all extractions, suggestions, consents, usage events and audit entries, stay as
-- they are. Their retention is reviewed separately (D18).
--
-- Migration number 3900 stays reserved for OD-2b.

-- ---------------------------------------------------------------------------
-- 1. Every customer document is ineligible
-- ---------------------------------------------------------------------------
-- Used by the guards of migration 1600 on ai_usage_events (provider call or cache reuse),
-- document_extractions and ai_suggestions. The argument is kept so those guards need no change.
create or replace function app.ai_document_ineligible(p_document uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select true;
$$;
comment on function app.ai_document_ineligible(uuid) is
  'ADR 0003 Amendment 1 to §3: no customer document may be processed by AI, whatever its kind.';

-- Jobs. Kinds starting with `ai_` are refused altogether. Of the other kinds, only the
-- three below may name a document; the rest are refused if the payload has a document in its
-- top-level `document_id` (text) or `document_ids` (array), which is all app.job_document_ids reads.
-- A document under another key or nested deeper is NOT recognised. This is a safeguard on known
-- payload shapes, not proof that no job can refer to a document. The application has no AI handler.
create or replace function app.guard_job_documents() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.kind like 'ai\_%' then
    raise exception 'AI_PROCESSING_PROHIBITED: AI jobs are not permitted' using errcode = 'P0001';
  end if;
  if new.kind in ('document_scan', 'pif_generation', 'data_export') then
    return new;
  end if;
  if cardinality(app.job_document_ids(new.payload)) > 0 then
    raise exception 'AI_DOCUMENT_INELIGIBLE: this job kind may not name a customer document' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. No AI run can be authorised, started or stored
-- ---------------------------------------------------------------------------
-- store_ai_result re-checks ai_authorise in its own transaction, so it stores nothing either.
create or replace function public.ai_authorise(
  p_org uuid, p_actor uuid, p_scope public.ai_consent_scope, p_document uuid, p_disclosure_version text
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'editor');
  return jsonb_build_object('allowed', false, 'reason', 'AI_PROHIBITED');
end;
$$;

create or replace function public.begin_ai_run(
  p_org uuid, p_actor uuid, p_engine text, p_scope public.ai_consent_scope, p_consent uuid,
  p_provider text, p_model text, p_prompt_version text, p_document uuid, p_record uuid, p_limits jsonb,
  p_estimated_cost_micro_gbp bigint
) returns uuid
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'editor');
  raise exception 'AI_PROCESSING_PROHIBITED: no AI processing is approved' using errcode = 'P0001';
end;
$$;

-- Kept for its callers' contract: a consent never authorises processing.
create or replace function public.ai_processing_allowed(p_org uuid, p_scope public.ai_consent_scope, p_document uuid default null)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select null::uuid;
$$;

-- ---------------------------------------------------------------------------
-- 3. No new consent
-- ---------------------------------------------------------------------------
create or replace function public.record_ai_consent(
  p_org uuid, p_actor uuid, p_scope public.ai_consent_scope, p_disclosure_version text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'admin');
  raise exception 'AI_PROCESSING_PROHIBITED: no AI processing is approved' using errcode = 'P0001';
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Stored suggestions: reject only (in the database; no customer screen or action calls this)
-- ---------------------------------------------------------------------------
create or replace function public.decide_ai_suggestion(
  p_org uuid, p_actor uuid, p_suggestion uuid, p_accept boolean, p_replace_existing boolean default false,
  p_value jsonb default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.ai_suggestions;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  select * into s from public.ai_suggestions where id = p_suggestion and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: suggestion' using errcode = 'P0002';
  end if;
  if s.status <> 'proposed' then
    raise exception 'ALREADY_DECIDED: suggestion is %', s.status using errcode = 'P0001';
  end if;
  if p_accept is distinct from false then
    raise exception 'AI_PROCESSING_PROHIBITED: AI suggestions can no longer be accepted' using errcode = 'P0001';
  end if;
  update public.ai_suggestions set status = 'rejected', decided_by = p_actor, decided_at = app.now()
   where id = s.id;
  perform app.audit(p_org, p_actor, 'user', 'ai.suggestion_rejected', 'ai_suggestions', s.id::text,
    jsonb_build_object('target', s.target, 'step', s.target_step, 'field', s.target_field));
  return jsonb_build_object('status', 'rejected');
end;
$$;

-- The same rule on the table, whatever code path writes it. Rows that are already accepted keep
-- their status and can still have their evidence state updated.
create or replace function app.guard_suggestion_acceptance() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'accepted' and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    raise exception 'AI_PROCESSING_PROHIBITED: AI suggestions can no longer be accepted' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function app.guard_suggestion_acceptance() from public;
create trigger ai_suggestions_guard_acceptance before insert or update of status
  on public.ai_suggestions for each row execute function app.guard_suggestion_acceptance();

-- ---------------------------------------------------------------------------
-- 5. The per-document switch no longer opens anything
-- ---------------------------------------------------------------------------
-- Existing rows are left unchanged; the flag is not consulted any more.
alter table public.pif_documents alter column ai_excluded set default true;
revoke update (ai_excluded) on public.pif_documents from authenticated;
comment on column public.pif_documents.ai_excluded is
  'Historical per-document switch. Not consulted: no customer document may be processed by AI (ADR 0003 Amendment 1 to §3).';

-- ---------------------------------------------------------------------------
-- Postconditions
-- ---------------------------------------------------------------------------
do $$
declare r record;
begin
  if not app.ai_document_ineligible(null) then
    raise exception 'M3910_POSTCONDITION: a document is eligible for AI';
  end if;
  for r in
    select p.oid, p.oid::regprocedure::text as sig from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('ai_authorise', 'begin_ai_run', 'store_ai_result', 'record_ai_consent',
                         'decide_ai_suggestion', 'ai_processing_allowed')
  loop
    if has_function_privilege('anon', r.oid, 'execute') or has_function_privilege('authenticated', r.oid, 'execute') then
      raise exception 'M3910_POSTCONDITION: a customer role can execute %', r.sig;
    end if;
  end loop;
  if has_column_privilege('authenticated', 'public.pif_documents', 'ai_excluded', 'UPDATE') then
    raise exception 'M3910_POSTCONDITION: customers can change ai_excluded';
  end if;
end $$;
