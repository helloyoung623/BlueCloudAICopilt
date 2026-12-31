import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
// 只测图本身的结构，不重复黄金快照已经覆盖的执行过程。
import test from 'node:test'
import assert from 'node:assert/strict'
import { StateGraph, START, END, Command, MemorySaver } from '@langchain/langgraph'
import { randomUUID } from 'node:crypto'
import { getLocalCheckpointer } from './checkpointer.mjs'
import { buildChatGraph, initialChatState, ChatState, RECURSION_LIMIT } from './agent-graph.mjs'
import { parseQuestionGroup, prepareQuestionGroup } from './ask-user-question.mjs'
import { weatherLocationGrounded, TOOL_META, TOOL_SCHEMAS, READ_URL_TOOL } from './tools.mjs'
import { LOAD_SKILL_TOOL } from './skills.mjs'
import { TEST_DANGEROUS_TOOL_NAME } from './tool-policy.mjs'
import TOOL_ICONS from './tool-icons.json' with { type: 'json' }

test('每个正式工具都登记展示图标，调用事件与前端共用映射', () => {
  for (const tool of [...TOOL_SCHEMAS, READ_URL_TOOL, LOAD_SKILL_TOOL]) {
    const { name } = tool.function
    if (name === TEST_DANGEROUS_TOOL_NAME) continue
    assert.ok(TOOL_ICONS[name], name)
    if (name !== 'ask_user_question') assert.equal(TOOL_META[name].icon, TOOL_ICONS[name], name)
  }
})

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

test('结构化确认问题会结束本轮并下发题目，不执行并行工具', async () => {
  const questionCall = { id: 'q1', function: { name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ title: '用途？', type: 'single', options: ['路演', '汇报'], allowOther: true }] }) } }
  const { ctx, ctxCalled } = fakeCtx({ callModel: async () => ({ text: '', textChunks: [], toolCalls: [questionCall] }) })
  await buildChatGraph(ctx).invoke(initialChatState({ lastUserContent: '帮我做演示', activeToolNames: ['ask_user_question'] }, []), { recursionLimit: RECURSION_LIMIT })
  assert.deepEqual(ctxCalled.emit.map(item => item.event), ['run.end'])
  assert.deepEqual(ctxCalled.emit[0].payload.questionRequired.questions, [{ id: '0', title: '用途？', type: 'single', options: ['路演', '汇报'], allowOther: true }])
  const mixed = fakeCtx({ callModel: async () => ({ text: '', textChunks: [], toolCalls: [questionCall, deleteCall('d', 'x')] }) })
  await assert.rejects(() => buildChatGraph(mixed.ctx).invoke(initialChatState({ lastUserContent: '帮我做演示', activeToolNames: ['ask_user_question'] }, []), { recursionLimit: RECURSION_LIMIT }), /不能与其他工具同时调用/)
  assert.deepEqual(mixed.ctxCalled.emit, [])
})

test('确认问题同时保留模型给用户的说明', async () => {
  const call = { id: 'q1', function: { name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ title: '用途？', type: 'text' }] }) } }
  const { ctx, ctxCalled } = fakeCtx({ callModel: async () => ({ text: '好的，我先确认用途。', textChunks: [], toolCalls: [call] }) })
  await buildChatGraph(ctx).invoke(initialChatState({ lastUserContent: '帮我做演示', activeToolNames: ['ask_user_question'] }, []), { recursionLimit: RECURSION_LIMIT })
  assert.equal(ctxCalled.emit[0].payload.text, '好的，我先确认用途。')
})

test('确认问题拒绝空白、重复和超出限制的选项', () => {
  assert.throws(() => parseQuestionGroup({ questions: [] }))
  assert.throws(() => parseQuestionGroup({ questions: [{ title: '用途', type: 'single', options: ['路演', '路演'] }] }))
  assert.throws(() => parseQuestionGroup({ questions: [{ title: '用途', type: 'multiple', options: [' '] }] }))
  assert.throws(() => parseQuestionGroup({ questions: [{ title: '用途', type: 'text', allowOther: 'yes' }] }))
  assert.deepEqual(parseQuestionGroup({ questions: [{ title: '补充说明', type: 'text' }] })[0].options, [])
})

test('确认问题最多四题，每题最多五个选项并计入其他', () => {
  const choice = (options, allowOther = false) => ({ title: '用途', type: 'single', options, allowOther })
  const four = ['路演', '汇报', '培训', '会议']
  assert.equal(parseQuestionGroup({ questions: Array.from({ length: 4 }, () => choice(four, true)) }).length, 4)
  assert.throws(() => parseQuestionGroup({ questions: Array.from({ length: 5 }, () => choice(four)) }), /1 至 4/)
  assert.equal(parseQuestionGroup({ questions: [choice([...four, '庆典'])] })[0].options.length, 5)
  assert.throws(() => parseQuestionGroup({ questions: [choice([...four, '庆典'], true)] }), /包括其他/)
  const [withOther] = parseQuestionGroup({ questions: [choice([...four, '其他'], true)] })
  assert.deepEqual(withOther.options, four)
  assert.equal(withOther.allowOther, true)
  assert.throws(() => parseQuestionGroup({ questions: [choice([...four, '庆典', '其他'])] }), /包括其他/)
})

test('正文形式的确认工具调用仍以问题卡片结束', async () => {
  const text = `ask_user_question ${JSON.stringify({ questions: [{ title: '用途？', type: 'text' }] })}`
  const { ctx, ctxCalled } = fakeCtx({ callModel: async () => ({ text, textChunks: [text], toolCalls: [] }) })
  await buildChatGraph(ctx).invoke(initialChatState({ lastUserContent: '帮我做演示', activeToolNames: ['ask_user_question'] }, []), { recursionLimit: RECURSION_LIMIT })
  assert.deepEqual(ctxCalled.emit.map(item => item.event), ['run.end'])
  assert.equal(ctxCalled.emit[0].payload.questionRequired.questions[0].title, '用途？')
})

test('统一出口判定命中时，先发确认卡片，不先流式输出文字追问', async () => {
  const verdicts = [
    ['天气如何啊？', '请问您想查询哪个城市的天气呢？', { title: '请问您想查询哪个城市的天气？', type: 'single', options: ['北京', '上海', '广州', '深圳'], allowOther: true }],
    ['帮我写一封邮件', '希望发给哪位收件人？给我一个具体邮箱。', { title: '这封邮件希望发给哪位收件人？', type: 'text' }],
    ['创建一个自动化任务，每天早上汇总未读邮件', '希望每天几点执行？给我一个具体时刻，比如 09:00。', { title: '希望每天几点执行？', type: 'single', options: ['08:00', '09:00', '10:00'], allowOther: true }],
  ]
  for (const [user, answer, question] of verdicts) {
    const { ctx, ctxCalled } = fakeCtx({
      callModel: async () => ({ text: answer, textChunks: [answer], toolCalls: [] }),
      judgeClarification: async () => ({ needsInput: true, questions: [question] }),
    })
    await buildChatGraph(ctx).invoke(initialChatState({
      messages: [{ role: 'user', content: user }],
      lastUserContent: user,
      activeToolNames: ['ask_user_question'],
    }, []), { recursionLimit: RECURSION_LIMIT })
    assert.deepEqual(ctxCalled.emit.map(item => item.event), ['run.end'])
    const card = ctxCalled.emit[0].payload.questionRequired
    assert.equal(card.questions[0].title, question.title)
    assert.equal(typeof card.continuation?.token, 'string')
  }
})

