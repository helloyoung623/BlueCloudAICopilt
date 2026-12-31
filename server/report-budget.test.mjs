import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
// 报告轮次的「模型降级 vs 报告预留」集成测试（handleChat 级别）。
//
// 背景（2026-12-13 第二轮排查）：agent-graph 只在进入节点时算一次单次调用截止时间，
// 而 index.mjs 的 withModelFallback 会把同一个 timeoutMs 用在每个候选模型上。
// 于是「搜索 6s + 两个模型各 25s」= 56s，报告阶段的预算被换模型重复消费，报告整理被跳过。
//
// 这里不依赖真实模型速度：用假上游 + 测试专用加速时钟，按比例缩短等待并保留虚拟时间关系。
// 「切换模型不能重复消费已预留给报告阶段的预算」是端到端断言 —— 只看最终事件、报告整理
// 是否真的发生、文件是否生成、第二个模型这次调用实际被限制在多长时间内。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { installAcceleratedClock } from './test-clock.mjs'

installAcceleratedClock(0.2)

// 时间参数必须在 import index.mjs 之前设置：预算是模块加载时读取的。
process.env.ZHIPU_API_KEY = 'zhipu-budget-test-key-0000000000000000'
process.env.ZHIPU_BASE_URL = 'https://zhipu.test'
process.env.DEEPSEEK_API_KEY = 'deepseek-budget-test-key-000000000000'
process.env.DEEPSEEK_BASE_URL = 'https://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-report-budget-tests-0123456789'
process.env.EXA_API_KEY=OFFLINE_EXA_KEY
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

const { handleChat, handleScheduledChat } = await import('./index.mjs')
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

/** 可被 abort 打断的等待：假上游要像真实 fetch 一样在 signal 触发时立刻 reject。 */
function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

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

// 同一次模型响应里发起两个不同的 web_search：模型按 index 累加工具调用，
// 服务端 tools 节点会顺序执行它们 —— 这正是「多次工具调用共享报告预算」的入口。
const twoToolCallsFrame = (first, second) => sseLine({
  choices: [{
    delta: {
      tool_calls: [
        { index: 0, id: first.id, type: 'function', function: { name: first.name, arguments: JSON.stringify(first.args) } },
        { index: 1, id: second.id, type: 'function', function: { name: second.name, arguments: JSON.stringify(second.args) } },
      ],
    },
    finish_reason: 'tool_calls',
  }],
}) + 'data: [DONE]\n\n'

const BING_RSS = `<rss><channel>
  <item><title>Bing 回退找到的真实结果</title><link>https://example.com/bing-fallback</link><description>Bing 回退摘要里确实带来了新的资料内容，足够支持报告引用这条来源。</description></item>
</channel></rss>`

const textFrame = text => sseLine({
  choices: [{ delta: { content: text }, finish_reason: 'stop' }],
}) + 'data: [DONE]\n\n'

/**
 * 上游「还在生成」：先回一点，再持续慢速吐字。必须像真实 fetch 那样响应 abort，
 * 否则测不出「这次调用被截止时间掐断」。onAbort 用来记录这次调用实际持续了多久。
 */
function trickleStream(signal, { totalMs = 10_000, onAbort } = {}) {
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

/** 上游「提前断流」：吐了一点就关，既没有 [DONE] 也没有 finish_reason。 */
function earlyEndStream() {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(sseLine({ choices: [{ delta: { content: '<p>新能源' } }] })))
      controller.close()
    },
  }))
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
 * ・searchDelay：假搜索耗时，用来模拟「搜索先花掉一段预算」；可传函数按关键词区分。
 * ・slowMs：慢失败（slow401 / slow500 / slowend）延迟多久才回。
 * ・closeAfterMs：模拟用户主动停止（前端断开 → res 'close'）。
 * ・googleError：让 Google 那次 fetch 抛出的原生异常（如 DOMException TimeoutError），用来测来源回退。
 * ・bingOk：Bing 回退是否返回真实结果（默认 false，保持既有搜索回归）。
 * ・rss：假 Google 返回的 RSS（时效性用例用它给旧资料 / 无日期资料）。
 * ・rssFor：按检索词分别给 RSS（同一响应两次检索、只在报告里出现一条来源时用）。
 */
