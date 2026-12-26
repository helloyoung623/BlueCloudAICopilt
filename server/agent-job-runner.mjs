import { randomUUID } from 'node:crypto'
import { validatedReport } from './cloud-generated-reports.mjs'
import { renderReportFile, reportFileName } from './report-file.mjs'

// Each claim advances at most one checkpoint. No model calls or arbitrary tool replay.
export async function runStep(store, reports) {
  const job = await store.claim()
  if (!job) return 'idle'
  try {
    if (job.pending) {
      const file = validatedReport(job.pending)
      if (!file || !await reports.put(job.owner_id,file)) throw Error('publish')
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
