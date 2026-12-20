-- Rollback of 20261219003880_platform_admin_identity (N10-1). DEVELOPMENT AND PRE-PRODUCTION ONLY
-- (owner decision OQ-4): after production use the migration is forward-only.
--
-- This rollback deliberately does NOT restore the pre-N10 state in full:
--   * the old public signatures with a caller-supplied administrator (p_admin) are NOT re-created;
--   * service_role gets NO EXECUTE on the five operations and NO write privilege on platform_admins.
-- The five bodies stay in app.*_impl, executable by the database owner only. Privileged operations
-- are then reachable through owner SQL only. docs/reviews/n10-1-platform-admin-identity-specification.md §4.
--
-- Guard: refuses while N10 data exists (a pinned factor, an admin.privileged_call audit row or any
-- platform_admin_changes row) unless the transaction states that this is a development database whose
-- N10 data may be discarded:  select set_config('pif.n10_rollback_ack', 'development-discard', true);
--
-- One transaction.

-- Batch 1 guard: migration 20261220003890 calls app.require_platform_admin_session from
-- public.platform_admin_session_status(); roll 3890 back first
-- (supabase/rollback/20261220003890_service_role_least_privilege.down.sql).
do $$
begin
  if to_regprocedure('public.platform_admin_session_status()') is not null
     or to_regclass('app.m3890_service_role_grants') is not null then
    raise exception 'N10_ROLLBACK_REFUSED: migration 20261220003890 is applied; roll it back first';
  end if;
end $$;

do $$
begin
  if to_regprocedure('app.require_platform_admin_session(interval)') is null then
    raise exception 'N10_ROLLBACK: migration 20261219003880 is not applied';
  end if;
  if (exists (select 1 from public.platform_admins where totp_factor_id is not null)
      or exists (select 1 from public.audit_logs where action = 'admin.privileged_call')
      or exists (select 1 from public.platform_admin_changes))
     and coalesce(current_setting('pif.n10_rollback_ack', true), '') <> 'development-discard' then
    raise exception 'N10_ROLLBACK_REFUSED: N10 has been used (pins, privileged calls or registry history). '
      'Forward-only after production use. In a development database only, set pif.n10_rollback_ack '
      'to development-discard in this transaction.';
  end if;
end $$;

drop function public.admin_adjust_credits(uuid, integer, text, text);
drop function public.cancel_job(uuid, text);
drop function public.requeue_job(uuid, text);
drop function public.resolve_subscription_change(uuid, text, text);
drop function public.resolve_stalled_plan_change(uuid, text);
drop function app.record_privileged_call(uuid, text, uuid, jsonb);
drop function app.require_platform_admin_session(interval);
drop function app.pin_platform_admin_factor(uuid, uuid, text);
drop function app.unpin_platform_admin_factor(uuid, text);
drop function app.revoke_platform_admin(uuid, text);
drop function app.grant_platform_admin(uuid, text, uuid);
drop function app.platform_admin_reason(text);

drop trigger platform_admins_history on public.platform_admins;
drop trigger platform_admins_pin_check on public.platform_admins;
drop function app.platform_admin_history();
drop function app.platform_admin_pin_check();
drop table public.platform_admin_changes;
drop index public.platform_admins_totp_factor_idx;
alter table public.platform_admins
  drop constraint platform_admins_pin_consistent,
  drop column pinned_at,
  drop column totp_factor_id;
drop function app.sha256_hex(uuid);

-- Postconditions: no p_admin public signature, no API path to the bodies, registry writes still closed.
do $$
declare s text;
begin
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('admin_adjust_credits', 'cancel_job', 'requeue_job',
                                'resolve_subscription_change', 'resolve_stalled_plan_change')) then
    raise exception 'N10_ROLLBACK_POSTCONDITION: a public signature of the five operations exists';
  end if;
  foreach s in array array[
    'app.admin_adjust_credits_impl(uuid, uuid, integer, text, text)', 'app.cancel_job_impl(uuid, uuid, text)',
    'app.requeue_job_gate_impl(uuid, uuid, text)', 'app.requeue_job_impl(uuid, uuid, text)',
    'app.resolve_subscription_change_impl(uuid, uuid, text, text)',
    'app.resolve_stalled_plan_change_impl(uuid, uuid, text)'] loop
    if has_function_privilege('service_role', s, 'execute') or has_function_privilege('authenticated', s, 'execute')
       or has_function_privilege('anon', s, 'execute') then
      raise exception 'N10_ROLLBACK_POSTCONDITION: % is executable by an API role', s;
    end if;
  end loop;
  if has_table_privilege('service_role', 'public.platform_admins', 'INSERT')
     or has_table_privilege('service_role', 'public.platform_admins', 'UPDATE')
     or has_table_privilege('service_role', 'public.platform_admins', 'DELETE') then
    raise exception 'N10_ROLLBACK_POSTCONDITION: service_role can write platform_admins';
  end if;
end $$;
