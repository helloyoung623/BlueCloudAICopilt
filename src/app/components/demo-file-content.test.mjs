// 演示 Mock 文件内容实质性与「按文件名对应」校验。
// 覆盖资料库 32 份 + 项目来源/产物与任务产物 63 份：
// ・禁止空白文档、纯标题、旧占位文案；
// ・每种格式必须含与其类型相符的实质内容（段落/表格/多工作表/多页/图片尺寸/邮件正文）。

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { DEMO_FILES } from "../preview/demo-files.ts";
import { PROJECT_DEMO_FILE_ASSETS } from "./project-demo-file-catalog.ts";
import { demoLibraryEntries, projectDemoEntries } from "../../../scripts/demo-file-entries.mjs";
import { getContentSpec } from "../../../scripts/demo-file-content.mjs";

const rootDir = fileURLToPath(new URL("../../../", import.meta.url));
const demoDir = join(rootDir, "public/assets/demo-files");
const projectDir = join(rootDir, "public/assets/project-demo-files");
const extOf = name => name.split(".").pop().toLowerCase();
const PLACEHOLDERS = [
  "Example project plan",
  "Example delivery notes",
  "Example project files",
  "Synthetic EML preview",
  "Synthetic MSG preview",
  "演示模式示例文件 · 来源",
  "这份文档是真实可解析的 Markdown",
];

