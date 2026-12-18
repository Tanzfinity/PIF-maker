-- Rollback of 20261218003860_invoice_write_classification.sql (Stage 7.4b, Option O-1).
-- docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-specification.md §11.2.
--
-- APPLICATION FIRST: deploy the application version that calls invoice_classification_context and
-- the existing write functions separately (3850, f9af4cf) before running this. With the O-1
-- application still deployed, invoice webhooks would answer 500 (Stripe retries); nothing is
-- recorded or lost. The functions hold no state, so dropping them loses nothing.
--
-- Refuses (M7_4B_O1_ROLLBACK_CHECK_FAILED) and changes nothing unless all five functions and the
-- 3800 and 3850 objects exist. Drops only the five exact signatures (no IF EXISTS, no CASCADE).
-- One transaction (the CLI's implicit transaction when applied as a migration; wrap it in
-- BEGIN/COMMIT when run with psql).

do $$
begin
  if to_regprocedure('public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)') is null
     or to_regprocedure('public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)') is null
     or to_regprocedure('app.subscription_invoice_context(uuid, text, jsonb, jsonb)') is null
     or to_regprocedure('app.classify_subscription_invoice(jsonb, jsonb, jsonb, boolean, text)') is null
     or to_regprocedure('app.billed_product_key(jsonb)') is null then
    raise exception 'M7_4B_O1_ROLLBACK_CHECK_FAILED: the five O-1 functions are not all present';
  end if;
  if to_regprocedure('public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)') is null
     or to_regprocedure('public.subscription_terms_for_invoice(uuid, text, timestamptz)') is null
     or to_regclass('public.plan_change_requests') is null
     or to_regprocedure('public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)') is null
     or to_regprocedure('public.subscription_observation_context(uuid, text, text)') is null then
    raise exception 'M7_4B_O1_ROLLBACK_CHECK_FAILED: the 3800 or 3850 objects are missing; unexpected state';
  end if;
  perform set_config('pif.m3860_rb_defs', (
    select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
      from unnest(array[
        'public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)',
        'public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)',
        'public.record_payment_failed(uuid, text, text, jsonb, text)',
        'public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)',
        'public.subscription_observation_context(uuid, text, text)',
        'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
        'public.product_for_stripe_price(text)',
        'app.subscription_terms(public.subscriptions, public.credit_products)',
        'app.subscription_change_pending(uuid)',
        'app.subscription_terms_at(uuid, timestamptz)',
        'app.lock_balance(uuid)',
        'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
      ]) f), false);
end $$;

drop function public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text);
drop function public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb);
drop function app.subscription_invoice_context(uuid, text, jsonb, jsonb);
drop function app.classify_subscription_invoice(jsonb, jsonb, jsonb, boolean, text);
drop function app.billed_product_key(jsonb);

do $$
begin
  if exists (select 1 from pg_proc p
              where (p.pronamespace = 'public'::regnamespace
                     and p.proname in ('record_subscription_invoice_paid', 'record_subscription_invoice_failed'))
                 or (p.pronamespace = 'app'::regnamespace
                     and p.proname in ('subscription_invoice_context', 'classify_subscription_invoice',
                                       'billed_product_key'))) then
    raise exception 'M7_4B_O1_ROLLBACK_POSTCONDITION: an O-1 function remains';
  end if;
  if (select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
        from unnest(array[
          'public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)',
          'public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)',
          'public.record_payment_failed(uuid, text, text, jsonb, text)',
          'public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)',
          'public.subscription_observation_context(uuid, text, text)',
          'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
          'public.product_for_stripe_price(text)',
          'app.subscription_terms(public.subscriptions, public.credit_products)',
          'app.subscription_change_pending(uuid)',
          'app.subscription_terms_at(uuid, timestamptz)',
          'app.lock_balance(uuid)',
          'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
        ]) f) is distinct from current_setting('pif.m3860_rb_defs', true) then
    raise exception 'M7_4B_O1_ROLLBACK_POSTCONDITION: an existing function changed';
  end if;
  if exists (select 1 from app.feature_flags
              where key in ('plan_changes', 'credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4B_O1_ROLLBACK_POSTCONDITION: plan_changes, credit_rollover and signup_credits must be off';
  end if;
end $$;
