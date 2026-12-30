#!/usr/bin/env node
/**
 * 演示模式合成文件字节生成器（确定性、按文件名与业务场景填充实质内容）。
 *
 * 供 scripts/generate-demo-files.mjs（资料库原有 32 份）与
 * scripts/generate-project-demo-files.mjs（项目来源/产物及任务产物卡片）共用。
 *
 * 内容来自 scripts/demo-file-topics.mjs 与 scripts/demo-file-content.mjs：
 * 每份文件都有与文件名对应的正文、章节、表格、多工作表、多页演示、图片素材或邮件正文，
 * 全部为虚构示例数据，不含真实用户或企业资料。
 *
 * ・PDF：pdfkit + 仓库自带中文字体，多页排版 + 表格；
 * ・Word：docx 包，章节 + 正文 + 表格；
 * ・PPTX / XLSX：JSZip 写 OOXML，多页 / 多工作表 + 共享字符串；
 * ・PNG / JPEG：用本机 Chrome 渲染与文件名对应的 HTML 视觉素材并截图；
 * ・EML / MSG：RFC 5322 / MS-CFB 字节，含真实正文与附件；
 * ・MD / CSV / HTML：按主题组装的完整文本。
 */
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import JSZip from "jszip";
import PDFDocument from "pdfkit";
import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun } from "docx";
import { resolveReportFontPath } from "../server/report-file.mjs";
import { makeMsg, makeTwoAttachmentEml } from "../tests/browser/support/email-fixtures.mjs";
import { getContentSpec } from "./demo-file-content.mjs";

export { makeMsg, makeTwoAttachmentEml };

export const FIXED_DATE = new Date("2026-01-01T00:00:00Z");
export const ZIP_DATE = new Date("2026-01-01T00:00:00Z");

export const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  jpeg: "image/jpeg",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  html: "text/html; charset=utf-8",
};

const escapeXml = value => String(value)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&apos;");

// ── PNG：保留底层编码器（供无需视觉模板的场景使用） ──────────────────────────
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

export function makePng(width, height, bands) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0;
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
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ── PDF：pdfkit + 仓库中文字体，多页正文与表格 ───────────────────────────────
function truncateForWidth(text, maxWidth, fontSize) {
  const value = String(text).replace(/\s+/g, " ");
  const limit = Math.max(4, Math.floor(maxWidth / (fontSize * 0.62)));
  let width = 0;
  let result = "";
  for (const char of value) {
    const step = char.codePointAt(0) > 0x2e80 ? 1.7 : 1;
    if (width + step > limit) return result.length > 1 ? `${result}…` : result;
    width += step;
    result += char;
  }
  return result;
}

export async function makePdf(name, source) {
  const spec = getContentSpec(name, source);
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 56, bottom: 56, left: 56, right: 56 },
    info: { Title: spec.title, Author: "BlueCloud", Subject: `${spec.topic.label} · 虚构演示数据`, Creator: "BlueCloud", Producer: "BlueCloud", CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
    bufferPages: true,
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
  const bottom = doc.page.height - doc.page.margins.bottom;
  let pageNo = 0;

  const drawHeader = () => {
    pageNo += 1;
    doc.fontSize(17).fillColor("#111827").text(spec.title, { width, align: "center" });
    doc.moveDown(0.2);
    doc.fontSize(9).fillColor("#667085").text(`${spec.topic.label} ｜ ${spec.topic.period} ｜ 编号 ${spec.code} ｜ 虚构演示数据`, { width, align: "center" });
    doc.moveDown(0.5);
    doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.margins.left + width, doc.y).strokeColor("#D0D5DD").lineWidth(0.7).stroke();
    doc.moveDown(0.8);
  };
  const ensure = needed => {
    if (doc.y + needed <= bottom) return;
    doc.addPage();
    drawHeader();
  };
  const drawTable = table => {
    if (!table?.rows?.length) return;
    ensure(60);
    const headers = table.headers;
    const fontSize = headers.length > 5 ? 8 : 8.8;
    const weights = headers.map((_, col) => Math.max(2, ...table.rows.map(row => truncateForWidth(row[col] ?? "", width / headers.length, fontSize).length)));
    const total = weights.reduce((a, b) => a + b, 0);
    const colWidths = weights.map(w => (w / total) * width);
    const rowHeight = 22;
    const x0 = doc.page.margins.left;
    const y0 = doc.y;
    doc.rect(x0, y0, width, rowHeight).fill("#EAF0FF");
    let x = x0;
    headers.forEach((header, col) => {
      doc.fontSize(fontSize).fillColor("#1E3A8A").text(truncateForWidth(header, colWidths[col] - 8, fontSize), x + 4, y0 + 6, { width: colWidths[col] - 8, lineBreak: false });
      x += colWidths[col];
    });
    doc.y = y0 + rowHeight;
    table.rows.forEach((row, rowIndex) => {
      ensure(rowHeight + 6);
      const y = doc.y;
      if (rowIndex % 2 === 1) doc.rect(x0, y, width, rowHeight).fill("#F8FAFC");
      doc.moveTo(x0, y + rowHeight).lineTo(x0 + width, y + rowHeight).strokeColor("#E4E7EC").lineWidth(0.4).stroke();
      let cx = x0;
      headers.forEach((_, col) => {
        doc.fontSize(fontSize).fillColor("#344054").text(truncateForWidth(row[col] ?? "", colWidths[col] - 8, fontSize), cx + 4, y + 6, { width: colWidths[col] - 8, lineBreak: false });
        cx += colWidths[col];
      });
      doc.y = y + rowHeight;
    });
    doc.moveDown(0.8);
  };

  drawHeader();
  for (const section of spec.sections) {
    ensure(80);
    doc.fontSize(13).fillColor("#1E3A8A").text(section.heading);
    doc.moveDown(0.35);
    doc.fontSize(10).fillColor("#1F2937");
    for (const paragraph of section.paragraphs ?? []) {
      ensure(40);
      doc.text(paragraph, { width, align: "justify" });
      doc.moveDown(0.35);
    }
    for (const bullet of section.bullets ?? []) {
      ensure(26);
      doc.fontSize(9.5).fillColor("#344054").text(`・ ${bullet}`, { width });
      doc.moveDown(0.2);
    }
    if (section.table) {
      doc.moveDown(0.2);
      drawTable(section.table);
    }
    doc.moveDown(0.5);
  }
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    doc.fontSize(8).fillColor("#98A2B3").text(`${spec.note} ｜ 第 ${i + 1} 页 / 共 ${range.count} 页`, doc.page.margins.left, doc.page.height - 38, { width, align: "center" });
  }
  doc.end();
  return finished;
}

