-- Read-only data checks of migration 20261225003930 (WP3), to run before it on every database. No rows: clean.
-- The query is the one inside the migration, word for word (tests/unit/migration-3930-static.test.ts).
-- The ids are versions (DD-1, DD-2, DD-4), credits (DD-3, DD-6), PIFs (DD-5) and attempts (DD-7).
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
     group by x.code;
