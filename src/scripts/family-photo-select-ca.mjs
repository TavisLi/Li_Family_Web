import { createHash, X509Certificate } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fail = (code) => { throw Object.assign(new Error(`BLOCK: ${code}`), { code }) }

// Every public trust input is an exact manifest dependency, never a credential/env fallback.
export async function loadSelectCa(manifest, root, uri, now = Date.now()) {
  const artifacts = manifest.artifacts.dependencies
  async function readBound(binding) {
    if (!binding || !/^[a-f0-9]{64}$/.test(binding.sha256 ?? '') || typeof binding.path !== 'string' ||
        path.isAbsolute(binding.path) || binding.path.split('/').includes('..') ||
        !artifacts.some((a) => a.path === binding.path && a.sha256 === binding.sha256)) fail('SELECT_CA_BINDING_REQUIRED')
    const file = path.resolve(root, binding.path)
    let handle
    try {
      if (await realpath(file) !== file) fail('SELECT_CA_PATH_INVALID')
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > 65536) fail('SELECT_CA_BYTE_CAP')
      const buffer = Buffer.alloc(65537)
      let length = 0
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
        if (!bytesRead) break
        length += bytesRead
      }
      if (length > 65536) fail('SELECT_CA_BYTE_CAP')
      const bytes = buffer.subarray(0, length)
      if (hash(bytes) !== binding.sha256) fail('SELECT_CA_HASH_DRIFT')
      return bytes
    } finally { await handle?.close() }
  }
  const policies = artifacts.filter((a) => a.path.endsWith('/select-tls-policy.json'))
  if (policies.length === 0) fail('SELECT_CA_POLICY_REQUIRED')
  const policyHashes = new Set(policies.map((item) => item.sha256))
  if (policyHashes.size !== 1) fail('SELECT_CA_POLICY_AMBIGUOUS')
  const policy = JSON.parse(await readBound(policies[0]))
  const host = new URL(uri).hostname
  if (policy.version !== 1 || policy.mode !== 'verify-full' || policy.target !== manifest.target ||
      policy.target !== 'iujasyrvypdcmkmorcud/postgres/public' || policy.servername !== host ||
      policy.port !== Number(new URL(uri).port || 5432) || policy.port !== 6543 ||
      policy.connectionMode !== 'shared-transaction-pooler' ||
      policy.trust !== 'reviewed-project-ca-only' || policy.fallbackAllowed !== false) fail('SELECT_CA_POLICY_MISMATCH')
  const bytes = await readBound(policy.ca)
  const review = JSON.parse(await readBound(policy.sourceReview))
  if (review.projectRef !== 'iujasyrvypdcmkmorcud' || review.sha256 !== policy.ca.sha256 ||
      review.derSha256 !== policy.ca.derSha256 || review.ca !== true || review.selfSignatureValid !== true ||
      review.sourceDashboard !== 'https://supabase.com/dashboard/project/iujasyrvypdcmkmorcud/database/settings' ||
      !Number.isFinite(Date.parse(review.checkedAt)) || Date.parse(review.checkedAt) > now) fail('SELECT_CA_PROVENANCE_INVALID')
  if (!/^\s*-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(bytes.toString('utf8'))) {
    fail('SELECT_CA_FORMAT_INVALID')
  }
  const cert = new X509Certificate(bytes)
  if (hash(cert.raw) !== policy.ca.derSha256 || !cert.ca || cert.subject !== cert.issuer ||
      !cert.verify(cert.publicKey)) fail('SELECT_CA_CERTIFICATE_INVALID')
  if (!(Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo))) fail('SELECT_CA_VALIDITY_FAILED')
  return { bytes, sha256: policy.ca.sha256, derSha256: policy.ca.derSha256, servername: host, port: policy.port }
}
