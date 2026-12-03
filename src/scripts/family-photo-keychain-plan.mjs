import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyFamilyPhotoHandoffEvidence } from './family-photo-handoff-evidence.mjs'
import { validateHandoffScope } from './family-photo-keychain-scope.mjs'

// Prepare only. This command never reads credentials or contacts a provider.
const [packet, scopeFile, preparationFile, ...rest] = process.argv.slice(2)
assert(path.isAbsolute(packet ?? '') && path.isAbsolute(scopeFile ?? '') && path.isAbsolute(preparationFile ?? '') && rest.length === 0)
const root = await realpath(packet), stat = await lstat(root)
assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0)
const identity = await lstat(root, { bigint: true })
const scripts = path.dirname(fileURLToPath(import.meta.url))
const hashFile = async file => { const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); return hash.digest('hex') }
const scope = validateHandoffScope(JSON.parse(await readFile(scopeFile)))
const preparation = JSON.parse(await readFile(preparationFile))
await verifyFamilyPhotoHandoffEvidence(path.resolve(scripts, '../..'), preparation, scope)
assert.equal(process.platform, 'darwin', 'BLOCK: trusted Keychain build requires macOS')
const executable = path.join(root, 'keychain-helper')
const helperSource = path.join(scripts, 'travel-memory-family-photo-keychain.swift')
const sourceBefore = await readFile(helperSource)
const compilerPath = execFileSync('/usr/bin/xcrun', ['--find', 'swiftc'],
  { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10000, maxBuffer: 4096 }).trim()
assert(path.isAbsolute(compilerPath) && (compilerPath.startsWith('/Library/Developer/') || compilerPath.startsWith('/Applications/')),
  'BLOCK: untrusted compiler path')
const compilerReal = await realpath(compilerPath)
assert(compilerReal.startsWith('/Library/Developer/') || compilerReal.startsWith('/Applications/'), 'BLOCK: compiler escapes toolchain')
const sdkPath = execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'],
  { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10000, maxBuffer: 4096 }).trim()
const sdkReal = await realpath(sdkPath)
assert(sdkReal.startsWith('/Library/Developer/') || sdkReal.startsWith('/Applications/'), 'BLOCK: SDK escapes toolchain')
const compilerBefore = await hashFile(compilerReal)
assert.equal(await lstat(executable).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error)), false,
  'BLOCK: helper already exists')
// Always build from the reviewed source; never accept a supplied helper as evidence.
execFileSync(compilerPath, ['-sdk', sdkPath, '-suppress-warnings', '-module-cache-path', path.join(root, 'compiler-cache'),
  helperSource, '-o', executable],
{ env: { PATH: '/usr/bin:/bin' }, stdio: 'ignore', timeout: 50000 })
assert((await readFile(helperSource)).equals(sourceBefore), 'BLOCK: helper source changed during compilation')
assert.equal(await hashFile(compilerReal), compilerBefore, 'BLOCK: compiler changed during compilation')
const executableStat = await lstat(executable)
assert(executableStat.isFile() && !executableStat.isSymbolicLink() && (executableStat.mode & 0o111) !== 0)
const sources = { 'family-photo-keychain-handoff.mjs': path.join(scripts, 'family-photo-keychain-handoff.mjs'),
  'family-photo-keychain-plan.mjs': path.join(scripts, 'family-photo-keychain-plan.mjs'),
  'family-photo-keychain-form.mjs': path.join(scripts, 'family-photo-keychain-form.mjs'),
  'family-photo-keychain-scope.mjs': path.join(scripts, 'family-photo-keychain-scope.mjs'),
  'family-photo-handoff-evidence.mjs': path.join(scripts, 'family-photo-handoff-evidence.mjs'),
  'run-contract.mjs': path.join(scripts, 'run-contract.mjs'),
  'travel-memory-family-photo-keychain.swift': path.join(scripts, 'travel-memory-family-photo-keychain.swift'),
  'keychain-helper': path.join(root, 'keychain-helper') }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const files = Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([name, file]) => [name, sha(await readFile(file))])))
const plan = { packetPath: root, packetIdentity: { device: identity.dev.toString(), inode: identity.ino.toString() },
  scope, roles: ['parent', 'reader'], permissions: ['Object Read & Write', 'Object Read only'],
  maxLifetimeHours: 168, maxHandoffMinutes: 30, s3Requests: 0,
  compilerPath, sdkPath, compilerSha256: compilerBefore, files, preparation }
const bytes = Buffer.from(JSON.stringify(plan, null, 2) + '\n')
await writeFile(path.join(root, 'handoff-plan.json'), bytes, { flag: 'wx', mode: 0o600 })
console.log(JSON.stringify({ status: 'PREPARED_OFFLINE', planSha256: sha(bytes) }))
