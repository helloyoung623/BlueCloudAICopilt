import { cloudConversationAccount } from "../chat/cloud-conversations";
import { queueCloudProjects } from "./cloud-projects";
import { useRef, useCallback } from "react";
import { toast } from "../toast";
import type { ProjectItem } from "./types";
import { getDemoMode, loadStoredList, saveJSON, scopedKeyFor } from "../mode-data.ts";
import { toStoredProjects, toStoredProjectsWithContent, loadPendingFileContents, applyFileContents } from "./project-file-persistence.ts";
import type { StoredProjectItem } from "./project-file-persistence.ts";
import { APP_PROJECTS_KEY } from "../mode-snapshot";

export function useProjectPersistence({
    setProjects
}: {
  setProjects: React.Dispatch<React.SetStateAction<ProjectItem[]>>;
}) {
  // 文件内容写入是异步的：按模式各记一个序号，丢掉同一模式里过期的写入。
  // 分模式而不是全局，是为了让「切走旧模式的最后一次落盘」不被新模式的新写入顶掉。
  const cloudReal = useRef(Boolean(cloudConversationAccount()));
  const projectSaveSeq = useRef<{ real: number; demo: number }>({ real: 0, demo: 0 });

  // 项目落盘：先同步写元信息（切模式 / 刷新至少不丢条目），再异步把 Blob 写进 IndexedDB。
  // 返回「同步落盘是否成功」—— 导入流程必须据此才能提示成功，绝不能在写失败时谎报成功。
  // 导入的文件在 commitFileContents 阶段已经把内容确认到 IndexedDB 或内联 data URL，
  // 所以同步这一步落下的就是完整内容，写成功了「立即刷新」就读得到。
  const persistProjects = useCallback((demo: boolean, list: ProjectItem[], notify = true): boolean => {
    if (!demo && cloudReal.current) return queueCloudProjects(list, notify);
    const key = scopedKeyFor(demo, APP_PROJECTS_KEY);
    const seq = ++projectSaveSeq.current[demo ? "demo" : "real"];
    const previous = loadStoredList<StoredProjectItem>(key) ?? [];
    // 同步写入：与已有存储合并，内容描述不会被降级成纯元信息。
    const written = saveJSON(key, toStoredProjects(list, previous));
    if (!written) {
      if (notify) toast.error("项目数据保存失败：浏览器存储空间不足，请清理后重试", { id: "project-save-failed" });
      return false;
    }
    void toStoredProjectsWithContent(list, previous).then(({ projects: stored, failures }) => {
      if (seq !== projectSaveSeq.current[demo ? "demo" : "real"]) return;
      if (!saveJSON(key, stored)) {
        if (notify) toast.error("项目数据保存失败：浏览器存储空间不足，请清理后重试", { id: "project-save-failed" });
      }
      if (notify && failures.length) {
        const names = failures.slice(0, 2).join("、");
        toast.error(`${names}${failures.length > 2 ? ` 等 ${failures.length} 个文件` : ""}内容保存失败，刷新后可能无法读取`, { id: "project-file-save-failed" });
      }
    });
    return true;
  }, []);

  // 刷新 / 切模式后，内容还在 IndexedDB 里的文件要异步取回来（取不到就标成内容缺失）。
  const hydrateProjectFiles = useCallback((list: ProjectItem[], demo: boolean) => {
    if (!demo && cloudReal.current) return;
    const pending = list.some(project => project.files
      && [...project.files.sources, ...project.files.artifacts].some(file => file.contentPending));
    if (!pending) return;
    void loadPendingFileContents(list).then(({ loaded, missing }) => {
      if (getDemoMode() !== demo) return;
      if (!loaded.size && !missing.length) return;
      setProjects(current => applyFileContents(current, loaded).map(project => project.files
        ? {
          ...project,
          files: {
            sources: project.files.sources.map(file => missing.includes(file.id) && file.contentPending ? { ...file, contentPending: undefined, contentMissing: true } : file),
            artifacts: project.files.artifacts.map(file => missing.includes(file.id) && file.contentPending ? { ...file, contentPending: undefined, contentMissing: true } : file),
          },
        }
        : project));
    });
  }, []);

  return {
    persistProjects, hydrateProjectFiles,
  };
}
