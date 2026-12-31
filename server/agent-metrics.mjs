import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createTaskOutcome } from './task-outcome.mjs'
import { requestObservation } from './task-quality-metrics.mjs'
import { createModelCostObserver, emptyCostAttempt } from './model-cost-observer.mjs'

// Only an explicitly enabled observed run owns its counters. No user/model identifiers
// or upstream response bodies enter logs. The opt-in cost observer only keeps matching
// model/endpoint and billing scalars temporarily, then seals and scrubs its request scope.
const modelCalls = new AsyncLocalStorage()
const MODEL_PHASES = new Set(['chat', 'draft', 'report', 'followup', 'clarification', 'workbench_clarification', 'workbench'])
const TOKEN_FIELDS = ['prompt_tokens', 'completion_tokens', 'total_tokens']
const emptyAttempt = Object.freeze({ ...emptyCostAttempt, usage() {}, finish() {} })
const validCount = value => Number.isSafeInteger(value) && value >= 0
const newCounts = () => ({
  attempts: 0, settled: 0, usageComplete: 0, durationMs: 0,
  tokens: Object.fromEntries(TOKEN_FIELDS.map(key => [key, { knownAttempts: 0, knownSum: null }])),
})
function addUsage(counts, usage) {
  if (TOKEN_FIELDS.every(key => validCount(usage[key]))) counts.usageComplete++
  for (const key of TOKEN_FIELDS) {
    if (!validCount(usage[key])) continue
    const token = counts.tokens[key]
    const sum = token.knownAttempts === 0 ? usage[key] : token.knownSum === null ? null : token.knownSum + usage[key]
    token.knownAttempts++
    token.knownSum = validCount(sum) ? sum : null
  }
}
function publicCounts(counts) {
  return { ...counts, usageUnknown: counts.attempts - counts.usageComplete, unsettled: counts.attempts - counts.settled }
}