test('不应弹卡的反例：顺带追问、反问句判定为无需输入，正常输出正文', async () => {
  for (const answer of [
    '<p>已为您整理好今日新闻。还需要别的吗？</p>',
    '<p>您觉得这个方案合适吗？</p>',
    '<p>报告里提到「何时启动？」但原文没有给出时间。</p>',
  ]) {
    const { ctx, ctxCalled } = fakeCtx({
      callModel: async () => ({ text: answer, textChunks: [answer], toolCalls: [] }),
      judgeClarification: async () => ({ needsInput: false, questions: [] }),
      generateFollowUps: async () => [],
    })
    await buildChatGraph(ctx).invoke(initialChatState({
      lastUserContent: '帮我整理一下', activeToolNames: ['ask_user_question'],
    }, []), { recursionLimit: RECURSION_LIMIT })
    assert.ok(ctxCalled.emit.some(item => item.event === 'answer.start'))
    assert.equal(ctxCalled.emit.some(item => item.payload?.questionRequired), false)
  }
})

test('判定失败或超时时保留原文并记日志，不影响正常回答', async () => {
  const warnings = []
  const original = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const answer = '<p>请告诉我具体时刻？</p>'
    const { ctx, ctxCalled } = fakeCtx({
      callModel: async () => ({ text: answer, textChunks: [answer], toolCalls: [] }),
      judgeClarification: async () => { throw new Error('判定超时') },
      generateFollowUps: async () => [],
    })
    await buildChatGraph(ctx).invoke(initialChatState({
      lastUserContent: '每天提醒我', activeToolNames: ['ask_user_question'],
    }, []), { recursionLimit: RECURSION_LIMIT })
    assert.ok(ctxCalled.emit.some(item => item.event === 'answer.start'))
    assert.equal(ctxCalled.emit.some(item => item.payload?.questionRequired), false)
    assert.equal(ctxCalled.emit.at(-1).payload.text, answer)
    assert.ok(warnings.some(line => line.includes('判定超时')))
  } finally {
    console.warn = original
  }
})

test('用户跳过确认后，普通追问不会自动变回确认卡片', async () => {
  const answer = '请问您想查询哪个城市的天气呢？'
  const { ctx, ctxCalled } = fakeCtx({
    callModel: async () => ({ text: answer, textChunks: [answer], toolCalls: [] }),
  })
  await buildChatGraph(ctx).invoke(initialChatState({
    lastUserContent: `${answer}\n已跳过`,
    activeToolNames: ['ask_user_question'],
  }, []), { recursionLimit: RECURSION_LIMIT })
  assert.equal(ctxCalled.emit.some(item => item.payload.questionRequired), false)
  assert.match(ctxCalled.emit.find(item => item.event === 'run.end').payload.text, /选择跳过/)
})

test('天气地点只采信用户提供的地点，支持常用中英文别名', () => {
  const user = content => [{ role: 'user', content }]
  assert.equal(weatherLocationGrounded('上海', user('天气怎么样？')), false)
  assert.equal(weatherLocationGrounded('上海', [{ role: 'assistant', content: '我猜是上海' }]), false)
  assert.equal(weatherLocationGrounded('Beijing, China', user('北京天气怎么样？')), true)
  assert.equal(weatherLocationGrounded('上海市', user('上海天气怎么样？')), true)
  assert.equal(weatherLocationGrounded('Rome', user('home weather')), false)
  assert.equal(weatherLocationGrounded(', China', user('天气怎么样？')), false)
})

test('模型猜测天气地点时先确认，结构化调用和正文形式均不执行工具', async () => {
  const args = JSON.stringify({ location: '上海' })
  for (const result of [
    { text: '我会查询上海天气。', textChunks: [], toolCalls: [{ id: 'weather', function: { name: 'get_weather', arguments: args } }] },
    { text: `get_weather ${args}`, textChunks: [], toolCalls: [] },
  ]) {
    const { ctx, ctxCalled } = fakeCtx({ callModel: async () => result })
    await buildChatGraph(ctx).invoke(initialChatState({
      messages: [{ role: 'user', content: '天气怎么样？' }],
      lastUserContent: '天气怎么样？',
      activeToolNames: ['get_weather', 'ask_user_question'],
    }, []), { recursionLimit: RECURSION_LIMIT })
    assert.deepEqual(ctxCalled.emit.map(item => item.event), ['run.end'])
    const payload = ctxCalled.emit[0].payload
    assert.equal(payload.text, '好的，我先确认一下查询地点。')
    assert.deepEqual(payload.questionRequired.questions, [{
      id: '0', title: '请问您想查询哪个城市或地点的天气？', type: 'single',
      options: ['北京', '上海', '广州', '深圳'], allowOther: true,
    }])
  }
})

test('模型以结构化或正文工具调用追问天气地点时也提供单选和其他', async () => {
  const args = JSON.stringify({ questions: [{ title: '您想查询哪个城市的天气？', type: 'text' }] })
  for (const result of [
    { text: '', textChunks: [], toolCalls: [{ id: 'question', function: { name: 'ask_user_question', arguments: args } }] },
    { text: `ask_user_question ${args}`, textChunks: [], toolCalls: [] },
  ]) {
    const { ctx, ctxCalled } = fakeCtx({ callModel: async () => result })
    await buildChatGraph(ctx).invoke(initialChatState({
      lastUserContent: '天气如何？', activeToolNames: ['ask_user_question'],
    }, []), { recursionLimit: RECURSION_LIMIT })
    const question = ctxCalled.emit.find(item => item.event === 'run.end').payload.questionRequired.questions[0]
    assert.equal(question.type, 'single')
    assert.deepEqual(question.options, ['北京', '上海', '广州', '深圳'])
    assert.equal(question.allowOther, true)
  }
})

test('天气相关但不是选择地点的开放问题仍保持多行输入', () => {
  const [question] = prepareQuestionGroup({
    questions: [{ title: '请问您对城市天气有哪些具体要求？', type: 'text' }],
  }, '帮我整理城市天气')
  assert.equal(question.type, 'text')
  assert.deepEqual(question.options, [])
})

test('跳过天气地点后说明无法查询，不猜地点也不反复追问', async () => {
  const lastUserContent = '请问您想查询哪个城市或地点的天气？\n已跳过'
  const { ctx, ctxCalled } = fakeCtx({
    callModel: async () => ({ text: '', textChunks: [], toolCalls: [{ id: 'weather', function: { name: 'get_weather', arguments: '{"location":"上海"}' } }] }),
  })
  await buildChatGraph(ctx).invoke(initialChatState({
    messages: [{ role: 'user', content: '天气怎么样？' }, { role: 'user', content: lastUserContent }],
    lastUserContent,
    activeToolNames: ['get_weather', 'ask_user_question'],
  }, []), { recursionLimit: RECURSION_LIMIT })
  assert.match(ctxCalled.emit.find(item => item.event === 'run.end').payload.text, /跳过了地点确认/)
  assert.equal(ctxCalled.emit.some(item => item.payload.questionRequired || item.event === 'tool.call'), false)
})

