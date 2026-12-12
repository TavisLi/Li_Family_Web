SELECT m.id, m.family_asset_key AS "familyAssetKey", m.photo_coordinates AS coordinates
FROM public.media m
WHERE m.id = ANY($1::integer[])
  AND m.type = 'photo'
  AND EXISTS (
    SELECT 1
    FROM public.travel_memories memory
    JOIN public.travel_memory_days day ON day.memory_id = memory.id
    JOIN public.travel_memory_days_moments moment ON moment._parent_id = day.id
    JOIN public.travel_memory_days_moments_placements placement ON placement._parent_id = moment.id
    WHERE memory.id = $2 AND memory.is_private IS TRUE AND memory._status = 'published'
      AND day._status = 'published' AND placement.type = 'photo' AND placement.media_id = m.id
  )
ORDER BY m.id
