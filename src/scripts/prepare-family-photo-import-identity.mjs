import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { validateHandoffScope } from './family-photo-keychain-scope.mjs'
import { verifyFamilyPhotoHandoffEvidence } from './family-photo-handoff-evidence.mjs'

const [directory, rosterFile, expectedRoster, adminId, familyId, ...extra] = process.argv.slice(2)
const root = process.cwd()
const day = 24 * 60 * 60 * 1000
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const hex = /^[a-f0-9]{64}$/
const name = 'prepare-family-photo-import-identity'
let keychainWriteStarted = false
try {
  assert(!extra.length && path.isAbsolute(directory ?? '') && path.isAbsolute(rosterFile ?? '') &&
    hex.test(expectedRoster ?? '') && /^[1-9][0-9]*$/.test(adminId ?? '') && /^[1-9][0-9]*$/.test(familyId ?? '') &&
    Number.isSafeInteger(Number(adminId)) && Number.isSafeInteger(Number(familyId)) && adminId !== familyId)
  assert.match(path.relative(root, directory), /^\.travel-media-staging\/[A-Za-z0-9_-]+$/)
  assert.equal(await realpath(directory), directory)
  const stat = await lstat(directory, { bigint: true })
  assert(stat.isDirectory() && stat.uid === BigInt(process.getuid()) && (stat.mode & 0o077n) === 0n)
  const at = file => path.join(directory, file)
  const plan = JSON.parse(await readFile(at('handoff-plan.json')))
  assert.equal(plan.packetPath, directory)
  assert.deepEqual(plan.packetIdentity, { device: String(stat.dev), inode: String(stat.ino) })
  const scope = validateHandoffScope(plan.scope)
  await verifyFamilyPhotoHandoffEvidence(root, plan.preparation, scope)
  const helper = at('keychain-helper')
  assert.equal(await realpath(helper), helper)
  assert.equal(sha(await readFile(helper)), plan.files['keychain-helper'])
  const stagedRoster = await realpath(rosterFile)
  assert.equal(stagedRoster, rosterFile)
  assert(stagedRoster.startsWith(root + '/.travel-media-staging/'))
  const roster = JSON.parse(await readFile(stagedRoster))
  assert.equal(roster.caseId, scope.caseId)
  assert.equal(sha(JSON.stringify(roster.entries)), expectedRoster)
  const keys = roster.entries.map(entry => {
    assert.match(entry.assetId, /^sha256:[a-f0-9]{64}$/)
    return entry.assetId.slice(7)
  })
  const assetKeys = new Set(keys)
  const prepared = JSON.parse(await readFile(at('prepared.json')))
  const registry = JSON.parse(await readFile(at('registry.json')))
  const batch = JSON.parse(await readFile(at('review.json')))
  const pending = new Set(registry.assets.filter(asset =>
    !asset.locators.some(locator => locator.environment === 'production' && locator.verified))
    .map(asset => asset.assetId))
  assert(keys.length > 0 && assetKeys.size === keys.length && keys.length <= 842 && pending.size === keys.length)
  assert(roster.entries.every(entry => pending.has(entry.assetId)))
  assert.deepEqual(roster.entries, prepared.entries.filter(entry => pending.has(entry.assetId)))
  assert(batch.plan.entries.every(entry => assetKeys.has(entry.assetId.slice(7))))
  const secrets = { admin: randomBytes(32).toString('base64url'), family: randomBytes(32).toString('base64url') }
  const startsAt = Date.now()
  const expiresAt = startsAt + 7 * day
  const grant = {
    startsAt, expiresAt, admin: { id: Number(adminId), digest: sha(secrets.admin) },
    family: { id: Number(familyId), digest: sha(secrets.family) }, assetKeys: keys,
  }
  const bytes = JSON.stringify(grant)
  const payloadGrantSha256 = sha(bytes)
  // Reserve a unique output before storing anything. The server configuration contains hashes only.
  await writeFile(at('payload-import-grant.json'), bytes, { mode: 0o600, flag: 'wx' })
  const input = Buffer.from(JSON.stringify(secrets))
  try {
    keychainWriteStarted = true
    execFileSync(helper, ['write-pair', 'import', scope.caseId, scope.keychainAccount, payloadGrantSha256],
      { input, env: {}, stdio: ['pipe', 'ignore', 'ignore'], timeout: 20000 })
  } finally { input.fill(0) }
  for (const role of ['admin', 'family']) {
    const stored = execFileSync(helper, ['read', role, scope.caseId, scope.keychainAccount, payloadGrantSha256],
      { env: {}, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000, maxBuffer: 512 })
    try { assert.equal(sha(JSON.parse(stored).session), grant[role].digest) } finally { stored.fill(0) }
  }
  const evidence = { status: 'PASS_LOCAL_HANDOFF', payloadGrantSha256, rosterSha256: expectedRoster,
    admin: { ...grant.admin, expiresAt: new Date(expiresAt).toISOString() },
    family: { ...grant.family, expiresAt: new Date(expiresAt).toISOString() } }
  await writeFile(at('payload-import-grant-receipt.json'), JSON.stringify(evidence) + '\n', { mode: 0o600, flag: 'wx' })
  await writeFile(at('payload-handoff-local-plan.json'), JSON.stringify({
    case: scope.caseId, scope, preparation: plan.preparation, payloadGrantSha256,
  }) + '\n', { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify({ status: evidence.status, assets: keys.length, payloadGrantSha256, expiresAt: evidence.admin.expiresAt }))
} catch {
  console.error(JSON.stringify({ status: keychainWriteStarted ? 'UNKNOWN' : 'BLOCK', tool: name }))
  process.exitCode = 1
}
