import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyFamilyPhotoHandoffEvidence } from './family-photo-handoff-evidence.mjs'

const scripts = path.dirname(fileURLToPath(import.meta.url))
const sha = value => createHash('sha256').update(value).digest('hex')
const pattern = /^[a-f0-9]{64}$/
const maxApprovalMs = 7 * 24 * 60 * 60 * 1000
const [mode, packetPath, expectedPlan, expectedApproval, ...extra] = process.argv.slice(2)
let possiblePartial = false
try {
  assert(extra.length === 0 && path.isAbsolute(packetPath ?? '') && pattern.test(expectedPlan ?? ''))
  assert(mode === '--inspect' && expectedApproval === undefined || mode === '--serve' && pattern.test(expectedApproval ?? ''))
  const root = await realpath(packetPath)
  const packetStat = await lstat(root)
  assert(packetStat.isDirectory() && packetStat.uid === process.getuid() && (packetStat.mode & 0o077) === 0)
  const bytes = await readFile(path.join(root, 'handoff-plan.json'))
  assert.equal(sha(bytes), expectedPlan)
  const plan = JSON.parse(bytes)
  assert.equal(plan.packetPath, root, 'BLOCK: copied or moved packet')
  const identity = await lstat(root, { bigint: true })
  assert.deepEqual(plan.packetIdentity, { device: identity.dev.toString(), inode: identity.ino.toString() },
    'BLOCK: packet directory replaced')
  assert.deepEqual(plan.roles, ['parent', 'reader'])
  assert.deepEqual(plan.permissions, ['Object Read & Write', 'Object Read only'])
  assert([24, 168].includes(plan.maxLifetimeHours), 'BLOCK: unreviewed credential lifetime')
  assert.equal(plan.maxHandoffMinutes, 30)
  assert.equal(plan.s3Requests, 0)
  assert(pattern.test(plan.compilerSha256 ?? ''))
  assert(typeof plan.compilerPath === 'string' && path.isAbsolute(plan.compilerPath) &&
    (plan.compilerPath.startsWith('/Library/Developer/') || plan.compilerPath.startsWith('/Applications/')))
  const sources = { 'family-photo-keychain-handoff.mjs': path.join(scripts, 'family-photo-keychain-handoff.mjs'),
    'family-photo-keychain-plan.mjs': path.join(scripts, 'family-photo-keychain-plan.mjs'),
    'family-photo-keychain-form.mjs': path.join(scripts, 'family-photo-keychain-form.mjs'),
    'family-photo-keychain-scope.mjs': path.join(scripts, 'family-photo-keychain-scope.mjs'),
    'family-photo-handoff-evidence.mjs': path.join(scripts, 'family-photo-handoff-evidence.mjs'),
    'run-contract.mjs': path.join(scripts, 'run-contract.mjs'),
    'travel-memory-family-photo-keychain.swift': path.join(scripts, 'travel-memory-family-photo-keychain.swift'),
    'keychain-helper': path.join(root, 'keychain-helper') }
  for (const [name, file] of Object.entries(sources)) {
    assert(pattern.test(plan.files[name] ?? '') && sha(await readFile(file)) === plan.files[name])
  }
  const verifyDispatchIntegrity = async () => {
    assert.equal(await realpath(root), root, 'BLOCK: packet path changed')
    const current = await lstat(root, { bigint: true })
    assert(current.isDirectory() && current.uid === BigInt(process.getuid()) && (current.mode & 0o077n) === 0n)
    assert.deepEqual({ device: current.dev.toString(), inode: current.ino.toString() }, plan.packetIdentity,
      'BLOCK: packet directory changed')
    assert.equal(sha(await readFile(path.join(root, 'handoff-plan.json'))), expectedPlan, 'BLOCK: plan changed')
    assert.equal(sha(await readFile(sources['keychain-helper'])), plan.files['keychain-helper'],
      'BLOCK: Keychain helper changed')
  }
  const verifyPreparation = () => verifyFamilyPhotoHandoffEvidence(path.resolve(scripts, '../..'), plan.preparation, plan.scope)
  await verifyPreparation()
  const { validateHandoffScope, handoffScopeFingerprint } = await import('./family-photo-keychain-scope.mjs')
  const scope = validateHandoffScope(plan.scope)
  const scopeFingerprint = handoffScopeFingerprint(scope)
  if (mode === '--inspect') {
    console.log(JSON.stringify({ status: 'PASS_OFFLINE', planSha256: expectedPlan }))
  } else {
    const { makeHandoff } = await import('./family-photo-keychain-form.mjs')
    let handoffStop = Number.POSITIVE_INFINITY
    const authorize = async () => {
      const approvalBytes = await readFile(path.join(root, 'handoff-approval.json'))
      assert.equal(sha(approvalBytes), expectedApproval, 'BLOCK: approval changed')
      const approval = JSON.parse(approvalBytes)
      assert(approval.action === 'r2-credential-handoff' && approval.planSha256 === expectedPlan &&
        approval.revoked === false && approval.maxAttempts === 1 && approval.decision?.includes(expectedPlan))
      const start = Date.parse(approval.validFrom), stop = Date.parse(approval.validUntil)
      assert(Number.isFinite(start) && Number.isFinite(stop) && start <= Date.now() &&
        stop - start <= maxApprovalMs && Date.now() < stop && Date.now() < handoffStop,
      'BLOCK: authorization expired')
      return { stop }
    }
    const { stop } = await authorize()
    const attempt = path.join(root, 'handoff-attempt-01')
    await mkdir(attempt, { mode: 0o700 })
    handoffStop = Math.min(stop, Date.now() + plan.maxHandoffMinutes * 60 * 1000)
    let parentDigest
    for (const role of plan.roles) {
      await verifyPreparation()
      await authorize()
      let saved = false, writeStarted = false, savedIdentityDigest
      const { server, route } = makeHandoff({ timeoutMs: Math.max(1, handoffStop - Date.now()), async save(value) {
        await authorize()
        const identity = sha(value.accessKeyId)
        if (role === 'reader') assert.notEqual(identity, parentDigest, 'BLOCK: credentials must differ')
        const input = Buffer.from(JSON.stringify(value))
        try {
          await verifyPreparation()
          await verifyDispatchIntegrity()
          await authorize()
          writeStarted = true
          possiblePartial = true
          const child = spawn(path.join(root, 'keychain-helper'), ['write', role, scope.caseId, scope.keychainAccount, scopeFingerprint],
            { env: {}, stdio: ['pipe', 'ignore', 'ignore'] })
          const timer = setTimeout(() => child.kill('SIGTERM'), Math.min(120000, Math.max(1, handoffStop - Date.now())))
          try {
            child.stdin.on('error', () => {})
            child.stdin.end(input)
            const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
            assert.equal(code, 0, 'BLOCK: Keychain handoff')
            await authorize()
            await verifyDispatchIntegrity()
            await authorize()
            const output = await new Promise((resolve, reject) => {
              const reader = execFile(path.join(root, 'keychain-helper'),
                ['read', role, scope.caseId, scope.keychainAccount, scopeFingerprint],
                { env: {}, encoding: 'buffer', maxBuffer: 1024, timeout: Math.min(120000, Math.max(1, handoffStop - Date.now())) },
                (error, stdout) => {
                  if (error) { stdout?.fill(0); reject(error) } else resolve(stdout)
                })
              reader.stdin.on('error', () => {})
              reader.stdin.end()
            })
            try {
              const restored = JSON.parse(output)
              assert.deepEqual(Object.keys(restored).sort(), ['accessKeyId', 'secretAccessKey'])
              assert.equal(sha(restored.accessKeyId), identity)
              assert.equal(sha(restored.secretAccessKey), sha(value.secretAccessKey))
            } finally { output.fill(0) }
            await verifyDispatchIntegrity()
            await authorize()
            if (role === 'parent') parentDigest = identity
            savedIdentityDigest = identity
            saved = true
          } finally { clearTimeout(timer) }
        } finally { input.fill(0) }
      } })
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
      console.log(JSON.stringify({ role, url: `http://127.0.0.1:${server.address().port}${route}` }))
      await new Promise(resolve => server.once('close', resolve))
      await writeFile(path.join(attempt, `${role}.json`), JSON.stringify({ status: saved ? 'PASS_LOCAL_HANDOFF' : writeStarted ? 'UNKNOWN' : 'BLOCK',
        role, planSha256: expectedPlan, scopeFingerprint, ...(saved ? { accessKeyIdSha256: savedIdentityDigest } : {}),
        providerStatus: 'UNKNOWN' }) + '\n', { flag: 'wx', mode: 0o600 })
      assert(saved, 'BLOCK: handoff incomplete')
    }
    await verifyDispatchIntegrity()
    await authorize()
    console.log(JSON.stringify({ status: 'PASS_LOCAL_HANDOFF', productionS3Requests: 0 }))
  }
} catch {
  console.log(JSON.stringify({ status: possiblePartial ? 'UNKNOWN' : 'BLOCK', code: 'LOCAL_HANDOFF_NOT_COMPLETED', productionS3Requests: 0 }))
  process.exitCode = 1
}
