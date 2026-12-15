-- PIF Studio — Migration 2: identity and tenancy
-- profiles, organisations, organisation_members, organisation_invitations,
-- organisation_ai_consents, platform_admins, membership helpers, signup trigger.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text check (char_length(full_name) <= 200),
  locale text not null default 'en-GB',
  marketing_opt_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 200),
  legal_name text check (char_length(legal_name) <= 200),
  company_number text check (char_length(company_number) <= 50),
  address_line1 text, address_line2 text, city text, postcode text, region text,
  country char(2) check (country ~ '^[A-Z]{2}$'),
  billing_country char(2) check (billing_country ~ '^[A-Z]{2}$'),
  customer_type public.customer_type not null default 'consumer',
  vat_number text check (char_length(vat_number) <= 30),
  vat_number_status public.vat_number_status not null default 'none',
  stripe_customer_id text unique,
  storage_quota_bytes bigint not null default 262144000 check (storage_quota_bytes >= 0),
  storage_used_bytes bigint not null default 0 check (storage_used_bytes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table public.organisation_members (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.member_role not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, user_id)
);
create index organisation_members_user_idx on public.organisation_members (user_id);

-- Created now so that team features need no schema redesign later (no UI in the first release).
create table public.organisation_invitations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 320),
  role public.member_role not null check (role <> 'owner'),
  token_hash text not null unique,
  invited_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index organisation_invitations_org_idx on public.organisation_invitations (organisation_id);

create table public.organisation_ai_consents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  scope public.ai_consent_scope not null,
  disclosure_version text not null,
  accepted_by uuid not null references auth.users (id),
  accepted_at timestamptz not null default now(),
  withdrawn_by uuid references auth.users (id),
  withdrawn_at timestamptz,
  check ((withdrawn_at is null) = (withdrawn_by is null))
);
create unique index organisation_ai_consents_current_idx
  on public.organisation_ai_consents (organisation_id, scope) where withdrawn_at is null;

create table public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  granted_by uuid references auth.users (id),
  granted_at timestamptz not null default now()
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function app.set_updated_at();
create trigger organisations_updated_at before update on public.organisations
  for each row execute function app.set_updated_at();
create trigger organisation_members_updated_at before update on public.organisation_members
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Membership helpers (used by RLS policies and by SECURITY DEFINER functions)
-- ---------------------------------------------------------------------------
create or replace function app.member_role(p_org uuid, p_user uuid) returns public.member_role
language sql stable security definer set search_path = ''
as $$
  select m.role from public.organisation_members m
  where m.organisation_id = p_org and m.user_id = p_user;
$$;

-- True when the current authenticated user has at least p_min_role in p_org.
create or replace function app.has_org_role(p_org uuid, p_min_role public.member_role) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.member_role(p_org, auth.uid()) >= p_min_role, false);
$$;

-- Same check for an explicit actor; used inside service-only functions.
create or replace function app.require_role(p_org uuid, p_user uuid, p_min_role public.member_role)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_user is null or coalesce(app.member_role(p_org, p_user) >= p_min_role, false) is not true then
    raise exception 'FORBIDDEN: actor lacks role % in organisation', p_min_role using errcode = '42501';
  end if;
end;
$$;

create or replace function app.is_platform_admin(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.platform_admins where user_id = p_user);
$$;

-- Profiles visible to co-members (for team lists later).
create or replace function app.shares_org_with(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.organisation_members a
    join public.organisation_members b on a.organisation_id = b.organisation_id
    where a.user_id = auth.uid() and b.user_id = p_user
  );
$$;

revoke all on function app.member_role(uuid, uuid) from public;
revoke all on function app.has_org_role(uuid, public.member_role) from public;
revoke all on function app.require_role(uuid, uuid, public.member_role) from public;
revoke all on function app.is_platform_admin(uuid) from public;
revoke all on function app.shares_org_with(uuid) from public;
grant execute on function app.has_org_role(uuid, public.member_role) to authenticated, service_role;
grant execute on function app.shares_org_with(uuid) to authenticated;
grant execute on function app.member_role(uuid, uuid) to service_role;
grant execute on function app.require_role(uuid, uuid, public.member_role) to service_role;
grant execute on function app.is_platform_admin(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Owner protection: an organisation always keeps at least one owner.
-- ---------------------------------------------------------------------------
create or replace function app.keep_one_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid := coalesce(old.organisation_id, new.organisation_id);
begin
  -- Skip when the whole organisation is being deleted (cascade).
  if not exists (select 1 from public.organisations where id = v_org) then
    return null;
  end if;
  if not exists (
    select 1 from public.organisation_members where organisation_id = v_org and role = 'owner'
  ) then
    raise exception 'LAST_OWNER: an organisation must keep at least one owner' using errcode = 'P0001';
  end if;
  return null;
end;
$$;
create constraint trigger organisation_members_keep_owner
  after update or delete on public.organisation_members
  deferrable initially deferred
  for each row execute function app.keep_one_owner();

-- ---------------------------------------------------------------------------
-- Organisation creation (signup trigger and explicit RPC)
-- ---------------------------------------------------------------------------
create or replace function app.create_organisation_with_owner(p_user uuid, p_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid;
begin
  insert into public.organisations (name) values (p_name) returning id into v_org;
  insert into public.organisation_members (organisation_id, user_id, role) values (v_org, p_user, 'owner');
  -- credit_balances row is created by trigger on organisations (billing migration).
  return v_org;
end;
$$;
revoke all on function app.create_organisation_with_owner(uuid, text) from public;

create or replace function public.create_organisation_with_owner(p_user uuid, p_name text)
returns uuid
language sql security definer set search_path = ''
as $$
  select app.create_organisation_with_owner(p_user, p_name);
$$;
revoke all on function public.create_organisation_with_owner(uuid, text) from public, anon, authenticated;
grant execute on function public.create_organisation_with_owner(uuid, text) to service_role;

-- Every new auth user gets a profile and their own organisation (role: owner).
create or replace function app.handle_new_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'organisation_name', '')), '');
begin
  insert into public.profiles (id, full_name)
  values (new.id, nullif(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), ''));
  perform app.create_organisation_with_owner(
    new.id, left(coalesce(v_name, 'My business'), 200)
  );
  return new;
end;
$$;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();