test('用户本轮、上下文或确认回答中提供地点时正常查询天气', async () => {
  const previousFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async url => {
    requests.push(String(url))
    return String(url).includes('geocoding-api')
      ? Response.json({ results: [{ name: '北京', latitude: 39.9, longitude: 116.4 }] })
      : Response.json({ current: { temperature_2m: 8, weather_code: 0 }, daily: {} })
  }
  try {
    for (const messages of [
      [{ role: 'user', content: '北京天气怎么样？' }],
      [{ role: 'user', content: '我在北京' }, { role: 'assistant', content: '好的' }, { role: 'user', content: '天气怎么样？' }],
      [{ role: 'user', content: '天气怎么样？' }, { role: 'assistant', content: '请确认地点' }, { role: 'user', content: '请问您想查询哪个城市或地点的天气？\n北京' }],
    ]) {
      let step = 0
      const { ctx, ctxCalled } = fakeCtx({
        callModel: async () => ++step === 1
          ? { text: '', textChunks: [], toolCalls: [{ id: 'weather', function: { name: 'get_weather', arguments: '{"location":"Beijing"}' } }] }
          : { text: '北京现在 8°C。', textChunks: ['北京现在 8°C。'], toolCalls: [] },
      })
      await buildChatGraph(ctx).invoke(initialChatState({
        messages,
        lastUserContent: messages.at(-1).content,
        activeToolNames: ['get_weather', 'ask_user_question'],
      }, []), { recursionLimit: RECURSION_LIMIT })
      assert.equal(ctxCalled.emit.some(item => item.event === 'tool.result' && item.payload.ok), true)
      assert.equal(ctxCalled.emit.some(item => item.payload.questionRequired), false)
    }
    assert.equal(requests.length, 6)
  } finally {
    globalThis.fetch = previousFetch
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

test('create_automation 缺参数时由服务端直接发卡，同批其他工具结果不丢失', async () => {
  const user = '创建一个自动化任务，每天早上汇总未读邮件，顺便算一下 128*36'
  const calls = [
    { id: 'a1', function: { name: 'create_automation', arguments: JSON.stringify({ goal: '汇总未读邮件', cycle: '每天' }) } },
    { id: 'c1', function: { name: 'calculate', arguments: JSON.stringify({ expression: '128*36' }) } },
  ]
  const { ctx, ctxCalled } = fakeCtx({ callModel: async () => ({ text: '', textChunks: [], toolCalls: calls }) })
  await buildChatGraph(ctx).invoke(initialChatState({
    messages: [{ role: 'user', content: user }],
    lastUserContent: user,
    activeToolNames: ['create_automation', 'calculate', 'ask_user_question'],
  }, []), { recursionLimit: RECURSION_LIMIT })
  const events = ctxCalled.emit
  assert.equal(events.filter(e => e.event === 'tool.result').length, 2, '同批两个工具的结果都要执行并下发')
  const end = events.at(-1)
  assert.equal(end.event, 'run.end', '发卡后结束本轮，不再让模型转述')
  assert.deepEqual(end.payload.questionRequired.questions, [{
    id: '0', title: '希望每天几点执行？', type: 'single',
    options: ['08:00', '09:00', '10:00'], allowOther: true,
  }])
  assert.equal(end.payload.questionRequired.continuation.source, 'automation')
  assert.ok(typeof end.payload.questionRequired.continuation.token === 'string')
})

test('ask_user_question 不可用时，自动化缺参保留原文本转述逻辑', async () => {
  const user = '创建一个自动化任务，每天早上汇总未读邮件'
  const question = '希望每天几点执行？给我一个具体时刻，比如 09:00。'
  let calls = 0
  const { ctx, ctxCalled } = fakeCtx({
    callModel: async () => {
      calls++
      return calls === 1
        ? { text: '', textChunks: [], toolCalls: [{ id: 'a1', function: { name: 'create_automation', arguments: JSON.stringify({ goal: '汇总未读邮件', cycle: '每天' }) } }] }
        : { text: `<p>${question}</p>`, textChunks: [`<p>${question}</p>`], toolCalls: [] }
    },
    generateFollowUps: async () => [],
  })
  await buildChatGraph(ctx).invoke(initialChatState({
    messages: [{ role: 'user', content: user }],
    lastUserContent: user,
    activeToolNames: ['create_automation'],
  }, []), { recursionLimit: RECURSION_LIMIT })
  assert.equal(ctxCalled.emit.some(e => e.payload?.questionRequired), false)
  assert.match(ctxCalled.emit.at(-1).payload.text, /希望每天几点执行/)
})

test('调研报告轮次的草稿追问也走统一出口，不进报告生成', async () => {
  const answer = '<p>请告诉我您希望重点分析哪几项指标？</p>'
  let reportCalls = 0
  const { ctx, ctxCalled } = fakeCtx({
    callModel: async () => ({ text: answer, textChunks: [answer], toolCalls: [] }),
    judgeClarification: async () => ({ needsInput: true, questions: [{ title: '希望重点分析哪些指标？', type: 'text' }] }),
    runReportTurn: async () => { reportCalls++ },
  })
  await buildChatGraph(ctx).invoke(initialChatState({
    lastUserContent: '帮我调研一下新能源行业并生成报告',
    reportFormats: ['docx'],
    activeToolNames: ['ask_user_question'],
  }, []), { recursionLimit: RECURSION_LIMIT })
  assert.equal(reportCalls, 0)
  assert.deepEqual(ctxCalled.emit.map(e => e.event), ['run.end'])
  assert.equal(ctxCalled.emit[0].payload.questionRequired.questions[0].title, '希望重点分析哪些指标？')
})

test('复杂请求逐项验收，补做能计算但不能重复写入，最终保留完成状态', async () => {
  const json = ['{"tasks":["计算总价","计算折扣"]}', '{"checks":[{"id":1,"done":true},{"id":2,"done":false}]}', '{"checks":[{"id":1,"done":true},{"id":2,"done":true}]}']
  const drafts = ['总价为100元。', '', '总价为100元，折扣为20元。']
  const { ctx, ctxCalled } = fakeCtx({
    taskJson: async () => json.shift(),
    activeTools: [{ function: { name: 'create_automation' } }, { function: { name: 'calculate' } }],
    callModel: async ({ tools }) => {
      const text = drafts.shift()
      if (!text) assert.deepEqual(tools.map(t => t.function.name), ['calculate'])
      return { text, textChunks: [text], toolCalls: text ? [] : [
        { id: '1', function: { name: 'calculate', arguments: '{"expression":"100*0.2"}' } },
        { id: '2', function: { name: 'create_automation', arguments: '{}' } },
      ] }
    },
  })
  const state = await buildChatGraph(ctx).invoke(initialChatState({
    lastUserContent: '单价50元两件，先计算总价，然后计算八折优惠金额', activeToolNames: ['calculate', 'create_automation'],
  }, [{ role: 'system', content: '' }]))
  assert.deepEqual(state.tasks.map(t => t.status), ['done','done'])
  assert.deepEqual(state.toolLog.map(t => t.name), ['calculate'])
  assert.equal(ctxCalled.emit.filter(e => e.event === 'answer.start').length, 1)
})

test('验收持续缺项只补做一次，未证实的发送声明不能随回答交付', async () => {
  let calls = 0
  const { ctx, ctxCalled } = fakeCtx({
    taskJson: async () => calls ? '{"checks":[{"id":1,"done":true},{"id":2,"done":false}]}' : '{"tasks":["起草","发送"]}',
    callModel: async () => { calls++; return { text: '已发送邮件给团队。', textChunks: [], toolCalls: [] } },
  })
  await buildChatGraph(ctx).invoke(initialChatState({ lastUserContent: '先起草邮件，然后发送给团队', activeToolNames: [] }, []))
  assert.equal(calls, 2)
  const answer = ctxCalled.emit.at(-1).payload.text
  assert.doesNotMatch(answer, /已发送/)
  assert.match(answer, /还缺少/)
})

test('明确要求读网页时先执行真实工具，非公网地址失败时不能编造内容', async () => {
  const { ctx, ctxCalled } = fakeCtx({
    judgeClarification: async () => ({ needsInput: true, questions: [{ title: '需要补充吗？', type: 'text' }] }),
  })
  const state = await buildChatGraph(ctx).invoke(initialChatState({
    lastUserContent: '总结 https://127.0.0.1/ 的内容', activeToolNames: [],
  }, []))
  assert.equal(state.toolLog[0].name, 'read_url')
  assert.equal(state.toolLog[0].ok, false)
  assert.equal(ctxCalled.callModel, 0)
  assert.match(ctxCalled.emit.at(-1).payload.text, /未能读取/)
})

test('无关任务误调工作台时阻止写入并重新回答', async () => {
  let calls = 0
  const { ctx } = fakeCtx({
    callModel: async () => calls++ ? { text: '目前无法发送邮件。', textChunks: [], toolCalls: [] }
      : { text: '', textChunks: [], toolCalls: [{ id: 'unexpected', function: { name: 'create_workbench', arguments: '{}' } }] },
  })
  const state = await buildChatGraph(ctx).invoke(initialChatState({
    lastUserContent: '请把本周销售总结发给团队', activeToolNames: ['create_workbench'],
  }, []))
  assert.equal(calls, 2)
  assert.deepEqual(state.toolLog, [])
})

test('明确绝对会议日期确定性换算，不虚构时间工具，正常保留推荐追问出口', async()=>{
  let follow=0
  const {ctx,ctxCalled}=fakeCtx({generateFollowUps:async()=>{follow++;return ['参考追问']}})
  const q='北京时间2026-07-15 09:00，里斯本和纽约几点'
  await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:q,activeToolNames:['get_current_time','ask_user_question'],messages:[{role:'user',content:q}]},[{role:'user',content:q}]),{recursionLimit:RECURSION_LIMIT})
  assert.equal(ctxCalled.callModel,0)
  assert.equal(follow,1)
  assert.deepEqual(ctxCalled.emit.map(e=>e.event),['answer.start','message.delta','answer.end','run.end'])
  assert.match(ctxCalled.emit.at(-1).payload.text,/里斯本 2026-07-15 02:00.*纽约 2026-07-14 21:00/)
  assert.deepEqual(ctxCalled.emit.at(-1).payload.followUps,['参考追问'])
})

