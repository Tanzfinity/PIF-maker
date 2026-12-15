-- PIF Studio — Migration 3: business, product, regulatory and PIF tables.
-- Tenancy consistency is declarative: every child references its parent with a composite
-- foreign key (parent_id, organisation_id), so a child can never point at another
-- organisation's parent.

create table public.responsible_persons (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  address text check (char_length(address) <= 1000),
  country char(2) not null check (country ~ '^[A-Z]{2}$'),
  email text check (char_length(email) <= 320),
  phone text check (char_length(phone) <= 50),
  market_scope public.market[] not null default '{}',
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id)
);
create index responsible_persons_org_idx on public.responsible_persons (organisation_id);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  brand text check (char_length(brand) <= 200),
  category text check (char_length(category) <= 100),
  product_type text check (char_length(product_type) <= 100),
  intended_purpose text check (char_length(intended_purpose) <= 2000),
  description text check (char_length(description) <= 10000),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id)
);
create index products_org_idx on public.products (organisation_id);

create table public.product_formulations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  product_id uuid not null,
  version_no integer not null check (version_no >= 1),
  version_label text check (char_length(version_label) <= 50),
  status public.formulation_status not null default 'draft',
  notes text check (char_length(notes) <= 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, version_no),
  unique (id, organisation_id),
  foreign key (product_id, organisation_id)
    references public.products (id, organisation_id) on delete cascade
);
create index product_formulations_org_idx on public.product_formulations (organisation_id);

create table public.ingredients (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  formulation_id uuid not null,
  position integer not null check (position >= 0),
  trade_name text check (char_length(trade_name) <= 200),
  inci_name text not null check (char_length(inci_name) between 1 and 500),
  cas_no text check (char_length(cas_no) <= 50),
  concentration_value numeric(12, 6) check (concentration_value >= 0),
  concentration_unit text not null default '%'
    check (concentration_unit in ('%', '% w/w', '% v/v', 'ppm', 'mg/kg')),
  concentration_original text check (char_length(concentration_original) <= 100),
  function text check (char_length(function) <= 200),
  supplier_name text check (char_length(supplier_name) <= 200),
  source_extraction_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (concentration_unit not in ('%', '% w/w', '% v/v') or concentration_value is null
         or concentration_value <= 100),
  foreign key (formulation_id, organisation_id)
    references public.product_formulations (id, organisation_id) on delete cascade
);
create index ingredients_formulation_idx on public.ingredients (formulation_id, position);
create index ingredients_org_idx on public.ingredients (organisation_id);

-- A locked formulation (used by a generated PIF version) cannot be edited; changes need a
-- new formulation version. Corrections are recorded through the same mechanism.
create or replace function app.guard_locked_formulation() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_formulation uuid := coalesce(new.formulation_id, old.formulation_id);
begin
  if exists (select 1 from public.product_formulations where id = v_formulation and status = 'locked') then
    raise exception 'FORMULATION_LOCKED: create a new formulation version to change ingredients'
      using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger ingredients_locked_guard before insert or update or delete on public.ingredients
  for each row execute function app.guard_locked_formulation();

-- ---------------------------------------------------------------------------
-- Regulatory reference data
-- ---------------------------------------------------------------------------
create table public.regulatory_profiles (
  id uuid primary key default gen_random_uuid(),
  market public.market not null,
  version integer not null check (version >= 1),
  name text not null,
  legal_basis text[] not null default '{}',
  effective_from date,
  status public.profile_status not null default 'draft',
  reviewed_by text,
  reviewed_at timestamptz,
  review_reference text,
  created_at timestamptz not null default now(),
  unique (market, version),
  check (status <> 'approved' or (reviewed_by is not null and reviewed_at is not null))
);

create table public.regulatory_rules (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.regulatory_profiles (id) on delete restrict,
  code text not null check (code ~ '^[A-Z0-9_.]+$'),
  section text not null,
  severity public.rule_severity not null,
  rule_type public.rule_type not null,
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object'),
  guidance_md text,
  created_at timestamptz not null default now(),
  unique (profile_id, code)
);

