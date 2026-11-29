import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = path.dirname(fileURLToPath(import.meta.url))
const sha = value => createHash('sha256').update(value).digest('hex')
const pattern = /^[a-f0-9]{64}$/
const [mode, packetPath, expectedPlan, expectedApproval, ...extra] = process.argv.slice(2)
try {
  assert(extra.length === 0 && path.isAbsolute(packetPath ?? '') && pattern.test(expectedPlan ?? ''))
  assert(mode === '--inspect' && expectedApproval === undefined || mode === '--serve' && pattern.test(expectedApproval ?? ''))
  const root = await realpath(packetPath)
  const packetStat = await lstat(root)
  assert(packetStat.isDirectory() && packetStat.uid === process.getuid() && (packetStat.mode & 0o077) === 0)
  const bytes = await readFile(path.join(root, 'handoff-plan.json'))
  assert.equal(sha(bytes), expectedPlan)
  const plan = JSON.parse(bytes)
  assert.deepEqual(plan.roles, ['parent', 'reader'])
  assert.deepEqual(plan.permissions, ['Object Read & Write', 'Object Read only'])
  assert.equal(plan.maxLifetimeHours, 24)
  assert.equal(plan.maxHandoffMinutes, 30)
  assert.equal(plan.s3Requests, 0)
  const sources = { 'family-photo-keychain-handoff.mjs': path.join(scripts, 'family-photo-keychain-handoff.mjs'),
    'family-photo-keychain-form.mjs': path.join(scripts, 'family-photo-keychain-form.mjs'),
    'family-photo-keychain-scope.mjs': path.join(scripts, 'family-photo-keychain-scope.mjs'),
    'travel-memory-family-photo-keychain.swift': path.join(scripts, 'travel-memory-family-photo-keychain.swift'),
    'keychain-helper': path.join(root, 'keychain-helper') }
  for (const [name, file] of Object.entries(sources)) {
    assert(pattern.test(plan.files[name] ?? '') && sha(await readFile(file)) === plan.files[name])
  }
  const { validateHandoffScope, handoffScopeFingerprint } = await import('./family-photo-keychain-scope.mjs')
  const scope = validateHandoffScope(plan.scope)
  const scopeFingerprint = handoffScopeFingerprint(scope)
  if (mode === '--inspect') {
    console.log(JSON.stringify({ status: 'PASS_OFFLINE', planSha256: expectedPlan }))
  } else {
    const { makeHandoff } = await import('./family-photo-keychain-form.mjs')
    const approvalBytes = await readFile(path.join(root, 'handoff-approval.json'))
    assert.equal(sha(approvalBytes), expectedApproval)
    const approval = JSON.parse(approvalBytes)
    assert(approval.action === 'r2-credential-handoff' && approval.planSha256 === expectedPlan &&
      approval.revoked === false && approval.maxAttempts === 1 && approval.decision?.includes(expectedPlan))
    const start = Date.parse(approval.validFrom), stop = Date.parse(approval.validUntil)
    const authorize = () => assert(Number.isFinite(start) && Number.isFinite(stop) && start <= Date.now() &&
      stop - start <= 1800000 && Date.now() < stop, 'BLOCK: authorization expired')
    authorize()
    const attempt = path.join(root, 'handoff-attempt-01')
    await mkdir(attempt, { mode: 0o700 })
    for (const role of plan.roles) {
      authorize()
      let saved = false
      const { server, route } = makeHandoff({ timeoutMs: Math.max(1, stop - Date.now()), async save(value) {
        authorize()
        const input = Buffer.from(JSON.stringify(value))
        try {
          const child = spawn(path.join(root, 'keychain-helper'), ['write', role, scope.caseId, scope.keychainAccount, scopeFingerprint],
            { env: {}, stdio: ['pipe', 'ignore', 'ignore'] })
          const timer = setTimeout(() => child.kill('SIGTERM'), Math.min(120000, Math.max(1, stop - Date.now())))
          try {
            child.stdin.on('error', () => {})
            child.stdin.end(input)
            const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
            assert.equal(code, 0, 'BLOCK: Keychain handoff')
            authorize()
            saved = true
          } finally { clearTimeout(timer) }
        } finally { input.fill(0) }
      } })
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
      console.log(JSON.stringify({ role, url: `http://127.0.0.1:${server.address().port}${route}` }))
      await new Promise(resolve => server.once('close', resolve))
      await writeFile(path.join(attempt, `${role}.json`), JSON.stringify({ status: saved ? 'PASS_LOCAL_HANDOFF' : 'BLOCK', role }) + '\n', { flag: 'wx', mode: 0o600 })
      assert(saved, 'BLOCK: handoff incomplete')
    }
    console.log(JSON.stringify({ status: 'PASS_LOCAL_HANDOFF', productionS3Requests: 0 }))
  }
} catch {
  console.log(JSON.stringify({ status: 'BLOCK', code: 'LOCAL_HANDOFF_NOT_COMPLETED', productionS3Requests: 0 }))
  process.exitCode = 1
}