test('明确当前多城对时实际派发一次合法工具，回执与执行过程对应，不能用其他区时间冒充',async()=>{
  const {ctx,ctxCalled}=fakeCtx()
  const q='现在北京、伦敦和纽约分别几点'
  const input={lastUserContent:q,activeToolNames:['get_current_time'],messages:[{role:'user',content:q}]}
  const result=await buildChatGraph(ctx).invoke(initialChatState(input,[{role:'user',content:q}]),{recursionLimit:RECURSION_LIMIT})
  assert.equal(ctxCalled.callModel,0)
  const calls=ctxCalled.emit.filter(e=>e.event==='tool.call'), receipts=ctxCalled.emit.filter(e=>e.event==='tool.result')
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].payload.args,{timezone:'Asia/Shanghai'})
  assert.equal(receipts[0].payload.callId,calls[0].payload.callId)
  assert.equal(result.toolLog[0].callId,calls[0].payload.callId)
  assert.match(ctxCalled.emit.at(-1).payload.text,/北京 .*UTC\+08:00.*伦敦 .*纽约 /)
  assert.equal(ctxCalled.emit.find(e=>e.event==='verify.result').payload.ok,true)
  // A fabricated/mismatched internal receipt does not trigger an automatic repeat.
  const bad=fakeCtx()
  const saved={...initialChatState(input,[]),timeCallId:'expected',toolLog:[{callId:'expected',name:'get_current_time',ok:true,raw:'{"timezone":"Asia/Shanghai"}',output:{timezone:'UTC',iso:'2026-07-15T00:00:00.000Z'}}]}
  await buildChatGraph(bad.ctx).invoke(saved,{recursionLimit:RECURSION_LIMIT})
  assert.equal(bad.ctxCalled.emit.filter(e=>e.event==='tool.call').length,0)
  assert.match(bad.ctxCalled.emit.at(-1).payload.text,/未能确认/)
  assert.doesNotMatch(bad.ctxCalled.emit.at(-1).payload.text,/纽约 2026/)
  assert.equal(bad.ctxCalled.emit.find(e=>e.event==='verify.result').payload.ok,false)
})

test('缺日期/早晚及DST重叠走原签名卡，完整重述后确定性续接，不自动猜测',async()=>{
  const {verifyContinuationSubmission}=await import('./continuation-token.mjs')
  for(const q of ['北京时间9点，伦敦几点','北京时间今天9点，伦敦几点','纽约时间2026-11-01 01:30，东京几点']){
    const {ctx,ctxCalled}=fakeCtx()
    await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:q,activeToolNames:['ask_user_question','get_current_time']},[]),{recursionLimit:RECURSION_LIMIT})
    assert.equal(ctxCalled.callModel,0,q)
    assert.deepEqual(ctxCalled.emit.map(e=>e.event),['run.end'],q)
    const card=ctxCalled.emit[0].payload
    assert.equal(card.questionRequired.questions[0].type,'text')
    const filled='纽约时间2026-11-01 01:30（第二次）对应东京几点'
    const history=[{role:'user',content:q},{role:'assistant',content:card.text},{role:'user',content:filled}]
    const continuation=verifyContinuationSubmission({continuation:{token:card.questionRequired.continuation.token,answers:{'0':{text:filled}}}},history)
    assert.equal(continuation.known.deterministicMeeting,true)
    const resumed=fakeCtx()
    await buildChatGraph(resumed.ctx).invoke(initialChatState({lastUserContent:filled,activeToolNames:['ask_user_question','get_current_time'],continuation},history),{recursionLimit:RECURSION_LIMIT})
    assert.equal(resumed.ctxCalled.callModel,0)
    assert.equal(resumed.ctxCalled.emit.filter(e=>e.event==='tool.call').length,0)
    assert.match(resumed.ctxCalled.emit.at(-1).payload.text,/纽约 2026-11-01 01:30（UTC-05:00）/)
  }
})

test('当前时间权限失效或已停止时不派发，普通复合请求不被确定性分支吞掉',async()=>{
  const q='北京和伦敦现在几点'
  const denied=fakeCtx({activeTools:[]})
  await buildChatGraph(denied.ctx).invoke(initialChatState({lastUserContent:q,activeToolNames:[]},[]),{recursionLimit:RECURSION_LIMIT})
  assert.equal(denied.ctxCalled.emit.filter(e=>e.event==='tool.call').length,0)
  assert.match(denied.ctxCalled.emit.at(-1).payload.text,/无法取得已授权/)
  const stopped=fakeCtx({isClosed:()=>true})
  await buildChatGraph(stopped.ctx).invoke(initialChatState({lastUserContent:q,activeToolNames:['get_current_time']},[]),{recursionLimit:RECURSION_LIMIT})
  assert.deepEqual(stopped.ctxCalled.emit,[])
  const compound=fakeCtx({callModel:async()=>({text:'正常回答',textChunks:['正常回答'],toolCalls:[]})})
  await buildChatGraph(compound.ctx).invoke(initialChatState({lastUserContent:'北京和伦敦现在几点？然后解释时区原理',activeToolNames:[]},[]),{recursionLimit:RECURSION_LIMIT})
  assert.match(compound.ctxCalled.emit.at(-1).payload.text,/正常回答/)
})

