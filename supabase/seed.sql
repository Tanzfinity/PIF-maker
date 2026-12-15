-- Local development and test seed only. Never run against production.
-- Prices mirror lib/payments/pricing.ts defaults (integer minor units, GBP, tax-inclusive).
-- Stripe price IDs are configured per environment and stay null locally.
insert into public.credit_products (key, kind, credits, amount_minor, currency, interval) values
  ('plan_monthly', 'subscription', 5, 200, 'GBP', 'month'),
  ('plan_annual', 'subscription', 5, 1800, 'GBP', 'year'),
  ('credits_1', 'credit_pack', 1, 129, 'GBP', null),
  ('credits_5', 'credit_pack', 5, 645, 'GBP', null),
  ('credits_10', 'credit_pack', 10, 1290, 'GBP', null),
  ('credits_25', 'credit_pack', 25, 3225, 'GBP', null)
on conflict (key) do nothing;
