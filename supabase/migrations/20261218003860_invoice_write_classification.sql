-- Milestone 7, Stage 7.4b, Option O-1: invoice classification inside the write call.
-- docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md (revision 6,
-- 9022374; §4, §5, §6, §11); owner decision O1-D10 (docs/decisions/0001-open-decisions.md).
--
-- Additive only: five functions. The webhook's separate C-2 read (invoice_classification_context),
-- its client-side classification and its write become one database call per invoice event:
--
--   public.record_subscription_invoice_paid    (invoice.paid; regular or non-standard write)
--   public.record_subscription_invoice_failed  (invoice.payment_failed)
--   app.subscription_invoice_context           shared helper: structure, organisation check, lock,
--                                              C-2 read, open requests, deferral, terms (§4.2)
--   app.classify_subscription_invoice          the only run-time classifier (§5.1)
--   app.billed_product_key                     port of the client's billedProductKey (§4.5)
--
-- Every existing function is composed unchanged (record_invoice_paid, record_invoice_non_standard,
-- record_payment_failed, invoice_classification_context, ...); the pre- and postconditions record
-- and compare their definitions. No table, column, index, trigger, policy, type, row or switch
-- changes. EXECUTE: the two public functions to service_role only; the app. functions to no API role.
--
-- One transaction (the CLI's implicit transaction).

-- ---------------------------------------------------------------------------
-- Preconditions (§11.1): 3800 and 3850 applied, none of the five names present under any
-- signature, switches off. Records the definitions this migration must not change.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)') is null
     or to_regprocedure('public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)') is null
     or to_regprocedure('public.record_payment_failed(uuid, text, text, jsonb, text)') is null
     or to_regprocedure('public.subscription_terms_for_invoice(uuid, text, timestamptz)') is null
     or to_regclass('public.plan_change_requests') is null then
    raise exception 'M7_4B_O1_PRECONDITION: migration 20261217003800 must be applied first';
  end if;
  if to_regprocedure('public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)') is null
     or to_regprocedure('public.subscription_observation_context(uuid, text, text)') is null then
    raise exception 'M7_4B_O1_PRECONDITION: migration 20261218003850 must be applied first';
  end if;
  if exists (select 1 from pg_proc p
              where (p.pronamespace = 'public'::regnamespace
                     and p.proname in ('record_subscription_invoice_paid', 'record_subscription_invoice_failed'))
                 or (p.pronamespace = 'app'::regnamespace
                     and p.proname in ('subscription_invoice_context', 'classify_subscription_invoice',
                                       'billed_product_key'))) then
    raise exception 'M7_4B_O1_PRECONDITION: an O-1 function name already exists';
  end if;
  if exists (select 1 from app.feature_flags
              where key in ('plan_changes', 'credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4B_O1_PRECONDITION: plan_changes, credit_rollover and signup_credits must be off';
  end if;
  perform set_config('pif.m3860_defs', (
    select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
      from unnest(array[
        'public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)',
        'public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)',
        'public.record_payment_failed(uuid, text, text, jsonb, text)',
        'public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)',
        'public.subscription_observation_context(uuid, text, text)',
        'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
        'public.product_for_stripe_price(text)',
        'app.subscription_terms(public.subscriptions, public.credit_products)',
        'app.subscription_change_pending(uuid)',
        'app.subscription_terms_at(uuid, timestamptz)',
        'app.lock_balance(uuid)',
        'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
      ]) f), false);
end $$;

-- ---------------------------------------------------------------------------
-- app.classify_subscription_invoice (§5.1): the only run-time classifier. Pure; reads no table.
-- STABLE (casts text to timestamptz). Every comparison null-safe. Precedence 3 > 4 > 5 > 6 > 7 > 8.
-- ---------------------------------------------------------------------------
create function app.classify_subscription_invoice(
  p_lines jsonb, p_invoice jsonb, p_terms jsonb, p_held boolean, p_tax_mode text
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_n integer := jsonb_array_length(p_lines);
  v_tp text := p_terms ->> 'stripe_price_id';
  v_ref jsonb;
  v_start timestamptz;
  v_end timestamptz;
  v_reason text;
begin
  -- Rule 1: the first non-proration line whose price is not distinct from the stored price.
  select e into v_ref
    from jsonb_array_elements(p_lines) with ordinality t(e, i)
   where not (e ->> 'proration')::boolean and (e ->> 'price') is not distinct from v_tp
   order by i
   limit 1;
  -- Rule 2: else the first line; else the invoice period.
  if v_ref is null and v_n >= 1 then
    v_ref := p_lines -> 0;
  end if;
  if v_ref is not null then
    v_start := (v_ref ->> 'start')::timestamptz;
    v_end := (v_ref ->> 'end')::timestamptz;
  else
    v_start := (p_invoice ->> 'period_start')::timestamptz;
    v_end := (p_invoice ->> 'period_end')::timestamptz;
  end if;

  if exists (select 1 from jsonb_array_elements(p_lines) e where (e ->> 'proration')::boolean) then
    v_reason := 'proration';                                                   -- rule 3
  elsif p_held then
    v_reason := 'change_pending';                                              -- rule 4
  elsif v_n <> 1 or not (p_invoice ->> 'lines_complete')::boolean then
    v_reason := 'multiple_or_missing_lines';                                   -- rule 5
  elsif coalesce(v_tp, '') = '' or (p_lines -> 0 ->> 'price') is distinct from v_tp then
    v_reason := 'price_not_stored_product';                                    -- rule 6
  elsif (p_invoice ->> 'currency') is distinct from (p_terms ->> 'currency') then
    v_reason := 'currency_mismatch';                                           -- rule 7 (exact)
  elsif p_tax_mode = 'off'
        and coalesce((p_invoice ->> 'total')::numeric, 0) is distinct from (p_terms ->> 'amount_minor')::numeric then
    v_reason := 'amount_mismatch';                                             -- rule 8
  end if;

  return jsonb_build_object('regular', v_reason is null, 'reason', v_reason,
                            'period_start', v_start, 'period_end', v_end);
end;
$$;

-- ---------------------------------------------------------------------------
-- app.billed_product_key (§4.5): port of billedProductKey. Skips null or '' prices and negative
-- amounts; the first remaining line whose price maps to a plan_ product.
-- ---------------------------------------------------------------------------
create function app.billed_product_key(p_lines jsonb) returns text
language plpgsql stable security invoker set search_path = ''
as $$
declare
  e jsonb;
  v_key text;
begin
  for e in select x from jsonb_array_elements(p_lines) with ordinality t(x, i) order by i loop
    continue when coalesce(e ->> 'price', '') = '' or (e ->> 'amount')::numeric < 0;
    v_key := public.product_for_stripe_price(e ->> 'price');
    if v_key is not null and starts_with(v_key, 'plan_') then
      return v_key;
    end if;
  end loop;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- app.subscription_invoice_context (§4.2): the shared helper. The only place for the structural
-- validation, the organisation check, the lock, the C-2 read, the open-request rule, the deferral
-- rule and the terms selection. Writes nothing.
-- ---------------------------------------------------------------------------
create function app.subscription_invoice_context(
  p_org uuid, p_stripe_subscription_id text, p_lines jsonb, p_invoice jsonb
) returns jsonb
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  e jsonb;
  i bigint;
  v_owner uuid;
  s public.subscriptions;
  v_prices text[];
  v_starts timestamptz[];
  v_ctx jsonb;
  v_open jsonb;
  v_boundary timestamptz;
  v_terms jsonb;
begin
  -- 1. Structure (§4.1): S1, then S3–S7.
  if p_org is null or p_stripe_subscription_id is null then
    raise exception 'INVALID_INPUT: organisation and subscription are required' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_lines), '') <> 'array'
     or exists (select 1 from jsonb_array_elements(p_lines) x where jsonb_typeof(x) <> 'object') then
    raise exception 'INVALID_INPUT: lines must be an array of objects' using errcode = '22023';
  end if;
  for e, i in select x, n from jsonb_array_elements(p_lines) with ordinality t(x, n) order by n loop
    if jsonb_typeof(e -> 'start') is distinct from 'string' or jsonb_typeof(e -> 'end') is distinct from 'string'
       or not pg_input_is_valid(e ->> 'start', 'timestamptz') or not pg_input_is_valid(e ->> 'end', 'timestamptz') then
      raise exception 'INVALID_INPUT: line % has no valid period', i using errcode = '22023';
    end if;
    if jsonb_typeof(e -> 'proration') is distinct from 'boolean'
       or coalesce(jsonb_typeof(e -> 'price'), '') not in ('string', 'null')
       or jsonb_typeof(e -> 'amount') is distinct from 'number' then
      raise exception 'INVALID_INPUT: line % has an invalid price, proration or amount', i using errcode = '22023';
    end if;
  end loop;
  if coalesce(jsonb_typeof(p_invoice), '') <> 'object'
     or jsonb_typeof(p_invoice -> 'lines_complete') is distinct from 'boolean'
     or jsonb_typeof(p_invoice -> 'currency') is distinct from 'string'
     or coalesce(jsonb_typeof(p_invoice -> 'total'), '') not in ('number', 'null')
     or (coalesce(jsonb_typeof(p_invoice -> 'period_start'), 'null') <> 'null'
         and not pg_input_is_valid(p_invoice ->> 'period_start', 'timestamptz'))
     or (coalesce(jsonb_typeof(p_invoice -> 'period_end'), 'null') <> 'null'
         and not pg_input_is_valid(p_invoice ->> 'period_end', 'timestamptz')) then
    raise exception 'INVALID_INPUT: invoice facts are malformed' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) = 0 and (p_invoice ->> 'period_start') is null then
    raise exception 'INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required'
      using errcode = '22023';
  end if;

  -- 2. Organisation check before any lock.
  select organisation_id into v_owner from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id;
  if not found then
    raise exception 'NOT_FOUND: subscription % not synced for organisation', p_stripe_subscription_id
      using errcode = 'P0002';
  end if;
  if v_owner <> p_org then
    raise exception 'FORBIDDEN: subscription belongs to another organisation' using errcode = '42501';
  end if;

  -- 3. Lock and locked re-read (the order of record_invoice_paid, §6.3).
  perform app.lock_balance(p_org);
  select * into s from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: subscription % not synced for organisation', p_stripe_subscription_id
      using errcode = 'P0002';
  end if;

  -- 4. C-2, after the lock (its snapshot is taken after lock_balance returned, §6.2).
  select coalesce(array_agg(x ->> 'price' order by n), '{}'),
         coalesce(array_agg((x ->> 'start')::timestamptz order by n), '{}')
    into v_prices, v_starts
    from jsonb_array_elements(p_lines) with ordinality t(x, n);
  v_ctx := public.invoice_classification_context(
    p_org, p_stripe_subscription_id, v_prices, v_starts,
    coalesce(v_starts[1], (p_invoice ->> 'period_start')::timestamptz));

  -- 5. More than one open request.
  if (v_ctx ->> 'open_request_count')::int > 1 then
    raise exception 'MULTIPLE_OPEN_REQUESTS: plan_change_requests: multiple open requests' using errcode = 'P0001';
  end if;

  -- 6. Deferral (§5.3, OD-5): a period at or after the open request's boundary waits up to 24 h.
  v_open := v_ctx -> 'open_request';
  if (v_ctx ->> 'open_request_count')::int = 1 and v_open is not null and jsonb_typeof(v_open) = 'object' then
    v_boundary := date_trunc('milliseconds', (v_open ->> 'effective_at')::timestamptz);
    if v_boundary <= (v_ctx ->> 'period_start')::timestamptz
       and app.now() < v_boundary + interval '24 hours' then
      raise exception 'PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted'
        using errcode = 'P0001';
    end if;
  end if;

  -- 7. Terms of the invoice's own period.
  v_terms := v_ctx -> 'terms';
  if v_terms is null or jsonb_typeof(v_terms) = 'null' then
    raise exception 'NOT_FOUND: subscription % not synced for organisation', p_stripe_subscription_id
      using errcode = 'P0002';
  end if;

  -- 8.
  return jsonb_build_object('subscription_id', s.id, 'period_start', v_ctx -> 'period_start', 'terms', v_terms);
