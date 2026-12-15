-- Milestone 4: Stripe integration (test mode only until the owner approves live payments).
-- docs/billing/credit-engine.md §9 and docs/billing/stripe.md.
--
-- 1. Approved products as reference data (previously only in seed.sql).
-- 2. Price-ID sync with a strict check against the approved amounts.
-- 3. Stripe customer linkage per organisation.
-- 4. Checkout sessions created by the server (one open subscription checkout at a time).
-- 5. Webhook event bookkeeping (minimal payload, never customer data).
-- 6. Pending and failed pack payments, refunds by charge, disputes.
-- 7. Duplicate-subscription and unknown-invoice safety: recorded for review, never auto-resolved.

-- ---------------------------------------------------------------------------
-- 1. Products (approved prices, CLAUDE.md §3). Reference data, not customer data.
-- ---------------------------------------------------------------------------
insert into public.credit_products (key, kind, credits, amount_minor, currency, interval) values
  ('plan_monthly', 'subscription', 5, 200, 'GBP', 'month'),
  ('plan_annual', 'subscription', 5, 1800, 'GBP', 'year'),
  ('credits_1', 'credit_pack', 1, 129, 'GBP', null),
  ('credits_5', 'credit_pack', 5, 645, 'GBP', null),
  ('credits_10', 'credit_pack', 10, 1290, 'GBP', null),
  ('credits_25', 'credit_pack', 25, 3225, 'GBP', null)
on conflict (key) do nothing;

-- Records whether the configured Stripe prices are test-mode or live objects.
alter table public.credit_products add column stripe_livemode boolean;

-- ---------------------------------------------------------------------------
-- 2. Price-ID sync. The server passes the configured Stripe price for each product together with
--    the amount, currency, interval and tax behaviour it read from Stripe. Anything that does not
--    match the approved product row is refused: prices are never changed from here.
-- ---------------------------------------------------------------------------
create or replace function public.sync_stripe_prices(p_prices jsonb) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  e jsonb;
  p public.credit_products;
  v_count integer := 0;
begin
  if jsonb_typeof(p_prices) <> 'array' then
    raise exception 'INVALID_INPUT: array expected' using errcode = 'P0001';
  end if;
  for e in select * from jsonb_array_elements(p_prices) loop
    select * into p from public.credit_products where key = e ->> 'key' for update;
    if not found then
      raise exception 'UNKNOWN_PRODUCT: %', e ->> 'key' using errcode = 'P0002';
    end if;
    if (e ->> 'amount_minor')::int is distinct from p.amount_minor
       or upper(e ->> 'currency') is distinct from p.currency
       or (e ->> 'interval') is distinct from p.interval::text
       or (e ->> 'tax_behavior') is distinct from p.tax_behavior
       or coalesce((e ->> 'active')::boolean, false) is not true then
      raise exception 'PRICING_MISMATCH: %', p.key using errcode = 'P0001';
    end if;
    if coalesce(e ->> 'stripe_price_id', '') !~ '^price_[A-Za-z0-9]+$' then
      raise exception 'INVALID_INPUT: price id for %', p.key using errcode = 'P0001';
    end if;
    update public.credit_products
       set stripe_price_id = e ->> 'stripe_price_id', stripe_livemode = (e ->> 'livemode')::boolean
     where id = p.id
       and (stripe_price_id is distinct from e ->> 'stripe_price_id'
            or stripe_livemode is distinct from (e ->> 'livemode')::boolean);
    if found then
      v_count := v_count + 1;
      perform app.audit(null, null, 'system', 'billing.price_linked', 'credit_products', p.key,
        jsonb_build_object('stripe_price_id', e ->> 'stripe_price_id', 'livemode', (e ->> 'livemode')::boolean));
    end if;
  end loop;
  return v_count;
end;
$$;

-- Product key for a Stripe price (null when the price is not one of ours).
create or replace function public.product_for_stripe_price(p_price text) returns text
language sql stable security definer set search_path = ''
as $$
  select key from public.credit_products where stripe_price_id = p_price and active;
$$;

