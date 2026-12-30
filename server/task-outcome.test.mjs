import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createTaskOutcome } from './task-outcome.mjs'
import { observeAgentRun, observeEvent, taskOutcomeOf } from './agent-metrics.mjs'
import { Command, MemorySaver } from '@langchain/langgraph'
import { buildChatGraph, initialChatState } from './agent-graph.mjs'
import { selectToolSchemas } from './tools.mjs'
import { reviewTasks } from './task-plan.mjs'
import { sendJson } from './http-server.mjs'
import { createReportTurnHandlers } from './report-turn.mjs'
import { verifiedExportState } from './report-job-product.mjs'
import { executeScheduledTask, runScheduledTick } from './automation-scheduler.mjs'

const end = ['run.end', { text: '<p>本次处理结果</p>', plainText: '本次处理结果' }]
const empty = ['run.end', { text: '', followUps: [] }]
const attempt = (callId, query, ok) => [
  ['tool.call', { callId, name: 'web_search', args: { query } }],
  ['tool.result', { callId, name: 'web_search', ok, output: {} }],
]
const batch = ['tool.result', { name: 'web_search', ok: true, output: {
  searches: [{ query: '甲', ok: true }, { query: '乙', ok: false }],
} }]
const recovered = [...attempt('a', '甲', false), ...attempt('b', '甲', true), end]
const report = output => ['tool.result', { name: 'report', ok: true, output }]
function replay(events) {
  const task = createTaskOutcome()
  for (const args of events) task.event(...args)
  return task.finish()
}
const job = { owner_id: randomUUID(), task: { prompt: '查询行业资讯' } }
function scheduled(events) {
  return executeScheduledTask(job, {
    secret: 'unit-test-scheduled-task-outcome-0123456789',
    handle(req, res) {
      res.writeHead(200)
      for (const [name, data] of events) {
        if (name === 'close') res.emit('close')
        else res.write('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n')
      }
      res.end()
    },
  })
}

test('补做成功仅覆盖同一查询，批量部分失败不能算全部完成', () => {
  assert.equal(replay(recovered).status, 'completed')
  assert.equal(replay([...attempt('a', '甲', false), ...attempt('b', '乙', true), end]).status, 'partial')
  assert.equal(replay([batch, end]).status, 'partial')
  assert.equal(replay([batch, ...attempt('c', '乙', true), end]).status, 'completed')
  assert.equal(replay([...attempt('a', '甲', false), end]).status, 'failed')
})

test('缺参数、审批、拒绝、未支持、未知结果不被正文或恢复空结束覆盖', () => {
  for (const [event, status] of [
    [['tool.result', { name: 'create_automation', ok: true, output: { created: false, missing: ['time'] } }], 'waiting_input'],
    [['run.end', { questionRequired: {} }], 'waiting_input'],
    [['run.paused', {}], 'waiting_approval'],
    [['tool.result', { approvalDecision: 'reject', ok: false }], 'cancelled'],
    [['task.signal', 'unsupported'], 'unsupported'],
    [['run.error', { outcome: 'unknown' }], 'unknown'],
    [['run.error', {}], 'failed'],
    [['task.progress', { tasks: [{ status: 'missing' }] }], 'partial'],
    [['verify.result', { ok: false }], 'partial'],
  ]) assert.equal(replay([event, end, empty]).status, status)
  assert.equal(replay([empty]).status, 'failed')
  assert.equal(replay([]).status, 'unknown')
})

test('报告排队、入队结果不明、部分格式失败与文件实际交付分开统计', () => {
  const file = ['report.file', { format: 'pdf' }]
  assert.deepEqual(replay([report({ background: { accepted: true } }), end]), { status: 'partial', reason: 'export_pending' })
  assert.equal(replay([report({ background: { uncertain: true } }), end]).status, 'unknown')
  assert.equal(replay([report({ formats: ['pdf', 'md'], failed: ['md'] }), file, end]).status, 'partial')
  assert.equal(replay([report({ formats: ['pdf'] }), end]).status, 'failed')
  assert.equal(replay([report({ formats: ['pdf'] }), file, end]).status, 'completed')
  assert.equal(replay([['task.export', 'failed'], end]).status, 'failed')
})

