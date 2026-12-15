# Database schema (design)

Status: **proposed, awaiting review** (2026-12-15). Migrations are written in Milestone 1 from this document.

Conventions: `id uuid primary key default gen_random_uuid()`, `created_at`/`updated_at timestamptz not null default now()` (an `updated_at` trigger), money as `integer` minor units with a `currency char(3)`, and enums as Postgres enums. Every customer-owned table has `organisation_id uuid not null references organisations(id)` plus an index on it. Child tables repeat `organisation_id` instead of deriving it through joins, which keeps RLS policies simple, fast and identical everywhere. A trigger checks that a child's `organisation_id` equals its parent's.

## 1. Entity relationships

```
auth.users 1─1 profiles
profiles  *─* organisations            via organisation_members(role)
organisations 1─* responsible_persons
organisations 1─* products 1─* product_formulations 1─* ingredients
products 1─* pif_records (one per market: GB | NI | EU)
pif_records ─► regulatory_profiles (pinned version)
pif_records 1─* pif_sections (one per wizard step)
pif_records 1─* pif_documents 1─* document_extractions
pif_records 1─* pif_versions (immutable snapshots) 1─* validation_results
pif_versions 1─* generation_jobs ─1 credit_reservations
regulatory_profiles 1─* regulatory_rules

organisations 1─* subscriptions 1─* subscription_allowances
organisations 1─1 credit_balances
organisations 1─* credit_transactions / credit_reservations / payments
credit_products 1─* payments
stripe_events (global, service-only)
audit_logs, ai_usage_events (per org)
platform_admins (global, service-only)
```

## 2. Identity and tenancy

| Table | Key columns | Constraints and notes |
|---|---|---|
| `profiles` | `id = auth.users.id`, `full_name`, `locale`, `marketing_opt_in`, `deleted_at` | Created by a trigger on `auth.users` insert |
| `organisations` | `name`, `legal_name`, `company_number`, `vat_number`, address fields, `country`, `stripe_customer_id unique`, `storage_quota_bytes`, `storage_used_bytes`, `deleted_at` | Created with an `owner` member in one RPC at signup |
| `organisation_members` | `organisation_id`, `user_id`, `role member_role` (`owner`,`admin`,`editor`,`viewer`) | `unique(organisation_id,user_id)`. A trigger keeps at least one owner. |
| `organisation_invitations` | `email`, `role`, `token_hash`, `expires_at`, `accepted_at` | *Added:* needed for team members. Can be deferred if v1 is single-user. |
| `platform_admins` | `user_id pk`, `granted_by`, `granted_at` | *Added:* staff access is a separate table, never a JWT claim a user could edit. No RLS grants. |

## 3. Product and PIF data

