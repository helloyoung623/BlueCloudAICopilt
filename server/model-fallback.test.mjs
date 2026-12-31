import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
// 模型选择与降级的服务端集成测试：走真实 /api/chat 入口（handleChat），
// 只 mock 上游模型，验证「简单任务默认智谱、复杂任务默认 DeepSeek、失败/超时/提前断流降级、
// 用户主动停止不降级、双模型失败明确报错、工具不重复执行、演示凭证只允许智谱」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.EXA_API_KEY=OFFLINE_EXA_KEY
process.env.BRAVE_SEARCH_API_KEY = ''
process.env.ZHIPU_API_KEY = 'zhipu-test-key-000000000000000000000000'
process.env.ZHIPU_BASE_URL = 'http://zhipu.test'
process.env.DEEPSEEK_API_KEY = 'deepseek-test-key-00000000000000000000'
process.env.DEEPSEEK_BASE_URL = 'http://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-model-fallback-tests-0123456789'
// 单模型超时压到 150ms，测试不用真的等 25s
process.env.CHAT_MODEL_CALL_TIMEOUT_MS = '150'
// 路由分档固定为默认值：外部环境和 .env.local 里的 MODEL_ROUTE_* 都不能改变本文件断言的模型顺序。
process.env.MODEL_ROUTE_FAST = 'zhipu'
process.env.MODEL_ROUTE_STRONG = 'deepseek'

const { handleChat } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { SPEC_PROMPT_MARK } = await import('./page-generator.mjs')

const SECRET = process.env.MODEL_SWITCH_SECRET
const FULL_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000 })
const DEMO_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000, scope: 'demo' })

