#!/usr/bin/env node
/**
 * 为演示模式「原有的示例文件」生成真实、可解析、内容完整的同格式字节。
 *
 * 范围严格限定在 #256 已上线的原始名单（src/app/components/library-example-seeds.ts）：
 * 文件名、顺序、来源任务都不变，只是把原来只有名字的占位文件换成有正文、章节、
 * 表格、多页幻灯片、图片素材或邮件正文的 PDF / DOCX / XLSX / PPTX / PNG / EML / MSG。
 * 资料库那一行与来源任务里的产物卡片读的是同一份字节（同一个 artifact id → 同一个文件库键）。
 *
 * 生成方式复用 scripts/demo-file-generators.mjs（确定性时间戳，重新生成无 diff）。
 * 跑法：node scripts/generate-demo-files.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MIME, closeVisualBrowser, makeDemoFileBytes } from "./demo-file-generators.mjs";
import { demoLibraryEntries } from "./demo-file-entries.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public/assets/demo-files");
mkdirSync(outDir, { recursive: true });

const catalog = [];
const startAt = process.argv.includes("--bundles-only") ? 32 : 0;
try {
  for (const [index, { name, source }] of demoLibraryEntries.entries()) {
    if (index < startAt) continue;
    const extension = name.split(".").pop()?.toLowerCase() ?? "";
    const slug = `demo-file-${String(index + 1).padStart(2, "0")}.${extension}`;
    const bytes = await makeDemoFileBytes(name, source);
    writeFileSync(path.join(outDir, slug), bytes);
    catalog.push({ name, slug, bytes: bytes.length, mime: MIME[extension] });
  }
} finally {
  await closeVisualBrowser();
}

console.log("目录（贴进 src/app/preview/demo-files.ts）：");
for (const entry of catalog) {
  console.log(`  { name: ${JSON.stringify(entry.name)}, slug: ${JSON.stringify(entry.slug)}, bytes: ${entry.bytes}, mime: ${JSON.stringify(entry.mime)} },`);
}
console.log(`共 ${catalog.length} 个文件，合计 ${catalog.reduce((sum, entry) => sum + entry.bytes, 0)} 字节。`);
