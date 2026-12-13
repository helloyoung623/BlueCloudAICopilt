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

// RSS 假数据：news-summary 必须给出「今天」的发布时间才能通过服务端过滤；
// research-intent 不是今日新闻，固定一个旧时间即可。
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
const published = new Date(`${day}T00:00:00+08:00`).toUTCString()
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
  if (url.hostname === 'feeds.bbci.co.uk' || url.hostname === 'www.theguardian.com') return new Response(RSS_TODAY)
  throw new Error(`Unexpected external request: ${url.hostname}${url.pathname}`)
}

// ── 归一化 ────────────────────────────────────────────────────────────────────
function normalizeText(text) {
  return String(text ?? '')
    .replace(/【当前时间】[^。]*。/g, '【当前时间】X。')
    .split(published).join('<TODAY>')
    .split(day).join('<TODAY>')
}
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
      return { event, data: walk(copy) }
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
    body: { model: 'deepseek', modelToken: FULL_TOKEN, workbench: true, messages: [{ role: 'user', content: '构建项目管理工作台' }] },
    chat: () => stream({ content: '' }),
    spec: () => jsonAnswer(JSON.stringify(SAMPLE_PAGE)),
  },
  {
    name: 'research-intent',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '帮我调研一下最近国产大模型的价格变化' }] },
    chat: i => i === 0
      ? stream(toolDelta([{ id: 'rs-1', name: 'web_search', args: { query: '国产大模型 价格' } }]), 'tool_calls')
      : stream({ content: '<p>近期多家厂商调整了价格，具体以官方公告为准。</p>' }),
  },
  {
    name: 'news-summary',
    body: { model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '今天有什么新闻' }] },
    chat: i => {
      if (i === 0) return stream(toolDelta([{ id: 'nw-1', name: 'web_search', args: { query: '今日新闻', freshness: 'today' } }]), 'tool_calls')
      if (i === 1) return stream({ content: '<p>某国官员称，调查已经结束。</p>' })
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
  let otherIndex = 0

  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      modelRequests.push(body)
      if (body.stream === true) {
        const response = scenario.chat(chatIndex++, url)
        if (!response) throw new Error(`No scripted chat response #${chatIndex - 1} for ${scenario.name}`)
        return response
      }
      if (String(body.messages?.[0]?.content ?? '').includes(SPEC_PROMPT_MARK)) {
        return (scenario.spec?.(specIndex++, url)) ?? jsonAnswer(JSON.stringify(SAMPLE_PAGE))
      }
      return (scenario.other?.(otherIndex++, url)) ?? followupResponse()
    }
    return externalFetch(url)
  }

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
  }
}

test('主聊天 Agent 循环黄金快照', async () => {
  const actual = {}
  for (const scenario of SCENARIOS) {
    actual[scenario.name] = await runScenario(scenario)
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
  }
})
