-- Milestone 2 hardening: column-level grants for customer writes to products and Responsible
-- Persons. Before this, the table-level UPDATE grant let a member of two organisations change a
-- row's organisation_id (RLS WITH CHECK passed because they held a role in both). Identity and
-- ownership columns are now immutable for customers.

revoke insert, update on public.products from authenticated;
grant insert (organisation_id, name, brand, category, product_type, intended_purpose, description)
  on public.products to authenticated;
grant update (name, brand, category, product_type, intended_purpose, description, archived_at, revision)
  on public.products to authenticated;

revoke insert, update on public.responsible_persons from authenticated;
grant insert (organisation_id, name, address, country, email, phone, market_scope)
  on public.responsible_persons to authenticated;
grant update (name, address, country, email, phone, market_scope, archived_at, revision)
  on public.responsible_persons to authenticated;

-- Archive, never delete: a Responsible Person or product may be referenced by a PIF record and
-- its change history.
revoke delete on public.products, public.responsible_persons from authenticated;
