// 时效性纯函数：注入固定日期，证明年份来自当前时间而不是硬编码，历史范围原样保留。
import test from 'node:test'
import assert from 'node:assert/strict'
import { currentYear, classifyYearScope, resolveSearchQueryTime, reportFreshnessNote, reportTrendCoverageNote } from './report-freshness.mjs'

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

test('普通历史问题：用户没说现状，检索词里的年份一个都不动', () => {
  assert.equal(resolveSearchQueryTime('新能源汽车 2020 2021 销量', '新能源汽车过去的发展历程是怎样的？', NOW_2026), '新能源汽车 2020 2021 销量')
  assert.equal(resolveSearchQueryTime('新能源汽车 2019 销量', '2019 年新能源汽车销量如何？', NOW_2026), '新能源汽车 2019 销量')
})

test('过去三年 / 时间范围：多个年份都保留，不能被全局替换', () => {
  assert.equal(resolveSearchQueryTime('新能源汽车 2023 2024 2025 销量', '帮我调研过去三年新能源汽车销量变化', NOW_2026), '新能源汽车 2023 2024 2025 销量')
  assert.equal(resolveSearchQueryTime('新能源汽车 2021 2022 销量', '调研 2021-2022 年新能源汽车情况', NOW_2026), '新能源汽车 2021 2022 销量')
  // 即便用户同时提了「现状」，检索词里多个年份仍按时间范围保留。
  assert.equal(resolveSearchQueryTime('新能源汽车 2023 2024 销量', '调研新能源行业现状，看看过去两年销量', NOW_2026), '新能源汽车 2023 2024 销量')
})

