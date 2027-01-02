-- Development rollback of 20270102004010. Refuses while a subscription or payment of these plans is stored.
do $$
begin
  if exists (select 1 from app.plan_subscriptions) or exists (select 1 from app.plan_payments) then
    raise exception 'M4010_ROLLBACK: plan subscriptions or payments exist';
  end if;
end $$;
drop function public.lock_product_plan(uuid, uuid), public.unlock_product_plan(uuid, uuid),
  public.is_product_plan_object(text, text), public.product_plan_subscriptions(text, integer), public.product_plan_overview(uuid, uuid),
  public.record_plan_payment_event(text, integer, boolean),
  public.record_plan_payment(uuid, text, text, text, integer, text, text, jsonb, boolean, timestamptz),
  public.sync_plan_subscription(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, text, boolean, timestamptz),
  public.link_plan_price(text, text, text, integer), public.product_plans_on();
alter table app.organisation_plans drop column source;
drop table app.plan_locks, app.plan_payments, app.plan_subscriptions, app.plan_prices;
