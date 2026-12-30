import { cloudConversationAccount } from "../chat/cloud-conversations";
import { flushCloudProjects, saveCloudProjectsNow } from "./cloud-projects";
import { uploadCloudProjectFile } from "./cloud-project-files";
import { useState, useRef, useEffect } from "react";
import { resolveProjectFiles, createCloudSourceFiles } from "../components/project-files";
import type { CloudSourceTab } from "../components/select-file-dialog";
import type { ImportTask } from "../components/import-task-panel";
import { toast } from "../toast";
import { addSourcesToProject, buildImportTasks } from "./project-files";
import type { PickedFile, ProjectFile, ProjectFiles, ProjectItem } from "./types";
import { getDemoMode } from "../mode-data.ts";
import { commitFileContents } from "./project-file-persistence.ts";
import { deleteFileContent } from "./file-content-store.ts";

export function useProjectImports({
    setProjects, modeSwitchSeq, projectsRef, persistProjects
}: {
  setProjects: React.Dispatch<React.SetStateAction<ProjectItem[]>>;
  modeSwitchSeq: React.MutableRefObject<number>;
  projectsRef: React.MutableRefObject<ProjectItem[]>;
  persistProjects: (demo: boolean, list: ProjectItem[]) => boolean;
}) {
  // TaskPanel（文件导入悬浮面板，9753:63653）：状态提到根组件，切换页面不中断；
  // 记录累加不清空，仅在「项目」「资料库」两个导航内展示
  const [importTasks, setImportTasks] = useState<ImportTask[] | null>(null);
  const [importCollapsed, setImportCollapsed] = useState(false);
  // The row owns its pending operation, including scheduled work and an
  // in-flight upload. Removing the UI alone must never leave a late import.
  type ImportAttempt = { timer: number | null; controller: AbortController; batchId?: string; settled: boolean; publishing: boolean };
  const importAttemptsRef = useRef(new Map<string, ImportAttempt>());

  // 导入完成的文件写入该任务的目标项目「来源」；经 ref 转发保证读到最新状态
  const appendImportSources = (files: PickedFile[], projectId: number) => {
    setProjects(current => addSourcesToProject(
      current,
      files,
      projectId,
      resolveProjectFiles(current.find(project => project.id === projectId)?.files, getDemoMode()),
      { demo: getDemoMode() },
    ));
  };
  const appendSourcesRef = useRef(appendImportSources);
  appendSourcesRef.current = appendImportSources;

  // 每个导入任务对应的真实内容（blob / url）。重试时不能只剩名字和大小。
  const importContentRef = useRef(new Map<string, PickedFile>());
  const hasContent = (file: PickedFile | undefined) => Boolean(file?.blob || file?.url);

  // 把「已经确认提交」的文件追加到项目来源（不改动其它项目）。
  // 项目在此期间被删掉时返回 null，由调用方如实报失败，而不是假装导入成功。
  // 基底必须按操作开始时的模式取：预置演示项目本身不带 files，演示模式的底稿就是示例文件；
  // 早先这里硬编码成 false（真实模式），上传一个文件就会把原有示例来源整批覆盖掉。
  // 新建项目在 createProject 里已经显式写了空 files，因此不会因为这条兜底被塞进示例数据。
  const appendCommittedSources = (projects: ProjectItem[], projectId: number, files: ProjectFile[], demo: boolean): ProjectItem[] | null => {
    if (!projects.some(project => project.id === projectId)) return null;
    return projects.map(project => {
      if (project.id !== projectId) return project;
      const base = resolveProjectFiles(project.files, demo);
      return { ...project, files: { ...base, sources: [...base.sources, ...files] } };
    });
  };

  const markImportFailed = (task: ImportTask) => {
    setImportTasks(current => current?.map(item => item.id === task.id ? { ...item, status: "failed" as const, failKind: "upload" as const } : item) ?? null);
  };

  // 一批导入的进度：等这一批每个文件都「真的提交并写进来源」后，才提示已添加几个。
  // 之前用固定延时直接提示「已添加 N 个」，内容提交失败时也会跳出来，属于谎报成功。
  const importBatchesRef = useRef(new Map<string, { pending: number; ok: number }>());
  const settleImportBatch = (batchId: string | undefined, ok: boolean) => {
    if (!batchId) return;
    const batch = importBatchesRef.current.get(batchId);
    if (!batch) return;
    batch.pending -= 1;
    if (ok) batch.ok += 1;
    if (batch.pending > 0) return;
    importBatchesRef.current.delete(batchId);
    if (batch.ok) toast.success(`已添加 ${batch.ok} 个文件到来源`);
  };

  const settleAttempt = (attempt: ImportAttempt, ok: boolean) => {
    if (attempt.settled) return;
    attempt.settled = true;
    settleImportBatch(attempt.batchId, ok);
  };

  // 串行化「提交内容 → 追加来源 → 落盘」整段：并发导入若各自读同一份 projectsRef 快照，
  // 再用 setProjects(具体值) 写回，后完成的会覆盖先完成的，导致丢文件。用 Promise 链保证
  // 每次追加都基于上一次刚写入的最新状态，且写入期间不会插入另一批的落盘。
  type DirectUploadResult = { added: ProjectFile[]; failed: string[]; stale: boolean; saveFailed?: boolean };
  const importCommitChain = useRef<Promise<unknown>>(Promise.resolve());

  const commitProjectContents = async (files: ProjectFile[], projectId:number, demo:boolean, signal?:AbortSignal) => {
    if (signal?.aborted) return {saved:[],failures:[]};
    const owner=demo ? null : cloudConversationAccount();
    if (!owner) return commitFileContents(files);
    // Ensure the project already exists in the cloud, then stage bytes and only publish metadata after confirmation.
    if (!(await flushCloudProjects()) || cloudConversationAccount()!==owner || signal?.aborted) return {saved:[],failures:files.map(f=>f.name)};
    const saved: ProjectFile[] = [], failures:string[]=[];
    for(const file of files) {
      if (cloudConversationAccount()!==owner || getDemoMode() || signal?.aborted) { failures.push(file.name); continue; }
      if (file.blob) {
        if (!(await uploadCloudProjectFile(projectId,file,signal))) { failures.push(file.name); continue; }
        saved.push({...file,cloudContent:true});
      } else if (file.url && /^https?:\/\//i.test(file.url)) saved.push(file);
      else failures.push(file.name);
    }
    if(failures.length&&!signal?.aborted) toast.error("项目文件未能保存到云端（单个文件最大 2.5 MB），请重试",{id:"project-cloud-upload-failed"});
    return {saved,failures};
  };
  const commitProjectsNow = (demo:boolean,list:ProjectItem[]) =>
    !demo && cloudConversationAccount() ? saveCloudProjectsNow(list) : Promise.resolve(persistProjects(demo,list));

  // 单个文件延时后写入来源。
  // 真实模式的关键顺序：先把内容真正提交进浏览器文件库/内联（等事务 oncomplete 或内联读取完成），
  // 提交 + 项目数据同步落盘都成功，才算成功并提示 —— 这样「上传后马上刷新」也读得到内容；
  // 任何一步失败就如实标成失败，绝不先显示成「已添加」。
  const finishImportedFile = async (task: ImportTask, file: PickedFile, attempt: ImportAttempt) => {
    const signal = attempt.controller.signal;
    if (signal.aborted) { settleAttempt(attempt,false); return; }
    const demo = getDemoMode();
    const switchSeq = modeSwitchSeq.current;
    if (task.localUpload) {
      const result = await commitDirectUpload(task.projectId, createCloudSourceFiles([file], { demo: false }), attempt);
      if (signal.aborted || result.stale || getDemoMode() !== demo || modeSwitchSeq.current !== switchSeq) {
        settleAttempt(attempt, false);
        return;
      }
      if (!result.added.length) {
        markImportFailed(task);
        if (!result.saveFailed) toast.error(`${file.name} 内容未能保存，未加入来源`);
        settleAttempt(attempt, false);
        return;
      }
      setImportTasks(current => current?.map(item => item.id === task.id ? { ...item, status: "done" } : item) ?? null);
      settleAttempt(attempt, true);
      return;
    }
    if (demo) {
      setImportTasks(current => current?.map(item => item.id === task.id ? { ...item, status: "done" } : item) ?? null);
      appendSourcesRef.current([file], task.projectId);
      settleAttempt(attempt, true);
      return;
    }
    if (!hasContent(file)) {
      markImportFailed(task);
      toast.error(`${task.name} 没有可保存的内容，未加入来源`, { id: "import-content-missing" });
      settleAttempt(attempt, false);
      return;
    }
    // 内容提交本身也进串行链：并发的多次提交不会同时改写同一份项目数据。
    // 整条链返回 false 表示这一次没有真正写入（切模式 / 失败），由调用方决定提示。
    const commitOne = async (): Promise<boolean> => {
      if (signal.aborted) return false;
      const { saved, failures } = await commitProjectContents(createCloudSourceFiles([file], { demo: false }),task.projectId,demo,signal);
      if (signal.aborted) {
        // These UUIDs were created by this attempt and have never been
        // published; only discard local staged bytes of the same mode.
        if (getDemoMode() === demo && modeSwitchSeq.current === switchSeq && !cloudConversationAccount()) {
          await Promise.all(saved.filter(item=>item.blob&&!item.cloudContent).map(item=>deleteFileContent(item.id)));
        }
        return false;
      }
      // 等待提交期间切走了模式 / 又切回来：这次写入针对的已是旧模式，直接作废。
      if (getDemoMode() !== demo || modeSwitchSeq.current !== switchSeq) return false;
      if (failures.length || !saved.length) return false;

      // 串行链保证此刻没有别的导入在写。基于 ref 的最新快照追加，并立刻把 ref 推进到
      // 新快照 —— 这样下一个排队的导入读到的就是「已包含本次文件」的状态，不会互相覆盖。
      const next = appendCommittedSources(projectsRef.current, task.projectId, saved, demo);
      if (!next) return false;
      // 先把「元信息 + 内容引用/内联内容」真正落盘，成功才更新界面状态：
      // 写失败就不加入来源、也不算成功，刷新后更不会冒出读不到内容的条目。
      const base=projectsRef.current;
      // Once durable project metadata is being saved, this operation cannot
      // honestly promise cancellation; don't delete a possibly committed file.
      attempt.publishing=true;
      if (!await commitProjectsNow(demo,next)) return false;
      if (getDemoMode()!==demo || modeSwitchSeq.current!==switchSeq) return false;
      const current=projectsRef.current===base?next:appendCommittedSources(projectsRef.current,task.projectId,saved,demo);
      if(!current) return false;
      projectsRef.current=current;
      setProjects(current);
      return true;
    };
    const committed = await (importCommitChain.current = importCommitChain.current.then(commitOne, commitOne));

    // 等待期间切过模式：不碰任何状态、也不提示成功（导入面板已被切模式流程清空）。
    if (signal.aborted || getDemoMode() !== demo || modeSwitchSeq.current !== switchSeq) {
      settleAttempt(attempt, false);
      return;
    }
    if (!committed) {
      markImportFailed(task);
      toast.error(`${task.name} 未能保存，请重试`, { id: "import-content-missing" });
      settleAttempt(attempt, false);
      return;
    }
    setImportTasks(current => current?.map(item => item.id === task.id ? { ...item, status: "done" } : item) ?? null);
    settleAttempt(attempt, true);
  };

  // 项目详情「上传文件」入口的原子提交。和导入面板共用同一条串行链：
  // 记录开始时的模式/序号，await 内容提交后校验，串行追加到最新状态并同步落盘。
  // 返回真正写入的来源文件列表（空数组 = 失败/切模式），由调用方决定提示成功还是失败。
  const commitDirectUpload = async (
    projectId: number,
    files: ProjectFile[],
    attempt?: ImportAttempt,
  ): Promise<DirectUploadResult> => {
    const demo = getDemoMode();
    const switchSeq = modeSwitchSeq.current;
    const signal=attempt?.controller.signal;
    const run = async (): Promise<DirectUploadResult> => {
      if(signal?.aborted)return {added:[],failed:[],stale:true};
      const { saved, failures } = await commitProjectContents(files,projectId,demo,signal);
      if(signal?.aborted){
        if(getDemoMode()===demo&&modeSwitchSeq.current===switchSeq&&(demo||!cloudConversationAccount())){
          await Promise.all(saved.filter(item=>item.blob&&!item.cloudContent).map(item=>deleteFileContent(item.id)));
        }
        return {added:[],failed:[],stale:true};
      }
      if (getDemoMode() !== demo || modeSwitchSeq.current !== switchSeq) {
        return { added: [], failed: [], stale: true };
      }
      if (!saved.length) return { added: [], failed: failures, stale: false };
      const next = appendCommittedSources(projectsRef.current, projectId, saved, demo);
      if (!next) return { added: [], failed: [...failures, ...saved.map(file => file.name)], stale: false };
      // 先真正落盘，成功才把文件加入界面：写失败就不加入来源、明确告知失败。
      const base=projectsRef.current;
      if(attempt)attempt.publishing=true;
      if (!await commitProjectsNow(demo, next)) {
        // persistProjects 已提示「项目数据保存失败」：标出来，让调用方不要再用
        // 「内容未能保存」把这条更具体的失败原因顶掉（全局同时只保留一条 toast）。
        return { added: [], failed: [...failures, ...saved.map(file => file.name)], stale: false, saveFailed: true };
      }
      if(getDemoMode()!==demo || modeSwitchSeq.current!==switchSeq) return {added:[],failed:[],stale:true};
      const current=projectsRef.current===base?next:appendCommittedSources(projectsRef.current,projectId,saved,demo);
      if(!current) return {added:[],failed:[...failures,...saved.map(f=>f.name)],stale:false};
      projectsRef.current=current;
      setProjects(current);
      return { added: saved, failed: failures, stale: false };
    };
    const result = await (importCommitChain.current = importCommitChain.current.then(run, run));
    return result as DirectUploadResult;
  };

  // Delete only the chosen record from the latest project snapshot. Serialize
  // with imports and acknowledge durable persistence before reporting success.
  const deleteProjectFile = async (projectId: number, kind: keyof ProjectFiles, fileId: string): Promise<boolean> => {
    const demo = getDemoMode(), owner = cloudConversationAccount(), switchSeq = modeSwitchSeq.current;
    const currentMode = () => getDemoMode() === demo && modeSwitchSeq.current === switchSeq && cloudConversationAccount() === owner;
    const remove = (list: ProjectItem[]) => list.map(project => {
      if (project.id !== projectId) return project;
      const files = resolveProjectFiles(project.files, demo);
      return { ...project, files: { ...files, [kind]: files[kind].filter(file => file.id !== fileId) } };
    });
    const run = async (): Promise<boolean> => {
      if (!currentMode()) return false;
      const base = projectsRef.current;
      const project = base.find(item => item.id === projectId);
      if (!project || !resolveProjectFiles(project.files, demo)[kind].some(file => file.id === fileId)) {
        toast.error("文件不存在或已删除，请刷新后重试");
        return false;
      }
      const next = remove(base);
      if (!await commitProjectsNow(demo, next)) {
        // Persistence helpers already report their specific failure, never success.
        return false;
      }
      if (!currentMode()) return false;
      const current = projectsRef.current === base ? next : remove(projectsRef.current);
      projectsRef.current = current;
      setProjects(current);
      return true;
    };
    return await (importCommitChain.current = importCommitChain.current.then(run, run)) as boolean;
  };

  const scheduleImport = (task: ImportTask, file: PickedFile, delay: number, batchId?: string) => {
    if (importAttemptsRef.current.has(task.id)) return;
    const attempt: ImportAttempt = { timer: null, controller: new AbortController(), batchId, settled:false, publishing:false };
    importAttemptsRef.current.set(task.id, attempt);
    attempt.timer = window.setTimeout(() => {
      attempt.timer = null;
      void finishImportedFile(task, file, attempt).catch(() => {
        if (!attempt.controller.signal.aborted) {
          markImportFailed(task);
          toast.error(`${task.name} 未能保存，请重试`);
        }
        settleAttempt(attempt,false);
      }).finally(() => {
        if (importAttemptsRef.current.get(task.id) === attempt) importAttemptsRef.current.delete(task.id);
      });
    }, delay);
  };

  const removeImportTask = (id: string) => {
    const task = importTasks?.find(item => item.id === id);
    if (!task || task.status === "done") return;
    const attempt = importAttemptsRef.current.get(id);
    if (attempt?.publishing) {
      toast.error("文件正在保存，暂无法取消");
      return;
    }
    if (attempt) {
      attempt.controller.abort();
      if (attempt.timer !== null) window.clearTimeout(attempt.timer);
      importAttemptsRef.current.delete(id);
      settleAttempt(attempt,false);
    }
    importContentRef.current.delete(id);
    setImportTasks(current => {
      const remaining = current?.filter(item => item.id !== id) ?? [];
      return remaining.length ? remaining : null;
    });
  };

  const retryImportTask = (id: string) => {
    const task = importTasks?.find(item => item.id === id);
    if (task?.status !== "failed" || importAttemptsRef.current.has(id)) return;
    const content = importContentRef.current.get(id) ?? { name: task.name, size: task.size };
    // 真实模式没有内容就不重试：重试成功只会往来源里塞一个读不出内容的条目。
    if (!getDemoMode() && !hasContent(content)) {
      toast.error(`${task.name} 没有可保存的内容，未加入来源`, { id: "import-content-missing" });
      return;
    }
    setImportTasks(current => current?.map(item => item.id === id ? { ...item, status: "uploading", failKind: undefined } : item) ?? null);
    scheduleImport(task, content, 1500);
  };

  const retryFailedImports = () => {
    const failed = (importTasks ?? []).filter(item => item.status === "failed" && !importAttemptsRef.current.has(item.id));
    if (!failed.length) return;
    const demo = getDemoMode();
    const retryable = failed.filter(task => demo || hasContent(importContentRef.current.get(task.id) ?? { name: task.name, size: task.size }));
    if (!retryable.length) {
      toast.error("这些文件没有可保存的内容，未加入来源", { id: "import-content-missing" });
      return;
    }
    setImportTasks(current => current?.map(item => retryable.some(task => task.id === item.id) ? { ...item, status: "uploading", failKind: undefined } : item) ?? null);
    retryable.forEach((task, index) => scheduleImport(
      task,
      importContentRef.current.get(task.id) ?? { name: task.name, size: task.size },
      1200 + index * 500,
    ));
  };

  const startFileImport = (files: PickedFile[], source: CloudSourceTab | "local", projectId: number) => {
    // 演示两种失败态（9544:34251）的规则已抽到 projects/project-files.ts
    const demo = getDemoMode();
    // 真实模式没有内容（既没有 blob 也没有 url）的文件不算导入成功：
    // 只复制名称和大小后提示「已添加」属于谎报，这里直接标成失败并明确提示。
    const contentless = demo ? [] : files.filter(file => !hasContent(file)).map(file => file.name);
    const tasks: ImportTask[] = buildImportTasks(files, source, projectId).map(task =>
      contentless.includes(task.name) ? { ...task, status: "failed" as const, failKind: "upload" as const } : task);
    setImportCollapsed(false);
    // 记录累加：新批次追加在已有记录之后，不覆盖上一批（面板关闭时为 null，等同新建列表）
    setImportTasks(current => [...(current ?? []), ...tasks]);
    const scheduled = tasks.filter(task => task.status === "uploading");
    const batchId = `import-batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (scheduled.length) importBatchesRef.current.set(batchId, { pending: scheduled.length, ok: 0 });
    tasks.forEach((task, index) => {
      importContentRef.current.set(task.id, files[index]);
      if (task.status !== "uploading") return;
      scheduleImport(task, files[index], source === "local" ? 0 : 1200 + index * 600, batchId);
    });
    // 没有内容的文件立刻说清楚，不等本批其它文件跑完。
    if (contentless.length) {
      toast.error(`${contentless.slice(0, 2).join("、")}${contentless.length > 2 ? ` 等 ${contentless.length} 个文件` : ""}没有可保存的内容，未加入来源`, { id: "import-content-missing" });
    }
  };

  const clearImportAttempts = () => {
    importBatchesRef.current.clear();
    for(const attempt of importAttemptsRef.current.values()){
      attempt.controller.abort();
      if(attempt.timer!==null)window.clearTimeout(attempt.timer);
    }
    importAttemptsRef.current.clear();
    importContentRef.current.clear();
  };
  const resetImports = () => { clearImportAttempts(); setImportTasks(null); };
  useEffect(() => clearImportAttempts, []);

  return {
    resetImports, removeImportTask, startFileImport, commitDirectUpload, deleteProjectFile,
    importTasks, importCollapsed, setImportCollapsed, retryImportTask, retryFailedImports,
  };
}
