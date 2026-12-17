-- Rollback of 20261217003400_catalogue_offered.sql (Stage 7.3a).
--
-- PRE-RETIREMENT ROLLBACK ONLY. It refuses (M7_3A_ROLLBACK_CHECK_FAILED), changing nothing, if any
-- product is not sellable: dropping the column would silently offer a retired product again. After a
-- retirement, recovery is a forward migration approved by the owner.
--
-- It restores the exact 1700 definition of public.record_checkout_session (privileges are kept by
-- CREATE OR REPLACE), then drops public.product_offered, the constraint and the column. No billing,
-- payment, subscription, checkout, ledger or credit row is touched. One transaction (the CLI's
-- implicit transaction when applied as a migration; wrap it in BEGIN/COMMIT when run with psql).

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  -- Inside a DO block: the CLI sends no explicit BEGIN, and a bare LOCK TABLE is refused there.
  lock table public.credit_products in share row exclusive mode;
  if exists (select 1 from public.credit_products where not sellable) then
    raise exception 'M7_3A_ROLLBACK_CHECK_FAILED: a product is not sellable; rollback would re-offer it';
  end if;
end $$;

-- Exact definition from 20261215001700_billing_stripe.sql.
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

drop function public.product_offered(text);
alter table public.credit_products drop constraint credit_products_sellable_requires_active;
alter table public.credit_products drop column sellable;
