-- PIF Studio — Migration 5: privileges, Row Level Security and storage buckets.
-- docs/security/security-model.md §2 and docs/database/schema.md §8.
--
-- Model:
--   * anon: no access to any application table.
--   * authenticated: column-scoped privileges + RLS by organisation role.
--   * service_role: full access (server only; never exposed to browsers).
--   * Money, credits, versions, jobs, audit: SELECT only for members; writes via functions.

-- Start from nothing, then grant precisely.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- Future objects are private unless a migration grants them explicitly.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated, public;

-- RLS on every table in public, without exception.
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end;
$$;

alter table public.pif_records alter column created_by set default auth.uid();

-- ---------------------------------------------------------------------------
-- Identity and tenancy
-- ---------------------------------------------------------------------------
grant select on public.profiles to authenticated;
grant update (full_name, locale, marketing_opt_in) on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or app.shares_org_with(id));
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

grant select on public.organisations to authenticated;
grant update (name, legal_name, company_number, address_line1, address_line2, city, postcode,
              region, country, billing_country, customer_type, vat_number)
  on public.organisations to authenticated;
create policy organisations_select on public.organisations for select to authenticated
  using (app.has_org_role(id, 'viewer'));
create policy organisations_update on public.organisations for update to authenticated
  using (app.has_org_role(id, 'admin')) with check (app.has_org_role(id, 'admin'));

grant select, insert, delete on public.organisation_members to authenticated;
grant update (role) on public.organisation_members to authenticated;
create policy members_select on public.organisation_members for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
-- Admins manage members; only owners may grant, change or remove the owner role.
create policy members_insert on public.organisation_members for insert to authenticated
  with check (app.has_org_role(organisation_id, 'admin')
              and (role <> 'owner' or app.has_org_role(organisation_id, 'owner')));
create policy members_update on public.organisation_members for update to authenticated
  using (app.has_org_role(organisation_id, 'admin')
         and (role <> 'owner' or app.has_org_role(organisation_id, 'owner')))
  with check (app.has_org_role(organisation_id, 'admin')
              and (role <> 'owner' or app.has_org_role(organisation_id, 'owner')));
create policy members_delete on public.organisation_members for delete to authenticated
  using (app.has_org_role(organisation_id, 'admin')
         and (role <> 'owner' or app.has_org_role(organisation_id, 'owner')));

grant select on public.organisation_invitations to authenticated;
create policy invitations_select on public.organisation_invitations for select to authenticated
  using (app.has_org_role(organisation_id, 'admin'));

grant select on public.organisation_ai_consents to authenticated;
create policy ai_consents_select on public.organisation_ai_consents for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));

-- platform_admins: no grants, no policies (service only).

