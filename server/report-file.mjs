/**
 * 把结构化报告渲染成三种真实文件：Word（.docx）、PDF（.pdf）、Markdown（.md）。
 *
 * 三条约定：
 * 1. 三种格式内容同源（同一个 report 对象），只是排版不同；不允许「改扩展名冒充格式」。
 * 2. 中文必须能正常阅读：docx 用 UTF-8 XML + 东亚字体名；PDF 嵌入随仓库携带的开源中文字体
 *    （server/assets/fonts，SIL OFL 1.1），不依赖阅读器有没有装中文字体。
 * 3. 渲染是纯函数式的一次性计算，不落盘、不写外部存储；字节交给调用方处理。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx'
import PDFDocument from 'pdfkit'
import { reportBasis, isMaterialReportSources, MATERIAL_REPORT_DEMO_NOTE } from './report-build.mjs'

export const REPORT_MIME = Object.freeze({
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
})

export const FORMAT_LABELS = Object.freeze({ docx: 'Word', pdf: 'PDF', md: 'Markdown' })

// 东亚字体名只影响「Word 用哪套字体显示」，字符本身是 UTF-8，不嵌字体也能正常读。
const DOCX_FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '宋体' }
const PDF_FONT_FILE = 'NotoSansSC-Regular.ttf'

// 字体目录跟着本文件走，绝不用 process.cwd()：
// 本地跑源码命中第一个；Vercel 打包后函数入口在 api/ 下、includeFiles 保持项目相对路径命中第二个。
const FONT_CANDIDATES = [
  new URL('./assets/fonts/', import.meta.url),
  new URL('../server/assets/fonts/', import.meta.url),
  new URL('../assets/fonts/', import.meta.url),
]

export function resolveReportFontPath(candidates = FONT_CANDIDATES) {
  // 候选既可以是 import.meta.url 拼出来的 URL，也可以是普通路径字符串（测试与未来换目录都用得上）。
  const toDir = candidate => (candidate && typeof candidate === 'object' && 'href' in candidate
    ? path.resolve(fileURLToPath(candidate))
    : path.resolve(String(candidate ?? '')))
  const tried = []
  for (const candidate of candidates) {
    const file = path.join(toDir(candidate), PDF_FONT_FILE)
    tried.push(file)
    if (existsSync(file)) return file
  }
  throw new Error(`找不到报告字体 ${PDF_FONT_FILE}，已尝试：${tried.join('；')}`)
}

const sanitizeFilePart = value => String(value ?? '')
  .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

/** 下载时用的文件名：标题清洗 + 限长 60 + 演示后缀 + 扩展名。 */
export function reportFileName(title, format, { demo = false } = {}) {
  const base = sanitizeFilePart(title).slice(0, 60) || '调研报告'
  return `${base}${demo ? '（演示）' : ''}.${format}`
}

const formatDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

function notesOf(report) {
  return [...(report.uncertain ?? []), ...(report.limitations ?? [])]
}

