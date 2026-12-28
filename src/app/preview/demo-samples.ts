// 演示模式用的真实文件预览样例。
//
// 这些不是「写个文件名骗一张卡片」：public/assets/demo-samples/ 下是真的文件字节，
// 由 scripts/generate-demo-samples.mjs 生成（复用 PR #256 已验收的合成夹具与生成方式），
// 字节取回后登记进浏览器文件库（IndexedDB / 演示模式的内存表），
// 于是走的是应用里既有的「本机真实文件」读取路径：预览、翻页、附件预览、下载都拿到原始字节。
//
// 三条约定：
// ・只有演示模式会用；真实模式既不生成也不读取，绝不混进账号数据；
// ・样例 id 固定（demo-sample:<key>），刷新、切模式后仍然对得上，不会重复登记；
// ・字节按需取：某个入口真的要用到某个样例时才去取，取过一次就在会话内缓存。

import { putFileContent } from "../projects/file-content-store.ts";
import { formatFileSize } from "../components/file-size.ts";
import type { TaskArtifact, TaskArtifactExtension } from "../components/task-artifacts";

export type DemoSample = {
  /** 稳定标识：决定样例 id、文件库键与入口归属 */
  key: string;
  /** 展示名（含扩展名），也是预览里的文件名与下载名 */
  name: string;
  /** public/assets/demo-samples 下的文件名 */
  file: string;
  mime: string;
  /** 真实字节数 */
  bytes: number;
  extension: TaskArtifactExtension;
  /** 图片样例：用于多图组相册 */
  image?: boolean;
};

export const DEMO_SAMPLES: DemoSample[] = [
  { key: "image-single", name: "现场照片.png", file: "image-single.png", mime: "image/png", bytes: 5684, extension: "png", image: true },
  { key: "image-landscape", name: "团队合影-横图.png", file: "image-landscape.png", mime: "image/png", bytes: 5335, extension: "png", image: true },
  { key: "image-portrait", name: "人物特写-竖图.png", file: "image-portrait.png", mime: "image/png", bytes: 6062, extension: "png", image: true },
  { key: "image-wide", name: "发布会全景-宽幅.png", file: "image-wide.png", mime: "image/png", bytes: 5502, extension: "png", image: true },
  { key: "pdf-report", name: "季度经营分析报告.pdf", file: "pdf-report.pdf", mime: "application/pdf", bytes: 27297, extension: "pdf" },
  { key: "docx-plan", name: "项目方案.docx", file: "docx-plan.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: 10371, extension: "docx" },
  { key: "pptx-deck", name: "产品路线图.pptx", file: "pptx-deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes: 3531, extension: "pptx" },
  { key: "xlsx-budget", name: "预算明细表.xlsx", file: "xlsx-budget.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: 3386, extension: "xlsx" },
  { key: "md-notes", name: "会议纪要.md", file: "md-notes.md", mime: "text/markdown; charset=utf-8", bytes: 564, extension: "md" },
  { key: "eml-mail", name: "周报邮件（含附件）.eml", file: "eml-mail.eml", mime: "message/rfc822", bytes: 2456, extension: "eml" },
  { key: "eml-plain", name: "通知邮件（无附件）.eml", file: "eml-plain.eml", mime: "message/rfc822", bytes: 260, extension: "eml" },
  { key: "eml-two", name: "资料邮件（两个附件）.eml", file: "eml-two.eml", mime: "message/rfc822", bytes: 1698, extension: "eml" },
  { key: "msg-outlook", name: "Outlook 邮件.msg", file: "msg-outlook.msg", mime: "application/vnd.ms-outlook", bytes: 6656, extension: "msg" },
  { key: "damaged-pdf", name: "损坏的报告.pdf", file: "damaged-pdf.pdf", mime: "application/pdf", bytes: 82, extension: "pdf" },
  { key: "macro-xlsx", name: "含宏表格.xlsx", file: "macro-xlsx.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: 3526, extension: "xlsx" },
];

const byKey = new Map(DEMO_SAMPLES.map(sample => [sample.key, sample]));

export function demoSampleByKey(key: string): DemoSample | undefined {
  return byKey.get(key);
}

/** 样例在浏览器文件库里的键：固定不变，刷新后仍然对得上。 */
export function demoSampleId(key: string): string {
  return `demo-sample:${key}`;
}

/** 从产物 / 附件 id 反推样例 key：不是演示样例就返回 undefined。 */
export function demoSampleKeyFromId(id: string): string | undefined {
  return id.startsWith("demo-sample:") ? id.slice("demo-sample:".length) : undefined;
}

export function demoSampleAsset(sample: DemoSample): string {
  return `/assets/demo-samples/${sample.file}`;
}

/**
 * 样例对应的「本机真实文件」产物：字节登记在浏览器文件库里，
 * 预览与下载都走应用既有的本地文件读取路径（不是另开一套）。
 */
export function demoSampleArtifact(sample: DemoSample): TaskArtifact {
  return {
    id: demoSampleId(sample.key),
    name: sample.name,
    extension: sample.extension,
    size: formatFileSize(sample.bytes),
    source: "report",
  };
}

const pending = new Map<string, Promise<Blob | null>>();

/**
 * 取回样例的真实字节并登记进浏览器文件库。
 * 同一个样例在一个会话里只取一次；取失败返回 null，由调用方如实降级。
 */
export function loadDemoSampleBlob(sample: DemoSample): Promise<Blob | null> {
  const cached = pending.get(sample.key);
  if (cached) return cached;
  const request = (async () => {
    try {
      const response = await fetch(demoSampleAsset(sample));
      if (!response.ok) return null;
      const blob = await response.blob();
      if (!blob.size) return null;
      await putFileContent(demoSampleId(sample.key), blob);
      return blob;
    } catch {
      return null;
    }
  })();
  pending.set(sample.key, request);
  // 取失败不算缓存：下一次打开入口时还能重试（网络抖动、静态资源还没就绪）。
  void request.then(blob => { if (!blob) pending.delete(sample.key); });
  return request;
}

/**
 * 取回一组样例产物对应的字节，返回「已就绪的产物 id」。
 * 入口据此决定这一行能不能点开预览：字节没到位之前不假装能预览。
 */
export async function loadDemoSampleArtifacts(artifacts: readonly TaskArtifact[]): Promise<Set<string>> {
  const ready = new Set<string>();
  await Promise.all(artifacts.map(async artifact => {
    const key = demoSampleKeyFromId(artifact.id);
    const sample = key ? byKey.get(key) : undefined;
    if (!sample) return;
    const blob = await loadDemoSampleBlob(sample);
    if (blob) ready.add(artifact.id);
  }));
  return ready;
}

/** 取回单个样例的字节并登记进浏览器文件库；取不到返回 null。 */
export async function loadDemoSampleArtifact(artifact: TaskArtifact): Promise<Blob | null> {
  const key = demoSampleKeyFromId(artifact.id);
  const sample = key ? byKey.get(key) : undefined;
  if (!sample) return null;
  return loadDemoSampleBlob(sample);
}

/** 批量取回：返回「样例 key → 已登记的字节」。取不到的样例不在结果里。 */
export async function loadDemoSampleBlobs(samples: readonly DemoSample[]): Promise<Map<string, Blob>> {
  const blobs = await Promise.all(samples.map(sample => loadDemoSampleBlob(sample)));
  const result = new Map<string, Blob>();
  samples.forEach((sample, index) => {
    const blob = blobs[index];
    if (blob) result.set(sample.key, blob);
  });
  return result;
}
