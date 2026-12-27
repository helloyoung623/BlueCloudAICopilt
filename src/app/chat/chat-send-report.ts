import { preloadArtifactIcon } from "../components/task-artifacts";
import type { TaskArtifact } from "../components/task-artifacts";
import type { useLocale } from "../i18n";
import { toast } from "../toast";
import { getDemoMode } from "../mode-data";
import { cloudConversationAccount } from "./cloud-conversations";
import { storeReportFile, isCloudReportDeleted, type ReportFileEvent } from "./report-file";
import type { ReportExportRequest } from "./report-jobs";
import type { Message } from "./types";

type ApplyToConversation = (id: number, update: (messages: Message[]) => Message[]) => void;
type ReadyReportFilesRef = { current: Map<string, TaskArtifact[]> };

// 报告卡片补挂：文件写盘晚于 run.end 时，靠 runId 找回这条回答再挂上去。
// 找不到（还没落地 / 已被删除 / 这轮被中断）就什么都不做 —— 卡片宁可少挂，也不能挂错消息。
function attachReportArtifacts(applyToConversation: ApplyToConversation, conversationId: number, forRunId: number, artifacts: TaskArtifact[]) {
  if (!artifacts.length) return;
  applyToConversation(conversationId, prev => {
    const idx = prev.findIndex(msg => msg.role === "ai" && msg.runId === forRunId);
    if (idx === -1) return prev;
    const existing = prev[idx].artifacts ?? [];
    const added = artifacts.filter(artifact => !existing.some(item => item.id === artifact.id));
    if (!added.length) return prev;
    const next = [...prev];
    next[idx] = { ...next[idx], artifacts: [...existing, ...added] };
    return next;
  });
}

type ReceiveReportFileInput = {
  data: ReportFileEvent;
  reportOwner: string | null;
  sameScope: () => boolean;
  modelRequest: { token: string } | null;
  convId: number;
  runId: number;
  readyReportFiles: ReadyReportFilesRef;
  activeHistoryIdRef: { readonly current: number | null };
  applyToConversation: ApplyToConversation;
  t: ReturnType<typeof useLocale>["t"];
};

// 同步发起原存储操作并登记原 Promise：不等待、不增加微任务，Map 仍由发送 Hook 持有。
export function receiveReportFile({
  data, reportOwner, sameScope, modelRequest, convId, runId, readyReportFiles, activeHistoryIdRef, applyToConversation, t,
}: ReceiveReportFileInput): void {
  // 报告文件：Google 账号上传私有云端，演示模式仍存 IndexedDB。
  // 写入是异步的：成功才把卡片挂到这条回答下方；失败就明确提示「没能保存」，不挂卡片。
  const stored = storeReportFile(data, reportOwner
    ? { owner: reportOwner, token: modelRequest?.token ?? "", conversationId: convId, runId }
    : undefined);
  if (!stored) {
    toast.error(t("报告文件接收失败，请重新生成"));
  } else {
    const key = `${convId}:${runId}`;
    preloadArtifactIcon(stored.artifact.extension);
    void stored.saved.then(saved => {
      if (!sameScope()) return;
      if (!saved) {
        if (activeHistoryIdRef.current === convId) toast.error(t(reportOwner ? "报告已生成，但云端文件保存失败（文件最大 2.5MB），请重试生成" : "报告已生成，但文件没能保存到本地浏览器，请重新生成"));
        return;
      }
      if (reportOwner && (getDemoMode() || cloudConversationAccount() !== reportOwner || isCloudReportDeleted(reportOwner,stored.artifact.id))) return;
      const list = readyReportFiles.current.get(key) ?? [];
      list.push(stored.artifact);
      readyReportFiles.current.set(key, list);
      // 消息可能已经落地（本轮已收尾）：立刻补挂；还没落地就等 run.end 一起挂。
      attachReportArtifacts(applyToConversation, convId, runId, [stored.artifact]);
    });
  }
}

export function takeReadyReportFiles(
  readyReportFiles: ReadyReportFilesRef, convId: number, runId: number, reportOwner: string | null,
): TaskArtifact[] {
  // 本轮调研报告：只挂已经确认写进本地仓库的文件（还没结算的等它成功后自己补挂）。
  const reportKey = `${convId}:${runId}`;
  const reportArtifacts = (readyReportFiles.current.get(reportKey) ?? []).filter(a=>!reportOwner||!isCloudReportDeleted(reportOwner,a.id));
  readyReportFiles.current.delete(reportKey);
  return reportArtifacts;
}

export function confirmReportJob(reportExport: ReportExportRequest | undefined, reportJobKey: unknown) {
  return reportExport && reportJobKey===reportExport.key ? {reportJobKey:reportExport.key} : {};
}

type ReportCompletionInput = {
  reportExport: ReportExportRequest | undefined;
  reportJobKey: unknown;
  reportJobExisting: unknown;
  reportArtifacts: TaskArtifact[];
  finalText: string;
  isRetry: boolean;
  retryBase: Message[];
  retryFrom: number | undefined;
};

export function buildReportCompletion({
  reportExport, reportJobKey, reportJobExisting, reportArtifacts, finalText, isRetry, retryBase, retryFrom,
}: ReportCompletionInput) {
  // 调研报告卡片：本机仓库里已有内容的文件才挂（格式、字节都在 storeReportFile 里校验过）。
  const confirmedReport = confirmReportJob(reportExport, reportJobKey);
  const recovered = Boolean(confirmedReport.reportJobKey && reportJobExisting);
  const priorReport = recovered && !finalText && isRetry ? retryBase.slice(retryFrom! + 1).find(message=>message.role==="ai"&&(message.bodyDone||!message.streaming)&&message.reportJobKey===confirmedReport.reportJobKey) : undefined;
  const reportCard: Partial<Message> = {...(reportArtifacts.length ? {artifacts:reportArtifacts} : {}),...confirmedReport};
  return { recovered, priorReport, reportCard };
}
