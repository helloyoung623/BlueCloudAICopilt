import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Command, MemorySaver } from '@langchain/langgraph'
import { buildChatGraph, initialChatState } from './agent-graph.mjs'
import { executionBudget, EXECUTION_LIMITS } from './execution-budget.mjs'
import { runSearchBatch } from './search-batch.mjs'
import { researchRounds } from './research-rounds.mjs'
import { selectToolSchemas } from './tools.mjs'

const call = (name, args, id = randomUUID()) => ({ id, function: { name, arguments: JSON.stringify(args) } })
const calc = n => call('calculate', { expression: String(n) })
const model = (...toolCalls) => ({ text: '', textChunks: [], toolCalls })
const answer = text => ({ text, textChunks: [text], toolCalls: [] })
const transient = { ok: false, output: { code: 'ECONNRESET' } }
const stateFor = input => initialChatState({ lastUserContent: '计算', activeToolNames: ['calculate'], ...input }, [])

function fixture(replies, input, options = {}) {
  const state = stateFor(input)
  const events = []
  const ctx = {
    activeTools: selectToolSchemas(state.input, false), isClosed: () => false,
    emit: (type, data) => events.push({ type, data }),
    callModel: async () => replies.shift() ?? assert.fail('多余的模型请求'),
    stripPlanJson: s => s, plainToHtml: s => s, htmlToPlain: s => s,
    generateFollowUps: async () => [], rewriteAnswer: async () => '',
    describeToolAction: () => '', buildPlanRound: () => ({}), ...options,
  }
  const graph = buildChatGraph(ctx, { checkpointer: new MemorySaver() })
  const config = { configurable: { thread_id: randomUUID() } }
  return { events, graph, config, run: () => graph.invoke(state, config) }
}

test('结构化批次按实际次数计费，耗尽后正文补调用不能继续执行', async () => {
  const f = fixture([model(calc(1), calc(2)), answer('calculate {"expression":"3"}')], {}, { executionLimits: { calls: 2 } })
  const state = await f.run()
  assert.equal(state.execution.used, 2)
  assert.doesNotMatch(f.events.find(e => e.type === 'run.end').data.text, /calculate/)
  assert.deepEqual(state.toolLog.map(t => t.output.result), [1, 2])
  assert.equal(f.events.filter(e => e.type === 'tool.call').length, 2)
})

test('一次超额请求整批阻断，不先执行写操作', async () => {
  const calls = [call('create_automation', { goal: '提醒喝水', cycle: '每天', time: '09:00' }),
    ...Array.from({ length: EXECUTION_LIMITS.calls }, (_, i) => calc(i))]
  const f = fixture([model(...calls)], {
    demoMode: true, lastUserContent: '每天9点提醒喝水', activeToolNames: ['calculate', 'create_automation'],
  })
  await f.run()
  assert.ok(!f.events.some(e => e.type.startsWith('tool.')))
})

test('批量检索限流，按原顺序回灌；停止后等待中的调用不启动', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController()
    const started = []
    const pending = []
    const state = stateFor({ activeToolNames: ['web_search'] })
    const ctx = { signal: controller.signal, emit() {}, isClosed: () => false, executionLimits: { parallel: 2 } }
    const calls = ['A', 'B', 'C'].map(query => call('web_search', { query }))
    const work = runSearchBatch(ctx, state, calls, () => ({}), async (_, args) => {
      started.push(args.query)
      return new Promise(resolve => pending.push(() => resolve({ ok: true, output: args })))
    })
    assert.deepEqual(started, ['A', 'B'])
    if (cancel) {
      controller.abort()
      assert.equal((await work).next, 'end')
      assert.deepEqual(started, ['A', 'B'])
    } else {
      pending[1]()
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(started, ['A', 'B', 'C'])
      pending[2]()
      pending[0]()
      const result = await work
      assert.equal(result.execution.used, 3)
      assert.deepEqual(result.toolLog.map(t => t.output.query), ['A', 'B', 'C'])
    }
  }
})

