// Disposable Unix-socket PostgreSQL only; never picks up DATABASE_URL.
// Verifies proposed migration and competing independent Node processes.
import assert from 'node:assert/strict'
import {execFileSync,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {acquireDataTaskLease as rawAcquire,dataTaskLeaseReady,finishDataTaskLease,DATA_TASK_LEASE_LIMITS} from '../server/data-task-lease.mjs'
import {openProductionDataTaskLease} from '../server/data-task-production.mjs'
import {runDataTask} from '../server/data-task-runtime.mjs'
import {productionDataTaskCharge,dataTaskProductionEnabled} from '../server/data-task-policy.mjs'
const dir=mkdtempSync('/tmp/bc-data-lease-'),db=dir+'/db',port=54837
const pool=new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})
let started=false
const execAsync=promisify(execFile)
const sql=file=>readFileSync(new URL(file,import.meta.url),'utf8')
const owners=Array.from({length:4},()=>randomUUID())
const question='用合成数据计算均值和异常值'
const baselineCharge={points:1,fullDailyPoints:200,fullBurstPerMin:30}
const acquireDataTaskLease=(p,scope,q,options={charge:baselineCharge})=>rawAcquire(p,scope,q,options)
const waitWindow=()=>pool.query("update bluecloud_jobs.data_compute_leases set created_at=clock_timestamp()-interval '61 seconds' where charged_points>0")

