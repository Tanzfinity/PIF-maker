-- Milestone 7, Stage 7.3b: commercial catalogue (owner decisions D61, D64-A, D64-B, D64-C).
-- docs/reviews/milestone-7-stage-3b-commercial-decision-assessment.md §11 and
-- docs/reviews/milestone-7-stage-3b-implementation-report.md.
--
--   * D64-A: four monthly subscription tiers, approved for Stripe TEST-MODE implementation only:
--       plan_starter £5.00 / 5 credits, plan_basic £7.00 / 10, plan_professional £10.00 / 20,
--       plan_business £14.00 / 40. Same features; they differ only by credits per period.
--       "Free" is not a product: it has no Stripe subscription and no credit_products row.
--   * D64-B: no annual tier. Enforced here: no product with interval 'year' may be sellable.
--   * D61: plan_monthly (£2) and plan_annual (£18) are retired from new sales: sellable = false,
--     active = true. Recognition (public.product_for_stripe_price, keyed on active only) is
--     unchanged, so existing subscribers, renewals, invoices, refunds, disputes and reconciliation
--     keep working. No subscriber is migrated, repriced or cancelled.
--   * D64-C: credit packs unchanged.
--
-- Credits per period come from credit_products.credits through public.sync_subscription into
-- subscriptions.credits_per_period (0600); allowances use that column. No credit function, lot
-- trigger, ledger, reservation, refund, dispute or reconciliation object is changed, and neither
-- switch (credit_rollover, signup_credits) is touched. One transaction (the CLI's implicit
-- transaction).

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  -- Inside a DO block: the CLI sends no explicit BEGIN, and a bare LOCK TABLE is refused there.
  -- SHARE ROW EXCLUSIVE conflicts with the FOR SHARE read in record_checkout_session, so a
  -- checkout in flight either commits first or sees the retirement and is refused.
  lock table public.credit_products in share row exclusive mode;
  if (select count(*) from public.credit_products
       where key in ('plan_monthly', 'plan_annual') and active) <> 2 then
    raise exception 'M7_3B_PRECONDITION: the legacy plans must exist and be active';
  end if;
  if exists (select 1 from public.credit_products
              where key in ('plan_starter', 'plan_basic', 'plan_professional', 'plan_business')) then
    raise exception 'M7_3B_PRECONDITION: a tier key already exists';
  end if;
end $$;

-- 1. Catalogue audit. Every addition, deletion and change to a product's offer, recognition or
--    commercial terms is recorded (Stripe price linking is already audited by sync_stripe_prices
--    as billing.price_linked and is not repeated here).
create function app.credit_products_audit() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_action text;
begin
  if tg_op = 'INSERT' then
    perform app.audit(null, null, 'system', 'billing.product_added', 'credit_products', new.key,
      jsonb_build_object('kind', new.kind, 'credits', new.credits, 'amount_minor', new.amount_minor,
                         'currency', new.currency, 'interval', new.interval,
                         'active', new.active, 'sellable', new.sellable));
    return new;
  elsif tg_op = 'DELETE' then
    perform app.audit(null, null, 'system', 'billing.product_deleted', 'credit_products', old.key,
      jsonb_build_object('active', old.active, 'sellable', old.sellable));
    return old;
  end if;
  if new.sellable is distinct from old.sellable or new.active is distinct from old.active then
    v_action := case
      when old.sellable and not new.sellable then 'billing.product_retired'
      when not old.sellable and new.sellable then 'billing.product_offered'
      else 'billing.product_recognition_changed' end;
    perform app.audit(null, null, 'system', v_action, 'credit_products', new.key,
      jsonb_build_object('active', jsonb_build_array(old.active, new.active),
                         'sellable', jsonb_build_array(old.sellable, new.sellable)));
  end if;
  return new;
end;
$$;
revoke all on function app.credit_products_audit() from public, anon, authenticated;

create trigger credit_products_audit after insert or update or delete on public.credit_products
  for each row execute function app.credit_products_audit();

-- 2. A product's commercial terms are fixed once it exists: invoices, refunds and reconciliation
--    of existing subscribers compare against them. A different price or allowance is a new product
--    (new key), never an edit. Offer (sellable), recognition (active) and the Stripe link stay
--    changeable through their own reviewed paths.
create function app.credit_products_terms_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.key is distinct from old.key or new.kind is distinct from old.kind
     or new.credits is distinct from old.credits or new.amount_minor is distinct from old.amount_minor
     or new.currency is distinct from old.currency or new.interval is distinct from old.interval
     or new.tax_behavior is distinct from old.tax_behavior then
    raise exception 'IMMUTABLE: the commercial terms of product % cannot change; add a new product', old.key
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function app.credit_products_terms_guard() from public, anon, authenticated;

create trigger credit_products_terms_guard before update on public.credit_products
  for each row execute function app.credit_products_terms_guard();

-- 3. D64-A tiers (reference data; Stripe price IDs are linked by sync_stripe_prices).
insert into public.credit_products (key, kind, credits, amount_minor, currency, interval, active, sellable) values
  ('plan_starter',      'subscription',  5,  500, 'GBP', 'month', true, true),
  ('plan_basic',        'subscription', 10,  700, 'GBP', 'month', true, true),
  ('plan_professional', 'subscription', 20, 1000, 'GBP', 'month', true, true),
  ('plan_business',     'subscription', 40, 1400, 'GBP', 'month', true, true);

-- 4. D61: retire the legacy plans from new sales; keep them recognised.
update public.credit_products set sellable = false where key in ('plan_monthly', 'plan_annual');

-- 5. D64-B: no annual product may be offered. Legacy plan_annual stays recognised (active) but can
--    never be sellable while this constraint exists; an annual offer needs an owner decision and a
--    migration.
alter table public.credit_products
  add constraint credit_products_no_annual_offer check (not sellable or interval is distinct from 'year');

-- 6. Postconditions.
do $$
declare v_offered text;
begin
  select string_agg(key || ':' || credits || ':' || amount_minor || ':' || coalesce(interval::text, '-'),
                    ',' order by kind, amount_minor)
    into v_offered from public.credit_products where active and sellable;
  if v_offered is distinct from
     'plan_starter:5:500:month,plan_basic:10:700:month,plan_professional:20:1000:month,plan_business:40:1400:month,'
     'credits_1:1:129:-,credits_5:5:645:-,credits_10:10:1290:-,credits_25:25:3225:-' then
    raise exception 'M7_3B_POSTCONDITION: unexpected offered catalogue: %', v_offered;
  end if;
  if (select count(*) from public.credit_products
       where key in ('plan_monthly', 'plan_annual') and active and not sellable) <> 2 then
    raise exception 'M7_3B_POSTCONDITION: the legacy plans must be recognised and not offered';
  end if;
  if exists (select 1 from public.credit_products where kind = 'subscription' and sellable and interval <> 'month') then
    raise exception 'M7_3B_POSTCONDITION: an offered plan is not monthly';
  end if;
  if position('sellable' in pg_get_functiondef('public.product_for_stripe_price(text)'::regprocedure)) > 0 then
    raise exception 'M7_3B_POSTCONDITION: recognition must stay keyed on active only';
  end if;
  if exists (select 1 from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_3B_POSTCONDITION: a credit switch is on';
  end if;
  if has_function_privilege('authenticated', 'app.credit_products_audit()', 'execute')
     or has_function_privilege('authenticated', 'app.credit_products_terms_guard()', 'execute') then
    raise exception 'M7_3B_POSTCONDITION: customer roles can execute a catalogue trigger function';
  end if;
end $$;
