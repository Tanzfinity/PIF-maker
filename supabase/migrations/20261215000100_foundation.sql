-- PIF Studio — Migration 1: foundation (internal schema, enums, helpers)
-- See docs/database/schema.md. Internal helpers live in schema `app`, which is NOT exposed
-- through the Data API. Callable RPCs live in `public` with EXECUTE granted to service_role only.

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
-- Order matters: comparison operators use declaration order (viewer < editor < admin < owner).
create type public.member_role as enum ('viewer', 'editor', 'admin', 'owner');
create type public.customer_type as enum ('consumer', 'business');
create type public.vat_number_status as enum ('none', 'unverified', 'valid', 'invalid');
create type public.ai_consent_scope as enum ('general_documents', 'formulation_data');
create type public.market as enum ('GB', 'NI', 'EU');
create type public.formulation_status as enum ('draft', 'locked');
create type public.profile_status as enum ('draft', 'approved', 'retired');
create type public.rule_severity as enum ('blocking', 'warning', 'info');
create type public.rule_type as enum ('document_present', 'field_present', 'field_matches', 'custom');
create type public.pif_lifecycle_status as enum ('draft', 'generated', 'archived');
create type public.documentation_status as enum ('incomplete', 'documentation_supplied');
create type public.cpsr_status as enum ('missing', 'uploaded_pending_declaration', 'uploaded_declared_signed');
create type public.document_kind as enum (
  'cpsr', 'stability', 'micro', 'packaging', 'gmp', 'claims_evidence', 'animal_testing',
  'supplier_spec', 'sds', 'coa', 'formula_sheet', 'other', 'generated_pif'
);
create type public.document_status as enum ('quarantined', 'available', 'rejected', 'integrity_failed');
create type public.document_source_type as enum (
  'safety_assessor', 'manufacturer', 'supplier', 'laboratory', 'customer', 'system', 'other'
);
create type public.signature_integrity as enum ('not_signed', 'intact', 'broken', 'unknown');
create type public.confidentiality as enum ('standard', 'confidential_formulation');
create type public.extraction_status as enum ('proposed', 'confirmed', 'rejected', 'superseded');
create type public.charge_type as enum ('credit', 'free_minor_revision', 'free_correction');
create type public.validation_outcome as enum ('pass', 'fail', 'not_applicable');
create type public.generation_kind as enum ('version', 'rerender');
create type public.generation_status as enum ('queued', 'running', 'succeeded', 'failed', 'dead', 'cancelled');
create type public.credit_product_kind as enum ('subscription', 'credit_pack');
create type public.billing_interval as enum ('month', 'year');
create type public.subscription_status as enum (
  'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused'
);
create type public.allowance_status as enum ('active', 'expired', 'voided');
create type public.credit_source as enum ('subscription', 'purchased');
create type public.reservation_status as enum ('held', 'consumed', 'released');
create type public.ledger_type as enum (
  'subscription_allocation', 'subscription_expiry', 'purchase_allocation', 'reservation',
  'release', 'pif_generation', 'refund', 'admin_adjustment'
);
create type public.payment_kind as enum ('subscription_invoice', 'credit_pack');
create type public.payment_status as enum (
  'pending', 'paid', 'failed', 'refunded', 'partially_refunded', 'disputed'
);
create type public.tax_mode as enum ('off', 'stripe_tax');
create type public.stripe_event_status as enum ('received', 'processed', 'failed');
create type public.job_status as enum ('queued', 'running', 'retry_scheduled', 'succeeded', 'dead', 'cancelled');
create type public.actor_type as enum ('user', 'admin', 'system', 'stripe');

-- ---------------------------------------------------------------------------
-- Clock (overridable in tests only)
-- ---------------------------------------------------------------------------
-- A single-row table that only the database owner can write. Application roles cannot change it.
-- Tests connect as the owner to simulate time (e.g. 13 months of an annual plan).
create table app.clock_override (
  singleton boolean primary key default true check (singleton),
  fixed_now timestamptz not null
);
revoke all on app.clock_override from public;

create or replace function app.now() returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select coalesce((select fixed_now from app.clock_override where singleton), now());
$$;
grant execute on function app.now() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Generic triggers
-- ---------------------------------------------------------------------------
create or replace function app.set_updated_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Rejects any UPDATE or DELETE. Used for append-only tables (ledger, audit, change history).
create or replace function app.reject_mutation() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'IMMUTABLE: % on %.% is not allowed', tg_op, tg_table_schema, tg_table_name
    using errcode = 'P0001';
end;
$$;
