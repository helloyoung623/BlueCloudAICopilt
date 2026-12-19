// Checkpoint 安全：图状态必须只含可序列化数据；API Key / 密钥 / response / 函数 / AbortSignal
// 只能存在于每次请求新建的 RunContext，绝不能被 PostgresSaver 持久化。
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildChatGraph, initialChatState, RECURSION_LIMIT } from './agent-graph.mjs'
import { getLocalCheckpointer, resetCheckpointerForTests } from './checkpointer.mjs'
import { rebuildRunContext } from './index.mjs'

process.env.AGENT_TEST_TOOLS = '1'

const API_KEY_SENTINEL = 'checkpoint-test-api-key-sentinel-000000'
const SECRET_SENTINEL = 'checkpoint-test-model-switch-secret-sentinel-000000'
const THREAD = '33333333-3333-4333-8333-333333333333'

function fakeCtx() {
  const saved = []
  return {
    saved,
    ctx: {
      emit: (event, payload) => saved.push({ event, payload }),
      isClosed: () => false,
      signal: new AbortController().signal,
      // 故意把敏感值放进 ctx：它们不能出现在 checkpoint 里。
      modelConfigs: [{ model: 'test', baseUrl: 'https://test.invalid', apiKey: API_KEY_SENTINEL }],
      activeTools: [{ type: 'function', function: { name: 'debug_delete_note', description: 'test', parameters: { type: 'object', properties: { noteId: { type: 'string' } }, required: ['noteId'] } } }],
      callModel: async () => ({
        text: '', textChunks: [], finishReason: 'tool_calls',
        toolCalls: [{ id: 'call-checkpoint', type: 'function', function: { name: 'debug_delete_note', arguments: JSON.stringify({ noteId: 'checkpoint.txt' }) } }],
      }),
      rewriteAnswer: async () => '',
      checkNewsSummary: async () => '',
      runWorkbenchRound: async () => {},
      runReportTurn: async () => {},
      runFormatQuestion: async () => {},
      generateFollowUps: async () => [],
      stripPlanJson: text => String(text ?? ''),
      htmlToPlain: html => String(html ?? ''),
      plainToHtml: text => String(text ?? ''),
      buildPlanRound: () => ({ summary: '', title: '', intents: [], slots: [] }),
      describeToolAction: () => '',
      usage: null,
      skillToolEnabled: false,
      loadSkill: () => null,
      reportRemainingMs: () => 1000,
      reportReserveMs: 100,
      reportMinAgentMs: 100,
      reportForcedSearchMs: 100,
      modelCallTimeoutMs: 100,
      markToolExecutionStart: () => {},
      markToolExecutionResult: () => {},
      res: { write() {}, writeHead() {}, end() {} },
    },
  }
}

function assertSerializable(value, path = 'state') {
  if (value === null || value === undefined) return
  if (typeof value === 'function') throw new Error(`${path} 含函数，不能进 checkpoint`)
  if (typeof value === 'object') {
    if (value instanceof AbortSignal || value instanceof Response || value instanceof AbortController) {
      throw new Error(`${path} 含运行时对象`)
    }
    const proto = Object.getPrototypeOf(value)
    assert.ok(proto === Object.prototype || proto === Array.prototype || proto === null, `${path} 不是普通对象/数组`)
    for (const [key, child] of Object.entries(value)) assertSerializable(child, `${path}.${key}`)
  }
}

test('审批中断处的 checkpoint 状态只含可序列化数据，没有 Key / Secret / response / 函数', async () => {
  resetCheckpointerForTests()
  const { ctx } = fakeCtx()
  const saver = await getLocalCheckpointer()
  const graph = buildChatGraph(ctx, { checkpointer: saver })
  const config = { recursionLimit: RECURSION_LIMIT, configurable: { thread_id: THREAD } }
  const input = {
    messages: [{ role: 'user', content: '删除 checkpoint.txt' }],
    lastUserContent: '删除 checkpoint.txt',
    intentMode: 'chat',
    workbenchRound: false,
    demoMode: false,
    automationSeed: null,
    reportFormats: [],
    reportNeedsFormatChoice: false,
    reportQuery: '',
    activeToolNames: ['debug_delete_note'],
  }
  const result = await graph.invoke(initialChatState(input, [{ role: 'system', content: 'system' }]), config)
  assert.equal(result?.__interrupt__?.[0]?.value?.kind, 'approval')

  const snapshot = await graph.getState(config)
  assertSerializable(snapshot.values)
  const serialized = JSON.stringify(snapshot.values)
  assert.ok(!serialized.includes(API_KEY_SENTINEL), 'checkpoint 不能含 API Key')
  assert.ok(!serialized.includes(SECRET_SENTINEL), 'checkpoint 不能含 MODEL_SWITCH_SECRET')
  assert.ok(snapshot.values.input, '可序列化 input 应随 checkpoint 保存，供跨进程重建')
  assert.ok(Array.isArray(snapshot.values.pending?.calls), '待执行调用（可序列化）应保存在 checkpoint')
  resetCheckpointerForTests()
})

test('rebuildRunContext 只从 checkpoint input 取可序列化数据，敏感值留在内存 ctx/config', async () => {
  const input = { lastUserContent: '删除 checkpoint.txt', activeToolNames: ['debug_delete_note'], reportFormats: [] }
  const resumed = rebuildRunContext({
    res: { write() {}, writeHead() {}, end() {} },
    body: { threadId: THREAD },
    selection: { models: [{ model: 'test', config: { model: 'test', baseUrl: 'https://test.invalid', apiKey: API_KEY_SENTINEL } }] },
    checkpointInput: input,
    leaseOwner: 'lease-1',
  })
  assert.deepEqual(resumed.config, { recursionLimit: RECURSION_LIMIT, configurable: { thread_id: THREAD } })
  assert.deepEqual(resumed.input, input)
  assert.equal(typeof resumed.ctx.callModel, 'function')
  assert.equal(typeof resumed.ctx.rebindResponse, 'function')
  assert.equal(typeof resumed.ctx.markToolExecutionStart, 'function')
  assert.equal(typeof resumed.ctx.markToolExecutionResult, 'function')
  const persisted = JSON.stringify({ config: resumed.config, input: resumed.input })
  assert.ok(!persisted.includes(API_KEY_SENTINEL), 'API Key 只能留在内存 modelConfigs')
  assert.ok(!persisted.includes(SECRET_SENTINEL))
})
