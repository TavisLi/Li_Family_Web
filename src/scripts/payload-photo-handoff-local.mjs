import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyFamilyPhotoHandoffEvidence } from './family-photo-handoff-evidence.mjs'
import { loginUrl, makePayloadLoginHandoff } from './payload-photo-login-handoff.mjs'

const scripts = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(scripts, '../..')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = bytes => JSON.parse(bytes.toString('utf8'))
const mintPath = '/handoff/' + randomBytes(24).toString('hex')
const hex = /^[a-f0-9]{64}$/
const MAX_FORM_BYTES = 8192
const MAX_APPROVAL_MS = 7 * 24 * 60 * 60 * 1000
let dispatched = 0

async function run() {
  const [mode, directory, expectedPlan, expectedApproval, ...rest] = process.argv.slice(2)
  assert(!rest.length && path.isAbsolute(directory ?? '') && hex.test(expectedPlan) && (mode === '--inspect' && expectedApproval === undefined ||
    mode === '--serve' && hex.test(expectedApproval)))
  assert.equal(process.versions.node, '24.21.0')
  const dir = await realpath(directory)
  assert.equal(dir, directory)
  assert.match(path.relative(root, dir), /^\.travel-media-staging\/[A-Za-z0-9_-]+$/)
  const stat = await lstat(dir)
  assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0)
  const at = name => path.join(dir, name)
  const planBytes = await readFile(at('payload-handoff-local-plan.json'))
  assert.equal(digest(planBytes), expectedPlan)
  const plan = json(planBytes)
  assert.equal(plan.packetPath, dir, 'BLOCK: copied or moved packet')
  assert(plan.scope && plan.case === plan.scope.caseId, 'BLOCK: handoff case differs')
  assert.equal(plan.loginUrl, loginUrl)
  assert.equal(plan.maxProductionPosts, 2)
  for (const artifact of ['payload-photo-handoff-local.mjs', 'payload-photo-login-handoff.mjs',
    'family-photo-handoff-evidence.mjs', 'run-contract.mjs', 'payload-handoff-keychain.swift', 'payload-handoff-keychain']) {
    const file = artifact.endsWith('.mjs') ? path.join(scripts, artifact) : at(artifact)
    assert.equal(digest(await readFile(file)), plan.files[artifact])
  }
  if (mode === '--inspect') {
    await verifyFamilyPhotoHandoffEvidence(root, plan.preparation, plan.scope)
    console.log(JSON.stringify({ status: 'PASS_OFFLINE', planSha256: expectedPlan }))
    return
  }
  for (const key of ['NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY',
    'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    assert(!process.env[key])
  }
  const approvalBytes = await readFile(at('payload-handoff-local-approval.json'))
  assert.equal(digest(approvalBytes), expectedApproval)
  const approval = json(approvalBytes)
  assert(approval.action === 'two-payload-logins-keychain-only' && approval.planSha256 === expectedPlan &&
    approval.decision?.includes(expectedPlan) && approval.maxAttempts === 1 && approval.revoked === false)
  const start = Date.parse(approval.validFrom)
  const stop = Date.parse(approval.validUntil)
  assert.equal(plan.approvalWindowDays, 7)
  assert.equal(plan.activeFormMinutes, 30)
  let activeStop = Number.POSITIVE_INFINITY
  const authorize = async () => {
    await verifyFamilyPhotoHandoffEvidence(root, plan.preparation, plan.scope)
    assert.equal(digest(await readFile(at('payload-handoff-local-plan.json'))), expectedPlan, 'BLOCK: plan changed')
    assert.equal(digest(await readFile(at('payload-handoff-local-approval.json'))), expectedApproval, 'BLOCK: approval changed')
    assert(start <= Date.now() && stop - start <= MAX_APPROVAL_MS && Date.now() < stop && Date.now() < activeStop)
  }
  await authorize()
  activeStop = Math.min(stop, Date.now() + plan.activeFormMinutes * 60 * 1000)
  const signal = AbortSignal.timeout(activeStop - Date.now())
  assert.equal(plan.minimumRemainingSessionMs, 80 * 60 * 1000)
  const attemptDir = at('payload-handoff-local-attempt-01')
  // Reserve the only permitted attempt before any provider request or secret input.
  await mkdir(attemptDir, { mode: 0o700 })
  const handoff = makePayloadLoginHandoff({
    authorize, signal, minimumRemainingMs: plan.minimumRemainingSessionMs,
    fetcher(url, init) {
      assert.equal(url, loginUrl)
      assert.equal(init.method, 'POST')
      assert(dispatched < 2)
      dispatched++
      return fetch(url, init)
    },
    async saveSessions(items) {
      assert.equal(digest(await readFile(at('payload-handoff-keychain'))), plan.files['payload-handoff-keychain'],
        'BLOCK: Keychain helper changed')
      const bytes = Buffer.from(JSON.stringify(items))
      try {
        const result = spawnSync(at('payload-handoff-keychain'), [], { input: bytes,
          timeout: Math.min(20000, activeStop - Date.now()), stdio: ['pipe', 'ignore', 'pipe'], maxBuffer: 4096 })
        if (result.status !== 0) {
          let detail = { role: null, operation: 'helper-process', osStatus: null, rollbackStatuses: null, processError: result.error?.code ?? 'UNKNOWN' }
          try { const v = JSON.parse(result.stderr.toString('utf8')); if (([null, 'admin', 'family'].includes(v.role)) && ['SecKeychainOpen', 'SecKeychainAddGenericPassword'].includes(v.operation) && Number.isInteger(v.osStatus) && Array.isArray(v.rollbackStatuses) && v.rollbackStatuses.every(Number.isInteger)) detail = v } catch {}
          throw Object.assign(new Error('BLOCK: local Keychain storage'), { keychainDiagnostic: detail })
        }
      } finally { bytes.fill(0) }
    },
  })

  const input = role => `<fieldset><legend>${role}</legend>
  <label>電子郵件 <input name="${role}Email" type="email" required maxlength="254"></label>
  <label>密碼 <input name="${role}Password" type="password" required maxlength="1024"></label></fieldset>`
  let submitted = false
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'")
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const fail = (code = 400) => res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }).end('交接已停止')
    if (req.headers.host !== `127.0.0.1:${server.address()?.port}` || req.url !== mintPath || signal.aborted) return fail(404)
    const local = `http://${req.headers.host}`
    if (req.method === 'GET' && !submitted) return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>Li Family 本機登入交接</title>
      <h1>Li Family 本機登入交接</h1><p>本表單只在這台電腦開啟。送出後會向 li-family-web.vercel.app 各登入一次。</p>
      <form method="post" autocomplete="off">${input('admin')}${input('family')}<button>登入並交接</button></form></html>`)
    if (submitted || req.method !== 'POST') return fail()
    submitted = true
    if (req.headers.origin !== local || req.headers['content-type'] !== 'application/x-www-form-urlencoded' ||
      !(Number(req.headers['content-length']) > 0 && Number(req.headers['content-length']) <= MAX_FORM_BYTES)) {
      const code = req.headers.origin !== local ? 'LOCAL_FORM_ORIGIN_REJECTED' : 'LOCAL_FORM_FORMAT_REJECTED'
      await writeFile(path.join(attemptDir, 'receipt.json'), JSON.stringify({
        status: 'BLOCK_BEFORE_LOGIN', code, productionPosts: 0,
      }) + '\n', { flag: 'wx', mode: 0o600, flush: true }).catch(() => {})
      fail()
      console.log(JSON.stringify({ status: 'BLOCK_BEFORE_LOGIN', code, productionPosts: 0 }))
      process.exitCode = 1
      server.close()
      return
    }
    let size = 0
    const body = []
    let phase = 'form'
    try {
      for await (const chunk of req) {
        size += chunk.length
        assert(size <= MAX_FORM_BYTES)
        body.push(chunk)
      }
      const buffer = Buffer.concat(body)
      const fields = new URLSearchParams(buffer.toString())
      buffer.fill(0)
      const credentials = Object.fromEntries(['admin', 'family'].map(role => {
        assert(fields.getAll(role + 'Email').length === 1 && fields.getAll(role + 'Password').length === 1)
        return [role, { email: fields.get(role + 'Email'), password: fields.get(role + 'Password') }]
      }))
      for (const key of ['adminEmail', 'adminPassword', 'familyEmail', 'familyPassword']) fields.delete(key)
      for (const chunk of body) chunk.fill(0)
      phase = 'handoff'
      const roles = await handoff(credentials)
      phase = 'receipt'
      const receipt = { status: 'PASS_KEYCHAIN_HANDOFF', planSha256: expectedPlan, roles, productionPosts: dispatched }
      await writeFile(path.join(attemptDir, 'receipt.json'), JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600, flush: true })
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('鑰匙圈交接完成，可以關閉本頁。')
      console.log(JSON.stringify({ status: receipt.status, productionPosts: dispatched }))
    } catch (error) {
      fail()
      const d = error?.diagnostic
      const phases = ['request-admission', 'request-transport', 'response', 'identity', 'distinct-identities', 'keychain']
      const diagnostic = phases.includes(d?.phase) &&
        [null, 'admin', 'family'].includes(d.role) &&
        (d.httpStatus === null || (Number.isInteger(d.httpStatus) && d.httpStatus >= 100 && d.httpStatus <= 599))
        ? { phase: d.phase, role: d.role, httpStatus: d.httpStatus }
        : { phase, role: null, httpStatus: null }
      const keychainDiagnostic = error?.keychainDiagnostic ?? null
      const status = dispatched ? 'UNKNOWN_AUTH_SIDE_EFFECTS' : 'BLOCK_BEFORE_LOGIN'
      await writeFile(path.join(attemptDir, 'receipt.json'), JSON.stringify({ status, productionPosts: dispatched, diagnostic, keychainDiagnostic }) + '\n',
        { flag: 'wx', mode: 0o600, flush: true }).catch(() => {})
      console.log(JSON.stringify({ status, productionPosts: dispatched, diagnostic }))
      process.exitCode = 1
    } finally {
      for (const chunk of body) chunk.fill(0)
      server.close()
    }
  })
  server.requestTimeout = 10000
  server.headersTimeout = 5000
  signal.addEventListener('abort', () => { server.close(); server.closeAllConnections() }, { once: true })
  server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ status: 'WAITING_FOR_HUMAN_INPUT',
    localForm: `http://127.0.0.1:${server.address().port}${mintPath}`, deadline: new Date(activeStop).toISOString() })))
}

try { await run() } catch {
  console.log(JSON.stringify({ status: dispatched ? 'UNKNOWN_AUTH_SIDE_EFFECTS' : 'BLOCK_BEFORE_LOGIN' }))
  process.exitCode = 1
}
