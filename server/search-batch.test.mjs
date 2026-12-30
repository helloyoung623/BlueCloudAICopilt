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

test('普通聊天竞品研究识别明确的三个真实产品及多维度，而不把用户要求当搜索对象',()=>{
 const q='帮我做一份面向企业办公场景的 AI Agent 竞品研究，对比 Microsoft 365 Copilot、ChatGPT Business 和 Claude Team。重点关注它们如何完成复杂跨应用任务，而不仅是聊天能力。\n\n请自行拆解研究任务，从官网、官方文档和实际产品案例搜集证据，逐一比较：文件与知识库访问、跨应用执行、任务规划、权限审批、自动化以及产物交付。';
 const plan=comparisonPlan(q);
 assert.deepEqual(plan.subjects,['Microsoft 365 Copilot','ChatGPT Business','Claude Team']);
 assert.deepEqual(plan.queries,plan.subjects.map(x=>x+' 文件与知识库访问 跨应用执行 官方文档'));
 assert.ok(plan.dimensions.includes('权限审批')&&plan.dimensions.includes('产物交付'));
 const base='文件知识库 跨应用执行 任务规划 自动化 产物交付 支持功能';
 const log=plan.subjects.map((x,i)=>({name:'web_search',ok:true,output:{results:[{title:x, snippet:base+(i===2?'':' 权限审批')}]}}));
 assert.deepEqual(comparisonGaps(plan,log),{subjects:['Claude Team'],focus:'权限审批',queries:['Claude Team 权限审批']});
 assert.equal(comparisonPlan(q+' 不要联网'),null);
});
