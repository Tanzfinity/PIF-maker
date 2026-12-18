-- Rollback of 20261217003800_plan_changes.sql (Stage 7.4b).
--
-- PRE-USE ROLLBACK ONLY. Once a plan-change request or an accepted plan-change terms row exists,
-- removing them would lose billing evidence and schedule ownership (no irreversible deletion), so
-- this rollback refuses (M7_4B_ROLLBACK_CHECK_FAILED) before changing anything. After that, a change
-- needs an owner-approved forward migration.
--
-- Otherwise (spec §6.3a, rollback steps 1-5):
--   0. refuse while migration 20261218003850's read-context functions exist (owner decision U-2);
--   1. refuse if any plan_change_requests row or any subscription_terms row with source plan_change;
--   2. drop the exact 3800 signatures of observe_subscription, record_invoice_paid,
--      record_invoice_non_standard and record_payment_failed and create their exact pre-3800
--      signatures with their pre-3800 bodies (3700, 3700, 3700, 0600), copied verbatim;
--   3. re-apply exactly the pre-3800 permissions (service_role only);
--   4. restore record_charge_refund (1700) and record_dispute (1800) byte for byte;
--   5. drop the 3800 functions, triggers, tables and the plan_changes switch row, then check one
--      signature per name, the pre-3800 bodies (md5) and the EXECUTE permissions.
-- One transaction (the CLI's implicit transaction when applied as a migration; wrap it in
-- BEGIN/COMMIT when run with psql). Any failure leaves the 3800 state intact.

do $$
begin
  -- Owner decision U-2 (2026-12-18): migration 3850's functions read 3800's objects and are not
  -- dependency-tracked, so 3800 is never rolled back while either of them exists.
  if to_regprocedure('public.subscription_observation_context(uuid, text, text)') is not null
     or to_regprocedure('public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)') is not null then
    raise exception 'M7_4B_ROLLBACK_CHECK_FAILED: migration 20261218003850 (invoice read context) is applied; roll back 20261218003850 first';
  end if;
  perform set_config('lock_timeout', '5s', true);
  -- Blocks new requests, acceptances and subscription writes between the check and the drop.
  lock table public.subscriptions, public.plan_change_requests, public.subscription_terms
    in share row exclusive mode;
  if exists (select 1 from public.plan_change_requests)
     or exists (select 1 from public.subscription_terms where source = 'plan_change') then
    raise exception 'M7_4B_ROLLBACK_CHECK_FAILED: plan-change requests or accepted plan-change terms exist; Stage 7.4b must stay';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Step 2-3: changed signatures back to their pre-3800 form.
-- ---------------------------------------------------------------------------
drop function public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz,
  timestamptz, timestamptz, boolean, timestamptz, text, text, text);