test('检索、网页正文和研究补搜共用额度，不越过整理预留', async () => {
  const state = stateFor({ activeToolNames: ['web_search'], lastUserContent: '调研新能源行业', reportFormats: ['md'] })
  const ctx = { isClosed: () => false, reportRemainingMs: () => 45000, reportReserveMs: 22000,
    executionLimits: { calls: 4 }, reviewResearch: async () => '{"sufficient":false}', emit() {},
    buildPlanRound: () => ({}), describeToolAction: () => '' }
  const attempts = []
  const search = async (name, args) => {
    attempts.push(name)
    return { ok: true, output: { query: args.query, results: [{ title: args.query, url: 'https://example.org/' + attempts.length }] } }
  }
  const calls = ['新能源市场', '新能源政策'].map(query => call('web_search', { query }))
  const batch = await runSearchBatch(ctx, state, calls, () => ({}), search)
  const reader = async () => { attempts.push('read_url'); return { text: '原文' } }
  const result = await researchRounds(ctx, { ...state, ...batch }, { search, reader })
  assert.deepEqual(attempts, ['web_search', 'web_search', 'read_url', 'web_search'])
  assert.equal(result.execution.used, 4)
  ctx.reportRemainingMs = () => 22000
  await researchRounds(ctx, { ...state, ...batch }, { search, reader })
  assert.equal(attempts.length, 4)
})

test('只读瞬时故障每个参数最多补一次，跨节点共用重试次数与实际调用额度', async () => {
  const ctx = { executionLimits: { retries: 1 } }
  const state = stateFor({})
  const budget = executionBudget(ctx, state)
  const starts = []
  const fail = async (_, args) => { starts.push(args.location); return transient }
  await budget.run('get_weather', { location: '北京' }, {}, fail)
  const resumed = executionBudget(ctx, { ...state, execution: JSON.parse(JSON.stringify(budget.snapshot())) })
  await resumed.run('get_weather', { location: '北京' }, {}, fail)
  await resumed.run('get_weather', { location: '上海' }, {}, fail)
  assert.deepEqual(starts, ['北京', '北京', '上海'])
  assert.equal(resumed.snapshot().used, 3)
  assert.equal(resumed.snapshot().retried.length, 1)
  const last = executionBudget({ executionLimits: { calls: 1 } }, state)
  await last.run('get_weather', { location: '重庆' }, {}, fail)
  assert.equal(last.snapshot().used, 1)
  assert.equal(starts.length, 4)
})

test('不响应取消的工具也能超时收口；写入失败或换标题、字段顺序都不自动重放', async () => {
  const budget = executionBudget({ executionLimits: { timeoutMs: 25 } }, stateFor({}))
  let signal
  const timeout = await budget.run('stock_quote', { symbols: 'A' }, {}, (_, args, options) => {
    signal = options.toolSignal
    return new Promise(() => {})
  })
  assert.equal(timeout.output.code, 'TOOL_TIMEOUT')
  assert.equal(signal.aborted, true)
  let starts = 0
  const write = async () => { starts++; return transient }
  await budget.run('create_automation', { goal: '喝水', time: '09:00' }, {}, write)
  await budget.run('create_automation', { title: '提醒', time: '09:00', goal: '喝水' }, {}, write)
  assert.equal(starts, 1)
  assert.equal(budget.snapshot().retried.length, 0)
})

test('取消天气查询后不再发起第二个请求，同批后续工具不启动', async t => {
  const controller = new AbortController()
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(String(url))
    controller.abort()
    return Response.json({ results: [{ name: '北京', latitude: 40, longitude: 116 }] })
  })
  const f = fixture([model(call('get_weather', { location: '北京' }), calc(2))],
    { activeToolNames: ['get_weather', 'calculate'], lastUserContent: '北京天气' }, { signal: controller.signal })
  await f.run()
  assert.equal(urls.length, 1)
  assert.equal(f.events.filter(e => e.type === 'tool.call').length, 1)
})

