-- Rollback of 20261217003700_subscription_change_safety.sql (Stage 7.4a).
--
-- PRE-USE ROLLBACK ONLY. Without Stage 7.4a, a Stripe event again overwrites the stored anchor,
-- plan, interval and credits of a subscription, and refunds or disputes of prorated invoices again
-- void allowances paid by other invoices (findings C1-C6). Once the change history or a
-- non-standard payment exists, removing it would lose billing evidence (no irreversible deletion).
-- So this rollback refuses (M7_4A_ROLLBACK_CHECK_FAILED), before changing anything, if any
-- subscription change, resolution or non-standard payment exists. After that, a change needs an
-- owner-approved forward migration.
--
-- Otherwise it restores the four extended functions to their previous bodies (0600, 1700, 1800,
-- byte for byte), drops the seven new functions, the two change tables and the two payments
-- columns. No other row is read beyond the check or written. One transaction (the CLI's implicit
-- transaction when applied as a migration; wrap it in BEGIN/COMMIT when run with psql).

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  -- Blocks subscription writes, new changes, resolutions and payments between the check and the drop.
  lock table public.subscriptions, public.payments, public.subscription_changes,
    public.subscription_change_resolutions in share row exclusive mode;
  if exists (select 1 from public.subscription_changes)
     or exists (select 1 from public.subscription_change_resolutions)
     or exists (select 1 from public.payments where billing_class <> 'regular' or non_standard_reason is not null) then
    raise exception 'M7_4A_ROLLBACK_CHECK_FAILED: subscription change history or non-standard payments exist; Stage 7.4a must stay';
  end if;
end $$;

