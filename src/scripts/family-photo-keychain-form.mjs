import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

export function makeHandoff({ save, timeoutMs = 30 * 60 * 1000 }) {
  assert(typeof save === 'function' && Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 1800000)
  const route = '/handoff/' + randomBytes(24).toString('hex')
  let submitted = false
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const fail = () => res.writeHead(400).end('交接未完成')
    if (req.headers.host !== `127.0.0.1:${server.address()?.port}` || req.url !== route || submitted) return fail()
    if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta charset="utf-8"><title>本機憑證交接</title><h1>本機憑證交接</h1><p>只送到此電腦的鑰匙圈。請從 Cloudflare 貼上這一枚憑證的兩個欄位。</p><form method="post" autocomplete="off"><label>Access Key ID <input name="accessKeyId" required autocomplete="off"></label><label>Secret Access Key <input name="secretAccessKey" type="password" required autocomplete="off"></label><button>存入鑰匙圈</button></form>`)
    if (req.method !== 'POST' || req.headers.origin !== `http://${req.headers.host}` ||
        !/^application\/x-www-form-urlencoded(?:;\s*charset=UTF-8)?$/i.test(req.headers['content-type'] ?? '') ||
        !/^\d+$/.test(req.headers['content-length'] ?? '') || Number(req.headers['content-length']) > 1024) return fail()
    submitted = true
    try {
      const chunks = []; let count = 0
      for await (const chunk of req) { count += chunk.length; assert(count <= 1024); chunks.push(chunk) }
      const body = Buffer.concat(chunks); const fields = new URLSearchParams(body.toString('utf8'))
      body.fill(0); chunks.forEach(chunk => chunk.fill(0))
      assert.deepEqual([...fields.keys()].sort(), ['accessKeyId', 'secretAccessKey'])
      const accessKeyId = fields.get('accessKeyId'); const secretAccessKey = fields.get('secretAccessKey')
      assert(/^[a-f0-9]{32}$/.test(accessKeyId) && /^[a-f0-9]{64}$/.test(secretAccessKey))
      await save({ accessKeyId, secretAccessKey })
      res.writeHead(200).end('已存入鑰匙圈，可以關閉此頁。')
    } catch { fail() } finally { server.close() }
  })
  server.requestTimeout = 10000; server.headersTimeout = 5000
  const timer = setTimeout(() => server.close(), timeoutMs); timer.unref()
  server.once('close', () => clearTimeout(timer))
  return { server, route }
}
