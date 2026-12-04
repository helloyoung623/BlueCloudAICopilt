import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.ZHIPU_API_KEY = 'test-key-for-local-agent-tests'
process.env.ZHIPU_BASE_URL = 'http://localhost:9876'
// 模型开关上线后 /api/chat 必须带解锁凭证；这批用例只关心执行过程，统一用测试密码签一个
process.env.MODEL_SWITCH_PASSWORD = '123456'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-local-agent-tests'
const { handleChat } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')

const MODEL_TOKEN = issueModelToken({ secret: process.env.MODEL_SWITCH_SECRET, ttlMs: 60 * 60 * 1000 })

function modelStream(delta) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
}

async function runChat({ prompt, firstDelta, answer, checkedAnswer = answer, workbench = false, news = false, reviewFails = false, reviewEmptyOnce = false, capture = null }) {
  const originalFetch = globalThis.fetch
  let modelCalls = 0
  globalThis.fetch = async (input, options) => {
    const url = new URL(input)
    if (url.hostname === 'localhost') {
      const body = JSON.parse(options.body)
      if (!body.stream) {
        return Response.json({ choices: [{ message: { content: '{"questions":["还需要查看哪些细节？","还有什么需要注意？","帮我整理一份清单？"]}' } }] })
      }
      capture?.push(body)
      modelCalls++
      if (news === true && modelCalls === 2) {
        const toolMessage = body.messages.find(message => message.role === 'tool')
        assert.match(toolMessage?.content ?? '', /官员表示正在调查/)
      }
      if (news === true && modelCalls === 3) {
        assert.equal(body.max_tokens, 2048)
        const review = JSON.parse(body.messages[1].content)
        assert.match(review.draft, /某国官员/)
        assert.match(review.sources[0].snippet, /官员表示正在调查/)
      }
      if (reviewFails && modelCalls >= 3) return new Response('unavailable', { status: 503 })
      const content = modelCalls >= 3 ? (reviewEmptyOnce && modelCalls === 3 ? '' : checkedAnswer) : answer
      return modelStream(modelCalls === 1 ? firstDelta : { content })
    }
    if (url.hostname === 'geocoding-api.open-meteo.com') {
      return Response.json({ results: [{ name: '北京', latitude: 39.9, longitude: 116.4 }] })
    }
    if (url.hostname === 'api.open-meteo.com') {
      return Response.json({
        current: { temperature_2m: 8.4, apparent_temperature: 7, relative_humidity_2m: 40, wind_speed_10m: 5, weather_code: 0 },
        daily: { temperature_2m_max: [8.4], temperature_2m_min: [-1.4] },
      })
    }
    if (news && ['feeds.bbci.co.uk', 'www.theguardian.com'].includes(url.hostname)) {
      if (news === 'unavailable') return new Response('unavailable', { status: 503 })
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
      const published = new Date(`${day}T00:00:00+08:00`).toUTCString()
      return new Response(`<rss><channel>
        <item><title>39年前的今天，发生了件大事</title><link>https://example.com/old</link><pubDate>${published}</pubDate><description>这篇历史文章介绍多年前发生的事情，包含足够长的内容用于测试。</description></item>
        <item><title>某国官员回应传闻</title><link>https://example.com/story</link><pubDate>${published}</pubDate><description>官员表示正在调查有关传闻，并将在核实之后公布调查结果，目前没有提供进一步细节。</description></item>
      </channel></rss>`)
    }
    throw new Error(`Unexpected request: ${url.hostname}`)
  }
  const req = Readable.from([Buffer.from(JSON.stringify({ messages: [{ role: 'user', content: prompt }], workbench, model: 'zhipu', modelToken: MODEL_TOKEN }))])
  const res = new EventEmitter()
  const chunks = []
  res.writeHead = () => {}
  res.write = chunk => chunks.push(chunk)
  res.end = () => {}
  try {
    await handleChat(req, res)
  } finally {
    globalThis.fetch = originalFetch
  }
  return chunks.map(chunk => {
    const event = /^event: (.+)$/m.exec(chunk)?.[1]
    const data = /^data: (.+)$/m.exec(chunk)?.[1]
    return { event, data: data ? JSON.parse(data) : null }
  })
}

