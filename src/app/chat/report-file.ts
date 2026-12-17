// 调研报告文件：服务端把字节以 base64 经 SSE 发下来，这里落到本机的 IndexedDB，
// 下载时再取回来写成磁盘文件。刷新后仍然能下载，但只在当前浏览器里有效（不承诺跨设备）。
//
// 三条约定：
// ・写盘成功（事务真的提交）才把卡片挂到回答下方；失败就不挂卡片，由调用方明确提示；
// ・点下载时内容不在本地（用户清了站点数据 / 换了浏览器），提示重新生成，不给出空文件；
// ・旧卡片（示例产物）没有 source="report"，保持原来的示例提示，不假装能下载。
import { toast } from "../toast";
import { formatFileSize } from "../components/attachment-tray";
import type { TaskArtifact } from "../components/task-artifacts";
import { getFileContent, putFileContent } from "../projects/file-content-store";

export const REPORT_EXTENSIONS = ["docx", "pdf", "md"] as const;
export type ReportExtension = (typeof REPORT_EXTENSIONS)[number];

// report.file 事件里用得到的字段；其余字段（size 等）都由服务端算好，这里只做保守校验。
export type ReportFileEvent = {
  id?: unknown;
  name?: unknown;
  format?: unknown;
  mime?: unknown;
  size?: unknown;
  base64?: unknown;
  demo?: unknown;
};

export function isReportExtension(value: unknown): value is ReportExtension {
  return typeof value === "string" && (REPORT_EXTENSIONS as readonly string[]).includes(value);
}

/**
 * base64 → Blob。只做解码，不碰存储；解不出来就返回 null（坏数据不写进仓库）。
 */
export function base64ToBlob(base64: string, mime: string): Blob | null {
  if (!base64) return null;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], mime ? { type: mime } : undefined);
  } catch {
    return null;
  }
}

// 正在写盘的 Promise：用户点得比事务提交还快时，下载要等这一步，不能误报「文件内容已丢失」。
const saving = new Map<string, Promise<boolean>>();
// 内存里留一份刚生成的字节：写入失败后用户还能当场下载，刷新后才会真没了。
const recent = new Map<string, Blob>();

/**
 * 把事件里的文件落到本地，并给出要挂到消息上的卡片。
 * 返回 null 表示事件不完整（没有 id / base64 / 不认识的格式），调用方据此提示失败。
 */
export function storeReportFile(event: ReportFileEvent): { artifact: TaskArtifact; saved: Promise<boolean> } | null {
  const id = typeof event.id === "string" ? event.id.trim() : "";
  const name = typeof event.name === "string" ? event.name.trim() : "";
  const format = event.format;
  const base64 = typeof event.base64 === "string" ? event.base64 : "";
  const mime = typeof event.mime === "string" ? event.mime : "";
  if (!id || !name || !base64 || !isReportExtension(format)) return null;

  const blob = base64ToBlob(base64, mime);
  if (!blob || !blob.size) return null;

  const size = typeof event.size === "number" && Number.isFinite(event.size) && event.size > 0 ? event.size : blob.size;
  const pending = putFileContent(id, blob).catch(() => false);
  saving.set(id, pending);
  recent.set(id, blob);
  pending.finally(() => {
    if (saving.get(id) === pending) saving.delete(id);
  });

  return {
    artifact: {
      id,
      name,
      extension: format,
      size: formatFileSize(size),
      source: "report",
    },
    saved: pending,
  };
}

function triggerDownload(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 立刻 revoke 会让部分浏览器拿不到内容：留一拍再释放。
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * 点「下载」时真正取文件。
 * "ok" 已触发浏览器下载；"example" 旧示例卡片（保持原提示）；"missing" 内容不在本地，需要重新生成。
 */
export async function downloadTaskArtifact(artifact: TaskArtifact): Promise<"ok" | "example" | "missing"> {
  if (artifact.source !== "report") return "example";
  const pending = saving.get(artifact.id);
  if (pending) await pending;
  const blob = (await getFileContent(artifact.id)) ?? recent.get(artifact.id) ?? null;
  if (!blob || !blob.size) return "missing";
  triggerDownload(blob, artifact.name);
  return "ok";
}

/**
 * 产物卡片 / 产物面板里的「下载」入口：真实报告真的存盘，旧示例卡片保持原来的示例提示，
 * 内容不在本地时明确让用户重新生成——不给出空文件，也不假装下载成功。
 */
export async function downloadWithToast(artifact: TaskArtifact, t: (text: string) => string): Promise<void> {
  const result = await downloadTaskArtifact(artifact);
  if (result === "example") toast.success(`${t("本地示例：开始下载")}${artifact.name}`);
  if (result === "missing") toast.error(t("文件内容已丢失，请重新生成"));
}