-- Draft profiles (rules are added in Milestone 2; approval requires qualified review).
insert into public.regulatory_profiles (market, version, name, legal_basis) values
  ('GB', 1, 'Great Britain — UK Cosmetics Regulation', array['UK Cosmetics Regulation (Schedule 34, SI 2019/696)']),
  ('NI', 1, 'Northern Ireland — Regulation (EC) No 1223/2009 (Windsor Framework)', array['Regulation (EC) No 1223/2009']),
  ('EU', 1, 'European Union — Regulation (EC) No 1223/2009', array['Regulation (EC) No 1223/2009', 'Regulation (EU) No 655/2013']);

-- ---------------------------------------------------------------------------
-- PIF records and sections
-- ---------------------------------------------------------------------------
create table public.pif_records (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  product_id uuid not null,
  market public.market not null,
  regulatory_profile_id uuid not null references public.regulatory_profiles (id),
  formulation_id uuid,
  responsible_person_id uuid,
  lifecycle_status public.pif_lifecycle_status not null default 'draft',
  documentation_status public.documentation_status not null default 'incomplete',
  cpsr_status public.cpsr_status not null default 'missing',
  current_step smallint not null default 1 check (current_step between 1 and 7),
  last_autosaved_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id),
  foreign key (product_id, organisation_id) references public.products (id, organisation_id) on delete cascade,
  foreign key (formulation_id, organisation_id) references public.product_formulations (id, organisation_id),
  foreign key (responsible_person_id, organisation_id) references public.responsible_persons (id, organisation_id),
  -- "All required documentation supplied" is impossible without a declared, signed CPSR.
  check (documentation_status <> 'documentation_supplied' or cpsr_status = 'uploaded_declared_signed')
);
create unique index pif_records_product_market_idx
  on public.pif_records (product_id, market) where lifecycle_status <> 'archived';
create index pif_records_org_idx on public.pif_records (organisation_id);

create table public.pif_sections (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  pif_record_id uuid not null,
  step smallint not null check (step between 1 and 7),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  schema_version integer not null default 1,
  completed boolean not null default false,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (pif_record_id, step),
  foreign key (pif_record_id, organisation_id) references public.pif_records (id, organisation_id) on delete cascade
);
create index pif_sections_org_idx on public.pif_sections (organisation_id);

-- ---------------------------------------------------------------------------
-- PIF versions (immutable snapshots) — defined before documents so documents can reference them
-- ---------------------------------------------------------------------------
create table public.pif_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  pif_record_id uuid not null,
  major_no integer not null check (major_no >= 1),
  minor_no integer not null check (minor_no >= 0),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  material_hash text not null check (material_hash ~ '^[0-9a-f]{64}$'),
  materiality_rules_version text not null,
  material_changes jsonb not null default '[]' check (jsonb_typeof(material_changes) = 'array'),
  charge_type public.charge_type not null,
  base_version_id uuid references public.pif_versions (id),
  regulatory_profile_id uuid not null references public.regulatory_profiles (id),
  documentation_status public.documentation_status not null,
  cpsr_status public.cpsr_status not null,
  referenced_document_ids uuid[] not null default '{}',
  generated_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (id, organisation_id),
  unique (pif_record_id, major_no, minor_no),
  unique (pif_record_id, content_hash),
  check (charge_type = 'credit' or base_version_id is not null),
  check (charge_type <> 'credit' or minor_no = 0),
  foreign key (pif_record_id, organisation_id) references public.pif_records (id, organisation_id)
);
create index pif_versions_org_idx on public.pif_versions (organisation_id);
create index pif_versions_docs_idx on public.pif_versions using gin (referenced_document_ids);

