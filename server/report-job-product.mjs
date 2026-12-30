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
      ...(source.body ? { body: true } : {}), ...(source.fullTextRetained===false?{fullTextRetained:false}:{}), ...(source.demo ? { demo: true } : {}) })),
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

export async function findExistingPreparedReport(context, store) {
  if (!context) return null
  // 明确未配置任务库时没有可回放的任务，仍可生成正文。配置存在却无法查询时禁止重放。
  if (store === undefined) {
    if (!process.env.DATABASE_URL?.trim()) return null
    store = productStore()
  }
  if (!store) throw new Error('无法查询报告导出状态')
  return await store.findProductByKey(context.owner,context.key,context.conversationId) ?? null
}

// 任务完成后 payload 可能已清空。只信任同一所有者、会话和请求的 ready 文件映射，
// 删除墓碑或查询失败时不推断已交付，也不重新发起研究或导出。
export async function verifiedExportState(context, previous, store = productStore()) {
  if (!['succeeded','failed'].includes(previous.state)) return previous.state ?? 'unknown'
  try {
    const rows = await store.listProduct(context.owner, context.conversationId)
    const ready = rows.find(r => r.id === previous.id && r.request_key === context.key && r.state === previous.state)
    if (!ready?.formats?.length || !Array.isArray(ready.files)) return 'unknown'
    const delivered = new Set(ready.files.filter(f => f.file_id && Number(f.size_bytes) > 0).map(f => f.format))
    if (previous.state === 'failed') {
      if (ready.formats.some(format => delivered.has(format))) return 'partial'
      // A deleted published item cannot be redelivered, but it was processed in
      // this same job. The original attempt was not a total generation failure.
      const completed = ready.completed_formats
      if (!Array.isArray(completed) || completed.some((format,index)=>format!==ready.formats[index])) return 'unknown'
      return completed.length ? 'partial' : 'failed'
    }
    if (!ready.formats.some(format => delivered.has(format))) return 'unknown'
    return ready.formats.every(format => delivered.has(format)) ? 'succeeded' : 'partial'
  } catch { return 'unknown' }
}

// 同一发送的并发研究可能产生不同正文或 runId，入队冲突后只能认领同账号、同会话的原任务。
// 不能重新入队、再次派发通知，或将另一会话的任务当作本次成果。
async function recoverExport(context, store, uncertain, onExisting) {
  try {
    const previous = await findExistingPreparedReport(context, store)
    if (previous?.id && ['queued', 'running', 'succeeded'].includes(previous.state)) {
      const state = await verifiedExportState(context, previous, store)
      // 原始 payload 仅在服务端用于回放，不得进入 tool.result。
      onExisting?.({ payload: previous.payload, state })
      if (state === 'unknown') return { accepted: false, uncertain: true }
      return { accepted: true, jobId: previous.id, delivery: 'pending' }
    }
  } catch { return { accepted: false, uncertain: true } }
  return uncertain ? { accepted: false, uncertain: true } : { accepted: false }
}

export async function enqueuePreparedReport(context, input, { onExisting, store = productStore(), notify = store ? createJobNotifier(store) : null } = {}) {
  if (!context || !store || !notify) return { accepted: false }
  const payload = preparedReportPayload(context, input)
  if (!payload) return { accepted: false }
  let queued
  try {
    queued = await store.enqueue(context.owner, context.key, payload, {
      conversationId: context.conversationId, title: payload.report.title, formats: payload.formats,
    })
  } catch {
    return recoverExport(context, store, true, onExisting)
  }
  if (queued?.reused || queued?.status === 409) return recoverExport(context, store, false, onExisting)
  if (!queued?.job || queued.status) return { accepted: false }
  const { job } = queued
  try {
    const delivery = await notify(context.owner, job)
    return { accepted: true, jobId: job.id, delivery }
  } catch {
    return { accepted: true, jobId: job.id, delivery: 'pending' }
  }
}
