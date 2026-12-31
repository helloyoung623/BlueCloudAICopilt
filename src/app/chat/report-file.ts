// 调研报告文件：演示/旧模式保留 IndexedDB；Google 登录报告存入私有云端文件仓库。
// 卡片和资料库共用一个文件 ID，下载时按服务端校验过的账号获取。
//
// 三条约定：
// ・写盘成功（事务真的提交）才把卡片挂到回答下方；失败就不挂卡片，由调用方明确提示；
// ・点下载时内容不在本地（用户清了站点数据 / 换了浏览器），提示重新生成，不给出空文件；
// ・旧卡片（示例产物）没有 source="report"，保持原来的示例提示，不假装能下载。
import { cloudConversationAccount } from "./cloud-conversations";
import { getDemoMode, subscribeDemoMode } from "../mode-data";
import { getModelToken } from "../model-store";
import { toast } from "../toast";
import { formatFileSize, getAttachmentExtension, SIZE_LIMITS_MB } from "../components/attachment-tray";
import { projectDemoAssetUrl } from "../components/project-demo-file-catalog";
import type { TaskArtifact } from "../components/task-artifacts";
import { getFileContent, putFileContent, deleteFileContentChecked } from "../projects/file-content-store";
import { isDemoFileArtifactId } from "../preview/demo-files";
import { ensureDemoFileBytes, isDemoArtifactDeleted } from "../preview/demo-file-bytes";
import { localReportRecord, isLocalReportDeleted, markLocalReportDeleted } from "./local-report-catalog";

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
  dataTaskReceipt?: unknown;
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
const pendingCloudUploads = new Set<Promise<boolean>>();
const warnCloudUpload = (event: BeforeUnloadEvent) => {
  if (pendingCloudUploads.size) { event.preventDefault(); event.returnValue = ""; }
};
// 内存里留一份刚生成的字节：写入失败后用户还能当场下载，刷新后才会真没了。
const recent = new Map<string, Blob>();
subscribeDemoMode(() => recent.clear());
const deletedCloudReports = new Set<string>();
export const isCloudReportDeleted = (owner:string,id:string)=>deletedCloudReports.has(owner+"/"+id);

/**
 * 把事件里的文件落到本地，并给出要挂到消息上的卡片。
 * 返回 null 表示事件不完整（没有 id / base64 / 不认识的格式），调用方据此提示失败。
 */
export function storeReportFile(event: ReportFileEvent, cloud?: { owner: string; token: string; conversationId: number; runId: number }): { artifact: TaskArtifact; saved: Promise<boolean> } | null {
  const id = typeof event.id === "string" ? event.id.trim() : "";
  const name = typeof event.name === "string" ? event.name.trim() : "";
  const format = event.format;
  const base64 = typeof event.base64 === "string" ? event.base64 : "";
  const mime = typeof event.mime === "string" ? event.mime : "";
  if (!id || !name || !base64 || !isReportExtension(format)) return null;

  const blob = base64ToBlob(base64, mime);
  if (!blob || !blob.size) return null;

  const size = typeof event.size === "number" && Number.isFinite(event.size) && event.size > 0 ? event.size : blob.size;
  const pending = cloud
    ? (async () => {
        if (event.demo || blob.size > 2_500_000 || cloudConversationAccount() !== cloud.owner || isCloudReportDeleted(cloud.owner,id)) return false;
        const body = JSON.stringify({ id, name, format, base64, conversationId: cloud.conversationId, runId: cloud.runId, ...(typeof event.dataTaskReceipt === "string" ? { dataTaskReceipt: event.dataTaskReceipt } : {}) });
        // 同一份不可变文件允许一次网络失败重试，避免另生成一份、浪费用户额度。
        for (let attempt = 0; attempt < 2; attempt++) {
          if (getDemoMode() || cloudConversationAccount() !== cloud.owner) return false;
          try {
            const response = await fetch("/api/generated-reports", {
              method: "PUT", headers: { Authorization: "Bearer " + cloud.token, "Content-Type": "application/json" },
              body, signal: AbortSignal.timeout(30_000),
            });
            if (response.ok) return (await response.json()).ok === true && !isCloudReportDeleted(cloud.owner,id);
            if (response.status < 500) return false;
          } catch { /* retry the same immutable object */ }
        }
        return false;
      })().catch(() => false)
    : putFileContent(id, blob).catch(() => false);
  saving.set(id, pending);
  if (cloud) {
    pendingCloudUploads.add(pending);
    window.addEventListener("beforeunload", warnCloudUpload);
    void pending.finally(() => {
      pendingCloudUploads.delete(pending);
      if (!pendingCloudUploads.size) window.removeEventListener("beforeunload", warnCloudUpload);
    });
  }
  if (!cloud) recent.set(id, blob);
  pending.finally(() => {
    if (saving.get(id) === pending) saving.delete(id);
  });

  return {
    artifact: {
      id,
      name,
      extension: format,
      size: formatFileSize(size),
      source: cloud ? "cloud-report" : "report",
    },
    saved: pending,
  };
}

