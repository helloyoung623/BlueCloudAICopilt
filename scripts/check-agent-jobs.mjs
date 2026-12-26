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
import { enqueuePreparedReport } from '../server/report-job-product.mjs'
import { createJobNotifier, consumeJobMessage, queueRetry, JOB_TOPIC } from '../server/agent-job-queue.mjs'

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
  await pool.query(readFileSync(new URL('../supabase/migrations/20261226141651_agent_jobs.sql',import.meta.url),'utf8'))
  await pool.query(readFileSync(new URL('../supabase/migrations/20261226141701_agent_job_queue_dispatch.sql',import.meta.url),'utf8'))
  await pool.query('create role service_role; create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]); create table storage.objects(bucket_id text)')
  await pool.query(readFileSync(new URL('../supabase/migrations/20261226124859_cloud_generated_reports.sql',import.meta.url),'utf8'))
  await pool.query('alter table public.bluecloud_generated_reports add column deleted_at timestamptz')
  await pool.query(readFileSync(new URL('../supabase/migrations/20261226143911_report_job_product.sql',import.meta.url),'utf8'))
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
      return res.end(JSON.stringify(req.method === 'GET' ? [metadata] : req.method === 'PATCH' ? {file_id:metadata.file_id} : {}))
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
  // Simulated queue transport with real Postgres outbox and worker steps.
  const queueStore = jobStore(pool,{queueDispatch:true})
  const queued = (await queueStore.enqueue(a,randomUUID(),payload)).job
  const unrelated = (await queueStore.enqueue(b,randomUUID(),payload)).job
  const sent = new Set(), publishAttempts = []
  const notify = createJobNotifier(queueStore,{send(topic,message,options) {
    assert.equal(topic,JOB_TOPIC)
    assert.deepEqual(message,{jobId:queued.id})
    assert.ok(!JSON.stringify(message).includes('private'))
    publishAttempts.push(options.idempotencyKey)
    sent.add(options.idempotencyKey)
    if(publishAttempts.length===1) throw Error('lost acknowledgement')
    return { messageId:'mock' }
  }})
  await assert.rejects(notify(a,queued))
  assert.equal((await queueStore.dispatch(a,queued.id)).dispatch_sent_at,null)
  assert.equal(await queueStore.dispatch(b,queued.id),undefined)
  assert.equal(await notify(a,queued),'accepted')
  assert.equal(await notify(a,queued),'accepted')
  assert.equal(sent.size,1)
  assert.equal(publishAttempts.length,2)
  assert.equal(publishAttempts[0],publishAttempts[1])
  await pool.query("update bluecloud_jobs.runs set dispatch_sent_at=now()-interval '25 hours' where id=$1",[queued.id])
  assert.equal(await notify(a,queued),'accepted')
  assert.equal(sent.size,2)
  const message={jobId:queued.id}
  const consumerUploads=new Map()
  const reportDouble={async put(owner,file) {
    assert.equal(owner,a)
    if(consumerUploads.has(file.id)) assert.equal(consumerUploads.get(file.id),file.digest)
    consumerUploads.set(file.id,file.digest)
    return true
  }}
  const pending = (fn) => assert.rejects(fn,error => queueRetry(error).afterSeconds>=5)
  // Duplicate while an old lease is held makes no progress; later recovery
  // uses the original job id, while the unrelated job is untouched.
  const oldLease=await queueStore.claim(queued.id)
  await pending(()=>consumeJobMessage(message,queueStore,reportDouble))
  await pool.query("update bluecloud_jobs.runs set available_at=now()-interval '1 second' where id=$1",[queued.id])
  await pending(()=>consumeJobMessage(message,queueStore,reportDouble))
  assert.equal(await queueStore.checkpoint(oldLease,{}),undefined)
  assert.equal((await queueStore.get(b,unrelated.id)).state,'queued')
  // Publish the first file, then render the second. Fail publication three
  // times, verifying retry backoff/terminal state, then opt-in retry reuses
  // the pending byte checkpoint but creates a fresh notification generation.
  await pending(()=>consumeJobMessage(message,queueStore,reportDouble))
  await pending(()=>consumeJobMessage(message,queueStore,reportDouble))
  for(let i=0;i<3;i++){
    const action=()=>consumeJobMessage(message,queueStore,{put(){throw Error('offline')}})
    if(i<2) await pending(action); else await action()
    await pool.query("update bluecloud_jobs.runs set available_at=now()-interval '1 second' where id=$1",[queued.id])
  }
  assert.equal((await queueStore.get(a,queued.id)).state,'failed')
  const retried=await queueStore.retry(a,queued.id)
  assert.equal(await notify(a,retried),'accepted')
  assert.equal(sent.size,3)
  await consumeJobMessage(message,queueStore,reportDouble)
  await consumeJobMessage(message,queueStore,reportDouble)
  const done=await queueStore.get(a,queued.id)
  assert.equal(done.state,'succeeded')
  assert.deepEqual(done.files,[...consumerUploads.keys()])
  assert.equal(consumerUploads.size,2)
  await queueStore.cancel(b,unrelated.id)
  await consumeJobMessage({jobId:unrelated.id},queueStore,reportDouble)
  assert.equal((await queueStore.get(b,unrelated.id)).state,'cancelled')
  console.log('Queue outbox, acknowledgement loss, TTL wake, fenced duplicate consumer and retry passed')

  const context={owner:a,key:randomUUID(),conversationId:99,runId:8}
  const prepared={report:{...payload.report,summary:'summary',uncertain:['uncertain'],limitations:['limited']},
    sources:[{...payload.sources[0],body:'source excerpt'}],formats:['md']}
  const delivered=new Set()
  const notifier=createJobNotifier(queueStore,{send(topic,message){assert.equal(topic,JOB_TOPIC);delivered.add(message.jobId);return {messageId:'ok'}}})
  const begin=()=>enqueuePreparedReport(context,prepared,{store:queueStore,notify:notifier})
  const first=await begin(), duplicate=await begin()
  assert.equal(first.accepted,true)
  assert.equal(first.jobId,duplicate.jobId)
  assert.equal(delivered.size,1)
  assert.equal((await queueStore.findProductByKey(a,context.key,99)).id,first.jobId)
  assert.equal(await queueStore.findProductByKey(b,context.key,99),undefined)
  const pendingProduct=await queueStore.listProduct(a,99)
  assert.equal(pendingProduct.length,1)
  assert.equal(pendingProduct[0].state,'queued')
  assert.equal(pendingProduct[0].request_key,context.key)
  assert.equal(pendingProduct[0].notified,true)
  assert.deepEqual(await queueStore.listProduct(b,99),[])
  assert.deepEqual(await queueStore.listProduct(a,100),[])
  let output
  const productReports={ async put(account,file){
    assert.equal(account,a);output=file
    assert.equal(file.reportRequestKey,context.key)
    await pool.query(`insert into public.bluecloud_generated_reports(owner_id,file_id,conversation_id,run_id,name,format,sha256,size_bytes,ready,report_request_key)
      values ($1,$2,$3,$4,$5,$6,$7,$8,true,$9) on conflict do nothing`,[account,file.id,file.conversationId,file.runId,file.name,file.format,file.digest,file.bytes.length,file.reportRequestKey])
    return true
  }}
  await pending(()=>consumeJobMessage({jobId:first.jobId},queueStore,productReports))
  await consumeJobMessage({jobId:first.jobId},queueStore,productReports)
  assert.match(output.bytes.toString(),/summary/)
  assert.match(output.bytes.toString(),/uncertain/)
  assert.match(output.bytes.toString(),/limited/)
  const completed=(await queueStore.listProduct(a,99))[0]
  assert.equal(completed.state,'succeeded')
  assert.equal(completed.files.length,1)
  assert.equal(completed.files[0].file_id,output.id)
  assert.equal((await pool.query('select report_request_key from public.bluecloud_generated_reports where file_id=$1',[output.id])).rows[0].report_request_key,context.key)
  // The production background SQL role needs only the metadata projection,
  // not the report hash or Storage bytes. Exercise actual RLS + column grants.
  await pool.query(`create role local_background; grant usage on schema bluecloud_jobs to local_background;
    grant select on bluecloud_jobs.runs to local_background;
    create policy local_background_runs_read on bluecloud_jobs.runs for select to local_background using (true);
    grant select (owner_id,file_id,ready,name,format,size_bytes,created_at) on public.bluecloud_generated_reports to local_background;
    create policy local_background_reports_read on public.bluecloud_generated_reports for select to local_background using (ready is true)`)
  const restricted=await pool.connect()
  try {
    await restricted.query('set role local_background')
    const projection=jobStore({query:restricted.query.bind(restricted)})
    assert.equal((await projection.listProduct(a,99))[0].files[0].file_id,output.id)
    assert.deepEqual(await projection.listProduct(b,99),[])
    await assert.rejects(restricted.query('select report_request_key from public.bluecloud_generated_reports'),{code:'42501'})
    await assert.rejects(restricted.query('select sha256 from public.bluecloud_generated_reports'),{code:'42501'})
    await assert.rejects(restricted.query('update public.bluecloud_generated_reports set ready=false'),{code:'42501'})
  } finally { restricted.release(true) }
  await pool.query("update bluecloud_jobs.runs set updated_at=now()-interval '8 days' where id=$1",[first.jobId])
  await queueStore.purge()
  assert.equal((await queueStore.listProduct(a,99))[0].files[0].file_id,output.id)
  await pool.query('update public.bluecloud_generated_reports set ready=false where owner_id=$1 and file_id=$2',[a,output.id])
  assert.deepEqual(await queueStore.listProduct(a,99),[])
  console.log('Product entry admission, independent consumer, account-isolated durable file routing, expiry and deletion projection passed')
  await pool.query('delete from auth.users')
  assert.equal((await pool.query('select * from bluecloud_jobs.runs')).rowCount,0)
  console.log('Postgres job isolation, fencing, retries, recovery, quota and cleanup passed')
} finally {
  await pool.end()
  if (started) execFileSync('pg_ctl',['-D',db,'-m','fast','-w','stop'])
  rmSync(dir,{recursive:true,force:true})
}