-- ---------------------------------------------------------------------------
-- Customer-editable product data (editor and above)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['responsible_persons', 'products', 'ingredients', 'pif_sections'] loop
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy %I_select on public.%I for select to authenticated
                      using (app.has_org_role(organisation_id, ''viewer''))', t, t);
    execute format('create policy %I_insert on public.%I for insert to authenticated
                      with check (app.has_org_role(organisation_id, ''editor''))', t, t);
    execute format('create policy %I_update on public.%I for update to authenticated
                      using (app.has_org_role(organisation_id, ''editor''))
                      with check (app.has_org_role(organisation_id, ''editor''))', t, t);
    execute format('create policy %I_delete on public.%I for delete to authenticated
                      using (app.has_org_role(organisation_id, ''editor''))', t, t);
  end loop;
end;
$$;

-- Formulations: customers create drafts and edit labels; locking is system-managed.
grant select, delete on public.product_formulations to authenticated;
grant insert (organisation_id, product_id, version_no, version_label, notes) on public.product_formulations to authenticated;
grant update (version_label, notes) on public.product_formulations to authenticated;
create policy formulations_select on public.product_formulations for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
create policy formulations_insert on public.product_formulations for insert to authenticated
  with check (app.has_org_role(organisation_id, 'editor'));
create policy formulations_update on public.product_formulations for update to authenticated
  using (app.has_org_role(organisation_id, 'editor')) with check (app.has_org_role(organisation_id, 'editor'));
create policy formulations_delete on public.product_formulations for delete to authenticated
  using (app.has_org_role(organisation_id, 'editor') and status = 'draft');

-- PIF records: status columns (lifecycle, documentation, CPSR) are system-managed.
grant select on public.pif_records to authenticated;
grant insert (organisation_id, product_id, market, regulatory_profile_id, formulation_id,
              responsible_person_id, current_step) on public.pif_records to authenticated;
grant update (formulation_id, responsible_person_id, current_step, last_autosaved_at)
  on public.pif_records to authenticated;
create policy pif_records_select on public.pif_records for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
create policy pif_records_insert on public.pif_records for insert to authenticated
  with check (app.has_org_role(organisation_id, 'editor'));
create policy pif_records_update on public.pif_records for update to authenticated
  using (app.has_org_role(organisation_id, 'editor')) with check (app.has_org_role(organisation_id, 'editor'));

-- Documents: rows are created by the server (upload intent + scan); customers may edit
-- provenance, AI and declaration fields, and delete unreferenced originals.
grant select, delete on public.pif_documents to authenticated;
grant update (pif_record_id, source_type, source_name, source_reference, confidentiality,
              ai_excluded, cpsr_signed_declaration, cpsr_assessor_name)
  on public.pif_documents to authenticated;
create policy pif_documents_select on public.pif_documents for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
create policy pif_documents_update on public.pif_documents for update to authenticated
  using (app.has_org_role(organisation_id, 'editor')) with check (app.has_org_role(organisation_id, 'editor'));
create policy pif_documents_delete on public.pif_documents for delete to authenticated
  using (app.has_org_role(organisation_id, 'editor') and kind <> 'generated_pif');

grant select on public.document_extractions to authenticated;
grant update (status) on public.document_extractions to authenticated;
create policy extractions_select on public.document_extractions for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
create policy extractions_update on public.document_extractions for update to authenticated
  using (app.has_org_role(organisation_id, 'editor')) with check (app.has_org_role(organisation_id, 'editor'));

-- ---------------------------------------------------------------------------
-- Read-only for members (writes only through SECURITY DEFINER functions)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['pif_versions', 'validation_results', 'generation_jobs', 'subscriptions',
                           'subscription_allowances', 'credit_balances', 'credit_reservations',
                           'credit_transactions', 'change_history', 'ai_usage_events'] loop
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I_select on public.%I for select to authenticated
                      using (app.has_org_role(organisation_id, ''viewer''))', t, t);
  end loop;
end;
$$;

-- Billing and audit detail: admins and owners only.
grant select on public.payments to authenticated;
create policy payments_select on public.payments for select to authenticated
  using (app.has_org_role(organisation_id, 'admin'));
grant select on public.audit_logs to authenticated;
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (organisation_id is not null and app.has_org_role(organisation_id, 'admin'));

-- Reference data readable by any signed-in user.
grant select on public.regulatory_profiles, public.regulatory_rules, public.credit_products to authenticated;
create policy regulatory_profiles_select on public.regulatory_profiles for select to authenticated using (true);
create policy regulatory_rules_select on public.regulatory_rules for select to authenticated using (true);
create policy credit_products_select on public.credit_products for select to authenticated using (active);

-- stripe_events, jobs, rate_limit_buckets, platform_admins: RLS on, no policies, no grants.

-- ---------------------------------------------------------------------------
-- Storage: private buckets. Customers never read or write storage directly: the server
-- issues signed upload URLs (into quarantine) and 60-second signed download URLs after an
-- RLS-checked lookup. No storage.objects policies are created for anon/authenticated, so
-- direct access (including overwrite via upsert) is denied.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('quarantine', 'quarantine', false, 26214400, array[
     'application/pdf', 'image/png', 'image/jpeg', 'text/csv',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']),
  ('documents', 'documents', false, 26214400, null),
  ('generated', 'generated', false, 104857600, array['application/pdf', 'application/zip'])
on conflict (id) do nothing;
