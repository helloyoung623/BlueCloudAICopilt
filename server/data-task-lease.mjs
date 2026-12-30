// Separate metadata-only distributed admission guard. Not an alternative job
// queue. The local candidate does not enable production; this contract is
// independently tested against disposable PostgreSQL before any approval.
import {createHash,randomUUID} from 'node:crypto'
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export const DATA_TASK_LEASE_LIMITS=Object.freeze({global:2,account:1,ttlSeconds:60,minimumWorkerSeconds:12,dailyCalls:10,dailyPoints:50,burstCalls:3})
const unavailable=()=>({ok:false,status:'unavailable'})
const validScope=s=>s&&UUID.test(s.owner??'')&&UUID.test(s.operationId??'')&&Number.isSafeInteger(s.conversationId)&&s.conversationId>0
const digest=question=>createHash('sha256').update(question,'utf8').digest('hex')
const ARRAY_SQL="case when jsonb_typeof(c.payload->'messages')='array' then c.payload->'messages' else '[]'::jsonb end"
const FALSEY=`('null'::jsonb,'false'::jsonb,'""'::jsonb)`
// Only boolean proof leaves the database; current saved question is compared
// inside SQL with a transient SHA-256 parameter rather than fetched/logged.
const operationSql=`
select 1 from public.bluecloud_conversations c
cross join lateral (
  select m as value from jsonb_array_elements(${ARRAY_SQL}) with ordinality a(m,ordinal)
  where m->>'role'='user' order by ordinal desc limit 1
) u
where c.owner_id=$1 and c.conversation_id=$2
 and coalesce(c.payload->'archived','false'::jsonb)<>'true'::jsonb
 and u.value->>'operationId'=$3
 and (select count(*) from jsonb_array_elements(${ARRAY_SQL}) m where m->>'role'='user' and m->>'operationId'=$3)=1
 and encode(sha256(convert_to(u.value->>'text','UTF8')),'hex')=$4
 and coalesce(u.value->'hidden','null'::jsonb) in ${FALSEY}
 and coalesce(u.value->'sendState','null'::jsonb) in ${FALSEY}
 and coalesce(u.value->'automationRun','null'::jsonb) in ${FALSEY}
 and coalesce(u.value->'automationLaunch','null'::jsonb) in ${FALSEY}
 and u.value->'contextScope'->>'owner'=$1::text
 and u.value->'contextScope'->'demo'='false'::jsonb
 and u.value->'contextScope'->'conversationId'=to_jsonb($2::bigint)
 and coalesce(u.value->'contextScope'->'projectId','null'::jsonb)=coalesce(c.payload->'projectId','null'::jsonb)
`
async function savedCurrent(client,scope,question,lock=false,verifyCurrent){
  // Production background role remains unable to read ordinary conversations.
  // Use trusted signed-owner application read; it is NOT part of this PG transaction.
  if(typeof verifyCurrent==='function')return await verifyCurrent(scope,question);
  return (await client.query(operationSql+(lock?' for share of c':''),[scope.owner,scope.conversationId,scope.operationId,digest(question)])).rowCount===1
}
async function transaction(pool,fn){
  let client,discard=false
  try{
    client=await pool.connect()
    await client.query('begin')
    await client.query("set local lock_timeout='1500ms'; set local statement_timeout='3000ms'")
    const result=await fn(client)
    await client.query('commit')
    return result
  }catch{
    if(client)await client.query('rollback').catch(()=>{discard=true})
    // Commit acknowledgement may have been lost. Never start a worker in
    // doubt. The lease expires/tombstones instead of being auto-replayed.
    return unavailable()
  }finally{client?.release(discard)}
}