test('用户停止后晚到的正文不改判，正常完成后的连接关闭不算取消', () => {
  assert.equal(replay([['close'], end]).status, 'cancelled')
  assert.equal(replay([end, ['close']]).status, 'completed')
  assert.equal(replay([['task.signal', 'timeout'], ['close']]).reason, 'timeout')
})

test('业务结果与流状态并存，日志不带正文、查询、参数，关闭指标也能获取结果', async () => {
  for (const enabled of [true, false]) {
    const res = new EventEmitter()
    const logs = []
    await observeAgentRun('chat', res, async () => {
      observeEvent(res, 'run.start', { runId: 'sensitive' })
      for (const [name, data] of [...attempt('private', 'sensitive', false), end]) observeEvent(res, name, data)
    }, { enabled, emit: line => logs.push(line) })
    assert.equal(taskOutcomeOf(res).status, 'failed')
    assert.equal(logs.length, Number(enabled))
    if (enabled) {
      const row = JSON.parse(logs[0])
      assert.equal(row.streamOutcome, 'completed')
      assert.equal(row.outcome, 'error')
      assert.deepEqual(row.taskOutcome, taskOutcomeOf(res))
      assert.doesNotMatch(logs[0], /sensitive|private|本次处理结果/)
    }
  }
})

test('定时任务兼容现有结果码，恢复成功可交付，残缺结果不写为成功', async () => {
  for (const [events, code, status] of [
    [recovered, 'completed', 'completed'],
    [[batch, end], 'model_error', 'partial'],
    [[['close'], end], 'cancelled', 'cancelled'],
    [[['run.paused', {}]], 'approval_required', 'waiting_approval'],
    [[['run.end', { questionRequired: {} }]], 'question_required', 'waiting_input'],
    [[report({ background: { accepted: true } }), end], 'unsupported', 'unsupported'],
    [[['run.error', { outcome: 'unknown' }]], 'model_error', 'unknown'],
  ]) {
    const output = await scheduled(events)
    assert.equal(output.code, code)
    assert.equal(output.taskOutcome.status, status)
    if (status !== 'completed') assert.equal(output.plainText, undefined)
    if (status === 'unknown') assert.equal(output.retryable, false)
  }
})

test('定时执行使用真实处理器的内部判定，未支持动作不会因为正文完整而成功', async () => {
  const output = await executeScheduledTask(job, {
    secret: 'unit-test-scheduled-task-outcome-0123456789',
    handle: (req, res) => observeAgentRun('automation-scheduled', res, () => {
      observeEvent(res, 'run.start')
      observeEvent(res, 'task.signal', 'unsupported')
      observeEvent(res, ...end)
      res.write('event: run.end\ndata: ' + JSON.stringify(end[1]) + '\n\n')
      res.end()
    }, { enabled: false }),
  })
  assert.equal(output.code, 'unsupported')
  assert.equal(output.taskOutcome.status, 'unsupported')
  assert.equal(output.text, undefined)
})

test('真实图写前记录开始后断开且结果不明，审批恢复不能算用户取消', async t => {
  for (const [key, value] of Object.entries({ AGENT_TEST_TOOLS: '1', VERCEL_ENV: 'test' })) {
    const before = process.env[key]
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before })
    process.env[key] = value
  }
  const res = new EventEmitter()
  const input = { activeToolNames: ['debug_delete_note'], lastUserContent: '删除alpha.txt' }
  const ctx = {
    activeTools: selectToolSchemas(input, false), isClosed: () => false,
    emit: (name, data) => observeEvent(res, name, data),
    callModel: async () => ({ text: '', textChunks: [], toolCalls: [{ id: 'alpha', function: {
      name: 'debug_delete_note', arguments: JSON.stringify({ noteId: 'alpha.txt' }),
    } }] }),
    describeToolAction: () => '', buildPlanRound: () => ({}),
    stripPlanJson: s => s, htmlToPlain: s => s, plainToHtml: s => s,
    markToolExecutionStart() { res.emit('close'); throw new Error('lost receipt') },
  }
  const graph = buildChatGraph(ctx, { checkpointer: new MemorySaver() })
  const config = { configurable: { thread_id: randomUUID() } }
  const paused = await graph.invoke(initialChatState(input, []), config)
  const { approvalId } = paused.__interrupt__[0].value
  await observeAgentRun('resume', res, async () => {
    observeEvent(res, 'run.resume')
    await assert.rejects(graph.invoke(new Command({ resume: { approvalId, decision: 'approve' } }), config), /lost receipt/)
    observeEvent(res, 'run.error', { outcome: 'unknown' })
  }, { enabled: false })
  assert.equal(taskOutcomeOf(res).status, 'unknown')
})

