import { checkServerIdentity } from 'node:tls'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

function validateProductionDatabaseUri(value, target = 'iujasyrvypdcmkmorcud/postgres/public') {
  const match = /^([a-z0-9]{20})\/postgres\/public$/.exec(target)
  assert(match, 'BLOCK: exact Supabase Production target is required')
  let uri
  try { uri = new URL(value) } catch { throw new Error('BLOCK: Production DATABASE_URI is malformed') }
  assert(['postgres:', 'postgresql:'].includes(uri.protocol) && uri.password && uri.pathname === '/postgres',
    'BLOCK: Production DATABASE_URI protocol, password, or database differs')
  assert.equal(uri.searchParams.get('sslmode'), 'verify-full', 'BLOCK: Production TLS must use verify-full')
  const projectRef = match[1]
  const host = uri.hostname.toLowerCase()
  const username = decodeURIComponent(uri.username)
  let expectedRole
  if (host === `db.${projectRef}.supabase.co`) {
    expectedRole = username
  } else {
    assert(host.endsWith('.pooler.supabase.com') && username.endsWith(`.${projectRef}`),
      'BLOCK: Production Supabase pooler target differs')
    expectedRole = username.slice(0, -(`.${projectRef}`).length)
  }
  assert(/^[a-z_][a-z0-9_]*$/.test(expectedRole), 'BLOCK: Production database role identifier is malformed')
  return { expectedRole, target: `${projectRef}/postgres/public`, tls: 'verify-full' }
}
const fail = (code) => { throw Object.assign(new Error(`BLOCK: ${code}`), { code }) }

function checkedUri(value, allowAbsentMode) {
  let uri
  try { uri = new URL(value) } catch { fail('SELECT_URI_FORMAT') }
  const keys = [...uri.searchParams.keys()]
  if (new Set(keys).size !== keys.length || keys.some((key) => !['sslmode', 'pgbouncer'].includes(key))) {
    fail('SELECT_URI_OPTION_CONFLICT')
  }
  if (uri.hash || (uri.searchParams.has('pgbouncer') &&
      !['true', 'false'].includes(uri.searchParams.get('pgbouncer')))) fail('SELECT_URI_OPTION_CONFLICT')
  const mode = uri.searchParams.get('sslmode')
  if (mode !== 'verify-full' && !(mode === null && allowAbsentMode)) fail('SELECT_TLS_MODE_REJECTED')
  if (mode === null) uri.searchParams.set('sslmode', 'verify-full')
  try { validateProductionDatabaseUri(uri.href) } catch { fail('SELECT_URI_IDENTITY_INVALID') }
  return uri
}

// Candidate policy explicitly opts in. The source file is never edited.
export function prepareSelectDatabaseUri(value) {
  return checkedUri(value, true).href
}

export function selectConnectionConfig(value, material) {
  const uri = checkedUri(value, false)
  if (!Buffer.isBuffer(material?.bytes) || !material.bytes.length || material.bytes.length > 65536 ||
      material.servername !== uri.hostname) fail('SELECT_CA_REQUIRED')
  let user, password
  try { user = decodeURIComponent(uri.username); password = decodeURIComponent(uri.password) }
  catch { fail('SELECT_URI_FORMAT') }
  // Separate fields prevent pg's connection-string parser from overriding TLS/identity.
  return { host: uri.hostname, port: Number(uri.port || 5432), user, password, database: 'postgres',
    ssl: { ca: material.bytes, rejectUnauthorized: true, servername: uri.hostname, checkServerIdentity,
      minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3' },
    application_name: 'travel-memory-preservation', connectionTimeoutMillis: 5000 }
}

export function assertSelectClientConfig(client, expected) {
  const actual = client.connectionParameters
  if (!actual || ['host', 'port', 'user', 'database'].some((key) => actual[key] !== expected[key]) ||
      actual.password !== expected.password || actual.ssl?.rejectUnauthorized !== true ||
      actual.ssl?.servername !== expected.host || actual.ssl?.checkServerIdentity !== checkServerIdentity ||
      actual.ssl?.minVersion !== 'TLSv1.2' || actual.ssl?.maxVersion !== 'TLSv1.3' ||
      !Buffer.isBuffer(actual.ssl?.ca) || !actual.ssl.ca.equals(expected.ssl.ca) ||
      ['cert', 'key'].some((key) => actual.ssl?.[key] !== undefined)) fail('SELECT_DRIVER_TLS_CONFIG_DRIFT')
}

export function selectTlsPeerEvidence(client, hostname) {
  const stream = client.connection?.stream
  if (stream?.encrypted !== true || stream.authorized !== true) fail('SELECT_TLS_PEER_UNAUTHORIZED')
  const peer = stream.getPeerCertificate?.()
  if (!Buffer.isBuffer(peer?.raw) || peer.raw.length === 0 || peer.raw.length > 65536) fail('SELECT_TLS_PEER_UNKNOWN')
  if (checkServerIdentity(hostname, peer)) fail('SELECT_TLS_HOSTNAME_MISMATCH')
  const protocol = stream.getProtocol?.()
  if (!['TLSv1.2', 'TLSv1.3'].includes(protocol)) fail('SELECT_TLS_PROTOCOL_REJECTED')
  return { status: 'PASS', mode: 'verify-full', trust: 'reviewed-project-ca-only',
    authorized: true, hostnameMatch: true, protocol,
    peerCertificateSha256: createHash('sha256').update(peer.raw).digest('hex') }
}