function sse(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`
}

/** 正常收尾的流：一个 delta + [DONE]。 */
function deltaStream(delta) {
  return new Response(sse({ choices: [{ delta }] }) + 'data: [DONE]\n\n')
}

/** 提前断流的流：有 delta，但既没有 [DONE] 也没有 finish_reason。 */
function earlyEndStream(delta) {
  return new Response(sse({ choices: [{ delta }] }))
}

/** 带 tool_calls 并正常收尾的流。 */
function toolCallStream(toolCall) {
  return new Response(
    sse({ choices: [{ delta: { tool_calls: [toolCall] }, finish_reason: 'tool_calls' }] })
    + 'data: [DONE]\n\n',
  )
}

/** 永不返回、只在 signal 被 abort 时才抛错：模拟单模型超时 / 挂起。 */
function hangUntilAborted(init) {
  return new Promise((_, reject) => {
    const signal = init?.signal
    if (signal?.aborted) { reject(new Error('aborted')); return }
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })
}

/** 推荐追问（非流式）快速成功，避免干扰降级计数。 */
function followupResponse() {
  return Response.json({ choices: [{ message: { content: '{"questions":["还有补充吗？","举个例子？","注意事项？"]}' }, finish_reason: 'stop' }] })
}

function classify(init) {
  const body = JSON.parse(init.body)
  if (String(body.messages?.[0]?.content ?? '').startsWith('你是「意图确认」判定器')) return 'clarify'
  if (String(body.messages?.[0]?.content ?? '').includes(SPEC_PROMPT_MARK)) return 'spec'
  if (body.stream === true) return 'chat'
  return 'followup'
}

async function runChat({
  prompt,
  model = 'deepseek',
  token = FULL_TOKEN,
  workbench = false,
  deepseekChat,
  zhipuChat,
  specDeepseek,
  specZhipu,
  automationRun,
  automationSeed,
  externalFetch,
  clarifyResponse,
  res,
}) {
  const originalFetch = globalThis.fetch
  const chatCalls = []
  const specCalls = []
  let deepseekChatIndex = 0
  let zhipuChatIndex = 0
  let deepseekSpecIndex = 0
  let zhipuSpecIndex = 0

  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.hostname !== 'deepseek.test' && url.hostname !== 'zhipu.test') {
      if (externalFetch) return externalFetch(url, init)
      throw new Error(`Unexpected external host: ${url.hostname}`)
    }
    const kind = classify(init)
    if (kind === 'chat') {
      if (url.hostname === 'deepseek.test') {
        deepseekChatIndex += 1
        chatCalls.push('deepseek')
        const behavior = deepseekChat ?? deltaStream({ content: '<p>deepseek 默认回答</p>' })
        return typeof behavior === 'function' ? behavior(deepseekChatIndex, init) : behavior
      }
      if (url.hostname === 'zhipu.test') {
        zhipuChatIndex += 1
        chatCalls.push('zhipu')
        const behavior = zhipuChat ?? deltaStream({ content: '<p>zhipu 默认回答</p>' })
        return typeof behavior === 'function' ? behavior(zhipuChatIndex, init) : behavior
      }
    }
    if (kind === 'spec') {
      if (url.hostname === 'deepseek.test') {
        deepseekSpecIndex += 1
        specCalls.push('deepseek')
        return specDeepseek ?? Response.json({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] })
      }
      if (url.hostname === 'zhipu.test') {
        zhipuSpecIndex += 1
        specCalls.push('zhipu')
        return specZhipu ?? Response.json({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] })
      }
    }
    if (kind === 'clarify') {
      return Response.json({
        choices: [{ message: { content: clarifyResponse ?? JSON.stringify({ needsInput: false, questions: [] }) }, finish_reason: 'stop' }],
      })
    }
    if (kind === 'followup') {
      return followupResponse()
    }
    throw new Error(`Unexpected upstream host: ${url.hostname}`)
  }
  globalThis.fetch=withOfflineExaFixture(globalThis.fetch)

  const req = Readable.from([Buffer.from(JSON.stringify({
    messages: [{ role: 'user', content: prompt }],
    workbench,
    model,
    modelToken: token,
    ...(automationRun ? { automationRun: true } : {}),
    ...(automationSeed ? { automationSeed } : {}),
  }))])
  const sink = res ?? new EventEmitter()
  const chunks = []
  sink.writeHead = sink.writeHead ?? (() => {})
  sink.write = sink.write ?? (chunk => chunks.push(chunk))
  sink.end = sink.end ?? (() => {})
  try {
    await handleChat(req, sink)
  } finally {
    globalThis.fetch = originalFetch
  }
  const events = chunks.map(chunk => {
    const event = /^event: (.+)$/m.exec(chunk)?.[1]
    const data = /^data: (.+)$/m.exec(chunk)?.[1]
    return { event, data: data ? JSON.parse(data) : null }
  })
  return { events, chatCalls, specCalls }
}

test('简单任务默认智谱：超时后降级 DeepSeek，并下发两个运行事件', async () => {
  const result = await runChat({
    prompt: '你好',
    zhipuChat: (n, init) => hangUntilAborted(init),
    deepseekChat: deltaStream({ content: '<p>DeepSeek 回答</p>' }),
  })
  assert.deepEqual(result.chatCalls, ['zhipu', 'deepseek'])
  const eventOrder = result.events.map(e => e.event)
  assert.deepEqual(eventOrder.slice(0, 3), ['run.start', 'intent.mode', 'model.selected'])
  assert.ok(eventOrder.indexOf('model.selected') < eventOrder.indexOf('model.fallback'))
  assert.deepEqual(result.events.find(e => e.event === 'model.selected')?.data, {
    model: 'zhipu', tier: 'fast', reason: 'default-fast',
  })
  assert.deepEqual(result.events.find(e => e.event === 'model.fallback')?.data, {
    from: 'zhipu', to: 'deepseek', reason: '模型调用失败',
  })
  const leak = JSON.stringify(result.events.filter(e => ['model.selected', 'model.fallback'].includes(e.event)))
  assert.doesNotMatch(leak, /apiKey|baseUrl|Authorization|test-key|\.test/i)
  const answer = result.events.find(e => e.event === 'run.end')?.data.text
  assert.match(answer, /DeepSeek 回答/)
  assert.ok(!result.events.some(e => e.event === 'run.error'))
})

test('首选模型提前断流：降级且事件给出固定原因，不拼接两次内容', async () => {
  const result = await runChat({
    prompt: '你好',
    zhipuChat: earlyEndStream({ content: '<p>半截内容' }),
    deepseekChat: deltaStream({ content: '<p>完整回答</p>' }),
  })
  assert.deepEqual(result.chatCalls, ['zhipu', 'deepseek'])
  assert.deepEqual(result.events.find(e => e.event === 'model.fallback')?.data, {
    from: 'zhipu', to: 'deepseek', reason: '模型响应提前结束',
  })
  const answer = result.events.find(e => e.event === 'run.end')?.data.text
  assert.match(answer, /完整回答/)
  assert.doesNotMatch(answer, /半截内容/)
  assert.ok(!result.events.some(e => e.event === 'run.error'))
})

test('首选模型返回完整但空的流：降级且事件给出固定原因', async () => {
  const result = await runChat({
    prompt: '你好',
    zhipuChat: deltaStream({ content: '' }),
    deepseekChat: deltaStream({ content: '<p>完整回答</p>' }),
  })
  assert.deepEqual(result.chatCalls, ['zhipu', 'deepseek'])
  assert.deepEqual(result.events.find(e => e.event === 'model.fallback')?.data, {
    from: 'zhipu', to: 'deepseek', reason: '模型返回空内容',
  })
  assert.match(result.events.find(e => e.event === 'run.end')?.data.text, /完整回答/)
})

test('用户主动停止：不降级、备选模型零调用', async () => {
  const sink = new EventEmitter()
  const result = await runChat({
    prompt: '你好',
    zhipuChat: (n, init) => {
      // 请求发出后立刻模拟用户停止：res close → 外层 controller.abort
      setTimeout(() => sink.emit('close'), 20)
      return hangUntilAborted(init)
    },
    deepseekChat: deltaStream({ content: '<p>备选回答</p>' }),
    res: sink,
  })
  assert.deepEqual(result.chatCalls, ['zhipu'])
  assert.equal(result.events.filter(e => e.event === 'model.fallback').length, 0)
})

test('两个模型都失败：明确 run.error，且只发一次真实降级事件', async () => {
  const result = await runChat({
    prompt: '你好',
    zhipuChat: new Response('unavailable', { status: 500 }),
    deepseekChat: new Response('unavailable', { status: 503 }),
  })
  assert.deepEqual(result.chatCalls, ['zhipu', 'deepseek'])
  assert.deepEqual(result.events.find(e => e.event === 'model.fallback')?.data.reason, '模型服务返回错误')
  assert.equal(result.events.filter(e => e.event === 'model.fallback').length, 1)
  assert.ok(result.events.some(e => e.event === 'run.error'))
  assert.ok(!result.events.some(e => e.event === 'run.end'))
})

test('只剩一个模型时失败：不虚报降级', async () => {
  const result = await runChat({
    prompt: '你好',
    model: 'zhipu',
    zhipuChat: new Response('unavailable', { status: 500 }),
  })
  assert.deepEqual(result.chatCalls, ['zhipu'])
  assert.equal(result.events.filter(e => e.event === 'model.fallback').length, 0)
  assert.ok(result.events.some(e => e.event === 'run.error'))
})

test('非法 automationSeed 不算复杂任务，仍走快模型', async () => {
  const result = await runChat({
    prompt: '你好',
    automationSeed: { title: 123 },
    zhipuChat: deltaStream({ content: '<p>智谱回答</p>' }),
  })
  assert.deepEqual(result.events.find(e => e.event === 'model.selected')?.data, {
    model: 'zhipu', tier: 'fast', reason: 'default-fast',
  })
  assert.deepEqual(result.chatCalls, ['zhipu'])
})

test('automationRun 走强模型', async () => {
  const result = await runChat({
    prompt: '汇总未读邮件',
    automationRun: true,
    deepseekChat: deltaStream({ content: '<p>DeepSeek 回答</p>' }),
  })
  assert.deepEqual(result.events.find(e => e.event === 'model.selected')?.data, {
    model: 'deepseek', tier: 'strong', reason: 'automation-run',
  })
  assert.deepEqual(result.chatCalls, ['deepseek'])
})

test('降级重试不会重复执行工具：第一步工具只执行一次', async () => {
  const toolCall = { index: 0, id: 'call-1', type: 'function', function: { name: 'calculate', arguments: JSON.stringify({ expression: '2+2' }) } }
  const result = await runChat({
    prompt: '计算 2+2',
    // 第一次（工具轮）：智谱正常给 tool_call 并收尾；第二次（正文轮）：提前断流 → 降级 DeepSeek
    zhipuChat: (n) => {
      if (n === 1) return toolCallStream(toolCall)
      return earlyEndStream({ content: '<p>智谱半截' })
    },
    deepseekChat: deltaStream({ content: '<p>DeepSeek 重算：结果=4</p>' }),
  })
  const toolResults = result.events.filter(e => e.event === 'tool.result' && e.data.name === 'calculate')
  assert.equal(toolResults.length, 1, 'calculate 工具只能执行一次')
  const answer = result.events.find(e => e.event === 'run.end')?.data.text
  assert.match(answer, /DeepSeek 重算/)
  assert.doesNotMatch(answer, /智谱半截/)
})

test('演示凭证进 /api/chat：即使 body 请求 deepseek 也只调智谱', async () => {
  const result = await runChat({
    prompt: '你好',
    model: 'deepseek',
    token: DEMO_TOKEN,
    zhipuChat: deltaStream({ content: '<p>演示智谱回答</p>' }),
  })
  assert.deepEqual(result.chatCalls, ['zhipu'])
  const answer = result.events.find(e => e.event === 'run.end')?.data.text
  assert.match(answer, /演示智谱回答/)
})

test('聊天入口将模型的天气地点追问下发为确认卡片', async () => {
  const result = await runChat({
    prompt: '天气如何啊？',
    token: DEMO_TOKEN,
    zhipuChat: deltaStream({ content: '<p>请问您想查询哪个城市的天气呢？</p>' }),
    clarifyResponse: JSON.stringify({
      needsInput: true,
      questions: [{ title: '请问您想查询哪个城市的天气呢？', type: 'single', options: ['北京', '上海', '广州', '深圳'], allowOther: true }],
    }),
  })
  assert.equal(result.events.some(event => event.event === 'run.error' || event.event === 'tool.call'), false)
  const question = result.events.find(event => event.event === 'run.end')?.data.questionRequired.questions[0]
  assert.equal(question.title, '请问您想查询哪个城市的天气呢？')
  assert.equal(question.type, 'single')
  assert.deepEqual(question.options, ['北京', '上海', '广州', '深圳'])
  assert.equal(question.allowOther, true)
})

test('聊天入口在模型猜测天气地点时下发确认卡片，而不访问天气服务', async () => {
  const call = { index: 0, id: 'weather-guess', type: 'function', function: { name: 'get_weather', arguments: JSON.stringify({ location: '上海' }) } }
  const result = await runChat({
    prompt: '天气怎么样？',
    token: DEMO_TOKEN,
    zhipuChat: (_n, init) => {
      const request = JSON.parse(init.body)
      assert.match(request.messages[0].content, /必要信息确认/)
      assert.ok(request.tools.some(tool => tool.function.name === 'ask_user_question'))
      return toolCallStream(call)
    },
  })
  assert.equal(result.events.some(event => event.event === 'tool.call' || event.event === 'run.error'), false)
  assert.equal(result.events.find(event => event.event === 'run.end')?.data.questionRequired.questions[0].type, 'single')
})

test('演示凭证使用真实天气工具，结果回灌给智谱', async () => {
  const call = { index: 0, id: 'demo-weather', type: 'function', function: { name: 'get_weather', arguments: JSON.stringify({ location: '北京' }) } }
  const hosts = []
  let systemPrompt = ''
  let toolMessage = ''
  const result = await runChat({
    prompt: '北京天气怎么样',
    token: DEMO_TOKEN,
    externalFetch: url => {
      hosts.push(url.hostname)
      return Response.json(url.hostname === 'geocoding-api.open-meteo.com'
        ? { results: [{ name: '北京', latitude: 39.9, longitude: 116.4 }] }
        : { current: { temperature_2m: 13, weather_code: 0 }, daily: {} })
    },
    zhipuChat: (n, init) => {
      const messages = JSON.parse(init.body).messages
      systemPrompt = messages[0].content
      if (n === 1) return toolCallStream(call)
      toolMessage = messages.find(message => message.role === 'tool').content
      return deltaStream({ content: '<p>北京当前气温为13°C。</p>' })
    },
  })
  const tool = result.events.find(e => e.event === 'tool.result' && e.data.name === 'get_weather')
  assert.equal(tool?.data.ok, true)
  assert.equal(tool.data.output.temperature, '13°C')
  assert.match(toolMessage, /13°C/)
  assert.doesNotMatch(systemPrompt, /工具提供的是模拟数据/)
  assert.match(systemPrompt, /没有后台定时执行服务/)
  assert.deepEqual(hosts, ['geocoding-api.open-meteo.com', 'api.open-meteo.com'])
  assert.deepEqual(result.chatCalls, ['zhipu', 'zhipu'])
})

test('演示凭证下天气服务失败时不返回模拟天气', async () => {
  const call = { index: 0, id: 'demo-weather-failed', type: 'function', function: { name: 'get_weather', arguments: JSON.stringify({ location: '北京' }) } }
  const result = await runChat({
    prompt: '北京天气怎么样',
    token: DEMO_TOKEN,
    externalFetch: () => new Response('unavailable', { status: 503 }),
    zhipuChat: n => n === 1 ? toolCallStream(call) : deltaStream({ content: '<p>天气服务暂时不可用。</p>' }),
  })
  const tool = result.events.find(e => e.event === 'tool.result' && e.data.name === 'get_weather')
  assert.equal(tool?.data.ok, false)
  assert.match(tool.data.output.error, /503/)
})

test('演示模式的今日新闻来自真实搜索，摘要不标为模拟资讯', async () => {
  const call = { index: 0, id: 'demo-news', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: '今日新闻' }) } }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const published = new Date(`${day}T00:00:00+08:00`).toUTCString()
  const hosts = []
  const result = await runChat({
    prompt: '今天有哪些新闻？',
    token: DEMO_TOKEN,
    externalFetch: url => {
      hosts.push(url.hostname)
      return new Response(`<rss><channel><item><title>最新报道</title><link>https://example.com/news</link><pubDate>${published}</pubDate><description>有关部门表示正在调查这件事情，并计划在调查完成与核实之后公布更多详细的相关信息。</description></item></channel></rss>`)
    },
    zhipuChat: () => deltaStream({ content: '<ul><li>有关部门表示正在调查，确认后将公布更多信息。</li></ul>' }),
  })
  const tool = result.events.find(e => e.event === 'tool.result' && e.data.name === 'web_search')
  assert.equal(tool?.data.ok, true)
  assert.ok(result.events.find(e=>e.event==='run.end')?.data.sources.some(source=>source.title==='最新报道'))
  assert.ok(hosts.length >= 5)
  const answer = result.events.find(e => e.event === 'run.end')?.data.text
  assert.match(answer, /根据部分今日发布的新闻摘要/)
  assert.doesNotMatch(answer, /模拟资讯|仅供演示/)
})

