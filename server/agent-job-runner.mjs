import { advanceResearch, researchStepTimeout } from './durable-research.mjs'
import { randomUUID } from 'node:crypto'
import { validatedReport } from './cloud-generated-reports.mjs'
import { renderReportFile, reportFileName } from './report-file.mjs'

// Each claim advances at most one checkpoint. No model calls or arbitrary tool replay.
export async function runStep(store, reports, { research = advanceResearch } = {}) {
  const startedAt=Date.now()
  const job = await store.claim()
  if (!job) return 'idle'
  try {
    if(job.payload?.type==='public-research-v1'){
      const timeout=researchStepTimeout(job,startedAt)
      if(timeout<1000)throw Error('insufficient research lease')
      const next=await research(job,{signal:AbortSignal.timeout(timeout)})
      return await store.researchCheckpoint(job,next) ? 'research_advanced' : 'stale'
    }
    if(job.product_context?.scheduledRunId&&!job.pending){
      if(typeof store.canRenderScheduled!=='function')throw Error('scheduled publication state unavailable')
      if(!await store.canRenderScheduled(job))return await store.cancel(job.owner_id,job.id)?'cancelled':'stale'
    }
    if (job.pending) {
      const file = validatedReport(job.pending, { reportRequestKey: job.product_context ? job.request_key : null, scheduledRunId: job.product_context?.scheduledRunId ?? null })
      if (!file) throw Error('invalid publish')
      const saved = await reports.put(job.owner_id,file)
      // If a user explicitly deleted an already-uploaded file before this
      // checkpoint was acknowledged, settle only that deleted format. Do not
      // resurrect it or block the still-pending formats of the same job.
      if (!saved && !await reports.isDeleted?.(job.owner_id,file.id)) {
        if(job.product_context?.scheduledRunId&&await store.cancelScheduledPending?.(job))return 'cancelled'
        throw Error('publish')
      }
      return await store.published(job) ? 'published' : 'stale'
    }
    const { report, sources, formats, conversationId, runId } = job.payload
    const format = formats[job.files.length]
    const { bytes } = await renderReportFile(report,{ format, sources, generatedAt: job.created_at })
    const file = {
      id: randomUUID(), conversationId, runId, format,
      name: reportFileName(report.title,format), base64: bytes.toString('base64'),
    }
    if (!validatedReport(file)) throw Error('invalid export')
    return await store.checkpoint(job,file) ? 'rendered' : 'stale'
  } catch {
    return await store.fail(job) ? 'attempt_failed' : 'stale'
  }
}
