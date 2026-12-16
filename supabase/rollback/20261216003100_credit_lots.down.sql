-- Rollback for 20261216003100_credit_lots.sql (Milestone 7, Stage 7.1).
-- Specification: docs/reviews/milestone-7-stage-1-legacy-migration-spec.md §7 (revision 2.3).
--
-- Apply as a NEW forward migration (house convention): copy this file into supabase/migrations
-- under a new, later timestamp and run `supabase migration up`. The Supabase CLI runs it and its
-- history row as one transaction (spec §5.1, R3-0), so it contains no transaction-control
-- statement and no top-level LOCK TABLE or SET LOCAL: locks and timeouts are taken in the
-- leading DO block. If any check fails, nothing changes.
--
-- Lossless (spec §7): credit_balances and subscription_allowances are dual-written with the lots
-- throughout 7.1, so the restored functions find exact values. A dropped grant_id is re-derivable
-- (one lot per allowance, one pool per organisation). DROP COLUMN fires no row trigger and does
-- not alter any other column of a ledger row. No ledger row is written, changed or removed.

-- ---------------------------------------------------------------------------
-- 1. Timeouts and the same table locks as the forward migration (runtime lock order), plus lots
-- ---------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('statement_timeout', '120s', true);
  perform set_config('TimeZone', 'UTC', true);
  lock table public.credit_balances, public.payments, public.subscription_allowances,
             public.credit_reservations, public.credit_transactions, public.credit_grants in exclusive mode;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Precondition: reconcile_balances v2 (with its lot scopes) and reconcile_lots report nothing
-- ---------------------------------------------------------------------------
do $$
declare
  v_rows jsonb;
begin
  select jsonb_agg(to_jsonb(d)) into v_rows
    from (select * from public.reconcile_balances(null) union all select * from public.reconcile_lots(null) limit 20) d;
  if v_rows is not null then
    raise exception 'M7_ROLLBACK_CHECK_FAILED precondition reconcile: %', v_rows using errcode = 'P0001';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Previous definitions of every rewritten function, verbatim from their latest migration
--    (same signatures, so existing privileges are kept by CREATE OR REPLACE)
-- ---------------------------------------------------------------------------

-- app.write_ledger: verbatim from 20261215000600_credit_functions.sql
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

-- app.expire_allowances: verbatim from 20261215000600_credit_functions.sql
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

-- app.allocate_current_allowance: verbatim from 20261215000600_credit_functions.sql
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

-- public.grant_purchased_credits: verbatim from 20261215000600_credit_functions.sql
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

-- public.refund_purchase: verbatim from 20261215001800_disputes_and_billing_email.sql
create or replace function public.refund_purchase(p_payment_id uuid, p_credits integer, p_amount_refunded_minor integer, p_reason text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v public.payments;
  b public.credit_balances;
  v_refundable integer;
  v_remove integer;
  v_shortfall integer;
  v_release integer;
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

  -- D8: this payment's credits held for a dispute are released first and then removed with the
  -- rest, so a refund during a dispute never misses them.
  v_release := least(greatest(p_credits, 0), v.credits_restricted);
  if v_release > 0 then
    update public.credit_balances
       set purchased_restricted = purchased_restricted - v_release,
           purchased_available = purchased_available + v_release
     where organisation_id = v.organisation_id;
    perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'purchased', v_release,
      b.purchased_available, b.purchased_held, b.purchased_held, p_key || ':release',
      p_payment => v.id, p_reason => 'Released for refund');
    update public.payments set credits_restricted = credits_restricted - v_release where id = v.id;
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    select * into v from public.payments where id = v.id;
  end if;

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

-- public.void_allowance_for_refund: verbatim from 20261215000600_credit_functions.sql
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

-- public.admin_adjust_credits: verbatim from 20261215000600_credit_functions.sql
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

-- app.hold_credit: verbatim from 20261215001800_disputes_and_billing_email.sql
create or replace function app.hold_credit(p_org uuid, p_actor uuid, p_version uuid, p_key text, p_expires_at timestamp with time zone)
 RETURNS credit_reservations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  a public.subscription_allowances;
  b public.credit_balances;
  r public.credit_reservations;
begin
  select * into a from public.subscription_allowances
   where organisation_id = p_org and status = 'active'
     and period_start <= app.now() and period_end > app.now()
     and granted - consumed - held - expired - restricted > 0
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