function pngSize(bytes) {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function assertRichContent(name, bytes, extension) {
  const text = bytes.toString("utf8");
  for (const placeholder of PLACEHOLDERS) {
    assert.ok(!text.includes(placeholder), `${name} 仍含占位文案：${placeholder}`);
  }
  if (extension === "pdf") {
    assert.ok(bytes.length > 20_000, `${name} 的 PDF 内容过少`);
    const pageCount = (text.match(/\/Type\s*\/Page\b/g) ?? []).length;
    assert.ok(pageCount >= 3, `${name} 只有 ${pageCount} 页，正文不足`);
    return;
  }
  if (["docx", "xlsx", "pptx"].includes(extension)) {
    const zip = await JSZip.loadAsync(bytes);
    if (extension === "docx") {
      const document = await zip.file("word/document.xml").async("string");
      assert.ok((document.match(/<w:t[\s>]/g) ?? []).length >= 40, `${name} 的 Word 正文文本节点不足`);
      assert.ok((document.match(/<w:tbl>/g) ?? []).length >= 5, `${name} 的 Word 表格不足`);
      assert.ok(document.includes("一、文件说明与摘要") && document.includes("六、结论与后续行动"), `${name} 缺少完整章节`);
    }
    if (extension === "xlsx") {
      const shared = await zip.file("xl/sharedStrings.xml").async("string");
      assert.ok((shared.match(/<si>/g) ?? []).length >= 35, `${name} 的共享字符串过少，明细不足`);
      const sheets = Object.keys(zip.files).filter(path => /^xl\/worksheets\/sheet\d+\.xml$/.test(path));
      assert.ok(sheets.length >= 4, `${name} 的工作表不足`);
      const detail = await zip.file("xl/worksheets/sheet2.xml").async("string");
      assert.ok((detail.match(/<row /g) ?? []).length >= 5, `${name} 的明细表行数不足`);
    }
    if (extension === "pptx") {
      const slides = Object.keys(zip.files).filter(path => /^ppt\/slides\/slide\d+\.xml$/.test(path));
      assert.equal(slides.length, 6, `${name} 的幻灯片页数不足`);
      for (const slide of slides) {
        const xml = await zip.file(slide).async("string");
        assert.ok((xml.match(/<a:t>/g) ?? []).length >= 4, `${name} 的 ${slide} 内容过少`);
      }
    }
    return;
  }
  if (extension === "png" || extension === "jpeg") {
    assert.ok(bytes.length > 15_000, `${name} 图片内容过少`);
    if (extension === "png") {
      const { width, height } = pngSize(bytes);
      assert.ok(width >= 900 && height >= 700, `${name} 图片尺寸过小：${width}x${height}`);
    }
    return;
  }
  if (extension === "eml") {
    assert.ok(text.includes("Subject:") && text.includes("Content-Type: multipart/mixed"), `${name} 缺少邮件结构`);
    assert.ok(text.includes("关键指标与明细如下") && text.includes("待办与责任分工"), `${name} 邮件正文不足`);
    return;
  }
  if (extension === "msg") {
    assert.ok(bytes.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1", `${name} 不是有效 MSG`);
    const utf16 = Buffer.from(bytes.toString("latin1"), "latin1").toString("utf16le");
    assert.ok(utf16.includes("关键指标与明细如下") && utf16.includes("待办与责任分工"), `${name} 邮件正文不足`);
    return;
  }
  if (extension === "md") {
    assert.ok(bytes.length >= 1200, `${name} 的 Markdown 内容过少`);
    for (const heading of ["## 一、文件说明与摘要", "## 二、关键指标与当前状态", "## 三、业务明细与执行记录", "## 六、结论与后续行动"]) {
      assert.ok(text.includes(heading), `${name} 缺少章节：${heading}`);
    }
    assert.ok((text.match(/^\| /gm) ?? []).length >= 12, `${name} 的 Markdown 表格不足`);
    return;
  }
  if (extension === "csv") {
    assert.ok(bytes.length >= 800, `${name} 的 CSV 内容过少`);
    assert.ok(text.includes('"指标","本期","目标","环比"') && text.includes('"后续行动","责任人","截止时间"'), `${name} 缺少指标与行动明细`);
    assert.ok((text.match(/\r\n/g) ?? []).length >= 15, `${name} 的 CSV 行数不足`);
    return;
  }
  if (extension === "html") {
    assert.ok(bytes.length >= 2000, `${name} 的 HTML 内容过少`);
    assert.ok((text.match(/<h2>/g) ?? []).length >= 6 && (text.match(/<tr>/g) ?? []).length >= 15, `${name} 的 HTML 章节或表格不足`);
    return;
  }
  throw new Error(`未覆盖的格式：${extension}`);
}

test("资料库原有 32 份示例文件都有按文件名对应的实质内容", async () => {
  for (const file of DEMO_FILES) {
    const bytes = readFileSync(join(demoDir, file.slug));
    assert.equal(bytes.length, file.bytes);
    await assertRichContent(file.name, bytes, extOf(file.slug));
  }
});

test("项目来源/产物与任务产物 63 份合成文件都有按文件名对应的实质内容", async () => {
  const catalog = Object.values(PROJECT_DEMO_FILE_ASSETS);
  assert.equal(catalog.length, 63);
  for (const asset of catalog) {
    const bytes = readFileSync(join(projectDir, asset.slug));
    assert.equal(bytes.length, asset.bytes);
    await assertRichContent(asset.slug, bytes, extOf(asset.slug));
  }
});

async function visibleText(name, bytes, extension) {
  if (["md", "csv", "html", "eml"].includes(extension)) return bytes.toString("utf8");
  if (extension === "msg") return Buffer.from(bytes.toString("latin1"), "latin1").toString("utf16le");
  if (["docx", "xlsx", "pptx"].includes(extension)) {
    const zip = await JSZip.loadAsync(bytes);
    const parts = Object.keys(zip.files).filter(path => path.endsWith(".xml") && !path.includes("docProps"));
    const texts = await Promise.all(parts.map(path => zip.file(path).async("string")));
    return texts.join("\n").replace(/<[^>]+>/g, " ");
  }
  return "";
}

test("每份文件的正文都明确出现自身文件名与业务主题，不是通用模板", async () => {
  const cases = [
    ...demoLibraryEntries.map((entry, index) => ({ ...entry, slug: DEMO_FILES[index].slug, dir: demoDir })),
    ...projectDemoEntries.map((entry, index) => ({ ...entry, slug: Object.values(PROJECT_DEMO_FILE_ASSETS)[index].slug, dir: projectDir })),
  ];
  for (const entry of cases) {
    const bytes = readFileSync(join(entry.dir, entry.slug));
    const spec = getContentSpec(entry.name, entry.source);
    const extension = extOf(entry.slug);
    if (extension === "pdf") {
      // PDF 正文流经过压缩，核对间接元数据对象里的 UTF-16BE（含 BOM）标题。
      const raw = bytes.toString("latin1");
      const ref = raw.match(/\/Title (\d+) 0 R/);
      assert.ok(ref, `${entry.name} 缺少 PDF 标题元数据`);
      const obj = raw.match(new RegExp(`${ref[1]} 0 obj\\s*\\(([\\s\\S]*?)\\)`));
      assert.ok(obj, `${entry.name} 的 PDF 标题对象不完整`);
      const unescaped = obj[1].replace(/\\([bfnrt()\\])/g, (_, code) => ({ b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }[code] ?? code));
      const utf16beTitle = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(spec.title, "utf16le").swap16()]);
      assert.ok(Buffer.from(unescaped, "latin1").includes(utf16beTitle), `${entry.name} 的 PDF 标题与文件名不符`);
      continue;
    }
    if (extension === "png" || extension === "jpeg") continue;
    const text = await visibleText(entry.name, bytes, extension);
    assert.ok(text.includes(spec.title), `${entry.name} 的内容中没有出现自身文件名`);
    assert.ok(text.includes(spec.topic.label), `${entry.name} 的内容中没有出现业务主题`);
  }
});
