import {classifyScheduledReportDelivery,nextScheduledReportAction} from './scheduled-report-lifecycle.mjs'

// Only the internal scheduler calls this with an already-fenced run. The
// prepared checkpoint is persisted before any queue operation. Every wake
// observes/reuses the stable run UUID; no model request is made here.
export async function recoverScheduledReport(store,job,{now=Date.now}={}) {
 const deadline=+(new Date(job.report_deadline))
 const expired=()=>!Number.isFinite(deadline)||now()>=deadline
 const finish=(code)=>store.finish(job,{code,reportDelivery:true,
   durationMs:Math.max(0,now()-+(new Date(job.created_at))),plainText:job.report_prepared?.report?.summary??''})
 const wait=()=>expired()?finish('report_export_unknown'):store.deferReport(job)
 try {
  const facts=await store.reportDelivery(job)
  if(!facts)return wait()
  const phase=nextScheduledReportAction({phase:job.report_phase,active:facts.active,sourceIntact:facts.sourceIntact,
    researchStarted:job.report_research_started,prepared:job.report_prepared!=null,now:now(),deadline})
  if(phase.action==='cancel')return finish('cancelled')
  if(phase.action!=='recover_export')return finish('report_export_unknown')
  const verify=()=>classifyScheduledReportDelivery({
    expected:{owner:job.owner_id,runId:job.id,conversationId:Number(job.result_conversation_id),
      formats:job.report_prepared?.formats},job:facts.job,files:facts.files,
    active:facts.active,sourceIntact:facts.sourceIntact,jobLookupConfirmed:true,storageConfirmed:true,
  })
  const decision=verify()
  if(decision.action==='cancel')return finish('cancelled')
  if(decision.action==='finish_success')return finish('completed')
  if(decision.action==='finish_partial')return finish('report_export_partial')
  if(decision.action==='finish_failed')return finish('report_export_failed')
  if(expired())return finish(Array.isArray(facts.files)&&facts.files.length?'report_export_partial':'report_export_unknown')
  if(decision.action==='finish_unknown')return wait()
  if(decision.action==='enqueue_prepared'){
    const payload=job.report_prepared
    if(!payload||payload.conversationId!==Number(job.result_conversation_id))return finish('report_export_unknown')
    // One immutable prepared payload and one existing job per owner/run key.
    // Enqueue only after verified DB absence; a lost response is recovered by
    // the next wake, never by repeating research or inventing a second key.
    const queued=await store.enqueueReport(job)
    if(!queued)return wait()
    await store.notifyReport(job.owner_id,queued)
    return wait()
  }
  if(decision.action==='bind_job'){
    if(!await store.bindReportJob(job,facts.job.id))return wait()
    // A previously inserted but unbound job may not have been notified.
    await store.notifyReport(job.owner_id,{id:facts.job.id,state:facts.job.state})
    return wait()
  }
  if(decision.action==='wait'){
    // Existing dispatch_id deduplicates notifications; accepted delivery
    // does not add duplicate messages on every scheduler tick.
    await store.notifyReport(job.owner_id,{id:facts.job.id,state:facts.job.state})
  }
  return wait()
 } catch {
  return wait()
 }
}