-- app.credit_available: verbatim from 20261215001800_disputes_and_billing_email.sql
create or replace function app.credit_available(p_org uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  select exists (select 1 from public.subscription_allowances
                  where organisation_id = p_org and status = 'active'
                    and period_start <= app.now() and period_end > app.now()
                    and granted - consumed - held - expired - restricted > 0)
      or (select purchased_available > 0 from public.credit_balances where organisation_id = p_org);
$$;

-- app.release_reservation_locked: verbatim from 20261215000600_credit_functions.sql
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

-- app.consume_reservation_locked: verbatim from 20261215000600_credit_functions.sql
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

-- app.dispute_hold: verbatim from 20261215001800_disputes_and_billing_email.sql
create or replace function app.dispute_hold(p_payment uuid, p_dispute text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  b public.credit_balances;
  a public.subscription_allowances;
  v_unused integer;
  v_hold integer := 0;
  v_not_held integer := 0;
  v_u integer;
begin
  select * into v from public.payments where id = p_payment for update;
  if v.kind = 'credit_pack' then
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    v_unused := greatest(v.credits_granted - v.credits_clawed_back - v.refund_shortfall - v.credits_restricted, 0);
    v_hold := least(v_unused, b.purchased_available);
    v_not_held := v_unused - v_hold;
    if v_hold > 0 then
      update public.credit_balances
         set purchased_available = purchased_available - v_hold,
             purchased_restricted = purchased_restricted + v_hold
       where organisation_id = v.organisation_id;
      perform app.write_ledger(v.organisation_id, null, 'dispute_hold', 'purchased', -v_hold,
        b.purchased_available, b.purchased_held, b.purchased_held, 'dispute_hold:' || p_dispute || ':' || v.id,
        p_payment => v.id, p_stripe_object => p_dispute, p_reason => 'Payment dispute opened');
    end if;
  else
    for a in
      select * from public.subscription_allowances
       where subscription_id = v.subscription_id and status = 'active'
         and period_start >= v.period_start and period_start < v.period_end
       for update
    loop
      v_u := app.allowance_available(a);
      if v_u > 0 then
        update public.subscription_allowances set restricted = restricted + v_u where id = a.id;
        perform app.write_ledger(v.organisation_id, null, 'dispute_hold', 'subscription', -v_u,
          v_u, a.held, a.held, 'dispute_hold:' || p_dispute || ':' || a.id, a.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => 'Payment dispute opened');
        v_hold := v_hold + v_u;
      end if;
    end loop;
    perform app.refresh_allowance_cache(v.organisation_id);
  end if;
  update public.payments set credits_restricted = credits_restricted + v_hold where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe', 'credit.dispute_hold', 'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'held', v_hold, 'used_or_reserved_not_held', v_not_held));
  return jsonb_build_object('held', v_hold, 'not_held', v_not_held);
end;
$$;

-- app.dispute_release: verbatim from 20261215001800_disputes_and_billing_email.sql
create or replace function app.dispute_release(p_payment uuid, p_dispute text, p_remove boolean) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  b public.credit_balances;
  a public.subscription_allowances;
  n integer;
  v_released integer := 0;
  v_removed integer := 0;
  v_used integer := 0;
  v_key text := 'dispute_' || case when p_remove then 'lost' else 'won' end || ':' || p_dispute;
  v_reason text := case when p_remove then 'Payment dispute lost' else 'Payment dispute won' end;
begin
  select * into v from public.payments where id = p_payment for update;
  if v.kind = 'credit_pack' then
    n := v.credits_restricted;
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    if n > 0 then
      update public.credit_balances
         set purchased_restricted = purchased_restricted - n, purchased_available = purchased_available + n
       where organisation_id = v.organisation_id;
      perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'purchased', n,
        b.purchased_available, b.purchased_held, b.purchased_held, v_key || ':release:' || v.id,
        p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
      v_released := n;
    end if;
    if p_remove then
      if n > 0 then
        perform app.write_ledger(v.organisation_id, null, 'refund', 'purchased', -n,
          b.purchased_available + n, b.purchased_held, b.purchased_held, v_key || ':remove:' || v.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
        update public.credit_balances set purchased_available = purchased_available - n
         where organisation_id = v.organisation_id;
        v_removed := n;
      end if;
      v_used := greatest(v.credits_granted - v.credits_clawed_back - v.refund_shortfall - n, 0);
      update public.payments
         set credits_clawed_back = credits_clawed_back + n, refund_shortfall = refund_shortfall + v_used
       where id = v.id;
      if v_used > 0 then
        perform app.audit(v.organisation_id, null, 'stripe', 'credit.refund_shortfall', 'payments', v.id::text,
          jsonb_build_object('shortfall', v_used, 'reason', v_reason, 'stripe_dispute_id', p_dispute));
      end if;
    end if;
  else
    for a in
      select * from public.subscription_allowances
       where subscription_id = v.subscription_id
         and period_start >= v.period_start and period_start < v.period_end
       for update
    loop
      n := a.restricted;
      if n > 0 then
        update public.subscription_allowances set restricted = 0 where id = a.id;
        perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'subscription', n,
          app.allowance_available(a), a.held, a.held, v_key || ':release:' || a.id, a.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
        v_released := v_released + n;
      end if;
      select * into a from public.subscription_allowances where id = a.id;
      if p_remove or a.status <> 'active' then
        n := app.allowance_available(a);
        if n > 0 then
          perform app.write_ledger(v.organisation_id, null, 'subscription_expiry', 'subscription', -n,
            n, a.held, a.held, v_key || ':expire:' || a.id, a.id,
            p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
          update public.subscription_allowances set expired = expired + n where id = a.id;
          v_removed := v_removed + n;
        end if;
        if p_remove and a.status = 'active' then
          update public.subscription_allowances set status = 'voided' where id = a.id;
        end if;
      end if;
    end loop;
    if p_remove then
      update public.subscriptions set paid_through = least(paid_through, greatest(app.now(), v.period_start))
       where id = v.subscription_id;
    end if;
    perform app.refresh_allowance_cache(v.organisation_id);
  end if;
  update public.payments set credits_restricted = 0 where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe',
    case when p_remove then 'credit.dispute_removed' else 'credit.dispute_released' end,
    'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'released', v_released, 'removed', v_removed,
                       'used_not_reversed', v_used));
  return jsonb_build_object('released', v_released, 'removed', v_removed, 'used_not_reversed', v_used);