-- Versions are immutable. The only permitted change is the one-time setting of generated_at.
create or replace function app.guard_pif_version() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: PIF versions cannot be deleted' using errcode = 'P0001';
  end if;
  if old.generated_at is null and new.generated_at is not null
     and (to_jsonb(new) - 'generated_at') = (to_jsonb(old) - 'generated_at') then
    return new;
  end if;
  raise exception 'IMMUTABLE: PIF versions cannot be modified' using errcode = 'P0001';
end;
$$;
create trigger pif_versions_immutable before update or delete on public.pif_versions
  for each row execute function app.guard_pif_version();

-- ---------------------------------------------------------------------------
-- Documents (originals are immutable; generated PDFs are renditions of a version)
-- ---------------------------------------------------------------------------
create table public.pif_documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  pif_record_id uuid,
  kind public.document_kind not null,
  storage_bucket text not null check (storage_bucket in ('quarantine', 'documents', 'generated')),
  storage_path text not null check (char_length(storage_path) between 1 and 1024),
  original_filename text not null check (char_length(original_filename) between 1 and 255),
  mime_type text not null check (char_length(mime_type) <= 255),
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  status public.document_status not null default 'quarantined',
  scan_result jsonb,
  uploaded_by uuid references auth.users (id) on delete set null,
  uploaded_at timestamptz not null default now(),
  source_type public.document_source_type not null default 'customer',
  source_name text check (char_length(source_name) <= 200),
  source_reference text check (char_length(source_reference) <= 200),
  signature_present boolean,
  signature_info jsonb,
  signature_integrity public.signature_integrity not null default 'unknown',
  confidentiality public.confidentiality not null default 'standard',
  ai_excluded boolean not null default false,
  supersedes_id uuid references public.pif_documents (id),
  pif_version_id uuid,
  rendition_no integer check (rendition_no >= 1),
  cpsr_signed_declaration boolean not null default false,
  cpsr_assessor_name text check (char_length(cpsr_assessor_name) <= 200),
  cpsr_declared_by uuid references auth.users (id) on delete set null,
  cpsr_declared_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id),
  unique (storage_bucket, storage_path),
  foreign key (pif_record_id, organisation_id) references public.pif_records (id, organisation_id),
  foreign key (pif_version_id, organisation_id) references public.pif_versions (id, organisation_id),
  check ((kind = 'generated_pif') = (pif_version_id is not null)),
  check ((kind = 'generated_pif') = (rendition_no is not null)),
  check (status <> 'available' or sha256 is not null),
  check (not cpsr_signed_declaration or kind = 'cpsr')
);
create index pif_documents_org_idx on public.pif_documents (organisation_id);
create index pif_documents_record_idx on public.pif_documents (pif_record_id);
create unique index pif_documents_rendition_idx on public.pif_documents (pif_version_id, rendition_no)
  where pif_version_id is not null;

-- File identity (bytes, hash, location, provenance) is immutable once recorded.
create or replace function app.guard_pif_document() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Confidential kinds default to confidential and AI-excluded.
    if new.kind in ('cpsr', 'formula_sheet') then
      new.confidentiality := 'confidential_formulation';
      new.ai_excluded := true;
    end if;
    new.uploaded_at := now();
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.kind = 'generated_pif' then
      raise exception 'IMMUTABLE: generated PIF documents cannot be deleted' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.pif_versions v where old.id = any (v.referenced_document_ids)) then
      raise exception 'DOCUMENT_REFERENCED: document is part of a generated PIF version' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if new.storage_bucket is distinct from old.storage_bucket and old.status = 'quarantined'
     and new.storage_bucket = 'documents' then
    null; -- promotion out of quarantine (path change allowed once, hash must already match)
  elsif new.storage_bucket is distinct from old.storage_bucket
     or new.storage_path is distinct from old.storage_path then
    raise exception 'IMMUTABLE: document storage location cannot change' using errcode = 'P0001';
  end if;
  if old.sha256 is not null and new.sha256 is distinct from old.sha256 then
    raise exception 'IMMUTABLE: document hash cannot change' using errcode = 'P0001';
  end if;
  if new.size_bytes is distinct from old.size_bytes and old.sha256 is not null then
    raise exception 'IMMUTABLE: document size cannot change' using errcode = 'P0001';
  end if;
  if new.kind is distinct from old.kind
     or new.original_filename is distinct from old.original_filename
     or new.uploaded_at is distinct from old.uploaded_at
     or new.uploaded_by is distinct from old.uploaded_by
     or new.pif_version_id is distinct from old.pif_version_id
     or new.rendition_no is distinct from old.rendition_no
     or new.organisation_id is distinct from old.organisation_id then
    raise exception 'IMMUTABLE: document identity fields cannot change' using errcode = 'P0001';
  end if;
  if old.signature_present is not null and (
       new.signature_present is distinct from old.signature_present
       or new.signature_info is distinct from old.signature_info) then
    raise exception 'IMMUTABLE: recorded signature metadata cannot change' using errcode = 'P0001';
  end if;
  -- The CPSR declaration is stamped by the server with the declaring user and time.
  if new.cpsr_signed_declaration is distinct from old.cpsr_signed_declaration then
    new.cpsr_declared_by := auth.uid();
    new.cpsr_declared_at := case when new.cpsr_signed_declaration then now() end;
    if not new.cpsr_signed_declaration then new.cpsr_declared_by := null; end if;
  end if;
  return new;
