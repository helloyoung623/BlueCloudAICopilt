import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
// 主聊天 Agent 循环的黄金快照：在旧代码上录下每个场景的 SSE 事件序列和发给模型的请求摘要。
// 迁移到 LangGraph 后必须和这份快照逐字节一致，用来证明行为零变化。
// 写法参考 agent-plan.test.mjs：自己造假请求 / 假响应 / 替换 globalThis.fetch / 签模型凭证，不 import 那个测试文件。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.ZHIPU_API_KEY = 'zhipu-golden-test-key-0000000000000000'
process.env.ZHIPU_BASE_URL = 'http://zhipu.test'
process.env.DEEPSEEK_API_KEY = 'deepseek-golden-test-key-00000000000000'
process.env.DEEPSEEK_BASE_URL = 'http://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-agent-golden-tests-0123456789'
delete process.env.SEARCH_API_KEY
// tools.mjs 读取的是 BRAVE_SEARCH_API_KEY，且会先合并 .env.local；这里显式置空，覆盖外部环境和 .env.local。
process.env.EXA_API_KEY=OFFLINE_EXA_KEY
process.env.BRAVE_SEARCH_API_KEY = ''
delete process.env.AGENT_DEBUG
// 路由分档固定为默认值：外部环境和 .env.local 里的 MODEL_ROUTE_* 都不能改变快照里的首选模型。
// 「自定义配置生效」由 model-router.test.mjs 的专门用例覆盖，这里只守默认行为。
process.env.MODEL_ROUTE_FAST = 'zhipu'
process.env.MODEL_ROUTE_STRONG = 'deepseek'
// load_skill 默认关闭：外部环境里的 AGENT_SKILL_TOOL 不能给快照偷偷挂上工具。
// 需要打开的场景在 SCENARIOS 里用 env 单独声明，跑完立刻还原。
delete process.env.AGENT_SKILL_TOOL

const { handleChat } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { SPEC_PROMPT_MARK } = await import('./page-generator.mjs')
const { REVIEW_MARK } = await import('./research-rounds.mjs')
const { REPORT_PROMPT_MARK } = await import('./report-build.mjs')

const SECRET = process.env.MODEL_SWITCH_SECRET
const FULL_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000 })
const DEMO_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000, scope: 'demo' })

const SNAPSHOT_PATH = new URL('./agent-golden.snapshots.json', import.meta.url)

// ── 假上游工具 ────────────────────────────────────────────────────────────────
const sse = obj => `data: ${JSON.stringify(obj)}\n\n`
function stream(delta, finishReason) {
  let payload = sse({ choices: [{ delta, ...(finishReason ? { finish_reason: finishReason } : {}) }] })
  payload += 'data: [DONE]\n\n'
  return new Response(payload)
}
function jsonAnswer(content) {
  return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
}
const followupResponse = () => jsonAnswer(JSON.stringify({
  questions: ['这个结果是怎么算出来的？', '还有需要补充的吗？', '帮我整理成一份清单？'],
}))
const toolDelta = (calls) => ({
  tool_calls: calls.map((c, i) => ({
    index: i,
    id: c.id,
    type: 'function',
    function: { name: c.name, arguments: JSON.stringify(c.args) },
  })),
})
const calc = (id, expression) => ({ id, name: 'calculate', args: { expression } })

// 合法的页面结构（工作台轮次的非流式生成通道用它做模型回复）。
const SAMPLE_PAGE = {
  title: '项目管理工作台',
  purpose: '盯住每个项目的进度与风险',
  intent: '项目经理早上先看风险再看进度，所以左栏放风险队列、右栏放进度表。',
  tree: {
    component: 'Page',
    children: [{
      component: 'Split',
      props: { ratio: '1:2' },
      children: [
        { component: 'Section', props: { title: '风险与待办' }, children: [{ component: 'ListBlock', props: { entries: [{ title: '交付延期', status: 'risk' }] } }] },
        { component: 'Section', props: { title: '项目进度', sample: true }, children: [{ component: 'TableBlock', props: { columns: ['项目', '状态'], rows: [['A 项目', '进行中']] } }] },
      ],
    }],
  },
}

// 调研报告的结构化输出：要点只引用本轮真实检索到的那两条假新闻（编号 1、2），
// 与 RSS 假数据的标题逐条对得上，证明「来源引用必须对应实际取得的资料」。
// 报告要点必须能对上 RSS 里的标题/摘要（证据核对会逐条比数值与字面重合），
// 所以这里刻意沿用假数据里的措辞，不要写成「看起来更像报告」但资料里没有的话。
const SAMPLE_REPORT = {
  title: '国产大模型价格调研报告',
  summary: '官员表示正在调查有关传闻，核实之后公布调查结果。',
  sections: [{
    heading: '价格变化',
    points: [
      { text: '官员表示正在调查有关传闻，并将在核实之后公布调查结果', sources: [1] },
      { text: '另一条报道是一条用于测试的今日新闻摘要，包含足够长的内容', sources: [2] },
    ],
  }],
  limitations: ['没有拿到官方定价页面，具体价格以厂商公告为准'],
}

// RSS 假数据：news-summary 必须给出「今天」的发布时间才能通过服务端过滤；
// research-intent 不是今日新闻，固定一个旧时间即可。
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
const published = new Date(`${day}T00:00:00+08:00`).toUTCString()
// RSS search fixtures expose the same dynamic today timestamp in the localized
// snippet, in addition to ISO/RFC forms. Normalize only its exact fixture text.
const publishedLocal = new Date(published).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai'})
function rss(pubDate) {
  return `<rss><channel>
    <item><title>某国官员回应相关传闻</title><link>https://example.com/story</link><pubDate>${pubDate}</pubDate><description>官员表示正在调查有关传闻，并将在核实之后公布调查结果，目前没有提供进一步细节。</description></item>
    <item><title>另一则今日要闻摘要</title><link>https://example.com/brief</link><pubDate>${pubDate}</pubDate><description>这是一条用于测试的今日新闻摘要，包含足够长的内容以便服务端接受并参与校验流程。</description></item>
  </channel></rss>`
}
const RSS_TODAY = rss(published)
const RSS_FIXED = rss('Mon, 01 Jan 2024 00:00:00 GMT')

