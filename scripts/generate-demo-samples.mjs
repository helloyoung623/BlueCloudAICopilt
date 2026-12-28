#!/usr/bin/env node
/**
 * 生成演示模式用的真实文件预览样例。
 *
 * 这些字节就是 PR #256 浏览器回归里验收过的那批合成文件，只是从「测试夹具」
 * 变成「随生产发布的静态资源」：public/assets/demo-samples/。
 *
 * 生成方式尽量复用已验收的实现：
 * ・EML / MSG / 邮件附件 PDF：直接调用 tests/browser/support/email-fixtures.mjs 的夹具；
 * ・Word：docx 包（与 server/report-file.mjs 同一套渲染依赖）；
 * ・PDF：pdfkit + 仓库自带的中文字体（与线上调研报告 PDF 同一套字体）；
 * ・PPTX / XLSX：JSZip 写最小 OOXML（与 PR #256 测试里的 office() 同构）；
 * ・PNG：node:zlib 写真实 PNG（IHDR / IDAT / IEND + CRC32）。
 *
 * 跑法：node scripts/generate-demo-samples.mjs
 * 产物是确定性的：同样输入永远得到同样字节，改完样例再跑一次即可。
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import PDFDocument from "pdfkit";
import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import { resolveReportFontPath } from "../server/report-file.mjs";
// 已验收的邮件夹具：EML / 真 Outlook MSG / 无附件 / 多附件。
import { makeEml, makeMsg, makeNoAttachmentEml, makeTwoAttachmentEml } from "../tests/browser/support/email-fixtures.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public/assets/demo-samples");
mkdirSync(outDir, { recursive: true });

// ── PNG：真实 PNG 编码（签名 + IHDR + IDAT + IEND） ─────────────────────────
const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const kind = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([kind, data])), 0);
  return Buffer.concat([length, kind, data, crc]);
}

/** 画一张 RGB 真图：竖向渐变 + 两条色带 + 一个方块，颜色都能压得很小。 */
function makePng(width, height, bands) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0; // 每行的 filter 字节
    offset += 1;
    const ratio = height > 1 ? y / (height - 1) : 0;
    for (let x = 0; x < width; x += 1) {
      let r = Math.round(bands.top[0] + (bands.bottom[0] - bands.top[0]) * ratio);
      let g = Math.round(bands.top[1] + (bands.bottom[1] - bands.top[1]) * ratio);
      let b = Math.round(bands.top[2] + (bands.bottom[2] - bands.top[2]) * ratio);
      if (y > height * bands.stripe) {
        r = bands.stripeColor[0]; g = bands.stripeColor[1]; b = bands.stripeColor[2];
      }
      if (x > width * 0.62 && x < width * 0.86 && y > height * 0.2 && y < height * 0.58) {
        r = bands.marker[0]; g = bands.marker[1]; b = bands.marker[2];
      }
      raw[offset] = r; raw[offset + 1] = g; raw[offset + 2] = b;
      offset += 3;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ── PDF：pdfkit + 仓库中文字体，多页 ────────────────────────────────────────
async function makePdf() {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 64, bottom: 64, left: 64, right: 64 },
    info: { Title: "季度经营分析报告（演示样例）", Producer: "BlueCloud", Creator: "BlueCloud" },
  });
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.registerFont("cjk", resolveReportFontPath());
  doc.font("cjk");
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;

  const pages = [
    { heading: "一、结论摘要", lines: ["本文件是演示模式下的真实 PDF 预览样例，字节由 pdfkit 生成。", "共四页，可直接在右侧预览区翻页查看。", "所有内容均为合成数据，不含任何真实用户资料。"] },
    { heading: "二、经营数据", lines: ["华东区：营收 4,680 万元，环比 +9.1%。", "华南区：营收 3,920 万元，环比 +4.2%。", "华北区：营收 3,140 万元，环比 -2.6%。"] },
    { heading: "三、风险与不确定", lines: ["口径尚未与财务系统对账，数据以最终确认为准。", "部分区域尚未回传完整明细。"] },
    { heading: "四、下一步", lines: ["补齐缺失区域明细后重新出图。", "与业务方确认统计口径后归档。"] },
  ];
  pages.forEach((page, index) => {
    if (index > 0) doc.addPage();
    doc.fontSize(18).fillColor("#111111").text("季度经营分析报告", { width, align: "center" });
    doc.moveDown(0.3);
    doc.fontSize(9).fillColor("#666666").text("演示模式真实文件预览样例 · 合成数据", { width, align: "center" });
    doc.moveDown(1);
    doc.fontSize(14).fillColor("#111111").text(page.heading);
    doc.moveDown(0.4);
    doc.fontSize(11).fillColor("#111111");
    page.lines.forEach(line => { doc.text(line, { width }); doc.moveDown(0.3); });
    doc.moveDown(0.8);
    doc.fontSize(9).fillColor("#999999").text(`第 ${index + 1} 页 / 共 ${pages.length} 页`, { width, align: "center" });
  });
  doc.end();
  return finished;
}

