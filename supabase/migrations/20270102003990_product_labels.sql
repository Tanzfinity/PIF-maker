-- Migration 20270102003990: label maker, stage 1 (owner approval of 2 January 2027).
--
-- One new table, public.product_labels: the label designs of a product. Product name, brand, formula and
-- Responsible Person are read from their own records when a label is shown, so they are never copied here.
-- `details` holds the label-only entries; lib/labels/label.ts validates them on every write and read.
-- Great Britain only in this stage. No existing table, row or function changes. One transaction.

create table public.product_labels (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  product_id uuid not null,
  market public.market not null default 'GB' check (market = 'GB'),
  name text not null check (char_length(name) between 1 and 80),
  formulation_id uuid,
  responsible_person_id uuid,
  shape text not null default 'rectangle' check (shape in ('rectangle', 'round')),
  width_mm numeric(5, 1) not null default 70 check (width_mm between 20 and 210),
  height_mm numeric(5, 1) not null default 50 check (height_mm between 15 and 297),
  details jsonb not null default '{}'
    check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 20000),
  revision integer not null default 0 check (revision >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id),
  check (shape <> 'round' or width_mm = height_mm),
  foreign key (product_id, organisation_id)
    references public.products (id, organisation_id) on delete cascade,
  foreign key (formulation_id, organisation_id)
    references public.product_formulations (id, organisation_id) on delete set null (formulation_id),
  foreign key (responsible_person_id, organisation_id)
    references public.responsible_persons (id, organisation_id) on delete set null (responsible_person_id)
);
create index product_labels_org_idx on public.product_labels (organisation_id);
create index product_labels_product_idx on public.product_labels (product_id, organisation_id);
create index product_labels_formulation_idx on public.product_labels (formulation_id, organisation_id);
create index product_labels_rp_idx on public.product_labels (responsible_person_id, organisation_id);

create trigger product_labels_updated_at before update on public.product_labels
  for each row execute function app.set_updated_at();
create trigger product_labels_revision before update on public.product_labels
  for each row execute function app.enforce_revision();
create trigger product_labels_change_history after insert or update or delete on public.product_labels
  for each row execute function app.record_change();

-- Access: members read, editors and above write. The organisation, product and market of a label never change.
alter table public.product_labels enable row level security;
revoke all on public.product_labels from public, anon, authenticated, service_role;
grant select, delete on public.product_labels to authenticated;
grant insert (organisation_id, product_id, name, formulation_id, responsible_person_id, details)
  on public.product_labels to authenticated;
grant update (name, formulation_id, responsible_person_id, shape, width_mm, height_mm, details, revision)
  on public.product_labels to authenticated;
-- Read by the organisation data export (lib/documents/export.ts).
grant select on public.product_labels to service_role;

create policy product_labels_select on public.product_labels for select to authenticated
  using (app.has_org_role(organisation_id, 'viewer'));
create policy product_labels_insert on public.product_labels for insert to authenticated
  with check (app.has_org_role(organisation_id, 'editor'));
create policy product_labels_update on public.product_labels for update to authenticated
  using (app.has_org_role(organisation_id, 'editor')) with check (app.has_org_role(organisation_id, 'editor'));
create policy product_labels_delete on public.product_labels for delete to authenticated
  using (app.has_org_role(organisation_id, 'editor'));