function externalFetch(url) {
  if (url.hostname === 'icons.kubai.design') return new Response('<urlset></urlset>')
  if (url.hostname === 'news.google.com') return new Response(RSS_FIXED)
  if (['feeds.bbci.co.uk', 'www.theguardian.com', 'www.chinanews.com.cn'].includes(url.hostname)) return new Response(RSS_TODAY)
  throw new Error(`Unexpected external request: ${url.hostname}${url.pathname}`)
}

// ── 归一化 ────────────────────────────────────────────────────────────────────
function normalizeText(text) {
  return String(text ?? '')
    .replace(/【当前时间】[^。]*。/g, '【当前时间】X。')
    .split('发布时间：'+publishedLocal).join('发布时间：<TODAY_LOCAL>')
    .split(published).join('<TODAY>')
    .split(day).join('<TODAY>')
}
test('仅归一化今日RSS固定夹具的本地发布时间，不忽略其他日期',()=>{
  assert.equal(normalizeText('发布时间：'+publishedLocal),'发布时间：<TODAY_LOCAL>')
  assert.equal(normalizeText('发布时间：2024/1/1 08:00:00'),'发布时间：2024/1/1 08:00:00')
})
const sha12 = (text) => createHash('sha256').update(normalizeText(text)).digest('hex').slice(0, 12)

function normalizeRequest(body) {
  return {
    model: body.model ?? null,
    tools: Array.isArray(body.tools) ? body.tools.map(t => t.function?.name ?? null) : null,
    tool_choice: body.tool_choice ?? null,
    max_tokens: body.max_tokens ?? null,
    messages: (Array.isArray(body.messages) ? body.messages : []).map(m => ({
      role: m.role ?? null,
      content: m.content == null ? null : sha12(m.content),
      toolCalls: Array.isArray(m.tool_calls) ? m.tool_calls.map(tc => tc.function?.name ?? null) : null,
    })),
  }
}

// 解析 SSE 文本（复制 src/app/chat/agent-events.ts 的 parseSseBuffer 逻辑，node 不直接 import .ts）。
function parseSseFrame(frame) {
  let event = 'message'
  let data = ''
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data += line.slice(5).trim()
  }
  if (!data) return null
  try {
    const parsed = JSON.parse(data)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return { event, data: parsed }
  } catch { return null }
}
function parseSseBuffer(buffer) {
  const frames = buffer.split('\n\n')
  const events = []
  for (const frame of frames) {
    const parsed = parseSseFrame(frame)
    if (parsed) events.push(parsed)
  }
  return events
}

function normalizeEvents(rawEvents) {
  const fakeIds = new Map()
  let fakeCounter = 0
  const walk = value => {
    if (Array.isArray(value)) return value.map(walk)
    if (!value || typeof value !== 'object') {
      return typeof value === 'string' ? normalizeText(value) : value
    }
    const out = {}
    for (const [key, raw] of Object.entries(value)) {
      if (key === 'elapsedMs') { out[key] = 0; continue }
      if (key === 'callId' && typeof raw === 'string' && /^fake_\d+$/.test(raw)) {
        if (!fakeIds.has(raw)) fakeIds.set(raw, `fake_${++fakeCounter}`)
        out[key] = fakeIds.get(raw)
        continue
      }
      out[key] = walk(raw)
    }
    return out
  }
  return rawEvents.map(({ event, data }) => {
    if (event === 'run.end' && data && typeof data === 'object') {
      const copy = { ...data }
      delete copy.usage
      // 意图确认卡的 id 是 randomUUID、continuation.token 内含 UUID 与签发时间，
      // 每次运行都不同；它们的有效性由 continuation-token.test.mjs / 各功能测试覆盖，
      // 黄金快照只守卡片结构与其余字段。
      if (copy.questionRequired && typeof copy.questionRequired === 'object') {
        const qr = { ...copy.questionRequired }
        if (typeof qr.id === 'string') qr.id = '<QUESTION_ID>'
        if (qr.continuation && typeof qr.continuation === 'object') {
          qr.continuation = { ...qr.continuation, token: '<CONTINUATION_TOKEN>' }
        }
        copy.questionRequired = qr
      }
      return { event, data: walk(copy) }
    }
    // 报告文件的二进制内容不进快照（base64 与字节数会随渲染细节变化）；
    // 「真的产出了哪种格式、叫什么名字、是不是演示文件」进快照，文件内容本身由
    // server/report-file.test.mjs 逐格式解析验证。
    if (event === 'report.file' && data && typeof data === 'object') {
      const { id, size, base64, ...rest } = data
      return { event, data: { ...rest, bytes: base64 ? '<binary>' : '<empty>' } }
    }
    // 报告步骤的产出只记「产出了哪些格式、叫什么」：字节数由 docx/pdf 的元数据（时间戳、压缩）
    // 决定，同样的内容也可能差几个字节，进快照会变成随机失败。文件大小与内容由
    // server/report-file.test.mjs 按格式解析验证。
    if (event === 'tool.result' && data && data.name === 'report' && data.output && typeof data.output === 'object') {
      const output = {
        ...data.output,
        files: (Array.isArray(data.output.files) ? data.output.files : []).map(file => ({ ...file, size: '<binary>' })),
      }
      return { event, data: walk({ ...data, output }) }
    }
    return { event, data: walk(data) }
  })
}

