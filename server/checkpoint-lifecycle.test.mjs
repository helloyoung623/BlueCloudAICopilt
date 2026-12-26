import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { MemorySaver } from '@langchain/langgraph'
import { openCheckpoint, expireLocalApproval, sweepExpiredCheckpoints } from './checkpoint-lifecycle.mjs'
import { approvalExpiryMs, approvalRecords, approvalRuntimes, processedApprovals, setApprovalStoreForTests, resetApprovalStoreForTests } from './approval-http.mjs'
import { createMemoryApprovalStore } from './approval-store.mjs'
import { resetCheckpointerForTests, setCheckpointerForTests } from './checkpointer.mjs'

// 独立 Node 测试进程。所有模型请求均打桩，持久化接口只注入内存实现。
Object.assign(process.env, {
  AGENT_TEST_TOOLS: '1', VERCEL_ENV: 'test', AGENT_APPROVAL_PERSISTENCE: '0',
  DEEPSEEK_API_KEY: 'test-deepseek-checkpoint-only', DEEPSEEK_BASE_URL: 'https://deepseek.test',
  ZHIPU_API_KEY: 'test-zhipu-checkpoint-only', ZHIPU_BASE_URL: 'https://zhipu.test',
  MODEL_SWITCH_PASSWORD: '483927', MODEL_SWITCH_SECRET: 'test-checkpoint-lifecycle-secret-0123456789',
})
delete process.env.DATABASE_URL
const { handleChat, handleChatResume } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { buildChatGraph } = await import('./agent-graph.mjs')
const modelToken = issueModelToken({ secret: process.env.MODEL_SWITCH_SECRET, ttlMs: 3600000 })

function stub(t) {
  let note
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (!JSON.parse(init.body).stream) return Response.json({ choices: [{ message: { content: '{"questions":[]}' }, finish_reason: 'stop' }] })
    const delta = note ? { tool_calls: [note].flat().map((noteId, index) => ({ index, id: randomUUID(), type: 'function',
      function: { name: 'debug_delete_note', arguments: JSON.stringify({ noteId }) } })) } : { content: '<p>操作已处理。</p>' }
    note = null
    return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  return async name => {
    note = name
    const result = await request(handleChat, { messages: [{ role: 'user', content: '删除' + name }] })
    const match = /event: approval.required\ndata: ([^\n]+)/.exec(result.raw)
    assert.ok(match, result.raw)
    return JSON.parse(match[1])
  }
}

async function request(handler, args, onResponse) {
  const res = new EventEmitter()
  res.raw = ''
  res.writeHead = status => { res.statusCode = status; res.headersSent = true; return res }
  res.write = part => { res.raw += part; return true }
  res.end = part => { if (part) res.raw += part }
  onResponse?.(res)
  await handler(Readable.from([Buffer.from(JSON.stringify({ model: 'deepseek', modelToken, ...args }))]), res)
  return res
}
const resume = ({ threadId, approvalId }, decision = 'reject') => request(handleChatResume, { threadId, approvalId, decision })
const config = card => ({ configurable: { thread_id: card.threadId } })

function persistent(t) {
  process.env.AGENT_APPROVAL_PERSISTENCE = '1'
  process.env.DATABASE_URL = 'postgres://unused.invalid/fixture'
  const saver = new MemorySaver()
  const store = createMemoryApprovalStore()
  setCheckpointerForTests(saver)
  setApprovalStoreForTests(store)
  t.after(() => {
    resetCheckpointerForTests()
    resetApprovalStoreForTests()
    process.env.AGENT_APPROVAL_PERSISTENCE = '0'
    delete process.env.DATABASE_URL
  })
  return { saver, store }
}

test('普通轮次即使配置持久化也独立持有 MemorySaver', async t => {
  const { saver } = persistent(t)
  const input = { activeToolNames: ['web_search', 'calculate'] }
  const a = await openCheckpoint(input)
  const b = await openCheckpoint(input)
  assert.equal(a.persistent, false)
  assert.notEqual(a.saver, saver)
  assert.notEqual(a.saver, b.saver)
})

test('本地暂停可恢复，终态释放图，仅保留有限期回执和防重标记', async t => {
  const begin = stub(t)
  const a = await begin('alpha.txt')
  const b = await begin('beta.txt')
  const first = approvalRuntimes.get(a.threadId)
  const second = approvalRuntimes.get(b.threadId)
  assert.notEqual(first.graph, second.graph)
  assert.equal((await resume(a)).statusCode, 200)
  assert.equal(approvalRuntimes.has(a.threadId), false)
  assert.equal(approvalRecords.get(a.approvalId).outcome, 'not_executed')
  assert.equal(approvalRecords.get(a.approvalId).detail.conversationKey, undefined)
  assert.equal((await resume(a)).statusCode, 409)
  assert.equal(approvalRuntimes.get(b.threadId), second)
  assert.equal((await resume(b, 'approve')).statusCode, 200)
  assert.equal(approvalRecords.get(b.approvalId).outcome, 'executed')
  assert.equal(approvalRuntimes.has(b.threadId), false)
})