end;
$$;
create trigger pif_documents_guard before insert or update or delete on public.pif_documents
  for each row execute function app.guard_pif_document();

create table public.document_extractions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  document_id uuid not null,
  engine text not null,
  model text not null,
  prompt_version text not null,
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  output jsonb not null,
  field_confidences jsonb,
  status public.extraction_status not null default 'proposed',
  confirmed_by uuid references auth.users (id) on delete set null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (document_id, organisation_id) references public.pif_documents (id, organisation_id) on delete cascade
);
create index document_extractions_doc_idx on public.document_extractions (document_id);
create index document_extractions_cache_idx
  on public.document_extractions (input_sha256, engine, prompt_version, model);

create or replace function app.stamp_extraction_confirmation() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'confirmed' then
      new.confirmed_by := auth.uid();
      new.confirmed_at := now();
    elsif old.status = 'confirmed' then
      new.confirmed_by := null;
      new.confirmed_at := null;
    end if;
  end if;
  return new;
end;
$$;
create trigger document_extractions_confirm before update on public.document_extractions
  for each row execute function app.stamp_extraction_confirmation();

alter table public.ingredients
  add constraint ingredients_source_extraction_fk
  foreign key (source_extraction_id) references public.document_extractions (id) on delete set null;

create table public.validation_results (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  pif_version_id uuid,
  pif_record_id uuid,
  rule_id uuid references public.regulatory_rules (id),
  rule_code text not null,
  severity public.rule_severity not null,
  outcome public.validation_outcome not null,
  message text,
  evidence_refs jsonb not null default '[]',
  created_at timestamptz not null default now(),
  check (pif_version_id is not null or pif_record_id is not null),
  foreign key (pif_version_id, organisation_id) references public.pif_versions (id, organisation_id),
  foreign key (pif_record_id, organisation_id) references public.pif_records (id, organisation_id) on delete cascade
);
create index validation_results_org_idx on public.validation_results (organisation_id);

-- updated_at triggers
create trigger responsible_persons_updated_at before update on public.responsible_persons for each row execute function app.set_updated_at();
create trigger products_updated_at before update on public.products for each row execute function app.set_updated_at();
create trigger product_formulations_updated_at before update on public.product_formulations for each row execute function app.set_updated_at();
create trigger ingredients_updated_at before update on public.ingredients for each row execute function app.set_updated_at();
create trigger pif_records_updated_at before update on public.pif_records for each row execute function app.set_updated_at();
create trigger pif_sections_updated_at before update on public.pif_sections for each row execute function app.set_updated_at();
create trigger pif_documents_updated_at before update on public.pif_documents for each row execute function app.set_updated_at();
create trigger document_extractions_updated_at before update on public.document_extractions for each row execute function app.set_updated_at();
