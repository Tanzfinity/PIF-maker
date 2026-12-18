-- Rollback of 20261218003850_invoice_read_context.sql (Stage 7.4b performance correction).
-- docs/reviews/milestone-7-stage-4b-performance-correction-specification.md §F.2.
--
-- APPLICATION FIRST: deploy the application version that makes the separate reads again (no call
-- to subscription_observation_context or invoice_classification_context) before running this.
-- With the newer application still deployed, webhooks would answer 500 (Stripe retries); nothing is
-- recorded or lost. The functions hold no state, so dropping them loses nothing.
--
-- Refuses (M7_4B_PERF_ROLLBACK_CHECK_FAILED) and changes nothing if either function is missing or
-- the 3800 objects are already gone. Drops only the two exact signatures (no IF EXISTS, no CASCADE).
-- One transaction (the CLI's implicit transaction when applied as a migration; wrap it in
-- BEGIN/COMMIT when run with psql).

do $$
begin
  if exists (select 1 from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('record_subscription_invoice_paid', 'record_subscription_invoice_failed')) then
    raise exception 'M7_4B_PERF_ROLLBACK_CHECK_FAILED: roll back 20261218003860 first (O-1 invoice write functions exist)';
  end if;
  if to_regprocedure('public.subscription_observation_context(uuid, text, text)') is null
     or to_regprocedure('public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)') is null then
    raise exception 'M7_4B_PERF_ROLLBACK_CHECK_FAILED: the 3850 read-context functions are not both present';
  end if;
  if to_regprocedure('public.subscription_terms_for_invoice(uuid, text, timestamptz)') is null
     or to_regclass('public.plan_change_requests') is null then
    raise exception 'M7_4B_PERF_ROLLBACK_CHECK_FAILED: the 3800 objects are missing; unexpected state';
  end if;
  perform set_config('pif.m3850_rb_defs', (
    select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
      from unnest(array[
        'public.product_for_stripe_price(text)',
        'public.live_subscription_conflict(uuid, text)',
        'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
        'app.subscription_terms_at(uuid, timestamptz)',
        'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
      ]) f), false);
end $$;

drop function public.subscription_observation_context(uuid, text, text);
drop function public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz);

do $$
begin
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname in ('subscription_observation_context', 'invoice_classification_context')) then
    raise exception 'M7_4B_PERF_ROLLBACK_POSTCONDITION: a read-context function remains';
  end if;
  if (select string_agg(md5(pg_get_functiondef(f::regprocedure)), ',' order by f)
        from unnest(array[
          'public.product_for_stripe_price(text)',
          'public.live_subscription_conflict(uuid, text)',
          'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
          'app.subscription_terms_at(uuid, timestamptz)',
          'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)'
        ]) f) is distinct from current_setting('pif.m3850_rb_defs', true) then
    raise exception 'M7_4B_PERF_ROLLBACK_POSTCONDITION: an existing function changed';
  end if;
  if exists (select 1 from app.feature_flags
              where key in ('plan_changes', 'credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4B_PERF_ROLLBACK_POSTCONDITION: plan_changes, credit_rollover and signup_credits must be off';
  end if;
end $$;
