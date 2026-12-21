import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PayloadRequest } from 'payload'
import { readMediaAccess, familyPhotoImportReadbackContext } from './family-media-read'

const publicMedia = { familyAssetKey: { exists: false } }
const fixtureKey = 'a'.repeat(64)

function request(role?: 'admin' | 'family', context = {}) {
  const calls: string[] = []
  const req = {
    user: role ? { collection: 'users', role } : null,
    context,
    payload: { async find(input: { collection: string; overrideAccess: boolean; draft: boolean; depth: number; req: unknown; limit?: number; where?: { or: Record<string, { equals: number }>[] } }) {
      assert.equal(input.overrideAccess, false)
      assert.equal(input.draft, false)
      assert.equal(input.depth, 0)
      assert.equal(input.req, req)
      calls.push(input.collection)
      if (input.where) {
        assert.equal(input.limit, 1)
        return { docs: input.where.or.some(condition => Object.values(condition).some(value => value.equals === 6)) && input.collection === 'travel-memory-days' ? [{}] : [] }
      }
      return { docs: input.collection === 'travel-memories' ? [
        { coverImage: 1, galleryImages: [2, 3], storySections: [{ mediaItems: [4] }] },
      ] : [{ dailyHeroImage: 5, moments: [{ placements: [{ media: 6 }, { media: 3 }, { media: null }] }] }] }
    } },
  } as unknown as PayloadRequest
  return { req, calls }
}

test('public media and administrative preview retain their access', async () => {
  const guest = request(), admin = request('admin')
  assert.deepEqual(await readMediaAccess({ req: guest.req }), publicMedia)
  assert.equal(await readMediaAccess({ req: admin.req }), true)
  assert.deepEqual(guest.calls.concat(admin.calls), [])
})

test('family media access uses only the visible owner and day relationship IDs', async () => {
  const { req, calls } = request('family')
  const expected = { or: [publicMedia, { id: { in: [1, 2, 3, 4, 5, 6] } }] }
  assert.deepEqual(await readMediaAccess({ req }), expected)
  assert.deepEqual(await readMediaAccess({ req }), expected)
  assert.deepEqual(calls, ['travel-memories', 'travel-memory-days'])
})

test('approved import readback is restricted to one asset and is separate from ordinary access', async () => {
  const scoped = request('family', familyPhotoImportReadbackContext(7, fixtureKey))
  assert.deepEqual(await readMediaAccess({ req: scoped.req }), {
    and: [{ id: { equals: 7 } }, { familyAssetKey: { equals: fixtureKey } }],
  })
  assert.deepEqual(scoped.calls, [])
  const ordinary = request('family')
  assert.deepEqual(await readMediaAccess({ req: ordinary.req }), { or: [publicMedia, { id: { in: [1,2,3,4,5,6] } }] })
})

test('single-media reads use bounded visible relationship queries', async () => {
  const { req, calls } = request('family')
  assert.deepEqual(await readMediaAccess({ req, id: 6 }), { or: [publicMedia, { id: { equals: 6 } }] })
  assert.deepEqual(await readMediaAccess({ req, id: 7 }), publicMedia)
  assert.equal(calls.length, 4)
})
