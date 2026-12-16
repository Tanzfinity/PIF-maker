-- Milestone 6 Stage 4.5: recovery for the other job kinds.
--
-- * D57 (document_scan): a scan that dies on scanner errors no longer leaves the upload looking
--   "checking" for ever. The dead-letter hook records the verdict 'unavailable' (reason
--   scanner_error, with the time it was first seen) on the document. Only scan metadata changes:
--   the quarantined object, its path, size and SHA-256 are never touched, nothing is deleted. The
--   daily rescan (one job per document per day, lib/documents/jobs.ts requeueAwaitingScan) then
--   re-queues it with a fresh attempt budget, so there is no rapid retry loop. job_queue_health
--   reports uploads still unscanned after p_scan_review_days (default 7) for manual review.
-- * data_export: a dead export job marks its request failed (like pif_export), so it can be
--   requested again.
-- * billing_email: app.email_deliveries records each delivery key (email:<template>:<object>):
--   'sending' before the transport is called, 'accepted' (with the audit entry) right after the
--   transport accepts. A retry after acceptance sends nothing. A retry after an unknown outcome
--   (the worker died between the transport call and the marker) sends again with the same key
--   and is flagged possible_duplicate: exactly-once delivery is not guaranteed by a transport
--   without idempotency (see docs/operations/jobs.md).

