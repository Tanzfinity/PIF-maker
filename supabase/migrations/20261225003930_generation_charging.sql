-- WP3: permanent charging safeguards for PIF generations.
--
-- Approved specification: "Permanent Charging Safeguards", revision 6 (owner approval of 25 December 2026, local
-- implementation only, with C-1 to C-4 and the performance changes of sections 19 and 20), and "Same-organisation
-- concurrency performance", revision 2 (options A and B, 27 December 2026, local implementation only). Number 3900
-- stays reserved (OD-2b).
--
-- * Only a GENERATED version pays for product details. A failed version never decides whether a request is free.
-- * One active version attempt per PIF. The same content and decision joins it, anything else waits.
-- * Every check runs under the locks: credit balance, then PIF, then version, then generation job, then job.
-- * The kind of credit the customer reviewed is the only one that can be used.
-- * INV-1 to INV-8 hold for every writer, also outside the functions below.
--
-- Unchanged: hold_credit, consume and release of reservations, commit_generation, claim_jobs, fail_job, the R-1
-- recovery and sweep functions, both requeue functions, cancel_job, refunds, disputes, lot triggers and PL001. Two
-- small functions that they call, entitled_subscription and refresh_allowance_cache, keep their queries word for word
-- and change only their language.
--
-- Apply with the worker paused. The Supabase tool runs this file as one transaction: a refusal, a lock timeout or
-- any other error changes nothing, and the file can be run again.

-- ---------------------------------------------------------------------------
-- 1. Locks and checks, before anything changes
-- ---------------------------------------------------------------------------
do $check$
declare
  v_found text;
begin
  perform set_config('lock_timeout', '5s', true);
  lock table public.credit_balances in access exclusive mode;
  lock table public.pif_versions in access exclusive mode;
  lock table public.credit_reservations in access exclusive mode;
  lock table public.generation_jobs in access exclusive mode;

  -- Exactly level 3920: the functions replaced here, and those this migration relies on without changing them.
  if (select md5(string_agg(p.pronamespace::regnamespace || '.' || p.proname || ':' || p.pronargs || ':' || md5(p.prosrc),
                            ',' order by p.pronamespace::regnamespace::text collate "C", p.proname collate "C", p.pronargs))
        from pg_catalog.pg_proc p
       where p.pronamespace in ('app'::regnamespace, 'public'::regnamespace)
         and p.proname in (
           'classify_generation', 'preview_generation_impl', 'request_generation_impl', 'request_generation',
           'start_generation_job', 'request_rerender_impl', 'preview_generation', 'request_rerender',
           'hold_credit', 'ensure_allowance_locked', 'consume_reservation_locked', 'release_reservation_locked',
           'commit_generation', 'claim_jobs', 'fail_job', 'fail_job_internal', 'lock_job_ordered', 'on_job_dead',
           'dead_letter_unrecoverable', 'recover_expired_job', 'sweep_expired_reservations', 'requeue_job_impl',
           'requeue_job_gate_impl', 'cancel_job_impl', 'generation_ineligibility', 'current_cpsr',
           'entitled_subscription', 'refresh_allowance_cache')
     ) is distinct from 'f64ac069929c0432da4960a5661a7fd5'
     -- The text says nothing about how these three run: language, volatility, owner's rights and search path too.
     or (select count(*)
           from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
           join (values ('generation_ineligibility', 'plpgsql', 's'), ('entitled_subscription', 'sql', 's'),
                        ('refresh_allowance_cache', 'sql', 'v')) as e(name, language, volatility)
             on e.name = p.proname and e.language = l.lanname and e.volatility = p.provolatile::text
          where p.pronamespace = 'app'::regnamespace and p.prosecdef and p.proconfig = array['search_path=""']) <> 3
     or to_regclass('public.credit_reservations_one_held_per_version') is null
     or to_regclass('public.generation_jobs_one_active_per_version') is null
     or to_regclass('public.generation_jobs_pif_version_id_organisation_id_fk_idx') is null
     or not exists (select 1 from pg_catalog.pg_constraint
                     where conrelid = 'public.generation_jobs'::regclass
                       and conname = 'generation_jobs_pif_version_id_organisation_id_fkey')
     or not exists (select 1 from pg_catalog.pg_constraint
                     where conrelid = 'public.pif_versions'::regclass
                       and conname = 'pif_versions_pif_record_id_content_hash_key') then
    raise exception 'M3930_LEVEL: the generation and credit functions or indexes are not those of migration 20261223003920';
  end if;

  -- Existing data. Nothing is repaired or deleted: the owner decides each case. The same query, read-only:
  -- scripts/m3930-precheck.sql
  select string_agg(format('%s %s case(s): %s', c.code, c.n, c.ids), '; ' order by c.code) into v_found from (
-- <data checks>
    select x.code, count(*) as n, string_agg(x.id::text, ', ' order by x.id) filter (where x.place <= 20) as ids
      from (
        select f.code, f.id, row_number() over (partition by f.code order by f.id) as place
          from (
            -- DD-1: product details paid for twice in one PIF
            select 'DD-1' as code, v.id
              from (select id, count(*) over (partition by pif_record_id, material_hash) as same
                      from public.pif_versions
                     where generated_at is not null and charge_type in ('credit', 'free_correction')) v
             where v.same > 1
            union all
            -- DD-2: a generated paid version without exactly one used credit, or a generated free one with any
            select 'DD-2', v.id from public.pif_versions v
             where v.generated_at is not null
               and (select count(*) from public.credit_reservations r
                     where r.pif_version_id = v.id and r.status = 'consumed')
                   <> case when v.charge_type = 'credit' then 1 else 0 end
            union all
            -- DD-3: a used credit of a version that is not generated or not a paid one
            select 'DD-3', r.id
              from public.credit_reservations r join public.pif_versions v on v.id = r.pif_version_id
             where r.status = 'consumed' and (v.generated_at is null or v.charge_type <> 'credit')
            union all
            -- DD-4: more than one held or used credit for a version
            select 'DD-4', r.pif_version_id from public.credit_reservations r
             where r.status in ('held', 'consumed') group by r.pif_version_id having count(*) > 1
            union all
            -- DD-5: more than one active version attempt in a PIF
            select 'DD-5', v.pif_record_id
              from public.generation_jobs g join public.pif_versions v on v.id = g.pif_version_id
             where g.kind = 'version' and g.status in ('queued', 'running')
             group by v.pif_record_id having count(*) > 1
            union all
            -- DD-6: a held or used credit without an attempt of its version, or of a version that is not a paid one
            select 'DD-6', r.id
              from public.credit_reservations r join public.pif_versions v on v.id = r.pif_version_id
             where r.status in ('held', 'consumed')
               and (v.charge_type <> 'credit'
                    or not exists (select 1 from public.generation_jobs g
                                    where g.reservation_id = r.id and g.pif_version_id = r.pif_version_id))
            union all
            -- DD-7: an attempt whose credit belongs to another version
            select 'DD-7', g.id
              from public.generation_jobs g join public.credit_reservations r on r.id = g.reservation_id
             where r.pif_version_id <> g.pif_version_id
          ) f
      ) x
     group by x.code
-- </data checks>
  ) c;
  if v_found is not null then
    raise exception 'M3930_DATA_CHECK: %', v_found
      using hint = 'Nothing was changed. The ids are versions (DD-1, DD-2, DD-4), credits (DD-3, DD-6), PIFs (DD-5) and attempts (DD-7).';
  end if;
