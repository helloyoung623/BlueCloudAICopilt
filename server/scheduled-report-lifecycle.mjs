// Internal-only scheduler facts. Never infer successful delivery from a queue
// receipt, raw model output, or a browser-provided ID. These functions do not
// perform I/O or grant authority; callers must obtain facts from fenced rows.
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
const validConversation = id => Number.isSafeInteger(id) && id > 0
const validFormats = formats => Array.isArray(formats) && formats.length>0 && formats.length<=3 &&
  new Set(formats).size===formats.length && formats.every(f=>['docx','pdf','md'].includes(f))
const outcome = (action, reason) => Object.freeze({action,reason})

/** Determine the only legal next action from an already locked, server-owned
 * scheduler row. Losing the research lease is never a reason to re-run the
 * model. The prepared marker must be committed before enqueueing. */
export function nextScheduledReportAction({ phase, active, sourceIntact, researchStarted, prepared, now, deadline }) {
  if (active !== true || sourceIntact !== true) return outcome('cancel','scope_changed')
  if (!Number.isFinite(now)||!Number.isFinite(deadline)) return outcome('finish_unknown','invalid_clock')
  if (now >= deadline && phase!=='export_pending') return outcome('finish_unknown','deadline')
  if (phase === 'researching') {
    if (prepared === true) return outcome('finish_unknown','invalid_checkpoint')
    return researchStarted === false ? outcome('research_once','not_started') : outcome('finish_unknown','research_receipt_missing')
  }
  if (phase === 'export_pending' && prepared === true) return outcome('recover_export',now>=deadline?'deadline_check':'prepared')
  return outcome('finish_unknown','invalid_checkpoint')
}

/** Exact delivery fact from a private query that binds scheduler's owner/run,
 * operation and actual current source conversation. A job manifest alone is
 * not a receipt. File metadata must come from READY, non-deleted storage rows.
 * Partial files are not removed by this classifier. */
export function classifyScheduledReportDelivery({ expected, job, files, active, sourceIntact, jobLookupConfirmed, storageConfirmed }) {
  if (active !== true || sourceIntact !== true) return outcome('cancel','scope_changed')
  const { owner, runId, conversationId, formats } = expected ?? {}
  if(!uuid(owner)||!uuid(runId)||!validConversation(conversationId)||!validFormats(formats))
    return outcome('finish_unknown','invalid_binding')
  if(jobLookupConfirmed!==true)return outcome('finish_unknown','job_lookup_unconfirmed')
  if(job==null)return outcome('enqueue_prepared','job_missing')
  if(!uuid(job.id)||job.owner!==owner||job.requestKey!==runId||job.conversationId!==conversationId||
    !validFormats(job.formats)||job.formats.some((f,i)=>f!==formats[i])||job.formats.length!==formats.length)
    return outcome('finish_unknown','job_binding_mismatch')
  if(job.scheduled!==true)return outcome('finish_unknown','job_binding_mismatch')
  if(job.bound!==true)return outcome('bind_job','job_unbound')
  const pending=['queued','running'].includes(job.state)
  if(pending&&job.pendingAcknowledgement!==true)return outcome('wait','export_pending')
  if(job.state==='cancelled')return outcome('cancel','export_cancelled')
  if((!pending&&!['succeeded','failed'].includes(job.state))||storageConfirmed!==true||!Array.isArray(files))
    return outcome('finish_unknown','delivery_unconfirmed')
  const byFormat=new Set(),ids=new Set()
  for(const file of files){
    if(!uuid(file.id)||file.owner!==owner||file.requestKey!==runId||file.conversationId!==conversationId||
      file.ready!==true||file.deletedAt!=null||!Number.isSafeInteger(file.size)||file.size<=0||
      !formats.includes(file.format)||ids.has(file.id)||byFormat.has(file.format))
      return outcome('finish_unknown','file_binding_mismatch')
    byFormat.add(file.format);ids.add(file.id)
  }
  if((job.state==='succeeded'||(pending&&job.pendingAcknowledgement===true))&&formats.every(f=>byFormat.has(f)))return outcome('finish_success','verified_delivery')
  if(pending)return outcome('wait','export_pending')
  if(byFormat.size>0)return outcome('finish_partial','missing_format')
  if(job.state==='failed')return outcome('finish_failed','export_failed')
  return outcome('finish_unknown','delivery_unconfirmed')
}