test('旧卡及执行中不能触发回收，到期释放后仍返回 410，回执到期复用旧卡也不能执行', async t => {
  const card = await stub(t)('gamma.txt')
  const { threadId, approvalId } = card
  const runtime = approvalRuntimes.get(threadId)
  const later = runtime.createdAt + approvalExpiryMs
  assert.equal(expireLocalApproval(threadId, randomUUID(), later), false)
  runtime.running = true
  assert.equal(expireLocalApproval(threadId, approvalId, later), false)
  assert.equal(approvalRuntimes.get(threadId), runtime)
  runtime.running = false
  processedApprovals.add(approvalId)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  assert.equal(expireLocalApproval(threadId, approvalId, later), true)
  assert.equal(approvalRuntimes.has(threadId), false)
  assert.equal((await resume(card, 'approve')).statusCode, 410)
  assert.equal(approvalRecords.get(approvalId).state, 'expired')
  t.mock.timers.tick(approvalExpiryMs)
  assert.equal(approvalRecords.has(approvalId), false)
  assert.equal(processedApprovals.has(approvalId), false)
  t.mock.timers.reset()
  assert.equal((await resume(card, 'approve')).statusCode, 409)
})

test('持久化暂停不保留本地图；拒绝后只清本线程，账本结果和另一条暂停仍在', async t => {
  const { saver, store } = persistent(t)
  const begin = stub(t)
  const a = await begin('alpha.txt')
  const b = await begin('beta.txt')
  assert.equal(approvalRuntimes.has(a.threadId), false)
  assert.ok(await saver.getTuple(config(a)))
  assert.equal((await resume(a)).statusCode, 200)
  assert.ok(!await saver.getTuple(config(a)))
  assert.equal((await store.getApproval(a)).outcome, 'not_executed')
  assert.ok(await saver.getTuple(config(b)))
  assert.equal((await resume(b, 'approve')).statusCode, 200)
  assert.ok(!await saver.getTuple(config(b)))
  assert.equal((await store.getApproval(b)).outcome, 'executed')
})

test('过期扫描只回收当前暂停卡，旧卡、已认领和未过期线程不删', async t => {
  const { saver, store } = persistent(t)
  const begin = stub(t)
  const a = await begin('alpha.txt')
  const b = await begin('beta.txt')
  const c = await begin('gamma.txt')
  const graph = buildChatGraph({}, { checkpointer: saver })
  await store.createApproval({ threadId: a.threadId, approvalId: randomUUID(), expiresAt: Date.now() - 1 })
  await sweepExpiredCheckpoints(store, graph, saver)
  assert.ok(await saver.getTuple(config(a)))
  await store.claimApproval({ threadId: b.threadId, approvalId: b.approvalId, owner: randomUUID(), decision: 'approve' })
  const now = Date.now() + approvalExpiryMs + 1000
  t.mock.method(Date, 'now', () => now)
  await sweepExpiredCheckpoints(store, graph, saver)
  assert.ok(!await saver.getTuple(config(a)))
  assert.ok(await saver.getTuple(config(b)))
  assert.ok(!await saver.getTuple(config(c)))
  assert.equal((await store.getApproval(a)).state, 'expired')
  assert.equal((await store.getApproval(b)).state, 'in_progress')
})

