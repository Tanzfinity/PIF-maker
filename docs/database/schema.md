# Database schema (design)

Status: **approved direction** (ADR 0002, ADR 0003, 2026-12-15). Migrations are written in Milestone 1 from
this document; any later change to it needs a migration and an update here.

Conventions:

- `id uuid primary key default gen_random_uuid()` and `created_at`/`updated_at timestamptz`.
- Money is an `integer` in minor units plus `currency char(3)`. Enums are Postgres enums.
- Every customer-owned table has `organisation_id uuid not null references organisations(id)`,
  with an index. Child tables repeat `organisation_id`, so every RLS policy is the same simple
  check. A trigger verifies the child's `organisation_id` matches its parent's.

## 1. Final table list (37 tables)

| Area | Tables |
|---|---|
| Identity and tenancy (6) | `profiles`, `organisations`, `organisation_members`, `organisation_invitations`, `organisation_ai_consents`, `platform_admins` |
| Business and product (4) | `responsible_persons`, `products`, `product_formulations`, `ingredients` |
| PIF (9) | `pif_records`, `pif_sections`, `pif_documents`, `document_extractions`, `ai_suggestions`, `pif_versions`, `validation_results`, `generation_jobs`, `pif_exports` |
| Regulatory (2) | `regulatory_profiles`, `regulatory_rules` |
| Billing and credits (9) | `credit_products`, `subscriptions`, `subscription_allowances`, `credit_balances`, `credit_reservations`, `credit_transactions`, `payments`, `stripe_events`, `checkout_sessions` |
| Operations (7) | `jobs`, `audit_logs`, `change_history`, `ai_usage_events`, `rate_limit_buckets`, `data_requests`, `retention_policies` |