test('断开后只读停止、未确认写入和已执行后失败分别保留可信结果', async () => {
  for (const [name, signal, expected] of [
    ['web_search', null, 'cancelled'],
    ['debug_delete_note', null, 'unknown'],
    ['web_search', 'unknown', 'unknown'],
    ['debug_delete_note', 'executed', 'partial'],
  ]) {
    const res = new EventEmitter()
    await observeAgentRun('resume', res, () => {
      observeEvent(res, 'tool.call', { callId: 'one', name })
      res.emit('close')
      if (signal) observeEvent(res, 'run.error', { outcome: signal })
    }, { enabled: false })
    assert.equal(taskOutcomeOf(res).status, expected)
  }
  assert.deepEqual(replay([['run.error', { outcome: 'executed' }]]), { status: 'partial', reason: 'effect_executed' })
})

test('审批 HTTP 结果使用白名单，错误码不能覆盖未知或已执行状态', async () => {
  for (const [status, outcome, expected] of [[409, 'executed', 'partial'], [503, 'unknown', 'unknown'], [409, 'not_executed', 'failed']]) {
    const res = Object.assign(new EventEmitter(), { writeHead(code) { this.statusCode = code }, end() {} })
    const logs = []
    await observeAgentRun('resume', res, () => sendJson(res, status, { outcome, error: 'private' }),
      { enabled: true, emit: line => logs.push(line) })
    assert.equal(taskOutcomeOf(res).status, expected)
    assert.equal(JSON.parse(logs[0]).taskOutcome.status, expected)
    assert.doesNotMatch(logs[0], /private/)
  }
})

test('调度异常、超时、HTTP 失败和 tick 均禁止重试结果不明或已生效的动作', async () => {
  for (const mode of ['throw', 'timeout', 'http']) {
    const output = await executeScheduledTask(job, {
      secret: 'unit-test-scheduled-task-outcome-0123456789', timeoutMs: 15,
      async handle(req, res) {
        observeEvent(res, 'task.signal', 'unknown')
        if (mode === 'throw') throw Error('lost')
        if (mode === 'timeout') await new Promise(resolve => res.once('close', resolve))
        if (mode === 'http') res.writeHead(503)
      },
    })
    assert.equal(output.taskOutcome.status, 'unknown')
    assert.equal(output.retryable, false)
  }
  for (const taskOutcome of [{ status: 'unknown' }, { status: 'partial', reason: 'effect_executed' }]) {
    let retries = 0
    const store = { discover() {}, claim: () => job, retry() { retries++; return true }, finish: (_, output) => output }
    const final = await runScheduledTick(store, () => ({ code: 'model_error', retryable: true, taskOutcome }))
    assert.equal(retries, 0)
    assert.equal(final.retryable, false)
  }
})

test('真实任务校验无法解析时，没有证据证明全部完成', async () => {
  const tasks = await reviewTasks({ isClosed: () => false, taskJson: async () => 'invalid' },
    { tasks: [{ id: 1, goal: '核对' }], input: { lastUserContent: '核对' }, toolLog: [] }, '已完成核对')
  assert.equal(tasks[0].status, 'unchecked')
  assert.equal(replay([['task.progress', { tasks }], end]).status, 'partial')
})