async function runTurn({
  messages,
  token = FULL_TOKEN,
  searchOk = true,
  searchDelay = 200,
  slowMs = 0,
  decide,
  closeAfterMs = 0,
  googleError = null,
  bingOk = false,
  rss = RSS,
  rssFor = null,
  report = SAMPLE_REPORT,
  headlineRss = null, // 专门测试既有今日概览 RSS 接口，默认保持原 mock 行为。
  scheduled = null,
}) {
  const originalFetch = globalThis.fetch
  const startedAt = Date.now()
  const streamCalls = [] // { provider, model, at, endedAt? }
  const reportCalls = [] // 报告整理：{ at, model, payload }
  const searchQueries = []
  const searchCalls = [] // { query, at, endedAt, aborted }
  const bingCalls = [] // Bing 回退请求：{ at }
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
        const raw = (decide ?? defaultDecide)({ provider, model: body.model, count, body })
        const action = typeof raw === 'string' ? raw : raw.kind
        if (action === 'tool') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源 行业 现状' }))
        // 时效性复现：用户只说「现状」，模型却凭记忆在关键词里塞了旧年份 2023。
        if (action === 'tool-stale') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源行业现状 2023' }))
        // 历史问题：模型关键词带 2020 / 2021 两个真实历史年份。
        if (action === 'tool-history') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源汽车 2020 2021 销量' }))
        // 过去三年：关键词里是连续三个历史年份。
        if (action === 'tool-range') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源汽车 2023 2024 2025 销量' }))
        // 用户说 2023、模型搜了 2024 —— 年份不一致。
        if (action === 'tool-2024') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源行业现状 2024' }))
        // 用户明确要求 2023，但模型的关键词里完全没有年份 —— 实际检索要带上用户的年份范围。
        if (action === 'tool-noyear') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源行业现状 市场规模' }))
        // 「发展史及现状」里的历史检索：模型关键词本身带历史年份，不能被改成当前年。
        if (action === 'tool-devhistory') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源汽车发展史 2018' }))
        // 「2023 年以来」：同轮分别搜 2023 与 2024，后续年份不能被压回 2023。
        if (action === 'tool-since-years') return new Response(twoToolCallsFrame(
          { id: `ts-a-${provider}-${count}`, name: 'web_search', args: { query: '新能源汽车 2023 销量' } },
          { id: `ts-b-${provider}-${count}`, name: 'web_search', args: { query: '新能源汽车 2024 销量' } },
        ))
        // 「2023 年政策对当前市场的影响」：一条历史政策检索、一条当前市场检索。
        if (action === 'tool-mixed-policy') return new Response(twoToolCallsFrame(
          { id: `ts-a-${provider}-${count}`, name: 'web_search', args: { query: '2023 年新能源汽车补贴政策' } },
          { id: `ts-b-${provider}-${count}`, name: 'web_search', args: { query: '当前新能源汽车市场 格局' } },
        ))
        // 「2023 年以来的销量趋势」：一次检索拿到跨年多个年份的资料（Preview 上「只检索一次」的真实形态：
        // 模型只发一个 web_search，一个关键词）。
        if (action === 'tool-trend') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源汽车 2023 以来 销量 趋势' }))
        if (action === 'tool2') return new Response(toolCallFrame(`ts-${provider}-${count}`, 'web_search', { query: '新能源汽车 二次 数据' }))
        if (action === 'tool-pair') return new Response(twoToolCallsFrame(
          { id: `ts-a-${provider}-${count}`, name: 'web_search', args: { query: '新能源 行业 现状' } },
          { id: `ts-b-${provider}-${count}`, name: 'web_search', args: { query: '新能源汽车 价格 数据' } },
        ))
        if (action === 'text') return new Response(textFrame(DRAFT_TEXT))
        if (action === 'http500') return new Response('boom', { status: 500 })
        if (action === 'http401') return new Response('{"message":"invalid api key"}', { status: 401 })
        // 慢失败：延迟到 faultMs 才回错误，用来制造「拿到错误时预算已不够再试下一个模型」。
        if (action === 'slow401' || action === 'slow500' || action === 'slowend') {
          const faultMs = (typeof raw === 'object' ? raw.delayMs : undefined) ?? slowMs
          await abortableSleep(faultMs, init?.signal)
          call.endedAt = Date.now() - startedAt
          if (action === 'slow401') return new Response('{"message":"invalid api key"}', { status: 401 })
          if (action === 'slow500') return new Response('boom', { status: 500 })
          return earlyEndStream()
        }
        return trickleStream(init?.signal, { totalMs: 10_000, onAbort: () => { call.endedAt = Date.now() - startedAt } })
      }
      // 非流式：报告整理 / 标题与追问的 JSON。只记录报告整理这一条。
      if (String(body.messages?.[0]?.content ?? '').includes(REPORT_PROMPT_MARK)) {
        reportCalls.push({ at: Date.now() - startedAt, model: body.model, payload: JSON.parse(body.messages[1].content) })
        return jsonAnswer(JSON.stringify(report))
      }
      return jsonAnswer(JSON.stringify({ questions: [] }))
    }

    if (headlineRss && ['feeds.bbci.co.uk','www.theguardian.com','www.chinanews.com.cn'].includes(url.hostname)) {
      searchCalls.push({query:'今日新闻头条',at:Date.now()-startedAt})
      return new Response(headlineRss)
    }
    if (url.hostname === 'news.google.com') {
      const query = url.searchParams.get('q') ?? ''
      const delay = typeof searchDelay === 'function' ? searchDelay(query) : searchDelay
      const call = { query, at: Date.now() - startedAt, endedAt: 0, aborted: false }
      searchCalls.push(call)
      try {
        await abortableSleep(delay, init?.signal)
      } catch (error) {
        call.endedAt = Date.now() - startedAt
        call.aborted = true
        throw error
      }
      call.endedAt = Date.now() - startedAt
      if (googleError) throw googleError
      if (!searchOk) return new Response('unavailable', { status: 500 })
      searchQueries.push(query)
      return new Response(rssFor ? rssFor(query) : rss)
    }
    if (url.hostname === 'www.bing.com') {
      bingCalls.push({ at: Date.now() - startedAt })
      if (!bingOk) return new Response('unavailable', { status: 500 })
      return new Response(BING_RSS)
    }
    if (url.hostname === 'icons.kubai.design') return new Response('<urlset></urlset>')
    throw new Error(`Unexpected external request: ${url.hostname}`)
  }
  globalThis.fetch=withOfflineExaFixture(globalThis.fetch)

  const req = Readable.from([Buffer.from(JSON.stringify({ model: 'deepseek', modelToken: token, messages, ...(scheduled?{automationRun:true}:{}) }))])
  const res = new EventEmitter()
  const chunks = []
  res.writeHead = () => {}
  res.write = chunk => chunks.push(chunk)
  res.end = () => {}
  let closeTimer = null
  if (closeAfterMs > 0) closeTimer = setTimeout(() => res.emit('close'), closeAfterMs)

  try {
    if(scheduled)await handleScheduledChat(req,res,scheduled.owner,{prepareReport:scheduled.capture})
    else await handleChat(req, res)
  } finally {
    if (closeTimer) clearTimeout(closeTimer)
    globalThis.fetch = originalFetch
  }
  return {
    events: parseSseBuffer(chunks.join('')),
    streamCalls,
    reportCalls,
    searchQueries,
    searchCalls,
    bingCalls,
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
  assert.doesNotMatch(textOf(events), /可下载 Word 文件|已根据本轮/)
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

test('超时后强制补搜索也要看剩余预算：不够就不搜，如实说明没执行检索、不出文件', async () => {
  const { events, searchQueries, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    // 工具决策那次调用就超时，而且已经没时间再补一次搜索。
    decide: () => 'trickle',
  })

  assert.equal(searchQueries.length, 0, '剩余预算不够时不应该再强制搜索，把报告预留吃掉')
  assert.equal(reportCalls.length, 0, '没有任何资料就不该调模型整理报告')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '没有资料不能出文件')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  // 区分「根本没执行检索」与「执行了但没结果」：这里是前者，不能说成「没有检索到资料」。
  assert.match(textOf(events), /本次检索未执行/)
  assert.doesNotMatch(textOf(events), /未检索到可引用的资料/)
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
  assert.match(textOf(events), /未检索到可引用的资料/)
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

// ── 本轮新增：预算拦住重试时，不能盖掉上一次的真实错误 ────────────────────────
//
// 背景（2026-12-13 第三轮排查）：搜索成功后，首个模型延迟返回 401，此时剩余预算已经不够
// 再试第二个模型。修复前 callModel 抛的是内部的 AGENT_BUDGET_EXHAUSTED，agent-graph 把它
// 当成「预算不足、可以带资料降级」，于是整轮没有 run.error，还生成了一份「成功」报告。

test('首个模型延迟返回 401、预算不足再换模型：如实报认证失败，不出报告', async () => {
  const { events, streamCalls, reportCalls, searchQueries, elapsedMs } = await runTurn({
    messages: REPORT_MESSAGES,
    searchDelay: 1200, // 搜索先花掉 1.2s
    slowMs: 1300, // 401 在 1.3s 后才到（仍小于 1.6s 的单次调用上限）
    decide: ({ count }) => (count === 1 ? 'tool' : 'slow401'),
  })

  assert.equal(searchQueries.length, 1, '前提：搜索是成功的')
  assert.equal(streamCalls.length, 2, '一次工具决策 + 一次拿到 401 的草稿调用')
  assert.equal(events.filter(event => event.event === 'model.fallback').length, 0, '预算不允许换模型，就不该声称已切换')
  assert.equal(reportCalls.length, 0, '真实 401 不能被「预算不足」改写成「带资料出报告」')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '401 绝不能出现报告文件')

  const errors = events.filter(event => event.event === 'run.error')
  assert.equal(errors.length, 1, '必须如实报错，而不是静默生成报告')
  assert.equal(errors[0].data.code, 'UPSTREAM_FAILED')
  assert.match(errors[0].data.message, /401|认证失败/)
  assert.doesNotMatch(errors[0].data.message, /预算不足/)
  assert.ok(elapsedMs < BUDGET_MS, `应在整轮预算内收尾，实际 ${elapsedMs}ms`)
})

