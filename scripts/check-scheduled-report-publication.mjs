// Local disposable PostgreSQL only, no cloud credentials/HTTP or model calls.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {schedulerStore} from '../server/automation-scheduler-store.mjs'
import {jobStore} from '../server/agent-job-store.mjs'
import {runScheduledTick} from '../server/automation-scheduler.mjs'
import {runStep} from '../server/agent-job-runner.mjs'
const dir=mkdtempSync('/tmp/scheduled-report-guard-'),db=dir+'/db',port=54838
const pool=new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})
const q=(sql,p=[])=>pool.query(sql,p)
const id=()=>randomUUID(), owner=id(), other=id(), run=id(), job=id(), file=id()
const taskId='report', conversation=123, stamped=123456, reportRun=9
const task={id:taskId,title:'报告',prompt:'今日报告',status:'已启用',schedule:{cycle:'每天',time:'12:00'}}
const scope={owner,demo:false,projectId:null,conversationId:conversation}
const result={id:conversation,createdAt:stamped,messages:[{role:'user',text:task.prompt,operationId:run,reportExportKey:run,contextScope:scope},{role:'ai',text:'<p>已核验资料</p>',replyToOperationId:run,reportJobKey:run,contextScope:scope}]}
const pending={id:file,format:'md',runId:reportRun,conversationId:conversation,base64:'dA=='}
const populateFile=async(ownerId,fileId,marker,format='md')=>q(`insert into public.bluecloud_generated_reports(owner_id,file_id,conversation_id,run_id,name,format,sha256,size_bytes,scheduled_run_id,report_request_key)
   values($1,$2,$3,$4,'report.'||$5,$5,$6,1,$7,$7)`,[ownerId,fileId,conversation,reportRun,format,'0'.repeat(64),marker])
