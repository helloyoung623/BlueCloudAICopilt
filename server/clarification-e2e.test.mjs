// 意图确认卡片的结构化续接端到端链路（mock 上游模型，只验证服务端真实行为）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.ZHIPU_API_KEY = 'test-key-for-local-agent-tests'
process.env.ZHIPU_BASE_URL = 'http://localhost:9876'
process.env.DEEPSEEK_API_KEY = 'test-key-for-local-agent-tests-deepseek'
process.env.DEEPSEEK_BASE_URL = 'http://localhost:9876'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-local-agent-tests'
const { handleChat } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { readContinuationToken } = await import('./continuation-token.mjs')

const MODEL_TOKEN = issueModelToken({ secret: process.env.MODEL_SWITCH_SECRET, ttlMs: 60 * 60 * 1000 })

function sseStream(delta) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
}
function toolCallStream(name, args, id = 'call_1') {
  return sseStream({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
}
function textStream(text) {
  return sseStream({ content: text })
}

async function runChat(body, { modelScript }) {
  const originalFetch = globalThis.fetch
  let streamCalls = 0
  globalThis.fetch = async (input, options) => {
    const url = new URL(input)
    const payload = JSON.parse(options.body ?? '{}')
    if (url.hostname === 'icons.kubai.design') return Response.json({ data: [] })
    if (url.hostname === 'localhost') {
      if (!payload.stream) {
        if (String(payload.messages?.[0]?.content ?? '').startsWith('你是「意图确认」判定器')) {
          return Response.json({ choices: [{ message: { content: JSON.stringify({ needsInput: false, questions: [] }) } }] })
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify({ questions: [] }) } }] })
      }
      return modelScript(streamCalls++, payload)
    }
    throw new Error(`Unexpected request: ${url.hostname}`)
  }
  try {
    const req = Readable.from([Buffer.from(JSON.stringify({ model: 'zhipu', modelToken: MODEL_TOKEN, ...body }))])
    const res = new EventEmitter()
    const chunks = []
    res.writeHead = () => {}
    res.write = chunk => chunks.push(chunk)
    res.end = () => {}
    await handleChat(req, res)
    return chunks.join('')
      .split('\n\n').filter(Boolean).map(block => {
        const lines = block.split('\n')
        const event = lines.find(line => line.startsWith('event: '))?.slice(7).trim()
        const data = JSON.parse(lines.find(line => line.startsWith('data: '))?.slice(6).trim() ?? '{}')
        return { event, data }
      })
  } finally {
    globalThis.fetch = originalFetch
  }
}

const ORIGINAL = '创建一个自动化任务，每天早上汇总未读邮件'
const CARD_INTRO = '好的，我先确认一下任务的执行条件。'

test('缺时间弹卡 → 选 09:00 → 创建成功，已知标题/目标/周期不丢', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: ORIGINAL }] }, {
    modelScript: () => toolCallStream('create_automation', {
      title: '汇总未读邮件', goal: '汇总未读邮件', cycle: '每天',
    }),
  })
  const end = first.find(e => e.event === 'run.end')
  assert.equal(first.some(e => e.event === 'answer.start'), false, '不能先输出文字追问')
  assert.deepEqual(end.data.questionRequired.questions, [{
    id: '0', title: '希望每天几点执行？', type: 'single',
    options: ['08:00', '09:00', '10:00'], allowOther: true,
  }])
  const token = end.data.questionRequired.continuation.token
  assert.equal(readContinuationToken(token).source, 'automation')

  const second = await runChat({
    messages: [
      { role: 'user', content: ORIGINAL },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '希望每天几点执行？\n09:00' },
    ],
    continuation: {
      token,
      answers: { '0': { values: ['09:00'], other: '', otherSelected: false, text: '', skipped: false } },
    },
  }, {
    // 模型续接时故意漏了 title / cycle / time，服务端要用已知参数补齐
    modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件' }),
  })
  const created = second.find(e => e.event === 'tool.result' && e.data.output?.created === true)
  assert.ok(created, '应创建成功')
  assert.equal(created.data.output.automation.time, '09:00')
  assert.equal(created.data.output.automation.cycle, '每天')
  assert.equal(created.data.output.automation.title, '汇总未读邮件')
  assert.equal(created.data.output.automation.goal, '汇总未读邮件')
  assert.equal(second.some(e => e.data?.questionRequired), false)
})