create or replace function public.record_invoice_paid(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text,
  p_period_start timestamptz, p_period_end timestamptz, p_payment jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  v public.payments;
begin
  perform app.lock_balance(p_org);
  select * into s from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: subscription % not synced for organisation', p_stripe_subscription_id
      using errcode = 'P0002';
  end if;
  v := app.upsert_payment(p_org, 'subscription_invoice', 'paid', s.credit_product_id, s.id,
                          null, p_stripe_invoice_id, p_payment, p_period_start, p_period_end);
  if v.status in ('pending', 'failed') then
    -- A previously failed invoice that is now paid (e.g. after dunning).
    update public.payments set status = 'paid', paid_at = app.now(),
           amount_total_minor = coalesce((p_payment ->> 'amount_total_minor')::int, amount_total_minor)
     where id = v.id;
  end if;
  update public.subscriptions
     set paid_through = greatest(coalesce(paid_through, p_period_end), p_period_end)
   where id = s.id;
  perform app.ensure_allowance_locked(p_org);
  return public.ensure_current_allowance(p_org) || jsonb_build_object('payment_id', v.id);
end;
$$;

create or replace function public.void_allowance_for_refund(
  p_payment_id uuid, p_reason text, p_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  a public.subscription_allowances;
  v_voided integer := 0;
  v_unused integer;
begin
  select * into v from public.payments where id = p_payment_id;
  if not found or v.kind <> 'subscription_invoice' then
    raise exception 'NOT_FOUND: subscription invoice payment %', p_payment_id using errcode = 'P0002';
  end if;
  perform app.lock_balance(v.organisation_id);
  if exists (select 1 from public.audit_logs where action = 'credit.allowance_voided' and target_id = p_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  update public.subscriptions set paid_through = least(paid_through, greatest(app.now(), v.period_start))
   where id = v.subscription_id;
  for a in
    select * from public.subscription_allowances
     where subscription_id = v.subscription_id and status = 'active'
       and period_start >= v.period_start and period_start < v.period_end
     for update
  loop
    v_unused := app.allowance_available(a);
    if v_unused > 0 then
      perform app.write_ledger(v.organisation_id, null, 'subscription_expiry', 'subscription', -v_unused,
        v_unused, a.held, a.held, p_key || ':' || a.id, a.id, p_payment => v.id, p_reason => p_reason);
    end if;
    update public.subscription_allowances set expired = expired + v_unused, status = 'voided' where id = a.id;
    v_voided := v_voided + v_unused;
  end loop;
  update public.payments set status = 'refunded', amount_refunded_minor = amount_total_minor where id = v.id;
  perform app.refresh_allowance_cache(v.organisation_id);
  perform app.audit(v.organisation_id, null, 'stripe', 'credit.allowance_voided', 'payments', p_key,
    jsonb_build_object('payment_id', v.id, 'voided', v_voided, 'reason', p_reason));
  return jsonb_build_object('voided', v_voided, 'duplicate', false);
end;
$$;

create or replace function app.dispute_hold(p_payment uuid, p_dispute text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  b public.credit_balances;
  a public.subscription_allowances;
  v_unused integer;
  v_hold integer := 0;
  v_not_held integer := 0;
  v_u integer;
begin
  select * into v from public.payments where id = p_payment for update;
  if v.kind = 'credit_pack' then
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    v_unused := greatest(v.credits_granted - v.credits_clawed_back - v.refund_shortfall - v.credits_restricted, 0);
    v_hold := least(v_unused, b.purchased_available);
    v_not_held := v_unused - v_hold;
    if v_hold > 0 then
      update public.credit_balances
         set purchased_available = purchased_available - v_hold,
             purchased_restricted = purchased_restricted + v_hold
       where organisation_id = v.organisation_id;
      perform app.write_ledger(v.organisation_id, null, 'dispute_hold', 'purchased', -v_hold,
        b.purchased_available, b.purchased_held, b.purchased_held, 'dispute_hold:' || p_dispute || ':' || v.id,
        p_payment => v.id, p_stripe_object => p_dispute, p_reason => 'Payment dispute opened');
    end if;
  else
    for a in
      select * from public.subscription_allowances
       where subscription_id = v.subscription_id and status = 'active'
         and period_start >= v.period_start and period_start < v.period_end
       for update
    loop
      v_u := app.allowance_available(a);
      if v_u > 0 then
        update public.subscription_allowances set restricted = restricted + v_u where id = a.id;
        perform app.write_ledger(v.organisation_id, null, 'dispute_hold', 'subscription', -v_u,
          v_u, a.held, a.held, 'dispute_hold:' || p_dispute || ':' || a.id, a.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => 'Payment dispute opened');
        v_hold := v_hold + v_u;
      end if;
    end loop;
    perform app.refresh_allowance_cache(v.organisation_id);
  end if;
  update public.payments set credits_restricted = credits_restricted + v_hold where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe', 'credit.dispute_hold', 'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'held', v_hold, 'used_or_reserved_not_held', v_not_held));
  return jsonb_build_object('held', v_hold, 'not_held', v_not_held);
end;
$$;

create or replace function app.dispute_release(p_payment uuid, p_dispute text, p_remove boolean) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  b public.credit_balances;
  a public.subscription_allowances;
  n integer;
  v_released integer := 0;
  v_removed integer := 0;
  v_used integer := 0;
  v_key text := 'dispute_' || case when p_remove then 'lost' else 'won' end || ':' || p_dispute;
  v_reason text := case when p_remove then 'Payment dispute lost' else 'Payment dispute won' end;
begin
  select * into v from public.payments where id = p_payment for update;
  if v.kind = 'credit_pack' then
    n := v.credits_restricted;
    select * into b from public.credit_balances where organisation_id = v.organisation_id;
    if n > 0 then
      update public.credit_balances
         set purchased_restricted = purchased_restricted - n, purchased_available = purchased_available + n
       where organisation_id = v.organisation_id;
      perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'purchased', n,
        b.purchased_available, b.purchased_held, b.purchased_held, v_key || ':release:' || v.id,
        p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
      v_released := n;
    end if;
    if p_remove then
      if n > 0 then
        perform app.write_ledger(v.organisation_id, null, 'refund', 'purchased', -n,
          b.purchased_available + n, b.purchased_held, b.purchased_held, v_key || ':remove:' || v.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
        update public.credit_balances set purchased_available = purchased_available - n
         where organisation_id = v.organisation_id;
        v_removed := n;
      end if;
      v_used := greatest(v.credits_granted - v.credits_clawed_back - v.refund_shortfall - n, 0);
      update public.payments
         set credits_clawed_back = credits_clawed_back + n, refund_shortfall = refund_shortfall + v_used
       where id = v.id;
      if v_used > 0 then
        perform app.audit(v.organisation_id, null, 'stripe', 'credit.refund_shortfall', 'payments', v.id::text,
          jsonb_build_object('shortfall', v_used, 'reason', v_reason, 'stripe_dispute_id', p_dispute));
      end if;
    end if;
  else
    for a in
      select * from public.subscription_allowances
       where subscription_id = v.subscription_id
         and period_start >= v.period_start and period_start < v.period_end
       for update
    loop
      n := a.restricted;
      if n > 0 then
        update public.subscription_allowances set restricted = 0 where id = a.id;
        perform app.write_ledger(v.organisation_id, null, 'dispute_release', 'subscription', n,
          app.allowance_available(a), a.held, a.held, v_key || ':release:' || a.id, a.id,
          p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
        v_released := v_released + n;
      end if;
      select * into a from public.subscription_allowances where id = a.id;
      if p_remove or a.status <> 'active' then
        n := app.allowance_available(a);
        if n > 0 then
          perform app.write_ledger(v.organisation_id, null, 'subscription_expiry', 'subscription', -n,
            n, a.held, a.held, v_key || ':expire:' || a.id, a.id,
            p_payment => v.id, p_stripe_object => p_dispute, p_reason => v_reason);
          update public.subscription_allowances set expired = expired + n where id = a.id;
          v_removed := v_removed + n;
        end if;
        if p_remove and a.status = 'active' then
          update public.subscription_allowances set status = 'voided' where id = a.id;
        end if;
      end if;
    end loop;
    if p_remove then
      update public.subscriptions set paid_through = least(paid_through, greatest(app.now(), v.period_start))
       where id = v.subscription_id;
    end if;
    perform app.refresh_allowance_cache(v.organisation_id);
  end if;
  update public.payments set credits_restricted = 0 where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe',
    case when p_remove then 'credit.dispute_removed' else 'credit.dispute_released' end,
    'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'released', v_released, 'removed', v_removed,
                       'used_not_reversed', v_used));
  return jsonb_build_object('released', v_released, 'removed', v_removed, 'used_not_reversed', v_used);
end;
$$;

drop function public.subscriptions_for_stripe_check(text, integer);
drop function public.pending_subscription_changes(uuid);
drop function public.resolve_subscription_change(uuid, uuid, text, text);
drop function public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text);
drop function public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz,
  timestamptz, timestamptz, boolean, timestamptz, text, text);