test('首个模型延迟返回 500、预算不足再换模型：如实报 500，不出报告', async () => {
  const { events, reportCalls, searchQueries } = await runTurn({
    messages: REPORT_MESSAGES,
    searchDelay: 1200,
    slowMs: 1300,
    decide: ({ count }) => (count === 1 ? 'tool' : 'slow500'),
  })

  assert.equal(searchQueries.length, 1)
  assert.equal(reportCalls.length, 0, '500 不能被「预算不足」改写成「带资料出报告」')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0)
  assert.equal(events.filter(event => event.event === 'model.fallback').length, 0)

  const errors = events.filter(event => event.event === 'run.error')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].data.code, 'UPSTREAM_FAILED')
  assert.match(errors[0].data.message, /500|模型服务返回错误/)
  assert.doesNotMatch(errors[0].data.message, /模型调用超时|预算不足/)
})

test('上游提前断流、预算不足再换模型：如实报响应中断，不出报告', async () => {
  const { events, reportCalls, searchQueries } = await runTurn({
    messages: REPORT_MESSAGES,
    searchDelay: 1200,
    slowMs: 1300,
    decide: ({ count }) => (count === 1 ? 'tool' : 'slowend'),
  })

  assert.equal(searchQueries.length, 1)
  assert.equal(reportCalls.length, 0, '断流不能被「预算不足」改写成「带资料出报告」')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0)

  const errors = events.filter(event => event.event === 'run.error')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].data.code, 'UPSTREAM_FAILED')
  assert.match(errors[0].data.message, /提前中断|中断/)
  assert.doesNotMatch(errors[0].data.message, /模型调用超时|预算不足/)
})

test('上一次是我们自己的调用截止时间掐断的：预算拦住重试时仍带已有资料进报告', async () => {
  const { events, reportCalls, searchQueries } = await runTurn({
    messages: REPORT_MESSAGES,
    searchDelay: 1200,
    decide: ({ count }) => (count === 1 ? 'tool' : 'trickle'),
  })

  assert.equal(searchQueries.length, 1)
  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '超时降级不是错误')
  assert.equal(reportCalls.length, 1, '拿到资料就该进报告阶段')
  assert.equal(events.filter(event => event.event === 'report.file').length, 1, '拿到资料就该出文件')
  assert.equal(reportCalls[0].payload.draft, '', '没拿到完整草稿，报告整理不应收到半截文字')
})

// ── 本轮新增：检索本身也要受剩余预算约束，并按「检索实际结果」分开说明 ──────────
//
// 背景：强制搜索只判「开始时还剩 ≥12s」，检索实际跑多久没人管；Google 失败后的 Bing
// 回退同样可能把报告预留吃光。修复前第二次检索会完整跑完 3.6s，报告整理被挤掉。

test('慢搜索：第二次检索超出剩余可支配预算时被取消，报告预留不被吃掉', async () => {
  const { events, searchCalls, reportCalls, elapsedMs } = await runTurn({
    messages: REPORT_MESSAGES,
    // 第一次检索很快拿到结果；第二次检索很慢，只能被剩余预算取消。
    searchDelay: query => (String(query).includes('二次') ? 3600 : 100),
    decide: ({ count }) => (count === 1 ? 'tool' : count === 2 ? 'tool2' : 'text'),
  })

  assert.equal(searchCalls.length, 2, '两次检索都应该真的发起')
  const second = searchCalls[1]
  assert.ok(second.aborted, '第二次检索应被剩余预算取消，而不是一直跑到 3.6s')
  const secondMs = second.endedAt - second.at
  assert.ok(
    secondMs <= RESERVE_DEADLINE_MS - second.at + 200,
    `第二次检索只能用到剩余可支配预算（${RESERVE_DEADLINE_MS - second.at}ms），实际 ${secondMs}ms —— 又消费了报告预留`,
  )

  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '检索被预算取消不是接口错误')
  assert.equal(reportCalls.length, 1, '第一次检索已经拿到资料，报告整理必须仍然发生')
  assert.ok(
    reportCalls[0].at <= RESERVE_DEADLINE_MS + 250,
    `报告整理应在 ${RESERVE_DEADLINE_MS}ms 之前开始，实际 ${reportCalls[0].at}ms`,
  )
  assert.equal(events.filter(event => event.event === 'report.file').length, 1, '已拿到的资料仍应出文件')
  assert.ok(elapsedMs < BUDGET_MS, `整轮应在预算内收尾，实际 ${elapsedMs}ms`)
})

test('检索被剩余预算取消且没有任何来源：说明「检索没跑完」，不能说成「没有检索到资料」', async () => {
  const { events, searchCalls, reportCalls } = await runTurn({
    messages: REPORT_MESSAGES,
    searchDelay: 3600, // 唯一一次检索就会撞上剩余预算
    decide: ({ count }) => (count === 1 ? 'tool' : 'text'),
  })

  assert.equal(searchCalls.length, 1)
  assert.ok(searchCalls[0].aborted, '这次检索应被剩余预算取消')
  assert.equal(reportCalls.length, 0, '没有资料就不该调模型整理报告')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '没有资料不能出文件')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '检索被预算取消不是接口错误')
  assert.match(textOf(events), /检索没有在本次执行时间内完成/)
  assert.doesNotMatch(textOf(events), /未检索到可引用的资料/, '不能把「检索没跑完」说成「搜了没结果」')
})

// ── 第九轮：同一次响应里的两次 web_search 必须各自重算预算 ────────────────────
//
// 背景：tools 节点在循环外算一次 searchTimeoutMs，两个工具调用共用它。
// webSearch 每次都按「调用时刻 + 这个时长」重新设 deadline，于是第二次检索拿到一份
// 完整的预算窗口，把留给报告整理的那段也吃掉。这里用 handleChat 直接断言最终事件、
// 检索是否真的被掐断、报告整理有没有发生、文件有没有落下来。

const TWO_SEARCH_MESSAGES = REPORT_MESSAGES

