// 三种下载文件必须真的能打开、中文能读、来源能对上：这里不解压到磁盘，直接解析字节。
// docx 读 word/document.xml，pdf 用 pdfjs 抽文本，markdown 直接读字符串——都不靠扩展名判断。
import test from 'node:test'
import assert from 'node:assert/strict'
import { REPORT_BASIS_NOTE, fallbackReport, normalizeReport } from './report-build.mjs'
import { existsSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  REPORT_MIME,
  renderReportDocx,
  renderReportFile,
  renderReportMarkdown,
  renderReportPdf,
  reportFileName,
  resolveReportFontPath,
} from './report-file.mjs'

const REPORT = {
  title: '国产大模型价格调研报告',
  summary: '多家厂商调整了价格，具体幅度以官方公告为准。',
  sections: [{
    heading: '价格变化',
    points: [{ text: '有报道提到官员正在调查相关传闻', sources: [1] }],
  }],
  uncertain: ['未能核实：价格下降了一半（没有找到可对应的资料）'],
  limitations: ['没有拿到官方定价页面'],
  complete: true,
}

const SOURCES = [
  { index: 1, title: '某国官员回应相关传闻', url: 'https://example.com/story', snippet: '', demo: false },
  { index: 2, title: '另一则今日要闻摘要', url: 'https://example.com/brief', snippet: '', demo: false },
]
const GENERATED_AT = new Date('2026-12-12T10:00:00+08:00')

/** 读 zip 中央目录，按名字取出一个条目（只支持 deflate / store，够读 docx）。 */
function readZipEntry(buffer, target) {
  let eocd = -1
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66_000); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  assert.ok(eocd >= 0, 'docx 缺少 zip 结束记录')
  const count = buffer.readUInt16LE(eocd + 10)
  let cursor = buffer.readUInt32LE(eocd + 16)
  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, '中央目录结构异常')
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)
    if (name === target) {
      assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, '本地文件头结构异常')
      const start = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28)
      const raw = buffer.subarray(start, start + compressedSize)
      return method === 0 ? raw : inflateRawSync(raw)
    }
    cursor += 46 + nameLength + extraLength + commentLength
  }
  throw new Error(`docx 里没有 ${target}`)
}

/** pdfjs 抽出的文本：中文常被拆成多个 item，比较前先去掉所有空白。 */
async function pdfText(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, disableFontFace: true }).promise
  const lines = []
  for (let page = 1; page <= doc.numPages; page += 1) {
    const content = await (await doc.getPage(page)).getTextContent()
    lines.push(content.items.map(item => item.str ?? '').join(' '))
  }
  await doc.destroy()
  return lines.join('\n')
}

const squeeze = value => String(value).replace(/\s+/g, '')

