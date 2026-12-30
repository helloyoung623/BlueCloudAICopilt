// Background report metadata only; the original chat message owns all visible
// artifact cards, no report-specific layout, success message or status panel.
import { useEffect, useState, useRef } from "react";
import { currentToastDismissal, toast } from "../toast";
import { getDemoMode } from "../mode-data";
import { cloudConversationAccount } from "./cloud-conversations";
import { isCloudReportDeleted, REPORT_EXTENSIONS } from "./report-file";
import { useCloudReportCatalog } from "./cloud-report-catalog";
import { formatFileSize } from "../components/attachment-tray";
import type { TaskArtifact } from "../components/task-artifacts";
import { actOnReportJob, listReportJobs, type ReportJob } from "./report-jobs";

type Snapshot = {owner: string; jobs: ReportJob[]};
let cacheOwner: string | null = null;
const cache = new Map<number, Snapshot>();
function cached(owner: string | null, conversationId: number | null) {
  if (cacheOwner !== owner) { cacheOwner = owner; cache.clear(); }
  return owner && conversationId ? cache.get(conversationId)?.jobs ?? [] : [];
}
export function useReportJobs({ conversationId, agentRunning, reportKeys, confirmedKeys }: {
  conversationId: number | null; agentRunning: boolean; reportKeys: string[]; confirmedKeys: string[];
}) {
  const owner = getDemoMode() ? null : cloudConversationAccount();
  const readyFiles = useCloudReportCatalog(owner);
  const [snapshot, setSnapshot] = useState<{ key: string; jobs: ReportJob[] } | null>(null);
  const [failureKey, setFailureKey] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const alert = useRef<{key:string;dismiss:()=>void}|null>(null);
  const anchor = reportKeys.join("|");
  const key = owner && conversationId && anchor ? owner + ":" + conversationId + ":" + anchor : "";
  const cachedJobs = cached(owner,conversationId);
  useEffect(() => {
    if (!owner || !conversationId || !key) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const read = async () => {
      let shouldPoll = Boolean(cache.get(conversationId)?.jobs.some(job=>job.researchProgress&&(job.state==="queued"||job.state==="running")));
      try {
        const { enabled, jobs } = await listReportJobs(owner, conversationId, controller.signal);
        if (disposed) return;
        if (cacheOwner === owner) cache.set(conversationId,{owner,jobs});
        setSnapshot({ key, jobs });
        setFailureKey(null);
        shouldPoll = enabled && jobs.some(job => anchor.split("|").includes(job.requestKey) && (job.notified || job.researchProgress) && (job.state === "queued" || job.state === "running"));
      } catch {
        if (disposed) return;
        setFailureKey(key);
      } finally {
        if (!disposed && shouldPoll) timer = setTimeout(read, 3000);
      }
    };
    const onFocus = () => setRefresh(v => v + 1);
    window.addEventListener("focus", onFocus);
    void read();
    return () => { disposed = true; controller.abort(); clearTimeout(timer); window.removeEventListener("focus", onFocus); };
  }, [owner,conversationId,key,anchor,agentRunning,refresh]);
  const sourceKeys = new Set(reportKeys);
  const jobs = key && owner ? (snapshot?.key===key?snapshot.jobs:cachedJobs)
    .filter(job=>sourceKeys.has(job.requestKey))
    .map(job=>({...job,artifacts:job.artifacts.filter(artifact=>!isCloudReportDeleted(owner,artifact.id))})) : [];
  const readyByKey = new Map<string,TaskArtifact[]>();
  const add = (requestKey: string, artifact: TaskArtifact) => {
    if (!owner || !sourceKeys.has(requestKey) || isCloudReportDeleted(owner,artifact.id)) return;
    const list=readyByKey.get(requestKey)??[];
    if (!list.some(item=>item.id===artifact.id)) readyByKey.set(requestKey,[...list,artifact]);
  };
  for (const file of readyFiles) if (file.report_request_key && file.conversation_id===conversationId && !file.deleted_at) {
    add(file.report_request_key,{id:file.file_id,name:file.name,extension:file.format,size:formatFileSize(file.size_bytes),source:"cloud-report"});
  }
  for (const job of jobs) job.artifacts.forEach(artifact=>add(job.requestKey,artifact));
  for (const list of readyByKey.values()) list.sort((a,b)=>REPORT_EXTENSIONS.indexOf(a.extension as typeof REPORT_EXTENSIONS[number])-REPORT_EXTENSIONS.indexOf(b.extension as typeof REPORT_EXTENSIONS[number]));
  // Use the existing global error/retry toast only for actual errors. Normal
  // queue delivery and completion are silent; no new in-chat controls.
  const troubled=jobs.find(job=>job.state==="failed"||((job.state==="queued"||job.state==="running")&&!job.notified));
  const queryFailed = failureKey===key && Boolean(confirmedKeys.length||jobs.length||readyByKey.size);
  const errorKey=key && (queryFailed?key+":query":troubled?key+":"+troubled.id+":"+troubled.state+":"+troubled.notified:"");
  useEffect(()=>{
    if (alert.current?.key===errorKey) return;
    alert.current?.dismiss();
    alert.current=null;
    if(!owner||!errorKey)return;
    const requery=()=>{alert.current?.dismiss();alert.current=null;setRefresh(v=>v+1);};
    if (queryFailed) {
      toast.error("无法查询报告导出状态",{duration:Infinity,action:{label:"重试",onClick:requery}});
    } else if(troubled){
      const action=troubled.state==="failed"?"retry":"wake";
      toast.error(troubled.state==="failed"?"部分或全部报告文件导出失败":"未能确认后台队列通知，请刷新后重试",{
        duration:Infinity,
        action:{label:"重试",onClick:()=>{void actOnReportJob(owner,troubled.id,action).catch(()=>{if(cloudConversationAccount()===owner&&!getDemoMode())toast.error("未能确认后台队列通知，请刷新后重试");}).finally(requery);}}
      });
    }
    alert.current={key:errorKey,dismiss:currentToastDismissal()};
  },[owner,errorKey,queryFailed,troubled?.id,troubled?.state]);
  return { jobs,readyByKey, statusVerified: snapshot?.key===key && failureKey!==key, checked:snapshot?.key===key||failureKey===key, known: new Set([...jobs.map(j=>j.requestKey),...readyByKey.keys(),...readyFiles.flatMap(file=>file.conversation_id===conversationId&&file.report_request_key&&sourceKeys.has(file.report_request_key)?[file.report_request_key]:[])]), pending: new Set(jobs.filter(j=>j.state==="queued"||j.state==="running").map(j=>j.requestKey)) };
}