test('用户点名单个年份：纠正模型搜错的年份，同年份不动', () => {
  assert.equal(resolveSearchQueryTime('新能源行业现状 2024', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状 2023')
  assert.equal(resolveSearchQueryTime('新能源行业现状 2023', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状 2023')
  // 用户给了年份、模型关键词没写：补上用户那一年，让真实检索落在用户要求的范围。
  assert.equal(resolveSearchQueryTime('新能源行业现状 市场规模', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状 市场规模 2023')
  // 用户给的是范围时，模型关键词里的年份一律保留，不擅自选一个。
  assert.equal(resolveSearchQueryTime('新能源行业现状 2024', '帮我调研 2020 到 2023 年新能源行业现状', NOW_2026), '新能源行业现状 2024')
})

test('发展史及现状：历史检索关键词里的年份不能被改成当前年', () => {
  assert.equal(resolveSearchQueryTime('新能源汽车发展史 2018', '帮我梳理新能源汽车发展史及现状', NOW_2026), '新能源汽车发展史 2018')
  assert.equal(resolveSearchQueryTime('新能源行业发展历程 2015', '新能源行业现状和发展历程', NOW_2026), '新能源行业发展历程 2015')
  // 同一轮里关键词是纯现状检索（不带历史措辞）时，仍按当前年纠正。
  assert.equal(resolveSearchQueryTime('新能源行业现状 2023', '新能源行业现状及发展史', NOW_2026), '新能源行业现状 2026')
})

test('非现状类查询完全不碰', () => {
  assert.equal(resolveSearchQueryTime('今日新闻', '今天有什么新闻', NOW_2026), '今日新闻')
  assert.equal(resolveSearchQueryTime('2026 国内大模型 价格战', '帮我调研一下 2026 年国内大模型价格战', NOW_2026), '2026 国内大模型 价格战')
  assert.equal(resolveSearchQueryTime('', '帮我调研新能源行业现状', NOW_2026), '')
})

const sourcesWith = (...publishedAt) => publishedAt.map(value => ({ title: '资料', publishedAt: value }))

test('只拿到旧资料：给出时间局限，年份来自注入日期', () => {
  const notes = reportFreshnessNote({ question: '帮我调研新能源行业现状', sources: sourcesWith('Mon, 01 Jan 2024 00:00:00 GMT'), now: NOW_2026 })
  assert.equal(notes.length, 1)
  assert.match(notes[0], /早于 2026 年/)
  assert.match(notes[0], /不能代表当前现状/)
  assert.match(notes[0], /没有补充未经检索证实的新资料/)
  const later = reportFreshnessNote({ question: '帮我调研新能源行业现状', sources: sourcesWith('Mon, 01 Jan 2024 00:00:00 GMT'), now: NOW_2031 })
  assert.match(later[0], /早于 2031 年/)
})

test('无日期资料：说明未标注发布时间，不当成当前现状', () => {
  const notes = reportFreshnessNote({ question: '帮我调研新能源行业现状', sources: sourcesWith(''), now: NOW_2026 })
  assert.equal(notes.length, 1)
  assert.match(notes[0], /未标注发布时间/)
  assert.match(notes[0], /2026 年的现状/)
})

test('旧资料与无日期资料混合：分别说明已知和未知，不断言全部是旧资料', () => {
  const notes = reportFreshnessNote({
    question: '帮我调研新能源行业现状',
    sources: sourcesWith('Mon, 01 Jan 2024 00:00:00 GMT', ''),
    now: NOW_2026,
  })
  assert.equal(notes.length, 2, '已知旧日期与未知日期要分别说清')
  assert.match(notes[0], /早于 2026 年/)
  assert.match(notes[1], /未标注发布时间/)
  assert.doesNotMatch(notes.join(''), /全部资料.*早于|所有资料.*早于/)
})

test('当年资料不能消除其他来源的提示：旧资料和无日期资料仍分别说明', () => {
  const notes = reportFreshnessNote({
    question: '帮我调研新能源行业现状',
    sources: sourcesWith(
      'Sat, 12 Dec 2026 00:00:00 GMT', // 当年
      'Mon, 01 Jan 2024 00:00:00 GMT', // 旧
      '', // 无日期
    ),
    now: NOW_2026,
  })
  assert.equal(notes.length, 2, '有当年来源也要说清旧资料与无日期资料的局限')
  assert.match(notes[0], /早于 2026 年.*只能反映当时的情况/)
  assert.match(notes[1], /未标注发布时间/)
  assert.doesNotMatch(notes.join(''), /全部资料.*早于|所有资料.*早于/)
  // 发布时间只说明资料何时发布，不等于内容已核实。
  assert.match(notes.join(''), /发布时间.*不等于.*核实|发布时间.*不代表.*核实/)
})

test('全部都是当年资料：不加时效局限说明，避免误导', () => {
  assert.deepEqual(reportFreshnessNote({
    question: '帮我调研新能源行业现状',
    sources: sourcesWith('Sat, 12 Dec 2026 00:00:00 GMT', 'Sun, 13 Dec 2026 00:00:00 GMT'),
    now: NOW_2026,
  }), [])
})

test('用户明确历史年份 / 非现状需求 / 没有来源：都不加当前现状的局限说明', () => {
  const old = sourcesWith('Mon, 01 Jan 2024 00:00:00 GMT')
  assert.deepEqual(reportFreshnessNote({ question: '帮我调研 2023 年新能源行业现状', sources: old, now: NOW_2026 }), [])
  assert.deepEqual(reportFreshnessNote({ question: '帮我查一下公司的发展历程', sources: old, now: NOW_2026 }), [])
  assert.deepEqual(reportFreshnessNote({ question: '帮我调研新能源行业现状', sources: [], now: NOW_2026 }), [])
})

// ── 第十三轮：一个四位年份不代表「只问那一年」────────────────────────────────
// 「以来 / 发展史 / 对当前市场的影响」都会让同一句话里的年份只属于其中一条检索；
// 按整句话统一替换会把 2024 → 2023、2018 → 2023，或者给「当前市场」补上 2023。

test('年份范围判定：出现一个四位年份不等于「只问那一年」', () => {
  assert.equal(classifyYearScope('帮我调研新能源行业现状').kind, 'none')
  assert.equal(classifyYearScope('帮我调研 2023 年新能源行业现状').kind, 'single')
  assert.equal(classifyYearScope('帮我调研 2023 年以来的新能源汽车销量趋势').kind, 'range')
  assert.equal(classifyYearScope('帮我调研 2020 到 2023 年新能源行业现状').kind, 'range')
  assert.equal(classifyYearScope('帮我调研 2023 年新能源行业现状及发展史').kind, 'history')
  assert.equal(classifyYearScope('帮我调研 2023 年政策对当前市场的影响').kind, 'mixed')
  // 「一起 / 引起」这类日常用词不能被当成「2023 年起」的范围标记。
  assert.equal(classifyYearScope('帮我调研 2023 年新能源行业现状，一起看看数据').kind, 'single')
  assert.equal(classifyYearScope('帮我调研 2023 年新能源行业现状，会引起哪些变化').kind, 'single')
})

test('范围 / 历史主题 / 历史与当前混合：一条检索词都不改写', () => {
  assert.equal(resolveSearchQueryTime('新能源汽车 2024 销量', '帮我调研 2023 年以来的新能源汽车销量趋势', NOW_2026), '新能源汽车 2024 销量')
  assert.equal(resolveSearchQueryTime('新能源汽车 2023 销量', '帮我调研 2023 年以来的新能源汽车销量趋势', NOW_2026), '新能源汽车 2023 销量')
  assert.equal(resolveSearchQueryTime('当前市场 格局', '帮我调研 2023 年政策对当前市场的影响', NOW_2026), '当前市场 格局')
  assert.equal(resolveSearchQueryTime('2023 年补贴政策', '帮我调研 2023 年政策对当前市场的影响', NOW_2026), '2023 年补贴政策')
  assert.equal(resolveSearchQueryTime('新能源汽车发展史 2018', '帮我调研 2023 年新能源行业现状及发展史', NOW_2026), '新能源汽车发展史 2018')
})

test('只问某一年仍照旧补年份 / 纠正年份：上一轮的修复不退化', () => {
  assert.equal(resolveSearchQueryTime('新能源行业现状 市场规模', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状 市场规模 2023')
  assert.equal(resolveSearchQueryTime('新能源行业现状 2024', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状 2023')
  assert.equal(resolveSearchQueryTime('新能源行业现状 2023', '帮我调研 2023 年新能源行业现状', NOW_2026), '新能源行业现状 2023')
})

test('历史年份 + 当前情况混合：旧日期与无日期来源仍分别提示', () => {
  const notes = reportFreshnessNote({
    question: '帮我调研 2023 年政策对当前市场的影响',
    sources: sourcesWith('Mon, 01 Jan 2024 00:00:00 GMT', ''),
    now: NOW_2026,
  })
  assert.equal(notes.length, 2, '旧资料与无日期资料要分别说明')
  assert.match(notes[0], /早于 2026 年/)
  assert.match(notes[1], /未标注发布时间/)
})

// ── 第十四轮：同一年重复 / 「以来 + 当前现状」/ 趋势的资料覆盖范围 ──────────────

test('同一年说了两遍仍算「只问那一年」：不能当成时间范围', () => {
  const repeated = classifyYearScope('帮我调研 2023 年的新能源汽车销量，2023 年这一年的情况')
  assert.equal(repeated.kind, 'single', '重复同一年是强调，不是 2023–2023 的范围')
  assert.deepEqual(repeated.years, ['2023'])
  // 重复同一年 + 模型搜错年份：仍要纠正，不能因为「出现两个年份」放过。
  assert.equal(
    resolveSearchQueryTime('新能源行业现状 2024', '帮我调研 2023 年的新能源汽车销量，2023 年这一年的情况', NOW_2026),
    '新能源行业现状 2023',
  )
  // 真正两个不同年份仍是范围，一个字都不改。
  assert.equal(classifyYearScope('帮我调研 2023 年和 2024 年的新能源汽车销量').kind, 'range')
  assert.equal(
    resolveSearchQueryTime('新能源行业现状 2024', '帮我调研 2023 年和 2024 年的新能源汽车销量', NOW_2026),
    '新能源行业现状 2024',
  )
})

test('「以来」+ 另起一句问当前现状：既不是纯历史，也不是纯现状', () => {
  const scope = classifyYearScope('帮我调研 2023 年以来的新能源汽车销量趋势和当前现状')
  assert.equal(scope.kind, 'range')
  assert.equal(scope.currentToo, true, '「以来」只说明起点，另一小句仍在问现在')
  // 只问「以来」不问现状：不提示（旧资料是问题本身要的）。
  assert.equal(classifyYearScope('帮我调研 2023 年以来的新能源汽车销量趋势').currentToo, false)
})

test('「以来」+ 当前现状：旧资料与无日期资料仍分别提示', () => {
  const notes = reportFreshnessNote({
    question: '帮我调研 2023 年以来的新能源汽车销量趋势和当前现状',
    sources: sourcesWith('Mon, 01 Jan 2024 00:00:00 GMT', ''),
    now: NOW_2026,
  })
  assert.equal(notes.length, 2, '旧日期与无日期要分别说明')
  assert.match(notes[0], /早于 2026 年.*只能反映当时的情况/)
  assert.match(notes[1], /未标注发布时间/)
  // 只问「以来」不问现状时不给（那种问题拿到旧资料是应该的）。
  assert.deepEqual(reportFreshnessNote({
    question: '帮我调研 2023 年以来的新能源汽车销量趋势',
    sources: sourcesWith('Mon, 01 Jan 2024 00:00:00 GMT'),
    now: NOW_2026,
  }), [])
})

const trendSources = (...texts) => texts.map((text, index) => ({
  title: `资料 ${index + 1}`,
  snippet: text,
  publishedAt: '',
}))

test('年份或发布时间出现不等于有对应指标的年度数据', () => {
  const note = reportTrendCoverageNote({
    question: '调研2023年以来的新能源汽车销量趋势',
    sources: [
      { title: '新能源汽车发展论坛举行', snippet: '产业交流活动', publishedAt: '2024-06-01' },
      { title: '2023至2026年新能源汽车发展论坛', snippet: '展会交流', publishedAt: '' },
    ],
    now: NOW_2026,
  }).join('')
  assert.match(note, /不能.*确认|无法确认/)
  assert.doesNotMatch(note, /资料只覆盖|已覆盖|完整覆盖/)
})

test('趋势覆盖：年份字样齐全也不代表同口径数据完整', () => {
  const notes = reportTrendCoverageNote({
    question: '帮我调研 2023 年以来的新能源汽车销量趋势',
    sources: trendSources('2023 年销量 800 万辆', '2024 年销量 950 万辆', '2025 年销量 1100 万辆', '2026 年上半年销量继续增长'),
    now: NOW_2026,
  })
  assert.match(notes.join(''), /无法确认.*逐年同口径数据是否完整/)
  assert.doesNotMatch(notes.join(''), /未出现/)
})

test('趋势覆盖：区分没出现的年份字样和缺失的年度资料', () => {
  const notes = reportTrendCoverageNote({
    question: '帮我调研 2023 年以来的新能源汽车销量趋势',
    sources: trendSources('2023 年销量 800 万辆'),
    now: NOW_2026,
  })
  assert.equal(notes.length, 1)
  assert.match(notes[0], /标题与摘要未出现 2024、2025、2026 年的年份字样/)
  assert.match(notes[0], /无法确认 2023–2026 年的逐年同口径数据是否完整/)
  assert.doesNotMatch(notes[0], /缺少.*资料|只覆盖/)
})

test('趋势覆盖：资料完全没标年份时不说「覆盖」，只说无法确认', () => {
  const notes = reportTrendCoverageNote({
    question: '帮我调研近三年的新能源汽车销量趋势',
    sources: trendSources('销量继续增长，具体数据未公布'),
    now: NOW_2026,
  })
  assert.equal(notes.length, 1)
  assert.match(notes[0], /标题与摘要未出现 2024、2025、2026 年的年份字样/)
  assert.match(notes[0], /无法确认 2024–2026 年的逐年同口径数据是否完整/)
})

test('趋势覆盖：不是趋势问法 / 判断不了年份范围时不下结论', () => {
  assert.deepEqual(reportTrendCoverageNote({
    question: '帮我调研新能源行业现状',
    sources: trendSources('2023 年销量 800 万辆'),
    now: NOW_2026,
  }), [])
  // 跨度超过 6 年也要明确说明无法确认。
  assert.match(reportTrendCoverageNote({
    question: '帮我调研 2015 年以来的新能源汽车销量趋势',
    sources: trendSources('2023 年销量 800 万辆'),
    now: NOW_2026,
  })[0] ?? '', /无法确认.*完整时间范围/)
  // 用户给的是两个不同年份：这两年都必须有资料。
  assert.match(reportTrendCoverageNote({
    question: '帮我对比 2023 年和 2024 年的新能源汽车销量趋势',
    sources: trendSources('2023 年销量 800 万辆'),
    now: NOW_2026,
  })[0] ?? '', /未出现 2024 年的年份字样/)
})
