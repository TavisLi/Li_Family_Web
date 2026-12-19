BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT transaction_timestamp() AS observed_at, encode(sha256(convert_to(pg_current_snapshot()::text,'UTF8')),'hex') AS snapshot_sha256,
       current_setting('server_version_num') AS pg_version,
       (SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e
        WHERE e.enumtypid=(SELECT t.oid FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='travel_geo_audience')) AS geo_audiences,
       (SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e
        WHERE e.enumtypid=(SELECT t.oid FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='_locales')) AS locales
FROM pg_roles r
WHERE current_database()='postgres' AND current_schema()='pg_catalog'
  AND session_user=current_user AND current_user='atlas_inventory_reader'
  AND r.rolname=current_user AND r.rolcanlogin AND r.rolvaliduntil BETWEEN clock_timestamp()+interval '25 seconds' AND clock_timestamp()+interval '30 minutes'
  AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolinherit)
  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
  AND NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')
      AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%'
      AND c.relkind IN ('r','p','v','m','f')
      AND c.oid IS DISTINCT FROM to_regclass('travel_atlas_private.inventory_v1')
      AND has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
  )
  AND current_setting('search_path')='pg_catalog'
  AND current_setting('client_encoding')='UTF8' AND current_setting('server_encoding')='UTF8'
  AND current_setting('default_transaction_read_only')='on'
  AND current_setting('transaction_read_only')='on'
  AND current_setting('transaction_isolation')='repeatable read'
  AND current_setting('statement_timeout')='5s' AND current_setting('lock_timeout')='1s'
  AND current_setting('idle_in_transaction_session_timeout')='5s'
  AND current_setting('transaction_timeout',true)='20s'
  AND NOT EXISTS (SELECT 1 FROM travel_atlas_private.inventory_v1 LIMIT 0);
SELECT name, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
       has_any_column_privilege(current_user,c.oid,'SELECT') AS reader_select,
       has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
         OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER') AS reader_extra,
       has_any_column_privilege(to_regrole('anon'),c.oid,'SELECT') AS anon_select,
       has_any_column_privilege(to_regrole('authenticated'),c.oid,'SELECT') AS auth_select,
       has_any_column_privilege(to_regrole('service_role'),c.oid,'SELECT') AS service_select,
       CASE WHEN c.relkind='v' THEN c.relowner=nsp.nspowner END AS same_view_owner,
       CASE WHEN c.relkind='v' THEN
         NOT (has_schema_privilege(to_regrole('anon'),nsp.oid,'USAGE')
           OR has_schema_privilege(to_regrole('authenticated'),nsp.oid,'USAGE')
           OR has_schema_privilege(to_regrole('service_role'),nsp.oid,'USAGE')
           OR EXISTS (SELECT FROM aclexplode(coalesce(nsp.nspacl,acldefault('n',nsp.nspowner))) x
                      WHERE x.grantee=0 AND x.privilege_type='USAGE')) END AS private_usage,
       (SELECT jsonb_agg(jsonb_build_array(a.attname,
          has_column_privilege(to_regrole('anon'),c.oid,a.attnum,'SELECT'),
          has_column_privilege(to_regrole('authenticated'),c.oid,a.attnum,'SELECT'),
          EXISTS (SELECT FROM aclexplode(a.attacl) x WHERE x.grantee=0 AND x.privilege_type='SELECT'))
          ORDER BY a.attname)
        FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
          AND (a.attname~'^(version_)?(geo_|source_metadata_base_projection$|photo_coordinates$)'
               OR name='travel_atlas_private.inventory_v1')) AS protected_acl,
       EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) x
               WHERE x.grantee=0 AND x.privilege_type='SELECT') AS public_table_select,
       encode(sha256(convert_to(jsonb_build_array(
         c.relowner,c.relacl,c.reloptions,nsp.nspowner,nsp.nspacl,
         CASE WHEN c.relkind='v' THEN pg_get_viewdef(c.oid) END,
         (SELECT jsonb_agg(jsonb_build_array(attname,format_type(atttypid,atttypmod),attnotnull,attacl) ORDER BY attnum)
          FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped),
         (SELECT jsonb_agg(pg_get_constraintdef(oid) ORDER BY conname) FROM pg_constraint WHERE conrelid=c.oid),
         (SELECT jsonb_agg(pg_get_indexdef(indexrelid) ORDER BY indexrelid) FROM pg_index WHERE indrelid=c.oid),
         (SELECT jsonb_agg(to_jsonb(p)-'oid' ORDER BY polname) FROM pg_policy p WHERE polrelid=c.oid)
       )::text,'UTF8')),'hex') AS catalog_sha256
FROM unnest(string_to_array(
  'payload_migrations,media,travel_plans,travel_plans_rels,travel_plans_planning_sections,geo_stops,geo_stops_locales,_travel_plans_v,_travel_plans_v_rels,_travel_plans_v_version_planning_sections,_geo_stops_v,_geo_stops_v_locales,travel_memories,travel_memories_rels,_travel_memories_v,_travel_memories_v_rels,travel_memory_days,travel_memory_days_moments,travel_memory_days_moments_locales,travel_memory_days_moments_placements,_travel_memory_days_v,_travel_memory_days_v_version_moments,_travel_memory_days_v_version_moments_locales,_travel_memory_days_v_version_moments_placements',',')) AS t(rel)
CROSS JOIN LATERAL (SELECT 'public.'||rel AS name UNION ALL SELECT 'travel_atlas_private.inventory_v1' WHERE rel='payload_migrations') n
LEFT JOIN pg_namespace nsp ON nsp.nspname=split_part(name,'.',1)
LEFT JOIN pg_class c ON c.relnamespace=nsp.oid AND c.relname=split_part(name,'.',2)
ORDER BY name;
WITH bounded AS (
  SELECT kind, view_state, owner_id, section_key, item_key, row_id, status, is_private,
         plan_bucket, latest_count, geo_state, base_state, approval_present,
         photo_links, distinct_photos, gps_media, unresolved_photo_links,
         cover_count, hero_count, gallery_count, marker_count, marker_batch
  FROM travel_atlas_private.inventory_v1
  ORDER BY kind,view_state,owner_id,section_key,item_key,row_id LIMIT 769
), packed AS (
  SELECT count(*) AS n,
         jsonb_agg(jsonb_strip_nulls(to_jsonb(b)) ORDER BY kind,view_state,owner_id,section_key,item_key,row_id) AS body
  FROM bounded b
)
SELECT n AS row_count, n>768 OR coalesce(octet_length(body::text),0)>180224 AS over_cap,
       CASE WHEN n<=768 AND coalesce(octet_length(body::text),0)<=180224
            THEN coalesce(body,'[]'::jsonb) END AS inventory
FROM packed;
ROLLBACK;
