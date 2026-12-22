import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { checkServerIdentity } from 'node:tls'
import { readAtlasMetadataFixture } from './run-atlas-inventory.mjs'
const dir = process.argv[2]
assert.match(dir ?? '', /^\/private\/tmp\/atlas-meta-fixture\.[A-Za-z0-9]+$/)
assert.equal(process.env.DATABASE_URI, undefined)
const { Client } = createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
const admin = new Client({host:dir,port:59747,user:'fixture',database:'postgres'})
await admin.connect()
try {
 const info = (await admin.query("SELECT current_setting('data_directory') dir,current_setting('listen_addresses') ip")).rows[0]
 assert.deepEqual(info,{dir:dir+'/db',ip:'127.0.0.1'})
 await admin.query("CREATE ROLE atlas_metadata_reader LOGIN NOINHERIT PASSWORD 'synthetic-only' VALID UNTIL '2099-01-01'")
 await admin.query('GRANT USAGE ON SCHEMA public TO atlas_metadata_reader')
 await admin.query('GRANT SELECT(name,batch) ON public.payload_migrations TO atlas_metadata_reader')
 const config = {host:'127.0.0.1',port:59747,database:'postgres',user:'atlas_metadata_reader',password:'synthetic-only',ssl:{
  ca:await readFile(dir+'/server.crt'),rejectUnauthorized:true,servername:'localhost',
  checkServerIdentity:(_,cert)=>checkServerIdentity('127.0.0.1',cert)}}
 const original = await readFile(new URL('./atlas-metadata-read.sql', import.meta.url), 'utf8')
 const fixture = await readFile(new URL('./fixtures/atlas-metadata-low-cap.sql', import.meta.url), 'utf8')
 assert.equal(fixture, original.replaceAll('8192', '1024'))
 const result = await readAtlasMetadataFixture(config,()=>{},{rowCap:24,responseByteCap:262144,logicalCapTest:true})
 assert.equal(result.status,'BLOCK')
 assert.equal(result.code,'CATALOG_LOGICAL_CAP')
 assert.equal(result.rollback,'CONFIRMED')
 assert.equal(result.roundTrips,4)
 console.log(JSON.stringify({status:'PASS',code:result.code,rollback:result.rollback,roundTrips:result.roundTrips,productionConnections:0}))

} finally {
 await admin.query('REVOKE SELECT(name,batch) ON public.payload_migrations FROM atlas_metadata_reader')
 await admin.query('REVOKE USAGE ON SCHEMA public FROM atlas_metadata_reader')
 await admin.query('DROP ROLE atlas_metadata_reader')
 await admin.end()
}
