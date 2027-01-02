-- Migration 20270102004000: scents, finished labels and the product counter (owner approval of 2 January 2027).
--
-- * products.scent_of: a scent is an ordinary product that belongs to a main product, so it keeps its own formula,
--   PIFs and labels. A main product has at most 20 scents, and counts as one product with them.
-- * product_labels.finished_at / finished_mark: the customer finished the label; lib/labels/finish.ts compares the mark
--   with the present content, so any later change shows DRAFT again until the label is finished again, free of charge.
-- * The counter: a main product uses one place from its first finished PIF or label. Free account: 5 PIFs and 5
--   labels in total, for good. Archiving frees a place after 30 days (paid plans).
-- * Switch 'product_limits', OFF: while it is off nothing is refused because of a limit. To switch it (database owner):
--     update app.feature_flags set enabled = true, updated_at = now() where key = 'product_limits';
-- * app.organisation_plans holds the plan; no row means the free account. Nothing sells these plans yet. Only the
--   database owner writes it. Credits, prices, subscriptions and their functions are not changed.
--
-- One transaction. No customer row changes.

insert into app.feature_flags (key, enabled, note) values
  ('product_limits', false, 'Limits by number of products (pricing decision of 2 January 2027). Owner-approved change only');

-- ---------------------------------------------------------------------------
-- Scents
-- ---------------------------------------------------------------------------
alter table public.products
  add column scent_of uuid,
  add constraint products_scent_of_self check (scent_of <> id),
  add constraint products_scent_of_fkey foreign key (scent_of, organisation_id)
    references public.products (id, organisation_id);
create index products_scent_of_idx on public.products (scent_of, organisation_id);
comment on column public.products.scent_of is
  'The main product this scent belongs to. Written only by add_scent and detach_scent.';

/** Largest number of scents of one product (archived ones do not count). */
create function app.scent_limit() returns integer language sql immutable set search_path = '' as $$ select 20; $$;

/** Adding, archiving and restoring scents of one product happen one after the other. Taken after the product row. */
create function app.lock_scents(p_main uuid) returns void language sql volatile set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('product_scents:' || p_main, 0)); $$;