// ── Word：docx 包 ───────────────────────────────────────────────────────────
async function makeDocx() {
  const doc = new Document({
    creator: "BlueCloud",
    title: "项目方案（演示样例）",
    styles: { default: { document: { run: { font: { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "宋体" }, size: 22 } } } },
    sections: [{
      properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
      children: [
        new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, children: [new TextRun({ text: "项目方案", bold: true })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "演示模式真实文件预览样例 · 合成数据", size: 18, color: "666666" })] }),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("一、背景与目标")] }),
        new Paragraph("本方案用于演示 Word 文档的真实预览效果，内容全部为合成数据。"),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("二、交付内容")] }),
        new Paragraph({ text: "交付范围包括以下三项：", bullet: { level: 0 } }),
        new Paragraph({ text: "真实可解析的 docx 文件字节", bullet: { level: 0 } }),
        new Paragraph({ text: "在右侧预览区直接阅读排版结果", bullet: { level: 0 } }),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("三、里程碑")] }),
        new Table({
          width: { size: 100, type: "pct" },
          rows: [
            new TableRow({ children: ["阶段", "负责人", "状态"].map(text => new TableCell({ children: [new Paragraph(text)] })) }),
            new TableRow({ children: ["需求梳理", "陈志远", "已完成"].map(text => new TableCell({ children: [new Paragraph(text)] })) }),
            new TableRow({ children: ["方案设计", "林晚晴", "进行中"].map(text => new TableCell({ children: [new Paragraph(text)] })) }),
            new TableRow({ children: ["验收交付", "吴敏", "未开始"].map(text => new TableCell({ children: [new Paragraph(text)] })) }),
          ],
        }),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("四、说明")] }),
        new Paragraph("本文件不含任何真实用户资料，仅用于演示文件预览能力。"),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}

// ── PPTX / XLSX：最小 OOXML ─────────────────────────────────────────────────
const OOXML = "http://schemas.openxmlformats.org/";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MIME = "application/vnd.openxmlformats-officedocument.";

function relationships(items) {
  return `<Relationships xmlns="${OOXML}package/2006/relationships">${items.map(([kind, target], index) =>
    `<Relationship Id="rId${index + 1}" Type="${REL}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
}

