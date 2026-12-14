// 只测图本身的结构，不重复黄金快照已经覆盖的执行过程。
import test from 'node:test'
import assert from 'node:assert/strict'
import { StateGraph, START, END } from '@langchain/langgraph'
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
