-- Milestone 6 Stage 4.6: billing isolation (fan-out into batches) and job lanes.
--
-- * billing_daily becomes a planner (flag billing_fanout; off = the single job as before):
--   plan_billing_batches(day, 50) enqueues billing_allowance_batch jobs over the subscribed
--   organisations, sorted by id and cut into deterministic batches of 50 (key: day + first id of
--   the batch), and one billing_ledger_check per day. The Stripe part (lib/payments/jobs.ts) lists
--   the 72-hour window once and enqueues billing_reconcile_batch jobs of at most 50 Stripe ids.
--   Every allocation and apply function is already idempotent, so a batch that overlaps another
--   (the set changed during the day) or runs twice changes nothing twice. Billing rules, prices
--   and credit amounts are unchanged. Stripe webhooks stay inline.
-- * Lanes (flag job_lanes; off = the 2700 order): claim_jobs takes billing and e-mail first
--   (lane 0), then document scans and maintenance (lane 1), then rendering and exports (lane 2).
--   A job that has waited longer than app.lane_promote_seconds() (120 s) is promoted to lane 0, so
--   no lane can starve another. The runner also takes at most JOB_RENDER_CAP (3) lane-2 jobs per
--   drain while other jobs are waiting (lib/jobs/runner.ts).

insert into app.feature_flags (key, enabled, note) values
  ('billing_fanout', true, 'Stage 4.6: billing_daily plans batch jobs; off = one billing_daily job does everything'),
  ('job_lanes', true, 'Stage 4.6: claim_jobs orders by lane (billing, documents, rendering) with ageing; off = due order')
on conflict (key) do nothing;

create or replace function app.job_lane(p_kind text)
returns integer
language sql immutable set search_path = ''
as $$
  select case
    when p_kind like 'billing\_%' then 0
    when p_kind in ('pif_generation', 'pif_export', 'data_export') then 2
    else 1
  end;
$$;
revoke all on function app.job_lane(text) from public, anon, authenticated;
grant execute on function app.job_lane(text) to service_role;

-- A job waiting longer than this is claimed before any lane order (anti-starvation).
create or replace function app.lane_promote_seconds()
returns integer
language sql immutable set search_path = ''
as $$ select 120 $$;
revoke all on function app.lane_promote_seconds() from public, anon, authenticated;
grant execute on function app.lane_promote_seconds() to service_role;

create or replace function public.claim_jobs(
  p_worker text, p_limit integer default 1, p_kinds text[] default null, p_within_seconds integer default null
)
returns setof public.jobs
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  j public.jobs;
  v_strict boolean := app.feature_enabled('strict_claim_filter');
  v_lanes boolean := app.feature_enabled('job_lanes');
  v_promote timestamptz := app.now() - make_interval(secs => app.lane_promote_seconds());
begin
  if app.feature_enabled('inline_reap') then
    perform app.reap_expired_leases_bounded(10);
  end if;
  if p_within_seconds is not null and p_within_seconds < 1 then
    return;
  end if;
  for c in
    select id, kind, (payload ->> 'generation_job_id')::uuid as generation_job_id from public.jobs
     where status in ('queued', 'retry_scheduled') and run_after <= app.now()
       and (p_kinds is null or kind = any (p_kinds))
       and (p_within_seconds is null or not v_strict or timeout_seconds <= p_within_seconds)
     order by (p_within_seconds is null or timeout_seconds <= p_within_seconds) desc,
              case when not v_lanes or run_after < v_promote then 0 else app.job_lane(kind) end,
              run_after, created_at
     limit greatest(p_limit, 0)
     for update skip locked
  loop
    if c.kind = 'pif_generation' then
      -- Never wait here while holding the job row: a commit in progress holds the balance and the
      -- generation job and then needs the job. Leave the job for a later claim instead.
      perform 1 from public.generation_jobs where id = c.generation_job_id for update skip locked;
      continue when not found;
    end if;
    update public.jobs t set
      status = 'running', attempts = t.attempts + 1, lease_token = gen_random_uuid(),
      locked_by = p_worker, locked_until = app.now() + make_interval(secs => t.timeout_seconds)
     where t.id = c.id
    returning t.* into j;
    if c.kind = 'pif_generation' then
      update public.generation_jobs
         set status = 'running', attempt_count = attempt_count + 1
       where id = c.generation_job_id;
    end if;
    return next j;
  end loop;
end;
$$;

-- Plans today's billing batches. Idempotent per day: the same set of organisations gives the same
-- batches and keys. Returns how many batches and organisations were planned.
create or replace function public.plan_billing_batches(p_day date, p_batch integer default 50)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b record;
  v_batches integer := 0;
  v_orgs integer := 0;
begin
  if not app.feature_enabled('billing_fanout') then
    return jsonb_build_object('fanout', false);
  end if;
  if p_batch is null or p_batch < 1 or p_batch > 500 then
    raise exception 'INVALID_INPUT: batch size must be 1..500' using errcode = '22023';
  end if;
  for b in
    select array_agg(organisation_id order by organisation_id) as ids
      from (select organisation_id, (row_number() over (order by organisation_id) - 1) / p_batch as n
              from (select distinct organisation_id from public.subscriptions
                     where status not in ('canceled', 'incomplete_expired')) s) o
     group by n
     order by n
  loop
    perform public.enqueue_job('billing_allowance_batch', null,
      jsonb_build_object('organisation_ids', to_jsonb(b.ids), 'day', p_day),
      'billing_allowance_batch:' || p_day || ':' || b.ids[1], null, 3, 45);
    v_batches := v_batches + 1;
    v_orgs := v_orgs + cardinality(b.ids);
  end loop;
  perform public.enqueue_job('billing_ledger_check', null, jsonb_build_object('day', p_day),
    'billing_ledger_check:' || p_day, null, 3, 45);
  return jsonb_build_object('fanout', true, 'allowance_batches', v_batches, 'organisations', v_orgs,
                            'ledger_check', true);
end;
$$;
revoke all on function public.plan_billing_batches(date, integer) from public, anon, authenticated;
grant execute on function public.plan_billing_batches(date, integer) to service_role;
