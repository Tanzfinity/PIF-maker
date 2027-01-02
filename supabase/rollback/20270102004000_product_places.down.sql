-- Development rollback of 20270102004000. Refuses while scents, finished labels or plans exist.
do $$
begin
  if exists (select 1 from public.products where scent_of is not null) or exists (select 1 from app.label_finishes)
     or exists (select 1 from app.organisation_plans) then
    raise exception 'M4000_ROLLBACK: scents, finished labels or plans exist; remove them first';
  end if;
end $$;
drop trigger products_archive_scents on public.products;
drop trigger products_restore on public.products;
drop trigger products_archive_time on public.products;
drop trigger generation_jobs_product_place_again on public.generation_jobs;
drop trigger generation_jobs_product_place on public.generation_jobs;
drop function public.product_allowance(uuid, uuid, uuid), public.detach_scent(uuid, uuid, uuid),
  public.finish_label(uuid, uuid, uuid, integer, text), public.add_scent(uuid, uuid, uuid, text),
  app.archive_scents(), app.product_restore(), app.product_archive_time(), app.generation_needs_place(),
  app.require_product_place(uuid, uuid, text, uuid, uuid), app.scent_matches(uuid, uuid),
  app.formulas_match(uuid, uuid), app.lock_scents(uuid), app.product_places(uuid),
  app.product_usage(uuid), app.plan_products(text), app.scent_limit();
drop table app.organisation_plans, app.label_finishes;
alter table public.product_labels drop column finished_at, drop column finished_mark;
alter table public.products drop column scent_of;
delete from app.feature_flags where key = 'product_limits';
