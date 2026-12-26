// 审批恢复入口的真实 handler 测试。
// 与浏览器 mock 不同：这里先真实跑 handleChat 让 LangGraph 在危险工具前 interrupt，
// 拿到真实 threadId / approvalId，再直接调用 handleChatResume，断言工具实际执行次数。
// 全程用无副作用的测试删除工具（AGENT_TEST_TOOLS=1）+ MemorySaver，不碰真实数据，
// 也没有 DATABASE_URL：只证明单进程保证，不冒充跨进程 / 持久原子防重。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { MemorySaver } from '@langchain/langgraph'

process.env.ZHIPU_API_KEY = 'zhipu-resume-test-key-000000000000000'
process.env.ZHIPU_BASE_URL = 'https://zhipu.test'
process.env.DEEPSEEK_API_KEY = 'deepseek-resume-test-key-0000000000000'
process.env.DEEPSEEK_BASE_URL = 'https://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-chat-resume-tests-0123456789'
process.env.AGENT_TEST_TOOLS = '1'
delete process.env.VERCEL_ENV
delete process.env.DATABASE_URL
delete process.env.SEARCH_API_KEY
process.env.BRAVE_SEARCH_API_KEY = ''

const { handleChat, handleChatResume, handleApprovalStatus, inspectApprovalStatus, statusFromRecord, setApprovalStoreForTests, resetApprovalStoreForTests, setResumeFailureStageForTests, resetResumeFailureStageForTests } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { setCheckpointerForTests, resetCheckpointerForTests } = await import('./checkpointer.mjs')
const { createMemoryApprovalStore, DEFAULT_LEASE_MS, idempotencyKeyFor } = await import('./approval-store.mjs')

const SECRET = process.env.MODEL_SWITCH_SECRET
// 有效期测试会把 Date.now 前移 25h，token 必须仍有效，否则会先撞 403 而非 410。
const FULL_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 48 * 60 * 60 * 1000 })

// ---- 假上游模型 -----------------------------------------------------------
const sseLine = obj => `data: ${JSON.stringify(obj)}\n\n`
function stream(delta, finishReason) {
  let payload = sseLine({ choices: [{ delta, ...(finishReason ? { finish_reason: finishReason } : {}) }] })
  payload += 'data: [DONE]\n\n'
  return new Response(payload)
}
const followUp = () => Response.json({ choices: [{ message: { content: JSON.stringify({ questions: [] }) }, finish_reason: 'stop' }] })
const toolDelta = calls => ({
  tool_calls: calls.map((c, i) => ({
    index: i, id: c.id, type: 'function',
    function: { name: c.name, arguments: JSON.stringify(c.args) },
  })),
})
const delCall = (id, noteId) => ({ id, name: 'debug_delete_note', args: { noteId } })

// ---- 假请求 / 响应 --------------------------------------------------------
function fakeReq(body) {
  return Readable.from([Buffer.from(JSON.stringify(body))])
}
function fakeRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headersSent = false
  res.chunks = []
  res.writeHead = (status, headers) => {
    res.statusCode = status
    res.headers = headers
    res.headersSent = true
    return res
  }
  res.write = chunk => { res.chunks.push(String(chunk)); return true }
  res.end = chunk => { if (chunk) res.chunks.push(String(chunk)); res.ended = true; return res }
  res.raw = () => res.chunks.join('')
  return res
}
function parseSse(text) {
  const out = []
  for (const block of text.split('\n\n')) {
    let type = 'message'
    let data
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) type = line.slice(6).trim()
      else if (line.startsWith('data:')) data = line.slice(5).trim()
    }
    if (data) {
      try { out.push({ type, data: JSON.parse(data) }) } catch { /* 非 JSON 数据忽略 */ }
    }
  }
  return out
}

test('持久化开关已开但 DATABASE_URL 缺失时聊天/恢复 fail-closed，状态不给可点击审批', async () => {
  const previous = process.env.AGENT_APPROVAL_PERSISTENCE
  process.env.AGENT_APPROVAL_PERSISTENCE = '1'
  try {
    const chat = fakeRes()
    await handleChat(fakeReq({}), chat)
    assert.equal(chat.statusCode, 503)
    assert.equal(JSON.parse(chat.raw()).code, 'APPROVAL_PERSISTENCE_UNAVAILABLE')
    const resume = fakeRes()
    await handleChatResume(fakeReq({}), resume)
    assert.equal(resume.statusCode, 503)
    assert.equal(JSON.parse(resume.raw()).outcome, 'unknown')
    assert.equal(JSON.parse(resume.raw()).retryable, false)
    const status = fakeRes()
    await handleApprovalStatus({ url: '/api/approval-status?threadId=11111111-1111-4111-8111-111111111111&approvalId=missing' }, status)
    assert.equal(JSON.parse(status.raw()).status, 'unavailable', '不存在的记录不能变成 pending')
  } finally {
    if (previous === undefined) delete process.env.AGENT_APPROVAL_PERSISTENCE
    else process.env.AGENT_APPROVAL_PERSISTENCE = previous
  }
})

// 首轮 fetch：idx 0 发危险工具调用，让 handleChat 真实停在审批。
function installInitialFetch(noteId) {
  const original = globalThis.fetch
  const modelCalls = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      const idx = modelCalls.length
      modelCalls.push(body)
      if (body.stream === true) {
        if (idx === 0) return stream(toolDelta([delCall('call-del-1', noteId)]), 'tool_calls')
        return stream({ content: '<p>删除操作已处理。</p>' })
      }
      return followUp()
    }
    return new Response('')
  }
  return { modelCalls, restore: () => { globalThis.fetch = original } }
}

// 恢复阶段 fetch：工具已由 checkpoint 里的 pending 调用执行，模型此刻只需收尾回答；
// failAfterTool 用来模拟"工具执行完后模型失败"，验证 outcome=executed。
function installResumeFetch(failAfterTool) {
  const original = globalThis.fetch
  const modelCalls = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      const idx = modelCalls.length
      modelCalls.push(body)
      if (body.stream === true) {
        if (failAfterTool) throw new Error('恢复后模型调用失败（工具已执行）')
        return stream({ content: '<p>删除操作已处理。</p>' })
      }
      return followUp()
    }
    return new Response('')
  }
  return { modelCalls, restore: () => { globalThis.fetch = original } }
}