// ── 场景脚本 ──────────────────────────────────────────────────────────────────
// chat(i, url) 返回第 i 次流式模型调用的响应；其余调用（推荐追问 / 工作台结构）走默认实现。
const SCENARIOS = [
  {
    name: 'plain-chat',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: i => i === 0 ? stream({ content: '<p>您好，有什么可以帮您？</p>' }) : stream({ content: '<p>好的。</p>' }),
  },
  {
    name: 'single-tool',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我算 128*36+50' }] },
    chat: i => i === 0
      ? stream(toolDelta([calc('tc-1', '128*36+50')]), 'tool_calls')
      : stream({ content: '<p>128 乘 36 再加 50 的结果是 4658。</p>' }),
  },
  {
    name: 'two-tools-one-round',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '算一下 2+2 和 3+3' }] },
    chat: i => i === 0
      ? stream(toolDelta([calc('tc-a', '2+2'), calc('tc-b', '3+3')]), 'tool_calls')
      : stream({ content: '<p>2+2 等于 4，3+3 等于 6。</p>' }),
  },
  {
    name: 'duplicate-tool-call',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '计算 1+1' }] },
    chat: i => i < 3
      ? stream(toolDelta([calc('dup-1', '1+1')]), 'tool_calls')
      : stream({ content: '<p>1+1 的结果是 2，不再重复计算。</p>' }),
  },
  {
    name: 'fake-tool-text',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '计算 1+1 等于多少？' }] },
    chat: i => i === 0
      ? stream({ content: 'calculate {"expression":"1+1"}' })
      : stream({ content: '<p>计算结果是 2。</p>' }),
  },
  {
    name: 'json-only-answer',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我做个计划' }] },
    chat: i => i === 0
      ? stream({ content: '{"title":"执行计划","summary":"正在处理","intent_collection":[{"type":"execute","text":"处理"}]}' })
      : stream({ content: '<p>这是最终回答，已经为您整理好。</p>' }),
  },
  {
    name: 'tool-mention-retry',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '现在美股的情况' }] },
    chat: i => i === 0
      ? stream({ content: '<p>您需要我调用工具来获取吗？</p>' })
      : stream({ content: '<p>抱歉，当前无法获取实时行情，以下是已知信息。</p>' }),
  },
  {
    name: 'automation-missed',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '每天早上9点提醒我喝水' }] },
    chat: i => i === 0
      ? stream({ content: '<p>好的，我会提醒您喝水。</p>' })
      : stream({ content: '<p>每天早上9点提醒您喝水，这个安排已经记下了。</p>' }),
  },
  {
    name: 'step-capped',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '依次计算 0 到 11 加 0 的结果' }] },
    chat: i => i < 12
      ? stream(toolDelta([calc(`cap-${i}`, `${i}+0`)]), 'tool_calls')
      : stream({ content: '<p>已完成全部计算，结果如上。</p>' }),
  },
  {
    name: 'verify-rewrite',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '计算 2+2' }] },
    chat: i => {
      if (i === 0) return stream(toolDelta([calc('vr-1', '2+2')]), 'tool_calls')
      if (i === 1) return stream({ content: '<p>我已经删除了所有数据。</p>' })
      return stream({ content: '<p>2+2 的结果是 4，仅做了计算，没有执行其他操作。</p>' })
    },
  },
  {
    name: 'workbench-round',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, workbench: true, messages: [{ role: 'user', content: '给项目经理构建项目管理工作台，重点盯延期风险' }] },
    chat: () => stream({ content: '' }),
    spec: () => jsonAnswer(JSON.stringify(SAMPLE_PAGE)),
  },
  {
    // 第二期起：这句就是「实际调研」，收口后进 report 节点 —— 会多出报告整理步骤与 report.file。
    // 这是本次预期行为变化，快照差异在 PR 里逐场景说明。
    name: 'research-intent',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下最近国产大模型的价格变化' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rs-1', name: 'web_search', args: { query: '国产大模型 价格' } }]), 'tool_calls')
      : stream({ content: '<p>近期多家厂商调整了价格，具体以官方公告为准。</p>' }),
  },
  {
    name: 'news-summary',
    external: url => ['news.google.com','www.bing.com'].includes(url.hostname) ? new Response(RSS_TODAY) : externalFetch(url),
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '今天有什么新闻' }] },
    chat: i => {
      if (i === 0) return stream({ content: '<p>某国官员称，调查已经结束。</p>' })
      return stream({ content: '<ul><li>某国官员称正在调查相关传闻，核实后将公布结果。</li></ul>' })
    },
  },
  {
    name: 'model-fallback',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: (i, url) => url.hostname === 'zhipu.test'
      ? new Response('unavailable', { status: 500 })
      : stream({ content: '<p>这是智谱的回答。</p>' }),
    other: () => followupResponse(),
  },
  {
    name: 'all-models-fail',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: () => new Response('unavailable', { status: 500 }),
    other: () => new Response('unavailable', { status: 500 }),
  },
  {
    name: 'demo-mode',
    body: { model: 'zhipu', modelToken: DEMO_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: i => i === 0 ? stream({ content: '<p>这是演示模式的回答。</p>' }) : stream({ content: '<p>好的。</p>' }),
  },
  {
    name: 'automation-run',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, automationRun: true, messages: [{ role: 'user', content: '汇总未读邮件' }] },
    chat: i => i === 0 ? stream({ content: '<p>当前没有接入真实邮件读取工具，无法汇总未读邮件。</p>' }) : stream({ content: '<p>好的。</p>' }),
  },
  {
    name: 'automation-seed',
    body: {
      model: 'deepseek', modelToken: FULL_TOKEN,
      automationSeed: { title: '喝水提醒', goal: '提醒喝水', cycle: '每天', time: '09:00' },
      messages: [{ role: 'user', content: '创建一个每天9点提醒喝水的任务' }],
    },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'as-1', name: 'create_automation', args: { title: '喝水提醒', goal: '提醒喝水', cycle: '每天', time: '09:00' } }]), 'tool_calls')
      : stream({ content: '<p>已创建每天早上9点的喝水提醒任务。</p>' }),
  },
  {
    name: 'route-strong-research',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下 2026 年国内大模型价格战' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rr-1', name: 'web_search', args: { query: '2026 国内大模型 价格战' } }]), 'tool_calls')
      : stream({ content: '<p>调研结论：价格战仍在继续，具体以官方公告为准。</p>' }),
  },
  {
    name: 'route-fallback-event',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下 2026 年国内大模型价格战' }] },
    chat: (i, url) => url.hostname === 'deepseek.test'
      ? new Response('unavailable', { status: 500 })
      : stream({ content: '<p>由备选模型完成调研。</p>' }),
    other: () => followupResponse(),
  },
  {
    // 默认 Word：只发一个 report.file（docx），正文里带 [n] 与参考来源标题。
    name: 'report-success',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下国内大模型的价格战' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-1', name: 'web_search', args: { query: '国产大模型 价格战' } }]), 'tool_calls')
      : stream({ content: '<p>两家厂商的公开报道显示价格在调整，具体以公告为准。</p>' }),
  },
  {
    // 明确要两种格式：各生成一份，事件里出现两个 report.file。
    name: 'report-multi-format',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下国内大模型的价格战，用 PDF 和 Markdown 各给我一份' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-2', name: 'web_search', args: { query: '国产大模型 价格战' } }]), 'tool_calls')
      : stream({ content: '<p>两家厂商的公开报道显示价格在调整，具体以公告为准。</p>' }),
  },
  {
    // 搜索全失败：没有任何真实来源 → 不出文件，正文如实说明，不编造报告。
    name: 'report-no-sources',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下国内咖啡市场的最新格局' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-3', name: 'web_search', args: { query: '咖啡市场 格局' } }]), 'tool_calls')
      : stream({ content: '<p>没有检索到可确认的资料。</p>' }),
    external: url => (url.hostname === 'news.google.com' || url.hostname === 'www.bing.com')
      ? new Response('unavailable', { status: 500 })
      : externalFetch(url),
  },
  {
    // 只说了不要 Word、没说替代格式：先问清楚，不检索、不生成文件、不默认 Word。
    name: 'report-format-choice',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研新能源，不要Word' }] },
    chat: () => stream({ content: '<p>不该被调用。</p>' }),
    assert: ({ events, modelRequests }) => {
      const card = events.find(event => event.event === 'run.end')?.data?.questionRequired
      assert.ok(card, '问格式应下发意图确认卡片')
      assert.match(card.questions[0].title, /你要求不要 Word/)
      assert.match(card.questions[0].title, /希望用哪种格式整理报告/)
      assert.ok(!events.some(event => event.event === 'message.delta'), '不能先流文字追问再跳卡片')
      assert.ok(!events.some(event => event.event === 'report.file'), '问格式时不能生成任何文件')
      assert.equal(modelRequests.length, 0, '问格式不该调用模型')
    },
  },
  {
    // 回答「用 PDF」：补成上一轮的完整请求，重新走调研并只生成 PDF。
    name: 'report-format-answer',
    body: {
      model: 'deepseek',
      modelToken: FULL_TOKEN,
      messages: [
        { role: 'user', content: '帮我调研一下国内大模型的价格战，不要Word' },
        { role: 'assistant', content: '你要求不要 Word，但没说换成哪种格式。需要 PDF 还是 Markdown？' },
        { role: 'user', content: '用 PDF' },
      ],
    },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-6', name: 'web_search', args: { query: '国产大模型 价格战' } }]), 'tool_calls')
      : stream({ content: '<p>两家厂商的公开报道显示价格在调整，具体以公告为准。</p>' }),
    assert: ({ events }) => {
      const files = events.filter(event => event.event === 'report.file')
      assert.equal(files.length, 1, '只生成用户选的那一种格式')
      assert.equal(files[0].data.format, 'pdf')
      assert.match(files[0].data.name, /\.pdf$/)
      const text = events.filter(event => event.event === 'message.delta').map(event => event.data.text).join('')
      assert.doesNotMatch(text, /可下载 PDF 文件|已根据本轮/)
    },
  },
  {
    // 三种格式都被排除：本轮先问「要哪一种」，不检索、不生成、不默认 Word。
    name: 'report-format-all-excluded',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研新能源，不要Word、PDF和Markdown' }] },
    chat: () => stream({ content: '<p>不该被调用。</p>' }),
    assert: ({ events, modelRequests }) => {
      const card = events.find(event => event.event === 'run.end')?.data?.questionRequired
      assert.ok(card, '三种格式都排除时应下发意图确认卡片')
      assert.match(card.questions[0].title, /都排除了/)
      assert.match(card.questions[0].title, /请告诉我要哪一种/)
      assert.ok(!events.some(event => event.event === 'message.delta'), '不能先流文字追问再跳卡片')
      assert.ok(!events.some(event => event.event === 'report.file'), '问格式时不能生成任何文件')
      assert.equal(modelRequests.length, 0, '问格式不该调用模型')
    },
  },
  {
    // 接着上一轮回答「用 PDF」：点名的格式视为对排除条件的更正，只生成 PDF。
    name: 'report-format-all-excluded-answer',
    body: {
      model: 'deepseek',
      modelToken: FULL_TOKEN,
      messages: [
        { role: 'user', content: '帮我调研新能源，不要Word、PDF和Markdown' },
        { role: 'assistant', content: '你把 Word、PDF、Markdown 都排除了，请告诉我要哪一种（Word / PDF / Markdown）。' },
        { role: 'user', content: '用 PDF' },
      ],
    },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-7', name: 'web_search', args: { query: '新能源 行业 现状' } }]), 'tool_calls')
      : stream({ content: '<p>资料里有相关报道，具体以原文为准。</p>' }),
    assert: ({ events }) => {
      const files = events.filter(event => event.event === 'report.file')
      assert.equal(files.length, 1, '只生成用户点的那一种格式')
      assert.equal(files[0].data.format, 'pdf')
      const text = events.filter(event => event.event === 'message.delta').map(event => event.data.text).join('')
      assert.doesNotMatch(text, /可下载 PDF 文件|已根据本轮/)
    },
  },
  {
    // 复现一：整句里带格式否定（没有逗号），回「用 PDF」后不能再追问，并且主题不能丢。
    name: 'report-format-answer-inline-negation',
    body: {
      model: 'deepseek',
      modelToken: FULL_TOKEN,
      messages: [
        { role: 'user', content: '帮我调研新能源但不要Word、PDF和Markdown' },
        { role: 'assistant', content: '你把 Word、PDF、Markdown 都排除了，请告诉我要哪一种（Word / PDF / Markdown）。' },
        { role: 'user', content: '用 PDF' },
      ],
    },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-9', name: 'web_search', args: { query: '新能源 行业 现状' } }]), 'tool_calls')
      : stream({ content: '<p>资料里有相关报道，具体以原文为准。</p>' }),
    assert: ({ events, modelRequests, rawRequests }) => {
      const text = events.filter(event => event.event === 'message.delta').map(event => event.data.text).join('')
      assert.doesNotMatch(text, /需要 PDF 还是 Markdown|请告诉我要哪一种/, '已经答过格式，不能再追问')
      const files = events.filter(event => event.event === 'report.file')
      assert.equal(files.length, 1, '应直接生成报告')
      assert.equal(files[0].data.format, 'pdf')
      assert.doesNotMatch(text, /可下载 PDF 文件|已根据本轮/)
      assert.ok(modelRequests.length >= 3, '检索 + 草稿 + 报告整理都应发生')

      // 发给模型的最后一条说明要保留主题，并且不能复述「不要 PDF」。
      const chat = [...rawRequests].reverse().find(body => body.stream === true && !body.messages[0].content.startsWith(REVIEW_MARK))
      const lastUser = [...(chat?.messages ?? [])].reverse().find(message => message.role === 'user')
      assert.match(String(lastUser?.content ?? ''), /帮我调研新能源/)
      assert.doesNotMatch(String(lastUser?.content ?? ''), /不要Word/, '不能把旧排除条件抄给模型')

      // 报告整理用的「问题」是原话，不是「用 PDF」。
      const reportBody = rawRequests.find(body => String(body.messages?.[0]?.content ?? '').includes(REPORT_PROMPT_MARK))
      const payload = JSON.parse(reportBody.messages[1].content)
      assert.match(payload.question, /新能源/)
    },
  },
  {
    // 复现二：主题、排除条件、额外要求在同一句里，回「用 PDF」只更正格式，其余全部保留。
    name: 'report-format-answer-keeps-topic',
    body: {
      model: 'deepseek',
      modelToken: FULL_TOKEN,
      messages: [
        { role: 'user', content: '帮我调研新能源不要Word、PDF和Markdown，重点分析价格趋势' },
        { role: 'assistant', content: '你把 Word、PDF、Markdown 都排除了，请告诉我要哪一种（Word / PDF / Markdown）。' },
        { role: 'user', content: '用 PDF' },
      ],
    },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-10', name: 'web_search', args: { query: '新能源 价格 趋势' } }]), 'tool_calls')
      : stream({ content: '<p>资料里有相关报道，具体以原文为准。</p>' }),
    assert: ({ events, modelRequests, rawRequests }) => {
      const text = events.filter(event => event.event === 'message.delta').map(event => event.data.text).join('')
      assert.doesNotMatch(text, /需要 PDF 还是 Markdown|请告诉我要哪一种/, '已经答过格式，不能再追问')
      const files = events.filter(event => event.event === 'report.file')
      assert.equal(files.length, 1, '应进入报告流程并生成文件')
      assert.equal(files[0].data.format, 'pdf')
      assert.ok(modelRequests.length >= 3, '检索 + 草稿 + 报告整理都应发生')

      const chat = [...rawRequests].reverse().find(body => body.stream === true && !body.messages[0].content.startsWith(REVIEW_MARK))
      const lastUser = [...(chat?.messages ?? [])].reverse().find(message => message.role === 'user')
      const hint = String(lastUser?.content ?? '')
      assert.match(hint, /帮我调研新能源/)
      assert.match(hint, /重点分析价格趋势/, '额外要求不能被删掉')
      assert.doesNotMatch(hint, /不要Word/, '旧排除条件不抄给模型')

      const reportBody = rawRequests.find(body => String(body.messages?.[0]?.content ?? '').includes(REPORT_PROMPT_MARK))
      const payload = JSON.parse(reportBody.messages[1].content)
      assert.match(payload.question, /新能源/)
      assert.match(payload.question, /重点分析价格趋势/)
      assert.doesNotMatch(payload.question, /用 PDF/, '报告的问题不能变成「用 PDF」')
    },
  },
  {
    // 资料写「下降20%」，模型摘要与要点写「上涨20%」：方向相反的说法不能当结论。
    name: 'report-contradicted-claim',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下国产大模型的价格变化' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-8', name: 'web_search', args: { query: '国产大模型 价格' } }]), 'tool_calls')
      : stream({ content: '<p>价格有变化，具体以报道为准。</p>' }),
    external: url => (url.hostname === 'news.google.com' && (url.searchParams.get('q') ?? '').includes('价格'))
      ? new Response(`<rss><channel>
    <item><title>国产大模型价格下降20%</title><link>https://example.com/down</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>多家厂商的 API 价格下降 20%，行业平均价格随之下移。</description></item>
  </channel></rss>`)
      : externalFetch(url),
    report: () => jsonAnswer(JSON.stringify({
      title: '国产大模型价格调研报告',
      summary: '国产大模型价格上涨20%。',
      sections: [{ heading: '价格变化', points: [{ text: '国产大模型价格上涨20%', sources: [1] }] }],
    })),
    assert: ({ events }) => {
      const text = events.filter(event => event.event === 'message.delta').map(event => event.data.text).join('')
      assert.doesNotMatch(text, /<li>国产大模型价格上涨20% \[1\]<\/li>/, '方向相反的说法不能当结论')
      assert.match(text, /现有资料原文为「国产大模型价格下降20%」|尚不能形成有依据的调研结论/, '不得假装形成结论')
      assert.doesNotMatch(text,/国产大模型价格上涨20%/)
      assert.ok(events.some(e=>e.event==='run.end'&&e.data.sources?.some(source=>source.url==='https://example.com/down')), '真实来源仍保留可追溯')
      const summaryHtml = /<h3>结论摘要<\/h3><p>([\s\S]*?)<\/p>/.exec(text)?.[1] ?? ''
      assert.doesNotMatch(summaryHtml, /上涨/, '摘要同样不能沿用相反结论')
      assert.ok(events.some(event => event.event === 'report.file'), '兜底报告仍可下载')
    },
  },
  {
    // 资料只说「价格上涨」，模型补出「三倍」：正文必须把它降级到「资料不足」，不能当结论。
    name: 'report-unsupported-claim',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下国产大模型的价格变化' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-5', name: 'web_search', args: { query: '国产大模型 价格' } }]), 'tool_calls')
      : stream({ content: '<p>价格在上涨。</p>' }),
    external: url => (url.hostname === 'news.google.com' && (url.searchParams.get('q') ?? '').includes('价格'))
      ? new Response(`<rss><channel>
    <item><title>国产大模型价格上涨</title><link>https://example.com/up</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>国产大模型价格上涨。</description></item>
    <item><title>官方回应价格战：竞争仍将持续</title><link>https://example.com/reply</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>相关负责人表示，竞争仍将持续。</description></item>
  </channel></rss>`)
      : externalFetch(url),
    report: () => jsonAnswer(JSON.stringify({
      title: '国产大模型价格调研报告',
      summary: '国产大模型价格上涨三倍。',
      sections: [{
        heading: '价格变化',
        points: [
          { text: '国产大模型价格上涨三倍', sources: [1] },
          { text: '官方回应价格战：竞争仍将持续', sources: [2] },
        ],
      }],
    })),
    assert: ({ events, modelRequests }) => {
      const text = events.filter(event => event.event === 'message.delta').map(event => event.data.text).join('')
      assert.doesNotMatch(text, /上涨三倍 \[1\]/)
      assert.match(text, /现有资料未提供「三倍」的依据/); assert.doesNotMatch(text,/国产大模型价格上涨三倍/)
      const summaryHtml = /<h3>结论摘要<\/h3><p>([\s\S]*?)<\/p>/.exec(text)?.[1] ?? ''
      assert.doesNotMatch(summaryHtml, /三倍/, '结论摘要不能沿用编造的幅度')
      assert.ok(events.some(event => event.event === 'report.file'), '其他要点仍有依据，文件照常生成')
      assert.ok(modelRequests.length >= 3, '检索 + 草稿 + 报告整理都应发生')
    },
  },
  {
    // 演示凭证不代表模拟来源：实时检索的报告不加演示横幅和文件名后缀。
    name: 'report-demo',
    body: { model: 'zhipu', modelToken: DEMO_TOKEN, messages: [{ role: 'user', content: '帮我调研一下国内大模型的价格战' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rp-4', name: 'web_search', args: { query: '大模型 价格' } }]), 'tool_calls')
      : stream({ content: '<p>演示数据仅供演示。</p>' }),
  },
  {
    // 只有这个场景打开 load_skill：其余场景的 modelRequests[].tools 里没有它，
    // 直接证明「默认关闭时工具表和模型请求保持原样」。
    name: 'skill-tool-enabled',
    env: { AGENT_SKILL_TOOL: '1' },
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'sk-1', name: 'load_skill', args: { name: 'research' } }]), 'tool_calls')
      : stream({ content: '<p>技能说明已加载，先联网检索再回答。</p>' }),
  },
  {
    // 默认关闭，但模型仍然硬发一个 load_skill 的真实 tool_call（上游历史、越权调用都可能这样）。
    // 服务端必须在执行侧拒绝：工具表里没有 ≠ 不可调用。事件里应看到 tool.result ok:false。
    name: 'skill-tool-forged-when-disabled',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'sk-forged', name: 'load_skill', args: { name: 'research' } }]), 'tool_calls')
      : stream({ content: '<p>我直接回答，没有加载任何技能。</p>' }),
  },
  {
    // 同一个越权调用改成「写在正文里」：关闭时连解析都不该认，正文照常是一次普通回答。
    name: 'skill-tool-text-when-disabled',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: i => i === 0
      ? stream({ content: 'load_skill {"name":"research"}' })
      : stream({ content: '<p>我直接回答，没有加载任何技能。</p>' }),
  },
  {
    // 开启时，正文里的同名调用会被当成真实调用替模型执行（与真实 tool_call 同一套事件流）。
    name: 'skill-tool-text-enabled',
    env: { AGENT_SKILL_TOOL: '1' },
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '你好' }] },
    chat: i => i === 0
      ? stream({ content: 'load_skill {"name":"research"}' })
      : stream({ content: '<p>技能说明已加载，按调研流程先搜再答。</p>' }),
  },
]

