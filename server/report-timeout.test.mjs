import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
// 调研报告轮次的超时行为（回归测试）。
//
// 背景：Preview 演示模式下「帮我调研新能源…」会以「模型调用超时」收尾。该文案只会由
// server/index.mjs 的单次模型调用计时器（MODEL_CALL_TIMEOUT_MS）产生 —— 报告整理那次
// 调用即使超时也只降级，不会发 run.error。所以复现必须让「草稿那次调用」在上游还没吐完
// 时被 abort：这里用一个「先回一点、然后持续慢速吐字」的假上游和测试专用加速时钟，
// 就能不依赖真实模型速度、确定性复现同一路径。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { installAcceleratedClock } from './test-clock.mjs'

installAcceleratedClock()

// 环境变量必须在 import index.mjs 之前设置：超时与预算都是模块加载时读取的。
process.env.ZHIPU_API_KEY = 'zhipu-timeout-test-key-0000000000000000'
process.env.ZHIPU_BASE_URL = 'https://zhipu.test'
process.env.DEEPSEEK_API_KEY = 'deepseek-timeout-test-key-000000000000'
process.env.DEEPSEEK_BASE_URL = 'https://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-report-timeout-tests-0123456789'
process.env.EXA_API_KEY=OFFLINE_EXA_KEY
process.env.BRAVE_SEARCH_API_KEY = ''
delete process.env.SEARCH_API_KEY
// 单次模型调用 700ms：假上游要吐 3s，必然触发「模型调用超时」。
process.env.CHAT_MODEL_CALL_TIMEOUT_MS = '700'
// 整轮预算放大：证明这次失败来自单调用截止时间，而不是整轮预算。
process.env.REPORT_TURN_BUDGET_MS = '20000'
process.env.REPORT_RESERVE_MS = '5000'
process.env.REPORT_MODEL_MAX_MS = '3000'

const { handleChat } = await import('./index.mjs')
const { default: apiHandler } = await import('../api/chat.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { REPORT_PROMPT_MARK } = await import('./report-build.mjs')

const SECRET = process.env.MODEL_SWITCH_SECRET
const DEMO_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000, scope: 'demo' })

const sseLine = obj => `data: ${JSON.stringify(obj)}\n\n`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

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

const toolCall = (id, name, args) => sseLine({
  choices: [{
    delta: {
      tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    },
    finish_reason: 'tool_calls',
  }],
}) + 'data: [DONE]\n\n'

/**
 * 上游「还在生成」：先回一小段，再每 100ms 吐几个字，持续 totalMs。
 * 必须像真实 fetch 那样响应 abort：signal 一响，body 以同一个 reason 结束，
 * 否则这条假流会一直吐到 [DONE]，测不出「单次调用被截止时间掐断」。
 */