async function makePptx() {
  const zip = new JSZip();
  const slides = [
    { title: "产品路线图", body: "演示模式真实文件预览样例", color: "1E63F5" },
    { title: "第一阶段：需求梳理", body: "梳理业务场景与验收口径", color: "4B99FF" },
    { title: "第二阶段：方案交付", body: "输出方案文档与路线图", color: "1E63F5" },
  ];
  zip.file("_rels/.rels", relationships([["officeDocument", "ppt/presentation.xml"]]));
  zip.file("ppt/_rels/presentation.xml.rels", relationships(slides.map((_, index) => ["slide", `slides/slide${index + 1}.xml`])));
  zip.file("[Content_Types].xml", `<Types xmlns="${OOXML}package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/ppt/presentation.xml" ContentType="${MIME}presentationml.presentation.main+xml"/>
    ${slides.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="${MIME}presentationml.slide+xml"/>`).join("")}
  </Types>`);
  zip.file("ppt/presentation.xml", `<p:presentation xmlns:p="${OOXML}presentationml/2006/main" xmlns:r="${REL}" xmlns:a="${OOXML}drawingml/2006/main">
    <p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join("")}</p:sldIdLst>
    <p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/>
  </p:presentation>`);
  slides.forEach((slide, index) => {
    const shape = (id, name, text, y, height, size, bold) => `<p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="600000" y="${y}"/><a:ext cx="7900000" cy="${height}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        ${id === 2 ? `<a:solidFill><a:srgbClr val="${slide.color}"/></a:solidFill>` : ""}
      </p:spPr>
      <p:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="l"/>
        <a:r><a:rPr lang="zh-CN" sz="${size}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${id === 2 ? "FFFFFF" : "181818"}"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r>
      </a:p></p:txBody>
    </p:sp>`;
    zip.file(`ppt/slides/slide${index + 1}.xml`, `<p:sld xmlns:p="${OOXML}presentationml/2006/main" xmlns:a="${OOXML}drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr/>
        ${shape(2, "Title", slide.title, 1200000, 900000, 2800, true)}
        ${shape(3, "Body", slide.body, 2400000, 700000, 1800, false)}
      </p:spTree></p:cSld>
    </p:sld>`);
  });
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function makeXlsx() {
  const zip = new JSZip();
  const sheets = [
    { name: "销售概览", rows: [["区域", "营收(万元)", "环比"], ["华东", 4680, "9.1%"], ["华南", 3920, "4.2%"], ["华北", 3140, "-2.6%"]] },
    { name: "成本明细", rows: [["科目", "金额(万元)", "说明"], ["人力", 1260, "含研发"], ["市场", 840, "投放"], ["差旅", 320, "同比下降"]] },
    { name: "汇总", rows: [["指标", "数值"], ["合计营收", 11740], ["合计成本", 2420], ["结余", 9320]] },
  ];
  const strings = [];
  const stringIndex = new Map();
  const shared = value => {
    if (stringIndex.has(value)) return stringIndex.get(value);
    const index = strings.length;
    strings.push(value);
    stringIndex.set(value, index);
    return index;
  };
  const columnName = index => String.fromCharCode(65 + index);
  const cellXml = (rowIndex, columnIndex, value) => {
    const reference = `${columnName(columnIndex)}${rowIndex}`;
    if (typeof value === "number") return `<c r="${reference}" t="n"><v>${value}</v></c>`;
    return `<c r="${reference}" t="s"><v>${shared(String(value))}</v></c>`;
  };
  zip.file("_rels/.rels", relationships([["officeDocument", "xl/workbook.xml"]]));
  zip.file("xl/_rels/workbook.xml.rels", relationships(sheets.map((_, index) => ["worksheet", `worksheets/sheet${index + 1}.xml`])));
  zip.file("[Content_Types].xml", `<Types xmlns="${OOXML}package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${MIME}spreadsheetml.sheet.main+xml"/>
    ${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${MIME}spreadsheetml.worksheet+xml"/>`).join("")}
    <Override PartName="/xl/sharedStrings.xml" ContentType="${MIME}spreadsheetml.sharedStrings+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="${MIME}spreadsheetml.styles+xml"/>
  </Types>`);
  zip.file("xl/workbook.xml", `<workbook xmlns="${OOXML}spreadsheetml/2006/main" xmlns:r="${REL}">
    <sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>
  </workbook>`);
  zip.file("xl/styles.xml", `<styleSheet xmlns="${OOXML}spreadsheetml/2006/main">
    <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
    <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
    <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
  </styleSheet>`);
  sheets.forEach((sheet, index) => {
    const rows = sheet.rows.map((row, rowIndex) =>
      `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => cellXml(rowIndex + 1, columnIndex, value)).join("")}</row>`).join("");
    zip.file(`xl/worksheets/sheet${index + 1}.xml`, `<worksheet xmlns="${OOXML}spreadsheetml/2006/main">
      <dimension ref="A1:C${sheet.rows.length}"/>
      <sheetData>${rows}</sheetData>
    </worksheet>`);
  });
  zip.file("xl/sharedStrings.xml", `<sst xmlns="${OOXML}spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">
    ${strings.map(value => `<si><t>${value}</t></si>`).join("")}
  </sst>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** 合法但暂不支持预览：带 vbaProject 的 xlsx（预览器按宏文件拒绝）。 */