test('审批恢复延续工具次数，同一写入换 ID 后不再发起审批或执行', async t => {
  const previous = process.env.AGENT_TEST_TOOLS
  const env = process.env.VERCEL_ENV
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_TEST_TOOLS
    else process.env.AGENT_TEST_TOOLS = previous
    if (env === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = env
  })
  process.env.AGENT_TEST_TOOLS = '1'
  process.env.VERCEL_ENV = 'test'
  const name = 'debug_delete_note'
  const del = () => call(name, { noteId: 'fixture' })
  let starts = 0
  const f = fixture([model(calc(1)), model(del()), model(del()), answer('本次操作已经处理完毕。')],
    { activeToolNames: ['calculate', name] }, { markToolExecutionStart: () => { starts++ } })
  const paused = await f.run()
  const { approvalId } = paused.__interrupt__[0].value
  const result = await f.graph.invoke(new Command({ resume: { approvalId, decision: 'approve' } }), f.config)
  assert.equal(result.__interrupt__?.length ?? 0, 0)
  assert.equal(result.execution.used, 2)
  assert.equal(starts, 1)
  assert.equal(f.events.filter(e => e.type === 'tool.call').length, 2)
})

test('底层操作超时仍未退出时不复用其并发位', async () => {
  const budget = executionBudget({ executionLimits: { parallel: 1, timeoutMs: 20 } }, stateFor({}))
  const starts = []
  const results = await Promise.all(['A', 'B'].map(query =>
    budget.run('web_search', { query }, {}, () => {
      starts.push(query)
      return new Promise(() => {})
    })))
  assert.deepEqual(starts, ['A'])
  assert.deepEqual(results.map(r => r.output.code), ['SEARCH_TIMEOUT', 'SEARCH_BUDGET_EXHAUSTED'])
})

test('初搜和两轮不同补搜均可换源，不能重复换源、重放失败查询或在停止后换源', async () => {
  const controller = new AbortController()
  const ctx = { signal: controller.signal }
  const state = stateFor({})
  const switched = []
  for (const query of ['初搜', '初搜', '官方公告', '原始数据', '第四条']) {
    const budget = executionBudget(ctx, state)
    await budget.run('web_search', { query }, {}, async (_, args, options) => {
      switched.push([options.takeFallback(), options.takeFallback()])
      return { ok: false, output: { error: 'HTTP 500' } }
    })
    state.execution = budget.snapshot()
  }
  assert.deepEqual(switched, [[true, false], [true, false], [true, false], [false, false]])
  assert.equal(state.execution.used, 4)
  assert.equal(state.execution.retried.length, 0)
  assert.equal(state.execution.fallbacks.length, 3)
  await executionBudget(ctx, stateFor({})).run('web_search', { query: '停止' }, {}, async (_, args, options) => {
    controller.abort()
    switched.push(options.takeFallback())
    return transient
  })
  assert.equal(switched.length, 5)
  assert.equal(switched.at(-1), false)
})

test('真实图按生成后的排期识别同批重复写入，保留不同排期和目标', async () => {
  const task = args => call('create_automation', { goal: '喝水提醒', cycle: '每天', time: '09:00', ...args })
  const input = { demoMode: true, activeToolNames: ['create_automation'], lastUserContent: '创建自动化任务，每天9点提醒我喝水' }
  for (const [a, b] of [
    [{ time: '9:00' }, { time: '09:00' }],
    [{ cycle: '每周', weekdays: ['周五', '周一', '周五'] }, { cycle: '每周', weekdays: ['周一', '周五'] }],
    [{ cycle: '每月', monthDays: ['1', '15'] }, { cycle: '每月', monthDays: ['15号', '1号'] }],
  ]) {
    const f = fixture([model(task(a), task(b)), answer('已停止。')], input)
    const state = await f.run()
    assert.equal(state.capped, true)
    assert.equal(state.execution?.used ?? 0, 0)
    assert.equal(f.events.some(e => e.type === 'tool.call'), false)
  }
  const f = fixture([model(task({}), task({ time: '10:00' }), task({ goal: '散步提醒' })), answer('已创建。')], input)
  const state = await f.run()
  assert.equal(state.execution.used, 3)
  assert.equal(state.execution.writes.length, 3)
  assert.deepEqual(state.toolLog.map(t => t.output.automation.time), ['09:00', '10:00', '09:00'])
})