end;
$$;

-- ---------------------------------------------------------------------------
-- public.record_subscription_invoice_paid (§4.3)
-- ---------------------------------------------------------------------------
create function public.record_subscription_invoice_paid(
  p_org uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_lines jsonb,
  p_invoice jsonb,
  p_payment jsonb,
  p_held boolean,
  p_tax_mode text
) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ctx jsonb;
  v_terms jsonb;
  v_sub uuid;
  v_cls jsonb;
  v_res jsonb;
begin
  -- 1. Isolation (§6.2).
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'INVALID_ISOLATION: read committed is required' using errcode = '0A000';
  end if;
  -- 2. Paid-only arguments (S1, S2).
  if p_stripe_invoice_id is null or p_payment is null or p_held is null or p_tax_mode is null then
    raise exception 'INVALID_INPUT: invoice, payment, held and tax mode are required' using errcode = '22023';
  end if;
  if p_tax_mode not in ('off', 'stripe_tax') then
    raise exception 'INVALID_INPUT: tax mode %', p_tax_mode using errcode = '22023';
  end if;
  -- 3. The shared helper.
  v_ctx := app.subscription_invoice_context(p_org, p_stripe_subscription_id, p_lines, p_invoice);
  v_terms := v_ctx -> 'terms';
  v_sub := (v_ctx ->> 'subscription_id')::uuid;
  -- 4. Classification.
  v_cls := app.classify_subscription_invoice(p_lines, p_invoice, v_terms, p_held, p_tax_mode);
  -- 5. A 7.4a change pending under the lock holds a regular invoice.
  if (v_cls ->> 'regular')::boolean and app.subscription_change_pending(v_sub) then
    v_cls := jsonb_build_object('regular', false, 'reason', 'change_pending',
                                'period_start', v_cls -> 'period_start', 'period_end', v_cls -> 'period_end');
  end if;
  -- 6. Regular.
  if (v_cls ->> 'regular')::boolean then
    v_res := public.record_invoice_paid(p_org, p_stripe_subscription_id, p_stripe_invoice_id,
               (v_cls ->> 'period_start')::timestamptz, (v_cls ->> 'period_end')::timestamptz,
               p_payment, v_terms ->> 'product_key');
    return jsonb_build_object('class', 'regular', 'payment_id', v_res ->> 'payment_id',
                              'product_key', v_terms ->> 'product_key',
                              'period_start', v_cls -> 'period_start', 'period_end', v_cls -> 'period_end');
  end if;
  -- 7. Non-standard: amounts clamped to 0 in numeric (as Math.max(x, 0)).
  v_res := public.record_invoice_non_standard(p_org, p_stripe_subscription_id, p_stripe_invoice_id,
             (v_cls ->> 'period_start')::timestamptz, (v_cls ->> 'period_end')::timestamptz,
             p_payment || jsonb_build_object(
               'amount_subtotal_minor', to_jsonb(greatest((p_payment ->> 'amount_subtotal_minor')::numeric, 0)),
               'amount_tax_minor', to_jsonb(greatest((p_payment ->> 'amount_tax_minor')::numeric, 0)),
               'amount_total_minor', to_jsonb(greatest((p_payment ->> 'amount_total_minor')::numeric, 0))),
             app.billed_product_key(p_lines), v_cls ->> 'reason', v_terms ->> 'product_key');
  return jsonb_build_object('class', 'non_standard', 'reason', v_cls ->> 'reason', 'status', v_res ->> 'status',
                            'payment_id', v_res ->> 'payment_id', 'product_key', v_terms ->> 'product_key',
                            'period_start', v_cls -> 'period_start', 'period_end', v_cls -> 'period_end');
