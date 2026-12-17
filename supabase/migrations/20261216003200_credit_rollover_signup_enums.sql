-- Milestone 7, Stage 7.2: enum values for signup credits (specification §3.1,
-- docs/reviews/milestone-7-stage-2-specification.md).
--
-- A new enum value cannot be used in the transaction that adds it, so these values are committed in
-- their own migration before 20261216003300. On their own they change no behaviour: no function,
-- constraint or row uses them until 3300. Enum values cannot be dropped, so they remain after the
-- 3300 rollback (as the 1800 ledger values would).

alter type public.credit_source add value if not exists 'signup';
alter type public.credit_grant_source add value if not exists 'signup';
alter type public.ledger_type add value if not exists 'signup_grant';
alter type public.ledger_type add value if not exists 'grant_expiry';