test('renderReportFile：三种格式的字节都是真正的对应格式，不是改扩展名', async () => {
  const docx = await renderReportFile(REPORT, { format: 'docx', sources: SOURCES, generatedAt: GENERATED_AT })
  assert.equal(docx.mime, REPORT_MIME.docx)
  assert.equal(docx.extension, 'docx')
  // zip 魔数 PK\x03\x04：Word 文件本质是 zip 包
  assert.equal(docx.bytes.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004')
  const xml = readZipEntry(docx.bytes, 'word/document.xml').toString('utf8')
  assert.match(xml, /<w:document/)
  for (const expected of ['国产大模型价格调研报告', '结论摘要', '价格变化', '有报道提到官员正在调查相关传闻 [1]', '资料不足与不确定之处', '参考来源', '某国官员回应相关传闻', 'https://example.com/story', `依据范围：${REPORT_BASIS_NOTE}`]) {
    assert.ok(squeeze(xml.replace(/<[^>]+>/g, '')).includes(squeeze(expected)), `docx 缺少：${expected}`)
  }
  // 参考来源的链接要作为可复制的正文出现，而不是只留在 XML 属性里
  assert.ok(xml.includes('https://example.com/brief'))

  const pdf = await renderReportFile(REPORT, { format: 'pdf', sources: SOURCES, generatedAt: GENERATED_AT })
  assert.equal(pdf.mime, REPORT_MIME.pdf)
  assert.equal(pdf.bytes.subarray(0, 5).toString('latin1'), '%PDF-')
  assert.ok(pdf.bytes.subarray(-32).toString('latin1').includes('%%EOF'), 'pdf 没有正常收尾')
  const text = squeeze(await pdfText(pdf.bytes))
  for (const expected of ['国产大模型价格调研报告', '结论摘要', '价格变化', '[1]', '资料不足与不确定之处', '参考来源', '某国官员回应相关传闻', 'https://example.com/story', '依据范围：']) {
    assert.ok(text.includes(squeeze(expected)), `pdf 文本缺少：${expected}`)
  }

  const md = await renderReportFile(REPORT, { format: 'md', sources: SOURCES, generatedAt: GENERATED_AT })
  assert.equal(md.mime, REPORT_MIME.md)
  assert.equal(md.extension, 'md')
  const markdown = md.bytes.toString('utf8')
  assert.ok(markdown.startsWith('# 国产大模型价格调研报告\n'))
  for (const expected of ['- 生成时间：2026-12-12', `- 依据范围：${REPORT_BASIS_NOTE}`, '## 结论摘要', '## 价格变化', '- 有报道提到官员正在调查相关传闻 [1]', '## 资料不足与不确定之处', '## 参考来源', '[1] 某国官员回应相关传闻 — https://example.com/story']) {
    assert.ok(markdown.includes(expected), `markdown 缺少：${expected}`)
  }
  // 三种格式内容同源但字节不同：不能拿一份内容是 markdown 的文件冒充 docx/pdf。
  assert.notEqual(docx.bytes.length, md.bytes.length)
  assert.notEqual(pdf.bytes.length, md.bytes.length)

  await assert.rejects(() => renderReportFile(REPORT, { format: 'xlsx' }), /不支持的报告格式/)
})

test('renderReportMarkdown：演示模式带横幅、无链接来源标注演示、结尾只有一个空行', async () => {
  const markdown = renderReportMarkdown(REPORT, {
    sources: [{ index: 1, title: '演示资料一', url: '', demo: true }],
    demo: true,
    generatedAt: GENERATED_AT,
  })
  assert.match(markdown, /演示模式：本报告在演示环境生成/)
  // 演示文件同样写清依据范围，不能只贴一句免责声明。
  assert.ok(markdown.includes(REPORT_BASIS_NOTE))
  assert.match(markdown, /\[1\] 演示资料一（演示数据，无链接）/)
  assert.ok(markdown.endsWith('\n'))
  assert.ok(!markdown.endsWith('\n\n'))
})

test('renderReportDocx / renderReportPdf：演示模式同样在文件里写清楚', async () => {
  const docx = await renderReportDocx(REPORT, { sources: SOURCES, demo: true, generatedAt: GENERATED_AT })
  const xml = readZipEntry(docx, 'word/document.xml').toString('utf8')
  assert.ok(xml.includes('演示模式'), 'docx 没有演示说明')
  assert.ok(xml.includes('依据范围'), 'docx 没有依据范围说明')

  const pdf = await renderReportPdf(REPORT, { sources: SOURCES, demo: true, generatedAt: GENERATED_AT })
  const pdfTextAll = squeeze(await pdfText(pdf))
  assert.ok(pdfTextAll.includes('演示模式'), 'pdf 没有演示说明')
  assert.ok(pdfTextAll.includes('依据范围'), 'pdf 没有依据范围说明')
})

test('reportFileName：清洗非法字符、限长、演示后缀、空标题兜底', () => {
  assert.equal(reportFileName('国产大模型价格调研报告', 'docx'), '国产大模型价格调研报告.docx')
  assert.equal(reportFileName('国产大模型价格调研报告', 'pdf', { demo: true }), '国产大模型价格调研报告（演示）.pdf')
  assert.equal(reportFileName('a/b\\c:d*e?f"g<h>i|j', 'md'), 'a b c d e f g h i j.md')
  assert.equal(reportFileName('   ', 'md'), '调研报告.md')
  assert.equal(reportFileName('很长'.repeat(60), 'docx'), `${'很长'.repeat(30)}.docx`)
  // 文件名里不留路径分隔符：下载时不会被当成子目录
  assert.ok(!reportFileName('../../etc/passwd', 'md').includes('/'))
})

test('resolveReportFontPath：找不到字体时明确报错，不静默降级', () => {
  const found = resolveReportFontPath()
  assert.ok(found.endsWith(path.join('assets', 'fonts', 'NotoSansSC-Regular.ttf')))
  assert.ok(existsSync(found), '字体文件应随仓库携带')

  const fake = [new URL('./no-such-dir/fonts/', import.meta.url), 'nope/']
  assert.throws(() => resolveReportFontPath(fake), /找不到报告字体/)
  // 本地跑源码时字体目录跟着 server/ 走，与 cwd 无关
  assert.equal(path.dirname(found), path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'fonts'))
})

