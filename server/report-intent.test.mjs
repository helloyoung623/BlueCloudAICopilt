// 「这一轮要不要出调研报告」的判定：命中的情形、不命中的情形、格式解析与默认格式。
// 判定是纯字符串匹配，不发请求、不碰文件，所以这里只喂原话。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_REPORT_FORMAT,
  REPORT_FORMATS,
  detectReportRequest,
  parseReportFormats,
} from './report-intent.mjs'

const wants = text => detectReportRequest(text).wants
const formats = text => detectReportRequest(text).formats

test('detectReportRequest：真实调研请求命中，默认 Word', () => {
  const cases = [
    '帮我调研一下最近国产大模型的价格变化',
    '帮我做一份 2026 年国内大模型价格战的调研报告',
    '给我整理一份储能行业的市场分析',
    '帮我调研一下 2026 年国内大模型价格战',
    '请帮我出一份跨境电商竞品调研',
    '梳理一下 2026 年新能源车企的现状',
    '帮我盘点一下今年国内云厂商的格局',
    '替我研究一下固态电池的产业趋势，输出一份深度研究',
  ]
  for (const text of cases) {
    const result = detectReportRequest(text)
    assert.equal(result.wants, true, `应命中：${text}`)
    assert.deepEqual(result.formats, ['docx'], `默认应为 Word：${text}`)
    assert.equal(result.reason, 'report:request')
  }
})

test('detectReportRequest：普通新闻、解释型提问、普通聊天都不命中', () => {
  const cases = [
    ['今天有什么新闻', 'no-research-word'],
    ['最近有什么科技新闻', 'no-research-word'],
    ['你好', 'no-research-word'],
    ['帮我把这段话翻译成英文', 'no-research-word'],
    ['梳理一下待办事项', 'no-research-word'],
    ['整理一下这份会议纪要', 'no-research-word'],
    ['帮我整理一下这周的会议记录', 'no-research-word'],
    ['什么是调研', 'explanatory'],
    ['调研是什么意思', 'explanatory'],
    ['如何做用户调研', 'explanatory'],
    ['行业调研有哪些方法', 'explanatory'],
    ['介绍一下竞品分析', 'explanatory'],
    ['为什么市场分析很重要', 'explanatory'],
    ['帮我看看这个函数为什么报错', 'no-research-word'],
    ['调研报告', 'no-request'],
    ['行业分析', 'no-request'],
    ['', 'empty'],
    ['   ', 'empty'],
  ]
  for (const [text, reason] of cases) {
    const result = detectReportRequest(text)
    assert.equal(result.wants, false, `不该命中：${text || '(空)'}`)
    assert.deepEqual(result.formats, [], `不命中时不带格式：${text || '(空)'}`)
    assert.equal(result.reason, reason, `原因不符：${text || '(空)'}`)
  }
})

test('parseReportFormats：显式格式优先，未指定默认 Word，「各一份」给全三种', () => {
  assert.equal(DEFAULT_REPORT_FORMAT, 'docx')
  assert.deepEqual(REPORT_FORMATS, ['docx', 'pdf', 'md'])

  assert.deepEqual(parseReportFormats('帮我调研一下，输出 PDF'), ['pdf'])
  assert.deepEqual(parseReportFormats('给我一份 markdown 版本'), ['md'])
  assert.deepEqual(parseReportFormats('要 word 文件'), ['docx'])
  assert.deepEqual(parseReportFormats('导出成 .md'), ['md'])
  // 多格式按 REPORT_FORMATS 的顺序稳定输出，与用户写的顺序无关。
  assert.deepEqual(parseReportFormats('PDF 和 markdown 各来一份'), ['pdf', 'md'])
  assert.deepEqual(parseReportFormats('三种格式都来一份'), ['docx', 'pdf', 'md'])
  assert.deepEqual(parseReportFormats('每种格式各一份'), ['docx', 'pdf', 'md'])
  // 没提格式 → 默认 Word；提了「报告」但没有格式词也一样。
  assert.deepEqual(parseReportFormats('帮我做一份调研报告'), ['docx'])
})

test('parseReportFormats：否定说法不算要该格式', () => {
  assert.deepEqual(parseReportFormats('不要 PDF，给 Word 就行'), ['docx'])
  assert.deepEqual(parseReportFormats('不用 markdown，给我 pdf'), ['pdf'])
  // 只否定了 PDF、没提别的格式：「各一份」仍然生效，但排除被否定的格式的前提是先命中显式格式。
  assert.deepEqual(parseReportFormats('不需要 PDF'), ['docx'])
})

test('detectReportRequest：格式要求跟着命中的调研请求一起返回', () => {
  assert.deepEqual(formats('帮我调研一下固态电池，输出 PDF'), ['pdf'])
  assert.deepEqual(formats('帮我做一份行业分析，Word 和 Markdown 各一份'), ['docx', 'md'])
  // 解释型提问即使带格式词也不出报告。
  assert.equal(wants('什么是竞品分析？给我一份 PDF'), false)
  assert.deepEqual(formats('什么是竞品分析？给我一份 PDF'), [])
})