| Table | Key columns | Notes |
|---|---|---|
| `responsible_persons` | `name`, `address`, `country`, `email`, `market_scope market[]` | *Added:* "My Business" needs reusable RP and manufacturer records. NI/EU require an RP established in NI/EU. A deterministic rule checks this. |
| `products` | `name`, `brand`, `category`, `product_type`, `intended_purpose`, `description`, `archived_at` | |
| `product_formulations` | `product_id`, `version_label`, `version_no int`, `status` (`draft`,`locked`), `notes` | `unique(product_id, version_no)`. Locked once used by a generated PIF version. Changes need a new version. |
| `ingredients` | `formulation_id`, `position`, `trade_name`, `inci_name`, `cas_no`, `concentration_value numeric`, `concentration_unit`, `concentration_original text`, `function`, `supplier_name`, `source_extraction_id` | Original text is kept beside the parsed numeric value. `check(concentration_value between 0 and 100)` when the unit is `%`. |
| `pif_records` | `product_id`, `market market` (`GB`,`NI`,`EU`), `regulatory_profile_id`, `formulation_id`, `responsible_person_id`, `status` (`draft`,`ready`,`generated`,`archived`), `current_step smallint`, `last_autosaved_at` | `unique(product_id, market)` for non-archived rows (partial index) |
| `pif_sections` | `pif_record_id`, `step smallint 1..7`, `data jsonb`, `schema_version int`, `completed bool`, `updated_by` | `unique(pif_record_id, step)`. JSONB is validated by zod on write and by a `CHECK (jsonb_typeof(data)='object')`. Autosave is an upsert. |
| `pif_documents` | `pif_record_id` (nullable for org-level docs, e.g. a GMP certificate), `kind doc_kind` (`cpsr`,`stability`,`micro`,`packaging`,`gmp`,`claims_evidence`,`animal_testing`,`supplier_spec`,`sds`,`coa`,`other`,`generated_pif`), `storage_bucket`, `storage_path`, `original_filename`, `mime_type`, `size_bytes`, `sha256`, `status` (`quarantined`,`available`,`rejected`), `scan_result`, `uploaded_by`, `pif_version_id` (generated only), `is_professionally_signed bool` (user declaration, for CPSRs) | Never updated in place except status. A replacement is a new row with `supersedes_id`. |
| `document_extractions` | `document_id`, `engine`, `model`, `prompt_version`, `input_sha256`, `output jsonb`, `field_confidences jsonb`, `status` (`proposed`,`confirmed`,`rejected`,`superseded`), `confirmed_by`, `confirmed_at` | The cache key is `(input_sha256, engine, prompt_version, model)`. |
| `pif_versions` | `pif_record_id`, `version_no`, `snapshot jsonb` (sections + formulation + RP + document index + profile version), `snapshot_sha256`, `regulatory_profile_id`, `completeness_status` (`complete`,`incomplete`), `created_by` | `unique(pif_record_id, version_no)`. **Immutable** (trigger blocks UPDATE except linking the generated document). |
| `validation_results` | `pif_version_id` (or `pif_record_id` for draft checks), `rule_id`, `rule_code`, `severity` (`blocking`,`warning`,`info`), `outcome` (`pass`,`fail`,`not_applicable`), `message`, `evidence_refs jsonb` | Written by the deterministic checker only |
| `generation_jobs` | `pif_version_id`, `reservation_id`, `status` (`queued`,`running`,`succeeded`,`failed`,`cancelled`), `attempts`, `next_attempt_at`, `locked_at`, `error_code`, `error_detail`, `output_document_id` | Claimed with `FOR UPDATE SKIP LOCKED` |
| `extraction_jobs` | `document_id`, `engine`, `status`, `attempts`, `error_code` | *Added:* same queue pattern for AI work |

## 4. Regulatory

| Table | Key columns | Notes |
|---|---|---|
| `regulatory_profiles` | `market`, `version`, `legal_basis text[]`, `effective_from`, `status` (`draft`,`approved`,`retired`), `reviewed_by`, `reviewed_at`, `review_reference` | `unique(market, version)`. Only `approved` profiles can be chosen in production. Readable by all authenticated users. |
| `regulatory_rules` | `profile_id`, `code` (e.g. `PIF.CPSR.PRESENT`), `section`, `severity`, `rule_type` (`document_present`,`field_present`,`field_matches`,`custom`), `params jsonb`, `guidance_md` | `unique(profile_id, code)`. The `custom` type maps to a named TypeScript function, so there is no `eval`. |

Profiles and rules are **seeded from version-controlled files** in `lib/regulatory/profiles/{gb,ni,eu}/vN.ts` and loaded by a migration or seed script. The git history is the review trail.

## 5. Billing and credits