end;
$$;

-- public.reconcile_balances: verbatim from 20261215001800_disputes_and_billing_email.sql
create or replace function public.reconcile_balances(p_org uuid DEFAULT NULL::uuid)
 RETURNS TABLE(organisation_id uuid, scope text, ledger_value bigint, stored_value bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
begin
  return query
  with purchased as (
    select b.organisation_id,
           coalesce(sum(t.quantity), 0)::bigint as led_avail,
           coalesce(sum(t.held_after - t.held_before), 0)::bigint as led_held,
           coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0)::bigint as led_restricted,
           b.purchased_available::bigint as avail, b.purchased_held::bigint as held,
           b.purchased_restricted::bigint as restricted
    from public.credit_balances b
    left join public.credit_transactions t
      on t.organisation_id = b.organisation_id and t.source = 'purchased'
    where p_org is null or b.organisation_id = p_org
    group by b.organisation_id, b.purchased_available, b.purchased_held, b.purchased_restricted
  ), allowances as (
    select a.organisation_id, a.id,
           coalesce(sum(t.quantity), 0)::bigint as led_avail,
           coalesce(sum(t.held_after - t.held_before), 0)::bigint as led_held,
           coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0)::bigint as led_restricted,
           a.restricted::bigint as restricted,
           (a.granted - a.consumed - a.held - a.expired - a.restricted)::bigint as avail, a.held::bigint as held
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
    union all
    select p.organisation_id, 'purchased_restricted', p.led_restricted, p.restricted from purchased p where p.led_restricted <> p.restricted
    union all
    select a.organisation_id, 'allowance_restricted:' || a.id, a.led_restricted, a.restricted from allowances a where a.led_restricted <> a.restricted
  )
  select d.organisation_id, d.scope, d.led_avail, d.avail from drift d;
end;
$$;

-- public.record_reconciliation: verbatim from 20261215000600_credit_functions.sql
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
-- 4. Lot helpers and the ledger-to-lot mapping
-- ---------------------------------------------------------------------------
drop function public.reconcile_lots(uuid);
drop function app.ledger_grant_id(public.credit_transactions);
drop function app.lot_apply(uuid, integer, integer, integer, integer, integer, integer, text);
drop function app.allowance_lot(uuid);
drop function app.pool_lot(uuid);
drop function app.lot_remaining(public.credit_grants);

-- ---------------------------------------------------------------------------
-- 5. grant_id foreign keys, indexes and columns (DROP COLUMN fires no row trigger)
-- ---------------------------------------------------------------------------
alter table public.credit_reservations drop constraint credit_reservations_grant_id_fkey;
drop index public.credit_reservations_grant_id_idx;
alter table public.credit_reservations drop column grant_id;
alter table public.credit_transactions drop constraint credit_transactions_grant_id_fkey;
drop index public.credit_transactions_grant_id_idx;
alter table public.credit_transactions drop column grant_id;

-- ---------------------------------------------------------------------------
-- 6. The lot table, its trigger functions and the enum
-- ---------------------------------------------------------------------------
drop table public.credit_grants;
drop function app.credit_grants_guard();
drop function app.credit_grants_ownership();
drop type public.credit_grant_source;

-- ---------------------------------------------------------------------------
-- 7. Postcondition: the restored reconcile_balances reports nothing
-- ---------------------------------------------------------------------------
do $$
declare
  v_rows jsonb;
begin
  select jsonb_agg(to_jsonb(d)) into v_rows from (select * from public.reconcile_balances(null) limit 20) d;
  if v_rows is not null then
    raise exception 'M7_ROLLBACK_CHECK_FAILED postcondition reconcile_balances: %', v_rows using errcode = 'P0001';
  end if;
end $$;