/** Markdown：标题 / 生成时间 / 摘要 / 分节 / 资料不足 / 参考来源（含完整链接）。 */
export function renderReportMarkdown(report, { sources = [], demo = false, generatedAt = new Date() } = {}) {
  const material=isMaterialReportSources(sources)
  // Material text is data, not Markdown syntax. Preserve literal punctuation
  // in rendered text without activating HTML, images, links or bare URLs.
  const literal=material ? value=>String(value).replace(/[&<>!\[\]()`*_{}#~|=+\\:@\r\n-]/g,c=>'&#'+c.charCodeAt(0)+';').replace(/\bwww\./giu,m=>m.slice(0,-1)+'&#46;') : value=>value
  const lines = [`# ${literal(report.title)}`, '']
  lines.push(`- 生成时间：${formatDate(generatedAt)}`)
  if (demo) lines.push(material ? '- **演示模式：'+MATERIAL_REPORT_DEMO_NOTE+'**' : '- **演示模式：本报告在演示环境生成，内容取自实时检索结果的标题与摘要，未经人工复核，请不要当作正式结论或对外引用。**')
  lines.push(`- 依据范围：${reportBasis(sources)}`)
  lines.push('')
  if (report.summary) lines.push('## 结论摘要', '', literal(report.summary), '')
  for (const section of report.sections ?? []) {
    lines.push(`## ${literal(section.heading)}`, '')
    for (const point of section.points ?? []) {
      const marks = (point.sources ?? []).map(index => `[${index}]`).join('')
      lines.push(`- ${literal(point.text)} ${marks}`.trimEnd())
    }
    lines.push('')
  }
  const notes = notesOf(report)
  if (notes.length) {
    lines.push('## 资料不足与不确定之处', '')
    for (const note of notes) lines.push(`- ${literal(note)}`)
    lines.push('')
  }
  if (sources.length) {
    lines.push('## 参考来源', '')
    for (const source of sources) {
      lines.push(material ? `[${source.index}] ${literal(source.title)}` : `[${source.index}] ${source.title}${source.url ? ` — ${source.url}` : '（演示数据，无链接）'}`)
    }
    lines.push('')
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}

/** Word：标题 + 生成时间 + 摘要 + 分节（要点带 [n]）+ 资料不足 + 参考来源。 */
export async function renderReportDocx(report, { sources = [], demo = false, generatedAt = new Date() } = {}) {
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, children: [new TextRun({ text: report.title, font: DOCX_FONT, bold: true })] }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      children: [new TextRun({ text: `生成时间：${formatDate(generatedAt)}`, font: DOCX_FONT, size: 18, color: '666666' })],
    }),
  ]
  if (demo) {
    children.push(new Paragraph({
      spacing: { after: 200 },
      children: [new TextRun({ text: isMaterialReportSources(sources) ? '演示模式：'+MATERIAL_REPORT_DEMO_NOTE : '演示模式：本报告在演示环境生成，内容取自实时检索结果的标题与摘要，未经人工复核，请不要当作正式结论或对外引用。', font: DOCX_FONT, bold: true, color: 'B45309' })],
    }))
  }
  children.push(new Paragraph({
    spacing: { after: 200 },
    children: [new TextRun({ text: `依据范围：${reportBasis(sources)}`, font: DOCX_FONT, size: 18, color: '666666' })],
  }))
  if (report.summary) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: '结论摘要', font: DOCX_FONT })] }))
    children.push(new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: report.summary, font: DOCX_FONT })] }))
  }
  for (const section of report.sections ?? []) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: section.heading, font: DOCX_FONT })] }))
    for (const point of section.points ?? []) {
      const marks = (point.sources ?? []).map(index => `[${index}]`).join('')
      children.push(new Paragraph({
        bullet: { level: 0 },
        spacing: { after: 80 },
        children: [new TextRun({ text: `${point.text} ${marks}`.trim(), font: DOCX_FONT })],
      }))
    }
  }
  const notes = notesOf(report)
  if (notes.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: '资料不足与不确定之处', font: DOCX_FONT })] }))
    for (const note of notes) {
      children.push(new Paragraph({
        bullet: { level: 0 },
        spacing: { after: 80 },
        children: [new TextRun({ text: note, font: DOCX_FONT })],
      }))
    }
  }
  if (sources.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: '参考来源', font: DOCX_FONT })] }))
    for (const source of sources) {
      children.push(new Paragraph({
        spacing: { after: 60 },
        children: [new TextRun({ text: `[${source.index}] ${source.title}`, font: DOCX_FONT })],
      }))
      if (source.url) {
        children.push(new Paragraph({
          spacing: { after: 120 },
          children: [new TextRun({ text: source.url, font: DOCX_FONT, size: 18, color: '1A4D8F' })],
        }))
      }
    }
  }

  const doc = new Document({
    creator: 'BlueCloud',
    title: report.title,
    styles: { default: { document: { run: { font: DOCX_FONT, size: 22 } } } },
    sections: [{ properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } }, children }],
  })
  return Packer.toBuffer(doc)
}

