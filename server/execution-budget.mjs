import { createHash } from 'node:crypto'
import { buildAutomation } from './tools.mjs'
import { riskOf } from './tool-policy.mjs'
import { researchTaskProfile } from './research-task-profile.mjs'

// 与模型步数分开计数。每次真正派发（包括批内子调用、补读及重试）各占一次。
export const EXECUTION_LIMITS = Object.freeze({ calls: 12, parallel: 5, retries: 2, fallbacks: 3, pages: 3, timeoutMs: 16000 })

function actionKey(name, args, fallbackText) {
  // 标题、图标和当前周期不使用的日期不改变任务。按实际生成的任务或追问草稿判重。
  let data = name === 'web_search' ? { query: args.query } : args
  if (name === 'create_automation') {
    const result = buildAutomation(args, { fallbackText })
    const { goal, cycle, time, weekdays, monthDays } = result.automation ?? result.known
    data = { goal, cycle, time }
    if (cycle === '每周') data.weekdays = weekdays
    if (cycle === '每月') data.monthDays = [...new Set(monthDays)].sort()
  }
  const json = JSON.stringify(data, (_, value) => {
    if (typeof value === 'string') return value.trim()
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  })
  return name + ':' + createHash('sha256').update(json).digest('hex')
}

function failure(name, reason, notExecuted = true) {
  const search = name === 'web_search'
  const code = (search ? 'SEARCH_' : 'TOOL_') + reason
  const error = reason === 'ABORTED' ? '检索已被用户停止'
    : reason === 'TIMEOUT' ? '检索在剩余时间内没有完成'
      : '本轮剩余时间不够完成检索，已取消这次搜索'
  return { ok: false, notExecuted, output: { code, error: search ? error : '工具执行失败' } }
}

