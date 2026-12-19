// 只测图本身的结构，不重复黄金快照已经覆盖的执行过程。
import test from 'node:test'
import assert from 'node:assert/strict'
import { StateGraph, START, END, Command, MemorySaver } from '@langchain/langgraph'
import { randomUUID } from 'node:crypto'
import { getLocalCheckpointer } from './checkpointer.mjs'
import { buildChatGraph, initialChatState, ChatState, RECURSION_LIMIT } from './agent-graph.mjs'

function fakeCtx(overrides = {}) {
  const called = { workbench: 0, callModel: 0, emit: [] }
  return {
    ctxCalled: called,
    ctx: {
      res: {},
      emit: (event, payload) => called.emit.push({ event, payload }),
      isClosed: () => false,
      signal: new AbortController().signal,
      modelConfigs: [],
      activeTools: [],
      automationSeed: null,
      callModel: async () => { called.callModel++; return { text: '', textChunks: [], toolCalls: [] } },
      rewriteAnswer: async () => '',
      checkNewsSummary: async () => '',
      runWorkbenchRound: async () => { called.workbench++ },
      generateFollowUps: async () => [],
      stripPlanJson: (text) => text,
      htmlToPlain: (html) => String(html ?? ''),
      plainToHtml: (text) => String(text ?? ''),
      buildPlanRound: () => ({ summary: '', title: '', intents: [], slots: [] }),
      describeToolAction: () => '',
      usage: null,
      ...overrides,
    },
  }
}

test('workbenchRound 为真时只走 workbench 节点', async () => {
  const { ctx, ctxCalled } = fakeCtx()
  const graph = buildChatGraph(ctx)
  const input = initialChatState({ workbenchRound: true, lastUserContent: '做一个工作台' }, [])
  await graph.invoke(input, { recursionLimit: RECURSION_LIMIT })

  assert.equal(ctxCalled.workbench, 1, 'workbench 节点应被调用一次')
  assert.equal(ctxCalled.callModel, 0, '不应进入 agent 节点去调模型')
})

test('节点连续 30 次返回 next=agent 时不触发递归上限', async () => {
  // 真实 agent 节点按 MAX_AGENT_STEPS 自己收口，这里用一个假的 agent 节点专门验证
  // RECURSION_LIMIT 生效：同样的 ChatState，连续 30 次 next:'agent' 必须能跑完。
  let visits = 0
  const graph = new StateGraph(ChatState)
    .addNode('agent', () => ({ step: ++visits, next: visits < 30 ? 'agent' : 'end' }))
    .addConditionalEdges(START, () => 'agent', { agent: 'agent' })
    .addConditionalEdges('agent', state => state.next, { agent: 'agent', end: END })
    .compile()

  assert.ok(RECURSION_LIMIT >= 30, 'RECURSION_LIMIT 必须大于 30')
  const result = await graph.invoke(initialChatState({}, []), { recursionLimit: RECURSION_LIMIT })
  assert.equal(visits, 30)
  assert.equal(result.next, 'end')
})

test('今日概览报告检索成功后直接整理，不先生成一份会被再次改写的草稿', async () => {
  const reports = []
  const { ctx, ctxCalled } = fakeCtx({ runReportTurn: async state => { reports.push(state) } })
  const input = initialChatState({
    lastUserContent: '帮我调研今天发生的重要新闻，整理成一份 Word 报告，附上检索来源。',
    reportFormats: ['docx'],
    activeToolNames: ['web_search'],
  }, [])
  input.toolLog = [{
    name: 'web_search',
    ok: true,
    output: { results: [{ title: '今日新闻', url: 'https://example.com/today', snippet: '本轮真实检索返回的新闻摘要' }] },
  }]
  await buildChatGraph(ctx).invoke(input, { recursionLimit: RECURSION_LIMIT })
  assert.equal(ctxCalled.callModel, 0)
  assert.equal(reports.length, 1)
  assert.deepEqual(reports[0].toolLog, input.toolLog)
})

test('initialChatState 可被 JSON 原样还原（状态里只有可序列化数据）', () => {
  const state = initialChatState(
    { messages: [{ role: 'user', content: '你好' }], lastUserContent: '你好', intentMode: 'chat' },
    [{ role: 'system', content: '系统提示' }],
  )
  assert.deepStrictEqual(JSON.parse(JSON.stringify(state)), state)

  // 状态里不能出现 res / controller / apiKey / 函数
  const serialized = JSON.stringify(state)
  for (const forbidden of ['apiKey', 'modelConfigs', 'controller', '"res"']) {
    assert.ok(!serialized.includes(forbidden), `状态里不应出现 ${forbidden}`)
  }
})


