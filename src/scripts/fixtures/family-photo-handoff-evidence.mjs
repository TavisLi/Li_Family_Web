import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { handoffInputNames } from '../family-photo-handoff-evidence.mjs'

export const fixtureGit = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

export function initHandoffFixtureRepo(root) {
  fixtureGit(root, 'init', '-q')
  fixtureGit(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgSign=false',
    'commit', '-q', '--allow-empty', '-m', 'fixture')
}

export async function fixtureHandoffEvidence(root, directory, writeInputs = true) {
  const commit = fixtureGit(root, 'rev-parse', 'HEAD')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const put = async (name, content) => {
    const file = path.join(directory, name)
    if (content !== undefined) await writeFile(file, JSON.stringify(content), { mode: 0o600 })
    return { path: path.relative(root, file), sha256: createHash('sha256').update(await readFile(file)).digest('hex') }
  }
  const ci = await put('ci-receipt.json', { path: '.github/workflows/ci.yml', id: 42,
    status: 'completed', conclusion: 'success', head_sha: commit })
  const reconciliationPlan = await put('reconciliation-plan.json', { fixture: 'reconciliation' })
  const reconciliation = await put('reconciliation-receipt.json', { status: 'PASS', rollback: 'CONFIRMED', planSha256: reconciliationPlan.sha256 })
  const inputs = Object.fromEntries(await Promise.all(handoffInputNames.map(async name =>
    [name, await put(name, writeInputs ? { fixture: name } : undefined)])))
  return { commit, ci, reconciliationPlan, reconciliation, inputs }
}
