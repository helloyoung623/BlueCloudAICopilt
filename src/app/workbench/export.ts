/**
 * 工作台导出：资料库工作台行「下载」用。
 * doc 路径导出为 Markdown，spec 路径导出为 JSON 结构，均为纯文本，不依赖后端。
 */
import type { WorkbenchDoc, WorkbenchModule } from "../chat/types";
import type { PageSpec } from "./spec";

function moduleToMarkdown(module: WorkbenchModule): string[] {
  const lines: string[] = [`## ${module.title}`];
  if (module.source) lines.push(`> 数据来源：${module.source}`);
  const metrics = (module.metrics ?? []).filter(metric => metric.value !== undefined && metric.value !== "");
  for (const metric of metrics) {
    lines.push(`- **${metric.label}**：${metric.value}${metric.note ? `（${metric.note}）` : ""}`);
  }
  for (const item of module.items ?? []) lines.push(`- ${item}`);
  for (const block of module.blocks ?? []) {
    if (block.type === "fields") {
      for (const item of block.items) lines.push(`- ${item}`);
    } else if (block.type === "table") {
      lines.push("");
      lines.push(`| ${block.columns.join(" | ")} |`);
      lines.push(`| ${block.columns.map(() => "---").join(" | ")} |`);
      for (const row of block.rows) lines.push(`| ${row.join(" | ")} |`);
      lines.push("");
    } else if (block.type === "list") {
      for (const entry of block.entries) {
        lines.push(`- ${entry.title}${entry.meta ? `：${entry.meta}` : ""}`);
      }
    } else if (block.type === "progress") {
      for (const bar of block.bars) lines.push(`- ${bar.label}：${bar.value}%`);
    } else if (block.type === "timeline") {
      for (const event of block.events) {
        lines.push(`- ${event.time} ${event.title}${event.detail ? `：${event.detail}` : ""}`);
      }
    }
  }
  lines.push("");
  return lines;
}

export function workbenchDocToMarkdown(doc: WorkbenchDoc): string {
  const lines: string[] = [`# ${doc.name}`, ""];
  if (doc.purpose) lines.push(doc.purpose, "");
  for (const module of doc.modules) lines.push(...moduleToMarkdown(module));
  return lines.join("\n").trimEnd() + "\n";
}

export function workbenchSpecToJson(spec: PageSpec): string {
  return JSON.stringify(spec, null, 2) + "\n";
}

/** 把文本内容作为文件下载到本地（浏览器环境）。 */
export function triggerTextDownload(filename: string, content: string, mime: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 导出文件名：去掉路径分隔符等非法字符，避免下载时被浏览器截断。 */
export function workbenchDownloadFilename(title: string, extension: string): string {
  const safe = title.replace(/[\\/:*?"<>|]/g, "_").trim() || "工作台";
  return `${safe}.${extension}`;
}
