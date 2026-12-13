// 报告轮次的「模型降级 vs 报告预留」集成测试（handleChat 级别）。
//
// 背景（2026-12-13 第二轮排查）：agent-graph 只在进入节点时算一次单次调用截止时间，
// 而 index.mjs 的 withModelFallback 会把同一个 timeoutMs 用在每个候选模型上。
// 于是「搜索 6s + 两个模型各 25s」= 56s，报告阶段的预算被换模型重复消费，报告整理被跳过。
//
// 这里不依赖真实模型速度：用假上游 + 按比例缩小的时间参数，确定性复现同一条路径。
// 「切换模型不能重复消费已预留给报告阶段的预算」是端到端断言 —— 只看最终事件、报告整理
// 是否真的发生、文件是否生成、第二个模型这次调用实际被限制在多长时间内。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

// 时间参数必须在 import index.mjs 之前设置：预算是模块加载时读取的。
process.env.ZHIPU_API_KEY = 'zhipu-budget-test-key-0000000000000000'
process.env.ZHIPU_BASE_URL = 'http://zhipu.test'
process.env.DEEPSEEK_API_KEY = 'deepseek-budget-test-key-000000000000'
process.env.DEEPSEEK_BASE_URL = 'http://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-report-budget-tests-0123456789'
process.env.BRAVE_SEARCH_API_KEY = ''
delete process.env.SEARCH_API_KEY
// 单次模型调用上限 1600ms（线上 25s 的等比缩小）。
process.env.CHAT_MODEL_CALL_TIMEOUT_MS = '1600'
// 整轮 4s，其中 1.2s 固定留给报告整理与渲染（线上 55s / 22s 的等比缩小）。
process.env.REPORT_TURN_BUDGET_MS = '4000'
process.env.REPORT_RESERVE_MS = '1200'
// 预算不足时不再开新一轮检索/草稿的门槛（线上 5s）。
process.env.REPORT_MIN_AGENT_MS = '500'
// 报告整理至少要拿到的时间（线上 9s）。
process.env.REPORT_MIN_MODEL_MS = '800'
// 决定「能不能再强制补一次搜索」时，搜索至少要占到的时间。
process.env.REPORT_FORCED_SEARCH_MS = '1500'

const { handleChat } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { REPORT_PROMPT_MARK } = await import('./report-build.mjs')

const SECRET = process.env.MODEL_SWITCH_SECRET
const FULL_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000 })
const DEMO_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000, scope: 'demo' })

const BUDGET_MS = Number(process.env.REPORT_TURN_BUDGET_MS)
const RESERVE_MS = Number(process.env.REPORT_RESERVE_MS)
const MODEL_TIMEOUT_MS = Number(process.env.CHAT_MODEL_CALL_TIMEOUT_MS)

const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms))
const sseLine = obj => `data: ${JSON.stringify(obj)}\n\n`

const RSS = `<rss><channel>
  <item><title>新能源行业上半年装机量同比增长</title><link>https://example.com/energy</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>新能源行业上半年装机量同比增长，行业整体保持扩张态势，装机结构继续向风电光伏倾斜。</description></item>
  <item><title>行业协会发布新能源年度运行数据</title><link>https://example.com/data</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>行业协会发布新能源年度运行数据，装机与发电量均较上年有所提升。</description></item>
</channel></rss>`

const SAMPLE_REPORT = {
  title: '新能源行业调研报告',
  summary: '新能源行业上半年装机量同比增长。',
  sections: [{ heading: '行业现状', points: [{ text: '新能源行业上半年装机量同比增长', sources: [1] }] }],
  limitations: ['只有标题与摘要，未读取正文'],
}

const DRAFT_TEXT = '<p>新能源行业上半年装机量同比增长，装机结构继续向风电光伏倾斜。</p>'

const toolCallFrame = (id, name, args) => sseLine({
  choices: [{
    delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    finish_reason: 'tool_calls',
  }],
}) + 'data: [DONE]\n\n'

const textFrame = text => sseLine({
  choices: [{ delta: { content: text }, finish_reason: 'stop' }],
}) + 'data: [DONE]\n\n'

