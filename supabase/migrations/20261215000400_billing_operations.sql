-- PIF Studio — Migration 4: billing, credits, jobs, audit, change history, AI usage, rate limits.
-- See docs/billing/credit-engine.md. All writes to these tables happen through SECURITY
-- DEFINER functions (later migrations); customers can only read their own rows.

create table public.credit_products (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z0-9_]+$'),
  kind public.credit_product_kind not null,
  credits integer not null check (credits > 0),
  amount_minor integer not null check (amount_minor >= 0),
  currency char(3) not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  interval public.billing_interval,
  stripe_price_id text unique,
  tax_behavior text not null default 'inclusive' check (tax_behavior in ('inclusive', 'exclusive')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check ((kind = 'subscription') = (interval is not null))
);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  stripe_subscription_id text not null unique,
  credit_product_id uuid not null references public.credit_products (id),
  status public.subscription_status not null,
  interval public.billing_interval not null,
  billing_cycle_anchor timestamptz not null,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  canceled_at timestamptz,
  entitlement_start timestamptz not null,
  paid_through timestamptz,
  credits_per_period integer not null default 5 check (credits_per_period > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id)
);
create unique index subscriptions_one_live_per_org
  on public.subscriptions (organisation_id)
  where status not in ('canceled', 'incomplete_expired');

create table public.subscription_allowances (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_id uuid not null,
  period_index integer not null check (period_index >= 0),
  period_start timestamptz not null,
  period_end timestamptz not null,
  granted integer not null check (granted >= 0),
  consumed integer not null default 0 check (consumed >= 0),
  held integer not null default 0 check (held >= 0),
  expired integer not null default 0 check (expired >= 0),
  status public.allowance_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (subscription_id, period_index),
  check (period_end > period_start),
  check (consumed + held + expired <= granted),
  foreign key (subscription_id, organisation_id) references public.subscriptions (id, organisation_id)
);
create index subscription_allowances_org_idx on public.subscription_allowances (organisation_id, status);

create table public.credit_balances (
  organisation_id uuid primary key references public.organisations (id) on delete restrict,
  purchased_available integer not null default 0 check (purchased_available >= 0),
  purchased_held integer not null default 0 check (purchased_held >= 0),
  allowance_available integer not null default 0 check (allowance_available >= 0),
  updated_at timestamptz not null default now()
);

create or replace function app.create_credit_balance() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.credit_balances (organisation_id) values (new.id);
  return new;
end;
$$;
create trigger organisations_credit_balance after insert on public.organisations
  for each row execute function app.create_credit_balance();

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  credit_product_id uuid references public.credit_products (id),
  kind public.payment_kind not null,
  subscription_id uuid references public.subscriptions (id),
  stripe_checkout_session_id text unique,
  stripe_invoice_id text unique,
  stripe_payment_intent_id text,
  stripe_charge_id text,
  status public.payment_status not null,
  amount_subtotal_minor integer not null default 0 check (amount_subtotal_minor >= 0),
  amount_tax_minor integer not null default 0 check (amount_tax_minor >= 0),
  amount_total_minor integer not null default 0 check (amount_total_minor >= 0),
  amount_refunded_minor integer not null default 0 check (amount_refunded_minor >= 0),
  currency char(3) not null default 'GBP',
  tax_mode public.tax_mode not null default 'off',
  tax_behavior text not null default 'inclusive',
  customer_country char(2),
  customer_type public.customer_type,
  customer_vat_number text,
  tax_breakdown jsonb not null default '[]',
  location_evidence jsonb not null default '{}',
  period_start timestamptz,
  period_end timestamptz,
  credits_granted integer not null default 0 check (credits_granted >= 0),
  credits_clawed_back integer not null default 0 check (credits_clawed_back >= 0),
  refund_shortfall integer not null default 0 check (refund_shortfall >= 0),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (credits_clawed_back + refund_shortfall <= credits_granted),
  check (amount_refunded_minor <= amount_total_minor),
  check (stripe_checkout_session_id is not null or stripe_invoice_id is not null)
);
create index payments_org_idx on public.payments (organisation_id, created_at desc);