// 每个节点从上一节点的快照继续。只把计数和动作摘要放进图，永远不序列化计时器或控制器。
export function executionBudget(ctx, state) {
  const limits = { ...EXECUTION_LIMITS, ...researchTaskProfile(state.input, { scheduled: Boolean(ctx.scheduled) }), ...ctx.executionLimits }
  const fallbackText = state.input.automationSeed ? '' : state.input.lastUserContent
  const prior = state.execution ?? {}
  const log = state.toolLog ?? []
  const terminalSearchCodes=new Set(['SEARCH_PROVIDER_NOT_CONFIGURED','SEARCH_PROVIDER_AUTH','SEARCH_PROVIDER_LIMIT'])
  let searchStop=prior.searchStop ?? log.find(row=>row.name==='web_search'&&!row.ok&&terminalSearchCodes.has(row.output?.code))?.output
  const searchBlocked=()=>searchStop&&{ok:false,notExecuted:true,output:{code:searchStop.code,error:searchStop.error,searchProvider:searchStop.searchProvider}}
  let retired = prior.retired ?? 0
  let used = prior.used ?? log.length
  let pages = prior.pages ?? log.filter(t => t.name === 'read_url').length
  const writes = new Set(prior.writes)
  const failures = new Set(prior.failures)
  const retried = new Set(prior.retried)
  const fallbacks = new Set(prior.fallbacks)
  const snapshot = () => ({ used, pages, retired, ...(searchStop?{searchStop}:{}), fallbacks: [...fallbacks], writes: [...writes], failures: [...failures], retried: [...retried] })
  const stopped = () => ctx.isClosed?.() || ctx.signal?.aborted
  // Large batches must leave time to synthesize a response even if queued
  // tools would otherwise keep running until the entire HTTP deadline.
  const finalReserveMs = !state.input.reportFormats?.length && limits.deep && ctx.toolRemainingMs
    ? (ctx.executionLimits?.finalReserveMs ?? ((ctx.scheduled || state.input.scheduled) ? 30000 : 45000)) : 0
  const remainingMs = () => Math.min((ctx.toolRemainingMs?.() ?? Infinity) - finalReserveMs,
    state.input.reportFormats?.length && ctx.reportRemainingMs ? ctx.reportRemainingMs() - (ctx.reportReserveMs ?? 0) : Infinity)
  const remaining = () => state.capped || retired >= limits.parallel || stopped() || remainingMs() <= 0 ? 0 : Math.max(0, limits.calls - used)
  const canRetry = key => !stopped() && remainingMs() > 0 && retried.size < limits.retries && !retried.has(key) && !fallbacks.has(key)
  function takeRetry(key) {
    if (!canRetry(key)) return false
    retried.add(key)
    return true
  }
  // 同次检索切换来源并非重放工具。初搜和两轮不同的补搜各可换源一次，
  // 换源与同参数重试互斥，仍受本次调用的截止时间和取消信号约束。
  function takeFallback(key) {
    if (stopped() || remainingMs() <= 0 || fallbacks.size >= limits.fallbacks
        || fallbacks.has(key) || retried.has(key)) return false
    fallbacks.add(key)
    return true
  }
  function canRun(name, args) {
    if (!remaining() || (name==='web_search'&&searchStop) || (name === 'read_url' && pages >= limits.pages)) return false
    const key = actionKey(name, args, fallbackText)
    return riskOf(name) === 'read' ? !failures.has(key) || canRetry(key) : !writes.has(key)
  }
  function blockWrite(name, args) { writes.add(actionKey(name, args, fallbackText)) }

  // FIFO 等待只存在于这个节点内；拿到名额后再检查取消、剩余时间和次数。
  const waiting = []
  let active = 0
  async function run(name, args, options, invoke) {
    if(name==='web_search'&&searchStop)return searchBlocked()
    if (active + retired >= limits.parallel) {
      if (!remaining() || !await new Promise(resolve => waiting.push(resolve))) return failure(name, stopped() ? 'ABORTED' : 'BUDGET_EXHAUSTED')
    } else active++
    try {
      const key = actionKey(name, args, fallbackText)
      const read = riskOf(name) === 'read'
      let now = Date.now()
      const deadline = now + Math.min(limits.timeoutMs, options.searchTimeoutMs ?? Infinity, remainingMs())
      for (;;) {
        if (stopped()) return failure(name, 'ABORTED')
        if(name==='web_search'&&searchStop)return searchBlocked()
        const timeoutMs = Math.floor(Math.min(deadline - now, remainingMs()))
        if (timeoutMs <= 0 || !canRun(name, args)) return failure(name, 'BUDGET_EXHAUSTED')
        if (!read) writes.add(key)
        else if (failures.has(key) && !takeRetry(key)) return failure(name, 'BUDGET_EXHAUSTED')
        if (name === 'read_url') pages++
        used++
        const controller = new AbortController()
        const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal
        let onAbort
        const interrupted = new Promise(resolve => {
          onAbort = () => resolve(failure(name, ctx.signal?.aborted ? 'ABORTED' : 'TIMEOUT', false))
          signal.addEventListener('abort', onAbort, { once: true })
        })
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        let result
        try {
          result = await Promise.race([interrupted, invoke(name, args, {
            ...options, toolSignal: signal, searchTimeoutMs: timeoutMs,
            takeFallback: () => name === 'web_search' && !signal.aborted && Date.now() < deadline && takeFallback(key),
          })])
        } catch (error) {
          result = { ok: false, output: { error: '工具执行失败', code: error?.code } }
        } finally {
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
        }
        // 超时的底层操作可能忽略 abort。本轮不再复用这个并发位，避免排队请求挤破上限。
        if (controller.signal.aborted) retired++
        if (read && !result?.ok) failures.add(key)
        if(name==='web_search'&&!result?.ok&&terminalSearchCodes.has(result.output?.code))searchStop={code:result.output.code,error:result.output.error,searchProvider:result.output.searchProvider}
        // 只自动补偿明确的瞬时网络错误，超时、取消、权限或业务失败不自动重放。
        now = Date.now()
        if (!read || result?.ok || !['ECONNRESET', 'EAI_AGAIN'].includes(result?.output?.code)
            || !canRun(name, args) || now >= deadline) return result
      }
    } finally {
      active--
      if (!remaining()) {
        for (const resume of waiting.splice(0)) resume(false)
      } else if (waiting.length && active + retired < limits.parallel) {
        active++
        waiting.shift()(true)
      }
    }
  }
  return { remaining, canRun, blockWrite, run, snapshot }
}