// 真实跑首轮，直到危险工具前 interrupt；拿到真实 threadId / approvalId。
async function createPausedApproval(options = {}) {
  const fake = installInitialFetch(options.noteId ?? 'fixture-note.txt')
  const res = fakeRes()
  try {
    await handleChat(
      fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: `删除${options.noteId ?? 'fixture-note.txt'}` }] }),
      res,
    )
  } finally {
    fake.restore()
  }
  const events = parseSse(res.raw())
  const approval = events.find(e => e.type === 'approval.required')?.data
  assert.ok(approval?.threadId, '首轮应产生 approval.required（真实中断）')
  assert.ok(approval?.approvalId, '首轮审批应带 approvalId')
  return { approval, events, modelCalls: fake.modelCalls }
}

async function callResume(body, fetchOptions = {}) {
  const fake = installResumeFetch(Boolean(fetchOptions.failAfterTool))
  const res = fakeRes()
  try {
    await handleChatResume(fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, ...body }), res)
  } finally {
    fake.restore()
  }
  const raw = res.raw()
  const isJson = res.statusCode >= 400 || String(res.headers?.['Content-Type'] ?? '').includes('json')
  return {
    status: res.statusCode,
    json: isJson ? (() => { try { return JSON.parse(raw) } catch { return {} } })() : null,
    events: isJson ? [] : parseSse(raw),
    raw,
    modelCalls: fake.modelCalls,
  }
}

// 危险工具真正执行的次数：tool.result 里 approved 且 output.deleted 的条数。
function executedDeletes(events) {
  return events.filter(e => e.type === 'tool.result'
    && e.data?.name === 'debug_delete_note'
    && e.data?.approvalStatus === 'approved'
    && e.data?.output?.deleted === true).length
}

// ---- 同批双目标（alpha / beta）真实 handler 回归辅助 ----------------------
// 首轮 fetch：一次性发两个危险工具调用，让 graph 停在第一个审批（alpha）。
function installBatchInitialFetch(noteIds) {
  const original = globalThis.fetch
  const modelCalls = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      const idx = modelCalls.length
      modelCalls.push(body)
      if (body.stream === true) {
        if (idx === 0) return stream(toolDelta(noteIds.map((id, i) => delCall(`call-batch-${i + 1}`, id))), 'tool_calls')
        return stream({ content: '<p>删除操作已处理。</p>' })
      }
      return followUp()
    }
    return new Response('')
  }
  return { modelCalls, restore: () => { globalThis.fetch = original } }
}

// 真实跑首轮，拿到同批第一项审批（alpha）。graph 此刻停在第一个危险工具前。
async function createPausedBatch(noteIds) {
  const fake = installBatchInitialFetch(noteIds)
  const res = fakeRes()
  try {
    await handleChat(
      fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: `删除${noteIds.join('和')}` }] }),
      res,
    )
  } finally {
    fake.restore()
  }
  const events = parseSse(res.raw())
  const approval = events.find(e => e.type === 'approval.required')?.data
  assert.ok(approval?.threadId, '首轮应产生 approval.required（真实中断）')
  assert.ok(approval?.approvalId, '首轮审批应带 approvalId')
  return { approval, events }
}

// 恢复事件流里出现的新审批（同批下一项）。
function nextApprovalFrom(events) {
  return events.find(e => e.type === 'approval.required')?.data ?? null
}

// 按工具自己的 approvalId 找它的 tool.result（验证不串写到另一条审批）。
function deleteResultFor(events, approvalId) {
  return events.find(e => e.type === 'tool.result' && e.data?.name === 'debug_delete_note' && e.data?.approvalId === approvalId)
}