// 下载文件里也不能出现「资料没写、正文自己补」的幅度或挪过年份的数字：
// 这里从模型原始 JSON 走 normalizeReport，再渲染三种文件，直接读最终字节里的文本。
test('renderReportFile：编造的「上涨三倍」与挪到 2026 年的 20% 都进不了下载文件', async () => {
  const sources = [
    { index: 1, title: '2025年国产大模型价格下调20%', url: 'https://example.com/up', snippet: '2025 年国产大模型 API 价格下调 20%。', demo: false },
    { index: 2, title: '2026年行业观察：竞争仍将持续', url: 'https://example.com/reply', snippet: '2026 年行业观察显示，竞争仍将持续。', demo: false },
  ]
  const report = normalizeReport({
    title: '价格调研报告',
    summary: '国产大模型价格上涨三倍。',
    sections: [
      {
        heading: '价格',
        points: [
          { text: '国产大模型价格上涨三倍', sources: [1] },
          { text: '2026年国产大模型价格下调20%', sources: [1, 2] },
        ],
      },
      { heading: '竞争', points: [{ text: '2026年行业观察：竞争仍将持续', sources: [2] }] },
    ],
  }, { question: '帮我调研 2026 年国产大模型价格', sources })
  assert.ok(report, '另一条要点有依据，报告应生成')

  const md = await renderReportFile(report, { format: 'md', sources, generatedAt: GENERATED_AT })
  const markdown = md.bytes.toString('utf8')
  assert.doesNotMatch(markdown, /^- 国产大模型价格上涨三倍 \[1\]/m)
  assert.ok(markdown.includes('- 资料不足（[1] 的标题/摘要里没有出现「三倍」）：国产大模型价格上涨三倍'), markdown)
  assert.doesNotMatch(markdown, /^- 2026年国产大模型价格下调20%/m)
  assert.ok(markdown.includes('- 未能核实（[1][2] 里的数字不是同一条资料给出的，无法确认属于同一事实）：2026年国产大模型价格下调20%'), markdown)
  assert.ok(markdown.includes('- 2026年行业观察：竞争仍将持续 [2]'))

  const docx = await renderReportFile(report, { format: 'docx', sources, generatedAt: GENERATED_AT })
  const docxText = readZipEntry(docx.bytes, 'word/document.xml').toString('utf8').replace(/<[^>]+>/g, '')
  const docxNotes = docxText.indexOf('资料不足与不确定之处')
  assert.ok(docxNotes >= 0, 'docx 缺少资料不足小节')
  assert.ok(docxText.indexOf('上涨三倍') > docxNotes, 'docx 里这句只能出现在资料不足清单')
  assert.ok(squeeze(docxText).includes('资料不足（[1]的标题/摘要里没有出现「三倍」）'), '资料不足说明要带来源编号')
  assert.ok(squeeze(docxText).includes('资料不足（[1]的标题/摘要里没有出现「三倍」）'), '资料不足说明要带来源编号')

  const pdf = await renderReportFile(report, { format: 'pdf', sources, generatedAt: GENERATED_AT })
  const pdfAll = squeeze(await pdfText(pdf.bytes))
  const pdfNotes = pdfAll.indexOf('资料不足与不确定之处')
  assert.ok(pdfNotes >= 0, 'pdf 缺少资料不足小节')
  assert.ok(pdfAll.indexOf('上涨三倍') > pdfNotes, 'pdf 里这句只能出现在资料不足清单')
  assert.ok(pdfAll.indexOf('2026年国产大模型价格下调20%') > pdfNotes, 'pdf 里挪年份的说法只能出现在资料不足清单')
})

