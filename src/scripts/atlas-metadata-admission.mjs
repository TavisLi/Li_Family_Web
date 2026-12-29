import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { reviewDataApi } from './review-data-api-observation.mjs'

export const metadataProject = 'iujasyrvypdcmkmorcud'
export const metadataTarget = metadataProject + '/postgres/public'
export const metadataRole = 'atlas_metadata_reader'
export const metadataAction = 'production-metadata-read'
export const metadataSqlFile = 'src/scripts/atlas-metadata-read.sql'
export const metadataSqlSha256 = '4cf0d27d80c065ec46cd0ba6ab181c75b75413e14ba4083eea62563c0ebb4c4e'
export const metadataLimits = Object.freeze({ queryBudget: 6, roundTripBudget: 6, rowCap: 24,
  responseByteCap: 262144, logicalCatalogBytes: 8192, elapsedMs: 25000 })
const markerNames = ['20261031_052622_issue180_optional_geo', '20261208_110105_photo_coordinates']
const relationNames = [
  'payload_migrations', 'media', 'travel_plans', 'travel_plans_rels', 'travel_plans_planning_sections', 'geo_stops', 'geo_stops_locales',
  '_travel_plans_v', '_travel_plans_v_rels', '_travel_plans_v_version_planning_sections', '_geo_stops_v', '_geo_stops_v_locales',
  'travel_memories', 'travel_memories_rels', '_travel_memories_v', '_travel_memories_v_rels', 'travel_memory_days',
  'travel_memory_days_moments', 'travel_memory_days_moments_locales', 'travel_memory_days_moments_placements',
  '_travel_memory_days_v', '_travel_memory_days_v_version_moments', '_travel_memory_days_v_version_moments_locales',
  '_travel_memory_days_v_version_moments_placements',
]
const digest = value => createHash('sha256').update(value).digest('hex')
const isHash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const hasText = x => typeof x === 'string' && Boolean(x.trim())
const isPoolerHost = x => typeof x === 'string' && /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+pooler\.supabase\.com$/.test(x)
const same = (actual, expected) => { try { assert.deepEqual(actual, expected); return true } catch { return false } }
function check(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code })
}
function parse(bytes, code) {
  try { return JSON.parse(bytes) } catch { check(false, code) }
}
const fresh = (capturedAt, now, maxAge) => Number.isFinite(capturedAt) && capturedAt <= now && now - capturedAt <= maxAge

// The evidence/approval contents do not authenticate their own provenance. #105
// requires the operator to verify the original sources and revocation before launch.
export function metadataAdmission({ planBytes, approvalBytes, approvedSha, ca, destination, binding, now = Date.now }) {
  check(isHash(approvedSha) && digest(approvalBytes) === approvedSha, 'APPROVAL_DRIFT')
  const plan = parse(planBytes, 'PLAN_FORMAT')
  const approval = parse(approvalBytes, 'APPROVAL_FORMAT')
  check(plan && approval && typeof plan === 'object' && typeof approval === 'object', 'ADMISSION_FORMAT')
  const validFrom = Date.parse(approval.validFrom)
  const validUntil = Date.parse(approval.validUntil)
  const role = plan.roleEvidence
  const capturedAt = Date.parse(role?.capturedAt)
  const roleValidUntil = Date.parse(role?.validUntil)
  const controlPlaneAt = Date.parse(plan.dataApi?.capturedAt)
  const authorize = () => {
    const time = now()
    check(approval.planSha256 === digest(planBytes) && approval.target === metadataTarget &&
      approval.role === metadataRole && approval.action === metadataAction && approval.sqlSha256 === metadataSqlSha256 &&
      approval.attempts === 1 && approval.revoked === false && hasText(approval.humanDecision) &&
      validUntil > validFrom && validUntil - validFrom <= 1800000 && time >= validFrom &&
      time + metadataLimits.elapsedMs < validUntil, 'APPROVAL_SCOPE_OR_EXPIRY')
    check(fresh(capturedAt, time, 1800000) && capturedAt <= validFrom &&
      roleValidUntil - capturedAt <= 1800000 && roleValidUntil > time + metadataLimits.elapsedMs,
    'ROLE_EVIDENCE_STALE_OR_EXPIRED')
    check(fresh(controlPlaneAt, time, 86400000) && controlPlaneAt <= validFrom, 'DATA_API_EVIDENCE_STALE')
  }
  authorize()
  check(plan.target === metadataTarget && plan.role === metadataRole && plan.sqlPath === metadataSqlFile &&
    plan.sqlSha256 === metadataSqlSha256 && isPoolerHost(plan.poolerHostname) && Buffer.isBuffer(ca) && ca.length > 0 && ca.length <= 65536 &&
    digest(ca) === plan.caSha256 && same(plan.limits, metadataLimits), 'METADATA_SCOPE_OR_LIMITS')
  check(binding?.files?.[metadataSqlFile] === metadataSqlSha256 && same(binding, plan.binding), 'BUNDLE_DRIFT')
  check(plan.receiptPath === destination && typeof destination === 'string' && isAbsolute(destination) &&
    resolve(destination) === destination, 'RECEIPT_SCOPE_DRIFT')
  check(plan.dataApi && hasText(plan.dataApi.sourceRef) && isHash(plan.dataApi.sourceSha256) &&
    reviewDataApi(plan.dataApi, { expectedProject: metadataProject, privateSchema: 'travel_atlas_private' }).decision === 'PASS',
  'DATA_API_EVIDENCE_UNVERIFIED')
  // A catalog fingerprint and role flags are NOT a proof of effective grants.
  // Require a separate trusted read-back of effective rights, including PUBLIC
  // and indirect grants, and of visibility of the two allowed marker rows.
  check(role?.status === 'PASS' && role.target === metadataTarget && role.role === metadataRole &&
    hasText(role.sourceRef) && isHash(role.sourceSha256) && role.publicAndIndirectGrantsReviewed === true &&
    same(role.applicationColumnSelect, ['public.payload_migrations.name', 'public.payload_migrations.batch']) &&
    role.otherApplicationAccess === false && role.privilegedApplicationFunctionAccess === false &&
    role.markerVisibility === 'COMPLETE_FOR_TWO_MARKERS' && role.noMemberships === true &&
    role.loginOnlyNonElevatedRole === true, 'MINIMUM_ROLE_EVIDENCE_UNVERIFIED')
  return { plan, approval, authorize, roleValidUntil }
}

