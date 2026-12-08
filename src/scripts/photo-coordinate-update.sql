UPDATE public.media m
SET photo_coordinates = CASE WHEN p.next = 'null'::jsonb THEN NULL ELSE p.next END
FROM jsonb_to_recordset($1::jsonb) AS p(id integer, "familyAssetKey" text, previous jsonb, next jsonb)
WHERE m.id = p.id AND m.family_asset_key = p."familyAssetKey" AND m.type = 'photo'
  AND m.photo_coordinates IS NOT DISTINCT FROM
      CASE WHEN p.previous = 'null'::jsonb THEN NULL ELSE p.previous END
RETURNING m.id