// 第四轮反例：资料写「下降20%」，模型写「上涨20%」。
// 聊天正文已经降级，这里确认三种下载文件同样不把它当结论（同一份 report 源）。
test('renderReportFile：与资料方向相反的结论进不了任何格式的要点', async () => {
  const sources = [{
    index: 1, title: '国产大模型价格下降20%', url: 'https://example.com/down', snippet: '国产大模型价格下降20%。', demo: false,
  }]
  const parsed = {
    title: '国产大模型价格调研报告',
    summary: '国产大模型价格上涨20%。',
    sections: [{ heading: '价格变化', points: [{ text: '国产大模型价格上涨20%', sources: [1] }] }],
  }
  const question = '帮我调研国产大模型价格'
  const report = normalizeReport(parsed, { question, sources })
    ?? fallbackReport({ question, sources, draft: '国产大模型价格上涨20%。' })
  assert.equal(report.complete, false, '方向相反的要点不能被当成完整报告')

  const md = await renderReportFile(report, { format: 'md', sources, generatedAt: GENERATED_AT })
  const markdown = md.bytes.toString('utf8')
  assert.doesNotMatch(markdown, /^- 国产大模型价格上涨20% \[1\]/m)
  assert.ok(markdown.includes('- 未核实（助手草稿，未能对应到检索资料）：国产大模型价格上涨20%。'), markdown)
  assert.ok(markdown.includes('- 国产大模型价格下降20% [1]'), '参考来源要给出可追溯的原文标题')
  const summaryBlock = /^## 结论摘要\n\n([^\n]*)/m.exec(markdown)?.[1] ?? ''
  assert.doesNotMatch(summaryBlock, /上涨/, '摘要不能沿用相反结论')

  const docx = await renderReportFile(report, { format: 'docx', sources, generatedAt: GENERATED_AT })
  const docxText = squeeze(readZipEntry(docx.bytes, 'word/document.xml').toString('utf8').replace(/<[^>]+>/g, ''))
  const docxNotes = docxText.indexOf('资料不足与不确定之处')
  assert.ok(docxNotes >= 0, 'docx 缺少资料不足小节')
  assert.ok(docxText.indexOf('上涨20%') > docxNotes, 'docx 里这句只能出现在未核实清单')
  assert.ok(docxText.indexOf('国产大模型价格下降20%') >= 0, 'docx 的来源条目要是原文标题')

  const pdf = await renderReportFile(report, { format: 'pdf', sources, generatedAt: GENERATED_AT })
  const pdfAll = squeeze(await pdfText(pdf.bytes))
  const pdfNotes = pdfAll.indexOf('资料不足与不确定之处')
  assert.ok(pdfNotes >= 0, 'pdf 缺少资料不足小节')
  assert.ok(pdfAll.indexOf('上涨20%') > pdfNotes, 'pdf 里这句只能出现在未核实清单')
})
