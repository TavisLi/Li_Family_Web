import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { currentState, manifestHash } from './run-contract.mjs'
import { admitMemoryGeo, assertGeoGrants, finishMemoryGeo, memoryGeoConnection, memoryGeoRuntimeFingerprint, superviseMemoryGeoProduction } from './run-memory-geo-production'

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
      artifact('pnpm-lock.yaml'), artifact('src/scripts/run-memory-geo-production.ts', `
        import { writeFileSync } from 'node:fs'
        import { join } from 'node:path'
        writeFileSync(join(process.argv[2], 'checkpoints.jsonl'), '{"commitState":"SENT_UNKNOWN"}')
        setInterval(() => {}, 1000)
      `),
      artifact('src/scripts/family-photo-select-tls.mjs'), artifact('src/payload/payload.config.ts'),
      artifact('packet/ca.pem', 'synthetic'),
      artifact('tsconfig.json', '{}'),
    ])
    const artifacts = { executor: await artifact(writer), sql: [await artifact('packet/scope.sql')],
      backup: await artifact('packet/before.json'), dependencies }
    const runtime = await artifact('src/scripts/runtime-import.ts', 'original')
    dependencies.push(await artifact('packet/supervisor.json', JSON.stringify({
      deadlineMs: 3500, adminId: 1, writerRole: 'geo_writer', readerRole: 'geo_reader', caPath: 'packet/ca.pem',
      runtimeTreeSha256: await memoryGeoRuntimeFingerprint(root), writerGrants: ['public.travel_memory_days:UPDATE'],
    })))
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
    const { manifest, limits } = await admitMemoryGeo(packet)
    assert.equal(limits.deadlineMs, 3500)
    await artifact(runtime.path, 'drifted without listing this file in the manifest')
    await assert.rejects(superviseMemoryGeoProduction(packet), /Runtime files drifted/)
    await artifact(runtime.path, 'original')
    await writeFile(path.join(directory, 'checkpoints.jsonl'), '{"stage":"readback","commitState":"SENT_UNKNOWN"}\n')
    await assert.rejects(superviseMemoryGeoProduction(packet), /Prior attempt exists/)
    const ledger = { version: 1, runId: manifest.runId, manifestSha256: packet.expectedManifest, events: [
      { sequence: 1, stage: 'apply', status: 'PENDING', at: new Date().toISOString(), evidencePath: 'checkpoints.jsonl' },
    ] }
    await writeFile(path.join(directory, 'ledger.json'), JSON.stringify(ledger).slice(0, -1))
    const terminal = await finishMemoryGeo(packet, manifest, { exitCode: null, signal: 'SIGKILL' }, true)
    assert.equal(terminal.status, 'UNKNOWN')
    assert.equal(terminal.code, 'RUN_DEADLINE')
    const read = async (name: string) => JSON.parse(await readFile(path.join(directory, name), 'utf8'))
    assert.equal((await read('supervisor-receipt.json')).status, 'UNKNOWN')
    assert.equal((await read('current-state.json')).status, 'UNKNOWN')
    assert.equal((await read('ledger.json')).events.at(-1).status, 'UNKNOWN')
    assert.equal(await readFile(path.join(directory, 'interrupted-ledger.json'), 'utf8'), JSON.stringify(ledger).slice(0, -1))
    const approvalBytes = await readFile(path.join(directory, 'approval.json'))
    const unknownReceipt = { manifestSha256: packet.expectedManifest, runId: manifest.runId,
      stage: 'readback', status: 'UNKNOWN', code: 'INDEPENDENT_READBACK_UNVERIFIED',
      commitState: 'SENT_UNKNOWN', rollbackConfirmed: false, terminalExit: 1 }
    const terminalLedger = { ...ledger, events: [...ledger.events, { sequence: 2,
      stage: 'readback', status: 'UNKNOWN', at: new Date().toISOString(), evidencePath: 'receipt.json' }] }
    const completeSummary = currentState(manifest, terminalLedger, JSON.parse(approvalBytes.toString('utf8')), [], {})
    for (const variant of ['complete', 'pending', 'block-pending', 'truncated', 'missing-ledger', 'missing-summary', 'stale-summary', 'invalid-receipt']) {
      const partial = path.join(root, variant)
      await mkdir(partial)
      const receipt = variant === 'invalid-receipt' ? { ...unknownReceipt, commitState: 'COMMITTED' } :
        variant === 'block-pending' ? { ...unknownReceipt, status: 'BLOCK', stage: 'apply',
          code: 'PREWRITE_BLOCKED', commitState: 'NOT_SENT' } : unknownReceipt
      const priorLedger = ['pending', 'block-pending'].includes(variant) ? ledger : terminalLedger
      const priorBytes = JSON.stringify(priorLedger)
      const priorSummary = variant === 'stale-summary' ? { ...completeSummary, status: 'PENDING' } : completeSummary
      await Promise.all([
        writeFile(path.join(partial, 'approval.json'), approvalBytes),
        writeFile(path.join(partial, 'receipt.json'), JSON.stringify(receipt)),
        ...(variant === 'missing-ledger' ? [] : [writeFile(path.join(partial, 'ledger.json'),
          variant === 'truncated' ? priorBytes.slice(0, -1) : priorBytes)]),
        writeFile(path.join(partial, 'checkpoints.jsonl'), '{"commitState":"SENT_UNKNOWN"}'),
        ...(variant === 'missing-summary' || variant === 'pending' ? [] :
          [writeFile(path.join(partial, 'current-state.json'), JSON.stringify(priorSummary))]),
      ])
      const attempt = { ...packet, directory: partial }
      const result = await finishMemoryGeo(attempt, manifest, { exitCode: 1, signal: null }, false)
      assert.equal(result.status, 'UNKNOWN')
      assert.equal(result.requiresFallback, variant !== 'complete')
      assert.equal(await readFile(path.join(partial, 'receipt.json'), 'utf8'), JSON.stringify(receipt))
      const state = JSON.parse(await readFile(path.join(partial, 'current-state.json'), 'utf8'))
      const finalLedger = JSON.parse(await readFile(path.join(partial, 'ledger.json'), 'utf8'))
      assert.equal(state.status, 'UNKNOWN')
      assert.equal(finalLedger.events.at(-1)?.status, state.status)
      assert.equal(finalLedger.events.at(-1)?.evidencePath, state.lastEvidencePath)
      if (variant !== 'complete') {
        assert.equal(state.lastEvidencePath, 'supervisor-receipt.json')
        const fallback = JSON.parse(await readFile(path.join(partial, 'supervisor-receipt.json'), 'utf8'))
        assert.equal(fallback.code, variant === 'invalid-receipt' ? 'MISSING_TERMINAL_RECEIPT' : 'INCOMPLETE_TERMINAL_EVIDENCE')
        assert.equal(await readFile(path.join(partial, 'checkpoints.jsonl'), 'utf8'), '{"commitState":"SENT_UNKNOWN"}')
      }
    }
    // A fresh synthetic packet runs a subprocess that stalls after the write checkpoint.
    for (const file of ['supervisor-receipt.json', 'checkpoints.jsonl']) await rm(path.join(directory, file))
    await symlink(path.join(process.cwd(), 'node_modules'), path.join(root, 'node_modules'), 'dir')
    await writeFile(path.join(directory, 'ledger.json'), JSON.stringify({ ...ledger, events: [] }))
    const forced = await superviseMemoryGeoProduction(packet)
    assert.equal(forced.status, 'UNKNOWN')
    assert.equal(forced.code, 'RUN_DEADLINE')
    assert.equal((await read('checkpoints.jsonl')).commitState, 'SENT_UNKNOWN')
    assert.equal((await read('current-state.json')).status, 'UNKNOWN')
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

test('effective grant policy rejects writer drift and every reader mutation grant', () => {
  const approved = ['public.travel_memory_days:UPDATE']
  const rows = approved.map(grant => ({ grant }))
  assert.doesNotThrow(() => assertGeoGrants(rows, 'write', approved))
  assert.doesNotThrow(() => assertGeoGrants([], 'readback', approved))
  assert.throws(() => assertGeoGrants(rows, 'readback', approved), /Effective database grants/)
  for (const grant of ['public.travel_memory_days.title:UPDATE', 'public.media:DELETE', 'ROLE_MEMBERSHIP', 'RELATION_OWNERSHIP',
    'public.other_id_seq:USAGE', 'SCHEMA_CREATE', 'SECURITY_DEFINER_EXECUTE']) {
    assert.throws(() => assertGeoGrants([...rows, { grant }], 'write', approved), /Effective database grants/)
  }
})
