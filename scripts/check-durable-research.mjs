// Disposable PostgreSQL over a private Unix socket. Never use production env.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import pg from 'pg'
const dir=mkdtempSync('/tmp/durable-research-'),db=dir+'/db',port=54829
const pool=new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})
let started=false, server
const secret='isolated-durable-research-test-only-0123456789'
try{
  execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
  execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h '' -k "+dir+' -p '+port,'-w','start'])
  started=true
  Object.assign(process.env,{DATABASE_URL:'postgresql://postgres@localhost:'+port+'/postgres?host='+encodeURIComponent(dir),DATABASE_CA_CERT:'',
    AGENT_JOBS:'1',AGENT_JOB_QUEUE:'vercel',AGENT_REPORT_JOBS:'1',AGENT_LONG_RESEARCH:'1',VERCEL:'0',
    AUTOMATION_SCHEDULER:'1',AUTOMATION_SCHEDULER_SECRET:secret,AGENT_APPROVAL_PERSISTENCE:'0',AGENT_METRICS:'0',MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',
    ZHIPU_API_KEY:'offline-fixture-only',ZHIPU_BASE_URL:'https://fixture.invalid',DEEPSEEK_API_KEY:'',
    UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',BRAVE_SEARCH_API_KEY:''})
  const {handleChat}=await import('../server/index.mjs')
  const {issueModelToken}=await import('../server/model-access.mjs')
  const {jobStore}=await import('../server/agent-job-store.mjs')
  const {createAgentJobsHandler}=await import('../server/agent-jobs.mjs')
  const {createJobNotifier,consumeJobMessage,sweepResearchOutbox}=await import('../server/agent-job-queue.mjs')
  const {createSchedulerHandler}=await import('../server/automation-scheduler.mjs')
  const {advanceResearch,makeResearchPayload,researchProduct}=await import('../server/durable-research.mjs')
  await pool.query('create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key)')
  for(const file of ['20261226141651_agent_jobs.sql','20261226141701_agent_job_queue_dispatch.sql'])await pool.query(readFileSync(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'))
  await pool.query('create role service_role; create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]); create table storage.objects(bucket_id text)')
  await pool.query(readFileSync(new URL('../supabase/migrations/20261226124859_cloud_generated_reports.sql',import.meta.url),'utf8'))
  await pool.query('alter table public.bluecloud_generated_reports add column deleted_at timestamptz')
  await pool.query(readFileSync(new URL('../supabase/migrations/20261226143911_report_job_product.sql',import.meta.url),'utf8'))
  // Verify the least-privilege worker can update the existing JSONB progress
  // column (the existing optional role needs this extra column grant).
  await pool.query(`create role isolated_research_worker noinherit nobypassrls;
    grant usage on schema bluecloud_jobs to isolated_research_worker;
    grant select on bluecloud_jobs.runs to isolated_research_worker;
    grant update(state,payload,files,pending,attempts,lease,available_at,updated_at,dispatch_id,dispatch_sent_at,product_context)
      on bluecloud_jobs.runs to isolated_research_worker;
    create policy isolated_research_read on bluecloud_jobs.runs for select to isolated_research_worker using(true);
    create policy isolated_research_update on bluecloud_jobs.runs for update to isolated_research_worker using(true) with check(true)`)
  const a=randomUUID(),b=randomUUID(),key=randomUUID()
  await pool.query('insert into auth.users values($1),($2)',[a,b])
  const store=jobStore(pool,{queueDispatch:true}),messages=[]
  let notifyFailure=false
  const notify=createJobNotifier(store,{send:async(_,data)=>{if(notifyFailure)throw Error('temporary queue outage');messages.push(data)}})
  const api=createAgentJobsHandler({secret,store,notify,productEnabled:true})
  const scheduler=createSchedulerHandler({env:process.env,makeStore:()=>{throw Error('research sweep must not run automation')},
    makeResearchStore:()=>store,sweepResearch:jobs=>sweepResearchOutbox(jobs,notify)})
  server=createServer((req,res)=>{
    if(req.url.startsWith('/api/chat'))void handleChat(req,res).catch(()=>res.end())
    else if(req.url.startsWith('/api/automation'))void scheduler(req,res)
    else void api(req,res)
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const base='http://127.0.0.1:'+server.address().port
  const token=owner=>issueModelToken({secret,userId:owner})
  const body={model:'zhipu',modelToken:token(a),messages:[{role:'user',content:'后台深度调研：对比 A、B 和 C 的功能'}],runId:1,
    reportExport:{conversationId:9,key}}
  // Product route exercises actual auth, quota, enqueue, SSE; local non-Vercel
  // notifier honestly reports pending. The private queue dispatch is then
  // exercised with its SDK transport injected (no real Vercel or model usage).
  const send=async(value=body)=>(await fetch(base+'/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)}))
  let response=await send()
  assert.equal(response.status,200)
  let events=await response.text()
  assert.match(events,/后台深度调研任务已保存/)
  assert.match(events,new RegExp(key))
  const list=async(owner=a)=>await (await fetch(base+'/api/agent-jobs?conversationId=9',{headers:{authorization:'Bearer '+token(owner)}})).json()
  let rows=(await list()).jobs
  assert.equal(rows.length,1)
  const id=rows[0].id
  assert.equal((await list(b)).jobs.length,0)
  assert.equal((await store.cancel(b,id)),undefined)
  const repeated=await send()
  assert.equal(repeated.headers.get('X-Quota-Remaining'),null,'existing job is replayed without another quota debit')
  assert.match(await repeated.text(),new RegExp(key))
  assert.equal((await list()).jobs.length,1)
  // Initial dispatch has failed and the browser response has already ended.
  // The authenticated scheduler independently discovers the committed job.
  const unrelated=(await store.enqueue(b,randomUUID(),{conversationId:7,runId:1,formats:['md'],
    report:{title:'普通报告',sections:[{heading:'普通',points:[{text:'不由调研补扫派发',sources:[1]}]}]},sources:[{index:1,title:'资料',url:'https://site.org/'}]},
    {conversationId:7,title:'普通报告',formats:['md']})).job
  const sweep=token=>fetch(base+'/api/automation?scheduler=research-sweep',{method:'POST',headers:{authorization:'Bearer '+token}})
  assert.equal((await sweep(token(a))).status,401)
  notifyFailure=true
  const failedSweep=await sweep(secret)
  assert.equal(failedSweep.status,503)
  assert.deepEqual(await failedSweep.json(),{ok:false,accepted:0,unresolved:1})
  assert.equal(messages.length,0)
  notifyFailure=false
  const first=await (await sweep(secret)).json()
  assert.deepEqual(first,{ok:true,accepted:1,unresolved:0})
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:0,unresolved:0})
  assert.equal(messages.length,1)
  assert.equal(messages[0].jobId,id)
  assert.equal((await store.get(b,unrelated.id)).state,'queued')
  assert.equal((await pool.query('select dispatch_sent_at from bluecloud_jobs.runs where id=$1',[unrelated.id])).rows[0].dispatch_sent_at,null)
  let dispatch=(await pool.query('select dispatch_id,dispatch_sent_at from bluecloud_jobs.runs where id=$1',[id])).rows[0]
  // A delivered job with an active lease must not be woken again even if
  // dispatch and progress look stale. Once expired it can rotate safely.
  const leased=await store.claim(id)
  await pool.query("update bluecloud_jobs.runs set dispatch_sent_at=now()-interval '16 minutes',updated_at=now()-interval '16 minutes' where id=$1",[id])
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:0,unresolved:0})
  await pool.query("update bluecloud_jobs.runs set available_at=now()-interval '1 second' where id=$1",[id])
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:1,unresolved:0})
  const rotated=(await pool.query('select dispatch_id from bluecloud_jobs.runs where id=$1',[id])).rows[0]
  assert.notEqual(rotated.dispatch_id,dispatch.dispatch_id)
  assert.equal(await store.researchCheckpoint(leased,{payload:leased.payload,progress:{}}),undefined)
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:0,unresolved:0})
  assert.equal(messages.length,2)
  // Model an accepted message older than its full 24h TTL, then prove that
  // the same scheduler also rediscovers it without a client.
  await pool.query("update bluecloud_jobs.runs set dispatch_sent_at=now()-interval '25 hours',updated_at=now()-interval '25 hours' where id=$1",[id])
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:1,unresolved:0})
  assert.equal(messages.length,3)
  const seen=new Set(), read=new Set(), files=new Map()
  let aggregate=0
  const deps={
    search:async(_,args)=>{assert.ok(!seen.has(args.query));seen.add(args.query);aggregate+=40000;return {ok:true,output:{results:[{title:'产品公开功能',url:'https://source'+seen.size+'.org/a',snippet:'提供文档编辑功能。'}]}}},
    reader:async url=>{assert.ok(!read.has(url));read.add(url);aggregate+=40000;return {text:'产品提供文档编辑功能，以及多人协作。'}},
    answer:async(question,sources)=>{assert.ok(sources.length>=6);aggregate+=40000;return JSON.stringify({title:'办公软件',summary:'提供文档编辑功能。',sections:[{heading:'功能',points:[{text:'提供文档编辑功能。',sources:[1]}]}]})}
  }
  const reports={async put(owner,file){assert.equal(owner,a);if(files.has(file.id))assert.equal(files.get(file.id).digest,file.digest);files.set(file.id,file)
    await pool.query(`insert into public.bluecloud_generated_reports(owner_id,file_id,conversation_id,run_id,name,format,sha256,size_bytes,report_request_key,ready)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,true) on conflict(owner_id,file_id) do nothing`,
      [owner,file.id,file.conversationId,file.runId,file.name,file.format,file.digest,file.bytes.length,file.reportRequestKey])
    return true}}
  const options={research:(job,options)=>advanceResearch(job,{...deps,...options})}
  let count=0
  // Each callback emulates a distinct fresh process/store. Lease fencing and
  // committed receipts are read from actual PostgreSQL, not JS mocks.
  while(!['succeeded','failed','cancelled'].includes((await store.get(a,id)).state)){
    if(count++>40)throw Error('too many callbacks')
    if(count===1){
      const worker=await pool.connect()
      try{
        await worker.query('set role isolated_research_worker')
        const scoped=jobStore({query:(...args)=>worker.query(...args)},{queueDispatch:true})
        try{await consumeJobMessage(messages[0],scoped,reports,options)}catch(error){assert.match(error.message,/additional work/)}
        assert.equal((await worker.query("select jsonb_array_length(payload->'receipts') as n from bluecloud_jobs.runs where id=$1",[id])).rows[0].n,1)
      }finally{worker.release(true)}
    }else try{await consumeJobMessage(messages[0],jobStore(pool,{queueDispatch:true}),reports,options)}catch(error){assert.match(error.message,/additional work/)}
    if(count===2){
      const before=(await pool.query('select payload from bluecloud_jobs.runs where id=$1',[id])).rows[0].payload
      const script=`import {createHash} from 'node:crypto';
        import {jobPool,jobStore} from './server/agent-job-store.mjs';
        import {consumeJobMessage} from './server/agent-job-queue.mjs';
        import {advanceResearch} from './server/durable-research.mjs';
        const pool=jobPool(),store=jobStore(pool,{queueDispatch:true});
        try {await consumeJobMessage({jobId:process.argv[1]},store,null,{research:(job,options)=>advanceResearch(job,{...options,
          search:async(_,args)=>({ok:true,output:{results:[{title:'产品公开功能',url:'https://child'+createHash('sha256').update(args.query).digest('hex').slice(0,8)+'.org/a',snippet:'提供文档编辑功能。'}]}}),
          reader:async()=>({text:'产品提供文档编辑功能，以及多人协作。'})})})}
        catch(error){if(!error.message.includes('additional work'))throw error}
        finally{await pool.end()}`
      execFileSync(process.execPath,['--input-type=module','-e',script,id],{env:process.env})
      const after=(await pool.query('select payload from bluecloud_jobs.runs where id=$1',[id])).rows[0].payload
      assert.equal(after.receipts.length,before.receipts.length+1)
      assert.deepEqual(after.receipts.slice(0,before.receipts.length),before.receipts)
      assert.deepEqual(after.sources.slice(0,before.sources.length),before.sources)
      aggregate+=40000
    }
    if(count===3){
      // A task whose persisted creation is already over an hour old still
      // resumes from its fenced checkpoint; invocation time, not task age, limits each callback.
      await pool.query("update bluecloud_jobs.runs set created_at=now()-interval '65 minutes' where id=$1",[id])
      const abandoned=await store.claim(id)
      assert.ok(abandoned)
      await pool.query("update bluecloud_jobs.runs set available_at=now()-interval '1 second' where id=$1",[id])
      assert.equal(await store.researchCheckpoint(abandoned,{payload:abandoned.payload,progress:{}}),undefined)
    }
  }
  assert.equal((await store.get(a,id)).state,'succeeded')
  assert.ok(aggregate>300000)
  assert.ok(count>10)
  assert.equal(files.size,1)
  const file=[...files.values()][0]
  assert.match(file.bytes.toString(),/文档编辑功能/)
  for(const delivery of messages)await consumeJobMessage(delivery,store,reports,options)
  assert.equal(files.size,1)
  const delivered=(await list()).jobs.find(job=>job.id===id)
  assert.equal(delivered.state,'succeeded')
  assert.equal(delivered.files[0].file_id,file.id)
  assert.equal(delivered.research_progress.readSuccess,read.size)
  // A second job is cancelled through the real owner API. A stale callback
  // may not checkpoint, synthesize or publish after the cancellation.
  const key2=randomUUID()
  assert.equal((await send({...body,reportExport:{conversationId:9,key:key2}})).status,200)
  const second=(await list()).jobs.find(job=>job.request_key===key2)
  const claim=await store.claim(second.id)
  const cancel=await fetch(base+'/api/agent-jobs?id='+second.id+'&action=cancel',{method:'POST',headers:{authorization:'Bearer '+token(a)}})
  assert.equal(cancel.status,200)
  assert.equal(await store.researchCheckpoint(claim,{payload:claim.payload,progress:{}}),undefined)
  await consumeJobMessage({jobId:second.id},store,reports,options)
  assert.equal((await store.get(a,second.id)).state,'cancelled')
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:0,unresolved:0})
  // Cancel after research has produced a verified report payload, but before
  // file rendering/publication. This is the actual same job state machine.
  const key3=randomUUID()
  assert.equal((await send({...body,reportExport:{conversationId:9,key:key3}})).status,200)
  const third=(await list()).jobs.find(job=>job.request_key===key3)
  const extraDeps={
    search:async(_,args)=>({ok:true,output:{results:[{title:'公开功能',url:'https://cancel'+Buffer.from(args.query).toString('hex').slice(0,20)+'.org/a',snippet:'提供文档编辑功能。'}]}}),
    reader:deps.reader,answer:async()=>JSON.stringify({title:'办公软件',summary:'提供文档编辑功能。',sections:[{heading:'功能',points:[{text:'提供文档编辑功能。',sources:[1]}]}]})
  }
  for(let i=0;i<40&&(await store.get(a,third.id)).step!=='render';i++){
    try {await consumeJobMessage({jobId:third.id},store,reports,{research:(job,options)=>advanceResearch(job,{...extraDeps,...options})})}
    catch(error){assert.match(error.message,/additional work/)}
  }
  assert.equal((await store.get(a,third.id)).step,'render')
  const cancelBeforePublish=await fetch(base+'/api/agent-jobs?id='+third.id+'&action=cancel',{method:'POST',headers:{authorization:'Bearer '+token(a)}})
  assert.equal(cancelBeforePublish.status,200)
  await consumeJobMessage({jobId:third.id},store,reports,options)
  assert.equal(files.size,1)
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:0,unresolved:0})
  // At most two backlog notifications per heartbeat and terminal rows never
  // reappear. No stage is executed by this administrative route.
  const backlog=[]
  for(let i=0;i<3;i++){
    const payload=makeResearchPayload('公开办公软件',{conversationId:11,runId:i},['zhipu'])
    backlog.push((await store.enqueue(b,randomUUID(),payload,researchProduct(payload))).job)
  }
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:2,unresolved:0})
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:1,unresolved:0})
  for(const job of backlog){assert.equal((await store.get(b,job.id)).state,'queued');await store.cancel(b,job.id)}
  assert.deepEqual(await (await sweep(secret)).json(),{ok:true,accepted:0,unresolved:0})
  console.log('Durable research: actual chat/API/database/queue callback passed; '+count+' callbacks, simulated aggregate '+Math.round(aggregate/1000)+'s; offline evidence and one real MD export.')
}finally{
  server?.close()
  await pool.end()
  if(started)execFileSync('pg_ctl',['-D',db,'-m','immediate','-w','stop'])
  rmSync(dir,{recursive:true,force:true})
}
// The product entry owns a process-scoped pg pool. This disposable harness
// exits explicitly after the isolated database has been stopped.
process.exit(0)
