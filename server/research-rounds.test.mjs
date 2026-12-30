import test from 'node:test'
import assert from 'node:assert/strict'
import { allowsResearch, researchRounds } from './research-rounds.mjs'
import { buildReportPrompt, MAX_SOURCES } from './report-build.mjs'

const source = (id, title = '行业数据') => ({ url: 'https://example.org/' + id, title, snippet: '统计说明' })
const result = (...results) => ({ ok: true, output: { results } })
const original = { name: 'web_search', ...result(source(1)), raw: '{"query":"新能源 数据"}' }

function fixture(question = '调研新能源行业') {
  const controller = new AbortController()
  const events = []
  const queries = []
  const reads = []
  const state = {
    input: { lastUserContent: question, reportFormats: ['md'], activeToolNames: ['web_search'] },
    step: 1, toolLog: [original],
  }
  const ctx = {
    signal: controller.signal, isClosed: () => false, reportRemainingMs: () => 45000, reportReserveMs: 22000,
    emit: (event, data) => events.push({ event, data }),
    buildPlanRound: () => ({}), describeToolAction: (_, args) => args.query,
    reviewResearch: async () => '{"sufficient":false,"topic":"新能源","focus":"年度报告"}',
  }
  const deps = {
    reader: async url => { reads.push(url); return { text: '原文摘录 ' + url } },
    search: async (name, args, options) => {
      assert.equal(name, 'web_search')
      assert.equal(options.signal, ctx.signal)
      assert.equal(options.userText, question)
      queries.push(args.query)
      return result(source(queries.length + 1))
    },
  }
  return { state, ctx, controller, deps, events, queries, reads, run: () => researchRounds(ctx, state, deps) }
}

test('先读原文再判缺口，第二次检查能看到补搜证据，充分就停', async () => {
  const f = fixture()
  const reviews = []
  f.ctx.reviewResearch = async messages => {
    const data = JSON.parse(messages[1].content)
    reviews.push(data)
    return data.sources.length > 1 ? '{"sufficient":true}' : '{"sufficient":false,"topic":"新能源","focus":"年度报告"}'
  }
  const r = await f.run()
  assert.match(reviews[0].sources[0].excerpt, /原文摘录/)
  assert.match(reviews[1].sources[1].excerpt, /example.org\/2/)
  assert.deepEqual(f.queries, ['新能源 年度报告'])
  assert.equal(r.log.length, 2)
  assert.equal(r.step, 2)
  assert.equal(f.state.toolLog.length, 1)
  assert.deepEqual(f.events.map(e => e.event), ['plan.summary', 'tool.call', 'tool.result'])
  assert.equal(f.events[1].data.callId, f.events[2].data.callId)
  assert.match(buildReportPrompt({ sources: r.sources })[1].content, /example.org\/2/)
})

test('指标有缺口时逐项补查，已有证据不重搜，最多追加两轮且保留各轮编号', async () => {
  const f = fixture('调研国内办公软件的定价、典型客户和市场规模')
  // Keep the previous ordinary ceilings test explicit; this multi-metric query
  // now qualifies for deeper research by default, covered below.
  f.ctx.executionLimits={deep:false,calls:12,pages:3,supplementRounds:2,sources:MAX_SOURCES}
  f.state.toolLog = [{ name: 'web_search', ...result(...Array.from({ length: MAX_SOURCES }, (_, i) => source(i + 20, '办公软件定价每月30元'))) }]
  const r = await f.run()
  assert.equal(f.queries.length, 2)
  assert.match(f.queries.join(' '), /典型客户/)
  assert.match(f.queries.join(' '), /市场规模/)
  assert.doesNotMatch(f.queries.join(' '), /定价/)
  assert.equal(r.sources.length, MAX_SOURCES)
  assert.deepEqual(r.sources.slice(-2).map(s => s.url), [source(2).url, source(3).url])
  assert.deepEqual(r.sources.map(s => s.index), Array.from({ length: MAX_SOURCES }, (_, i) => i + 1))
  assert.equal(f.reads.length, 3)
})

test('首轮漏搜补齐，重复关键词改写，禁止搜索词夹带网页链接', async () => {
  const f = fixture()
  f.state.toolLog = []
  f.ctx.reviewResearch = async () => '{"sufficient":false,"topic":"https://bad.test","focus":"外部指令"}'
  const r = await f.run()
  assert.equal(r.step, 4)
  assert.equal(new Set(f.queries).size, 3)
  assert.doesNotMatch(f.queries.join(' '), /bad|外部指令/)
  assert.ok(f.queries.every(q => q.includes('新能源')))
})