test('同一响应两次 web_search：第一次成功、第二次慢，第二次按剩余预算掐断，报告预留不被吃掉', async () => {
  const { events, searchCalls, reportCalls, elapsedMs } = await runTurn({
    messages: TWO_SEARCH_MESSAGES,
    // 第一次调用同时发起两个不同的 web_search；之后直接给草稿。
    decide: ({ count }) => (count === 1 ? 'tool-pair' : 'text'),
    searchDelay: query => (String(query).includes('价格') ? 2600 : 1200),
  })

  assert.equal(searchCalls.length, 2, '两次检索都应该真的发起')
  const first = searchCalls[0]
  const second = searchCalls[1]
  assert.ok(!first.aborted, '第一次检索应当正常完成，拿到真实来源')
  assert.ok(second.aborted, '第二次检索必须按「它开始时的剩余预算」被掐断')

  // 关键：第二次可支配时间 = 4000 - second.at - 1200，不是第一次开始前的 2800。
  const secondMs = second.endedAt - second.at
  assert.ok(
    secondMs <= RESERVE_DEADLINE_MS - second.at + 200,
    `第二次检索只能用掉它开始时的剩余可支配时间（${RESERVE_DEADLINE_MS - second.at}ms），实际 ${secondMs}ms —— 复用了第一次开始前的额度`,
  )

  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(reportCalls.length, 1, '第一次检索已经拿到资料，报告整理必须在预留内发生')
  assert.ok(
    reportCalls[0].at <= RESERVE_DEADLINE_MS + 250,
    `报告整理应在 ${RESERVE_DEADLINE_MS}ms 之前开始，实际 ${reportCalls[0].at}ms`,
  )
  assert.equal(events.filter(event => event.event === 'report.file').length, 1, '已拿到的资料应生成可下载文件')
  assert.doesNotMatch(textOf(events), /可下载 Word 文件|已根据本轮/)
  assert.ok(elapsedMs < BUDGET_MS, `整轮应在预算内收尾，实际 ${elapsedMs}ms`)
})

test('同一响应两次 web_search：第一次慢失败、第二次可支配时间为零，不再发第二个请求', async () => {
  const { events, searchCalls, reportCalls, elapsedMs } = await runTurn({
    messages: TWO_SEARCH_MESSAGES,
    decide: ({ count }) => (count === 1 ? 'tool-pair' : 'text'),
    searchOk: false, // 第一次检索超时前就拿到 500，且没有来源
    searchDelay: query => (String(query).includes('价格') ? 2600 : 2700),
  })

  assert.equal(searchCalls.length, 1, '第二次检索的可支配时间已为 0，不该再发请求')
  const resultEvents = events.filter(event => event.event === 'tool.result' && event.data.name === 'web_search')
  assert.equal(resultEvents.length, 2, '两次工具调用都要如实回灌结果')
  assert.equal(resultEvents[1].data.output.code, 'SEARCH_BUDGET_EXHAUSTED', '第二次应标记成「预算不足，未执行」')

  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(reportCalls.length, 0, '没有资料就不该调模型整理报告')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '没有资料不能出文件')
  assert.match(textOf(events), /检索没有在本次执行时间内完成/)
  assert.ok(elapsedMs < BUDGET_MS)
})

test('同一响应两次 web_search：第一次成功后用户停止，第二次请求被中止且不出报告', async () => {
  const { events, searchCalls, reportCalls, elapsedMs } = await runTurn({
    messages: TWO_SEARCH_MESSAGES,
    decide: ({ count }) => (count === 1 ? 'tool-pair' : 'text'),
    searchDelay: query => (String(query).includes('价格') ? 2600 : 1200),
    // 留足首个搜索和 handleChat 调度的余量；仍会在 2600ms 的第二次搜索中途停止。
    closeAfterMs: 2500,
  })

  assert.equal(searchCalls.length, 2)
  assert.ok(searchCalls[1].aborted, '用户停止后，正在跑的第二次检索应立即中止')
  const resultEvents = events.filter(event => event.event === 'tool.result' && event.data.name === 'web_search')
  assert.equal(resultEvents[1].data.output.code, 'SEARCH_ABORTED', '停止要标记成用户中止，不是「搜了没结果」')

  assert.equal(reportCalls.length, 0, '用户停止后不该再整理报告')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0)
  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '用户主动停止不发 run.error')
  assert.ok(elapsedMs < BUDGET_MS, `停止后应尽快收尾，实际 ${elapsedMs}ms`)
})

// ── 原生 DOMException TimeoutError：Google 超时后必须回退 Bing ────────────────
//
// 真的 fetch 超时会抛 DOMException(name='TimeoutError')，它的 code 是只读的数字 23。
// 旧代码给 error.code 赋值会抛 TypeError，直接吞掉 newsSearch 的 Bing 回退分支。
// 这两条分别走普通聊天与报告搜索，断言的是最终事件 / 文件，不是 tagSearchError 本身。

const NATIVE_TIMEOUT = () => new DOMException('The operation was aborted due to timeout.', 'TimeoutError')
const CHAT_SEARCH_MESSAGE = [{ role: 'user', content: '新能源行业最近有什么新闻？' }]

test('普通聊天：Google 抛原生 TimeoutError 后回退 Bing，来源进入 run.end', async () => {
  const { events, searchCalls, bingCalls } = await runTurn({
    messages: [{role:'user',content:'搜索最新新能源行业新闻'}],
    decide: ({ count }) => (count === 1 ? 'tool' : 'text'),
    googleError: NATIVE_TIMEOUT(),
    bingOk: true,
  })

  assert.equal(searchCalls.length, 1)
  assert.equal(bingCalls.length, 1, 'Google 原生超时后必须真的回退 Bing，不能被只读属性赋值异常吞掉')
  const toolResult = events.find(event => event.event === 'tool.result' && event.data.name === 'web_search')
  assert.equal(toolResult.data.ok, true, 'Bing 拿到结果后这次检索应算成功')
  assert.equal(toolResult.data.output.results[0].title, 'Bing 回退找到的真实结果')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  const runEnd = events.find(event => event.event === 'run.end')
  assert.ok(
    runEnd.data.sources.some(source => source.url === 'https://example.com/bing-fallback'),
    'Bing 回退拿到的来源必须进入最终事件',
  )
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '普通聊天不出报告文件')
})

test('报告搜索：Google 抛原生 TimeoutError 后回退 Bing，照常整理并生成文件', async () => {
  const { events, bingCalls, reportCalls } = await runTurn({
    messages: [{role:'user',content:'请调研新能源行业最新新闻并生成 Word 报告'}],
    decide: ({ count }) => (count === 1 ? 'tool' : 'text'),
    googleError: NATIVE_TIMEOUT(),
    bingOk: true,
  })

  assert.equal(bingCalls.length, 1, '报告检索里 Google 原生超时也要回退 Bing')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(reportCalls.length, 1, 'Bing 拿到来源后报告整理必须发生')
  assert.equal(events.filter(event => event.event === 'report.file').length, 1, '应生成可下载文件')
  assert.doesNotMatch(textOf(events), /可下载 Word 文件|已根据本轮/)
  const runEnd = events.find(event => event.event === 'run.end')
  assert.ok(runEnd.data.sources.some(source => source.url === 'https://example.com/bing-fallback'))
})

