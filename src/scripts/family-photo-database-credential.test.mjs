import assert from 'node:assert/strict'
import { mkdtemp, chmod, symlink, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parseDatabaseUri, readDatabaseUri } from './family-photo-database-credential.mjs'

test('credential source accepts one literal URI and rejects ambiguous or unsafe values', () => {
  assert.equal(parseDatabaseUri(Buffer.from('DATABASE_URI="postgresql://fixture:secret@localhost/postgres"\n')), 'postgresql://fixture:secret@localhost/postgres')
  for (const input of ['DATABASE_URI=x\nDATABASE_URI=y', 'DATABASE_URI=$(unsafe)', 'DATABASE_URI="bad', 'DATABASE_URI=x # comment']) {
    assert.throws(() => parseDatabaseUri(Buffer.from(input)), /CREDENTIAL_/)
  }
})
test('credential source rejects symlinks and writable files', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'family-credential-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'fixture')
  await writeFile(file, 'DATABASE_URI=postgresql://fixture:secret@localhost/postgres\n', { mode: 0o600 })
  assert.match(await readDatabaseUri(file), /^postgresql:/)
  await symlink(file, path.join(dir, 'link'))
  await assert.rejects(readDatabaseUri(path.join(dir, 'link')), /CREDENTIAL_/)
  await chmod(file, 0o666)
  await assert.rejects(readDatabaseUri(file), /CREDENTIAL_/)
})
