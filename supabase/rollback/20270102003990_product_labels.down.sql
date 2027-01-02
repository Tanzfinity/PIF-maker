-- Development rollback of 20270102003990. Refuses while any label exists, so customer work is never dropped.
do $$
begin
  if exists (select 1 from public.product_labels) then
    raise exception 'M3990_ROLLBACK: product_labels has rows; export or delete them first';
  end if;
end $$;
drop table public.product_labels;