function trickleStream(signal, totalMs = 3000) {
  const encoder = new TextEncoder()
  let timer = null
  let stop = null
  return new Response(new ReadableStream({
    async start(controller) {
      let aborted = false
      stop = reason => {
        if (aborted) return
        aborted = true
        if (timer) clearTimeout(timer)
        try { controller.error(reason ?? new Error('aborted')) } catch { /* 已关闭 */ }
      }
      signal?.addEventListener('abort', () => stop(signal.reason), { once: true })
      try { controller.enqueue(encoder.encode(sseLine({ choices: [{ delta: { content: '<p>新能源' } }] }))) } catch { return }
      const deadline = Date.now() + totalMs
      while (Date.now() < deadline && !aborted) {
        await sleep(100)
        try {
          controller.enqueue(encoder.encode(sseLine({ choices: [{ delta: { content: '行业保持增长' } }] })))
        } catch { return }
      }
      if (aborted) return
      try {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      } catch { /* 已被 abort */ }
    },
    cancel() { if (timer) clearTimeout(timer) },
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

async function runTurn({ messages, searchOk = true, firstCallSlow = false, viaApi = false, reportDelay = '', modelToken = DEMO_TOKEN, reportExport }) {
  const originalFetch = globalThis.fetch
  const chats = []
  const reports = []
  const searchQueries = []
  let chatIndex = 0

  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      chats.push(body)
      if (body.stream === true) {
        // 默认：第 1 次立刻决定检索；第 2 次（草稿）慢速吐字，撞上单调用截止时间。
        if (chatIndex++ === 0 && !firstCallSlow) {
          return new Response(toolCall('ts-1', 'web_search', { query: '新能源 行业 现状' }))
        }
        return trickleStream(init?.signal, 3000)
      }
      if (String(body.messages?.[0]?.content ?? '').includes(REPORT_PROMPT_MARK)) {
        reports.push(body)
        if (reportDelay === 'headers') {
          return new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
          })
        }
        if (reportDelay === 'body') {
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"choices":'))
              init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true })
            },
          }))
        }
        return jsonAnswer(JSON.stringify(SAMPLE_REPORT))
      }
      return jsonAnswer(JSON.stringify({ questions: [] }))
    }
    if (url.hostname === 'news.google.com' && searchOk) {
      searchQueries.push(url.searchParams.get('q') ?? '')
      return new Response(RSS)
    }
    if (url.hostname === 'news.google.com' || url.hostname === 'www.bing.com') return new Response('unavailable', { status: 500 })
    if (url.hostname === 'icons.kubai.design') return new Response('<urlset></urlset>')
    throw new Error(`Unexpected external request: ${url.hostname}`)
  }
  globalThis.fetch=withOfflineExaFixture(globalThis.fetch)

  const req = Readable.from([Buffer.from(JSON.stringify({ model: 'zhipu', modelToken, messages, ...(reportExport ? { reportExport, runId:1 } : {}) }))])
  req.method = 'POST'
  req.headers = {}
  req.socket = { remoteAddress: '127.0.0.1' }
  const res = new EventEmitter()
  const chunks = []
  res.writeHead = () => {}
  res.write = chunk => chunks.push(chunk)
  let ended = false
  let finish
  const finished = new Promise(resolve => { finish = resolve })
  res.end = () => { ended = true; finish() }
  let returnedAfterEnd = false
  const startedAt = Date.now()
  try {
    await (viaApi ? apiHandler : handleChat)(req, res)
    returnedAfterEnd = ended
    await finished
  } finally {
    globalThis.fetch = originalFetch
  }
  return { events: parseSseBuffer(chunks.join('')), chats, reports, searchQueries, returnedAfterEnd, elapsedMs: Date.now() - startedAt }
}

const textOf = events => events
  .filter(event => event.event === 'message.delta')
  .map(event => event.data.text)
  .join('')

test('演示凭证使用实时检索：正文和三种报告文件不被误标为演示数据', async () => {
  const { events, reports } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Word、PDF 和 Markdown 报告' }],
  })

  assert.equal(events.filter(event => event.event === 'run.error').length, 0)
  assert.equal(reports.length, 1)
  assert.equal(JSON.parse(reports[0].messages[1].content).demo, false)
  assert.doesNotMatch(textOf(events), /【演示模式】|本报告在演示环境生成/)
  assert.match(textOf(events), /未读取(?:网页)?正文/)
  assert.doesNotMatch(textOf(events), /已核实其真实性|已确认无误/)

  const files = events.filter(event => event.event === 'report.file').map(event => event.data)
  assert.deepEqual(files.map(file => file.format).sort(), ['docx', 'md', 'pdf'])
  for (const file of files) {
    assert.doesNotMatch(file.name, /（演示）/)
    assert.notEqual(file.demo, true)
    assert.ok(Buffer.from(file.base64, 'base64').length > 0)
  }
  const markdown = Buffer.from(files.find(file => file.format === 'md').base64, 'base64').toString('utf8')
  assert.doesNotMatch(markdown, /本报告在演示环境生成|演示模式：/)
  assert.match(markdown, /没有读取网页正文/)
})

test('草稿那次调用超时：不把整轮判死，用已检索到的资料照常出报告', async () => {
  const { events, reports, elapsedMs } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Word 报告' }],
  })

  const errors = events.filter(event => event.event === 'run.error')
  assert.equal(errors.length, 0, `不应该以 run.error 收尾，实际：${errors.map(item => item.data.message).join(' / ')}`)

  const files = events.filter(event => event.event === 'report.file')
  assert.equal(files.length, 1, '资料已经拿到，就应该给出可下载的 Word 报告')
  assert.equal(files[0].data.format, 'docx')

  // 草稿超时后是「不带草稿继续整理」，而不是拿一段半截文字冒充草稿或报告。
  assert.equal(reports.length, 1, '报告整理这次调用仍应发生')
  const payload = JSON.parse(reports[0].messages[1].content)
  assert.equal(payload.draft, '', '没有拿到完整草稿时，报告整理不应收到半截草稿')
  assert.match(payload.question, /新能源/)
  assert.doesNotMatch(textOf(events), /可下载 Word 文件|已根据本轮/)
  assert.ok(elapsedMs < 6000, `不应等到整轮预算耗尽才收尾，实际耗时 ${elapsedMs}ms`)
})

