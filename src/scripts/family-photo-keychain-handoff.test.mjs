import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateHandoffScope } from './family-photo-keychain-scope.mjs'
import { fixtureHandoffEvidence, initHandoffFixtureRepo } from './fixtures/family-photo-handoff-evidence.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const hash = value => createHash('sha256').update(value).digest('hex')
test('scope rejects malformed identifiers and unexpected fields', () => {
  const valid = { caseId: 'SYNTHETIC-A', accountId: '1'.repeat(32), bucket: 'fixture-a-bucket', keychainAccount: 'fixture-user' }
  for (const invalid of [{ ...valid, caseId: 123 }, { ...valid, bucket: 'bad..bucket' },
    { ...valid, accountId: 'invalid' }, { ...valid, extra: true }]) assert.throws(() => validateHandoffScope(invalid))
})
test('the plan generator never accepts a pre-existing helper', async () => {
  const root = path.resolve(here, '../..')
  const staging = path.join(root, '.travel-media-staging')
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const evidence = await mkdtemp(path.join(staging, 'untrusted-helper-test-'))
  const folder = path.join(evidence, 'packet')
  await mkdir(folder, { mode: 0o700 })
  try {
    const scope = { caseId: 'SYNTHETIC-A', accountId: '1'.repeat(32), bucket: 'fixture-a-bucket', keychainAccount: 'fixture-user' }
    await writeFile(path.join(folder, 'scope.json'), JSON.stringify(scope))
    await writeFile(path.join(folder, 'keychain-helper'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const preparation = path.join(folder, 'preparation.json')
    await writeFile(preparation, JSON.stringify(await fixtureHandoffEvidence(root, evidence, true, scope.caseId)))
    const result = spawnSync(process.execPath, [path.join(here, 'family-photo-keychain-plan.mjs'), folder,
      path.join(folder, 'scope.json'), preparation], { stdio: 'ignore', timeout: 10000 })
    assert.equal(result.status, 1)
    await assert.rejects(readFile(path.join(folder, 'handoff-plan.json')), { code: 'ENOENT' })
  } finally { await rm(evidence, { recursive: true, force: true }) }
})
test('two cases use one handoff while rejecting crossed scope and approval', { timeout: 60000 }, async () => {
  const dir = `/tmp/family-photo-fixture-${randomBytes(8).toString('hex')}`, scripts = path.join(dir, 'src/scripts')
  await mkdir(scripts, { recursive: true, mode: 0o700 })
  try {
    const names = ['family-photo-keychain-handoff.mjs', 'family-photo-keychain-plan.mjs', 'family-photo-keychain-form.mjs',
      'family-photo-keychain-scope.mjs', 'travel-memory-family-photo-keychain.swift', 'family-photo-handoff-evidence.mjs', 'run-contract.mjs']
    for (const name of names) await cp(path.join(here, name), path.join(scripts, name))
    for (const name of ['travel-memory-family-photo-reconcile.mjs', 'travel-memory-family-photo-before-image.mjs',
      'travel-memory-family-photo-writer.mjs', 'travel-memory-review.mjs', 'travel-memory-media-registry.ts', 'travel-memory-source-v2.ts']) {
      await cp(path.join(here, name), path.join(scripts, name))
    }
    await mkdir(path.join(dir, 'src/payload'), { recursive: true })
    await cp(path.join(here, '../payload/family-media.ts'), path.join(dir, 'src/payload/family-media.ts'))
    await symlink(path.resolve(here, '../../node_modules'), path.join(dir, 'node_modules'))
    initHandoffFixtureRepo(dir)
    async function packet(label, drops = false, lifetimeMs = 60000, mutateAfterWrite = '', mutateDuringRead = '') {
      const folder = path.join(dir, label); await mkdir(folder, { mode: 0o700 })
      const changes = { delete: 'rm "$0"', change: 'printf "\\n# changed\\n" >> "$0"',
        'delete-plan': 'rm "$(dirname "$0")/handoff-plan.json"',
        'change-plan': 'printf changed > "$(dirname "$0")/handoff-plan.json"' }
      const change = changes[mutateAfterWrite]
      const readChange = mutateDuringRead === 'helper' ? 'printf "\\n# changed\\n" >> "$0"' :
        'printf changed > "$(dirname "$0")/handoff-plan.json"'
      const fake = drops ? '#!/bin/sh\ncat >/dev/null\n' : mutateDuringRead ?
        `#!/bin/sh\nif [ "$1" = write ]; then cat > "$0.$2.$3.$5"; else cat "$0.$2.$3.$5"; ${readChange}; fi\n` : mutateAfterWrite ?
        `#!/bin/sh\nif [ "$1" = write ]; then cat > "$0.$2.$3.$5"; ${change}; else touch "$0.read-dispatched"; cat "$0.$2.$3.$5"; fi\n` :
        '#!/bin/sh\nif [ "$1" = write ]; then cat > "$0.$2.$3.$5"; else cat "$0.$2.$3.$5"; fi\n'
      await writeFile(path.join(folder, 'keychain-helper'), fake, { mode: 0o700 })
      const scope = { caseId: `SYNTHETIC-${label}`, accountId: '1'.repeat(32),
        bucket: 'fixture-a-bucket', keychainAccount: 'fixture-user' }
      const preparation = await fixtureHandoffEvidence(dir, path.join(dir, '.travel-media-staging', label), true, scope.caseId)
      const files = Object.fromEntries(await Promise.all([...names, 'keychain-helper'].map(async name => [name,
        hash(await readFile(path.join(name === 'keychain-helper' ? folder : scripts, name)))])))
      const identity = await lstat(folder, { bigint: true })
      const plan = Buffer.from(JSON.stringify({ packetPath: await realpath(folder),
        packetIdentity: { device: identity.dev.toString(), inode: identity.ino.toString() }, scope, roles: ['parent', 'reader'],
        permissions: ['Object Read & Write', 'Object Read only'], maxLifetimeHours: 24, maxHandoffMinutes: 30,
        s3Requests: 0, compilerPath: '/Library/Developer/fixture/swiftc', compilerSha256: 'f'.repeat(64), files, preparation }))
      const planSha = hash(plan); await writeFile(path.join(folder, 'handoff-plan.json'), plan)
      const approval = Buffer.from(JSON.stringify({ action: 'r2-credential-handoff', planSha256: planSha, decision: `fixture ${planSha}`,
        revoked: false, maxAttempts: 1, validFrom: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + lifetimeMs).toISOString() }))
      await writeFile(path.join(folder, 'handoff-approval.json'), approval)
      return { folder, plan, planSha, approval, preparation }
    }
    const a = await packet('A'), b = await packet('B'), c = await packet('C', false, 7 * 24 * 60 * 60 * 1000 - 2000)
    assert.notEqual(a.planSha, b.planSha)
    const run = (p, planSha = p.planSha, approvalSha = hash(p.approval)) => spawn(process.execPath,
      [path.join(scripts, names[0]), '--serve', p.folder, planSha, approvalSha], { stdio: ['ignore', 'pipe', 'ignore'] })
    const copied = path.join(dir, 'COPY'); await cp(a.folder, copied, { recursive: true })
    const replay = run({ ...a, folder: copied }); assert.equal(await new Promise(resolve => replay.once('close', resolve)), 1)
    const replaced = await packet('REPLACED'), backup = path.join(dir, 'BACKUP'), replacement = path.join(dir, 'REPLACEMENT')
    await cp(replaced.folder, replacement, { recursive: true })
    await rename(replaced.folder, backup); await rename(replacement, replaced.folder)
    const replacedAttempt = run(replaced); assert.equal(await new Promise(resolve => replacedAttempt.once('close', resolve)), 1)
    await rename(replaced.folder, replacement); await rename(backup, replaced.folder)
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
    for (const p of [a, b, c]) {
      const child = run(p), closed = new Promise(resolve => child.once('close', resolve)), roles = [], terminal = []
      for await (const line of createInterface({ input: child.stdout })) {
        assert(!line.includes('a'.repeat(32)) && !line.includes('b'.repeat(64)))
        const record = JSON.parse(line); if (!record.url) { terminal.push(record); continue }
        roles.push(record.role)
        const origin = new URL(record.url).origin
        const body = new URLSearchParams({ accessKeyId: (record.role === 'parent' ? 'a' : 'c').repeat(32),
          secretAccessKey: (record.role === 'parent' ? 'b' : 'd').repeat(64) })
        assert.equal((await fetch(record.url, { method: 'POST', headers: { origin }, body })).status, 200)
      }
      assert.equal(await closed, 0, JSON.stringify({ folder: p.folder, terminal })); assert.deepEqual(roles, ['parent', 'reader'])
      for (const role of roles) {
        const receipt = JSON.parse(await readFile(path.join(p.folder, 'handoff-attempt-01', `${role}.json`)))
        assert.equal(receipt.planSha256, p.planSha)
        assert.equal(receipt.providerStatus, 'UNKNOWN')
        assert.equal(receipt.accessKeyIdSha256, hash((role === 'parent' ? 'a' : 'c').repeat(32)))
        assert.match(receipt.scopeFingerprint, /^[a-f0-9]{64}$/)
        assert(!JSON.stringify(receipt).includes((role === 'parent' ? 'b' : 'd').repeat(64)))
      }
      const duplicate = run(p); assert.equal(await new Promise(resolve => duplicate.once('close', resolve)), 1)
    }
    const tooLong = await packet('TOO-LONG', false, 7 * 24 * 60 * 60 * 1000)
    const outsideApprovalWindow = run(tooLong)
    assert.equal(await new Promise(resolve => outsideApprovalWindow.once('close', resolve)), 1)
    await assert.rejects(readdir(path.join(tooLong.folder, 'handoff-attempt-01')))
    const drift = await packet('EVIDENCE-DRIFT')
    const childWithDrift = run(drift)
    const driftExit = new Promise(resolve => childWithDrift.once('close', resolve))
    const beforePath = path.join(dir, drift.preparation.inputs['before.json'].path)
    const original = await readFile(beforePath)
    for await (const line of createInterface({ input: childWithDrift.stdout })) {
      const { url } = JSON.parse(line)
      if (!url) continue
      await writeFile(beforePath, '{}')
      const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
      assert.equal((await fetch(url, { method: 'POST', headers: { origin: new URL(url).origin }, body })).status, 400)
    }
    assert.equal(await driftExit, 1)
    assert.equal(JSON.parse(await readFile(path.join(drift.folder, 'handoff-attempt-01', 'parent.json'))).status, 'BLOCK')
    assert((await readdir(drift.folder)).every(name => !name.startsWith('keychain-helper.')))
    await writeFile(beforePath, original)
    const drop = await packet('DROP', true), child = run(drop), closed = new Promise(resolve => child.once('close', resolve))
    for await (const line of createInterface({ input: child.stdout })) {
      const record = JSON.parse(line); if (!record.url) continue
      const origin = new URL(record.url).origin
      const body = new URLSearchParams({ accessKeyId: 'e'.repeat(32), secretAccessKey: 'f'.repeat(64) })
      assert.equal((await fetch(record.url, { method: 'POST', headers: { origin }, body })).status, 400)
    }
    assert.equal(await closed, 1)
    assert.equal(JSON.parse(await readFile(path.join(drop.folder, 'handoff-attempt-01', 'parent.json'))).status, 'UNKNOWN')
    const dup = await packet('DUP'), duplicateRoles = run(dup)
    const duplicateClosed = new Promise(resolve => duplicateRoles.once('close', resolve))
    for await (const line of createInterface({ input: duplicateRoles.stdout })) {
      const record = JSON.parse(line); if (!record.url) continue
      const origin = new URL(record.url).origin
      const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
      assert.equal((await fetch(record.url, { method: 'POST', headers: { origin }, body })).status, record.role === 'parent' ? 200 : 400)
    }
    assert.equal(await duplicateClosed, 1)

    for (const stage of ['before-write', 'missing-before-write', 'before-read', 'missing-before-read',
      'plan-before-write', 'missing-plan-before-write', 'plan-before-read', 'missing-plan-before-read']) {
      const beforeWrite = stage.endsWith('before-write'), missing = stage.startsWith('missing')
      const isPlan = stage.includes('plan-')
      const afterMutation = beforeWrite ? '' : `${missing ? 'delete' : 'change'}${isPlan ? '-plan' : ''}`
      const p = await packet(`HELPER-${stage}`, false, 60000, afterMutation)
      const child = run(p), closed = new Promise(resolve => child.once('close', resolve)), outcomes = []
      for await (const line of createInterface({ input: child.stdout })) {
        const record = JSON.parse(line)
        if (!record.url) { outcomes.push(record.status); continue }
        assert.equal(record.role, 'parent')
        if (beforeWrite) {
          const target = path.join(p.folder, isPlan ? 'handoff-plan.json' : 'keychain-helper')
          if (missing) await rm(target)
          else await writeFile(target, isPlan ? 'changed' : '#!/bin/sh\ntouch "$0.write-dispatched"\nexit 1\n', { mode: 0o700 })
        }
        const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
        assert.equal((await fetch(record.url, { method: 'POST', headers: { origin: new URL(record.url).origin }, body })).status, 400)
      }
      assert.equal(await closed, 1)
      assert.deepEqual(outcomes, [beforeWrite ? 'BLOCK' : 'UNKNOWN'])
      const entries = await readdir(p.folder)
      assert(!entries.includes('keychain-helper.write-dispatched'))
      assert(!entries.includes('keychain-helper.read-dispatched'))
      assert.equal(entries.filter(name => name.startsWith('keychain-helper.') && !name.endsWith('-dispatched')).length,
        beforeWrite ? 0 : 1)
      const receipt = JSON.parse(await readFile(path.join(p.folder, 'handoff-attempt-01', 'parent.json')))
      assert.equal(receipt.status, beforeWrite ? 'BLOCK' : 'UNKNOWN')
    }

    const swap = await packet('PACKET-SWAP'), replacementPacket = path.join(dir, 'SWAP-COPY')
    const originalPacket = path.join(dir, 'SWAP-ORIGINAL')
    await cp(swap.folder, replacementPacket, { recursive: true })
    const swapChild = run(swap), swapClosed = new Promise(resolve => swapChild.once('close', resolve)), swapOutcomes = []
    for await (const line of createInterface({ input: swapChild.stdout })) {
      const record = JSON.parse(line)
      if (!record.url) { swapOutcomes.push(record.status); continue }
      await rename(swap.folder, originalPacket); await rename(replacementPacket, swap.folder)
      const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
      assert.equal((await fetch(record.url, { method: 'POST', headers: { origin: new URL(record.url).origin }, body })).status, 400)
    }
    assert.equal(await swapClosed, 1)
    assert.deepEqual(swapOutcomes, ['BLOCK'])
    assert.equal((await readdir(swap.folder)).filter(name => name.startsWith('keychain-helper.')).length, 0)
    assert.equal((await readdir(originalPacket)).filter(name => name.startsWith('keychain-helper.')).length, 0)

    for (const changed of ['helper', 'plan']) {
      const p = await packet(`DURING-READ-${changed}`, false, 60000, '', changed)
      const child = run(p), closed = new Promise(resolve => child.once('close', resolve)), outcomes = []
      for await (const line of createInterface({ input: child.stdout })) {
        const record = JSON.parse(line)
        if (!record.url) { outcomes.push(record.status); continue }
        assert.equal(record.role, 'parent')
        const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
        assert.equal((await fetch(record.url, { method: 'POST', headers: { origin: new URL(record.url).origin }, body })).status, 400)
      }
      assert.equal(await closed, 1)
      assert.deepEqual(outcomes, ['UNKNOWN'])
      assert.equal(JSON.parse(await readFile(path.join(p.folder, 'handoff-attempt-01', 'parent.json'))).status, 'UNKNOWN')
    }

    for (const scenario of ['revoke-open', 'revoke-between', 'modified', 'deleted']) {
      const p = await packet(`APPROVAL-${scenario}`), child = run(p), closed = new Promise(resolve => child.once('close', resolve))
      const outcomes = []
      for await (const line of createInterface({ input: child.stdout })) {
        const record = JSON.parse(line)
        if (!record.url) { outcomes.push(record.status); continue }
        const isChangePoint = scenario !== 'revoke-between' || record.role === 'reader'
        if (isChangePoint) {
          const file = path.join(p.folder, 'handoff-approval.json')
          if (scenario === 'deleted') await rm(file)
          else {
            const changedApproval = JSON.parse(p.approval)
            if (scenario === 'modified') changedApproval.decision += ' modified'
            else changedApproval.revoked = true
            await writeFile(file, JSON.stringify(changedApproval))
          }
        }
        const origin = new URL(record.url).origin
        const body = new URLSearchParams({ accessKeyId: (record.role === 'parent' ? 'a' : 'c').repeat(32),
          secretAccessKey: (record.role === 'parent' ? 'b' : 'd').repeat(64) })
        assert.equal((await fetch(record.url, { method: 'POST', headers: { origin }, body })).status,
          isChangePoint ? 400 : 200)
      }
      assert.equal(await closed, 1)
      assert(!outcomes.includes('PASS_LOCAL_HANDOFF'))
      assert.equal(outcomes.at(-1), scenario === 'revoke-between' ? 'UNKNOWN' : 'BLOCK')
      const written = (await readdir(p.folder)).filter(name => name.startsWith('keychain-helper.'))
      assert.equal(written.length, scenario === 'revoke-between' ? 1 : 0)
    }
    const expired = await packet('EXPIRED', false, 1200), expiring = run(expired)
    const expiryClosed = new Promise(resolve => expiring.once('close', resolve))
    const expiryOutcomes = []
    for await (const line of createInterface({ input: expiring.stdout })) {
      const record = JSON.parse(line); if (!record.url) expiryOutcomes.push(record.status)
    }
    assert.equal(await expiryClosed, 1)
    assert.deepEqual(expiryOutcomes, ['BLOCK'])
    assert.equal((await readdir(expired.folder)).filter(name => name.startsWith('keychain-helper.')).length, 0)

    const partial = await packet('PARTIAL-EXPIRED', false, 3500), partialChild = run(partial)
    const partialClosed = new Promise(resolve => partialChild.once('close', resolve)), partialOutcomes = [], partialRoles = []
    for await (const line of createInterface({ input: partialChild.stdout })) {
      const record = JSON.parse(line)
      if (!record.url) { partialOutcomes.push(record.status); continue }
      partialRoles.push(record.role)
      if (record.role !== 'parent') continue
      const body = new URLSearchParams({ accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) })
      assert.equal((await fetch(record.url, { method: 'POST', headers: { origin: new URL(record.url).origin }, body })).status, 200)
    }
    assert.equal(await partialClosed, 1)
    assert.deepEqual(partialRoles, ['parent', 'reader'])
    assert.deepEqual(partialOutcomes, ['UNKNOWN'])
    assert.equal((await readdir(partial.folder)).filter(name => name.startsWith('keychain-helper.')).length, 1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
