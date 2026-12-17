BEGIN;
SET LOCAL search_path = pg_catalog;

-- Require the existing owner of every source relation. Its view can see the
-- complete denominator even where RLS filters the separate login role.
DO $atlas$
DECLARE relation text; actual record;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'payload_migrations','media','travel_plans','travel_plans_rels','travel_plans_planning_sections','geo_stops',
    '_travel_plans_v','_travel_plans_v_rels','_travel_plans_v_version_planning_sections','_geo_stops_v',
    'travel_memories','travel_memories_rels','_travel_memories_v','_travel_memories_v_rels',
    'travel_memory_days','travel_memory_days_moments','travel_memory_days_moments_placements',
    '_travel_memory_days_v','_travel_memory_days_v_version_moments','_travel_memory_days_v_version_moments_placements',
    'geo_stops_locales','_geo_stops_v_locales','travel_memory_days_moments_locales','_travel_memory_days_v_version_moments_locales'
  ] LOOP
    SELECT c.relowner,c.relforcerowsecurity,c.relkind INTO STRICT actual
    FROM pg_class c WHERE c.oid=to_regclass('public.'||relation);
    IF actual.relowner<>current_user::regrole OR actual.relforcerowsecurity OR actual.relkind<>'r' THEN
      RAISE EXCEPTION 'Atlas source owner or RLS differs: %',relation;
    END IF;
  END LOOP;
END
$atlas$;

