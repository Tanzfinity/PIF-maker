-- Rollback for 20261216002500_claim_deadlines.sql (forward-only: apply as a new migration).
-- Restores the Milestone 2 claim_jobs (ordering only), the enqueue_job without a range check
-- (default 60 s) and removes the strict_claim_filter flag. Timeouts normalised to 45 s by the
-- forward migration are not raised again: a shorter lease is always safe.
-- The application must be reverted to a runner that passes p_prefer_within_seconds.
-- A faster, partial rollback needs no migration:
--   update app.feature_flags set enabled = false where key = 'strict_claim_filter';

drop function public.claim_jobs(text, integer, text[], integer);

create function public.claim_jobs(
  p_worker text, p_limit integer default 1, p_kinds text[] default null, p_prefer_within_seconds integer default null
)
returns setof public.jobs
language plpgsql security definer set search_path = ''
as $$
declare j public.jobs;
begin
  for j in
    with due as (
      select id from public.jobs
       where status in ('queued', 'retry_scheduled') and run_after <= app.now()
         and (p_kinds is null or kind = any (p_kinds))
       order by (p_prefer_within_seconds is null or timeout_seconds <= p_prefer_within_seconds) desc,
                run_after, created_at
       limit greatest(p_limit, 0)
       for update skip locked
    )
    update public.jobs t set
      status = 'running', attempts = t.attempts + 1, lease_token = gen_random_uuid(),
      locked_by = p_worker, locked_until = app.now() + make_interval(secs => t.timeout_seconds)
    from due where t.id = due.id
    returning t.*
  loop
    if j.kind = 'pif_generation' then
      update public.generation_jobs
         set status = 'running', attempt_count = attempt_count + 1
       where id = (j.payload ->> 'generation_job_id')::uuid;
    end if;
    return next j;
  end loop;
end;
$$;
revoke all on function public.claim_jobs(text, integer, text[], integer) from public, anon, authenticated;
grant execute on function public.claim_jobs(text, integer, text[], integer) to service_role;

create or replace function public.enqueue_job(
  p_kind text, p_org uuid, p_payload jsonb, p_key text,
  p_run_after timestamptz default null, p_max_attempts integer default 3, p_timeout_seconds integer default 60
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  insert into public.jobs (kind, organisation_id, payload, idempotency_key, run_after, max_attempts, timeout_seconds)
  values (p_kind, p_org, coalesce(p_payload, '{}'), p_key, coalesce(p_run_after, app.now()),
          p_max_attempts, p_timeout_seconds)
  on conflict (idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.jobs where idempotency_key = p_key;
  end if;
  return v_id;
end;
$$;

drop function app.job_max_timeout_seconds();
delete from app.feature_flags where key = 'strict_claim_filter';
