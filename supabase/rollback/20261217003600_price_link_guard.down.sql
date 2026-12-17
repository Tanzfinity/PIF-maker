-- Rollback of 20261217003600_price_link_guard.sql (Stage 7.3c).
--
-- PRE-SALE ROLLBACK ONLY. Without the guard, public.sync_stripe_prices can again replace the Stripe
-- price of a product that billing records depend on (audit finding F2), orphaning its subscribers.
-- So this rollback refuses (M7_3C_ROLLBACK_CHECK_FAILED), before dropping anything, if any product
-- with a Stripe price is referenced by a checkout session, subscription or payment. After the first
-- such reference the guard stays; a change to it needs an owner-approved forward migration.
--
-- Otherwise it drops the price-link guard trigger and its function. No data is read beyond the
-- check, and none is written: no catalogue, Stripe link, subscription, payment, checkout, ledger,
-- credit or audit row is touched. One transaction (the CLI's implicit transaction when applied as a
-- migration; wrap it in BEGIN/COMMIT when run with psql).

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  -- SHARE ROW EXCLUSIVE conflicts with the FOR SHARE read in record_checkout_session (3400), so no
  -- checkout session can be recorded for a product between this check and the drop.
  lock table public.credit_products in share row exclusive mode;
  if exists (
       select 1 from public.credit_products p
        where p.stripe_price_id is not null
          and (exists (select 1 from public.checkout_sessions c where c.product_key = p.key)
               or exists (select 1 from public.subscriptions s where s.credit_product_id = p.id)
               or exists (select 1 from public.payments y where y.credit_product_id = p.id))) then
    raise exception 'M7_3C_ROLLBACK_CHECK_FAILED: a product linked to a Stripe price is referenced by billing records; the price-link guard must stay';
  end if;
end $$;

drop trigger credit_products_price_guard on public.credit_products;
drop function app.credit_products_price_guard();

do $$
begin
  if to_regprocedure('app.credit_products_price_guard()') is not null
     or exists (select 1 from pg_trigger
                 where tgrelid = 'public.credit_products'::regclass
                   and tgname = 'credit_products_price_guard') then
    raise exception 'M7_3C_ROLLBACK_POSTCONDITION: the price-link guard remains';
  end if;
end $$;
