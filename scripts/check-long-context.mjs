// Disposable Unix-socket PostgreSQL only. No production access or paid model.
// Validate that persisted public evidence survives fresh Node worker processes.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { jobStore } from '../server/agent-job-store.mjs'
import { recoverArchivedEvidence } from '../server/evidence-context.mjs'
import { consumeJobMessage } from '../server/agent-job-queue.mjs'
import { advanceResearch } from '../server/durable-research.mjs'
import { buildReportPrompt } from '../server/report-build.mjs'
import { MODEL_LIMIT } from '../server/turn-context.mjs'
const dir=mkdtempSync('/tmp/long-context-'),db=dir+'/db',port=54831
const pool=new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})
let started=false
const urls=Array.from({length:10},(_,i)=>'https://fixture'+i+'.research-source.org/article')
const exact=i=>'关键验证字段ALPHA：第'+i+'篇资料确认项目进度。'
try{
  execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
  execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h '' -k "+dir+' -p '+port,'-w','start'])
  started=true
  await pool.query('create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key)')
  for(const migration of ['20261226141651_agent_jobs.sql','20261226141701_agent_job_queue_dispatch.sql','20261226143911_report_job_product.sql']){
    // Product-context migration also adds a report key. Only the schema
    // definition it references is required in this isolated evidence test.
    if(migration.includes('product'))await pool.query('create table public.bluecloud_generated_reports(file_id uuid)')
    await pool.query(readFileSync(new URL('../supabase/migrations/'+migration,import.meta.url),'utf8'))
  }
  const owner=randomUUID()
  await pool.query('insert into auth.users values($1)',[owner])
  const question='请深度研究十篇网页关键验证字段ALPHA，并保留来源。'
  const sources=urls.map((url,i)=>({url,title:'公开资料'+i,snippet:'关键验证字段ALPHA',query:'关键验证字段'}))
  const payload={type:'public-research-v1',question,conversationId:12,runId:1,modelIds:['zhipu'],
    queries:['关键验证字段'],subjects:['关键验证字段'],facets:[],focus:[],maxSearches:1,maxReads:10,
    receipts:[{kind:'search',query:'关键验证字段',ok:true,count:10}],sources,stage:'read',formats:['md']}
  const store=jobStore(pool,{queueDispatch:true})
  const {job}=await store.enqueue(owner,randomUUID(),payload,{conversationId:12,title:'公开研究',formats:['md'],researchProgress:{stage:'read'}})
  const childEnv={...process.env,DATABASE_URL:'postgresql://postgres@localhost:'+port+'/postgres?host='+encodeURIComponent(dir),DATABASE_CA_CERT:'',AGENT_JOBS:'1'}
  const script=`import {Readable} from 'node:stream';
    import {jobPool,jobStore} from './server/agent-job-store.mjs';
    import {consumeJobMessage} from './server/agent-job-queue.mjs';
    import {advanceResearch} from './server/durable-research.mjs';
    import {readPage} from './server/web-reader.mjs';
    const pool=jobPool(),store=jobStore(pool,{queueDispatch:true}),id=process.argv[1];
    try{await consumeJobMessage({jobId:id},store,null,{research:(job,options)=>advanceResearch(job,{...options,
      reader:(url,opts)=>readPage(url,{...opts,transport:async()=>{
        const i=Number(new URL(url).hostname.match(/fixture(\\d+)/)[1]);
        const html='<article>'+'普通背景资料。'.repeat(6500)+'关键验证字段ALPHA：第'+i+'篇资料确认项目进度。尾部记录。</article>';
        return Object.assign(Readable.from([Buffer.from(html)]),{statusCode:200,headers:{'content-type':'text/html; charset=utf-8'}})
      }})})})}catch(error){if(!error.message.includes('additional work'))throw error}finally{await pool.end()}`
  let recovered
  for(let i=0;i<10;i++){
    execFileSync(process.execPath,['--input-type=module','-e',script,job.id],{env:childEnv})
    recovered=(await pool.query('select payload from bluecloud_jobs.runs where id=$1',[job.id])).rows[0].payload
    assert.equal(recovered.sources.filter(s=>s.archive).length,i+1)
    for(let j=0;j<=i;j++){
      const receipt=recovered.receipts[j+1]
      const text=recoverArchivedEvidence(recovered.sources,{url:urls[j],sha256:receipt.evidence.sha256})
      assert.ok(text.includes(exact(j)))
      assert.ok(text.endsWith('尾部记录。'))
      assert.ok(text.length>18000)
    }
    assert.ok(Buffer.byteLength(JSON.stringify(recovered))<=240*1024)
  }
  assert.equal(recovered.stage,'synthesize')
  const prompt=buildReportPrompt({question,sources:recovered.sources})
  assert.ok(JSON.stringify({messages:prompt}).length<=MODEL_LIMIT)
  assert.doesNotMatch(JSON.stringify(prompt),/gzip-base64/)
  for(let i=0;i<10;i++)assert.ok(JSON.stringify(prompt).includes(exact(i)))
  try{await consumeJobMessage({jobId:job.id},store,null,{research:(claim,options)=>advanceResearch(claim,{...options,
    answer:async()=>JSON.stringify({title:'公开研究',summary:'十篇资料均包含关键验证字段ALPHA。',sections:[{heading:'验证字段',points:[{text:'公开资料包含关键验证字段ALPHA。',sources:[1,2,3,4,5,6,7,8,9,10]}]}]})})})}
  catch(error){assert.match(error.message,/additional work/)}
  const prepared=(await pool.query('select payload from bluecloud_jobs.runs where id=$1',[job.id])).rows[0].payload
  assert.equal(prepared.sources.length,10)
  assert.doesNotMatch(JSON.stringify(prepared),/gzip-base64/)
  assert.equal((await store.cancel(owner,job.id)).state,'cancelled')
  assert.equal((await pool.query('select payload from bluecloud_jobs.runs where id=$1',[job.id])).rows[0].payload,null)
  console.log('10 real independent Node worker processes retained ten full public page archives in PostgreSQL while model input remained under 96k; final references all ten; cancellation removes task payload.')
}finally{
  await pool.end()
  if(started)execFileSync('pg_ctl',['-D',db,'-m','immediate','-w','stop'])
  rmSync(dir,{recursive:true,force:true})
}
