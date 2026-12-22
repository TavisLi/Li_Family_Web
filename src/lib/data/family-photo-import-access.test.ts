import assert from 'node:assert/strict'
import test from 'node:test'

import { authorizeFamilyPhotoImport, importDayMs, importDigest } from './family-photo-import-access'

const now = Date.parse('2026-12-03T00:00:00Z')
const writer = 'w'.repeat(43)
const reader = 'r'.repeat(43)
import { importPhotoBinding, importRoster, verifyImportPhoto, type ImportObjects } from './family-photo-import-roster'

const key = importDigest('photo')
const objects: ImportObjects = Array.from({ length: 4 }, () => [key, 5])
const binding = importPhotoBinding(importDigest('Fixture'), null, objects)
const roster = importRoster([{ key, binding }])
const proof = roster.proof(key)
const grant = {
  startsAt: now, expiresAt: now + 7 * importDayMs,
  admin: { id: 1, digest: importDigest(writer) },
  family: { id: 2, digest: importDigest(reader) },
  rosterRoot: roster.root, campaignSha256: 'c'.repeat(64),
}
const raw = JSON.stringify(grant)
const headers = (token: string, config = raw) => new Headers({
  authorization: 'Bearer ' + token, 'x-family-photo-grant': importDigest(config),
})

test('the scoped photo grant identifies independent actors and a fixed roster', () => {
  const a = authorizeFamilyPhotoImport(raw, headers(writer), now)
  const b = authorizeFamilyPhotoImport(raw, headers(reader), now)
  assert.equal(a?.role, 'admin')
  assert.equal(b?.role, 'family')
  assert.notEqual(a?.id, b?.id)
  assert.equal(verifyImportPhoto(a!.rosterRoot, key, proof), binding)
})

test('disabled, changed, expired and malformed grants fail admission', () => {
  assert.equal(authorizeFamilyPhotoImport(undefined, headers(writer), now), null)
  assert.equal(authorizeFamilyPhotoImport(raw, headers('z'.repeat(43)), now), null)
  assert.equal(authorizeFamilyPhotoImport(raw, headers(writer), grant.expiresAt), null)
  assert.equal(authorizeFamilyPhotoImport(raw, headers(writer), now - 1), null)
  const changed = JSON.stringify({ ...grant, rosterRoot: 'invalid' })
  assert.equal(authorizeFamilyPhotoImport(changed, headers(writer), now), null)
  assert.equal(authorizeFamilyPhotoImport(changed, headers(writer, changed), now), null)
  const broad = JSON.stringify({ ...grant, expiresAt: now + 8 * importDayMs })
  assert.equal(authorizeFamilyPhotoImport(broad, headers(writer, broad), now), null)
})