const DELETE_TOOL = 'debug_delete_note'
function deleteCall(id, noteId) {
  return { id, type: 'function', function: { name: DELETE_TOOL, arguments: JSON.stringify({ noteId }) } }
}
function scriptedDeleteGraph(responses, checkpointer = new MemorySaver(), overrides = {}) {
  const { ctx, ctxCalled } = fakeCtx({
    callModel: async () => responses.shift() ?? { text: '已完成。', textChunks: ['已完成。'], toolCalls: [] },
    describeToolAction: (_name, args) => `删除「${args.noteId}」`,
    buildPlanRound: calls => ({ summary: '', title: '', intents: calls.map(call => ({ text: call.function.arguments })), slots: [] }),
    ...overrides,
  })
  return { graph: buildChatGraph(ctx, { checkpointer }), events: ctxCalled.emit, ctxCalled }
}
function testState({ conversationAllowed = false, demoMode = false } = {}) {
  return initialChatState({
    messages: [], lastUserContent: '删除测试对象', activeToolNames: [DELETE_TOOL],
    conversationAllowed, demoMode,
  }, [])
}
function checkpointConfig() { return { configurable: { thread_id: randomUUID() }, recursionLimit: RECURSION_LIMIT } }
async function withTestDeleteTools(run) {
  const oldEnabled = process.env.AGENT_TEST_TOOLS
  const oldEnvironment = process.env.VERCEL_ENV
  process.env.AGENT_TEST_TOOLS = '1'
  delete process.env.VERCEL_ENV
  try { return await run() }
  finally {
    if (oldEnabled === undefined) delete process.env.AGENT_TEST_TOOLS; else process.env.AGENT_TEST_TOOLS = oldEnabled
    if (oldEnvironment === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = oldEnvironment
  }
}

test('MemorySaver 同进程审批：批准、拒绝与工具失败都发出精确审批元数据', async () => withTestDeleteTools(async () => {
  const checkpointer = await getLocalCheckpointer()
  assert.equal(checkpointer.constructor.name, 'MemorySaver')
  const exercise = async ({ decision, demoMode = false }) => {
    const { graph, events } = scriptedDeleteGraph([
      { text: '', textChunks: [], toolCalls: [deleteCall(`call-${decision}`, `target-${decision}`)] },
      { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] },
    ], checkpointer)
    const config = checkpointConfig()
    const paused = await graph.invoke(testState({ demoMode }), { ...config, configurable: { ...config.configurable } })
    const approval = paused.__interrupt__?.[0]?.value
    assert.ok(approval?.approvalId)
    assert.equal(approval.targetName, `target-${decision}`)
    assert.equal(events.some(event => event.event === 'tool.result'), false, '审批前不应执行或产生 tool.result')
    const result = await graph.invoke(new Command({ resume: { approvalId: approval.approvalId, decision, scope: 'once' } }), config)
    assert.equal(result.__interrupt__?.length ?? 0, 0)
    const toolResult = events.find(event => event.event === 'tool.result')?.payload
    assert.equal(toolResult.approvalId, approval.approvalId)
    assert.equal(toolResult.approvalDecision, decision)
    return toolResult
  }

  const approved = await exercise({ decision: 'approve' })
  assert.equal(approved.approvalStatus, 'approved')
  assert.equal(approved.ok, true)
  assert.equal(approved.output.noteId, 'target-approve')

  const rejected = await exercise({ decision: 'reject' })
  assert.equal(rejected.approvalStatus, 'rejected')
  assert.equal(rejected.output.rejected, true)
  assert.equal(rejected.output.deleted, undefined, '拒绝绝不能执行测试删除')

  const failed = await exercise({ decision: 'approve', demoMode: true })
  assert.equal(failed.ok, false)
  assert.equal(failed.approvalStatus, 'failed', '批准后工具返回失败应记录 failed，而非 approved')
}))

