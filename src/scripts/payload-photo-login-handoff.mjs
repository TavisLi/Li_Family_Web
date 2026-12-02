import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const origin = 'https://li-family-web.vercel.app'
export const loginUrl = origin + '/api/users/login?depth=0'
const roles = ['admin', 'family']
const maxBytes = 256 * 1024
const defaultMinimumRemainingMs = 80 * 60 * 1000

async function readLoginResponse(response, signal) {
  assert(response.status === 200 && response.body &&
    /^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? ''))
  const reader = response.body.getReader()
  const chunks = []
  let bytes = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const item = await reader.read()
      signal.throwIfAborted()
      if (item.done) break
      bytes += item.value.length
      assert(bytes <= maxBytes, 'BLOCK: login response cap')
      chunks.push(Buffer.from(item.value))
    }
    const body = Buffer.concat(chunks)
    try { return JSON.parse(body) } finally { body.fill(0) }
  } finally {
    for (const chunk of chunks) chunk.fill(0)
    await reader.cancel().finally(() => reader.releaseLock())
  }
}

// The caller must bind a separate Human authorization before supplying a live transport.
// The only exported receipt is metadata after both sessions have been stored.
export function makePayloadLoginHandoff({ authorize, saveSessions, signal, fetcher, now = Date.now, minimumRemainingMs = defaultMinimumRemainingMs }) {
  assert(Number.isSafeInteger(minimumRemainingMs) && minimumRemainingMs >= 80 * 60 * 1000)
  let attempted = false
  let phase = 'input', activeRole = null, httpStatus = null
  return async function handoff(input) {
    assert(!attempted, 'BLOCK: login handoff already attempted')
    attempted = true
    const sessions = {}
    const receipt = {}
    assert.notEqual(input.admin.email.toLowerCase().trim(), input.family.email.toLowerCase().trim())
    try {
      for (const role of roles) {
        activeRole = role
        httpStatus = null
        phase = 'request-admission'
        signal.throwIfAborted()
        await authorize()
        const { email, password } = input[role]
        assert(typeof email === 'string' && email.includes('@') && email.length <= 254 &&
          typeof password === 'string' && password.length > 0 && password.length <= 1024)
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15000)])
        phase = 'request-transport'
        const response = await fetcher(loginUrl, {
          method: 'POST', redirect: 'error', signal: requestSignal,
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ email: email.trim(), password }),
        })
        httpStatus = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
          ? response.status : null
        phase = 'response'
        const { token, user, exp } = await readLoginResponse(response, requestSignal)
        phase = 'identity'
        assert(typeof token === 'string' && token.length <= 4096 &&
          /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))
        const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))
        assert(Number.isSafeInteger(user?.id) && user.id > 0 && user.role === role &&
          claims.id === user.id && claims.collection === 'users' && Number.isSafeInteger(exp) &&
          claims.exp === exp && exp * 1000 > now() + minimumRemainingMs)
        sessions[role] = { session: token }
        receipt[role] = { id: user.id, digest: createHash('sha256').update(token).digest('hex'),
          expiresAt: new Date(exp * 1000).toISOString() }
        input[role].password = ''
      }
      activeRole = null
      httpStatus = null
      phase = 'distinct-identities'
      assert.notEqual(receipt.admin.id, receipt.family.id)
      assert.notEqual(receipt.admin.digest, receipt.family.digest)
      signal.throwIfAborted()
      phase = 'keychain'
      await authorize()
      await saveSessions(sessions)
      return receipt
    } catch (error) {
      throw Object.assign(new Error('Payload handoff failed'), { diagnostic: { phase, role: activeRole, httpStatus }, keychainDiagnostic: error?.keychainDiagnostic ?? null })
    } finally {
      for (const role of roles) {
        input[role].password = ''
        if (sessions[role]) sessions[role].session = ''
      }
    }
  }
}
