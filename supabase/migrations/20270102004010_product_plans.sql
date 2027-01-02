-- Migration 20270102004010: selling the plans by number of products (owner approval of 2 January 2027, Stripe test
-- mode only).
--
-- * app.plan_prices: the approved amounts and the Stripe price of each. A payment is only accepted for these prices.
-- * app.plan_subscriptions: a copy of the subscription as Stripe has it. Every event reads Stripe again and replaces the
--   copy (sync_plan_subscription); nothing is added up, so a repeated or late event cannot give anything twice.
-- * app.organisation_plans, which the product counter reads, follows from it. A plan given by staff stays until the
--   organisation has a subscription.
-- * app.plan_payments: one row for each paid invoice, with its tax details.
--
-- Separate from the credit plans: no credit, ledger, allowance or credit-subscription object is changed. The switch is
-- product_limits (migration 4000, OFF): while it is off none of these plans can be bought.
-- One transaction. No customer row changes.

create table app.plan_prices (
  plan text not null check (plan in ('maker', 'studio', 'brand')),
  period text not null check (period in ('month', 'year')),
  amount_minor integer not null check (amount_minor > 0),
  stripe_price_id text unique check (stripe_price_id ~ '^price_[A-Za-z0-9_]+$'),
  primary key (plan, period)
);
insert into app.plan_prices (plan, period, amount_minor) values
  ('maker', 'month', 700), ('maker', 'year', 7000),
  ('studio', 'month', 1500), ('studio', 'year', 15000),
  ('brand', 'month', 2900), ('brand', 'year', 29000);

create table app.plan_subscriptions (
  stripe_subscription_id text primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  plan text not null,
  period text not null,
  status text not null,
  current_period_end timestamptz not null,
  cancels_at timestamptz,
  next_plan text,
  next_period text,
  next_at timestamptz,
  pay_url text, -- a change that waits for its payment: Stripe's page for it
  livemode boolean not null,
  read_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (plan, period) references app.plan_prices (plan, period),
  foreign key (next_plan, next_period) references app.plan_prices (plan, period),
  constraint plan_subscriptions_next check ((next_plan is null) = (next_at is null) and (next_plan is null) = (next_period is null))
);
-- One subscription at a time. "incomplete" is a first payment that did not go through yet.
create unique index plan_subscriptions_one_live on app.plan_subscriptions (organisation_id)
  where status not in ('canceled', 'incomplete', 'incomplete_expired');
create index plan_subscriptions_org_idx on app.plan_subscriptions (organisation_id);
create index plan_subscriptions_price_idx on app.plan_subscriptions (plan, period);
create index plan_subscriptions_next_idx on app.plan_subscriptions (next_plan, next_period);