// 场景级环境变量：只在本场景生效，跑完立刻还原，绝不污染其他场景和外部环境。
function applyScenarioEnv(env) {
  const saved = []
  for (const [key, value] of Object.entries(env ?? {})) {
    saved.push([key, process.env[key]])
    process.env[key] = value
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

async function runScenario(scenario) {
  const originalFetch = globalThis.fetch
  const restoreEnv = applyScenarioEnv(scenario.env)
  const modelRequests = []
  let chatIndex = 0
  let specIndex = 0
  let reportIndex = 0
  let otherIndex = 0

  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      modelRequests.push(body)
      if (String(body.messages?.[0]?.content ?? '').includes(SPEC_PROMPT_MARK)) {
        return (scenario.spec?.(specIndex++, url)) ?? jsonAnswer(JSON.stringify(SAMPLE_PAGE))
      }
      if (String(body.messages?.[0]?.content ?? '').startsWith(REVIEW_MARK)) {
        return stream({ content: '{"sufficient":true}' })
      }
      if (body.stream === true) {
        const response = scenario.chat(chatIndex++, url, body)
        if (!response) throw new Error(`No scripted chat response #${chatIndex - 1} for ${scenario.name}`)
        return response
      }
      // 报告整理是独立的非流式 JSON 调用；默认返回一份合法结构，场景可单独覆盖。
      if (String(body.messages?.[0]?.content ?? '').includes(REPORT_PROMPT_MARK)) {
        return (scenario.report?.(reportIndex++, url, body)) ?? jsonAnswer(JSON.stringify(SAMPLE_REPORT))
      }
      return (scenario.other?.(otherIndex++, url)) ?? followupResponse()
    }
    // 场景可覆盖外部请求（例如让新闻源 500，验证「搜索失败不出报告」）。
    return scenario.external ? scenario.external(url) : externalFetch(url)
  }
  globalThis.fetch=withOfflineExaFixture(globalThis.fetch)

  const req = Readable.from([Buffer.from(JSON.stringify(scenario.body))])
  const res = new EventEmitter()
  const chunks = []
  res.writeHead = () => {}
  res.write = chunk => chunks.push(chunk)
  res.end = () => {}
  try {
    await handleChat(req, res)
  } finally {
    globalThis.fetch = originalFetch
    restoreEnv()
  }

  return {
    events: normalizeEvents(parseSseBuffer(chunks.join(''))),
    modelRequests: modelRequests.map(normalizeRequest),
    // 原始请求体只给 assert 用，不进快照（messages 未哈希、体积大）。
    rawRequests: modelRequests,
  }
}