CREATE ROLE atlas_inventory_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA travel_atlas_private;
CREATE VIEW travel_atlas_private.inventory_v1 WITH (security_barrier=true) AS
WITH plans AS (
  SELECT id AS owner_id,id AS version_id,'current'::text AS view_state,_status::text AS status,is_private,
         end_date,cover_image_id,source_metadata_base_projection::jsonb AS base
  FROM public.travel_plans
  UNION ALL
  SELECT parent_id,id,'latest_draft',version__status::text,version_is_private,
         version_end_date,version_cover_image_id,version_source_metadata_base_projection::jsonb
  FROM public._travel_plans_v WHERE latest AND NOT coalesce(snapshot,false) AND version__status='draft'
), memories AS (
  SELECT id AS owner_id,id AS version_id,'current'::text AS view_state,_status::text AS status,is_private,
         cover_image_id,source_metadata_base_projection::jsonb AS base
  FROM public.travel_memories
  UNION ALL
  SELECT parent_id,id,'latest_draft',version__status::text,version_is_private,
         version_cover_image_id,version_source_metadata_base_projection::jsonb
  FROM public._travel_memories_v WHERE latest AND NOT coalesce(snapshot,false) AND version__status='draft'
), days AS (
  SELECT id,id AS version_id,memory_id,'current'::text AS view_state,day_key,_status::text AS status,daily_hero_image_id
  FROM public.travel_memory_days
  UNION ALL
  SELECT parent_id,id,version_memory_id,'latest_draft',version_day_key,version__status::text,version_daily_hero_image_id
  FROM public._travel_memory_days_v WHERE latest AND NOT coalesce(snapshot,false) AND version__status='draft'
), sections AS (
  SELECT 'current'::text AS view_state,id::text,_parent_id,anchor FROM public.travel_plans_planning_sections
  UNION ALL SELECT 'latest_draft',id::text,_parent_id,anchor FROM public._travel_plans_v_version_planning_sections
), stops AS (
  SELECT 'current'::text AS view_state,id,_parent_id,stop_key,geo_latitude,geo_longitude,geo_crs,geo_approval_snapshot FROM public.geo_stops
  UNION ALL SELECT 'latest_draft',id::text,_parent_id::text,stop_key,geo_latitude,geo_longitude,geo_crs,geo_approval_snapshot FROM public._geo_stops_v
), moments AS (
  SELECT 'current'::text AS view_state,id,_parent_id,moment_key,geo_latitude,geo_longitude,geo_crs,geo_approval_snapshot FROM public.travel_memory_days_moments
  UNION ALL SELECT 'latest_draft',id::text,_parent_id,moment_key,geo_latitude,geo_longitude,geo_crs,geo_approval_snapshot
  FROM public._travel_memory_days_v_version_moments
), placements AS (
  SELECT 'current'::text AS view_state,_parent_id,media_id,placement_key FROM public.travel_memory_days_moments_placements WHERE type='photo'
  UNION ALL SELECT 'latest_draft',_parent_id::text,media_id,placement_key FROM public._travel_memory_days_v_version_moments_placements WHERE type='photo'
), gallery AS (
  SELECT 'current'::text AS view_state,parent_id,media_id FROM public.travel_memories_rels WHERE path='galleryImages'
  UNION ALL SELECT 'latest_draft',parent_id,media_id FROM public._travel_memories_v_rels WHERE path IN ('version.galleryImages','galleryImages')
), names AS (
  SELECT 'plan'::text AS kind,'current'::text AS view_state,_parent_id::text AS parent_id FROM public.geo_stops_locales WHERE nullif(btrim(geo_name),'') IS NOT NULL
  UNION ALL SELECT 'plan','latest_draft',_parent_id::text FROM public._geo_stops_v_locales WHERE nullif(btrim(geo_name),'') IS NOT NULL
  UNION ALL SELECT 'memory','current',_parent_id::text FROM public.travel_memory_days_moments_locales WHERE nullif(btrim(geo_name),'') IS NOT NULL
  UNION ALL SELECT 'memory','latest_draft',_parent_id::text FROM public._travel_memory_days_v_version_moments_locales WHERE nullif(btrim(geo_name),'') IS NOT NULL
), geo AS (
  SELECT 'plan'::text AS kind,p.owner_id,p.view_state,s.anchor AS section_key,g.stop_key AS item_key,g.id AS row_id,
         p.base,g.geo_latitude,g.geo_longitude,g.geo_crs,g.geo_approval_snapshot
  FROM stops g JOIN sections s ON (s.view_state,s.id)=(g.view_state,g._parent_id)
  JOIN plans p ON (p.view_state,p.version_id)=(s.view_state,s._parent_id)
  UNION ALL
  SELECT 'memory',d.memory_id,d.view_state,d.day_key,m.moment_key,m.id,p.base,
         m.geo_latitude,m.geo_longitude,m.geo_crs,m.geo_approval_snapshot
  FROM moments m JOIN days d ON (d.view_state,d.version_id)=(m.view_state,m._parent_id)
  LEFT JOIN memories p ON p.owner_id=d.memory_id
    AND p.view_state=CASE WHEN EXISTS (
      SELECT FROM memories draft WHERE draft.owner_id=d.memory_id AND draft.view_state='latest_draft' AND d.view_state='latest_draft'
    ) THEN 'latest_draft' ELSE 'current' END
), geo_state AS (
  SELECT g.*,
    CASE WHEN geo_latitude IS NULL AND geo_longitude IS NULL AND geo_crs IS NULL
      THEN CASE WHEN geo_approval_snapshot IS NOT NULL OR EXISTS (
        SELECT FROM names n WHERE (n.kind,n.view_state,n.parent_id)=(g.kind,g.view_state,g.row_id)
      ) THEN 'TEXT_OR_METADATA_ONLY' ELSE 'ABSENT' END
      WHEN geo_latitude BETWEEN -90 AND 90 AND geo_longitude BETWEEN -180 AND 180 AND geo_crs='WGS84' THEN 'VALID'
      ELSE 'INVALID_OR_UNKNOWN_CRS' END AS coordinate_state,
    CASE WHEN owner_id IS NULL OR nullif(btrim(section_key),'') IS NULL OR nullif(btrim(item_key),'') IS NULL
        OR (base IS NOT NULL AND jsonb_typeof(base)<>'object')
        OR (base?'atlasGeoV1' AND jsonb_typeof(base->'atlasGeoV1')<>'object') THEN 'UNKNOWN'
      WHEN (base->'atlasGeoV1')?('v1:['||to_json(kind)::text||','||owner_id||','||
                              to_json(section_key)::text||','||to_json(item_key)::text||']') THEN 'PRESENT'
      ELSE 'ABSENT' END AS owner_base_state
  FROM geo g
), entries AS (
  SELECT 'plan'::text AS kind,view_state,owner_id,NULL::text AS section_key,NULL::text AS item_key,version_id::text AS row_id,
    status,is_private,CASE WHEN end_date IS NULL THEN 'unknown'
      WHEN (end_date AT TIME ZONE 'Asia/Shanghai')::date<(transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date THEN 'archived' ELSE 'active' END AS plan_bucket,
    count(*) OVER (PARTITION BY view_state,owner_id) AS latest_count,
    NULL::text AS geo_state,NULL::text AS base_state,NULL::boolean AS approval_present,
    NULL::bigint AS photo_links,NULL::bigint AS distinct_photos,NULL::bigint AS gps_media,NULL::bigint AS unresolved_photo_links,
    (cover_image_id IS NOT NULL)::int AS cover_count,NULL::int AS hero_count,NULL::bigint AS gallery_count,
    NULL::bigint AS marker_count,NULL::int AS marker_batch
  FROM plans
  UNION ALL
  SELECT 'memory',view_state,owner_id,NULL,NULL,version_id::text,status,is_private,NULL,
    count(*) OVER (PARTITION BY view_state,owner_id),NULL,NULL,NULL,NULL,NULL,NULL,NULL,
    (cover_image_id IS NOT NULL)::int,NULL,
    (SELECT count(*) FROM gallery g JOIN public.media m ON m.id=g.media_id AND m.type='photo'
     WHERE (g.view_state,g.parent_id)=(memories.view_state,memories.version_id)),NULL,NULL
  FROM memories
  UNION ALL
  SELECT 'day',view_state,memory_id,day_key,NULL,version_id::text,status,NULL,NULL,
    count(*) OVER (PARTITION BY view_state,id),NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
    (daily_hero_image_id IS NOT NULL)::int,NULL,NULL,NULL
  FROM days
  UNION ALL
  SELECT 'section',p.view_state,p.owner_id,s.anchor,NULL,s.id,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL
  FROM sections s JOIN plans p ON (p.view_state,p.version_id)=(s.view_state,s._parent_id)
  UNION ALL
  SELECT CASE WHEN g.kind='plan' THEN 'stop' ELSE 'moment' END,
    g.view_state,g.owner_id,g.section_key,g.item_key,g.row_id,NULL,NULL,NULL,NULL,
    g.coordinate_state,g.owner_base_state,g.geo_approval_snapshot IS NOT NULL,
    counts.links,counts.photos,counts.gps,counts.unresolved,NULL,NULL,NULL,NULL,NULL
  FROM geo_state g LEFT JOIN LATERAL (
    SELECT count(*) AS links,count(DISTINCT m.id) AS photos,
           count(DISTINCT m.id) FILTER (WHERE m.photo_coordinates IS NOT NULL) AS gps,
           count(*) FILTER (WHERE m.id IS NULL OR nullif(btrim(pl.placement_key),'') IS NULL) AS unresolved
    FROM placements pl LEFT JOIN public.media m ON m.id=pl.media_id AND m.type='photo'
    WHERE g.kind='memory' AND (pl.view_state,pl._parent_id)=(g.view_state,g.row_id)
  ) counts ON g.kind='memory'
  UNION ALL
  SELECT 'marker','current',NULL,NULL,k.name,k.name,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
    count(m.id),CASE WHEN count(m.id)=1 THEN min(m.batch) END
  FROM (VALUES ('20261031_052622_issue180_optional_geo'),('20261208_110105_photo_coordinates')) k(name)
  LEFT JOIN public.payload_migrations m ON m.name=k.name GROUP BY k.name
  UNION ALL
  SELECT 'ledger','current',NULL,NULL,k.name,k.name,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
    count(m.id),NULL FROM (VALUES ('dev_marker'),('null_batch')) k(name)
  LEFT JOIN public.payload_migrations m ON (k.name='dev_marker' AND (m.name='dev' OR m.batch=-1))
    OR (k.name='null_batch' AND m.batch IS NULL) GROUP BY k.name
)
SELECT * FROM entries;

REVOKE ALL ON SCHEMA travel_atlas_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON travel_atlas_private.inventory_v1 FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA travel_atlas_private TO atlas_inventory_reader;
GRANT SELECT ON travel_atlas_private.inventory_v1 TO atlas_inventory_reader;
ALTER ROLE atlas_inventory_reader SET default_transaction_read_only=on;
COMMIT;