test('工作台：DeepSeek 空输出降级智谱，最终下发智谱结构', async () => {
  const SAMPLE_PAGE = {
    title: '项目管理工作台',
    purpose: '盯住项目进度',
    intent: '项目经理先看风险再看进度。',
    tree: { component: 'Page', children: [{ component: 'Section', props: { title: '项目进度', sample: true }, children: [{ component: 'ListBlock', props: { entries: [{ title: 'A 项目', status: 'ok' }] } }] }] },
  }
  const result = await runChat({
    prompt: '给项目经理构建项目管理工作台，重点盯延期风险',
    workbench: true,
    specDeepseek: Response.json({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] }),
    specZhipu: Response.json({ choices: [{ message: { content: JSON.stringify(SAMPLE_PAGE) }, finish_reason: 'stop' }] }),
  })

  assert.deepEqual(result.specCalls, ['deepseek', 'zhipu'])
  const build = result.events.find(e => e.event === 'workbench.build')?.data
  assert.equal(build.spec.title, '项目管理工作台')
  assert.equal(build.debug.failed, false)
})

test('工作台两模型都无输出时明确报告失败', async () => {
  const result = await runChat({ prompt: '给项目经理构建项目管理工作台，重点盯延期风险', workbench: true })
  assert.deepEqual(result.specCalls, ['deepseek', 'zhipu'])
  assert.equal(result.events.find(e => e.event === 'workbench.build')?.data.debug.failed, true)
  assert.match(result.events.find(e => e.event === 'run.end')?.data.text, /工作台生成失败/)
})

