#!/usr/bin/env node
/**
 * 为演示模式「原有的示例文件」生成真实、可解析的同格式字节。
 *
 * 范围严格限定在 #256 已上线的原始名单（src/app/components/library-example-seeds.ts）：
 * 文件名、顺序、来源任务都不变，只是把原来只有名字的占位文件换成真的 PDF / DOCX /
 * XLSX / PPTX / PNG 字节。资料库那一行与来源任务里的产物卡片读的是同一份字节
 * （同一个 artifact id → 同一个文件库键），不会各造一个文件。
 *
 * 生成方式复用已验收的实现：
 * ・PDF：pdfkit + 仓库自带中文字体（与线上调研报告 PDF 同一套字体）；
 * ・Word：docx 包（与 server/report-file.mjs 同一套渲染依赖）；
 * ・PPTX / XLSX：JSZip 写最小 OOXML（与 PR #256 测试里的 office() 同构）；
 * ・PNG：node:zlib 写真实 PNG（IHDR / IDAT / IEND + CRC32）。
 *
 * 产物是确定性的：固定时间戳 + 固定内容，同样输入永远得到同样字节。
 * 跑法：node scripts/generate-demo-files.mjs
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import PDFDocument from "pdfkit";
import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import { resolveReportFontPath } from "../server/report-file.mjs";
import { exampleFileSeeds } from "../src/app/components/library-example-seeds.ts";
// 邮件夹具直接复用 PR #256 已验收的实现（tests/browser/support/email-fixtures.mjs）：
// 确定性、无真实个人内容的 RFC 5322 EML 与 MS-CFB（Outlook MSG）字节。
import { makeMsg, makeTwoAttachmentEml } from "../tests/browser/support/email-fixtures.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public/assets/demo-files");
mkdirSync(outDir, { recursive: true });

// 固定时间戳：让 PDF / OOXML 的产物可复现（重新生成不会产生无意义的 diff）。
const FIXED_DATE = new Date("2026-01-01T00:00:00Z");
const ZIP_DATE = new Date("2026-01-01T00:00:00Z");

const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
};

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

/** 画一张 RGB 真图：竖向渐变 + 色带 + 方块，颜色都能压得很小。 */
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

// 每张图一张「设计稿」的观感：不同尺寸对应不同宽高比，配色按文件区分。
const PNG_STYLE = {
  "设计参考.png": { width: 1600, height: 900, top: [236, 242, 255], bottom: [30, 99, 245], stripeColor: [255, 255, 255], stripe: 0.78, marker: [255, 138, 76] },
  "用户调研.png": { width: 1200, height: 1200, top: [242, 252, 245], bottom: [32, 143, 90], stripeColor: [255, 255, 255], stripe: 0.72, marker: [255, 214, 102] },
  "界面截图.png": { width: 1440, height: 900, top: [246, 247, 249], bottom: [24, 24, 27], stripeColor: [255, 255, 255], stripe: 0.8, marker: [30, 99, 245] },
  "图标.png": { width: 512, height: 512, top: [255, 246, 235], bottom: [236, 122, 30], stripeColor: [255, 255, 255], stripe: 0.74, marker: [30, 99, 245] },
  "海报设计.png": { width: 900, height: 1350, top: [255, 240, 245], bottom: [190, 40, 90], stripeColor: [255, 255, 255], stripe: 0.76, marker: [255, 196, 74] },
  "流程图.png": { width: 1400, height: 1000, top: [238, 250, 250], bottom: [15, 118, 110], stripeColor: [255, 255, 255], stripe: 0.82, marker: [30, 99, 245] },
};

// ── PDF：pdfkit + 仓库中文字体，多页 ────────────────────────────────────────
async function makePdf(name, source) {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 64, bottom: 64, left: 64, right: 64 },
    info: { Title: name, Author: "BlueCloud", Subject: `演示模式示例文件 · 来源：${source}`, Creator: "BlueCloud", Producer: "BlueCloud", CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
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
    { heading: "一、结论摘要", lines: ["本文件是演示模式里的真实 PDF 预览样例，字节由 pdfkit 生成。", `来源任务：${source}。`, "共三页，可直接在右侧预览区翻页查看。"] },
    { heading: "二、关键数据", lines: ["华东区：营收 4,680 万元，环比 +9.1%。", "华南区：营收 3,920 万元，环比 +4.2%。", "华北区：营收 3,140 万元，环比 -2.6%。"] },
    { heading: "三、下一步", lines: ["补齐缺失区域明细后重新出图。", "与业务方确认统计口径后归档。"] },
  ];
  pages.forEach((page, index) => {
    if (index > 0) doc.addPage();
    doc.fontSize(18).fillColor("#111111").text(name, { width, align: "center" });
    doc.moveDown(0.3);
    doc.fontSize(9).fillColor("#666666").text(`演示模式示例文件 · 来源：${source} · 合成数据`, { width, align: "center" });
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
async function makeDocx(name, source) {
  const doc = new Document({
    creator: "BlueCloud",
    title: name,
    description: `演示模式示例文件 · 来源：${source}`,
    created: FIXED_DATE,
    modified: FIXED_DATE,
    styles: { default: { document: { run: { font: { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "宋体" }, size: 22 } } } },
    sections: [{
      properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
      children: [
        new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, children: [new TextRun({ text: name, bold: true })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `演示模式示例文件 · 来源：${source} · 合成数据`, size: 18, color: "666666" })] }),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("一、背景与目标")] }),
        new Paragraph("本文档用于演示 Word 文件的真实预览效果，内容全部为合成数据。"),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("二、交付内容")] }),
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
  // docx 包自己写的时间戳是当前时间，重新按固定时间戳打包，保证产物可复现。
  return repackDeterministic(await Packer.toBuffer(doc));
}

