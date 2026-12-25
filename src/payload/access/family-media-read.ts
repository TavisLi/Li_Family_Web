import type { Access, PayloadRequest, Where } from 'payload'

import { canManageContent } from './is-admin'
import { isFamilyAssetKey } from '../family-media'

const publicMedia: Where = { familyAssetKey: { exists: false } }
const scopedReadbackAuthority = Symbol('family-photo-import-readback')

// The scoped import workflow has an independent, verified roster grant before
// adoption. The marker is a server-only capability and binds exactly one asset.
export function familyPhotoImportReadbackContext(id: number, key: string) {
  return { familyPhotoImportReadback: { authority: scopedReadbackAuthority, id, key } }
}

function scopedReadback(req: PayloadRequest): Where | undefined {
  const grant = req.context?.familyPhotoImportReadback as ReturnType<typeof familyPhotoImportReadbackContext>['familyPhotoImportReadback'] | undefined
  if (grant?.authority !== scopedReadbackAuthority || !Number.isSafeInteger(grant.id) || grant.id <= 0 || !isFamilyAssetKey(grant.key)) return undefined
  return { and: [{ id: { equals: grant.id } }, { familyAssetKey: { equals: grant.key } }] }
}

const visibleMediaByRequest = new WeakMap<PayloadRequest, Promise<number[]>>()

async function hasVisibleMediaReference(req: PayloadRequest, id: number): Promise<boolean> {
  const [memories, days] = await Promise.all([
    req.payload.find({ collection: 'travel-memories', req, overrideAccess: false, draft: false,
      depth: 0, limit: 1, pagination: false, select: {}, where: { or: [
        { coverImage: { equals: id } }, { galleryImages: { equals: id } },
        { 'storySections.mediaItems': { equals: id } },
      ] } }),
    req.payload.find({ collection: 'travel-memory-days', req, overrideAccess: false, draft: false,
      depth: 0, limit: 1, pagination: false, select: {}, where: { or: [
        { dailyHeroImage: { equals: id } }, { 'moments.placements.media': { equals: id } },
      ] } }),
  ])
  return memories.docs.length > 0 || days.docs.length > 0
}

async function readVisibleMediaIds(req: PayloadRequest): Promise<number[]> {
  // Read only relationship IDs using the same collection access as the pages.
  // Depth zero avoids recursively populating Media during its own access check.
  const [memories, days] = await Promise.all([
    req.payload.find({ collection: 'travel-memories', req, overrideAccess: false, draft: false,
      depth: 0, pagination: false, select: { coverImage: true, galleryImages: true, storySections: { mediaItems: true } } }),
    req.payload.find({ collection: 'travel-memory-days', req, overrideAccess: false, draft: false,
      depth: 0, pagination: false, select: { dailyHeroImage: true, moments: { placements: { media: true } } } }),
  ])
  const ids = new Set<number>()
  const add = (value: unknown) => {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) ids.add(value)
  }
  for (const memory of memories.docs) {
    add(memory.coverImage)
    memory.galleryImages?.forEach(add)
    memory.storySections?.forEach(section => section.mediaItems?.forEach(add))
  }
  for (const day of days.docs) {
    add(day.dailyHeroImage)
    day.moments?.forEach(moment => moment.placements?.forEach(placement => add(placement.media)))
  }
  return [...ids]
}

export const readMediaAccess: Access = async ({ req, id }) => {
  if (canManageContent({ user: req.user })) return true
  if (req.user?.collection !== 'users' || req.user.role !== 'family') return publicMedia
  const scoped = scopedReadback(req)
  if (scoped) return scoped

  if (id != null) {
    const mediaId = typeof id === 'string' && /^[1-9][0-9]*$/.test(id) ? Number(id) : id
    if (typeof mediaId !== 'number' || !Number.isSafeInteger(mediaId) || mediaId <= 0) return publicMedia
    return await hasVisibleMediaReference(req, mediaId)
      ? { or: [publicMedia, { id: { equals: mediaId } }] } : publicMedia
  }

  // A gallery may populate many relationships in the same request. Share its
  // authorised projection within that request only.
  let visible = visibleMediaByRequest.get(req)
  if (!visible) {
    visible = readVisibleMediaIds(req)
    visibleMediaByRequest.set(req, visible)
  }
  const ids = await visible
  return ids.length ? { or: [publicMedia, { id: { in: ids } }] } : publicMedia
}
