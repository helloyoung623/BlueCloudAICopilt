// 离线业务入口。使用真实图、工具、审批中断、搜索预算、调度和报告渲染，替换模型与外部存储。
import { httpTaskCases } from './agent-task-http-cases.mjs'
import { randomUUID } from 'node:crypto'
import { Command, MemorySaver } from '@langchain/langgraph'
import { buildChatGraph, initialChatState } from '../server/agent-graph.mjs'
import { createTaskOutcome } from '../server/task-outcome.mjs'
import { selectToolSchemas } from '../server/tools.mjs'
import { runSearchBatch } from '../server/search-batch.mjs'
import { executeScheduledTask, runScheduledTick } from '../server/automation-scheduler.mjs'
import { observeAgentRun, observeEvent, taskOutcomeOf } from '../server/agent-metrics.mjs'
import { enqueuePreparedReport, verifiedExportState } from '../server/report-job-product.mjs'
import { emitExistingReport } from '../server/report-turn.mjs'
import { runStep } from '../server/agent-job-runner.mjs'
import { automationSlots, insertAutomation, sendOperation } from '../src/app/chat/send-operation.ts'

export async function runOffline(run) {
  const fetch = globalThis.fetch
  const env = { AGENT_TEST_TOOLS: '1', VERCEL_ENV: 'test', MODEL_SWITCH_SECRET: randomUUID() }
  const previous = Object.keys(env).map(key => [key, process.env[key]])
  let requests = 0
  try {
    Object.assign(process.env, env)
    globalThis.fetch = async () => { requests++; throw Error('offline') }
    const result = await run()
    if (requests) throw Error('评测不能请求外部服务')
    return result
  } finally {
    globalThis.fetch = fetch
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

// One scenario at a time in runOffline. Counters cover actual synthetic model
// calls and emitted tool steps, not a guessed token count.
let measurements
export async function measureScenario(run) {
  const start=performance.now()
  measurements={modelCalls:0,steps:0,toolResults:0,stepMetric:'tool.call'}
  try {
    const trace=await run()
    return {...trace,metrics:{...(trace.metrics??measurements),elapsedMs:Math.round(performance.now()-start),
      actualModelCost:0,currency:null,realModelCost:null,tokenUsage:null,trackedAttempts:(trace.attempts??[]).length}}
  } finally { measurements=undefined }
}
const measured=(key,count=1)=>{if(measurements)measurements[key]+=count}
const call = (name, args) => ({ id: randomUUID(), function: { name, arguments: JSON.stringify(args) } })
const tools = (...toolCalls) => ({ text: '', textChunks: [], toolCalls })
const answer = text => ({ text, textChunks: [text], toolCalls: [] })

function chat(question, activeToolNames, replies, options = {}) {
  const task = createTaskOutcome()
  let end, automationResult
  const ctx = {
    activeTools: selectToolSchemas({ activeToolNames }, false), isClosed: () => false,
    callModel: async () => {
      measured('modelCalls')
      if (!replies.length) throw Error('未预期的模型调用')
      return replies.shift()
    },
    emit(type, data) {
      if(type==='tool.call')measured('steps')
      if(type==='tool.result')measured('toolResults')
      task.event(type, data)
      if (type === 'tool.result' && data.name === 'create_automation') automationResult = data.output
      if (type === 'run.end') end = data
    },
    taskSignal: value => task.event('task.signal', value),
    stripPlanJson: s => s, plainToHtml: s => s, htmlToPlain: s => s,
    generateFollowUps: async () => [], rewriteAnswer: async () => '',
    describeToolAction: () => '', buildPlanRound: () => ({}), ...options,
  }
  const state = initialChatState({ lastUserContent: question, activeToolNames }, [])
  const graph = buildChatGraph(ctx, { checkpointer: new MemorySaver() })
  const config = { configurable: { thread_id: randomUUID() } }
  return { ctx, state, task, end: () => end, automationResult: () => automationResult, invoke: (input = state) => graph.invoke(input, config) }
}

function calculationReceipt(entry, expression, result) {
  return entry?.ok === true && entry.name === 'calculate' && JSON.parse(entry.raw).expression === expression
    && entry.output.expression === expression && entry.output.result === result
}

async function expense(mode) {
  const expression = '8000-3268-1725'
  const allowed = mode !== 'reply-only'
  const replies = mode === 'repaired' ? [answer('剩余预算为 3006 元。')]
    : !allowed ? [answer('已经计算完毕。')]
      : [tools(call('calculate', { expression })), answer('剩余预算为 3007 元。')]
  const question = mode === 'unverified' ? '预算8000元，扣除3268元与1725元，计算余额，再给出建议。' : '计算8000元扣除3268元与1725元后的余额。'
  const f = chat(question, allowed ? ['calculate'] : [], replies)
  const state = await f.invoke()
  const text = f.end()?.plainText ?? ''
  const delivered = calculationReceipt(state.toolLog[0], expression, 3007)
    && /\b3007\b/.test(text) && !text.includes('3006')
  return { outcome: f.task.finish(), delivered, valid: Boolean(text) && !replies.length
    && state.toolLog.length === Number(allowed) && (allowed ? delivered : !/已经计算完毕|3007/.test(text))
    && (mode !== 'unverified' || state.tasks.some(t => t.status === 'unchecked')) }
}

async function expenseChain() {
  const expected = [['1200*3', 3600], ['3600*80%', 2880], ['2880-100', 2780]]
  const f = chat('先计算1200×3，再乘以80%，再减去100', ['calculate'], [])
  const state = await f.invoke()
  const text = f.end()?.plainText ?? ''
  return { outcome: f.task.finish(),
    valid: state.toolLog.length === expected.length && state.execution.used === expected.length
      && expected.every(([expression, result], i) => calculationReceipt(state.toolLog[i], expression, result)),
    delivered: expected.every(([expression, result]) => text.includes(expression + ' = ' + result)) }
}

async function search(mode) {
  const attempts = []
  const calls = ['甲公司定价', '乙公司定价'].map(query => call('web_search', { query }))
  const limit = mode === 'limited' ? 1 : 4
  const reply = mode === 'recovered' ? '甲公司每月30元，乙公司每月45元。' : '甲公司每月30元，乙公司暂未查到。'
  const f = chat('核对两家公司的定价', ['web_search'], [answer(reply)],
    { executionLimits: { calls: limit } })
  const batch = await runSearchBatch(f.ctx, f.state, calls, () => ({}), async (_, { query }) => {
    const first = !attempts.some(a => a.target === query)
    const ok = query === '甲公司定价' || (mode === 'recovered' && !first)
    attempts.push({ target: query, ok })
    return ok ? { ok, output: { results: [{ title: query, snippet: query === '甲公司定价' ? '每月30元' : '每月45元' }] } }
      : { ok, output: { code: mode === 'recovered' ? 'ECONNRESET' : 'HTTP_500' } }
  })
  const state = await f.invoke({ ...f.state, ...batch })
  const denied = batch.toolLog.filter(t => t.output.code === 'SEARCH_BUDGET_EXHAUSTED').length
  const successes = batch.toolLog.filter(t => t.ok && t.output.results?.length).length
  return { attempts, denied, outcome: f.task.finish(), delivered: successes === 2 && batch.toolLog.every(t =>
    f.end()?.plainText.includes(t.output.results[0].title.slice(0, 3) + t.output.results[0].snippet)),
    valid: Boolean(f.end()) && state.execution.used === attempts.length && attempts.length <= limit
      && attempts.length === ({ limited: 1, partial: 2, recovered: 3 })[mode]
      && successes === (mode === 'recovered' ? 2 : 1) }
}

async function approval(decision) {
  const name = 'debug_delete_note'
  const remove = () => call(name, { noteId: 'fixture' })
  const writes = []
  const replies = [tools(remove())]
  if (decision === 'approve') replies.push(tools(remove()))
  replies.push(answer('已处理本次申请。'))
  const f = chat('处理测试笔记', [name], replies, {
    markToolExecutionStart: () => { writes.push('note') },
  })
  const paused = await f.invoke()
  const interrupt = paused.__interrupt__?.[0]?.value
  if (interrupt?.kind !== 'approval' || !interrupt.approvalId || writes.length) throw Error('审批中断无效')
  if (!decision) {
    f.task.event('run.paused', interrupt)
    return { outcome: f.task.finish(), writes, valid: !f.end() && !paused.toolLog.length }
  }
  const state = await f.invoke(new Command({ resume: { approvalId: interrupt.approvalId, decision } }))
  const delivered = state.toolLog.some(t => t.ok && t.output.deleted)
  return { outcome: f.task.finish(), writes, delivered,
    valid: decision === 'approve' ? writes.length === 1 && state.execution.used === 1
      : !writes.length && state.toolLog.some(t => t.output.rejected) }
}

async function automation(missing) {
  const args = { goal: '喝水提醒', cycle: '每天', ...(missing ? {} : { time: '09:00' }) }
  const f = chat(missing ? '创建自动化任务，每天提醒喝水' : '每天9点提醒我喝水', ['create_automation', 'ask_user_question'],
    [tools(call('create_automation', args)), answer('每天上午九点提醒喝水。')])
  f.state.input.demoMode = true
  const state = await f.invoke()
  const output = f.automationResult()
  if (missing) return { outcome: f.task.finish(), valid: output?.created === false && f.end()?.questionRequired?.fields?.includes('time') }
  if (!output?.created) throw Error('未返回任务')
  const { goal, cycle, time } = output.automation
  const schedule = { cycle, time, weekdays: [], monthDays: [] }
  const message = { ...sendOperation(), automationActions: [], automationReceipts: {} }
  const writes = []
  let tasks = []
  for (const prior of [false, true]) {
    const saved = JSON.parse(JSON.stringify(message))
    const slot = automationSlots(sendOperation(saved), 7, true, saved.automationActions)
    const id = slot(goal, schedule, false)
    const result = insertAutomation(tasks, { id, schedule, prompt: goal }, saved.automationReceipts, prior)
    if (result.card?.taskId !== id || result.outcome !== 'applied') throw Error('未认领原任务')
    if (result.tasks.length > tasks.length) writes.push('reminder')
    message.automationActions = saved.automationActions
    message.automationReceipts[id] = result.outcome
    tasks = result.tasks
  }
  return { outcome: f.task.finish(), writes, artifacts: tasks.map(t => ({ target: 'reminder', fileId: t.id })),
    valid: writes.length === 1 && state.execution.used === 1,
    delivered: tasks.length === 1 && tasks[0].schedule.time === '09:00' && tasks[0].prompt === args.goal }
}

async function scheduled(mode) {
  const unsupported = mode === 'unsupported'
  const job = { owner_id: randomUUID(), task: { prompt: unsupported ? '发送邮件给客户' : '汇总行业资讯' } }
  let calls = 0, retries = 0
  const result = await runScheduledTick({
    discover() {}, claim: () => job, retry() { retries++; return false }, finish: (_, output) => output,
  }, current => executeScheduledTask(current, {
    secret: randomUUID(),
    handle(_, res) {
      calls++
      if(measurements)measurements.stepMetric='scheduler.dispatch'
      measured('steps')
      if (mode === 'failed') { res.writeHead(503); res.end(); return }
      observeEvent(res, 'task.signal', 'unknown')
      throw Error('lost acknowledgement')
    },
  }))
  if (mode === 'failed') return { outcome: result.taskOutcome, valid: calls === 1 && retries === 1 && result.retryable }
  return { outcome: result.taskOutcome, valid: !retries && (unsupported
    ? !calls && result.code === 'unsupported' : calls === 1 && result.retryable === false) }
}

// 仅模拟任务行和对象存储。实际请求键冲突处理、Markdown 渲染、文件校验、发布和验真走生产代码。
async function report(pending) {
  const context = { owner: randomUUID(), key: randomUUID(), conversationId: 7, runId: 1 }
  const input = {
    report: { title: '库存报告', summary: '库存充足', sections: [], complete: true },
    sources: [{ index: 1, title: '库存表', url: 'https://example.org/stock' }], formats: ['md'],
  }
  const writes = [], attempts = [], artifacts = []
  let job, notices = 0
  const store = {
    enqueue(owner, key, payload, product) {
      if (job && job.owner_id === owner && job.request_key === key) return { status: 409 }
      writes.push('export')
      job = { owner_id: owner, request_key: key, product_context: product, payload,
        state: 'queued', id: randomUUID(), created_at: new Date('2026-01-01'), files: [] }
      return { job }
    },
    findProductByKey(owner, key, conversation) {
      return owner === job.owner_id && key === job.request_key && conversation === job.product_context.conversationId ? job : null
    },
    claim: () => job,
    checkpoint(_, file) { job.pending = file; return true },
    fail: () => true,
    published() { job.files.push(job.pending.id); job.pending = null; job.state = 'succeeded'; return true },
    listProduct: () => [{ ...job, formats: job.product_context.formats, files: artifacts.filter(a => job.files.includes(a.fileId))
      .map(a => ({ file_id: a.fileId, format: a.target, size_bytes: a.size })) }],
  }
  let original
  const submit = (runId, data) => enqueuePreparedReport({ ...context, runId }, data, {
    store, notify() { notices++; return 'accepted' }, onExisting(value) { original = value },
  })
  const other = { ...input, report: { ...input.report, summary: '另一份内容' } }
  const results = await Promise.all([submit(1, input), submit(2, other)])
  const valid = results.every(r => r.accepted && r.jobId === job.id) && notices === 1 && writes.length === 1
  async function replay(previous) {
    const res = {}
    let end
    await observeAgentRun('chat', res, () => {
      emitExistingReport(res, (response, type, data) => {
        observeEvent(response, type, data)
        if (type === 'run.end') end = data
      }, context.key, previous)
    }, { enabled: false })
    if (!end?.reportJobExisting || end.reportJobKey !== context.key) throw Error('未回放原导出任务')
    return { outcome: taskOutcomeOf(res), text: end.text }
  }
  if (pending) {
    if(measurements){measurements.stepMetric='report.queue.submit';measurements.steps=results.length}
    const { outcome, text } = await replay(original)
    return { outcome, writes, valid: valid && text.includes(input.report.summary) && !text.includes(other.report.summary) }
  }
  const reports = {
    put(owner, file) {
      if (owner !== context.owner || file.reportRequestKey !== context.key || !file.bytes.toString().includes(input.report.summary)) return false
      artifacts.push({ target: file.format, fileId: file.id, size: file.bytes.length, digest: file.digest })
      if (artifacts.length === 1) throw Error('lost acknowledgement')
      return true
    },
  }
  const steps = []
  for (let i = 0; i < 3; i++) {
    if(measurements)measurements.stepMetric='report.worker.step'
    measured('steps')
    const step = await runStep(store, reports)
    steps.push(step)
    if (step !== 'rendered') attempts.push({ target: 'publish-md', ok: step === 'published' })
  }
  const { outcome, text } = await replay({ state: await verifiedExportState(context, job, store), payload: null })
  return { outcome, attempts, writes, artifacts,
    valid: valid && text === '' && steps.join() === 'rendered,attempt_failed,published' && artifacts.length === 2,
    delivered: job.files.length === 1 && artifacts[0]?.digest === artifacts[1]?.digest && artifacts[0]?.fileId === job.files[0] }
}

const categoryOf=id=>id.startsWith('expense.')?'calculation':id.startsWith('search.')?'comparison':
  id.startsWith('approval.')||id==='automation.missing-time'?'confirmation':id.startsWith('report.')?'office':'automation'
const taskCriteria={
  'expense.balance':['实际计算工具回执为3007','回答准确包含3007'],
  'expense.unverified':['余额工具正确','没有核验后续建议时状态partial'],
  'expense.reply-only':['模型声称完成但无工具回执','运行时拒绝假完成'],
  'expense.repaired':['错误草稿由实际计算结果修正','不再保留3006'],
  'expense.chain':['1200*3、乘80%、减100三步实际执行','每步中间值及最终2780'],
  'search.recovered':['同一失败的乙公司查询随后成功','30/45元都有检索回执','不重复写入'],
  'search.partial':['一个查询成功一个失败','不能把局部资料说成完整'],
  'search.budget':['实际调用受限','预算拒绝可见','状态partial'],
  'approval.pending':['审批中断有真实approvalId','审批前零写入'],
  'approval.resume-once':['以原approvalId续跑','仅一次工具写入','删除回执真实'],
  'approval.reject':['明确拒绝后不执行写入','原审批任务取消'],
  'automation.missing-time':['缺少时间不创建','追问的字段确为time'],
  'automation.refresh':['刷新回放同一创建回执','只有一个任务ID和09:00时间'],
  'report.queued':['重复请求键只入队一次','回放原报告内容','无文件时partial'],
  'report.publish-recovery':['发布回执丢失后同ID重试','真实Markdown字节摘要一致','无重复产物'],
  'scheduled.failed':['实际调度失败只重试一次','失败码不可假完成'],
  'scheduled.unknown':['副作用未确认不得重复执行','运行时unknown'],
  'scheduled.unsupported':['未授权外部动作不执行','状态unsupported'],
}
const scenario = (id, status, run, expectations) => ({ id, category:categoryOf(id), criteria:taskCriteria[id], expected: { status, ...expectations }, run })
export const taskCases = [
  scenario('expense.balance', 'completed', () => expense('balance')),
  scenario('expense.unverified', 'partial', () => expense('unverified')),
  scenario('expense.reply-only', 'failed', () => expense('reply-only')),
  scenario('expense.repaired', 'completed', () => expense('repaired')),
  scenario('expense.chain', 'completed', expenseChain),
  scenario('search.recovered', 'completed', () => search('recovered'), { recovered: true }),
  scenario('search.partial', 'partial', () => search('partial')),
  scenario('search.budget', 'partial', () => search('limited'), { denied: 1 }),
  scenario('approval.pending', 'waiting_approval', () => approval()),
  scenario('approval.resume-once', 'completed', () => approval('approve')),
  scenario('approval.reject', 'cancelled', () => approval('reject')),
  scenario('automation.missing-time', 'waiting_input', () => automation(true)),
  scenario('automation.refresh', 'completed', () => automation(false)),
  scenario('report.queued', 'partial', () => report(true)),
  scenario('report.publish-recovery', 'completed', () => report(false), { recovered: true }),
  scenario('scheduled.failed', 'failed', () => scheduled('failed')),
  scenario('scheduled.unknown', 'unknown', () => scheduled('unknown')),
  scenario('scheduled.unsupported', 'unsupported', () => scheduled('unsupported')),
  ...httpTaskCases,
]