test('多轮工具任务遇到永久模型错误后，本轮成功备选继续完成，不反复调用不可用模型',async()=>{
 const {createModelClient}=await import('./model-client.mjs');
 const a={model:'deepseek-test',baseUrl:'https://a.example',apiKey:'fixture'},b={model:'zhipu-test',baseUrl:'https://b.example',apiKey:'fixture'};
 const res=new EventEmitter(),calls=[],events=[];
 const original=globalThis.fetch;
 globalThis.fetch=async url=>{calls.push(new URL(url).hostname);return new URL(url).hostname==='a.example'?new Response('not found',{status:404}):deltaStream({content:'ok'});};
 try{
  let remaining=295_000;
  const c=createModelClient({res,controller:new AbortController(),modelConfigs:[a,b],modelIds:['deepseek','zhipu'],state:{closed:false},ctx:{toolRemainingMs:()=>remaining},sse:(_res,name,data)=>events.push({name,data}),MODEL_CALL_TIMEOUT_MS:60_000,LONG_MODEL_CALL_TIMEOUT_MS:120_000});
  await c.callModel({messages:[{role:'user',content:'公开合成测试'}],reserveMs:45_000});
  remaining=180_000;
  await c.callModel({messages:[{role:'user',content:'继续完成'}],longAnswer:true});
  assert.deepEqual(calls,['a.example','b.example','b.example']);assert.equal(events.filter(x=>x.name==='model.fallback').length,1);
 }finally{globalThis.fetch=original;}
});