/**
 * 上游「还在生成」：先回一点，再持续慢速吐字。必须像真实 fetch 那样响应 abort，
 * 否则测不出「这次调用被截止时间掐断」。onAbort 用来记录这次调用实际持续了多久。
 */
function trickleStream(signal, { totalMs = 4000, onAbort } = {}) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    async start(controller) {
      let stopped = false
      const stop = reason => {
        if (stopped) return
        stopped = true
        onAbort?.()
        try { controller.error(reason ?? new Error('aborted')) } catch { /* 已关闭 */ }
      }
      signal?.addEventListener('abort', () => stop(signal.reason), { once: true })
      try { controller.enqueue(encoder.encode(sseLine({ choices: [{ delta: { content: '<p>新能源' } }] }))) } catch { return }
      const deadline = Date.now() + totalMs
      while (Date.now() < deadline && !stopped) {
        await SLEEP(100)
        try { controller.enqueue(encoder.encode(sseLine({ choices: [{ delta: { content: '行业保持增长' } }] }))) } catch { return }
      }
      if (stopped) return
      try {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      } catch { /* 已被 abort */ }
    },
  }))
}

function jsonAnswer(content) {
  return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
}

function parseSseBuffer(buffer) {
  return buffer.split('\n\n').map(frame => {
    let event = 'message'
    let data = ''
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (!data) return null
    try { return { event, data: JSON.parse(data) } } catch { return null }
  }).filter(Boolean)
}

const textOf = events => events
  .filter(event => event.event === 'message.delta')
  .map(event => event.data.text)
  .join('')

/**
 * 跑一轮 handleChat。
 * ・decide：决定某模型的第 count 次流式调用怎么回（默认：第一个模型第一次先决定检索，其余慢速吐字）。
 * ・searchDelay：假搜索耗时，用来模拟「搜索先花掉一段预算」。
 * ・closeAfterMs：模拟用户主动停止（前端断开 → res 'close'）。
 */
async function runTurn({
  messages,
  token = FULL_TOKEN,
  searchOk = true,
  searchDelay = 200,
  decide,
  closeAfterMs = 0,
}) {
  const originalFetch = globalThis.fetch
  const startedAt = Date.now()
  const streamCalls = [] // { model, at, endedAt? }
  const reportCalls = [] // 报告整理：{ at, model, payload }
  const searchQueries = []
  const seenPerModel = new Map()
  const defaultDecide = ({ provider, count }) => (provider === 'deepseek' && count === 1 ? 'tool' : 'trickle')

  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}

    if (url.pathname.endsWith('/chat/completions')) {
      if (body.stream === true) {
        // 上游模型名是 glm-* / deepseek-*，这里按 baseUrl 认「智谱 / DeepSeek」两个供应商。
        const provider = url.hostname.startsWith('deepseek') ? 'deepseek' : 'zhipu'
        const count = (seenPerModel.get(provider) ?? 0) + 1
        seenPerModel.set(provider, count)
        const call = { provider, model: body.model, at: Date.now() - startedAt }
        streamCalls.push(call)
        const action = (decide ?? defaultDecide)({ provider, model: body.model, count, body })
        if (action === 'tool') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源 行业 现状' }))
        if (action === 'text') return new Response(textFrame(DRAFT_TEXT))
        if (action === 'http500') return new Response('boom', { status: 500 })
        if (action === 'http401') return new Response('{"message":"invalid api key"}', { status: 401 })
        return trickleStream(init?.signal, { totalMs: 4000, onAbort: () => { call.endedAt = Date.now() - startedAt } })
      }
      // 非流式：报告整理 / 标题与追问的 JSON。只记录报告整理这一条。
      if (String(body.messages?.[0]?.content ?? '').includes(REPORT_PROMPT_MARK)) {
        reportCalls.push({ at: Date.now() - startedAt, model: body.model, payload: JSON.parse(body.messages[1].content) })
        return jsonAnswer(JSON.stringify(SAMPLE_REPORT))
      }
      return jsonAnswer(JSON.stringify({ questions: [] }))
    }

    if (url.hostname === 'news.google.com') {
      await SLEEP(searchDelay)
      if (!searchOk) return new Response('unavailable', { status: 500 })
      searchQueries.push(url.searchParams.get('q') ?? '')
      return new Response(RSS)
    }
    if (url.hostname === 'www.bing.com') return new Response('unavailable', { status: 500 })
    if (url.hostname === 'icons.kubai.design') return new Response('<urlset></urlset>')
    throw new Error(`Unexpected external request: ${url.hostname}`)
  }

  const req = Readable.from([Buffer.from(JSON.stringify({ model: 'deepseek', modelToken: token, messages }))])
  const res = new EventEmitter()
  const chunks = []
  res.writeHead = () => {}
  res.write = chunk => chunks.push(chunk)
  res.end = () => {}
  let closeTimer = null
  if (closeAfterMs > 0) closeTimer = setTimeout(() => res.emit('close'), closeAfterMs)

  try {
    await handleChat(req, res)
  } finally {
    if (closeTimer) clearTimeout(closeTimer)
    globalThis.fetch = originalFetch
  }
  return {
    events: parseSseBuffer(chunks.join('')),
    streamCalls,
    reportCalls,
    searchQueries,
    elapsedMs: Date.now() - startedAt,
  }
}

