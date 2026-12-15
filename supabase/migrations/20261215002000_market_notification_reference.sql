-- Market-specific notification references (owner review of Milestone 5, item A).
--
-- Great Britain: SCPN. Northern Ireland and the European Union: CPNP (draft profiles; qualified
-- review pending). Step 2 of the wizard stores the reference as typed (`notification_reference`)
-- and, separately, the customer's explicit confirmation of the system it belongs to
-- (`notification_system`). This migration:
--   * refuses, server-side, a confirmation or a newly entered reference that names the other
--     market's system (an SCPN reference can never be recorded as a CPNP reference or vice versa);
--   * changes no existing data: references already stored are not converted or relabelled, and a
--     record whose reference and confirmation do not change is never refused;
--   * points the BUSINESS.NOTIFICATION rule (still "info", non-blocking) at a market-aware check,
--     which flags existing, unconfirmed references for the customer to confirm.
-- Snapshots of generated versions are immutable and are not touched.

create or replace function app.notification_system(p_market public.market) returns text
language sql immutable set search_path = ''
as $$
  select case p_market when 'GB' then 'SCPN' else 'CPNP' end;
$$;

create or replace function app.check_notification_reference() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref text := nullif(btrim(new.data ->> 'notification_reference'), '');
  v_sys text := nullif(btrim(new.data ->> 'notification_system'), '');
  v_market public.market;
  v_expected text;
  v_other text;
begin
  if new.step <> 2 then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and v_ref is not distinct from nullif(btrim(old.data ->> 'notification_reference'), '')
     and v_sys is not distinct from nullif(btrim(old.data ->> 'notification_system'), '') then
    return new; -- unchanged: existing records are never refused or relabelled
  end if;
  select market into v_market from public.pif_records where id = new.pif_record_id;
  v_expected := app.notification_system(v_market);
  v_other := case v_expected when 'SCPN' then 'CPNP' else 'SCPN' end;
  if v_sys is not null and v_sys not in ('SCPN', 'CPNP') then
    raise exception 'INVALID_INPUT: unknown notification system' using errcode = 'P0001';
  end if;
  if v_sys is not null and v_sys <> v_expected then
    raise exception 'NOTIFICATION_MARKET_MISMATCH: % does not apply to market %', v_sys, v_market
      using errcode = 'P0001';
  end if;
  if v_ref ~* ('(^|[^a-z0-9])' || v_other || '([^a-z0-9]|$)') then
    raise exception 'NOTIFICATION_MARKET_MISMATCH: the reference names % but market % uses %', v_other, v_market,
      v_expected using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger pif_sections_notification before insert or update on public.pif_sections
  for each row execute function app.check_notification_reference();

update public.regulatory_rules r
   set rule_type = 'custom',
       params = '{"check": "notification_reference_market"}',
       guidance_md = 'Record and confirm the product notification reference for this market (Great Britain: SCPN; Northern Ireland and the EU: CPNP) when you have one.'
  from public.regulatory_profiles p
 where r.profile_id = p.id and p.status = 'draft' and p.version = 1 and r.code = 'BUSINESS.NOTIFICATION';