create table public.stripe_events (
  id text primary key,
  type text not null,
  livemode boolean not null,
  api_version text,
  payload jsonb not null,
  status public.stripe_event_status not null default 'received',
  attempts integer not null default 0,
  error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

-- ---------------------------------------------------------------------------
-- Generic job queue (docs/architecture/overview.md §4)
-- ---------------------------------------------------------------------------
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind ~ '^[a-z_]+$'),
  organisation_id uuid references public.organisations (id) on delete cascade,
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  idempotency_key text not null unique,
  status public.job_status not null default 'queued',
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts >= 1),
  run_after timestamptz not null default now(),
  timeout_seconds integer not null default 60 check (timeout_seconds between 1 and 900),
  lease_token uuid,
  locked_by text,
  locked_until timestamptz,
  last_error_code text,
  last_error_detail text,
  result jsonb,
  dead_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'running') = (lease_token is not null))
);
create index jobs_due_idx on public.jobs (status, run_after);
create index jobs_org_idx on public.jobs (organisation_id);

-- ---------------------------------------------------------------------------
-- Generation attempts and credit reservations
-- ---------------------------------------------------------------------------
create table public.credit_reservations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  source public.credit_source not null,
  allowance_id uuid references public.subscription_allowances (id),
  pif_version_id uuid not null,
  status public.reservation_status not null default 'held',
  expires_at timestamptz not null,
  idempotency_key text not null unique,
  created_by uuid references auth.users (id) on delete set null,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((source = 'subscription') = (allowance_id is not null)),
  check ((status = 'held') = (settled_at is null)),
  foreign key (pif_version_id, organisation_id) references public.pif_versions (id, organisation_id)
);
create unique index credit_reservations_one_held_per_version
  on public.credit_reservations (pif_version_id) where status = 'held';
create index credit_reservations_org_idx on public.credit_reservations (organisation_id, status);

create table public.generation_jobs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  pif_version_id uuid not null,
  kind public.generation_kind not null default 'version',
  reservation_id uuid references public.credit_reservations (id),
  job_id uuid references public.jobs (id),
  status public.generation_status not null default 'queued',
  attempt_count integer not null default 0,
  error_code text,
  output_document_id uuid references public.pif_documents (id),
  idempotency_key text not null unique,
  requested_by uuid references auth.users (id) on delete set null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (pif_version_id, organisation_id) references public.pif_versions (id, organisation_id)
);
create unique index generation_jobs_one_active_per_version
  on public.generation_jobs (pif_version_id) where status in ('queued', 'running');
create index generation_jobs_org_idx on public.generation_jobs (organisation_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Ledger (append-only)
-- ---------------------------------------------------------------------------
create table public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  actor_user_id uuid,
  type public.ledger_type not null,
  source public.credit_source not null,
  quantity integer not null,
  available_before integer not null,
  available_after integer not null,
  held_before integer not null,
  held_after integer not null,
  allowance_id uuid references public.subscription_allowances (id),
  reservation_id uuid references public.credit_reservations (id),
  payment_id uuid references public.payments (id),
  pif_version_id uuid,           -- intentionally no FK: ledger rows outlive anything they mention
  stripe_object_id text,
  idempotency_key text not null unique,
  reason text,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check (available_after = available_before + quantity),
  check (available_after >= 0 and held_after >= 0),
  check (type not in ('admin_adjustment', 'refund') or char_length(coalesce(reason, '')) >= 3),
  check ((source = 'subscription') = (allowance_id is not null))
);
create index credit_transactions_org_idx on public.credit_transactions (organisation_id, created_at desc);
create trigger credit_transactions_append_only before update or delete on public.credit_transactions
  for each row execute function app.reject_mutation();

-- ---------------------------------------------------------------------------
-- Audit, change history, AI usage, rate limits
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations (id) on delete set null,
  actor_user_id uuid,
  actor_type public.actor_type not null,
  action text not null,
  target_table text,
  target_id text,
  metadata jsonb not null default '{}',
  ip_hash text,
  created_at timestamptz not null default now()
);
create index audit_logs_org_idx on public.audit_logs (organisation_id, created_at desc);
create trigger audit_logs_append_only before update on public.audit_logs
  for each row execute function app.reject_mutation();

