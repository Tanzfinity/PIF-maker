-- Milestone 7, Stage 7.4b: subscription plan changes at renewal.
-- docs/reviews/milestone-7-stage-4b-technical-specification.md (baseline 2ec84d5);
-- docs/reviews/milestone-7-stage-4b-implementation-report.md.
--
-- A plan change is requested in PIF Studio (owners and administrators), recorded first, and carried
-- out by a Stripe subscription schedule that switches the price at the current period end (P1, P3).
-- When Stripe reports the new price, public.observe_subscription accepts it only if it matches the
-- open request on every field (A1, A2, app.try_accept_plan_change). Acceptance writes the new terms,
-- appends a row to the terms history (public.subscription_terms) and marks the request applied, in
-- the same transaction and under the same locks as every billing event. Anything else follows the
-- unchanged Stage 7.4a path (recorded, reviewed, held). Invoices are classified against the terms
-- in force for their own period (A3, public.subscription_terms_for_invoice).
--
-- No new credit source: the new period's allowance is still granted only by a paid regular invoice
-- (record_invoice_paid -> paid_through -> allocate_current_allowance). Lots, ledger, D59, D60,
-- LOT_DRIFT, D6, D8, the catalogue guards and the 7.4a protections are unchanged.
--
-- Customer initiation is gated by the switch `plan_changes`, created OFF and not turned on here
-- (spec §6.5). System lifecycle paths (acceptance, system withdrawals, release confirmation, sweep,
-- staff resolution) work whatever the switch.
--
-- Changed signatures (spec §6.3a, M-1): observe_subscription (+ p_stripe_schedule_id),
-- record_invoice_paid, record_invoice_non_standard and record_payment_failed (+ p_product_key) are
-- dropped on their exact old signature and created once with the new one; permissions re-applied and
-- verified. Same-signature changes: record_charge_refund and record_dispute (P12 hook only).
-- Every added part of a replaced body is marked "-- 7.4b begin" .. "-- 7.4b end"; without the
-- marked parts each body equals its previous body (static test S-1, S-2).
--
-- N10 (open, production blocker): resolve_stalled_plan_change, like resolve_subscription_change,
-- trusts the caller-supplied platform-admin id; MFA (aal2) is checked by the application only. This
-- is acceptable in test mode only and is not database-enforced MFA.
--
-- One transaction (the CLI's implicit transaction).

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $$
declare
  v_expected jsonb := jsonb_build_object(
    'public.observe_subscription', '7af8f67365385623dcfa9e9fd882e510',
    'public.record_invoice_paid', 'fad5060cb996658ce03243f5ade762c5',
    'public.record_invoice_non_standard', '3a44cc709b584be7fa55f58475d85a6c',
    'public.record_payment_failed', '17c279d36378744eebaed7e3ef15dad9',
    'public.record_charge_refund', '414bbeaaf653cc78b3365ee6e7a25a6f',
    'public.record_dispute', 'cdac0319df88a94fb5a55319e3dc3a7e');
  v_name text;
  v_md5 text;
begin
  if to_regprocedure('public.observe_subscription(uuid,text,text,text,public.subscription_status,timestamptz,timestamptz,timestamptz,boolean,timestamptz,text,text)') is null
     or to_regprocedure('public.record_invoice_paid(uuid,text,text,timestamptz,timestamptz,jsonb)') is null
     or to_regprocedure('public.record_invoice_non_standard(uuid,text,text,timestamptz,timestamptz,jsonb,text,text)') is null
     or to_regprocedure('public.record_payment_failed(uuid,text,text,jsonb)') is null
     or to_regprocedure('public.record_charge_refund(text,text,integer,text)') is null
     or to_regprocedure('public.record_dispute(text,text,text,text)') is null
     or to_regprocedure('public.enqueue_job(text,uuid,jsonb,text,timestamptz,integer,integer)') is null
     or to_regprocedure('app.feature_enabled(text)') is null
     or to_regclass('public.subscription_changes') is null then
    raise exception 'M7_4B_PRECONDITION: migrations 0600-3700 must be applied';
  end if;
  if to_regclass('public.plan_change_requests') is not null
     or to_regclass('public.subscription_terms') is not null
     or exists (select 1 from app.feature_flags where key = 'plan_changes') then
    raise exception 'M7_4B_PRECONDITION: Stage 7.4b objects already exist';
  end if;
  if exists (select 1 from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled) then
    raise exception 'M7_4B_PRECONDITION: credit_rollover and signup_credits must be off';
  end if;
  for v_name, v_md5 in select key, value #>> '{}' from jsonb_each(v_expected) loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname || '.' || p.proname = v_name) <> 1 then
      raise exception 'M7_4B_PRECONDITION: % must have exactly one signature', v_name;
    end if;
    if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname || '.' || p.proname = v_name) is distinct from v_md5 then
      raise exception 'M7_4B_PRECONDITION: % differs from its 0600/1700/1800/3700 definition', v_name;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Plan-change requests (spec §6.1)
-- ---------------------------------------------------------------------------
create table public.plan_change_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_id uuid not null,
  stripe_subscription_id text not null,
  from_product_id uuid not null references public.credit_products (id),
  to_product_id uuid not null references public.credit_products (id),
  from_stripe_price_id text not null,
  to_stripe_price_id text not null,
  from_interval public.billing_interval not null,
  to_interval public.billing_interval not null,
  from_credits integer not null check (from_credits > 0),
  to_credits integer not null check (to_credits > 0),
  expected_fields text[] not null,
  effective_at timestamptz not null,
  expected_anchor timestamptz not null,
  cutoff_at timestamptz not null,
  stripe_schedule_id text,
  schedule_owned_from timestamptz,
  schedule_owned_until timestamptz,
  status text not null default 'pending'
    check (status in ('pending', 'open', 'superseded', 'withdrawn', 'applied', 'failed', 'stalled', 'closed')),
  status_reason text,
  supersedes_request_id uuid,
  legacy_confirmation_version text,
  requested_by uuid not null references auth.users (id),
  idempotency_key uuid not null unique,
  requested_at timestamptz not null default now(),
  status_changed_at timestamptz not null default now(),
  applied_at timestamptz,
  withdrawn_at timestamptz,
  applied_source text,
  applied_stripe_event_id text,
  closed_stripe_event_id text,
  stripe_released_at timestamptz,
  unique (id, stripe_schedule_id),
  foreign key (subscription_id, organisation_id) references public.subscriptions (id, organisation_id),
  foreign key (supersedes_request_id, stripe_schedule_id) references public.plan_change_requests (id, stripe_schedule_id),
  check (from_product_id <> to_product_id),
  check (cutoff_at = effective_at - interval '1 hour'),
  -- Sorted subset of {credits_per_period, interval, product}, always containing product.
  check (expected_fields in ('{product}'::text[], '{interval,product}'::text[], '{credits_per_period,product}'::text[],
                             '{credits_per_period,interval,product}'::text[])),
  check (supersedes_request_id is null or stripe_schedule_id is not null),
  check (schedule_owned_from is null or stripe_schedule_id is not null),
  check (schedule_owned_until is null or schedule_owned_from is not null),
  check (schedule_owned_until is null or schedule_owned_until >= schedule_owned_from),
  check (status <> 'superseded' or schedule_owned_from is null or schedule_owned_until is not null),
  check (stripe_released_at is null or schedule_owned_until is not null)
);
-- Schedule ownership (spec §6.1): one current owner per schedule and per subscription; one creator.
create unique index plan_change_requests_schedule_owner_idx on public.plan_change_requests (stripe_schedule_id)
  where schedule_owned_from is not null and schedule_owned_until is null;
create unique index plan_change_requests_subscription_owner_idx on public.plan_change_requests (subscription_id)
  where schedule_owned_from is not null and schedule_owned_until is null;
create unique index plan_change_requests_schedule_creator_idx on public.plan_change_requests (stripe_schedule_id)
  where stripe_schedule_id is not null and supersedes_request_id is null;
