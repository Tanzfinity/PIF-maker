-- Milestone 7, Stage 7.4a: subscription change safety.
-- docs/reviews/milestone-7-stage-4a-specification.md; docs/reviews/milestone-7-stage-4a-implementation-report.md.
--
-- Owner decision D76 (option A): a billing anchor reported by Stripe never moves or resets the
-- stored anchor. More generally, once a subscription is stored, its protected terms (product and
-- therefore price, interval, billing_cycle_anchor, credits_per_period, entitlement_start) are never
-- overwritten by a Stripe event. A difference is recorded once in the append-only
-- subscription_changes history and sent to review. While a change awaits review, no invoice extends
-- paid_through, so no new period's credits are granted on terms nobody reviewed.
--
-- Prorated and other non-standard paid subscription invoices are recorded as payments with
-- billing_class = 'non_standard' and credits_granted = 0. Their refunds and disputes are recorded
-- against them, but never void, hold or remove allowance credits and never shorten paid_through
-- (the allowance window of a non-standard invoice may contain periods paid by other invoices).
--
-- Objects:
--   * public.subscription_changes, public.subscription_change_resolutions (append-only; RLS);
--   * payments.billing_class, payments.non_standard_reason (constant defaults: no row is rewritten);
--   * new functions: app.subscription_change_pending, app.subscription_terms,
--     public.observe_subscription, public.record_invoice_non_standard,
--     public.resolve_subscription_change, public.pending_subscription_changes and (daily
--     subscription reconciliation, R-opt) public.subscriptions_for_stripe_check;
--   * four functions extended by one marked branch each ("-- 7.4a begin" .. "-- 7.4a end"); without
--     the branch, each body is the previous body unchanged (static test):
--     public.record_invoice_paid (1700), public.void_allowance_for_refund (0600),
--     app.dispute_hold (1800), app.dispute_release (1800).
-- Not changed: public.sync_subscription (still used when nothing protected differs), the credit
-- lots, their triggers, the ledger, allocation, expiry, rollover, signup grants, prices, credits and
-- the switches. One transaction (the CLI's implicit transaction).

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $$
declare
  v_expected jsonb := jsonb_build_object(
    'public.sync_subscription', 'a9deba60ca409531cbe6b0a9ba578534',
    'public.record_invoice_paid', '3e433d300e431641b80ee4482215819d',
    'public.void_allowance_for_refund', '78c02e6e095f930fa3d59d067d3f6bdf',
    'app.dispute_hold', '94dc9a2877a638e26874a14ac559c284',
    'app.dispute_release', 'c835bb15bb4e4765bdd8ea7a1c04817f');
  v_name text;
  v_md5 text;
begin
  if to_regprocedure('public.sync_subscription(uuid,text,text,public.subscription_status,timestamptz,timestamptz,timestamptz,boolean,timestamptz)') is null
     or to_regprocedure('public.record_invoice_paid(uuid,text,text,timestamptz,timestamptz,jsonb)') is null
     or to_regprocedure('public.void_allowance_for_refund(uuid,text,text)') is null
     or to_regprocedure('app.dispute_hold(uuid,text)') is null
     or to_regprocedure('app.dispute_release(uuid,text,boolean)') is null
     or to_regprocedure('app.credit_products_price_guard()') is null
     or to_regprocedure('app.reject_mutation()') is null
     or to_regprocedure('app.reject_truncate()') is null then
    raise exception 'M7_4A_PRECONDITION: migrations 0600-3600 must be applied';
  end if;
  if to_regclass('public.subscription_changes') is not null
     or to_regclass('public.subscription_change_resolutions') is not null
     or exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'payments' and column_name = 'billing_class') then
    raise exception 'M7_4A_PRECONDITION: Stage 7.4a objects already exist';
  end if;
  if exists (select 1 from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4A_PRECONDITION: credit_rollover and signup_credits must be off';
  end if;
  for v_name, v_md5 in select key, value #>> '{}' from jsonb_each(v_expected) loop
    if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname || '.' || p.proname = v_name) is distinct from v_md5 then
      raise exception 'M7_4A_PRECONDITION: % differs from its 0600/1700/1800 definition', v_name;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Payments: classification of subscription invoices
