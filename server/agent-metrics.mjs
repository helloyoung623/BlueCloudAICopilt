import { randomUUID } from 'node:crypto'
import { createTaskOutcome } from './task-outcome.mjs'

const observers = new WeakMap()
const adapters = new WeakMap()
// 轻量调度适配器没有独立 observeAgentRun 时也接收服务端内部信号。
export function bindTaskAdapter(res, task) {
  adapters.set(res, task)
  return () => adapters.delete(res)
}
const outcomes = new WeakMap()
export const taskOutcomeOf = res => outcomes.get(res)

// 真实请求即使未开启日志也记录业务结果。离线 v1 流指标调用仍保持原字段。
export function observeAgentRun(route, res, run, options) {
  return observeRun(route, res, run, { ...options, business: true })
}

// Never merge an event into the log. Even runId and tool labels can be user controlled.
export function observeEvent(res, event, data) {
  const observer = observers.get(res)
  if (observer) observer(event, data)
  else if (event === 'task.signal' || event === 'task.http') adapters.get(res)?.event(event, data)
}

export async function observeRun(route, res, run, {
  business = false,
  enabled = process.env.AGENT_METRICS === '1',
  now = () => performance.now(),
  emit = line => console.log(line),
} = {}) {
  if (!enabled && !business) return run()
  const task = business ? createTaskOutcome({ scheduled: route === 'automation-scheduled' }) : null
  outcomes.delete(res)
  const start = now()
  const elapsed = () => Math.round(now() - start)
  const row = {
    event: 'agent.run.v1', id: randomUUID(), route, outcome: 'interrupted',
    firstDeltaMs: null, toolCalls: 0, toolOk: 0, toolFailed: 0, fallbacks: 0,
    reportFiles: 0, reportFormatsFailed: 0, sources: 0, citationMarkers: 0,
  }
  let started = false
  let closed = false
  const close = () => { closed = true; task?.event('close') }
  res.once?.('close', close)
  observers.set(res, (name, data) => {
    // 断开后不再计入流事件，仍接收写入结果，不能把已发生或未确认的效果当作取消。
    if (closed) {
      if (['task.signal', 'task.http', 'tool.result', 'run.error'].includes(name)) task?.event(name, data)
      return
    }
    task?.event(name, data)
    if (!enabled) return
    switch (name) {
      case 'task.http': started = true; row.outcome = 'error'; break
      case 'run.start': case 'run.resume': started = true; break
      case 'message.delta': if (data?.text) row.firstDeltaMs ??= elapsed(); break
      case 'tool.call': row.toolCalls++; break
      case 'tool.result':
        if (data?.ok === true) row.toolOk++
        if (data?.ok === false) row.toolFailed++
        if (data?.name === 'report' && Array.isArray(data.output?.failed)) row.reportFormatsFailed += data.output.failed.length
        break
      case 'report.file': row.reportFiles++; break
      case 'model.fallback': row.fallbacks++; break
      case 'run.error': row.outcome = 'error'; break
      case 'run.paused': if (row.outcome !== 'error') row.outcome = 'paused'; break
      case 'run.end':
        // Resume may emit a second, synthetic empty run.end after the graph ends.
        // Preserve a real question/pause, and never mask an explicit run.error.
        if (row.outcome !== 'error') {
          if (data?.questionRequired) row.outcome = 'question'
          else if (row.outcome !== 'question' && row.outcome !== 'paused') row.outcome = 'completed'
        }
        if (Array.isArray(data?.sources)) row.sources = data.sources.filter(s => s?.url && !s.demo).length
        if (typeof data?.plainText === 'string') row.citationMarkers = data.plainText.match(/\[\d+\]/g)?.length ?? 0
        break
    }
  })
  try {
    return await run()
  } catch (error) {
    if (!closed) {
      row.outcome = 'error'
      task?.event('run.error')
    }
    throw error
  } finally {
    observers.delete(res)
    res.off?.('close', close)
    if (task) {
      const outcome = task.finish(res.statusCode)
      outcomes.set(res, outcome)
      row.taskOutcome = outcome
    }
    if (enabled && started) {
      try { emit(JSON.stringify({ ...row, durationMs: elapsed() })) } catch { /* telemetry is best effort */ }
    }
  }
}