test('缺多项时所有缺项放进一张卡，回答后创建成功', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: '创建一个自动化任务，汇总未读邮件' }] }, {
    modelScript: () => toolCallStream('create_automation', { title: '汇总未读邮件', goal: '汇总未读邮件' }),
  })
  const card = first.at(-1).data.questionRequired
  assert.deepEqual(card.questions.map(q => q.title), ['希望多久执行一次？', '希望几点执行？'])
  assert.equal(card.questions[0].type, 'single')
  assert.equal(card.questions[1].type, 'single')

  const second = await runChat({
    messages: [
      { role: 'user', content: '创建一个自动化任务，汇总未读邮件' },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '希望多久执行一次？\n每天\n\n希望几点执行？\n09:00' },
    ],
    continuation: {
      token: card.continuation.token,
      answers: {
        '0': { values: ['每天'], skipped: false },
        '1': { values: ['09:00'], skipped: false },
      },
    },
  }, { modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件' }) })
  const created = second.find(e => e.event === 'tool.result' && e.data.output?.created === true)
  assert.ok(created)
  assert.equal(created.data.output.automation.cycle, '每天')
  assert.equal(created.data.output.automation.time, '09:00')
})

test('自定义时间通过「其他」填写也能创建成功', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: ORIGINAL }] }, {
    modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件', cycle: '每天' }),
  })
  const token = first.at(-1).data.questionRequired.continuation.token
  const second = await runChat({
    messages: [
      { role: 'user', content: ORIGINAL },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '希望每天几点执行？\n15:30' },
    ],
    continuation: {
      token,
      answers: { '0': { values: [], other: '15:30', otherSelected: true, text: '', skipped: false } },
    },
  }, { modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件', cycle: '每天' }) })
  const created = second.find(e => e.event === 'tool.result' && e.data.output?.created === true)
  assert.ok(created)
  assert.equal(created.data.output.automation.time, '15:30')
})

test('用户跳过时不补默认值、不重复弹卡、不调用创建工具', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: ORIGINAL }] }, {
    modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件', cycle: '每天' }),
  })
  const token = first.at(-1).data.questionRequired.continuation.token
  const second = await runChat({
    messages: [
      { role: 'user', content: ORIGINAL },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '已跳过' },
    ],
    continuation: { token, answers: {}, skipped: true },
  }, { modelScript: () => { throw new Error('跳过轮不应调用模型') } })
  assert.equal(second.some(e => e.data?.questionRequired), false)
  assert.equal(second.some(e => e.event === 'tool.call'), false)
  assert.match(second.at(-1).data.text, /跳过了必要信息|没有替您补默认值/)
})

test('「立即执行」与新建任务弹窗不受影响', async () => {
  const run = await runChat({
    messages: [{ role: 'user', content: '汇总未读邮件' }],
    automationRun: true,
  }, { modelScript: () => textStream('<p>本次执行没有读取到未读邮件。</p>') })
  assert.equal(run.some(e => e.data?.questionRequired), false)
  assert.equal(run.some(e => e.data?.name === 'create_automation'), false)

  const dialog = await runChat({
    messages: [{ role: 'user', content: '新建自动化任务' }],
    automationSeed: { title: '汇总未读邮件', goal: '汇总未读邮件', cycle: '每天', time: '09:00', weekdays: [], monthDays: [] },
  }, { modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件' }) })
  assert.equal(dialog.some(e => e.data?.questionRequired), false)
  assert.equal(dialog.find(e => e.event === 'tool.result')?.data.output.created, true)
  assert.equal(dialog.find(e => e.event === 'tool.result')?.data.output.automation.time, '09:00')
})