create function public.add_scent(p_org uuid, p_actor uuid, p_product uuid, p_name text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  m public.products;
  v_id uuid;
  v_formula uuid;
  v_copy uuid;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  select * into m from public.products where id = p_product and organisation_id = p_org for no key update;
  if not found then
    raise exception 'NOT_FOUND: product' using errcode = 'P0002';
  end if;
  if m.scent_of is not null then
    raise exception 'INVALID_INPUT: a scent cannot have scents' using errcode = 'P0001';
  end if;
  if m.archived_at is not null then
    raise exception 'PRODUCT_ARCHIVED: restore the product first' using errcode = 'P0001';
  end if;
  perform app.lock_scents(m.id);
  if (select count(*) from public.products where scent_of = m.id and archived_at is null) >= app.scent_limit() then
    raise exception 'SCENTS_FULL: the product has the largest number of scents' using errcode = 'P0001';
  end if;
  insert into public.products (organisation_id, name, brand, category, product_type, intended_purpose, description, scent_of)
  values (p_org, p_name, m.brand, m.category, m.product_type, m.intended_purpose, m.description, m.id)
  returning id into v_id;
  -- The newest formula of the main product is the starting point.
  select id into v_formula from public.product_formulations where product_id = m.id order by version_no desc limit 1;
  if v_formula is not null then
    insert into public.product_formulations (organisation_id, product_id, version_no) values (p_org, v_id, 1)
    returning id into v_copy;
    insert into public.ingredients (organisation_id, formulation_id, position, trade_name, inci_name, cas_no,
      concentration_value, concentration_unit, concentration_original, function, supplier_name)
    select p_org, v_copy, position, trade_name, inci_name, cas_no, concentration_value, concentration_unit,
           concentration_original, function, supplier_name
      from public.ingredients where formulation_id = v_formula order by position;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Finished labels. Each finished label is remembered, also after the label is deleted.
-- ---------------------------------------------------------------------------
alter table public.product_labels
  add column finished_at timestamptz,
  add column finished_mark text,
  add constraint product_labels_finished_check check ((finished_at is null) = (finished_mark is null)),
  add constraint product_labels_finished_mark_check check (finished_mark ~ '^[0-9a-f]{64}$');

create table app.label_finishes (
  label_id uuid primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  product_id uuid not null,
  finished_by uuid,
  created_at timestamptz not null default now(),
  foreign key (product_id, organisation_id) references public.products (id, organisation_id) on delete cascade
);
create index label_finishes_org_idx on app.label_finishes (organisation_id);
create index label_finishes_product_idx on app.label_finishes (product_id, organisation_id);
revoke all on app.label_finishes from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Plans and the counter
-- ---------------------------------------------------------------------------
create table app.organisation_plans (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  plan text not null check (plan in ('maker', 'studio', 'brand')),
  updated_at timestamptz not null default now()
);
revoke all on app.organisation_plans from public, anon, authenticated, service_role;

create function app.plan_products(p_plan text) returns integer language sql immutable set search_path = ''
as $$ select case p_plan when 'free' then 5 when 'maker' then 30 when 'studio' then 70 when 'brand' then 300 end; $$;

/** Every PIF that is finished or being made, and every label ever finished. */
create function app.product_usage(p_org uuid)
returns table (kind text, item_id uuid, product_id uuid, main_id uuid)
language sql stable security definer set search_path = ''
as $$
  select distinct 'pif', r.id, r.product_id, coalesce(p.scent_of, p.id)
    from public.pif_versions v
    join public.pif_records r on r.id = v.pif_record_id
    join public.products p on p.id = r.product_id
   where v.organisation_id = p_org
     and (v.generated_at is not null or exists (
           select 1 from public.generation_jobs g where g.pif_version_id = v.id and g.status in ('queued', 'running')))
  union all
  select 'label', l.label_id, l.product_id, coalesce(p.scent_of, p.id)
    from app.label_finishes l join public.products p on p.id = l.product_id
   where l.organisation_id = p_org;
$$;

/** The main products that use a place now: something was finished, and not everything was archived 30 days ago. */
create function app.product_places(p_org uuid) returns table (main_id uuid)
language sql stable security definer set search_path = ''
as $$
  select distinct u.main_id from app.product_usage(p_org) u
   where exists (select 1 from public.products p
                  where (p.id = u.main_id or p.scent_of = u.main_id)
                    and (p.archived_at is null or p.archived_at > now() - interval '30 days'));
$$;

/**
 * Two formulas are the same apart from at most 15% of the amount and 10 ingredients. An amount that is not known is not
 * held against the customer. True and false are answers; null means that one of them has no ingredients.
 */
create function app.formulas_match(p_formula uuid, p_other uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  with rows as (
    select i.formulation_id = p_formula as own, lower(regexp_replace(trim(i.inci_name), '\s+', ' ', 'g')) as name,
           sum(case when i.concentration_unit in ('ppm', 'mg/kg') then i.concentration_value / 10000
                    else i.concentration_value end) as amount,
           bool_or(i.concentration_value is null) as unknown
      from public.ingredients i
     where i.formulation_id = p_formula or i.formulation_id = p_other
     group by 1, 2
  ), pairs as (
    select s.name as own_name, m.name as main_name,
           case when coalesce(s.unknown, false) or coalesce(m.unknown, false) then 0
                else greatest(coalesce(s.amount, 0) - coalesce(m.amount, 0), 0) end as more,
           case when coalesce(s.unknown, false) or coalesce(m.unknown, false) then 0
                else greatest(coalesce(m.amount, 0) - coalesce(s.amount, 0), 0) end as less
      from (select * from rows where own) s full join (select * from rows where not own) m on m.name = s.name
  )
  select case when count(own_name) = 0 or count(main_name) = 0 then null
              else greatest(sum(more), sum(less)) <= 15
                   and count(own_name) filter (where main_name is null) <= 10
                   and count(main_name) filter (where own_name is null) <= 10
                   and count(own_name) filter (where main_name is not null) > 0 end
    from pairs;
$$;

/** A scent matches any version of its main product, so a new version of that product never locks a scent out. */
create function app.scent_matches(p_formula uuid, p_main uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select bool_or(app.formulas_match(p_formula, f.id)) from public.product_formulations f where f.product_id = p_main;
$$;

/** Refuses when a new finished PIF or label is not allowed. One at a time for each organisation. */
create function app.require_product_place(p_org uuid, p_product uuid, p_kind text, p_item uuid, p_formula uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_main uuid;
  v_plan text;
  v_match boolean;
begin
  if not app.feature_enabled('product_limits') then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('product_places:' || p_org, 0));
  select coalesce(scent_of, id) into v_main from public.products where id = p_product and organisation_id = p_org;
  if not found then
    raise exception 'NOT_FOUND: product' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.products where id in (p_product, v_main) and archived_at is not null) then
    raise exception 'PRODUCT_ARCHIVED: restore the product first' using errcode = 'P0001';
  end if;
  if v_main <> p_product then
    v_match := app.scent_matches(p_formula, v_main);
    if v_match is null then
      raise exception 'SCENT_NEEDS_FORMULA: both formulas are needed' using errcode = 'P0001';
    elsif not v_match then
      raise exception 'SCENT_DIFFERENT: the formula is not that of the main product' using errcode = 'P0001';
    end if;
  end if;
  v_plan := coalesce((select plan from app.organisation_plans where organisation_id = p_org), 'free');
  if v_plan = 'free' then
    if not exists (select 1 from app.product_usage(p_org) where kind = p_kind and item_id = p_item)
       and (select count(*) from app.product_usage(p_org) where kind = p_kind) >= app.plan_products('free') then
      if p_kind = 'pif' then
        raise exception 'FREE_PIFS_USED: every free PIF is used' using errcode = 'P0001';
      end if;
      raise exception 'FREE_LABELS_USED: every free label is used' using errcode = 'P0001';
    end if;
  elsif not exists (select 1 from app.product_places(p_org) where main_id = v_main)
        and (select count(*) from app.product_places(p_org)) >= app.plan_products(v_plan) then
    raise exception 'PLACES_FULL: every product of the plan is used' using errcode = 'P0001';
  end if;
end;
$$;

create function public.finish_label(p_org uuid, p_actor uuid, p_label uuid, p_revision integer, p_mark text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  l public.product_labels;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  select * into l from public.product_labels where id = p_label and organisation_id = p_org;
  if not found then
    raise exception 'NOT_FOUND: label' using errcode = 'P0002';
  end if;
  perform app.require_product_place(p_org, l.product_id, 'label', l.id, l.formulation_id);
  update public.product_labels set finished_at = now(), finished_mark = p_mark
   where id = p_label and organisation_id = p_org and revision = p_revision;
  if not found then
    raise exception 'CONFLICT: the label was changed since it was loaded' using errcode = 'P0001';
  end if;
  insert into app.label_finishes (label_id, organisation_id, product_id, finished_by)
  values (l.id, p_org, l.product_id, p_actor) on conflict (label_id) do nothing;
end;
$$;

/** Makes a scent an ordinary product again. If something of it was finished, it then needs its own place. */
create function public.detach_scent(p_org uuid, p_actor uuid, p_product uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_plan text;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  -- The main product first, as when it is archived or restored.
  perform 1 from public.products m where m.id = (select scent_of from public.products
    where id = p_product and organisation_id = p_org) for no key update;
  perform 1 from public.products
    where id = p_product and organisation_id = p_org and scent_of is not null for no key update;
  if not found then
    raise exception 'NOT_FOUND: scent' using errcode = 'P0002';
  end if;
  update public.products set scent_of = null where id = p_product;
  if app.feature_enabled('product_limits') then
    perform pg_advisory_xact_lock(hashtextextended('product_places:' || p_org, 0));
    select plan into v_plan from app.organisation_plans where organisation_id = p_org;
    if v_plan is not null and exists (select 1 from app.product_places(p_org) where main_id = p_product)
       and (select count(*) from app.product_places(p_org)) > app.plan_products(v_plan) then
      raise exception 'PLACES_FULL: every product of the plan is used' using errcode = 'P0001';
    end if;
  end if;
end;
$$;

/** What the pages show. */
create function public.product_allowance(p_org uuid, p_actor uuid, p_product uuid default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_plan text;
begin
  perform app.require_role(p_org, p_actor, 'viewer');
  v_plan := coalesce((select plan from app.organisation_plans where organisation_id = p_org), 'free');
  return jsonb_build_object(
    'enforced', app.feature_enabled('product_limits'), 'plan', v_plan, 'limit', app.plan_products(v_plan),
    'products', (select count(*) from app.product_places(p_org)),
    'pifs', (select count(*) from app.product_usage(p_org) where kind = 'pif'),
    'labels', (select count(*) from app.product_usage(p_org) where kind = 'label'),
    'has_place', exists (select 1 from app.product_places(p_org) x join public.products p
                           on p.id = p_product and x.main_id = coalesce(p.scent_of, p.id)));
end;
$$;

-- ---------------------------------------------------------------------------
-- A final PIF needs a place when it is requested. A failed or cancelled attempt gives it back by itself.
-- ---------------------------------------------------------------------------
create function app.generation_needs_place() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
begin
  if not app.feature_enabled('product_limits') then
    return new;
  end if;
  select * into r from public.pif_records where id = new.pif_record_id;
  perform app.require_product_place(new.organisation_id, r.product_id, 'pif', r.id, r.formulation_id);
  return new;
end;
$$;
create trigger generation_jobs_product_place before insert on public.generation_jobs
  for each row when (new.kind = 'version') execute function app.generation_needs_place();
-- An attempt that had given its place back and is queued again by an administrator.
create trigger generation_jobs_product_place_again before update of status on public.generation_jobs
  for each row when (new.kind = 'version' and new.status = 'queued' and old.status in ('failed', 'dead', 'cancelled'))
  execute function app.generation_needs_place();

-- ---------------------------------------------------------------------------
-- Archiving
-- ---------------------------------------------------------------------------
/** The 30 days are counted from the real moment: a customer cannot send another date. */
create function app.product_archive_time() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' and new.archived_at is not null then
    new.archived_at := coalesce(old.archived_at, now());
  end if;
  return new;
end;
$$;
create trigger products_archive_time before update of archived_at on public.products
  for each row execute function app.product_archive_time();

/** Restoring needs room again: in the family, and in the plan when the place was freed. */
create function app.product_restore() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_main uuid := coalesce(new.scent_of, new.id);
  v_plan text;
begin
  if new.scent_of is not null then
    -- Before the lock, so that it never waits for a main product that is being restored; and again after it.
    if exists (select 1 from public.products where id = v_main and archived_at is not null) then
      raise exception 'MAIN_ARCHIVED: restore the main product first' using errcode = 'P0001';
    end if;
    perform app.lock_scents(v_main);
    if exists (select 1 from public.products where id = v_main and archived_at is not null) then
      raise exception 'MAIN_ARCHIVED: restore the main product first' using errcode = 'P0001';
    end if;
    if (select count(*) from public.products where scent_of = v_main and archived_at is null) >= app.scent_limit() then
      raise exception 'SCENTS_FULL: the product has the largest number of scents' using errcode = 'P0001';
    end if;
  end if;
  perform app.lock_scents(v_main);
  if app.feature_enabled('product_limits') then
    perform pg_advisory_xact_lock(hashtextextended('product_places:' || new.organisation_id, 0));
    select plan into v_plan from app.organisation_plans where organisation_id = new.organisation_id;
    if v_plan is not null
       and exists (select 1 from app.product_usage(new.organisation_id) where main_id = v_main)
       and not exists (select 1 from app.product_places(new.organisation_id) where main_id = v_main)
       and (select count(*) from app.product_places(new.organisation_id)) >= app.plan_products(v_plan) then
      raise exception 'PLACES_FULL: every product of the plan is used' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
create trigger products_restore before update of archived_at on public.products
  for each row when (old.archived_at is not null and new.archived_at is null) execute function app.product_restore();

/** Scents are archived with their main product, and come back with it if they were archived together. */
create function app.archive_scents() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.lock_scents(new.id);
  update public.products set archived_at = new.archived_at
   where scent_of = new.id and archived_at is not distinct from old.archived_at;
  return null;
end;
$$;
create trigger products_archive_scents after update of archived_at on public.products
  for each row when (new.scent_of is null and (old.archived_at is null) <> (new.archived_at is null))
  execute function app.archive_scents();

-- ---------------------------------------------------------------------------
-- Execution rights
-- ---------------------------------------------------------------------------
revoke all on function
  app.scent_limit(), app.plan_products(text), app.product_usage(uuid), app.product_places(uuid),
  app.lock_scents(uuid), app.formulas_match(uuid, uuid), app.scent_matches(uuid, uuid), app.require_product_place(uuid, uuid, text, uuid, uuid),
  app.generation_needs_place(), app.product_archive_time(), app.product_restore(), app.archive_scents(),
  public.add_scent(uuid, uuid, uuid, text), public.finish_label(uuid, uuid, uuid, integer, text),
  public.detach_scent(uuid, uuid, uuid), public.product_allowance(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.add_scent(uuid, uuid, uuid, text), public.finish_label(uuid, uuid, uuid, integer, text),
  public.detach_scent(uuid, uuid, uuid), public.product_allowance(uuid, uuid, uuid)
  to service_role;