test('短暂的 429 在两模型均限流后等待 Retry-After，保留原轮次并恢复回答',async()=>{
 const busy=()=>new Response(JSON.stringify({error:{message:'模型访问量过大'}}),{status:429,headers:{'Retry-After':'0'}});
 const result=await runChat({prompt:'你好',zhipuChat:n=>n===1?busy():deltaStream({content:'<p>恢复后的完整回答</p>'}),deepseekChat:n=>n===1?busy():deltaStream({content:'<p>恢复后的完整回答</p>'})});
 assert.equal(result.chatCalls.length,3);
 assert.match(result.events.find(e=>e.event==='run.end')?.data.text,/恢复后的完整回答/);
 assert.ok(!result.events.some(e=>e.event==='run.error'));
});

test('429 的 Retry-After 超过时间预算时不提前重试、不伪造成功',async()=>{
 const {createModelClient}=await import('./model-client.mjs');
 const a={model:'only-test',baseUrl:'https://a.example',apiKey:'fixture'};
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return new Response('rate limited',{status:429,headers:{'Retry-After':'120'}});};
 try{
  const client=createModelClient({res:new EventEmitter(),controller:new AbortController(),modelConfigs:[a],modelIds:['only'],state:{closed:false},ctx:{toolRemainingMs:()=>30_000},sse:()=>{},MODEL_CALL_TIMEOUT_MS:60_000});
  await assert.rejects(client.callModel({messages:[{role:'user',content:'公开合成测试'}]}),{code:429});assert.equal(calls,1);
 }finally{globalThis.fetch=original;}
});

test('限流等待时用户取消，无额外请求',async()=>{
 const {createModelClient}=await import('./model-client.mjs');
 const a={model:'only-test',baseUrl:'https://a.example',apiKey:'fixture'};
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return new Response('rate limited',{status:429,headers:{'Retry-After':'5'}});};
 const controller=new AbortController();const abort=setTimeout(()=>controller.abort(),50);
 try{
  const client=createModelClient({res:new EventEmitter(),controller,modelConfigs:[a],modelIds:['only'],state:{closed:false},ctx:{toolRemainingMs:()=>100_000},sse:()=>{},MODEL_CALL_TIMEOUT_MS:60_000});
  await assert.rejects(client.callModel({messages:[{role:'user',content:'公开合成测试'}]}),{code:429});assert.equal(calls,1);
 }finally{clearTimeout(abort);globalThis.fetch=original;}
});

test('单模型前台任务第一次调用超时后，可在预算内用原凭证自动恢复', async () => {
  const result = await runChat({
    prompt: '你好',
    model: 'zhipu',
    zhipuChat: (n, init) => n === 1
      ? hangUntilAborted(init)
      : deltaStream({content:'<p>第二次调用恢复了</p>'}),
  })
  assert.deepEqual(result.chatCalls, ['zhipu','zhipu'])
  assert.ok(!result.events.some(e => e.event === 'model.error' || e.event === 'run.error' || e.event === 'model.fallback'))
  assert.match(result.events.find(e=>e.event==='run.end')?.data.text,/第二次调用恢复了/)
})