// ── Word：docx 包 ───────────────────────────────────────────────────────────
function docxTable(table) {
  return new Table({
    width: { size: 100, type: "pct" },
    rows: [
      new TableRow({
        tableHeader: true,
        children: table.headers.map(text => new TableCell({
          shading: { type: ShadingType.CLEAR, fill: "EAF0FF" },
          children: [new Paragraph({ children: [new TextRun({ text: String(text), bold: true, size: 18, color: "1E3A8A" })] })],
        })),
      }),
      ...table.rows.map(row => new TableRow({
        children: table.headers.map((_, col) => new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: String(row[col] ?? ""), size: 18 })] })],
        })),
      })),
    ],
  });
}

export async function makeDocx(name, source) {
  const spec = getContentSpec(name, source);
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, children: [new TextRun({ text: spec.title, bold: true })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${spec.topic.label} · ${spec.topic.period} · 编号 ${spec.code}`, size: 18, color: "667085" })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${spec.note}（虚构演示数据）`, size: 18, color: "667085" })] }),
    docxTable({
      headers: ["文件编号", "业务主题", "统计周期", "编制 / 复核"],
      rows: [[spec.code, spec.topic.label, spec.topic.period, `${spec.topic.owner} / ${spec.topic.reviewer}`]],
    }),
  ];
  for (const section of spec.sections) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(section.heading)] }));
    for (const paragraph of section.paragraphs ?? []) children.push(new Paragraph(paragraph));
    for (const bullet of section.bullets ?? []) children.push(new Paragraph({ text: bullet, bullet: { level: 0 } }));
    if (section.table) children.push(docxTable(section.table));
  }
  children.push(new Paragraph({ children: [new TextRun({ text: `${spec.topic.domain} · ${spec.topic.owner} · 虚构演示文档，不含真实用户或企业资料。`, size: 18, color: "98A2B3" })] }));
  const doc = new Document({
    creator: "BlueCloud",
    title: spec.title,
    description: `${spec.topic.label} · 虚构演示数据`,
    created: FIXED_DATE,
    modified: FIXED_DATE,
    styles: { default: { document: { run: { font: { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "宋体" }, size: 22 } } } },
    sections: [{ properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } }, children }],
  });
  return repackDeterministic(await Packer.toBuffer(doc));
}

// ── PPTX / XLSX：OOXML ──────────────────────────────────────────────────────
const OOXML = "http://schemas.openxmlformats.org/";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MIME_PREFIX = "application/vnd.openxmlformats-officedocument.";

function relationships(items) {
  return `<Relationships xmlns="${OOXML}package/2006/relationships">${items.map(([kind, target], index) =>
    `<Relationship Id="rId${index + 1}" Type="${REL}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
}

function zipFile(zip, name, content) {
  zip.file(name, content, { date: ZIP_DATE });
}

function zipDirs(zip, dirs) {
  for (const dir of dirs) zip.file(dir, null, { dir: true, date: ZIP_DATE, createFolders: false });
}

