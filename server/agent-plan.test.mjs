import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.ZHIPU_API_KEY = 'test-key-for-local-agent-tests'
process.env.ZHIPU_BASE_URL = 'http://localhost:9876'
const { handleChat } = await import('./index.mjs')

function modelStream(delta) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
}

async function runChat({ prompt, firstDelta, answer, workbench = false }) {
  const originalFetch = globalThis.fetch
  let modelCalls = 0
  globalThis.fetch = async (input, options) => {
    const url = new URL(input)
    if (url.hostname === 'localhost') {
      const body = JSON.parse(options.body)
      if (!body.stream) {
        return Response.json({ choices: [{ message: { content: '{"questions":["还需要查看哪些细节？","还有什么需要注意？","帮我整理一份清单？"]}' } }] })
      }
      modelCalls++
      return modelStream(modelCalls === 1 ? firstDelta : { content: answer })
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
    throw new Error(`Unexpected request: ${url.hostname}`)
  }
  const req = Readable.from([Buffer.from(JSON.stringify({ messages: [{ role: 'user', content: prompt }], workbench }))])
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
