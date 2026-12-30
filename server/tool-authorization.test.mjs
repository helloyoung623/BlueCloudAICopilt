import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Command, MemorySaver } from '@langchain/langgraph'
import { buildChatGraph, initialChatState } from './agent-graph.mjs'
import { matchesApprovalScope, toolAccess } from './tool-authorization.mjs'
import { riskOf } from './tool-policy.mjs'
import { executeTool, selectToolSchemas, validToolArgs } from './tools.mjs'
import { runSearchBatch } from './search-batch.mjs'
import { researchRounds } from './research-rounds.mjs'

const names = (input, skill = true) => selectToolSchemas(input, skill).map(t => t.function.name)
const call = (name, args, id = 'one') => ({ id, function: { name, arguments: JSON.stringify(args) } })
const model = (...toolCalls) => ({ text: '', textChunks: [], toolCalls })
const text = value => ({ text: value, textChunks: [value], toolCalls: [] })
const automation = { goal: '喝水提醒', time: '09:00', cycle: '每天' }
const autoInput = { activeToolNames: ['create_automation'], lastUserContent: '每天9点提醒我喝水' }

function fixture(input, first, overrides = {}) {
  const events = []
  const replies = [first, text('这里是普通回答。')]
  const ctx = {
    activeTools: selectToolSchemas(input, false), toolNames: new Set(input.activeToolNames),
    isClosed: () => false, emit: (type, data) => events.push({ type, data }),
    callModel: async () => replies.shift() ?? assert.fail('多余的模型请求'),
    stripPlanJson: s => s, htmlToPlain: s => s, plainToHtml: s => s,
    generateFollowUps: async () => [], rewriteAnswer: async () => '',
    buildPlanRound: () => ({}), describeToolAction: () => '', ...overrides,
  }
  const graph = buildChatGraph(ctx, { checkpointer: new MemorySaver() })
  const config = { configurable: { thread_id: randomUUID() } }
  const run = () => graph.invoke(initialChatState(input, []), config)
  return { ctx, events, graph, config, run }
}

test('工具注册与模式选择：未知名称、立即执行、定时执行与恢复交集', async () => {
  for (const name of ['constructor', 'toString', '__proto__', 'unknown']) {
    assert.equal(riskOf(name), 'unclassified')
    assert.equal((await executeTool(name, {})).ok, false)
  }
  assert.deepEqual(names({ scheduled: true }), ['get_current_time', 'calculate', 'get_weather', 'stock_quote', 'web_search'])
  assert.ok(!names({ automationRun: true }).includes('create_automation'))
  assert.deepEqual(names({ activeToolNames: ['load_skill', 'calculate', 'unknown'] }, false), ['calculate'])
  assert.deepEqual(names({ activeToolNames: ['load_skill'] }), ['load_skill'])
  assert.deepEqual(names({ activeToolNames: [] }), [])
  assert.equal((await executeTool('create_automation', automation, { demo: true })).ok, false)
})

test('正文与结构化调用都不能借普通澄清、立即执行、定时任务或未挂载工具扩大权限', async () => {
  for (const demoMode of [false, true]) {
    for (const input of [
      { ...autoInput, continuation: { source: 'clarification' } },
      { ...autoInput, automationRun: true, continuation: { source: 'automation' } },
      { ...autoInput, scheduled: true, automationSeed: automation },
      { ...autoInput, activeToolNames: [] },
    ]) {
      for (const reply of [model(call('create_automation', automation)), text('create_automation ' + JSON.stringify(automation))]) {
        const f = fixture({ ...input, demoMode }, reply)
        await f.run()
        assert.ok(!f.events.some(e => e.type.startsWith('tool.')))
      }
    }
  }
  const hidden = fixture({ lastUserContent: '你好', activeToolNames: [] }, model(call('calculate', { expression: '1+1' })))
  await hidden.run()
  assert.ok(!hidden.events.some(e => e.type.startsWith('tool.')))
})

test('两条路径都以已验证续接条件为准，修复和读网页后撤销写权限', async () => {
  const input = { ...autoInput, demoMode: true, continuation: { source: 'automation' }, automationSeed: automation }
  const wrong = { goal: '喝水提醒', time: '15:00' }
  for (const reply of [model(call('create_automation', wrong)), text('create_automation ' + JSON.stringify(wrong))]) {
    const f = fixture(input, reply)
    await f.run()
    const result = f.events.find(e => e.type === 'tool.result').data
    assert.equal(result.output.automation.time, '09:00')
  }
  for (const state of [{ flags: { repair: true } }, { toolLog: [{ name: 'read_url', ok: true }] }]) {
    assert.equal(toolAccess({ input, ...state }).allows('create_automation'), false)
  }
})

test('参数无效或调用标识重复时，整批在首个执行事件前停止', async () => {
  assert.equal(validToolArgs('get_weather', { location: '北京', days: 9 }), false)
  assert.equal(validToolArgs('create_automation', { ...automation, weekdays: [2] }), false)
  const first = call('calculate', { expression: '2+3' })
  for (const second of [
    { id: 'two', function: { name: 'calculate', arguments: '{' } },
    call('calculate', { expression: 5 }, 'two'),
    call('calculate', { expression: '2+3', extra: true }, 'two'),
    call('calculate', { expression: '4+5' }),
    call('calculate', { expression: '4+5' }, 'constructor'),
  ]) {
    const f = fixture({ lastUserContent: '计算', activeToolNames: ['calculate'] }, model(first, second))
    await assert.rejects(f.run(), /工具参数无效|工具调用标识无效/)
    assert.ok(!f.events.some(e => e.type.startsWith('tool.')))
  }
})

