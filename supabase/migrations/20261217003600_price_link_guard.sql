-- Milestone 7, Stage 7.3c: Stripe price-link guard (audit finding F2).
-- docs/reviews/milestone-7-stage-3c-implementation-report.md.
--
-- public.sync_stripe_prices (1700) overwrites credit_products.stripe_price_id whenever a different
-- price is configured, and public.product_for_stripe_price recognises only the current price. A
-- subscriber still billed on the previous price would then no longer be recognised: renewals would
-- be sent to review without credits, and a pack checkout opened on the previous price would grant
-- nothing. Stripe subscriptions keep their price, so the product's price may not move once billing
-- records depend on it.
--
-- This migration adds one BEFORE UPDATE trigger. It refuses (PRICE_LINKED) a change of
-- stripe_price_id or stripe_livemode, including a change to null, when the product already has a
-- price and is referenced by a checkout session, subscription or payment (the same test as the
-- 3500 rollback guard). Still allowed: the first link (null to a price), an identical mapping
-- (sync_stripe_prices updates no row, so nothing fires) and a correction on a product no billing
-- record references. A product that needs a different Stripe price after its first sale is a new
-- product (new key), as for its commercial terms (3500).
--
-- No existing function is replaced. No catalogue value, Stripe object, credit function, ledger,
-- refund, dispute or reconciliation object is changed, and neither switch (credit_rollover,
-- signup_credits) is touched. One transaction (the CLI's implicit transaction).
--
-- Concurrency: sync_stripe_prices locks the product row FOR UPDATE and record_checkout_session
-- (3400) reads it FOR SHARE, so a re-link and a new checkout are serialised and the guard sees a
-- checkout session committed before it.

do $$
begin
  if to_regprocedure('app.credit_products_terms_guard()') is null
     or to_regprocedure('public.sync_stripe_prices(jsonb)') is null
     or to_regprocedure('public.product_for_stripe_price(text)') is null then
    raise exception 'M7_3C_PRECONDITION: migrations 1700 and 3500 must be applied';
  end if;
  if to_regprocedure('app.credit_products_price_guard()') is not null then
    raise exception 'M7_3C_PRECONDITION: the price-link guard already exists';
  end if;
end $$;

-- Security definer: the references are read whatever role performs the update (RLS does not hide
-- another organisation's billing records from the check).
create function app.credit_products_price_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.stripe_price_id is not null
     and (new.stripe_price_id is distinct from old.stripe_price_id
          or new.stripe_livemode is distinct from old.stripe_livemode)
     and (exists (select 1 from public.checkout_sessions c where c.product_key = old.key)
          or exists (select 1 from public.subscriptions s where s.credit_product_id = old.id)
          or exists (select 1 from public.payments y where y.credit_product_id = old.id)) then
    raise exception 'PRICE_LINKED: product % is linked to Stripe price % and is referenced by billing records; add a new product',
      old.key, old.stripe_price_id
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function app.credit_products_price_guard() from public, anon, authenticated;

create trigger credit_products_price_guard
  before update of stripe_price_id, stripe_livemode on public.credit_products
  for each row execute function app.credit_products_price_guard();

-- Postconditions.
do $$
begin
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.credit_products'::regclass
                    and tgname = 'credit_products_price_guard' and tgenabled = 'O') then
    raise exception 'M7_3C_POSTCONDITION: the price-link guard trigger is missing or disabled';
  end if;
  if has_function_privilege('authenticated', 'app.credit_products_price_guard()', 'execute')
     or has_function_privilege('anon', 'app.credit_products_price_guard()', 'execute') then
    raise exception 'M7_3C_POSTCONDITION: customer roles can execute the price-link guard';
  end if;
  if position('sellable' in pg_get_functiondef('public.product_for_stripe_price(text)'::regprocedure)) > 0 then
    raise exception 'M7_3C_POSTCONDITION: recognition must stay keyed on active only';
  end if;
  if exists (select 1 from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_3C_POSTCONDITION: a credit switch is on';
  end if;
end $$;
