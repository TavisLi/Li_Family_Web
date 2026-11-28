import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const hash = value => createHash('sha256').update(value).digest('hex')
test('local handoff requires a bound approval and consumes its attempt once', { timeout: 15000 }, async () => {
  const dir = `/tmp/family-photo-fixture-${randomBytes(8).toString('hex')}`
  const scripts = path.join(dir, 'scripts'), packet = path.join(dir, 'packet')
  await mkdir(scripts, { recursive: true, mode: 0o700 }); await mkdir(packet, { mode: 0o700 })
  try {
    const names = ['family-photo-keychain-handoff.mjs', 'family-photo-keychain-form.mjs', 'travel-memory-family-photo-keychain.swift']
    for (const name of names) await cp(path.join(here, name), path.join(scripts, name))
    await writeFile(path.join(packet, 'keychain-helper'), '#!/bin/sh\ncat >/dev/null\n', { mode: 0o700 })
    const files = Object.fromEntries(await Promise.all([...names, 'keychain-helper'].map(async name => [name,
      hash(await readFile(path.join(name === 'keychain-helper' ? packet : scripts, name)))])))
    const plan = Buffer.from(JSON.stringify({ case: 'TA-MEM-REAL-001', account: '4c01c77e704e10d493bdc1912bb12076',
      bucket: 'li-family-web-family-media-prod', roles: ['parent', 'reader'], permissions: ['Object Read & Write', 'Object Read only'],
      maxLifetimeHours: 24, maxHandoffMinutes: 30, s3Requests: 0, files }))
    const planSha = hash(plan); await writeFile(path.join(packet, 'handoff-plan.json'), plan)
    const approval = Buffer.from(JSON.stringify({ action: 'r2-credential-handoff', planSha256: planSha, decision: `fixture ${planSha}`,
      revoked: false, maxAttempts: 1, validFrom: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 60000).toISOString() }))
    await writeFile(path.join(packet, 'handoff-approval.json'), approval)
    const run = sha => spawn(process.execPath, [path.join(scripts, names[0]), '--serve', packet, planSha, sha], { stdio: ['ignore', 'pipe', 'ignore'] })
    let child = run('0'.repeat(64))
    assert.equal(await new Promise(resolve => child.once('close', resolve)), 1)
    child = run(hash(approval)); const closed = new Promise(resolve => child.once('close', resolve)); const roles = []
    for await (const line of createInterface({ input: child.stdout })) {
      assert(!line.includes('a'.repeat(32)) && !line.includes('b'.repeat(64)))
      const record = JSON.parse(line)
      if (!record.url) continue
      roles.push(record.role)
      const origin = new URL(record.url).origin
      const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
      assert.equal((await fetch(record.url, { method: 'POST', headers: { origin }, body })).status, 200)
    }
    assert.equal(await closed, 0); assert.deepEqual(roles, ['parent', 'reader'])
    child = run(hash(approval))
    assert.equal(await new Promise(resolve => child.once('close', resolve)), 1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