async function repackDeterministic(buffer) {
  const source = await JSZip.loadAsync(buffer);
  const names = Object.keys(source.files);
  const dirs = new Set();
  for (const name of names) {
    const parts = name.split("/");
    parts.pop();
    let current = "";
    for (const part of parts) {
      current += `${part}/`;
      dirs.add(current);
    }
  }
  const out = new JSZip();
  zipDirs(out, [...dirs].sort());
  for (const name of names) {
    const entry = source.files[name];
    if (entry.dir) continue;
    let content = await entry.async("nodebuffer");
    if (name === "docProps/core.xml") {
      content = Buffer.from(
        content.toString("utf8")
          .replace(/(<dcterms:created[^>]*>)[^<]*(<\/dcterms:created>)/g, `$1${FIXED_DATE.toISOString()}$2`)
          .replace(/(<dcterms:modified[^>]*>)[^<]*(<\/dcterms:modified>)/g, `$1${FIXED_DATE.toISOString()}$2`),
        "utf8",
      );
    }
    zipFile(out, name, content);
  }
  return out.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export async function makePptx(name, source) {
  const spec = getContentSpec(name, source);
  const zip = new JSZip();
  const slides = spec.slides;
  zipDirs(zip, ["_rels/", "ppt/", "ppt/_rels/", "ppt/slides/"]);
  zipFile(zip, "_rels/.rels", relationships([["officeDocument", "ppt/presentation.xml"]]));
  zipFile(zip, "ppt/_rels/presentation.xml.rels", relationships(slides.map((_, index) => ["slide", `slides/slide${index + 1}.xml`])));
  zipFile(zip, "[Content_Types].xml", `<Types xmlns="${OOXML}package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/ppt/presentation.xml" ContentType="${MIME_PREFIX}presentationml.presentation.main+xml"/>
    ${slides.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="${MIME_PREFIX}presentationml.slide+xml"/>`).join("\n")}
  </Types>`);
  zipFile(zip, "ppt/presentation.xml", `<p:presentation xmlns:p="${OOXML}presentationml/2006/main" xmlns:r="${REL}" xmlns:a="${OOXML}drawingml/2006/main">
    <p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join("")}</p:sldIdLst>
    <p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/>
  </p:presentation>`);
  slides.forEach((slide, index) => {
    const textBox = (id, shapeName, lines, x, y, height, size, bold, color, align = "l") => `<p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(shapeName)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="7900000" cy="${height}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        ${id === 2 ? `<a:solidFill><a:srgbClr val="1E63F5"/></a:solidFill>` : ""}
      </p:spPr>
      <p:txBody><a:bodyPr wrap="square" anchor="ctr" lIns="120000" rIns="120000"/><a:lstStyle/>
        ${lines.map(line => `<a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="zh-CN" sz="${size}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${escapeXml(line)}</a:t></a:r></a:p>`).join("")}
      </p:txBody>
    </p:sp>`;
    const bullets = slide.bullets.flatMap(line => {
      // 长段落按句号/分号拆行，避免单条溢出幻灯片。
      const parts = line.length > 48 ? line.match(/.{1,44}/g) ?? [line] : [line];
      return parts.map((part, i) => `${i === 0 ? "・ " : "　"}${part}`);
    }).slice(0, 9);
    zipFile(zip, `ppt/slides/slide${index + 1}.xml`, `<p:sld xmlns:p="${OOXML}presentationml/2006/main" xmlns:a="${OOXML}drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr/>
        ${textBox(2, "Title", [slide.title], 600000, 420000, 780000, 2600, true, "FFFFFF")}
        ${textBox(3, "Subtitle", [slide.subtitle], 600000, 1350000, 460000, 1400, false, "1E63F5")}
        ${textBox(4, "Body", bullets, 600000, 1900000, 2500000, 1250, false, "181818")}
        ${textBox(5, "Footer", [`${spec.topic.label} · ${spec.note}`, slide.footer ?? ""], 600000, 4560000, 400000, 900, false, "667085")}
      </p:spTree></p:cSld>
    </p:sld>`);
  });
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export async function makeXlsx(name, source) {
  const spec = getContentSpec(name, source);
  const zip = new JSZip();
  const sheets = spec.sheets;
  const strings = [];
  const stringIndex = new Map();
  const shared = value => {
    if (stringIndex.has(value)) return stringIndex.get(value);
    const index = strings.length;
    strings.push(value);
    stringIndex.set(value, index);
    return index;
  };
  const columnName = index => {
    let n = index;
    let result = "";
    do { result = String.fromCharCode(65 + (n % 26)) + result; n = Math.floor(n / 26) - 1; } while (n >= 0);
    return result;
  };
  const cellXml = (rowIndex, columnIndex, value, style = 0) => {
    if (value === "" || value === null || value === undefined) return "";
    const reference = `${columnName(columnIndex)}${rowIndex}`;
    const styleAttr = style ? ` s="${style}"` : "";
    if (typeof value === "number") return `<c r="${reference}" t="n"${styleAttr}><v>${value}</v></c>`;
    return `<c r="${reference}" t="s"${styleAttr}><v>${shared(String(value))}</v></c>`;
  };
  zipDirs(zip, ["_rels/", "xl/", "xl/_rels/", "xl/worksheets/"]);
  zipFile(zip, "_rels/.rels", relationships([["officeDocument", "xl/workbook.xml"]]));
  zipFile(zip, "xl/_rels/workbook.xml.rels", relationships([
    ...sheets.map((_, index) => ["worksheet", `worksheets/sheet${index + 1}.xml`]),
    ["sharedStrings", "sharedStrings.xml"],
    ["styles", "styles.xml"],
  ]));
  zipFile(zip, "[Content_Types].xml", `<Types xmlns="${OOXML}package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${MIME_PREFIX}spreadsheetml.sheet.main+xml"/>
    ${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${MIME_PREFIX}spreadsheetml.worksheet+xml"/>`).join("\n")}
    <Override PartName="/xl/sharedStrings.xml" ContentType="${MIME_PREFIX}spreadsheetml.sharedStrings+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="${MIME_PREFIX}spreadsheetml.styles+xml"/>
  </Types>`);
  zipFile(zip, "xl/workbook.xml", `<workbook xmlns="${OOXML}spreadsheetml/2006/main" xmlns:r="${REL}">
    <sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>
  </workbook>`);
  zipFile(zip, "xl/styles.xml", `<styleSheet xmlns="${OOXML}spreadsheetml/2006/main">
    <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font></fonts>
    <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF0FF"/><bgColor indexed="64"/></patternFill></fill></fills>
    <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="1" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>
  </styleSheet>`);
  sheets.forEach((sheet, index) => {
    const cols = Math.max(1, ...sheet.rows.map(row => row.length));
    const headerRow = sheet.name === "明细" || sheet.name === "里程碑" ? 1 : sheet.rows.findIndex(row => row[0] === "指标") + 1;
    const rows = sheet.rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => cellXml(rowIndex + 1, columnIndex, value, rowIndex + 1 === headerRow ? 1 : 0)).join("")}</row>`).join("");
    zipFile(zip, `xl/worksheets/sheet${index + 1}.xml`, `<worksheet xmlns="${OOXML}spreadsheetml/2006/main"><dimension ref="A1:${columnName(cols - 1)}${sheet.rows.length}"/><sheetData>${rows}</sheetData></worksheet>`);
  });
  zipFile(zip, "xl/sharedStrings.xml", `<sst xmlns="${OOXML}spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map(value => `<si><t xml:space="preserve">${escapeXml(value)}</t></si>`).join("")}</sst>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ── 文本类：Markdown / CSV / HTML ───────────────────────────────────────────
export function makeMarkdown(name, source) {
  return Buffer.from(getContentSpec(name, source).markdown, "utf8");
}

export function makeCsv(name, source) {
  const { csvRows } = getContentSpec(name, source);
  return Buffer.from("\ufeff" + csvRows.map(row => row.map(cell => `"${String(cell ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n") + "\r\n", "utf8");
}

