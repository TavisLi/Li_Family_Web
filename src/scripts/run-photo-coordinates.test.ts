import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { Payload, PayloadRequest } from 'payload'

import type { User } from '../payload/payload-types'
import { readFamilyGalleryPhotoPoints } from '../lib/data/family-photo-coordinates'
import { Media } from '../payload/collections/Media'
import { manifestHash } from './run-contract.mjs'
import { runApprovedPhotoCoordinates } from './run-photo-coordinates'

const root = process.cwd()
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const memoryId = 9
const point = { memoryId, latitude: 1.5, longitude: -2 }
const old = { memoryId, latitude: 0, longitude: 0 }
const approvedPhotos = Array.from({ length: 841 }, (_, index) => ({
  id: index + 1, familyAssetKey: sha(`synthetic-photo-${index}`), coordinates: point,
}))
const beforePhotos = approvedPhotos.map((photo, index) => ({ ...photo, coordinates: index ? null : old }))

test('coordinates require Family access to the published private owner and a current placement', async () => {
  assert(Media.endpoints)
  const endpoint = Media.endpoints.find(item => item.path === '/:id/photo-coordinates')
  assert(endpoint)
  let rawReads = 0
  let ownerAllowed = true
  let placementExists = true
  const payload = {
    db: { findOne: async () => { rawReads += 1; return { photoCoordinates: point } } },
    findByID: async (input: { req: PayloadRequest; overrideAccess: boolean }) => {
      assert.equal(input.overrideAccess, false)
      assert.equal(input.req.user?.role, 'family')
      return ownerAllowed ? { id: memoryId, isPrivate: true, _status: 'published' } : null
    },
    find: async (input: { overrideAccess: boolean; where: unknown }) => {
      assert.equal(input.overrideAccess, false)
      assert.deepEqual(input.where, { and: [
        { memory: { equals: memoryId } }, { _status: { equals: 'published' } },
        { 'moments.placements.media': { equals: 1 } },
      ] })
      return { docs: placementExists ? [{ id: 8 }] : [] }
    },
  }
  const request = (role: 'admin' | 'family' | null) => ({
    user: role && { collection: 'users', role }, routeParams: { id: '1' }, payload,
  }) as unknown as PayloadRequest
  for (const role of [null, 'admin'] as const) assert.equal((await endpoint.handler(request(role))).status, 404)
  assert.equal(rawReads, 0)
  const response = await endpoint.handler(request('family'))
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  assert.deepEqual(await response.json(), { latitude: point.latitude, longitude: point.longitude })
  placementExists = false
  assert.equal((await endpoint.handler(request('family'))).status, 404)
  ownerAllowed = false
  assert.equal((await endpoint.handler(request('family'))).status, 404)

  const scrub = Media.hooks?.afterRead?.at(-1)
  assert(scrub)
  const generic = await scrub({ doc: { id: 1, photoCoordinates: point }, overrideAccess: true } as never)
  assert.deepEqual(generic, { id: 1 })
  const filter = Media.hooks?.beforeValidate?.at(-1)
  assert(filter)
  assert.deepEqual(await filter({ data: { altText: 'synthetic', photoCoordinates: point } } as never), {
    altText: 'synthetic',
  })
})

