-- PIF Studio — Migration 6: credit engine, payment entitlements and refunds.
-- docs/billing/credit-engine.md §3–§9.
--
-- Every function: SECURITY DEFINER, search_path = '', locks the organisation's credit_balances
-- row first (serialising all credit operations for that organisation), takes an idempotency key
-- where it mutates, and is executable by service_role only.

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
create or replace function app.audit(
  p_org uuid, p_actor uuid, p_actor_type public.actor_type, p_action text,
  p_table text default null, p_target text default null, p_metadata jsonb default '{}'
) returns void
language sql security definer set search_path = ''
as $$
  insert into public.audit_logs (organisation_id, actor_user_id, actor_type, action, target_table, target_id, metadata)
  values (p_org, p_actor, p_actor_type, p_action, p_table, p_target, coalesce(p_metadata, '{}'));
$$;

create or replace function app.lock_balance(p_org uuid) returns public.credit_balances
language plpgsql security definer set search_path = ''
as $$
declare v public.credit_balances;
begin
  select * into v from public.credit_balances where organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: organisation % has no credit balance', p_org using errcode = 'P0002';
  end if;
  return v;
end;
$$;

create or replace function app.allowance_available(a public.subscription_allowances) returns integer
language sql immutable
as $$ select a.granted - a.consumed - a.held - a.expired; $$;

