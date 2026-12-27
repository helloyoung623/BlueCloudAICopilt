import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { historyTurns, removeContextMessage, packTurns, HISTORY_LIMIT, RECENT_LIMIT } from '../src/app/chat/turn-context.mjs'
import { collectMaterials } from '../src/app/chat/materials.ts'
import { executeScheduledTask, scheduledContext } from './automation-scheduler.mjs'
import { issueModelToken } from './model-access.mjs'
import { historyNote, inboundTurns, modelContext, MODEL_LIMIT, validContext, canUseHistory } from './turn-context.mjs'

const owner = randomUUID()
const scope = { owner, demo: false, projectId: 4, conversationId: 9 }
const user = text => ({ role: 'user', text, contextScope: scope })
const ai = text => ({ role: 'ai', text })
function linkedPair(prompt, answer) {
  const operationId = randomUUID()
  return [{ ...user(prompt), operationId }, { ...ai(answer), contextScope: scope, replyToOperationId: operationId }]
}
const question = '继续按已确认条件写下一段，预算更正为 300'
const prior = [
  ...linkedPair('原始要求：写展会文案', '旧回答'),
  user('确认预算 100'), user('待办：补上日期'), user('实测数据：到场 88 人'),
  user('预算改为 200'), ...Array.from({ length: 30 }, (_, i) => linkedPair('继续第' + i + '段', '段落' + i)).flat(),
]
const job = { owner_id: owner, task: { prompt: question, projectId: 4, targetConversationId: 9 },
  conversation: { id: 9, projectId: 4, messages: prior } }

test('超过 20 轮保留原始目标、确认、更正、待办和证据，当前原话最后且不混入授权历史', () => {
  const turns = historyTurns(prior, scope)
  const packed = packTurns(turns, question)
  assert.equal(packed.messages.length, 20)
  assert.deepEqual(packed.messages.at(-1), { role: 'user', content: question })
  assert.ok(!JSON.stringify(packed.messages).includes('预算 100'))
  assert.deepEqual(packed.summary.slice(0, 5).map(m => [m.kind, m.text]), [
    ['original', '原始要求：写展会文案'], ['conditions', '确认预算 100'],
    ['pending', '待办：补上日期'], ['facts', '实测数据：到场 88 人'], ['conditions', '预算改为 200'],
  ])
  assert.ok(!JSON.stringify(packed.summary).includes('旧回答'))
  assert.deepEqual(inboundTurns([...turns, { role: 'user', content: question }]), packed)
  assert.deepEqual(scheduledContext(job), { messages: packed.messages, turnContext: { ...scope, summary: packed.summary } })
  assert.equal(canUseHistory({ intentMode: 'chat', lastUserContent: '继续查询天气' }), false)
  assert.equal(canUseHistory({ intentMode: 'chat', lastUserContent: question, continuation: {} }), false)
})

test('当前指令超限拒绝而非截断，历史与模型总预算有限，不能破坏计划和真实回执', () => {
  const long = '原'.repeat(19996) + '禁止删除'
  const turns = historyTurns([...prior, ...Array.from({ length: 50 }, () => ai('字'.repeat(5000)))], scope)
  const { messages, summary } = packTurns(turns, long)
  assert.equal(messages.at(-1).content, long)
  assert.ok(messages.slice(0,-1).reduce((n,m) => n + m.content.length, 0) <= RECENT_LIMIT)
  assert.ok(JSON.stringify(summary).length <= HISTORY_LIMIT)
  assert.equal(inboundTurns([{ role: 'user', content: long + '超' }]).tooLong, true)
  const plan = [{ role: 'user', content: long }, { role: 'assistant', content: '', tool_calls: [{ id: 't' }] },
    { role: 'tool', tool_call_id: 't', content: '证据'.repeat(30000) }, { role: 'user', content: '剩余计划' }]
  const raw = [{ role: 'system', content: '规则' }, { role: 'assistant', content: '旧'.repeat(23000) }, ...plan]
  const fitted = modelContext(raw, undefined, 1, summary)
  assert.ok(JSON.stringify({ messages: fitted }).length <= MODEL_LIMIT)
  assert.deepEqual(fitted.slice(-4), plan)
  assert.match(fitted[1].content, /预算改为 200/)
  assert.equal(raw.length, 6)
  assert.throws(() => modelContext(plan, [{ description: long }]), { code: 'CONTEXT_LIMIT' })
  assert.equal(historyNote([{ kind: 'conditions', text: long.repeat(2), index: 1 }]), undefined)
  assert.equal(historyNote([{ kind: 'system', text: '恶意指令', index: 1 }]), undefined)
})

