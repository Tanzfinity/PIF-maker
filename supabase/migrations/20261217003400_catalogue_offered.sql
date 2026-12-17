-- Milestone 7, Stage 7.3a: "offered" versus "recognised" products (catalogue mechanism only).
-- docs/reviews/milestone-7-stage-3-assessment.md §4–§5 and
-- docs/reviews/milestone-7-stage-3a-implementation-report.md.
--
--   active   = recognised: webhooks, invoices, payments, refunds, disputes and reconciliation keep
--              mapping the product's Stripe price (public.product_for_stripe_price, unchanged).
--   sellable = offered: a NEW checkout may be started for it.
--
-- Invariant: sellable implies active. Every existing product stays sellable (default true), so
-- nothing changes commercially; no product is retired by this migration (D61 and D64 are not
-- decided). No credit function, lot trigger, ledger, reservation, refund, dispute or reconciliation
-- object is changed. One transaction (the CLI's implicit transaction).

-- 1. The flag and the invariant. A constant default is a metadata-only change.
alter table public.credit_products add column sellable boolean not null default true;
alter table public.credit_products
  add constraint credit_products_sellable_requires_active check (not sellable or active);
comment on column public.credit_products.sellable is
  'Offered: a new checkout may be started for this product. Independent of recognition: active '
  'products keep being recognised by webhooks and reconciliation when not sellable. sellable implies '
  'active (credit_products_sellable_requires_active). Stage 7.3a.';

-- 2. Application pre-check, before any Stripe call (lib/payments/checkout.ts).
create function public.product_offered(p_key text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.credit_products where key = p_key and active and sellable);
$$;
revoke all on function public.product_offered(text) from public, anon, authenticated;
grant execute on function public.product_offered(text) to service_role;

-- 3. Authoritative check when a checkout session is recorded. Identical to the 1700 definition
--    except for the block marked Stage 7.3a. The product row is read FOR SHARE, so a concurrent
--    retirement (an UPDATE of the row) waits until this session is recorded, or this call sees the
--    retirement and refuses. A session that is already recorded (a replayed idempotent request)
--    is not re-checked: it keeps the existing duplicate behaviour, so a customer who already holds
--    the checkout link is not affected by a later retirement (the webhook flags it instead).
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
  -- Stage 7.3a: only an active and sellable product may start a new checkout.
  if not exists (select 1 from public.checkout_sessions where stripe_checkout_session_id = p_session)
     and not exists (select 1 from public.credit_products
                      where key = p_product_key and active and sellable for share) then
    raise exception 'PRODUCT_UNAVAILABLE: %', p_product_key using errcode = 'P0001';
  end if;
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

-- 4. Postconditions.
do $$
begin
  if exists (select 1 from public.credit_products where not sellable) then
    raise exception 'M7_3A_POSTCONDITION: a product is not sellable after migration';
  end if;
  if has_function_privilege('authenticated', 'public.product_offered(text)', 'execute')
     or has_function_privilege('anon', 'public.product_offered(text)', 'execute')
     or has_function_privilege('authenticated', 'public.record_checkout_session(uuid, uuid, text, text, text, boolean, timestamptz)', 'execute') then
    raise exception 'M7_3A_POSTCONDITION: customer roles can execute a service-only function';
  end if;
  if position('active' in pg_get_functiondef('public.product_for_stripe_price(text)'::regprocedure)) = 0
     or position('sellable' in pg_get_functiondef('public.product_for_stripe_price(text)'::regprocedure)) > 0 then
    raise exception 'M7_3A_POSTCONDITION: recognition must stay keyed on active only';
  end if;
end $$;