create or replace function app.write_ledger(
  p_org uuid, p_actor uuid, p_type public.ledger_type, p_source public.credit_source,
  p_quantity integer, p_available_before integer, p_held_before integer, p_held_after integer,
  p_key text, p_allowance uuid default null, p_reservation uuid default null,
  p_payment uuid default null, p_version uuid default null, p_stripe_object text default null,
  p_reason text default null, p_metadata jsonb default '{}'
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  insert into public.credit_transactions (
    organisation_id, actor_user_id, type, source, quantity, available_before, available_after,
    held_before, held_after, allowance_id, reservation_id, payment_id, pif_version_id,
    stripe_object_id, idempotency_key, reason, metadata)
  values (
    p_org, p_actor, p_type, p_source, p_quantity, p_available_before, p_available_before + p_quantity,
    p_held_before, p_held_after, p_allowance, p_reservation, p_payment, p_version,
    p_stripe_object, p_key, p_reason, coalesce(p_metadata, '{}'))
  returning id into v_id;
  return v_id;
end;
$$;

-- Number of whole months k such that anchor + k months <= ts (month arithmetic always from the
-- original anchor, clamped to month end: 31 Jan -> 28/29 Feb -> 31 Mar).
create or replace function app.period_index_at(p_anchor timestamptz, p_ts timestamptz) returns integer
language plpgsql immutable set "TimeZone" = 'UTC'
as $$
declare k integer;
begin
  if p_ts < p_anchor then return -1; end if;
  k := ((extract(year from p_ts) - extract(year from p_anchor)) * 12
        + (extract(month from p_ts) - extract(month from p_anchor)))::integer;
  while p_anchor + make_interval(months => k) > p_ts loop k := k - 1; end loop;
  while p_anchor + make_interval(months => k + 1) <= p_ts loop k := k + 1; end loop;
  return k;
end;
$$;

create or replace function app.period_bounds(p_anchor timestamptz, p_k integer, out period_start timestamptz, out period_end timestamptz)
language sql immutable set "TimeZone" = 'UTC'
as $$
  select p_anchor + make_interval(months => p_k), p_anchor + make_interval(months => p_k + 1);
$$;

-- The organisation's subscription that is currently entitled to allowance credits, if any.
create or replace function app.entitled_subscription(p_org uuid) returns public.subscriptions
language sql stable security definer set search_path = ''
as $$
  select s.* from public.subscriptions s
  where s.organisation_id = p_org
    and s.status in ('active', 'trialing')
    and s.paid_through is not null and s.paid_through > app.now()
  order by s.created_at desc limit 1;
$$;

create or replace function app.refresh_allowance_cache(p_org uuid) returns void
language sql security definer set search_path = ''
as $$
  update public.credit_balances b
     set allowance_available = coalesce((
       select sum(a.granted - a.consumed - a.held - a.expired)
       from public.subscription_allowances a
       where a.organisation_id = p_org and a.status = 'active'), 0)
   where b.organisation_id = p_org;
$$;

-- Expire allowance periods that have ended. Unused credits leave with a ledger row.
-- Credits still held by an in-flight reservation stay held; if that reservation is later
-- released, the credit expires at once (see release).
create or replace function app.expire_allowances(p_org uuid, p_reason text default null) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  a public.subscription_allowances;
  v_unused integer;
  v_count integer := 0;
begin
  for a in
    select * from public.subscription_allowances
    where organisation_id = p_org and status = 'active' and period_end <= app.now()
    for update
  loop
    v_unused := app.allowance_available(a);
    if v_unused > 0 then
      perform app.write_ledger(p_org, null, 'subscription_expiry', 'subscription', -v_unused,
        v_unused, a.held, a.held, 'expire:' || a.id, a.id, p_reason => p_reason);
    end if;
    update public.subscription_allowances
       set expired = expired + v_unused, status = 'expired'
     where id = a.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Create the allowance for the current period when the organisation is entitled to it.
-- Free customers (no entitled subscription) never receive an allowance.
create or replace function app.allocate_current_allowance(p_org uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  k integer;
  v_start timestamptz;
  v_end timestamptz;
  v_id uuid;
begin
  s := app.entitled_subscription(p_org);
  if s.id is null then return null; end if;
  k := app.period_index_at(s.billing_cycle_anchor, app.now());
  if k < 0 then return null; end if;
  select pb.period_start, pb.period_end into v_start, v_end from app.period_bounds(s.billing_cycle_anchor, k) pb;
  if v_start < s.entitlement_start or v_start >= s.paid_through then
    return null;
  end if;
  insert into public.subscription_allowances
    (organisation_id, subscription_id, period_index, period_start, period_end, granted)
  values (p_org, s.id, k, v_start, v_end, s.credits_per_period)
  on conflict (subscription_id, period_index) do nothing
  returning id into v_id;
  if v_id is not null then
    perform app.write_ledger(p_org, null, 'subscription_allocation', 'subscription',
      s.credits_per_period, 0, 0, 0, 'alloc:' || s.id || ':' || k, v_id,
      p_stripe_object => s.stripe_subscription_id);
  end if;
  return v_id;
end;
$$;

-- Caller must hold the balance lock.
create or replace function app.ensure_allowance_locked(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.expire_allowances(p_org);
  perform app.allocate_current_allowance(p_org);
  perform app.refresh_allowance_cache(p_org);
end;
$$;

-- ---------------------------------------------------------------------------
-- Public (service-only) API
-- ---------------------------------------------------------------------------

-- Lazy, idempotent allowance maintenance. Safe to call from page loads, webhooks and cron.
create or replace function public.ensure_current_allowance(p_org uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare b public.credit_balances;
begin
  perform app.lock_balance(p_org);
  perform app.ensure_allowance_locked(p_org);
  select * into b from public.credit_balances where organisation_id = p_org;
  return jsonb_build_object(
    'organisation_id', p_org,
    'subscribed', (app.entitled_subscription(p_org)).id is not null,
    'allowance_available', b.allowance_available,
    'purchased_available', b.purchased_available,
    'purchased_held', b.purchased_held);
end;
$$;

-- Balance summary for display (also tops up the allowance first).
create or replace function public.get_credit_summary(p_org uuid, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v jsonb;
  s public.subscriptions;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  v := public.ensure_current_allowance(p_org);
  select * into s from public.subscriptions
   where organisation_id = p_org and status not in ('canceled', 'incomplete_expired')
   order by created_at desc limit 1;
  return v || jsonb_build_object(
    'subscription_status', s.status,
    'interval', s.interval,
    'cancel_at_period_end', s.cancel_at_period_end,
    'next_billing_date', case when s.cancel_at_period_end then null else s.current_period_end end,
    'current_allowance_ends', (select max(period_end) from public.subscription_allowances
                                where organisation_id = p_org and status = 'active'));
end;
$$;

-- Stripe subscription state sync (customer.subscription.* events). Never grants credits and
-- never moves paid_through: only paid invoices do that.
create or replace function public.sync_subscription(
  p_org uuid, p_stripe_subscription_id text, p_product_key text, p_status public.subscription_status,
  p_billing_cycle_anchor timestamptz, p_current_period_start timestamptz,
  p_current_period_end timestamptz, p_cancel_at_period_end boolean, p_canceled_at timestamptz
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p public.credit_products;
  v_id uuid;
begin
  select * into p from public.credit_products where key = p_product_key and kind = 'subscription';
  if not found then
    raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
  end if;
  perform app.lock_balance(p_org);
  insert into public.subscriptions (
    organisation_id, stripe_subscription_id, credit_product_id, status, interval,
    billing_cycle_anchor, current_period_start, current_period_end, cancel_at_period_end,
    canceled_at, entitlement_start, credits_per_period)
  values (
    p_org, p_stripe_subscription_id, p.id, p_status, p.interval, p_billing_cycle_anchor,
    p_current_period_start, p_current_period_end, coalesce(p_cancel_at_period_end, false),
    p_canceled_at, p_billing_cycle_anchor, p.credits)
  on conflict (stripe_subscription_id) do update set
    credit_product_id = excluded.credit_product_id,
    status = excluded.status,
    interval = excluded.interval,
    billing_cycle_anchor = excluded.billing_cycle_anchor,
    current_period_start = excluded.current_period_start,
    current_period_end = excluded.current_period_end,
    cancel_at_period_end = excluded.cancel_at_period_end,
    canceled_at = excluded.canceled_at,
    credits_per_period = excluded.credits_per_period
  where public.subscriptions.organisation_id = p_org
  returning id into v_id;
  if v_id is null then
    raise exception 'FORBIDDEN: subscription belongs to another organisation' using errcode = '42501';
  end if;
  perform app.ensure_allowance_locked(p_org);
  return v_id;
end;
$$;

create or replace function app.upsert_payment(
  p_org uuid, p_kind public.payment_kind, p_status public.payment_status, p_product uuid,
  p_subscription uuid, p_session text, p_invoice text, p_payment jsonb,
  p_period_start timestamptz default null, p_period_end timestamptz default null
) returns public.payments
language plpgsql security definer set search_path = ''
as $$
declare v public.payments;
begin
  insert into public.payments (
    organisation_id, credit_product_id, kind, subscription_id, stripe_checkout_session_id,
    stripe_invoice_id, stripe_payment_intent_id, stripe_charge_id, status,
    amount_subtotal_minor, amount_tax_minor, amount_total_minor, currency, tax_mode, tax_behavior,
    customer_country, customer_type, customer_vat_number, tax_breakdown, location_evidence,
    period_start, period_end, paid_at)
  values (
    p_org, p_product, p_kind, p_subscription, p_session, p_invoice,
    p_payment ->> 'payment_intent', p_payment ->> 'charge', p_status,
    coalesce((p_payment ->> 'amount_subtotal_minor')::int, 0),
    coalesce((p_payment ->> 'amount_tax_minor')::int, 0),
    coalesce((p_payment ->> 'amount_total_minor')::int, 0),
    coalesce(p_payment ->> 'currency', 'GBP'),
    coalesce((p_payment ->> 'tax_mode')::public.tax_mode, 'off'),
    coalesce(p_payment ->> 'tax_behavior', 'inclusive'),
    p_payment ->> 'customer_country',
    (p_payment ->> 'customer_type')::public.customer_type,
    p_payment ->> 'customer_vat_number',
    coalesce(p_payment -> 'tax_breakdown', '[]'),
    coalesce(p_payment -> 'location_evidence', '{}'),
    p_period_start, p_period_end,
    case when p_status = 'paid' then coalesce((p_payment ->> 'paid_at')::timestamptz, app.now()) end)
  on conflict do nothing
  returning * into v;
  if v.id is null then
    select * into v from public.payments
     where (p_session is not null and stripe_checkout_session_id = p_session)
        or (p_invoice is not null and stripe_invoice_id = p_invoice);
    if v.organisation_id <> p_org then
      raise exception 'FORBIDDEN: payment belongs to another organisation' using errcode = '42501';
    end if;
  end if;
  return v;
end;
$$;

-- invoice.paid: the ONLY event that extends subscription entitlement (paid_through).
create or replace function public.record_invoice_paid(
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
  v := app.upsert_payment(p_org, 'subscription_invoice', 'paid', s.credit_product_id, s.id,
                          null, p_stripe_invoice_id, p_payment, p_period_start, p_period_end);
  if v.status <> 'paid' then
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

-- invoice.payment_failed: recorded, never grants credits, never moves paid_through.
create or replace function public.record_payment_failed(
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

-- checkout.session.completed (mode=payment, payment_status=paid): grant purchased credits.
-- Available to free and subscription customers alike.
create or replace function public.grant_purchased_credits(
  p_org uuid, p_product_key text, p_checkout_session_id text, p_payment jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p public.credit_products;
  v public.payments;
  b public.credit_balances;
  v_key text := 'purchase:' || p_checkout_session_id;
begin
  select * into p from public.credit_products where key = p_product_key and kind = 'credit_pack' and active;
  if not found then
    raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
  end if;
  if coalesce(p_payment ->> 'currency', 'GBP') <> p.currency then
    raise exception 'AMOUNT_MISMATCH: currency' using errcode = 'P0001';
  end if;
  if coalesce(p_payment ->> 'tax_mode', 'off') = 'off'
     and coalesce((p_payment ->> 'amount_total_minor')::int, -1) <> p.amount_minor then
    raise exception 'AMOUNT_MISMATCH: expected % minor units', p.amount_minor using errcode = 'P0001';
  end if;

  b := app.lock_balance(p_org);
  if exists (select 1 from public.credit_transactions where idempotency_key = v_key) then
    select * into v from public.payments where stripe_checkout_session_id = p_checkout_session_id;
    return jsonb_build_object('payment_id', v.id, 'credits', v.credits_granted, 'duplicate', true);
  end if;

  v := app.upsert_payment(p_org, 'credit_pack', 'paid', p.id, null, p_checkout_session_id, null, p_payment);
  update public.payments set status = 'paid', credits_granted = p.credits,
         paid_at = coalesce(paid_at, app.now())
   where id = v.id;
  update public.credit_balances set purchased_available = purchased_available + p.credits
   where organisation_id = p_org;
  perform app.write_ledger(p_org, null, 'purchase_allocation', 'purchased', p.credits,
    b.purchased_available, b.purchased_held, b.purchased_held, v_key,
    p_payment => v.id, p_stripe_object => p_checkout_session_id);
  return jsonb_build_object('payment_id', v.id, 'credits', p.credits, 'duplicate', false);
end;
$$;

-- Refund of a credit pack: removes only credits that are still unused. Never negative;
-- any shortfall (credits already used) is recorded for admin review.
create or replace function public.refund_purchase(
  p_payment_id uuid, p_credits integer, p_amount_refunded_minor integer, p_reason text, p_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  b public.credit_balances;
  v_refundable integer;
  v_remove integer;
  v_shortfall integer;
begin
  select * into v from public.payments where id = p_payment_id;
  if not found or v.kind <> 'credit_pack' then
    raise exception 'NOT_FOUND: credit pack payment %', p_payment_id using errcode = 'P0002';
  end if;
  b := app.lock_balance(v.organisation_id);
  if exists (select 1 from public.credit_transactions where idempotency_key = p_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  select * into v from public.payments where id = p_payment_id for update;

  v_refundable := v.credits_granted - v.credits_clawed_back - v.refund_shortfall;
  v_remove := least(greatest(p_credits, 0), v_refundable, b.purchased_available);
  v_shortfall := least(greatest(p_credits, 0), v_refundable) - v_remove;

  update public.credit_balances set purchased_available = purchased_available - v_remove
   where organisation_id = v.organisation_id;
  update public.payments set
    credits_clawed_back = credits_clawed_back + v_remove,
    refund_shortfall = refund_shortfall + v_shortfall,
    amount_refunded_minor = least(amount_total_minor, amount_refunded_minor + greatest(p_amount_refunded_minor, 0)),
    status = case when least(amount_total_minor, amount_refunded_minor + greatest(p_amount_refunded_minor, 0)) >= amount_total_minor
                  then 'refunded'::public.payment_status else 'partially_refunded'::public.payment_status end
  where id = v.id;
  perform app.write_ledger(v.organisation_id, null, 'refund', 'purchased', -v_remove,
    b.purchased_available, b.purchased_held, b.purchased_held, p_key,
    p_payment => v.id, p_reason => p_reason,
    p_metadata => jsonb_build_object('requested', p_credits, 'shortfall', v_shortfall));
  if v_shortfall > 0 then
    perform app.audit(v.organisation_id, null, 'stripe', 'credit.refund_shortfall', 'payments', v.id::text,
      jsonb_build_object('shortfall', v_shortfall, 'reason', p_reason));
  end if;
  return jsonb_build_object('removed', v_remove, 'shortfall', v_shortfall, 'duplicate', false);
end;
$$;

-- Refund of a subscription invoice: stop future allocation for the refunded period and
-- void unused allowance credits inside it. Purchased credits are untouched.
create or replace function public.void_allowance_for_refund(
  p_payment_id uuid, p_reason text, p_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  a public.subscription_allowances;
  v_voided integer := 0;
  v_unused integer;
begin
  select * into v from public.payments where id = p_payment_id;
  if not found or v.kind <> 'subscription_invoice' then
    raise exception 'NOT_FOUND: subscription invoice payment %', p_payment_id using errcode = 'P0002';
  end if;
  perform app.lock_balance(v.organisation_id);
  if exists (select 1 from public.audit_logs where action = 'credit.allowance_voided' and target_id = p_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  update public.subscriptions set paid_through = least(paid_through, greatest(app.now(), v.period_start))
   where id = v.subscription_id;
  for a in
    select * from public.subscription_allowances
     where subscription_id = v.subscription_id and status = 'active'
       and period_start >= v.period_start and period_start < v.period_end
     for update
  loop
    v_unused := app.allowance_available(a);
    if v_unused > 0 then
      perform app.write_ledger(v.organisation_id, null, 'subscription_expiry', 'subscription', -v_unused,
        v_unused, a.held, a.held, p_key || ':' || a.id, a.id, p_payment => v.id, p_reason => p_reason);
    end if;
    update public.subscription_allowances set expired = expired + v_unused, status = 'voided' where id = a.id;
    v_voided := v_voided + v_unused;
  end loop;
  update public.payments set status = 'refunded', amount_refunded_minor = amount_total_minor where id = v.id;
  perform app.refresh_allowance_cache(v.organisation_id);
  perform app.audit(v.organisation_id, null, 'stripe', 'credit.allowance_voided', 'payments', p_key,
    jsonb_build_object('payment_id', v.id, 'voided', v_voided, 'reason', p_reason));
  return jsonb_build_object('voided', v_voided, 'duplicate', false);
end;
$$;

-- Platform-admin adjustment of purchased credits. Requires a reason; audited.
create or replace function public.admin_adjust_credits(
  p_org uuid, p_admin uuid, p_quantity integer, p_reason text, p_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare b public.credit_balances;
begin
  if not app.is_platform_admin(p_admin) then
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
  end if;
  if char_length(coalesce(trim(p_reason), '')) < 3 then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  if p_quantity = 0 then
    raise exception 'INVALID_QUANTITY' using errcode = 'P0001';
  end if;
  b := app.lock_balance(p_org);
  if exists (select 1 from public.credit_transactions where idempotency_key = p_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if b.purchased_available + p_quantity < 0 then
    raise exception 'INSUFFICIENT_CREDITS: adjustment would make the balance negative' using errcode = 'P0001';
  end if;
  update public.credit_balances set purchased_available = purchased_available + p_quantity
   where organisation_id = p_org;
  perform app.write_ledger(p_org, p_admin, 'admin_adjustment', 'purchased', p_quantity,
    b.purchased_available, b.purchased_held, b.purchased_held, p_key, p_reason => p_reason);
  perform app.audit(p_org, p_admin, 'admin', 'credit.admin_adjustment', 'credit_balances', p_org::text,
    jsonb_build_object('quantity', p_quantity, 'reason', p_reason));
  return jsonb_build_object('purchased_available', b.purchased_available + p_quantity, 'duplicate', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reservations (used by the generation functions)
-- ---------------------------------------------------------------------------

-- Hold one credit: allowance first, then purchased. Caller holds the balance lock and has run
-- ensure_allowance_locked. Returns NULL when no credit is available.
create or replace function app.hold_credit(
  p_org uuid, p_actor uuid, p_version uuid, p_key text, p_expires_at timestamptz
) returns public.credit_reservations
language plpgsql security definer set search_path = ''
as $$
declare
  a public.subscription_allowances;
  b public.credit_balances;
  r public.credit_reservations;
begin
  select * into a from public.subscription_allowances
   where organisation_id = p_org and status = 'active'
     and period_start <= app.now() and period_end > app.now()
     and granted - consumed - held - expired > 0
   order by period_end limit 1 for update;
  if found then
    insert into public.credit_reservations
      (organisation_id, source, allowance_id, pif_version_id, expires_at, idempotency_key, created_by)
    values (p_org, 'subscription', a.id, p_version, p_expires_at, p_key, p_actor)
    returning * into r;
    update public.subscription_allowances set held = held + 1 where id = a.id;
    perform app.write_ledger(p_org, p_actor, 'reservation', 'subscription', -1,
      app.allowance_available(a), a.held, a.held + 1, 'reserve:' || p_key, a.id, r.id,
      p_version => p_version);
    perform app.refresh_allowance_cache(p_org);
    return r;
  end if;

  select * into b from public.credit_balances where organisation_id = p_org;
  if b.purchased_available > 0 then
    insert into public.credit_reservations
      (organisation_id, source, pif_version_id, expires_at, idempotency_key, created_by)
    values (p_org, 'purchased', p_version, p_expires_at, p_key, p_actor)
    returning * into r;
    update public.credit_balances
       set purchased_available = purchased_available - 1, purchased_held = purchased_held + 1
     where organisation_id = p_org;
    perform app.write_ledger(p_org, p_actor, 'reservation', 'purchased', -1,
      b.purchased_available, b.purchased_held, b.purchased_held + 1, 'reserve:' || p_key,
      p_reservation => r.id, p_version => p_version);
    return r;
  end if;
  return null;
end;
$$;

-- True when a credit could be held right now (caller holds the lock).
create or replace function app.credit_available(p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.subscription_allowances
                  where organisation_id = p_org and status = 'active'
                    and period_start <= app.now() and period_end > app.now()
                    and granted - consumed - held - expired > 0)
      or (select purchased_available > 0 from public.credit_balances where organisation_id = p_org);
$$;

-- Return a held credit to its source. Caller holds the balance lock.
create or replace function app.release_reservation_locked(p_reservation uuid, p_reason text, p_key text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.credit_reservations;
  a public.subscription_allowances;
  b public.credit_balances;
begin
  select * into r from public.credit_reservations where id = p_reservation for update;
  if not found or r.status <> 'held' then
    return false;
  end if;
  if r.source = 'subscription' then
    select * into a from public.subscription_allowances where id = r.allowance_id for update;
    update public.subscription_allowances set held = held - 1 where id = a.id;
    perform app.write_ledger(r.organisation_id, null, 'release', 'subscription', 1,
      app.allowance_available(a), a.held, a.held - 1, p_key, a.id, r.id,
      p_version => r.pif_version_id, p_reason => p_reason);
    if a.status <> 'active' or a.period_end <= app.now() then
      -- The period ended while the credit was held: it expires now (no accumulation).
      update public.subscription_allowances set expired = expired + 1 where id = a.id;
      perform app.write_ledger(r.organisation_id, null, 'subscription_expiry', 'subscription', -1,
        1, a.held - 1, a.held - 1, p_key || ':expire', a.id, r.id, p_reason => 'period ended while held');
    end if;
    perform app.refresh_allowance_cache(r.organisation_id);
  else
    select * into b from public.credit_balances where organisation_id = r.organisation_id;
    update public.credit_balances
       set purchased_available = purchased_available + 1, purchased_held = purchased_held - 1
     where organisation_id = r.organisation_id;
    perform app.write_ledger(r.organisation_id, null, 'release', 'purchased', 1,
      b.purchased_available, b.purchased_held, b.purchased_held - 1, p_key,
      p_reservation => r.id, p_version => r.pif_version_id, p_reason => p_reason);
  end if;
  update public.credit_reservations set status = 'released', settled_at = app.now() where id = r.id;
  return true;
end;
$$;

-- Consume a held credit (successful generation). Caller holds the balance lock.
create or replace function app.consume_reservation_locked(p_reservation uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.credit_reservations;
  a public.subscription_allowances;
  b public.credit_balances;
begin
  select * into r from public.credit_reservations where id = p_reservation for update;
  if r.status <> 'held' then
    raise exception 'RESERVATION_NOT_HELD' using errcode = 'P0001';
  end if;
  if r.source = 'subscription' then
    select * into a from public.subscription_allowances where id = r.allowance_id for update;
    update public.subscription_allowances set held = held - 1, consumed = consumed + 1 where id = a.id;
    perform app.write_ledger(r.organisation_id, p_actor, 'pif_generation', 'subscription', 0,
      app.allowance_available(a), a.held, a.held - 1, 'consume:' || r.id, a.id, r.id,
      p_version => r.pif_version_id);
    perform app.refresh_allowance_cache(r.organisation_id);
  else
    select * into b from public.credit_balances where organisation_id = r.organisation_id;
    update public.credit_balances set purchased_held = purchased_held - 1
     where organisation_id = r.organisation_id;
    perform app.write_ledger(r.organisation_id, p_actor, 'pif_generation', 'purchased', 0,
      b.purchased_available, b.purchased_held, b.purchased_held - 1, 'consume:' || r.id,
      p_reservation => r.id, p_version => r.pif_version_id);
  end if;
  update public.credit_reservations set status = 'consumed', settled_at = app.now() where id = r.id;
end;
$$;

create or replace function public.release_reservation(p_reservation_id uuid, p_reason text, p_key text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_org uuid;
begin
  select organisation_id into v_org from public.credit_reservations where id = p_reservation_id;
  if v_org is null then return false; end if;
  perform app.lock_balance(v_org);
  return app.release_reservation_locked(p_reservation_id, p_reason, p_key);
end;
$$;

-- ---------------------------------------------------------------------------
-- Ledger-based reconciliation (reports drift, never repairs)
-- ---------------------------------------------------------------------------
create or replace function public.reconcile_balances(p_org uuid default null)
returns table (organisation_id uuid, scope text, ledger_value bigint, stored_value bigint)
language plpgsql security definer set search_path = ''
as $$
begin
  return query
  with purchased as (
    select b.organisation_id,
           coalesce(sum(t.quantity), 0)::bigint as led_avail,
           coalesce(sum(t.held_after - t.held_before), 0)::bigint as led_held,
           b.purchased_available::bigint as avail, b.purchased_held::bigint as held
    from public.credit_balances b
    left join public.credit_transactions t
      on t.organisation_id = b.organisation_id and t.source = 'purchased'
    where p_org is null or b.organisation_id = p_org
    group by b.organisation_id, b.purchased_available, b.purchased_held
  ), allowances as (
    select a.organisation_id, a.id,
           coalesce(sum(t.quantity), 0)::bigint as led_avail,
           coalesce(sum(t.held_after - t.held_before), 0)::bigint as led_held,
           (a.granted - a.consumed - a.held - a.expired)::bigint as avail, a.held::bigint as held
    from public.subscription_allowances a
    left join public.credit_transactions t on t.allowance_id = a.id
    where p_org is null or a.organisation_id = p_org
    group by a.organisation_id, a.id
  ), drift as (
    select p.organisation_id, 'purchased_available' as scope, p.led_avail, p.avail from purchased p where p.led_avail <> p.avail
    union all
    select p.organisation_id, 'purchased_held', p.led_held, p.held from purchased p where p.led_held <> p.held
    union all
    select a.organisation_id, 'allowance_available:' || a.id, a.led_avail, a.avail from allowances a where a.led_avail <> a.avail
    union all
    select a.organisation_id, 'allowance_held:' || a.id, a.led_held, a.held from allowances a where a.led_held <> a.held
  )
  select d.organisation_id, d.scope, d.led_avail, d.avail from drift d;
end;
$$;

-- Runs reconcile_balances and records any drift in the audit log (used by the nightly job).
create or replace function public.record_reconciliation() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
  v_count integer := 0;
begin
  for d in select * from public.reconcile_balances(null) loop
    perform app.audit(d.organisation_id, null, 'system', 'credit.reconciliation_drift', 'credit_balances',
      d.organisation_id::text, jsonb_build_object('scope', d.scope, 'ledger', d.ledger_value, 'stored', d.stored_value));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'public.ensure_current_allowance(uuid)',
    'public.get_credit_summary(uuid, uuid)',
    'public.sync_subscription(uuid, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz)',
    'public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb)',
    'public.record_payment_failed(uuid, text, text, jsonb)',
    'public.grant_purchased_credits(uuid, text, text, jsonb)',
    'public.refund_purchase(uuid, integer, integer, text, text)',
    'public.void_allowance_for_refund(uuid, text, text)',
    'public.admin_adjust_credits(uuid, uuid, integer, text, text)',
    'public.release_reservation(uuid, text, text)',
    'public.reconcile_balances(uuid)',
    'public.record_reconciliation()'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

revoke all on all functions in schema app from public;
grant execute on function app.has_org_role(uuid, public.member_role) to authenticated, service_role;
grant execute on function app.shares_org_with(uuid) to authenticated;
grant execute on function app.now() to authenticated, service_role;
alter default privileges in schema app revoke execute on functions from public;