/** PDF：嵌入中文字体，自动分页。返回 Buffer。 */
export function renderReportPdf(report, { sources = [], demo = false, generatedAt = new Date() } = {}) {
  const fontPath = resolveReportFontPath()
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 56, bottom: 56, left: 56, right: 56 },
    info: { Title: report.title, Producer: 'BlueCloud', Creator: 'BlueCloud' },
    autoFirstPage: true,
  })
  const chunks = []
  const finished = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })

  doc.registerFont('cjk', fontPath)
  doc.font('cjk').fillColor('#111111')
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right

  doc.fontSize(20).text(report.title, { width, align: 'center' })
  doc.moveDown(0.4)
  doc.fontSize(9).fillColor('#666666').text(`生成时间：${formatDate(generatedAt)}`, { width, align: 'center' })
  doc.moveDown(0.8)
  if (demo) {
    doc.fontSize(10).fillColor('#B45309').text(isMaterialReportSources(sources) ? '演示模式：'+MATERIAL_REPORT_DEMO_NOTE : '演示模式：本报告在演示环境生成，内容取自实时检索结果的标题与摘要，未经人工复核，请不要当作正式结论或对外引用。', { width })
    doc.moveDown(0.4)
  }
  doc.fontSize(9).fillColor('#666666').text(`依据范围：${reportBasis(sources)}`, { width })
  doc.moveDown(0.6)
  doc.fillColor('#111111')

  const heading = text => {
    doc.moveDown(0.6)
    doc.fontSize(14).fillColor('#111111').text(text, { width })
    doc.moveDown(0.2)
    doc.fontSize(11)
  }
  const bullet = text => {
    doc.fontSize(11).fillColor('#111111').text(`• ${text}`, { width, indent: 8 })
    doc.moveDown(0.15)
  }

  if (report.summary) {
    heading('结论摘要')
    doc.fontSize(11).text(report.summary, { width })
  }
  for (const section of report.sections ?? []) {
    heading(section.heading)
    for (const point of section.points ?? []) {
      const marks = (point.sources ?? []).map(index => `[${index}]`).join('')
      bullet(`${point.text} ${marks}`.trim())
    }
  }
  const notes = notesOf(report)
  if (notes.length) {
    heading('资料不足与不确定之处')
    for (const note of notes) bullet(note)
  }
  if (sources.length) {
    heading('参考来源')
    for (const source of sources) {
      doc.fontSize(9).fillColor('#111111').text(`[${source.index}] ${source.title}`, { width })
      if (source.url) {
        doc.fontSize(8).fillColor('#1A4D8F').text(source.url, { width, link: source.url, underline: true })
      }
      doc.moveDown(0.2)
      doc.fillColor('#111111')
    }
  }

  doc.end()
  return finished
}

/**
 * 渲染指定格式；format 不认识时抛错（由调用方如实说明该格式没生成成功）。
 * @returns {Promise<{ bytes: Buffer, mime: string, extension: string }>}
 */
export async function renderReportFile(report, { format, sources = [], demo = false, generatedAt = new Date() } = {}) {
  if (format === 'md') {
    return { bytes: Buffer.from(renderReportMarkdown(report, { sources, demo, generatedAt }), 'utf8'), mime: REPORT_MIME.md, extension: 'md' }
  }
  if (format === 'docx') {
    return { bytes: await renderReportDocx(report, { sources, demo, generatedAt }), mime: REPORT_MIME.docx, extension: 'docx' }
  }
  if (format === 'pdf') {
    return { bytes: await renderReportPdf(report, { sources, demo, generatedAt }), mime: REPORT_MIME.pdf, extension: 'pdf' }
  }
  throw new Error(`不支持的报告格式：${format}`)
}