test('projects gallery points only for placed photos of the visible private Memory', async () => {
  let rawReads = 0
  const payload = {
    db: { find: async (input: { where: unknown; limit: number }) => {
      rawReads += 1
      assert.deepEqual(input.where, { id: { in: [1, 2, 3] }, type: { equals: 'photo' }, familyAssetKey: { exists: true } })
      assert.equal(input.limit, 3)
      return { docs: [
        { id: 1, photoCoordinates: point },
        { id: 2, photoCoordinates: { ...point, memoryId: memoryId + 1 } },
        { id: 3, photoCoordinates: null },
      ] }
    } },
  } as unknown as Payload
  const family = { collection: 'users', role: 'family' } as User
  const memory = { id: memoryId, isPrivate: true, _status: 'published' } as const
  const ids = [1, 2, 3]

  assert.equal(await readFamilyGalleryPhotoPoints(payload, null, memory, ids), undefined)
  assert.equal(await readFamilyGalleryPhotoPoints(payload, { ...family, role: 'admin' }, memory, ids), undefined)
  assert.equal(await readFamilyGalleryPhotoPoints(payload, family, { ...memory, isPrivate: false }, ids), undefined)
  assert.equal(await readFamilyGalleryPhotoPoints(payload, family, { ...memory, _status: 'draft' }, ids), undefined)
  assert.deepEqual(await readFamilyGalleryPhotoPoints(payload, family, memory, []), {})
  assert.equal(rawReads, 0)
  assert.deepEqual(await readFamilyGalleryPhotoPoints(payload, family, memory, ids), {
    1: { crs: 'WGS84', latitude: point.latitude, longitude: point.longitude },
  })
  assert.equal(rawReads, 1)
})