const RESERVE_DEADLINE_MS = BUDGET_MS - RESERVE_MS
const REPORT_MESSAGES = [{ role: 'user', content: '帮我调研新能源行业现状，生成 Word 报告' }]

test('双模型：第一个模型超时后换模型，但换模型不能吃掉报告预留', async () => {
  const { events, streamCalls, reportCalls } = await runTurn({ messages: REPORT_MESSAGES })

  const selected = events.find(event => event.event === 'model.selected').data.model
  const other = selected === 'deepseek' ? 'zhipu' : 'deepseek'
  const firstModelCalls = streamCalls.filter(call => call.provider === selected)
  const otherCalls = streamCalls.filter(call => call.provider === other)

  assert.equal(firstModelCalls.length, 2, '第一个模型：一次工具决策 + 一次草稿')
  assert.equal(otherCalls.length, 1, '草稿超时后应该换第二个模型再试一次')

  // 关键：第二次尝试要按「此刻剩余预算 - 报告预留」重新算，而不是继续用满 1600ms。
  const retry = otherCalls[0]
  const retryMs = retry.endedAt - retry.at
  assert.ok(retryMs > 0, '这次重试应该真的被截止时间掐断')
  assert.ok(
    retryMs <= RESERVE_DEADLINE_MS - retry.at + 150,
    `换模型这次调用只能用到剩余预算（${RESERVE_DEADLINE_MS - retry.at}ms），实际 ${retryMs}ms —— 又消费了报告预留`,
  )

  // 报告整理必须发生在预留之内，并且真的跑了（不是退回兜底报告）。
  assert.equal(reportCalls.length, 1, '报告阶段时间被换模型吃光时，报告整理会被跳过')
  assert.ok(
    reportCalls[0].at <= RESERVE_DEADLINE_MS + 250,
    `报告整理应在 ${RESERVE_DEADLINE_MS}ms 之前开始，实际 ${reportCalls[0].at}ms`,
  )

  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.ok(events.some(event => event.event === 'model.fallback'), '确实发生了换模型，应如实下发 model.fallback')
  assert.equal(events.filter(event => event.event === 'report.file').length, 1, '拿到资料就该出文件')
  assert.match(textOf(events), /可下载 Word 文件/)
})

test('双模型：预算已不够再试一次时，不再调用第二个模型，直接带已有资料进报告', async () => {
  const { events, streamCalls, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    searchDelay: 1700, // 搜索吃掉了大部分可支配预算
  })

  const selected = events.find(event => event.event === 'model.selected').data.model
  const other = selected === 'deepseek' ? 'zhipu' : 'deepseek'
  const otherCalls = streamCalls.filter(call => call.provider === other)

  assert.equal(otherCalls.length, 0, '剩余预算不足时不应该再向第二个模型发起草稿调用')

  assert.equal(reportCalls.length, 1, '应该保留已有资料进入报告阶段，而不是把整轮判死')
  assert.equal(events.filter(event => event.event === 'report.file').length, 1, '已有检索资料就应该出文件')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(
    events.filter(event => event.event === 'model.fallback').length,
    0,
    '没有真的换模型，就不该下发 model.fallback',
  )
  assert.ok(reportCalls[0].at <= RESERVE_DEADLINE_MS + 250, `报告整理应在 ${RESERVE_DEADLINE_MS}ms 之前开始，实际 ${reportCalls[0].at}ms`)
})

