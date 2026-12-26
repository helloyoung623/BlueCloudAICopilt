import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { initialChatState } from './agent-graph.mjs'
import { createReportTurnHandlers } from './report-turn.mjs'
import { jobStore } from './agent-job-store.mjs'
import { enqueuePreparedReport, findExistingPreparedReport } from './report-job-product.mjs'

const ctx = { owner: randomUUID(), key: randomUUID(), conversationId: 9, runId: 1 }
const input = { report: { title: '报告', summary: '摘要', sections: [], complete: true },
  sources: [{ index: 1, title: '来源', url: 'https://example.org' }], formats: ['md'] }

test('已有导出查询失败不能解释为无任务，普通未启用请求仍跳过', async () => {
  assert.equal(await findExistingPreparedReport(null, null), null)
  await assert.rejects(findExistingPreparedReport(ctx, null))
  await assert.rejects(findExistingPreparedReport(ctx, { findProductByKey() { throw Error('offline') } }), /offline/)
})

test('同一发送并发入队，复用和不同 runId 冲突都只派发一次，其他账号及会话不可认领', async () => {
  let job, notifications = 0
  const store = {
    enqueue(owner, key, payload) {
      if (job) return owner === ctx.owner && payload.runId === ctx.runId && payload.conversationId === ctx.conversationId
        ? { job, reused: true } : { status: 409 }
      job = { id: randomUUID(), state: 'queued' }
      return { job }
    },
    findProductByKey(owner, key, conversation) {
      return owner === ctx.owner && key === ctx.key && conversation === ctx.conversationId ? job : null
    },
  }
  const submit = change => enqueuePreparedReport({ ...ctx, ...change }, input, { store, notify() { notifications++; return 'accepted' } })
  const results = await Promise.all([submit({}), submit({}), submit({ runId: 2 })])
  assert.deepEqual(results.map(r => r.jobId), [job.id, job.id, job.id])
  assert.deepEqual(await submit({ conversationId: 10 }), { accepted: false })
  assert.deepEqual(await submit({ owner: randomUUID() }), { accepted: false })
  assert.equal(notifications, 1)
})

test('入队回执丢失只读回原任务，读不到时保留未知状态', async () => {
  for (const state of ['running', null, 'offline']) {
    const calls = []
    const store = {
      enqueue() { calls.push('enqueue'); throw Error('lost ack') },
      findProductByKey(...args) {
        calls.push(args)
        if (state === 'offline') throw Error('offline')
        return state && { id: 'original', state }
      },
    }
    const result = await enqueuePreparedReport(ctx, input, { store, notify() { calls.push('notify') } })
    assert.deepEqual(calls, ['enqueue', [ctx.owner, ctx.key, ctx.conversationId]])
    assert.deepEqual(result, state === 'running' ? { accepted: true, jobId: 'original', delivery: 'pending' }
      : { accepted: false, uncertain: true })
  }
})

test('冲突后已完成的任务仍须核实文件映射，墓碑不能算作交付', async () => {
  const rows = []
  const store = {
    enqueue: () => ({ status: 409 }),
    findProductByKey: () => ({ id: 'original', state: 'succeeded' }),
    listProduct: () => rows,
  }
  const submit = () => enqueuePreparedReport(ctx, input, { store, notify: () => assert.fail() })
  assert.deepEqual(await submit(), { accepted: false, uncertain: true })
  rows.push({ id: 'original', request_key: ctx.key, state: 'succeeded', formats: ['md'],
    files: [{ file_id: randomUUID(), size_bytes: 100, format: 'md' }] })
  assert.equal((await submit()).jobId, 'original')
})

test('实际任务仓库识别相同导出指纹，重复请求不再派发', async () => {
  let saved, inserts = 0, notices = 0
  const client = {
    release() {},
    async query(sql, params) {
      if (sql.includes('insert into bluecloud_jobs.runs')) {
        inserts++
        saved = { id: randomUUID(), state: 'queued', fingerprint: params[2] }
        return { rows: [{ id: saved.id, state: saved.state }] }
      }
      if (sql.includes('fingerprint from')) return { rows: saved ? [saved] : [] }
      return { rows: [] }
    },
  }
  const reads = []
  const store = jobStore({
    connect: async () => client,
    async query(sql, args) {
      reads.push(args)
      return { rows: [saved] }
    },
  })
  const submit = () => enqueuePreparedReport(ctx, input, { store, notify() { notices++; return 'accepted' } })
  const first = await submit()
  assert.equal(first.accepted, true)
  assert.equal((await submit()).jobId, first.jobId)
  assert.deepEqual(reads, [[ctx.owner, ctx.key, String(ctx.conversationId)]])
  assert.equal(inserts, 1)
  assert.equal(notices, 1)
})

