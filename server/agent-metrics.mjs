import { randomUUID } from 'node:crypto'

const observers = new WeakMap()

// Never merge an event into the log. Even runId and tool labels can be user controlled.
export function observeEvent(res, event, data) {
  observers.get(res)?.(event, data)
}

export async function observeRun(route, res, run, {
  enabled = process.env.AGENT_METRICS === '1',
  now = () => performance.now(),
  emit = line => console.log(line),
} = {}) {
  if (!enabled) return run()
  const start = now()
  const elapsed = () => Math.round(now() - start)
  const row = {
    event: 'agent.run.v1', id: randomUUID(), route, outcome: 'interrupted',
    firstDeltaMs: null, toolCalls: 0, toolOk: 0, toolFailed: 0, fallbacks: 0,
    reportFiles: 0, reportFormatsFailed: 0, sources: 0, citationMarkers: 0,
  }
  let started = false
  let closed = false
  const close = () => { closed = true }
  res.once?.('close', close)
  observers.set(res, (name, data) => {
    if (closed) return
    switch (name) {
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
    if (!closed) row.outcome = 'error'
    throw error
  } finally {
    observers.delete(res)
    res.off?.('close', close)
    if (started) {
      try { emit(JSON.stringify({ ...row, durationMs: elapsed() })) } catch { /* telemetry is best effort */ }
    }
  }
}
