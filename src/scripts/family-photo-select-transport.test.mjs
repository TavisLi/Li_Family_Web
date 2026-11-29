import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import test from 'node:test'
import { checkServerIdentity } from 'node:tls'

import { MetadataSocket } from './family-photo-metadata-socket.mjs'
import { assertSelectClientConfig, prepareSelectDatabaseUri, selectConnectionConfig } from './family-photo-select-tls.mjs'

test('SELECT driver receives exact verify-full TLS options with no URI overrides', () => {
  const servername = 'fixture.pooler.supabase.com'
  const source = `postgresql://fixture.iujasyrvypdcmkmorcud:synthetic@${servername}:6543/postgres`
  const ca = Buffer.from('fixture CA')
  const uri = prepareSelectDatabaseUri(source)
  assert.equal(new URL(uri).searchParams.get('sslmode'), 'verify-full')
  for (const query of ['sslmode=require', 'sslrootcert=/tmp/other', 'sslmode=verify-full&sslmode=verify-full']) {
    assert.throws(() => prepareSelectDatabaseUri(source + '?' + query), /SELECT_/)
  }
  assert.throws(() => prepareSelectDatabaseUri(source.replace('pooler.supabase.com', 'example.test')), /SELECT_/)
  const config = selectConnectionConfig(uri, { bytes: ca, servername })
  assert.deepEqual(config.ssl, { ca, servername, checkServerIdentity, rejectUnauthorized: true,
    minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3' })
  assertSelectClientConfig({ connectionParameters: config }, config)
  assert.throws(() => assertSelectClientConfig({ connectionParameters: { ...config, ssl: { ...config.ssl, rejectUnauthorized: false } } }, config),
    /SELECT_DRIVER_TLS_CONFIG_DRIFT/)
})

test('raw transport stops at its receive ceiling before passing excess data to pg', { timeout: 3000 }, async () => {
  const server = createServer(peer => {
    peer.on('error', () => {})
    peer.end(Buffer.alloc(300000))
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const socket = new MetadataSocket()
    let delivered = 0
    socket.on('data', chunk => { delivered += chunk.length })
    const failed = once(socket, 'error')
    socket.connect(server.address().port, '127.0.0.1')
    assert.equal((await failed)[0].code, 'TA_MEM_METADATA_WIRE_BUDGET')
    assert.equal(socket.received, 262144)
    assert(delivered < socket.cap)
  } finally {
    server.close()
  }
})
