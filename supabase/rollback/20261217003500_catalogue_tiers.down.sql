-- Rollback of 20261217003500_catalogue_tiers.sql (Stage 7.3b).
--
-- PRE-SALE ROLLBACK ONLY. It refuses (M7_3B_ROLLBACK_CHECK_FAILED), changing nothing, if any tier
-- product is referenced by a checkout session, subscription or payment, or has been linked to a
-- Stripe price: deleting it would destroy or orphan billing history. After the first tier sale the
-- tiers are retired forward instead (sellable = false, active = true, an audited update), and the
-- legacy plans are re-offered by an owner-approved forward migration.
--
-- Otherwise it deletes the four unreferenced tier rows (each deletion is audited by the trigger
-- before the trigger is dropped), re-offers plan_monthly and plan_annual (sellable = true, as after
-- 3400), and drops the no-annual-offer constraint, the terms guard and the audit trigger. Audit
-- rows written while 3500 was applied are kept. No subscription, payment, checkout, ledger or
-- credit row is touched. One transaction (the CLI's implicit transaction when applied as a
-- migration; wrap it in BEGIN/COMMIT when run with psql).

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  lock table public.credit_products in share row exclusive mode;
  if exists (
       select 1 from public.credit_products p
        where p.key in ('plan_starter', 'plan_basic', 'plan_professional', 'plan_business')
          and (p.stripe_price_id is not null
               or exists (select 1 from public.checkout_sessions c where c.product_key = p.key)
               or exists (select 1 from public.subscriptions s where s.credit_product_id = p.id)
               or exists (select 1 from public.payments y where y.credit_product_id = p.id))) then
    raise exception 'M7_3B_ROLLBACK_CHECK_FAILED: a tier product is linked to Stripe or referenced by billing records; retire it forward instead';
  end if;
  if (select count(*) from public.credit_products
       where key in ('plan_monthly', 'plan_annual') and active) <> 2 then
    raise exception 'M7_3B_ROLLBACK_CHECK_FAILED: the legacy plans are not both active';
  end if;
end $$;

delete from public.credit_products
 where key in ('plan_starter', 'plan_basic', 'plan_professional', 'plan_business');

alter table public.credit_products drop constraint credit_products_no_annual_offer;

update public.credit_products set sellable = true where key in ('plan_monthly', 'plan_annual');

drop trigger credit_products_terms_guard on public.credit_products;
drop function app.credit_products_terms_guard();
drop trigger credit_products_audit on public.credit_products;
drop function app.credit_products_audit();

do $$
begin
  if exists (select 1 from public.credit_products
              where key in ('plan_starter', 'plan_basic', 'plan_professional', 'plan_business'))
     or (select count(*) from public.credit_products
          where key in ('plan_monthly', 'plan_annual') and active and sellable) <> 2 then
    raise exception 'M7_3B_ROLLBACK_POSTCONDITION: tiers remain or the legacy plans are not offered';
  end if;
end $$;
