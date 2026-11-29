import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateHandoffScope } from './family-photo-keychain-scope.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const hash = value => createHash('sha256').update(value).digest('hex')
test('scope rejects malformed identifiers and unexpected fields', () => {
  const valid = { caseId: 'SYNTHETIC-A', accountId: '1'.repeat(32), bucket: 'fixture-a-bucket', keychainAccount: 'fixture-user' }
  for (const invalid of [{ ...valid, caseId: 123 }, { ...valid, bucket: 'bad..bucket' },
    { ...valid, accountId: 'invalid' }, { ...valid, extra: true }]) assert.throws(() => validateHandoffScope(invalid))
})
test('two cases use one handoff while rejecting crossed scope and approval', { timeout: 15000 }, async () => {
  const dir = `/tmp/family-photo-fixture-${randomBytes(8).toString('hex')}`, scripts = path.join(dir, 'scripts')
  await mkdir(scripts, { recursive: true, mode: 0o700 })
  try {
    const names = ['family-photo-keychain-handoff.mjs', 'family-photo-keychain-form.mjs',
      'family-photo-keychain-scope.mjs', 'travel-memory-family-photo-keychain.swift']
    for (const name of names) await cp(path.join(here, name), path.join(scripts, name))
    await cp(path.join(here, 'family-photo-keychain-plan.mjs'), path.join(scripts, 'family-photo-keychain-plan.mjs'))
    async function packet(label) {
      const folder = path.join(dir, label); await mkdir(folder, { mode: 0o700 })
      await writeFile(path.join(folder, 'keychain-helper'), '#!/bin/sh\ncat >/dev/null\n', { mode: 0o700 })
      const scope = { caseId: `SYNTHETIC-${label}`, accountId: (label === 'A' ? '1' : '2').repeat(32),
        bucket: `fixture-${label.toLowerCase()}-bucket`, keychainAccount: 'fixture-user' }
      const scopeFile = path.join(folder, 'scope.json'); await writeFile(scopeFile, JSON.stringify(scope))
      execFileSync(process.execPath, [path.join(scripts, 'family-photo-keychain-plan.mjs'), folder, scopeFile], { stdio: 'ignore' })
      const plan = await readFile(path.join(folder, 'handoff-plan.json')), planSha = hash(plan)
      const approval = Buffer.from(JSON.stringify({ action: 'r2-credential-handoff', planSha256: planSha, decision: `fixture ${planSha}`,
        revoked: false, maxAttempts: 1, validFrom: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 60000).toISOString() }))
      await writeFile(path.join(folder, 'handoff-approval.json'), approval)
      return { folder, plan, planSha, approval }
    }
    const a = await packet('A'), b = await packet('B')
    assert.notEqual(a.planSha, b.planSha)
    const run = (p, planSha = p.planSha, approvalSha = hash(p.approval)) => spawn(process.execPath,
      [path.join(scripts, names[0]), '--serve', p.folder, planSha, approvalSha], { stdio: ['ignore', 'pipe', 'ignore'] })
    for (const [p, planSha, approvalSha] of [[a, b.planSha, hash(a.approval)], [a, a.planSha, hash(b.approval)]]) {
      const denied = run(p, planSha, approvalSha)
      assert.equal(await new Promise(resolve => denied.once('close', resolve)), 1)
    }
    await writeFile(path.join(a.folder, 'handoff-approval.json'), b.approval)
    let denied = run(a, a.planSha, hash(b.approval))
    assert.equal(await new Promise(resolve => denied.once('close', resolve)), 1)
    await writeFile(path.join(a.folder, 'handoff-approval.json'), a.approval)
    const changed = { ...JSON.parse(a.plan), scope: JSON.parse(b.plan).scope }
    const changedBytes = Buffer.from(JSON.stringify(changed))
    await writeFile(path.join(a.folder, 'handoff-plan.json'), changedBytes)
    denied = run(a, hash(changedBytes), hash(a.approval))
    assert.equal(await new Promise(resolve => denied.once('close', resolve)), 1)
    await writeFile(path.join(a.folder, 'handoff-plan.json'), a.plan)
    for (const p of [a, b]) {
      const child = run(p), closed = new Promise(resolve => child.once('close', resolve)), roles = []
      for await (const line of createInterface({ input: child.stdout })) {
        assert(!line.includes('a'.repeat(32)) && !line.includes('b'.repeat(64)))
        const record = JSON.parse(line); if (!record.url) continue
        roles.push(record.role)
        const origin = new URL(record.url).origin
        const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
        assert.equal((await fetch(record.url, { method: 'POST', headers: { origin }, body })).status, 200)
      }
      assert.equal(await closed, 0); assert.deepEqual(roles, ['parent', 'reader'])
      const duplicate = run(p); assert.equal(await new Promise(resolve => duplicate.once('close', resolve)), 1)
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})