test('批量检索与报告补搜、原文读取共同遵守当前权限', async () => {
  const state = initialChatState({ lastUserContent: '调研新能源', activeToolNames: ['web_search'], reportFormats: ['md'] }, [])
  state.toolLog.push({ name: 'web_search', ok: true, output: { results: [{ title: '来源', url: 'https://example.org/' }] } })
  const ctx = { toolNames: new Set(), isClosed: () => false, reportRemainingMs: () => 50000, reportReserveMs: 20000,
    reviewResearch: async () => '{}', emit: () => assert.fail('不应发出执行事件') }
  let attempts = 0
  const blocked = async () => { attempts++; return { ok: false, output: {} } }
  const calls = ['甲', '乙'].map(q => call('web_search', { query: q }, q))
  assert.equal(await runSearchBatch(ctx, state, calls, () => ({}), blocked), null)
  await researchRounds(ctx, state, { search: blocked, reader: blocked })
  assert.equal(attempts, 0)
  ctx.toolNames.add('web_search')
  calls[1] = call('web_search', { query: '乙', count: -1 }, '乙')
  assert.equal(await runSearchBatch(ctx, state, calls, () => ({}), blocked), null)
  assert.equal(attempts, 0)
})

test('恢复仅接受原模式和原账号，动态网页地址仅限本轮用户或授权搜索提供', () => {
  const input = { approvalOwner: 'owner-a', activeToolNames: ['web_search'], lastUserContent: '阅读 https://example.org/a' }
  assert.equal(matchesApprovalScope(input, null, 'owner-a'), true)
  assert.equal(matchesApprovalScope(input, null, 'owner-b'), false)
  assert.equal(matchesApprovalScope(input, null, null), false)
  assert.equal(matchesApprovalScope(input, 'demo', 'owner-a'), false)
  assert.equal(matchesApprovalScope(input, 'scheduled', 'owner-a'), false)
  const sources = [{ kind: 'web', url: 'https://example.org/b' }]
  const access = toolAccess({ input, collectedSources: sources })
  assert.equal(access.allows('read_url', { url: 'https://example.org/a' }), true)
  assert.equal(access.allows('read_url', { url: 'https://example.org/b' }), true)
  assert.equal(access.allows('read_url', { url: 'https://example.org/c' }), false)
  const revoked = toolAccess({ input, collectedSources: sources }, { toolNames: new Set() })
  assert.equal(revoked.allows('read_url', { url: 'https://example.org/b' }), false)
})

test('审批暂停后运行时撤销工具，不产生写前记录或删除结果', async t => {
  const previous = process.env.AGENT_TEST_TOOLS
  const environment = process.env.VERCEL_ENV
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_TEST_TOOLS
    else process.env.AGENT_TEST_TOOLS = previous
    if (environment === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = environment
  })
  process.env.AGENT_TEST_TOOLS = '1'
  process.env.VERCEL_ENV = 'test'
  const name = 'debug_delete_note'
  const f = fixture({ lastUserContent: '删除测试笔记', activeToolNames: [name] },
    model(call(name, { noteId: '测试笔记' })), { markToolExecutionStart: () => assert.fail('不得开始写入') })
  const paused = await f.run()
  const { approvalId } = paused.__interrupt__[0].value
  const outcomes = []
  f.ctx.markToolExecutionResult = (...args) => outcomes.push(args)
  f.ctx.toolNames.clear()
  await f.graph.invoke(new Command({ resume: { approvalId, decision: 'approve' } }), f.config)
  const result = f.events.find(e => e.type === 'tool.result').data
  assert.equal(result.ok, false)
  assert.equal(result.output.deleted, undefined)
  assert.equal(result.output.code, 'TOOL_NOT_ALLOWED')
  assert.deepEqual(outcomes, [[approvalId, 'not_executed', 'one']])
})

test('明确禁止联网/仅上传材料时阻止检索和外网读取；官方公开资料或用户指定链接仍可合法引用',async()=>{
  const {toolAccess}=await import('./tool-authorization.mjs')
  const {requestedPages}=await import('./web-reader.mjs')
  const link='https://www.iana.org/help/example-domains'
  const access=lastUserContent=>toolAccess({input:{lastUserContent,activeToolNames:['web_search']},collectedSources:[{kind:'web',url:link}]})
  for(const question of ['不要联网，深度调研','仅使用上传附件分析', '只依据我上传的材料总结', '仅根据附件调查市场', 'without the internet, summarize the source']) {
    const policy=access(question+' '+link)
    assert.equal(policy.allows('web_search',{query:'测试'}),false,question)
    assert.equal(policy.allows('read_url',{url:link}),false,question)
  }
  for(const question of ['仅根据官网调研', '只使用公开资料核实', '请查证“不要联网”是不是该产品的提示']) {
    assert.equal(access(question).allows('web_search',{query:'官方资料'}),true,question)
  }
  const explicit='不要额外联网搜索，只读取 '+link+' 的内容'
  assert.equal(access(explicit).allows('web_search',{query:'额外'}),false)
  assert.equal(access(explicit).allows('read_url',{url:link}),true)
  assert.deepEqual(requestedPages(explicit),[link])
  assert.equal(access(explicit).allows('read_url',{url:'https://www.iana.org/other'}),false)
})
