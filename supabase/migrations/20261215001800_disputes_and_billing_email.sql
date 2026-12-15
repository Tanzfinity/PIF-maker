-- Milestone 4 follow-up (owner review, 2026-12-15).
--   D8: an open dispute puts the unused credits of the disputed payment on hold; won releases
--       them, lost removes them; credits already used are never reversed. Every step is in the
--       credit ledger and the audit log. Dispute states only move forward (open -> won | lost).
--   D28: duplicate-subscription reviews are queued for notification (billing email jobs).
-- docs/billing/stripe.md §6 and §11.

alter type public.ledger_type add value if not exists 'dispute_hold';
alter type public.ledger_type add value if not exists 'dispute_release';

alter table public.credit_balances
  add column purchased_restricted integer not null default 0 check (purchased_restricted >= 0);

alter table public.subscription_allowances
  add column restricted integer not null default 0 check (restricted >= 0);
alter table public.subscription_allowances drop constraint subscription_allowances_check1;
alter table public.subscription_allowances
  add constraint subscription_allowances_check1 check (consumed + held + expired + restricted <= granted);

alter table public.payments
  add column credits_restricted integer not null default 0 check (credits_restricted >= 0);

comment on column public.credit_balances.purchased_restricted is
  'Purchased credits on hold because a payment dispute is open (D8). Not usable until released.';
comment on column public.subscription_allowances.restricted is
  'Included credits of this period on hold because the paying invoice is disputed (D8).';
comment on column public.payments.credits_restricted is
  'Credits of this payment currently on hold for a dispute (D8).';

create or replace function app.allowance_available(a public.subscription_allowances) returns integer
language sql immutable
as $$ select a.granted - a.consumed - a.held - a.expired - a.restricted; $$;

create or replace function app.refresh_allowance_cache(p_org uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
  update public.credit_balances b
     set allowance_available = coalesce((
       select sum(a.granted - a.consumed - a.held - a.expired - a.restricted)
       from public.subscription_allowances a
       where a.organisation_id = p_org and a.status = 'active'), 0)
   where b.organisation_id = p_org;
$$;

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

create or replace function public.get_credit_summary(p_org uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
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
    'subscription_period_end', s.current_period_end,
    'purchased_restricted', (select purchased_restricted from public.credit_balances where organisation_id = p_org),
    'allowance_restricted', (select coalesce(sum(restricted), 0) from public.subscription_allowances
                              where organisation_id = p_org and status = 'active'),
    'current_allowance_ends', (select max(period_end) from public.subscription_allowances
                                where organisation_id = p_org and status = 'active'));
end;
$$;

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


-- ---------------------------------------------------------------------------
-- D8: put the unused credits of a disputed payment on hold. Caller holds the balance lock.
-- Credits already used or reserved for a generation are not reversed; their number is audited.
-- ---------------------------------------------------------------------------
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

-- Release the hold. p_remove = false (dispute won): credits become usable again, unless their
-- allowance period has ended, in which case they expire as they would have.
-- p_remove = true (dispute lost): held credits are removed; used credits are not reversed but
-- recorded as a shortfall for review; for an invoice, the disputed period gets no more credits.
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

-- charge.dispute.*. The dispute is re-read from Stripe on every event, so the state passed here
-- is current. States only move forward: none -> open -> won | lost (or straight to won/lost if
-- the opening event was missed). A closed dispute never reopens, and duplicates change nothing.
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

revoke all on function app.dispute_hold(uuid, text) from public, anon, authenticated;
revoke all on function app.dispute_release(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.record_dispute(text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_dispute(text, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- D31: billing emails. Jobs of kind `billing_email` carry identifiers only; addresses are read at
-- send time from here and never stored in job payloads or logs.
-- ---------------------------------------------------------------------------
create or replace function public.billing_email_recipients(p_org uuid, p_audience text)
returns table (email text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_audience = 'organisation_admins' then
    return query
      select u.email::text from public.organisation_members m
        join auth.users u on u.id = m.user_id
        left join public.profiles p on p.id = m.user_id
       where m.organisation_id = p_org and m.role in ('owner', 'admin')
         and u.email is not null and p.deleted_at is null
       order by u.email;
  elsif p_audience = 'platform_admins' then
    return query
      select u.email::text from public.platform_admins a join auth.users u on u.id = a.user_id
       where u.email is not null order by u.email;
  else
    raise exception 'INVALID_AUDIENCE' using errcode = 'P0001';
  end if;
end;
$$;

-- One audit row per email job: template, audience, number of recipients and transport, never
-- the addresses or the message.
create or replace function public.record_billing_email(
  p_org uuid, p_template text, p_object text, p_audience text, p_recipients integer, p_transport text
) returns void
language sql security definer set search_path = ''
as $$
  select app.audit(p_org, null, 'system',
    case when p_transport = 'none' then 'email.recorded' else 'email.sent' end,
    'jobs', p_object,
    jsonb_build_object('template', p_template, 'audience', p_audience, 'recipients', p_recipients,
                       'transport', p_transport));
$$;

revoke all on function public.billing_email_recipients(uuid, text) from public, anon, authenticated;
revoke all on function public.record_billing_email(uuid, text, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.billing_email_recipients(uuid, text) to service_role;
grant execute on function public.record_billing_email(uuid, text, text, text, integer, text) to service_role;