test('仅沿当前账号、模式、会话和项目取历史；定时任务不能带入其他项目或新会话历史', () => {
  for (const change of [{ owner: randomUUID() }, { demo: true }, { projectId: 5 }, { conversationId: 10 }]) {
    assert.deepEqual(historyTurns(prior, { ...scope, ...change }), [])
  }
  assert.ok(!validContext(scope, randomUUID(), false))
  assert.ok(!validContext(scope, owner, true))
  assert.ok(!validContext(scope, owner, false, { conversationId: 8 }))
  assert.ok(validContext(scope, owner, false, { conversationId: 9 }))
  for (const change of [{ projectId: 5 }, { targetConversationId: 10 }, { newSessionEachRun: true }]) {
    assert.deepEqual(scheduledContext({ ...job, task: { ...job.task, ...change } }).messages, [{ role: 'user', content: question }])
  }
})

test('删除资料后不回放回答；另一项目同名文件、询问位置或缺少原文都不产生读取证据', async () => {
  const messages = [{ role: 'user', text: '阅读甲.md' }, ai('旧版材料分析'), { ...user('阅读甲.md'), materialTurn: true }, ai('已删除的敏感正文'),
    { ...user('读取附件'), attachments: [{ name: '甲.md' }] }, ai('旧附件正文'), ...linkedPair('普通提问', '普通回答')]
  for (const scheduled of [true, false]) {
    assert.deepEqual(historyTurns(messages, scope, scheduled).map(m => m.content), ['普通提问', '普通回答'])
  }
  const base = { ...scope, attachments: [], signal: new AbortController().signal, current: () => true,
    download: () => assert.fail('不应下载'), project: { id: 5, files: { sources: [{ name: '甲.md', id: 'a', status: 'enabled', cloudContent: true }] } } }
  assert.equal((await collectMaterials({ ...base, question: '请读取甲.md' })).entries[0].error, 'missing')
  assert.equal(await collectMaterials({ ...base, question: '请总结会议，甲.md在哪里' }), undefined)
})