test('连续审批各自绑定准确目标、approvalId 与 tool call，不能复用前一目标', async () => withTestDeleteTools(async () => {
  const { graph, events } = scriptedDeleteGraph([
    { text: '', textChunks: [], toolCalls: [deleteCall('call-alpha', 'alpha'), deleteCall('call-beta', 'beta')] },
    { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] },
  ])
  const config = checkpointConfig()
  const firstPause = await graph.invoke(testState(), config)
  const first = firstPause.__interrupt__?.[0]?.value
  assert.equal(first?.targetName, 'alpha')
  assert.ok(first?.approvalId)
  assert.equal(events.some(event => event.event === 'tool.result'), false, '同批删除应全部等待审批')

  const secondPause = await graph.invoke(new Command({ resume: { approvalId: first.approvalId, decision: 'approve', scope: 'once' } }), config)
  const second = secondPause.__interrupt__?.[0]?.value
  assert.equal(second?.targetName, 'beta', '第二次暂停必须提取第二个调用的目标')
  assert.ok(second?.approvalId)
  assert.notEqual(second.approvalId, first.approvalId, '不同工具调用必须使用不同 approvalId')
  assert.equal(events.some(event => event.event === 'tool.result'), false, '第二个删除未审批前整批仍不得执行')

  await graph.invoke(new Command({ resume: { approvalId: second.approvalId, decision: 'approve', scope: 'once' } }), config)
  const results = events.filter(event => event.event === 'tool.result').map(event => event.payload)
  assert.deepEqual(results.map(result => [result.callId, result.output.noteId, result.approvalId]), [
    ['call-alpha', 'alpha', first.approvalId],
    ['call-beta', 'beta', second.approvalId],
  ])
  assert.ok(results.every(result => result.approvalDecision === 'approve' && result.approvalStatus === 'approved'))
}))

test('允许此对话在同轮后续删除和后续轮次生效，但不泄漏到其他对话', async () => withTestDeleteTools(async () => {
  const { graph, events } = scriptedDeleteGraph([
    { text: '', textChunks: [], toolCalls: [deleteCall('call-first', 'first')] },
    { text: '', textChunks: [], toolCalls: [deleteCall('call-same-turn', 'same-turn')] },
    { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] },
  ])
  const config = checkpointConfig()
  const paused = await graph.invoke(testState(), config)
  const approval = paused.__interrupt__?.[0]?.value
  assert.equal(approval.targetName, 'first')
  const afterConversationApproval = await graph.invoke(new Command({ resume: { approvalId: approval.approvalId, decision: 'approve', scope: 'conversation' } }), config)
  assert.equal(afterConversationApproval.__interrupt__?.length ?? 0, 0, '同轮第二次删除复用该对话授权，不应再次暂停')
  assert.deepEqual(events.filter(event => event.event === 'tool.result').map(event => event.payload.output.noteId), ['first', 'same-turn'])

  const nextTurn = scriptedDeleteGraph([
    { text: '', textChunks: [], toolCalls: [deleteCall('call-next-turn', 'next-turn')] },
    { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] },
  ])
  const nextTurnState = testState({ conversationAllowed: true })
  assert.equal(nextTurnState.conversationAllowed, true)
  const nextResult = await nextTurn.graph.invoke(nextTurnState, checkpointConfig())
  assert.equal(nextResult.__interrupt__?.length ?? 0, 0, '已签名授权的同一对话后续轮次无需重复审批')
  assert.equal(nextTurn.events.filter(event => event.event === 'tool.result')[0].payload.approvalDecision, 'approve')

  const otherConversation = scriptedDeleteGraph([
    { text: '', textChunks: [], toolCalls: [deleteCall('call-other', 'other-conversation')] },
  ])
  const otherResult = await otherConversation.graph.invoke(testState({ conversationAllowed: false }), checkpointConfig())
  assert.equal(otherResult.__interrupt__?.[0]?.value.targetName, 'other-conversation', '其他对话仍必须单独审批')
}))

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
function deleteResponses() {
  return [
    { text: '', textChunks: [], toolCalls: [deleteCall('call-write-ahead', 'write-ahead.txt')] },
    { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] },
  ]
}
async function pausedWriteAheadGraph(overrides) {
  const graphCase = scriptedDeleteGraph(deleteResponses(), new MemorySaver(), overrides)
  const config = checkpointConfig()
  const paused = await graphCase.graph.invoke(testState(), config)
  const approval = paused.__interrupt__?.[0]?.value
  assert.ok(approval?.approvalId)
  return { ...graphCase, config, approval }
}

