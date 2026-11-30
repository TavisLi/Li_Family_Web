import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

const byteCap = 65536
const fail = code => { throw Object.assign(new Error(`BLOCK: ${code}`), { code }) }

// Deliberately a narrow parser, never shell evaluation or dotenv expansion.
export function parseDatabaseUri(bytes) {
  if (bytes.length > byteCap) fail('CREDENTIAL_FILE_BYTE_CAP')
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { fail('CREDENTIAL_FILE_ENCODING') }
  const lines = text.split(/\r?\n/).filter((line) => line.trim() && !line.trimStart().startsWith('#'))
  for (const line of lines) {
    const assignment = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*?)\s*$/.exec(line)
    if (!assignment) fail('CREDENTIAL_FILE_FORMAT')
    const value = assignment[1]
    if ((value.startsWith('"') || value.startsWith("'")) &&
        (value.length < 2 || value.at(-1) !== value[0])) fail('CREDENTIAL_FILE_FORMAT')
  }
  const matches = lines.filter((line) => /^\s*(?:export\s+)?DATABASE_URI\b/.test(line))
  if (matches.length !== 1) fail('CREDENTIAL_KEY_MISSING_OR_DUPLICATE')
  const match = /^\s*(?:export\s+)?DATABASE_URI\s*=\s*(.*?)\s*$/.exec(matches[0])
  if (!match) fail('CREDENTIAL_VALUE_FORMAT')
  let value = match[1]
  if (value.startsWith('"') || value.startsWith("'")) {
    if (value.length < 3 || value.at(-1) !== value[0]) fail('CREDENTIAL_VALUE_FORMAT')
    value = value.slice(1, -1)
  }
  if (!value || /[\s\x00-\x1f\x7f$`\\'"#]/.test(value)) fail('CREDENTIAL_VALUE_FORMAT')
  return value
}

async function readCredentialFile(file,parseBytes) {
  let handle
  const bytes = Buffer.alloc(byteCap + 1)
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const before = await handle.stat()
    if (!before.isFile() || before.uid !== process.getuid() || (before.mode & 0o022)) fail('CREDENTIAL_FILE_UNSAFE')
    if (before.size > byteCap) fail('CREDENTIAL_FILE_BYTE_CAP')
    let total = 0
    while (total < bytes.length) {
      const read = await handle.read(bytes, total, bytes.length - total, total)
      if (read.bytesRead === 0) break
      total += read.bytesRead
    }
    const after = await handle.stat()
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
        total !== before.size) fail('CREDENTIAL_FILE_CHANGED')
    return parseBytes(bytes.subarray(0, total))
  } catch (error) {
    if (/^CREDENTIAL_/.test(error?.code ?? '')) throw error
    fail('CREDENTIAL_FILE_UNAVAILABLE')
  } finally {
    bytes.fill(0)
    try { await handle?.close() } catch { fail('CREDENTIAL_FILE_CLOSE_FAILED') }
  }
}

export const readDatabaseUri = file => readCredentialFile(file, parseDatabaseUri)
