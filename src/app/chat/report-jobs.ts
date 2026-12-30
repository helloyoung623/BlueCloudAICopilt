import { cloudConversationAccount, flushCloudHistory } from "./cloud-conversations";
import { getDemoMode } from "../mode-data";
import { getModelToken } from "../model-store";
import { formatFileSize } from "../components/attachment-tray";
import type { TaskArtifact } from "../components/task-artifacts";
import { REPORT_EXTENSIONS, isReportExtension, type ReportExtension } from "./report-file";

export type ReportExportRequest = { conversationId: number; key: string };
export function newReportExport(conversationId: number, demo: boolean, priorKey?: string): ReportExportRequest | undefined {
  if (demo || !cloudConversationAccount() || typeof crypto.randomUUID !== "function") return;
  return { conversationId, key: uuid(priorKey) ? priorKey : crypto.randomUUID() };
}

export type ResearchProgress = {stage:"search"|"read"|"synthesize"|"export"; searches:{query:string;ok:boolean;count:number}[]; reads:number;readSuccess:number;sources:number;queryTotal:number};
export type ReportJob = {
  id: string;
  requestKey: string;
  title: string;
  state: "queued" | "running" | "failed" | "cancelled" | "succeeded";
  formats: ReportExtension[];
  completedFormats?: ReportExtension[];
  notified: boolean;
  artifacts: TaskArtifact[];
  researchProgress?: ResearchProgress;
};
const uuid = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
const states = new Set(["queued", "running", "failed", "cancelled", "succeeded"]);
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function parseReportJobs(body: unknown): ReportJob[] {
  if (!object(body) || body.ok !== true || !Array.isArray(body.jobs)) throw Error("导出状态响应无效");
  return body.jobs.map((row: unknown): ReportJob => {
    if (!object(row) || !uuid(row.id) || !uuid(row.request_key) || typeof row.title !== "string" || typeof row.state !== "string" || !states.has(row.state)
      || typeof row.notified !== "boolean" || !Array.isArray(row.formats) || !row.formats.every(isReportExtension)
      || !Array.isArray(row.files)) throw Error("导出任务无效");
    const artifacts = row.files.map((file: unknown): TaskArtifact => {
      if (!object(file) || !uuid(file.file_id) || typeof file.name !== "string" || !isReportExtension(file.format)
        || typeof file.size_bytes !== "number" || !Number.isInteger(file.size_bytes) || file.size_bytes <= 0) throw Error("导出文件响应无效");
      return { id: file.file_id, name: file.name, extension: file.format, size: formatFileSize(file.size_bytes), source: "cloud-report" };
    });
    artifacts.sort((a,b)=>REPORT_EXTENSIONS.indexOf(a.extension as ReportExtension)-REPORT_EXTENSIONS.indexOf(b.extension as ReportExtension));
    const formats = row.formats as ReportExtension[];
    const completedFormats = Array.isArray(row.completed_formats)
      && row.completed_formats.every((format, index) => isReportExtension(format) && format === formats[index])
      ? row.completed_formats as ReportExtension[] : undefined;
    const rp=row.research_progress;
    let researchProgress:ResearchProgress|undefined;
    if(object(rp)&&typeof rp.stage==="string"&&["search","read","synthesize","export"].includes(rp.stage)
      &&Array.isArray(rp.searches)&&rp.searches.every(r=>object(r)&&typeof r.query==="string"&&typeof r.ok==="boolean"&&Number.isSafeInteger(r.count))
      &&[rp.reads,rp.readSuccess,rp.sources,rp.queryTotal].every(v=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0)) researchProgress=rp as ResearchProgress;
    return { ...(researchProgress?{researchProgress}:{}), id: row.id, requestKey: row.request_key, title: row.title, state: row.state as ReportJob["state"], formats: row.formats, completedFormats, notified: row.notified, artifacts };
  });
}
function credentials(owner: string): HeadersInit {
  const token = getModelToken();
  if (getDemoMode() || cloudConversationAccount() !== owner || !token) throw Error("账号已变更");
  return { Authorization: "Bearer " + token };
}
export async function listReportJobs(owner: string, conversationId: number, signal?: AbortSignal): Promise<{enabled: boolean; jobs: ReportJob[]}> {
  const response = await fetch("/api/agent-jobs?conversationId=" + conversationId, { headers: credentials(owner), cache: "no-store", signal });
  if (!response.ok) throw Error("无法查询报告导出状态");
  const body: unknown = await response.json();
  const jobs = parseReportJobs(body);
  if (!object(body) || typeof body.enabled !== "boolean") throw Error("导出状态响应无效");
  // Account can change while the request is in flight.
  credentials(owner);
  return { enabled: body.enabled, jobs };
}
export async function actOnReportJob(owner: string, jobId: string, action: "retry" | "wake" | "cancel"): Promise<void> {
  if (!uuid(jobId)) throw Error("无效导出任务");
  credentials(owner);
  // 先等待正在保存的正文和回执，再唤醒已有任务。账号可能在等待期间切换。
  if (!await flushCloudHistory()) throw Error("聊天记录未保存到云端，请重试。");
  const response = await fetch("/api/agent-jobs?id=" + encodeURIComponent(jobId) + "&action=" + action,
    { method: "POST", headers: credentials(owner), cache: "no-store" });
  credentials(owner);
  // 503 can mean the operation was persisted but dispatch is uncertain. The
  // refreshed status, not an optimistic success, determines the next action.
  if (!response.ok) throw Error("未能确认后台队列通知，请刷新后重试");
}
