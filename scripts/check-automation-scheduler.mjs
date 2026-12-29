// Disposable Unix-socket Postgres only. No application environment/database/model keys.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {schedulerStore} from '../server/automation-scheduler-store.mjs'
import {jobStore} from '../server/agent-job-store.mjs'
const dir=mkdtempSync('/tmp/automation-scheduler-'),db=dir+'/db',port=54836
const pool=new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})
let started=false,workerPool
const now=new Date(Math.floor(Date.now()/60000)*60000)
const earlier=new Date(now-10*60000)
const a=randomUUID(),b=randomUUID()
const task=(id,overrides={})=>({id,title:'定时查询',prompt:'查询测试',status:'已启用',cycle:'每天',description:'测试',icon:'search',schedule:{cycle:'自定义',customUnit:'分',customInterval:5,weekdays:[],monthDays:[],customMonthDays:[],time:'12:00'},...overrides})
const complete={code:'completed',text:'<p>实际测试结果</p>',plainText:'实际测试结果',durationMs:1000}
const sql=async(q,p=[])=>pool.query(q,p)
const row=async(q,p=[])=> (await sql(q,p)).rows[0]
const insert=async(owner,t)=>sql('insert into public.bluecloud_automation_tasks(owner_id,task_id,payload) values($1,$2,$3)',[owner,t.id,JSON.stringify(t)])
const arm=async(owner,id,at=earlier)=>sql('update public.bluecloud_automation_tasks set scheduler_armed_at=$3 where owner_id=$1 and task_id=$2',[owner,id,at])
const due=async(t,anchor,at)=> (await row('select bluecloud_scheduler.slot($1,$2,$3) as key',[JSON.stringify(t),anchor,at])).key
try{
 execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
 execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h '' -k "+dir+' -p '+port,'-w','start']);started=true
 await sql('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]); create table storage.objects(bucket_id text); alter table storage.objects enable row level security')
 for(const f of ['20261226122852_cloud_conversation_history.sql','20261226124851_automation_cloud_history.sql','20261226124859_cloud_generated_reports.sql','20261226130512_cloud_projects.sql','20261226141418_independent_artifacts.sql'])
   await sql(readFileSync(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'))
 await sql('insert into auth.users values ($1),($2)',[a,b])
 await insert(a,task('legacy'))
 await sql(readFileSync(new URL('../supabase/migrations/20261226145708_automation_scheduler.sql',import.meta.url),'utf8'))
 await sql(readFileSync(new URL('../supabase/migrations/20261229025026_automation_once_schedule_year.sql',import.meta.url),'utf8'))
 for(const f of ['20261226141651_agent_jobs.sql','20261226141701_agent_job_queue_dispatch.sql','20261226143911_report_job_product.sql'])
   await sql(readFileSync(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'))
 await sql(readFileSync(new URL('../docs/background-role.sql',import.meta.url),'utf8'))
 // Local cluster trust is solely for the disposable socket test.
 await sql('alter role bluecloud_background login')
 workerPool=new pg.Pool({host:dir,port,database:'postgres',user:'bluecloud_background',ssl:false})
 const workerRole=(await workerPool.query("select current_user,has_schema_privilege(current_user,'bluecloud_scheduler','CREATE') as ddl,has_function_privilege(current_user,'bluecloud_scheduler.activate()','EXECUTE') as activation")).rows[0]
 assert.equal(workerRole.current_user,'bluecloud_background');assert.equal(workerRole.ddl,false);assert.equal(workerRole.activation,false)
 await assert.rejects(workerPool.query('select bluecloud_scheduler.activate()'),{code:'42501'})
 await assert.rejects(workerPool.query('update bluecloud_scheduler.settings set activated_at=now()'),{code:'42501'})
 await assert.rejects(workerPool.query('delete from public.bluecloud_automation_tasks'),{code:'42501'})
 await assert.rejects(workerPool.query('select * from auth.users'),{code:'42501'})
 await assert.rejects(workerPool.query('select * from public.bluecloud_projects'),{code:'42501'})
 await assert.rejects(workerPool.query('select payload from bluecloud_scheduler.project_archive_flags'),{code:'42703'})
 const projectId=123
 await sql('insert into public.bluecloud_projects(owner_id,project_id,payload) values($1,$3,$4),($2,$3,$5)',[a,b,projectId,JSON.stringify({title:'private title A',sourceFiles:['private project contents'],archived:true}),JSON.stringify({title:'private title B',archived:false})])
 const projected=(await workerPool.query('select * from bluecloud_scheduler.project_archive_flags where project_id=$1 order by archived desc',[projectId])).rows
 assert.deepEqual(projected,[{owner_id:a,project_id:String(projectId),archived:true},{owner_id:b,project_id:String(projectId),archived:false}])
 const projectTask=task('archive',{newSessionEachRun:true,projectId})
 assert.equal((await workerPool.query('select bluecloud_scheduler.is_active($1,$2) as active',[a,JSON.stringify(projectTask)])).rows[0].active,false)
 assert.equal((await workerPool.query('select bluecloud_scheduler.is_active($1,$2) as active',[b,JSON.stringify(projectTask)])).rows[0].active,true)

 const reports=jobStore(workerPool,{queueDispatch:true})
 const payload={conversationId:1,runId:1,formats:['md'],sources:[{index:1,title:'source',url:'https://example.org'}],report:{title:'test',sections:[{heading:'test',points:[{text:'point',sources:[1]}]}]}}
 const reportJob=(await reports.enqueue(a,randomUUID(),payload)).job
 assert.ok(reportJob)
 const delivery=await reports.dispatch(a,reportJob.id);assert.ok(delivery.dispatch_id)
 assert.equal((await reports.markDispatched(a,reportJob.id,delivery.dispatch_id)).id,reportJob.id)
 const reportClaim=await reports.claim(reportJob.id);assert.equal(reportClaim.id,reportJob.id)
 assert.ok(await reports.checkpoint(reportClaim,{id:randomUUID()}))
 const reportPublish=await reports.claim(reportJob.id);assert.ok(await reports.published(reportPublish))
 await sql("update bluecloud_jobs.runs set updated_at=now()-interval '8 days' where id=$1",[reportJob.id])
 assert.equal((await reports.purge()).rowCount,1)

 assert.equal((await row("select scheduler_armed_at from public.bluecloud_automation_tasks where task_id='legacy'")).scheduler_armed_at,null)
 assert.equal((await row("select payload->>'status' as status from public.bluecloud_automation_tasks where task_id='legacy'")).status,'已启用')
 for(const role of ['anon','authenticated']){
   const c=await pool.connect()
   try{await c.query('set role '+role);await assert.rejects(c.query('select * from bluecloud_scheduler.runs'),{code:'42501'});await assert.rejects(c.query('select * from bluecloud_scheduler.project_archive_flags'),{code:'42501'});await assert.rejects(c.query("select bluecloud_scheduler.create_result_conversation(gen_random_uuid(),gen_random_uuid(),'[]')"),{code:'42501'})}
   finally{c.release(true)}
 }
 // Migration/deployment alone cannot create a due run or change visible settings.
 await insert(a,task('preactivation'))
 await arm(a,'preactivation')
 assert.equal((await row("select scheduler_armed_at from public.bluecloud_automation_tasks where task_id='preactivation'")).scheduler_armed_at,null)
 assert.equal((await row('select bluecloud_scheduler.discover($1) as n',[now])).n,0)
 const activation=(await row('select bluecloud_scheduler.activate() as t')).t
 assert.ok(activation instanceof Date)
 assert.equal((await row("select scheduler_armed_at from public.bluecloud_automation_tasks where task_id='legacy'")).scheduler_armed_at.toISOString(),activation.toISOString())
 assert.equal((await row("select payload->>'status' as status from public.bluecloud_automation_tasks where task_id='legacy'")).status,'已启用')
 assert.equal((await row('select bluecloud_scheduler.activate() as t')).t.toISOString(),activation.toISOString())
 assert.equal((await row('select bluecloud_scheduler.discover($1) as n',[now])).n,0)
 // Exclude the unchanged historical fixtures from the rest of test scheduling.
 await sql("update public.bluecloud_automation_tasks set payload=jsonb_set(payload,'{status}','\"已暂停\"') where task_id in ('legacy','preactivation')")
 const daily=task('d',{schedule:{...task('x').schedule,cycle:'每天',time:'09:00'}})
 assert.ok(await due(daily,'2026-01-01T00:00Z','2026-01-02T01:00Z'))
 assert.equal(await due(daily,'2026-01-01T00:00Z','2026-01-02T09:00Z'),null)
 const weekly=task('w',{timezone:'UTC+09:00•日本标准时间',schedule:{...daily.schedule,cycle:'每周',weekdays:['周一']}})
 assert.ok(await due(weekly,'2026-01-01T00:00Z','2026-01-05T00:00Z'))
 const monthly=task('m',{schedule:{...daily.schedule,cycle:'每月',monthDays:['5号']}})
 assert.ok(await due(monthly,'2026-01-01T00:00Z','2026-02-05T01:00Z'))
 const annual=task('y',{schedule:{...daily.schedule,cycle:'每年',yearMonth:2,yearDay:'5号'}})
 assert.ok(await due(annual,'2026-01-01T00:00Z','2027-02-05T01:00Z'))
 const once=task('o',{schedule:{...annual.schedule,cycle:'仅一次'}})
 assert.equal(await due(once,'2026-01-01T00:00Z','2027-02-05T01:00Z'),null)
 assert.ok((await row('select bluecloud_scheduler.once_slot($1,$2)<$2::timestamptz as past',[JSON.stringify(once),'2026-03-01T00:00Z'])).past)
 // Newly saved one-time dates keep an explicit year through the actual scheduler.
 const crossYear=task('cross-year',{schedule:{...once.schedule,onceYear:2027,yearMonth:1,yearDay:'1号',time:'00:01'}})
 const crossAnchor='2026-12-29T02:00:00Z', crossSlot='2026-12-31T16:01:00Z'
 assert.equal(await due(crossYear,crossAnchor,'2026-12-30T16:01:00Z'),null)
 assert.equal(await due(crossYear,crossAnchor,crossSlot),'wall:2027-01-01T00:01')
 assert.equal(await due(crossYear,crossAnchor,'2027-12-31T16:01:00Z'),null)
 assert.equal((await row('select bluecloud_scheduler.once_slot($1,$2) as at',[JSON.stringify(crossYear),crossAnchor])).at.toISOString(),'2026-12-31T16:01:00.000Z')
 assert.equal((await row('select bluecloud_scheduler.expired($1,$2,$3) as expired',[JSON.stringify(crossYear),crossAnchor,'2026-12-31T16:05:00Z'])).expired,false)
 assert.equal((await row('select bluecloud_scheduler.expired($1,$2,$3) as expired',[JSON.stringify(crossYear),crossAnchor,'2026-12-31T16:06:00Z'])).expired,true)
 const leapDate=task('leap',{schedule:{...once.schedule,onceYear:2028,yearMonth:2,yearDay:'29号',time:'09:00'}})
 assert.ok(await due(leapDate,'2026-01-01T00:00Z','2028-02-29T01:00Z'))
 assert.equal(await due(leapDate,'2026-01-01T00:00Z','2028-02-28T01:00Z'),null)
 assert.equal((await row('select bluecloud_scheduler.once_slot($1,$2) as at',[JSON.stringify({...leapDate,schedule:{...leapDate.schedule,onceYear:2027}}),'2026-01-01T00:00Z'])).at,null)
 assert.ok(await due({...annual,schedule:{...annual.schedule,onceYear:2026}},'2026-01-01T00:00Z','2027-02-05T01:00Z'), 'annual continues to repeat regardless of onceYear')
 // Actual discovery persists exactly one cross-year run and does not replay it.
 // Roll back only this disposable fixture so the rest of the scheduler suite stays independent.
 const crossClient=await pool.connect()
 try {
   await crossClient.query('begin')
   await crossClient.query('insert into public.bluecloud_automation_tasks(owner_id,task_id,payload) values($1,$2,$3)',[a,crossYear.id,JSON.stringify(crossYear)])
   await crossClient.query('update public.bluecloud_automation_tasks set scheduler_armed_at=$3 where owner_id=$1 and task_id=$2',[a,crossYear.id,crossAnchor])
   await crossClient.query('select bluecloud_scheduler.discover($1)', ['2026-12-30T16:01:00Z'])
   assert.equal((await crossClient.query('select count(*)::int n from bluecloud_scheduler.runs where owner_id=$1 and task_id=$2',[a,crossYear.id])).rows[0].n,0)
   await crossClient.query('select bluecloud_scheduler.discover($1)', [crossSlot])
   await crossClient.query('select bluecloud_scheduler.discover($1)', [crossSlot])
   const discovered=(await crossClient.query('select scheduled_at,slot_key from bluecloud_scheduler.runs where owner_id=$1 and task_id=$2',[a,crossYear.id])).rows
   assert.equal(discovered.length,1)
   assert.equal(discovered[0].scheduled_at.toISOString(),'2026-12-31T16:01:00.000Z')
   assert.equal(discovered[0].slot_key,'wall:2027-01-01T00:01')
 } finally { await crossClient.query('rollback'); crossClient.release() }


 const pacific=task('dst',{timezone:'UTC-08:00•太平洋时间',schedule:{...daily.schedule,time:'01:30'}})
 const dst1=await due(pacific,'2026-01-01T00:00Z','2026-11-01T08:30Z')
 assert.ok(dst1);assert.equal(dst1,await due(pacific,'2026-01-01T00:00Z','2026-11-01T09:30Z'))
 const custom=task('custom',{schedule:{...daily.schedule,cycle:'自定义',customUnit:'周',customInterval:2,weekdays:['周一']}})
 assert.ok(await due(custom,'2026-01-05T00:00Z','2026-01-19T01:00Z'))
 assert.equal(await due(custom,'2026-01-05T00:00Z','2026-01-12T01:00Z'),null)
 const end=task('end',{...daily,endConfig:{mode:'指定时间',date:{year:2026,month:1,day:2},time:'09:00'}})
 assert.equal(await due(end,'2026-01-01T00:00Z','2026-01-02T01:00Z'),null)
 const repeat=task('r',{...daily,endConfig:{mode:'重复',repeatTimes:1},records:[{status:'成功'}]})
 assert.equal(await due(repeat,'2026-01-01T00:00Z','2026-01-02T01:00Z'),null)
 // All browser-closed jobs are created by database time, never client loops.
 await insert(a,task('real'));await arm(a,'real')
 await insert(b,task('other',{status:'已暂停'}));await arm(b,'other')
 await insert(a,task('archived',{newSessionEachRun:true,projectId}));await arm(a,'archived')

 await sql("select bluecloud_scheduler.discover($1)",[now]);await sql("select bluecloud_scheduler.discover($1)",[now])
 assert.equal((await row('select count(*)::int n from bluecloud_scheduler.runs')).n,1)
 assert.equal((await row("select payload->>'status' as status from public.bluecloud_automation_tasks where task_id='archived'")).status,'已暂停')
 const store=schedulerStore(workerPool)
 await store.discover()
 const claims=(await Promise.all([store.claim(),store.claim()])).filter(Boolean)
 assert.equal(claims.length,1)
 const original=claims[0]
 await sql("update bluecloud_scheduler.runs set available_at=now()-interval '1 second' where id=$1",[original.id])
 const reclaimed=await store.claim()
 assert.notEqual(reclaimed.lease,original.lease)
 assert.equal(await store.finish(original,complete),false)
 assert.equal(await store.finish(reclaimed,complete),true)
 assert.equal(await store.finish(reclaimed,complete),false)
 const t=(await row("select payload from public.bluecloud_automation_tasks where owner_id=$1 and task_id='real'",[a])).payload
 assert.equal(t.records[0].status,'成功')
 const history=(await row('select payload from public.bluecloud_conversations where owner_id=$1',[a])).payload
 assert.equal(history.messages[1].plainText,complete.plainText)
 assert.equal(t.records[0].conversationId,history.id)
 assert.equal(t.records[0].messageIndex,1)
 assert.equal(history.messages[t.records[0].messageIndex].role,"ai")
 assert.equal((await row('select count(*)::int n from public.bluecloud_conversations where owner_id=$1',[b])).n,0)
 assert.equal((await row('select revision from public.bluecloud_chat_revisions where owner_id=$1',[a])).revision,'1')
 // Conversation scope and allocation: the worker may read task context or a
 // recorded result, but unrelated chat rows and arbitrary insertion are denied.
 const unrelatedId=111, targetId=222
 const convPayload=(id,title)=>JSON.stringify({id,title,messages:[{role:'user',text:'private: '+title}]})
 await sql('insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values($1,$3,$5),($1,$4,$6),($2,$4,$7)',[a,b,unrelatedId,targetId,convPayload(unrelatedId,'unrelated'),convPayload(targetId,'selected target'),convPayload(targetId,'other account')])
 assert.equal((await workerPool.query('select * from public.bluecloud_conversations where conversation_id in ($1,$2)',[unrelatedId,targetId])).rowCount,0)
 await assert.rejects(workerPool.query("update public.bluecloud_automation_tasks set payload=jsonb_set(payload,'{targetConversationId}',to_jsonb($2::bigint)) where owner_id=$1 and task_id='real'",[a,unrelatedId]),{code:'42501'})
 await assert.rejects(workerPool.query("update public.bluecloud_automation_tasks set payload=jsonb_set(payload,'{records}',jsonb_build_array(jsonb_build_object('id','forged','status','成功','conversationId',$2::bigint))||payload->'records') where owner_id=$1 and task_id='real'",[a,unrelatedId]),{code:'42501'})
 assert.equal((await workerPool.query('select * from public.bluecloud_conversations where conversation_id=$1',[unrelatedId])).rowCount,0)

 assert.equal((await workerPool.query('select * from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[a,history.id])).rowCount,1)
 await assert.rejects(workerPool.query('insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values($1,333,$2)',[a,convPayload(333,'forged')]),{code:'42501'})
 assert.equal((await workerPool.query("update public.bluecloud_conversations set payload='{}' where owner_id=$1 and conversation_id=$2",[a,unrelatedId])).rowCount,0)
 await assert.rejects(workerPool.query('update bluecloud_scheduler.runs set result_conversation_id=$2 where id=$1',[original.id,unrelatedId]),{code:'42501'})
 assert.equal((await workerPool.query('select bluecloud_scheduler.create_result_conversation($1,$2,$3) as id',[original.id,original.lease,'[]'])).rows[0].id,null)
 await insert(a,task('existing-target',{targetConversationId:targetId}));await arm(a,'existing-target')
 await sql('select bluecloud_scheduler.discover($1)',[now])
 const targetJob=await store.claim();assert.equal(targetJob.task_id,'existing-target')
 const accessible=(await workerPool.query('select owner_id,conversation_id,payload from public.bluecloud_conversations where conversation_id=$1',[targetId])).rows
 assert.equal(accessible.length,1);assert.equal(accessible[0].owner_id,a);assert.equal(accessible[0].payload.title,'selected target')
 assert.equal(targetJob.conversation.id,targetId)
 await assert.rejects(workerPool.query("update public.bluecloud_conversations set payload=jsonb_set(payload,'{messages}','[]'::jsonb) where owner_id=$1 and conversation_id=$2",[a,targetId]),{code:'42501'})
 await assert.rejects(workerPool.query("update public.bluecloud_conversations set payload=jsonb_set(payload,'{title}','\"forged\"'::jsonb) where owner_id=$1 and conversation_id=$2",[a,targetId]),{code:'42501'})

 assert.equal(await store.finish(targetJob,complete),true)
 const appended=(await row('select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[a,targetId])).payload
 assert.equal(appended.messages.length,3);assert.equal(appended.messages[2].plainText,complete.plainText)
 assert.equal((await row("select payload from public.bluecloud_automation_tasks where owner_id=$1 and task_id='existing-target'",[a])).payload.records[0].messageIndex,2)
 assert.equal((await row('select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[b,targetId])).payload.messages.length,1)

 // Paused/edited target during the run must not publish stale result.
 await insert(a,task('changed'));await arm(a,'changed')
 await sql('select bluecloud_scheduler.discover($1)',[now])
 const pending=await store.claim()
 await sql("update public.bluecloud_automation_tasks set payload=jsonb_set(payload,'{status}','\"已暂停\"') where owner_id=$1 and task_id=$2",[a,'changed'])
 assert.equal(await store.finish(pending,complete),true)
 assert.equal((await row('select state from bluecloud_scheduler.runs where id=$1',[pending.id])).state,'cancelled')
 assert.equal((await row('select count(*)::int n from public.bluecloud_conversations where owner_id=$1',[a])).n,3)
 // Both honest failures record the reason without inventing an output conversation.
 for(const [id,result,expected] of [
   ['unverified-result',{code:'unverified',durationMs:1200},'本次执行结果未通过完整性或证据验证，任务未完成。'],
   ['unsupported-report',{code:'unsupported',reportUnsupported:true,durationMs:0},'当前定时任务暂不支持生成可下载的调研报告，本次未执行。']
 ]) {
   await insert(a,task(id));await arm(a,id)
   await sql('select bluecloud_scheduler.discover($1)',[now])
   const failure=await store.claim();assert.equal(failure.task_id,id)
   assert.equal(await store.finish(failure,result),true)
   const record=(await row('select payload from public.bluecloud_automation_tasks where owner_id=$1 and task_id=$2',[a,id])).payload.records[0]
   assert.equal(record.status,'失败');assert.equal(record.text,expected)
   assert.equal(record.conversationId,undefined)
   assert.equal((await row('select state from bluecloud_scheduler.runs where id=$1',[failure.id])).state,'failed')
 }
 assert.equal((await row('select count(*)::int n from public.bluecloud_conversations where owner_id=$1',[a])).n,3)
 // Deactivate while a previously due slot is running: no stale output,
 // no catch-up when explicitly reactivated, task status remains unchanged.
 await insert(a,task('after'));await arm(a,'after')
 await sql('select bluecloud_scheduler.discover($1)',[now])
 const old=await store.claim();assert.ok(old)
 await sql('select bluecloud_scheduler.deactivate()')
 assert.equal(await store.claim(),null)
 assert.equal(await store.finish(old,complete),false)
 const nextActivation=(await row('select bluecloud_scheduler.activate() as t')).t
 assert.ok(nextActivation>=activation)
 assert.equal((await row("select payload->>'status' as status from public.bluecloud_automation_tasks where task_id='after'")).status,'已启用')
 assert.equal((await row('select bluecloud_scheduler.discover($1) as n',[now])).n,0)
 assert.equal(await store.claim(),null)
 console.log('Dedicated role SQL, scoped conversations/archive flags, deliberate activation, schedules, DST, isolation, dedup, fencing, result + record and cancellation passed')
}finally{
 await workerPool?.end()
 await pool.end()
 if(started)execFileSync('pg_ctl',['-D',db,'-m','immediate','-w','stop'])
 rmSync(dir,{recursive:true,force:true})
}