const ready=(client,ownerId,fileId)=>client.query('update public.bluecloud_generated_reports set ready=true where owner_id=$1 and file_id=$2 returning file_id',[ownerId,fileId])
let started=false,service,otherClient,worker
try {
 execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
 execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h '' -k "+dir+' -p '+port,'-w','start']);started=true
 await q('create role anon;create role authenticated;create role service_role bypassrls login;create schema auth;create table auth.users(id uuid primary key);create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);create table storage.objects(bucket_id text);alter table storage.objects enable row level security')
 for(const f of ['20261226122852_cloud_conversation_history.sql','20261226124851_automation_cloud_history.sql','20261226124859_cloud_generated_reports.sql','20261226130512_cloud_projects.sql','20261226141418_independent_artifacts.sql','20261226141651_agent_jobs.sql','20261226141701_agent_job_queue_dispatch.sql','20261226145708_automation_scheduler.sql','20261226143911_report_job_product.sql','20261227140255_scheduled_report_publication_guard.sql'])
   await q(readFileSync(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'))
 await q(readFileSync(new URL('../docs/background-role.sql',import.meta.url),'utf8'))
 await q('insert into auth.users values($1),($2)',[owner,other])
 await q('select bluecloud_scheduler.activate()')
 await q('insert into public.bluecloud_automation_tasks(owner_id,task_id,payload) values($1,$2,$3)',[owner,taskId,JSON.stringify(task)])
 await q("update public.bluecloud_automation_tasks set scheduler_armed_at=now()-interval '1 minute' where owner_id=$1 and task_id=$2",[owner,taskId])
 await q('insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values($1,$2,$3)',[owner,conversation,JSON.stringify(result)])
 await q(`insert into bluecloud_scheduler.runs(id,owner_id,task_id,scheduled_at,slot_key,definition,state,lease,available_at,result_conversation_id,report_phase,report_research_started,report_deadline,report_prepared,report_job_id,report_conversation_created_at)
   values($1,$2,$3,now(),'slot',$4,'running',gen_random_uuid(),now()+interval '1 minute',$5,'export_pending',true,now()+interval '15 minutes','{}',$6,$7)`,
   [run,owner,taskId,JSON.stringify(task),conversation,job,stamped])
 await q(`insert into bluecloud_jobs.runs(id,owner_id,request_key,fingerprint,payload,pending,state,lease,available_at,product_context) values($1,$2,$3,'hash','{}',$4,'running',gen_random_uuid(),now()+interval '1 minute',$5)`,[job,owner,run,JSON.stringify(pending),JSON.stringify({scheduledRunId:run,conversationId:conversation,formats:['md']})])
 service=new pg.Pool({host:dir,port,database:'postgres',user:'service_role',ssl:false})
 // Existing grants still block direct authenticated/anon access and no public RPC.
 const grants=(await q("select has_function_privilege('authenticated','bluecloud_scheduler.guard_report_publication()','EXECUTE') as auth,has_function_privilege('anon','bluecloud_scheduler.guard_report_publication()','EXECUTE') as anon,has_function_privilege('service_role','bluecloud_scheduler.guard_report_publication()','EXECUTE') as svc,has_table_privilege('authenticated','public.bluecloud_generated_reports','SELECT') as read,has_table_privilege('bluecloud_background','public.bluecloud_generated_reports','UPDATE') as write")).rows[0]
 assert.deepEqual(grants,{auth:false,anon:false,svc:false,read:false,write:false})
 // ordinary report unchanged, different owner's scheduled marker cannot publish.
 const normal=id();await populateFile(other,normal,null);assert.equal((await ready(service,other,normal)).rowCount,1)
 await populateFile(other,id(),run); const foreign=(await q('select file_id from public.bluecloud_generated_reports where owner_id=$1 and scheduled_run_id=$2',[other,run])).rows[0].file_id
 await assert.rejects(ready(service,other,foreign),{code:'23514'})
 await populateFile(owner,file,run)
 // Concurrent task edit row lock: transient failure is error, NOT zero-row cleanup.
 otherClient=await pool.connect();await otherClient.query('begin')
 await otherClient.query('select * from public.bluecloud_automation_tasks where owner_id=$1 and task_id=$2 for update',[owner,taskId])
 await assert.rejects(ready(service,owner,file),{code:'55P03'})
 await otherClient.query('rollback');otherClient.release();otherClient=null
 // Stale queue state is similarly retryable, with bytes not removed.
 await q("update bluecloud_jobs.runs set state='queued',lease=null where id=$1",[job])
 await assert.rejects(ready(service,owner,file),{code:'40001'})
 await q("update bluecloud_jobs.runs set state='running',lease=gen_random_uuid() where id=$1",[job])
 // Two concurrent puts on same ID: both settle same actual ready metadata.
 const both=await Promise.allSettled([ready(service,owner,file),ready(service,owner,file)])
 assert.ok(both.some(r=>r.status==='fulfilled'&&r.value.rowCount===1))
 for(const each of both)if(each.status==='rejected')assert.equal(each.reason.code,'55P03');else assert.equal(each.value.rowCount,1)
 assert.equal((await ready(service,owner,file)).rowCount,1)
 await assert.rejects(service.query('update public.bluecloud_generated_reports set scheduled_run_id=null where owner_id=$1 and file_id=$2',[owner,file]),{code:'23514'})
 // Cancelled pending file, not yet published, must stay private and then permit cleanup.
 const stale=id();await populateFile(owner,stale,run)
 await q("update bluecloud_scheduler.runs set state='cancelled',lease=null where id=$1",[run])
 assert.equal((await ready(service,owner,stale)).rowCount,0)
 assert.equal((await q('select ready from public.bluecloud_generated_reports where owner_id=$1 and file_id=$2',[owner,stale])).rows[0].ready,false)
 assert.equal((await ready(service,owner,file)).rowCount,1) // published file remains
 // Cascade run deletion never turns marker into ordinary report.
 await q('delete from public.bluecloud_automation_tasks where owner_id=$1 and task_id=$2',[owner,taskId])
 assert.equal((await ready(service,owner,stale)).rowCount,0)
 assert.equal((await q('select scheduled_run_id from public.bluecloud_generated_reports where owner_id=$1 and file_id=$2',[owner,stale])).rows[0].scheduled_run_id,run)

 // Full real scheduler-store -> prepared checkpoint -> original job worker
 // -> verified metadata -> linked successful record. Synthetic model receipt
 // and isolated in-memory Storage bytes; no actual network.
 await q('alter role bluecloud_background login')
 worker=new pg.Pool({host:dir,port,database:'postgres',user:'bluecloud_background',ssl:false})
 await assert.rejects(worker.query('update bluecloud_scheduler.runs set report_research_started=false'),{code:'42501'})
 const jobs=jobStore(worker,{queueDispatch:true}), notifications=[]
 const sched=schedulerStore(worker,{scheduledReports:true,reportJobs:jobs,notifyReport:async(o,j)=>{assert.equal(o,owner);assert.ok(['queued','running'].includes(j.state));notifications.push(j.id);return 'accepted'}})
 const makeRun=async (name,overrides={})=>{
  const task={id:name,title:'报告',prompt:'今天发生了什么大事，分析研究形成Markdown报告',status:'已启用',newSessionEachRun:true,schedule:{cycle:'每天',time:'12:00'},...overrides}
  await q('insert into public.bluecloud_automation_tasks(owner_id,task_id,payload) values($1,$2,$3)',[owner,name,JSON.stringify(task)])
  await q("update public.bluecloud_automation_tasks set scheduler_armed_at=now()-interval '1 minute' where owner_id=$1 and task_id=$2",[owner,name])
  const id=randomUUID()
  await q(`insert into bluecloud_scheduler.runs(id,owner_id,task_id,scheduled_at,slot_key,definition) values($1,$2,$3,now(),$4,bluecloud_scheduler.definition($5::jsonb))`,[id,owner,name,id,JSON.stringify(task)])
  return id
 }
 const readRun=async id=>(await q('select * from bluecloud_scheduler.runs where id=$1',[id])).rows[0]
 const wake=async id=>q("update bluecloud_scheduler.runs set available_at=now()-interval '1 second' where id=$1",[id])
 const source={index:1,title:'真实合成来源',url:'https://example.test/source'}
 let researched=0
 const reportReceipt=async (job,opts)=>{
   assert.equal(opts.prepareScheduledReport,true);researched++
   return {code:'prepared_report',durationMs:100,prepared:{runId:Date.now(),formats:['md'],report:{title:'合成报告',summary:'依据来源',sections:[{heading:'资料',points:[{text:'依据来源',sources:[1]}]}],complete:true,uncertain:[],limitations:[]},sources:[source]},text:'<p>依据来源</p>',plainText:'依据来源',sources:[{title:source.title,url:source.url,kind:'web'}]}
 }
 const taskRecord=async name=>(await q('select payload from public.bluecloud_automation_tasks where owner_id=$1 and task_id=$2',[owner,name])).rows[0].payload.records??[]
 const first=await makeRun('real-report')
 assert.equal(await runScheduledTick(sched,reportReceipt),true)
 let actual=await readRun(first)
 assert.equal(actual.report_phase,'export_pending');assert.ok(actual.report_prepared.conversationId);assert.equal(actual.attempts,1);assert.equal(researched,1)
 assert.equal((await taskRecord('real-report')).length,0,'prepare is not delivery')
 const deadline=actual.report_deadline.toISOString(), resultCid=Number(actual.result_conversation_id)
 assert.equal(await runScheduledTick(sched,reportReceipt),true)
 actual=await readRun(first);assert.ok(actual.report_job_id);assert.equal(actual.report_deadline.toISOString(),deadline);assert.equal(actual.attempts,1);assert.equal(researched,1)
 assert.equal(notifications.length,1)
 const exportId=actual.report_job_id
 const objects=new Map()
 const reports={
  async put(o,f){
   assert.equal(o,owner);assert.equal(f.scheduledRunId,first)
   await service.query(`insert into public.bluecloud_generated_reports(owner_id,file_id,conversation_id,run_id,name,format,sha256,size_bytes,scheduled_run_id,report_request_key)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) on conflict do nothing`,[o,f.id,f.conversationId,f.runId,f.name,f.format,f.digest,f.bytes.length,f.scheduledRunId])
   objects.set(f.id,Buffer.from(f.bytes))
   return (await ready(service,o,f.id)).rowCount===1
  }
 }
 assert.equal(await runStep({...jobs,claim:()=>jobs.claim(exportId)},reports),'rendered')
 // Real bytes persisted, but simulate queue worker dying before published()
 // acknowledges the last checkpoint. Scheduler must prove actual READY
 // metadata independently instead of counting a technical pending state.
 const lostAck=await jobs.claim(exportId)
 const {validatedReport}=await import('../server/cloud-generated-reports.mjs')
 const pendingFile=validatedReport(lostAck.pending,{reportRequestKey:first,scheduledRunId:first})
 assert.equal(await reports.put(owner,pendingFile),true)
 assert.equal((await q('select state from bluecloud_jobs.runs where id=$1',[exportId])).rows[0].state,'running')
 assert.equal(objects.size,1);assert.ok([...objects.values()][0].length>0)
 // Cron may be delayed after actual ready publication; deadline remains a
 // hard guard on new publication, but prior delivered bytes may settle now.
 await q("update bluecloud_scheduler.runs set report_deadline=now()-interval '1 second' where id=$1",[first]);await wake(first)
 assert.equal(await runScheduledTick(sched,reportReceipt),true)
 actual=await readRun(first);assert.equal(actual.state,'succeeded');assert.equal(actual.report_prepared,null);assert.equal(actual.attempts,1)
 const records=await taskRecord('real-report');assert.equal(records.length,1);assert.equal(records[0].status,'成功');assert.equal(records[0].conversationId,resultCid)
 const saved=(await q('select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[owner,resultCid])).rows[0].payload
 assert.equal(saved.messages.length,2);assert.equal(saved.messages[0].operationId,first);assert.equal(saved.messages[0].reportExportKey,first);assert.equal(saved.messages[1].reportJobKey,first);assert.equal(saved.messages[1].replyToOperationId,first)
 assert.equal(researched,1);assert.equal(await runScheduledTick(sched,reportReceipt),false)
 assert.ok(await jobs.published(lostAck),'legitimate late queue acknowledgement preserves already published file')
 // Lost research lease before checkpoint is terminal unknown, never a repeat.
 const lost=await makeRun('lost-report')
 const lease=await sched.claim();assert.equal(lease.id,lost);assert.equal(await sched.markReportResearch(lease),true);await wake(lost)
 assert.equal(await runScheduledTick(sched,reportReceipt),true);assert.equal((await readRun(lost)).result_code,'report_preparation_unknown');assert.equal(researched,1)
 // Deleted result conversation before queue delivery cannot be re-created.
 const deleted=await makeRun('deleted-report')
 assert.equal(await runScheduledTick(sched,reportReceipt),true);const deletedCid=(await readRun(deleted)).result_conversation_id
 await q('delete from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[owner,deletedCid])
 assert.equal(await runScheduledTick(sched,reportReceipt),true);assert.equal((await readRun(deleted)).state,'cancelled');assert.equal(researched,2)
 assert.equal((await q('select count(*)::int n from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[owner,deletedCid])).rows[0].n,0)
 // Expired prepared result with no job never enqueues, model count stable.
 const timeout=await makeRun('timeout-report');assert.equal(await runScheduledTick(sched,reportReceipt),true)
 await q("update bluecloud_scheduler.runs set report_deadline=now()-interval '1 second' where id=$1",[timeout])
 assert.equal(await runScheduledTick(sched,reportReceipt),true);assert.equal((await readRun(timeout)).result_code,'report_export_unknown');assert.equal(researched,3)
 assert.equal((await q('select count(*)::int n from bluecloud_jobs.runs where owner_id=$1 and request_key=$2',[owner,timeout])).rows[0].n,0)

 // Notification loss: transaction commits one immutable bound job; later
 // wake reuses the same ID and does not repeat preparation/model calls.
 const notifyLost=await makeRun('notification-lost')
 const broken=schedulerStore(worker,{scheduledReports:true,reportJobs:jobs,notifyReport:async()=>{throw Error('synthetic notification not confirmed')}})
 assert.equal(await runScheduledTick(broken,reportReceipt),true)
 assert.equal(await runScheduledTick(broken,reportReceipt),true)
 const lostJob=(await readRun(notifyLost)).report_job_id;assert.ok(lostJob)
 const beforeNotify=notifications.length
 await wake(notifyLost);assert.equal(await runScheduledTick(sched,reportReceipt),true)
 assert.equal(notifications.length,beforeNotify+1);assert.equal(notifications.at(-1),lostJob);assert.equal(researched,4)
 assert.equal((await q('select count(*)::int n from bluecloud_jobs.runs where owner_id=$1 and request_key=$2',[owner,notifyLost])).rows[0].n,1)
 // Pause before any rendering. Existing job runner must cancel rather than
 // spend resources rendering obsolete output.
 await q(`update public.bluecloud_automation_tasks set payload=jsonb_set(payload,'{status}','"已暂停"') where owner_id=$1 and task_id='notification-lost'`,[owner])
 assert.equal(await runStep({...jobs,claim:()=>jobs.claim(lostJob)},reports),'cancelled')
 assert.equal((await q('select state from bluecloud_jobs.runs where id=$1',[lostJob])).rows[0].state,'cancelled')
 await wake(notifyLost);assert.equal(await runScheduledTick(sched,reportReceipt),true)
 assert.equal((await readRun(notifyLost)).state,'cancelled')

 // A partially delivered multi-format job must remain failure but preserve
 // real successful bytes, and the old user retry cannot reset its attempts.
 const partial=await makeRun('partial-report',{prompt:'帮我调研今日新闻，生成一份报告，Word和Markdown'})
 const partialReceipt=async (job,opts)=>{const result=await reportReceipt(job,opts);result.prepared.formats=['docx','md'];return result}
 assert.equal(await runScheduledTick(sched,partialReceipt),true);assert.equal(await runScheduledTick(sched,partialReceipt),true)
 const partialJob=(await readRun(partial)).report_job_id
 const partialObjects=new Map()
 const generalReports={async put(o,f){
   await service.query(`insert into public.bluecloud_generated_reports(owner_id,file_id,conversation_id,run_id,name,format,sha256,size_bytes,scheduled_run_id,report_request_key)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) on conflict do nothing`,[o,f.id,f.conversationId,f.runId,f.name,f.format,f.digest,f.bytes.length,f.scheduledRunId])
   partialObjects.set(f.id,Buffer.from(f.bytes))
   const saved=(await ready(service,o,f.id)).rowCount===1
   if(!saved)partialObjects.delete(f.id)
   return saved
 }}
 assert.equal(await runStep({...jobs,claim:()=>jobs.claim(partialJob)},generalReports),'rendered')
 assert.equal(await runStep({...jobs,claim:()=>jobs.claim(partialJob)},generalReports),'published')
 await q("update bluecloud_jobs.runs set state='failed',attempts=3 where id=$1",[partialJob])
 assert.equal(await jobs.retry(owner,partialJob),undefined,'legacy retry cannot resurrect scheduled job')
 await wake(partial);assert.equal(await runScheduledTick(sched,partialReceipt),true)
 const partialRun=await readRun(partial)
 assert.equal(partialRun.result_code,'report_export_partial');assert.equal(partialRun.state,'failed');assert.equal(partialRun.attempts,1)
 const pr=await taskRecord('partial-report');assert.equal(pr[0].status,'失败');assert.ok(pr[0].conversationId)
 assert.equal(partialObjects.size,1);assert.equal((await q('select ready from public.bluecloud_generated_reports where owner_id=$1 and file_id=$2',[owner,[...partialObjects.keys()][0]])).rows[0].ready,true)
 // Same legacy retry still works for a normal report job.
 const legacy=(await jobs.enqueue(owner,id(),{conversationId:1,runId:1,formats:['md'],sources:[source],report:{title:'普通',sections:[]}})).job
 await q("update bluecloud_jobs.runs set state='failed',attempts=3 where id=$1",[legacy.id])
 assert.equal((await jobs.retry(owner,legacy.id)).state,'queued')
 // Existing tagged pending bytes with cancellation: guard denies visibility,
 // cleanup is scoped to the unpublished ID, then no bounded retry is reset.
 const pendingRun=await makeRun('pending-cancel')
 assert.equal(await runScheduledTick(sched,reportReceipt),true);assert.equal(await runScheduledTick(sched,reportReceipt),true)
 const pendingJob=(await readRun(pendingRun)).report_job_id
 assert.equal(await runStep({...jobs,claim:()=>jobs.claim(pendingJob)},generalReports),'rendered')
 const pendingMeta=(await q('select pending from bluecloud_jobs.runs where id=$1',[pendingJob])).rows[0].pending
 await q(`update public.bluecloud_automation_tasks set payload=jsonb_set(payload,'{status}','"已暂停"') where owner_id=$1 and task_id='pending-cancel'`,[owner])
 await wake(pendingRun);assert.equal(await runScheduledTick(sched,reportReceipt),true)
 assert.equal((await readRun(pendingRun)).state,'cancelled')
 assert.equal(await runStep({...jobs,claim:()=>jobs.claim(pendingJob)},generalReports),'cancelled')
 assert.equal((await q('select state from bluecloud_jobs.runs where id=$1',[pendingJob])).rows[0].state,'cancelled')
 assert.equal((await q('select ready from public.bluecloud_generated_reports where owner_id=$1 and file_id=$2',[owner,pendingMeta.id])).rows[0].ready,false)
 assert.equal(partialObjects.has(pendingMeta.id),false)
 assert.equal(partialObjects.size,1,'previous actual partial file unaffected')
 assert.equal(researched,6)

 // Existing target: immutable createdAt, explicit scope, same numeric ID
 // belonging to another account is never read/overwritten.
 const target=9876, existingAt=1234
 await q('insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values($1,$3,$4),($2,$3,$5)',
  [owner,other,target,JSON.stringify({id:target,createdAt:existingAt,title:'原会话',messages:[{role:'user',text:'原消息'}]}),JSON.stringify({id:target,createdAt:existingAt,title:'其他账号',messages:[{role:'user',text:'不应访问'}]})])
 const existing=await makeRun('existing-report',{newSessionEachRun:false,targetConversationId:target})
 assert.equal(await runScheduledTick(sched,reportReceipt),true)
 assert.equal(Number((await readRun(existing)).result_conversation_id),target)
 assert.equal((await q('select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[owner,target])).rows[0].payload.messages.length,3)
 assert.equal((await q('select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[other,target])).rows[0].payload.messages.length,1)
 // An atomic bind rejection must roll back the newly inserted queue job.
 const badJobs={...jobs,enqueueInTransaction:(client,o,k,p,product)=>jobs.enqueueInTransaction(client,o,k,p,{...product,scheduledRunId:randomUUID()})}
 const badStore=schedulerStore(worker,{scheduledReports:true,reportJobs:badJobs,notifyReport:async()=>{throw Error('must not notify invalid bind')}})
 assert.equal(await runScheduledTick(badStore,reportReceipt),true)
 assert.equal((await q('select count(*)::int n from bluecloud_jobs.runs where owner_id=$1 and request_key=$2',[owner,existing])).rows[0].n,0)
 await wake(existing);assert.equal(await runScheduledTick(sched,reportReceipt),true);assert.ok((await readRun(existing)).report_job_id)
 // Another slot of the same task due during pending export does not start.
 const secondSlot=id()
 await q(`insert into bluecloud_scheduler.runs(id,owner_id,task_id,scheduled_at,slot_key,definition)
    select $1::uuid,owner_id,task_id,now(),$1::uuid::text,definition from bluecloud_scheduler.runs where id=$2`,[secondSlot,existing])
 assert.equal(await sched.claim(),null)
 // Disable feature while work remains pending. Do not replay model or queue.
 await wake(existing)
 const off=schedulerStore(worker)
 assert.equal(await runScheduledTick(off,reportReceipt),true)
 assert.equal((await readRun(existing)).state,'cancelled');assert.equal((await readRun(existing)).report_prepared,null)
 // Cancel the synthetic follow-up slot before proceeding.
 await q(`update public.bluecloud_automation_tasks set payload=jsonb_set(payload,'{status}','"已暂停"') where owner_id=$1 and task_id='existing-report'`,[owner])
 assert.equal(await runScheduledTick(off,reportReceipt),true)
 assert.equal((await readRun(secondSlot)).state,'cancelled')
 // Project archive after prepare; worker must fail closed before rendering.
 const projectId=12345
 await q('insert into public.bluecloud_projects(owner_id,project_id,payload) values($1,$2,$3)',[owner,projectId,JSON.stringify({id:projectId,title:'合成项目',archived:false})])
 const projectRun=await makeRun('project-report',{projectId});assert.equal(await runScheduledTick(sched,reportReceipt),true)
 assert.equal(Number((await readRun(projectRun)).report_project_id),projectId)
 assert.equal(await runScheduledTick(sched,reportReceipt),true);const projectJob=(await readRun(projectRun)).report_job_id
 await q("update public.bluecloud_projects set payload=jsonb_set(payload,'{archived}','true') where owner_id=$1 and project_id=$2",[owner,projectId])
 assert.equal(await runStep({...jobs,claim:()=>jobs.claim(projectJob)},generalReports),'cancelled')
 await wake(projectRun);assert.equal(await runScheduledTick(sched,reportReceipt),true);assert.equal((await readRun(projectRun)).state,'cancelled')
 // Administrator deactivation must scrub a prepared unqueued result too.
 const adminStop=await makeRun('admin-stop');assert.equal(await runScheduledTick(sched,reportReceipt),true)
 assert.ok((await readRun(adminStop)).report_prepared)
 await q('select bluecloud_scheduler.deactivate()')
 assert.equal((await readRun(adminStop)).state,'cancelled');assert.equal((await readRun(adminStop)).report_prepared,null)
 assert.equal(researched,9)
 console.log('Scheduled real store/queue/file lifecycle, exact operation, deadline, no repeat, deleted target, expired no enqueue passed')
 console.log('Scheduled marker, service grants, existing normal publication, owner binding, concurrent locks, stale checkpoint, same file concurrency, cancellation and cascade passed')
}finally{
 if(otherClient){await otherClient.query('rollback');otherClient.release()}
 await worker?.end();await service?.end();await pool.end()
 if(started)execFileSync('pg_ctl',['-D',db,'-m','immediate','-w','stop'])
 rmSync(dir,{recursive:true,force:true})
}