async function makeMacroXlsx() {
  const zip = await JSZip.loadAsync(await makeXlsx());
  zip.file("xl/vbaProject.bin", Buffer.from("Synthetic inert macro marker.\n", "utf8"));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function makeMarkdown() {
  return Buffer.from([
    "# 会议纪要（演示样例）",
    "",
    "- 时间：2026-12-24 09:30",
    "- 参与人：产品、研发、运营",
    "- 结论：演示模式直接提供真实文件预览，不需要上传，也不需要调用模型。",
    "",
    "## 待确认事项",
    "",
    "| 事项 | 负责人 | 状态 |",
    "| --- | --- | --- |",
    "| 样例文件口径 | 陈志远 | 已确认 |",
    "| 预览性能基线 | 林晚晴 | 待跟进 |",
    "",
    "## 备注",
    "",
    "```text",
    "外链与图片在预览里会被剥掉，只保留排版后的文本。",
    "```",
    "",
    "![外部图片](https://external.invalid/never)",
    "",
    "[外部链接](https://external.invalid/never)",
    "",
  ].join("\n"), "utf8");
}

/** 损坏文件：PDF 头合法、正文是垃圾字节，预览时明确报解析失败。 */
function makeDamagedPdf() {
  const head = "%PDF-1.4\n";
  const body = "1 0 obj\n<< /Type /Catalog >>\nendobj\n";
  return Buffer.from(head + body + "\x00\x01\x02 truncated and not a real pdf body", "latin1");
}

// ── 样例清单 ────────────────────────────────────────────────────────────────
const samples = [
  { key: "image-single", file: "image-single.png", name: "现场照片.png", mime: "image/png",
    build: () => makePng(1000, 750, { top: [30, 99, 245], bottom: [235, 242, 255], stripe: 0.72, stripeColor: [16, 185, 129], marker: [255, 255, 255] }) },
  { key: "image-landscape", file: "image-landscape.png", name: "团队合影-横图.png", mime: "image/png",
    build: () => makePng(1200, 675, { top: [30, 99, 245], bottom: [214, 232, 255], stripe: 0.68, stripeColor: [250, 204, 21], marker: [17, 24, 39] }) },
  { key: "image-portrait", file: "image-portrait.png", name: "人物特写-竖图.png", mime: "image/png",
    build: () => makePng(675, 1200, { top: [75, 85, 99], bottom: [30, 99, 245], stripe: 0.78, stripeColor: [236, 72, 153], marker: [255, 255, 255] }) },
  { key: "image-wide", file: "image-wide.png", name: "发布会全景-宽幅.png", mime: "image/png",
    build: () => makePng(1400, 600, { top: [14, 165, 233], bottom: [219, 234, 254], stripe: 0.7, stripeColor: [30, 99, 245], marker: [255, 255, 255] }) },
  { key: "pdf-report", file: "pdf-report.pdf", name: "季度经营分析报告.pdf", mime: "application/pdf", build: makePdf },
  { key: "docx-plan", file: "docx-plan.docx", name: "项目方案.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", build: makeDocx },
  { key: "pptx-deck", file: "pptx-deck.pptx", name: "产品路线图.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", build: makePptx },
  { key: "xlsx-budget", file: "xlsx-budget.xlsx", name: "预算明细表.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", build: makeXlsx },
  { key: "md-notes", file: "md-notes.md", name: "会议纪要.md", mime: "text/markdown; charset=utf-8", build: () => makeMarkdown() },
  { key: "eml-mail", file: "eml-mail.eml", name: "周报邮件（含附件）.eml", mime: "message/rfc822", build: () => makeEml() },
  { key: "eml-plain", file: "eml-plain.eml", name: "通知邮件（无附件）.eml", mime: "message/rfc822", build: () => makeNoAttachmentEml() },
  { key: "eml-two", file: "eml-two.eml", name: "资料邮件（两个附件）.eml", mime: "message/rfc822", build: () => makeTwoAttachmentEml() },
  { key: "msg-outlook", file: "msg-outlook.msg", name: "Outlook 邮件.msg", mime: "application/vnd.ms-outlook", build: () => makeMsg() },
  { key: "damaged-pdf", file: "damaged-pdf.pdf", name: "损坏的报告.pdf", mime: "application/pdf", build: () => makeDamagedPdf() },
  { key: "macro-xlsx", file: "macro-xlsx.xlsx", name: "含宏表格.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", build: makeMacroXlsx },
];

const manifest = { samples: [] };
for (const sample of samples) {
  const bytes = await sample.build();
  writeFileSync(path.join(outDir, sample.file), bytes);
  manifest.samples.push({ key: sample.key, file: sample.file, name: sample.name, mime: sample.mime, bytes: bytes.length });
  process.stdout.write(`${sample.file} (${bytes.length} bytes)\n`);
}
writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
process.stdout.write(`manifest.json (${manifest.samples.length} samples)\n`);