// Exercise the unchanged real tool/geocoding implementation without network.
function offlineWeather(t, {badSecond=false, failSecond=false, onFetch=()=>{}}={}) {
  const calls=[]
  t.mock.method(globalThis,'fetch',async value=>{
    const u=new URL(value),name=u.searchParams.get('name'),days=Number(u.searchParams.get('forecast_days'))
    calls.push(u);onFetch(u)
    if(u.hostname==='geocoding-api.open-meteo.com') {
      const beijing=name==='Beijing, China';assert.ok(beijing||name==='Shanghai, China',name)
      if(!beijing&&failSecond)return new Response('offline synthetic failure',{status:503})
      return Response.json({results:[{name:beijing?'北京':badSecond?'北京':'上海',country:'中国',latitude:beijing?40:31,longitude:beijing?116:121,population:100}]})
    }
    assert.equal(u.hostname,'api.open-meteo.com')
    assert.ok(days===1||days===3)
    const beijing=u.searchParams.get('latitude')==='40',temp=beijing?10:20
    return Response.json({timezone:'Asia/Shanghai',current:{time:'2026-12-27T12:00',temperature_2m:temp,weather_code:0},daily:{time:['2026-12-27','2026-12-28','2026-12-29'].slice(0,days),temperature_2m_max:[temp+5,temp+6,temp+7],temperature_2m_min:[temp-5,temp-4,temp-3],weather_code:[0,1,2],precipitation_probability_max:[0,10,20]}})
  })
  return calls
}
async function weatherGraph(question, options={}) {
 const {ctx,ctxCalled}=fakeCtx(options)
 const state=await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:question,activeToolNames:options.names??['get_weather','ask_user_question'],messages:[{role:'user',content:question}]},[{role:'user',content:question}]),{recursionLimit:RECURSION_LIMIT})
 return {state,ctxCalled,calls:ctxCalled.emit.filter(e=>e.event==='tool.call').map(e=>e.payload),answer:ctxCalled.emit.findLast(e=>e.event==='run.end')?.payload.text}
}
test('实际图两地逐一执行，真实回执匹配目标、明确当前气温排名，保留正常出口',async t=>{
 const requests=offlineWeather(t), signals=[];let follow=0
 const r=await weatherGraph('对比当前北京和上海的气温，哪个城市更热',{taskSignal:s=>signals.push(s),generateFollowUps:async()=>{follow++;return ['后续问题']}})
 assert.deepEqual(r.calls.map(c=>c.args),[{location:'北京',days:1},{location:'上海',days:1}])
 assert.equal(requests.length,4);assert.equal(r.state.weatherExecution.events.length,4)
 assert.equal(r.state.execution.used,2);assert.equal(r.ctxCalled.callModel,0);assert.equal(follow,1)
 assert.match(r.answer,/北京.*10°C.*上海.*20°C.*上海的所选气温最高（20°C）/)
 assert.equal(r.ctxCalled.emit.find(e=>e.event==='verify.result').payload.ok,true)
 assert.deepEqual(signals,[])
})
test('真实三日天气按当地连续日期，不拿当前值代替每日数据',async t=>{
 const requests=offlineWeather(t)
 const r=await weatherGraph('对比北京和上海从今天起未来三天的天气')
 assert.deepEqual(r.calls.map(c=>c.args),[{location:'北京',days:3},{location:'上海',days:3}])
 assert.equal(requests.length,4);assert.equal((r.answer.match(/2026-12-29：/g)||[]).length,2)
 assert.match(r.answer,/降雨概率 20%/);assert.doesNotMatch(r.answer,/结果不完整/)
})
test('错地点或工具失败不能替代第二地，不虚构最高或重派已成功的工具',async t=>{
 for(const options of [{badSecond:true},{failSecond:true}]){
  const requests=offlineWeather(t,options), signals=[]
  const r=await weatherGraph('对比当前北京和上海的气温，哪个城市更热',{taskSignal:s=>signals.push(s)})
  assert.equal(requests.filter(u=>u.searchParams.get('name')==='Beijing, China').length,1)
  assert.equal(requests.filter(u=>u.searchParams.get('name')==='Shanghai, China').length,1)
  assert.equal(r.calls.length,2);assert.match(r.answer,/北京.*10°C.*上海：.*结果不完整/)
  assert.doesNotMatch(r.answer,/所选气温最高/);assert.deepEqual(signals,['delivery_partial'])
  assert.equal(r.ctxCalled.emit.find(e=>e.event==='verify.result').payload.ok,false)
  t.mock.restoreAll()
 }
})
test('原工具授权、预算和停止对所有城市生效；缺范围不自动派发',async t=>{
 const requests=offlineWeather(t)
 const question='对比当前北京和上海的气温，哪个城市更热'
 const denied=await weatherGraph(question,{names:[]})
 assert.equal(denied.calls.length,0);assert.match(denied.answer,/结果不完整/)
 const partial=await weatherGraph(question,{executionLimits:{calls:1}})
 assert.equal(partial.calls.length,1);assert.match(partial.answer,/上海：本轮未取得有效结果/)
 const ctl=new AbortController();ctl.abort()
 const cancelled=await weatherGraph(question,{signal:ctl.signal})
 assert.equal(cancelled.calls.length,0);assert.equal(cancelled.answer,undefined)
 const missing=await weatherGraph('对比北京和上海的天气')
 assert.equal(missing.calls.length,0);assert.equal(missing.ctxCalled.emit.at(-1).payload.questionRequired.questions[0].type,'text')
 assert.equal(requests.length,2)
})

