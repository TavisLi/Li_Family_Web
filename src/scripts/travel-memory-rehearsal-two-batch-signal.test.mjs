import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

test('SIGTERM during PostgreSQL startup skips worker launch and cleans scratch', {timeout:10000}, async t => {
  const pgBin = await mkdtemp('/tmp/fixture-startup-test.')
  t.after(() => rm(pgBin, {recursive:true, force:true}))
  const marker = path.join(pgBin, 'init-started')
  await writeFile(path.join(pgBin, 'initdb'), '#!/bin/sh\nprintf "%s" "$6" > "$STARTUP_MARKER"\nsleep 1\n', {mode:0o700})
  await writeFile(path.join(pgBin, 'pg_ctl'), '#!/bin/sh\ntouch "$STARTUP_MARKER.unexpected"\nexit 1\n', {mode:0o700})
  const child = spawn('/bin/sh', ['src/scripts/travel-memory-rehearsal-two-batch-fixture.sh'], {
    env:{...process.env, TA_MEM_CI_SERVICE:'0', PG_BIN:pgBin, STARTUP_MARKER:marker}, stdio:'inherit',
  })
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  let scratch
  for (let attempt=0; attempt<100 && !scratch; attempt++) {
    scratch = await readFile(marker, 'utf8').catch(() => '')
    if (!scratch) await delay(20)
  }
  assert.match(scratch, /memory-rehearsal\.[^/]+\/db$/)
  child.kill('SIGTERM')
  assert.equal(await closed, 143)
  await assert.rejects(access(path.dirname(scratch)), {code:'ENOENT'})
  await assert.rejects(access(marker + '.unexpected'), {code:'ENOENT'})
})

test('SIGTERM reaps the fixture worker and removes its scratch directory', {timeout:30000}, async () => {
  const scratchNames = async () => new Set((await readdir('/tmp')).filter(name => name.startsWith('memory-rehearsal.')))
  const before = await scratchNames()
  const child = spawn('/bin/sh', ['src/scripts/travel-memory-rehearsal-two-batch-fixture.sh'], {
    env: {...process.env, PATH:process.env.PATH}, stdio:'inherit',
  })
  let scratch, worker, cli
  try {
    for (let i=0;i<150;i++) {
      await new Promise(resolve=>setTimeout(resolve,100))
      scratch=[...await scratchNames()].find(name=>!before.has(name))
      try {
        const ids=execFileSync('pgrep',['-P',String(child.pid)],{encoding:'utf8'}).trim().split('\n')
        for (const id of ids) {
          const name=execFileSync('ps',['-p',id,'-o','args='],{encoding:'utf8'})
          if (name.includes('node')) worker=Number(id)
        }
      } catch {}
      if (worker) {
        try {
          const ids = execFileSync('pgrep', ['-P', String(worker)], {encoding:'utf8'}).trim().split('\n')
          cli = ids.find(id => execFileSync('ps', ['-p', id, '-o', 'args='], {encoding:'utf8'})
            .includes('/travel-memory-new-review.mjs'))
        } catch {}
      }
      if (scratch && worker && cli) break
    }
    assert(scratch && worker && cli,'fixture worker and review CLI did not start')
    child.kill('SIGTERM')
    const exit=await new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})))
    assert.equal(exit.code,143)
    assert(!(await scratchNames()).has(scratch),'scratch directory remains')
    assert.throws(()=>process.kill(worker,0),{code:'ESRCH'})
    assert.throws(()=>process.kill(Number(cli),0),{code:'ESRCH'})
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
})
