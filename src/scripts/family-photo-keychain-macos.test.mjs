import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureHandoffEvidence } from './fixtures/family-photo-handoff-evidence.mjs'

test('isolated Keychain keeps credentials from two synthetic cases separate', { skip: process.platform !== 'darwin', timeout: 75000 }, async () => {
  const base = '/private/tmp/ta-mem-r2-handoff-prep/'
  await mkdir(base, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(path.join(base, 'fixture-'))
  const keychain = path.join(dir, 'fixture.keychain-db'), binary = path.join(dir, 'helper-a'), binaryB = path.join(dir, 'helper-b')
  const source = path.join(path.dirname(fileURLToPath(import.meta.url)), 'travel-memory-family-photo-keychain.swift')
  const command = (bin, args) => execFileSync(bin, args, { stdio: 'ignore', timeout: 50000 })
  let created = false
  try {
    command('/usr/bin/swiftc', ['-suppress-warnings', '-D', 'HANDOFF_FIXTURE', '-module-cache-path', path.join(base, 'cache'), source, '-o', binary])
    command('/usr/bin/swiftc', ['-suppress-warnings', '-D', 'HANDOFF_FIXTURE', '-module-cache-path', path.join(base, 'cache'), source, '-o', binaryB])
    command('/usr/bin/security', ['create-keychain', '-p', 'fixture-only', keychain]); created = true
    command('/usr/bin/security', ['unlock-keychain', '-p', 'fixture-only', keychain])
    const invoke = (mode, role, caseId, input, scope = (caseId === 'SYNTHETIC-A' ? '1' : '2').repeat(64)) =>
      spawnSync(caseId === 'SYNTHETIC-B' ? binaryB : binary, [mode, role, caseId, 'fixture-user', scope], {
      input, env: { TA_MEM_FIXTURE_KEYCHAIN: keychain }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000,
    })
    const value = char => JSON.stringify({ accessKeyId: char.repeat(32), secretAccessKey: char.repeat(64) })
    const grantId = '9'.repeat(64)
    const pair = JSON.stringify({ admin: 'a'.repeat(43), family: 'b'.repeat(43) })
    assert.equal(invoke('write-pair', 'import', 'SYNTHETIC-A', pair, grantId).status, 0)
    assert.equal(invoke('write-pair', 'import', 'SYNTHETIC-A', pair, grantId).status, 1)
    assert.equal(invoke('read', 'admin', 'SYNTHETIC-A', undefined, '8'.repeat(64)).status, 1)
    assert.equal(invoke('read', 'family', 'SYNTHETIC-B', undefined, grantId).status, 1)
    for (const [role, char] of [['admin', 'a'], ['family', 'b']]) {
      const result = invoke('read', role, 'SYNTHETIC-A', undefined, grantId)
      assert.equal(result.status, 0)
      try { assert.equal(JSON.parse(result.stdout).session, char.repeat(43)) }
      finally { result.stdout.fill(0) }
    }
    assert.equal(invoke('write', 'parent', 'SYNTHETIC-A', value('a')).status, 0)
    assert.equal(invoke('write', 'parent', 'SYNTHETIC-B', value('a')).status, 1)
    assert.equal(invoke('write', 'reader', 'SYNTHETIC-A', value('a')).status, 1)
    assert.equal(invoke('write', 'parent', 'SYNTHETIC-A', value('a'), '3'.repeat(64)).status, 1)
    assert.equal(invoke('read', 'parent', 'SYNTHETIC-B').status, 1)
    assert.equal(invoke('read', 'parent', 'SYNTHETIC-A', undefined, '3'.repeat(64)).status, 1)
    assert.equal(invoke('write', 'parent', 'SYNTHETIC-B', value('b')).status, 0)
    assert.equal(invoke('write', 'reader', 'SYNTHETIC-B', value('c')).status, 0)
    for (const [caseId, role, char] of [['SYNTHETIC-A', 'parent', 'a'], ['SYNTHETIC-B', 'parent', 'b'], ['SYNTHETIC-B', 'reader', 'c']]) {
      const result = invoke('read', role, caseId)
      try { assert.equal(result.status, 0); assert.equal(result.stdout.toString(), value(char)) }
      finally { result.stdout?.fill(0) }
    }
  } finally {
    try { if (created) command('/usr/bin/security', ['delete-keychain', keychain]) }
    finally { await rm(dir, { recursive: true, force: true }) }
  }
})

test('trusted macOS plan builds and inspects two separate synthetic scopes', { skip: process.platform !== 'darwin', timeout: 150000 }, async () => {
  const base = '/private/tmp/ta-mem-r2-handoff-prep/'
  await mkdir(base, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(path.join(base, 'plans-'))
  const scripts = path.dirname(fileURLToPath(import.meta.url))
  const root = path.resolve(scripts, '../..')
  const staging = path.join(root, '.travel-media-staging')
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const evidence = await mkdtemp(path.join(staging, 'macos-handoff-test-'))
  try {
    const hashes = []
    for (const label of ['A', 'B']) {
      const packet = path.join(dir, label); await mkdir(packet, { mode: 0o700 })
      const scope = { caseId: `SYNTHETIC-${label}`, accountId: '1'.repeat(32),
        bucket: 'fixture-a-bucket', keychainAccount: 'fixture-user' }
      const preparation = path.join(evidence, `preparation-${label}.json`)
      await writeFile(preparation, JSON.stringify(await fixtureHandoffEvidence(root, path.join(evidence, label), true, scope.caseId)))
      const scopeFile = path.join(packet, 'scope.json'); await writeFile(scopeFile, JSON.stringify(scope))
      const result = JSON.parse(execFileSync(process.execPath, [path.join(scripts, 'family-photo-keychain-plan.mjs'), packet, scopeFile, preparation],
        { encoding: 'utf8', timeout: 65000 }))
      assert.equal(result.status, 'PREPARED_OFFLINE'); hashes.push(result.planSha256)
      const plan = JSON.parse(await readFile(path.join(packet, 'handoff-plan.json')))
      assert.deepEqual(plan.scope, scope)
      assert.match(plan.compilerPath, /^\/(?:Library\/Developer|Applications)\//)
      assert.match(plan.compilerSha256, /^[a-f0-9]{64}$/)
      const inspected = JSON.parse(execFileSync(process.execPath, [path.join(scripts, 'family-photo-keychain-handoff.mjs'),
        '--inspect', packet, result.planSha256], { encoding: 'utf8', timeout: 10000 }))
      assert.equal(inspected.status, 'PASS_OFFLINE')
    }
    assert.notEqual(hashes[0], hashes[1])
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(evidence, { recursive: true, force: true })
  }
})