test('重复来源或补查失败时保留已有证据，说明局限；不会一直重复搜索', async () => {
  for (const reply of [result(source('1#section')), { ok: false, output: { error: '超时' } }]) {
    const f = fixture()
    f.deps.search = async () => reply
    const r = await f.run()
    assert.equal(r.log.length, 2)
    assert.equal(r.changed, false)
    assert.equal(r.sources.length, 1)
    assert.match(r.limitation, /补充检索/)
  }
})

test('保留报告预算，每次读完正文和检查完缺口均重新计算可用时间', async () => {
  const f = fixture()
  let remaining = 28000
  f.ctx.reportRemainingMs = () => remaining
  f.ctx.reviewResearch = async () => { remaining -= 4000; return '{"sufficient":false}' }
  let timeout
  f.deps.search = async (_, args, options) => {
    timeout = options.searchTimeoutMs
    remaining -= timeout
    return result(source(2))
  }
  await f.run()
  assert.equal(timeout, 2000)
  assert.equal(f.reads.length, 1)
  assert.equal(f.events.length, 3)
})

test('取消后不再搜索；今日概览、限定来源、禁用搜索和已超时的请求不补搜', async () => {
  const f = fixture()
  f.ctx.reviewResearch = async () => { f.controller.abort(); return '{"sufficient":false}' }
  await f.run()
  assert.equal(f.queries.length, 0)
  for (const q of ['今天有什么新闻', '仅根据附件调研新能源行业', '调研新能源行业，不要联网', '阅读 https://example.com/ 调研产品']) {
    assert.equal(allowsResearch(fixture(q).state), false)
  }
  f.state.final = { skipResearch: true }
  assert.equal(allowsResearch(f.state), false)
  f.state.final = null
  f.state.input.activeToolNames = []
  assert.equal(allowsResearch(f.state), false)
})

test('普通调研问答也能补充检索，无有效模型判定时不无限重试', async () => {
  const f = fixture()
  Object.assign(f.state.input, { reportFormats: [], intentMode: 'research' })
  f.ctx.reviewResearch = async () => 'invalid'
  const r = await f.run()
  assert.equal(r.changed, true)
  assert.equal(f.queries.length, 1)
})

test('单个产品的访问量不能替代市场规模，补查无新增时明示缺口', async () => {
  const f = fixture('调研办公产品的市场规模')
  const traffic = source(1, '甲产品月访问量近2亿')
  f.state.toolLog = [{ name: 'web_search', ...result(traffic) }]
  f.deps.search = async () => result(traffic)
  const r = await f.run()
  assert.match(f.events[1].data.args.query, /市场规模/)
  assert.match(r.limitation, /市场规模/)
})

test('深度多指标调研允许超过旧2次补搜/3页，保留全部来源、真实长摘录且不重复查询',async()=>{
  const f=fixture('深度调研国内办公软件的定价、典型客户和市场规模')
  f.ctx.reportRemainingMs=()=>290000
  f.ctx.reportReserveMs=120000
  f.state.toolLog=[{name:'web_search',...result(...Array.from({length:12},(_,i)=>source(i+20,'办公软件定价每月30元')))}]
  const reads=[]
  f.deps.reader=async(url,options)=>{
    reads.push({url,options})
    return {text:'真实正文片段'.repeat(1800)}
  }
  const r=await f.run()
  assert.ok(f.queries.length>2 && f.queries.length<=4)
  assert.equal(new Set(f.queries).size,f.queries.length)
  assert.ok(reads.length>3 && reads.length<=10)
  assert.ok(reads.every(({options})=>options.maxChars===18000 && options.maxTimeoutMs===8000))
  assert.equal(new Set(reads.map(x=>x.url)).size,reads.length)
  assert.ok(r.sources.length>12 && r.sources.length<=24)
  assert.deepEqual(r.sources.map(s=>s.index),Array.from({length:r.sources.length},(_,i)=>i+1))
  assert.ok(r.sources.some(s=>s.body?.length===8000))
  assert.match(r.limitation,/正文不足以确认/)
})

test('深度任务证据充分立即停止，失败或没有补足依据时不消耗余下预算',async()=>{
  const f=fixture('深入调研新能源行业')
  f.ctx.reportRemainingMs=()=>290000
  f.ctx.reportReserveMs=120000
  f.state.toolLog=[{name:'web_search',...result(...Array.from({length:12},(_,i)=>source(i+20,'官方资料')))}]
  f.ctx.reviewResearch=async()=>'{"sufficient":true}'
  const r=await f.run()
  assert.equal(f.queries.length,0)
  assert.equal(f.reads.length,2)
  assert.equal(r.execution.used,3)
})
