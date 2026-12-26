// Product entry for an already researched and normalized report. No model
// credentials, prompts or source-body excerpts are persisted in the job.
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch } from './env.mjs'
import { jobPool, jobStore } from './agent-job-store.mjs'
import { createJobNotifier, vercelQueueEnabled } from './agent-job-queue.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
const validId = value => Number.isSafeInteger(value) && value > 0
export function reportJobProductEnabled(env = process.env) {
  return env.AGENT_REPORT_JOBS === '1' && vercelQueueEnabled(env)
}
export function reportExportContext(body, { enabled = reportJobProductEnabled(), secret = loadModelSwitch().secret } = {}) {
  if (!enabled || !validId(body?.reportExport?.conversationId) || !uuid(body.reportExport.key) ||
      !Number.isSafeInteger(body.runId) || body.runId < 0) return null
  const owner = authenticatedChatOwner(body.modelToken, secret)
  return owner ? { owner: owner.toLowerCase(), key: body.reportExport.key, conversationId: body.reportExport.conversationId, runId: body.runId } : null
}

export function preparedReportPayload(context, { report, sources, formats }) {
  // These are already normalized by the server's report pipeline. Carry the
  // exact rendered fields, including basis, limitations and uncertainty.
  const accepted = [...new Set(formats)].filter(format => ['docx','pdf','md'].includes(format))
  if (!accepted.length || !report || !Array.isArray(report.sections) || !Array.isArray(sources) || !sources.length) return null
  const payload = {
    conversationId: context.conversationId, runId: context.runId, formats: accepted,
    report: { title: report.title, summary: report.summary, sections: report.sections,
      uncertain: report.uncertain ?? [], limitations: report.limitations ?? [], complete: report.complete === true },
    sources: sources.map(source => ({ index: source.index, title: source.title, url: source.url,
      ...(source.body ? { body: true } : {}), ...(source.demo ? { demo: true } : {}) })),
  }
  if (Buffer.byteLength(JSON.stringify(payload)) > 96 * 1024) return null
  return payload
}

let store
function productStore() {
  if (!reportJobProductEnabled()) return null
  try {
    const pool = store ? null : jobPool()
    if (pool) store = jobStore(pool, { queueDispatch: true })
    return store ?? null
  } catch {
    // Invalid optional queue TLS configuration must not break ordinary chat.
    // The prepared-report branch will explicitly report unavailable instead.
    console.error('agent.jobs.configuration_invalid')
    return null
  }
}

export async function findExistingPreparedReport(context, store = productStore()) {
  if (!context || !store) return null
  try { return await store.findProductByKey(context.owner,context.key,context.conversationId) ?? null }
  catch { return null }
}

// 任务完成后 payload 可能已清空。只信任同一所有者、会话和请求的 ready 文件映射，
// 删除墓碑或查询失败时不推断已交付，也不重新发起研究或导出。
export async function verifiedExportState(context, previous, store = productStore()) {
  if (previous.state !== 'succeeded') return previous.state ?? 'unknown'
  try {
    const rows = await store.listProduct(context.owner, context.conversationId)
    const ready = rows.find(r => r.id === previous.id && r.request_key === context.key && r.state === 'succeeded')
    if (!ready?.formats?.length || !ready.files?.length) return 'unknown'
    const delivered = new Set(ready.files.filter(f => f.file_id && Number(f.size_bytes) > 0).map(f => f.format))
    if (!ready.formats.some(format => delivered.has(format))) return 'unknown'
    return ready.formats.every(format => delivered.has(format)) ? 'succeeded' : 'partial'
  } catch { return 'unknown' }
}

export async function enqueuePreparedReport(context, input, { store = productStore(), notify = store ? createJobNotifier(store) : null } = {}) {
  if (!context || !store || !notify) return { accepted: false }
  const payload = preparedReportPayload(context, input)
  if (!payload) return { accepted: false }
  let queued
  try {
    queued = await store.enqueue(context.owner, context.key, payload, {
      conversationId: context.conversationId, title: payload.report.title, formats: payload.formats,
    })
  } catch {
    // Commit outcome may be unknown. NEVER render a duplicate synchronously.
    return { accepted: false, uncertain: true }
  }
  if (!queued?.job || queued.status) return { accepted: false }
  const { job } = queued
  try {
    const delivery = await notify(context.owner, job)
    return { accepted: true, jobId: job.id, delivery }
  } catch {
    return { accepted: true, jobId: job.id, delivery: 'pending' }
  }
}