create table app.plan_payments (
  stripe_invoice_id text primary key,
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  stripe_subscription_id text not null,
  plan text, -- what the invoice was for, from its price; null when the price is not one of ours
  period text,
  amount_minor integer not null,
  refunded_minor integer not null default 0 check (refunded_minor >= 0),
  disputed boolean not null default false,
  currency text not null check (currency = 'GBP'),
  payment_intent text,
  tax jsonb not null,
  livemode boolean not null,
  paid_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index plan_payments_org_idx on app.plan_payments (organisation_id, paid_at desc);
create index plan_payments_intent_idx on app.plan_payments (payment_intent);

-- One purchase or change at a time in an organisation: two open tabs must not give two subscriptions.
create table app.plan_locks (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  token uuid not null,
  until timestamptz not null
);

revoke all on app.plan_prices, app.plan_subscriptions, app.plan_payments, app.plan_locks from public, anon, authenticated, service_role;

alter table app.organisation_plans
  add column source text not null default 'staff' check (source in ('staff', 'subscription'));

/** Are these plans on sale? */
create function public.product_plans_on() returns boolean
language sql stable security definer set search_path = '' as $$ select app.feature_enabled('product_limits'); $$;

/** Takes the lock for two minutes (longer than a request may run). False: somebody else has it. */
create function public.lock_product_plan(p_org uuid, p_token uuid) returns boolean
language sql volatile security definer set search_path = ''
as $$
  with taken as (
    insert into app.plan_locks (organisation_id, token, until) values (p_org, p_token, now() + interval '2 minutes')
    on conflict (organisation_id) do update set token = excluded.token, until = excluded.until
      where app.plan_locks.until < now()
    returning 1)
  select exists (select 1 from taken);
$$;
create function public.unlock_product_plan(p_org uuid, p_token uuid) returns void
language sql volatile security definer set search_path = ''
as $$ delete from app.plan_locks where organisation_id = p_org and token = p_token; $$;

/** Connects the Stripe prices. An amount that is not the approved one is refused, and so is replacing a used price. */
create function public.link_plan_price(p_plan text, p_period text, p_price text, p_amount integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r app.plan_prices;
begin
  select * into r from app.plan_prices where plan = p_plan and period = p_period for update;
  if not found or r.amount_minor is distinct from p_amount then
    raise exception 'PRICING_MISMATCH: not the approved price' using errcode = 'P0001';
  end if;
  if r.stripe_price_id is not distinct from p_price then
    return;
  end if;
  if r.stripe_price_id is not null and exists (
    select 1 from app.plan_subscriptions s
     where (s.plan = p_plan and s.period = p_period) or (s.next_plan = p_plan and s.next_period = p_period)) then
    raise exception 'PRICE_LINKED: the price is in use' using errcode = 'P0001';
  end if;
  update app.plan_prices set stripe_price_id = p_price where plan = p_plan and period = p_period;
end;
$$;

/**
 * Replaces the copy of one subscription and works out the plan of the organisation again. Returns 'synced', 'old' (a
 * newer copy is stored), 'unknown_price' or 'second:<id>' (the organisation still has that other subscription); the last
 * two change nothing.
 */
create function public.sync_plan_subscription(
  p_org uuid, p_subscription text, p_price text, p_status text, p_period_end timestamptz, p_cancels_at timestamptz,
  p_next_price text, p_next_at timestamptz, p_pay_url text, p_livemode boolean, p_read_at timestamptz) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_price app.plan_prices;
  v_next app.plan_prices;
  v_old app.plan_subscriptions;
  v_plan text;
  v_before text;
begin
  perform pg_advisory_xact_lock(hashtextextended('product_places:' || p_org, 0));
  select * into v_old from app.plan_subscriptions where stripe_subscription_id = p_subscription;
  if found and v_old.organisation_id <> p_org then
    raise exception 'ORGANISATION_MISMATCH: subscription of another organisation' using errcode = 'P0001';
  end if;
  if v_old.read_at > p_read_at then
    return 'old';
  end if;
  select * into v_price from app.plan_prices where stripe_price_id = p_price;
  if not found then
    return 'unknown_price';
  end if;
  if p_next_price is not null then
    select * into v_next from app.plan_prices where stripe_price_id = p_next_price;
    if not found then
      return 'unknown_price';
    end if;
  end if;
  begin
    insert into app.plan_subscriptions (stripe_subscription_id, organisation_id, plan, period, status, current_period_end,
      cancels_at, next_plan, next_period, next_at, pay_url, livemode, read_at)
    values (p_subscription, p_org, v_price.plan, v_price.period, p_status, p_period_end, p_cancels_at, v_next.plan,
      v_next.period, case when v_next.plan is not null then p_next_at end, p_pay_url, p_livemode, p_read_at)
    on conflict (stripe_subscription_id) do update set plan = excluded.plan, period = excluded.period,
      status = excluded.status, current_period_end = excluded.current_period_end, cancels_at = excluded.cancels_at,
      next_plan = excluded.next_plan, next_period = excluded.next_period, next_at = excluded.next_at,
      pay_url = excluded.pay_url,
      read_at = excluded.read_at;
  exception when unique_violation then
    return 'second:' || (select stripe_subscription_id from app.plan_subscriptions where organisation_id = p_org
      and status not in ('canceled', 'incomplete', 'incomplete_expired') and stripe_subscription_id <> p_subscription);
  end;
  -- While Stripe is still trying to collect a renewal (past_due) the plan stays.
  select plan into v_plan from app.plan_subscriptions
   where organisation_id = p_org and status in ('active', 'trialing', 'past_due');
  select plan into v_before from app.organisation_plans where organisation_id = p_org;
  if v_plan is not null then
    insert into app.organisation_plans (organisation_id, plan, source) values (p_org, v_plan, 'subscription')
    on conflict (organisation_id) do update set plan = excluded.plan, source = 'subscription', updated_at = now();
  else
    delete from app.organisation_plans where organisation_id = p_org and source = 'subscription';
    select plan into v_plan from app.organisation_plans where organisation_id = p_org;
  end if;
  if v_plan is distinct from v_before then
    perform app.audit(p_org, null, 'system', 'billing.product_plan_changed', 'organisations', p_org::text,
      jsonb_build_object('from', coalesce(v_before, 'free'), 'to', coalesce(v_plan, 'free'), 'subscription', p_subscription));
  end if;
  return 'synced';
end;
$$;

/** One paid invoice, also of a subscription that needs a person: the money was taken. Again: changes nothing. */
create function public.record_plan_payment(
  p_org uuid, p_invoice text, p_subscription text, p_price text, p_amount integer, p_currency text, p_payment_intent text, p_tax jsonb,
  p_livemode boolean, p_paid_at timestamptz) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into app.plan_payments (stripe_invoice_id, organisation_id, stripe_subscription_id, plan, period, amount_minor,
    currency, payment_intent, tax, livemode, paid_at)
  values (p_invoice, p_org, p_subscription, (select plan from app.plan_prices where stripe_price_id = p_price),
    (select period from app.plan_prices where stripe_price_id = p_price), p_amount, p_currency, p_payment_intent,
    coalesce(p_tax, '{}'), p_livemode, p_paid_at)
  on conflict (stripe_invoice_id) do nothing;
end;
$$;

/** Does this subscription or payment belong to these plans? Sends a Stripe event to the right code. */
create function public.is_product_plan_object(p_subscription text, p_payment_intent text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from app.plan_subscriptions where stripe_subscription_id = p_subscription)
      or exists (select 1 from app.plan_payments where payment_intent = p_payment_intent);
$$;

/** A refund or dispute of such a payment: recorded only. The plan follows the subscription. Null: not one of ours. */
create function public.record_plan_payment_event(p_payment_intent text, p_refunded integer, p_disputed boolean)
returns uuid
language sql volatile security definer set search_path = ''
as $$
  update app.plan_payments set refunded_minor = greatest(refunded_minor, coalesce(p_refunded, 0)),
         disputed = coalesce(p_disputed, disputed)
   where payment_intent = p_payment_intent returning organisation_id;
$$;

/** For the billing page. Members see the plan; payments only owners and administrators. */
create function public.product_plan_overview(p_org uuid, p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  return jsonb_build_object(
    'subscription', (select jsonb_build_object('id', stripe_subscription_id, 'plan', plan, 'period', period,
         'status', status, 'period_end', current_period_end, 'cancels_at', cancels_at, 'next_plan', next_plan,
         'next_period', next_period, 'next_at', next_at, 'pay_url', pay_url)
       from app.plan_subscriptions
      where organisation_id = p_org and status not in ('canceled', 'incomplete', 'incomplete_expired')),
    'prices', (select coalesce(jsonb_object_agg(plan || '_' || period, stripe_price_id), '{}') from app.plan_prices
                where stripe_price_id is not null),
    'payments', case when app.member_role(p_org, p_actor) >= 'admin' then (select coalesce(jsonb_agg(jsonb_build_object('id', stripe_invoice_id,
         'plan', plan, 'period', period, 'amount', amount_minor, 'refunded', refunded_minor, 'disputed', disputed,
         'paid_at', paid_at) order by paid_at desc), '[]')
       from (select * from app.plan_payments where organisation_id = p_org order by paid_at desc limit 50) x) end);
end;
$$;

/** For the daily check: the subscriptions that are not ended, page by page. */
create function public.product_plan_subscriptions(p_after text, p_limit integer) returns setof text
language sql stable security definer set search_path = ''
as $$
  select stripe_subscription_id from app.plan_subscriptions
   where status not in ('canceled', 'incomplete_expired') and (p_after is null or stripe_subscription_id > p_after)
   order by 1 limit least(p_limit, 500);
$$;

revoke all on function
  public.product_plans_on(), public.link_plan_price(text, text, text, integer),
  public.lock_product_plan(uuid, uuid), public.unlock_product_plan(uuid, uuid),
  public.sync_plan_subscription(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, text, boolean, timestamptz),
  public.record_plan_payment(uuid, text, text, text, integer, text, text, jsonb, boolean, timestamptz),
  public.is_product_plan_object(text, text), public.record_plan_payment_event(text, integer, boolean),
  public.product_plan_overview(uuid, uuid),
  public.product_plan_subscriptions(text, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  public.product_plans_on(), public.link_plan_price(text, text, text, integer),
  public.lock_product_plan(uuid, uuid), public.unlock_product_plan(uuid, uuid),
  public.sync_plan_subscription(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, text, boolean, timestamptz),
  public.record_plan_payment(uuid, text, text, text, integer, text, text, jsonb, boolean, timestamptz),
  public.is_product_plan_object(text, text), public.record_plan_payment_event(text, integer, boolean),
  public.product_plan_overview(uuid, uuid),
  public.product_plan_subscriptions(text, integer)
  to service_role;