export function makeHtml(name, source) {
  return Buffer.from(getContentSpec(name, source).html, "utf8");
}

// ── 邮件：EML / MSG（保留测试夹具原样，演示文件用专属内容） ────────────────────
export function makeDemoEml(name, source) {
  const { email } = getContentSpec(name, source);
  const boundary = "yl-demo-boundary";
  const lines = [
    `From: ${email.from}`,
    `To: ${email.to}`,
    `Date: ${email.date}`,
    `Subject: ${email.subject}`,
    `Message-ID: <${Date.parse("2026-12-24T09:30:00Z")}-demo@example.invalid>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    email.body,
    ...email.attachments.flatMap(attachment => [
      `--${boundary}`,
      `Content-Type: text/plain; charset=UTF-8; name="${attachment.name}"`,
      `Content-Disposition: attachment; filename="${attachment.name}"`,
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(attachment.content, "utf8").toString("base64"),
    ]),
    `--${boundary}--`,
    "",
  ];
  return Buffer.from(lines.join("\r\n"), "utf8");
}

const CFB_FREE = 0xffffffff;
const CFB_END = 0xfffffffe;
const CFB_FAT = 0xfffffffd;
const cfbSector = 512;
const cfbMini = 64;
const cfbTag = tag => `__substg1.0_${tag.toString(16).padStart(8, "0").toUpperCase()}`;
const cfbUtf16 = value => Buffer.from(`${value}\0`, "utf16le");

export function makeDemoMsg(name, source) {
  const { email, topic, title } = getContentSpec(name, source);
  const variable = (tag, bytes) => ({ tag, bytes });
  const fixed = (tag, value) => ({ tag, value });
  const storage = (storageName, props, root = false, recipients = 0, attachments = 0) => {
    const header = root ? 32 : 8;
    const property = Buffer.alloc(header + props.length * 16);
    if (root) {
      property.writeUInt32LE(recipients, 8);
      property.writeUInt32LE(attachments, 12);
      property.writeUInt32LE(recipients, 16);
      property.writeUInt32LE(attachments, 20);
    }
    props.forEach((p, index) => {
      const off = header + index * 16;
      property.writeUInt32LE(p.tag, off);
      property.writeUInt32LE(6, off + 4);
      if (p.bytes) property.writeUInt32LE(p.bytes.length, off + 8);
      else if (typeof p.value === "bigint") property.writeBigUInt64LE(p.value, off + 8);
      else property.writeUInt32LE(p.value, off + 8);
    });
    return {
      name: storageName, type: root ? 5 : 1,
      children: [
        { name: "__properties_version1.0", type: 2, bytes: property },
        ...props.filter(p => p.bytes).map(p => ({ name: cfbTag(p.tag), type: 2, bytes: p.bytes })),
      ],
    };
  };
  const epoch = BigInt(Date.parse("2026-12-24T09:30:00Z")) * 10000n + 116444736000000000n;
  const attachmentBytes = Buffer.from(email.attachments.map(a => `${a.name}\n${a.content}`).join("\n\n"), "utf8");
  const root = storage("Root Entry", [
    variable(0x001a001f, cfbUtf16("IPM.Note")),
    variable(0x0037001f, cfbUtf16(email.subject)),
    variable(0x0c1a001f, cfbUtf16(email.from.replace(/\s*<.*$/, ""))),
    variable(0x0c1e001f, cfbUtf16("SMTP")),
    variable(0x0c1f001f, cfbUtf16("sender@example.invalid")),
    variable(0x0e04001f, cfbUtf16(email.to.replace(/\s*<.*$/, ""))),
    variable(0x1000001f, cfbUtf16(email.body)),
    variable(0x007d001f, cfbUtf16(`From: ${email.from}\r\nTo: ${email.to}\r\nDate: ${email.date}\r\nSubject: ${email.subject}\r\n`)),
    fixed(0x00390040, epoch),
  ], true, 1, 1);
  root.children.push(
    storage("__recip_version1.0_#00000000", [
      fixed(0x0c150003, 1),
      variable(0x3001001f, cfbUtf16(email.to.replace(/\s*<.*$/, ""))),
      variable(0x3002001f, cfbUtf16("SMTP")),
      variable(0x3003001f, cfbUtf16("recipient@example.invalid")),
      variable(0x39fe001f, cfbUtf16("recipient@example.invalid")),
    ]),
    storage("__attach_version1.0_#00000000", [
      fixed(0x37050003, 1),
      fixed(0x0e200003, attachmentBytes.length),
      variable(0x3703001f, cfbUtf16(".txt")),
      variable(0x3704001f, cfbUtf16(`${title}.txt`)),
      variable(0x3707001f, cfbUtf16(`${title}.txt`)),
      variable(0x370e001f, cfbUtf16("text/plain")),
      variable(0x37010102, attachmentBytes),
    ]),
  );
  const entries = [];
  function register(node) {
    node.id = entries.length;
    node.left = CFB_FREE; node.right = CFB_FREE; node.child = CFB_FREE; node.color = 1;
    entries.push(node);
    for (const child of node.children ?? []) register(child);
  }
  register(root);
  function tree(children) {
    const list = [...children].sort((a, b) => a.name.length - b.name.length || a.name.toUpperCase().localeCompare(b.name.toUpperCase(), "en"));
    let deepest = 0;
    const levels = [];
    function branch(lo, hi, depth) {
      if (lo >= hi) return CFB_FREE;
      const m = (lo + hi) >> 1;
      const n = list[m];
      levels.push([n, depth]);
      deepest = Math.max(deepest, depth);
      n.left = branch(lo, m, depth + 1);
      n.right = branch(m + 1, hi, depth + 1);
      return n.id;
    }
    const id = branch(0, list.length, 0);
    if (deepest > 0) for (const [n, d] of levels) if (d === deepest) n.color = 0;
    return id;
  }
  for (const n of entries) if (n.children?.length) n.child = tree(n.children);
  const miniParts = [], miniFat = [];
  for (const n of entries) if (n.type === 2) {
    n.start = miniFat.length;
    const count = Math.ceil(Math.max(1, n.bytes.length) / cfbMini);
    for (let i = 0; i < count; i += 1) {
      miniFat.push(i === count - 1 ? CFB_END : n.start + i + 1);
      const part = Buffer.alloc(cfbMini);
      n.bytes.copy(part, 0, i * cfbMini, (i + 1) * cfbMini);
      miniParts.push(part);
    }
  }
  const miniStream = Buffer.concat(miniParts);
  const dirCount = Math.ceil(entries.length / 4);
  const miniFatCount = Math.ceil(miniFat.length / 128);
  const miniStreamCount = Math.ceil(miniStream.length / cfbSector);
  const miniFatStart = dirCount;
  const miniStart = miniFatStart + miniFatCount;
  const fatId = miniStart + miniStreamCount;
  if (fatId >= 128) throw Error("Synthetic MSG fixture size exceeds one FAT sector");
  const output = Buffer.alloc((fatId + 2) * cfbSector);
  const header = output.subarray(0, cfbSector);
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(header);
  header.writeUInt16LE(0x3e, 24); header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28); header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44); header.writeUInt32LE(0, 48); header.writeUInt32LE(4096, 56);
  header.writeUInt32LE(miniFatStart, 60); header.writeUInt32LE(miniFatCount, 64); header.writeUInt32LE(CFB_END, 68);
  for (let i = 76; i < 512; i += 4) header.writeUInt32LE(CFB_FREE, i);
  header.writeUInt32LE(fatId, 76);
  const getSector = id => output.subarray((id + 1) * cfbSector, (id + 2) * cfbSector);
  const dirs = output.subarray(cfbSector, (dirCount + 1) * cfbSector);
  for (const n of entries) {
    const offset = n.id * 128;
    const nameBuf = cfbUtf16(n.name);
    nameBuf.copy(dirs, offset);
    dirs.writeUInt16LE(nameBuf.length, offset + 64);
    dirs[offset + 66] = n.type;
    dirs[offset + 67] = n.color;
    dirs.writeUInt32LE(n.left, offset + 68);
    dirs.writeUInt32LE(n.right, offset + 72);
    dirs.writeUInt32LE(n.child, offset + 76);
    if (n === root) {
      Buffer.from("0b0d020000000000c000000000000046", "hex").copy(dirs, offset + 80);
      dirs.writeUInt32LE(miniStart, offset + 116);
      dirs.writeUInt32LE(miniStream.length, offset + 120);
    } else if (n.type === 2) {
      dirs.writeUInt32LE(n.start, offset + 116);
      dirs.writeUInt32LE(n.bytes.length, offset + 120);
    }
  }
  const miniFatBuffer = output.subarray((miniFatStart + 1) * cfbSector, (miniStart + 1) * cfbSector);
  miniFatBuffer.fill(0xff);
  miniFat.forEach((id, i) => miniFatBuffer.writeUInt32LE(id, i * 4));
  miniStream.copy(output, (miniStart + 1) * cfbSector);
  const fatSector = getSector(fatId);
  fatSector.fill(0xff);
  function chain(start, count) {
    for (let i = 0; i < count; i += 1) fatSector.writeUInt32LE(i === count - 1 ? CFB_END : start + i + 1, (start + i) * 4);
  }
  chain(0, dirCount); chain(miniFatStart, miniFatCount); chain(miniStart, miniStreamCount);
  fatSector.writeUInt32LE(CFB_FAT, fatId * 4);
  return output;
}

// ── 视觉素材：Chrome 渲染真实版面截图（PNG / JPEG） ──────────────────────────
let visualBrowser = null;
const require = createRequire(import.meta.url);

async function getVisualBrowser() {
  if (!visualBrowser) {
    const puppeteer = require("puppeteer-core");
    visualBrowser = await puppeteer.launch({
      executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      headless: "new",
      args: ["--no-sandbox", "--disable-gpu", "--font-render-hinting=none", "--force-color-profile=srgb"],
    });
  }
  return visualBrowser;
}

export async function closeVisualBrowser() {
  if (visualBrowser) {
    await visualBrowser.close();
    visualBrowser = null;
  }
}

const SIZE_BY_KIND = {
  "design-reference": [1200, 800],
  "research-board": [1200, 900],
  "ui-screenshot": [1440, 900],
  "icon-sheet": [900, 700],
  "poster": [900, 1350],
  "flowchart": [1400, 900],
  "site-photo": [1200, 800],
  "acceptance-form": [1000, 1400],
  "dashboard": [1400, 900],
  "architecture": [1400, 900],
};

function visualBody(spec) {
  const v = spec.visual;
  const [primary, soft, accent] = v.palette;
  const esc = escapeXml;
  const kpiCards = v.kpis.map(([label, value, target, delta]) => `<div class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div><div class="kpi-sub">目标 ${esc(target)} · ${esc(delta)}</div></div>`).join("");
  const barRows = v.kpis.map(([label, value], i) => {
    const num = Number(String(value).replace(/[^\d.]/g, "")) || 40;
    const pct = Math.min(96, Math.max(18, Math.round(num / 12)));
    return `<div class="bar-row"><span>${esc(label)}</span><div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${i % 2 ? accent : primary}"></div></div><b>${esc(value)}</b></div>`;
  }).join("");
  const tableHead = `<tr>${v.columns.slice(0, 5).map(c => `<th>${esc(c)}</th>`).join("")}</tr>`;
  const tableRows = v.rows.slice(0, 6).map(row => `<tr>${row.slice(0, 5).map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
  const header = `<header><div class="tag">${esc(spec.topic.domain)} · ${esc(spec.topic.period)}</div><h1>${esc(v.title)}</h1><p>${esc(v.subtitle)}</p></header>`;
  const footer = `<footer><span>${esc(v.footnote)}</span><span>${esc(spec.code)}</span></footer>`;

  if (v.kind === "design-reference") return `${header}
    <div class="grid-2"><div class="panel"><h2>色彩与排版规范</h2><div class="swatches"><div style="background:${primary}"><span>品牌主色 ${primary}</span></div><div style="background:${soft};color:#181818"><span>浅底 ${soft}</span></div><div style="background:${accent}"><span>强调色 ${accent}</span></div></div><div class="type-sample"><b>标题层级 24px / 600</b><p>正文层级 14px / 1.6 · 文件列表与卡片排版示例 · 虚构演示数据</p></div></div>
    <div class="panel"><h2>文件卡片视觉参考</h2><div class="mock-card"><div class="mock-icon" style="background:${primary}">DOC</div><div><b>${esc(spec.title)}</b><p>Word · 12 KB · ${esc(spec.topic.owner)}</p></div></div><div class="mock-card"><div class="mock-icon" style="background:${accent}">XLS</div><div><b>${esc(spec.topic.label)}明细表</b><p>Excel · 多行示例数据 · 虚构</p></div></div><div class="mock-card"><div class="mock-icon" style="background:#20905A">PDF</div><div><b>${esc(spec.topic.label)}说明.pdf</b><p>PDF · 多页可阅读正文 · 虚构</p></div></div></div></div>
    <div class="panel"><h2>关键指标色块</h2><div class="kpi-row">${kpiCards}</div></div>${footer}`;

  if (v.kind === "research-board") return `${header}
    <div class="kpi-row">${kpiCards}</div>
    <div class="grid-2"><div class="panel"><h2>高频反馈分布</h2>${barRows}</div><div class="panel"><h2>访谈样本与结论</h2><ul class="big-list">${spec.topic.decisions.map(d => `<li>${esc(d)}</li>`).join("")}</ul></div></div>
    <div class="panel"><h2>访谈明细摘录</h2><table><thead>${tableHead}</thead><tbody>${tableRows}</tbody></table></div>${footer}`;

  if (v.kind === "ui-screenshot") return `<div class="app-shell"><aside><div class="logo">云岚工作台</div><div class="nav active">项目资料</div><div class="nav">任务对话</div><div class="nav">演示资料库</div><div class="nav">自动化任务</div></aside>
    <main><div class="app-top"><b>${esc(v.title)}</b><span>演示模式 · 虚构数据</span></div><div class="tabs"><span class="active">来源</span><span>产物</span></div>
    <div class="toolbar"><span>格式筛选：全部</span><span>时间：近 30 天</span><span>搜索文件…</span></div>
    <table><thead><tr><th>文件名</th><th>上传人</th><th>更新时间</th><th>大小</th></tr></thead><tbody>${v.rows.slice(0, 6).map(r => `<tr><td>📄 ${esc(r[1] ?? r[0])}</td><td>${esc(r[2] ?? spec.topic.owner)}</td><td>2026-05-18</td><td>12.4 KB</td></tr>`).join("")}</tbody></table>
    <div class="preview-pane"><h3>右侧预览：${esc(spec.title)}</h3><p>${esc(spec.note)}</p><div class="kpi-row">${kpiCards}</div></div></main></div>${footer}`;

  if (v.kind === "icon-sheet") return `${header}<div class="panel"><h2>按文件后缀映射的图标集（24px 栅格）</h2>
    <div class="icon-grid">${[
      ["PDF", "pdf", "#E5484D"], ["Word", "docx", "#2B6CD4"], ["Excel", "xlsx", "#20905A"], ["PPT", "pptx", "#E07B1A"],
      ["PNG", "png", "#8B5CF6"], ["JPEG", "jpeg", "#0EA5E9"], ["Markdown", "md", "#475467"], ["CSV", "csv", "#0F766E"],
      ["HTML", "html", "#EC4899"], ["EML", "eml", "#6366F1"], ["MSG", "msg", "#6366F1"], ["文件夹", "folder", "#F5B324"],
    ].map(([label, ext, color]) => `<div class="icon-tile"><div class="icon-box" style="background:${color}">${esc(ext.toUpperCase())}</div><b>${esc(label)}</b><span>.${esc(ext)}</span></div>`).join("")}</div>
    <p class="note">图标与文件名后缀、副标题格式标注严格一致，不使用跨格式占位图标。</p></div>${footer}`;

  if (v.kind === "poster") return `<div class="poster"><div class="poster-top">云岚品牌焕新工程 · 虚构演示主视觉</div>
    <div class="poster-circle"></div><h1>${esc(v.title)}</h1><h2>${esc(spec.topic.label)}</h2>
    <p>统一视觉语言 · 清晰内容层级 · 真实可读文档</p><div class="poster-divider"></div>
    <ul>${spec.topic.decisions.map(d => `<li>${esc(d)}</li>`).join("")}</ul>
    <div class="poster-bottom">${esc(spec.topic.period)} ｜ ${esc(spec.topic.owner)} ｜ ${esc(v.footnote)}</div></div>`;

  if (v.kind === "flowchart") return `${header}<div class="panel"><h2>移动端改版操作路径</h2><div class="flow">
    ${["选择项目", "筛选来源/产物", "点击文件名", "打开预览", "核对并下载", "任务产物定位"].map((step, i) => `<div class="flow-box" style="border-color:${i % 2 ? accent : primary}"><span>0${i + 1}</span><b>${esc(step)}</b><small>${esc(spec.topic.columns[i % spec.topic.columns.length] ?? "虚构示例")}</small></div>`).join('<div class="arrow">→</div>')}
    </div><h2>各步骤验收要点</h2><table><thead>${tableHead}</thead><tbody>${tableRows}</tbody></table></div>${footer}`;

  if (v.kind === "site-photo") return `<div class="scene"><div class="scene-sky"></div><div class="scene-building left"></div><div class="scene-building right"></div><div class="scene-floor"></div>
    <div class="scene-board"><b>${esc(v.title)}</b><span>${esc(v.subtitle)}</span><div class="scene-badge">试运行现场 · 虚构演示素材</div></div>
    <div class="scene-caption"><h2>${esc(v.title)}</h2><p>${esc(spec.note)}</p><div class="kpi-row">${kpiCards}</div></div></div>${footer}`;

  if (v.kind === "acceptance-form") return `${header}<div class="form-sheet"><h2>阶段验收单（虚构示例）</h2>
    <p>项目名称：星河项目（虚构） ｜ 验收周期：${esc(spec.topic.period)} ｜ 编号：${esc(spec.code)}</p>
    <table><thead><tr><th>验收项</th><th>验收标准</th><th>结果</th></tr></thead><tbody>${spec.topic.milestones.map(m => `<tr><td>${esc(m[0])}</td><td>${esc(m[4])}</td><td>☑ 通过</td></tr>`).join("")}</tbody></table>
    <div class="form-notes"><b>验收结论：</b>${esc(spec.topic.decisions[0])}</div>
    <div class="sign-row"><div>验收人：${esc(spec.topic.reviewer)}</div><div>交付人：${esc(spec.topic.owner)}</div><div>日期：2026-05-18</div></div>
    <p class="note">本验收单为演示模式虚构素材，不含真实签署与真实企业资料。</p></div>${footer}`;

  if (v.kind === "dashboard") return `${header}<div class="kpi-row">${kpiCards}</div>
    <div class="grid-2"><div class="panel"><h2>核心指标对比</h2>${barRows}</div><div class="panel"><h2>周度明细</h2><table><thead>${tableHead}</thead><tbody>${tableRows}</tbody></table></div></div>
    <div class="panel"><h2>运营结论</h2><ul class="big-list">${spec.topic.decisions.map(d => `<li>${esc(d)}</li>`).join("")}</ul></div>${footer}`;

  return `${header}<div class="panel"><h2>分层架构与模式隔离</h2><div class="flow">
    ${["项目资料层", "任务对话层", "预览渲染层", "下载校验层", "演示模式静态字节", "真实模式隔离边界"].map((step, i) => `<div class="flow-box" style="border-color:${i % 2 ? accent : primary}"><span>L${i + 1}</span><b>${esc(step)}</b><small>${esc(spec.topic.owner)}</small></div>`).join('<div class="arrow">→</div>')}
    </div><h2>模块与状态</h2><table><thead>${tableHead}</thead><tbody>${tableRows}</tbody></table></div>${footer}`;
}

export async function makeVisualImage(name, source, format) {
  const spec = getContentSpec(name, source);
  const v = spec.visual;
  const [width, height] = SIZE_BY_KIND[v.kind] ?? [1200, 800];
  const [primary, soft, accent] = v.palette;
  const browser = await getVisualBrowser();
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;width:${width}px;height:${height}px;font-family:'PingFang SC','Noto Sans CJK SC',sans-serif;color:#181818;background:${soft};padding:36px;display:flex;flex-direction:column;gap:18px}
    header h1{margin:6px 0 2px;font-size:30px;color:#111827}header p{margin:0;color:#475467;font-size:15px}.tag{display:inline-block;background:${primary};color:#fff;padding:4px 12px;border-radius:999px;font-size:12px}
    footer{margin-top:auto;display:flex;justify-content:space-between;color:#667085;font-size:12px;border-top:1px solid #d0d5dd;padding-top:10px}
    .panel{background:#fff;border:1px solid #e4e7ec;border-radius:14px;padding:18px 20px;box-shadow:0 2px 12px rgba(16,24,40,.05)}h2{margin:0 0 12px;font-size:17px;color:${primary}}
    .grid-2{display:grid;grid-template-columns:1fr 1fr;gap:18px}.note{color:#667085;font-size:12px;margin-top:10px}
    .swatches{display:flex;gap:10px}.swatches div{height:64px;flex:1;border-radius:10px;display:flex;align-items:flex-end;padding:8px;color:#fff;font-size:12px}
    .type-sample{border-top:1px solid #e4e7ec;margin-top:14px;padding-top:12px}.type-sample b{font-size:20px}.type-sample p{margin:6px 0 0;color:#475467;font-size:14px}
    .mock-card{display:flex;gap:12px;align-items:center;padding:10px;border:1px solid #eaecf0;border-radius:10px;margin-bottom:8px}.mock-icon{width:42px;height:42px;border-radius:8px;color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700}.mock-card b{font-size:14px}.mock-card p{margin:2px 0 0;color:#667085;font-size:12px}
    .kpi-row{display:flex;gap:12px}.kpi{flex:1;background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:12px 14px}.kpi-label{color:#667085;font-size:12px}.kpi-value{font-size:22px;font-weight:700;color:${primary};margin:4px 0}.kpi-sub{color:#98a2b3;font-size:11px}
    .bar-row{display:flex;align-items:center;gap:10px;margin:9px 0;font-size:12px}.bar-row>span{width:120px;color:#344054;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar-row b{width:86px;text-align:right}.bar-track{flex:1;height:12px;background:#f2f4f7;border-radius:999px;overflow:hidden}.bar-fill{height:100%;border-radius:999px}
    table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #e4e7ec;padding:6px 8px;text-align:left}th{background:#eaf0ff;color:#1e3a8a}
    .big-list{padding-left:20px;margin:0;font-size:13px;line-height:1.9}.big-list li{margin:4px 0}
    .icon-grid{display:grid;grid-template-columns:repeat(6,1fr);gap:12px}.icon-tile{background:#f8fafc;border:1px solid #e4e7ec;border-radius:10px;padding:12px;text-align:center;font-size:12px}.icon-tile b{display:block;margin-top:8px}.icon-tile span{color:#98a2b3}.icon-box{width:54px;height:54px;margin:auto;border-radius:12px;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}
    .poster{height:100%;background:${primary};color:#fff;border-radius:20px;padding:48px;position:relative;overflow:hidden;display:flex;flex-direction:column}.poster-top{font-size:14px;letter-spacing:2px;opacity:.9}.poster-circle{position:absolute;right:-120px;top:120px;width:460px;height:460px;border-radius:50%;background:${accent};opacity:.85}.poster h1{font-size:56px;margin:90px 0 12px;position:relative}.poster h2{font-size:30px;color:#fff;margin:0 0 30px;position:relative}.poster p{font-size:18px;position:relative}.poster-divider{width:120px;height:4px;background:#fff;margin:20px 0}.poster ul{position:relative;font-size:15px;line-height:2.2;padding-left:22px}.poster-bottom{margin-top:auto;font-size:13px;opacity:.85}
    .flow{display:flex;align-items:stretch;gap:6px;flex-wrap:nowrap}.flow-box{flex:1;border:2px solid;border-radius:12px;background:#f8fafc;padding:12px;display:flex;flex-direction:column;gap:6px}.flow-box span{font-size:11px;color:${primary};font-weight:700}.flow-box b{font-size:14px}.flow-box small{color:#667085;font-size:11px}.arrow{align-self:center;font-size:20px;color:${primary}}
    .scene{position:relative;flex:1;background:linear-gradient(180deg,#cfe6f5 0%,#eaf4fa 42%,#d9c7ad 42%,#cbb695 100%);border-radius:14px;overflow:hidden}.scene-sky{position:absolute;left:0;right:0;top:0;height:42%;background:radial-gradient(circle at 78% 22%,#fff 0%,transparent 26%)}.scene-building{position:absolute;bottom:42%;background:${primary};border-radius:6px 6px 0 0;opacity:.85}.scene-building.left{left:60px;width:230px;height:290px;background:#2c6e91}.scene-building.right{right:90px;width:300px;height:230px;background:#3a7ca5}.scene-floor{position:absolute;left:0;right:0;bottom:0;height:42%;background:linear-gradient(180deg,#d7c4a8,#bda789)}.scene-board{position:absolute;left:350px;top:150px;background:#fff;border-radius:12px;padding:20px 26px;box-shadow:0 12px 30px rgba(0,0,0,.18);width:480px}.scene-board b{display:block;font-size:22px}.scene-board span{display:block;color:#475467;font-size:13px;margin-top:4px}.scene-badge{display:inline-block;margin-top:12px;background:${accent};color:#fff;border-radius:999px;padding:4px 10px;font-size:11px}.scene-caption{position:absolute;left:24px;right:24px;bottom:24px;background:rgba(255,255,255,.94);border-radius:12px;padding:14px 18px}.scene-caption h2{margin:0;font-size:18px}.scene-caption p{margin:4px 0 10px;color:#475467;font-size:12px}
    .form-sheet{background:#fff;border:1px solid #d0d5dd;border-radius:12px;padding:22px}.form-sheet h2{font-size:20px}.form-notes{background:${soft};border-radius:8px;padding:10px 14px;margin:14px 0;font-size:13px}.sign-row{display:flex;justify-content:space-between;border-top:1px dashed #98a2b3;padding-top:18px;margin-top:18px;font-size:13px}
    .app-shell{display:flex;flex:1;gap:0;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e4e7ec}.app-shell aside{width:210px;background:#f8fafc;border-right:1px solid #e4e7ec;padding:18px}.app-shell .logo{font-weight:700;font-size:16px;margin-bottom:20px;color:${primary}}.app-shell .nav{padding:9px 12px;border-radius:8px;font-size:13px;color:#475467;margin-bottom:4px}.app-shell .nav.active{background:#eaf0ff;color:${primary};font-weight:700}.app-shell main{flex:1;padding:18px 22px}.app-top{display:flex;justify-content:space-between;font-size:16px}.tabs{display:flex;gap:16px;margin:14px 0 8px;font-size:13px;border-bottom:1px solid #e4e7ec}.tabs span{padding-bottom:8px;color:#667085}.tabs .active{color:${primary};border-bottom:2px solid ${primary};font-weight:700}.toolbar{display:flex;gap:10px;font-size:11px;color:#667085;margin:8px 0}.toolbar span{background:#f8fafc;border:1px solid #e4e7ec;border-radius:6px;padding:5px 9px}.preview-pane{margin-top:14px;background:${soft};border-radius:10px;padding:14px}.preview-pane h3{margin:0 0 6px;font-size:15px}.preview-pane p{margin:0 0 10px;font-size:12px;color:#475467}.preview-pane .kpi-value{font-size:17px}
  </style></head><body>${visualBody(spec)}</body></html>`;
  await page.setContent(html, { waitUntil: "load" });
  const buffer = await page.screenshot({ type: format === "jpeg" ? "jpeg" : "png", ...(format === "jpeg" ? { quality: 90 } : {}) });
  await page.close();
  return buffer;
}

/** 按扩展名生成同格式、按文件名定制实质内容的合成字节。 */
export async function makeDemoFileBytes(name, source) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "pdf") return makePdf(name, source);
  if (extension === "docx") return makeDocx(name, source);
  if (extension === "xlsx") return makeXlsx(name, source);
  if (extension === "pptx") return makePptx(name, source);
  if (extension === "eml") return makeDemoEml(name, source);
  if (extension === "msg") return makeDemoMsg(name, source);
  if (extension === "md") return makeMarkdown(name, source);
  if (extension === "csv") return makeCsv(name, source);
  if (extension === "html") return makeHtml(name, source);
  if (extension === "png" || extension === "jpeg") return makeVisualImage(name, source, extension);
  throw new Error(`暂不支持的格式：${name}`);
}