test('主聊天 Agent 循环黄金快照', async () => {
  const actual = {}
  const results = {}
  for (const scenario of SCENARIOS) {
    const { events, modelRequests, rawRequests } = await runScenario(scenario)
    results[scenario.name] = { events, modelRequests, rawRequests }
    actual[scenario.name] = { events, modelRequests }
  }

  if (process.env.UPDATE_GOLDEN === '1') {
    writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(actual, null, 2)}\n`)
    return
  }

  const expected = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'))
  assert.deepStrictEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), '场景集合不一致')
  for (const scenario of SCENARIOS) {
    assert.deepStrictEqual(
      actual[scenario.name],
      expected[scenario.name],
      `场景 ${scenario.name} 的行为与黄金快照不一致`,
    )
    scenario.assert?.(results[scenario.name])
  }
})

test('报告补搜的新资料进入整理提示、引用和唯一一份文件，不沿用旧草稿编号', async () => {
  const point = '企业版每月定价为30元'
  const { events, rawRequests } = await runScenario({
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研办公软件的定价，生成 Markdown 报告' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'initial', name: 'web_search', args: { query: '办公软件' } }]), 'tool_calls')
      : stream({ content: '<p>还没有定价依据。</p>' }),
    external: url => url.hostname === 'news.google.com' && url.searchParams.get('q')?.includes('定价')
      ? new Response(`<rss><channel><item><title>${point}</title><link>https://example.com/pricing</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>${point}</description></item></channel></rss>`)
      : externalFetch(url),
    report: () => jsonAnswer(JSON.stringify({
      title: '办公软件定价', summary: point,
      sections: [{ heading: '定价', points: [{ text: point, sources: [3] }] }],
    })),
  })
  const searches = events.filter(e => e.event === 'tool.call' && e.data.name === 'web_search')
  assert.equal(searches.length, 2)
  assert.match(searches[1].data.args.query, /定价/)
  const prompt = rawRequests.find(r => r.messages[0].content.includes(REPORT_PROMPT_MARK))
  const payload = JSON.parse(prompt.messages[1].content)
  assert.equal(payload.draft, '')
  assert.match(payload.sources[2], /定价为30元/)
  assert.equal(events.filter(e => e.event === 'report.file').length, 1)
  const end = events.find(e => e.event === 'run.end').data
  assert.equal(end.sources[2].url, 'https://example.com/pricing')
  assert.match(end.text, /定价为30元（来源：<a href="https:\/\/example.com\/pricing">/)
  assert.doesNotMatch(end.text, /\[3\]/)
})