drop function app.subscription_terms(public.subscriptions, public.credit_products);
drop function app.subscription_change_pending(uuid);

-- DROP TABLE fires no row or truncate trigger; both tables are empty (checked above) and their
-- append-only triggers are dropped with them.
drop table public.subscription_change_resolutions;
drop table public.subscription_changes;

alter table public.payments
  drop constraint payments_non_standard_grants_nothing,
  drop column non_standard_reason,
  drop column billing_class;

do $$
declare
  v_expected jsonb := jsonb_build_object(
    'public.record_invoice_paid', '3e433d300e431641b80ee4482215819d',
    'public.void_allowance_for_refund', '78c02e6e095f930fa3d59d067d3f6bdf',
    'app.dispute_hold', '94dc9a2877a638e26874a14ac559c284',
    'app.dispute_release', 'c835bb15bb4e4765bdd8ea7a1c04817f');
  v_name text;
  v_md5 text;
begin
  if to_regclass('public.subscription_changes') is not null
     or to_regclass('public.subscription_change_resolutions') is not null
     or to_regprocedure('app.subscription_change_pending(uuid)') is not null
     or to_regprocedure('public.subscriptions_for_stripe_check(text,integer)') is not null
     or exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'payments'
                   and column_name in ('billing_class', 'non_standard_reason')) then
    raise exception 'M7_4A_ROLLBACK_POSTCONDITION: Stage 7.4a objects remain';
  end if;
  for v_name, v_md5 in select key, value #>> '{}' from jsonb_each(v_expected) loop
    if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname || '.' || p.proname = v_name) is distinct from v_md5 then
      raise exception 'M7_4A_ROLLBACK_POSTCONDITION: % not restored', v_name;
    end if;
  end loop;
end $$;