create unique index plan_change_requests_open_idx on public.plan_change_requests (subscription_id) where status = 'open';
create unique index plan_change_requests_pending_idx on public.plan_change_requests (subscription_id) where status = 'pending';
create index plan_change_requests_org_idx on public.plan_change_requests (organisation_id, requested_at desc);
-- Leading columns of every foreign key (PERF-L1).
create index plan_change_requests_sub_idx on public.plan_change_requests (subscription_id, organisation_id);
create index plan_change_requests_from_product_idx on public.plan_change_requests (from_product_id);
create index plan_change_requests_to_product_idx on public.plan_change_requests (to_product_id);
create index plan_change_requests_requested_by_idx on public.plan_change_requests (requested_by);
create index plan_change_requests_supersedes_idx on public.plan_change_requests (supersedes_request_id, stripe_schedule_id);
-- Sweep: open requests past their boundary, pending requests by age.
create index plan_change_requests_status_idx on public.plan_change_requests (status, effective_at);
comment on table public.plan_change_requests is
  'Stage 7.4b: plan changes requested in PIF Studio, carried out by a Stripe schedule at renewal. Never deleted; immutable except the lifecycle columns (guard trigger).';

-- Mutation guard (spec §6.1): lifecycle columns only, along the §7.1 edges; terminal states final.
create function app.plan_change_requests_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if (new.id, new.organisation_id, new.subscription_id, new.stripe_subscription_id, new.from_product_id,
      new.to_product_id, new.from_stripe_price_id, new.to_stripe_price_id, new.from_interval, new.to_interval,
      new.from_credits, new.to_credits, new.expected_fields, new.effective_at, new.expected_anchor, new.cutoff_at,
      new.supersedes_request_id, new.legacy_confirmation_version, new.requested_by, new.idempotency_key,
      new.requested_at)
     is distinct from
     (old.id, old.organisation_id, old.subscription_id, old.stripe_subscription_id, old.from_product_id,
      old.to_product_id, old.from_stripe_price_id, old.to_stripe_price_id, old.from_interval, old.to_interval,
      old.from_credits, old.to_credits, old.expected_fields, old.effective_at, old.expected_anchor, old.cutoff_at,
      old.supersedes_request_id, old.legacy_confirmation_version, old.requested_by, old.idempotency_key,
      old.requested_at) then
    raise exception 'PLAN_CHANGE_IMMUTABLE: request fields cannot change' using errcode = 'P0001';
  end if;
  -- Set-once columns.
  if (old.stripe_schedule_id is not null and new.stripe_schedule_id is distinct from old.stripe_schedule_id)
     or (old.schedule_owned_from is not null and new.schedule_owned_from is distinct from old.schedule_owned_from)
     or (old.schedule_owned_until is not null and new.schedule_owned_until is distinct from old.schedule_owned_until)
     or (old.applied_at is not null and new.applied_at is distinct from old.applied_at)
     or (old.applied_source is not null and new.applied_source is distinct from old.applied_source)
     or (old.applied_stripe_event_id is not null and new.applied_stripe_event_id is distinct from old.applied_stripe_event_id)
     or (old.withdrawn_at is not null and new.withdrawn_at is distinct from old.withdrawn_at)
     or (old.closed_stripe_event_id is not null and new.closed_stripe_event_id is distinct from old.closed_stripe_event_id)
     or (old.stripe_released_at is not null and new.stripe_released_at is distinct from old.stripe_released_at) then
    raise exception 'PLAN_CHANGE_IMMUTABLE: set-once field changed' using errcode = 'P0001';
  end if;
  -- The schedule id is set only on a pending creating request (a replacement carries it from insert).
  if old.stripe_schedule_id is null and new.stripe_schedule_id is not null
     and (old.supersedes_request_id is not null or old.status <> 'pending') then
    raise exception 'PLAN_CHANGE_IMMUTABLE: schedule id set outside a pending creating request' using errcode = 'P0001';
  end if;
  -- Ownership starts only on a pending creating request (with its id) or on a replacement's
  -- pending -> open transition; never again once it ended.
  if old.schedule_owned_from is null and new.schedule_owned_from is not null
     and not (old.status = 'pending' and old.schedule_owned_until is null
              and ((old.supersedes_request_id is null and new.status = 'pending')
                   or (old.supersedes_request_id is not null and new.status = 'open'))) then
    raise exception 'PLAN_CHANGE_IMMUTABLE: ownership cannot start here' using errcode = 'P0001';
  end if;
  if new.status is distinct from old.status then
    if old.status in ('superseded', 'withdrawn', 'applied', 'failed', 'closed')
       or not ((old.status = 'pending' and new.status in ('open', 'failed'))
               or (old.status = 'open' and new.status in ('applied', 'superseded', 'withdrawn', 'stalled'))
               or (old.status = 'stalled' and new.status = 'closed')) then
      raise exception 'PLAN_CHANGE_TRANSITION: % -> % is not allowed', old.status, new.status using errcode = 'P0001';
    end if;
    new.status_changed_at := app.now();
  elsif new.status_reason is distinct from old.status_reason then
    raise exception 'PLAN_CHANGE_IMMUTABLE: reason changes only with the status' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function app.plan_change_requests_guard() from public, anon, authenticated;
create trigger plan_change_requests_guard before update on public.plan_change_requests
  for each row execute function app.plan_change_requests_guard();

-- ---------------------------------------------------------------------------
-- Terms history (spec §6.2): append-only
-- ---------------------------------------------------------------------------
create table public.subscription_terms (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_id uuid not null,
  effective_from timestamptz not null,
  credit_product_id uuid not null references public.credit_products (id),
  interval public.billing_interval not null,
  credits_per_period integer not null check (credits_per_period > 0),
  source text not null check (source in ('initial', 'plan_change')),
  request_id uuid unique references public.plan_change_requests (id),
  created_at timestamptz not null default now(),
  unique (subscription_id, effective_from),
  check ((source = 'plan_change') = (request_id is not null)),
  foreign key (subscription_id, organisation_id) references public.subscriptions (id, organisation_id)
);
create index subscription_terms_sub_idx on public.subscription_terms (subscription_id, organisation_id);
create index subscription_terms_org_idx on public.subscription_terms (organisation_id);
create index subscription_terms_product_idx on public.subscription_terms (credit_product_id);
comment on table public.subscription_terms is
  'Stage 7.4b: terms in force from effective_from per subscription (initial terms, then accepted plan changes). Append-only; written only by observe_subscription and app.try_accept_plan_change.';

