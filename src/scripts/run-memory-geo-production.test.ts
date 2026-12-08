import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { manifestHash } from './run-contract.mjs'
import { admitMemoryGeo, memoryGeoConnection, superviseMemoryGeoProduction } from './run-memory-geo-production'

const target = 'iujasyrvypdcmkmorcud/postgres/public'
const writer = 'src/scripts/travel-geo-write.ts'
const digest = (bytes: string) => createHash('sha256').update(bytes).digest('hex')

test('supervisor stops on changed, expired or previously attempted approval before opening a database', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'memory-geo-supervisor-'))
  const directory = path.join(root, 'packet')
  await mkdir(directory)
  async function artifact(file: string, data = '') {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), data)
    return { path: file, sha256: digest(data) }
  }
  try {
    const dependencies = await Promise.all([
      artifact('package.json', '{"packageManager":"pnpm@10.28.0"}'),
      artifact('pnpm-lock.yaml'), artifact('src/scripts/run-memory-geo-production.ts'),
      artifact('src/scripts/family-photo-select-tls.mjs'), artifact('src/payload/payload.config.ts'),
      artifact('packet/ca.pem', 'synthetic'),
      artifact('packet/supervisor.json', JSON.stringify({
        deadlineMs: 5000, adminId: 1, writerRole: 'geo_writer', readerRole: 'geo_reader', caPath: 'packet/ca.pem',
      })),
    ])
    const artifacts = { executor: await artifact(writer), sql: [await artifact('packet/scope.sql')],
      backup: await artifact('packet/before.json'), dependencies }
    async function seal(offset: number, approvalTarget = target, manifestTarget = target) {
      const validFrom = new Date(Date.now() - 120000).toISOString()
      const validUntil = new Date(Date.now() + offset).toISOString()
      const scope = { include: ['synthetic-moment'], exclude: ['publish'],
        expectedEffects: ['initialize-one-published-private-memory-moment-geo'],
        stopConditions: ['unknown'], baseline: 'synthetic-revision' }
      const manifest = { version: 1, runId: 'synthetic', environment: 'production', target: manifestTarget,
        runtime: { node: process.versions.node, pnpm: '10.28.0', bootstrap: { entrypoint: writer, envNames: [] }, schemaPush: 'disabled' },
        scope, artifacts, approval: { action: 'production-content', allowed: ['production-content'],
          excluded: ['release'], validFrom, validUntil } }
      const hash = manifestHash(manifest)
      const approval = JSON.stringify({ source: 'synthetic Human decision', manifestSha256: hash, action: 'production-content',
        environment: 'production', target: approvalTarget, scope: scope.include, baseline: scope.baseline,
        stopConditions: scope.stopConditions, validFrom, validUntil, revoked: false })
      await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
      await writeFile(path.join(directory, 'approval.json'), approval)
      return { root, directory, expectedManifest: hash, expectedApproval: digest(approval) }
    }
    await assert.rejects(superviseMemoryGeoProduction(await seal(60000, 'wrong')), /Approval differs/)
    await assert.rejects(superviseMemoryGeoProduction(await seal(60000, 'wrong', 'wrong')), /postgres\/public/)
    await assert.rejects(superviseMemoryGeoProduction(await seal(-1000)), /expired/)
    await assert.rejects(superviseMemoryGeoProduction(await seal(3000)), /cannot cover/)
    const packet = await seal(60000)
    await assert.rejects(superviseMemoryGeoProduction({ ...packet, expectedApproval: 'wrong' }), /digest changed/)
    assert.equal((await admitMemoryGeo(packet)).limits.deadlineMs, 5000)
    await writeFile(path.join(directory, 'checkpoints.jsonl'), '{"stage":"readback","commitState":"SENT_UNKNOWN"}\n')
    await assert.rejects(superviseMemoryGeoProduction(packet), /Prior attempt exists/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('connection profile pins target, role, TLS, one connection and execution limits', () => {
  const uri = 'postgresql://geo_writer:synthetic@db.iujasyrvypdcmkmorcud.supabase.co/postgres?sslmode=verify-full'
  const ca = Buffer.from('synthetic')
  const writer = memoryGeoConnection(uri, ca, 'geo_writer', 'write', 1234)
  const reader = memoryGeoConnection(uri.replace('geo_writer', 'geo_reader'), ca, 'geo_reader', 'readback', 432)
  assert.equal(writer.max, 1)
  assert.equal(writer.statement_timeout, 1234)
  assert.equal(writer.query_timeout, 1234)
  assert.match(writer.options, /transaction_timeout=1234/)
  assert.match(reader.options, /default_transaction_read_only=on/)
  assert.equal(reader.ssl.rejectUnauthorized, true)
  assert.throws(() => memoryGeoConnection(uri, ca, 'geo_reader', 'readback', 100))
  assert.throws(() => memoryGeoConnection(uri, ca, 'geo_writer', 'write', 0))
  assert.throws(() => memoryGeoConnection(uri.replace('verify-full', 'require'), ca, 'geo_writer', 'write', 100))
})