async function fixture(options: { drift?: boolean; badReadback?: boolean; badApproval?: boolean;
  duplicate?: boolean; restore?: boolean; readerUnavailable?: boolean; lostCommit?: boolean } = {}) {
  const directory = await mkdtemp(path.join(root, '.coordinate-fixture-'))
  try {
    const before = options.restore ? approvedPhotos : beforePhotos
    const photos = options.duplicate ? [approvedPhotos[0], approvedPhotos[0]]
      : options.restore ? beforePhotos : approvedPhotos
    const put = (name: string, value: unknown) => writeFile(path.join(directory, name), JSON.stringify(value))
    await put('coordinates.json', { memoryId, photos, operation: options.restore ? 'restore' : 'backfill',
      writerRole: 'fixture_writer', readerRole: 'fixture_reader' })
    await put('before.json', before)
    const artifact = async (name: string) => ({ path: name, sha256: sha(await readFile(path.join(root, name))) })
    const scoped = (name: string) => path.join(path.relative(root, directory), name)
    const backup = await artifact(scoped('before.json'))
    const validFrom = new Date(Date.now() - 30000).toISOString()
    const validUntil = new Date(Date.now() + 30000).toISOString()
    const entry = 'src/scripts/run-photo-coordinates.ts'
    const manifest = {
      version: 1, runId: 'synthetic-coordinates', environment: 'disposable', target: 'synthetic',
      runtime: { node: process.versions.node, pnpm: JSON.parse(await readFile('package.json', 'utf8')).packageManager.slice(5),
        bootstrap: { entrypoint: entry, envNames: [] }, schemaPush: 'disabled' },
      scope: { include: photos.map(photo => `memory:${memoryId}/media:${photo.id}`),
        exclude: ['other-media-fields'], expectedEffects: [`${options.restore ? 'restore' : 'backfill'}-private-memory-photo-coordinates`],
        stopConditions: ['drift', 'unknown'], baseline: backup.sha256 },
      artifacts: { executor: await artifact(entry), backup,
        sql: await Promise.all(['state', 'update'].map(name => artifact(`src/scripts/photo-coordinate-${name}.sql`))),
        dependencies: await Promise.all(['package.json', 'pnpm-lock.yaml', scoped('coordinates.json'),
          'src/lib/photo-coordinates.ts', 'src/payload/family-media.ts', 'src/scripts/run-contract.mjs',
          'src/scripts/run-executor-evidence.mjs', 'src/scripts/run-memory-geo-production.ts',
          'src/scripts/family-photo-select-tls.mjs'].map(artifact)) },
      approval: { action: 'local', allowed: ['local'], excluded: ['production-media'], validFrom, validUntil },
    }
    if (options.duplicate) manifest.scope.include = ['synthetic-roster']
    const expectedManifest = manifestHash(manifest)
    await put('manifest.json', manifest)
    await put('approval.json', { source: 'synthetic-test', manifestSha256: expectedManifest, action: 'local',
      environment: 'disposable', target: 'synthetic', scope: manifest.scope.include, baseline: backup.sha256,
      stopConditions: manifest.scope.stopConditions, validFrom, validUntil, revoked: Boolean(options.badApproval) })
    await put('ledger.json', { version: 1, runId: manifest.runId, manifestSha256: expectedManifest, events: [] })
    let opened = 0
    let mutationCount = 0
    let committed = false
    let writerClosed = false
    let readerRolledBack = false
    let readerPreflightRolledBack = false
    let stored = before
    const run = () => runApprovedPhotoCoordinates({
      root, directory, expectedManifest, expectedApproval: sha(readApproval), signal: new AbortController().signal,
      deadline: performance.now() + 5000,
      async openVerifiedConnection({ mode, role }) {
        opened += 1
        if (mode === 'readback' && options.readerUnavailable) throw new Error('synthetic reader unavailable')
        return {
          async query(sql, values) {
            if (sql.startsWith('BEGIN')) {
              if (mode === 'readback') {
                if (readerPreflightRolledBack) assert(committed && writerClosed)
                assert.equal(sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
              }
              return { command: 'BEGIN', rows: [] }
            }
            if (sql.includes('pg_backend_pid')) return { command: 'SELECT', rows: [{
              login: role, role, pid: mode === 'write' ? 10 : 20, mode: mode === 'write' ? 'off' : 'on', columnPrivate: true,
            }] }
            if (sql.startsWith('SELECT m.id')) {
              assert.deepEqual(values, [photos.map(photo => photo.id), memoryId])
              const fail = mode === 'write' ? options.drift : options.badReadback && committed
              return { command: 'SELECT', rows: fail ? stored.slice(1) : structuredClone(stored) }
            }
            if (sql.startsWith('UPDATE')) {
              assert.equal(mode, 'write')
              assert.deepEqual([...sql.matchAll(/\bSET\s+(\w+)\s*=/gi)].map(match => match[1]), ['photo_coordinates'])
              const updates = JSON.parse(String(values?.[0]))
              assert.deepEqual(updates.map((row: { previous: unknown }) => row.previous), before.map(row => row.coordinates))
              stored = photos
              mutationCount += 1
              return { command: 'UPDATE', rows: photos.map(({ id }) => ({ id })) }
            }
            if (sql === 'COMMIT') {
              committed = true
              if (options.lostCommit) throw new Error('synthetic lost acknowledgement')
            }
            if (sql === 'ROLLBACK' && mode === 'readback') {
              if (committed) readerRolledBack = true
              else readerPreflightRolledBack = true
            }
            return { command: sql, rows: [] }
          },
          async close() { if (mode === 'write') writerClosed = true },
        }
      },
    })
    const readApproval = await readFile(path.join(directory, 'approval.json'))
    if (options.badApproval || options.duplicate) {
      await assert.rejects(run)
      assert.equal(opened, 0)
      return
    }
    const result = await run()
    const didWrite = !options.drift && !options.readerUnavailable
    assert.equal(mutationCount, didWrite ? 1 : 0)
    assert.equal(result.status, !didWrite ? 'BLOCK' : options.badReadback || options.lostCommit ? 'UNKNOWN' : 'PASS')
    assert.equal(result.readbackRollback, didWrite && !options.lostCommit)
    assert.equal(readerRolledBack, didWrite && !options.lostCommit)
    assert.equal(result.verified, result.status === 'PASS' ? 841 : 0)
    if (options.lostCommit) assert.equal(result.commitState, 'SENT_UNKNOWN')
    await assert.rejects(run, /run already started/)
    assert.equal(mutationCount, didWrite ? 1 : 0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('841 photos update only the coordinate column and read back independently', () => fixture())
test('restore restores prior values including null with the same drift check', () => fixture({ restore: true }))
test('revoked approval and duplicate identities stop before access', async () => {
  await fixture({ badApproval: true })
  await fixture({ duplicate: true })
})
test('drift and an unavailable Reader block the write', async () => {
  await fixture({ drift: true })
  await fixture({ readerUnavailable: true })
})
test('incomplete independent readback is UNKNOWN and cannot replay', () => fixture({ badReadback: true }))
test('lost commit acknowledgement is UNKNOWN and cannot replay', () => fixture({ lostCommit: true }))
