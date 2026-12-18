-- Milestone 7, Stage 7.4b performance correction: read contexts for subscription observation and
-- invoice classification.
-- docs/reviews/milestone-7-stage-4b-performance-correction-specification.md (baseline 5be6926, §C, §E, §F);
-- owner decisions U-1 and U-2 (docs/decisions/0001-open-decisions.md, 02fc5a9).
--
-- Additive only: two read-only functions that combine reads the webhook made as separate PostgREST
-- requests. Each calls the existing functions for every rule it combines (product_for_stripe_price,
-- live_subscription_conflict, subscription_terms_for_invoice); the open-request read is the read of
-- openPlanChange in lib/payments/webhook.ts, written identically in both functions.
--
--   C-1 public.subscription_observation_context: price recognition, stored subscription, live
--       duplicate, open plan-change request (before observe_subscription).
--   C-2 public.invoice_classification_context: the invoice's period line and start, the open
--       request, and the terms of that period (a separate request after observe_subscription has
--       returned, so an acceptance it made is committed and seen).
--
-- STABLE, SECURITY INVOKER, empty search_path. EXECUTE: service_role only. No table, column, index,
-- trigger, policy, row, existing function or switch changes; the postconditions check this.
--
-- One transaction (the CLI's implicit transaction).

-- ---------------------------------------------------------------------------
-- Preconditions: 3800 applied, the two functions absent, switches off. Records the definitions of
-- the functions this migration must not change (checked in the postconditions).
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.subscription_terms_for_invoice(uuid, text, timestamptz)') is null
     or to_regprocedure('public.product_for_stripe_price(text)') is null
     or to_regprocedure('public.live_subscription_conflict(uuid, text)') is null
     or to_regclass('public.plan_change_requests') is null then
    raise exception 'M7_4B_PERF_PRECONDITION: migration 20261217003800 must be applied first';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname in ('subscription_observation_context', 'invoice_classification_context')) then
    raise exception 'M7_4B_PERF_PRECONDITION: the read-context functions already exist';
  end if;
  if exists (select 1 from app.feature_flags
              where key in ('plan_changes', 'credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4B_PERF_PRECONDITION: plan_changes, credit_rollover and signup_credits must be off';
  end if;
  perform set_config('pif.m3850_defs', (
    select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
      from unnest(array[
        'public.product_for_stripe_price(text)',
        'public.live_subscription_conflict(uuid, text)',
        'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
        'app.subscription_terms_at(uuid, timestamptz)',
        'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
      ]) f), false);
end $$;

-- ---------------------------------------------------------------------------
-- C-1 (spec §C.1)
-- ---------------------------------------------------------------------------
create function public.subscription_observation_context(
  p_org uuid, p_stripe_subscription_id text, p_price text
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_open jsonb;
  v_open_count integer;
begin
  if p_org is null or p_stripe_subscription_id is null or p_price is null then
    raise exception 'INVALID_INPUT: organisation, subscription and price are required' using errcode = '22023';
  end if;
  -- Exactly the read of openPlanChange (lib/payments/webhook.ts): same table, columns and filter.
  select count(*)::int,
         (array_agg(jsonb_build_object('id', r.id, 'organisation_id', r.organisation_id,
            'stripe_schedule_id', r.stripe_schedule_id, 'to_stripe_price_id', r.to_stripe_price_id,
            'effective_at', r.effective_at)))[1]
    into v_open_count, v_open
    from public.plan_change_requests r
   where r.stripe_subscription_id = p_stripe_subscription_id and r.status = 'open';
  return jsonb_build_object(
    'product_key', public.product_for_stripe_price(p_price),
    'stored', exists (select 1 from public.subscriptions s
                       where s.stripe_subscription_id = p_stripe_subscription_id),
    'conflict', public.live_subscription_conflict(p_org, p_stripe_subscription_id),
    'open_request', case when v_open_count = 1 then v_open end,
    'open_request_count', v_open_count);
end;
$$;

-- ---------------------------------------------------------------------------
-- C-2 (spec §C.2)
-- ---------------------------------------------------------------------------
create function public.invoice_classification_context(
  p_org uuid, p_stripe_subscription_id text,
  p_line_prices text[], p_line_starts timestamptz[], p_fallback_start timestamptz
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_n integer := coalesce(cardinality(p_line_starts), 0);
  v_line integer;
  v_key text;
  v_start timestamptz;
  v_open jsonb;
  v_open_count integer;
begin
  if p_org is null or p_stripe_subscription_id is null or p_fallback_start is null
     or coalesce(cardinality(p_line_prices), 0) <> v_n
     or (v_n > 0 and array_position(p_line_starts, null) is not null) then
    raise exception 'INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required'
      using errcode = '22023';
  end if;
  -- invoicePeriodStart: the first line, in invoice order, whose price maps to an active plan_ product.
  for i in 1 .. v_n loop
    continue when p_line_prices[i] is null or p_line_prices[i] = '';
    v_key := public.product_for_stripe_price(p_line_prices[i]);
    if v_key is not null and starts_with(v_key, 'plan_') then
      v_line := i;
      exit;
    end if;
  end loop;
  v_start := case when v_line is null then p_fallback_start else p_line_starts[v_line] end;
  -- Exactly the read of openPlanChange (lib/payments/webhook.ts): same table, columns and filter.
  select count(*)::int,
         (array_agg(jsonb_build_object('id', r.id, 'organisation_id', r.organisation_id,
            'stripe_schedule_id', r.stripe_schedule_id, 'to_stripe_price_id', r.to_stripe_price_id,
            'effective_at', r.effective_at)))[1]
    into v_open_count, v_open
    from public.plan_change_requests r
   where r.stripe_subscription_id = p_stripe_subscription_id and r.status = 'open';
  return jsonb_build_object(
    'period_line', v_line,
    'period_start', v_start,
    'open_request', case when v_open_count = 1 then v_open end,
    'open_request_count', v_open_count,
    'terms', public.subscription_terms_for_invoice(p_org, p_stripe_subscription_id, v_start));
end;
$$;

-- ---------------------------------------------------------------------------
-- Permissions (SEC-L5): service_role only.
-- ---------------------------------------------------------------------------
revoke all on function public.subscription_observation_context(uuid, text, text) from public, anon, authenticated;
grant execute on function public.subscription_observation_context(uuid, text, text) to service_role;
revoke all on function public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)
  from public, anon, authenticated;
grant execute on function public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- Postconditions (spec §F.1)
-- ---------------------------------------------------------------------------
do $$
declare
  v_name text;
  v_oid oid;
  v_args text;
  v_expected jsonb := jsonb_build_object(
    'subscription_observation_context', 'uuid, text, text',
    'invoice_classification_context',
      'uuid, text, text[], timestamp with time zone[], timestamp with time zone');
begin
  for v_name, v_args in select key, value #>> '{}' from jsonb_each(v_expected) loop
    if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name) <> 1 then
      raise exception 'M7_4B_PERF_POSTCONDITION: public.% must have exactly one signature', v_name;
    end if;
    select p.oid into v_oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name;
    if coalesce((select string_agg(format_type(a.t, null), ', ' order by a.o)
          from unnest((select p.proargtypes::oid[] from pg_proc p where p.oid = v_oid)) with ordinality a(t, o)), '')
       <> v_args then
      raise exception 'M7_4B_PERF_POSTCONDITION: public.% has an unexpected argument list', v_name;
    end if;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception 'M7_4B_PERF_POSTCONDITION: public.% is executable by PUBLIC', v_name;
    end if;
    if has_function_privilege('anon', v_oid, 'EXECUTE')
       or has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_PERF_POSTCONDITION: public.% is executable by a customer role', v_name;
    end if;
    if not has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_PERF_POSTCONDITION: public.% is not executable by service_role', v_name;
    end if;
    if exists (select 1 from pg_proc p where p.oid = v_oid
                and (p.prosecdef or p.provolatile <> 's'
                     or not coalesce(p.proconfig @> array['search_path=""'], false))) then
      raise exception 'M7_4B_PERF_POSTCONDITION: public.% must be stable, security invoker, empty search_path', v_name;
    end if;
  end loop;
  if (select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
        from unnest(array[
          'public.product_for_stripe_price(text)',
          'public.live_subscription_conflict(uuid, text)',
          'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
          'app.subscription_terms_at(uuid, timestamptz)',
          'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
        ]) f) is distinct from current_setting('pif.m3850_defs', true) then
    raise exception 'M7_4B_PERF_POSTCONDITION: an existing function changed';
  end if;
  if exists (select 1 from app.feature_flags
              where key in ('plan_changes', 'credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4B_PERF_POSTCONDITION: plan_changes, credit_rollover and signup_credits must be off';
  end if;
end $$;