test('真实报告轮次并发冲突后只回放原正文及来源，清空 payload 后仅关联已验真文件', async () => {
  const original = {
    ...input, report: { ...input.report, summary: '第一份结论', uncertain: [], limitations: [] },
    sources: [{ title: '原始来源', url: 'https://example.org/original', index: 1 }], runId: 1,
  }
  for (const payload of [original, null]) {
    const events = []
    const store = {
      enqueue: () => ({ status: 409 }),
      findProductByKey: () => ({ id: 'first', state: payload ? 'running' : 'succeeded', payload }),
      listProduct: () => [{ id: 'first', request_key: ctx.key, state: 'succeeded', formats: ['md'],
        files: [{ file_id: randomUUID(), size_bytes: 125, format: 'md' }] }],
    }
    const { runReportTurn } = createReportTurnHandlers({
      ctx: { isClosed: () => false, reportRemainingMs: () => 0, reportReserveMs: 0 },
      reportExport: { ...ctx, runId: 2 }, res: {}, controller: new AbortController(), modelConfigs: [],
      state: { closed: false }, sse: (_, type, data) => events.push({ type, data }),
    }, { store, notify() { events.push({ type: 'unexpected-notify' }) } })
    const state = initialChatState({ activeToolNames: [], lastUserContent: '调研市场', reportFormats: ['md'] }, [])
    state.toolLog = [{ name: 'web_search', ok: true, output: { results: [
      { title: '并发第二份结论', url: 'https://example.org/second' },
    ] } }]
    await runReportTurn(state)
    const end = events.filter(event => event.type === 'run.end')
    assert.equal(end.length, 1)
    const answer = end[0].data
    assert.equal(answer.reportJobExisting, true)
    assert.equal(answer.reportJobKey, ctx.key)
    assert.equal(events.some(e => ['report.file', 'unexpected-notify'].includes(e.type)), false)
    assert.doesNotMatch(JSON.stringify(events.find(e => e.type === 'tool.result').data), /第一份结论|原始来源/)
    assert.equal(events.filter(e => e.type === 'message.delta').map(e => e.data.text).join(''), answer.text)
    assert.doesNotMatch(answer.text, /并发第二份结论/)
    if (payload) assert.match(answer.text, /第一份结论/)
    else assert.equal(answer.text, '')
    assert.deepEqual(answer.sources, payload ? [{ title: '原始来源', url: 'https://example.org/original', kind: 'web' }] : [])
    assert.deepEqual(events.find(e => e.type === 'answer.end').data.sources, answer.sources)
  }
})

test('前置保存未确认时服务端阻止报告和工作台旁路，模型只可读，不能创建自动化', async () => {
  const { needsSavedOperation, toolAccess } = await import('./tool-authorization.mjs')
  const { selectToolSchemas } = await import('./tools.mjs')
  const { riskOf } = await import('./tool-policy.mjs')
  const chat = { messages: [{ role: 'user', content: '云端保存失败验收' }], lastUserText: '云端保存失败验收' }
  assert.equal(needsSavedOperation(chat), false)
  for (const extra of [{ reportRound: true }, { workbenchRound: true }, { automationSeed: {} },
    { lastUserText: '创建自动化任务' }, { intentMode: 'workbench' }]) {
    assert.equal(needsSavedOperation({ ...chat, ...extra }), true)
  }
  const input = { operationUnconfirmed: true, lastUserContent: '创建自动化任务',
    activeToolNames: ['get_weather', 'create_automation', 'create_workbench', 'debug_delete_note'] }
  const names = selectToolSchemas(input, true).map(schema => schema.function.name)
  assert.ok(names.includes('get_weather'))
  assert.ok(names.every(name => riskOf(name) === 'read'))
  const access = toolAccess({ input })
  for (const name of input.activeToolNames) assert.equal(access.allows(name), name === 'get_weather')
})

test('未确认保存的工作台澄清在真实聊天入口即返回 409，不发起模型判定或构建', async t => {
  const { Readable } = await import('node:stream')
  const { EventEmitter } = await import('node:events')
  const { issueModelToken } = await import('./model-access.mjs')
  const { assessWorkbenchRequest } = await import('./workbench-clarify.mjs')
  const env = {
    MODEL_SWITCH_SECRET: randomUUID(), MODEL_SWITCH_PASSWORD: '483927',
    ZHIPU_API_KEY: 'zhipu-workbench-test-key-000000000000', ZHIPU_BASE_URL: 'https://zhipu.test',
    AGENT_APPROVAL_PERSISTENCE: '0',
  }
  const before = Object.keys(env).map(key => [key, process.env[key]])
  t.after(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  Object.assign(process.env, env)
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: JSON.stringify({ needsClarify: false }) } }],
  }))
  const { handleChat } = await import('./index.mjs')
  const modelToken = issueModelToken({ secret: env.MODEL_SWITCH_SECRET, userId: randomUUID() })
  for (const [content, workbench] of [['构建一个库存工作台', false], ['你好', true]]) {
    const messages = [{ role: 'user', content }]
    assert.equal(assessWorkbenchRequest(messages, { explicitWorkbench: workbench }).mode, 'clarify')
    const body = { modelToken, model: 'zhipu', messages, workbench, operationUnconfirmed: true }
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' },
    })
    let status, result
    const res = Object.assign(new EventEmitter(), {
      writeHead(code) { status = code }, write() { return true }, end(data) { result = data },
    })
    await handleChat(req, res)
    assert.equal(upstream.mock.callCount(), 0)
    assert.equal(status, 409)
    assert.equal(JSON.parse(result).outcome, 'not_executed')
  }
})
