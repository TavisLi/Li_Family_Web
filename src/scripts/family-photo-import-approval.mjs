import assert from 'node:assert/strict'
import { manifestHash } from './run-contract.mjs'

const day = 24 * 60 * 60 * 1000

export function assertFamilyPhotoImportApproval(approval, { target, caseId, rosterRoot, assets, objects, bytes }) {
  assert(approval?.action === 'production-media' && approval.caseId === caseId && approval.target === target &&
    approval.rosterRoot === rosterRoot && approval.maxAssets === assets && approval.maxObjects === objects &&
    approval.maxBytes === bytes && approval.revoked === false &&
    typeof approval.source === 'string' && approval.source.trim(), 'BLOCK: whole-roster approval differs')
  const from = Date.parse(approval.validFrom)
  const until = Date.parse(approval.validUntil)
  assert(Number.isFinite(from) && until > from && until - from <= 7 * day, 'BLOCK: invalid whole-roster approval window')
}

export function familyPhotoBatchApproval(manifest, approval) {
  const { validFrom, validUntil, action } = manifest.approval
  assert(Date.parse(approval.validFrom) <= Date.parse(validFrom) &&
    Date.parse(validUntil) <= Date.parse(approval.validUntil), 'BLOCK: batch outside whole-roster approval window')
  assert(approval.action === action && approval.target === manifest.target && approval.revoked === false &&
    manifest.scope.include.includes(approval.caseId), 'BLOCK: whole-roster approval differs')
  return {
    source: approval.source, manifestSha256: manifestHash(manifest), action, environment: manifest.environment,
    target: manifest.target, scope: manifest.scope.include, baseline: manifest.scope.baseline,
    stopConditions: manifest.scope.stopConditions, validFrom, validUntil, revoked: false,
  }
}