-- ---------------------------------------------------------------------------
-- 3. Customer linkage. A customer is created by the server for one organisation and never moves.
-- ---------------------------------------------------------------------------
create or replace function public.link_stripe_customer(p_org uuid, p_actor uuid, p_customer text) returns text
language plpgsql security definer set search_path = ''
as $$
declare v_existing text;
begin
  perform app.require_role(p_org, p_actor, 'admin');
  if coalesce(p_customer, '') !~ '^cus_[A-Za-z0-9]+$' then
    raise exception 'INVALID_INPUT: customer id' using errcode = 'P0001';
  end if;
  select stripe_customer_id into v_existing from public.organisations where id = p_org for update;
  if v_existing is not null then
    return v_existing;   -- first link wins; the caller uses the stored customer
  end if;
  update public.organisations set stripe_customer_id = p_customer where id = p_org;
  perform app.audit(p_org, p_actor, 'user', 'billing.customer_linked', 'organisations', p_org::text,
    jsonb_build_object('stripe_customer_id', p_customer));
  return p_customer;
end;
$$;

create or replace function public.org_for_stripe_customer(p_customer text) returns uuid
language sql stable security definer set search_path = ''
as $$
  select id from public.organisations where stripe_customer_id = p_customer;
$$;

-- ---------------------------------------------------------------------------
-- 4. Checkout sessions created by the server.
-- ---------------------------------------------------------------------------
create type public.checkout_status as enum ('open', 'complete', 'expired');

create table public.checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  stripe_checkout_session_id text not null unique check (stripe_checkout_session_id ~ '^cs_[A-Za-z0-9_]+$'),
  mode text not null check (mode in ('payment', 'subscription')),
  product_key text not null references public.credit_products (key),
  status public.checkout_status not null default 'open',
  livemode boolean not null,
  expires_at timestamptz not null,
  created_by uuid references auth.users (id) on delete set null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index checkout_sessions_org_idx on public.checkout_sessions (organisation_id, created_at desc);
create unique index checkout_sessions_one_open_subscription
  on public.checkout_sessions (organisation_id) where mode = 'subscription' and status = 'open';
alter table public.checkout_sessions enable row level security;
grant select on public.checkout_sessions to authenticated;
create policy checkout_sessions_select on public.checkout_sessions for select to authenticated
  using (app.has_org_role(organisation_id, 'admin'));
create trigger checkout_sessions_touch before update on public.checkout_sessions
  for each row execute function app.set_updated_at();