let conv=0
async function fixture(owner,operationId=randomUUID(),text=question){
  const conversationId=++conv
  const scope={owner,operationId,conversationId}
  await pool.query('insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values($1,$2,$3)',[
    owner,conversationId,JSON.stringify({id:conversationId,messages:[{role:'user',operationId,text,contextScope:{owner,demo:false,projectId:null,conversationId}}]})])
  return scope
}
const child=`import pg from 'pg';import {acquireDataTaskLease} from './server/data-task-lease.mjs';const p=new pg.Pool({host:process.env.LOCAL_PG_SOCKET,port:Number(process.env.LOCAL_PG_PORT),user:'postgres',database:'postgres',ssl:false});try{console.log(JSON.stringify(await acquireDataTaskLease(p,JSON.parse(process.argv[1]),process.argv[2],{charge:{points:1,fullDailyPoints:200,fullBurstPerMin:30}})))}finally{await p.end()}`
const compete=scope=>execAsync(process.execPath,['--input-type=module','-e',child,JSON.stringify(scope),question],{
  cwd:new URL('../',import.meta.url),env:{PATH:process.env.PATH,LOCAL_PG_SOCKET:dir,LOCAL_PG_PORT:String(port)}
}).then(({stdout})=>JSON.parse(stdout.trim()))
try{
  execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
  execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h '' -k "+dir+' -p '+port,'-w','start'])
  started=true
  await pool.query('create role anon; create role authenticated; create role service_role; create role bluecloud_background; create schema auth; create table auth.users(id uuid primary key)')
  await pool.query(sql('../supabase/migrations/20261226122852_cloud_conversation_history.sql'))
  await pool.query(sql('../supabase/migrations/20261226141651_agent_jobs.sql'))
  await pool.query(sql('../supabase/migrations/20261230162253_data_compute_leases.sql'))
  for(const owner of owners)await pool.query('insert into auth.users values($1)',[owner])
  const permission=(await pool.query("select has_schema_privilege('anon','bluecloud_jobs','USAGE') as anon_schema,has_table_privilege('authenticated','bluecloud_jobs.data_compute_leases','SELECT') as public_read")).rows[0]
  assert.deepEqual(permission,{anon_schema:false,public_read:false})
  const columns=(await pool.query("select column_name from information_schema.columns where table_schema='bluecloud_jobs' and table_name='data_compute_leases' order by ordinal_position")).rows.map(r=>r.column_name)
  assert.deepEqual(columns,['owner_id','conversation_id','operation_id','state','lease_token','lease_until','quota_day','charged_points','reserved_model_requests','created_at','finished_at'])

  const a=await fixture(owners[0]),a2=await fixture(owners[0]),b=await fixture(owners[1]),c=await fixture(owners[2])
  const results=await Promise.all([a,a,a2,b,c].map(compete))
  const active=results.filter(r=>r.ok)
  assert.equal(active.length,DATA_TASK_LEASE_LIMITS.global)
  assert.equal(new Set(active.map(r=>r.scope.owner)).size,DATA_TASK_LEASE_LIMITS.global)
  assert.ok(results.every(r=>r.ok||['duplicate','busy'].includes(r.status)))
  assert.equal((await pool.query("select count(*)::int as n from bluecloud_jobs.data_compute_leases where state='running'")).rows[0].n,2)
  for(const lease of active){
    assert.equal((await dataTaskLeaseReady(pool,lease,question)).ok,true)
    assert.equal((await acquireDataTaskLease(pool,lease.scope,question)).status,'duplicate')
    assert.equal((await finishDataTaskLease(pool,{...lease,token:randomUUID()},'completed',question)).ok,false)
  }
  assert.equal((await finishDataTaskLease(pool,active[0],'completed',question)).ok,true)
  assert.equal((await finishDataTaskLease(pool,active[1],'cancelled',question)).ok,true)
  for(const lease of active)assert.equal((await acquireDataTaskLease(pool,lease.scope,question)).status,'duplicate')
  // Owner isolation, original question, latest real user operation and idempotency.
  await waitWindow()
  const next=await fixture(owners[0])
  assert.equal((await acquireDataTaskLease(pool,{...next,owner:owners[3]},question)).status,'not_authorized')
  assert.equal((await acquireDataTaskLease(pool,next,'伪造的不同请求')).status,'not_authorized')
  const lease=await acquireDataTaskLease(pool,next,question);assert.ok(lease.ok)
  const sameOwner=await fixture(owners[0])
  assert.equal((await acquireDataTaskLease(pool,sameOwner,question)).status,'busy')
  const sameOpOtherConversation=await fixture(owners[0],next.operationId)
  assert.equal((await acquireDataTaskLease(pool,sameOpOtherConversation,question)).status,'duplicate')
  // Simulate an expired/crashed worker; old token can never release or publish.
  await pool.query("update bluecloud_jobs.data_compute_leases set lease_until=clock_timestamp()-interval '1 second' where owner_id=$1 and operation_id=$2",[next.owner,next.operationId])
  assert.equal((await dataTaskLeaseReady(pool,lease,question)).ok,false)
  const replacement=await acquireDataTaskLease(pool,sameOwner,question);assert.ok(replacement.ok)
  assert.equal((await finishDataTaskLease(pool,lease,'completed',question)).ok,false)
  assert.equal((await acquireDataTaskLease(pool,next,question)).status,'duplicate')
  // Not enough remaining time to start a worker even if lease still active.
  await pool.query("update bluecloud_jobs.data_compute_leases set lease_until=clock_timestamp()+interval '3 seconds' where owner_id=$1 and operation_id=$2",[sameOwner.owner,sameOwner.operationId])
  assert.equal((await dataTaskLeaseReady(pool,replacement,question)).status,'expired')
  assert.equal((await finishDataTaskLease(pool,replacement,'failed',question)).ok,true)
  // Changed current task after admission must prohibit final publication.
  const changed=await fixture(owners[1]),changedLease=await acquireDataTaskLease(pool,changed,question);assert.ok(changedLease.ok)
  await pool.query("update public.bluecloud_conversations set payload=jsonb_set(payload,'{messages}',payload->'messages'||$3::jsonb) where owner_id=$1 and conversation_id=$2",
    [changed.owner,changed.conversationId,JSON.stringify([{role:'user',text:'新任务',operationId:randomUUID()}])])
  assert.equal((await dataTaskLeaseReady(pool,changedLease,question)).status,'not_authorized')
  assert.equal((await finishDataTaskLease(pool,changedLease,'completed',question)).status,'not_authorized')
  assert.equal((await finishDataTaskLease(pool,changedLease,'cancelled',question)).ok,true)
  // Task deletion cascades to metadata so a gone task cannot publish.
  const deleted=await fixture(owners[2]),deletedLease=await acquireDataTaskLease(pool,deleted,question);assert.ok(deletedLease.ok)
  await pool.query('delete from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[deleted.owner,deleted.conversationId])
  assert.equal((await finishDataTaskLease(pool,deletedLease,'completed',question)).ok,false)
  assert.equal((await pool.query('select conversation_id from bluecloud_jobs.data_compute_leases where owner_id=$1 and operation_id=$2',[deleted.owner,deleted.operationId])).rows[0].conversation_id,null)
  const broken={connect:async()=>{throw Error('synthetic unknown DB')}}
  assert.equal((await acquireDataTaskLease(broken,next,question)).status,'unavailable')
  assert.equal((await finishDataTaskLease(broken,lease,'completed',question)).status,'unavailable')
  // A real transaction commits but its acknowledgement is lost. The caller
  // must never run/publish; the durable tombstone prevents a replay.
  await waitWindow()
  const uncertain=await fixture(owners[3])
  const uncertainPool={connect:async()=>{const c=await pool.connect();return {
    query:async(sql,args)=>{const result=await c.query(sql,args);if(sql==='commit')throw Error('synthetic lost commit acknowledgement');return result},
    release:discard=>c.release(discard)
  }}}
  assert.equal((await acquireDataTaskLease(uncertainPool,uncertain,question)).status,'unavailable')
  assert.equal((await acquireDataTaskLease(pool,uncertain,question)).status,'duplicate')
  await pool.query("update bluecloud_jobs.data_compute_leases set lease_until=clock_timestamp()-interval '1 second' where owner_id=$1 and operation_id=$2",[uncertain.owner,uncertain.operationId])
  const lostFinishScope=await fixture(owners[3]),lostFinish=await acquireDataTaskLease(pool,lostFinishScope,question);assert.ok(lostFinish.ok)
  assert.equal((await finishDataTaskLease(uncertainPool,lostFinish,'completed',question)).status,'unavailable')
  assert.equal((await acquireDataTaskLease(pool,lostFinishScope,question)).status,'duplicate')
  // Production policy prerequisites and the exact existing one-time shared
  // quota charge; degraded or process-memory results can never authorize it.
  const productionEnv={AGENT_DATA_TASK_PRODUCTION:'1',AGENT_DATA_TASK_WASM_VERIFIED:'1',VERCEL_ENV:'production',
    AGENT_JOBS:'1',DATABASE_URL:'postgresql://local-test',DATABASE_CA_CERT:'synthetic-only'}
  assert.equal(dataTaskProductionEnabled(productionEnv),true)
  for(const key of Object.keys(productionEnv))assert.equal(dataTaskProductionEnabled({...productionEnv,[key]:''}),false)
  const charge=productionDataTaskCharge(1,{dailyPoints:200,burstPerMin:30},{})
  assert.deepEqual(charge,baselineCharge)
  assert.equal(productionDataTaskCharge(0,{dailyPoints:200,burstPerMin:30},{}),null)
  assert.equal(productionDataTaskCharge(1,{dailyPoints:200,burstPerMin:30},{AGENT_DATA_TASK_DAILY_CALLS:'bad'}),null)
  // Production session wrapper only with explicitly supplied disposable pool.
  // A cancellation cannot free its distributed slot before the actual WASM
  // worker terminates (and the tracked cleanup promise resolves).
  await waitWindow()
  const work=await fixture(owners[3]),competitor=await fixture(owners[3])
  const session=await openProductionDataTaskLease({production:true,leaseScope:work,question},{
    env:productionEnv,charge,verifyCurrent:async(scope,text)=>{const row=(await pool.query('select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[scope.owner,scope.conversationId])).rows[0]?.payload;return row?.messages.at(-1)?.operationId===scope.operationId&&row.messages.at(-1).text===text},poolFactory:()=>new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})})
  assert.ok(session.ok);assert.equal((await session.ready()).ok,true)
  const controller=new AbortController()
  const realWorker=runDataTask({code:'while(true){}',inputs:[],signal:controller.signal})
  let cleanup
  const cleanupGate=new Promise(resolve=>{cleanup=resolve})
  session.track(realWorker.then(async r=>{await cleanupGate;return r}))
  const pendingFinish=session.finish('cancelled')
  controller.abort()
  assert.equal((await realWorker).status,'cancelled')
  assert.equal((await acquireDataTaskLease(pool,competitor,question)).status,'busy')
  cleanup();assert.equal((await pendingFinish).ok,true)
  const competing=await acquireDataTaskLease(pool,competitor,question);assert.ok(competing.ok)
  assert.equal((await finishDataTaskLease(pool,competing,'failed',question)).ok,true)
  // Single PG charge experiment: same points as existing full entitlement,
  // independent strict per-owner computation budget; no second quota call.
  const pointOwner=randomUUID(),burstOwner=randomUUID(),dailyOwner=randomUUID(),raceOwner=randomUUID()
  for(const owner of [pointOwner,burstOwner,dailyOwner,raceOwner])await pool.query('insert into auth.users values($1)',[owner])
  const five={points:5,fullDailyPoints:6,fullBurstPerMin:30}
  const one={...five,points:1}
  const p1=await fixture(pointOwner),p2=await fixture(pointOwner),p3=await fixture(pointOwner)
  const first=await acquireDataTaskLease(pool,p1,question,{charge:five});assert.ok(first.ok);assert.equal(first.charged.points,5)
  assert.equal((await finishDataTaskLease(pool,first,'completed',question)).ok,true)
  assert.equal((await acquireDataTaskLease(pool,p1,question,{charge:five})).status,'duplicate')
  const second=await acquireDataTaskLease(pool,p2,question,{charge:one});assert.ok(second.ok);assert.equal(second.charged.remainingPoints,0)
  assert.ok((await finishDataTaskLease(pool,second,'completed',question)).ok)
  await pool.query('delete from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[pointOwner,p1.conversationId])
  assert.equal((await acquireDataTaskLease(pool,p3,question,{charge:one})).status,'quota_daily')
  const pointAudit=(await pool.query('select sum(charged_points)::int as points,sum(reserved_model_requests)::int as models from bluecloud_jobs.data_compute_leases where owner_id=$1',[pointOwner])).rows[0]
  assert.deepEqual(pointAudit,{points:6,models:2})
  assert.equal((await pool.query('select conversation_id from bluecloud_jobs.data_compute_leases where owner_id=$1 and operation_id=$2',[pointOwner,p1.operationId])).rows[0].conversation_id,null)
  const standard={points:1,fullDailyPoints:200,fullBurstPerMin:30}
  for(let i=0;i<3;i++){
    const scope=await fixture(burstOwner),grant=await acquireDataTaskLease(pool,scope,question,{charge:standard});assert.ok(grant.ok)
    assert.ok((await finishDataTaskLease(pool,grant,'completed',question)).ok)
  }
  assert.equal((await acquireDataTaskLease(pool,await fixture(burstOwner),question,{charge:standard})).status,'quota_burst')
  for(let i=0;i<10;i++){
    const scope=await fixture(dailyOwner),grant=await acquireDataTaskLease(pool,scope,question,{charge:{...standard,dailyCalls:1000,burstCalls:1000,global:1000}});assert.ok(grant.ok)
    assert.ok((await finishDataTaskLease(pool,grant,'completed',question)).ok)
    // Isolated time-fixture only: exercise day quota without real 60s waits.
    await pool.query("update bluecloud_jobs.data_compute_leases set created_at=clock_timestamp()-interval '61 seconds' where owner_id=$1 and operation_id=$2",[dailyOwner,scope.operationId])
  }
  assert.equal((await acquireDataTaskLease(pool,await fixture(dailyOwner),question,{charge:{...standard,dailyCalls:1000}})).status,'quota_daily')
  const chargeRaceScopes=[await fixture(raceOwner),await fixture(raceOwner)]
  const chargeChild=child.replace('points:1,fullDailyPoints:200,fullBurstPerMin:30','points:5,fullDailyPoints:5,fullBurstPerMin:30')
  const chargeRace=await Promise.all(chargeRaceScopes.map(scope=>execAsync(process.execPath,['--input-type=module','-e',chargeChild,JSON.stringify(scope),question],
    {cwd:new URL('../',import.meta.url),env:{PATH:process.env.PATH,LOCAL_PG_SOCKET:dir,LOCAL_PG_PORT:String(port)}}).then(({stdout})=>JSON.parse(stdout.trim()))))
  const winner=chargeRace.find(r=>r.ok);assert.ok(winner);assert.equal(chargeRace.filter(r=>r.ok).length,1)
  assert.ok((await finishDataTaskLease(pool,winner,'completed',question)).ok)
  assert.equal((await acquireDataTaskLease(pool,await fixture(raceOwner),question,{charge:{points:1,fullDailyPoints:5,fullBurstPerMin:30}})).status,'quota_daily')
  // Terminal orphan metadata survives the current quota window, then is
  // lazily removed after seven Beijing calendar days on the next admission.
  await pool.query("update bluecloud_jobs.data_compute_leases set quota_day=(clock_timestamp() at time zone 'Asia/Shanghai')::date-8 where owner_id=$1 and operation_id=$2",[pointOwner,p1.operationId])
  await acquireDataTaskLease(pool,p3,question,{charge:one})
  assert.equal((await pool.query('select 1 from bluecloud_jobs.data_compute_leases where owner_id=$1 and operation_id=$2',[pointOwner,p1.operationId])).rowCount,0)
  assert.equal((await pool.query('select 1 from bluecloud_jobs.data_compute_leases where owner_id=$1 and operation_id=$2',[pointOwner,p2.operationId])).rowCount,1)
  await pool.query('delete from auth.users where id=$1',[pointOwner])
  assert.equal((await pool.query('select 1 from bluecloud_jobs.data_compute_leases where owner_id=$1',[pointOwner])).rowCount,0)
  console.log('PASS: atomic PG single-charge, duplicate no recharge, task deletion no reset, account deletion clears metadata, 3/min and 10/day hard caps, bounded server options, concurrent exact point cap')
  console.log('PASS: disposable PostgreSQL: private grants, minimal metadata, 5 independent processes, global/account caps, wrong owner/text, duplicate operation, expiry/fencing, short deadline, cancellation, changed/deleted task and unknown DB fail-closed')
} finally {
  await pool.end().catch(()=>{})
  if(started)execFileSync('pg_ctl',['-D',db,'-m','immediate','-w','stop'])
  rmSync(dir,{recursive:true,force:true})
}