test('草稿超时且一条资料都没有：如实说明没检索到资料，不生成报告文件', async () => {
  const { events } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Word 报告' }],
    searchOk: false,
  })

  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '搜索失败也不该用「模型调用超时」盖掉真正原因')
  assert.equal(events.filter(event => event.event === 'report.file').length, 0, '没有资料就不能生成文件')
  assert.match(textOf(events), /未检索到可引用的资料/)
})

test('连「要不要检索」那次调用就超时：用问题主题补一次现有检索，再出报告', async () => {
  const { events, reports, searchQueries } = await runTurn({
    messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Word 报告' }],
    firstCallSlow: true,
  })

  assert.equal(events.filter(event => event.event === 'run.error').length, 0, '不应该以「模型调用超时」收尾')
  // 兜底检索用的是问题里的主题（去掉请求外壳与格式词），不是整句原话。
  assert.equal(searchQueries.length, 1, '应补一次检索')
  assert.match(searchQueries[0], /新能源/)
  assert.doesNotMatch(searchQueries[0], /Word/i)

  const files = events.filter(event => event.event === 'report.file')
  assert.equal(files.length, 1, '拿到资料就应该照常出报告')
  assert.equal(reports.length, 1)
  assert.equal(JSON.parse(reports[0].messages[1].content).draft, '', '没有草稿，不能拿半截文字冒充')
})

for (const reportDelay of ['', 'headers', 'body']) {
  test(`Vercel 入口等待响应结束：报告${reportDelay || '正常返回'}后仍下发文件和 run.end`, async () => {
    const result = await runTurn({
      messages: [{ role: 'user', content: '帮我调研新能源行业现状，生成 Word 报告' }],
      viaApi: true,
      reportDelay,
    })
    assert.equal(result.returnedAfterEnd, true, 'Serverless 入口不能在流式响应完成前返回')
    assert.equal(result.events.filter(event => event.event === 'run.end').length, 1)
    assert.equal(result.events.filter(event => event.event === 'run.error').length, 0)
    const files = result.events.filter(event => event.event === 'report.file')
    assert.equal(files.length, 1)
    assert.equal(Buffer.from(files[0].data.base64, 'base64').subarray(0, 2).toString(), 'PK')
    if (reportDelay) {
      assert.match(textOf(result.events), /尚不能形成有依据的调研结论/)
      assert.ok(result.elapsedMs < 6000, `报告超时必须收尾：${result.elapsedMs}ms`)
    }
  })
}

test('已开启后台入口但未配置持久任务库：保留真实报告正文，不假装同步或后台文件成功；演示仍走原路径', async () => {
  const names=['AGENT_REPORT_JOBS','AGENT_JOBS','AGENT_JOB_QUEUE','DATABASE_URL']
  const old=Object.fromEntries(names.map(name=>[name,process.env[name]]))
  try {
    process.env.AGENT_REPORT_JOBS='1';process.env.AGENT_JOBS='1';process.env.AGENT_JOB_QUEUE='vercel';delete process.env.DATABASE_URL
    const messages=[{role:'user',content:'帮我调研新能源行业现状，生成 Word 报告'}]
    const reportExport={conversationId:9,key:randomUUID()}
    const result=await runTurn({messages,reportExport,modelToken:issueModelToken({secret:SECRET,userId:randomUUID()})})
    assert.equal(result.events.filter(event=>event.event==='run.end').length,1)
    assert.equal(result.events.filter(event=>event.event==='report.file').length,0)
    assert.match(textOf(result.events),/Word 文件未生成成功。/)
    assert.doesNotMatch(textOf(result.events),/后台导出/)
    assert.match(textOf(result.events),/新能源/)
    const demo=await runTurn({messages,reportExport})
    assert.equal(demo.events.filter(event=>event.event==='report.file').length,1)
    assert.doesNotMatch(textOf(demo.events),/后台导出/)
  } finally {
    for(const name of names)if(old[name]===undefined)delete process.env[name];else process.env[name]=old[name]
  }
})
