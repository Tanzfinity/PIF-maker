-- PIF Studio — Migration 8: final-PDF generation gate and referenced-document validation
-- (Milestone 1 technical review, items 1 and 4).
--
-- 1. Final PDF generation is not available until the Milestone 5 renderer exists. The switch
--    lives in the database (owner-writable only) so that NO code path can create a generation
--    job that would predictably fail: request_generation and request_rerender refuse with
--    GENERATION_UNAVAILABLE before creating a version, reserving a credit or queuing a job.
--    "Unavailable" is therefore never a job failure. A job that does fail (e.g. NO_HANDLER after
--    the switch is on) is a genuine platform error: it ends dead and its credit is released.
-- 2. Every referenced document must belong to the PIF record's organisation and be available.

create table app.feature_flags (
  key text primary key check (key ~ '^[a-z_]+$'),
  enabled boolean not null,
  note text,
  updated_at timestamptz not null default now()
);
revoke all on app.feature_flags from public;
insert into app.feature_flags (key, enabled, note) values
  ('pdf_generation', false, 'Final PIF PDF generation: enabled by a Milestone 5 migration after owner approval');

create or replace function app.feature_enabled(p_key text) returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select enabled from app.feature_flags where key = p_key), false); $$;
revoke all on function app.feature_enabled(text) from public;

create or replace function app.require_generation_available() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.feature_enabled('pdf_generation') then
    raise exception 'GENERATION_UNAVAILABLE: final PDF generation is not available yet' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function app.require_generation_available() from public;

-- Wrap the existing entry points: the gate runs first, so nothing is written when it is closed.
alter function public.request_generation(uuid, uuid, uuid, jsonb, text, text, text, jsonb, uuid[], text, boolean, text, integer, integer)
  rename to request_generation_impl;
alter function public.request_rerender(uuid, uuid, uuid, text, integer) rename to request_rerender_impl;
revoke all on function public.request_generation_impl(uuid, uuid, uuid, jsonb, text, text, text, jsonb, uuid[], text, boolean, text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.request_rerender_impl(uuid, uuid, uuid, text, integer) from public, anon, authenticated, service_role;
alter function public.request_generation_impl(uuid, uuid, uuid, jsonb, text, text, text, jsonb, uuid[], text, boolean, text, integer, integer) set schema app;
alter function public.request_rerender_impl(uuid, uuid, uuid, text, integer) set schema app;

create or replace function public.request_generation(
  p_org uuid, p_actor uuid, p_record uuid,
  p_snapshot jsonb, p_content_hash text, p_material_hash text, p_rules_version text,
  p_changes jsonb, p_document_ids uuid[], p_classification_token text, p_confirm_charge boolean,
  p_key text, p_free_daily_limit integer default 10, p_reservation_minutes integer default 30
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform app.require_generation_available();
  if exists (
    select 1 from unnest(coalesce(p_document_ids, '{}')) as d(id)
     where not exists (select 1 from public.pif_documents x
                        where x.id = d.id and x.organisation_id = p_org
                          and (x.pif_record_id is null or x.pif_record_id = p_record)
                          and x.status = 'available' and x.kind <> 'generated_pif')
  ) then
    raise exception 'INVALID_DOCUMENTS: a referenced document is not an available document of this PIF' using errcode = 'P0001';
  end if;
  return app.request_generation_impl(p_org, p_actor, p_record, p_snapshot, p_content_hash, p_material_hash,
    p_rules_version, p_changes, p_document_ids, p_classification_token, p_confirm_charge, p_key,
    p_free_daily_limit, p_reservation_minutes);
end;
$$;

create or replace function public.request_rerender(
  p_org uuid, p_actor uuid, p_version uuid, p_key text, p_free_daily_limit integer default 10
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform app.require_generation_available();
  return app.request_rerender_impl(p_org, p_actor, p_version, p_key, p_free_daily_limit);
end;
$$;

-- The preview stays available (read-only, never charges) and tells the UI whether generation
-- can be requested, so the UI can show "not available yet" instead of offering a button.
alter function public.preview_generation(uuid, uuid, uuid, text, text, jsonb) rename to preview_generation_impl;
revoke all on function public.preview_generation_impl(uuid, uuid, uuid, text, text, jsonb) from public, anon, authenticated, service_role;
alter function public.preview_generation_impl(uuid, uuid, uuid, text, text, jsonb) set schema app;

create or replace function public.preview_generation(
  p_org uuid, p_actor uuid, p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb
) returns jsonb
language sql security definer set search_path = ''
as $$
  select app.preview_generation_impl(p_org, p_actor, p_record, p_content_hash, p_material_hash, p_changes)
         || jsonb_build_object('generation_available', app.feature_enabled('pdf_generation'));
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.request_generation(uuid, uuid, uuid, jsonb, text, text, text, jsonb, uuid[], text, boolean, text, integer, integer)',
    'public.request_rerender(uuid, uuid, uuid, text, integer)',
    'public.preview_generation(uuid, uuid, uuid, text, text, jsonb)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- An admin requeue of a generation job is also refused while generation is unavailable.
alter function public.requeue_job(uuid, uuid, text) rename to requeue_job_impl;
revoke all on function public.requeue_job_impl(uuid, uuid, text) from public, anon, authenticated, service_role;
alter function public.requeue_job_impl(uuid, uuid, text) set schema app;

create or replace function public.requeue_job(p_job_id uuid, p_admin uuid, p_reason text) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.jobs where id = p_job_id and kind = 'pif_generation') then
    perform app.require_generation_available();
  end if;
  return app.requeue_job_impl(p_job_id, p_admin, p_reason);
end;
$$;
revoke all on function public.requeue_job(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.requeue_job(uuid, uuid, text) to service_role;