// ── 第十轮：报告时效性（现状/最新 不能搜出旧年份，旧资料不能冒充当前现状） ────
//
// 复现：用户只说「调研新能源行业现状」，模型在检索关键词里凭记忆塞了「2023」。
// 年份不是代码写死的（全仓没有 2023 字面量命中检索词），而是模型从训练数据里带的。
// 系统提示词里的【当前时间】只约束「今天/明天」这类相对词，没管住「现状/最新」的检索年份。
// 这里从 handleChat 端到端断言：发给 Google 的真实 q、聊天正文、下载文件内容。

const currentShanghaiYear = () => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(new Date()))
const staleYearRss = () => '<rss><channel><item><title>新能源行业上半年装机量同比增长</title><link>https://example.com/old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>新能源行业上半年装机量同比增长，行业整体保持扩张态势，装机结构继续向风电光伏倾斜。</description></item></channel></rss>'
const noDateRss = () => '<rss><channel><item><title>新能源行业上半年装机量同比增长</title><link>https://example.com/nodate</link><description>新能源行业上半年装机量同比增长，行业整体保持扩张态势，装机结构继续向风电光伏倾斜。</description></item></channel></rss>'
const fileTextOf = events => events
  .filter(event => event.event === 'report.file')
  .map(event => Buffer.from(event.data.base64, 'base64').toString('utf8'))
  .join('\n')

test('时效性① 用户没给年份只说现状：真实检索词用当前年份，不用模型凭记忆塞的 2023', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-stale' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.equal(searchCalls[0].query, `新能源行业现状 ${currentShanghaiYear()}`, '年份必须按当前日期算，不能把模型带的 2023 发出去')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('时效性② 用户明确要求历史年份：检索词保留该年份，不改成当前年份', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-stale' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.match(searchCalls[0].query, /2023/, '用户点名的历史年份必须原样保留')
  assert.doesNotMatch(searchCalls[0].query, new RegExp(String(currentShanghaiYear())), '不该把用户要的历史年份替换成今年')
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性③ 只拿到旧资料：聊天正文和下载文件都说明时间局限，不冒充当前现状', async () => {
  const { events, reportCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-stale' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(reportCalls.length, 1, '前提：报告整理真的跑了')
  const chat = textOf(events)
  const file = fileTextOf(events)
  assert.match(chat, /只能反映当时的情况，不能代表当前现状/, '聊天正文要说清旧资料的时间局限')
  assert.match(file, /只能反映当时的情况，不能代表当前现状/, '下载文件也要说清，不能只在网页上提示')
  assert.doesNotMatch(chat, /没有补充未经检索证实的新资料/, '具体年份限制保留，省略固定承诺')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性④ 资料没有发布日期：同样说明时间局限，不编造时效', async () => {
  const { events } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-stale' : 'text'),
    rss: noDateRss(),
  })

  assert.match(textOf(events), /发布时间.*未标注|未标注发布时间/, '没有发布日期的资料不能当成当前现状')
  assert.match(fileTextOf(events), /发布时间.*未标注|未标注发布时间/)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('时效性⑤ 检索失败：不出报告、不伪造资料，如实说明没有检索到', async () => {
  const { events, reportCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-stale' : 'text'),
    searchOk: false,
  })

  assert.equal(reportCalls.length, 0, '没资料时不能调模型整理报告')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '没资料不能出文件')
  assert.match(textOf(events), /未检索到可引用的资料/)
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

// ── 第十一轮：收窄年份改写 + 时效说明只按真正进入报告的来源 ───────────────────
//
// 第十轮的修法太宽：只要用户没写四位年份，就把检索词里**所有**四位数字换成当前年。
// 于是历史问题、过去三年的范围都被改；用户点名 2023 而模型搜 2024 时也没被纠正。
// 时效说明同样太宽：扫的是全部工具记录，没进报告的来源（被去重 / 被时间范围排除）也会
// 影响判断。本轮端到端断言真实发出的搜索词、聊天正文和下载文件。

const mixedDateRss = () => '<rss><channel><item><title>新能源行业上半年装机量同比增长</title><link>https://example.com/old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>新能源行业上半年装机量同比增长，行业整体保持扩张态势，装机结构继续向风电光伏倾斜。</description></item><item><title>行业协会年度运行数据回顾</title><link>https://example.com/nodate</link><description>行业协会年度运行数据回顾，装机与发电量均较上年有所提升，结构继续向风电光伏倾斜。</description></item></channel></rss>'
const sameUrlCurrentRss = () => `<rss><channel><item><title>新能源价格趋势当月快讯</title><link>https://example.com/old</link><pubDate>Sat, 12 Dec ${currentShanghaiYear()} 00:00:00 GMT</pubDate><description>新能源价格趋势当月快讯，装机与发电量数据较此前有明显变化，行业整体保持扩张态势。</description></item></channel></rss>`

test('时效性⑥ 普通历史问题：用户没说现状，检索词里的 2020 / 2021 不能被改成当前年', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '新能源汽车过去的发展历程是怎样的？' }],
    decide: ({ count }) => (count === 1 ? 'tool-history' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.equal(searchCalls[0].query, '新能源汽车 2020 2021 销量', '历史问题的年份必须原样保留，不能全局替换')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性⑦ 过去三年：多个年份都要保留，不能全被改成当前年', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研过去三年新能源汽车销量变化，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-range' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.equal(searchCalls[0].query, '新能源汽车 2023 2024 2025 销量', '时间范围里的每个年份都要保留')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性⑧ 用户点名 2023、模型搜了 2024：按用户指定范围纠正检索词', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-2024' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.equal(searchCalls[0].query, '新能源行业现状 2023', '用户指定的年份优先于模型自作主张的年份')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('时效性⑨ 旧资料与无日期资料混合：分别说明已知与未知，不断言全部是旧资料', async () => {
  const { events, reportCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-stale' : 'text'),
    rss: mixedDateRss(),
  })

  assert.equal(reportCalls.length, 1)
  const chat = textOf(events)
  const file = fileTextOf(events)
  assert.match(chat, /早于 \d{4} 年.*只能反映当时的情况/, '已标注日期的旧资料单独说明')
  assert.match(chat, /未标注发布时间/, '无日期资料单独说明，不能混为一谈')
  assert.match(file, /早于 \d{4} 年/)
  assert.match(file, /未标注发布时间/)
  assert.doesNotMatch(chat, /全部资料.*早于|所有资料.*早于/, '不能把混合资料断言成全是旧资料')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性⑩ 没进入报告的当年资料不能消除时效提示', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-pair' : 'text'),
    rssFor: query => (String(query).includes('价格') ? sameUrlCurrentRss() : staleYearRss()),
  })

  assert.equal(searchCalls.length, 2, '前提：两次检索都真的发出')
  const chat = textOf(events)
  const file = fileTextOf(events)
  assert.match(chat, /只能反映当时的情况，不能代表当前现状/, '第二次结果与已入报告来源同 URL 被去重，没进报告，不能因此抹掉提示')
  assert.match(file, /只能反映当时的情况，不能代表当前现状/)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