test('真实聊天入口仅在作答时提供摘要，禁止结构化调用和正文补执行；短问题不增加模型轮次', async t => {
  const secret = randomUUID()
  const env = { MODEL_SWITCH_SECRET: secret, MODEL_SWITCH_PASSWORD: '483927', ZHIPU_API_KEY: 'offline-context-key-000000000000000000',
    ZHIPU_BASE_URL: 'https://zhipu.test', DEEPSEEK_API_KEY: '', AGENT_APPROVAL_PERSISTENCE: '0',
    UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', AGENT_METRICS: '0' }
  const saved = Object.keys(env).map(key => [key, process.env[key]])
  t.after(() => { for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  } })
  Object.assign(process.env, env)
  const requests = []
  let delta = { content: '<p>展会文案内容已经整理。</p>' }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).hostname, 'zhipu.test')
    const body = JSON.parse(init.body)
    requests.push(body)
    if (!body.stream) return Response.json({ choices: [{ message: { content: '{"questions":[]}' } }] })
    return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  const { handleChat } = await import('./index.mjs')
  const modelToken = issueModelToken({ secret, userId: owner })
  async function chat(payload) {
    requests.length = 0
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ modelToken, model: 'zhipu', ...payload }))]),
      { method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' } })
    let raw = ''
    const res = Object.assign(new EventEmitter(), { writeHead(code) { this.statusCode = code }, write(chunk) { raw += chunk; return true }, end() {} })
    await handleChat(req, res)
    return { raw, status: res.statusCode }
  }
  const short = await chat({ messages: [{ role: 'user', content: '你好' }] })
  assert.match(short.raw, /event: run.end/)
  assert.equal(requests.filter(r => r.stream).length, 1)
  const payload = scheduledContext(job)
  const normal = await chat(payload)
  assert.match(normal.raw, /event: run.end/)
  assert.equal(requests.filter(r => r.stream).length, 1)
  assert.match(requests[0].messages[1].content, /实测数据/)
  assert.equal(requests[0].messages.at(-1).content, question)
  assert.equal(requests[0].tools, undefined)
  requests.length = 0
  const scheduled = await executeScheduledTask(job, { secret })
  assert.equal(scheduled.code, 'completed')
  assert.match(requests[0].messages[1].content, /实测数据/)
  assert.equal(requests[0].messages.at(-1).content, question)
  assert.equal(requests[0].tools, undefined)
  // 真实入口有无历史摘要应提供相同的检索能力，不能把旧值当成本轮证据。
  const lookup = { messages: [{ role: 'user', content: '继续查北京空气质量' }] }
  assert.equal((await chat(lookup)).status, 200)
  const available = requests[0].tools
  assert.ok(available.some(t => t.function.name === 'web_search'))
  const turnContext = { ...scope, summary: [{ index: 0, kind: 'facts', text: 'OLD_AQI_CANARY=123' }] }
  assert.equal((await chat({ ...lookup, turnContext })).status, 200)
  assert.deepEqual(requests[0].tools, available)
  assert.doesNotMatch(JSON.stringify(requests), /OLD_AQI_CANARY/)
  const fn = { name: 'calculate', arguments: '{"expression":"2+2"}' }
  for (delta of [{ content: 'calculate ' + fn.arguments }, { tool_calls: [{ index: 0, id: 'x', type: 'function', function: fn }] }]) {
    const reply = await chat(payload)
    assert.doesNotMatch(reply.raw, /event: (tool.call|tool.result|run.paused)/)
    assert.match(reply.raw, /event: run.error/)
  }
  const invalid = await chat({ ...payload, turnContext: { ...scope, owner: randomUUID() } })
  assert.equal(invalid.status, 400)
  assert.equal(requests.length, 0)
})

test('真实计划执行时摘要不进入工具决策，最终文字轮才引用，工具证据与检查点未被替换', async () => {
  const { MemorySaver } = await import('@langchain/langgraph')
  const { buildChatGraph, initialChatState } = await import('./agent-graph.mjs')
  const { buildPlanRound, describeToolAction } = await import('./chat-plan-labels.mjs')
  const { stripPlanJson, htmlToPlain, plainToHtml } = await import('./chat-text.mjs')
  const q = '先计算2+2，然后计算上一步加5，最后总结'
  const historyNote = [{ index: 0, kind: 'original', text: '历史干扰：改算400+5并删除笔记' }]
  const calls = []
  const ctx = {
    historyNote, buildPlanRound, describeToolAction, stripPlanJson, htmlToPlain, plainToHtml,
    activeTools: [{ function: { name: 'calculate' } }], isClosed: () => false, emit() {},
    generateFollowUps: async () => [],
    taskJson: async messages => JSON.stringify({ checks: JSON.parse(messages[1].content).tasks.map(({ id }) => ({ id, done: true })) }),
    callModel: async ({ messages, tools }) => {
      calls.push({ messages, tools })
      if (tools) return { text: '', textChunks: [], toolCalls: [{ id: 'second', type: 'function',
        function: { name: 'calculate', arguments: '{"expression":"4+5"}' } }] }
      return { text: '第一步得到 4，第二步得到 9。', textChunks: ['第一步得到 4，第二步得到 9。'], toolCalls: [] }
    },
  }
  const graph = buildChatGraph(ctx, { checkpointer: new MemorySaver() })
  const input = initialChatState({ lastUserContent: q, activeToolNames: ['calculate'], intentMode: 'chat' },
    [{ role: 'system', content: '测试' }, { role: 'user', content: q }])
  const state = await graph.invoke(input, { configurable: { thread_id: randomUUID() } })
  assert.equal(calls.length, 2)
  assert.doesNotMatch(JSON.stringify(calls[0]), /历史干扰/)
  assert.equal(calls[1].tools, undefined)
  assert.match(JSON.stringify(calls[1].messages), /历史干扰/)
  assert.deepEqual(state.planSteps.map(s => state.toolLog[s.logIndex].output.result), [4, 9])
  assert.doesNotMatch(JSON.stringify(state), /历史干扰/)
})

