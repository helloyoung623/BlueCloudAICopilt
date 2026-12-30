// 演示 Mock 文件的一致性单测：
// ・项目「来源 / 产物」与任务产物卡片的每份静态文件都是对应格式的真实合成字节；
// ・目录里的字节数等于磁盘大小，界面展示的大小与真实内容一致；
// ・图标、文件名后缀、副标题格式标注三者指向同一种格式。

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import JSZip from "jszip";
import {
  PROJECT_DEMO_FILE_ASSETS,
  PROJECT_DEMO_FILE_ASSET_PREFIX,
  isProjectDemoFileAssetUrl,
  projectDemoAssetUrl,
} from "./project-demo-file-catalog.ts";
import { EXTRA_ARTIFACT_SEEDS, EXTRA_SOURCE_SEEDS } from "./project-demo-seeds.ts";
import { getAttachmentIcon, getAttachmentIconName } from "./attachment-file-icon.ts";
import { artifactExtension, buildDemoLibrarySources } from "./library-locate.ts";
import { exampleFileSeeds, libraryFileId } from "./library-example-seeds.ts";
import { demoFileArtifact, demoFileById } from "../preview/demo-files.ts";
import { formatFileSize } from "./file-size.ts";
import { demoRunArtifacts } from "../automation/demo-results.ts";

const require = createRequire(import.meta.url);
const assetsDir = fileURLToPath(new URL("../../../public/assets/project-demo-files/", import.meta.url));
const extOf = name => name.split(".").pop().toLowerCase();

const EXPECTED_SUBTITLE = {
  pdf: "PDF", docx: "Word", xlsx: "Excel", pptx: "PPT",
  eml: "EML", msg: "MSG", html: "HTML", md: "Markdown", png: "PNG", jpeg: "JPEG",
};
const ICON_CATEGORY = {
  doc: "file-type-doc.svg", table: "file-type-table.svg", slide: "file-type-slide.svg",
  pdf: "18532.svg", code: "file-type-code.svg", image: "file-type-image.svg",
  email: "file-type-email.svg", other: "file-type-other.svg",
};

function signature(bytes, extension) {
  if (extension === "png") return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "png" : "unknown";
  if (extension === "jpeg") return bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "jpeg" : "unknown";
  if (extension === "pdf") return bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? "pdf" : "unknown";
  if (extension === "msg") return bytes.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1" ? "msg" : "unknown";
  if (extension === "eml") {
    const text = bytes.subarray(0, 512).toString("latin1");
    return text.startsWith("From: ") && text.includes("MIME-Version:") ? "eml" : "unknown";
  }
  if (["docx", "xlsx", "pptx"].includes(extension)) return bytes.subarray(0, 2).toString("latin1") === "PK" ? "zip" : "unknown";
  const text = bytes.toString("utf8");
  if (extension === "csv") return text.startsWith("\ufeff\"") && text.includes('"指标","本期","目标","环比"') ? "csv" : "unknown";
  if (extension === "md") return text.startsWith(`# `) && text.includes("## 一、文件说明与摘要") && text.includes("## 六、结论与后续行动") ? "md" : "unknown";
  if (extension === "html") return text.startsWith("<!doctype html>") && text.includes("<table>") && text.includes("<h2>") ? "html" : "unknown";
  return "unknown";
}

test("目录里的每份合成文件都是对应格式的真实字节，字节数与目录一致", () => {
  for (const [id, asset] of Object.entries(PROJECT_DEMO_FILE_ASSETS)) {
    const bytes = readFileSync(join(assetsDir, asset.slug));
    assert.equal(bytes.length, asset.bytes, `${id} 的字节数与目录不一致`);
    assert.equal(projectDemoAssetUrl(id), `${PROJECT_DEMO_FILE_ASSET_PREFIX}${asset.slug}`);
    assert.equal(isProjectDemoFileAssetUrl(projectDemoAssetUrl(id)), true);
    const extension = extOf(asset.slug);
    const expected = ["docx", "xlsx", "pptx"].includes(extension) ? "zip" : extension;
    assert.equal(signature(bytes, extension), expected, `${id} 的真实格式与后缀不符`);
  }
  assert.equal(isProjectDemoFileAssetUrl("/assets/attachment-example.jpeg"), false, "旧占位路径不应被认作合成资源");
  assert.equal(isProjectDemoFileAssetUrl(undefined), false);
});

