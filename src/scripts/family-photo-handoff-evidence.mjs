import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { verifyEvidenceFiles } from './run-contract.mjs'

const git = promisify(execFile)
export const handoffInputNames = [
  'case.json', 'limits.json', 'review.json', 'prepared.json', 'registry.json', 'source.md',
  'original-index.json', 'select-tls-policy.json', 'ca-review.json', 'server-root.crt', 'before.json',
]

export async function verifyFamilyPhotoHandoffEvidence(root, preparation) {
  assert(preparation && /^[a-f0-9]{40}$/.test(preparation.commit), 'BLOCK: missing reviewed commit')
  assert.deepEqual(Object.keys(preparation.inputs ?? {}).sort(), [...handoffInputNames].sort(),
    'BLOCK: incomplete handoff evidence')
  const realRoot = await realpath(root)
  const gitOptions = { cwd: realRoot, timeout: 5000, maxBuffer: 1024 }
  const { stdout } = await git('git', ['rev-parse', 'HEAD'], gitOptions)
  assert.equal(stdout.trim(), preparation.commit, 'BLOCK: reviewed commit changed')
  await git('git', ['diff', '--quiet', 'HEAD', '--'], gitOptions)
    .catch(() => assert.fail('BLOCK: tracked checkout differs from reviewed commit'))
  const { ci: ciFile, reconciliationPlan, reconciliation: receiptFile, inputs } = preparation
  const files = [ciFile, reconciliationPlan, receiptFile, ...Object.values(inputs)]
  for (const item of files) {
    assert(typeof item?.path === 'string' && item.path.startsWith('.travel-media-staging/') &&
      path.normalize(item.path) === item.path && !item.path.split('/').includes('..'), 'BLOCK: invalid handoff evidence path')
  }
  await verifyEvidenceFiles(files, realRoot)
  const readJson = async ({ path: file, sha256 }) => {
    const bytes = await readFile(path.join(realRoot, file))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, 'BLOCK: evidence bytes changed before parsing')
    return JSON.parse(bytes)
  }
  const ci = await readJson(ciFile)
  assert(ci.path === '.github/workflows/ci.yml' && ci.status === 'completed' && ci.conclusion === 'success' &&
    ci.head_sha === preparation.commit && Number.isSafeInteger(ci.id) && ci.id > 0, 'BLOCK: CI did not pass for reviewed commit')
  const receipt = await readJson(receiptFile)
  assert(receipt.status === 'PASS' && receipt.rollback === 'CONFIRMED' && receipt.planSha256 === reconciliationPlan.sha256,
    'BLOCK: reconciliation did not pass for the bound plan')
}
