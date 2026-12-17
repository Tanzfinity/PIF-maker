-- Rollback of 20261217003600_price_link_guard.sql (Stage 7.3c).
--
-- Drops the price-link guard trigger and its function. No data is read or written: no catalogue,
-- Stripe link, subscription, payment, checkout, ledger, credit or audit row is touched. After the
-- rollback, public.sync_stripe_prices can again replace the Stripe price of a product that billing
-- records depend on (audit finding F2), so roll back only together with 3500 before any sale, or
-- re-apply promptly. One transaction (the CLI's implicit transaction when applied as a migration;
-- wrap it in BEGIN/COMMIT when run with psql).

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