test('启用持久化的可审批轮次，无暂停时正常结束或断开都释放自己的检查点', async t => {
  const { saver } = persistent(t)
  const deleted = t.mock.method(saver, 'deleteThread')
  let response
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (!JSON.parse(init.body).stream) return Response.json({ choices: [{ message: { content: '{"questions":[]}' } }] })
    response?.emit('close')
    return new Response('data: {"choices":[{"delta":{"content":"已收到。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  const args = { messages: [{ role: 'user', content: '你好' }] }
  await request(handleChat, args)
  await request(handleChat, args, res => { response = res })
  const ids = deleted.mock.calls.map(call => call.arguments[0])
  assert.equal(ids.length, 2)
  assert.notEqual(ids[0], ids[1])
  for (const threadId of ids) assert.ok(!await saver.getTuple(config({ threadId })))
})

test('同批第二项过期，已提交的第一项收口为未执行，删除图后仍可核验', async t => {
  const { saver, store } = persistent(t)
  const a = await stub(t)(['alpha.txt', 'beta.txt'])
  const response = await resume(a, 'approve')
  const b = JSON.parse(/event: approval.required\ndata: ([^\n]+)/.exec(response.raw)[1])
  assert.equal((await store.getApproval(a)).state, 'submitted')
  const later = Date.now() + approvalExpiryMs + 1000
  t.mock.method(Date, 'now', () => later)
  await sweepExpiredCheckpoints(store, buildChatGraph({}, { checkpointer: saver }), saver)
  const alpha = await store.getApproval(a)
  const beta = await store.getApproval(b)
  assert.deepEqual([alpha.state, alpha.outcome, beta.state, beta.outcome],
    ['consumed', 'not_executed', 'expired', 'not_executed'])
  assert.ok(!await saver.getTuple(config(a)))
})

test('过期删除失败保留候选，下一次重试成功，已清理项退出扫描', async t => {
  const { saver, store } = persistent(t)
  const card = await stub(t)('retry.txt')
  const graph = buildChatGraph({}, { checkpointer: saver })
  const later = Date.now() + approvalExpiryMs + 1000
  t.mock.method(Date, 'now', () => later)
  const remove = saver.deleteThread.bind(saver)
  let attempts = 0
  t.mock.method(saver, 'deleteThread', async id => {
    if (++attempts === 1) throw new Error('暂时不可用')
    return remove(id)
  })
  await sweepExpiredCheckpoints(store, graph, saver)
  assert.equal((await store.getApproval(card)).state, 'expired')
  assert.ok(await saver.getTuple(config(card)))
  await sweepExpiredCheckpoints(store, graph, saver)
  assert.equal(attempts, 2)
  assert.ok(!await saver.getTuple(config(card)))
  assert.deepEqual(await store.expiredCandidates(), [])
})

test('每次最多处理四项，过期后进程中断和删除后未回写都可继续收尾', async () => {
  const store = createMemoryApprovalStore()
  const saver = new MemorySaver()
  for (let i = 0; i < 6; i++) {
    const card = await store.createApproval({ approvalId: randomUUID(), threadId: randomUUID(), expiresAt: 1 })
    await store.markExpired(card)
  }
  await sweepExpiredCheckpoints(store, {}, saver)
  assert.equal((await store.expiredCandidates()).length, 2)
  await sweepExpiredCheckpoints(store, {}, saver)
  assert.deepEqual(await store.expiredCandidates(), [])
})

test('真实拒绝收口后删图短暂失败，下轮只重试终态快照并保留原回执', async t => {
  const { saver, store } = persistent(t)
  const card = await stub(t)('terminal-retry.txt')
  const graph = buildChatGraph({}, { checkpointer: saver })
  const remove = saver.deleteThread.bind(saver)
  let attempts = 0
  t.mock.method(saver, 'deleteThread', async id => {
    if (++attempts === 1) throw new Error('暂时不可用')
    return remove(id)
  })
  const response = await resume(card, 'reject')
  assert.equal(response.statusCode, 200)
  assert.doesNotMatch(response.raw, /event: run.error/)
  assert.equal(attempts, 1)
  const tuple = await saver.getTuple(config(card))
  const before = await store.getApproval(card)
  assert.equal(before.metadata.terminalCheckpoint, tuple.checkpoint.id)
  assert.equal(before.state, 'consumed')
  const later = Date.now() + approvalExpiryMs + 1000
  t.mock.method(Date, 'now', () => later)
  await sweepExpiredCheckpoints(store, graph, saver)
  await sweepExpiredCheckpoints(store, graph, saver)
  assert.equal(attempts, 2)
  assert.ok(!await saver.getTuple(config(card)))
  assert.equal((await store.getApproval(card)).outcome, 'not_executed')
  assert.deepEqual(await store.expiredCandidates(), [])
})

test('重试前再次核对图版本和同线程活动审批，其他线程的普通 consumed 不加入清理', async t => {
  const { saver, store } = persistent(t)
  const card = await stub(t)('terminal-safe.txt')
  const graph = buildChatGraph({}, { checkpointer: saver })
  const deletion = t.mock.method(saver, 'deleteThread', async () => { throw new Error('暂时不可用') })
  await resume(card)
  assert.equal(deletion.mock.callCount(), 1)
  const read = graph.getState.bind(graph)
  const changed = t.mock.method(graph, 'getState', async cfg => {
    const snapshot = await read(cfg)
    return { ...snapshot, config: { configurable: { thread_id: card.threadId, checkpoint_id: randomUUID() } } }
  })
  await sweepExpiredCheckpoints(store, graph, saver)
  changed.mock.restore()
  assert.equal(deletion.mock.callCount(), 1)
  const other = { approvalId: randomUUID(), threadId: randomUUID(), owner: randomUUID() }
  await store.createApproval(other)
  await store.claimApproval(other)
  await store.markExecutionResult({ ...other, outcome: 'not_executed' })
  const sibling = { approvalId: randomUUID(), threadId: card.threadId, owner: randomUUID() }
  await store.createApproval(sibling)
  for (const state of ['pending', 'in_progress', 'submitted']) {
    if (state === 'in_progress') await store.claimApproval(sibling)
    if (state === 'submitted') await store.markSubmitted(sibling)
    assert.deepEqual((await store.expiredCandidates()).map(c => c.approvalId), [card.approvalId])
    await sweepExpiredCheckpoints(store, graph, saver)
    assert.equal(deletion.mock.callCount(), 1)
    assert.ok(await saver.getTuple(config(card)))
    assert.equal((await store.getApproval(sibling)).state, state)
  }
})