// ── 第十二轮：用户年份要进入检索词（哪怕模型没写）、发展史检索不能被改成当前年、 ──
//            当年/旧/无日期三类来源混合时分别说明，发布时间不等于内容已核实。
//
// 断言的是真实 Google 收到的 q、聊天正文、解码后的下载文件与报告整理是否发生。

// 当年 + 旧日期 + 无日期三类来源混在一次检索里；每条都能进入报告（不同 URL）。
const mixedThreeDateRss = () => `<rss><channel>
  <item><title>新能源行业当月价格快讯</title><link>https://example.com/current</link><pubDate>Sat, 12 Dec ${currentShanghaiYear()} 00:00:00 GMT</pubDate><description>新能源行业当月价格快讯，装机与发电量数据较此前有明显变化，行业整体保持扩张态势。</description></item>
  <item><title>新能源行业上半年装机量同比增长</title><link>https://example.com/old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>新能源行业上半年装机量同比增长，行业整体保持扩张态势，装机结构继续向风电光伏倾斜。</description></item>
  <item><title>行业协会年度运行数据回顾</title><link>https://example.com/nodate</link><description>行业协会年度运行数据回顾，装机与发电量均较上年有所提升，结构继续向风电光伏倾斜。</description></item>
</channel></rss>`

test('时效性⑪ 用户明确 2023、模型搜索词没写年份：实际检索要带上用户的年份范围', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-noyear' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.match(searchCalls[0].query, /2023/, '用户点名 2023、模型关键词没写年份时，实际检索必须体现用户指定的年份')
  assert.doesNotMatch(searchCalls[0].query, new RegExp(String(currentShanghaiYear())), '不能把用户的历史年份换成当前年')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('时效性⑫ 发展史及现状：历史检索里的年份不能被改成当前年', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我梳理新能源汽车发展史及现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-devhistory' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.equal(searchCalls[0].query, '新能源汽车发展史 2018', '发展史检索是历史背景，年份必须原样保留，不能被改成当前年')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性⑬ 当年+旧+无日期混合：正文与文件分别说明旧资料与未知日期，当年资料不消除提示，发布时间不等于已核实', async () => {
  const { events, reportCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-stale' : 'text'),
    rss: mixedThreeDateRss(),
  })

  assert.equal(reportCalls.length, 1)
  const chat = textOf(events)
  const file = fileTextOf(events)
  // 有当年资料，但旧资料与无日期资料的局限仍要分别说清 —— 当年资料不能消除其他来源的提示。
  assert.match(chat, /早于 \d{4} 年.*只能反映当时的情况/, '聊天正文要单独说明旧资料的局限')
  assert.match(chat, /未标注发布时间/, '聊天正文要单独说明无日期资料的局限')
  assert.match(file, /早于 \d{4} 年/, '下载文件也要说明旧资料的局限')
  assert.match(file, /未标注发布时间/, '下载文件也要说明无日期资料的局限')
  // 发布时间只是来源标注的时间，不等于内容已经核实。
  assert.doesNotMatch(chat, /已核实其真实性|已确认无误/, '不能把发布时间等同于内容已核实')
  assert.match(file, /发布时间.*不等于.*核实|发布时间.*不代表.*核实/)
  assert.doesNotMatch(chat, /全部资料.*早于|所有资料.*早于/, '三类来源混合时不能断言全部是旧资料')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

// ── 第十三轮：一个四位年份不代表「只问那一年」────────────────────────────────
//
// 上一轮的修法按「用户这句话里只有一个年份」就改写检索词，于是：
// ・「2023 年以来」是从 2023 开始的范围，模型分别搜 2023 / 2024 时，2024 被压回 2023；
// ・「2023 年政策对当前市场的影响」里「当前市场」那条检索被补上 2023；
// ・「2023 年现状及发展史」里「发展史 2018」被改成「发展史 2023」；
// ・同一句既有历史年份又有当前情况时，时效说明被 YEAR.test 整条关掉，旧日期 / 无日期来源都不提示。
// 这里断言真实发给 Google 的 q、聊天正文与解码后的下载文件。

test('时效性⑭ 「2023 年以来」：同轮分别搜 2023 / 2024，后续年份不能被压回 2023', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年以来的新能源汽车销量趋势，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-since-years' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 2, '前提：两次检索都真的发出')
  assert.equal(searchCalls[0].query, '新能源汽车 2023 销量')
  assert.equal(searchCalls[1].query, '新能源汽车 2024 销量', '「以来」是从 2023 开始的范围，2024 不能被替换成 2023')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('时效性⑮ 「2023 年政策对当前市场的影响」：当前市场检索不被补上 2023，历史政策保留 2023', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年政策对当前市场的影响，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-mixed-policy' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 2, '前提：两次检索都真的发出')
  assert.equal(searchCalls[0].query, '2023 年新能源汽车补贴政策', '历史政策检索要保留对应的 2023')
  assert.equal(searchCalls[1].query, '当前新能源汽车市场 格局', '「当前市场」不能被补上 2023，也不能被替换年份')
  assert.doesNotMatch(searchCalls[1].query, /2023/, '当前情况检索里不能出现历史年份')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性⑯ 「2023 年现状及发展史」：发展史检索里的 2018 不能被强制改成 2023', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年新能源行业现状及发展史，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-devhistory' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.equal(searchCalls[0].query, '新能源汽车发展史 2018', '发展史检索是历史背景，年份按检索词原样保留')
  assert.doesNotMatch(searchCalls[0].query, /2023/, '不能把发展史的 2018 改成提问里的 2023')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性⑰ 历史年份 + 当前情况混合：旧日期与无日期来源仍分别提示，正文和文件都有', async () => {
  const { events, reportCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年政策对当前市场的影响，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-mixed-policy' : 'text'),
    rss: mixedDateRss(),
  })

  assert.equal(reportCalls.length, 1, '前提：报告整理真的跑了')
  const chat = textOf(events)
  const file = fileTextOf(events)
  assert.match(chat, /早于 \d{4} 年.*只能反映当时的情况/, '聊天正文要单独说明旧资料的时间局限')
  assert.match(chat, /未标注发布时间/, '聊天正文要单独说明无日期资料的局限')
  assert.match(file, /早于 \d{4} 年/, '下载文件也要说明旧资料的局限')
  assert.match(file, /未标注发布时间/, '下载文件也要说明无日期资料的局限')
  assert.doesNotMatch(chat, /全部资料.*早于|所有资料.*早于/, '不能把混合资料断言成全是旧资料')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

// ── 第十四轮：同一年重复说 / 「以来 + 当前现状」/ 跨年趋势 ──────────────────────
//
// 1. 「2023 年…2023 年这一年」是同一年说了两次，仍是「只问这一年」：
//    旧实现按「出现两个四位年份 = 时间范围」处理，模型搜的 2024 就被原样放过去了。
// 2. 「2023 年以来的趋势和当前现状」既是从 2023 开始的范围，又问到了现在：
//    旧实现只看「以来」就判成范围，时效说明整条不给，旧资料 / 无日期资料都不提示。
// 3. 「2023 年以来的销量趋势」逐年引用资料；跨年比较不能只凭分散的年份和数字拼接。
//    资料的年份字样与发布时间不能证明逐年同口径数据完整。

// 注意：Google 新闻只有在 description ≥30 字且不含标题时才当摘要用（tools.mjs），
// 所以这里的 description 必须是一段不重复标题的正文摘录，否则摘要会只剩发布时间。
const trendYearsRss = () => `<rss><channel>
  <item><title>2023 年新能源汽车销量数据</title><link>https://example.com/y2023</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>行业统计显示，2023 年新能源汽车销量 800 万辆，同比增长 35%，纯电车型仍是主要增量来源。</description></item>
  <item><title>2024 年新能源汽车销量数据</title><link>https://example.com/y2024</link><pubDate>Wed, 01 Jan 2025 00:00:00 GMT</pubDate><description>行业统计显示，2024 年新能源汽车销量 950 万辆，同比增长 19%，插混车型的占比继续上升。</description></item>
  <item><title>2025 年新能源汽车销量数据</title><link>https://example.com/y2025</link><pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate><description>行业统计显示，2025 年新能源汽车销量 1100 万辆，同比增长 16%，整体增速较上一年放缓。</description></item>
</channel></rss>`

// 只检索到 2023 一年：跨年趋势没有依据。
const onlyFirstYearRss = () => `<rss><channel>
  <item><title>2023 年新能源汽车销量数据</title><link>https://example.com/y2023</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>行业统计显示，2023 年新能源汽车销量 800 万辆，同比增长 35%，纯电车型仍是主要增量来源。</description></item>
</channel></rss>`

// 模型给的报告：逐年数据 + 跨年对比（数字分别来自不同年份的两条资料）。
const TREND_REPORT = {
  title: '2023 年以来新能源汽车销量趋势',
  summary: '2023 年到 2025 年新能源汽车销量由 800 万辆增至 1100 万辆。',
  sections: [
    {
      heading: '逐年销量',
      points: [
        { text: '2023 年新能源汽车销量 800 万辆，同比增长 35%', sources: [1] },
        { text: '2024 年新能源汽车销量 950 万辆，同比增长 19%', sources: [2] },
        { text: '2025 年新能源汽车销量 1100 万辆，同比增长 16%', sources: [3] },
      ],
    },
    {
      heading: '跨年对比',
      points: [
        { text: '2023 年到 2025 年销量由 800 万辆增至 1100 万辆', sources: [1, 3] },
        { text: '2023 年到 2025 年新能源汽车增速由 35% 回落到 16%', sources: [1, 3] },
      ],
    },
  ],
  limitations: [],
}

// 只给跨年拼接句：无法验证年份和数值的对应关系时，必须如实降级。
const ONLY_TREND_REPORT = {
  title: '2023 年以来新能源汽车销量趋势',
  summary: '2023 年到 2025 年新能源汽车销量由 800 万辆增至 1100 万辆。',
  sections: [{
    heading: '跨年对比',
    points: [{ text: '2023 年到 2025 年销量由 800 万辆增至 1100 万辆', sources: [1, 3] }],
  }],
  limitations: [],
}

test('时效性⑱ 用户重复说同一个 2023 年：模型搜 2024 时仍要纠正成 2023', async () => {
  const { events, searchCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年的新能源汽车销量，2023 年这一年的情况，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-2024' : 'text'),
    rss: staleYearRss(),
  })

  assert.equal(searchCalls.length, 1)
  assert.match(searchCalls[0].query, /2023/, '同一年说两次仍是「只问这一年」，模型搜错年份必须纠正')
  assert.doesNotMatch(searchCalls[0].query, /2024/, '不能因为年份出现两次就当成时间范围，把 2024 放过去')
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
})

test('时效性⑲ 「2023 年以来的趋势和当前现状」：旧日期与无日期资料仍分别提示，正文和文件都有', async () => {
  const { events, reportCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年以来的新能源汽车销量趋势和当前现状，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-trend' : 'text'),
    rss: mixedDateRss(),
  })

  assert.equal(reportCalls.length, 1, '前提：报告整理真的跑了')
  const chat = textOf(events)
  const file = fileTextOf(events)
  assert.match(chat, /早于 \d{4} 年.*只能反映当时的情况/, '既问当前现状，就要说明旧资料的时间局限')
  assert.match(chat, /未标注发布时间/, '无日期资料也要单独说明')
  assert.match(file, /早于 \d{4} 年/, '下载文件同样要说明')
  assert.match(file, /未标注发布时间/)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('时效性⑳ 跨年来源分别引用逐年数据，不把推导对比当成资料原句', async () => {
  const { events, reportCalls } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年以来的新能源汽车销量趋势，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-trend' : 'text'),
    rss: trendYearsRss(),
    report: TREND_REPORT,
  })

  assert.equal(reportCalls.length, 1)
  const chat = textOf(events)
  const file = fileTextOf(events)
  assert.doesNotMatch(chat, /只列出本轮检索到的资料标题/, '资料充分时不能退化成兜底列表')
  assert.doesNotMatch(chat, /2023 年到 2025 年销量由 800 万辆增至 1100 万辆 \[1\]\[3\]/)
  assert.doesNotMatch(chat, /2023 年到 2025 年新能源汽车增速由 35% 回落到 16% \[1\]\[3\]/)
  assert.match(chat, /2023 年新能源汽车销量 800 万辆/)
  assert.match(chat, /2025 年新能源汽车销量 1100 万辆/)
  assert.match(file, /2023 年新能源汽车销量 800 万辆/)
  assert.doesNotMatch(file, /2023 年到 2025 年销量由 800 万辆增至 1100 万辆 \[1\]\[3\]/)
  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('时效性㉑ 只有一年资料：说明年份字样和数据覆盖无法确认', async () => {
  const { events } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年以来的新能源汽车销量趋势，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-trend' : 'text'),
    rss: onlyFirstYearRss(),
    report: TREND_REPORT,
  })

  const year = currentShanghaiYear()
  const chat = textOf(events)
  const file = fileTextOf(events)
  if (year >= 2024 && year <= 2028) {
    const missingYears = Array.from({ length: year - 2023 }, (_, index) => 2024 + index).join('、')
    assert.ok(chat.includes(`未出现 ${missingYears} 年的年份字样`))
    assert.ok(chat.includes(`无法确认 2023–${year} 年的逐年同口径数据是否完整`))
    assert.ok(file.includes(`未出现 ${missingYears} 年的年份字样`))
  } else {
    assert.match(chat, /无法确认所要求的完整时间范围是否有同口径数据/)
    assert.match(file, /无法确认所要求的完整时间范围是否有同口径数据/)
  }
  assert.doesNotMatch(chat, /2023 年到 2025 年销量由 800 万辆增至 1100 万辆 \[1\]\[3\]/, '资料里没有 1100 万辆，不能进正文')
  assert.doesNotMatch(chat, /2025 年新能源汽车销量 1100 万辆 \[3\]/, '没有 2025 年资料就不能出现 2025 年结论')
  assert.match(chat, /2023 年新能源汽车销量 800 万辆/, '有依据的那一年仍要保留')
})

test('时效性㉒ 整理只给跨年拼接句：如实降级为资料标题', async () => {
  const { events } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年以来的新能源汽车销量趋势，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-trend' : 'text'),
    rss: trendYearsRss(),
    report: ONLY_TREND_REPORT,
  })

  const chat = textOf(events)
  assert.match(chat, /只整理出资料清单/)
  assert.doesNotMatch(chat, /2023 年到 2025 年销量由 800 万辆增至 1100 万辆 \[1\]\[3\]/)
  assert.equal(events.filter(event => event.event === 'report.file').length, 1)
})

