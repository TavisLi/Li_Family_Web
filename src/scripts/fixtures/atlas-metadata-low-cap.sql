BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT current_database() AS database,session_user AS login_role,current_user AS effective_role,
 current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,
 r.rolsuper,r.rolbypassrls,r.rolinherit,r.rolcreatedb,r.rolcreaterole,r.rolreplication,r.rolcanlogin,r.rolvaliduntil,
 (SELECT count(*) FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid) AS memberships
FROM pg_catalog.pg_roles r WHERE r.rolname=current_user;
WITH bounded_relations AS (
SELECT x.name,c.oid,c.relkind,pg_catalog.pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity,c.relforcerowsecurity,
 (SELECT count(*) FROM pg_catalog.pg_policy p WHERE p.polrelid=c.oid) AS policy_count,
 pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
 c.relowner,c.relacl,c.relrowsecurity,c.relforcerowsecurity,
 (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attacl) ORDER BY a.attnum)
 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
 (SELECT pg_catalog.jsonb_agg(pg_catalog.pg_get_constraintdef(k.oid) ORDER BY k.conname) FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid),
 (SELECT pg_catalog.jsonb_agg(pg_catalog.pg_get_indexdef(i.indexrelid) ORDER BY i.indexrelid) FROM pg_catalog.pg_index i WHERE i.indrelid=c.oid),
 (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p)-'oid' ORDER BY p.polname) FROM pg_catalog.pg_policy p WHERE p.polrelid=c.oid))::text,'UTF8')),'hex') AS catalog_sha256
FROM pg_catalog.unnest(ARRAY[
'payload_migrations','media','travel_plans','travel_plans_rels','travel_plans_planning_sections','geo_stops','geo_stops_locales',
'_travel_plans_v','_travel_plans_v_rels','_travel_plans_v_version_planning_sections','_geo_stops_v','_geo_stops_v_locales',
'travel_memories','travel_memories_rels','_travel_memories_v','_travel_memories_v_rels','travel_memory_days',
'travel_memory_days_moments','travel_memory_days_moments_locales','travel_memory_days_moments_placements',
'_travel_memory_days_v','_travel_memory_days_v_version_moments','_travel_memory_days_v_version_moments_locales',
'_travel_memory_days_v_version_moments_placements']) AS x(name)
LEFT JOIN pg_catalog.pg_namespace n ON n.nspname='public'
LEFT JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid AND c.relname=x.name ORDER BY x.name), packed_relations AS (
 SELECT count(*) AS row_count, pg_catalog.jsonb_agg(pg_catalog.to_jsonb(bounded_relations) ORDER BY name) AS body
 FROM bounded_relations
)
SELECT row_count,
 (row_count > 24 OR pg_catalog.octet_length(body::text) > 1024) AS over_cap,
 CASE WHEN row_count <= 24 AND pg_catalog.octet_length(body::text) <= 1024 THEN body END AS relations
FROM packed_relations;
SELECT (SELECT count(*) FROM pg_catalog.pg_namespace WHERE nspname='travel_atlas_private') AS schema_count,
 (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname='atlas_inventory_reader') AS reader_count,
 (SELECT count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='travel_atlas_private' AND c.relname='inventory_v1') AS view_count;
SELECT wanted.name,count(m.name) AS marker_count,min(m.batch) AS min_batch,max(m.batch) AS max_batch
FROM (VALUES ('20261031_052622_issue180_optional_geo'),('20261208_110105_photo_coordinates')) wanted(name)
LEFT JOIN public.payload_migrations m ON m.name=wanted.name GROUP BY wanted.name ORDER BY wanted.name;
ROLLBACK;
