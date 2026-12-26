// Standalone integration check. Always initialize a disposable Unix-socket-only cluster.
// Never consume the application's DATABASE_URL or Supabase credentials.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { issueModelToken } from '../server/model-access.mjs'
import { createAgentJobsHandler } from '../server/agent-jobs.mjs'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import pg from 'pg'
import { jobStore } from '../server/agent-job-store.mjs'
import { runStep } from '../server/agent-job-runner.mjs'

const dir = mkdtempSync('/tmp/agent-jobs-')
const db = dir + '/db'
const port = 54821
const pool = new pg.Pool({ host: dir, port, database: 'postgres', user: 'postgres', ssl: false })
let started = false
try {
  execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
  execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h '' -k "+dir+' -p '+port,'-w','start'])
  started = true
  await pool.query('create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key)')
  await pool.query(readFileSync(new URL('../supabase/migrations/20261226132524_agent_jobs.sql',import.meta.url),'utf8'))
  const a = randomUUID(), b = randomUUID(), key = randomUUID()
  await pool.query('insert into auth.users values ($1),($2)',[a,b])
  for (const role of ['anon','authenticated']) {
    const client = await pool.connect()
    try {
      await client.query('set role '+role)
      await assert.rejects(client.query('select * from bluecloud_jobs.runs'), { code:'42501' })
    } finally { client.release(true) }
  }
  const store = jobStore(pool)
  const payload = {
    conversationId: 1, runId: 2, formats: ['md','docx'], sources: [{ index:1,title:'source',url:'https://example.org' }],
    report: { title:'private',sections:[{heading:'test',points:[{text:'point',sources:[1]}]}] },
  }
  const duplicates = await Promise.all(Array.from({length:8},()=>store.enqueue(a,key,payload)))
  const { id } = duplicates[0].job
  assert.ok(duplicates.every(r=>r.job.id===id))
  assert.equal((await store.enqueue(a,key,{...payload,runId:3})).status,409)
  assert.equal(await store.get(b,id),undefined)
  assert.equal(await store.cancel(b,id),undefined)
  assert.equal(await store.retry(b,id),undefined)
  assert.doesNotMatch(JSON.stringify(await store.get(a,id)),/private|owner_id|fingerprint|payload|pending/)
  const claims = (await Promise.all([store.claim(),store.claim()])).filter(Boolean)
  assert.equal(claims.length,1)
  const expire = () => pool.query("update bluecloud_jobs.runs set available_at=now()-interval '1 second' where id=$1",[id])
  await expire()
  const second = await jobStore(pool).claim()
  assert.notEqual(second.lease,claims[0].lease)
  assert.equal(await store.checkpoint(claims[0],{ stale:true }),undefined)
  await expire()
  assert.equal((await store.claim()).attempts,3)
  await expire()
  assert.equal(await store.claim(),undefined)
  assert.equal((await store.get(a,id)).state,'failed')
  assert.equal((await store.retry(a,id)).state,'queued')
  const uploads = new Map()
  const storage = { async put(owner,file) {
    assert.equal(owner,a)
    if (uploads.has(file.id)) assert.equal(file.digest,uploads.get(file.id))
    uploads.set(file.id,file.digest)
    return true
  } }
  assert.equal(await runStep(store,storage),'rendered')
  assert.equal(await store.cancel(a,id),undefined)
  // Simulate upload success followed by process loss before acknowledging the step.
  const interrupted = await store.claim()
  await runStep({ claim:()=>interrupted, published:()=>undefined }, storage)
  await expire()
  assert.equal(await runStep(jobStore(pool),storage),'published')
  assert.equal(await store.published(interrupted),undefined)
  assert.equal(uploads.size,1)
  assert.equal(await runStep(store,storage),'rendered')
  for (let i=0;i<3;i++) {
    assert.equal(await runStep(store,{put(){throw Error('offline')}}),'attempt_failed')
    if (!i) assert.equal(await store.claim(),undefined)
    await expire()
  }
  assert.equal((await store.get(a,id)).state,'failed')
  assert.equal((await store.retry(a,id)).step,'publish')
  assert.equal(await runStep(store,storage),'published')
  const result = await store.get(a,id)
  assert.equal(result.state,'succeeded')
  assert.deepEqual(result.files,[...uploads.keys()])
  assert.equal(result.files.length,2)
  const other = (await store.enqueue(b,key,payload)).job
  const running = await store.claim()
  assert.equal((await store.cancel(b,other.id)).state,'cancelled')
  assert.equal(await store.checkpoint(running,{}),undefined)
  assert.equal(await runStep(store,storage),'idle')
  assert.equal((await pool.query('select * from bluecloud_jobs.runs where payload is not null or pending is not null')).rowCount,0)
  const batch = await Promise.all(Array.from({length:21},()=>store.enqueue(a,randomUUID(),payload)))
  assert.equal(batch.filter(r=>r.status===429).length,2)
  await pool.query("update bluecloud_jobs.runs set updated_at=now()-interval '8 days'")
  assert.equal((await store.purge()).rowCount,2)
  // Exercise real HTTP, two separate CLI processes and the Supabase SDK against a loopback double.
  await pool.query('delete from bluecloud_jobs.runs where owner_id=$1',[a])
  const secret = randomUUID()
  const api = createAgentJobsHandler({ secret, store })
  let metadata, upload
  const server = createServer(async (req,res) => {
    if (req.url === '/api/agent-jobs') return api(req,res)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    res.setHeader('Content-Type','application/json')
    if (req.url.startsWith('/rest/v1/bluecloud_generated_reports?')) {
      if (req.method === 'POST') metadata = JSON.parse(bytes)
      if (req.method === 'PATCH') metadata.ready = JSON.parse(bytes).ready
      return res.end(JSON.stringify(req.method === 'GET' ? [metadata] : {}))
    }
    if (req.url === '/storage/v1/object/bluecloud-generated-reports/'+b+'/'+metadata?.file_id) {
      upload = bytes
      return res.end('{}')
    }
    res.writeHead(404)
    res.end('{}')
  })
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  try {
    const base = 'http://127.0.0.1:'+server.address().port
    const response = await fetch(base+'/api/agent-jobs', {
      method:'POST', headers:{ authorization:'Bearer '+issueModelToken({secret,userId:b}), 'idempotency-key':randomUUID() },
      body:JSON.stringify({ ...payload.report, sources:payload.sources, formats:['md'], conversationId:1, runId:2 }),
    })
    assert.equal(response.status,202)
    const { job } = await response.json()
    const connection = 'postgresql://postgres@localhost:'+port+'/postgres?host='+dir
    assert.equal(new pg.Client({connectionString:connection}).host,dir)
    const env = { AGENT_JOBS:'1', DATABASE_URL:connection, SUPABASE_URL:base, SUPABASE_SERVER_SECRET_KEY:'sb_secret_localtest' }
    for (const step of ['rendered','published']) {
      const { stdout } = await promisify(execFile)(process.execPath,['scripts/agent-worker.mjs','--once'],{ env, timeout:15000 })
      assert.equal(JSON.parse(stdout.trim()).result,step)
    }
    assert.equal(metadata.owner_id,b)
    assert.equal(metadata.ready,true)
    assert.match(upload.toString(),/point \[1\]/)
    assert.deepEqual((await store.get(b,job.id)).files,[metadata.file_id])
  } finally {
    server.close()
    server.closeAllConnections()
  }
  await pool.query('delete from auth.users')
  assert.equal((await pool.query('select * from bluecloud_jobs.runs')).rowCount,0)
  console.log('Postgres job isolation, fencing, retries, recovery, quota and cleanup passed')
} finally {
  await pool.end()
  if (started) execFileSync('pg_ctl',['-D',db,'-m','fast','-w','stop'])
  rmSync(dir,{recursive:true,force:true})
}
