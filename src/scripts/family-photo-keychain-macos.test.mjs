import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

test('isolated Keychain keeps credentials from two synthetic cases separate', { skip: process.platform !== 'darwin', timeout: 75000 }, async () => {
  const base = '/private/tmp/ta-mem-r2-handoff-prep/'
  await mkdir(base, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(path.join(base, 'fixture-'))
  const keychain = path.join(dir, 'fixture.keychain-db'), binary = path.join(dir, 'helper')
  const source = path.join(path.dirname(fileURLToPath(import.meta.url)), 'travel-memory-family-photo-keychain.swift')
  const command = (bin, args) => execFileSync(bin, args, { stdio: 'ignore', timeout: 50000 })
  let created = false
  try {
    command('/usr/bin/swiftc', ['-suppress-warnings', '-D', 'HANDOFF_FIXTURE', '-module-cache-path', path.join(base, 'cache'), source, '-o', binary])
    command('/usr/bin/security', ['create-keychain', '-p', 'fixture-only', keychain]); created = true
    command('/usr/bin/security', ['unlock-keychain', '-p', 'fixture-only', keychain])
    const invoke = (mode, role, caseId, input, scope = (caseId === 'SYNTHETIC-A' ? '1' : '2').repeat(64)) =>
      spawnSync(binary, [mode, role, caseId, 'fixture-user', scope], {
      input, env: { TA_MEM_FIXTURE_KEYCHAIN: keychain }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000,
    })
    const value = char => JSON.stringify({ accessKeyId: char.repeat(32), secretAccessKey: char.repeat(64) })
    assert.equal(invoke('write', 'parent', 'SYNTHETIC-A', value('a')).status, 0)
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
