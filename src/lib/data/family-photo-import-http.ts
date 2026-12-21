import { createHash } from 'node:crypto'
import { authorizeFamilyPhotoImport } from './family-photo-import-access'
import { importHash, importPhotoBinding, verifyImportPhoto, type ImportObjects } from './family-photo-import-roster'
import { familyPhotoObjectKey, familyPhotoVariants } from '@/payload/family-media'
import { familyPhotoImportReadbackContext } from '@/payload/access/family-media-read'
import type { getPrivateFamilyPhoto } from './family-r2'
import type { getPayloadClient } from './payload'
import type { Media } from '@/payload/payload-types'

const response = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })

const denied = () => response({ error: 'Import unavailable' }, 404)

const mediaFields = {
  familyAssetKey: true, altText: true, type: true, mimeType: true,
  filesize: true, sourcePath: true, filename: true, relatedTravelRecord: true,
} as const

type CreatePhoto = Required<Pick<Media, 'familyAssetKey' | 'altText' | 'type' | 'filesize' | 'mimeType'>> &
  Pick<Media, 'sourcePath'>

async function readCreateBody(request: Request): Promise<CreatePhoto | null> {
  if (!request.body || request.headers.get('content-type') !== 'application/json') return null
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 8192) return null
      chunks.push(value)
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null
    const fields = Object.keys(data).filter(key => key !== 'sourcePath').sort().join(',')
    if (fields !== 'altText,familyAssetKey,filesize,mimeType,type' ||
      typeof data.familyAssetKey !== 'string' || typeof data.altText !== 'string' || !data.altText.trim() ||
      data.type !== 'photo' || data.mimeType !== 'image/jpeg' ||
      !Number.isSafeInteger(data.filesize) || data.filesize <= 0 ||
      (data.sourcePath !== undefined && (typeof data.sourcePath !== 'string' || !data.sourcePath))) return null
    return data
  } catch {
    return null
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function matchesObject(getObject: typeof getPrivateFamilyPhoto, key: string, [digest, size]: [string, number], signal: AbortSignal) {
  const object = await getObject(key, signal)
  if (!object) return false
  const reader = object.body.getReader()
  const hash = createHash('sha256')
  let bytes = 0
  try {
    if (object.bytes !== size || object.mimeType !== 'image/jpeg') return false
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > size) return false
      hash.update(value)
    }
    return bytes === size && hash.digest('hex') === digest
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function familyPhotoImportHandlers(
  getClient: typeof getPayloadClient, getGrant: () => string | undefined, getObject: typeof getPrivateFamilyPhoto,
) {
  const authorize = (request: Request) => authorizeFamilyPhotoImport(getGrant(), request.headers, Date.now())

  async function GET(request: Request) {
    const grant = authorize(request)
    if (!grant) return denied()
    const url = new URL(request.url)
    const key = url.searchParams.get('asset')
    const id = url.searchParams.get('id')
    if ([...url.searchParams.keys()].some(name => name !== 'asset' && name !== 'id') ||
      url.searchParams.getAll('asset').length > 1 || url.searchParams.getAll('id').length > 1) return denied()
    if (key === null ? Boolean(url.search) :
      !verifyImportPhoto(grant.rosterRoot, key, request.headers.get('x-family-photo-proof')) || (grant.role === 'family' ? !id || !/^[1-9][0-9]*$/.test(id) ||
        !Number.isSafeInteger(Number(id)) : id !== null)) return denied()

    const payload = await getClient()
    const actor = await payload.findByID({ collection: 'users', id: grant.id, depth: 0, overrideAccess: true,
      disableErrors: true })
    if (actor?.role !== grant.role || !authorize(request)) return denied()
    if (key === null) return response({ user: { id: actor.id, collection: 'users', role: actor.role },
      exp: Math.floor(grant.expiresAt / 1000) })
    const rows = await payload.find({
      collection: 'media', depth: 0, limit: 2, overrideAccess: false, req: { user: actor },
      locale: 'zh-TW', fallbackLocale: false,
      where: { familyAssetKey: { equals: key }, ...(id === null ? {} : { id: { equals: Number(id) } }) },
      select: grant.role === 'family' ? mediaFields : {},
      ...(grant.role === 'family' ? { context: familyPhotoImportReadbackContext(Number(id), key) } : {}),
    })
    if (rows.hasNextPage || rows.docs.length > 1) return response({ error: 'Import conflict' }, 409)
    return grant.role === 'family' ? (rows.docs[0] ? response(rows.docs[0]) : denied()) :
      response({ docs: rows.docs.map(({ id }) => ({ id })), hasNextPage: false })
  }

  async function POST(request: Request) {
    const grant = authorize(request)
    if (grant?.role !== 'admin' || new URL(request.url).search) return denied()
    const data = await readCreateBody(request)
    if (!data?.familyAssetKey || request.signal.aborted) return denied()
    const proof = verifyImportPhoto(grant.rosterRoot, data.familyAssetKey, request.headers.get('x-family-photo-proof'))
    const objectsHeader = request.headers.get('x-family-photo-objects')
    if (!proof || !objectsHeader || objectsHeader.length > 512) return denied()
    let objects: ImportObjects
    try { objects = JSON.parse(objectsHeader) } catch { return denied() }
    if (!Array.isArray(objects) || objects.length !== familyPhotoVariants.length ||
      !objects.every(object => Array.isArray(object) && object.length === 2 &&
        typeof object[0] === 'string' && /^[a-f0-9]{64}$/.test(object[0]) &&
        Number.isSafeInteger(object[1]) && object[1] > 0 && object[1] <= 32 * 1024 * 1024) ||
      objects[0][0] !== data.familyAssetKey || objects[0][1] !== data.filesize ||
      importPhotoBinding(importHash(data.altText), data.sourcePath ?? null, objects) !== proof) return denied()
    const payload = await getClient()
    const actor = await payload.findByID({ collection: 'users', id: grant.id, depth: 0, overrideAccess: true,
      disableErrors: true })
    if (actor?.role !== 'admin' || request.signal.aborted || !authorize(request)) return denied()
    const verified = await Promise.all(familyPhotoVariants.map((variant, index) => matchesObject(
      getObject, familyPhotoObjectKey(data.familyAssetKey!, variant), objects[index], request.signal)))
    if (!verified.every(Boolean)) return response({ error: 'Import prerequisites not met' }, 409)
    if (request.signal.aborted || !authorize(request)) return denied()
    const doc = await payload.create({ collection: 'media', data, depth: 0, locale: 'zh-TW',
      overrideAccess: false, req: { user: actor }, select: {} })
    return response({ doc: { id: doc.id } }, 201)
  }

  return { GET, POST }
}