end $check$;

-- ---------------------------------------------------------------------------
-- 2. Columns, keys and indexes
-- ---------------------------------------------------------------------------
alter table public.generation_jobs
  add column pif_record_id uuid,
  add column request_fingerprint text check (request_fingerprint ~ '^[0-9a-f]{64}$');
comment on column public.generation_jobs.request_fingerprint is
  'Hash of everything the customer confirmed with this request key. Empty for attempts older than migration 3930.';

update public.generation_jobs g set pif_record_id = v.pif_record_id
  from public.pif_versions v where v.id = g.pif_version_id;
alter table public.generation_jobs alter column pif_record_id set not null;

-- INV-2: the PIF of an attempt is the PIF of its version. The existing key (version, organisation) is extended, not
-- joined by a second one: with two keys between the tables the API refuses every query that reads attempts through
-- versions as ambiguous, which stops the versions page and the WP2 charge check, in the old application too.
alter table public.pif_versions
  add constraint pif_versions_id_organisation_id_pif_record_id_key unique (id, organisation_id, pif_record_id);
alter table public.generation_jobs
  drop constraint generation_jobs_pif_version_id_organisation_id_fkey,
  add constraint generation_jobs_version_record_fkey
  foreign key (pif_version_id, organisation_id, pif_record_id)
  references public.pif_versions (id, organisation_id, pif_record_id);
drop index public.generation_jobs_pif_version_id_organisation_id_fk_idx;
create index generation_jobs_version_record_fk_idx
  on public.generation_jobs (pif_version_id, organisation_id, pif_record_id);

-- INV-1: at most one active version attempt per PIF. New copies are limited per version, as before.
create unique index generation_jobs_one_active_version_attempt on public.generation_jobs (pif_record_id)
  where kind = 'version' and status in ('queued', 'running');

-- INV-3: product details are paid for once per PIF. INV-4: one generated version per content.
create unique index pif_versions_details_paid_once on public.pif_versions (pif_record_id, material_hash)
  where generated_at is not null and charge_type in ('credit', 'free_correction');
create unique index pif_versions_content_generated_once on public.pif_versions (pif_record_id, content_hash)
  where generated_at is not null;
-- A failed version keeps its row and its decision, so its content may appear again.
alter table public.pif_versions drop constraint pif_versions_pif_record_id_content_hash_key;
create index pif_versions_record_content_idx on public.pif_versions (pif_record_id, content_hash);

-- INV-5: one held or used credit per version.
drop index public.credit_reservations_one_held_per_version;
create unique index credit_reservations_one_live_per_version on public.credit_reservations (pif_version_id)
  where status in ('held', 'consumed');

