-- Rollback of 20270101003970_invitation_session_wrappers. DEVELOPMENT ONLY.
--
-- Drops the four session functions and their helper. No row changes: invitations and memberships
-- stay, and the migration 2100 functions are untouched. Until the migration is applied again, the
-- Users page says that invitations are not available and no invitation can be accepted.
--
-- Guard: refuses unless the transaction states that this is a development database:
--   select set_config('pif.allow_pre_3970_rollback', 'development', true);
--
-- Roll this back before re-applying 20261219003880 or 20261220003890: their allow-lists of
-- API-executable functions predate it. One transaction.

do $$
begin
  if to_regprocedure('app.session_user_id()') is null
     or to_regprocedure('public.invitation_state(text)') is null then
    raise exception 'M3970_ROLLBACK: migration 20270101003970 is not applied';
  end if;
  if coalesce(current_setting('pif.allow_pre_3970_rollback', true), '') <> 'development' then
    raise exception 'M3970_ROLLBACK_REFUSED: this rollback switches team invitations off. In a development '
      'database only, set pif.allow_pre_3970_rollback to development in this transaction.';
  end if;
end $$;

drop function public.invite_member(uuid, text, public.member_role, text, integer);
drop function public.withdraw_invitation(uuid, uuid);
drop function public.join_organisation(text);
drop function public.invitation_state(text);
drop function app.session_user_id();
