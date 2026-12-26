import { useEffect, useState } from "react";
import { useLocale } from "../i18n";
import { toast } from "../toast";
import { getDemoMode } from "../mode-data";
import { ArtifactFileCard, type TaskArtifact } from "../components/task-artifacts";
import { cloudConversationAccount } from "./cloud-conversations";
import { downloadWithToast, isCloudReportDeleted } from "./report-file";
import { actOnReportJob, listReportJobs, type ReportJob } from "./report-jobs";

function statusText(job: ReportJob): string {
  switch (job.state) {
    case "queued": return job.notified ? "后台导出排队中" : "导出任务已保存，等待恢复队列";
    case "running": return "正在后台导出";
    case "failed": return "部分或全部报告文件导出失败";
    case "cancelled": return "已取消导出";
    case "succeeded": return "报告文件已导出";
  }
}

/** Job status and published files are a read-only projection of the server,
 * not stale artifacts copied into chat history by the browser. */
export function ReportJobsPanel({ conversationId, agentRunning, reportKeys, onDeleteReport }: {
  conversationId: number | null; agentRunning: boolean; reportKeys: string[];
  onDeleteReport?: (artifact: TaskArtifact) => void | Promise<void>;
}) {
  const { t } = useLocale();
  const owner = getDemoMode() ? null : cloudConversationAccount();
  const [snapshot, setSnapshot] = useState<{key: string; jobs: ReportJob[]} | null>(null);
  const [failureKey, setFailureKey] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const anchor=reportKeys.join("|");
  const key = owner && conversationId && anchor ? owner + ":" + conversationId + ":" + anchor : "";
  useEffect(() => {
    if (!owner || !conversationId || !key) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const read = async () => {
      let shouldPoll = false;
      try {
        const { enabled, jobs } = await listReportJobs(owner, conversationId, controller.signal);
        if (disposed) return;
        setSnapshot({ key, jobs });
        setFailureKey(null);
        shouldPoll = enabled && jobs.some(job => anchor.split("|").includes(job.requestKey) && job.notified && (job.state === "queued" || job.state === "running"));
      } catch {
        if (disposed) return;
        setFailureKey(key); shouldPoll = false;
      } finally {
        if (!disposed && shouldPoll) timer = setTimeout(read, 3000);
      }
    };
    const onFocus = () => setRefresh(v => v + 1);
    window.addEventListener("focus", onFocus);
    void read();
    return () => { disposed = true; controller.abort(); clearTimeout(timer); window.removeEventListener("focus", onFocus); };
  }, [owner, conversationId, key, anchor, agentRunning, refresh]);
  const sourceKeys = new Set(reportKeys);
  // IDs can be reused after deleting the newest task and restarting. An
  // exact persisted user-send UUID is the only source-conversation proof.
  const jobs = key && owner && snapshot?.key === key ? snapshot.jobs
    .filter(job => sourceKeys.has(job.requestKey))
    .map(job => ({ ...job, artifacts: job.artifacts.filter(artifact => !isCloudReportDeleted(owner,artifact.id)) }))
    .filter(job => job.state !== "succeeded" || job.artifacts.length) : [];
  const failed = !!key && failureKey === key;
  if (!key || (!jobs.length && !failed)) return null;
  return (
    <div className="mt-[12px] flex w-full max-w-[768px] flex-col gap-[12px]" data-report-jobs>
      {failed && (
        <div className="flex items-center gap-[8px] text-[14px] text-[rgba(0,0,0,0.6)]" role="status">
          {t("无法查询报告导出状态")}
          <button type="button" onClick={() => setRefresh(v => v + 1)} className="text-[#1e63f5]">{t("重新查询")}</button>
        </div>
      )}
      {jobs.map(job => {
        const action = job.state === "failed" ? "retry" : (job.state === "queued" || job.state === "running") && !job.notified ? "wake" : null;
        return (
          <section key={job.id} data-report-job-state={job.state} className="flex w-full flex-col gap-[8px]">
            <div className="flex flex-wrap items-center gap-[8px] text-[14px] leading-[22px] text-[rgba(0,0,0,0.6)]" role="status">
              <span className="font-medium text-[rgba(0,0,0,0.88)]">{job.title}</span>
              <span>{t(statusText(job))}</span>
              {action && <button type="button" disabled={busyId === job.id}
                className="text-[#1e63f5] disabled:opacity-50" onClick={async () => {
                  if (!owner) return;
                  setBusyId(job.id);
                  try { await actOnReportJob(owner, job.id, action); }
                  catch { if (cloudConversationAccount() === owner) toast.error(t("未能确认后台队列通知，请刷新后重试")); }
                  finally { setBusyId(null); setRefresh(v => v + 1); }
                }}>{t(action === "retry" ? "重试导出" : "恢复导出")}</button>}
            </div>
            {job.artifacts.length > 0 && <div className="artifact-grid grid w-full gap-[12px]">
              {job.artifacts.map(artifact => <ArtifactFileCard key={artifact.id} artifact={artifact} onDownload={file => void downloadWithToast(file, t)} onDelete={onDeleteReport ? file => { void Promise.resolve(onDeleteReport(file)).finally(()=>setRefresh(v=>v+1)); } : undefined} />)}
            </div>}
          </section>
        );
      })}
    </div>
  );
}