test('the form-free HTTP path stops out-of-roster writes and resumes with independent readback', async () => {
  const { familyPhotoImportHandlers } = await import('./family-photo-import-http')
  const { readMediaAccess } = await import('@/payload/access/family-media-read')
  const active = JSON.stringify({ ...grant, startsAt: Date.now() - 1000, expiresAt: Date.now() + 6 * importDayMs })
  const requests: { role: string; action: string }[] = []
  let stored: { id: number; familyAssetKey: string } | undefined
  const getClient = async () => ({
    findByID: async ({ id }: { id: number }) => ({ id, role: id === 1 ? 'admin' : 'family' }),
    async create(options: { data: { familyAssetKey: string }; req: { user: { role: string } }; overrideAccess: boolean }) {
      assert.equal(options.overrideAccess, false)
      requests.push({ role: options.req.user.role, action: 'create' })
      stored = { id: 4, familyAssetKey: options.data.familyAssetKey }
      return stored
    },
    async find(options: { where: unknown; req: { user: { role: string } }; overrideAccess: boolean; context?: unknown }) {
      assert.equal(options.overrideAccess, false)
      requests.push({ role: options.req.user.role, action: 'find' })
      const id = options.req.user.role === 'family' ? { id: { equals: 4 } } : {}
      assert.deepEqual(options.where, { familyAssetKey: { equals: key }, ...id })
      if (options.req.user.role === 'family') {
        const req = { user: { ...options.req.user, collection: 'users' }, context: options.context }
        assert.deepEqual(await readMediaAccess({ req: req as Parameters<typeof readMediaAccess>[0]['req'] }),
          { and: [{ id: { equals: 4 } }, { familyAssetKey: { equals: key } }] })
      }
      return { docs: stored ? [stored] : [], hasNextPage: false }
    },
  })
  let config: string | undefined = active
  let completeObjects = false
  let correctBytes = false
  const { GET, POST } = familyPhotoImportHandlers(
    getClient as unknown as Parameters<typeof familyPhotoImportHandlers>[0], () => config, async objectKey => {
      assert(objectKey.startsWith('family-media/' + key + '/'))
      if (!completeObjects && objectKey.endsWith('/large.jpeg')) return null
      return { body: new Response(correctBytes ? 'photo' : 'wrong').body!, mimeType: 'image/jpeg', bytes: 5 }
    })
  const post = (token: string, asset: string, extra = {}) => new Request('https://fixture.test/api/family-photo-import', {
    method: 'POST', headers: { ...Object.fromEntries(headers(token, active)), 'content-type': 'application/json',
      'x-family-photo-proof': proof, 'x-family-photo-objects': JSON.stringify(objects) },
    body: JSON.stringify({ familyAssetKey: asset, type: 'photo', mimeType: 'image/jpeg', altText: 'Fixture', filesize: 5, ...extra }),
  })
  const get = (token: string, asset: string, id = '') => new Request(
    'https://fixture.test/api/family-photo-import?asset=' + asset + id, { headers: { ...Object.fromEntries(headers(token, active)), 'x-family-photo-proof': proof } })

  assert.equal((await POST(post(reader, key))).status, 404)
  assert.equal((await POST(post(writer, 'b'.repeat(64)))).status, 404)
  assert.equal((await POST(post(writer, key, { filename: 'invalid' }))).status, 404)
  assert.equal((await GET(get(reader, 'b'.repeat(64), '&id=4'))).status, 404)
  assert.equal((await POST(post(writer, key, { altText: 'Changed' }))).status, 404)
  assert.equal((await POST(post(writer, key, { sourcePath: 'different.jpeg' }))).status, 404)
  assert.equal((await POST(post(writer, key, { filesize: 6 }))).status, 404)
  assert.deepEqual(requests, [])
  assert.equal((await POST(post(writer, key))).status, 409)
  assert.deepEqual(requests, [])
  completeObjects = true
  assert.equal((await POST(post(writer, key))).status, 409)
  assert.deepEqual(requests, [])
  correctBytes = true
  assert.deepEqual(await (await GET(get(writer, key))).json(), { docs: [], hasNextPage: false })
  assert.equal((await POST(post(writer, key))).status, 201)
  // A resumed writer observes the existing record and can skip the completed create.
  assert.deepEqual(await (await GET(get(writer, key))).json(), { docs: [{ id: 4 }], hasNextPage: false })
  assert.deepEqual(await (await GET(get(reader, key, '&id=4'))).json(), stored)
  config = undefined
  assert.equal((await POST(post(writer, key))).status, 404)
  assert.deepEqual(requests, [
    { role: 'admin', action: 'find' }, { role: 'admin', action: 'create' },
    { role: 'admin', action: 'find' }, { role: 'family', action: 'find' },
  ])
})

test('one fixed-size grant covers a roster larger than 842 photos without per-batch setup', () => {
  const entries = Array.from({ length: 2049 }, (_, i) => ({ key: importDigest(String(i)), binding }))
  const largeRoster = importRoster(entries)
  const config = JSON.stringify({ ...grant, rosterRoot: largeRoster.root })
  const actor = authorizeFamilyPhotoImport(config, headers(writer, config), now)
  assert(actor && config.length < 512)
  for (const { key } of [entries[0], entries[1024], entries.at(-1)!]) {
    assert.equal(verifyImportPhoto(actor.rosterRoot, key, largeRoster.proof(key)), binding)
    assert.equal(verifyImportPhoto(actor.rosterRoot, importDigest('outside'), largeRoster.proof(key)), null)
  }
})