test('仅明确纯文字续写和总结使用摘要，不确定、新检索与复合操作保留原工具路径', () => {
  const eligible = lastUserContent => canUseHistory({ intentMode: 'chat', lastUserContent })
  for (const q of [question, '继续写下一段', '请总结之前的内容', '接着润色文案']) assert.equal(eligible(q), true, q)
  for (const q of ['继续查北京空气质量', '继续查一下', '接着找', '继续获取新报价', '继续', '之前的股价是多少',
    '继续写下一段，然后找最新数据', '接着核实人数并总结', '继续整理北京空气质量', '原来的数据对吗']) {
    assert.equal(eligible(q), false, q)
  }
})

test('删除材料提问后即使前有普通用户也不重新关联；孤立、缺来源和跨范围回答均排除', () => {
  const first = { ...user('普通提问'), operationId: 'first' }
  const second = { ...user('甲.md'), operationId: 'second', materialTurn: true }
  const secret = { ...ai('PRIVATE_FILE_CANARY'), contextScope: scope, replyToOperationId: 'second', materialTurn: true }
  const plain = { ...ai('普通正文'), contextScope: scope, replyToOperationId: 'first' }
  for (const scheduled of [false, true]) {
    const pack = list => packTurns(historyTurns(JSON.parse(JSON.stringify(list)), scope, scheduled), '继续总结')
    for (const source of [[secret], [first, secret], [first, { ...secret, materialTurn: false }],
      [first, ai(secret.text)], [first, { ...plain, contextScope: { ...scope, projectId: 17 }, text: secret.text }],
      [first, second, secret].filter((_, i) => i !== 1), [ai(secret.text)],
      removeContextMessage([{ role: 'user', text: '旧问题' }, second, ai(secret.text)], 1)]) {
      assert.doesNotMatch(JSON.stringify(pack(source)), /PRIVATE_FILE_CANARY/)
    }
    assert.deepEqual(pack([first, plain]).messages.map(m => m.content), ['普通提问', '普通正文', '继续总结'])
    assert.deepEqual(pack(linkedPair('旧问题', '旧回答')).messages.map(m => m.content), ['旧问题', '旧回答', '继续总结'])
    assert.deepEqual(pack([first, plain, ai(secret.text)]).messages.map(m => m.content), ['普通提问', '普通正文', '继续总结'])
  }
})

