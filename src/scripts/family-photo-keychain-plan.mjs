import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateHandoffScope } from './family-photo-keychain-scope.mjs'

// Prepare only. This command never reads credentials or contacts a provider.
const [packet, scopeFile, ...rest] = process.argv.slice(2)
assert(path.isAbsolute(packet ?? '') && path.isAbsolute(scopeFile ?? '') && rest.length === 0)
const root = await realpath(packet), stat = await lstat(root)
assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0)
const scripts = path.dirname(fileURLToPath(import.meta.url))
const sources = { 'family-photo-keychain-handoff.mjs': path.join(scripts, 'family-photo-keychain-handoff.mjs'),
  'family-photo-keychain-form.mjs': path.join(scripts, 'family-photo-keychain-form.mjs'),
  'family-photo-keychain-scope.mjs': path.join(scripts, 'family-photo-keychain-scope.mjs'),
  'travel-memory-family-photo-keychain.swift': path.join(scripts, 'travel-memory-family-photo-keychain.swift'),
  'keychain-helper': path.join(root, 'keychain-helper') }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const files = Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([name, file]) => [name, sha(await readFile(file))])))
const scope = validateHandoffScope(JSON.parse(await readFile(scopeFile)))
const plan = { scope, roles: ['parent', 'reader'], permissions: ['Object Read & Write', 'Object Read only'],
  maxLifetimeHours: 24, maxHandoffMinutes: 30, s3Requests: 0, files }
const bytes = Buffer.from(JSON.stringify(plan, null, 2) + '\n')
await writeFile(path.join(root, 'handoff-plan.json'), bytes, { flag: 'wx', mode: 0o600 })
console.log(JSON.stringify({ status: 'PREPARED_OFFLINE', planSha256: sha(bytes) }))