test('语义复杂度而非字数判定研究额度；普通/深度/定时分别有独立上限',async()=>{
  const {researchTaskProfile}=await import('./research-task-profile.mjs')
  for(const question of ['明天北京天气','设计一份团队周报','翻译以下文本：'+'文字'.repeat(400),'调研新能源行业','告诉我今天的新闻']) {
    const profile=researchTaskProfile({lastUserContent:question})
    assert.equal(profile.deep,false,question.slice(0,30))
    assert.deepEqual([profile.calls,profile.steps,profile.pages,profile.sources],[12,12,3,12])
  }
  for(const question of ['深度调研企业财务','请交叉验证公开资料中的财务数字','竞品对比功能、定价、典型客户','分析工业市场需求下降的原因和风险']) {
    const profile=researchTaskProfile({lastUserContent:question,intentMode:'research'})
    assert.equal(profile.deep,true,question)
    assert.deepEqual([profile.calls,profile.steps,profile.pages,profile.parallel],[64,48,10,5])
    assert.equal(profile.sources,24)
    const scheduled=researchTaskProfile({lastUserContent:question,intentMode:'research'},{scheduled:true})
    assert.deepEqual([scheduled.calls,scheduled.steps,scheduled.pages,scheduled.parallel],[16,14,4,5])
  }
  assert.equal(researchTaskProfile({lastUserContent:'不要联网，深度调研已有主题',intentMode:'research'}).deep,false)
  const profile=researchTaskProfile({lastUserContent:'详细分析范围',intentMode:'research'})
  profile.calls=0
  assert.equal(researchTaskProfile({lastUserContent:'详细分析范围',intentMode:'research'}).calls,12)
})

test('深度实际工具派发可超过旧固定12次/3页，剩余时间、显式覆盖和停止依旧优先',async()=>{
  const state=stateFor({lastUserContent:'深度调研公开财务数据',intentMode:'research'})
  const controller=new AbortController();let remaining=100000
  const ctx={signal:controller.signal,toolRemainingMs:()=>remaining}
  const budget=executionBudget(ctx,state)
  for(let i=0;i<13;i++){
    const r=await budget.run('web_search',{query:'检索'+i},{},async()=>({ok:true,output:{}}))
    assert.equal(r.ok,true)
  }
  for(let i=0;i<10;i++) assert.equal((await budget.run('read_url',{url:'https://public.example/'+i},{},async()=>({ok:true,output:{}}))).ok,true)
  assert.equal(budget.canRun('read_url',{url:'https://public.example/11'}),false)
  assert.equal(budget.snapshot().used,23)
  remaining=44000
  assert.equal(budget.remaining(),0) // leave final synthesis reserve inside every batch
  remaining=0
  assert.equal(budget.remaining(),0)
  remaining=100000
  controller.abort()
  assert.equal(budget.remaining(),0)
  const override=executionBudget({executionLimits:{calls:1,pages:0}},state)
  assert.equal(override.canRun('read_url',{url:'https://public.example/1'}),false)
  assert.equal((await override.run('web_search',{query:'只执行一次'},{},async()=>({ok:true}))).ok,true)
  assert.equal(override.remaining(),0)
})

test('one terminal Exa quota failure blocks new public searches in current and resumed execution without blocking other read tools',async()=>{
 const state=stateFor({lastUserContent:'调研办公软件',activeToolNames:['web_search','calculate']})
 const ctx={isClosed:()=>false}
 let called=0
 const budget=executionBudget(ctx,state)
 const unavailable=async()=>{called++;return {ok:false,output:{code:'SEARCH_PROVIDER_LIMIT',error:'额度受限',searchProvider:'exa_lite'}}}
 await budget.run('web_search',{query:'办公软件'}, {},unavailable)
 assert.equal(budget.canRun('web_search',{query:'另一家公司'}),false)
 const blocked=await budget.run('web_search',{query:'另一家公司'}, {},unavailable)
 assert.equal(blocked.output.code,'SEARCH_PROVIDER_LIMIT');assert.equal(blocked.notExecuted,true);assert.equal(called,1)
 assert.equal(budget.canRun('calculate',{expression:'1+1'}),true)
 const resumed=executionBudget(ctx,{...state,execution:budget.snapshot()})
 assert.equal(resumed.canRun('web_search',{query:'后续补查'}),false)
})
