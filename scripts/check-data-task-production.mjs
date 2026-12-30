// Fully isolated production-policy simulation. Temporary TLS PostgreSQL on
// loopback, synthetic model credentials and no real Redis/HTTP service. This
// verifies the code path, not Vercel's real runtime or production deployment.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,chmodSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {Readable} from 'node:stream'
import {EventEmitter} from 'node:events'
import pg from 'pg'
import {issueModelToken} from '../server/model-access.mjs'
import {setQuotaStoreForTests} from '../server/quota-store.mjs'
import {createCloudGeneratedReportsHandler} from '../server/cloud-generated-reports.mjs'
import {parseSseBuffer} from '../src/app/chat/agent-events.ts'
const dir=mkdtempSync('/tmp/bc-data-prod-gate-'),db=dir+'/db',port=54839
const pool=new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})
let started=false
const sql=file=>readFileSync(new URL(file,import.meta.url),'utf8')
const question='请计算数组 [2,4,6] 的方差'
const ownerA=randomUUID(),ownerB=randomUUID(),ownerC=randomUUID(),ownerD=randomUUID(),ownerE=randomUUID(),ownerF=randomUUID(),ownerG=randomUUID(),ownerH=randomUUID()
const service=new pg.Pool({host:dir,port,database:'postgres',user:'service_role',ssl:false})
let conversationId=0,modelRequests=0,ordinaryCharges=0
async function fixture(owner,text=question){
  const id=++conversationId,operationId=randomUUID()
  await pool.query('insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values($1,$2,$3)',[owner,id,
    JSON.stringify({id,messages:[{role:'user',text,operationId,contextScope:{owner,conversationId:id,demo:false,projectId:null}}]})])
  return {conversationId:id,operationId}
}
try{
  writeFileSync(dir+'/cert.cnf','[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=localhost\n[v3]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',dir+'/server.key','-out',dir+'/server.crt','-days','1','-config',dir+'/cert.cnf'],{stdio:'ignore'})
  chmodSync(dir+'/server.key',0o600)
  execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
  execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h 127.0.0.1 -k "+dir+' -p '+port+' -c ssl=on -c ssl_cert_file='+dir+'/server.crt -c ssl_key_file='+dir+'/server.key','-w','start'])
  started=true
  await pool.query('create role anon; create role authenticated; create role service_role login bypassrls; create role bluecloud_background login noinherit nobypassrls; create schema auth; create table auth.users(id uuid primary key)')
  await pool.query(sql('../supabase/migrations/20261226122852_cloud_conversation_history.sql'))
  await pool.query(sql('../supabase/migrations/20261226141651_agent_jobs.sql'))
  await pool.query(`create schema bluecloud_scheduler;create table public.bluecloud_automation_tasks(owner_id uuid,payload jsonb);create table bluecloud_scheduler.runs(owner_id uuid,result_conversation_id bigint);grant usage on schema public,bluecloud_scheduler,bluecloud_jobs to bluecloud_background;grant select on public.bluecloud_automation_tasks,bluecloud_scheduler.runs,public.bluecloud_conversations to bluecloud_background;grant update(payload,updated_at) on public.bluecloud_conversations to bluecloud_background;create policy bg_conversation_read on public.bluecloud_conversations for select to bluecloud_background using (exists(select 1 from public.bluecloud_automation_tasks t where t.owner_id=bluecloud_conversations.owner_id and (t.payload->>'sourceConversationId'=bluecloud_conversations.conversation_id::text or t.payload->>'targetConversationId'=bluecloud_conversations.conversation_id::text or exists(select 1 from jsonb_array_elements(case when jsonb_typeof(t.payload->'records')='array' then t.payload->'records' else '[]'::jsonb end) rec where rec->>'conversationId'=bluecloud_conversations.conversation_id::text))) or exists(select 1 from bluecloud_scheduler.runs r where r.owner_id=bluecloud_conversations.owner_id and r.result_conversation_id=bluecloud_conversations.conversation_id));create policy bg_conversation_update on public.bluecloud_conversations for update to bluecloud_background using (exists(select 1 from public.bluecloud_automation_tasks t where t.owner_id=bluecloud_conversations.owner_id and (t.payload->>'sourceConversationId'=bluecloud_conversations.conversation_id::text or t.payload->>'targetConversationId'=bluecloud_conversations.conversation_id::text))) with check (exists(select 1 from public.bluecloud_automation_tasks t where t.owner_id=bluecloud_conversations.owner_id and (t.payload->>'sourceConversationId'=bluecloud_conversations.conversation_id::text or t.payload->>'targetConversationId'=bluecloud_conversations.conversation_id::text)));`);
  await pool.query(sql('../supabase/migrations/20261230162253_data_compute_leases.sql'))
  for(const owner of [ownerA,ownerB,ownerC,ownerD,ownerE,ownerF,ownerG,ownerH])await pool.query('insert into auth.users values($1)',[owner])
  const restricted=new pg.Pool({host:dir,port,database:'postgres',user:'bluecloud_background',ssl:false})
  try{assert.deepEqual((await restricted.query("select current_user,rolbypassrls,has_column_privilege(current_user,'bluecloud_jobs.data_compute_leases','charged_points','UPDATE') as points_update,has_column_privilege(current_user,'bluecloud_jobs.data_compute_leases','state','UPDATE') as state_update,has_table_privilege('authenticated','bluecloud_jobs.data_compute_leases','SELECT') as public_read from pg_roles where rolname=current_user")).rows[0],{current_user:'bluecloud_background',rolbypassrls:false,points_update:false,state_update:true,public_read:false});const inaccessible=await fixture(ownerA);assert.equal((await restricted.query('select 1 from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[ownerA,inaccessible.conversationId])).rowCount,0)}finally{await restricted.end()}
  Object.assign(process.env,{VERCEL_ENV:'production',AGENT_DATA_TASK_LOCAL:'0',AGENT_DATA_TASK_PRODUCTION:'1',AGENT_DATA_TASK_WASM_VERIFIED:'1',
    AGENT_JOBS:'1',DATABASE_URL:'postgresql://bluecloud_background@127.0.0.1:'+port+'/postgres',DATABASE_CA_CERT:readFileSync(dir+'/server.crt','utf8'),
    AGENT_DATA_TASK_DAILY_CALLS:'1',FULL_DAILY_QUOTA_POINTS:'200',CHAT_BURST_FULL_PER_MIN:'30',
    MODEL_SWITCH_SECRET:'synthetic-production-gate-test-only',MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-production-gate-model',
    ZHIPU_BASE_URL:'https://data-production-fixture.test',DEEPSEEK_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',
    AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',SUPABASE_URL:'https://data-production-history.test',SUPABASE_SERVER_SECRET_KEY:'sb_secret_synthetic_data_history',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''})
  setQuotaStoreForTests({name:'memory',consume:async()=>{ordinaryCharges++;throw Error('a production data task must not also charge ordinary memory quota')}})
  const {handleChat}=await import('../server/index.mjs')
  const originalFetch=globalThis.fetch
  let code='const a=[2,4,6]; const avg=a.reduce((s,x)=>s+x,0)/a.length; const v=a.reduce((s,x)=>s+(x-avg)**2,0)/a.length; return {text:"实际方差："+v.toFixed(10)}'
  let readUnavailable=false,replaceAfterCommit=null,replaceBeforeWorker=null,deleteBeforeWorker=null,readCalls=0
  const replace=async(owner,locator)=>service.query('update public.bluecloud_conversations set payload=$3 where owner_id=$1 and conversation_id=$2',[owner,locator.conversationId,{id:locator.conversationId,messages:[{role:'user',text:'新的操作',operationId:randomUUID(),contextScope:{owner,demo:false,conversationId:locator.conversationId,projectId:null}}]}])
  globalThis.fetch=async(url,init)=>{
    const parsed=new URL(url)
    if(parsed.hostname==='data-production-history.test'){
      assert.equal(parsed.pathname,'/rest/v1/bluecloud_conversations');readCalls++
      if(readUnavailable)return new Response('unavailable',{status:503})
      const owner=parsed.searchParams.get('owner_id').slice(3),conversationId=Number(parsed.searchParams.get('conversation_id').slice(3))
      if(replaceAfterCommit?.owner===owner){const result=await pool.query("select state from bluecloud_jobs.data_compute_leases where owner_id=$1 and operation_id=$2",[owner,replaceAfterCommit.locator.operationId]);if(result.rows[0]?.state==='completed'){await replace(owner,replaceAfterCommit.locator);replaceAfterCommit=null}}
      const row=(await service.query('select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[owner,conversationId])).rows[0]
      return Response.json(row??null)
    }
    assert.equal(parsed.hostname,'data-production-fixture.test')
    modelRequests++
    if(replaceBeforeWorker){await replace(replaceBeforeWorker.owner,replaceBeforeWorker.locator);replaceBeforeWorker=null}
    if(deleteBeforeWorker){await service.query('delete from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[deleteBeforeWorker.owner,deleteBeforeWorker.locator.conversationId]);deleteBeforeWorker=null}
    const request=JSON.parse(init.body)
    assert.deepEqual(request.tools.map(t=>t.function.name),['data_compute'])
    return new Response('data: '+JSON.stringify({choices:[{delta:{tool_calls:[{id:'data-'+modelRequests,index:0,type:'function',
      function:{name:'data_compute',arguments:JSON.stringify({code,inputIds:request.messages[1]?.content.includes('\"kind\":\"csv\"')?['d1','d2']:[]})}}]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n')
  }
  async function send(owner,locator,cancel=false,text=question,extra={}){
    const payload={messages:[{role:'user',content:text}],modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,userId:owner}),model:'zhipu',
      dataTaskOperation:locator,runId:1,...extra}
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]),{headers:{},method:'POST',socket:{remoteAddress:'192.0.2.10'}})
    const res=new EventEmitter(),chunks=[],headers={}
    res.writeHead=status=>{res.statusCode=status}
    res.setHeader=(k,v)=>{headers[k]=v}
    res.write=chunk=>{chunks.push(String(chunk));if(cancel&&String(chunk).includes('event: tool.call'))setImmediate(()=>res.emit('close'))}
    res.end=chunk=>{if(chunk)chunks.push(String(chunk))}
    await handleChat(req,res)
    return {status:res.statusCode,headers,raw:chunks.join(''),events:parseSseBuffer(chunks.join('')).events}
  }
  try{
    const a=await fixture(ownerA),first=await send(ownerA,a)
    assert.equal(first.status,200,first.raw)
    assert.equal(first.events.find(e=>e.type==='tool.result')?.data.ok,true,first.raw)
    assert.match(first.events.find(e=>e.type==='run.end').data.plainText,/2\.6666666667/)
    assert.equal(first.headers['X-Data-Task-Remaining-Calls'],'0')
    assert.equal(first.headers['X-Quota-Remaining'],undefined)
    assert.deepEqual((await pool.query('select state,charged_points,reserved_model_requests from bluecloud_jobs.data_compute_leases where owner_id=$1',[ownerA])).rows,[{state:'completed',charged_points:1,reserved_model_requests:1}])
    assert.equal(modelRequests,1);assert.equal(ordinaryCharges,0)
    const repeated=await send(ownerA,a);assert.notEqual(repeated.status,200)
    const another=await fixture(ownerA),daily=await send(ownerA,another);assert.equal(daily.status,429,daily.raw)
    const mismatched=await send(ownerB,a);assert.notEqual(mismatched.status,200)
    assert.equal(modelRequests,1);assert.equal(ordinaryCharges,0)
    code='while(true){}'
    const b=await fixture(ownerB),stopped=await send(ownerB,b,true)
    assert.ok(!stopped.events.some(e=>e.type==='answer.start'||e.type==='report.file'||e.type==='run.end'),stopped.raw)
    assert.equal((await pool.query('select state from bluecloud_jobs.data_compute_leases where owner_id=$1',[ownerB])).rows[0].state,'cancelled')
    assert.equal(modelRequests,2)
    code='return {text:"MUST_NOT_PUBLISH"}'
    const d=await fixture(ownerD);replaceBeforeWorker={owner:ownerD,locator:d};const stale=await send(ownerD,d)
    assert.ok(!stale.events.some(e=>e.type==='report.file'||e.type==='message.delta'&&String(e.data.text).includes('MUST_NOT_PUBLISH')),stale.raw)
    const e=await fixture(ownerE);deleteBeforeWorker={owner:ownerE,locator:e};const deleted=await send(ownerE,e)
    assert.ok(!deleted.events.some(e=>e.type==='report.file'||e.type==='message.delta'&&String(e.data.text).includes('MUST_NOT_PUBLISH')),deleted.raw)
    const f=await fixture(ownerF);replaceAfterCommit={owner:ownerF,locator:f};const afterCommit=await send(ownerF,f)
    assert.equal(replaceAfterCommit,null);assert.ok(!afterCommit.events.some(e=>e.type==='report.file'||e.type==='message.delta'&&String(e.data.text).includes('MUST_NOT_PUBLISH')),afterCommit.raw)
    const g=await fixture(ownerG);readUnavailable=true;const noRead=await send(ownerG,g);readUnavailable=false
    assert.equal(noRead.status,503);assert.equal((await pool.query('select 1 from bluecloud_jobs.data_compute_leases where owner_id=$1',[ownerG])).rowCount,0)
    const mdQuestion='把这两份数据按编号去重关联并统计，输出 Markdown 报告'
    const h=await fixture(ownerH,mdQuestion)
    code='const a=Number(inputs[0].rows[0][1]),b=Number(inputs[1].rows[0][1]);return {tables:[{headers:["编号","合计"],rows:[["K1",a+b]]}]}'
    const completed=await send(ownerH,h,false,mdQuestion,{dataTaskExport:h,materials:{owner:ownerH,demo:false,entries:[{name:'甲.csv',source:'attachment',text:'编号,金额\nK1,2'},{name:'乙.csv',source:'attachment',text:'编号,金额\nK1,3'}]}})
    const file=completed.events.find(e=>e.type==='report.file')?.data;assert.ok(file?.dataTaskReceipt,completed.raw)
    assert.match(Buffer.from(file.base64,'base64').toString(),/\| K1 \| 5 \|/)
    let uploads=0;const readyFiles=new Map();const save=createCloudGeneratedReportsHandler({store:{async put(owner,record,{current}={}){assert.ok(current);if(!await current())return false;if(!readyFiles.has(owner+'/'+record.id)){readyFiles.set(owner+'/'+record.id,record);uploads++}return true}}})
    async function saveFile(owner){const req=Object.assign(Readable.from([JSON.stringify({...file,conversationId:h.conversationId,runId:1})]),{method:'PUT',url:'/api/generated-reports',headers:{authorization:'Bearer '+issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,userId:owner})}});let status;await save(req,{writeHead(s){status=s},end(){}});return status}
    assert.equal(await saveFile(ownerA),409);assert.equal(uploads,0)
    assert.equal(await saveFile(ownerH),200);assert.equal(await saveFile(ownerH),200);assert.equal(uploads,1)
    // Persisted same-run cancellation before a retry is rejected even without
    // a newer user operation; previously published valid artifact is preserved.
    await service.query("update public.bluecloud_conversations set payload=jsonb_set(payload,'{messages}',payload->'messages'||$3::jsonb) where owner_id=$1 and conversation_id=$2",[ownerH,h.conversationId,JSON.stringify([{role:'process',runId:1,stopped:true}])]);assert.equal(await saveFile(ownerH),409);assert.equal(uploads,1)
    await replace(ownerH,h);assert.equal(await saveFile(ownerH),409);assert.equal(uploads,1);assert.ok(readyFiles.has(ownerH+'/'+file.id))
    assert.ok(readCalls>=10)
    const modelsBeforeUnknown=modelRequests
    await pool.query('drop table bluecloud_jobs.data_compute_leases') // disposable fixture only
    const c=await fixture(ownerC),unknown=await send(ownerC,c)
    assert.equal(unknown.status,503,unknown.raw)
    assert.equal(modelRequests,modelsBeforeUnknown);assert.equal(ordinaryCharges,0)
  }finally{globalThis.fetch=originalFetch;setQuotaStoreForTests(null)}
  console.log('PASS: simulated production-policy actual handleChat, real TLS PG restricted role+owner-filtered service read+single charge, real WASM, no Redis/ordinary double charge, duplicate/daily/wrong-scope/unknown DB no model, cancellation, replacement/deletion/unknown read and post-commit fresh fence; signed real MD save with wrong owner/replacement rejected. Real Vercel not tested.')
}finally{
  await service.end().catch(()=>{})
  await pool.end().catch(()=>{})
  if(started)execFileSync('pg_ctl',['-D',db,'-m','immediate','-w','stop'])
  rmSync(dir,{recursive:true,force:true})
}