end;
$$;

-- ---------------------------------------------------------------------------
-- public.record_subscription_invoice_failed (§4.4; U-1, O1-D4 = A)
-- ---------------------------------------------------------------------------
create function public.record_subscription_invoice_failed(
  p_org uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_lines jsonb,
  p_invoice jsonb,
  p_payment jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ctx jsonb;
  v_id uuid;
begin
  -- 1. Isolation (§6.2).
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'INVALID_ISOLATION: read committed is required' using errcode = '0A000';
  end if;
  -- 2. Failed-only arguments (S1).
  if p_stripe_invoice_id is null or p_payment is null then
    raise exception 'INVALID_INPUT: invoice and payment are required' using errcode = '22023';
  end if;
  -- 3. The shared helper (lock included).
  v_ctx := app.subscription_invoice_context(p_org, p_stripe_subscription_id, p_lines, p_invoice);
  -- 4. The existing write.
  v_id := public.record_payment_failed(p_org, p_stripe_subscription_id, p_stripe_invoice_id, p_payment,
                                       v_ctx -> 'terms' ->> 'product_key');
  -- 5.
  return jsonb_build_object('payment_id', v_id, 'product_key', v_ctx -> 'terms' ->> 'product_key');
end;
$$;

-- ---------------------------------------------------------------------------
-- Permissions (§6.5, SEC-L5)
-- ---------------------------------------------------------------------------
revoke all on function public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)
  from public, anon, authenticated;