| Table | Key columns | Notes |
|---|---|---|
| `credit_products` | `key unique` (`plan_monthly`,`plan_annual`,`credits_1`…`credits_25`), `kind` (`subscription`,`credit_pack`), `credits int`, `amount_minor int`, `currency`, `interval` (null, `month`, `year`), `stripe_price_id unique`, `active` | Synced from env config. Old rows are deactivated, never deleted. |
| `subscriptions` | `stripe_subscription_id unique`, `credit_product_id`, `status` (Stripe statuses), `interval`, `billing_cycle_anchor`, `current_period_start/end`, `cancel_at_period_end`, `canceled_at`, `entitlement_start`, `paid_through`, `credits_per_period int default 5` | Partial unique index: one non-terminal subscription per org |
| `subscription_allowances` | `subscription_id`, `period_index int`, `period_start`, `period_end`, `granted`, `consumed`, `held`, `expired`, `status` (`active`,`expired`,`voided`) | `unique(subscription_id, period_index)`. `check(consumed+held+expired <= granted and all >= 0)`. |
| `credit_balances` | `organisation_id pk`, `purchased_available`, `purchased_held`, `allowance_available` (cache), `updated_at` | `check(>= 0)`. This is the lock row. |
| `credit_reservations` | `source`, `allowance_id`, `pif_version_id`, `status` (`held`,`consumed`,`released`), `expires_at`, `idempotency_key unique`, `created_by` | Partial unique `(pif_version_id) where status='held'` |
| `credit_transactions` | see `docs/billing/credit-engine.md` §5 | Append-only (trigger). `idempotency_key unique`. Index `(organisation_id, created_at desc)`. |
| `payments` | `credit_product_id`, `kind` (`subscription_invoice`,`credit_pack`), `stripe_checkout_session_id unique`, `stripe_invoice_id unique`, `stripe_payment_intent_id`, `amount_minor`, `currency`, `tax_minor`, `status` (`paid`,`refunded`,`partially_refunded`,`failed`,`disputed`), `credits_granted`, `credits_clawed_back`, `refund_shortfall` | |
| `stripe_events` | `id text pk` (Stripe event ID), `type`, `livemode`, `api_version`, `payload jsonb`, `status` (`received`,`processed`,`failed`), `attempts`, `error`, `received_at`, `processed_at` | Service-only. Payload retention is 90 days. |

## 6. Observability and audit

| Table | Notes |
|---|---|
| `audit_logs` | `organisation_id` (nullable for platform events), `actor_user_id`, `actor_type` (`user`,`admin`,`system`,`stripe`), `action`, `target_table`, `target_id`, `metadata jsonb`, `ip_hash`, `created_at`. Append-only. Written by SQL functions and server code. Members can read their own org's entries. |
| `ai_usage_events` | *Added:* `organisation_id`, `engine`, `model`, `input_tokens`, `output_tokens`, `cost_micro_gbp`, `document_id`, `pif_record_id`, `cache_hit`. Feeds budgets, cost per completed PIF and the admin dashboard. |

## 7. RLS pattern (every customer-owned table)

```sql
alter table x enable row level security;
-- helper: security definer, stable, search_path = ''
create function app.has_org_role(org uuid, min_role member_role) returns boolean …;

create policy x_select on x for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
create policy x_write  on x for insert to authenticated
  with check (app.has_org_role(organisation_id, 'editor'));
-- likewise for update (using + with check); delete only where product logic allows
```

These tables are **select-only** for `authenticated`, with no insert, update or delete policies:
`subscriptions`, `subscription_allowances`, `credit_balances`, `credit_transactions`,
`credit_reservations`, `payments`, `generation_jobs`, `pif_versions`, `validation_results`,
`audit_logs`, `ai_usage_events`. All writes go through `SECURITY DEFINER` functions whose
`EXECUTE` is revoked from `public`, `anon` and `authenticated` and granted only to `service_role`.

`stripe_events` and `platform_admins` have RLS enabled with **no policies**, so they are
service-only.

## 8. SQL functions (Milestones 1 and 4)

`create_organisation_with_owner`, `ensure_current_allowance`, `reserve_generation_credit`,
`commit_generation`, `release_reservation`, `sweep_expired_reservations`,
`grant_purchased_credits`, `record_subscription_invoice_paid`, `sync_subscription`,
`refund_purchase`, `void_allowance_for_refund`, `admin_adjust_credits` (requires reason, writes
audit), `claim_next_job`, `reconcile_balances` (report only).

All are `SECURITY DEFINER`, `set search_path = ''`, use schema-qualified names, take an
idempotency key and return a typed result row.

## 9. Retention and deletion

- Soft delete (`deleted_at`) for organisations and products. Generated PIFs and originals are
  never hard-deleted by product flows.
- An account deletion request starts an export (zip of all documents plus JSON), then a 30-day
  grace period, then a hard delete of storage objects and rows. Ledger and payment rows are kept
  for the statutory accounting period with personal data minimised. The policy needs legal review.
