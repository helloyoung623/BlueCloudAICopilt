// 「这一轮要不要出调研报告」的判定 + 格式解析。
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
    // 「为什么」是正常的调研问题，不该被当成「问概念」挡掉。
    '调研一下为什么新能源车涨价',
    '帮我调研新能源行业现状和趋势，为什么价格上涨？',
    // 以「调研」开头、后面带内容的祈使句。
    '调研新能源行业现状',
  ]
  for (const text of cases) {
    const result = detectReportRequest(text)
    assert.equal(result.wants, true, `应命中：${text}`)
    assert.deepEqual(result.formats, ['docx'], `默认应为 Word：${text}`)
    assert.equal(result.reason, 'report:request')
  }
})

test('detectReportRequest：普通新闻、问概念/方法、普通聊天都不命中', () => {
  const cases = [
    ['今天有什么新闻', 'no-research-word'],
    ['最近有什么科技新闻', 'no-research-word'],
    ['新能源汽车行业最近有什么新闻', 'no-research-word'],
    ['你好', 'no-research-word'],
    ['帮我把这段话翻译成英文', 'no-research-word'],
    ['梳理一下待办事项', 'no-research-word'],
    ['整理一下这份会议纪要', 'no-research-word'],
    ['帮我看看这个函数为什么报错', 'no-research-word'],
    // 问概念 / 问方法：即使带「帮我」也不出报告。
    ['什么是调研', 'concept-or-method'],
    ['调研是什么意思', 'concept-or-method'],
    ['如何做调研', 'concept-or-method'],
    ['如何做用户调研', 'concept-or-method'],
    ['调研报告怎么写', 'concept-or-method'],
    ['行业调研有哪些方法', 'concept-or-method'],
    ['帮我解释一下为什么调研很重要', 'concept-or-method'],
    // 只有名词、没有请求动作。
    ['介绍一下竞品分析', 'no-request'],
    ['为什么市场分析很重要', 'no-request'],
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

test('parseReportFormats：显式格式优先，未指定默认 Word，「各一份」只在没点名时代表全部', () => {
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
  // 点名了两种就说这两种，不能因为「各一份」把第三种也加上。
  assert.deepEqual(parseReportFormats('PDF 和 Word 各一份'), ['docx', 'pdf'])
  assert.deepEqual(parseReportFormats('帮我调研新能源，PDF和Word各一份'), ['docx', 'pdf'])
  // 没提格式 → 默认 Word；提了「报告」但没有格式词也一样。
  assert.deepEqual(parseReportFormats('帮我做一份调研报告'), ['docx'])
})

test('parseReportFormats：否定只作用于本小句，不误伤后面的肯定要求', () => {
  // 这几条是验收明确要求的组合。
  assert.deepEqual(parseReportFormats('帮我调研新能源，不要PDF，Word和Markdown'), ['docx', 'md'])
  assert.deepEqual(parseReportFormats('帮我调研新能源，不要Word，PDF和Markdown'), ['pdf', 'md'])
  assert.deepEqual(parseReportFormats('帮我调研新能源，不要PDF，其他格式都要'), ['docx', 'md'])

  assert.deepEqual(parseReportFormats('不要 PDF，给 Word 就行'), ['docx'])
  assert.deepEqual(parseReportFormats('不用 markdown，给我 pdf'), ['pdf'])
  // 否定可以覆盖同一个并列结构里的多个格式。
  assert.deepEqual(parseReportFormats('不要 Word 和 Markdown，只要 PDF'), ['pdf'])
  // 只否定一种、也没提别的：默认 Word，但被否定的格式不能回来。
  assert.deepEqual(parseReportFormats('不需要 PDF'), ['docx'])
  assert.deepEqual(parseReportFormats('不要PDF'), ['docx'])
  assert.deepEqual(parseReportFormats('不要 Word，其他格式都要'), ['pdf', 'md'])
})

test('detectReportRequest：格式要求跟着命中的调研请求一起返回', () => {
  assert.deepEqual(formats('帮我调研一下固态电池，输出 PDF'), ['pdf'])
  assert.deepEqual(formats('帮我做一份行业分析，Word 和 Markdown 各一份'), ['docx', 'md'])
  // 解释型提问即使带格式词也不出报告。
  assert.equal(wants('什么是竞品分析？给我一份 PDF'), false)
  assert.deepEqual(formats('什么是竞品分析？给我一份 PDF'), [])
})
