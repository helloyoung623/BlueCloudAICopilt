import { executionBudget } from './execution-budget.mjs'
import { toolAccess } from './tool-authorization.mjs'
import { executeTool, validToolArgs, uniqueNewsResults } from './tools.mjs'
import { resolveSearchQueryTime } from './report-freshness.mjs'

const MAX_BATCH = 6
const DIMENSIONS = /文件与知识库访问|文件访问|知识库访问|跨应用执行|任务规划|权限审批|自动化|产物交付|核心能力|主要功能|功能|产品差异|商业模式|用户痛点|用户反馈|定价|价格|市场份额|市场规模|典型客户|营收|盈利能力|优缺点|竞争优势|策略|风险/g

// 只拆明确列举的对比对象，不能把用户背景、分析维度或附件名称直接发给搜索服务。
export function comparisonPlan(question) {
  if (!/调研|研究|对比|比较|竞品|调查/.test(question) || /https?:\/\/|附件|(?:不要|不必|禁止|无需|不用|别|不允许)(?:再|额外)?(?:联网|搜索|检索|上网)|仅(?:根据|依据|使用)|只(?:根据|依据|使用|看|读|搜索)|仅限|依次|逐个|分别先/.test(question)) return null
  const lists = question.matchAll(/(?:包括|涵盖|例如|重点对比|对比|比较|调研|调查|研究)[：:\s]*([^，。！？；;\n]{3,200})/g)
  for (const [, clause] of lists) {
    const raw = clause.replace(/^(?:一下|一下子|下)/, '').replace(/^.*(?:包括|涵盖|例如|对比|比较)[：:\s]*/, '')
      .split(/的(?:核心|主要|产品|功能|商业|用户|定价|价格|市场|优缺|竞争|企业|盈利|最新|差异|区别)|之间|各自|等(?:产品|公司|企业|平台)/)[0]
    const parts = raw.split(/、|,|以及|和|与|\s+and\s+/i).map(s => s.trim().replace(/^[「“《]|[」”》]$/g, ''))
    const subjects = [...new Set(parts)]
    if (subjects.length < 2 || subjects.length > MAX_BATCH ||
        subjects.some(s => !/^[\p{L}\p{N} .+#&-]{1,40}$/u.test(s) || s.match(DIMENSIONS) || /请|帮我|生成|输出|分析|整理|报告|根据|要求|希望|然后|给出|不要|排除|不用|格式|支持|包括|(?:word|pdf|markdown|docx)$/i.test(s))) continue
    const dimensions = [...new Set(question.match(DIMENSIONS) ?? [])]
    const focus = dimensions.filter(t => t !== '产品差异').slice(0, 2).join(' ') || '产品功能'
    const official = /官网|官方文档|官方资料|原始来源/.test(question) ? ' 官方文档' : ''
    const queries = subjects.map(s => resolveSearchQueryTime(s + ' ' + focus + official, question))
    return { subjects, queries, dimensions }
  }
  return null
}

// 同一轮只发出一组进度事件，内部每个调用仍保留自己的 id、结果和错误。
export async function runSearchBatch(ctx, state, calls, contextForCall, search = executeTool) {
  if ((!state.flags.followUpBatch && calls.length < 2) || calls.length > MAX_BATCH || !calls.every(c => c.function.name === 'web_search')) return null
  const access = toolAccess(state, ctx)
  // 独立批处理可由调用方显式提供检索器。使用默认执行器或带有运行权限时必须核对授权。
  const scoped = search === executeTool || state.input.activeToolNames !== undefined || ctx.toolNames
  if (scoped && !access.allows('web_search')) return null
  const remaining = contextForCall().searchTimeoutMs
  if (remaining != null && remaining < 6000) return null
  const inputs = calls.map(c => {
    try { return JSON.parse(c.function.arguments) } catch { return null }
  })
  if (inputs.some(a => !validToolArgs('web_search', a))) return null
  const budget = executionBudget(ctx, state)
  if (ctx.signal?.aborted || ctx.isClosed()) return { next: 'end' }
  const round = state.step
  const plan = state.flags.followUpBatch || state.flags.comparison
  const topics = plan?.subjects ?? inputs.map(a => a.query)
  const todayNews=state.flags.todayNewsBatch===true && inputs.every(a=>a.freshness==='today')
  const label = todayNews ? '搜索「'+inputs.map(a=>a.query).join('、')+'」' : state.flags.followUpBatch
    ? '检索' + (topics.length === state.flags.comparison.subjects.length ? '各款产品' : topics.join('、')) + '的' + plan.focus
    : plan ? '搜索「' + topics.join('、') + '」' : '并行搜索 ' + topics.length + ' 个主题'
  const text = todayNews ? '分开检索国内、国际、科技、经济和公共事件的今日报道，再按实际新闻摘要整理。' : state.flags.followUpBatch ? ''
    : plan ? '先查各自的公开资料，再对照分析。' : '一起查找本轮需要的资料。'
  const event = { name: 'web_search', callId: 'batch-' + round, round, label }
  ctx.emit('plan.summary', { title: '资料检索', text, round, intents: [{ type: 'read', text: label, status: 'running' }], slots: [0] })
  ctx.emit('tool.call', { ...event, icon: 'search', running: '正在' + label, args: { queries: inputs.map(a => a.query) } })
  const results = await Promise.all(inputs.map(async args => {
    const context = contextForCall()
    try {
      if (ctx.isClosed() || ctx.signal?.aborted) throw new Error()
      return await budget.run('web_search', args, {
        ...context, access, userText: state.input.lastUserContent,
        searchTimeoutMs: Math.min(todayNews?12_000:8000, context.searchTimeoutMs ?? (todayNews?12_000:8000)),
      }, search)
    } catch {
      return { ok: false, output: { error: '本次检索未完成' } }
    }
  }))
  if (ctx.isClosed() || ctx.signal?.aborted) return { next: 'end' }
  if(todayNews) {
    const prior=[]
    results.forEach(r=>{
      if(!r.ok)return
      const fresh=uniqueNewsResults([...prior,...(r.output.results??[])]).slice(prior.length)
      prior.push(...fresh)
      const urls=new Set(fresh.map(s=>s.url))
      r.output={...r.output,results:fresh,sources:(r.output.sources??[]).filter(s=>urls.has(s.url))}
      if(!fresh.length) {
        r.ok=false
        r.output={...r.output,error:'本分类没有取得新的独立报道摘要'}
      }
    })
  }
  const successes = results.filter(r => r.ok).length
  ctx.emit('tool.result', {
    ...event, ok: successes > 0,
    label: successes === results.length ? label : label + '（' + (results.length - successes) + ' 项未能取得资料）',
    output: { ...(!successes && results[0]?.output?.code && results.every(r=>r.output?.code===results[0].output.code)?{code:results[0].output.code}:{}), searches: results.map((r, i) => ({ query: inputs[i].query, ok: r.ok, count: r.output.results?.length ?? 0, ...(r.output.searchProvider?{searchProvider:r.output.searchProvider}:{}), ...(r.output.code?{code:r.output.code}:{}), ...(r.output.results?{sourceTypes:r.output.results.map(x=>x.sourceType).filter(Boolean)}:{}) })) },
  })
  const toolLog = [...state.toolLog]
  const conversation = [...state.conversation]
  const collectedSources = [...state.collectedSources]
  const toolCache = { ...state.toolCache }
  results.forEach(({ ok, output }, i) => {
    const tc = calls[i]
    conversation.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(output) })
    toolLog.push({ name: 'web_search', ok, output, raw: tc.function.arguments, batchId: event.callId })
    if (ok) {
      collectedSources.push(...(output.sources ?? []))
      toolCache['web_search:' + JSON.stringify(inputs[i])] = output
    }
  })
  return { execution: budget.snapshot(), toolLog, conversation, collectedSources, toolCache, step: round + 1, pending: null, approvals: {}, next: 'agent' }
}

// 根据首批各自的证据选一个仍缺失的维度。只补缺资料的对象，不生成对象 × 维度的串行任务。
export function comparisonGaps(plan, log) {
  const evidence = plan.subjects.map((_, i) => (log[i]?.output?.results ?? [])
    .map(s => (s.title || '') + ' ' + (s.snippet || '')).join(' '))
  const checks = [
    ['用户痛点', /痛点|用户反馈|优缺点/, /痛点|不足|缺点|投诉|反馈|局限|吐槽/],
    ['定价', /定价|价格|商业模式/, /收费|订阅|定价|付费|每月|每年|商业模式/],
    ['核心功能', /核心能力|功能|产品差异/, /功能|支持|能力|集成|feature|capabilit/i],
    ['文件与知识库访问', /文件|知识库/, /文件|知识库|文档|file|knowledge|document|drive/i],
    ['跨应用执行', /跨应用执行/, /跨应用|连接器|集成|执行|connector|integration|action|app/i],
    ['任务规划', /任务规划/, /规划|拆解|步骤|planning|plan|workflow/i],
    ['权限审批', /权限审批/, /权限|审批|许可|permission|approval|access control/i],
    ['自动化', /自动化/, /自动化|定时|触发|automation|schedule|trigger/i],
    ['产物交付', /产物交付/, /产物|交付|生成文件|artifact|deliverable|export/i],
  ]
  for (const [focus, requested, present] of checks) {
    if (!plan.dimensions.some(d => requested.test(d))) continue
    const subjects = plan.subjects.filter((s, i) => !present.test(evidence[i]) && plan.queries[i] !== s + ' ' + focus)
    if (subjects.length) return { subjects, focus, queries: subjects.map(s => s + ' ' + focus) }
  }
  const missing = plan.subjects.filter((_, i) => !evidence[i].trim())
  return missing.length ? { subjects: missing, focus: '产品资料', queries: missing.map(s => s + ' 官方介绍') } : null
}