-- ---------------------------------------------------------------------------
alter table public.payments
  add column billing_class text not null default 'regular'
    constraint payments_billing_class_check check (billing_class in ('regular', 'non_standard')),
  add column non_standard_reason text
    constraint payments_non_standard_reason_check check (
      (billing_class = 'regular' and non_standard_reason is null)
      or (billing_class = 'non_standard' and non_standard_reason in (
        'proration', 'price_not_stored_product', 'amount_mismatch', 'currency_mismatch', 'change_pending',
        'multiple_or_missing_lines'))),
  add constraint payments_non_standard_grants_nothing check (
    billing_class = 'regular' or (kind = 'subscription_invoice' and credits_granted = 0));
comment on column public.payments.billing_class is
  'Stage 7.4a: non_standard = a paid subscription invoice that is not a regular period payment of the stored terms (proration, other price, amount, pending change). Grants nothing; its refunds and disputes never touch allowances or paid_through.';

-- ---------------------------------------------------------------------------
-- Subscription change history (append-only)
-- ---------------------------------------------------------------------------
create table public.subscription_changes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_id uuid not null,
  stripe_subscription_id text not null,
  field text not null check (field in ('product', 'price', 'interval', 'anchor', 'credits_per_period')),
  stored_value text not null,
  reported_value text,
  stored_product_key text not null,
  reported_price_id text not null,
  reported_product_key text,
  fingerprint text not null,
  occurrence integer not null check (occurrence > 0),
  source text not null check (source in ('webhook', 'invoice', 'reconciliation')),
  stripe_event_id text,
  detected_at timestamptz not null default now(),
  unique (subscription_id, fingerprint, occurrence),
  check (reported_value is not null or field = 'price'),
  foreign key (subscription_id, organisation_id) references public.subscriptions (id, organisation_id)
);
create index subscription_changes_org_idx on public.subscription_changes (organisation_id, detected_at desc);
-- Leading columns of the composite foreign key (PERF-L1, every foreign key has an index).
create index subscription_changes_sub_idx on public.subscription_changes (subscription_id, organisation_id);
comment on table public.subscription_changes is
  'Stage 7.4a: protected subscription terms reported differently by Stripe. Append-only; written only by public.observe_subscription.';

create table public.subscription_change_resolutions (
  id uuid primary key default gen_random_uuid(),
  change_id uuid not null unique references public.subscription_changes (id),
  organisation_id uuid not null references public.organisations (id),
  outcome text not null check (outcome in ('stripe_reverted', 'subscription_ended', 'stored_terms_kept')),
  resolved_by uuid not null references auth.users (id),
  note text not null check (char_length(trim(note)) between 3 and 500),
  resolved_at timestamptz not null default now()
);
create index subscription_change_resolutions_org_idx on public.subscription_change_resolutions (organisation_id);
create index subscription_change_resolutions_by_idx on public.subscription_change_resolutions (resolved_by);
comment on table public.subscription_change_resolutions is
  'Stage 7.4a: one staff resolution per subscription change. Append-only; written only by public.resolve_subscription_change.';