// Strict PG charge values are trusted server policy, never API arguments.
function validatedCharge(charge){
  if(charge==null)return null
  if(![1,5].includes(charge.points)||!Number.isSafeInteger(charge.fullDailyPoints)||charge.fullDailyPoints<0
      ||!Number.isSafeInteger(charge.fullBurstPerMin)||charge.fullBurstPerMin<1)return null
  const lower=(value,maximum,minimum=1)=>value===undefined?maximum:Number.isSafeInteger(value)&&value>=minimum?Math.min(value,maximum):null
  const dailyCalls=lower(charge.dailyCalls,DATA_TASK_LEASE_LIMITS.dailyCalls,0),
    dailyPoints=lower(charge.dailyPoints,DATA_TASK_LEASE_LIMITS.dailyPoints,0),
    burstCalls=lower(charge.burstCalls,DATA_TASK_LEASE_LIMITS.burstCalls),
    global=lower(charge.global,DATA_TASK_LEASE_LIMITS.global)
  if([dailyCalls,dailyPoints,burstCalls,global].some(v=>v===null))return null
  return {points:charge.points,dailyCalls,dailyPoints:Math.min(dailyPoints,charge.fullDailyPoints),
    burstCalls:Math.min(burstCalls,charge.fullBurstPerMin),global}
}
export async function acquireDataTaskLease(pool,scope,question,{charge=null,verifyCurrent}={}){
  const quota=validatedCharge(charge)
  if(!pool||!quota||!validScope(scope)||typeof question!=='string'||!question.trim()||question.length>48000)return {ok:false,status:'invalid_input'}
  return transaction(pool,async client=>{
    // Global admission is short and serial, never held across model or WASM
    // execution. Account/task checks, expiration and count/insert are atomic.
    await client.query("select pg_advisory_xact_lock(hashtextextended('bluecloud.data_compute.lease.v1',0))")
    await client.query("update bluecloud_jobs.data_compute_leases set state='expired',lease_token=null,finished_at=clock_timestamp() where state='running' and lease_until<=clock_timestamp()")
    // No retention cleanup can reset a current-day quota or release a live
    // worker. Keep live-task tombstones to prevent same-operation replay.
    await client.query("delete from bluecloud_jobs.data_compute_leases where conversation_id is null and state<>'running' and quota_day<(clock_timestamp() at time zone 'Asia/Shanghai')::date-7")
    if(!await savedCurrent(client,scope,question,true,verifyCurrent))return {ok:false,status:'not_authorized'}
    const prior=await client.query('select state from bluecloud_jobs.data_compute_leases where owner_id=$1 and operation_id=$2',[scope.owner,scope.operationId])
    if(prior.rowCount)return {ok:false,status:'duplicate'}
    const counts=(await client.query("select count(*)::int as total,count(*) filter(where owner_id=$1)::int as own from bluecloud_jobs.data_compute_leases where state='running' and lease_until>clock_timestamp()",[scope.owner])).rows[0]
    if(counts.total>=quota.global||counts.own>=DATA_TASK_LEASE_LIMITS.account)return {ok:false,status:'busy'}
    const day=(await client.query("select (clock_timestamp() at time zone 'Asia/Shanghai')::date::text as day")).rows[0].day
    let charged
    if(quota.points){
      const usage=(await client.query(`select count(*) filter(where quota_day=$2::date)::int as calls,
        coalesce(sum(charged_points) filter(where quota_day=$2::date),0)::int as points,
        coalesce(sum(reserved_model_requests) filter(where quota_day=$2::date),0)::int as models,
        count(*) filter(where created_at>clock_timestamp()-interval '60 seconds')::int as burst
        from bluecloud_jobs.data_compute_leases where owner_id=$1 and charged_points>0`,[scope.owner,day])).rows[0]
      if(usage.calls>=quota.dailyCalls||usage.models>=quota.dailyCalls||usage.points+quota.points>quota.dailyPoints)
        return {ok:false,status:'quota_daily'}
      if(usage.burst>=quota.burstCalls)return {ok:false,status:'quota_burst'}
      charged={points:quota.points,remainingPoints:quota.dailyPoints-usage.points-quota.points,dailyLimit:quota.dailyPoints,
        remainingCalls:quota.dailyCalls-usage.calls-1,reservedModelRequests:1}
    }
    const token=randomUUID()
    const {rows}=await client.query("insert into bluecloud_jobs.data_compute_leases(owner_id,conversation_id,operation_id,state,lease_token,lease_until,quota_day,charged_points,reserved_model_requests) values($1,$2,$3,'running',$4,clock_timestamp()+interval '60 seconds',$5::date,$6,1) returning lease_until",
      [scope.owner,scope.conversationId,scope.operationId,token,day,quota.points])
    if(rows.length!==1)return unavailable()
    return {ok:true,scope:{owner:scope.owner,conversationId:scope.conversationId,operationId:scope.operationId,...(Number.isSafeInteger(scope.runId)?{runId:scope.runId}:{})},token,expiresAt:rows[0].lease_until,...(charged?{charged}:{})}
  })
}
const validLease=lease=>lease?.ok===true&&validScope(lease.scope)&&UUID.test(lease.token??'')
const leaseArgs=lease=>[lease.scope.owner,lease.scope.conversationId,lease.scope.operationId,lease.token]
const fence="owner_id=$1 and conversation_id=$2 and operation_id=$3 and lease_token=$4 and state='running'"
/** Called before actual worker dispatch, not just at HTTP entry. Ensure the
 * worker 10s hard timeout still fits; recheck the current saved operation. */
export async function dataTaskLeaseReady(pool,lease,question,{verifyCurrent}={}){
  if(!pool||!validLease(lease)||typeof question!=='string')return unavailable()
  return transaction(pool,async client=>{
    if(!await savedCurrent(client,lease.scope,question,true,verifyCurrent))return {ok:false,status:'not_authorized'}
    const proof=await client.query("select 1 from bluecloud_jobs.data_compute_leases where "+fence+" and lease_until>clock_timestamp()+interval '12 seconds'",leaseArgs(lease))
    return proof.rowCount===1?{ok:true}:{ok:false,status:'expired'}
  })
}
/** After the runtime has actually terminated. Completion requires the same
 * saved operation plus current fence before rendering is published. Releasing
 * failure/cancellation never grants a new operation or permits replay. */
export async function finishDataTaskLease(pool,lease,state,question,{verifyCurrent}={}){
  if(!pool||!validLease(lease)||!['completed','failed','cancelled'].includes(state))return unavailable()
  const terminal=await transaction(pool,async client=>{
    if(state==='completed'&&(typeof question!=='string'||!await savedCurrent(client,lease.scope,question,true,verifyCurrent)))return {ok:false,status:'not_authorized'}
    const updated=await client.query("update bluecloud_jobs.data_compute_leases set state=$5,lease_token=null,finished_at=clock_timestamp() where "+fence+" and lease_until>clock_timestamp() returning state",[...leaseArgs(lease),state])
    return updated.rowCount===1?{ok:true,state}:{ok:false,status:'expired'}
  })
  // A newer operation can commit between the scoped read and terminal commit.
  // Re-read after commit and before any result/file is emitted; ambiguous state
  // never grants delivery. No claim of cross-connection atomicity.
  if(terminal.ok&&state==='completed'&&typeof verifyCurrent==='function'){
    try{if(!await verifyCurrent(lease.scope,question))return {ok:false,status:'not_authorized'}}catch{return unavailable()}
  }
  return terminal
}