grant execute on function public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)
  to service_role;
revoke all on function public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)
  to service_role;
revoke all on function app.subscription_invoice_context(uuid, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function app.classify_subscription_invoice(jsonb, jsonb, jsonb, boolean, text)
  from public, anon, authenticated, service_role;
revoke all on function app.billed_product_key(jsonb)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Postconditions (§11.1)
-- ---------------------------------------------------------------------------
do $$
declare
  v_ns text;
  v_name text;
  v_args text;
  v_attrs text;
  v_oid oid;
  v_expected jsonb := jsonb_build_object(
    'public.record_subscription_invoice_paid',
      jsonb_build_array('uuid, text, text, jsonb, jsonb, jsonb, boolean, text', 'definer,v'),
    'public.record_subscription_invoice_failed',
      jsonb_build_array('uuid, text, text, jsonb, jsonb, jsonb', 'definer,v'),
    'app.subscription_invoice_context',
      jsonb_build_array('uuid, text, jsonb, jsonb', 'invoker,v'),
    'app.classify_subscription_invoice',
      jsonb_build_array('jsonb, jsonb, jsonb, boolean, text', 'invoker,s'),
    'app.billed_product_key',
      jsonb_build_array('jsonb', 'invoker,s'));
begin
  for v_name, v_args, v_attrs in
    select key, value ->> 0, value ->> 1 from jsonb_each(v_expected) loop
    v_ns := split_part(v_name, '.', 1);
    if (select count(*) from pg_proc p
         where p.pronamespace = v_ns::regnamespace and p.proname = split_part(v_name, '.', 2)) <> 1 then
      raise exception 'M7_4B_O1_POSTCONDITION: % must have exactly one signature', v_name;
    end if;
    select p.oid into v_oid from pg_proc p
     where p.pronamespace = v_ns::regnamespace and p.proname = split_part(v_name, '.', 2);
    if coalesce((select string_agg(format_type(a.t, null), ', ' order by a.o)
          from unnest((select p.proargtypes::oid[] from pg_proc p where p.oid = v_oid)) with ordinality a(t, o)), '')
       <> v_args then
      raise exception 'M7_4B_O1_POSTCONDITION: % has an unexpected argument list', v_name;
    end if;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception 'M7_4B_O1_POSTCONDITION: % is executable by PUBLIC', v_name;
    end if;
    if has_function_privilege('anon', v_oid, 'EXECUTE')
       or has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_O1_POSTCONDITION: % is executable by a customer role', v_name;
    end if;
    if has_function_privilege('service_role', v_oid, 'EXECUTE') <> (v_ns = 'public') then
      raise exception 'M7_4B_O1_POSTCONDITION: % has the wrong service_role privilege', v_name;
    end if;
    if exists (select 1 from pg_proc p where p.oid = v_oid
                and (p.prosecdef <> (split_part(v_attrs, ',', 1) = 'definer')
                     or p.provolatile <> split_part(v_attrs, ',', 2)
                     or coalesce(p.proconfig, '{}') <> array['search_path=""'])) then
      raise exception 'M7_4B_O1_POSTCONDITION: % has unexpected attributes', v_name;
    end if;
  end loop;
  if (select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
        from unnest(array[
          'public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)',
          'public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)',
          'public.record_payment_failed(uuid, text, text, jsonb, text)',
          'public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)',
          'public.subscription_observation_context(uuid, text, text)',
          'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
          'public.product_for_stripe_price(text)',
          'app.subscription_terms(public.subscriptions, public.credit_products)',
          'app.subscription_change_pending(uuid)',
          'app.subscription_terms_at(uuid, timestamptz)',
          'app.lock_balance(uuid)',
          'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
        ]) f) is distinct from current_setting('pif.m3860_defs', true) then
    raise exception 'M7_4B_O1_POSTCONDITION: an existing function changed';
  end if;
  if exists (select 1 from app.feature_flags
              where key in ('plan_changes', 'credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4B_O1_POSTCONDITION: plan_changes, credit_rollover and signup_credits must be off';
  end if;
end $$;
