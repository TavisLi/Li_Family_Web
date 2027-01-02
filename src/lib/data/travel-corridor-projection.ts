import { isDeepStrictEqual } from 'node:util'
import { geoApprovalSnapshot, geoApprovalValue, geoContent, geoRows } from '../../payload/collections/travel-geo-review'
import { geoRecord } from '../../payload/collections/travel-geo'
import { travelAtlasOwnerIdentity, validateWgs84Coordinate, type Wgs84Coordinate } from '../travel-atlas'

type Row = Record<string, unknown>
type Kind = 'plan' | 'memory'

function samePublishedOwner(authorized: Row, raw: Row, keys: readonly string[]): boolean {
  return authorized._status === 'published' && raw._status === 'published' &&
    authorized.id === raw.id && authorized.updatedAt === raw.updatedAt &&
    keys.every(key => authorized[key] === raw[key]) &&
    typeof raw.geoAccessRevision === 'string' && !!raw.geoAccessRevision.trim()
}

function currentOwner(raw: Row, latest: Row | null, keys: readonly string[]): latest is Row {
  return !!latest && raw.id === latest.id &&
    keys.every(key => raw[key] === latest[key]) &&
    raw.geoAccessRevision === latest.geoAccessRevision &&
    (latest._status === 'draft' || (latest._status === 'published' && raw.updatedAt === latest.updatedAt))
}

/** The verified parent owner gate is shared with the batched child reader. */
export function currentPublishedCorridorOwner(input: {
  authorized: Row; raw: Row; latest: Row | null; family: boolean
}): boolean {
  return samePublishedOwner(input.authorized, input.raw, ['slug', 'isPrivate']) &&
    currentOwner(input.raw, input.latest, ['slug', 'isPrivate']) &&
    (input.raw.isPrivate === false || input.family)
}

/** This is a server-only projection; callers must read each owner with
 * overrideAccess:false first, then raw data under the shared Geo lock.
 * Latest draft content may veto but never grant an overview point. */
export function projectAuthorizedCorridorCoordinates(input: {
  kind: Kind
  authorized: Row
  raw: Row
  latest: Row | null
  family: boolean
  parent?: { authorized: Row; raw: Row; latest: Row | null }
}): Wgs84Coordinate[] {
  const { kind, authorized, raw, latest, family, parent } = input
  const keys = kind === 'plan' ? ['slug', 'isPrivate'] : ['memory', 'dayKey']
  if (!samePublishedOwner(authorized, raw, keys) || !currentOwner(raw, latest, keys)) return []
  if (kind === 'memory') {
    if (!parent || !currentPublishedCorridorOwner({ ...parent, family }) ||
      raw.memory !== parent.raw.id) return []
  } else if (parent) return []
  if ((parent?.raw ?? raw).isPrivate !== false && !family) return []
  try {
    const current = new Map(geoRows(latest, kind).map(entry => [travelAtlasOwnerIdentity(entry.owner), entry.geo]))
    const results = new Map<string, Wgs84Coordinate>()
    for (const entry of geoRows(raw, kind)) {
      const geo = entry.geo
      const approval = geoRecord(geo.approval)
      const audience = approval?.audience
      if (!approval || typeof approval.confirmedBy !== 'string' || !approval.confirmedBy.trim() ||
        (audience !== 'public' && audience !== 'family') || (audience === 'family' && !family)) continue
      if (approval.snapshot !== geoApprovalSnapshot(entry.owner, geo, audience, raw, parent?.raw)) continue
      const live = current.get(travelAtlasOwnerIdentity(entry.owner))
      if (!live || !isDeepStrictEqual(geoApprovalValue(geo.approval), geoApprovalValue(live.approval)) ||
        !isDeepStrictEqual(geoContent(geo), geoContent(live))) continue
      const coordinate = validateWgs84Coordinate({ crs: geo.crs, longitude: geo.longitude, latitude: geo.latitude })
      if (coordinate.valid) results.set(JSON.stringify(coordinate.coordinate), coordinate.coordinate)
    }
    return [...results.values()]
  } catch { return [] }
}
