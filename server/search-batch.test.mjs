import test from 'node:test'
import assert from 'node:assert/strict'
import { comparisonGaps, comparisonPlan, runSearchBatch } from './search-batch.mjs'
import { collectReportSources } from './report-build.mjs'

const question = '我们正在开发一款办公助手。深入调研同类产品，包括 Microsoft 365 Copilot、ChatGPT、Claude、飞书和钉钉，分析核心能力、产品差异、商业模式和用户痛点。'
const comparison = comparisonPlan(question)
const state = { flags: { comparison }, step: 0, input: { lastUserContent: question }, toolLog: [], conversation: [], collectedSources: [], toolCache: {} }
const calls = comparison.queries.map((query, id) => ({ id, function: { name: 'web_search', arguments: JSON.stringify({ query }) } }))
const context = () => ({ searchTimeoutMs: 17000 })
const ctx = { isClosed: () => false, emit() {} }

test('明确的竞品列表合并维度，背景和指标列表不单独成为搜索对象', () => {
  assert.deepEqual(comparison.subjects, ['Microsoft 365 Copilot', 'ChatGPT', 'Claude', '飞书', '钉钉'])
  assert.equal(comparison.queries[0], 'Microsoft 365 Copilot 核心能力 商业模式')
  assert.equal(comparisonPlan('调研办公软件的价格、用户痛点和核心能力'), null)
  assert.equal(comparisonPlan('依次调研飞书和钉钉'), null)
  assert.equal(comparisonPlan('调研单一产品'), null)
  assert.equal(comparisonPlan('帮我调研新能源但不要Word、PDF和Markdown'), null)
})

test('五个搜索同时开始，乱序和单项失败不影响其他结果及工具消息顺序', async () => {
  const events = []
  const pending = []
  const run = runSearchBatch({ ...ctx, emit: (name, data) => events.push({ name, data }) }, state, calls, context,
    () => new Promise(resolve => pending.push(resolve)))
  assert.equal(pending.length, 5)
  for (let i = 4; i >= 0; i--) {
    pending[i]({ ok: i !== 2, output: { results: i === 2 ? [] : [{ title: '功能 订阅 用户反馈', url: 'https://example.org/' + i }] } })
  }
  const result = await run
  assert.deepEqual(events.map(e => e.name), ['plan.summary', 'tool.call', 'tool.result'])
  assert.deepEqual(result.conversation.map(m => m.tool_call_id), [0,1,2,3,4])
  assert.deepEqual(comparisonGaps(comparison, result.toolLog).subjects, ['Claude'])
  assert.equal(collectReportSources(result.toolLog).length, 4)
  assert.equal(comparisonGaps(comparison, Array(5).fill(result.toolLog[0])), null)
})

test('混合操作或预算过低时不进入并行路径，取消后不再发结果', async () => {
  const fail = () => assert.fail('不应执行')
  assert.equal(await runSearchBatch(ctx, state, [calls[0], { function: { name: 'create_automation' } }], context, fail), null)
  assert.equal(await runSearchBatch(ctx, state, calls, () => ({ searchTimeoutMs: 1200 }), fail), null)
  const controller = new AbortController()
  const result = await runSearchBatch({ ...ctx, signal: controller.signal }, state, calls, context, async () => controller.abort())
  assert.equal(result.next, 'end')
})

test('来源上限内每个对象和补查都保留引用位置', () => {
  const entries = Array.from({ length: 10 }, (_, i) => ({
    name: 'web_search', batchId: 'batch-' + Math.floor(i / 5), ok: true,
    output: { results: Array.from({ length: 4 }, (_, j) => ({ title: '资料' + i, url: 'https://example.org/' + i + '/' + j })) },
  }))
  const sources = collectReportSources(entries)
  assert.equal(sources.length, 12)
  assert.equal(new Set(sources.map(s => s.title)).size, 10)
})