// One configured model attempt (including its existing connection retries), not one SSE usage frame.
// Provider usage frames are cumulative snapshots; retain the latest recognized snapshot once.
export function startModelAttempt(phase, baseUrl, model) {
  const scope = modelCalls.getStore()
  if (!scope || scope.closed || !MODEL_PHASES.has(phase)) return emptyAttempt
  const stage = scope.stages[phase] ??= newCounts()
  const groups = [scope.total, stage]
  groups.forEach(counts => counts.attempts++)
  const start = scope.now()
  let usage = {}
  let ended = false
  const cost = scope.cost?.start(baseUrl,model) ?? emptyCostAttempt
  return {
    transportOptions: cost.transportOptions, jsonUsage: cost.jsonUsage, streamFrame: cost.streamFrame,
    streamMalformed: cost.streamMalformed, streamDone: cost.streamDone, endStream: cost.endStream,
    usage(raw) {
      if (ended || scope.closed || !raw || typeof raw !== 'object') return
      const snapshot = Object.fromEntries(TOKEN_FIELDS.filter(key => validCount(raw[key])).map(key => [key, raw[key]]))
      if (Object.keys(snapshot).length) usage = snapshot
    },
    finish() {
      if (ended || scope.closed) return
      ended = true
      cost.finish()
      const elapsed = Math.max(0, Math.round(scope.now() - start))
      for (const counts of groups) {
        counts.settled++
        if (validCount(elapsed)) counts.durationMs += elapsed
        addUsage(counts, usage)
      }
    },
  }
}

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
  costEnabled = process.env.AGENT_MODEL_COST_ESTIMATES === '1',
  costTariffJson = process.env.AGENT_MODEL_COST_TARIFF_JSON,
  wallNow = Date.now,
} = {}) {
  if (!enabled && !business) return modelCalls.getStore() ? modelCalls.run(null, run) : run()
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
        if(data?.name==='web_search'){
          const searches=Array.isArray(data.output?.searches)?data.output.searches:[data.output]
          for(const search of searches){
            const provider=search?.searchProvider
            if(!['exa_lite','tavily','brave','news_rss','none'].includes(provider))continue
            row.searchProviders??={};row.searchProviders[provider]=(row.searchProviders[provider]??0)+1
            const types=Array.isArray(search.sourceTypes)?search.sourceTypes:(search.results??[]).map(item=>item.sourceType)
            for(const type of types){
              if(!['candidate','aggregate'].includes(type))continue
              row.searchSourceTypes??={};row.searchSourceTypes[type]=(row.searchSourceTypes[type]??0)+1
            }
            if(['SEARCH_PROVIDER_NOT_CONFIGURED','SEARCH_PROVIDER_AUTH','SEARCH_PROVIDER_LIMIT','SEARCH_PROVIDER_UNAVAILABLE','SEARCH_PROVIDER_RESPONSE','SEARCH_QUERY_REJECTED','SEARCH_NO_RESULTS','SEARCH_TIMEOUT','SEARCH_ABORTED','SEARCH_BUDGET_EXHAUSTED'].includes(search.code)){
              row.searchFailures??={};row.searchFailures[search.code]=(row.searchFailures[search.code]??0)+1
            }
          }
        }
        if(data?.name==='read_url'&&['article','aggregate','failed'].includes(data.output?.readStatus)){
          row.readPages??={article:0,aggregate:0,failed:0}
          row.readPages[data.output.readStatus]++
          if(data.output.readStatus!=='article'){
            const allowed=['READ_TARGET','READ_ADDRESS','READ_DNS','READ_TIMEOUT','READ_CANCELLED','READ_NETWORK','READ_DENIED','READ_RATE_LIMIT','READ_HTTP','READ_TYPE','READ_ENCODING','READ_SIZE','READ_EMPTY','READ_MISMATCH','READ_AGGREGATE','READ_REDIRECT','READ_UNKNOWN','TOOL_TIMEOUT','TOOL_ABORTED','TOOL_BUDGET_EXHAUSTED']
            const code=allowed.includes(data.output.code)?data.output.code:'READ_UNKNOWN'
            row.readFailures??={}
            row.readFailures[code]=(row.readFailures[code]??0)+1
          }
        }
        if (data?.name === 'report' && Array.isArray(data.output?.failed)) row.reportFormatsFailed += data.output.failed.length
        break
      case 'report.file': row.reportFiles++; break
      case 'model.fallback': row.fallbacks++; break
      case 'run.error':
        row.outcome = 'error'
        // Only fixed classifications plus scalar timing; never log model
        // identifiers, URLs, response bodies, user text or raw errors.
        if (['MODEL_CALL_TIMEOUT','STREAM_ENDED_EARLY','EMPTY_MODEL_RESPONSE','HTTP_429','HTTP_AUTH','HTTP_404','HTTP_4XX','HTTP_5XX','NETWORK','MODEL_OTHER'].includes(data?.diagnostic?.reason)) {
          const d = data.diagnostic
          row.modelFailure = {
            reason: d.reason,
            ...(MODEL_PHASES.has(d.phase) ? { phase: d.phase } : {}),
            ...Object.fromEntries(['elapsedMs','firstByteMs','receivedBytes']
              .filter(key => validCount(d[key]) || (key === 'firstByteMs' && d[key] === null))
              .map(key => [key,d[key]])),
          }
        }
        break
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
  const modelScope = enabled ? { total: newCounts(), stages: Object.create(null), now, closed: false,
    cost: business ? createModelCostObserver({enabled:costEnabled,tariffJson:costTariffJson,route,now:wallNow}) : null } : null
  try {
    return await (modelScope || modelCalls.getStore() ? modelCalls.run(modelScope, run) : run())
  } catch (error) {
    if (!closed) {
      row.outcome = 'error'
      task?.event('run.error')
    }
    throw error
  } finally {
    if (modelScope) {
      modelScope.closed = true
      try {
        const estimate = modelScope.cost?.finish()
        if (estimate) row.modelCostEstimate = estimate
      } catch { /* optional cost observation cannot change the result */ }
      if (modelScope.total.attempts) row.modelCalls = {
        ...publicCounts(modelScope.total),
        stages: Object.fromEntries(Object.entries(modelScope.stages).map(([phase, counts]) => [phase, publicCounts(counts)])),
      }
    }
    observers.delete(res)
    res.off?.('close', close)
    if (task) {
      const outcome = task.finish(res.statusCode)
      outcomes.set(res, outcome)
      row.taskOutcome = outcome
      // SSE end means transport completion, not an accomplished task.
      if(row.outcome==='completed'&&outcome.status==='partial'){row.streamOutcome='completed';row.outcome='partial'}
      if(row.outcome==='completed'&&['failed','unsupported'].includes(outcome.status)){row.streamOutcome='completed';row.outcome='error'}
    }
    if (enabled && started) {
      try {
        // This is a server request-level fact, never a cross-request task or client save receipt.
        if (task) row.requestObservation = requestObservation({
          route, taskOutcome: row.taskOutcome, modelCalls: row.modelCalls, trackingComplete: Boolean(modelScope),
        })
        emit(JSON.stringify({ ...row, durationMs: elapsed() }))
      } catch { /* telemetry is best effort */ }
    }
  }
}