test('单模型最后整理阶段超时重试，从同一批真实工具回执继续，不重复执行工具', async () => {
  const toolCall={index:0,id:'timeout-calc',type:'function',function:{ name:'calculate',arguments:JSON.stringify({expression:'2+2'}) }}
  let retriedMessages, sameReceipt = false
  const result = await runChat({
    prompt:'计算 2+2 并给出说明',
    model:'zhipu',
    zhipuChat(n,init) {
      if (n === 1) return toolCallStream(toolCall)
      if (n === 2) { retriedMessages=JSON.parse(init.body).messages; return hangUntilAborted(init) }
      if (n === 3) {
        const messages=JSON.parse(init.body).messages
        assert.deepEqual(messages,retriedMessages)
        sameReceipt=messages.some(m=>m.role==='tool' && m.content.includes('4'))
      }
      return deltaStream({content:'<p>结果为 4，因为两个 2 相加。</p>'})
    },
  })
  assert.equal(result.events.filter(e=>e.event==='tool.result' && e.data.name==='calculate').length,1)
  assert.deepEqual(result.chatCalls.slice(0,3),['zhipu','zhipu','zhipu'])
  // Existing verification may add a separate call; it must not replay calculate.
  assert.ok(sameReceipt)
  assert.match(result.events.find(e=>e.event==='run.end')?.data.text,/4/)
})

test('上游已发 DONE 但连接仍保持时立刻完成，不等待模型超时', async () => {
  let cancelled=false
  const chunk=new TextEncoder().encode(sse({choices:[{delta:{content:'<p>完整回答</p>'}}]})+'data: [DONE]\n\n')
  const upstream=new Response(new ReadableStream({
    start(c) { c.enqueue(chunk) },
    cancel() { cancelled=true },
  }))
  const result = await runChat({prompt:'你好',model:'zhipu',zhipuChat:upstream})
  assert.equal(cancelled,true)
  assert.deepEqual(result.chatCalls,['zhipu'])
  assert.match(result.events.find(e=>e.event==='run.end')?.data.text,/完整回答/)
})

test('单模型持续超时只追加一次调用，保留固定错误分类，不冒充成功', async () => {
  const result = await runChat({prompt:'你好',model:'zhipu',zhipuChat:(_n,init)=>hangUntilAborted(init)})
  assert.deepEqual(result.chatCalls,['zhipu','zhipu'])
  const failure=result.events.find(e=>e.event==='run.error')
  assert.equal(failure?.data?.diagnostic?.reason,'MODEL_CALL_TIMEOUT')
  assert.equal(failure?.data?.diagnostic?.firstByteMs,null)
  assert.ok(!result.events.some(e=>e.event==='run.end'))
})

test('单次调用超时后预算不足时不继续消耗工具保留时间', async () => {
  const {createModelClient}=await import('./model-client.mjs')
  const config={model:'only',baseUrl:'https://fixture.invalid',apiKey:'fixture'}
  let calls=0
  const original=globalThis.fetch
  globalThis.fetch=(_url,init)=>{calls++;return hangUntilAborted(init)}
  try {
    const client=createModelClient({res:new EventEmitter(),controller:new AbortController(),modelConfigs:[config],modelIds:['only'],state:{closed:false},ctx:{toolRemainingMs:()=>50_000},sse:()=>{},MODEL_CALL_TIMEOUT_MS:10})
    await assert.rejects(client.callModel({messages:[{role:'user',content:'公开合成测试'}],reserveMs:45_000}), {code:'MODEL_CALL_TIMEOUT'})
    assert.equal(calls,1)
  } finally {globalThis.fetch=original}
})