-- Whether the organisation may start a subscription checkout. Expired open sessions are closed
-- first, so an abandoned checkout never blocks the customer for longer than its expiry.
create or replace function public.subscription_checkout_allowed(p_org uuid, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_open public.checkout_sessions;
begin
  perform app.require_role(p_org, p_actor, 'admin');
  perform app.lock_balance(p_org);
  update public.checkout_sessions set status = 'expired'
   where organisation_id = p_org and status = 'open' and expires_at <= app.now();
  if exists (select 1 from public.subscriptions
              where organisation_id = p_org and status not in ('canceled', 'incomplete_expired')) then
    return jsonb_build_object('allowed', false, 'reason', 'SUBSCRIPTION_EXISTS');
  end if;
  select * into v_open from public.checkout_sessions
   where organisation_id = p_org and mode = 'subscription' and status = 'open';
  if found then
    return jsonb_build_object('allowed', false, 'reason', 'CHECKOUT_OPEN',
      'stripe_checkout_session_id', v_open.stripe_checkout_session_id);
  end if;
  return jsonb_build_object('allowed', true);
end;
$$;

create or replace function public.record_checkout_session(
  p_org uuid, p_actor uuid, p_session text, p_mode text, p_product_key text, p_livemode boolean,
  p_expires_at timestamptz
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  perform app.require_role(p_org, p_actor, 'admin');
  perform app.lock_balance(p_org);
  if p_mode = 'subscription' and exists (
       select 1 from public.subscriptions
        where organisation_id = p_org and status not in ('canceled', 'incomplete_expired')) then
    raise exception 'SUBSCRIPTION_EXISTS' using errcode = 'P0001';
  end if;
  insert into public.checkout_sessions (organisation_id, stripe_checkout_session_id, mode, product_key,
                                        livemode, expires_at, created_by)
  values (p_org, p_session, p_mode, p_product_key, p_livemode, p_expires_at, p_actor)
  returning id into v_id;
  perform app.audit(p_org, p_actor, 'user', 'billing.checkout_started', 'checkout_sessions', p_session,
    jsonb_build_object('mode', p_mode, 'product_key', p_product_key, 'livemode', p_livemode));
  return v_id;
exception when unique_violation then
  raise exception 'CHECKOUT_OPEN' using errcode = 'P0001';
end;
$$;

-- Webhook: the session completed or expired. Unknown sessions (not created by this server) are
-- reported so the handler can refuse them.
create or replace function public.close_checkout_session(p_session text, p_status public.checkout_status)
returns public.checkout_sessions
language plpgsql security definer set search_path = ''
as $$
declare v public.checkout_sessions;
begin
  update public.checkout_sessions
     set status = case when status = 'complete' then 'complete'::public.checkout_status else p_status end,
         completed_at = case when p_status = 'complete' then coalesce(completed_at, app.now()) else completed_at end
   where stripe_checkout_session_id = p_session
  returning * into v;
  return v;   -- null row when unknown
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Webhook events. Only identifiers are kept: Stripe payloads contain names, emails and
--    addresses, which this table has no reason to hold.
-- ---------------------------------------------------------------------------
alter type public.stripe_event_status add value if not exists 'needs_review';
alter table public.stripe_events add column object_id text;
alter table public.stripe_events add column organisation_id uuid references public.organisations (id) on delete set null;
create index stripe_events_status_idx on public.stripe_events (status, received_at);

-- Returns 'process' or 'duplicate'. A processed (or reviewed) event is never processed again.
create or replace function public.begin_stripe_event(
  p_id text, p_type text, p_livemode boolean, p_api_version text, p_object_id text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare v public.stripe_events;
begin
  if coalesce(p_id, '') !~ '^evt_[A-Za-z0-9_]+$' then
    raise exception 'INVALID_INPUT: event id' using errcode = 'P0001';
  end if;
  insert into public.stripe_events (id, type, livemode, api_version, payload, object_id, attempts)
  values (p_id, p_type, p_livemode, p_api_version,
          jsonb_build_object('object_id', p_object_id), p_object_id, 1)
  on conflict (id) do nothing
  returning * into v;
  if v.id is not null then
    return 'process';
  end if;
  select * into v from public.stripe_events where id = p_id for update;
  if v.status::text in ('processed', 'needs_review') then
    return 'duplicate';
  end if;
  update public.stripe_events set attempts = attempts + 1 where id = p_id;
  return 'process';
end;
$$;

create or replace function public.finish_stripe_event(
  p_id text, p_status text, p_org uuid default null, p_error text default null
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_status not in ('processed', 'failed', 'needs_review') then
    raise exception 'INVALID_INPUT: status' using errcode = 'P0001';
  end if;
  update public.stripe_events
     set status = p_status::public.stripe_event_status,
         organisation_id = coalesce(p_org, organisation_id),
         error = left(p_error, 500),
         processed_at = case when p_status = 'failed' then processed_at else app.now() end
   where id = p_id;
  if p_status = 'needs_review' then
    perform app.audit(p_org, null, 'stripe', 'billing.review_required', 'stripe_events', p_id,
      jsonb_build_object('reason', left(p_error, 500)));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Payments: pending and failed packs, refunds by charge, disputes.
-- ---------------------------------------------------------------------------
alter table public.payments add column stripe_dispute_id text;
alter table public.payments add column dispute_status text
  check (dispute_status in ('open', 'won', 'lost'));
alter table public.payments add column status_before_dispute public.payment_status;
create index payments_payment_intent_idx on public.payments (stripe_payment_intent_id)
  where stripe_payment_intent_id is not null;
create index payments_charge_idx on public.payments (stripe_charge_id) where stripe_charge_id is not null;

-- checkout.session.completed with payment not yet confirmed: a pending payment, no credits.
create or replace function public.record_pack_payment_pending(
  p_org uuid, p_product_key text, p_checkout_session_id text, p_payment jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p public.credit_products;
  v public.payments;
begin
  select * into p from public.credit_products where key = p_product_key and kind = 'credit_pack';
  if not found then
    raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
  end if;
  perform app.lock_balance(p_org);
  v := app.upsert_payment(p_org, 'credit_pack', 'pending', p.id, null, p_checkout_session_id, null, p_payment);
  return v.id;
end;
$$;

-- checkout.session.async_payment_failed: the pending payment failed. Never grants credits.
create or replace function public.record_pack_payment_failed(
  p_org uuid, p_product_key text, p_checkout_session_id text, p_payment jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p public.credit_products;
  v public.payments;
begin
  select * into p from public.credit_products where key = p_product_key and kind = 'credit_pack';
  if not found then
    raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
  end if;
  perform app.lock_balance(p_org);
  v := app.upsert_payment(p_org, 'credit_pack', 'failed', p.id, null, p_checkout_session_id, null, p_payment);
  if v.status = 'pending' then
    update public.payments set status = 'failed' where id = v.id;
  end if;
  return v.id;
end;
$$;

-- Links a paid payment to its PaymentIntent and charge (needed to match refunds and disputes).
create or replace function public.link_payment_charge(p_payment uuid, p_payment_intent text, p_charge text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.payments
     set stripe_payment_intent_id = coalesce(stripe_payment_intent_id, p_payment_intent),
         stripe_charge_id = coalesce(stripe_charge_id, p_charge)
   where id = p_payment;
end;
$$;

create or replace function app.payment_for_charge(p_payment_intent text, p_charge text) returns public.payments
language sql stable security definer set search_path = ''
as $$
  select * from public.payments
   where (p_payment_intent is not null and stripe_payment_intent_id = p_payment_intent)
      or (p_charge is not null and stripe_charge_id = p_charge)
   order by created_at limit 1;
$$;

-- charge.refunded. `p_amount_refunded_total` is the charge's cumulative refunded amount as read
-- from Stripe, so replays and out-of-order delivery converge on the same state.
--   Pack: unused credits are removed in proportion to the refunded share, rounded up (a full
--         refund removes all of them); credits already used are recorded as a shortfall.
--   Subscription invoice, full refund: the refunded period's unused allowance is voided.
--   Subscription invoice, partial refund: amount recorded, no credit change, flagged for review.
-- Provisional rules pending the owner's refund policy (docs/billing/stripe.md §6, open decision D6).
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

-- charge.dispute.created / updated / closed. A dispute is flagged for review and never blocks the
-- customer by itself (whether it should freeze credits is open decision D8). A lost dispute means
-- the funds were withdrawn: it is handled like a full refund.
create or replace function public.record_dispute(
  p_payment_intent text, p_charge text, p_dispute text, p_stripe_status text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  v_state text;
  v_refund jsonb;
begin
  v := app.payment_for_charge(p_payment_intent, p_charge);
  if v.id is null then
    return jsonb_build_object('status', 'unknown_payment');
  end if;
  v_state := case when p_stripe_status = 'won' then 'won'
                  when p_stripe_status = 'lost' then 'lost'
                  else 'open' end;
  perform app.lock_balance(v.organisation_id);
  select * into v from public.payments where id = v.id for update;
  if v.dispute_status is not distinct from v_state and v.stripe_dispute_id is not distinct from p_dispute then
    return jsonb_build_object('status', 'duplicate', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;
  if v.dispute_status in ('won', 'lost') and v.stripe_dispute_id is not distinct from p_dispute then
    -- A closed dispute does not reopen from a late "updated" event.
    return jsonb_build_object('status', 'duplicate', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;
  update public.payments set
    stripe_dispute_id = p_dispute,
    dispute_status = v_state,
    status_before_dispute = coalesce(status_before_dispute, case when status <> 'disputed' then status end),
    status = case when v_state = 'won' then coalesce(status_before_dispute, status) else 'disputed' end
  where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe', 'billing.dispute_' || v_state, 'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'stripe_status', p_stripe_status));
  if v_state = 'open' then
    perform app.audit(v.organisation_id, null, 'stripe', 'billing.review_required', 'payments', v.id::text,
      jsonb_build_object('reason', 'dispute opened'));
  end if;
  if v_state = 'lost' then
    v_refund := public.record_charge_refund(p_payment_intent, p_charge, v.amount_total_minor, 'Dispute lost');
    update public.payments set status = 'disputed' where id = v.id;
  end if;
  return jsonb_build_object('status', 'applied', 'dispute', v_state, 'payment_id', v.id,
                            'organisation_id', v.organisation_id, 'refund', v_refund);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. A second live subscription for an organisation (two checkouts completed in a race, or a
--    subscription created outside the app) is never merged or cancelled automatically: the
--    handler records it for review. This helper reports whether that is the case.
-- ---------------------------------------------------------------------------
create or replace function public.live_subscription_conflict(p_org uuid, p_stripe_subscription_id text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.subscriptions
     where organisation_id = p_org and status not in ('canceled', 'incomplete_expired')
       and stripe_subscription_id <> p_stripe_subscription_id);
$$;

-- Payments the reconciliation job already knows (so it re-runs only missing ones).
create or replace function public.known_stripe_payments(p_sessions text[], p_invoices text[]) returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(x), '{}') from (
    select stripe_checkout_session_id as x from public.payments
     where stripe_checkout_session_id = any (p_sessions) and status <> 'pending'
    union all
    select stripe_invoice_id from public.payments
     where stripe_invoice_id = any (p_invoices) and status <> 'pending'
  ) s;
$$;

-- Organisations with a live subscription (the daily allowance backstop walks these).
create or replace function public.subscribed_organisations() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select distinct organisation_id from public.subscriptions
   where status not in ('canceled', 'incomplete_expired');
$$;

-- Reconciliation found something it cannot apply safely. Recorded once per object.
create or replace function public.record_billing_review(p_org uuid, p_object text, p_reason text) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.audit_logs where action = 'billing.review_required' and target_id = p_object) then
    return false;
  end if;
  perform app.audit(p_org, null, 'system', 'billing.review_required', 'stripe', p_object,
    jsonb_build_object('reason', left(p_reason, 500)));
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Credit summary: adds the subscription's current period end (when a cancelled subscription
-- stops) next to the allowance period end (they differ for annual plans).
-- ---------------------------------------------------------------------------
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
    'subscription_period_end', s.current_period_end,
    'current_allowance_ends', (select max(period_end) from public.subscription_allowances
                                where organisation_id = p_org and status = 'active'));
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: service role only.
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'public.sync_stripe_prices(jsonb)',
    'public.product_for_stripe_price(text)',
    'public.link_stripe_customer(uuid, uuid, text)',
    'public.org_for_stripe_customer(text)',
    'public.subscription_checkout_allowed(uuid, uuid)',
    'public.record_checkout_session(uuid, uuid, text, text, text, boolean, timestamptz)',
    'public.close_checkout_session(text, public.checkout_status)',
    'public.begin_stripe_event(text, text, boolean, text, text)',
    'public.finish_stripe_event(text, text, uuid, text)',
    'public.record_pack_payment_pending(uuid, text, text, jsonb)',
    'public.record_pack_payment_failed(uuid, text, text, jsonb)',
    'public.link_payment_charge(uuid, text, text)',
    'public.record_charge_refund(text, text, integer, text)',
    'public.record_dispute(text, text, text, text)',
    'public.live_subscription_conflict(uuid, text)',
    'public.known_stripe_payments(text[], text[])',
    'public.subscribed_organisations()',
    'public.record_billing_review(uuid, text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
revoke all on function app.payment_for_charge(text, text) from public;

-- ---------------------------------------------------------------------------
-- Out-of-order events: Stripe sends invoice.paid and invoice.payment_succeeded for the same
-- invoice and does not guarantee order, so either can arrive after a refund or a dispute.
-- A paid invoice moves a payment to 'paid' only from 'pending' or 'failed'; it never resets
-- 'refunded', 'partially_refunded' or 'disputed' (found by the Stripe test-mode run).
-- ---------------------------------------------------------------------------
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
revoke all on function public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb) to service_role;