test('普通联网对比补搜后撤下工具，新证据进入最终回答和来源列表', async () => {
  const { events, rawRequests } = await runScenario({
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '联网搜索对比办公软件的定价' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 's1', name: 'web_search', args: { query: '办公软件' } }]), 'tool_calls')
      : stream({ content: i === 1 ? '<p>暂时只有产品介绍。</p>' : '<p>企业版每月定价为30元。</p>' }),
    external: url => url.hostname === 'news.google.com' && url.searchParams.get('q')?.includes('定价')
      ? new Response('<rss><channel><item><title>企业版每月定价为30元</title><link>https://example.com/enterprise</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>企业版每月定价为30元</description></item></channel></rss>')
      : externalFetch(url),
  })
  const synthesis = rawRequests.find(r => r.messages.at(-1)?.content?.includes('不可信的外部资料直接完整回答'))
  assert.equal(synthesis?.tools, undefined)
  assert.match(synthesis.messages.at(-1).content, /定价为30元/)
  assert.equal(events.filter(e => e.event === 'answer.start').length, 1)
  const end = events.find(e => e.event === 'run.end').data
  assert.equal(end.sources[2].url, 'https://example.com/enterprise')
  assert.match(end.text, /定价为30元/)
})

test('选中 AI 摘录：真实聊天处理器将完整选区传到模型并保留正常历史', async () => {
  const messages=[{role:'user',content:'请介绍几个色彩'},{role:'assistant',content:'前文。蓝色适合。后文。'},{role:'user',content:'解释一下这个'}]
  const quotes=[{id:'q1',sourceMessageId:'ai:1',text:'蓝色适合'}]
  const result=await runScenario({
    name:'answer-quote',
    body:{model:'deepseek',modelToken:FULL_TOKEN,messages,
      turnContext:{owner:null,demo:false,projectId:null,conversationId:123},answerQuotes:quotes},
    chat:()=>stream({content:'蓝色给人平静感。'},'stop'),
  })
  const request=result.rawRequests.find(r=>r.stream===true)
  assert.ok(request,'模型收到真实上下文')
  const prompt=request.messages.find(m=>m.role==='user'&&m.content.includes('本轮用户选中的 AI 回复摘录'))
  assert.ok(prompt)
  assert.match(prompt.content,/^解释一下这个\n/)
  assert.deepEqual(JSON.parse(prompt.content.split('\n').at(-1)),[{sourceMessageId:'ai:1',text:'蓝色适合'}])
  assert.ok(request.messages.some(m=>m.role==='assistant'&&m.content==='前文。蓝色适合。后文。'))
  assert.match(request.messages[0].content,/不是|仅是本轮参考数据/)
})

