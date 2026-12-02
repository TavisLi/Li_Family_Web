import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyFamilyPhotoHandoffEvidence } from './family-photo-handoff-evidence.mjs'
import { fixtureHandoffEvidence, initHandoffFixtureRepo } from './fixtures/family-photo-handoff-evidence.mjs'
import { loginUrl, makePayloadLoginHandoff } from './payload-photo-login-handoff.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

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
  const payload = { packetPath: directory, loginUrl, maxProductionPosts: 2, files, preparation }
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
    const authorize = () => verifyFamilyPhotoHandoffEvidence(root, preparation)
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