do $$
declare t text;
begin
  foreach t in array array['subscription_changes', 'subscription_change_resolutions'] loop
    execute format('create trigger %I before update or delete on public.%I for each row execute function app.reject_mutation()',
                   t || '_immutable', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function app.reject_truncate()',
                   t || '_no_truncate', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated, service_role', t);
    -- Billing detail: organisation owners and admins only, as payments.
    execute format('create policy %I on public.%I for select to authenticated using (app.has_org_role(organisation_id, ''admin''))',
                   t || '_select', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function app.subscription_change_pending(p_subscription uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.subscription_changes c
     where c.subscription_id = p_subscription
       and not exists (select 1 from public.subscription_change_resolutions r where r.change_id = c.id));
$$;
revoke all on function app.subscription_change_pending(uuid) from public, anon, authenticated;

-- The stored terms the webhook classifies invoices against (never Stripe's current price).
create function app.subscription_terms(s public.subscriptions, p public.credit_products) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('product_key', p.key, 'stripe_price_id', p.stripe_price_id,
    'amount_minor', p.amount_minor, 'currency', p.currency, 'interval', s.interval::text,
    'credits_per_period', s.credits_per_period);
$$;
revoke all on function app.subscription_terms(public.subscriptions, public.credit_products) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Observe a subscription as Stripe reports it (replaces the application's direct call of
-- sync_subscription). Under the organisation's balance lock and a row lock on the subscription.
-- ---------------------------------------------------------------------------
create function public.observe_subscription(
  p_org uuid, p_stripe_subscription_id text, p_price_id text, p_product_key text,
  p_status public.subscription_status, p_billing_cycle_anchor timestamptz,
  p_current_period_start timestamptz, p_current_period_end timestamptz,
  p_cancel_at_period_end boolean, p_canceled_at timestamptz,
  p_source text, p_event_id text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  cur public.credit_products;
  rep public.credit_products;
  v_diffs jsonb := '[]'::jsonb;
  v_effective jsonb := '[]'::jsonb;
  d jsonb;
  v_fp text;
  v_occ integer;
  v_id uuid;
  v_new jsonb := '[]'::jsonb;
  v_pending boolean;
  v_actor public.actor_type;
begin
  if p_source is null or p_source not in ('webhook', 'invoice', 'reconciliation') then
    raise exception 'INVALID_INPUT: source %', p_source using errcode = '22023';
  end if;
  if p_stripe_subscription_id is null or p_price_id is null or p_billing_cycle_anchor is null or p_status is null then
    raise exception 'INVALID_INPUT: subscription, price, status and anchor are required' using errcode = '22023';
  end if;
  v_actor := case when p_source = 'reconciliation' then 'system' else 'stripe' end;
  perform app.lock_balance(p_org);
  select * into s from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id for update;

  if not found then
    -- First sight: today's insert, unchanged.
    if p_product_key is null then
      raise exception 'UNKNOWN_PRODUCT: price % is not a plan', p_price_id using errcode = 'P0002';
    end if;
    perform public.sync_subscription(p_org, p_stripe_subscription_id, p_product_key, p_status,
      p_billing_cycle_anchor, p_current_period_start, p_current_period_end, p_cancel_at_period_end, p_canceled_at);
    select * into s from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id;
    select * into cur from public.credit_products where id = s.credit_product_id;
    return jsonb_build_object('status', 'synced', 'created', true, 'pending', false,
      'new_changes', '[]'::jsonb, 'terms', app.subscription_terms(s, cur));
  end if;
  if s.organisation_id <> p_org then
    raise exception 'FORBIDDEN: subscription belongs to another organisation' using errcode = '42501';
  end if;

  select * into cur from public.credit_products where id = s.credit_product_id;
  if p_product_key is not null then
    -- Recognition ignores sellable (retired legacy plans stay recognised, D61).
    select * into rep from public.credit_products where key = p_product_key and kind = 'subscription';
    if not found then
      raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
    end if;
  end if;

  if rep.id is null then
    v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'price', 'stored', cur.key, 'reported', null));
  else
    if rep.id <> cur.id then
      v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'product', 'stored', cur.key, 'reported', rep.key));
    end if;
    if rep.interval is distinct from s.interval then
      v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'interval',
        'stored', s.interval::text, 'reported', rep.interval::text));
    end if;
    if rep.credits is distinct from s.credits_per_period then
      v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'credits_per_period',
        'stored', s.credits_per_period::text, 'reported', rep.credits::text));
    end if;
  end if;
  if date_trunc('second', p_billing_cycle_anchor) <> date_trunc('second', s.billing_cycle_anchor) then
    v_diffs := v_diffs || jsonb_build_array(jsonb_build_object('field', 'anchor',
      'stored', to_char(s.billing_cycle_anchor at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'reported', to_char(p_billing_cycle_anchor at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
  end if;

  if jsonb_array_length(v_diffs) = 0 and not app.subscription_change_pending(s.id) then
    -- Nothing protected differs and nothing awaits review: today's sync, unchanged (it writes the
    -- protected fields with the values they already have).
    perform public.sync_subscription(p_org, p_stripe_subscription_id, cur.key, p_status,
      p_billing_cycle_anchor, p_current_period_start, p_current_period_end, p_cancel_at_period_end, p_canceled_at);
    return jsonb_build_object('status', 'synced', 'created', false, 'pending', false,
      'new_changes', '[]'::jsonb, 'terms', app.subscription_terms(s, cur));
  end if;

  for d in select value from jsonb_array_elements(v_diffs) loop
    v_fp := md5((d ->> 'field') || '|' || (d ->> 'stored') || '|' || coalesce(d ->> 'reported', 'price:' || p_price_id));
    -- D76-A: an anchor difference staff accepted (stored_terms_kept) is never raised again.
    if d ->> 'field' = 'anchor' and exists (
         select 1 from public.subscription_changes c
           join public.subscription_change_resolutions r on r.change_id = c.id
          where c.subscription_id = s.id and c.fingerprint = v_fp and r.outcome = 'stored_terms_kept') then
      continue;
    end if;
    v_effective := v_effective || jsonb_build_array(d);
    -- The same unresolved difference is recorded once, whatever the number of events.
    if exists (select 1 from public.subscription_changes c
                where c.subscription_id = s.id and c.fingerprint = v_fp
                  and not exists (select 1 from public.subscription_change_resolutions r where r.change_id = c.id)) then
      continue;
    end if;
    select count(*)::int + 1 into v_occ from public.subscription_changes
     where subscription_id = s.id and fingerprint = v_fp;
    insert into public.subscription_changes (organisation_id, subscription_id, stripe_subscription_id, field,
      stored_value, reported_value, stored_product_key, reported_price_id, reported_product_key, fingerprint,
      occurrence, source, stripe_event_id)
    values (s.organisation_id, s.id, s.stripe_subscription_id, d ->> 'field', d ->> 'stored', d ->> 'reported',
      cur.key, p_price_id, rep.key, v_fp, v_occ, p_source, p_event_id)
    returning id into v_id;
    perform app.audit(s.organisation_id, null, v_actor, 'billing.subscription_change_detected',
      'subscription_changes', v_id::text,
      jsonb_build_object('field', d ->> 'field', 'stored', d ->> 'stored', 'reported', d ->> 'reported',
        'stored_product_key', cur.key, 'reported_price_id', p_price_id, 'reported_product_key', rep.key,
        'occurrence', v_occ, 'source', p_source, 'stripe_event_id', p_event_id));
    perform app.audit(s.organisation_id, null, v_actor, 'billing.review_required', 'subscription_changes',
      'subscription_changes:' || v_id::text,
      jsonb_build_object('reason', 'subscription terms changed in Stripe; stored terms kept', 'field', d ->> 'field'));
    v_new := v_new || to_jsonb(v_id);
  end loop;

  -- Protected fields keep their stored values; the rest follows Stripe.
  update public.subscriptions
     set status = p_status,
         current_period_start = p_current_period_start,
         current_period_end = p_current_period_end,
         cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
         canceled_at = p_canceled_at
   where id = s.id;
  perform app.ensure_allowance_locked(p_org);
  v_pending := app.subscription_change_pending(s.id);
  return jsonb_build_object('status', case when v_pending then 'held' else 'synced' end, 'created', false,
    'pending', v_pending, 'differs', jsonb_array_length(v_effective) > 0 or v_pending,
    'new_changes', v_new, 'terms', app.subscription_terms(s, cur));
end;
$$;
revoke all on function public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz,
  timestamptz, timestamptz, boolean, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz,
  timestamptz, timestamptz, boolean, timestamptz, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Non-standard paid subscription invoices: recorded and linked, never granting.
-- ---------------------------------------------------------------------------
create function public.record_invoice_non_standard(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text,
  p_period_start timestamptz, p_period_end timestamptz, p_payment jsonb,
  p_billed_product_key text, p_reason text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  v public.payments;
  v_product uuid;
begin
  if p_reason is null or p_reason not in ('proration', 'price_not_stored_product', 'amount_mismatch',
       'currency_mismatch', 'change_pending', 'multiple_or_missing_lines') then
    raise exception 'INVALID_INPUT: reason %', p_reason using errcode = '22023';
  end if;
  if p_stripe_invoice_id is null then
    raise exception 'INVALID_INPUT: invoice is required' using errcode = '22023';
  end if;
  perform app.lock_balance(p_org);
  select * into s from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org for update;
  if not found then
    raise exception 'NOT_FOUND: subscription % not synced for organisation', p_stripe_subscription_id
      using errcode = 'P0002';
  end if;
  if p_billed_product_key is not null then
    select id into v_product from public.credit_products where key = p_billed_product_key and kind = 'subscription';
  end if;
  v_product := coalesce(v_product, s.credit_product_id);

  select * into v from public.payments where stripe_invoice_id = p_stripe_invoice_id for update;
  if found then
    if v.organisation_id <> p_org then
      raise exception 'FORBIDDEN: payment belongs to another organisation' using errcode = '42501';
    end if;
    if v.billing_class = 'non_standard' then
      return jsonb_build_object('status', 'duplicate', 'billing_class', 'non_standard', 'payment_id', v.id);
    end if;
    if v.status not in ('pending', 'failed') then
      -- Recorded as a regular payment earlier: never reclassified.
      return jsonb_build_object('status', 'duplicate', 'billing_class', 'regular', 'payment_id', v.id);
    end if;
    -- A failed (or pending) attempt of this invoice is now paid, as in record_invoice_paid.
    update public.payments
       set status = 'paid', paid_at = app.now(),
           amount_total_minor = coalesce((p_payment ->> 'amount_total_minor')::int, amount_total_minor),
           credit_product_id = v_product,
           period_start = coalesce(p_period_start, period_start),
           period_end = coalesce(p_period_end, period_end),
           billing_class = 'non_standard', non_standard_reason = p_reason
     where id = v.id
    returning * into v;
  else
    v := app.upsert_payment(p_org, 'subscription_invoice', 'paid', v_product, s.id,
                            null, p_stripe_invoice_id, p_payment, p_period_start, p_period_end);
    update public.payments set billing_class = 'non_standard', non_standard_reason = p_reason
     where id = v.id
    returning * into v;
  end if;

  -- The review itself is recorded once by the existing paths, as for every reviewed invoice before
  -- 7.4a: the webhook event's needs_review entry (finish_stripe_event), or record_billing_review
  -- (idempotent per invoice) in reconciliation. Only a repeat returns 'duplicate' above.
  perform app.audit(p_org, null, 'stripe', 'billing.non_standard_invoice', 'payments', v.id::text,
    jsonb_build_object('stripe_invoice_id', p_stripe_invoice_id, 'amount_total_minor', v.amount_total_minor,
      'reason', p_reason, 'billed_product_key', p_billed_product_key));
  return jsonb_build_object('status', 'recorded', 'payment_id', v.id);
end;
$$;
revoke all on function public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- Staff review: one append-only resolution per change. Changes no subscription field.
-- Accepting a new plan, interval or credit quantity is plan switching (Stage 7.4b): not offered.
-- ---------------------------------------------------------------------------
create function public.resolve_subscription_change(p_change uuid, p_admin uuid, p_outcome text, p_note text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.subscription_changes;
  v_id uuid;
begin
  if not app.is_platform_admin(p_admin) then
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('stripe_reverted', 'subscription_ended', 'stored_terms_kept') then
    raise exception 'OUTCOME_NOT_ALLOWED: %', p_outcome using errcode = 'P0001';
  end if;
  if char_length(trim(coalesce(p_note, ''))) not between 3 and 500 then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  select * into c from public.subscription_changes where id = p_change;
  if not found then
    raise exception 'NOT_FOUND: subscription change %', p_change using errcode = 'P0002';
  end if;
  perform app.lock_balance(c.organisation_id);
  if p_outcome = 'stored_terms_kept' and c.field <> 'anchor' then
    raise exception 'OUTCOME_NOT_ALLOWED: stored_terms_kept applies to anchor changes only (D76); a % change is reverted in Stripe or the subscription is ended',
      c.field using errcode = 'P0001';
  end if;
  if exists (select 1 from public.subscription_change_resolutions where change_id = p_change) then
    raise exception 'ALREADY_RESOLVED: subscription change %', p_change using errcode = 'P0001';
  end if;
  insert into public.subscription_change_resolutions (change_id, organisation_id, outcome, resolved_by, note)
  values (c.id, c.organisation_id, p_outcome, p_admin, trim(p_note))
  returning id into v_id;
  perform app.audit(c.organisation_id, p_admin, 'admin', 'billing.subscription_change_resolved',
    'subscription_changes', c.id::text,
    jsonb_build_object('outcome', p_outcome, 'note', trim(p_note), 'field', c.field, 'resolution_id', v_id));
  return jsonb_build_object('status', 'resolved', 'resolution_id', v_id,
    'pending', app.subscription_change_pending(c.subscription_id));
end;
$$;
revoke all on function public.resolve_subscription_change(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.resolve_subscription_change(uuid, uuid, text, text) to service_role;

create function public.pending_subscription_changes(p_org uuid default null)
returns setof public.subscription_changes
language sql stable security definer set search_path = ''
as $$
  select c.* from public.subscription_changes c
   where (p_org is null or c.organisation_id = p_org)
     and not exists (select 1 from public.subscription_change_resolutions r where r.change_id = c.id)
   order by c.detected_at, c.id;
$$;
revoke all on function public.pending_subscription_changes(uuid) from public, anon, authenticated;
grant execute on function public.pending_subscription_changes(uuid) to service_role;

-- R-opt (daily subscription reconciliation): stored live subscriptions in keyset pages, so the
-- daily planner reads them in bounded batches. Identifiers only.
create function public.subscriptions_for_stripe_check(p_after text, p_limit integer)
returns table (organisation_id uuid, stripe_subscription_id text)
language sql stable security definer set search_path = ''
as $$
  select s.organisation_id, s.stripe_subscription_id from public.subscriptions s
   where s.status not in ('canceled', 'incomplete_expired')
     and (p_after is null or s.stripe_subscription_id > p_after)
   order by s.stripe_subscription_id
   limit greatest(1, least(coalesce(p_limit, 50), 500));
$$;
revoke all on function public.subscriptions_for_stripe_check(text, integer) from public, anon, authenticated;
grant execute on function public.subscriptions_for_stripe_check(text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Four functions extended by one marked branch each (bodies otherwise unchanged)
-- ---------------------------------------------------------------------------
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
  -- 7.4a begin
  -- Stage 7.4a (defence in depth): no regular invoice extends paid_through while a change of the
  -- subscription's terms awaits review. The webhook records such an invoice as non-standard.
  if app.subscription_change_pending(s.id) then
    raise exception 'CHANGE_PENDING: subscription % has a change awaiting review', p_stripe_subscription_id
      using errcode = 'P0001';
  end if;
  -- 7.4a end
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
  -- 7.4a begin
  -- Stage 7.4a: a non-standard invoice (proration, adjustment) granted nothing and may span periods
  -- paid by other invoices: its refund voids no allowance and never shortens paid_through.
  if v.billing_class = 'non_standard' then
    update public.payments set status = 'refunded', amount_refunded_minor = amount_total_minor where id = v.id;
    perform app.audit(v.organisation_id, null, 'stripe', 'credit.allowance_voided', 'payments', p_key,
      jsonb_build_object('payment_id', v.id, 'voided', 0, 'reason', p_reason, 'non_standard', true));
    return jsonb_build_object('voided', 0, 'duplicate', false, 'non_standard', true);
  end if;
  -- 7.4a end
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
  -- 7.4a begin
  -- Stage 7.4a: a non-standard invoice granted nothing; no allowance is held for its dispute.
  if v.kind = 'subscription_invoice' and v.billing_class = 'non_standard' then
    perform app.audit(v.organisation_id, null, 'stripe', 'credit.dispute_hold', 'payments', v.id::text,
      jsonb_build_object('stripe_dispute_id', p_dispute, 'held', 0, 'used_or_reserved_not_held', 0,
                         'non_standard', true));
    return jsonb_build_object('held', 0, 'not_held', 0, 'non_standard', true);
  end if;
  -- 7.4a end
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
  -- 7.4a begin
  -- Stage 7.4a: nothing was held for a non-standard invoice; nothing is released or removed and
  -- paid_through is never shortened.
  if v.kind = 'subscription_invoice' and v.billing_class = 'non_standard' then
    update public.payments set credits_restricted = 0 where id = v.id;
    perform app.audit(v.organisation_id, null, 'stripe',
      case when p_remove then 'credit.dispute_removed' else 'credit.dispute_released' end,
      'payments', v.id::text,
      jsonb_build_object('stripe_dispute_id', p_dispute, 'released', 0, 'removed', 0, 'used_not_reversed', 0,
                         'non_standard', true));
    return jsonb_build_object('released', 0, 'removed', 0, 'used_not_reversed', 0, 'non_standard', true);
  end if;
  -- 7.4a end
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

-- ---------------------------------------------------------------------------
-- Postconditions
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
begin
  if (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in ('subscription_changes', 'subscription_change_resolutions')
         and c.relrowsecurity) <> 2 then
    raise exception 'M7_4A_POSTCONDITION: RLS missing on the change tables';
  end if;
  if (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
       where c.relname in ('subscription_changes', 'subscription_change_resolutions') and not t.tgisinternal
         and t.tgenabled = 'O') <> 4 then
    raise exception 'M7_4A_POSTCONDITION: append-only triggers missing';
  end if;
  if exists (select 1 from public.subscription_changes) or exists (select 1 from public.subscription_change_resolutions)
     or exists (select 1 from public.payments where billing_class <> 'regular') then
    raise exception 'M7_4A_POSTCONDITION: unexpected rows';
  end if;
  if (select md5(prosrc) from pg_proc where oid = 'public.sync_subscription(uuid,text,text,public.subscription_status,timestamptz,timestamptz,timestamptz,boolean,timestamptz)'::regprocedure)
     <> 'a9deba60ca409531cbe6b0a9ba578534' then
    raise exception 'M7_4A_POSTCONDITION: sync_subscription changed';
  end if;
  foreach f in array array[
    'public.observe_subscription(uuid,text,text,text,public.subscription_status,timestamptz,timestamptz,timestamptz,boolean,timestamptz,text,text)',
    'public.record_invoice_non_standard(uuid,text,text,timestamptz,timestamptz,jsonb,text,text)',
    'public.resolve_subscription_change(uuid,uuid,text,text)',
    'public.pending_subscription_changes(uuid)',
    'public.subscriptions_for_stripe_check(text,integer)',
    'app.subscription_change_pending(uuid)',
    'app.subscription_terms(public.subscriptions,public.credit_products)',
    'public.record_invoice_paid(uuid,text,text,timestamptz,timestamptz,jsonb)',
    'public.void_allowance_for_refund(uuid,text,text)',
    'app.dispute_hold(uuid,text)',
    'app.dispute_release(uuid,text,boolean)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'M7_4A_POSTCONDITION: % is executable by a customer role', f;
    end if;
  end loop;
  if exists (select 1 from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4A_POSTCONDITION: switches must stay off';
  end if;
end $$;
