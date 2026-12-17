-- Local development and test seed only. Never run against production.
-- Prices mirror lib/payments/pricing.ts defaults (integer minor units, GBP, tax-inclusive).
-- Stripe price IDs are configured per environment and stay null locally. The migrations already
-- insert every product (1700, and 3500 for the Stage 7.3b tiers); this seed then changes nothing.
-- The offer flag is stated explicitly: since migration 3500 the legacy plans are not sellable, and
-- credit_products_no_annual_offer is checked before ON CONFLICT applies, so a default
-- (sellable = true) annual row would be refused.
insert into public.credit_products (key, kind, credits, amount_minor, currency, interval, sellable) values
  ('plan_starter', 'subscription', 5, 500, 'GBP', 'month', true),
  ('plan_basic', 'subscription', 10, 700, 'GBP', 'month', true),
  ('plan_professional', 'subscription', 20, 1000, 'GBP', 'month', true),
  ('plan_business', 'subscription', 40, 1400, 'GBP', 'month', true),
  ('plan_monthly', 'subscription', 5, 200, 'GBP', 'month', false),
  ('plan_annual', 'subscription', 5, 1800, 'GBP', 'year', false),
  ('credits_1', 'credit_pack', 1, 129, 'GBP', null, true),
  ('credits_5', 'credit_pack', 5, 645, 'GBP', null, true),
  ('credits_10', 'credit_pack', 10, 1290, 'GBP', null, true),
  ('credits_25', 'credit_pack', 25, 3225, 'GBP', null, true)
on conflict (key) do nothing;
