#!/usr/bin/env node
/**
 * 为项目「来源 / 产物」与任务对话产物卡片的 Mock 条目生成同格式的真实合成字节。
 *
 * 覆盖范围（文件名与顺序完全沿用既有 Mock 数据，不增删、不改名）：
 * ・src/app/components/project-demo-seeds.ts 的来源 / 产物补充样例（各 25 条）；
 * ・来源文件夹内的两个子文件；
 * ・src/app/components/attachment-picker.tsx 的 EXAMPLE_FILES（来源 / 产物各 5 条）；
 * ・自动化演示产物「本周经营复盘.xlsx」。
 *
 * 生成方式复用 scripts/demo-file-generators.mjs（确定性时间戳，重新生成无 diff），
 * 每份文件按文件名与业务场景填充完整正文、表格、多页幻灯片或视觉素材。
 * 目录写入 public/assets/project-demo-files/，并同步生成
 * src/app/components/project-demo-file-catalog.ts（文件 id → slug / 真实字节数 / MIME）。
 *
 * 跑法：node scripts/generate-project-demo-files.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MIME, closeVisualBrowser, makeDemoFileBytes } from "./demo-file-generators.mjs";
import { projectDemoEntries as entries } from "./demo-file-entries.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public/assets/project-demo-files");
mkdirSync(outDir, { recursive: true });

const catalog = [];
try {
  for (const [index, entry] of entries.entries()) {
    const extension = entry.name.split(".").pop()?.toLowerCase() ?? "";
    const slug = `project-demo-${String(index + 1).padStart(2, "0")}.${extension}`;
    const bytes = await makeDemoFileBytes(entry.name, entry.source);
    writeFileSync(path.join(outDir, slug), bytes);
    catalog.push({ id: entry.id, name: entry.name, slug, bytes: bytes.length, mime: MIME[extension] });
  }
} finally {
  await closeVisualBrowser();
}

const catalogLines = [
  "// 由 scripts/generate-project-demo-files.mjs 生成，请勿手改。",
  "// 每个 id 对应 public/assets/project-demo-files/ 下的一份真实同格式合成文件；",
  "// bytes 是磁盘上的真实字节数，项目来源/产物的 size 直接取这里，保证显示大小与内容一致。",
  "",
  "export const PROJECT_DEMO_FILE_ASSET_PREFIX = \"/assets/project-demo-files/\";",
  "",
  "export type ProjectDemoFileAsset = { slug: string; bytes: number; mime: string };",
  "",
  "export const PROJECT_DEMO_FILE_ASSETS: Record<string, ProjectDemoFileAsset> = {",
  ...catalog.map(item => `  ${JSON.stringify(item.id)}: { slug: ${JSON.stringify(item.slug)}, bytes: ${item.bytes}, mime: ${JSON.stringify(item.mime)} },`),
  "};",
  "",
  "/** 只认演示模式静态合成资源路径，真实模式的文件 URL 一律不命中。 */",
  "export function isProjectDemoFileAssetUrl(url: string | undefined): boolean {",
  "  return Boolean(url && url.startsWith(PROJECT_DEMO_FILE_ASSET_PREFIX));",
  "}",
  "",
  "/** 按演示条目 id（ProjectFile.id 或 TaskArtifact.id）取真实同格式字节的路径。 */",
  "export function projectDemoAssetUrl(id: string): string | null {",
  "  const asset = PROJECT_DEMO_FILE_ASSETS[id];",
  "  return asset ? `${PROJECT_DEMO_FILE_ASSET_PREFIX}${asset.slug}` : null;",
  "}",
  "",
];
writeFileSync(path.join(root, "src/app/components/project-demo-file-catalog.ts"), catalogLines.join("\n"));
console.log(`生成 ${catalog.length} 个合成文件，合计 ${catalog.reduce((sum, item) => sum + item.bytes, 0)} 字节。`);