test('超时后强制补搜索也要看剩余预算：不够就不搜，如实说明没资料、不出文件', async () => {
  const { events, searchQueries, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    // 工具决策那次调用就超时，而且已经没时间再补一次搜索。
    decide: () => 'trickle',
  })

  assert.equal(searchQueries.length, 0, '剩余预算不够时不应该再强制搜索，把报告预留吃掉')
  assert.equal(reportCalls.length, 0, '没有任何资料就不该调模型整理报告')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '没有资料不能出文件')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.match(textOf(events), /没有检索到可确认的资料/)
})

test('单模型：草稿超时后直接进报告，不发 model.fallback', async () => {
  const { events, streamCalls, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    token: DEMO_TOKEN, // 演示凭证只放行智谱：单模型降级链
    decide: ({ count }) => (count === 1 ? 'tool' : 'trickle'),
  })

  assert.equal(streamCalls.length, 2, '单模型：一次工具决策 + 一次草稿，没有第二个模型可换')
  assert.equal(events.filter(event => event.event === 'model.fallback').length, 0)
  assert.equal(reportCalls.length, 1)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(reportCalls[0].payload.draft, '', '没拿到完整草稿时，报告整理不应收到半截文字')
})

test('搜索失败 + 草稿超时：如实说明没有资料，不出文件', async () => {
  const { events, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    searchOk: false,
  })

  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '搜索失败不该被「模型调用超时」盖掉')
  assert.equal(reportCalls.length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 0)
  assert.match(textOf(events), /没有检索到可确认的资料/)
})

test('用户主动停止：不降级、不出文件、不发 run.error', async () => {
  const { events, streamCalls, reportCalls, elapsedMs } = await runTurn({
    messages: REPORT_MESSAGES,
    closeAfterMs: 400, // 草稿那次调用进行到一半时前端断开
  })

  const selected = events.find(event => event.event === 'model.selected').data.model
  const other = selected === 'deepseek' ? 'zhipu' : 'deepseek'
  assert.equal(streamCalls.filter(call => call.provider === other).length, 0, '用户停止后不应再换模型')
  assert.equal(events.filter(event => event.event === 'model.fallback').length, 0)
  assert.equal(reportCalls.length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 0)
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.ok(elapsedMs < BUDGET_MS, `用户停止后应尽快收尾，实际 ${elapsedMs}ms`)
})

test('上游非超时错误：换模型成功就照常用完整草稿出报告，不伪装成超时', async () => {
  const { events, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    decide: ({ provider, count }) => {
      if (provider === 'deepseek') return count === 1 ? 'tool' : 'http500'
      return 'text' // 第二个模型直接给完整正文
    },
  })

  const fallback = events.filter(event => event.event === 'model.fallback')
  assert.equal(fallback.length, 1)
  assert.equal(fallback[0].data.reason, '模型服务返回错误', '500 不能被说成超时')

  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '换模型成功就不该报错')
  assert.equal(reportCalls.length, 1)
  assert.ok(String(reportCalls[0].payload.draft).length > 0, '换模型拿到的完整草稿应该交给报告整理')
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('鉴权失败：如实报认证错误，不伪装成超时、也不出假报告', async () => {
  const { events, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    token: DEMO_TOKEN,
    decide: () => 'http401',
  })

  const errors = events.filter(event => event.event === 'run.error')
  assert.equal(errors.length, 1, '鉴权失败必须如实报错')
  assert.equal(errors[0].data.code, 'UPSTREAM_FAILED')
  assert.match(errors[0].data.message, /401|认证失败/)
  assert.doesNotMatch(errors[0].data.message, /模型调用超时/)
  assert.equal(reportCalls.length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '鉴权失败绝不能出现报告文件')
})
