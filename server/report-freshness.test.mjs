// 时效性纯函数：注入固定日期，证明年份来自当前时间而不是硬编码，历史年份原样保留。
import test from 'node:test'
import assert from 'node:assert/strict'
import { currentYear, resolveSearchQueryTime, reportFreshnessNote } from './report-freshness.mjs'

const NOW_2026 = new Date('2026-12-13T02:00:00Z') // 北京时间 2026-12-13 10:00
const NOW_2031 = new Date('2031-05-08T02:00:00Z')

test('currentYear 跟随注入日期，跟着 Asia/Shanghai 走', () => {
  assert.equal(currentYear(NOW_2026), 2026)
  assert.equal(currentYear(NOW_2031), 2031)
})

test('用户没给年份：模型塞的旧年份换成注入日期的年份，不是代码写死的 2026', () => {
  assert.equal(resolveSearchQueryTime('新能源行业现状 2023', '帮我调研新能源行业现状', NOW_2026), '新能源行业现状 2026')
  assert.equal(resolveSearchQueryTime('新能源行业现状 2023', '帮我调研新能源行业现状', NOW_2031), '新能源行业现状 2031')
})

test('关键词本身带现状/最新但没年份：补上当前年份', () => {
  assert.equal(resolveSearchQueryTime('新能源行业现状', '帮我调研新能源行业现状', NOW_2026), '新能源行业现状 2026')
  assert.equal(resolveSearchQueryTime('咖啡市场 最新格局', '调研咖啡市场的最新格局', NOW_2026), '咖啡市场 最新格局 2026')
  // 关键词已经是中性主题词（没有时效性措辞）时不擅自加年份，避免改动既有新闻/调研行为。
  assert.equal(resolveSearchQueryTime('咖啡市场 格局', '调研咖啡市场的最新格局', NOW_2026), '咖啡市场 格局')
})

test('用户点名历史年份：无论检索词里是什么年份都不改', () => {
  assert.equal(resolveSearchQueryTime('新能源行业现状 2023', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状 2023')
  assert.equal(resolveSearchQueryTime('新能源行业现状', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状')
})

test('非现状类查询完全不碰', () => {
  assert.equal(resolveSearchQueryTime('今日新闻', '今天有什么新闻', NOW_2026), '今日新闻')
  assert.equal(resolveSearchQueryTime('2026 国内大模型 价格战', '帮我调研一下 2026 年国内大模型价格战', NOW_2026), '2026 国内大模型 价格战')
  assert.equal(resolveSearchQueryTime('', '帮我调研新能源行业现状', NOW_2026), '')
})

const logWith = (...publishedAt) => [{
  name: 'web_search', ok: true, output: { results: publishedAt.map(value => ({ title: '资料', publishedAt: value })) },
}]

test('只拿到旧资料：给出时间局限，年份来自注入日期', () => {
  const note = reportFreshnessNote({ question: '帮我调研新能源行业现状', toolLog: logWith('Mon, 01 Jan 2024 00:00:00 GMT'), now: NOW_2026 })
  assert.match(note, /早于 2026 年/)
  assert.match(note, /不能代表当前现状/)
  assert.match(note, /没有补充未经检索证实的新资料/)
  const later = reportFreshnessNote({ question: '帮我调研新能源行业现状', toolLog: logWith('Mon, 01 Jan 2024 00:00:00 GMT'), now: NOW_2031 })
  assert.match(later, /早于 2031 年/)
})

test('无日期资料：说明未标注发布时间，不当成当前现状', () => {
  const note = reportFreshnessNote({ question: '帮我调研新能源行业现状', toolLog: logWith(null), now: NOW_2026 })
  assert.match(note, /未标注发布时间/)
  assert.match(note, /2026 年的现状/)
})

test('有一条当年资料就不加局限说明，不误导', () => {
  assert.equal(reportFreshnessNote({
    question: '帮我调研新能源行业现状',
    toolLog: logWith('Mon, 01 Jan 2024 00:00:00 GMT', 'Sat, 12 Dec 2026 00:00:00 GMT'),
    now: NOW_2026,
  }), null)
})

test('用户明确历史年份 / 非现状需求 / 检索失败：都不加当前现状的局限说明', () => {
  const old = logWith('Mon, 01 Jan 2024 00:00:00 GMT')
  assert.equal(reportFreshnessNote({ question: '帮我调研 2023 年新能源行业现状', toolLog: old, now: NOW_2026 }), null)
  assert.equal(reportFreshnessNote({ question: '帮我查一下公司的发展历程', toolLog: old, now: NOW_2026 }), null)
  assert.equal(reportFreshnessNote({ question: '帮我调研新能源行业现状', toolLog: [{ name: 'web_search', ok: false, output: {} }], now: NOW_2026 }), null)
  assert.equal(reportFreshnessNote({ question: '帮我调研新能源行业现状', toolLog: [], now: NOW_2026 }), null)
})