// Real quote tool with a synthetic provider response; no live market lookup.
function offlineStock(t, {partial=false, ambiguous=false, failFirst=false}={}) {
 const requests=[]
 const take=(code,short,price)=>{
   const fields=Array(37).fill('')
   fields[1]=short;fields[2]=short;fields[3]=String(price);fields[4]=String(price);fields[30]='20261227120000';fields[36]='USD'
   return `v_${code}="${fields.join('~')}";`
 }
 t.mock.method(globalThis,'fetch',async value=>{
  const u=new URL(value);assert.equal(u.hostname,'qt.gtimg.cn');const raw=u.pathname.slice(3);requests.push(raw)
  if(failFirst&&requests.length===1)return new Response('offline synthetic failure',{status:503})
  if(ambiguous)return new Response(take('sh000001','000001',333))
  if(raw==='usaapl,usmsft')return new Response(take('usaapl','AAPL',111)+(partial?take('usnvda','NVDA',999):take('usmsft','MSFT',222)))
  if(raw==='sh000001')return new Response(take(raw,raw,111))
  if(raw==='hkhsi')return new Response(take(raw,raw,222))
  assert.fail(raw)
 })
 return requests
}
test('stock real graph preserves one original provider batch and uses verified per-object quotes only',async t=>{
 const requests=offlineStock(t),signals=[]
 const r=await weatherGraph('查询 usAAPL 和 usMSFT 股价',{names:['stock_quote'],taskSignal:s=>signals.push(s)})
 assert.deepEqual(requests,['usaapl,usmsft']);assert.deepEqual(r.calls.map(c=>c.args),[{symbols:'usaapl,usmsft'}])
 assert.match(r.answer,/usaapl.*111 USD.*usmsft.*222 USD/)
 assert.deepEqual(signals,[]);assert.equal(r.ctxCalled.callModel,0);assert.equal(r.state.execution.used,1)
 assert.match(r.ctxCalled.emit.find(e=>e.event==='verify.result').payload.note,/行情对象/)
 assert.equal(r.ctxCalled.emit.find(e=>e.event==='verify.result').payload.ok,true)
})
test('stock partial or ambiguous actual provider rows never prove an unrelated/duplicate object or trigger retry',async t=>{
 for(const opts of [{partial:true},{ambiguous:true}]){
  const requests=offlineStock(t,opts),signals=[]
  const r=await weatherGraph(opts.partial?'查询 usAAPL 和 usMSFT 股价':'查询 sh000001 和 sz000001 行情',{names:['stock_quote'],taskSignal:s=>signals.push(s)})
  assert.equal(requests.length,1);assert.equal(r.calls.length,1);assert.match(r.answer,/结果不完整/)
  assert.equal(r.ctxCalled.emit.find(e=>e.event==='verify.result').payload.ok,false)
  if(opts.partial){
   assert.match(r.answer,/usaapl.*111 USD.*usmsft：本轮回执未能确认/)
   assert.doesNotMatch(r.answer,/999|222/);assert.deepEqual(signals,['delivery_partial'])
  }else{
   assert.match(r.answer,/sh000001：本轮回执未能确认.*sz000001：本轮回执未能确认/)
   assert.doesNotMatch(r.answer,/333/);assert.deepEqual(signals,['delivery_unknown'])
  }
  t.mock.restoreAll()
 }
})
test('stock independent explicit groups respect existing failure, budget, permission and stop',async t=>{
 const requests=offlineStock(t,{failFirst:true}),q='先查询上证指数行情，然后查询恒生指数行情'
 const partial=await weatherGraph(q,{names:['stock_quote']})
 assert.deepEqual(requests,['sh000001','hkhsi']);assert.match(partial.answer,/sh000001.*本轮未取得有效结果.*hkhsi.*222 USD.*结果不完整/)
 t.mock.restoreAll()
 const next=offlineStock(t)
 const budget=await weatherGraph(q,{names:['stock_quote'],executionLimits:{calls:1}})
 assert.deepEqual(next,['sh000001']);assert.match(budget.answer,/hkhsi：本轮未取得有效结果/)
 const denied=await weatherGraph(q,{names:[]})
 assert.equal(denied.calls.length,0);assert.match(denied.answer,/结果不完整/)
 const ctl=new AbortController();ctl.abort()
 const stopped=await weatherGraph(q,{names:['stock_quote'],signal:ctl.signal})
 assert.equal(stopped.calls.length,0);assert.equal(stopped.answer,undefined)
 assert.deepEqual(next,['sh000001'])
})
test('ordinary single quote and mixed requests preserve their different original graph routes',async()=>{
 // Baseline main: single quote with tools disabled still calls the model;
 // mixed request with tools disabled returns the existing planned incomplete result.
 for(const [q,expected] of [['查询 usAAPL 股价',1],['查询 usAAPL 和 usMSFT 股价，并解释投资风险',0]]){
  let modelCalls=0
  const result=await weatherGraph(q,{names:[],callModel:async()=>{modelCalls++;return {text:'正常回答',textChunks:['正常回答'],toolCalls:[]}}})
  assert.equal(modelCalls,expected);assert.equal(result.calls.length,0);assert.equal(result.state.weatherExecution,undefined)
  if(expected===1)assert.equal(result.answer,'正常回答')
  else assert.match(result.answer,/无法确认完成：查询 usAAPL 和 usMSFT 股价.*还缺少：查询 usAAPL 和 usMSFT 股价、并解释投资风险/)
 }
})

test('自由表达的优先级进入执行清单，偏好不能触发补做，硬要求缺失只补一次',async()=>{
  const question='比较青舟和云岭，必须支持本地部署，最好有离线编辑，最后给出选型结论'
  const plan={objects:['青舟','云岭'],tasks:question.split('，').map((goal,i)=>({
    goal,kind:['goal','must','prefer','deliver'][i],anchor:['比较','本地部署','离线编辑','选型结论'][i],dependsOn:i===3?[1,2]:[]
  }))}
  for(const missing of [-1,2,1]){
    const lines=['比较结果为青舟符合而云岭不符合','青舟支持本地部署','青舟含离线编辑','选型结论为青舟']
    let drafts=0,plans=0,reviews=0
    const {ctx,ctxCalled}=fakeCtx({
      taskJson:async messages=>{
        const data=JSON.parse(messages[1].content)
        if(!data.tasks){plans++;return JSON.stringify(plan)}
        reviews++
        return JSON.stringify({checks:lines.map((evidence,i)=>({id:i+1,done:true,evidence}))})
      },
      callModel:async ({messages})=>{
        drafts++
        assert.match(JSON.stringify(messages.map(m=>m.content).join(' ')),/dependsOn/)
        const text=lines.filter((_,i)=>i!==missing).join('。')+'。'
        return {text,textChunks:[text],toolCalls:[]}
      }
    })
    const state=await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:question,activeToolNames:[]},
      [{role:'system',content:''},{role:'user',content:question}]))
    assert.equal(plans,1)
    assert.equal(drafts,missing===1?2:1)
    assert.equal(reviews,drafts)
    assert.equal(state.toolLog.length,0)
    assert.equal(state.tasks.at(-1).status,missing===1?'missing':'done')
    if(missing===1) {
      assert.match(ctxCalled.emit.at(-1).payload.text,/还缺少.*必须支持本地部署.*选型结论/)
      assert.doesNotMatch(ctxCalled.emit.at(-1).payload.text,/选型结论为青舟/)
    }
  }
})

test('普通寒暄不调用结构化规划或复核',async()=>{
  let structured=0,answers=0
  const {ctx}=fakeCtx({taskJson:async()=>{structured++;return '{}'},callModel:async()=>{
    answers++;return {text:'你好！',textChunks:['你好！'],toolCalls:[]}
  }})
  const state=await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:'你好',activeToolNames:[]},[{role:'user',content:'你好'}]))
  assert.deepEqual([structured,answers,state.toolLog.length],[0,1,0])
})
test('未通过的禁止条件不能以另一种表述留在最终正文',async()=>{
  const question='梳理海桥展会的参展资格，不得包含未登记机构，优先考虑公益组织，据此列出候选名单'
  const plan={objects:['海桥展会'],tasks:question.split('，').map((goal,i)=>({
    goal,kind:['goal','must','prefer','deliver'][i],anchor:['参展资格','未登记机构','公益组织','候选名单'][i],dependsOn:i===3?[1,2]:[]
  }))}
  const lines=['海桥展会参展资格限登记机构','包含未登记机构','优先公益组织','候选名单为海风协会']
  const {ctx,ctxCalled}=fakeCtx({
    taskJson:async messages=>JSON.stringify(JSON.parse(messages[1].content).tasks?{checks:lines.map((evidence,i)=>({id:i+1,evidence,done:true}))}:plan),
    callModel:async()=>({text:'<p>'+lines.join('。')+'。</p>',textChunks:[],toolCalls:[]})
  })
  await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:question,activeToolNames:[]},[{role:'user',content:question}]))
  const answer=ctxCalled.emit.at(-1).payload.text
  assert.match(answer,/还缺少.*不得包含未登记机构/)
  assert.doesNotMatch(answer,/。包含未登记机构|海风协会/)
})

