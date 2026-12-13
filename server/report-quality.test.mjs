// 报告质量：已知限制的记录，不是「检查通过」的证明。
//
// 复现（2026-12-13 验收提出）：本轮唯一的实质来源是「新能源汽车 9 月销量同比增长 24.6%」，
// 模型把结论写成「新能源行业销量同比增长 24.6%」并引用 [1]，摘要也写成「新能源行业整体保持
// 高速增长」。现有的机械检查只核对数值（24.6%）、年份、同一小句是否有字面重合、以及涨/跌方向，
// **不核对主语范围**：由一个细分品类（新能源汽车）推广到整个行业（新能源行业）会原样通过。
//
// 所以下面这条测试断言的是「它现在确实通过了」——用来钉住一个已知缺陷，避免被误读成
// 「证据核对能保证事实正确」。改进方向见 docs/README.md「报告质量：已知限制」；
// 改进落地后，这条测试必须改成断言这句话被放进「资料不足与不确定之处」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeReportDetailed, renderReportHtml } from './report-build.mjs'
import { renderReportFile } from './report-file.mjs'

const SOURCES = [
  {
    index: 1,
    title: '中汽协：9月新能源汽车销量同比增长24.6%',
    url: 'https://example.com/nev',
    snippet: '中汽协数据显示，9月新能源汽车销量同比增长24.6%，纯电动车贡献主要增量。',
  },
  {
    index: 2,
    title: '公共充电桩数量持续增加',
    url: 'https://example.com/charging',
    snippet: '截至9月底，全国公共充电桩数量同比增长，充电网络继续向三四线城市延伸。',
  },
]

const WIDENED = {
  title: '新能源行业调研报告',
  summary: '新能源行业整体保持高速增长，销量同比增长24.6%。',
  sections: [{
    heading: '行业现状',
    points: [{ text: '新能源行业销量同比增长24.6%', sources: [1] }],
  }],
  limitations: ['只读取了标题与摘要，未读取正文'],
}

test('已知限制：新能源车的来源被写成整个新能源行业时，现有检查拦不住（应改进）', async () => {
  const { report, uncertain } = normalizeReportDetailed(WIDENED, {
    question: '帮我调研新能源行业现状，生成 Word 报告',
    sources: SOURCES,
  })

  assert.ok(report, '这份报告现在会被当成正常报告生成')
  // 摘要与要点都把「新能源汽车」换成了「新能源行业」，却没有被拦下。
  assert.equal(report.summary, '新能源行业整体保持高速增长，销量同比增长24.6%。')
  assert.deepEqual(report.sections[0].points, [{ text: '新能源行业销量同比增长24.6%', sources: [1] }])
  assert.deepEqual(uncertain, [], '范围扩大没有触发任何「未能核实」提示')

  // 最终产出（正文与文件）同样带着这个扩大后的结论。
  const html = renderReportHtml(report, { sources: SOURCES, formats: ['md'] })
  assert.match(html, /新能源行业销量同比增长24\.6%/)
  const file = await renderReportFile(report, { format: 'md', sources: SOURCES })
  assert.match(file.bytes.toString('utf8'), /新能源行业销量同比增长24\.6%/)
})

test('现有机械检查能拦住什么：来源之外的编造说法会进「资料不足」', () => {
  const { report, uncertain } = normalizeReportDetailed({
    ...WIDENED,
    sections: [{
      heading: '行业现状',
      // 这句话里的「同比增长 51%」在任何来源里都没有出现过。
      points: [{ text: '新能源行业出口量同比增长51%', sources: [1] }],
    }],
    summary: '新能源行业整体保持高速增长。',
  }, { question: '帮我调研新能源行业现状，生成 Word 报告', sources: SOURCES })

  assert.equal(report, null, '唯一要点被拦下时不该生成报告')
  assert.match(uncertain.join(''), /资料不足.*51%/)
})
