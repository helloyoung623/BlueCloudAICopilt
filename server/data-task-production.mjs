// Production admission is opt-in and only after explicit runtime verification;
// no code path falls back to per-instance quota or an unfenced execution.
import {jobPool} from './agent-job-store.mjs'
import {acquireDataTaskLease,dataTaskLeaseReady,finishDataTaskLease} from './data-task-lease.mjs'
import {dataTaskProductionEnabled} from './data-task-policy.mjs'
import {verifyDataTaskOperation} from './data-task-operation.mjs'

export async function openProductionDataTaskLease(turn,{env=process.env,poolFactory=jobPool,charge,verifyCurrent=verifyDataTaskOperation}={}){
  if(!turn?.production||!dataTaskProductionEnabled(env)||!turn.leaseScope||!charge)return {ok:false,status:'not_authorized'}
  if(!await verifyCurrent(turn.leaseScope,turn.question))return {ok:false,status:'not_authorized'}
  let pool
  try{pool=poolFactory(env)}catch{return {ok:false,status:'unavailable'}}
  if(!pool)return {ok:false,status:'unavailable'}
  const lease=await acquireDataTaskLease(pool,turn.leaseScope,turn.question,{charge,verifyCurrent})
  if(!lease.ok){await pool.end?.().catch(()=>{});return lease}
  let worker=null,finishing=null
  return {
    ok:true,charged:lease.charged,
    ready:async()=>finishing?{ok:false,status:'expired'}:dataTaskLeaseReady(pool,lease,turn.question,{verifyCurrent}),
    track(pending){worker=pending;return pending},
    finish(state){
      if(finishing)return finishing
      finishing=(async()=>{
        // executionBudget may return its interrupted Promise before the
        // worker finishes termination. Never free global/owner slots early.
        if(worker)await Promise.resolve(worker).catch(()=>{})
        const terminal=await finishDataTaskLease(pool,lease,state,turn.question,{verifyCurrent})
        await pool.end?.().catch(()=>{})
        return terminal
      })()
      return finishing
    },
  }
}