import {createTaskOutcome} from './task-outcome.mjs'

const partialExamples=[
  ['会址','会址为滨河馆','必须有无障碍通道','无障碍通道','场地选择','参会安排'],
  ['开馆时间','开馆时间为九点，周三除外','不得包含闭馆日','闭馆日','可选日期','参观计划'],
  ['文件格式','文件格式为纯文本','必须支持本地部署','本地部署','候选产品','迁移建议']
]
async function partialRun([label,source,hard,anchor,decision,downstream],options={}){
  const goals=[options.goal??'从“'+source+'”摘录'+label,hard,'据此列出'+decision,'最后给出'+downstream]
  const question=goals.join('，')
  const plan={objects:[],tasks:goals.map((goal,i)=>({goal,kind:['goal','must','deliver','deliver'][i],
    anchor:[label,anchor,decision,downstream][i],dependsOn:[[],[],[2],[3]][i]}))}
  const claim=options.claim??source
  const proofs=[claim,anchor+'已确认',decision+'为甲',downstream+'为乙']
  let plans=0,reviews=0,drafts=0
  const controller=new AbortController()
  const outcome=createTaskOutcome()
  const {ctx}=fakeCtx({
    signal:controller.signal,
    taskSignal:name=>outcome.event('task.signal',name),
    taskJson:async messages=>{
      const data=JSON.parse(messages[1].content)
      if(!data.tasks){plans++;return JSON.stringify(plan)}
      reviews++
      if(options.cancel){controller.abort();outcome.event('task.signal','cancelled')}
      return JSON.stringify({checks:proofs.map((evidence,i)=>({id:i+1,done:true,evidence}))})
    },
    callModel:async()=>{
      drafts++
      const first=options.noEvidence || (options.drop && drafts>1)?'内容待核实':drafts>1 && options.changed?options.changed:claim
      const text='<p>'+first+'。</p><p>'+proofs.slice(options.fixed && drafts>1?1:2).join('。')+'。</p>'
      return {text,textChunks:[],toolCalls:[]}
    }
  })
  let answer=''
  ctx.emit=(event,data)=>{outcome.event(event,data);if(event==='run.end')answer=data.text}
  const state=await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:question,activeToolNames:[]},
    [{role:'system',content:''},{role:'user',content:question}]))
  return {question,answer,tasks:state.tasks,status:outcome.finish().status,plans,reviews,drafts,tools:state.toolLog.length}
}
for(const spec of partialExamples){
  test('independent source survives a failed prerequisite and its dependents '+spec[0],async()=>{
    for(const drop of [false,true]){
      const r=await partialRun(spec,{drop})
      assert.equal(r.status,'partial')
      assert.ok(r.answer.includes(spec[1]))
      assert.match(r.answer,/还缺少/)
      assert.doesNotMatch(r.answer,/前提未核实|暂缓相关决策结论|为甲|为乙/)
      assert.deepEqual(r.tasks.map(t=>t.status),['done','missing','missing','missing'])
      assert.deepEqual([r.plans,r.drafts,r.reviews,r.tools],[1,2,2,0])
    }
  })
}
test('no independent proof, fabricated evidence and cropped exception are not partial successes',async()=>{
  for(const opts of [{noEvidence:true},{claim:'开馆时间为六点'},{claim:'开馆时间为九点'}]){
    const r=await partialRun(partialExamples[1],opts)
    assert.equal(r.status,'failed')
    assert.doesNotMatch(r.answer,/为六点|为九点|为甲|为乙/)
    assert.match(r.answer,/还缺少/)
  }
})
test('cancellation interrupts before any repair or partial delivery',async()=>{
  const r=await partialRun(partialExamples[0],{cancel:true})
  assert.equal(r.status,'cancelled')
  assert.equal(r.answer,'')
  assert.deepEqual([r.drafts,r.reviews,r.tools],[1,1,0])
})
test('do not reuse a disputed first draft; never mark a dropped excerpt delivered on a successful repair',async()=>{
  const disputed=await partialRun(partialExamples[0],{changed:'会址改为西馆'})
  assert.equal(disputed.status,'failed')
  assert.doesNotMatch(disputed.answer,/西馆|滨河馆/)
  const repaired=await partialRun(partialExamples[0],{drop:true,fixed:true})
  assert.ok(repaired.answer.includes('会址为滨河馆') || repaired.tasks[0].status==='missing')
  assert.notEqual(repaired.status,'completed')
})
test('independent input may be a labelled value; a counterexample must not be promoted',async()=>{
  const r=await partialRun(partialExamples[2],{goal:'提取文件格式（原文：文件格式为纯文本）'})
  assert.equal(r.status,'partial')
  assert.match(r.answer,/文件格式为纯文本/)
  const bad=await partialRun(partialExamples[2],{goal:'纠正反例“文件格式为纯文本”并提取文件格式'})
  assert.equal(bad.status,'failed')
  assert.doesNotMatch(bad.answer,/文件格式为纯文本/)
})

test('长研究答复末尾列具体未覆盖维度，不复制用户全文，不把复核失败当作通过',async()=>{
  const question='帮我做一份面向企业办公场景的 AI Agent 竞品研究，对比 Microsoft 365 Copilot、ChatGPT Business 和 Claude Team。重点关注它们如何完成复杂跨应用任务，而不仅是聊天能力。\n\n请自行拆解研究任务，从官网、官方文档和实际产品案例搜集证据，逐一比较：文件与知识库访问、跨应用执行、任务规划、权限审批、自动化以及产物交付。明确哪些功能已正式可用、哪些仍有限制或处于预览阶段。对存在冲突或找不到证据的信息，继续查证，不要自行补全。\n\n最后结合我们的企业办公智能体产品，给出 3 个最值得优先改进的能力、实际用户场景、实现难点和优先级，并为关键结论附上可打开的原始来源链接。不要只给功能列表，要给出有依据的产品决策。'
  const {ctx,ctxCalled}=fakeCtx({
    taskJson:async messages=>{
      const data=JSON.parse(messages[1].content)
      if(!data.tasks) return 'invalid'
      const target=data.tasks.find(t=>t.goal.includes('权限审批'))
      return JSON.stringify({checks:[{id:target.id,done:false,missing:['权限审批','产物交付']}]})
    },
    callModel:async()=>({text:'<p>已经取得部分文件访问资料，其余尚待核实。</p>',textChunks:[],toolCalls:[]})
  })
  const state=await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:question,activeToolNames:[]},[{role:'system',content:''},{role:'user',content:question}]))
  const end=ctxCalled.emit.findLast(e=>e.event==='run.end')?.payload.text
  assert.match(end,/还缺少：权限审批、产物交付/)
  assert.match(end,/可靠依据|核验|核实/)
  assert.doesNotMatch(end,/帮我做一份面向企业办公场景/)
  assert.ok(state.tasks.some(t=>t.status!=='done'))
})