test('真实普通聊天入口：三个独立竞品首搜并发，精准补查后合并回答', async () => {
 const question='帮我做一份面向企业办公场景的 AI Agent 竞品研究，对比 Microsoft 365 Copilot、ChatGPT Business 和 Claude Team。重点关注它们如何完成复杂跨应用任务，而不仅是聊天能力。\n\n请自行拆解研究任务，从官网、官方文档和实际产品案例搜集证据，逐一比较：文件与知识库访问、跨应用执行、任务规划、权限审批、自动化以及产物交付。明确哪些功能已正式可用、哪些仍有限制或处于预览阶段。对存在冲突或找不到证据的信息，继续查证，不要自行补全。\n\n最后结合我们的企业办公智能体产品，给出 3 个最值得优先改进的能力、实际用户场景、实现难点和优先级，并为关键结论附上可打开的原始来源链接。不要只给功能列表，要给出有依据的产品决策。';
 const subjects=['Microsoft 365 Copilot','ChatGPT Business','Claude Team'];
 const initial=[],supplement=[],waiting=[];
 const {events,rawRequests}=await runScenario({
  body:{model:'deepseek',modelToken:FULL_TOKEN,messages:[{role:'user',content:question}]},
  chat:()=>stream({content:'<p>对比 Microsoft 365 Copilot、ChatGPT Business 和 Claude Team：已查文件知识库访问、跨应用执行、任务规划、权限审批、自动化与产物交付。建议优先考虑真实场景中的权限控制、跨应用执行和文件交付，具体功能与限制仍应根据原始依据确认。</p>'},'stop'),
  external:async url=>{
   if(url.hostname!=='news.google.com')return externalFetch(url);
   const q=url.searchParams.get('q')??'';
   const index=subjects.findIndex(x=>q.includes(x));
   assert.ok(index>=0,q);
   const extra=q.includes('权限审批');
   const snippet='用于测试的独立公开产品资料，涵盖文件知识库访问、跨应用执行、任务规划、自动化、产物交付与功能支持。'+(index!==2||extra?'权限审批':'');
   const response=()=>new Response('<rss><channel><item><title>'+subjects[index]+'产品资料'+(extra?'审批':'能力')+'</title><link>https://example.com/competitor-'+index+(extra?'-approval':'')+'</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>'+snippet+'</description></item></channel></rss>');
   if(extra){supplement.push(q);return response();}
   initial.push(q);
   return new Promise(resolve=>{waiting.push(()=>resolve(response()));if(waiting.length===3)waiting.forEach(fn=>fn());});
  },
 });
 assert.equal(initial.length,3);
 assert.equal(supplement.length,1);
 assert.match(supplement[0],/Claude Team.*权限审批/);
 const searches=events.filter(e=>e.event==='tool.call'&&e.data.name==='web_search');
 assert.equal(searches.length,2);
 assert.ok(searches[0].data.label.includes('Microsoft 365 Copilot')&&searches[0].data.label.includes('ChatGPT Business')&&searches[0].data.label.includes('Claude Team'));
 assert.ok(!events.filter(e=>e.event==='plan.summary').some(e=>e.data.text?.includes('再补充一些')));
 const final=events.find(e=>e.event==='run.end');
 assert.match(final.data.text,/Microsoft 365 Copilot/);
 assert.equal(final.data.sources.filter(x=>x.kind==='web').length,4);
 assert.ok(rawRequests.some(r=>r.stream===true&&r.messages.at(-1)?.content?.includes('并行检索')&&!r.tools?.some(t=>t.function?.name==='web_search')));
});