do $$
declare t text;
begin
  foreach t in array array['plan_change_requests', 'subscription_terms'] loop
    if t = 'subscription_terms' then
      execute format('create trigger %I before update or delete on public.%I for each row execute function app.reject_mutation()',
                     t || '_immutable', t);
    else
      execute format('create trigger %I before delete on public.%I for each row execute function app.reject_mutation()',
                     t || '_no_delete', t);
    end if;
    execute format('create trigger %I before truncate on public.%I for each statement execute function app.reject_truncate()',
                   t || '_no_truncate', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated, service_role', t);
    -- Billing detail: organisation owners and admins only, as payments and subscription_changes.
    execute format('create policy %I on public.%I for select to authenticated using (app.has_org_role(organisation_id, ''admin''))',
                   t || '_select', t);
  end loop;
end $$;

-- Backfill: one initial row per stored subscription. 7.4a never overwrote stored terms, so these
-- are the terms of every past period.
insert into public.subscription_terms (organisation_id, subscription_id, effective_from, credit_product_id,
  interval, credits_per_period, source)
select s.organisation_id, s.id, s.entitlement_start, s.credit_product_id, s.interval, s.credits_per_period, 'initial'
  from public.subscriptions s;

-- ---------------------------------------------------------------------------
-- Switch (spec §6.5): OFF. Plain insert: fails if the key exists.
-- ---------------------------------------------------------------------------
insert into app.feature_flags (key, enabled, note)
values ('plan_changes', false,
  'Stage 7.4b plan changes at renewal (customer initiation). Off until separately authorised; docs/reviews/milestone-7-stage-4b-technical-specification.md §6.5.');

create function public.plan_changes_enabled() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.feature_enabled('plan_changes'); $$;

-- ---------------------------------------------------------------------------
-- Terms in force
-- ---------------------------------------------------------------------------
-- The row with the greatest effective_from <= p_ts; before the first row, the first row. A
-- subscription without any row (impossible after the backfill) reads its stored terms.
create function app.subscription_terms_at(p_subscription uuid, p_ts timestamptz)
returns public.subscription_terms
language plpgsql stable security definer set search_path = ''
as $$
declare t public.subscription_terms;
begin
  select * into t from public.subscription_terms
   where subscription_id = p_subscription and effective_from <= p_ts
   order by effective_from desc limit 1;
  if t.id is null then
    select * into t from public.subscription_terms
     where subscription_id = p_subscription order by effective_from limit 1;
  end if;
  if t.id is null then
    select null, s.organisation_id, s.id, s.entitlement_start, s.credit_product_id, s.interval,
           s.credits_per_period, 'initial', null, s.created_at
      into t from public.subscriptions s where s.id = p_subscription;
  end if;
  return t;
end;
$$;

-- Classification by period (A3): the terms of the invoice line's own period, in the shape of
-- app.subscription_terms. Null when the subscription is not stored.
create function public.subscription_terms_for_invoice(p_org uuid, p_stripe_subscription_id text,
  p_period_start timestamptz) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  t public.subscription_terms;
  p public.credit_products;
begin
  select * into s from public.subscriptions where stripe_subscription_id = p_stripe_subscription_id;
  if not found then
    return null;
  end if;
  if s.organisation_id <> p_org then
    raise exception 'FORBIDDEN: subscription belongs to another organisation' using errcode = '42501';
  end if;
  t := app.subscription_terms_at(s.id, coalesce(p_period_start, s.current_period_start, s.entitlement_start));
  select * into p from public.credit_products where id = t.credit_product_id;
  return jsonb_build_object('product_key', p.key, 'stripe_price_id', p.stripe_price_id,
    'amount_minor', p.amount_minor, 'currency', p.currency, 'interval', t.interval::text,
    'credits_per_period', t.credits_per_period, 'effective_from', t.effective_from, 'source', t.source);
end;
$$;

-- ---------------------------------------------------------------------------
-- Request lifecycle (spec §6.3, §6.4, §7.1). Lock order: lock_balance(org) -> subscription row ->
-- request rows -> terms (insert only). No Stripe call inside any of these.
-- ---------------------------------------------------------------------------
create function app.plan_change_lock(p_request uuid) returns public.plan_change_requests
language plpgsql security definer set search_path = ''
as $$
declare r public.plan_change_requests;
begin
  select * into r from public.plan_change_requests where id = p_request;
  if not found then
    raise exception 'NOT_FOUND: plan change request %', p_request using errcode = 'P0002';
  end if;
  perform app.lock_balance(r.organisation_id);
  perform 1 from public.subscriptions where id = r.subscription_id for update;
  perform 1 from public.plan_change_requests where subscription_id = r.subscription_id for update;
  select * into r from public.plan_change_requests where id = p_request;
  return r;
end;
$$;

create function app.plan_change_owner_audit(r public.plan_change_requests, p_event text, p_from uuid, p_to uuid)
returns void
language sql security definer set search_path = ''
as $$
  select app.audit(r.organisation_id, null, 'system', 'billing.plan_change_schedule_owner', 'plan_change_requests',
    r.id::text, jsonb_build_object('event', p_event, 'schedule', r.stripe_schedule_id,
      'from_request', p_from, 'to_request', p_to));
$$;

create function app.plan_change_json(r public.plan_change_requests) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('request_id', r.id, 'status', r.status, 'status_reason', r.status_reason,
    'mode', case when r.supersedes_request_id is null then 'create' else 'replace' end,
    'schedule_id', r.stripe_schedule_id, 'supersedes_request_id', r.supersedes_request_id,
    'stripe_subscription_id', r.stripe_subscription_id, 'from_stripe_price_id', r.from_stripe_price_id,
    'to_stripe_price_id', r.to_stripe_price_id, 'effective_at', r.effective_at, 'cutoff_at', r.cutoff_at,
    'requested_at', r.requested_at, 'owner', r.schedule_owned_from is not null and r.schedule_owned_until is null,
    'released', r.stripe_released_at is not null);
$$;

-- Reserve a pending request (phase 1). p_live: the subscription as Stripe reports it now
-- {subscription_id, status, price, anchor, current_period_end, cancel_at, cancel_at_period_end, schedule}.
create function public.begin_plan_change(p_org uuid, p_actor uuid, p_target_key text,
  p_legacy_confirmation_version text, p_idempotency_key uuid, p_live jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  cur public.credit_products;
  tgt public.credit_products;
  r public.plan_change_requests;
  o public.plan_change_requests;
  v_fields text[];
  v_live_schedule text;
  v_mode text;
  v_role public.member_role;
begin
  -- The switch is the first check (spec §6.5).
  if not app.feature_enabled('plan_changes') then
    raise exception 'FEATURE_DISABLED: plan changes are not available' using errcode = 'P0001';
  end if;
  if p_org is null or p_actor is null or p_idempotency_key is null or p_target_key is null or p_live is null then
    raise exception 'INVALID_INPUT: organisation, actor, target, key and live state are required' using errcode = '22023';
  end if;
  v_role := app.member_role(p_org, p_actor);
  if v_role is null or v_role not in ('owner', 'admin') then
    raise exception 'FORBIDDEN: owner or admin required' using errcode = '42501';
  end if;
  perform app.lock_balance(p_org);

  select * into r from public.plan_change_requests where idempotency_key = p_idempotency_key;
  if found then
    if r.organisation_id <> p_org then
      raise exception 'FORBIDDEN: request belongs to another organisation' using errcode = '42501';
    end if;
    return app.plan_change_json(r) || jsonb_build_object('duplicate', true);
  end if;

  select * into s from public.subscriptions
   where organisation_id = p_org and status not in ('canceled', 'incomplete_expired')
   for update;
  if not found or s.status <> 'active' or coalesce(p_live ->> 'status', '') <> 'active' then
    raise exception 'NOT_ACTIVE: no active subscription' using errcode = 'P0001';
  end if;
  if s.cancel_at_period_end or p_live ->> 'cancel_at' is not null
     or coalesce((p_live ->> 'cancel_at_period_end')::boolean, false) then
    raise exception 'CANCELLATION_SCHEDULED: cancellation is scheduled' using errcode = 'P0001';
  end if;
  if app.subscription_change_pending(s.id) then
    raise exception 'CHANGE_PENDING: a subscription change awaits review' using errcode = 'P0001';
  end if;
  select * into cur from public.credit_products where id = s.credit_product_id;
  if p_live ->> 'subscription_id' is distinct from s.stripe_subscription_id
     or p_live ->> 'price' is distinct from cur.stripe_price_id
     or s.current_period_end is null
     or date_trunc('second', (p_live ->> 'anchor')::timestamptz) is distinct from date_trunc('second', s.billing_cycle_anchor)
     or date_trunc('second', (p_live ->> 'current_period_end')::timestamptz) is distinct from date_trunc('second', s.current_period_end) then
    raise exception 'RECONCILING: stored and live subscription differ' using errcode = 'P0001';
  end if;
  if app.now() >= date_trunc('second', s.current_period_end) - interval '1 hour' then
    raise exception 'CUTOFF_PASSED: changes close one hour before renewal' using errcode = 'P0001';
  end if;
  select * into tgt from public.credit_products where key = p_target_key and kind = 'subscription';
  if not found or not tgt.sellable or not tgt.active or tgt.interval is distinct from 'month'
     or tgt.stripe_price_id is null then
    raise exception 'PRODUCT_UNAVAILABLE: %', p_target_key using errcode = 'P0001';
  end if;
  if tgt.id = s.credit_product_id then
    raise exception 'SAME_PLAN: already on %', p_target_key using errcode = 'P0001';
  end if;
  if not cur.sellable and char_length(trim(coalesce(p_legacy_confirmation_version, ''))) = 0 then
    raise exception 'LEGACY_CONFIRMATION_REQUIRED' using errcode = 'P0001';
  end if;

  perform 1 from public.plan_change_requests where subscription_id = s.id for update;
  if exists (select 1 from public.plan_change_requests where subscription_id = s.id and status = 'pending') then
    raise exception 'PROCESSING: another request is being processed' using errcode = 'P0001';
  end if;
  select * into o from public.plan_change_requests
   where subscription_id = s.id and schedule_owned_from is not null and schedule_owned_until is null;
  v_live_schedule := nullif(p_live ->> 'schedule', '');
  if o.id is not null and o.status <> 'open' then
    -- An earlier request's release is not confirmed (§4.6 item 4).
    raise exception 'PROCESSING: an earlier plan change is still being completed' using errcode = 'P0001';
  end if;
  if v_live_schedule is null then
    if o.id is not null then
      raise exception 'RECONCILING: the requested change is no longer scheduled in Stripe' using errcode = 'P0001';
    end if;
    v_mode := 'create';
  elsif o.id is not null and o.stripe_schedule_id = v_live_schedule then
    v_mode := 'replace';
  else
    raise exception 'PROCESSING: a schedule is attached that no open request owns' using errcode = 'P0001';
  end if;

  v_fields := array['product'];
  if tgt.interval is distinct from s.interval then
    v_fields := v_fields || 'interval'::text;
  end if;
  if tgt.credits is distinct from s.credits_per_period then
    v_fields := v_fields || 'credits_per_period'::text;
  end if;
  select array_agg(f order by f) into v_fields from unnest(v_fields) f;

  insert into public.plan_change_requests (organisation_id, subscription_id, stripe_subscription_id,
    from_product_id, to_product_id, from_stripe_price_id, to_stripe_price_id, from_interval, to_interval,
    from_credits, to_credits, expected_fields, effective_at, expected_anchor, cutoff_at, stripe_schedule_id,
    status, supersedes_request_id, legacy_confirmation_version, requested_by, idempotency_key, requested_at,
    status_changed_at)
  values (s.organisation_id, s.id, s.stripe_subscription_id, cur.id, tgt.id, cur.stripe_price_id,
    tgt.stripe_price_id, s.interval, tgt.interval, s.credits_per_period, tgt.credits, v_fields,
    date_trunc('second', s.current_period_end), date_trunc('second', s.billing_cycle_anchor),
    date_trunc('second', s.current_period_end) - interval '1 hour',
    case when v_mode = 'replace' then o.stripe_schedule_id end, 'pending',
    case when v_mode = 'replace' then o.id end,
    case when not cur.sellable then trim(p_legacy_confirmation_version) end,
    p_actor, p_idempotency_key, app.now(), app.now())
  returning * into r;
  perform app.audit(p_org, p_actor, 'user', 'billing.plan_change_requested', 'plan_change_requests', r.id::text,
    jsonb_build_object('from', cur.key, 'to', tgt.key, 'mode', v_mode, 'effective_at', r.effective_at,
      'supersedes_request_id', r.supersedes_request_id, 'legacy_confirmation_version', r.legacy_confirmation_version));
  return app.plan_change_json(r) || jsonb_build_object('duplicate', false);
end;
$$;

-- Persist the schedule id of a pending creating request right after Stripe's create returns;
-- its ownership starts now. Also used by the resolver after verified recovery.
create function public.record_plan_change_schedule(p_request uuid, p_schedule_id text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.plan_change_requests;
begin
  if p_schedule_id is null or p_schedule_id !~ '^sub_sched_[A-Za-z0-9]+$' then
    raise exception 'INVALID_INPUT: schedule id' using errcode = '22023';
  end if;
  r := app.plan_change_lock(p_request);
  if r.supersedes_request_id is not null then
    raise exception 'FORBIDDEN: a replacement carries the schedule of the request it replaces' using errcode = '42501';
  end if;
  if r.stripe_schedule_id = p_schedule_id then
    return app.plan_change_json(r) || jsonb_build_object('duplicate', true);
  end if;
  if r.stripe_schedule_id is not null then
    raise exception 'SCHEDULE_MISMATCH: request already has schedule %', r.stripe_schedule_id using errcode = 'P0001';
  end if;
  if r.status <> 'pending' then
    raise exception 'NOT_PENDING: request is %', r.status using errcode = 'P0001';
  end if;
  if exists (select 1 from public.plan_change_requests where stripe_schedule_id = p_schedule_id) then
    raise exception 'SCHEDULE_MISMATCH: schedule % is already recorded', p_schedule_id using errcode = 'P0001';
  end if;
  update public.plan_change_requests
     set stripe_schedule_id = p_schedule_id, schedule_owned_from = app.now()
   where id = r.id
  returning * into r;
  perform app.plan_change_owner_audit(r, 'start', null, r.id);
  return app.plan_change_json(r) || jsonb_build_object('duplicate', false);
end;
$$;

-- pending -> failed. A failed creating request keeps owning its schedule until the release is
-- confirmed; a failed replacement never owned anything.
create function public.fail_plan_change(p_request uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.plan_change_requests;
begin
  if char_length(coalesce(p_reason, '')) not between 1 and 64 then
    raise exception 'INVALID_INPUT: reason' using errcode = '22023';
  end if;
  r := app.plan_change_lock(p_request);
  if r.status = 'failed' then
    return app.plan_change_json(r) || jsonb_build_object('duplicate', true);
  end if;
  if r.status <> 'pending' then
    raise exception 'NOT_PENDING: request is %', r.status using errcode = 'P0001';
  end if;
  update public.plan_change_requests set status = 'failed', status_reason = p_reason where id = r.id
  returning * into r;
  perform app.audit(r.organisation_id, null, 'system', 'billing.plan_change_failed', 'plan_change_requests',
    r.id::text, jsonb_build_object('reason', p_reason, 'schedule', r.stripe_schedule_id));
  return app.plan_change_json(r) || jsonb_build_object('duplicate', false);
end;
$$;

-- pending -> open (phase 2). A replacement takes ownership from the request it replaces in this
-- transaction: the old interval is closed before the new one opens.
create function public.confirm_plan_change(p_request uuid, p_schedule_id text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.plan_change_requests;
  o public.plan_change_requests;
  v_at timestamptz;
begin
  if not app.feature_enabled('plan_changes') then
    raise exception 'FEATURE_DISABLED: plan changes are not available' using errcode = 'P0001';
  end if;
  r := app.plan_change_lock(p_request);
  if r.status = 'open' and r.stripe_schedule_id = p_schedule_id then
    return app.plan_change_json(r) || jsonb_build_object('duplicate', true);
  end if;
  if r.status <> 'pending' then
    raise exception 'NOT_PENDING: request is %', r.status using errcode = 'P0001';
  end if;
  if p_schedule_id is null or r.stripe_schedule_id is distinct from p_schedule_id then
    raise exception 'SCHEDULE_MISMATCH: schedule does not belong to the request' using errcode = 'P0001';
  end if;
  if app.now() >= r.cutoff_at then
    raise exception 'CUTOFF_PASSED: changes close one hour before renewal' using errcode = 'P0001';
  end if;
  if r.supersedes_request_id is null then
    if r.schedule_owned_from is null or r.schedule_owned_until is not null then
      raise exception 'SCHEDULE_MISMATCH: request does not own its schedule' using errcode = 'P0001';
    end if;
    update public.plan_change_requests set status = 'open' where id = r.id returning * into r;
  else
    select * into o from public.plan_change_requests where id = r.supersedes_request_id;
    if o.status <> 'open' or o.schedule_owned_from is null or o.schedule_owned_until is not null
       or o.stripe_schedule_id is distinct from r.stripe_schedule_id then
      update public.plan_change_requests set status = 'failed', status_reason = 'not_applied_by_stripe'
       where id = r.id returning * into r;
      perform app.audit(r.organisation_id, null, 'system', 'billing.plan_change_failed', 'plan_change_requests',
        r.id::text, jsonb_build_object('reason', 'not_applied_by_stripe', 'replaced_request', o.id,
          'replaced_status', o.status));
      return app.plan_change_json(r) || jsonb_build_object('duplicate', false);
    end if;
    v_at := greatest(app.now(), o.schedule_owned_from);
    update public.plan_change_requests
       set status = 'superseded', status_reason = 'replaced', schedule_owned_until = v_at
     where id = o.id;
    update public.plan_change_requests set status = 'open', schedule_owned_from = v_at
     where id = r.id returning * into r;
    perform app.plan_change_owner_audit(r, 'transfer', o.id, r.id);
  end if;
  perform app.audit(r.organisation_id, null, 'system', 'billing.plan_change_confirmed', 'plan_change_requests',
    r.id::text, jsonb_build_object('schedule', r.stripe_schedule_id, 'supersedes_request_id', r.supersedes_request_id));
  return app.plan_change_json(r) || jsonb_build_object('duplicate', false);
end;
$$;

-- open -> withdrawn. Ownership continues until the release is confirmed. p_actor null = system.
create function public.withdraw_plan_change(p_request uuid, p_reason text, p_actor uuid, p_stripe_event text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.plan_change_requests;
  v_role public.member_role;
begin
  if p_reason is null or p_reason not in ('customer', 'schedule_released', 'schedule_detached', 'schedule_canceled',
       'subscription_ended', 'refund', 'dispute_lost', 'cancellation') then
    raise exception 'INVALID_INPUT: reason %', p_reason using errcode = '22023';
  end if;
  if p_actor is not null then
    if not app.feature_enabled('plan_changes') then
      raise exception 'FEATURE_DISABLED: plan changes are not available' using errcode = 'P0001';
    end if;
    if p_reason <> 'customer' then
      raise exception 'INVALID_INPUT: a customer withdrawal has reason customer' using errcode = '22023';
    end if;
  elsif p_reason = 'customer' then
    raise exception 'INVALID_INPUT: a customer withdrawal needs an actor' using errcode = '22023';
  end if;
  r := app.plan_change_lock(p_request);
  if p_actor is not null then
    v_role := app.member_role(r.organisation_id, p_actor);
    if v_role is null or v_role not in ('owner', 'admin') then
      raise exception 'FORBIDDEN: owner or admin required' using errcode = '42501';
    end if;
  end if;
  if r.status <> 'open' then
    return app.plan_change_json(r) || jsonb_build_object('duplicate', true, 'outcome', 'already_closed');
  end if;
  if r.schedule_owned_from is null or r.schedule_owned_until is not null then
    raise exception 'SCHEDULE_MISMATCH: an open request must own its schedule' using errcode = 'P0001';
  end if;
  if p_actor is not null then
    if app.now() >= r.cutoff_at then
      raise exception 'CUTOFF_PASSED: changes close one hour before renewal' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.plan_change_requests where supersedes_request_id = r.id and status = 'pending') then
      raise exception 'PROCESSING: a replacement is being processed' using errcode = 'P0001';
    end if;
  end if;
  update public.plan_change_requests
     set status = 'withdrawn', status_reason = p_reason, withdrawn_at = app.now(),
         closed_stripe_event_id = p_stripe_event
   where id = r.id returning * into r;
  perform app.audit(r.organisation_id, p_actor, case when p_actor is null then 'system' else 'user' end::public.actor_type,
    'billing.plan_change_withdrawn', 'plan_change_requests', r.id::text,
    jsonb_build_object('request_id', r.id, 'reason', p_reason, 'stripe_schedule_id', r.stripe_schedule_id,
      'stripe_event_id', p_stripe_event, 'source', case when p_actor is null then 'system' else 'customer' end));
  return app.plan_change_json(r) || jsonb_build_object('duplicate', false, 'outcome', 'withdrawn');
end;
$$;

-- Confirm the release of a schedule on its current owner (sets stripe_released_at and ends the
-- ownership once). A request that does not own the schedule (superseded, or ownership already
-- ended) is a no-op: the successor is never touched.
create function public.mark_plan_change_released(p_request uuid, p_stripe_event text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.plan_change_requests;
begin
  r := app.plan_change_lock(p_request);
  if r.stripe_released_at is not null then
    return app.plan_change_json(r) || jsonb_build_object('duplicate', true);
  end if;
  if r.schedule_owned_from is null or r.schedule_owned_until is not null then
    perform app.audit(r.organisation_id, null, 'system', 'billing.plan_change_release_noop', 'plan_change_requests',
      r.id::text, jsonb_build_object('status', r.status, 'schedule', r.stripe_schedule_id, 'stripe_event_id', p_stripe_event));
    return app.plan_change_json(r) || jsonb_build_object('duplicate', true, 'noop', true);
  end if;
  if r.status in ('pending', 'open') then
    raise exception 'REQUEST_ACTIVE: withdraw or fail the request before confirming its release' using errcode = 'P0001';
  end if;
  update public.plan_change_requests
     set stripe_released_at = app.now(), schedule_owned_until = greatest(app.now(), schedule_owned_from)
   where id = r.id returning * into r;
  perform app.plan_change_owner_audit(r, 'end', r.id, null);
  perform app.audit(r.organisation_id, null, 'system',
    case when r.status = 'applied' then 'billing.plan_change_schedule_completed' else 'billing.plan_change_schedule_released' end,
    'plan_change_requests', r.id::text,
    jsonb_build_object('status', r.status, 'schedule', r.stripe_schedule_id, 'stripe_event_id', p_stripe_event));
  return app.plan_change_json(r) || jsonb_build_object('duplicate', false);
end;
$$;

-- Schedule audits named by the specification (§6.4, §8.4) that no state transition writes:
-- 'recovered' (the resolver adopted a schedule found by verified metadata discovery) and
-- 'mismatch' (a schedule event shows phase 2 naming neither the owner's nor a pending
-- replacement's target). A mismatch also records one staff review per request. Idempotent per
-- (request, event, Stripe event). Changes no request, schedule, payment or credit.
create function public.audit_plan_change_schedule(p_request uuid, p_event text, p_stripe_event text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.plan_change_requests;
  v_action text;
begin
  if p_event is null or p_event not in ('recovered', 'mismatch') then
    raise exception 'INVALID_INPUT: event %', p_event using errcode = '22023';
  end if;
  v_action := 'billing.plan_change_schedule_' || p_event;
  r := app.plan_change_lock(p_request);
  if exists (select 1 from public.audit_logs where action = v_action and target_id = r.id::text
              and metadata ->> 'stripe_event_id' is not distinct from p_stripe_event) then
    return false;
  end if;
  perform app.audit(r.organisation_id, null, 'system', v_action, 'plan_change_requests', r.id::text,
    jsonb_build_object('status', r.status, 'schedule', r.stripe_schedule_id, 'stripe_event_id', p_stripe_event));
  if p_event = 'mismatch' and not exists (select 1 from public.audit_logs where action = 'billing.review_required'
       and target_id = 'plan_change_requests:' || r.id::text || ':schedule') then
    perform app.audit(r.organisation_id, null, 'system', 'billing.review_required', 'plan_change_requests',
      'plan_change_requests:' || r.id::text || ':schedule',
      jsonb_build_object('reason', 'plan change schedule edited in Stripe', 'request_id', r.id));
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Acceptance (spec §5.2, A2). Called only from observe_subscription, under its locks.
-- ---------------------------------------------------------------------------
create function app.try_accept_plan_change(
  s public.subscriptions, cur public.credit_products, rep public.credit_products, v_diffs jsonb,
  p_price_id text, p_stripe_schedule_id text, p_current_period_start timestamptz,
  p_billing_cycle_anchor timestamptz, p_status public.subscription_status, p_source text, p_event_id text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r public.plan_change_requests;
  v_fields text[];
  v_step integer;
begin
  -- Step 0.
  if v_diffs is null or jsonb_array_length(v_diffs) = 0 then
    return 'not_applicable';
  end if;
  -- Step 1.
  select * into r from public.plan_change_requests where subscription_id = s.id and status = 'open' for update;
  if not found then
    return 'not_applicable';
  end if;
  select array_agg(distinct x order by x) into v_fields
    from (select value ->> 'field' as x from jsonb_array_elements(v_diffs)) d;
  v_step := case
    when r.organisation_id <> s.organisation_id then 2
    when r.stripe_subscription_id <> s.stripe_subscription_id then 3
    when p_stripe_schedule_id is null or r.stripe_schedule_id is null or p_stripe_schedule_id <> r.stripe_schedule_id
         or r.schedule_owned_from is null or r.schedule_owned_until is not null then 4
    when rep.id is null or rep.id <> r.to_product_id or p_price_id is distinct from r.to_stripe_price_id then 5
    when s.credit_product_id <> r.from_product_id or s.interval <> r.from_interval
         or s.credits_per_period <> r.from_credits then 6
    when v_fields is distinct from r.expected_fields then 7
    when date_trunc('second', p_billing_cycle_anchor) <> r.expected_anchor
         or r.expected_anchor <> date_trunc('second', s.billing_cycle_anchor) then 8
    when app.subscription_change_pending(s.id) then 9
    when p_status is null or p_status not in ('active', 'past_due', 'trialing') then 10
    when p_current_period_start is null then 11
    when date_trunc('second', p_current_period_start) < r.effective_at then 0
    else null end;
  if v_step = 0 then
    -- Steps 1-10 passed; Stripe reports the target price but the period has not advanced yet.
    return 'in_transition';
  end if;
  if v_step is not null then
    perform app.audit(s.organisation_id, null, case when p_source = 'reconciliation' then 'system' else 'stripe' end::public.actor_type,
      'billing.plan_change_mismatch', 'plan_change_requests', r.id::text,
      jsonb_build_object('step', v_step, 'reported_price_id', p_price_id, 'schedule', p_stripe_schedule_id,
        'source', p_source, 'stripe_event_id', p_event_id));
    return 'mismatch';
  end if;

  update public.subscriptions
     set credit_product_id = r.to_product_id, interval = r.to_interval, credits_per_period = r.to_credits
   where id = s.id;
  insert into public.subscription_terms (organisation_id, subscription_id, effective_from, credit_product_id,
    interval, credits_per_period, source, request_id)
  values (s.organisation_id, s.id, r.effective_at, r.to_product_id, r.to_interval, r.to_credits, 'plan_change', r.id);
  update public.plan_change_requests
     set status = 'applied', status_reason = null, applied_at = app.now(), applied_source = p_source,
         applied_stripe_event_id = p_event_id
   where id = r.id;
  perform app.audit(s.organisation_id, null, case when p_source = 'reconciliation' then 'system' else 'stripe' end::public.actor_type,
    'billing.plan_change_applied', 'plan_change_requests', r.id::text,
    jsonb_build_object('from_product_id', r.from_product_id, 'to_product_id', r.to_product_id,
      'effective_at', r.effective_at, 'source', p_source, 'stripe_event_id', p_event_id));
  -- Option A (OD-1): release the schedule after acceptance, outside this transaction.
  perform public.enqueue_job('billing_schedule_release', s.organisation_id, jsonb_build_object('request_id', r.id),
    'schedule_release:' || r.id::text, null, 3, 45);
  return 'accepted';
end;
$$;

-- ---------------------------------------------------------------------------
-- P12 (spec §6.3a): a full refund or a lost dispute of the current period withdraws the request.
-- ---------------------------------------------------------------------------
-- The open or pending requests of the payment's subscription, when the payment is a regular
-- subscription invoice of the subscription's current stored period (OD-4).
create function public.plan_change_request_for_period(p_payment uuid) returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select r.id from public.payments v
    join public.subscriptions s on s.id = v.subscription_id
    join public.plan_change_requests r on r.subscription_id = s.id and r.status in ('open', 'pending')
   where v.id = p_payment and v.kind = 'subscription_invoice' and v.billing_class = 'regular'
     and v.period_start is not null and s.current_period_start is not null
     and date_trunc('second', v.period_start) = date_trunc('second', s.current_period_start)
   order by r.status;
$$;

-- Credit-free: withdraws (open) or fails (pending) and enqueues the release of an owned schedule.
create function app.withdraw_plan_change_for_payment(p_payment uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  r public.plan_change_requests;
begin
  for v_id in select public.plan_change_request_for_period(p_payment) loop
    r := app.plan_change_lock(v_id);
    if r.status = 'open' then
      perform public.withdraw_plan_change(r.id, p_reason, null, null);
    elsif r.status = 'pending' then
      perform public.fail_plan_change(r.id, p_reason);
    end if;
    select * into r from public.plan_change_requests where id = v_id;
    if r.schedule_owned_from is not null and r.schedule_owned_until is null then
      perform public.enqueue_job('billing_schedule_release', r.organisation_id, jsonb_build_object('request_id', r.id),
        'schedule_release:' || r.id::text, null, 3, 45);
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Sweep (spec §8.5): open requests past boundary + 24 h -> stalled with a review; pending requests
-- older than 15 minutes, open requests and owners with an unconfirmed release are returned for the
-- resolver, reconciliation R and the release job. Bounded batches of 50.
-- ---------------------------------------------------------------------------
-- Batches of 50 (§8.5). `pending` rows that failed closed and owners whose release is not confirmed
-- can stay in their state indefinitely, so those two lists use an order that rotates every UTC hour
-- (deterministic within the hour): a set of stuck rows can never starve newer ones (no head-of-line
-- blocking). `open` rows leave the list at most 24 hours after their renewal (stalled), so they keep
-- the nearest renewal first.
create function public.sweep_plan_changes(p_now timestamptz default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, app.now());
  v_id uuid;
  r public.plan_change_requests;
  v_stalled integer := 0;
begin
  for v_id in
    select c.id from (select id, organisation_id from public.plan_change_requests
                       where status = 'open' and effective_at + interval '24 hours' < v_now
                       order by effective_at, id limit 50) c
     order by c.organisation_id, c.id
  loop
    r := app.plan_change_lock(v_id);
    if r.status = 'open' and r.effective_at + interval '24 hours' < v_now then
      update public.plan_change_requests set status = 'stalled', status_reason = 'not_applied_by_stripe'
       where id = r.id;
      perform app.audit(r.organisation_id, null, 'system', 'billing.plan_change_stalled', 'plan_change_requests',
        r.id::text, jsonb_build_object('effective_at', r.effective_at, 'schedule', r.stripe_schedule_id));
      perform app.audit(r.organisation_id, null, 'system', 'billing.review_required', 'plan_change_requests',
        'plan_change_requests:' || r.id::text,
        jsonb_build_object('reason', 'plan change not applied by Stripe at renewal', 'request_id', r.id));
      v_stalled := v_stalled + 1;
    end if;
  end loop;
  return jsonb_build_object('stalled', v_stalled,
    'pending', coalesce((select jsonb_agg(x.id) from (select id from public.plan_change_requests
       where status = 'pending' and requested_at < v_now - interval '15 minutes'
       order by md5(id::text || to_char(v_now at time zone 'UTC', 'YYYYMMDDHH24')), id limit 50) x), '[]'),
    'open', coalesce((select jsonb_agg(jsonb_build_object('request_id', x.id, 'organisation_id', x.organisation_id,
         'stripe_subscription_id', x.stripe_subscription_id)) from (select id, organisation_id, stripe_subscription_id
       from public.plan_change_requests where status = 'open' order by effective_at, id limit 50) x), '[]'),
    'unreleased', coalesce((select jsonb_agg(x.id) from (select id from public.plan_change_requests
       where schedule_owned_from is not null and schedule_owned_until is null and status not in ('pending', 'open')
       order by md5(id::text || to_char(v_now at time zone 'UTC', 'YYYYMMDDHH24')), id limit 50) x), '[]'));
end;
$$;

-- Staff: stalled -> closed after the 7.4a change is resolved. N10: the admin id is supplied by
-- the caller (server-side tooling, test mode only); MFA is not checked here.
create function public.resolve_stalled_plan_change(p_request uuid, p_admin uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.plan_change_requests;
begin
  if not app.is_platform_admin(p_admin) then
    raise exception 'FORBIDDEN: platform admin required' using errcode = '42501';
  end if;
  if char_length(trim(coalesce(p_note, ''))) not between 3 and 500 then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  r := app.plan_change_lock(p_request);
  if r.status <> 'stalled' then
    raise exception 'NOT_STALLED: request is %', r.status using errcode = 'P0001';
  end if;
  if app.subscription_change_pending(r.subscription_id) then
    raise exception 'CHANGE_PENDING: resolve the subscription change first' using errcode = 'P0001';
  end if;
  update public.plan_change_requests set status = 'closed', status_reason = 'staff' where id = r.id
  returning * into r;
  perform app.audit(r.organisation_id, p_admin, 'admin', 'billing.plan_change_closed', 'plan_change_requests',
    r.id::text, jsonb_build_object('note', trim(p_note)));
  return app.plan_change_json(r);
end;
$$;

-- ---------------------------------------------------------------------------
-- Changed signatures (spec §6.3a): drop the exact old signature, create the one new signature.
-- ---------------------------------------------------------------------------
drop function public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz,
  timestamptz, timestamptz, boolean, timestamptz, text, text);
create function public.observe_subscription(
  p_org uuid, p_stripe_subscription_id text, p_price_id text, p_product_key text,
  p_status public.subscription_status, p_billing_cycle_anchor timestamptz,
  p_current_period_start timestamptz, p_current_period_end timestamptz,
  p_cancel_at_period_end boolean, p_canceled_at timestamptz,
  p_source text, p_event_id text, p_stripe_schedule_id text default null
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
  -- 7.4b begin
  v_accept text;
  v_req public.plan_change_requests;
  -- 7.4b end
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
    -- 7.4b begin
    insert into public.subscription_terms (organisation_id, subscription_id, effective_from, credit_product_id,
      interval, credits_per_period, source)
    values (s.organisation_id, s.id, s.entitlement_start, s.credit_product_id, s.interval, s.credits_per_period, 'initial');
    -- 7.4b end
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

  -- 7.4b begin
  -- A1/A2: accept a difference only if it is exactly the open plan-change request (spec §5.2).
  v_accept := app.try_accept_plan_change(s, cur, rep, v_diffs, p_price_id, p_stripe_schedule_id,
    p_current_period_start, p_billing_cycle_anchor, p_status, p_source, p_event_id);
  if v_accept = 'in_transition' then
    -- Target price reported, period not yet advanced: nothing is written (spec §5.4, §8.3 L-4).
    return jsonb_build_object('status', 'in_transition', 'created', false, 'pending', false, 'held', true,
      'new_changes', '[]'::jsonb, 'terms', app.subscription_terms(s, cur));
  end if;
  if v_accept = 'accepted' then
    -- H-1: re-read the accepted row and product (already locked by this transaction) so that no
    -- later statement writes or returns the old plan; any drift rolls the acceptance back.
    select * into s from public.subscriptions where id = s.id;
    select * into cur from public.credit_products where id = s.credit_product_id;
    select r.* into v_req from public.subscription_terms t
      join public.plan_change_requests r on r.id = t.request_id
     where t.subscription_id = s.id order by t.effective_from desc limit 1;
    if v_req.id is null or v_req.status <> 'applied' or s.credit_product_id <> v_req.to_product_id
       or s.interval <> v_req.to_interval or s.credits_per_period <> v_req.to_credits
       or cur.id is distinct from v_req.to_product_id then
      raise exception 'PLAN_CHANGE_ACCEPTANCE_DRIFT: stored terms differ from the accepted request'
        using errcode = 'PL003';
    end if;
    v_diffs := '[]'::jsonb;
  end if;
  -- 7.4b end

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

drop function public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb);
create function public.record_invoice_paid(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text,
  p_period_start timestamptz, p_period_end timestamptz, p_payment jsonb, p_product_key text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  v public.payments;
  -- 7.4b begin
  v_product uuid;
  -- 7.4b end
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
  -- 7.4b begin
  -- The payment's product is the product of the terms for the invoice's own period (A3).
  if p_product_key is not null then
    select id into v_product from public.credit_products where key = p_product_key and kind = 'subscription';
    if v_product is null then
      raise exception 'UNKNOWN_PRODUCT: %', p_product_key using errcode = 'P0002';
    end if;
  end if;
  s.credit_product_id := coalesce(v_product, s.credit_product_id);
  -- 7.4b end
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

drop function public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text);
create function public.record_invoice_non_standard(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text,
  p_period_start timestamptz, p_period_end timestamptz, p_payment jsonb,
  p_billed_product_key text, p_reason text, p_product_key text default null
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
  -- 7.4b begin
  -- Without a billed plan, the product of the terms for the invoice's own period (A3).
  if p_billed_product_key is null and p_product_key is not null then
    select id into v_product from public.credit_products where key = p_product_key and kind = 'subscription';
  end if;
  -- 7.4b end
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

drop function public.record_payment_failed(uuid, text, text, jsonb);
create function public.record_payment_failed(
  p_org uuid, p_stripe_subscription_id text, p_stripe_invoice_id text, p_payment jsonb, p_product_key text default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  s public.subscriptions;
  v public.payments;
  -- 7.4b begin
  v_product uuid;
  -- 7.4b end
begin
  select * into s from public.subscriptions
   where stripe_subscription_id = p_stripe_subscription_id and organisation_id = p_org;
  -- 7.4b begin
  -- The failed payment's product is the product of the terms for the invoice's own period (A3).
  if p_product_key is not null then
    select id into v_product from public.credit_products where key = p_product_key and kind = 'subscription';
  end if;
  s.credit_product_id := coalesce(v_product, s.credit_product_id);
  -- 7.4b end
  v := app.upsert_payment(p_org, 'subscription_invoice', 'failed', s.credit_product_id, s.id,
                          null, p_stripe_invoice_id, p_payment);
  return v.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Same-signature changes (grants kept): the credit-free P12 hook only.
-- ---------------------------------------------------------------------------
create or replace function public.record_charge_refund(
  p_payment_intent text, p_charge text, p_amount_refunded_total integer, p_reason text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  v_target integer;
  v_done integer;
  v_delta_amount integer;
  v_result jsonb;
  v_key text;
begin
  v := app.payment_for_charge(p_payment_intent, p_charge);
  if v.id is null then
    return jsonb_build_object('status', 'unknown_payment');
  end if;
  perform app.lock_balance(v.organisation_id);
  select * into v from public.payments where id = v.id for update;
  v_delta_amount := least(greatest(p_amount_refunded_total, 0), v.amount_total_minor) - v.amount_refunded_minor;
  if v_delta_amount <= 0 then
    return jsonb_build_object('status', 'duplicate', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;
  v_key := 'refund:' || coalesce(p_charge, p_payment_intent) || ':' || p_amount_refunded_total;

  if v.kind = 'credit_pack' then
    v_target := case when v.amount_total_minor = 0 then v.credits_granted
                     else ceil(v.credits_granted::numeric * least(p_amount_refunded_total, v.amount_total_minor)
                               / v.amount_total_minor)::int end;
    v_done := v.credits_clawed_back + v.refund_shortfall;
    v_result := public.refund_purchase(v.id, greatest(v_target - v_done, 0), v_delta_amount,
                                       coalesce(p_reason, 'Stripe refund'), v_key);
  elsif p_amount_refunded_total >= v.amount_total_minor then
    v_result := public.void_allowance_for_refund(v.id, coalesce(p_reason, 'Stripe refund'), v_key);
    -- 7.4b begin
    -- P12: a full refund of the current period withdraws an open plan-change request (credit-free).
    perform app.withdraw_plan_change_for_payment(v.id, 'refund');
    -- 7.4b end
  else
    update public.payments
       set amount_refunded_minor = amount_refunded_minor + v_delta_amount, status = 'partially_refunded'
     where id = v.id;
    perform app.audit(v.organisation_id, null, 'stripe', 'billing.review_required', 'payments', v.id::text,
      jsonb_build_object('reason', 'partial refund of a subscription invoice', 'amount_refunded_total', p_amount_refunded_total));
    v_result := jsonb_build_object('partial', true);
  end if;
  if v.dispute_status = 'open' then
    -- Keep the dispute visible; the refund is recorded separately.
    update public.payments set status = 'disputed' where id = v.id;
  end if;
  return v_result || jsonb_build_object('status', 'applied', 'payment_id', v.id, 'organisation_id', v.organisation_id);
end;
$$;

create or replace function public.record_dispute(
  p_payment_intent text, p_charge text, p_dispute text, p_stripe_status text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments;
  v_state text;
  v_prev text;
  v_hold jsonb;
  v_release jsonb;
begin
  v := app.payment_for_charge(p_payment_intent, p_charge);
  if v.id is null then
    return jsonb_build_object('status', 'unknown_payment');
  end if;
  v_state := case when p_stripe_status in ('won', 'warning_closed') then 'won'
                  when p_stripe_status = 'lost' then 'lost'
                  else 'open' end;
  perform app.lock_balance(v.organisation_id);
  select * into v from public.payments where id = v.id for update;
  v_prev := case when v.stripe_dispute_id is not distinct from p_dispute then v.dispute_status end;
  if v_prev is not distinct from v_state or v_prev in ('won', 'lost') then
    return jsonb_build_object('status', 'duplicate', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;
  if v.dispute_status = 'open' and v.stripe_dispute_id is distinct from p_dispute then
    -- A second dispute on one payment cannot happen in Stripe; never guess.
    perform app.audit(v.organisation_id, null, 'stripe', 'billing.review_required', 'payments', v.id::text,
      jsonb_build_object('reason', 'second dispute on one payment', 'stripe_dispute_id', p_dispute));
    return jsonb_build_object('status', 'review', 'payment_id', v.id, 'organisation_id', v.organisation_id);
  end if;

  update public.payments set
    stripe_dispute_id = p_dispute,
    dispute_status = v_state,
    status_before_dispute = coalesce(status_before_dispute, case when status <> 'disputed' then status end),
    status = case when v_state = 'won' then coalesce(status_before_dispute, case when status <> 'disputed' then status end, 'paid')
                  else 'disputed' end
  where id = v.id;
  perform app.audit(v.organisation_id, null, 'stripe', 'billing.dispute_' || v_state, 'payments', v.id::text,
    jsonb_build_object('stripe_dispute_id', p_dispute, 'stripe_status', p_stripe_status, 'previous', v_prev));

  if v_prev is null and v_state in ('open', 'lost') then
    v_hold := app.dispute_hold(v.id, p_dispute);
  end if;
  if v_state = 'open' then
    perform app.audit(v.organisation_id, null, 'stripe', 'billing.review_required', 'payments', v.id::text,
      jsonb_build_object('reason', 'dispute opened'));
  elsif v_state in ('won', 'lost') then
    v_release := app.dispute_release(v.id, p_dispute, v_state = 'lost');
  end if;
  -- 7.4b begin
  -- P12: a lost dispute of the current period withdraws an open plan-change request (credit-free).
  if v_state = 'lost' then
    perform app.withdraw_plan_change_for_payment(v.id, 'dispute_lost');
  end if;
  -- 7.4b end
  return jsonb_build_object('status', 'applied', 'dispute', v_state, 'previous', v_prev, 'payment_id', v.id,
                            'organisation_id', v.organisation_id, 'hold', v_hold, 'release', v_release);
end;
$$;

-- ---------------------------------------------------------------------------
-- Permissions (SEC-L5: no default PUBLIC EXECUTE). Public functions: service_role only.
-- Private app functions: nobody but their owner (called from security definer functions).
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'public.observe_subscription(uuid, text, text, text, public.subscription_status, timestamptz, timestamptz, timestamptz, boolean, timestamptz, text, text, text)',
    'public.record_invoice_paid(uuid, text, text, timestamptz, timestamptz, jsonb, text)',
    'public.record_invoice_non_standard(uuid, text, text, timestamptz, timestamptz, jsonb, text, text, text)',
    'public.record_payment_failed(uuid, text, text, jsonb, text)',
    'public.plan_changes_enabled()',
    'public.subscription_terms_for_invoice(uuid, text, timestamptz)',
    'public.begin_plan_change(uuid, uuid, text, text, uuid, jsonb)',
    'public.record_plan_change_schedule(uuid, text)',
    'public.fail_plan_change(uuid, text)',
    'public.confirm_plan_change(uuid, text)',
    'public.withdraw_plan_change(uuid, text, uuid, text)',
    'public.mark_plan_change_released(uuid, text)',
    'public.audit_plan_change_schedule(uuid, text, text)',
    'public.plan_change_request_for_period(uuid)',
    'public.sweep_plan_changes(timestamptz)',
    'public.resolve_stalled_plan_change(uuid, uuid, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array[
    'app.subscription_terms_at(uuid, timestamptz)',
    'app.plan_change_lock(uuid)',
    'app.plan_change_owner_audit(public.plan_change_requests, text, uuid, uuid)',
    'app.plan_change_json(public.plan_change_requests)',
    'app.try_accept_plan_change(public.subscriptions, public.credit_products, public.credit_products, jsonb, text, text, timestamptz, timestamptz, public.subscription_status, text, text)',
    'app.withdraw_plan_change_for_payment(uuid, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Postconditions (spec §6.3a step 4): one signature per changed name; EXECUTE check by OID.
-- ---------------------------------------------------------------------------
do $$
declare
  v_name text;
  v_oid oid;
  v_args text;
  v_expected jsonb := jsonb_build_object(
    'observe_subscription', 'uuid, text, text, text, subscription_status, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean, timestamp with time zone, text, text, text',
    'record_invoice_paid', 'uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb, text',
    'record_invoice_non_standard', 'uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb, text, text, text',
    'record_payment_failed', 'uuid, text, text, jsonb, text',
    'record_charge_refund', 'text, text, integer, text',
    'record_dispute', 'text, text, text, text',
    'plan_changes_enabled', '',
    'subscription_terms_for_invoice', 'uuid, text, timestamp with time zone',
    'begin_plan_change', 'uuid, uuid, text, text, uuid, jsonb',
    'record_plan_change_schedule', 'uuid, text',
    'fail_plan_change', 'uuid, text',
    'confirm_plan_change', 'uuid, text',
    'withdraw_plan_change', 'uuid, text, uuid, text',
    'mark_plan_change_released', 'uuid, text',
    'audit_plan_change_schedule', 'uuid, text, text',
    'plan_change_request_for_period', 'uuid',
    'sweep_plan_changes', 'timestamp with time zone',
    'resolve_stalled_plan_change', 'uuid, uuid, text');
begin
  for v_name, v_args in select key, value #>> '{}' from jsonb_each(v_expected) loop
    if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name) <> 1 then
      raise exception 'M7_4B_POSTCONDITION: public.% must have exactly one signature', v_name;
    end if;
    select p.oid into v_oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name;
    if coalesce((select string_agg(format_type(a.t, null), ', ' order by a.o)
          from unnest((select p.proargtypes::oid[] from pg_proc p where p.oid = v_oid)) with ordinality a(t, o)), '')
       <> v_args then
      raise exception 'M7_4B_POSTCONDITION: public.% has an unexpected argument list', v_name;
    end if;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception 'M7_4B_POSTCONDITION: public.% is executable by PUBLIC', v_name;
    end if;
    if has_function_privilege('anon', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_POSTCONDITION: public.% is executable by anon', v_name;
    end if;
    if has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_POSTCONDITION: public.% is executable by authenticated', v_name;
    end if;
    if not has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_POSTCONDITION: public.% is not executable by service_role', v_name;
    end if;
  end loop;
  -- Private functions: no customer role and no PUBLIC entry.
  for v_oid in select p.oid from pg_proc p where p.pronamespace = 'app'::regnamespace
                 and p.proname in ('subscription_terms_at', 'plan_change_lock', 'plan_change_owner_audit',
                   'plan_change_json', 'try_accept_plan_change', 'withdraw_plan_change_for_payment',
                   'plan_change_requests_guard') loop
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE')
       or has_function_privilege('anon', v_oid, 'EXECUTE')
       or has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'M7_4B_POSTCONDITION: app.% is executable by a customer role', v_oid::regproc;
    end if;
  end loop;
  if (select count(*) from pg_proc p where p.pronamespace = 'app'::regnamespace
        and p.proname in ('subscription_terms_at', 'plan_change_lock', 'plan_change_owner_audit',
          'plan_change_json', 'try_accept_plan_change', 'withdraw_plan_change_for_payment',
          'plan_change_requests_guard')) <> 7 then
    raise exception 'M7_4B_POSTCONDITION: private functions missing or overloaded';
  end if;
  if app.feature_enabled('plan_changes') then
    raise exception 'M7_4B_POSTCONDITION: plan_changes must be off';
  end if;
  if exists (select 1 from public.subscriptions s where not exists (
               select 1 from public.subscription_terms t where t.subscription_id = s.id)) then
    raise exception 'M7_4B_POSTCONDITION: initial terms missing';
  end if;
end $$;