-- ---------------------------------------------------------------------------
-- Dead-letter hook
-- ---------------------------------------------------------------------------
create or replace function app.on_job_dead(j public.jobs, p_status public.generation_status)
returns void
language plpgsql security definer set search_path = ''
as $$
declare g public.generation_jobs;
begin
  if j.kind = 'pif_export' then
    update public.pif_exports set status = 'failed', error_code = coalesce(j.last_error_code, 'FAILED'),
           completed_at = now()
     where id = (j.payload ->> 'export_id')::uuid and status = 'queued';
    return;
  end if;
  if j.kind = 'data_export' then
    update public.data_requests set status = 'failed', error_code = coalesce(j.last_error_code, 'FAILED'),
           completed_at = now()
     where id = (j.payload ->> 'request_id')::uuid and kind = 'data_export' and status in ('received', 'processing');
    return;
  end if;
  if j.kind = 'document_scan' then
    -- D57: only a scanner failure, only a document still waiting in quarantine; metadata only.
    if j.last_error_code = 'SCANNER_ERROR' then
      update public.pif_documents d
         set scan_result = jsonb_build_object(
               'verdict', 'unavailable', 'reason', 'scanner_error',
               'since', coalesce(d.scan_result ->> 'since', to_jsonb(app.now()) #>> '{}'))
       where d.id = (j.payload ->> 'document_id')::uuid
         and d.status = 'quarantined' and d.storage_bucket = 'quarantine'
         and (d.scan_result is null or d.scan_result ->> 'verdict' = 'unavailable');
      if found then
        perform app.audit(j.organisation_id, null, 'system', 'document.awaiting_scanner', 'pif_documents',
          j.payload ->> 'document_id', jsonb_build_object('reason', 'scanner_error', 'job_id', j.id));
      end if;
    end if;
    return;
  end if;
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

-- ---------------------------------------------------------------------------
-- E-mail deliveries (server-internal: app schema, reached through service-only functions)
-- ---------------------------------------------------------------------------
create table app.email_deliveries (
  delivery_key text primary key check (char_length(delivery_key) between 1 and 256),
  organisation_id uuid references public.organisations (id) on delete cascade,
  template text not null,
  object text not null,
  transport text not null,
  status text not null default 'sending' check (status in ('sending', 'accepted')),
  attempts integer not null default 1 check (attempts >= 1),
  possible_duplicate boolean not null default false,
  recipients integer,
  provider_message_id text,
  first_attempt_at timestamptz not null default now(),
  last_attempt_at timestamptz not null default now(),
  accepted_at timestamptz
);
create index email_deliveries_organisation_idx on app.email_deliveries (organisation_id);
alter table app.email_deliveries enable row level security;
revoke all on table app.email_deliveries from public, anon, authenticated, service_role;

-- Before the transport is called. Returns 'send' (first attempt), 'resend' (an earlier attempt's
-- outcome is unknown: it may have been delivered) or 'accepted' (already delivered: send nothing).
create or replace function public.begin_email_delivery(
  p_key text, p_org uuid, p_template text, p_object text, p_transport text
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare d app.email_deliveries;
begin
  insert into app.email_deliveries (delivery_key, organisation_id, template, object, transport)
  values (p_key, p_org, p_template, p_object, p_transport)
  on conflict (delivery_key) do nothing
  returning * into d;
  if d.delivery_key is not null then
    return 'send';
  end if;
  select * into d from app.email_deliveries where delivery_key = p_key for update;
  if d.status = 'accepted' then
    return 'accepted';
  end if;
  update app.email_deliveries set attempts = attempts + 1, last_attempt_at = now(), transport = p_transport
   where delivery_key = p_key;
  return 'resend';
end;
$$;
revoke all on function public.begin_email_delivery(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.begin_email_delivery(text, uuid, text, text, text) to service_role;

-- Right after the transport accepted. Writes the marker and the audit entry together; idempotent.
create or replace function public.mark_email_accepted(
  p_key text, p_recipients integer, p_provider_message_id text, p_audience text, p_possible_duplicate boolean
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare d app.email_deliveries;
begin
  select * into d from app.email_deliveries where delivery_key = p_key for update;
  if not found then
    raise exception 'NOT_FOUND: email delivery' using errcode = 'P0002';
  end if;
  if d.status = 'accepted' then
    return false;
  end if;
  update app.email_deliveries
     set status = 'accepted', accepted_at = now(), recipients = p_recipients,
         provider_message_id = p_provider_message_id, possible_duplicate = p_possible_duplicate
   where delivery_key = p_key;
  perform app.audit(d.organisation_id, null, 'system',
    case when d.transport = 'none' then 'email.recorded' else 'email.sent' end,
    'jobs', d.object,
    jsonb_build_object('template', d.template, 'audience', p_audience, 'recipients', p_recipients,
                       'transport', d.transport)
      -- Only a repeated attempt carries the extra facts, so a first delivery is audited as before.
      || case when d.attempts > 1
              then jsonb_build_object('attempts', d.attempts, 'possible_duplicate', p_possible_duplicate)
              else '{}'::jsonb end);
  return true;
end;
$$;
revoke all on function public.mark_email_accepted(text, integer, text, text, boolean) from public, anon, authenticated;
grant execute on function public.mark_email_accepted(text, integer, text, text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Queue health: uploads waiting for the scanner longer than the review threshold (D57)
-- ---------------------------------------------------------------------------
drop function public.job_queue_health();
create function public.job_queue_health(p_scan_review_days integer default 7) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'generated_at', app.now(),
    'oldest_due', coalesce((
      select jsonb_agg(jsonb_build_object('kind', kind, 'due', n, 'oldest_age_seconds', age) order by age desc)
        from (select kind, count(*) as n,
                     floor(extract(epoch from app.now() - min(run_after)))::bigint as age
                from public.jobs
               where status in ('queued', 'retry_scheduled') and run_after <= app.now()
               group by kind) d), '[]'::jsonb),
    'running_past_lease', coalesce((
      select jsonb_agg(jsonb_build_object('job_id', id, 'kind', kind, 'attempts', attempts,
               'overdue_seconds', floor(extract(epoch from app.now() - locked_until))::bigint)
               order by locked_until)
        from (select id, kind, attempts, locked_until from public.jobs
               where status = 'running' and locked_until < app.now()
               order by locked_until limit 50) r), '[]'::jsonb),
    'retried_24h', coalesce((
      select jsonb_agg(jsonb_build_object('kind', kind, 'code', code, 'jobs', n) order by n desc)
        from (select kind, coalesce(last_error_code, 'NONE') as code, count(*) as n
                from public.jobs
               where attempts > 1 and updated_at > app.now() - interval '24 hours'
               group by 1, 2) x), '[]'::jsonb),
    'dead_24h', coalesce((
      select jsonb_agg(jsonb_build_object('kind', kind, 'code', code, 'jobs', n) order by n desc)
        from (select kind, coalesce(last_error_code, 'NONE') as code, count(*) as n
                from public.jobs
               where status = 'dead' and dead_at > app.now() - interval '24 hours'
               group by 1, 2) x), '[]'::jsonb),
    'held_reservations_over_30m', coalesce((
      select jsonb_agg(jsonb_build_object('reservation_id', r.id, 'generation_job_id', g.id,
               'job_id', g.job_id, 'job_status', j.status,
               'age_seconds', floor(extract(epoch from app.now() - r.created_at))::bigint)
               order by r.created_at)
        from (select id, created_at from public.credit_reservations
               where status = 'held' and created_at < app.now() - interval '30 minutes'
               order by created_at limit 50) r
        left join public.generation_jobs g on g.reservation_id = r.id
        left join public.jobs j on j.id = g.job_id), '[]'::jsonb),
    -- D57: uploads still waiting for the scanner after the review threshold (manual review).
    'awaiting_scan_over_review', coalesce((
      select jsonb_agg(jsonb_build_object('document_id', id, 'reason', reason, 'waiting_days', days)
               order by since)
        from (select id, coalesce(scan_result ->> 'reason', 'no_scanner') as reason,
                     coalesce((scan_result ->> 'since')::timestamptz, created_at) as since,
                     floor(extract(epoch from app.now() - coalesce((scan_result ->> 'since')::timestamptz, created_at))
                           / 86400)::bigint as days
                from public.pif_documents
               where status = 'quarantined' and storage_bucket = 'quarantine'
                 and scan_result ->> 'verdict' = 'unavailable'
                 and coalesce((scan_result ->> 'since')::timestamptz, created_at)
                     < app.now() - make_interval(days => greatest(p_scan_review_days, 1))
               order by 3 limit 50) s), '[]'::jsonb)
  );
$$;
revoke all on function public.job_queue_health(integer) from public, anon, authenticated;
grant execute on function public.job_queue_health(integer) to service_role;