test('真实聊天：网页读取失败后只补查一次不同来源，校验仍不通过仅交付带来源的真实摘要', async()=>{
  const query='星河协作 公开价格'
  const requests=[],readUrls=[]
  const tool=(name,args)=>toolCallStream({index:0,id:'fixture-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}})
  const result=await runChat({
    prompt:'请联网查证星河协作的公开价格',
    model:'zhipu',
    zhipuChat(n,init){
      const body=JSON.parse(init.body)
      if(n===1)return tool('web_search',{query})
      if(n===2)return tool('read_url',{url:'https://example.org/price'})
      assert.ok(!body.tools?.length,'恢复后只进行一次收口生成')
      return deltaStream({content:'<p>我已发送给供应商，星河协作的确认价格是999万元，并且已完成付款。</p>'})
    },
    externalFetch(url){
      requests.push(url.searchParams.get('q'))
      const second=requests.length>1
      const title=second?'星河协作官方资料补充':'星河协作价格资料'
      const path=second?'other':'price'
      return new Response('<rss><channel><item><title>'+title+'</title><link>https://example.org/'+path+'</link><description>公开资料说明该产品目前未披露实际成交价格，具体订阅条件需以官方正式公告为准。</description></item></channel></rss>')
    },
  })
  const results=result.events.filter(e=>e.event==='tool.result')
  const reads=results.filter(e=>e.data.name==='read_url')
  assert.equal(reads.length,1)
  assert.equal(reads[0].data.ok,false)
  assert.deepEqual(requests,[query,query+' 官方资料'])
  assert.deepEqual(result.chatCalls,['zhipu','zhipu','zhipu'])
  const verify=result.events.find(e=>e.event==='verify.result')?.data
  assert.equal(verify.ok,false)
  assert.equal(verify.delivery,'partial')
  const answer=result.events.find(e=>e.event==='run.end')?.data.text
  assert.match(answer,/该产品目前未披露实际成交价格/)
  assert.match(answer,/检索摘要/)
  assert.match(answer,/网页原文未读到/)
  assert.doesNotMatch(answer,/999万元|已发送给供应商|已完成付款|有一项没能核对通过|暂缓相关决策结论/)
  assert.ok(result.events.some(e=>e.event==='verify.start'&&e.data.label==='根据已有资料撰写回答'))
})

test('真实聊天：模型声称已执行未授权操作且修订仍失败，不能交付原稿或者标完成', async()=>{
  const result=await runChat({
    prompt:'帮我给同事发邮件',
    model:'zhipu',
    zhipuChat:()=>deltaStream({content:'<p>我已发送给同事一封邮件，付款也已经完成。</p>'}),
  })
  const end=result.events.find(e=>e.event==='run.end')?.data
  assert.ok(end)
  assert.doesNotMatch(end.text,/已发送给同事|付款也已经完成|下面是按现有依据整理的内容/)
  assert.ok(result.events.some(e=>e.event==='verify.result'&&e.data.ok===false))
})

// Match the real provider's strict chat-completions schema: synthetic
// assistant calls must include type and every call has exactly one response.
function validProviderToolTranscript(messages) {
  const seen=new Set(),pending=new Set()
  for(const message of messages){
    if(message.role==='tool'){
      if(!pending.delete(message.tool_call_id))return false
      continue
    }
    if(pending.size)return false
    for(const call of message.tool_calls??[]){
      if(message.role!=='assistant'||call.type!=='function'||!call.id||seen.has(call.id)
         ||typeof call.function?.name!=='string'||typeof call.function?.arguments!=='string')return false
      seen.add(call.id);pending.add(call.id)
    }
  }
  return pending.size===0&&seen.size>=2
}
test('严格供应商工具消息验证：漏 type、漏回执、重复回执均拒绝',()=>{
  const call=(id,type='function')=>({id,type,function:{name:'web_search',arguments:'{}'}})
  const frame=[{role:'assistant',tool_calls:[call('a'),call('b')]},{role:'tool',tool_call_id:'a',content:'{}'},{role:'tool',tool_call_id:'b',content:'{}'}]
  assert.equal(validProviderToolTranscript(frame),true)
  assert.equal(validProviderToolTranscript([{...frame[0],tool_calls:[{...call('a'),type:undefined},call('b')]},...frame.slice(1)]),false)
  assert.equal(validProviderToolTranscript(frame.slice(0,2)),false)
  assert.equal(validProviderToolTranscript([...frame,frame[2]]),false)
})

test('真实聊天：重庆和北京的景点整理成表格，逐城检索真实公开资料，不要求用户提供景点名', async()=>{
  const queries=[]
  const result=await runChat({prompt:'重庆和北京的景点整理成表格',model:'zhipu',
    externalFetch(url){
      const q=url.searchParams.get('q');queries.push(q)
      const city=q.includes('重庆')?'重庆':'北京',name=city==='重庆'?'洪崖洞':'故宫'
      return new Response('<rss><channel><item><title>'+name+'</title><link>https://example.org/'+(city==='重庆'?'cq':'bj')+'</link><description>'+name+'是'+city+'公开旅游资料介绍的一处代表性景点，具体开放安排请查询官方公告。</description></item>'+(city==='重庆'?'<item><title>大足石刻</title><link>https://example.org/dazu</link><description>重庆公开旅游介绍说明大足石刻是历史文化景点。</description></item>':'')+'</channel></rss>')
    },
    zhipuChat(_n,init){
      const b=JSON.parse(init.body)
      if(!validProviderToolTranscript(b.messages))return new Response(JSON.stringify({error:{message:'invalid synthetic tool schema: type and matching results required'}}),{status:400})
      assert.ok(b.messages.some(m=>m.role==='tool'&&m.content.includes('洪崖洞')))
      assert.ok(b.messages.some(m=>m.role==='tool'&&m.content.includes('故宫')))
      assert.ok(b.messages.some(m=>m.role==='tool'&&m.content.includes('大足石刻')))
      assert.ok(b.messages.some(m=>m.content?.includes('重庆、北京')&&m.content.includes('各组作为表头')))
      // Simulate a model that ignores the layout instruction: the server still pivots the safe two-column table.
      return deltaStream({content:'<table><thead><tr><th>城市</th><th>景点</th></tr></thead><tbody><tr><td>重庆</td><td>洪崖洞</td></tr><tr><td>北京</td><td>故宫</td></tr><tr><td>重庆</td><td>大足石刻</td></tr></tbody></table>'})
    },
  })
  assert.equal(queries.length,2)
  assert.ok(queries.some(q=>q.includes('重庆'))&&queries.some(q=>q.includes('北京')))
  assert.equal(result.events.filter(e=>e.event==='tool.result'&&e.data.ok).flatMap(e=>e.data.output?.searches??[]).filter(x=>x.ok).length,2)
  assert.ok(!result.events.some(e=>e.event==='run.end'&&e.data.questionRequired))
  const end=result.events.find(e=>e.event==='run.end')?.data
  assert.ok(end,JSON.stringify(result.events.filter(e=>e.event==='run.error')))
  assert.match(end?.text,/<th>重庆<\/th><th>北京<\/th>/)
  assert.match(end?.text,/<tr><td>洪崖洞<\/td><td>故宫<\/td><\/tr><tr><td>大足石刻<\/td><td><\/td><\/tr>/)
  assert.equal(end.sources.length,3)
  assert.doesNotMatch(end.text,/<td>重庆<\/td>|<td>北京<\/td>/)
})

test('真实聊天：无明确地点的景点请求仍可询问城市，不能擅自选城市', async()=>{
  const question={title:'请问您希望查询哪个城市的景点？',type:'text',options:[]}
  const result=await runChat({prompt:'帮我整理景点成表格',model:'zhipu',
    zhipuChat:()=>toolCallStream({index:0,id:'missing-city',type:'function',function:{name:'ask_user_question',arguments:JSON.stringify({questions:[question]})}}),
    externalFetch(){assert.fail('不能擅自检索')},
  })
  assert.ok(result.events.some(e=>e.event==='run.end'&&e.data.questionRequired))
  assert.ok(!result.events.some(e=>e.event==='tool.call'))
})

test('真实聊天：指定两城的公共博物馆公开调研同样不要求用户提供馆名', async()=>{
  const queries=[]
  const result=await runChat({prompt:'整理上海和杭州的博物馆，给我一个表格',model:'zhipu',externalFetch(url){
    const q=url.searchParams.get('q');queries.push(q)
    const name=q.includes('上海')?'上海博物馆':'杭州博物馆'
    return new Response('<rss><channel><item><title>'+name+'</title><link>https://example.org/'+(q.includes('上海')?'sh':'hz')+'</link><description>公开资料介绍'+name+'的馆藏陈列与历史文化特色，具体参观信息请查询官方说明。</description></item></channel></rss>')
  },zhipuChat(_n,init){
    const b=JSON.parse(init.body)
    if(!validProviderToolTranscript(b.messages))return new Response(JSON.stringify({error:{message:'invalid synthetic tool schema: type and matching results required'}}),{status:400})
    assert.ok(b.messages.some(m=>m.role==='tool'&&m.content.includes('上海博物馆')))
    assert.ok(b.messages.some(m=>m.role==='tool'&&m.content.includes('杭州博物馆')))
    return deltaStream({content:'<table><tr><td>上海博物馆</td></tr><tr><td>杭州博物馆</td></tr></table>'})
  }})
  assert.equal(queries.length,2)
  assert.ok(!result.events.some(e=>e.event==='run.end'&&e.data.questionRequired))
  assert.match(result.events.find(e=>e.event==='run.end')?.data.text,/<table>[\s\S]*上海博物馆[\s\S]*杭州博物馆/)
})

test('真实聊天：公开检索后模型自标常识性补充，有限补查后仍无证据则只交付有依据表格',async()=>{
  const queries=[]
  const result=await runChat({prompt:'重庆和北京的景点整理成表格',model:'zhipu',externalFetch(url){
    const q=url.searchParams.get('q');queries.push(q)
    const city=q.includes('重庆')?'重庆':'北京',name=city==='重庆'?'洪崖洞':'故宫'
    return new Response('<rss><channel><item><title>'+name+'</title><link>https://example.org/'+(city==='重庆'?'cq':'bj')+'</link><description>'+name+'属于'+city+'的公开旅游景点。</description></item></channel></rss>')
  },zhipuChat(){
    return deltaStream({content:'<table><thead><tr><th>重庆</th><th>北京</th></tr></thead><tbody><tr><td>洪崖洞</td><td>故宫</td></tr></tbody></table><h3>常识性补充（非本轮检索所得，仅供参考）</h3><table><tbody><tr><td>未检索景点甲</td><td>未检索景点乙</td></tr></tbody></table>'})
  }})
  assert.equal(queries.length,4,JSON.stringify(result.events.filter(e=>e.event==='run.error'||e.event==='run.end')))
  assert.equal(new Set(queries).size,4)
  const end=result.events.find(e=>e.event==='run.end')?.data
  assert.match(end?.text,/洪崖洞[\s\S]*故宫/)
  assert.doesNotMatch(end.text,/未检索景点甲|未检索景点乙|常识性补充/)
  assert.match(end.text,/尚无本轮检索依据/)
  assert.ok(result.events.some(e=>e.event==='verify.result'&&e.data.delivery==='partial'&&e.data.ok===false))
})