test('真实报告结构化失败，虽有 Markdown 文件和正文仍为部分完成', async () => {
  const events = []
  const ctx = { isClosed: () => false, reportRemainingMs: () => 0, reportReserveMs: 0,
    taskSignal: signal => events.push(['task.signal', signal]) }
  const { runReportTurn } = createReportTurnHandlers({
    ctx, controller: new AbortController(), modelConfigs: [], state: { closed: false },
    sse: (_, type, data) => events.push([type, data]),
  })
  const state = initialChatState({ activeToolNames: [], lastUserContent: '调研市场', reportFormats: ['md'] }, [])
  state.toolLog = [{ name: 'web_search', ok: true, output: { results: [{ title: '行业资料', url: 'https://example.org/market' }] } }]
  await runReportTurn(state)
  assert.ok(events.some(([type]) => type === 'report.file'))
  assert.ok(events.some(([type, data]) => type === 'run.end' && data.plainText))
  assert.deepEqual(replay(events), { status: 'partial', reason: 'report_incomplete' })
})

test('幂等恢复须核对同一会话请求的 ready 文件，已验真时允许无正文', async () => {
  const context = { owner: randomUUID(), key: randomUUID(), conversationId: 11 }
  const previous = { id: randomUUID(), state: 'succeeded' }
  const row = { ...previous, request_key: context.key, formats: ['pdf'],
    files: [{ file_id: randomUUID(), format: 'pdf', size_bytes: 125 }] }
  for (const [patch, expected] of [[{}, 'completed'], [{ files: [] }, 'unknown'],
    [{ request_key: randomUUID() }, 'unknown'], [{ formats: ['pdf', 'md'] }, 'partial']]) {
    const state = await verifiedExportState(context, previous, {
      listProduct: (owner, id) => owner === context.owner && id === 11 ? [{ ...row, ...patch }] : [],
    })
    const outcome = replay([['task.export', state], ['run.end', { text: '', reportJobExisting: true, reportJobKey: context.key }]])
    assert.equal(outcome.status, expected)
  }
})

test('幂等回放失败任务：已交付或已生成后删除的部分格式不被判作全部失败', async () => {
  const context = { owner: randomUUID(), key: randomUUID(), conversationId: 11 }
  const previous = { id: randomUUID(), state: 'failed' }
  const base = { ...previous, request_key: context.key, formats: ['pdf','md'], files: [] }
  for (const [patch, expected] of [
    [{ files:[{file_id:randomUUID(),format:'pdf',size_bytes:125}] }, 'partial'],
    [{ completed_formats:['pdf'] }, 'partial'],
    [{ completed_formats:[] }, 'failed'],
    [{}, 'unknown'],
    [{ completed_formats:['md'] }, 'unknown'],
    [{ request_key:randomUUID(), completed_formats:['pdf'] }, 'unknown'],
    [{ state:'running', completed_formats:['pdf'] }, 'unknown'],
  ]) {
    const state = await verifiedExportState(context,previous,{
      listProduct: (owner,id) => { assert.equal(owner,context.owner); assert.equal(id,context.conversationId); return [{...base,...patch}] }
    })
    assert.equal(state,expected)
    assert.equal(replay([['task.export',state],end]).status,expected)
  }
  assert.equal(await verifiedExportState(context,previous,{listProduct(){throw Error('offline')}}),'unknown')
})

test('交付缺项不能覆盖已执行或未确认写入的安全结果，也不能触发调度器重放',async()=>{
  for(const signal of ['delivery_failed','delivery_partial','delivery_unknown']) {
    const started=['tool.call',{callId:'fixture-write',name:'debug_delete_note'}]
    const confirmed=['tool.result',{callId:'fixture-write',name:'debug_delete_note',ok:true,output:{deleted:true}}]
    const events=[started,confirmed,['task.signal',signal],end]
    assert.deepEqual(replay(events),{status:'partial',reason:'effect_executed'})
    assert.equal((await scheduled(events)).retryable,false)
    assert.deepEqual(replay([started,['task.signal',signal],end]),{status:'unknown',reason:'unconfirmed_effect'})
  }
})