// ── PPTX / XLSX：最小 OOXML ─────────────────────────────────────────────────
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

/**
 * ZIP 的目录条目也要固定时间戳。
 * JSZip 给自动创建的目录写的是「当前时间」，于是同样的输入每次生成的字节都不一样；
 * 这里把目录条目也显式建出来并写死时间，产物才真正可复现。
 */
function zipDirs(zip, dirs) {
  for (const dir of dirs) zip.file(dir, null, { dir: true, date: ZIP_DATE, createFolders: false });
}

/**
 * 把第三方包生成的 ZIP 重新按固定时间戳打包（docx 包自己写的时间戳是当前时间）。
 * 目录条目按层级从浅到深补齐，避免 JSZip 自动创建父目录时又写上当前时间。
 */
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
    // 核心属性里的创建 / 修改时间由第三方包写当前时间，这里换成固定时间。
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

async function makePptx(name, source) {
  const zip = new JSZip();
  const slides = [
    { title: name, body: `演示模式示例文件 · 来源：${source}`, color: "1E63F5" },
    { title: "第一阶段：需求梳理", body: "梳理业务场景与验收口径", color: "4B99FF" },
    { title: "第二阶段：方案交付", body: "输出方案文档与路线图", color: "1E63F5" },
  ];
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
    const shape = (id, shapeName, text, y, height, size, bold) => `<p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${shapeName}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="600000" y="${y}"/><a:ext cx="7900000" cy="${height}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        ${id === 2 ? `<a:solidFill><a:srgbClr val="${slide.color}"/></a:solidFill>` : ""}
      </p:spPr>
      <p:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="l"/>
        <a:r><a:rPr lang="zh-CN" sz="${size}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${id === 2 ? "FFFFFF" : "181818"}"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r>
      </a:p></p:txBody>
    </p:sp>`;
    zipFile(zip, `ppt/slides/slide${index + 1}.xml`, `<p:sld xmlns:p="${OOXML}presentationml/2006/main" xmlns:a="${OOXML}drawingml/2006/main">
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

async function makeXlsx(name, source) {
  const zip = new JSZip();
  const sheets = [
    { name: "概览", rows: [["项目", "数值"], ["文件名称", name], ["来源任务", source], ["生成方式", "合成数据"]] },
    { name: "明细", rows: [["区域", "营收(万元)", "环比"], ["华东", 4680, "9.1%"], ["华南", 3920, "4.2%"], ["华北", 3140, "-2.6%"]] },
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
  zipDirs(zip, ["_rels/", "xl/", "xl/_rels/", "xl/worksheets/"]);
  zipFile(zip, "_rels/.rels", relationships([["officeDocument", "xl/workbook.xml"]]));
  // 工作簿关系里要带上 sharedStrings / styles：解析器按关系找这两个部件，缺了就读不到单元格数据。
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
    <sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>
  </workbook>`);
  zipFile(zip, "xl/styles.xml", `<styleSheet xmlns="${OOXML}spreadsheetml/2006/main">
    <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
    <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
    <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
  </styleSheet>`);
  // 先写工作表（写单元格时才会把文本收进共享字符串表），再写 sharedStrings：
  // 顺序反了的话共享字符串表是空的，解析器读不到单元格内容。
  sheets.forEach((sheet, index) => {
    const rows = sheet.rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => cellXml(rowIndex + 1, columnIndex, value)).join("")}</row>`).join("");
    zipFile(zip, `xl/worksheets/sheet${index + 1}.xml`, `<worksheet xmlns="${OOXML}spreadsheetml/2006/main"><dimension ref="A1:B${sheet.rows.length}"/><sheetData>${rows}</sheetData></worksheet>`);
  });
  zipFile(zip, "xl/sharedStrings.xml", `<sst xmlns="${OOXML}spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map(value => `<si><t xml:space="preserve">${value}</t></si>`).join("")}</sst>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function makeFile(name, source) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "pdf") return makePdf(name, source);
  if (extension === "docx") return makeDocx(name, source);
  if (extension === "xlsx") return makeXlsx(name, source);
  if (extension === "pptx") return makePptx(name, source);
  if (extension === "png") {
    const style = PNG_STYLE[name];
    if (!style) throw new Error(`没有为 ${name} 准备图片样式`);
    return makePng(style.width, style.height, style);
  }
  // 邮件：正文 + 真实附件（EML）与 Outlook MSG，与 #256 预览回归用的是同一份字节。
  if (extension === "eml") return makeTwoAttachmentEml();
  if (extension === "msg") return makeMsg();
  throw new Error(`暂不支持的格式：${name}`);
}

const catalog = [];
for (const [index, [name, source]] of exampleFileSeeds.entries()) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  const slug = `demo-file-${String(index + 1).padStart(2, "0")}.${extension}`;
  const bytes = await makeFile(name, source);
  writeFileSync(path.join(outDir, slug), bytes);
  catalog.push({ name, slug, bytes: bytes.length, mime: MIME[extension] });
}

console.log("目录（贴进 src/app/preview/demo-files.ts）：");
for (const entry of catalog) {
  console.log(`  { name: ${JSON.stringify(entry.name)}, slug: ${JSON.stringify(entry.slug)}, bytes: ${entry.bytes}, mime: ${JSON.stringify(entry.mime)} },`);
}
console.log(`共 ${catalog.length} 个文件，合计 ${catalog.reduce((sum, entry) => sum + entry.bytes, 0)} 字节。`);
