import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyFamilyPhotoHandoffEvidence } from './family-photo-handoff-evidence.mjs'
import { fixtureHandoffEvidence, initHandoffFixtureRepo } from './fixtures/family-photo-handoff-evidence.mjs'
import { loginUrl, makePayloadLoginHandoff } from './payload-photo-login-handoff.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const scope = { caseId: 'TA-MEM-REAL-001', accountId: '1'.repeat(32), bucket: 'fixture-a-bucket' }

async function setup(t) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'photo-evidence-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  initHandoffFixtureRepo(root)
  const directory = path.join(root, '.travel-media-staging', 'packet')
  return { root, directory, preparation: await fixtureHandoffEvidence(root, directory) }
}

test('Payload inspect requires the complete preparation and passing CI for the checked out commit', async t => {
  const { root, directory, preparation } = await setup(t)
  const scripts = path.join(root, 'src/scripts')
  await mkdir(scripts, { recursive: true })
  for (const name of ['travel-memory-family-photo-reconcile.mjs', 'travel-memory-family-photo-before-image.mjs',
    'travel-memory-family-photo-writer.mjs', 'travel-memory-review.mjs', 'travel-memory-media-registry.ts', 'travel-memory-source-v2.ts']) {
    await cp(path.join(here, name), path.join(scripts, name))
  }
  await mkdir(path.join(root, 'src/payload'), { recursive: true })
  await cp(path.join(here, '../payload/family-media.ts'), path.join(root, 'src/payload/family-media.ts'))
  await symlink(path.resolve(here, '../../node_modules'), path.join(root, 'node_modules'))
  const files = {}
  for (const name of ['payload-photo-handoff-local.mjs', 'payload-photo-login-handoff.mjs',
    'family-photo-handoff-evidence.mjs', 'run-contract.mjs']) {
    await cp(path.join(here, name), path.join(scripts, name))
    files[name] = sha(await readFile(path.join(scripts, name)))
  }
  for (const name of ['payload-handoff-keychain.swift', 'payload-handoff-keychain']) {
    await writeFile(path.join(directory, name), 'synthetic helper')
    files[name] = sha('synthetic helper')
  }
  const payload = { packetPath: directory, case: scope.caseId, loginUrl, maxProductionPosts: 2, files, preparation, scope }
  const inspect = async plan => {
    const bytes = JSON.stringify(plan)
    await writeFile(path.join(directory, 'payload-handoff-local-plan.json'), bytes)
    return spawnSync(process.execPath, [path.join(scripts, 'payload-photo-handoff-local.mjs'),
      '--inspect', directory, sha(bytes)], { encoding: 'utf8', timeout: 10000 })
  }
  assert.equal((await inspect(payload)).status, 0)
  for (const changed of [undefined, { ...preparation, inputs: {} }, { ...preparation, commit: 'a'.repeat(40) }]) {
    assert.equal((await inspect({ ...payload, preparation: changed })).status, 1)
  }
  const ciPath = path.join(root, preparation.ci.path)
  const wrongCI = JSON.stringify({ ...JSON.parse(await readFile(ciPath)), head_sha: 'a'.repeat(40) })
  await writeFile(ciPath, wrongCI)
  assert.equal((await inspect({ ...payload, preparation: { ...preparation,
    ci: { ...preparation.ci, sha256: sha(wrongCI) } } })).status, 1)
})