test("Office 合成文件含真正的正文 / 工作簿 / 幻灯片部件", async () => {
  for (const asset of Object.values(PROJECT_DEMO_FILE_ASSETS)) {
    const extension = extOf(asset.slug);
    if (!["docx", "xlsx", "pptx"].includes(extension)) continue;
    const zip = await JSZip.loadAsync(readFileSync(join(assetsDir, asset.slug)));
    const parts = Object.keys(zip.files);
    const main = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" }[extension];
    assert.ok(parts.includes(main), `${asset.slug} 缺少 ${main}`);
    assert.ok(parts.includes("[Content_Types].xml"), `${asset.slug} 缺少内容类型`);
  }
});

test("项目来源与产物的文件名后缀、图标与真实字节格式全部一致", () => {
  const names = [
    ...EXTRA_SOURCE_SEEDS.map(([name]) => name),
    ...EXTRA_ARTIFACT_SEEDS.map(([name]) => name),
    "星河项目方案.docx", "季度经营数据.xlsx", "项目现场照片.jpeg",
  ];
  const catalogByExt = new Map(Object.values(PROJECT_DEMO_FILE_ASSETS).map(asset => [extOf(asset.slug), asset]));
  for (const name of names) {
    const extension = extOf(name);
    assert.ok(catalogByExt.has(extension), `${name} 没有对应格式的合成文件`);
    const icon = getAttachmentIcon(extension, 24);
    assert.ok(icon.startsWith("/assets/"), `${name} 缺少图标`);
    assert.match(icon, /\.(svg|png)$/);
  }
  // 关键映射核对：表格/演示/文档/PDF/图片/邮件分别对应各自图标
  assert.equal(getAttachmentIconName("xlsx", 24), "file-type-table");
  assert.equal(getAttachmentIconName("pptx", 24), "file-type-slide");
  assert.equal(getAttachmentIconName("docx", 24), "file-type-doc");
  assert.equal(getAttachmentIconName("pdf", 24), "18532");
  assert.equal(getAttachmentIconName("png", 24), "file-type-image");
  assert.equal(getAttachmentIconName("jpeg", 24), "file-type-image");
  assert.equal(getAttachmentIconName("eml", 24), "file-type-email");
  assert.equal(getAttachmentIconName("html", 24), "file-type-code");
  assert.equal(ICON_CATEGORY.image, "file-type-image.svg");
});

test("任务对话产物卡片：后缀、图标、副标题格式标注与真实大小一致", () => {
  const files = exampleFileSeeds.map(([name, source, daysAgo, legacySize]) => ({
    id: libraryFileId(name), name, source, daysAgo, legacySize,
    size: formatFileSize(demoFileById(libraryFileId(name)).bytes),
  }));
  const seed = buildDemoLibrarySources(files);
  const artifacts = seed.conversations.flatMap(item => item.messages.flatMap(message => message.artifacts ?? []));
  assert.equal(artifacts.length, exampleFileSeeds.length);
  for (const artifact of artifacts) {
    const file = demoFileById(artifact.id.slice("demo-lib-file-".length));
    assert.ok(file, `${artifact.name} 不在真实字节目录里`);
    const extension = extOf(artifact.name);
    assert.equal(artifactExtension(artifact.name), artifact.extension, `${artifact.name} 的 extension 与后缀不符`);
    assert.equal(EXPECTED_SUBTITLE[artifact.extension], extension === "docx" ? "Word" : extension === "xlsx" ? "Excel" : extension === "pptx" ? "PPT" : extension === "md" ? "Markdown" : extension.toUpperCase(), `${artifact.name} 的副标题格式标注与后缀不符`);
    assert.equal(artifact.size, formatFileSize(file.bytes), `${artifact.name} 的卡片大小与真实文件不符`);
    const iconName = getAttachmentIconName(artifact.extension, 32);
    assert.equal(iconName, { pdf: "attachment-pdf", docx: "attachment-word", xlsx: "attachment-excel", pptx: "fe2e1", eml: "attachment-email", msg: "attachment-email", png: "file-type-image" }[artifact.extension], `${artifact.name} 的卡片图标与后缀不符`);
    assert.equal(demoFileArtifact(artifact.id.slice("demo-lib-file-".length)).size, artifact.size);
  }
});

test("自动化演示产物卡片的大小与真实合成字节一致", () => {
  const [artifact] = demoRunArtifacts("demo-automation-2", "23:09");
  assert.ok(artifact);
  assert.equal(artifact.name, "本周经营复盘.xlsx");
  assert.equal(artifact.extension, "xlsx");
  assert.equal(artifact.size, formatFileSize(PROJECT_DEMO_FILE_ASSETS[artifact.id].bytes));
});