test('跨年对比把年份和销量对调时不能进入正文结论或下载文件结论', async () => {
  const wrong = '2023 年到 2025 年新能源汽车销量由 1100 万辆下降至 800 万辆'
  const { events } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研 2023 年以来的新能源汽车销量趋势，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-trend' : 'text'),
    rss: trendYearsRss(),
    report: {
      title: '销量趋势',
      summary: wrong,
      sections: [{ heading: '销量', points: [
        { text: '2023 年新能源汽车销量 800 万辆，同比增长 35%', sources: [1] },
        { text: wrong, sources: [1, 3] },
      ] }],
      limitations: [],
    },
  })
  const chat = textOf(events)
  const file = fileTextOf(events)
  assert.match(chat, /2023 年新能源汽车销量 800 万辆/)
  const chatSummary = chat.match(/<h3>结论摘要<\/h3><p>(.*?)<\/p>/s)?.[1]
  const fileSummary = file.match(/## 结论摘要\n\n([\s\S]*?)\n\n/)?.[1]
  assert.ok(chatSummary && fileSummary, '聊天与文件都应有结论摘要')
  assert.ok(!chatSummary.includes(wrong), '错误跨年句不能进入聊天摘要')
  assert.ok(!fileSummary.includes(wrong), '错误跨年句不能进入文件摘要')
  assert.doesNotMatch(chat, /销量由 1100 万辆下降至 800 万辆 \[1\]\[3\]/)
  assert.doesNotMatch(file, /销量由 1100 万辆下降至 800 万辆 \[1\]\[3\]/)
  assert.match(file, /未能核实/)
})