create table public.change_history (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  table_name text not null,
  row_id uuid not null,
  operation text not null check (operation in ('insert', 'update', 'delete')),
  changed_fields text[] not null default '{}',
  old_values jsonb,
  new_values jsonb,
  actor_user_id uuid,
  created_at timestamptz not null default now()
);
create index change_history_row_idx on public.change_history (table_name, row_id, id);
create index change_history_org_idx on public.change_history (organisation_id, created_at desc);
create trigger change_history_append_only before update on public.change_history
  for each row execute function app.reject_mutation();

create table public.ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  engine text not null,
  model text,
  prompt_version text,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_micro_gbp bigint not null default 0,
  latency_ms integer,
  cache_hit boolean not null default false,
  outcome text not null,
  document_id uuid,
  pif_record_id uuid,
  consent_id uuid references public.organisation_ai_consents (id),
  created_at timestamptz not null default now()
);
create index ai_usage_events_org_idx on public.ai_usage_events (organisation_id, created_at desc);

create table public.rate_limit_buckets (
  key text not null,
  window_start timestamptz not null,
  count integer not null default 0,
  primary key (key, window_start)
);

-- updated_at triggers
create trigger subscriptions_updated_at before update on public.subscriptions for each row execute function app.set_updated_at();
create trigger subscription_allowances_updated_at before update on public.subscription_allowances for each row execute function app.set_updated_at();
create trigger credit_balances_updated_at before update on public.credit_balances for each row execute function app.set_updated_at();
create trigger payments_updated_at before update on public.payments for each row execute function app.set_updated_at();
create trigger jobs_updated_at before update on public.jobs for each row execute function app.set_updated_at();
create trigger credit_reservations_updated_at before update on public.credit_reservations for each row execute function app.set_updated_at();
create trigger generation_jobs_updated_at before update on public.generation_jobs for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Change history triggers (ADR 0004): every change to product, formulation, ingredient,
-- PIF record, PIF section and Responsible Person data.
-- ---------------------------------------------------------------------------
create or replace function app.record_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'updated_at' - 'created_at' end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'updated_at' - 'created_at' end;
  v_fields text[];
  v_old_changed jsonb;
  v_new_changed jsonb;
  v_org uuid := coalesce((v_new ->> 'organisation_id')::uuid, (v_old ->> 'organisation_id')::uuid);
begin
  if tg_op = 'UPDATE' then
    select array_agg(key order by key),
           jsonb_object_agg(key, v_old -> key),
           jsonb_object_agg(key, v_new -> key)
      into v_fields, v_old_changed, v_new_changed
    from jsonb_object_keys(v_new) as key
    where (v_old -> key) is distinct from (v_new -> key);
    if v_fields is null then
      return null; -- no material column changed (e.g. only updated_at)
    end if;
  elsif tg_op = 'INSERT' then
    v_new_changed := v_new;
    select array_agg(k order by k) into v_fields from jsonb_object_keys(v_new) k;
  else
    v_old_changed := v_old;
    select array_agg(k order by k) into v_fields from jsonb_object_keys(v_old) k;
  end if;

  -- Skip rows whose organisation was deleted in the same statement (cascade).
  if not exists (select 1 from public.organisations where id = v_org) then
    return null;
  end if;

  insert into public.change_history
    (organisation_id, table_name, row_id, operation, changed_fields, old_values, new_values, actor_user_id)
  values
    (v_org, tg_table_name, coalesce((v_new ->> 'id')::uuid, (v_old ->> 'id')::uuid), lower(tg_op),
     coalesce(v_fields, '{}'), v_old_changed, v_new_changed, auth.uid());
  return null;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['products', 'product_formulations', 'ingredients', 'pif_records',
                           'pif_sections', 'responsible_persons'] loop
    execute format(
      'create trigger %I_change_history after insert or update or delete on public.%I
         for each row execute function app.record_change()', t, t);
  end loop;
end;
$$;