const toolCall = (index, name, args) => ({
  index,
  id: `call-${index}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

test('执行过程只显示真实天气调用，不采信模型添加的计划', async () => {
  const events = await runChat({
    prompt: '明天北京天气怎么样？',
    firstDelta: {
      content: '{"title":"天气与出行","summary":"正在查询天气并发送出行建议","intent_collection":[{"type":"execute","text":"发送出行建议","status":"done"}]}',
      tool_calls: [toolCall(0, 'get_weather', { location: '北京', days: 2 })],
    },
    answer: '<p>北京气温为8.4°C。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.deepEqual(plan.intents, [{ type: 'read', text: '获取北京未来2天天气', status: 'running' }])
  assert.deepEqual(plan.slots, [0])
  assert.equal(plan.title, '天气查询')
  assert.ok(!JSON.stringify(plan).includes('出行'))
  assert.ok(events.some(event => event.event === 'tool.result' && event.data.ok))
  assert.ok(events.some(event => event.event === 'verify.result'))
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('多个真实工具调用都有对应步骤，不额外推断分析动作', async () => {
  const events = await runChat({
    prompt: '现在几点，2+2的结果怎么样？',
    firstDelta: {
      tool_calls: [
        toolCall(0, 'get_current_time', { timezone: 'Asia/Shanghai' }),
        toolCall(1, 'calculate', { expression: '2+2' }),
      ],
    },
    answer: '<p>当前时间已查询，计算结果为4。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.deepEqual(plan.intents.map(intent => intent.text), ['获取当前日期与时间', '计算 2+2'])
  assert.deepEqual(plan.slots, [0, 1])
  assert.deepEqual(events.filter(event => event.event === 'tool.call').map(event => event.data.name), ['get_current_time', 'calculate'])
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('用户明确要求建议时，仍正常回答但不虚构执行步骤', async () => {
  const events = await runChat({
    prompt: '北京天气怎么样，适合出行吗？',
    firstDelta: { tool_calls: [toolCall(0, 'get_weather', { location: '北京' })] },
    answer: '<p>北京气温为8.4°C，天气晴朗，适合出行。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.deepEqual(plan.intents.map(intent => intent.text), ['获取北京天气'])
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.ok(answer.includes('适合出行'))
})

test('普通回答不显示工具执行步骤', async () => {
  const events = await runChat({
    prompt: '什么是自动化？',
    firstDelta: { content: '<p>自动化是让系统按照设定规则执行任务。</p>' },
    answer: '',
  })
  assert.ok(!events.some(event => event.event === 'plan.summary' || event.event === 'tool.call'))
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('模型把工具调用写成正文时，补执行的工具仍显示真实步骤', async () => {
  const events = await runChat({
    prompt: '计算 2+2 等于多少？',
    firstDelta: { content: 'calculate {"expression":"2+2"}' },
    answer: '<p>计算结果为4。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.deepEqual(plan.intents.map(intent => intent.text), ['计算 2+2'])
  assert.ok(events.some(event => event.event === 'tool.result' && event.data.ok))
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('自动化条件不齐时，不把核对条件写成已配置任务', async () => {
  const events = await runChat({
    prompt: '每天帮我汇总邮件',
    firstDelta: {
      tool_calls: [toolCall(0, 'create_automation', { goal: '汇总邮件', cycle: '每天' })],
    },
    answer: '<p>希望每天几点执行？给我一个具体时刻。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  const result = events.find(event => event.event === 'tool.result')?.data
  assert.equal(plan.text, '正在核对自动化任务条件')
  assert.equal(result.label, '核对任务条件')
  assert.equal(result.output.created, false)
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('工作台工具保留真实步骤并输出工作台结构', async () => {
  const events = await runChat({
    prompt: '构建项目管理工作台',
    workbench: true,
    firstDelta: {
      tool_calls: [toolCall(0, 'create_workbench', {
        name: '项目管理工作台',
        purpose: '了解项目进展',
        modules: [{ title: '项目概览', items: ['项目名称', '负责人'] }],
      })],
    },
    answer: '<p>工作台展示项目概览，帮助了解项目进展。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.equal(plan.title, '工作台构建')
  assert.deepEqual(plan.intents, [{ type: 'generate', text: '构建工作台「项目管理工作台」', status: 'running' }])
  assert.equal(events.find(event => event.event === 'workbench.build')?.data.workbench.name, '项目管理工作台')
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('今日新闻基于新闻摘要生成总结，而不是用标题列表替换回答', async () => {
  const events = await runChat({
    prompt: '今天发生了哪些大事？',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今天发生的大事' })] },
    answer: '<p>某国官员称，调查已经结束。</p>',
    checkedAnswer: '<p>以下是今天发生的一些重要事件：</p><p>某国官员称，相关传闻正在调查中，核实后将公布结果。[新闻来源](https://example.com/story)</p>',
    news: true,
  })
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.match(answer, /相关传闻正在调查中/)
  assert.match(answer, /报道发布时间不一定是事件发生时间/)
  assert.doesNotMatch(answer, /39年前|仅凭标题|今天发生的一些重要事件|新闻来源/)
  assert.ok(events.some(event => event.event === 'verify.start'))
})

test('新闻总结校对失败或结果为空时，不返回未经校对的回答', async () => {
  for (const options of [{ reviewFails: true }, { checkedAnswer: '' }, { checkedAnswer: '<ul><li>这是一段没有结束的新闻' }]) {
    const events = await runChat({
      prompt: '今天有哪些新闻？',
      firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今日新闻' })] },
      answer: '<p>某国官员称，调查已经结束。</p>',
      news: true,
      ...options,
    })

    const output = events.find(event => event.event === 'run.end')?.data.text ?? ''
    assert.doesNotMatch(output, /调查已经结束/)
    if (options.reviewFails) assert.ok(events.some(event => event.event === 'run.error'))
    else assert.match(output, /无法可靠生成总结/)
  }
})

test('新闻总结校对首次返回空内容时重新尝试', async () => {
  const events = await runChat({
    prompt: '今天有哪些新闻？',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今日新闻' })] },
    answer: '<p>某国官员称，调查已经结束。</p>',
    checkedAnswer: '<p>某国官员称，相关传闻正在调查中。</p>',
    news: true,
    reviewEmptyOnce: true,
  })
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.match(answer, /相关传闻正在调查中/)
  assert.doesNotMatch(answer, /调查已经结束/)
})

test('今日新闻模型没有调用工具时补做真实搜索，不冒充实时消息', async () => {
  const events = await runChat({
    prompt: '今天有哪些新闻？',
    firstDelta: { content: '<p>今天发生了一件重要的事。</p>' },
    answer: '<p>某国官员称，相关传闻正在调查中，核实后将公布结果。</p>',
    news: true,
  })
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.ok(events.some(event => event.event === 'tool.call' && event.data.name === 'web_search'))
  assert.ok(events.some(event => event.event === 'tool.result' && event.data.ok))
  assert.match(answer, /相关传闻正在调查中/)
  assert.doesNotMatch(answer, /今天发生了一件重要的事/)
})

test('今日新闻提问有错别字时仍使用真实头条', async () => {
  const events = await runChat({
    prompt: '今天发生了那些大事',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今天发生的大事' })] },
    answer: '<p>某国官员称，相关传闻正在调查中，核实后将公布结果。</p>',
    news: true,
  })
  const result = events.find(event => event.event === 'tool.result')?.data
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.equal(result.ok, true)
  assert.match(answer, /相关传闻正在调查中/)
  assert.doesNotMatch(answer, /无法找到|39年前/)
})

test('新闻摘要不可用时不伪造总结', async () => {
  const events = await runChat({
    prompt: '今天有哪些新闻？',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今日新闻' })] },
    answer: '<p>虚构的新闻内容。</p>',
    news: 'unavailable',
  })
  const result = events.find(event => event.event === 'tool.result')?.data
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.equal(result.ok, false)
  assert.match(answer, /无法获取足够的今日新闻内容/)
  assert.doesNotMatch(answer, /虚构的新闻内容/)
})

test('用户原话是工作台意图时，不点开关也进工作台流程', async () => {
  const bodies = []
  const events = await runChat({
    prompt: '帮我生成一个项目管理工作台',
    firstDelta: {
      tool_calls: [toolCall(0, 'create_workbench', {
        name: '项目管理工作台',
        purpose: '盯住项目进度与风险',
        modules: [
          { title: '项目概览', items: ['进行中项目', '已完成项目'] },
          { title: '风险预警', items: ['延期任务', '阻塞问题'] },
          { title: '本周进度', items: ['完成率', '本周新增'] },
        ],
      })],
    },
    answer: '<p>这个工作台用来盯项目进度，包含项目概览、风险预警与本周进度。</p>',
    capture: bodies,
  })
  const mode = events.find(event => event.event === 'intent.mode')?.data
  assert.equal(mode.mode, 'workbench')
  // 工作台轮次只挂 create_workbench：把「搭建工作台」答成定时任务是历史坑
  assert.deepEqual(bodies[0].tools.map(tool => tool.function.name), ['create_workbench'])
  assert.match(bodies[0].messages[0].content, /本轮是「构建工作台」/)
  assert.ok(events.some(event => event.event === 'workbench.build'))
})

test('纯名词提问不触发工作台轮次', async () => {
  const bodies = []
  const events = await runChat({
    prompt: '工作台是什么',
    firstDelta: { content: '' },
    answer: '<p>工作台是集中查看关键指标的页面。</p>',
    capture: bodies,
  })
  assert.equal(events.find(event => event.event === 'intent.mode')?.data.mode, 'chat')
  assert.ok(bodies[0].tools.length > 1)
  assert.ok(!events.some(event => event.event === 'workbench.build'))
})