export function triggerDownload(blob: Blob, name: string): void {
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

/** Reuse the exact authorized private bytes for download and explicit import. */
export async function readCloudReportBlob(artifact: TaskArtifact, owner: string, signal?: AbortSignal): Promise<Blob | null> {
  const token = getModelToken();
  if (artifact.deleted || isCloudReportDeleted(owner,artifact.id) || artifact.source !== "cloud-report" || !token || getDemoMode() || cloudConversationAccount() !== owner) return null;
  try {
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetch("/api/generated-reports?id=" + encodeURIComponent(artifact.id), {
      headers: { Authorization: "Bearer " + token }, cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob.size || blob.size > 2_500_000 || signal?.aborted || getDemoMode() || cloudConversationAccount() !== owner || isCloudReportDeleted(owner,artifact.id)) return null;
    return blob;
  } catch { return null; }
}

export async function renameCloudReport(artifact: TaskArtifact, owner: string, name: string): Promise<string | null> {
  const token = getModelToken();
  if (artifact.source !== "cloud-report" || !token || getDemoMode() || cloudConversationAccount() !== owner) return null;
  try {
    const response = await fetch("/api/generated-reports?id=" + encodeURIComponent(artifact.id), {
      method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({name}), cache: "no-store", signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return null;
    const result = await response.json();
    return result.ok === true && result.name === name && !getDemoMode() && cloudConversationAccount() === owner ? name : null;
  } catch { return null; }
}

/** Only actual accessible storage classes are eligible for quoting. No fake
 * File is created for old placeholder cards. The byte read rechecks ownership. */
export function isAccessibleTaskArtifact(artifact: TaskArtifact) {
  const owner = cloudConversationAccount(), demo = getDemoMode();
  if (artifact.deleted) return false;
  if (artifact.source === "cloud-report") return Boolean(owner && !demo && !isCloudReportDeleted(owner,artifact.id));
  if (isDemoFileArtifactId(artifact.id)) return demo && !isDemoArtifactDeleted(artifact.id);
  if (demo && projectDemoAssetUrl(artifact.id)) return true;
  return artifact.source === "report" && (demo || !owner) && Boolean(localReportRecord(artifact.id)) && !isLocalReportDeleted(artifact.id);
}

export function canReferenceTaskArtifact(artifact: TaskArtifact) {
  return isAccessibleTaskArtifact(artifact) && Boolean(SIZE_LIMITS_MB[getAttachmentExtension(artifact.name)]);
}
export function canDeleteTaskArtifact(artifact: TaskArtifact) {
  return isAccessibleTaskArtifact(artifact) && (artifact.source === "cloud-report" || isDemoFileArtifactId(artifact.id) ||
    (artifact.source === "report" && Boolean(localReportRecord(artifact.id))));
}

export async function readTaskArtifactReference(artifact: TaskArtifact): Promise<Blob | null> {
  if (!canReferenceTaskArtifact(artifact)) return null;
  const demo = getDemoMode(), owner = cloudConversationAccount();
  try {
    let blob: Blob | null;
    if (artifact.source === "cloud-report" && owner) blob = await readCloudReportBlob(artifact,owner);
    else if (isDemoFileArtifactId(artifact.id)) blob = await ensureDemoFileBytes(artifact.id);
    else if (demo && projectDemoAssetUrl(artifact.id)) {
      const response=await fetch(projectDemoAssetUrl(artifact.id)!, {signal:AbortSignal.timeout(30_000)});
      blob=response.ok?await response.blob():null;
    } else blob=await readLocalReport(artifact);
    return blob?.size && demo===getDemoMode() && owner===cloudConversationAccount() && canReferenceTaskArtifact(artifact) ? blob : null;
  } catch { return null; }
}

/**
 * 点「下载」时真正取文件。
 * "ok" 已触发浏览器下载；"example" 旧示例卡片（保持原提示）；"missing" 内容不在本地，需要重新生成。
 */
export async function downloadTaskArtifact(artifact: TaskArtifact): Promise<"ok" | "example" | "missing"> {
  if (artifact.deleted || isDemoArtifactDeleted(artifact.id) || (artifact.source === "report" && isLocalReportDeleted(artifact.id))) return "missing";
  // 演示模式原有的示例文件：下载的就是那份真实字节（与预览读的是同一份）。
  if (isDemoFileArtifactId(artifact.id)) {
    const blob = await ensureDemoFileBytes(artifact.id);
    if (!blob?.size) return "missing";
    triggerDownload(blob, artifact.name);
    return "ok";
  }
  const demoAssetUrl = getDemoMode() ? projectDemoAssetUrl(artifact.id) : null;
  if (demoAssetUrl) {
    const response = await fetch(demoAssetUrl);
    if (!response.ok) return "missing";
    const blob = await response.blob();
    if (!blob.size) return "missing";
    triggerDownload(blob, artifact.name);
    return "ok";
  }
  if (artifact.source === "cloud-report") {
    const owner = cloudConversationAccount();
    if (!owner) return "missing";
    const blob = await readCloudReportBlob(artifact, owner);
    if (!blob) return "missing";
    triggerDownload(blob, artifact.name);
    return "ok";
  }
  if (artifact.source !== "report") return "example";
  const blob = await readLocalReport(artifact);
  if (!blob?.size) return "missing";
  triggerDownload(blob, artifact.name);
  return "ok";
}

export async function readLocalReport(artifact: TaskArtifact) {
  // 演示模式原有的示例文件：字节按需取回并登记在演示模式的文件库里。
  if (isDemoFileArtifactId(artifact.id)) return ensureDemoFileBytes(artifact.id);
  if (artifact.source !== "report" || artifact.deleted || (!getDemoMode() && cloudConversationAccount()) || isLocalReportDeleted(artifact.id)) return null;
  const demo = getDemoMode();
  const pending = saving.get(artifact.id);
  if (pending) await pending;
  if (demo !== getDemoMode() || (!demo && cloudConversationAccount())) return null;
  const blob = (await getFileContent(artifact.id)) ?? recent.get(artifact.id) ?? null;
  return demo === getDemoMode() && (demo || !cloudConversationAccount()) && !isLocalReportDeleted(artifact.id) ? blob : null;
}

/** Delete only a recorded product-generated local report, never an uploaded input or a computer file. */
export async function deleteLocalReport(artifact: TaskArtifact): Promise<boolean> {
  if (artifact.source !== "report" || !canDeleteTaskArtifact(artifact)) return false;
  const demo = getDemoMode();
  if (!await deleteFileContentChecked(artifact.id)) return false;
  if (demo !== getDemoMode() || (!demo && cloudConversationAccount())) return false;
  recent.delete(artifact.id);
  return markLocalReportDeleted(artifact.id);
}

/**
 * 产物卡片 / 产物面板里的「下载」入口：真实报告真的存盘，旧示例卡片保持原来的示例提示，
 * 内容不在本地时明确让用户重新生成——不给出空文件，也不假装下载成功。
 */
export async function downloadWithToast(artifact: TaskArtifact, t: (text: string) => string): Promise<void> {
  const result = await downloadTaskArtifact(artifact);
  if (result === "example") toast.success(`${t("本地示例：开始下载")}${artifact.name}`);
  if (result === "missing") toast.error(t(artifact.source === "cloud-report" ? "云端文件暂不可用，请重新登录或重试" : "文件内容已丢失，请重新生成"));
}

export type CloudReportEntry = { report_request_key?: string | null; file_id: string; conversation_id: number; name: string; format: ReportExtension; size_bytes: number; created_at: string; deleted_at?: string | null };
export async function listCloudReports(owner: string): Promise<CloudReportEntry[]> {
  const token = getModelToken();
  if (getDemoMode() || cloudConversationAccount() !== owner || !token) throw Error("账号已变更");
  const files: CloudReportEntry[] = [];
  let after: string | null = null;
  do {
    const res: Response = await fetch("/api/generated-reports" + (after ? "?after=" + encodeURIComponent(after) : ""), { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
    if (!res.ok || getDemoMode() || cloudConversationAccount() !== owner) throw Error("资料库加载失败");
    const page: {ok: boolean; files: CloudReportEntry[]; next: string | null} = await res.json();
    if (!page.ok || !Array.isArray(page.files) || (page.next !== null && (typeof page.next !== "string" || page.next === after))) throw Error("资料库响应无效");
    for(const file of page.files)if(file.deleted_at)deletedCloudReports.add(owner+"/"+file.file_id);
    files.push(...page.files);
    after = page.next;
  } while (after);
  return files;
}

export async function deleteCloudReport(artifact: TaskArtifact): Promise<boolean> {
  const owner=cloudConversationAccount(),token=getModelToken(); if(artifact.source!=="cloud-report"||!owner||!token||getDemoMode())return false;
  try {const response=await fetch("/api/generated-reports?id="+encodeURIComponent(artifact.id),{method:"DELETE",headers:{Authorization:"Bearer "+token},cache:"no-store"});const ok=response.ok&&!getDemoMode()&&cloudConversationAccount()===owner&&(await response.json()).ok===true;if(ok)deletedCloudReports.add(owner+"/"+artifact.id);return ok;}catch{return false;}
}