test('今日新闻正文阶段只读本轮允许的代表文章、真实网页匹配后才交给复核，定时最多两篇',async()=>{
  const {readPage}=await import('./web-reader.mjs')
  const {Readable}=await import('node:stream')
  const {TODAY_NEWS_QUERIES}=await import('./tools.mjs')
  const summary='合成测试报道说明相关工作目前正在调查中，确认结果后会公开进一步安排，现阶段未得出最终结论。'
  const article='这是用于验证新闻内容阅读的合成网页资料。该报道进一步描述了调查流程和相关部门所作出的具体安排，报道强调结论需要等待后续核验。此段为额外正文，不属于搜索摘要，仅用于确认程序确实能够读取网页文字而非复制标题。'
  const sources=[
    {title:'国内代表报道合成标题',url:'https://publisher-one.news-site.com/articles/one',summary,publisher:'媒体一'},
    {title:'国际代表报道合成标题',url:'https://publisher-two.news-site.com/articles/two',summary,publisher:'媒体二'},
    {title:'科技代表报道合成标题',url:'https://publisher-three.news-site.com/articles/three',summary,publisher:'媒体三'},
    {title:'未经授权的合成来源',url:'https://publisher-four.news-site.com/articles/four',summary,publisher:'媒体四'},
    {title:'含访问凭证的合成来源',url:'https://publisher-five.news-site.com/articles/five?access_token=synthetic',summary,publisher:'媒体五'},
  ]
  for(const scheduled of [false,true]) {
    let checked=0
    const requests=[]
    const {ctx,ctxCalled}=fakeCtx({
      scheduled,toolRemainingMs:()=>90_000,reportRemainingMs:()=>90_000,
      callModel:async ({messages,tools})=>{
        assert.equal(tools,undefined)
        assert.ok(messages.some(m=>m.role==='tool'&&String(m.content).includes(article.slice(0,30))))
        return {text:'<p>报道目前正在调查中，尚未得出最终结论。</p>',textChunks:[],toolCalls:[]}
      },
      checkNewsSummary:async (_draft,log)=>{
        checked++
        const reads=log.filter(t=>t.newsArticle===true&&t.name==='read_url')
        assert.equal(reads.length,scheduled?2:3)
        assert.equal(reads.filter(t=>t.ok).length,2)
        assert.ok(reads.filter(t=>t.ok).every(t=>t.output.text.includes(article.slice(0,30))))
        return '<ul><li>报道表示调查仍在进行，结论尚未公示。</li></ul>'
      },
    })
    const state=initialChatState({scheduled,lastUserContent:'今天发生了哪些大事？',activeToolNames:['web_search']},[{role:'user',content:'今天发生了哪些大事？'}])
    state.flags={...state.flags,todayNewsBatch:true,todayNewsFallback:true,researchChecked:true}
    state.step=1
    state.toolLog=sources.map((item,i)=>({name:'web_search',ok:true,output:{category:TODAY_NEWS_QUERIES[i],results:[item]}}))
    state.collectedSources=sources.filter((_,i)=>i!==3).map(({title,url})=>({title,url,kind:'web'}))
    const reader=(url,options)=>readPage(url,{...options,transport:async target=>{
      requests.push(target.href)
      const item=sources.find(s=>s.url===target.href)
      assert.ok(item)
      const body='<html><article><h1>'+item.title+'</h1><p>'+item.summary+'</p><p>'+article.repeat(2)+'</p></article></html>'
      const response=Readable.from([Buffer.from(target.hostname.startsWith('publisher-three')?'登录后阅读。'+body:body)])
      response.statusCode=200;response.headers={'content-type':'text/html; charset=utf-8'}
      return response
    }})
    await buildChatGraph(ctx,{newsArticleReader:reader}).invoke(state)
    assert.deepEqual(requests,sources.slice(0,scheduled?2:3).map(s=>s.url))
    assert.equal(checked,1)
    const content=ctxCalled.emit.findLast(e=>e.event==='run.end')?.payload.text
    assert.match(content,/实际读取并匹配了 2 篇公开新闻网页的正文摘录/)
    assert.match(content,/其余报道仅依据摘要/)
    assert.match(content,/报道发布时间不一定是事件发生时间/)
    assert.equal(ctxCalled.emit.filter(e=>e.event==='tool.call'&&e.payload.name==='read_url').length,scheduled?2:3)
  }
})

test('今日新闻阅读预算不足或用户禁止联网时零请求，已读标记不冒充摘要',async()=>{
  const {readNewsArticles,newsArticleNote,articleExcerpt}=await import('./news-article-read.mjs')
  const item={title:'合成新闻标题',url:'https://publisher-one.news-site.com/articles/one',summary:'这是用于演示的真实额外摘要信息。'}
  for(const question of ['今天发生了哪些大事？','今天发生了哪些大事？不要联网']) {
    const state=initialChatState({lastUserContent:question,activeToolNames:['web_search']},[])
    state.toolLog=[{name:'web_search',ok:true,output:{results:[item]}}]
    state.collectedSources=[{title:item.title,url:item.url,kind:'web'}]
    const ctx=fakeCtx({toolRemainingMs:()=>question.includes('不要')?90_000:19_999}).ctx
    const result=await readNewsArticles(ctx,state,{reader:async()=>assert.fail('本轮不应发送网页请求')})
    assert.equal(result.toolLog.length,1)
    assert.match(newsArticleNote(result.toolLog),/仅依据今日发布的报道摘要/)
  }
  assert.equal(articleExcerpt({url:item.url,text:'无相关内容'.repeat(100)},item,4000),null)
  assert.equal(articleExcerpt({url:item.url,text:(item.title+item.summary).repeat(15)},item,4000),null)
  assert.equal(articleExcerpt({url:item.url,text:(item.title+item.summary).repeat(8)+' 登录后阅读。'},item,4000),null)
})

test('普通多对象研究已批量检索标志不阻止失败正文后的不同来源检索', async t => {
  const query='合成办公工具功能比较'
  const failedURL='https://example.org/one'
  const requests=[]
  const priorExa=process.env.EXA_API_KEY;process.env.EXA_API_KEY=OFFLINE_EXA_KEY
  t.after(()=>priorExa===undefined?delete process.env.EXA_API_KEY:process.env.EXA_API_KEY=priorExa)
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async (url)=>{
    const u=new URL(url)
    assert.equal(u.hostname,'news.google.com','仅使用合成检索输送，不联网')
    requests.push(u.searchParams.get('q'))
    return new Response('<rss><channel><item><title>合成替代资料</title><link>https://example.net/alternate</link><description>合成样例</description></item></channel></rss>')
  }))
  const {ctx,ctxCalled}=fakeCtx({
    toolRemainingMs:()=>120000,reportRemainingMs:()=>120000,
    callModel:async ({tools})=>{
      assert.equal(tools,undefined)
      return {text:'<p>仅有检索摘要，尚未核实正文。</p>',textChunks:[],toolCalls:[]}
    }
  })
  const state=initialChatState({lastUserContent:'联网调研合成办公工具甲与乙的功能区别',activeToolNames:['web_search']},[])
  state.step=2
  state.flags={...state.flags,comparison:{queries:[query]},researchChecked:true}
  state.toolLog=[
    {name:'web_search',ok:true,raw:JSON.stringify({query}),output:{query,results:[{title:'合成失败资料',url:failedURL,snippet:'合成摘要'}]}},
    {name:'read_url',ok:false,raw:JSON.stringify({url:failedURL}),output:{code:'READ_TARGET',error:'未取得正文'}}
  ]
  state.collectedSources=[{title:'合成失败资料',url:failedURL,kind:'web'}]
  const result=await buildChatGraph(ctx).invoke(state,{recursionLimit:RECURSION_LIMIT})
  assert.equal(requests.length,1)
  assert.match(requests[0],/官方资料/)
  assert.equal(result.toolLog.filter(t=>t.name==='read_url').length,1)
  assert.ok(ctxCalled.emit.some(e=>e.event==='run.end'))
})
