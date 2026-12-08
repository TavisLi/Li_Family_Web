import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from '@payloadcms/db-postgres'
import { checkGeoPreflightQuery, runGeoPreflightRole } from './run-memory-geo-preflight'

test('preflight accepts only a repeatable-read read-only BEGIN, reads and ROLLBACK', () => {
  checkGeoPreflightQuery('begin isolation level repeatable read read only', false, false)
  checkGeoPreflightQuery('select 1', true, false)
  checkGeoPreflightQuery('rollback', true, false)
  for (const statement of ['begin', 'begin isolation level repeatable read read write', 'select 1']) {
    assert.throws(() => checkGeoPreflightQuery(statement, false, false))
  }
  for (const statement of ['commit', 'set transaction read write', 'update test set value = 1', 'select 1; commit']) {
    assert.throws(() => checkGeoPreflightQuery(statement, true, false))
  }
  assert.throws(() => checkGeoPreflightQuery('select 1', true, true))
})

const localPort = Number(process.env.GEO_PREFLIGHT_TEST_LOOPBACK_PORT)
test('new dual-role preflight socket, query and rollback controls on disposable PG17', { skip: !localPort }, async () => {
  assert(Number.isSafeInteger(localPort) && localPort >= 1024 && localPort <= 65535)
  const run = (mode: 'write' | 'readback', probe: string, budget = 15000) => runGeoPreflightRole({
    mode, deadline: performance.now() + budget,
    pool: { host: '127.0.0.1', port: localPort, database: 'postgres', ssl: false,
      user: mode === 'write' ? 'fixture_writer' : 'fixture_reader',
      options: '-c default_transaction_read_only=on' },
    authorize() {},
    verifyPeer() {},
    async execute(payload, id) {
      const db = payload.db.sessions?.[id]?.db as Pick<typeof payload.db.drizzle, 'execute'>
      const { rows } = await db.execute(sql`select current_user as role,
        current_setting('transaction_read_only') as transaction_mode,
        current_setting('default_transaction_read_only') as startup_mode`)
      assert.deepEqual(rows, [{ role: mode === 'write' ? 'fixture_writer' : 'fixture_reader',
        transaction_mode: 'on', startup_mode: 'on' }])
      await db.execute(sql.raw(probe))
      if (probe === 'select 1 as extra') await db.execute(sql`select 2`)
    },
  })
  for (const mode of ['write', 'readback'] as const) {
    const result = await run(mode, 'select 1')
    assert.equal(result.status, 'PASS', JSON.stringify(result))
    assert.equal(result.rollback, 'CONFIRMED')
    assert.equal(result.roundTrips, 4)
    assert(result.inboundBytes < 262144)
    const denied = await run(mode, 'set transaction read write')
    assert.equal(denied.status, 'UNKNOWN')
    assert.equal(denied.rollback, 'CONFIRMED')
    assert.equal(denied.roundTrips, 3)
  }
  const overflow = await run('write', 'select 1 as extra')
  assert.equal(overflow.status, 'UNKNOWN')
  assert.equal(overflow.rollback, 'CONFIRMED')
  assert.equal(overflow.roundTrips, 4)
  const bytes = await run('readback', "select repeat('x', 300000)")
  assert.equal(bytes.status, 'UNKNOWN')
  assert.equal(bytes.inboundBytes, 262144)
  assert.notEqual(bytes.rollback, 'CONFIRMED')
  const deadline = await run('readback', 'select pg_sleep(12)', 7000)
  assert.equal(deadline.status, 'UNKNOWN')
  assert(deadline.elapsedMs < 8000)
  assert.notEqual(deadline.rollback, 'CONFIRMED')
})
