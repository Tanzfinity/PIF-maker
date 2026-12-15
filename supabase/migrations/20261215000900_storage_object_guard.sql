-- PIF Studio — Migration 9: database guard against overwriting or deleting stored originals (D20).
-- Compatibility assessment: docs/reviews/d20-storage-trigger-assessment.md.
--
-- Supabase Storage overwrites an object by upserting its storage.objects row (the row's
-- `version` changes) and moves it by updating `name`/`bucket_id`. This trigger rejects both for
-- objects in the `documents` and `generated` buckets, and rejects deleting an object there while
-- a pif_documents row still points at it. It applies to requests made through the Storage API
-- under an API role (anon, authenticated, service_role) — which includes our own server with the
-- service key. Storage's own internal connections (migrations, maintenance; no API role) and the
-- database owner are not affected, so Supabase-managed operations keep working.
-- Quarantine is a staging area and is not guarded.

insert into app.feature_flags (key, enabled, note) values
  ('storage_object_guard', true,
   'Blocks overwrite, move and referenced delete of stored originals (D20). Owner-only switch, for an incompatible Storage upgrade.')
on conflict (key) do nothing;

create or replace function app.guard_storage_object() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_api_role boolean := coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated', 'service_role');
  v_protected text[] := array['documents', 'generated'];
  v_old jsonb := to_jsonb(old);
  v_new jsonb;
begin
  if not v_api_role or not app.feature_enabled('storage_object_guard') then
    return coalesce(new, old);
  end if;

  if tg_op = 'UPDATE' then
    v_new := to_jsonb(new);
    -- Overwrite (new version) or move/rename of a protected object.
    if (v_old ->> 'bucket_id') = any (v_protected)
       and ((v_new ->> 'version') is distinct from (v_old ->> 'version')
            or (v_new ->> 'name') is distinct from (v_old ->> 'name')
            or (v_new ->> 'bucket_id') is distinct from (v_old ->> 'bucket_id')) then
      raise exception 'IMMUTABLE_OBJECT: stored originals cannot be overwritten, moved or renamed'
        using errcode = '42501';
    end if;
    -- Moving an object into a protected bucket would bypass promotion (copy + re-hash).
    if (v_new ->> 'bucket_id') = any (v_protected)
       and (v_new ->> 'bucket_id') is distinct from (v_old ->> 'bucket_id') then
      raise exception 'IMMUTABLE_OBJECT: objects cannot be moved into a protected bucket'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- DELETE: only objects no document record points at (failed promotions, orphans).
  if (v_old ->> 'bucket_id') = any (v_protected) and exists (
       select 1 from public.pif_documents d
        where d.storage_bucket = (v_old ->> 'bucket_id') and d.storage_path = (v_old ->> 'name')) then
    raise exception 'OBJECT_REFERENCED: a document record still points at this object'
      using errcode = '42501';
  end if;
  return old;
end;
$$;
revoke all on function app.guard_storage_object() from public;

drop trigger if exists pif_guard_stored_originals on storage.objects;
create trigger pif_guard_stored_originals
  before update or delete on storage.objects
  for each row execute function app.guard_storage_object();
