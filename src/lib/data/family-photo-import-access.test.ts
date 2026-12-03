import assert from 'node:assert/strict'
import test from 'node:test'

import { authorizeFamilyPhotoImport, importDayMs, importDigest } from './family-photo-import-access'

const now = Date.parse('2026-12-03T00:00:00Z')
const writer = 'w'.repeat(43)
const reader = 'r'.repeat(43)
const key = 'a'.repeat(64)
const grant = {
  startsAt: now, expiresAt: now + 7 * importDayMs,
  admin: { id: 1, digest: importDigest(writer) },
  family: { id: 2, digest: importDigest(reader) },
  assetKeys: [key],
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
  assert.deepEqual([...a!.assetKeys], [key])
})

test('disabled, changed, expired and malformed grants fail admission', () => {
  assert.equal(authorizeFamilyPhotoImport(undefined, headers(writer), now), null)
  assert.equal(authorizeFamilyPhotoImport(raw, headers('z'.repeat(43)), now), null)
  assert.equal(authorizeFamilyPhotoImport(raw, headers(writer), grant.expiresAt), null)
  assert.equal(authorizeFamilyPhotoImport(raw, headers(writer), now - 1), null)
  const changed = JSON.stringify({ ...grant, assetKeys: [key, key] })
  assert.equal(authorizeFamilyPhotoImport(changed, headers(writer), now), null)
  assert.equal(authorizeFamilyPhotoImport(changed, headers(writer, changed), now), null)
  const broad = JSON.stringify({ ...grant, expiresAt: now + 8 * importDayMs })
  assert.equal(authorizeFamilyPhotoImport(broad, headers(writer, broad), now), null)
})

test('the form-free HTTP path stops out-of-roster writes and resumes with independent readback', async () => {
  const { familyPhotoImportHandlers } = await import('./family-photo-import-http')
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
    async find(options: { where: unknown; req: { user: { role: string } }; overrideAccess: boolean }) {
      assert.equal(options.overrideAccess, false)
      requests.push({ role: options.req.user.role, action: 'find' })
      const id = options.req.user.role === 'family' ? { id: { equals: 4 } } : {}
      assert.deepEqual(options.where, { familyAssetKey: { equals: key }, ...id })
      return { docs: stored ? [stored] : [], hasNextPage: false }
    },
  })
  let config: string | undefined = active
  const { GET, POST } = familyPhotoImportHandlers(
    getClient as unknown as Parameters<typeof familyPhotoImportHandlers>[0], () => config)
  const post = (token: string, asset: string, extra = {}) => new Request('https://fixture.test/api/family-photo-import', {
    method: 'POST', headers: { ...Object.fromEntries(headers(token, active)), 'content-type': 'application/json' },
    body: JSON.stringify({ familyAssetKey: asset, type: 'photo', mimeType: 'image/jpeg', altText: 'Fixture', filesize: 40, ...extra }),
  })
  const get = (token: string, asset: string, id = '') => new Request(
    'https://fixture.test/api/family-photo-import?asset=' + asset + id, { headers: headers(token, active) })

  assert.equal((await POST(post(reader, key))).status, 404)
  assert.equal((await POST(post(writer, 'b'.repeat(64)))).status, 404)
  assert.equal((await POST(post(writer, key, { filename: 'invalid' }))).status, 404)
  assert.equal((await GET(get(reader, 'b'.repeat(64), '&id=4'))).status, 404)
  assert.deepEqual(requests, [])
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