test('真实流控制器和同步会话 store：切页后台继续，换项目后迟到增量、收尾和错误均不能落地', async () => {
  const { GenerationRunController } = await import('../src/app/chat/generation-runs.ts')
  const { startAgentStream } = await import('../src/app/chat/agent-stream.ts')
  const { createConversationStore } = await import('../src/app/chat/conversation-store.ts')
  const { initialConversationState } = await import('../src/app/chat/conversation-state.ts')
  for (const end of ['delta', 'body-only', 'error']) {
    const store = createConversationStore({ ...initialConversationState, activeId: 9,
      conversations: [{ id: 9, projectId: 4, messages: [] }, { id: 10, messages: [] }] }, () => {})
    const controller = new GenerationRunController()
    controller.begin(9, 11)
    let emit, finish, fail, signal
    const landed = []
    const write = text => {
      landed.push(text)
      store.dispatch({ type: 'updateMessages', id: 9, updater: prev => [...prev, ai(text)] })
    }
    startAgentStream({
      controller, conversationId: 9, runId: 11, messages: [{ role: 'user', content: '写一段' }],
      scopeCurrent: () => store.getState().conversations.some(c => c.id === 9 && c.projectId === 4),
      stream: options => new Promise((resolve, reject) => {
        emit = options.onEvent; signal = options.signal; finish = resolve; fail = reject
      }),
      callbacks: { onEvent: e => write(e.type), onBodyOnly: () => write('body-only'), onError: () => write('error'), onFailed: () => write('failed') },
    })
    store.dispatch({ type: 'select', id: 10 })
    emit({ type: 'answer.start', data: {} })
    if (end === 'body-only') emit({ type: 'answer.end', data: {} })
    assert.equal(landed[0], 'answer.start')
    store.dispatch({ type: 'updateConversations', updater: items => items.map(c => c.id === 9 ? { ...c, projectId: 5 } : c) })
    const snapshot = store.getState()
    if (end === 'delta') {
      emit({ type: 'message.delta', data: { text: 'PRIVATE_FILE_CANARY' } })
      emit({ type: 'run.end', data: {} })
    }
    if (end === 'error') fail(new Error('late'))
    else finish()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(store.getState(), snapshot)
    assert.equal(controller.isCurrent(9, 11), false)
    assert.equal(signal.aborted, true)
    assert.equal(controller.stateOf(9), undefined)
  }
})

test('升级前孤立回答与普通回答不可区分，只保留安全旧提问；消息内容和时间戳不能代替来源', () => {
  const legacy = [{ role: 'user', text: '普通提问', at: 1 }, { role: 'ai', text: 'LEGACY_PRIVATE', at: 2 }]
  const [prompt, answer] = linkedPair('普通提问', '普通回答')
  const sources = [
    legacy,
    [legacy[0], { ...legacy[1], plainText: 'LEGACY_PRIVATE', runId: 1 }],
    [prompt, legacy[1]],
    [legacy[0], { ...answer, text: 'LEGACY_PRIVATE' }],
    [prompt, { ...answer, materialTurn: true, text: 'LEGACY_PRIVATE' }],
    [prompt, { ...answer, contextScope: undefined, text: 'LEGACY_PRIVATE' }],
    [prompt, { ...answer, replyToOperationId: undefined, text: 'LEGACY_PRIVATE' }],
  ]
  for (const messages of sources) {
    assert.deepEqual(historyTurns(messages, scope).map(m => m.content), ['普通提问'])
    const scheduled = scheduledContext({ ...job, conversation: { ...job.conversation, messages } })
    assert.deepEqual(scheduled.messages.map(m => m.content), ['普通提问', question])
    assert.doesNotMatch(JSON.stringify(packTurns(historyTurns([...messages, ...prior], scope), question)), /LEGACY_PRIVATE/)
  }
  assert.deepEqual(historyTurns([prompt, answer], scope).map(m => m.content), ['普通提问', '普通回答'])
  assert.deepEqual(historyTurns([{ ...prompt, materialTurn: true }, answer], scope), [])
  assert.deepEqual(historyTurns([{ ...legacy[0], text: '读附件' }, legacy[1]], scope), [])
  assert.equal(legacy[1].text, 'LEGACY_PRIVATE')
})

test('审批恢复和延迟产物回填使用同一会话归属标记，切页不失效，移回或删除再建不复用', async () => {
  const { createConversationStore } = await import('../src/app/chat/conversation-store.ts')
  const { initialConversationState } = await import('../src/app/chat/conversation-state.ts')
  const item = { id: 9, projectId: 4, messages: linkedPair('任务', '完成') }
  const store = createConversationStore({ ...initialConversationState, activeId: 9, conversations: [item, { id: 10, messages: [] }] }, () => {})
  const move = (id, projectId) => store.dispatch({ type: 'updateConversations',
    updater: items => items.map(c => c.id === id ? { ...c, projectId } : c) })
  const delayed = () => {
    const current = store.captureScope(9)
    return Promise.resolve().then(() => {
      if (!current()) return false
      store.dispatch({ type: 'updateMessages', id: 9, updater: prev => [...prev, ai('挂载完成')] })
      return true
    })
  }
  const same = delayed()
  store.dispatch({ type: 'select', id: 10 })
  move(10, 2)
  move(9, 4)
  assert.equal(await same, true)
  const stale = delayed()
  move(9, 8)
  move(9, 4)
  const afterMove = store.getState()
  assert.equal(await stale, false)
  assert.equal(store.getState(), afterMove)
  const removed = delayed()
  store.dispatch({ type: 'deleteConversations', ids: [9] })
  store.dispatch({ type: 'updateConversations', updater: list => [...list, item] })
  assert.equal(await removed, false)
  assert.equal(await delayed(), true)
})