All 23 tables from the brief are present, plus 9 additions (7 justified in ADR 0002; `organisation_ai_consents` in ADR 0003; `change_history` in ADR 0004):
`organisation_invitations`, `platform_admins`, `responsible_persons`, `stripe_events`, `jobs`,
`ai_usage_events` and `rate_limit_buckets`. `extraction_jobs` from the first draft is **removed**
and replaced by the generic `jobs` table. Milestone 2 added `data_requests` (data exports and
account-closure requests) and `retention_policies` (proposed retention, pending legal review; D18).
Milestone 3 added `ai_suggestions` (AI proposals awaiting human review; `docs/architecture/ai-core.md` §5).
Milestone 5 (migration `20261215001900_pdf_engine.sql`) added `pif_exports` (export packages: queued,
ready or failed; one live package per generated PDF; members read, only the worker writes),
`pif_documents.render_metadata`, and the internal `app.completeness_checks` (when completeness was last
recorded, used by the generation eligibility check; `docs/architecture/pdf-engine.md` §4).
Migration `20261215002100_membership_invitations_security.sql` (Milestone 6 Stage 1) adds no
tables: it closes membership injection (SEC-H1), adds `accepted_by`/`revoked_by` to invitations and
the invitation and upload-rejection functions (§3, §9).
Migration `20261215002000_market_notification_reference.sql` adds no tables: step 2 of
`pif_sections.data` gains `notification_system` (the customer's explicit confirmation, `SCPN` or
`CPNP`); `app.notification_system(market)` maps GB to SCPN and NI and EU to CPNP; the trigger
`pif_sections_notification` (`app.check_notification_reference`) refuses a confirmation or a
newly entered reference that names the other market's system (`NOTIFICATION_MARKET_MISMATCH`) and
leaves unchanged existing data alone; the draft `BUSINESS.NOTIFICATION` rules become the custom,
still non-blocking, `notification_reference_market` check (`docs/compliance/market-specific-data.md`).
Migration `20261215001600_ai_safeguards.sql` adds no tables: it adds the D24 guards (triggers on `jobs`,
`ai_usage_events`, `document_extractions`, `ai_suggestions`; a document's `kind` is immutable), cost
reservation in `begin_ai_run`, and evidence-state tracking (`docs/architecture/ai-core.md` §7).
Milestone 4 (`20261215001700_billing_stripe.sql`) added `checkout_sessions` (Checkout sessions the
server created, so a double click or a second tab cannot open two subscription checkouts), and
seeds the approved `credit_products` as reference data (`docs/billing/stripe.md`).

## 2. Relationships

```
auth.users 1─1 profiles
profiles *─* organisations                  via organisation_members(role)
organisations 1─* organisation_invitations   (created in /dashboard/members)
organisations 1─* organisation_ai_consents   (per scope; current = not withdrawn)
organisations 1─1 credit_balances
organisations 1─* responsible_persons, products, pif_records, pif_documents, subscriptions,
                  credit_transactions, credit_reservations, payments, audit_logs, ai_usage_events
products 1─* product_formulations 1─* ingredients
products 1─* pif_records (one active per market GB | NI | EU)
pif_records *─1 regulatory_profiles  (pinned version)      regulatory_profiles 1─* regulatory_rules
pif_records *─1 product_formulations, responsible_persons
pif_records 1─* pif_sections (≤ 7, one per wizard step)
pif_records 1─* pif_documents 1─* document_extractions
pif_records 1─* pif_versions 1─* validation_results
pif_versions 1─* generation_jobs 1─1 credit_reservations
generation_jobs 1─1 jobs         generation_jobs 0..1─1 credit_reservations (none for free revisions/re-renders)
pif_versions 1─* pif_documents (generated_pif renditions; latest = current, earlier kept)
pif_versions *─0..1 pif_versions (base_version: the charged major version a minor revision builds on)
pif_versions *─* pif_documents (referenced originals, via snapshot document index)
subscriptions *─1 credit_products     subscriptions 1─* subscription_allowances
credit_reservations *─0..1 subscription_allowances
credit_transactions *─0..1 subscription_allowances | credit_reservations | payments | pif_versions
payments *─1 credit_products
stripe_events, platform_admins, rate_limit_buckets: global, service-only
```

## 3. Identity and tenancy

| Table | Key columns | Constraints and notes |
|---|---|---|
| `profiles` | `id = auth.users.id`, `full_name`, `locale`, `marketing_opt_in`, `deleted_at` | Created by a trigger on signup |
| `organisations` | `name`, `legal_name`, `company_number`, address fields, **`billing_country char(2)`**, **`customer_type` (`consumer`,`business`)**, **`vat_number`**, **`vat_number_status` (`none`,`unverified`,`valid`,`invalid`)**, `stripe_customer_id unique`, `storage_quota_bytes`, `storage_used_bytes`, `deleted_at` | Created together with its `owner` membership in `create_organisation_with_owner` |
| `organisation_members` | `organisation_id`, `user_id`, `role member_role` (`owner`,`admin`,`editor`,`viewer`) | `unique(organisation_id, user_id)`. A trigger keeps at least one owner. Only owners can grant or revoke `owner`. Since migration 2100: no customer INSERT (policy dropped, privilege revoked); trigger `organisation_members_server_fields` sets `id`, `created_at`, `updated_at` on insert and refuses changes to `id`, `organisation_id`, `user_id`, `created_at` (`IMMUTABLE`). |
| `organisation_invitations` | `email`, `role`, `token_hash`, `invited_by`, `expires_at`, `accepted_at`, `accepted_by`, `revoked_at`, `revoked_by` | `token_hash` is SHA-256 hex (check constraint) and not readable by customers (column grants). Written only through the migration 2100 functions, which the application reaches through the session functions of migration 3970 (§9). Links are copied by the inviter; no e-mail is sent. |
| `organisation_ai_consents` | `scope` (`general_documents`,`formulation_data`), `disclosure_version`, `accepted_by`, `accepted_at`, `withdrawn_by`, `withdrawn_at` | One current row per scope (partial unique where `withdrawn_at is null`). Members can read. Since migration 3910 no new consent can be recorded; admin+ can withdraw an earlier one. A consent authorises nothing (`docs/security/ai-data-processing.md`). |
| `platform_admins` | `user_id pk`, `granted_by`, `granted_at`; migration 3880: `totp_factor_id` (FK `auth.mfa_factors`, on delete set null), `pinned_at`, check `platform_admins_pin_consistent` | Staff access. RLS on with no policies. Since 3880 `service_role` may only SELECT; writes are owner-only functions. |
| `platform_admin_changes` | `id`, `user_id`, `event` (`granted`,`revoked`,`pinned`,`unpinned`,`factor_deleted`), `old_factor_sha256`, `new_factor_sha256`, `reason`, `db_user`, `occurred_at` | Migration 3880 (N10-1). Append-only history written only by a trigger on `platform_admins`; no API role has any privilege. |

## 4. Business, product and PIF

| Table | Key columns | Notes |
|---|---|---|
| `responsible_persons` | `name`, `address`, `country`, `email`, `market_scope market[]` | Deterministic rule: NI/EU need an RP in NI or the EU; GB needs one in the UK |
| `products` | `name`, `brand`, `category`, `product_type`, `intended_purpose`, `description`, `archived_at` | |
| `product_formulations` | `product_id`, `version_no`, `version_label`, `status` (`draft`,`locked`) | `unique(product_id, version_no)`. Locked once used in a generated version. |
| `ingredients` | `formulation_id`, `position`, `trade_name`, `inci_name`, `cas_no`, `concentration_value numeric`, `concentration_unit`, `concentration_original text`, `function`, `supplier_name`, `source_extraction_id` | Original text kept beside the parsed value |
| `pif_records` | `product_id`, `market` (`GB`,`NI`,`EU`), `regulatory_profile_id`, `formulation_id`, `responsible_person_id`, **`lifecycle_status` (`draft`,`generated`,`archived`)**, **`documentation_status` (`incomplete`,`documentation_supplied`)** (live, from the checker), **`cpsr_status` (`missing`,`uploaded_pending_declaration`,`uploaded_declared_signed`)**, `current_step`, `last_autosaved_at` | Partial `unique(product_id, market) where lifecycle_status <> 'archived'` |
| `pif_sections` | `pif_record_id`, `step 1..7`, `data jsonb` (≤ 200 kB), `schema_version`, `completed`, `updated_by`, `revision` | `unique(pif_record_id, step)`. All seven rows are created with the record (step 1 pre-filled from the product). Customers may update only `data`, `completed` and `revision`. Autosave is a **revision-checked update** (see §11). Step 2 `responsible_person_id` and step 3 `formulation_id` are validated and mirrored onto `pif_records`. |
| `pif_documents` | `pif_record_id` (null for organisation-level evidence), `kind` (`cpsr`,`stability`,`micro`,`packaging`,`gmp`,`claims_evidence`,`animal_testing`,`supplier_spec`,`sds`,`coa`,`other`,`generated_pif`), bucket/path, `original_filename`, `mime_type`, `size_bytes`, `sha256`, `status` (`quarantined`,`available`,`rejected`,`integrity_failed`), `scan_result`, `uploaded_by`, **`uploaded_at`** (server time), **`source_type`, `source_name`, `source_reference`**, **`signature_present`, `signature_info jsonb`, `signature_integrity`** (`not_signed`,`intact`,`broken`,`unknown`), **`confidentiality`** (`standard`,`confidential_formulation`), **`ai_excluded`** (historical; default true for every new row since 3910; not consulted), `supersedes_id`, `pif_version_id` + `rendition_no` (generated only), `cpsr_signed_declaration`, `cpsr_assessor_name`, `cpsr_declared_by`, `cpsr_declared_at` | **File bytes and hash are immutable.** A trigger allows updates only to status, AI and confidentiality flags, and declaration fields. Replacements are new rows. Rows referenced by a generated version cannot be deleted individually (`ai-data-processing.md` §7). **M2:** customers cannot delete rows at all and may update only `source_type`, `source_name` and `source_reference` (`ai_excluded` too until 3910). Lifecycle columns `scan_completed_at`, `last_verified_at`, `deletion_requested_at`, `deletion_requested_by`, `deletion_reason`. At most one live replacement per document (partial unique index on `supersedes_id`). |
| `document_extractions` | `document_id`, `engine`, `model`, `prompt_version`, `input_sha256`, `output jsonb`, `field_confidences jsonb`, `status` (`proposed`,`confirmed`,`rejected`,`superseded`), `confirmed_by`, `confirmed_at` | Cache key `(input_sha256, engine, prompt_version, model)`. Since 3910 no new row can be written. |
| `pif_versions` | `pif_record_id`, **`major_no`, `minor_no`**, `snapshot jsonb`, **`content_hash`, `material_hash`, `materiality_rules_version`, `material_changes jsonb`**, **`charge_type`** (`credit`,`plan` since migration 4020,`free_minor_revision`,`free_correction`), `base_version_id`, `reservation_id`, `regulatory_profile_id`, `documentation_status`, `cpsr_status` (frozen copies), `created_by` | `unique(pif_record_id, major_no, minor_no)`. Since migration 3930, only among versions with a PDF: unique `(pif_record_id, content_hash)`, and unique `(pif_record_id, material_hash)` for paid ones. **Fully immutable** (trigger). Renditions are `pif_documents` rows. |
| `validation_results` | `pif_version_id` or `pif_record_id`, `rule_id`, `rule_code`, `severity` (`blocking`,`warning`,`info`), `outcome` (`pass`,`fail`,`not_applicable`), `message`, `evidence_refs` | Written only by the deterministic checker |
| `generation_jobs` | `pif_version_id`, `pif_record_id` and `request_fingerprint` (migration 3930), `reservation_id`, `job_id → jobs`, `status` (mirrors the job: `queued`,`running`,`succeeded`,`failed`,`dead`,`cancelled`), `attempt_count`, `error_code`, `output_document_id` | Customer-visible generation history. The queue mechanics live in `jobs`. One open version attempt per PIF; version, PIF, kind and credit never change (migration 3930). |

## 5. Regulatory

| Table | Key columns | Notes |
|---|---|---|
| `regulatory_profiles` | `market`, `version`, `legal_basis text[]`, `effective_from`, `status` (`draft`,`approved`,`retired`), `reviewed_by`, `reviewed_at`, `review_reference` | `unique(market, version)`. Until a qualified reviewer approves them (D13), the GB, NI and EU v1 profiles are `draft` and are labelled as such in the wizard. Launch requires `approved`. A record cannot use a retired profile or one for another market (`INVALID_PROFILE`). |
| `regulatory_rules` | `profile_id`, `code`, `section`, `severity`, `rule_type` (`document_present`,`field_present`,`field_matches`,`custom`), `params jsonb`, `guidance_md` | `unique(profile_id, code)`. `custom` maps to a named TypeScript function (no eval). |

Profiles and the 18 draft presence-only rules per market are seeded by version-controlled
migrations (`20261215001000`). The checker that evaluates them is `lib/regulatory/completeness/v1.ts`.

## 6. Billing, credits and tax

| Table | Key columns | Notes |
|---|---|---|
| `credit_products` | `key unique`, `kind` (`subscription`,`credit_pack`), `credits`, `amount_minor` (list price, tax-inclusive), `currency`, `interval`, `stripe_price_id unique`, `stripe_livemode`, `tax_behavior`, `active` (recognised), `sellable` (offered; default true; `check (not sellable or active)`, migration 3400; `check (not sellable or interval is distinct from 'year')`, migration 3500) | Approved products seeded by migration 1700; the four monthly tiers `plan_starter`/`plan_basic`/`plan_professional`/`plan_business` added and `plan_monthly`/`plan_annual` retired from sale by migration 3500 (Stage 7.3b, D61/D64). Stripe price linked only through `sync_stripe_prices`, which refuses any mismatch; the link (`stripe_price_id`, `stripe_livemode`) cannot change once a checkout session, subscription or payment references the product (`credit_products_price_guard`, `PRICE_LINKED`, migration 3600, Stage 7.3c); never deleted once referenced. `active` keeps a price recognised by webhooks and reconciliation; `sellable` only gates new checkouts (Stage 7.3a). Commercial terms are immutable (`credit_products_terms_guard`) and every change is audited (`credit_products_audit`, migration 3500) |
| `subscriptions` | `stripe_subscription_id unique`, `credit_product_id`, `status`, `interval`, `billing_cycle_anchor`, `current_period_start/end`, `cancel_at_period_end`, `canceled_at`, `entitlement_start`, **`paid_through`**, `credits_per_period` | Partial unique: one non-terminal subscription per organisation. Since migration 3700 (Stage 7.4a) the protected terms (`credit_product_id`, `interval`, `billing_cycle_anchor`, `credits_per_period`, `entitlement_start`) are written only on insert, or by `sync_subscription` when Stripe reports the same values; a difference goes to `subscription_changes` |
| `subscription_changes` | `organisation_id`, `subscription_id` (composite FK with the organisation), `stripe_subscription_id`, `field` (`product`,`price`,`interval`,`anchor`,`credits_per_period`), `stored_value`, `reported_value`, `stored_product_key`, `reported_price_id`, `reported_product_key`, `fingerprint`, `occurrence`, `source` (`webhook`,`invoice`,`reconciliation`), `stripe_event_id`, `detected_at` | Migration 3700. Append-only (`reject_mutation`, `reject_truncate`); `unique (subscription_id, fingerprint, occurrence)`; written only by `observe_subscription`. Pending = no resolution |
| `plan_change_requests` | `organisation_id`, `subscription_id` (composite FK), `stripe_subscription_id`, `from_/to_product_id`, `from_/to_stripe_price_id`, `from_/to_interval`, `from_/to_credits`, `expected_fields`, `effective_at`, `expected_anchor`, `cutoff_at` (= `effective_at` − 1 h), `stripe_schedule_id`, `schedule_owned_from/until`, `status` (`pending`,`open`,`superseded`,`withdrawn`,`applied`,`failed`,`stalled`,`closed`), `status_reason`, `supersedes_request_id`, `legacy_confirmation_version`, `requested_by`, `idempotency_key unique`, `applied_*`, `withdrawn_at`, `stripe_released_at` | Migration 3800 (Stage 7.4b). Written only by the plan-change functions; guard trigger: immutable fields, set-once fields, legal transitions only, no delete or truncate. Partial unique indexes: one current schedule owner per schedule and per subscription; one creator per schedule; at most one `pending` and one `open` request per subscription |
| `subscription_terms` | `organisation_id`, `subscription_id` (composite FK), `effective_from`, `credit_product_id`, `interval`, `credits_per_period`, `source` (`initial`,`plan_change`), `request_id unique` | Migration 3800. Append-only terms history: an `initial` row (backfilled for existing subscriptions, inserted at first sight) and one `plan_change` row per accepted request, from its renewal. Invoices are classified by the row in force at their period start |
| `subscription_change_resolutions` | `change_id unique`, `organisation_id`, `outcome` (`stripe_reverted`,`subscription_ended`,`stored_terms_kept`), `resolved_by`, `note` (3–500), `resolved_at` | Migration 3700. Append-only; one per change; written only by `resolve_subscription_change` |
| `subscription_allowances` | `subscription_id`, `period_index`, `period_start/end`, `granted`, `consumed`, `held`, `expired`, `restricted` (dispute hold, D8), `status` | `unique(subscription_id, period_index)`, `consumed + held + expired + restricted <= granted` |
| `credit_balances` | `organisation_id pk`, `purchased_available`, `purchased_held`, `purchased_restricted` (dispute hold, D8), `allowance_available` (cache) | `>= 0` CHECKs. The lock row. Restricted credits are unavailable for generation. |
| `credit_reservations` | `source`, `allowance_id`, `pif_version_id`, `status` (`held`,`consumed`,`released`), `expires_at`, `idempotency_key unique`, `created_by` | Partial unique `(pif_version_id) where status = 'held'`; since migration 3930 one `held` or `consumed` per version |
| `credit_transactions` | see `credit-engine.md` §7 | Append-only, `idempotency_key unique` |
| `payments` | `credit_product_id`, `kind` (`subscription_invoice`,`credit_pack`), `stripe_checkout_session_id unique`, `stripe_invoice_id unique`, `stripe_payment_intent_id`, `status` (`pending`,`paid`,`failed`,`refunded`,`partially_refunded`,`disputed`), **`amount_subtotal_minor`, `amount_tax_minor`, `amount_total_minor`, `currency`, `tax_mode`, `tax_behavior`, `customer_country`, `customer_type`, `customer_vat_number`, `tax_breakdown jsonb`, `location_evidence jsonb`**, `credits_granted`, `credits_clawed_back`, `refund_shortfall`, `credits_restricted` (held by an open dispute), `stripe_charge_id`, `stripe_dispute_id`, `dispute_status` (`open`,`won`,`lost`), `status_before_dispute`, `billing_class` (`regular`,`non_standard`; migration 3700), `non_standard_reason` | Tax values are copied from Stripe at payment time and never recomputed. A paid invoice never resets a refunded or disputed payment. A non-standard row is a subscription invoice with `credits_granted = 0` (check); its refunds and disputes never touch allowances or `paid_through` |
| `stripe_events` | `id text pk`, `type`, `livemode`, `api_version`, `object_id`, `organisation_id`, `payload` (`{object_id}` only), `status` (`received`,`processed`,`failed`,`needs_review`), `attempts`, `error` | Service-only. Deduplication of webhook deliveries; no customer data is stored. |
| `checkout_sessions` | `stripe_checkout_session_id` (`cs_…`), `organisation_id`, `product_key`, `mode`, `status` (`open`,`complete`,`expired`), `created_by`, `expires_at` | Admins of the organisation can read; written by the server only. Partial unique: one open subscription checkout per organisation. |

## 7. Operations

| Table | Notes |
|---|---|
| `jobs` | Generic queue. See `overview.md` §4 for columns, leases, retries and dead-letter handling. Index `(status, run_after)`; `idempotency_key unique`. |
| `audit_logs` | `organisation_id?`, `actor_user_id`, `actor_type` (`user`,`admin`,`system`,`stripe`), `action`, `target_table`, `target_id`, `metadata`, `ip_hash`. Append-only (UPDATE and, since 3890, DELETE refused by row triggers; TRUNCATE by a statement trigger). |
| `change_history` | `organisation_id`, `table_name`, `row_id`, `operation` (`insert`,`update`,`delete`), `changed_fields text[]`, `old_values jsonb`, `new_values jsonb` (changed fields only), `actor_user_id`, `created_at`. Written by triggers on products, product_formulations, ingredients, pif_records, pif_sections and responsible_persons. Append-only; members can read. |
| `ai_usage_events` | `organisation_id`, `engine`, `model`, `prompt_version`, tokens, `cost_micro_gbp`, `latency_ms`, `document_id`, `pif_record_id`, `cache_hit`, `outcome`; M3 adds `scope`, `provider`, `provider_called`, `injection_suspected`, `actor_user_id`, `finished_at`; migration 1600 adds `reserved_cost_micro_gbp` (worst-case cost held while a run is open). Metadata only, never content. Since 3910 a provider call or cache hit cannot name a document, and the retained pipeline can record only refusals (nothing in the application calls it). The service role can still record a misleading row with any outcome (`record_ai_event`), whether or not it names a document, provided a row that names one is not marked as a provider call or cache hit; it is metadata only. |
| `ai_suggestions` (PIF area, M3) | `organisation_id`, `pif_record_id`, `formulation_id`, `extraction_id`, `source_document_id`, `engine`, `target` (`section_field`, `ingredient`, `note`), `target_step`, `target_field` (whitelisted by `app.ai_section_field_allowed`), `label`, `proposed`, `base_value`, `evidence` (document, page, quote), `confidence`, `flags`, `status` (`proposed`, `accepted`, `rejected`, `superseded`), `decided_by`, `decided_at`, `decision_replaced_existing`; migration 1600 adds `evidence_state` (`current`, `source_replaced`, `source_removal_requested`, `source_unavailable`) and `evidence_state_changed_at`, kept in step with the source documents by trigger; a proposal without current evidence could not be accepted. Since 3910 no suggestion can be created from a document or accepted; a pending one can be rejected through `decide_ai_suggestion`, but no customer screen or action calls it (D18); accepted rows are kept. Viewer read; writes only through service functions. |
| `rate_limit_buckets` | `key`, `window_start`, `count`. Used by `consume_rate_limit()`. |

## 8. RLS model

```sql
-- helper: SECURITY DEFINER, STABLE, search_path = ''
create function app.has_org_role(org uuid, min_role member_role) returns boolean …;
-- role order: viewer < editor < admin < owner

create policy x_select on x for select to authenticated using (app.has_org_role(organisation_id,'viewer'));
create policy x_insert on x for insert to authenticated with check (app.has_org_role(organisation_id,'editor'));
create policy x_update on x for update to authenticated using (…'editor') with check (…'editor');
```

- **Customer-writable (editor+):** products, formulations, ingredients, pif_records, pif_sections,
  responsible_persons, plus `pif_documents` / `document_extractions` confirmation fields.
- **Admin+ only:** organisation billing and profile fields, `organisation_members` updates and
  deletes, and creating or withdrawing invitations (through `invite_member` /
  `withdraw_invitation`, migration 3970; only owners invite administrators; customers have no direct
  write grant on `organisation_invitations`). Membership **inserts** are not possible for any
  customer role (migration 2100); they come only from the sign-up trigger and `accept_invitation`
  (called by `join_organisation`).
- **Select-only for members:** `subscriptions`, `subscription_allowances`, `credit_balances`,
  `credit_transactions`, `credit_reservations`, `payments`, `generation_jobs`, `pif_versions`,
  `validation_results`, `audit_logs`, `ai_usage_events`. Writes go only through `SECURITY DEFINER`
  functions whose `EXECUTE` is revoked from `public`, `anon` and `authenticated`.
- **Service-only (RLS on, no policies):** `stripe_events`, `platform_admins`, `jobs`,
  `rate_limit_buckets`.
- **Admins and owners read, nobody writes through the API (migration 3700):**
  `subscription_changes`, `subscription_change_resolutions` (as `payments`); both append-only.
  Since migration 3800 also `plan_change_requests` and `subscription_terms`.
- **Read-only to all authenticated users:** `regulatory_profiles`, `regulatory_rules`,
  `credit_products`.

Storage policies require the first path segment to be an organisation the user belongs to (viewer
to read, editor to upload intent). All buckets are private. In the `documents` and `generated`
buckets, **UPDATE (overwrite) is denied to every role**, including uploads with `upsert`. New
content always goes to a new path. Milestone 2 enforces this for API roles, including the service
role, with the D20 trigger, and adds the private `exports` bucket (ZIP only, 50 MB). Customers have
no direct Storage access: uploads use one-time signed upload URLs into `quarantine`, and downloads
use 60-second signed URLs issued after a SHA-256 re-check.

## 9. SQL functions

- Tenancy: `create_organisation_with_owner`; since migration 2100 (service role only)
  `create_invitation`, `accept_invitation`, `revoke_invitation`.
- Invitations from the session (migration 3970, D79; `authenticated` only, no service role):
  `invite_member`, `withdraw_invitation`, `join_organisation` and the read-only `invitation_state`.
  None takes an actor: the internal `app.session_user_id` returns `auth.uid()` or refuses. They call the
  three functions above, whose checks are unchanged, and add owner-only administrator invitations,
  20 new invitations an hour for each organisation, and a lock so that one address has one open
  invitation (N8).
- Migration 3975: `app.require_role` keeps the person it checked for the rest of the transaction
  (`app.verified_actor`), and `app.record_change` records that person when there is no session.
- Migration 3980 (needs 3930): `app.current_cpsr` returns the newest CPSR that was ever in use, or nothing
  while that one is withheld; `app.cpsr_formula_declarations` (schema `app`, no API access) holds the
  fingerprint of the formula a declaration was made for, and triggers clear a declaration that no longer
  matches; `generation_jobs_attempt_limit` allows five attempts for one version in 24 hours;
  `generation_switched_on` (service role only) tells the worker whether generation is on.
- Migration 3990 (label maker, `docs/architecture/label-maker.md`): table `product_labels` (one product, Great Britain only,
  shape and size, chosen formula and Responsible Person, text as JSON, `revision`). Viewers read; editors and
  above also add, change and delete; `service_role` only reads. Changes go to `change_history`.
- Migration 4000 (`docs/architecture/product-places.md`): `products.scent_of` (main product of a scent) and
  `product_labels.finished_at`/`finished_mark`, all written by functions only; `app.label_finishes` and
  `app.organisation_plans`, readable by nobody but the functions; flag `product_limits`, off in a new database.
  Service role only: `add_scent`, `detach_scent`, `finish_label`, `product_allowance`.
- Migration 4010 (`docs/billing/product-plans.md`): `app.plan_prices`, `app.plan_subscriptions`, `app.plan_payments` and
  `app.plan_locks`, readable by nobody but the functions; `app.organisation_plans.source` ('staff' or 'subscription').
  Service role only: `product_plans_on`, `link_plan_price`, `lock_product_plan`, `unlock_product_plan`,
  `sync_plan_subscription`, `record_plan_payment`, `record_plan_payment_event`, `is_product_plan_object`,
  `product_plan_overview`, `product_plan_subscriptions`.
- Migration 3985 (D87): the feature flag `uploads`, off in a new database; `create_upload_intent` refuses with
  `UPLOADS_UNAVAILABLE` while it is off; `uploads_switched_on` (service role only) tells the pages.
- Uploads (migration 2100, service role only): `reject_upload` (declared size differs from the
  stored size; records the real size and audits `document.rejected`).
- Credits and generation: `ensure_current_allowance`, `preview_generation` (read-only classification), `request_generation` (re-check token, version, reserve if charged), `request_rerender`, `commit_generation`,
  `release_reservation`, `sweep_expired_reservations`, `grant_purchased_credits`,
  `refund_purchase`, `void_allowance_for_refund`, `admin_adjust_credits`, `reconcile_balances`.
- Billing sync: `record_invoice_paid`, `record_payment_failed`, `sync_subscription`.
- Milestone 4 (service role only): `sync_stripe_prices`, `product_for_stripe_price`, `link_stripe_customer`,
  `org_for_stripe_customer`, `subscription_checkout_allowed`, `record_checkout_session`, `close_checkout_session`,
  `begin_stripe_event`, `finish_stripe_event`, `record_pack_payment_pending`, `record_pack_payment_failed`,
  `link_payment_charge`, `record_charge_refund`, `record_dispute`, `live_subscription_conflict`,
  `known_stripe_payments`, `subscribed_organisations`, `record_billing_review`; `get_credit_summary` gains
  `subscription_period_end`.
- Milestone 4 review (migration 1800, service role only): `record_dispute` and `refund_purchase` redefined
  for dispute holds (internal `app.dispute_hold`, `app.dispute_release`); `get_credit_summary` gains
  `purchased_restricted` and `allowance_restricted`; `reconcile_balances` checks the held amounts against
  the `dispute_hold`/`dispute_release` ledger rows; `billing_email_recipients` (owners and admins, or
  platform admins, resolved at send time) and `record_billing_email` (audit without addresses).
  Ledger types `dispute_hold` and `dispute_release` added.
- Stage 7.4a (migration 3700, service role only): `observe_subscription` (replaces the
  application's direct `sync_subscription` call), `record_invoice_non_standard`,
  `resolve_subscription_change`, `pending_subscription_changes`, `subscriptions_for_stripe_check`
  (R-opt); internal `app.subscription_change_pending`, `app.subscription_terms`. One marked branch
  each added to `record_invoice_paid` (`CHANGE_PENDING`), `void_allowance_for_refund`,
  `app.dispute_hold` and `app.dispute_release` (non-standard payments touch no allowance).
- Stage 7.4b (migration 3800, service role only): `plan_changes_enabled` (switch, read-only),
  `begin_plan_change`, `record_plan_change_schedule`, `fail_plan_change`, `confirm_plan_change`,
  `withdraw_plan_change`, `mark_plan_change_released`, `audit_plan_change_schedule`,
  `subscription_terms_for_invoice`, `plan_change_request_for_period`, `sweep_plan_changes`,
  `resolve_stalled_plan_change` (platform admin id supplied by the caller until migration 3880). Replaced with
  new signatures (dropped exactly and recreated, grants re-applied): `observe_subscription`
  (+ `p_stripe_schedule_id`, acceptance), `record_invoice_paid`, `record_invoice_non_standard` and
  `record_payment_failed` (+ `p_product_key`). One marked hook each in `record_charge_refund` and
  `record_dispute` (P12 withdrawal). Internal: `app.try_accept_plan_change`,
  `app.subscription_terms_at`, `app.withdraw_plan_change_for_payment`, `app.plan_change_lock`,
  `app.plan_change_json`, `app.plan_change_owner_audit`. No function writes credits, the ledger,
  lots or allowances. Switch row `plan_changes` (off) in `app.feature_flags`.
- Jobs: `enqueue_job`, `claim_jobs`, `complete_job`, `fail_job`, `requeue_job`, `cancel_job`.
- N10-1 (migration 3880; accepted by the owner 2026-12-20): `admin_adjust_credits`, `cancel_job`,
  `requeue_job`, `resolve_subscription_change` and `resolve_stalled_plan_change` are replaced in
  `public` by wrappers without an administrator argument, executable by `authenticated` only. The
  former bodies move unchanged to `app.admin_adjust_credits_impl`, `app.cancel_job_impl`,
  `app.requeue_job_gate_impl`, `app.resolve_subscription_change_impl` and
  `app.resolve_stalled_plan_change_impl` (owner only). Internal and owner only:
  `app.require_platform_admin_session`, `app.record_privileged_call`, `app.grant_platform_admin`,
  `app.revoke_platform_admin`, `app.pin_platform_admin_factor`, `app.unpin_platform_admin_factor`,
  `app.platform_admin_reason`, `app.sha256_hex`, triggers `app.platform_admin_pin_check` and
  `app.platform_admin_history`. Table count 44 in the permission matrix.
- Batch 1 (migration 3890; accepted as part of the accepted Batch 2 baseline `0cbccae`, contained in
  `fe51451`; verified locally and in CI only, not applied to any hosted database):
  `public.platform_admin_session_status()` (no argument, SECURITY DEFINER, `authenticated` only,
  read-only; true when the caller's live session is a pinned-factor platform-admin `aal2` session).
  `service_role` keeps SELECT and loses INSERT, UPDATE and DELETE on every `public` table (also for
  later tables via postgres's default privileges) and EXECUTE on `app.is_platform_admin`. Trigger
  `audit_logs_no_delete` (row-level, `app.reject_mutation`). Owner-only snapshot table
  `app.m3890_service_role_grants` used by the development rollback.
- Explicit server reads (migration 3925, `20261224003925_service_role_explicit_reads.sql`; proposed
  in PR 26; not accepted for hosted application, not applied to any hosted database): no new object. `service_role`
  has SELECT only on `pif_exports`, and no direct access to `ai_suggestions`, `checkout_sessions`,
  `credit_grants` and `signup_credit_grants`, which SECURITY DEFINER functions use. With
  `platform_admin_changes` (3880), these are the five tables that `service_role` cannot read. A new
  table must state its `service_role` access in its own migration.
- Operations: `consume_rate_limit`.
- Milestone 6 Stage 2 (migrations 2200, 2300; service role only): `integrity_sweep_batch` (documents
  due for re-verification, oldest first), `integrity_orphan_report` (counts only; deletes nothing),
  `record_integrity_sweep` (one audit row per run). Guards: `app.reject_truncate` statement triggers
  on the ledger, audit, history, versions, payments and Stripe-event tables; TRUNCATE revoked from
  the API roles; UPDATE/DELETE revoked on audit, history and ledger; `app.keep_one_owner` locks the
  organisation row; no default EXECUTE for PUBLIC; an index for every foreign key.
- Stage 2 follow-up, D54 (migration 2400; service role only): `integrity_sweep_batch(limit, org,
  recent_days)` returns a global batch in three tiers (`flagged`, `recent`, `rotation`; the first two
  capped at half the batch); `integrity_sweep_stats` (document counts and storage usage per bucket);
  `record_integrity_sweep(..., p_metrics)` stores the run metrics in the audit row.
- Job recovery isolation, R-1 (migration 3920; internal, executable by no role): `app.recovery_error_action`
  (stop, isolate or skip, a closed list), `app.recovery_target_owned` (the record named by the payload belongs to the
  job), `app.recover_expired_job` (one job in its own subtransaction) and `app.dead_letter_unrecoverable` (ends and
  records one job; never writes a credit row). `reap_expired_leases`, `app.reap_expired_leases_bounded`,
  `sweep_expired_reservations` and `job_queue_health` keep their signatures and permissions.
- Generation charging, WP3 (migration 3930, `20261225003930_generation_charging.sql`): corrected decision and request
  functions, `app.next_credit_source`, `public.generation_request_result` (service role only), and the
  same text for `app.current_cpsr` as a PL/pgSQL function that keeps its query plan, like `app.next_credit_source`; and the
  charging invariants INV-1 to INV-8 (`docs/billing/credit-engine.md` §6). The migration checks the existing data first and
  changes nothing if any row breaks a rule (`M3930_DATA_CHECK`); `scripts/m3930-precheck.sql` runs the same checks read-only.
- AI, since migration 3910 (`20261223003910_ai_processing_prohibited.sql`; ADR 0003, Amendment 1 to §3): `ai_authorise`
  always answers `AI_PROHIBITED`, `store_ai_result` therefore stores nothing, `ai_processing_allowed` is always null, and
  `begin_ai_run`, `record_ai_consent` and acceptance through `decide_ai_suggestion` raise `AI_PROCESSING_PROHIBITED`.
  `app.ai_document_ineligible` is always true; `app.guard_job_documents` refuses job kinds that
  start with `ai_` and, for other kinds except `document_scan`, `pif_generation` and `data_export`, a payload with a
  document in its top-level `document_id` or `document_ids` (other keys and nested values are not recognised);
  `app.guard_suggestion_acceptance` refuses a change to `accepted`. No row was changed. `withdraw_ai_consent` still works, and so does rejecting a
  suggestion, although no customer screen or action calls it.
- Milestone 3 (service role only; behaviour as built, now overridden by 3910): `ai_authorise`, `begin_ai_run` (budgets under a per-organisation lock), `finish_ai_run`, `record_ai_event`, `store_ai_result` (re-checks consent under a row lock), `decide_ai_suggestion` (stale and replace checks), `ai_usage_summary`.
- Milestone 2 (service role only; each checks the actor's role inside):
  - formulations: `create_formulation`, `save_formulation_ingredients` (atomic, revision-checked);
  - completeness: `record_completeness`. "Supplied" is impossible without a declared CPSR;
  - documents: `create_upload_intent` (type, size, quota, `USE_REPLACE`), `record_upload_completed`
    (queues the scan), `record_scan_outcome`, `declare_cpsr`, `authorise_document_download`,
    `record_integrity_check`, `request_document_deletion`, `cancel_document_deletion`;
  - data requests: `request_data_export`, `mark_export_processing`, `record_export_result`,
    `authorise_export_download`, `request_account_closure`, `cancel_account_closure`;
  - jobs: `claim_jobs(p_worker, p_limit, p_kinds, p_within_seconds)` claims **only** jobs whose
    `timeout_seconds` fits `p_within_seconds`, the caller's remaining budget minus a 5 s margin
    (migration 2500, flag `strict_claim_filter`; before that, migration 13 only ordered by fit).
    `enqueue_job` refuses a timeout outside 1..45 s (`app.job_max_timeout_seconds()`), so every
    job fits a fresh invocation.
    Since migration 3000 a generation whose record is locked by a commit does not use a slot of
    the limit (up to 5 passes, each locking only the rows still needed), and a `pif_generation` job without a
    generation record (or with a malformed id) is dead-lettered as `INVALID_PAYLOAD`.
    Since migration 2900 (flag `job_lanes`) it orders by lane (`app.job_lane`: billing 0, documents
    and maintenance 1, rendering 2) with ageing after `app.lane_promote_seconds()` (120 s);
    `plan_billing_batches(day, batch)` queues the daily billing batch jobs (flag `billing_fanout`).

All are `SECURITY DEFINER`, use `set search_path = ''` and schema-qualified names, take an
idempotency key where they mutate state, and return typed results.

## 10. Retention and deletion (D18, Milestone 2)

Three things are kept separate:

- **Document deletion request** (`request_document_deletion`): an editor gives a reason; the
  document stops counting towards the PIF at once; **the bytes and row are kept**. A document in a
  generated version cannot be requested for deletion (`RETAINED`). The request can be cancelled.
- **Account closure request** (`request_account_closure`, owner only): recorded with status
  `awaiting_legal_review`; **nothing is deleted**. One open request per organisation; cancellable.
- **Legally required retention**: `retention_policies` holds the proposed handling for PIF
  documentation (10 years after the last batch), billing records, audit logs, personal data and
  rejected uploads. Every row is `pending_legal_review` and `automatic_action` is constrained to
  `none`, so no code deletes anything. Approval needs a named reviewer.

Data export (`request_data_export`, admin): a background job builds a ZIP with the organisation's
data as JSON and every original byte-identical with its SHA-256, in the private `exports` bucket;
download links are signed and short-lived, and every download is audited.

No irreversible organisation-wide deletion and no permanent deletion of PIF documentation is
implemented. That waits for the legal decision.

## 11. Optimistic concurrency (Milestone 2)

`organisations`, `responsible_persons`, `products`, `product_formulations` and `pif_sections`
carry a `revision`. A customer write (`current_user = authenticated`) must set
`revision = old + 1`, otherwise the trigger `app.enforce_revision` raises `CONFLICT` and nothing
is written. Server functions bump the revision themselves. Autosave sends the revision it loaded,
so a stale browser tab can never silently overwrite newer changes.

Column-level grants (migration 12) stop customers changing `id`, `organisation_id` or timestamps
of products and Responsible Persons, and remove their DELETE privilege (archive instead).
Ingredients are written only through `save_formulation_ingredients`.

## Internal (schema `app`, not exposed to the Data API)

| Object | Purpose |
|---|---|
| `app.clock_override` | Test clock for allowance-period tests. Writable only by the database owner. |
| `app.feature_flags` | Owner-only platform switches. `pdf_generation = false`: final PDF generation is built (Milestone 5) but stays off until the owner switches it on (D37) (`request_generation`, `request_rerender` and generation requeues refuse with `GENERATION_UNAVAILABLE`). |
| `app.feature_flags.storage_object_guard` | On by default. Enables the D20 guard trigger on `storage.objects` (`docs/reviews/d20-storage-trigger-assessment.md`). |
| `app.email_deliveries` | Stage 4.5 (migration 2800). One row per billing e-mail delivery key (`email:<template>:<object>`): `sending` before the transport call, `accepted` (with the audit row) right after it, attempts, `possible_duplicate`, transport message id. Reached only through `begin_email_delivery` and `mark_email_accepted` (service role); no role has table privileges. Holds no addresses or content. |
| `app.job_recovery_failures` | R-1 (migration 3920). One row per job that recovery ended, or reservation that the sweep could not release: type, id, organisation, kind, stage, SQLSTATE (or `JT001`: the named record is not the job's), count, first and last time. No messages, payloads, file names or customer content. RLS on without policies; no role has table privileges; shown only through `job_queue_health` (service role). |
| `app.completeness_checks` | Time and result of the last completeness check per record (generation eligibility, ADR 0005). |
| `app.storage_used_bytes(org)` | Sum of stored uploads excluding generated PIFs (quota check). |
| `app.*_impl` functions | Internal implementations behind the gated public functions; executable by no role. |

These are not counted in the 37 public tables.