test('Payload refuses the next login or Keychain save if evidence changes after form admission', async t => {
  for (const driftAfter of [0, 1, 2]) {
    const { root, preparation } = await setup(t)
    const authorize = () => verifyFamilyPhotoHandoffEvidence(root, preparation, scope)
    const drift = () => writeFile(path.join(root, preparation.reconciliation.path), '{}')
    await authorize()
    if (driftAfter === 0) await drift()
    let posts = 0
    const handoff = makePayloadLoginHandoff({
      authorize, signal: new AbortController().signal,
      async fetcher() {
        const id = ++posts
        if (posts === driftAfter) await drift()
        const exp = Math.ceil(Date.now() / 1000) + 7200
        const claims = Buffer.from(JSON.stringify({ id, collection: 'users', exp })).toString('base64url')
        return Response.json({ token: `fixture.${claims}.fixture`, user: { id, role: id === 1 ? 'admin' : 'family' }, exp })
      },
      saveSessions() { assert.fail('Keychain save must be blocked') },
    })
    await assert.rejects(handoff({ admin: { email: 'admin@example.test', password: 'fixture' },
      family: { email: 'family@example.test', password: 'fixture' } }), /Payload handoff failed/)
    assert.equal(posts, driftAfter)
  }
})

test('handoff rejects other cases, different rosters, blocked reviews and unknown observations', async t => {
  for (const scenario of ['case', 'roster', 'blocked', 'unknown', 'receipt']) {
    const { root, preparation } = await setup(t)
    const put = async (ref, data) => {
      const bytes = JSON.stringify(data)
      await writeFile(path.join(root, ref.path), bytes)
      ref.sha256 = sha(bytes)
    }
    const read = async ref => JSON.parse(await readFile(path.join(root, ref.path)))
    if (scenario === 'case' || scenario === 'roster') {
      const plan = await read(preparation.reconciliationPlan)
      if (scenario === 'case') plan.case = 'OTHER'
      else {
        const other = JSON.parse(await readFile(plan.prepared))
        other.entries[0].assetId = 'sha256:' + '2'.repeat(64)
        const bytes = JSON.stringify(other)
        await writeFile(plan.prepared, bytes)
        plan.files.find(item => item.file === plan.prepared).hash = sha(bytes)
      }
      await put(preparation.reconciliationPlan, plan)
      const receipt = await read(preparation.reconciliation)
      receipt.planSha256 = preparation.reconciliationPlan.sha256
      await put(preparation.reconciliation, receipt)
    } else if (scenario === 'blocked') {
      const review = await read(preparation.inputs['review.json'])
      review.status = 'BLOCK'
      await put(preparation.inputs['review.json'], review)
    } else if (scenario === 'unknown') {
      const before = await read(preparation.inputs['before.json'])
      before.objects.entries[0].objects[0].state = 'UNKNOWN'
      await put(preparation.inputs['before.json'], before)
    } else {
      const receipt = await read(preparation.reconciliation)
      receipt.status = 'UNKNOWN'
      await put(preparation.reconciliation, receipt)
    }
    await assert.rejects(verifyFamilyPhotoHandoffEvidence(root, preparation, scope), undefined, scenario)
  }
})

test('reconciliation evidence can be copied to a new checkout without changing its recorded plan', async t => {
  const { root, preparation } = await setup(t)
  const planPath = path.join(root, preparation.reconciliationPlan.path)
  const receiptPath = path.join(root, preparation.reconciliation.path)
  const plan = JSON.parse(await readFile(planPath))
  const previous = '/private/tmp/previous-photo-checkout'
  for (const key of ['prepared', 'registry']) {
    const prior = plan[key]
    const recorded = path.join(previous, path.relative(root, prior))
    plan.files.find(item => item.file === prior).file = recorded
    plan[key] = recorded
  }
  plan.checkout = previous
  const planBytes = JSON.stringify(plan)
  await writeFile(planPath, planBytes)
  preparation.reconciliationPlan.sha256 = sha(planBytes)
  const receipt = JSON.parse(await readFile(receiptPath))
  receipt.planSha256 = preparation.reconciliationPlan.sha256
  const receiptBytes = JSON.stringify(receipt)
  await writeFile(receiptPath, receiptBytes)
  preparation.reconciliation.sha256 = sha(receiptBytes)
  await verifyFamilyPhotoHandoffEvidence(root, preparation, scope)
  const copied = path.join(root, path.relative(previous, plan.prepared))
  await writeFile(copied, '{}')
  await assert.rejects(verifyFamilyPhotoHandoffEvidence(root, preparation, scope), /reconciliation input changed/)
})