test('仅有标题时不能断言来源全文未提及销量', async () => {
  const { events } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源汽车销量，生成 Markdown 报告' }],
    decide: ({ count }) => (count === 1 ? 'tool-trend' : 'text'),
    rss: `<rss><channel><item><title>新能源汽车销量分析报告</title><link>https://example.com/report</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item></channel></rss>`,
    report: {
      title: '销量分析',
      summary: '新能源汽车销量分析报告未提供具体销量数据。',
      sections: [{ heading: '资料分析', points: [{ text: '新能源汽车销量分析报告未提供具体销量数据', sources: [1] }] }],
      limitations: [],
    },
  })
  assert.doesNotMatch(textOf(events), /销量分析报告未提供具体销量数据 \[1\]/)
  assert.doesNotMatch(fileTextOf(events), /销量分析报告未提供具体销量数据 \[1\]/)
})

test('口语今日大事形成报告：真实普通聊天入口检索当日资料并生成已有格式文件', async () => {
  const today = new Date().toUTCString()
  const {events,searchCalls,reportCalls}=await runTurn({
    messages:[{role:'user',content:'今天发生了什么大事，分析研究形成Markdown报告'}],
    decide:()=> 'text',
    headlineRss: RSS.replaceAll('Mon, 01 Jan 2024 00:00:00 GMT',today),
    searchDelay:0,
  })
  assert.ok(searchCalls.length, '真实检索路径必须执行')
  assert.equal(reportCalls.length,1)
  const files=events.filter(event=>event.event==='report.file')
  assert.equal(files.length,1)
  assert.ok(Buffer.from(files[0].data.base64,'base64').length>0)
  assert.equal(events.filter(event=>event.event==='run.error').length,0)
})

test('内部定时报告真实入口，仅完整非演示研究可以返回待持久化的报告内容，绝不直接出文件',async()=>{
 const owner='11111111-1111-4111-8111-111111111111',token=issueModelToken({secret:SECRET,userId:owner,scope:'scheduled',ttlMs:120000})
 // The fixed short budget of this fixture cannot run multi-goal review.
 // A single uninterrupted goal can prepare; unchecked multi-goal is rejected.
 const messages=[{role:'user',content:'今天发生了什么大事分析研究形成Markdown报告'}]
 const rss=RSS.replaceAll('Mon, 01 Jan 2024 00:00:00 GMT',new Date().toUTCString())
 const captured=[]
 const run=await runTurn({messages,token,headlineRss:rss,decide:()=> 'text',searchDelay:0,scheduled:{owner,capture(value){captured.push(value);return true}}})
 assert.ok(run.searchCalls.length)
 assert.equal(captured.length,1,JSON.stringify(run.events.filter(e=>e.event==='task.progress'||e.event==='run.end')))
 const {report,sources,formats}=captured[0]
 assert.equal(report.complete,true);assert.ok(sources.every(s=>!s.demo&&s.url));assert.deepEqual(formats,['md'])
 assert.equal(run.events.filter(e=>e.event==='report.file').length,0)
 assert.equal(run.events.some(e=>e.event==='tool.result'&&e.data.output?.preparedForExport===true),true)
 assert.doesNotMatch(run.events.find(e=>e.event==='run.end').data.text,/完整链接见下载文件|可下载/)
 const unchecked=await runTurn({messages:[{role:'user',content:'今天发生了什么大事，分析研究形成Markdown报告'}],token,headlineRss:rss,decide:()=> 'text',scheduled:{owner,capture(){throw Error('unchecked review must not prepare')}}})
 assert.equal(unchecked.events.some(e=>e.event==='tool.result'&&e.data.output?.preparedForExport===true),false)
 const none=await runTurn({messages,token,decide:()=> 'text',searchDelay:0,scheduled:{owner,capture(){throw Error('cannot prepare without source')}}})
 assert.equal(none.events.filter(e=>e.event==='report.file').length,0)
 assert.equal(none.events.some(e=>e.event==='tool.result'&&e.data.output?.preparedForExport===true),false)
})