// The receipt and attempt marker must live in one owner-private canonical
// directory; prohibit aliases/overwrites and consume the attempt before any I/O.
export async function claimMetadataAttempt(destination, approvedSha) {
  check(isAbsolute(destination) && resolve(destination) === destination && isHash(approvedSha), 'RECEIPT_SCOPE_DRIFT')
  const parent = dirname(destination)
  const info = await stat(parent)
  check(await realpath(parent) === parent && info.isDirectory() && (info.mode & 0o777) === 0o700 &&
    info.uid === process.getuid(), 'RECEIPT_DIRECTORY_NOT_PRIVATE')
  for (const name of [destination, destination + '.attempt']) {
    const exists = await lstat(name).then(() => true, error => {
      if (error.code === 'ENOENT') return false
      throw error
    })
    check(!exists, 'ATTEMPT_ALREADY_USED_OR_RECEIPT_EXISTS')
  }
  await writeFile(destination + '.attempt', approvedSha + '\n', { flag: 'wx', mode: 0o600 })
}

// PostgreSQL numeric (OID 1700) and int8 (OID 20) arrive as text in pg.
// Accept only canonical, finite, nonnegative, safe integral batches, retaining the
// original values in the receipt. Never coerce malformed, rounded or fractional values.
export function assessMetadataMarkers(markers) {
  const safelyIntegral = value => typeof value === 'number' ? Number.isSafeInteger(value) && value >= 0 :
    typeof value === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(value) &&
    Number.isSafeInteger(Number(value)) && String(Number(value)) === value
  return Array.isArray(markers) && markers.length === markerNames.length &&
    same(markers.map(row => row?.name).sort(), markerNames) && markers.every(row =>
      (row.marker_count === 1 || row.marker_count === '1') && safelyIntegral(row.min_batch) &&
      safelyIntegral(row.max_batch) && row.min_batch === row.max_batch)
}

// This interprets the bounded metadata observation, not the formal inventory
// gate. It can rule out unsuitable provision cases; no result proves full RLS
// visibility, an owner capable of provisioning, or a deployed safe projection.
export function assessMetadataCatalog(catalog) {
  const block = code => ({ status: 'BLOCK', code, formalInventoryReadiness: 'UNKNOWN' })
  const rows = catalog?.relations
  if (!Array.isArray(rows) || rows.length !== relationNames.length ||
      !same(rows.map(row => row.name).sort(), [...relationNames].sort())) return block('METADATA_RELATION_SET')
  const nonnegativeCount = value => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
    (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value)))
  // PostgreSQL JSONB serializes oid as decimal text; keep the original receipt value.
  const validOid = value => {
    const numeric = typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value) ? Number(value) : value
    return Number.isInteger(numeric) && numeric >= 1 && numeric <= 4294967295 &&
      (typeof value !== 'string' || String(numeric) === value)
  }
  if (rows.some(row => !hasText(row.owner) || row.relkind !== 'r' ||
      !validOid(row.oid) || typeof row.relrowsecurity !== 'boolean' ||
      row.relforcerowsecurity !== false || !nonnegativeCount(row.policy_count) || !isHash(row.catalog_sha256)) ||
      new Set(rows.map(row => row.owner)).size !== 1) return block('METADATA_RELATION_OWNER_OR_RLS')
  const exactly = (value, expected) => value === expected || value === String(expected)
  const collision = catalog.collision?.[0]
  if (!Array.isArray(catalog.collision) || catalog.collision.length !== 1 ||
      !['schema_count', 'reader_count', 'view_count'].every(key => exactly(collision?.[key], 0))) {
    return block('INVENTORY_NAME_COLLISION_OR_UNKNOWN')
  }
  if (!assessMetadataMarkers(catalog.markers)) return block('METADATA_MARKER_UNVERIFIED')
  return { status: 'PASS', code: 'METADATA_PRECHECK_VERIFIED', formalInventoryReadiness: 'UNKNOWN' }
}