test('写前顺序：start hook 延迟 100ms 时 tool.result 不会先发生；旧实现会先执行工具', async () => withTestDeleteTools(async () => {
  const order = []
  const { graph, config, approval, events } = await pausedWriteAheadGraph({
    markToolExecutionStart: async () => { await sleep(100); order.push('start:done') },
    markToolExecutionResult: async () => { order.push('result:done') },
  })
  await graph.invoke(new Command({ resume: { approvalId: approval.approvalId, decision: 'approve', scope: 'once' } }), config)
  assert.deepEqual(order, ['start:done', 'result:done'], '工具副作用必须等写前记录提交之后')
  const toolResult = events.find(e => e.event === 'tool.result')
  assert.ok(toolResult, '工具确实执行了一次')
  assert.equal(toolResult.payload.approvalId, approval.approvalId)
}))

test('写前失败：start hook 的 rejection 阻断工具，callModel 不进入下一轮', async () => withTestDeleteTools(async () => {
  let modelCalls = 0
  const responses = deleteResponses()
  const { graph, config, approval, events } = await pausedWriteAheadGraph({
    callModel: async () => { modelCalls++; return responses.shift() ?? { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] } },
    markToolExecutionStart: async () => { throw new Error('写前记录持久化失败') },
    markToolExecutionResult: async () => {},
  })
  await assert.rejects(
    graph.invoke(new Command({ resume: { approvalId: approval.approvalId, decision: 'approve', scope: 'once' } }), config),
    /写前记录持久化失败/,
  )
  assert.equal(events.filter(e => e.event === 'tool.result').length, 0, '写前失败时工具调用次数必须为 0')
  assert.equal(modelCalls, 1, '失败后不得进入下一模型调用')
}))

test('结果持久化 await：result hook 延迟时 graph 不会进入下一模型调用', async () => withTestDeleteTools(async () => {
  const order = []
  const responses = deleteResponses()
  const { graph, config, approval } = await pausedWriteAheadGraph({
    callModel: async () => { order.push('model'); return responses.shift() ?? { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] } },
    markToolExecutionStart: async () => {},
    markToolExecutionResult: async () => { await sleep(100); order.push('result:done') },
  })
  order.length = 0 // 首轮暂停前的模型调用不计入本次顺序断言
  await graph.invoke(new Command({ resume: { approvalId: approval.approvalId, decision: 'approve', scope: 'once' } }), config)
  assert.deepEqual(order, ['result:done', 'model'], '结果落库完成后才允许继续模型轮次')
}))

test('幂等 consumed：start hook 返回已有结果时不再执行工具副作用', async () => withTestDeleteTools(async () => {
  const { graph, config, approval, events } = await pausedWriteAheadGraph({
    markToolExecutionStart: async () => ({ created: false, state: 'consumed', execution: { outcome: 'executed' } }),
    markToolExecutionResult: async () => { throw new Error('不应再次写结果') },
  })
  const result = await graph.invoke(new Command({ resume: { approvalId: approval.approvalId, decision: 'approve', scope: 'once' } }), config)
  assert.equal(result.__interrupt__?.length ?? 0, 0)
  const toolResult = events.find(e => e.event === 'tool.result')?.payload
  assert.equal(toolResult.output.idempotent, true)
  assert.equal(toolResult.output.outcome, 'executed')
  assert.equal(toolResult.output.deleted, undefined, '重复开始不得再次触发工具副作用')
}))

test('写前返回 created=false + started：工具零执行、不进下一模型轮次，抛 APPROVAL_TOOL_EXECUTION_IN_PROGRESS', async () => withTestDeleteTools(async () => {
  let modelCalls = 0
  const responses = deleteResponses()
  const { graph, config, approval, events } = await pausedWriteAheadGraph({
    callModel: async () => { modelCalls++; return responses.shift() ?? { text: '已处理。', textChunks: ['已处理。'], toolCalls: [] } },
    markToolExecutionStart: async () => ({ created: false, state: 'started', execution: { state: 'started', outcome: null } }),
    markToolExecutionResult: async () => { throw new Error('不应写结果') },
  })
  modelCalls = 0
  events.length = 0
  await assert.rejects(
    graph.invoke(new Command({ resume: { approvalId: approval.approvalId, decision: 'approve', scope: 'once' } }), config),
    error => error?.code === 'APPROVAL_TOOL_EXECUTION_IN_PROGRESS'
      || /APPROVAL_TOOL_EXECUTION_IN_PROGRESS/.test(error?.message ?? ''),
  )
  assert.equal(events.filter(e => e.event === 'tool.result').length, 0, 'executeTool 调用次数必须为 0')
  assert.equal(modelCalls, 0, '不得进入下一轮模型')
}))