-- ---------------------------------------------------------------------------
-- 3. Decisions
-- ---------------------------------------------------------------------------
-- What this content costs, which failed version can be used again, and which attempt is active. Read under the
-- balance lock by its callers. The token covers the decision; the kind of credit is added by the preview.
create or replace function app.classify_generation(
  p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_existing public.pif_versions;
  v_latest public.pif_versions;
  v_attempt public.generation_jobs;
  v_outcome text;
  v_base uuid;
  v_items jsonb := coalesce(p_changes, '[]');
  v_stored jsonb := '[]';
  v_stranded uuid;
  v_match uuid;
  v_joins boolean := false;
  v_failed uuid;
  v_rules jsonb := '[]';
begin
  select * into v_latest from public.pif_versions
   where pif_record_id = p_record and generated_at is not null
   order by major_no desc, minor_no desc limit 1;

  -- Without a generated version there is no equal content and nothing is paid for (O1-a). The rules are needed for
  -- every outcome.
  if v_latest.id is not null then
    select * into v_existing from public.pif_versions
     where pif_record_id = p_record and content_hash = p_content_hash and generated_at is not null;
    select coalesce(jsonb_agg(distinct v.materiality_rules_version), '[]') into v_rules
      from public.pif_versions v
     where v.pif_record_id = p_record and v.generated_at is not null
       and v.charge_type in ('credit', 'free_correction');
  end if;

  if v_existing.id is not null then
    v_outcome := 'identical';
  elsif v_latest.id is not null
        and exists (select 1 from public.pif_versions
                     where pif_record_id = p_record and generated_at is not null
                       and material_hash = p_material_hash
                       and charge_type in ('credit', 'free_correction')) then
    v_outcome := 'free_minor_revision';
    v_base := v_latest.id;
  elsif v_latest.id is not null
        and jsonb_array_length(v_items) > 0
        and not exists (select 1 from jsonb_array_elements(v_items) i
                         where coalesce(i ->> 'classification', '') not in ('auto_spelling_correction', 'declared_correction')
                            or (i ->> 'classification' = 'declared_correction'
                                and char_length(coalesce(trim(i ->> 'reason'), '')) < 10)
                            or (i ->> 'classification' = 'declared_correction' and i ->> 'area' = 'formulation'
                                and coalesce((i ->> 'confirmed')::boolean, false) is not true)) then
    v_outcome := 'free_correction';
    v_base := v_latest.id;
    v_stored := v_items;
  else
    v_outcome := 'credit';
    v_stored := v_items;
  end if;

  -- INV-1: at most one.
  select * into v_attempt from public.generation_jobs
   where pif_record_id = p_record and kind = 'version' and status in ('queued', 'running');
  -- C-4 (Q5): a free attempt that nothing can finish any more. Its queue job has ended, it holds no credit, and no
  -- other queue job names it. It does not count as active; the next request closes it under the locks.
  if v_attempt.id is not null and v_attempt.reservation_id is null then
    if exists (select 1 from public.pif_versions v where v.id = v_attempt.pif_version_id and v.charge_type <> 'credit')
       and not exists (select 1 from public.credit_reservations r
                        where r.pif_version_id = v_attempt.pif_version_id and r.status in ('held', 'consumed'))
       and exists (select 1 from public.jobs j
                    where j.id = v_attempt.job_id and j.status in ('succeeded', 'dead', 'cancelled'))
       and not exists (select 1 from public.jobs j
                        where j.status in ('queued', 'running', 'retry_scheduled') and j.kind = 'pif_generation'
                          and lower(j.payload ->> 'generation_job_id') = v_attempt.id::text) then
      v_stranded := v_attempt.id;
      v_attempt := null;
    end if;
  end if;

  -- The failed version whose attempt ended last, whatever its decision was.
  select v.id into v_failed from public.pif_versions v
   where v.pif_record_id = p_record and v.content_hash = p_content_hash and v.generated_at is null
     and v.id is distinct from v_attempt.pif_version_id
   order by (select max(greatest(g.created_at, g.completed_at)) from public.generation_jobs g
              where g.pif_version_id = v.id) desc nulls last, v.major_no desc, v.minor_no desc
   limit 1;

  -- Without a failed version and without an active attempt no version with this content is left to use (O1-b). With
  -- an active attempt the search always runs: the version to join is not among the failed ones.
  if v_outcome <> 'identical' and (v_failed is not null or v_attempt.id is not null) then
    -- A version with the same content and the same decision: the active one is joined, a failed one is used again.
    -- A failed major version that is older than the latest generated one stays history.
    select v.id into v_match from public.pif_versions v
     where v.pif_record_id = p_record and v.content_hash = p_content_hash and v.generated_at is null
       and v.material_hash = p_material_hash and v.charge_type::text = v_outcome
       and v.base_version_id is not distinct from v_base and v.material_changes = v_stored
       and (v_outcome <> 'credit' or v_latest.id is null or v.major_no > v_latest.major_no)
     order by (v.id is not distinct from v_attempt.pif_version_id) desc, v.major_no desc, v.minor_no desc
     limit 1;
    v_joins := coalesce(v_match = v_attempt.pif_version_id, false);
  end if;

  return jsonb_build_object(
    'outcome', v_outcome,
    'existing_version_id', case when v_outcome = 'identical' then v_existing.id when not v_joins then v_match end,
    'existing_generated', v_outcome = 'identical',
    'base_version_id', v_base,
    'latest_version_id', v_latest.id,
    'latest_label', case when v_latest.id is not null then v_latest.major_no || '.' || v_latest.minor_no end,
    'change_items', v_stored,
    'active_attempt', case when v_attempt.id is not null then jsonb_build_object(
      'version_id', v_attempt.pif_version_id, 'generation_job_id', v_attempt.id, 'joins', v_joins) end,
    'stranded_attempt_id', v_stranded,
    'failed_version_id', v_failed,
    'paid_rules_versions', v_rules,
    'token', encode(extensions.digest(
      concat_ws('|', p_record, v_latest.id, p_content_hash, p_material_hash, v_outcome, v_items::text),
      'sha256'), 'hex'));
end;
$$;

-- Which kind of credit app.hold_credit would take now: the same order. Empty when there is none. PL/pgSQL, so that
-- PostgreSQL can keep the plan of the query for the connection (only the plan, never an answer).
create function app.next_credit_source(p_org uuid) returns public.credit_source
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_source public.credit_source;
begin
  select coalesce(
    (select c.kind::public.credit_source from (
       select 'subscription' as kind, x.id, x.expires_at, x.created_at as granted_at
         from public.subscription_allowances x
        where x.organisation_id = p_org and x.status = 'active'
          and x.period_start <= app.now() and x.expires_at > app.now()
          and x.granted - x.consumed - x.held - x.expired - x.restricted > 0
       union all
       select 'signup', y.id, y.expires_at, y.granted_at
         from public.signup_credit_grants y
        where y.organisation_id = p_org and y.status = 'active' and y.expires_at > app.now()
          and y.granted - y.consumed - y.held - y.expired > 0
     ) c
     order by c.expires_at, c.granted_at, c.id
     limit 1),
    (select 'purchased'::public.credit_source from public.credit_balances b
      where b.organisation_id = p_org and b.purchased_available > 0))
    into v_source;
  return v_source;
end;
$$;

-- The query of migration 1100, word for word, in PL/pgSQL for the same reason. Owner and permissions stay.
create or replace function app.current_cpsr(p_record uuid) returns public.pif_documents
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_cpsr public.pif_documents;
begin
  select d.* from public.pif_documents d
   where d.pif_record_id = p_record and d.kind = 'cpsr' and d.status = 'available'
     and d.deletion_requested_at is null
     and not exists (select 1 from public.pif_documents n
                      where n.supersedes_id = d.id and n.status = 'available' and n.deletion_requested_at is null)
   order by d.uploaded_at desc, d.id
   limit 1
    into v_cpsr;
  if not found then
    return null; -- as the SQL function did, and not a row of empty fields
  end if;
  return v_cpsr;
end;
$$;

-- The check of migration 1900. Only its last query changed, as its comment says.
create or replace function app.generation_ineligibility(
  r public.pif_records, p_snapshot jsonb, p_document_ids uuid[]
) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_checked timestamptz;
  v_changed timestamptz;
  v_cpsr public.pif_documents;
  v_profile public.regulatory_profiles;
  v_snapshot_docs uuid[];
  v_ids uuid[] := coalesce(p_document_ids, '{}');
begin
  select checked_at into v_checked from app.completeness_checks where pif_record_id = r.id;
  v_changed := greatest(
    r.updated_at,
    (select max(updated_at) from public.pif_sections where pif_record_id = r.id),
    (select updated_at from public.product_formulations where id = r.formulation_id),
    (select max(updated_at) from public.ingredients where formulation_id = r.formulation_id),
    (select updated_at from public.responsible_persons where id = r.responsible_person_id),
    (select max(updated_at) from public.pif_documents where pif_record_id = r.id and kind <> 'generated_pif'));
  if v_checked is null or v_checked < v_changed then
    return 'stale_completeness';
  end if;
  if r.documentation_status <> 'documentation_supplied' then
    return 'documentation_incomplete';
  end if;
  if r.cpsr_status <> 'uploaded_declared_signed' then
    return 'cpsr_not_declared';
  end if;
  v_cpsr := app.current_cpsr(r.id);
  if v_cpsr.id is null or not v_cpsr.cpsr_signed_declaration or not (v_cpsr.id = any (v_ids)) then
    return 'cpsr_not_included';
  end if;
  select * into v_profile from public.regulatory_profiles where id = r.regulatory_profile_id;
  if p_snapshot ->> 'market' is distinct from r.market::text
     or p_snapshot ->> 'regulatoryProfileId' is distinct from r.regulatory_profile_id::text
     or p_snapshot ->> 'regulatoryProfileVersion' is distinct from v_profile.version::text then
    return 'snapshot_mismatch';
  end if;
  select coalesce(array_agg(distinct e.v::uuid order by e.v::uuid), '{}'::uuid[]) into v_snapshot_docs
    from jsonb_array_elements_text(jsonb_path_query_array(p_snapshot, '$.documents[*].id')) as e(v);
  if v_snapshot_docs is distinct from
     (select coalesce(array_agg(distinct u.id order by u.id), '{}'::uuid[]) from unnest(v_ids) as u(id)) then
    return 'snapshot_mismatch';
  end if;
  -- (select v_ids) hides the number of ids from the planner, so that the plan can be kept. Same ids, same answer.
  if exists (select 1 from public.pif_documents d where d.id = any ((select v_ids)::uuid[])
              and (d.sha256 is null or d.deletion_requested_at is not null)) then
    return 'documents_unavailable';
  end if;
  return null;
end;
$$;

-- The two queries of migrations 600 and 1800, word for word, in PL/pgSQL for the same reason as above: the plan can be
-- kept. Billing, refunds and disputes reach them too.
create or replace function app.entitled_subscription(p_org uuid) returns public.subscriptions
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_subscription public.subscriptions;
begin
  select s.* from public.subscriptions s
  where s.organisation_id = p_org
    and s.status in ('active', 'trialing')
    and s.paid_through is not null and s.paid_through > app.now()
  order by s.created_at desc limit 1
    into v_subscription;
  if not found then
    return null; -- as the SQL function did, and not a row of empty fields
  end if;
  return v_subscription;
end;
$$;

create or replace function app.refresh_allowance_cache(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.credit_balances b
     set allowance_available = coalesce((
       select sum(a.granted - a.consumed - a.held - a.expired - a.restricted)
       from public.subscription_allowances a
       where a.organisation_id = p_org and a.status = 'active'), 0)
   where b.organisation_id = p_org;
end;
$$;

-- The allowance is updated first (this also locks the balance), so the decision, the kind of credit and the
-- balances of one preview belong together.
create or replace function app.preview_generation_impl(
  p_org uuid, p_actor uuid, p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c jsonb;
  b jsonb;
  v_source public.credit_source;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  if not exists (select 1 from public.pif_records where id = p_record and organisation_id = p_org) then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  b := public.ensure_current_allowance(p_org);
  c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes);
  v_source := app.next_credit_source(p_org);
  return (c - 'stranded_attempt_id') || jsonb_build_object(
    'credit_required', c ->> 'outcome' = 'credit' and not coalesce((c #>> '{active_attempt,joins}')::boolean, false),
    'credit_source', v_source,
    'active_attempt', case when jsonb_typeof(c -> 'active_attempt') = 'object'
                           then (c -> 'active_attempt') - 'generation_job_id' end,
    'token', (c ->> 'token') || '.' || coalesce(v_source::text, 'none'),
    'balances', b);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Requests
-- ---------------------------------------------------------------------------
drop function app.start_generation_job(uuid, uuid, uuid, public.generation_kind, uuid, text);
-- The caller passes the PIF it has locked. INV-2 refuses a PIF that is not the one of the version.
create function app.start_generation_job(
  p_org uuid, p_actor uuid, p_version uuid, p_record uuid, p_kind public.generation_kind, p_reservation uuid,
  p_key text, p_fingerprint text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_gen uuid := gen_random_uuid();
  v_job uuid;
begin
  -- 45 s lease: below the 50 s drain budget, so a claimed render always fits one worker run.
  v_job := public.enqueue_job('pif_generation', p_org, jsonb_build_object('generation_job_id', v_gen),
                              'pif_generation:' || v_gen, null, 3, 45);
  insert into public.generation_jobs (id, organisation_id, pif_version_id, pif_record_id, kind, reservation_id, job_id,
                                      idempotency_key, request_fingerprint, requested_by)
  values (v_gen, p_org, p_version, p_record, p_kind, p_reservation, v_job, p_key, p_fingerprint, p_actor);
  return v_gen;
end;
$$;

-- Each check after a lock is a statement of its own: it sees what the other transaction committed. Every refusal
-- undoes everything. The numbers are the steps of the approved specification (6.2).
create or replace function app.request_generation_impl(
  p_org uuid, p_actor uuid, p_record uuid, p_snapshot jsonb, p_content_hash text, p_material_hash text,
  p_rules_version text, p_changes jsonb, p_document_ids uuid[], p_classification_token text,
  p_confirm_charge boolean, p_key text, p_free_daily_limit integer default 10, p_reservation_minutes integer default 30
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.pif_records;
  c jsonb;
  v_outcome text;
  v_version uuid;
  v_new boolean;
  v_major integer;
  v_minor integer;
  v_res public.credit_reservations;
  v_gen uuid;
  v_attempt public.generation_jobs;
  v_reason text;
  v_source text := split_part(coalesce(p_classification_token, ''), '.', 2);
  v_fingerprint text;
begin
  perform app.require_role(p_org, p_actor, 'editor'); -- 1

  -- 1a: a known request key is answered without any lock. It only reads; the identity of a saved attempt never
  -- changes (INV-6). A key that is not found proves nothing, and one without a fingerprint (older than this
  -- migration) is left to step 3.
  v_fingerprint := encode(extensions.digest(jsonb_build_array(
    p_org, p_actor, p_record, 'version', p_content_hash, p_material_hash, p_rules_version, coalesce(p_changes, '[]'),
    coalesce(p_confirm_charge, false), v_source)::text, 'sha256'), 'hex');
  select * into v_attempt from public.generation_jobs where idempotency_key = p_key;
  if found and v_attempt.request_fingerprint is not null then
    if v_attempt.organisation_id <> p_org then
      raise exception 'FORBIDDEN' using errcode = '42501';
    end if;
    if v_attempt.kind <> 'version' or v_attempt.requested_by is distinct from p_actor
       or v_attempt.pif_record_id <> p_record or v_attempt.request_fingerprint <> v_fingerprint then
      raise exception 'REQUEST_KEY_REUSED: this request key belongs to another request' using errcode = 'P0001';
    end if;
    return jsonb_build_object('outcome', 'duplicate', 'generation_job_id', v_attempt.id,
                              'version_id', v_attempt.pif_version_id);
  end if;

  perform app.lock_balance(p_org); -- 2

  -- 3: the same request again gets its first answer, whatever happened since. Looked up again under the lock: the
  -- first press may have been saved while this one waited.
  select * into v_attempt from public.generation_jobs where idempotency_key = p_key;
  if found then
    if v_attempt.organisation_id <> p_org then
      raise exception 'FORBIDDEN' using errcode = '42501';
    end if;
    if v_attempt.kind <> 'version' or v_attempt.requested_by is distinct from p_actor
       or v_attempt.pif_record_id <> p_record
       or coalesce(v_attempt.request_fingerprint, v_fingerprint) <> v_fingerprint then
      raise exception 'REQUEST_KEY_REUSED: this request key belongs to another request' using errcode = 'P0001';
    end if;
    return jsonb_build_object('outcome', 'duplicate', 'generation_job_id', v_attempt.id,
                              'version_id', v_attempt.pif_version_id);
  end if;

  select * into r from public.pif_records where id = p_record and organisation_id = p_org for update; -- 4
  if not found then
    raise exception 'NOT_FOUND: PIF record' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.organisations o where o.id = p_org and o.deleted_at is not null) then -- 5
    raise exception 'ORGANISATION_DELETED: no new generation for a deleted organisation' using errcode = 'P0001';
  end if;
  if r.lifecycle_status = 'archived' then
    raise exception 'RECORD_ARCHIVED: no new generation for an archived PIF' using errcode = 'P0001';
  end if;

  c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes); -- 6
  if c ->> 'outcome' = 'identical' then -- 7: nothing is created or charged, so an old token does not matter
    return jsonb_build_object('outcome', 'identical', 'version_id', c -> 'existing_version_id', 'charged', false);
  end if;

  -- C-4: close a free attempt that nothing can finish any more, after reading it again under the locks.
  if c ->> 'stranded_attempt_id' is not null then
    select * into v_attempt from public.generation_jobs where id = (c ->> 'stranded_attempt_id')::uuid for update;
    perform 1 from public.jobs where id = v_attempt.job_id for update;
    c := app.classify_generation(p_record, p_content_hash, p_material_hash, p_changes);
    if (c ->> 'stranded_attempt_id')::uuid = v_attempt.id then
      update public.generation_jobs set status = 'dead', error_code = 'RECOVERY_FAILED', completed_at = app.now()
       where id = v_attempt.id;
      perform app.audit(p_org, null, 'system', 'pif.generation_attempt_closed', 'pif_versions',
        v_attempt.pif_version_id::text, jsonb_build_object('generation_job_id', v_attempt.id, 'job_id', v_attempt.job_id));
    end if;
  end if;

  if jsonb_typeof(c -> 'active_attempt') = 'object' then -- 8
    if (c #>> '{active_attempt,joins}')::boolean then
      return jsonb_build_object('outcome', 'in_progress', 'version_id', c #> '{active_attempt,version_id}',
        'generation_job_id', c #> '{active_attempt,generation_job_id}', 'charged', false);
    end if;
    raise exception 'GENERATION_IN_PROGRESS: another version of this PIF is being generated' using errcode = 'P0001';
  end if;

  if exists ( -- 9
    select 1 from unnest(coalesce(p_document_ids, '{}')) as d(id)
     where not exists (select 1 from public.pif_documents x
                        where x.id = d.id and x.organisation_id = p_org
                          and (x.pif_record_id is null or x.pif_record_id = p_record)
                          and x.status = 'available' and x.kind <> 'generated_pif')
  ) then
    raise exception 'INVALID_DOCUMENTS: a referenced document is not an available document of this PIF' using errcode = 'P0001';
  end if;
  v_reason := app.generation_ineligibility(r, p_snapshot, p_document_ids);
  if v_reason is not null then
    raise exception 'NOT_ELIGIBLE: %', v_reason using errcode = 'P0001';
  end if;

  if c ->> 'token' is distinct from split_part(p_classification_token, '.', 1) then -- 10
    raise exception 'CLASSIFICATION_CHANGED: the record changed since the preview' using errcode = 'P0001';
  end if;
  v_outcome := c ->> 'outcome';
  if v_outcome = 'credit' then
    if exists (select 1 from jsonb_array_elements_text(c -> 'paid_rules_versions') as x(v)
                where x.v is distinct from p_rules_version) then
      raise exception 'RULES_VERSION_CHANGED: details paid for under other materiality rules cannot be compared' using errcode = 'P0001';
    end if;
    if not coalesce(p_confirm_charge, false) then -- 11
      raise exception 'CONFIRMATION_REQUIRED: generating this version uses 1 credit' using errcode = 'P0001';
    end if;
  end if;

  v_version := (c ->> 'existing_version_id')::uuid; -- 12
  v_new := v_version is null;
  if v_new then
    if v_outcome = 'credit' then
      select coalesce(max(major_no), 0) + 1 into v_major from public.pif_versions where pif_record_id = p_record;
      v_minor := 0;
    else
      if not public.consume_rate_limit('free_generation:' || p_record, 86400, p_free_daily_limit) then
        raise exception 'RATE_LIMITED: free generations for this PIF are limited per day' using errcode = 'P0001';
      end if;
      select pv.major_no into v_major from public.pif_versions pv where pv.id = (c ->> 'base_version_id')::uuid;
      select coalesce(max(minor_no), 0) + 1 into v_minor from public.pif_versions
       where pif_record_id = p_record and major_no = v_major;
    end if;
    insert into public.pif_versions (
      organisation_id, pif_record_id, major_no, minor_no, snapshot, content_hash, material_hash,
      materiality_rules_version, material_changes, charge_type, base_version_id, regulatory_profile_id,
      documentation_status, cpsr_status, referenced_document_ids, created_by)
    values (
      p_org, p_record, v_major, v_minor, p_snapshot, p_content_hash, p_material_hash, p_rules_version,
      c -> 'change_items', v_outcome::public.charge_type, (c ->> 'base_version_id')::uuid, r.regulatory_profile_id,
      r.documentation_status, r.cpsr_status, coalesce(p_document_ids, '{}'), p_actor)
    returning id into v_version;
  end if;

  if v_outcome = 'credit' then
    -- 13: a version created by this call is seen by nobody else and has no credit yet; INV-5 guards it.
    if not v_new then
      if exists (select 1 from public.credit_reservations
                  where pif_version_id = v_version and status in ('held', 'consumed')) then
        raise exception 'CREDIT_SETTLING: the credit of the last attempt has not been returned yet' using errcode = 'P0001';
      end if;
    end if;
    perform app.ensure_allowance_locked(p_org); -- 14
    v_res := app.hold_credit(p_org, p_actor, v_version, 'generation:' || p_key,
                             app.now() + make_interval(mins => p_reservation_minutes));
    if v_res.id is null then
      raise exception 'INSUFFICIENT_CREDITS: no subscription or purchased credit available' using errcode = 'P0001';
    end if;
    if v_res.source::text is distinct from v_source then
      raise exception 'CREDIT_SOURCE_CHANGED: another kind of credit would be used' using errcode = 'P0001';
    end if;
  end if;

  if v_new and v_outcome = 'free_correction' then -- 15
    -- A declared correction to the formulation invalidates the CPSR declaration (ADR 0004).
    if r.cpsr_status = 'uploaded_declared_signed' and exists (
         select 1 from jsonb_array_elements(c -> 'change_items') i
          where i ->> 'classification' = 'declared_correction' and i ->> 'area' = 'formulation') then
      update public.pif_records set cpsr_status = 'uploaded_pending_declaration', documentation_status = 'incomplete'
       where id = p_record;
    end if;
    -- Accountability: frequent declared corrections are flagged for review, never charged.
    if (select count(*) from public.pif_versions
         where pif_record_id = p_record and charge_type = 'free_correction'
           and created_at > app.now() - interval '90 days') > 3 then
      perform app.audit(p_org, p_actor, 'system', 'credit.correction_review_flag', 'pif_records', p_record::text,
        jsonb_build_object('version_id', v_version));
    end if;
  end if;

  v_gen := app.start_generation_job(p_org, p_actor, v_version, r.id, 'version', v_res.id, p_key, v_fingerprint); -- 16
  perform app.audit(p_org, p_actor, 'user', 'pif.generation_requested', 'pif_versions', v_version::text,
    jsonb_build_object('outcome', v_outcome, 'charged', v_res.id is not null, 'source', v_res.source));
  return jsonb_build_object('outcome', v_outcome, 'version_id', v_version, 'generation_job_id', v_gen,
                            'charged', v_res.id is not null, 'credit_source', v_res.source);
end;
$$;

create or replace function public.request_generation(
  p_org uuid, p_actor uuid, p_record uuid, p_snapshot jsonb, p_content_hash text, p_material_hash text,
  p_rules_version text, p_changes jsonb, p_document_ids uuid[], p_classification_token text,
  p_confirm_charge boolean, p_key text, p_free_daily_limit integer default 10, p_reservation_minutes integer default 30
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform app.require_generation_available();
  return app.request_generation_impl(p_org, p_actor, p_record, p_snapshot, p_content_hash, p_material_hash,
    p_rules_version, p_changes, p_document_ids, p_classification_token, p_confirm_charge, p_key,
    p_free_daily_limit, p_reservation_minutes);
end;
$$;

-- The first answer to a request key, for a reply that was lost. Reads only, so it also works while generation is
-- switched off. Empty unless organisation, person and PIF are those of the request.
create function public.generation_request_result(p_org uuid, p_actor uuid, p_record uuid, p_key text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_role(p_org, p_actor, 'editor');
  return (select jsonb_build_object('outcome', 'duplicate', 'generation_job_id', g.id, 'version_id', g.pif_version_id)
            from public.generation_jobs g
           where g.idempotency_key = p_key and g.kind = 'version'
             and g.organisation_id = p_org and g.requested_by = p_actor and g.pif_record_id = p_record);
end;
$$;

-- A new copy of a generated version: free, and never beside another copy of the same version.
create or replace function app.request_rerender_impl(
  p_org uuid, p_actor uuid, p_version uuid, p_key text, p_free_daily_limit integer default 10
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.pif_versions;
  r public.pif_records;
  g public.generation_jobs;
  v_gen uuid;
  v_fingerprint text;
begin
  perform app.require_role(p_org, p_actor, 'editor');
  perform app.lock_balance(p_org);
  v_fingerprint := encode(extensions.digest(
    jsonb_build_array(p_org, p_actor, p_version, 'rerender')::text, 'sha256'), 'hex');
  select * into g from public.generation_jobs where idempotency_key = p_key;
  if found then
    if g.organisation_id <> p_org then
      raise exception 'FORBIDDEN' using errcode = '42501';
    end if;
    if g.kind <> 'rerender' or g.requested_by is distinct from p_actor or g.pif_version_id <> p_version
       or coalesce(g.request_fingerprint, v_fingerprint) <> v_fingerprint then
      raise exception 'REQUEST_KEY_REUSED: this request key belongs to another request' using errcode = 'P0001';
    end if;
    return jsonb_build_object('outcome', 'duplicate', 'generation_job_id', g.id);
  end if;
  select x.* into r from public.pif_records x
   where x.organisation_id = p_org
     and x.id = (select y.pif_record_id from public.pif_versions y where y.id = p_version and y.organisation_id = p_org)
     for update;
  -- Not "for update": an export package being requested reads this version first and the PIF second, so the two
  -- could wait for each other.
  select * into v from public.pif_versions where id = p_version and organisation_id = p_org for no key update;
  if not found or v.generated_at is null then
    raise exception 'NOT_FOUND: generated PIF version' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.organisations o where o.id = p_org and o.deleted_at is not null) then
    raise exception 'ORGANISATION_DELETED: no new copy for a deleted organisation' using errcode = 'P0001';
  end if;
  if r.lifecycle_status = 'archived' then
    raise exception 'RECORD_ARCHIVED: no new copy for an archived PIF' using errcode = 'P0001';
  end if;
  select * into g from public.generation_jobs where pif_version_id = p_version and status in ('queued', 'running');
  if found then
    return jsonb_build_object('outcome', 'in_progress', 'generation_job_id', g.id);
  end if;
  if not public.consume_rate_limit('free_generation:' || v.pif_record_id, 86400, p_free_daily_limit) then
    raise exception 'RATE_LIMITED: free generations for this PIF are limited per day' using errcode = 'P0001';
  end if;
  v_gen := app.start_generation_job(p_org, p_actor, p_version, r.id, 'rerender', null, p_key, v_fingerprint);
  return jsonb_build_object('outcome', 'rerender', 'generation_job_id', v_gen, 'charged', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. INV-6 to INV-8, for every writer
-- ---------------------------------------------------------------------------
-- INV-6. An attempt keeps the credit its customer confirmed: a requeue that would need another one is refused (C-2).
create function app.guard_attempt_identity() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (new.organisation_id, new.pif_record_id, new.pif_version_id, new.kind, new.reservation_id, new.idempotency_key,
      new.request_fingerprint)
     is distinct from
     (old.organisation_id, old.pif_record_id, old.pif_version_id, old.kind, old.reservation_id, old.idempotency_key,
      old.request_fingerprint) then
    raise exception 'ATTEMPT_IDENTITY: the PIF, version, credit and request of an attempt never change (attempt %)', old.id
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- INV-7 and INV-8 run when the transaction ends, because a commit marks the version before it uses the credit. They
-- read the rows as they are then, not as they were when the trigger fired.
create function app.check_generated_charge() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v public.pif_versions;
  v_used integer;
begin
  -- Two statements: each table has only one of the two fields. (A credit has an "id" too, but it is not the version.)
  if tg_table_name = 'pif_versions' then
    select * into v from public.pif_versions where id = new.id;
  else
    select * into v from public.pif_versions where id = old.pif_version_id;
  end if;
  if v.id is null or v.generated_at is null then
    return null;
  end if;
  select count(*) into v_used from public.credit_reservations where pif_version_id = v.id and status = 'consumed';
  if v_used <> (case when v.charge_type = 'credit' then 1 else 0 end) then
    raise exception 'CHARGE_INVARIANT: INV-7, generated version % (%) has % used credits', v.id, v.charge_type, v_used
      using errcode = 'P0001';
  end if;
  return null;
end;
$$;

create function app.check_live_credit() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r public.credit_reservations;
begin
  select * into r from public.credit_reservations where id = new.id;
  if r.id is null or r.status not in ('held', 'consumed') then
    return null;
  end if;
  if not exists (select 1 from public.pif_versions v
                  where v.id = r.pif_version_id and v.organisation_id = r.organisation_id and v.charge_type = 'credit'
                    and (r.status = 'held' or v.generated_at is not null))
     or not exists (select 1 from public.generation_jobs g
                     where g.reservation_id = r.id and g.pif_version_id = r.pif_version_id) then
    raise exception 'CHARGE_INVARIANT: INV-8, % credit % has no matching paid version and attempt', r.status, r.id
      using errcode = 'P0001';
  end if;
  return null;
end;
$$;

revoke all on function app.next_credit_source(uuid) from public, anon, authenticated, service_role;
revoke all on function app.start_generation_job(uuid, uuid, uuid, uuid, public.generation_kind, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function app.guard_attempt_identity() from public, anon, authenticated, service_role;
revoke all on function app.check_generated_charge() from public, anon, authenticated, service_role;
revoke all on function app.check_live_credit() from public, anon, authenticated, service_role;
revoke all on function public.generation_request_result(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.generation_request_result(uuid, uuid, uuid, text) to service_role;

create trigger generation_jobs_identity before update on public.generation_jobs
  for each row execute function app.guard_attempt_identity();

create constraint trigger pif_versions_generated_charge
  after insert or update of generated_at on public.pif_versions
  deferrable initially deferred for each row when (new.generated_at is not null)
  execute function app.check_generated_charge();
create constraint trigger credit_reservations_used_credit_kept
  after update or delete on public.credit_reservations
  deferrable initially deferred for each row when (old.status = 'consumed')
  execute function app.check_generated_charge();
create constraint trigger credit_reservations_live_credit
  after insert or update of status, pif_version_id, organisation_id on public.credit_reservations
  deferrable initially deferred for each row when (new.status in ('held', 'consumed'))
  execute function app.check_live_credit();
