import type { Payload, PayloadRequest } from 'payload'

import type { Media, TravelMemory, User } from '../../payload/payload-types'
import type { TravelMemoryGallery } from '../travel-memory'
import { isRecordId, isStoredPhotoCoordinates } from '../photo-coordinates'

export async function readFamilyPhotoCoordinates(req: PayloadRequest, mediaId: number) {
  if (req.user?.collection !== 'users' || req.user.role !== 'family' || !isRecordId(mediaId)) return null

  // The raw field is intentionally unavailable to generic Payload readers.
  const row = await req.payload.db.findOne<Pick<Media, 'id' | 'photoCoordinates'>>({
    collection: 'media',
    req,
    where: { id: { equals: mediaId }, type: { equals: 'photo' }, familyAssetKey: { exists: true } },
    select: { photoCoordinates: true },
  })
  const point: unknown = row?.photoCoordinates
  if (!isStoredPhotoCoordinates(point)) return null

  const memory = await req.payload.findByID({
    collection: 'travel-memories', id: point.memoryId, req, draft: false, depth: 0,
    overrideAccess: false, disableErrors: true, select: { isPrivate: true, _status: true },
  })
  if (memory?.isPrivate !== true || memory._status !== 'published') return null

  const { docs } = await req.payload.find({
    collection: 'travel-memory-days', req, draft: false, depth: 0, overrideAccess: false,
    where: { and: [
      { memory: { equals: memory.id } },
      { _status: { equals: 'published' } },
      { 'moments.placements.media': { equals: mediaId } },
    ] },
    limit: 1, pagination: false, select: {},
  })
  return docs.length ? { latitude: point.latitude, longitude: point.longitude } : null
}

/** The caller supplies only placements from published days read with owner access enforced. */
export async function readFamilyGalleryPhotoPoints(
  payload: Payload,
  user: User | null,
  memory: Pick<TravelMemory, 'id' | 'isPrivate' | '_status'>,
  placedMediaIds: readonly number[],
): Promise<TravelMemoryGallery['photoPoints']> {
  if (user?.collection !== 'users' || user.role !== 'family' || memory.isPrivate !== true || memory._status !== 'published') return undefined
  if (!placedMediaIds.length) return {}

  const { docs } = await payload.db.find<Pick<Media, 'id' | 'photoCoordinates'>>({
    collection: 'media',
    where: { id: { in: [...placedMediaIds] }, type: { equals: 'photo' }, familyAssetKey: { exists: true } },
    select: { id: true, photoCoordinates: true },
    limit: placedMediaIds.length,
    pagination: false,
  })

  const points: NonNullable<TravelMemoryGallery['photoPoints']> = {}
  for (const { id, photoCoordinates } of docs) {
    if (isStoredPhotoCoordinates(photoCoordinates) && photoCoordinates.memoryId === memory.id) {
      points[id] = { crs: 'WGS84', latitude: photoCoordinates.latitude, longitude: photoCoordinates.longitude }
    }
  }
  return points
}