create function public.observe_subscription(
  p_org uuid, p_stripe_subscription_id text, p_price_id text, p_product_key text,
  p_status public.subscription_status, p_billing_cycle_anchor timestamptz,
  p_current_period_start timestamptz, p_current_period_end timestamptz,
  p_cancel_at_period_end boolean, p_canceled_at timestamptz,
  p_source text, p_event_id text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  cur public.credit_products;
  rep public.credit_products;
  v_diffs jsonb := '[]'::jsonb;
  v_effective jsonb := '[]'::jsonb;
  d jsonb;
  v_fp text;
  v_occ integer;
  v_id uuid;
  v_new jsonb := '[]'::jsonb;
  v_pending boolean;
  v_actor public.actor_type;
begin
  if p_source is null or p_source not in ('webhook', 'invoice', 'reconciliation') then
    raise exception 'INVALID_INPUT: source %', p_source using errcode = '22023';
  end if;
  if p_stripe_subscription_id is null or p_price_id is null or p_billing_cycle_anchor is null or p_status is null then
    raise exception 'INVALID_INPUT: subscription, price, status and anchor are required' using errcode = '22023';
  end if;
  v_actor := case when p_source = 'reconciliation' then 'system' else 'stripe' end;
  perform app.lock_balance(p_org);
  select * into s from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id for update;

  if not found then
    -- First sight: today's insert, unchanged.
    if p_product_key is null then
      raise exception 'UNKNOWN_PRODUCT: price % is not a plan', p_price_id using errcode = 'P0002';
    end if;
    perform public.sync_subscription(p_org, p_stripe_subscription_id, p_product_key, p_status,
      p_billing_cycle_anchor, p_current_period_start, p_current_period_end, p_cancel_at_period_end, p_canceled_at);
    select * into s from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id;
    select * into cur from public.credit_products where id = s.credit_product_id;
    return jsonb_build_object('status', 'synced', 'created', true, 'pending', false,
      'new_changes', '[]'::jsonb, 'terms', app.subscription_terms(s, cur));
  end if;
  if s.organisation_id <> p_org then
    raise exception 'FORBIDDEN: subscription belongs to another organisation' using errcode = '42501';
  end if;

  select * into cur from public.credit_products where id = s.credit_product_id;
  if p_product_key is not null then
    -- Recognition ignores sellable (retired legacy plans stay recognised, D61).
    select * into rep from public.credit_products where key = p_product_key and kind = 'subscription';
    if not found then
      raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
    end if;
  end if;

  if rep.id is null then
    v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'price', 'stored', cur.key, 'reported', null));
  else
    if rep.id <> cur.id then
      v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'product', 'stored', cur.key, 'reported', rep.key));
    end if;
    if rep.interval is distinct from s.interval then
      v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'interval',
        'stored', s.interval::text, 'reported', rep.interval::text));
    end if;
    if rep.credits is distinct from s.credits_per_period then
      v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'credits_per_period',
        'stored', s.credits_per_period::text, 'reported', rep.credits::text));
    end if;
  end if;
  if date_trunc('second', p_billing_cycle_anchor) <> date_trunc('second', s.billing_cycle_anchor) then
    v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'anchor',
      'stored', to_char(s.billing_cycle_anchor at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'reported', to_char(p_billing_cycle_anchor at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
  end if;

  if jsonb_array_length(v_diffs) = 0 and not app.subscription_change_pending(s.id) then
    -- Nothing protected differs and nothing awaits review: today's sync, unchanged (it writes the
    -- protected fields with the values they already have).
    perform public.sync_subscription(p_org, p_stripe_subscription_id, cur.key, p_status,
      p_billing_cycle_anchor, p_current_period_start, p_current_period_end, p_cancel_at_period_end, p_canceled_at);
    return jsonb_build_object('status', 'synced', 'created', false, 'pending', false,
      'new_changes', '[]'::jsonb, 'terms', app.subscription_terms(s, cur));
  end if;

  for d in select value from jsonb_array_elements(v_diffs) loop
    v_fp := md5((d ->> 'field') || '|' || (d ->> 'stored') || '|' || coalesce(d ->> 'reported', 'price:' || p_price_id));
    -- D76-A: an anchor difference staff accepted (stored_terms_kept) is never raised again.
    if d ->> 'field' = 'anchor' and exists (
         select 1 from public.subscription_changes c
           join public.subscription_change_resolutions r on r.change_id = c.id
          where c.subscription_id = s.id and c.fingerprint = v_fp and r.outcome = 'stored_terms_kept') then
      continue;
    end if;
    v_effective := v_effective || jsonb_build_array(d);
    -- The same unresolved difference is recorded once, whatever the number of events.
    if exists (select 1 from public.subscription_changes c
                where c.subscription_id = s.id and c.fingerprint = v_fp
                  and not exists (select 1 from public.subscription_change_resolutions r where r.change_id = c.id)) then
      continue;
    end if;
    select count(*)::int + 1 into v_occ from public.subscription_changes
     where subscription_id = s.id and fingerprint = v_fp;
    insert into public.subscription_changes (organisation_id, subscription_id, stripe_subscription_id, field,
      stored_value, reported_value, stored_product_key, reported_price_id, reported_product_key, fingerprint,
      occurrence, source, stripe_event_id)
    values (s.organisation_id, s.id, s.stripe_subscription_id, d ->> 'field', d ->> 'stored', d ->> 'reported',
      cur.key, p_price_id, rep.key, v_fp, v_occ, p_source, p_event_id)
    returning id into v_id;
    perform app.audit(s.organisation_id, null, v_actor, 'billing.subscription_change_detected',
      'subscription_changes', v_id::text,
      jsonb_build_object('field', d ->> 'field', 'stored', d ->> 'stored', 'reported', d ->> 'reported',
        'stored_product_key', cur.key, 'reported_price_id', p_price_id, 'reported_product_key', rep.key,
        'occurrence', v_occ, 'source', p_source, 'stripe_event_id', p_event_id));
    perform app.audit(s.organisation_id, null, v_actor, 'billing.review_required', 'subscription_changes',
      'subscription_changes:' || v_id::text,
      jsonb_build_object('reason', 'subscription terms changed in Stripe; stored terms kept', 'field', d ->> 'field'));
    v_new := v_new || to_jsonb(v_id);
  end loop;

  -- Protected fields keep their stored values; the rest follows Stripe.
  update public.subscriptions
     set status = p_status,
         current_period_start = p_current_period_start,
         current_period_end = p_current_period_end,
         cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
         canceled_at = p_canceled_at
   where id = s.id;
  perform app.ensure_allowance_locked(p_org);
  v_pending := app.subscription_change_pending(s.id);
  return jsonb_build_object('status', case when v_pending then 'held' else 'synced' end, 'created', false,
    'pending', v_pending, 'differs', jsonb_array_length(v_effective) > 0 or v_pending,
    'new_changes', v_new, 'terms', app.subscription_terms(s, cur));
end;
$$;

drop function public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text);
create function public.record_invoice_paid(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text,
  p_period_start timestamptz, p_period_end timestamptz, p_payment jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  v public.payments;
begin
  perform app.lock_balance(p_org);
  select * into s from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: subscription % not synced for organisation', p_stripe_subscription_id
      using errcode = 'P0002';
  end if;
  -- 7.4a begin
  -- Stage 7.4a (defence in depth): no regular invoice extends paid_through while a change of the
  -- subscription's terms awaits review. The webhook records such an invoice as non-standard.
  if app.subscription_change_pending(s.id) then
    raise exception 'CHANGE_PENDING: subscription % has a change awaiting review', p_stripe_subscription_id
      using errcode = 'P0001';
  end if;
  -- 7.4a end
  v := app.upsert_payment(p_org, 'subscription_invoice', 'paid', s.credit_product_id, s.id,
                          null, p_stripe_invoice_id, p_payment, p_period_start, p_period_end);
  if v.status in ('pending', 'failed') then
    -- A previously failed invoice that is now paid (e.g. after dunning).
    update public.payments set status = 'paid', paid_at = app.now(),
           amount_total_minor = coalesce((p_payment ->> 'amount_total_minor')::int, amount_total_minor)
     where id = v.id;
  end if;
  update public.subscriptions
     set paid_through = greatest(coalesce(paid_through, p_period_end), p_period_end)
   where id = s.id;
  perform app.ensure_allowance_locked(p_org);
  return public.ensure_current_allowance(p_org) || jsonb_build_object('payment_id', v.id);
end;
$$;

drop function public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text);
create function public.record_invoice_non_standard(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text,
  p_period_start timestamptz, p_period_end timestamptz, p_payment jsonb,
  p_billed_product_key text, p_reason text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  v public.payments;
  v_product uuid;
begin
  if p_reason is null or p_reason not in ('proration', 'price_not_stored_product', 'amount_mismatch',
       'currency_mismatch', 'change_pending', 'multiple_or_missing_lines') then
    raise exception 'INVALID_INPUT: reason %', p_reason using errcode = '22023';
  end if;
  if p_stripe_invoice_id is null then
    raise exception 'INVALID_INPUT: invoice is required' using errcode = '22023';
  end if;
  perform app.lock_balance(p_org);
  select * into s from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: subscription % not synced for organisation', p_stripe_subscription_id
      using errcode = 'P0002';
  end if;
  if p_billed_product_key is not null then
    select id into v_product from public.credit_products where key = p_billed_product_key and kind = 'subscription';
  end if;
  v_product := coalesce(v_product, s.credit_product_id);

  select * into v from public.payments where stripe_invoice_id = p_stripe_invoice_id for update;
  if found then
    if v.organisation_id <> p_org then
      raise exception 'FORBIDDEN: payment belongs to another organisation' using errcode = '42501';
    end if;
    if v.billing_class = 'non_standard' then
      return jsonb_build_object('status', 'duplicate', 'billing_class', 'non_standard', 'payment_id', v.id);
    end if;
    if v.status not in ('pending', 'failed') then
      -- Recorded as a regular payment earlier: never reclassified.
      return jsonb_build_object('status', 'duplicate', 'billing_class', 'regular', 'payment_id', v.id);
    end if;
    -- A failed (or pending) attempt of this invoice is now paid, as in record_invoice_paid.
    update public.payments
       set status = 'paid', paid_at = app.now(),
           amount_total_minor = coalesce((p_payment ->> 'amount_total_minor')::int, amount_total_minor),
           credit_product_id = v_product,
           period_start = coalesce(p_period_start, period_start),
           period_end = coalesce(p_period_end, period_end),
           billing_class = 'non_standard', non_standard_reason = p_reason
     where id = v.id
    returning * into v;
  else
    v := app.upsert_payment(p_org, 'subscription_invoice', 'paid', v_product, s.id,
                            null, p_stripe_invoice_id, p_payment, p_period_start, p_period_end);
    update public.payments set billing_class = 'non_standard', non_standard_reason = p_reason
     where id = v.id
    returning * into v;
  end if;

  -- The review itself is recorded once by the existing paths, as for every reviewed invoice before
  -- 7.4a: the webhook event's needs_review entry (finish_stripe_event), or record_billing_review
  -- (idempotent per invoice) in reconciliation. Only a repeat returns 'duplicate' above.
  perform app.audit(p_org, null, 'stripe', 'billing.non_standard_invoice', 'payments', v.id::text,
    jsonb_build_object('stripe_invoice_id', p_stripe_invoice_id, 'amount_total_minor', v.amount_total_minor,
      'reason', p_reason, 'billed_product_key', p_billed_product_key));
  return jsonb_build_object('status', 'recorded', 'payment_id', v.id);
end;
$$;

drop function public.record_payment_failed(uuid, text, text, jsonb, text);
create function public.record_payment_failed(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text, p_payment jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  v public.payments;
begin
  select * into s from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org;
  v := app.upsert_payment(p_org, 'subscription_invoice', 'failed', s.credit_product_id, s.id,
                          null, p_stripe_invoice_id, p_payment);
  return v.id;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text)',
    'public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb)',
    'public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text)',
    'public.record_payment_failed(uuid, text, text, jsonb)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Step 4: same-signature functions, previous bodies (grants are kept by create or replace).
-- ---------------------------------------------------------------------------
create or replace function public.record_charge_refund(
  p_payment_intent text, p_charge text, p_amount_refunded_total integer, p_reason text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  v_target integer;
  v_done integer;
  v_delta_amount integer;
  v_result jsonb;
  v_key text;
begin
  v := app.payment_for_charge(p_payment_intent, p_charge);
  if v.id is null then
    return jsonb_build_object('status', 'unknown_payment');
  end if;
  perform app.lock_balance(v.organisation_id);
  select * into v from public.payments where id = v.id for update;
  v_delta_amount := least(greatest(p_amount_refunded_total, 0), v.amount_total_minor) - v.amount_refunded_minor;
  if v_delta_amount <= 0 then
    return jsonb_build_object('status', 'duplicate', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;
  v_key := 'refund:' || coalesce(p_charge, p_payment_intent) || ':' || p_amount_refunded_total;

  if v.kind = 'credit_pack' then
    v_target := case when v.amount_total_minor = 0 then v.credits_granted
                     else ceil(v.credits_granted::numeric * least(p_amount_refunded_total, v.amount_total_minor)
                               / v.amount_total_minor)::int end;
    v_done := v.credits_clawed_back + v.refund_shortfall;
    v_result := public.refund_purchase(v.id, greatest(v_target - v_done, 0), v_delta_amount,
                                       coalesce(p_reason, 'Stripe refund'), v_key);
  elsif p_amount_refunded_total >= v.amount_total_minor then
    v_result := public.void_allowance_for_refund(v.id, coalesce(p_reason, 'Stripe refund'), v_key);
  else
    update public.payments
       set amount_refunded_minor = amount_refunded_minor + v_delta_amount, status = 'partially_refunded'
     where id = v.id;
    perform app.audit(v.organisation_id, null, 'stripe', 'billing.review_required', 'payments', v.id::text,
      jsonb_build_object('reason', 'partial refund of a subscription invoice', 'amount_refunded_total', p_amount_refunded_total));
    v_result := jsonb_build_object('partial', true);
  end if;
  if v.dispute_status = 'open' then
    -- Keep the dispute visible; the refund is recorded separately.
    update public.payments set status = 'disputed' where id = v.id;
  end if;
  return v_result || jsonb_build_object('status', 'applied', 'payment_id', v.id, 'organisation_id', v.organisation_id);
end;
$$;

create or replace function public.record_dispute(
  p_payment_intent text, p_charge text, p_dispute text, p_stripe_status text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  v_state text;
  v_prev text;
  v_hold jsonb;
  v_release jsonb;
begin
  v := app.payment_for_charge(p_payment_intent, p_charge);
  if v.id is null then
    return jsonb_build_object('status', 'unknown_payment');
  end if;
  v_state := case when p_stripe_status in ('won', 'warning_closed') then 'won'
                  when p_stripe_status = 'lost' then 'lost'
                  else 'open' end;
  perform app.lock_balance(v.organisation_id);
  select * into v from public.payments where id = v.id for update;
  v_prev := case when v.stripe_dispute_id is not distinct from p_dispute then v.dispute_status end;
  if v_prev is not distinct from v_state or v_prev in ('won', 'lost') then
    return jsonb_build_object('status', 'duplicate', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;
  if v.dispute_status = 'open' and v.stripe_dispute_id is distinct from p_dispute then
    -- A second dispute on one payment cannot happen in Stripe; never guess.
    perform app.audit(v.organisation_id, null, 'stripe', 'billing.review_required', 'payments', v.id::text,
      jsonb_build_object('reason', 'second dispute on one payment', 'stripe_dispute_id', p_dispute));
    return jsonb_build_object('status', 'review', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;

  update public.payments set
    stripe_dispute_id = p_dispute,
    dispute_status = v_state,
    status_before_dispute = coalesce(status_before_dispute, case when status <> 'disputed' then status end),
    status = case when v_state = 'won' then coalesce(status_before_dispute, case when status <> 'disputed' then status end, 'paid')
                  else 'disputed' end
  where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe', 'billing.dispute_' || v_state, 'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'stripe_status', p_stripe_status, 'previous', v_prev));

  if v_prev is null and v_state in ('open', 'lost') then
    v_hold := app.dispute_hold(v.id, p_dispute);
  end if;
  if v_state = 'open' then
    perform app.audit(v.organisation_id, null, 'stripe', 'billing.review_required', 'payments', v.id::text,
      jsonb_build_object('reason', 'dispute opened'));
  elsif v_state in ('won', 'lost') then
    v_release := app.dispute_release(v.id, p_dispute, v_state = 'lost');
  end if;
  return jsonb_build_object('status', 'applied', 'dispute', v_state, 'previous', v_prev, 'payment_id', v.id,
                            'organisation_id', v.organisation_id, 'hold', v_hold, 'release', v_release);
end;
$$;

-- ---------------------------------------------------------------------------
-- Step 5: 3800 objects.
-- ---------------------------------------------------------------------------
drop function public.plan_changes_enabled();
drop function public.subscription_terms_for_invoice(uuid, text, timestamptz);
drop function public.begin_plan_change(uuid, uuid, text, text, uuid, jsonb);
drop function public.record_plan_change_schedule(uuid, text);
drop function public.fail_plan_change(uuid, text);
drop function public.confirm_plan_change(uuid, text);
drop function public.withdraw_plan_change(uuid, text, uuid, text);
drop function public.mark_plan_change_released(uuid, text);
drop function public.audit_plan_change_schedule(uuid, text, text);
drop function public.sweep_plan_changes(timestamptz);
drop function public.resolve_stalled_plan_change(uuid, uuid, text);
drop function app.withdraw_plan_change_for_payment(uuid, text);
drop function public.plan_change_request_for_period(uuid);
drop function app.try_accept_plan_change(public.subscriptions, public.credit_products, public.credit_products, jsonb,
  text, text, timestamptz, timestamptz, public.subscription_status, text, text);
drop function app.plan_change_json(public.plan_change_requests);
drop function app.plan_change_owner_audit(public.plan_change_requests, text, uuid, uuid);
drop function app.plan_change_lock(uuid);
drop function app.subscription_terms_at(uuid, timestamptz);
drop table public.subscription_terms;
drop table public.plan_change_requests;
drop function app.plan_change_requests_guard();
delete from app.feature_flags where key = 'plan_changes' and not enabled;

do $$
declare
  v_expected jsonb := jsonb_build_object(
    'observe_subscription', jsonb_build_array('7af8f67365385623dcfa9e9fd882e510',
      'uuid, text, text, text, subscription_status, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean, timestamp with time zone, text, text'),
    'record_invoice_paid', jsonb_build_array('fad5060cb996658ce03243f5ade762c5',
      'uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb'),
    'record_invoice_non_standard', jsonb_build_array('3a44cc709b584be7fa55f58475d85a6c',
      'uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb, text, text'),
    'record_payment_failed', jsonb_build_array('17c279d36378744eebaed7e3ef15dad9', 'uuid, text, text, jsonb'),
    'record_charge_refund', jsonb_build_array('414bbeaaf653cc78b3365ee6e7a25a6f', 'text, text, integer, text'),
    'record_dispute', jsonb_build_array('cdac0319df88a94fb5a55319e3dc3a7e', 'text, text, text, text'));
  v_name text;
  v_want jsonb;
  v_oid oid;
begin
  for v_name, v_want in select key, value from jsonb_each(v_expected) loop
    if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name) <> 1 then
      raise exception 'M7_4B_ROLLBACK_POSTCONDITION: public.% must have exactly one signature', v_name;
    end if;
    select p.oid into v_oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name;
    if (select md5(prosrc) from pg_proc where oid = v_oid) <> v_want ->> 0 then
      raise exception 'M7_4B_ROLLBACK_POSTCONDITION: public.% body differs from its pre-3800 definition', v_name;
    end if;
    if coalesce((select string_agg(format_type(a.t, null), ', ' order by a.o)
          from unnest((select p.proargtypes::oid[] from pg_proc p where p.oid = v_oid)) with ordinality a(t, o)), '')
       <> v_want ->> 1 then
      raise exception 'M7_4B_ROLLBACK_POSTCONDITION: public.% has an unexpected argument list', v_name;
    end if;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception 'M7_4B_ROLLBACK_POSTCONDITION: public.% is executable by PUBLIC', v_name;
    end if;
    if has_function_privilege('anon', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_ROLLBACK_POSTCONDITION: public.% is executable by anon', v_name;
    end if;
    if has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_ROLLBACK_POSTCONDITION: public.% is executable by authenticated', v_name;
    end if;
    if not has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_ROLLBACK_POSTCONDITION: public.% is not executable by service_role', v_name;
    end if;
  end loop;
  if to_regclass('public.plan_change_requests') is not null or to_regclass('public.subscription_terms') is not null
     or exists (select 1 from app.feature_flags where key = 'plan_changes')
     or exists (select 1 from pg_proc where proname in ('begin_plan_change', 'try_accept_plan_change',
                  'subscription_terms_at', 'plan_change_requests_guard')) then
    raise exception 'M7_4B_ROLLBACK_POSTCONDITION: Stage 7.4b objects remain';
  end if;
end $$;