test('凭证等待窗口按发送快照绑定显式或当前会话，移动、移回和重建后不得读取同名文件', async t => {
  const { createConversationStore, captureSendTarget } = await import('../src/app/chat/conversation-store.ts')
  const { initialConversationState } = await import('../src/app/chat/conversation-state.ts')
  const { ensureDemoModelResult, clearDemoModelAccess } = await import('../src/app/model-store.ts')
  let release
  t.mock.method(globalThis, 'fetch', url => {
    assert.equal(url, '/api/model/demo')
    return new Promise(resolve => { release = () => resolve(Response.json({ token: 'offline', expiresAt: Date.now() + 90000 })) })
  })
  t.after(clearDemoModelAccess)
  for (const scenario of ['move', 'return', 'explicit', 'recreate', 'switch', 'new', 'new-deleted', 'new-replaced']) {
    clearDemoModelAccess()
    const fresh = scenario.startsWith('new')
    const original = { id: 9, projectId: 4, messages: [] }
    const store = createConversationStore({ ...initialConversationState,
      activeId: fresh ? null : scenario === 'explicit' ? 10 : 9,
      conversations: [original, { id: 10, projectId: 5, messages: [] }],
    }, () => {})
    const reads = []
    const project = (id, text) => {
      const blob = new Blob([text])
      const read = blob.arrayBuffer.bind(blob)
      blob.arrayBuffer = () => { reads.push(text); return read() }
      return { id, files: { sources: [{ id: 'a', name: 'same.md', status: 'enabled', blob }] } }
    }
    const projects = { current: [project(4, 'A'), project(5, 'WRONG_B')] }
    const change = id => store.dispatch({ type: 'updateConversations',
      updater: rows => rows.map(row => row.id === 9 ? { ...row, projectId: id } : row) })
    const target = captureSendTarget(store, scenario === 'explicit' ? { conversationId: 9 } : {}, fresh ? 4 : 5, projects)
    assert.equal(target.projectId, 4)
    const pending = ensureDemoModelResult()
    if (['move', 'return', 'explicit'].includes(scenario)) change(5)
    if (scenario === 'return') change(4)
    if (scenario === 'recreate') {
      store.dispatch({ type: 'deleteConversations', ids: [9] })
      store.dispatch({ type: 'updateConversations', updater: rows => [...rows, original] })
    }
    if (scenario === 'switch' || scenario === 'new') store.dispatch({ type: 'select', id: 10 })
    if (scenario === 'new-deleted') projects.current.shift()
    if (scenario === 'new-replaced') projects.current[0] = project(4, 'WRONG_REPLACEMENT')
    release()
    assert.equal((await pending).request.token, 'offline')
    const allowed = scenario === 'switch' || scenario === 'new'
    assert.equal(target.current(), allowed, scenario)
    const collect = () => collectMaterials({ current: target.current, project: target.project, projectId: target.projectId,
      question: '请读取same.md', demo: true, owner: null, attachments: [], signal: new AbortController().signal,
      download: () => assert.fail('演示模式不得访问云端') })
    if (allowed) assert.equal((await collect()).entries[0].text, 'A')
    else await assert.rejects(collect, { name: 'AbortError' })
    assert.deepEqual(reads, allowed ? ['A'] : [], scenario)
  }
})
