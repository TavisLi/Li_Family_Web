import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

// Provider permissions still need independent verification; this validates only the sealed scope.
export function validateHandoffScope(scope) {
  assert(scope && typeof scope === 'object' && !Array.isArray(scope))
  assert.deepEqual(Object.keys(scope).sort(), ['accountId', 'bucket', 'caseId', 'keychainAccount'])
  assert(Object.values(scope).every(value => typeof value === 'string'))
  assert(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(scope.caseId))
  assert(/^[a-f0-9]{32}$/.test(scope.accountId))
  assert(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(scope.bucket) && !scope.bucket.includes('..'))
  assert(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(scope.keychainAccount))
  return scope
}

export function handoffScopeFingerprint(scope) {
  const { caseId, accountId, bucket, keychainAccount } = validateHandoffScope(scope)
  return createHash('sha256').update(JSON.stringify({ caseId, accountId, bucket, keychainAccount })).digest('hex')
}