test('重复恢复（replay）：第二次被拒，工具只执行一次', async () => {
  const { approval } = await createPausedApproval()
  const base = { threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' }
  const first = await callResume(base)
  assert.equal(first.status, 200)
  assert.equal(executedDeletes(first.events), 1, '首次批准应真实执行一次测试删除')
  const replay = await callResume(base)
  assert.equal(replay.status, 409, '重复恢复必须被拒')
  assert.equal(replay.json?.code, 'APPROVAL_ALREADY_CONSUMED')
  assert.equal(executedDeletes(replay.events), 0, '重复恢复不得再次执行工具')
  assert.equal(replay.json?.retryable, false)
})

test('并发恢复：两次同时请求，只执行一次工具，另一次被拒', async () => {
  const { approval } = await createPausedApproval()
  const base = { threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' }
  // 两个请求同时进入 handler；同步段先到的置 running/processed，后到的被 409 挡下。
  const [a, b] = await Promise.all([callResume(base), callResume(base)])
  const statuses = [a.status, b.status].sort()
  assert.deepEqual(statuses, [200, 409], '并发下只能一个成功、一个被拒')
  const total = executedDeletes(a.events) + executedDeletes(b.events)
  assert.equal(total, 1, '并发恢复总共只能执行一次测试删除')
})

test('过期恢复：超过有效期直接 410，工具零执行', async () => {
  const realNow = Date.now
  let offset = 0
  Date.now = () => realNow() + offset
  try {
    const { approval } = await createPausedApproval()
    offset = 25 * 60 * 60 * 1000 // 超过 24h 有效期
    const res = await callResume({ threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' })
    assert.equal(res.status, 410)
    assert.equal(res.json?.code, 'APPROVAL_EXPIRED')
    assert.equal(res.json?.outcome, 'not_executed')
    assert.equal(res.json?.retryable, false)
    assert.equal(executedDeletes(res.events), 0, '过期不得执行任何工具')
  } finally {
    Date.now = realNow
  }
})

test('执行前失败：无效凭证 403，明确 not_executed + retryable，工具零执行', async () => {
  const { approval } = await createPausedApproval()
  const fake = installResumeFetch(false)
  const res = fakeRes()
  try {
    await handleChatResumeWithBadToken(
      { threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' },
      res,
    )
  } finally {
    fake.restore()
  }
  assert.equal(res.statusCode, 403)
  const json = JSON.parse(res.raw())
  assert.equal(json.code, 'INVALID_CREDENTIAL')
  assert.equal(json.outcome, 'not_executed')
  assert.equal(json.retryable, true, '执行前失败允许修复前置条件后重试')
})

test('执行前失败：请求格式错误 400，not_executed，工具零执行', async () => {
  const fake = installResumeFetch(false)
  const res = fakeRes()
  try {
    await handleChatResume(fakeReq({ threadId: 'not-a-uuid', approvalId: 'x', decision: 'approve' }), res)
  } finally {
    fake.restore()
  }
  assert.equal(res.statusCode, 400)
  const json = JSON.parse(res.raw())
  assert.equal(json.outcome, 'not_executed')
  assert.equal(executedDeletes(parseSse(res.raw())), 0)
})

test('执行后失败：工具已执行、后续模型失败，outcome=executed 不可重试', async () => {
  const { approval } = await createPausedApproval()
  const res = await callResume(
    { threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' },
    { failAfterTool: true },
  )
  assert.equal(res.status, 200)
  assert.equal(executedDeletes(res.events), 1, '工具在失败前已真实执行一次')
  const err = res.events.find(e => e.type === 'run.error')
  assert.ok(err, '应下发 run.error')
  assert.equal(err.data.outcome, 'executed', '已执行工具的后续失败不能报 not_executed')
  assert.equal(err.data.retryable, false, '已执行的结果不允许重试')
  // 收口后再核验仍是 consumed + executed；即使超过有效期也不能改写成"过期可重新发起"。
  const after = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(after.body.status, 'consumed')
  assert.equal(after.body.outcome, 'executed')
  const late = inspectApprovalStatus({ threadId: approval.threadId, approvalId: approval.approvalId, now: () => Date.now() + 25 * 60 * 60 * 1000 })
  assert.equal(late.status, 'consumed')
  assert.equal(late.outcome, 'executed')
})

test('拒绝：决策为 reject 时工具零执行，正常收尾', async () => {
  const { approval } = await createPausedApproval()
  const res = await callResume({ threadId: approval.threadId, approvalId: approval.approvalId, decision: 'reject', scope: 'once' })
  assert.equal(res.status, 200)
  assert.equal(executedDeletes(res.events), 0, '拒绝绝不能执行测试删除')
  assert.ok(res.events.some(e => e.type === 'run.end'))
  const after = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(after.body.status, 'consumed')
  assert.equal(after.body.outcome, 'not_executed')
  const late = inspectApprovalStatus({ threadId: approval.threadId, approvalId: approval.approvalId, now: () => Date.now() + 25 * 60 * 60 * 1000 })
  assert.equal(late.status, 'consumed')
  assert.equal(late.outcome, 'not_executed', '已收口记录不能因时间变成过期可重发')
})

test('执行中核验：恢复挂起在执行后→in_progress，结束后 consumed+executed，超期不改写', { timeout: 30000 }, async () => {
  const { approval } = await createPausedApproval('hang-note.txt')
  const originalFetch = globalThis.fetch
  let enteredResolve
  let releaseResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      if (body.stream === true) {
        enteredResolve()
        await gate
        return stream({ content: '<p>删除操作已处理。</p>' })
      }
      return followUp()
    }
    return new Response('')
  }
  const res = fakeRes()
  const body = { model: 'deepseek', modelToken: FULL_TOKEN, threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' }
  let pending
  let released = false
  const releaseGate = () => { if (!released) { released = true; release() } }
  try {
    pending = handleChatResume(fakeReq(body), res)
    // 恢复阶段会先真实执行一次测试删除，再调用模型收尾；把模型调用挂在 gate 上模拟“执行中”。
    const reached = await Promise.race([entered.then(() => true), pending.then(() => false)])
    assert.equal(reached, true, '恢复应进入执行后的模型阶段')

    const during = await callStatus(approval.threadId, approval.approvalId)
    assert.equal(during.status, 200)
    assert.equal(during.body.status, 'in_progress', '恢复在途时必须报 in_progress，不能因已登记占位说成已消费')
    assert.equal(during.body.code, 'APPROVAL_IN_PROGRESS')
    assert.equal(during.body.approvalId, approval.approvalId)
    assert.equal(during.body.threadId, approval.threadId)
    // 即使把时间读前移到超过有效期，执行中也不能被改写成 expired/consumed。
    const expiredRead = inspectApprovalStatus({ threadId: approval.threadId, approvalId: approval.approvalId, now: () => Date.now() + 25 * 60 * 60 * 1000 })
    assert.equal(expiredRead.status, 'in_progress')

    // 执行中再次提交：明确 in_progress 拒绝，不执行第二次工具。
    const replay = await callResume({ threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' })
    assert.equal(replay.status, 409)
    assert.equal(replay.json?.code, 'APPROVAL_IN_PROGRESS')
    assert.equal(replay.json?.outcome, 'unknown')
    assert.equal(replay.json?.retryable, false)
    assert.equal(executedDeletes(replay.events), 0)

    releaseGate()
    await pending
  } finally {
    releaseGate()
    globalThis.fetch = originalFetch
    await pending?.catch(() => {})
  }
  assert.equal(executedDeletes(parseSse(res.raw())), 1, '整个恢复过程工具只能执行一次')
  const after = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(after.body.status, 'consumed')
  assert.equal(after.body.outcome, 'executed', '结束后应回传真实执行结果')
  const late = inspectApprovalStatus({ threadId: approval.threadId, approvalId: approval.approvalId, now: () => Date.now() + 25 * 60 * 60 * 1000 })
  assert.equal(late.status, 'consumed')
  assert.equal(late.outcome, 'executed')
})

test('暂停后关闭测试工具：执行前明确撤权，状态核验返回未执行', async () => {
  const { approval } = await createPausedApproval({ noteId: 'revoked-note.txt' })
  let res
  process.env.AGENT_TEST_TOOLS = '0'
  try {
    res = await callResume({ threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' })
  } finally {
    process.env.AGENT_TEST_TOOLS = '1'
  }
  assert.equal(res.status, 200)
  const toolResult = res.events.find(e => e.type === 'tool.result')
  assert.equal(toolResult?.data?.ok, false, '关闭测试工具后工具执行应失败')
  assert.equal(toolResult.data.output.code, 'TOOL_NOT_ALLOWED')
  assert.equal(executedDeletes(res.events), 0)
  const after = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(after.body.status, 'consumed')
  assert.equal(after.body.outcome, 'not_executed')
})

test('未知结果：工具失败后收口 consumed+unknown，超期不得变成过期可重发', async () => {
  // 使用工具本身的失败目标，让审批已通过、写前记录已开始，再模拟执行失败。
  const { approval } = await createPausedApproval({ noteId: 'unknown-__test_fail__.txt' })
  const res = await callResume({ threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(res.status, 200)
  const toolResult = res.events.find(e => e.type === 'tool.result')
  assert.equal(toolResult?.data?.ok, false)
  assert.equal(toolResult.data.output.error, '测试删除工具模拟失败')
  const after = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(after.body.status, 'consumed')
  assert.equal(after.body.outcome, 'unknown', '工具失败且无成功证据时按 unknown，不猜 not_executed')
  const late = inspectApprovalStatus({ threadId: approval.threadId, approvalId: approval.approvalId, now: () => Date.now() + 25 * 60 * 60 * 1000 })
  assert.equal(late.status, 'consumed', '结果未知的已收口记录不能因超期变成 expired 让用户重发')
  assert.equal(late.outcome, 'unknown')
})

test('生产 fail-closed：首轮危险工具请求下发完整 outcome/retryable，工具零执行', async () => {
  const oldEnv = process.env.VERCEL_ENV
  process.env.VERCEL_ENV = 'production'
  const fake = installInitialFetch('fixture-prod.txt')
  const res = fakeRes()
  try {
    await handleChat(
      fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: '删除 fixture-prod.txt' }] }),
      res,
    )
  } finally {
    fake.restore()
    if (oldEnv === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = oldEnv
  }
  const events = parseSse(res.raw())
  const err = events.find(e => e.type === 'run.error')
  assert.ok(err, '生产环境危险工具应下发 run.error')
  assert.equal(err.data.code, 'APPROVAL_PERSISTENCE_UNAVAILABLE')
  assert.equal(err.data.outcome, 'not_executed', '生产阻断必须明确未执行')
  assert.equal(err.data.retryable, false, '生产阻断不可重试')
  assert.equal(executedDeletes(events), 0, '生产环境不得执行任何测试删除')
  assert.equal(events.some(e => e.type === 'approval.required'), false, '生产阻断不应发出可确认的审批卡')
})

// ---- 只读状态核验 --------------------------------------------------------
async function callStatus(threadId, approvalId) {
  const res = fakeRes()
  await handleApprovalStatus({ url: `/api/approval-status?threadId=${encodeURIComponent(threadId)}&approvalId=${encodeURIComponent(approvalId)}` }, res)
  return { status: res.statusCode, body: JSON.parse(res.raw()) }
}

test('只读核验：仍待审批返回 pending，且不执行工具 / 不消费审批', async () => {
  const { approval } = await createPausedApproval()
  const before = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(before.status, 200)
  assert.equal(before.body.status, 'pending')
  assert.equal(before.body.approvalId, approval.approvalId, '核验必须返回同一条审批 id')
  assert.equal(before.body.threadId, approval.threadId, '核验必须返回同一个 threadId')
  // 核验后仍可正常批准，且工具只执行一次：证明核验没有消费 / 推进 graph。
  const resumed = await callResume({ threadId: approval.threadId, approvalId: approval.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(executedDeletes(resumed.events), 1)
  const after = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(after.body.status, 'consumed', '批准后再核验应显示已处理')
  assert.equal(after.body.outcome, 'executed')
})

test('只读核验：已消费 / 过期 / 不存在分别返回对应状态，不伪造新审批', async () => {
  const { approval } = await createPausedApproval()
  // 不存在（服务重启 / threadId 伪造）：明确无法恢复。
  const missing = await callStatus(approval.threadId, 'approval-does-not-exist')
  assert.equal(missing.body.status, 'unavailable')
  assert.equal(missing.body.code, 'APPROVAL_RUNTIME_NOT_FOUND')
  assert.equal(missing.body.approvalId, 'approval-does-not-exist')
  assert.equal(missing.body.threadId, approval.threadId)
  // 记录丢失时无法确认是否已执行/正在执行：不能提示用户"重新发起删除 / 直接重试"。
  assert.ok(!missing.body.error.includes('重新发起删除'), '记录丢失不得提示重新发起删除')
  assert.ok(missing.body.error.includes('不要直接重复删除'), '记录丢失应明确警告不要重复删除')
  // 过期（只改时间读，不改 runtime）：不消费审批。
  const realNow = Date.now
  let offset = 0
  Date.now = () => realNow() + offset
  try {
    offset = 25 * 60 * 60 * 1000
    const expired = await callStatus(approval.threadId, approval.approvalId)
    assert.equal(expired.body.status, 'expired')
    assert.equal(expired.body.outcome, 'not_executed', '仅未开始的 pending 超期才是未执行过期')
  } finally {
    Date.now = realNow
  }
  // 只读核验不修改生命周期：恢复时间后仍是 pending。
  const stillPending = await callStatus(approval.threadId, approval.approvalId)
  assert.equal(stillPending.body.status, 'pending')
})

test('只读核验：reject 决策本身只读；无效参数返回 400', async () => {
  const bad = await callStatus('not-a-uuid', 'x')
  assert.equal(bad.status, 400)
  assert.equal(bad.body.status, 'invalid')
  // 直接调用 inspect 也不得抛错或改动状态。
  assert.equal(inspectApprovalStatus({ threadId: approvalIdToUuid(), approvalId: 'none' }).status, 'unavailable')
})
function approvalIdToUuid() { return '11111111-1111-4111-8111-111111111111' }

// 用坏 token 直接调 handler（不走 callResume 的固定 token）。
async function handleChatResumeWithBadToken(body, res) {
  await handleChatResume(fakeReq({ ...body, modelToken: 'invalid-token' }), res)
}

// ============================================================================
// 同批两个危险工具（alpha / beta）的真实 handler + MemorySaver 生命周期回归。
// 图先收齐整批决定才进 tools 节点，所以"出现下一条 interrupt"不等于上一项已执行。
// 这些用例直接断言真实工具执行次数与每条审批自己的 outcome，mock 浏览器无法替代。
// ============================================================================

test('同批双目标 A：alpha 与 beta 都批准，两项各自 executed、工具各执行一次', async () => {
  const { approval: alpha } = await createPausedBatch(['alpha-A.txt', 'beta-A.txt'])
  // 批准 alpha：graph 停在 beta 的第二条审批；此刻整批工具尚未执行。
  const first = await callResume({ threadId: alpha.threadId, approvalId: alpha.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(first.status, 200)
  const beta = nextApprovalFrom(first.events)
  assert.ok(beta?.approvalId, '批准 alpha 后应出现 beta 的第二条审批')
  assert.notEqual(beta.approvalId, alpha.approvalId)
  assert.equal(executedDeletes(first.events), 0, '等待 beta 期间整批危险工具尚未执行')

  // 等待 beta 时查询 alpha：决定已提交、工具尚未执行，不是 consumed+unknown。
  const mid = await callStatus(alpha.threadId, alpha.approvalId)
  assert.equal(mid.body.status, 'submitted')
  assert.equal(mid.body.code, 'APPROVAL_DECISION_SUBMITTED')
  assert.ok(mid.body.error.includes('尚未执行'))
  assert.ok(mid.body.error.includes('等待同批其他审批'))

  // 批准 beta：整批工具此刻一次性执行。
  const second = await callResume({ threadId: beta.threadId, approvalId: beta.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(second.status, 200)
  assert.equal(executedDeletes(second.events), 2, '两条工具各执行一次，共两次')
  assert.equal(deleteResultFor(second.events, alpha.approvalId)?.data?.output?.deleted, true, 'alpha 的 tool.result 带自己的 approvalId')
  assert.equal(deleteResultFor(second.events, beta.approvalId)?.data?.output?.deleted, true, 'beta 的 tool.result 带自己的 approvalId')

  const afterAlpha = await callStatus(alpha.threadId, alpha.approvalId)
  const afterBeta = await callStatus(beta.threadId, beta.approvalId)
  assert.equal(afterAlpha.body.status, 'consumed')
  assert.equal(afterAlpha.body.outcome, 'executed', 'alpha 必须在自己的记录上回填 executed，不能停在 unknown')
  assert.equal(afterBeta.body.status, 'consumed')
  assert.equal(afterBeta.body.outcome, 'executed')
})

test('同批双目标 B：alpha 批准、beta 拒绝，alpha executed / beta not_executed，拒绝项零执行', async () => {
  const { approval: alpha } = await createPausedBatch(['alpha-B.txt', 'beta-B.txt'])
  const first = await callResume({ threadId: alpha.threadId, approvalId: alpha.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(first.status, 200)
  const beta = nextApprovalFrom(first.events)
  assert.ok(beta?.approvalId)

  const second = await callResume({ threadId: beta.threadId, approvalId: beta.approvalId, decision: 'reject', scope: 'once' })
  assert.equal(second.status, 200)
  assert.equal(deleteResultFor(second.events, alpha.approvalId)?.data?.approvalStatus, 'approved')
  assert.equal(deleteResultFor(second.events, beta.approvalId)?.data?.approvalStatus, 'rejected')
  assert.equal(executedDeletes(second.events), 1, '只有批准项真实执行，拒绝项零执行')

  const afterAlpha = await callStatus(alpha.threadId, alpha.approvalId)
  const afterBeta = await callStatus(beta.threadId, beta.approvalId)
  assert.equal(afterAlpha.body.outcome, 'executed', '批准项按自己结果回填，不受同批拒绝项影响')
  assert.equal(afterBeta.body.outcome, 'not_executed', '拒绝项记为未执行，不猜测')
})

test('同批审批后关闭工具：两个目标都未执行，按各自审批记录收口', async () => {
  const { approval: alpha } = await createPausedBatch(['alpha-C.txt', 'beta-C.txt'])
  const first = await callResume({ threadId: alpha.threadId, approvalId: alpha.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(first.status, 200)
  const beta = nextApprovalFrom(first.events)
  assert.ok(beta?.approvalId)
  process.env.AGENT_TEST_TOOLS = '0'
  let second
  try {
    second = await callResume({ threadId: beta.threadId, approvalId: beta.approvalId, decision: 'approve', scope: 'once' })
  } finally {
    process.env.AGENT_TEST_TOOLS = '1'
  }
  assert.equal(second.status, 200)
  assert.equal(deleteResultFor(second.events, alpha.approvalId)?.data?.ok, false, 'alpha 工具执行失败')
  assert.equal(deleteResultFor(second.events, beta.approvalId)?.data?.ok, false, 'beta 工具执行失败')
  assert.equal(executedDeletes(second.events), 0)

  const afterAlpha = await callStatus(alpha.threadId, alpha.approvalId)
  const afterBeta = await callStatus(beta.threadId, beta.approvalId)
  assert.equal(afterAlpha.body.outcome, 'not_executed')
  assert.equal(afterBeta.body.outcome, 'not_executed')
})

test('同批双目标 C：工具执行失败时各自 outcome=unknown，不串写、不乐观认定', async () => {
  const { approval: alpha } = await createPausedBatch(['alpha-C-__test_fail__.txt', 'beta-C-__test_fail__.txt'])
  const first = await callResume({ threadId: alpha.threadId, approvalId: alpha.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(first.status, 200)
  const beta = nextApprovalFrom(first.events)
  assert.ok(beta?.approvalId)
  const second = await callResume({ threadId: beta.threadId, approvalId: beta.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(second.status, 200)
  assert.equal(deleteResultFor(second.events, alpha.approvalId)?.data?.ok, false, 'alpha 工具执行失败')
  assert.equal(deleteResultFor(second.events, beta.approvalId)?.data?.ok, false, 'beta 工具执行失败')
  assert.equal(executedDeletes(second.events), 0)

  const afterAlpha = await callStatus(alpha.threadId, alpha.approvalId)
  const afterBeta = await callStatus(beta.threadId, beta.approvalId)
  assert.equal(afterAlpha.body.outcome, 'unknown', '失败按 unknown，不猜 not_executed')
  assert.equal(afterBeta.body.outcome, 'unknown', 'beta 独立按自己结果，不被 alpha 污染')
})

test('同批双目标 D：等待 beta 时 alpha 为 submitted，重复恢复被 409 拒绝且零执行', async () => {
  const { approval: alpha } = await createPausedBatch(['alpha-D.txt', 'beta-D.txt'])
  const first = await callResume({ threadId: alpha.threadId, approvalId: alpha.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(first.status, 200)
  const beta = nextApprovalFrom(first.events)
  assert.ok(beta?.approvalId)

  const mid = await callStatus(alpha.threadId, alpha.approvalId)
  assert.equal(mid.body.status, 'submitted', '等待同批期间不能回到待审批状态')
  assert.ok(mid.body.error.includes('等待同批其他审批'))
  assert.ok(mid.body.error.includes('尚未执行'))

  // 对已提交决定的 alpha 重复恢复：必须拒绝，且绝不执行任何工具。
  const replay = await callResume({ threadId: alpha.threadId, approvalId: alpha.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(replay.status, 409)
  assert.equal(replay.json?.code, 'APPROVAL_DECISION_SUBMITTED')
  assert.equal(executedDeletes(replay.events), 0, '重复提交已决定的审批不得执行工具')

  // 正常批准 beta 收尾，避免悬挂 runtime。
  const second = await callResume({ threadId: beta.threadId, approvalId: beta.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(second.status, 200)
  assert.equal(executedDeletes(second.events), 2)
})

test('同批双目标 E：完成后再查旧 alpha 返回其自身最终结果，不受 runtime 当前指向 beta 影响', async () => {
  const { approval: alpha } = await createPausedBatch(['alpha-E.txt', 'beta-E.txt'])
  const first = await callResume({ threadId: alpha.threadId, approvalId: alpha.approvalId, decision: 'approve', scope: 'once' })
  const beta = nextApprovalFrom(first.events)
  assert.ok(beta?.approvalId)
  const second = await callResume({ threadId: beta.threadId, approvalId: beta.approvalId, decision: 'approve', scope: 'once' })
  assert.equal(second.status, 200)

  // runtime.detail 此刻仍指向 beta；查询旧 alpha 必须按 alpha 自己的记录返回 executed。
  const oldAlpha = await callStatus(alpha.threadId, alpha.approvalId)
  assert.equal(oldAlpha.body.approvalId, alpha.approvalId)
  assert.equal(oldAlpha.body.status, 'consumed')
  assert.equal(oldAlpha.body.outcome, 'executed', '旧 alpha 的最终结果不能被 beta 的当前 runtime 覆盖')
  const late = inspectApprovalStatus({ threadId: alpha.threadId, approvalId: alpha.approvalId, now: () => Date.now() + 25 * 60 * 60 * 1000 })
  assert.equal(late.outcome, 'executed', '已回填真实结果的记录不因超期被改写')
})

// ---- 持久化恢复：模拟 handler module 重启，审批状态与图状态都在外部存储 ----
// 注意：这里注入的是内存 store + 共享 MemorySaver，只证明「跨 module 实例」控制流与原子认领，
// 不冒充真实 Postgres / Supabase 集成测试；DATABASE_URL 是永不可连接的占位串。
const PERSIST_DB_PLACEHOLDER = 'postgres://unreachable.invalid/never-connected'

async function beginPersistentScenario(options = {}) {
  const envBackup = {
    flag: process.env.AGENT_APPROVAL_PERSISTENCE,
    db: process.env.DATABASE_URL,
  }
  process.env.AGENT_APPROVAL_PERSISTENCE = '1'
  process.env.DATABASE_URL = PERSIST_DB_PLACEHOLDER
  let clock = Date.now()
  const store = createMemoryApprovalStore({ faults: options.faults ?? [], now: () => clock })
  // 统计写前记录次数：工具副作用只能发生在 begin 成功之后，且每个工具调用只允许一次。
  let beginCalls = 0
  const rawBegin = store.beginToolExecution.bind(store)
  store.beginToolExecution = async (...args) => { beginCalls++; return rawBegin(...args) }
  const saver = new MemorySaver()
  setApprovalStoreForTests(store)
  setCheckpointerForTests(saver)
  const fake = options.batch ? installBatchInitialFetch(options.noteIds ?? ['alpha.txt', 'beta.txt']) : installInitialFetch(options.noteId ?? 'alpha.txt')
  const chat = fakeRes()
  try {
    await handleChat(
      fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, messages: [{ role: 'user', content: options.batch ? '删除alpha.txt和beta.txt' : `删除${options.noteId ?? 'alpha.txt'}` }] }),
      chat,
    )
  } finally {
    fake.restore()
  }
  const events = parseSse(chat.raw())
  const approval = events.find(e => e.type === 'approval.required')?.data
  assert.ok(approval?.approvalId, '持久化模式下应写出 pending 并发出审批卡')
  const persisted = await store.getApproval({ approvalId: approval.approvalId, threadId: approval.threadId })
  assert.equal(persisted?.state, 'pending', '审批卡发出前必须先写 pending')
  assert.equal(persisted?.metadata?.conversationKey, undefined, 'conversationKey 不得进数据库')
  return {
    store, saver, approval, events, envBackup,
    beginCalls: () => beginCalls,
    advance(ms) { clock += ms },
    cleanup() {
      resetApprovalStoreForTests()
      resetCheckpointerForTests()
      resetResumeFailureStageForTests()
      if (envBackup.flag === undefined) delete process.env.AGENT_APPROVAL_PERSISTENCE
      else process.env.AGENT_APPROVAL_PERSISTENCE = envBackup.flag
      if (envBackup.db === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = envBackup.db
    },
  }
}

async function freshIndex() {
  // 新 module 实例：进程内 approvalRuntimes 一定为空，只能靠 store + checkpoint 恢复。
  return import(`./index.mjs?restart=${randomUUID()}`)
}

async function persistentResume(module, scenario, body, options = {}) {
  const fake = installResumeFetch(Boolean(options.failAfterTool))
  const res = fakeRes()
  module.setApprovalStoreForTests(scenario.store)
  try {
    await module.handleChatResume(fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, ...body }), res)
  } finally {
    fake.restore()
  }
  const isJson = res.statusCode >= 400 || String(res.headers?.['Content-Type'] ?? '').includes('json')
  return { status: res.statusCode, json: isJson ? JSON.parse(res.raw()) : null, events: isJson ? [] : parseSse(res.raw()) }
}

test('持久化 B1：handler module 重启后仍能认领 pending 并恢复，工具只执行一次', async () => {
  const scenario = await beginPersistentScenario()
  try {
    const fresh = await freshIndex()
    const result = await persistentResume(fresh, scenario, {
      threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once',
    })
    assert.equal(result.status, 200)
    assert.equal(executedDeletes(result.events), 1)
    const record = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })
    assert.equal(record.state, 'consumed')
    assert.equal(record.outcome, 'executed')

    const status = fakeRes()
    await fresh.handleApprovalStatus({ url: `/api/approval-status?threadId=${scenario.approval.threadId}&approvalId=${scenario.approval.approvalId}` }, status)
    assert.equal(JSON.parse(status.raw()).outcome, 'executed', '重启后只读核验应读数据库，不依赖内存')
  } finally { scenario.cleanup() }
})

test('持久化 B2：两个进程同时恢复同一审批，只有一个认领成功、工具只执行一次', async () => {
  const scenario = await beginPersistentScenario()
  try {
    const first = await freshIndex()
    const second = await freshIndex()
    const body = { threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once' }
    // 共用一个上游假响应，确保「只有一个工具执行」来自 claim 而非 mock 计数。
    const fake = installResumeFetch(false)
    const resA = fakeRes(); const resB = fakeRes()
    first.setApprovalStoreForTests(scenario.store); second.setApprovalStoreForTests(scenario.store)
    try {
      await Promise.all([
        first.handleChatResume(fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, ...body }), resA),
        second.handleChatResume(fakeReq({ model: 'deepseek', modelToken: FULL_TOKEN, ...body }), resB),
      ])
    } finally { fake.restore() }
    const codes = [resA.statusCode, resB.statusCode].sort()
    assert.deepEqual(codes, [200, 409])
    const loser = resA.statusCode === 409 ? resA : resB
    assert.equal(JSON.parse(loser.raw()).code, 'APPROVAL_IN_PROGRESS', '第二个请求必须明确 in_progress，不能批准重试')
    const winner = resA.statusCode === 200 ? resA : resB
    assert.equal(executedDeletes(parseSse(winner.raw())), 1)
  } finally { scenario.cleanup() }
})

test('持久化 B3：同批两项都批准，等待期第一项为 submitted，最终各自 executed', async () => {
  const scenario = await beginPersistentScenario({ batch: true })
  try {
    const fresh = await freshIndex()
    const first = await persistentResume(fresh, scenario, {
      threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once',
    })
    assert.equal(first.status, 200)
    const beta = nextApprovalFrom(first.events)
    assert.ok(beta?.approvalId, '同批第二项应产生新审批')
    const alphaRecord = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })
    assert.equal(alphaRecord.state, 'submitted', '同批工具尚未执行，不能写成 consumed+unknown')
    const status = fakeRes()
    await fresh.handleApprovalStatus({ url: `/api/approval-status?threadId=${scenario.approval.threadId}&approvalId=${scenario.approval.approvalId}` }, status)
    assert.equal(JSON.parse(status.raw()).status, 'submitted')

    const second = await persistentResume(fresh, scenario, {
      threadId: beta.threadId, approvalId: beta.approvalId, decision: 'approve', scope: 'once',
    })
    assert.equal(second.status, 200)
    const alpha = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })
    const betaRecord = await scenario.store.getApproval({ approvalId: beta.approvalId })
    assert.equal(alpha.state, 'consumed'); assert.equal(alpha.outcome, 'executed')
    assert.equal(betaRecord.state, 'consumed'); assert.equal(betaRecord.outcome, 'executed')
  } finally { scenario.cleanup() }
})

test('持久化 B4：批准 + 拒绝时两个审批 outcome 不串写，拒绝项零执行', async () => {
  const scenario = await beginPersistentScenario({ batch: true })
  try {
    const fresh = await freshIndex()
    const first = await persistentResume(fresh, scenario, {
      threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once',
    })
    const beta = nextApprovalFrom(first.events)
    assert.ok(beta?.approvalId)
    const second = await persistentResume(fresh, scenario, {
      threadId: beta.threadId, approvalId: beta.approvalId, decision: 'reject', scope: 'once',
    })
    assert.equal(second.status, 200)
    assert.equal((await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })).outcome, 'executed')
    assert.equal((await scenario.store.getApproval({ approvalId: beta.approvalId })).outcome, 'not_executed')
    const toolResults = [...first.events, ...second.events].filter(e => e.type === 'tool.result' && e.data?.name === 'debug_delete_note')
    assert.equal(toolResults.filter(e => e.data?.approvalStatus === 'approved').length, 1)
    assert.equal(toolResults.filter(e => e.data?.approvalStatus === 'rejected').length, 1)
  } finally { scenario.cleanup() }
})

test('持久化 B6：拒绝时不创建工具写前记录，只原子收口 consumed + not_executed', async () => {
  const scenario = await beginPersistentScenario()
  try {
    let finishCalls = 0
    const rawFinish = scenario.store.finishToolExecution.bind(scenario.store)
    scenario.store.finishToolExecution = async (...args) => { finishCalls++; return rawFinish(...args) }
    const fresh = await freshIndex()
    const result = await persistentResume(fresh, scenario, {
      threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'reject', scope: 'once',
    })
    assert.equal(result.status, 200, '拒绝请求仍返回 200')
    assert.ok(result.events.some(e => e.type === 'run.end'), '拒绝请求仍正常结束')
    assert.equal(scenario.beginCalls(), 0, 'beginToolExecution 调用次数为 0')
    assert.equal(finishCalls, 0, '没有工具写前记录时不得调用 finishToolExecution')
    assert.equal(executedDeletes(result.events), 0, '执行工具次数为 0')
    const key = idempotencyKeyFor({
      threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, toolCallId: 'call-del-1',
    })
    await assert.rejects(
      () => scenario.store.finishToolExecution({ idempotencyKey: key, outcome: 'executed' }),
      /工具执行记录不存在/,
      'agent_tool_executions 记录数为 0',
    )
    const record = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId, threadId: scenario.approval.threadId })
    assert.equal(record.state, 'consumed')
    assert.equal(record.outcome, 'not_executed')
    assert.equal(record.executionStartedAt, null, '拒绝不得写 execution_started_at')
  } finally { scenario.cleanup() }
})

test('持久化 B5：工具已启动后结果写入失败，状态留在 in_progress，不能声称未执行', async () => {
  const scenario = await beginPersistentScenario({ faults: ['markExecutionResult'] })
  try {
    const fresh = await freshIndex()
    const result = await persistentResume(fresh, scenario, {
      threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once',
    })
    assert.equal(result.status, 200)
    const failure = result.events.find(e => e.type === 'run.error' && e.data?.code === 'APPROVAL_STORE_UNAVAILABLE')
    assert.ok(failure)
    assert.equal(failure.data.outcome, 'unknown', '结果持久化失败时对外只能显示 unknown')
    assert.equal(scenario.beginCalls(), 1, '工具写前记录只提交一次，副作用不会重复执行')
    const record = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })
    assert.equal(record.state, 'in_progress', '数据库故障不能把已启动的工具写成 not_executed')
    assert.notEqual(record.outcome, 'not_executed')
    const status = fakeRes()
    await fresh.handleApprovalStatus({ url: `/api/approval-status?threadId=${scenario.approval.threadId}&approvalId=${scenario.approval.approvalId}` }, status)
    assert.equal(JSON.parse(status.raw()).status, 'in_progress')
  } finally { scenario.cleanup() }
})

for (const stage of ['checkpointer', 'getState', 'rebuild']) {
  test(`持久化 claim 后 ${stage} 失败：零工具执行、释放 claim，再次恢复成功`, async () => {
    const scenario = await beginPersistentScenario()
    try {
      const fresh = await freshIndex()
      fresh.setResumeFailureStageForTests(stage)
      const body = { threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once' }
      const failed = await persistentResume(fresh, scenario, body)
      assert.equal(failed.status, 503)
      assert.equal(failed.json?.code, 'APPROVAL_STORE_UNAVAILABLE')
      assert.equal(executedDeletes(failed.events), 0, '初始化失败时工具零执行')
      assert.equal(scenario.beginCalls(), 0, '写前记录也不应创建')
      const record = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })
      assert.equal(record.state, 'pending', '数据库可用时必须立即释放未开始的 claim')
      assert.equal(record.leaseOwner, null)
      assert.equal(record.executionStartedAt, null)
      fresh.resetResumeFailureStageForTests()

      const retry = await persistentResume(await freshIndex(), scenario, body)
      assert.equal(retry.status, 200)
      assert.equal(executedDeletes(retry.events), 1, '后续请求不得永久停在 APPROVAL_IN_PROGRESS')
      assert.equal(scenario.beginCalls(), 1)
    } finally { scenario.cleanup() }
  })
}

test('持久化写前失败：beginToolExecution 失败时工具零执行，claim 被释放', async () => {
  const scenario = await beginPersistentScenario({ faults: ['beginToolExecution'] })
  try {
    const fresh = await freshIndex()
    const result = await persistentResume(fresh, scenario, {
      threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once',
    })
    assert.equal(result.status, 200, 'SSE 已开始，错误以 run.error 下发')
    const failure = result.events.find(e => e.type === 'run.error' && e.data?.code === 'APPROVAL_STORE_UNAVAILABLE')
    assert.ok(failure)
    assert.equal(failure.data.outcome, 'unknown', '写前失败不能把工具视为已执行')
    assert.equal(executedDeletes(result.events), 0)
    const record = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })
    assert.equal(record.state, 'pending')
    assert.equal(record.executionStartedAt, null)
  } finally { scenario.cleanup() }
})

test('幂等 consumed：写前记录已收口时恢复只返回已有结果，不重复执行工具', async () => {
  const scenario = await beginPersistentScenario()
  try {
    const { approvalId, threadId } = scenario.approval
    await scenario.store.claimApproval({ approvalId, threadId, owner: 'preparer', decision: 'approve' })
    const key = idempotencyKeyFor({ threadId, approvalId, toolCallId: 'call-del-1' })
    await scenario.store.beginToolExecution({ approvalId, threadId, toolCallId: 'call-del-1', idempotencyKey: key, leaseOwner: 'preparer' })
    await scenario.store.finishToolExecution({ idempotencyKey: key, outcome: 'executed' })
    await scenario.store.markExecutionResult({ approvalId, threadId, owner: 'preparer', outcome: 'executed' })
    const before = scenario.beginCalls()
    const fresh = await freshIndex()
    const result = await persistentResume(fresh, scenario, { threadId, approvalId, decision: 'approve', scope: 'once' })
    assert.equal(result.status, 409)
    assert.equal(result.json.code, 'APPROVAL_ALREADY_CONSUMED')
    assert.equal(result.json.outcome, 'executed', '消费过的审批直接返回已有 outcome')
    assert.equal(scenario.beginCalls(), before, '不得再次写前 / 再次执行工具')
    assert.equal(executedDeletes(result.events), 0)
  } finally { scenario.cleanup() }
})

test('过期租约回收后恢复：旧进程未开始执行，工具只执行一次', async () => {
  const scenario = await beginPersistentScenario()
  try {
    await scenario.store.claimApproval({
      approvalId: scenario.approval.approvalId, threadId: scenario.approval.threadId,
      owner: 'crashed-worker', decision: 'approve',
    })
    // 模拟旧进程租约在真实时间上过期：handler 用 Date.now() 作为 claim 的 now。
    const realNow = Date.now
    Date.now = () => realNow() + DEFAULT_LEASE_MS + 5_000
    const fresh = await freshIndex()
    let result
    try {
      result = await persistentResume(fresh, scenario, {
        threadId: scenario.approval.threadId, approvalId: scenario.approval.approvalId, decision: 'approve', scope: 'once',
      })
    } finally { Date.now = realNow }
    assert.equal(result.status, 200)
    assert.equal(executedDeletes(result.events), 1)
    assert.equal(scenario.beginCalls(), 1, '回收后不能重复执行工具')
    const record = await scenario.store.getApproval({ approvalId: scenario.approval.approvalId })
    assert.equal(record.state, 'consumed')
    assert.equal(record.outcome, 'executed')
    assert.notEqual(record.leaseOwner, 'crashed-worker')
  } finally { scenario.cleanup() }
})

test('expiresAt 决定 pending 过期；其他生命周期状态不受过期时间影响', async () => {
  const past = Date.now() - 5_000
  const threadId = '11111111-1111-4111-8111-111111111111'
  const query = approvalId => ({ threadId, approvalId })
  const base = (state, outcome = null) => ({
    threadId, approvalId: randomUUID(), state, outcome,
    createdAt: Date.now(), expiresAt: past, detail: { targetName: 'alpha.txt' },
  })
  assert.equal(statusFromRecord(base('pending'), query('x')).status, 'expired', 'createdAt 还很新但 expiresAt 已过也必须过期')
  assert.equal(statusFromRecord(base('in_progress'), query('x')).status, 'in_progress')
  assert.equal(statusFromRecord(base('submitted'), query('x')).status, 'submitted')
  assert.equal(statusFromRecord(base('consumed', 'executed'), query('x')).status, 'consumed')
  // 旧内存记录没有 expiresAt 时才回退到 createdAt + 24h。
  const legacy = { ...base('pending'), expiresAt: undefined, createdAt: Date.now() }
  assert.equal(statusFromRecord(legacy, query('x')).status, 'pending')
  // 真实 handler 路径也读同一个映射。
  const scenario = await beginPersistentScenario()
  try {
    const expiredId = randomUUID()
    await scenario.store.createApproval({
      approvalId: expiredId, threadId: scenario.approval.threadId,
      createdAt: Date.now(), expiresAt: past, metadata: {},
    })
    const status = fakeRes()
    await handleApprovalStatus({ url: `/api/approval-status?threadId=${scenario.approval.threadId}&approvalId=${expiredId}` }, status)
    assert.equal(JSON.parse(status.raw()).status, 'expired')
  } finally { scenario.cleanup() }
})
