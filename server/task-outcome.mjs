import { riskOf } from './tool-policy.mjs'

// 仅在本次请求内汇总事实。对外只返回固定枚举，不输出参数、正文或模型提供的标签。
const result = (status, reason) => Object.freeze({ status, reason })
const text = value => typeof value === 'string' && Boolean(value.trim())
const key = (name, args) => JSON.stringify([name, Object.entries(args ?? {}).sort(([a], [b]) => a.localeCompare(b))])

export function createTaskOutcome({ scheduled = false } = {}) {
  const calls = new Map()
  const results = new Map()
  const files = new Set()
  const writes = new Set()
  let executed = false, fallback = false
  let ended = false, answer = false, missingAnswer = false, question = false, approval = false
  let cancelled = false, error = false, uncertain = false, unsupported = false
  let missing = false, unverified = false, incomplete = false, artifact = false
  let report, exportState, deliveryState, timedOut = false
  function record(name, args, ok, id) {
    // 同一目标的成功补做可以修复此前失败，不能用另一目标的成功覆盖。
    const target = name === 'web_search' && text(args?.query) ? key(name, { query: args.query.trim() })
      : name === 'create_workbench' ? name : name && args ? key(name, args) : id ?? Symbol()
    results.set(target, ok)
  }
  function event(type, data = {}) {
    if (data === null) data = {}
    switch (type) {
      case 'close':
        if (!ended && !approval && !error) cancelled = true
        break
      case 'task.signal':
        if (data === 'unknown') uncertain = true
        if (data === 'executed') {
          executed = true
          if (writes.size === 1) writes.clear()
        }
        if (data === 'unverified') unverified = true
        if (data === 'report_incomplete') fallback = true
        if (data === 'missing_answer') missingAnswer = true
        if (data === 'timeout') timedOut = true
        if (data === 'unsupported') unsupported = true
        if (data === 'cancelled') cancelled = true
        if (data === 'incomplete') incomplete = true
        if (data === 'delivery_failed' || data === 'delivery_partial' || data === 'delivery_unknown') deliveryState = data
        break
      case 'task.export': exportState = data; artifact = true; break
      case 'task.progress': missing = Array.isArray(data.tasks) && data.tasks.some(t => t?.status !== 'done'); break
      case 'verify.check': unverified ||= data.reviewed === false; break
      case 'verify.result': unverified ||= data.ok === false; break
      case 'approval.required': case 'run.paused': approval = true; break
      case 'task.http': case 'run.error':
        error = true
        executed ||= data.outcome === 'executed'
        if (data.outcome === 'not_executed' || data.outcome === 'executed') {
          if (data.callId) writes.delete(data.callId)
          else if (writes.size === 1) writes.clear()
        }
        uncertain ||= data.outcome === 'unknown'
        break
      case 'tool.call':
        if (riskOf(data.name) === 'dangerous') writes.add(data.callId)
        if (data.callId) calls.set(data.callId, { name: data.name, args: data.args })
        break
      case 'tool.result': {
        const call = calls.get(data.callId)
        calls.delete(data.callId)
        const name = data.name ?? call?.name
        const output = data.output ?? {}
        if (riskOf(name) === 'dangerous') {
          writes.delete(data.callId)
          executed ||= data.ok === true || output.outcome === 'executed'
        }
        if (name === 'report') {
          artifact = true
          report = output
          fallback ||= output.complete === false
          uncertain ||= output.background?.uncertain === true
          if (output.background?.accepted) exportState = 'queued'
          break
        }
        if (name === 'web_search' && Array.isArray(output.searches) && output.searches.length) {
          for (const item of output.searches) record(name, item, item?.ok === true)
          break
        }
        if (output.code === 'TOOL_NOT_ALLOWED' || output.code === 'UNSUPPORTED') unsupported = true
        if (output.rejected || data.approvalDecision === 'reject') cancelled = true
        if (output.outcome === 'unknown' || (data.approvalStatus === 'failed' && !output.code && !output.rejected)) uncertain = true
        if (output.created === false && (output.missing?.length || output.question)) question = true
        if (name === 'create_workbench' || name === 'create_automation') artifact = true
        const ok = data.ok === true && output.created !== false
          && (name !== 'create_automation' || output.created === true)
        record(name, call?.args, ok, data.callId)
        break
      }
      case 'report.file': artifact = true; files.add(data.format); break
      case 'workbench.spec': case 'workbench.ready': case 'workbench.build': artifact = true; break
      case 'run.end':
        ended = true
        question ||= Boolean(data.questionRequired)
        answer ||= text(data.plainText) && text(data.text)
        if (data.reportJobKey) { artifact = true; exportState ??= 'queued' }
        break
    }
  }
  function finish(statusCode = 200) {
    if (uncertain || writes.size) return result('unknown', 'unconfirmed_effect')
    if (executed && (error || cancelled || timedOut || deliveryState || statusCode >= 400 || (!approval && !question && (!ended || !answer)))) {
      return result('partial', 'effect_executed')
    }
    if (timedOut) return result('failed', 'timeout')
    if (statusCode >= 400) return result('failed', statusCode === 429 ? 'quota' : 'request_error')
    if (error) return result('failed', 'run_error')
    if (approval) return result('waiting_approval', 'approval')
    if (cancelled) return result('cancelled', 'stopped')
    if (question) return result('waiting_input', 'missing_input')
    if (unsupported || (scheduled && artifact)) return result('unsupported', 'capability')
    if (!ended) return result('unknown', 'missing_end')
    if (exportState === 'queued' || exportState === 'running') return result('partial', 'export_pending')
    if (exportState === 'cancelled') return result('cancelled', 'export_cancelled')
    if (exportState === 'failed') return result('failed', 'export_failed')
    if (exportState === 'partial') return result('partial', 'missing_format')
    if (exportState === 'succeeded') return fallback ? result('partial', 'report_incomplete') : result('completed', 'export_delivered')
    if (exportState) return result('unknown', 'export_unconfirmed')
    if (missingAnswer || !answer) return result('failed', 'missing_answer')
    if (deliveryState === 'delivery_failed') return result('failed', 'missing_delivery_evidence')
    if (deliveryState === 'delivery_partial') return result('partial', 'partial_delivery_evidence')
    if (deliveryState === 'delivery_unknown') return result('unknown', 'delivery_unconfirmed')
    const ok = [...results.values()].filter(Boolean).length
    if (report && !files.size) return result(ok ? 'partial' : 'failed', 'missing_report')
    if (report?.failed?.length || (Array.isArray(report?.formats) && report.formats.some(format => !files.has(format)))) return result('partial', 'missing_format')
    if (ok < results.size || calls.size || incomplete) {
      return result(ok || files.size ? 'partial' : 'failed', 'unfinished_tool')
    }
    if (fallback) return result('partial', 'report_incomplete')
    if (missing || unverified) return result('partial', 'unverified')
    return result('completed', 'delivered')
  }
  return { event, finish }
}
