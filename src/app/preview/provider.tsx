import { createContext, useContext, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import { cloudConversationAccount } from "../chat/cloud-conversations";
import { ownsAttachment } from "../chat/materials";
import { isCloudReportDeleted, readCloudReportBlob, readLocalReport } from "../chat/report-file";
import type { ChatAttachment } from "../components/attachment-tray";
import type { TaskArtifact } from "../components/task-artifacts";
import { getDemoMode } from "../mode-data";
import { isProjectDemoFileAssetUrl, projectDemoAssetUrl } from "../components/project-demo-file-catalog";
import { getModelToken } from "../model-store";
import { downloadCloudProjectFile } from "../projects/cloud-project-files";
import { getFileContent } from "../projects/file-content-store";
import { isDemoFileArtifactId } from "./demo-files";
import { ensureDemoFileBytes, isDemoArtifactDeleted } from "./demo-file-bytes";
import { cancelPreheatedRenderer, loadRendererCode, preheatRenderer, rendererHint } from "./renderer-loader";
import type { ProjectFile, ProjectFiles, ProjectItem } from "../projects/types";

type Source = { artifact: TaskArtifact } | { file: ProjectFile; group: keyof ProjectFiles } |
  { attachment: ChatAttachment; siblings?: ChatAttachment[] };
type Scope = { demo: boolean; owner: string | null; project?: ProjectItem; view: string };
type Trigger = (source: Source) => HTMLAttributes<HTMLElement>;
const Context = createContext<Trigger>(() => ({}));
export const usePreview = () => useContext(Context);
export const imageName = /\.(png|jpe?g|webp)$/i;
const nameOf = (source: Source) => ("artifact" in source ? source.artifact : "attachment" in source ? source.attachment : source.file).name;
// 项目「来源 / 产物」与演示产物卡片的静态合成文件：只在演示模式下可预览。
const isDemoProjectAsset = (file: ProjectFile) => getDemoMode() && isProjectDemoFileAssetUrl(file.url);
const demoProjectArtifactUrl = (id: string) => getDemoMode() ? projectDemoAssetUrl(id) : null;

function available(source: Source) {
  if (!/\.(pdf|docx|xlsx|pptx|md|eml|msg)$/i.test(nameOf(source)) && !imageName.test(nameOf(source))) return false;
  if ("artifact" in source) {
    if(source.artifact.deleted || isDemoArtifactDeleted(source.artifact.id)) return false;
    // 演示模式原有的示例文件：字节在演示模式的浏览器文件库里，按需取回。
    if (isDemoFileArtifactId(source.artifact.id) || demoProjectArtifactUrl(source.artifact.id)) return true;
    return ["report", "cloud-report"].includes(source.artifact.source ?? "");
  }
  if ("file" in source) {
    if (source.file.isFolder) return false;
    if (isDemoProjectAsset(source.file)) return true;
    return !source.file.url && !!(source.file.blob || source.file.cloudContent || source.file.contentPending || source.file.contentMissing);
  }
  const a = source.attachment;
  return a.status === "ready" && !!(a.projectScope || (!a.origin && a.file instanceof File && a.file.size));
}

async function read(source: Source, scope: Scope, signal: AbortSignal): Promise<Blob | null> {
  const { project, demo, owner } = scope;
  if ("artifact" in source) {
    const { artifact } = source;
    if (artifact.deleted) return null;
    if (isDemoFileArtifactId(artifact.id)) return owner ? null : ensureDemoFileBytes(artifact.id);
    const demoUrl = demoProjectArtifactUrl(artifact.id);
    if (demoUrl) {
      if (owner) return null;
      const response = await fetch(demoUrl, { signal });
      return response.ok ? response.blob() : null;
    }
    if (artifact.source === "report") return owner ? null : readLocalReport(artifact);
    if (!owner || isCloudReportDeleted(owner, artifact.id)) return null;
    const blob = await readCloudReportBlob(artifact, owner, signal);
    return isCloudReportDeleted(owner, artifact.id) ? null : blob;
  }
  if ("attachment" in source) {
    const a = source.attachment;
    const binding = a.projectScope;
    if (!binding) return ownsAttachment(a.file, demo, owner) && a.file.name === a.name && a.file.size === a.size ? a.file : null;
    if (!project || binding.projectId !== project.id || binding.owner !== owner || binding.demo !== demo ||
        !a.origin || binding.origin !== a.origin || !/^(项目资料|产物):/.test(a.origin)) return null;
    const group = a.origin.startsWith("项目资料:") ? "sources" : "artifacts";
    const id = a.origin.slice(a.origin.indexOf(":") + 1);
    const file = project.files?.[group].find(f => f.id === id && f.name === a.name);
    return file ? read({ file, group }, scope, signal) : null;
  }
  const { file, group } = source;
  // 演示模式的项目可能没有落盘 files，界面用 DEMO_PROJECT_FILES 兜底；静态合成资源只读且仅演示可见，
  // 列表里「停用」的样例也应能打开查看内容，不受真实模式 enabled 校验影响。
  const demoAsset = isDemoProjectAsset(file);
  const listed = demoAsset || Boolean(project?.files?.[group]?.some(f => f.id === file.id && f.name === file.name && f.status === "enabled"));
  if (!project || project.archived || file.isFolder || !listed || (file.status !== "enabled" && !demoAsset)) return null;
  if (file.cloudContent) {
    const token = getModelToken();
    return owner && token && !demo ? downloadCloudProjectFile(file.id, { projectId: project.id, group, signal, owner, token, preview: true }) : null;
  }
  if (isDemoProjectAsset(file)) {
    const response = await fetch(file.url!, { signal });
    return response.ok ? response.blob() : null;
  }
  return owner ? null : file.blob ?? (file.contentPending ? getFileContent(file.id) : null);
}

export type PreviewReferenceSource =
  | { kind:"artifact"; artifact:TaskArtifact }
  | { kind:"project"; projectId:number; group:keyof ProjectFiles; file:ProjectFile };
export type PreviewRequest = { references?: PreviewReferenceSource[]; key: number; embedded?: boolean; reportId?: string; artifact?: TaskArtifact; index: number; kind: "image" | "document"; names: string[]; trigger: HTMLElement | null;
  load: (signal: AbortSignal) => Promise<File[]>; loadOne: (index: number, signal: AbortSignal) => Promise<File>; current: () => boolean };

export function PreviewProvider({ children, onChange, ...scope }: Scope & {
  children: ReactNode;
  onChange: (request: PreviewRequest | null) => void;
}) {
  const sequence = useRef(0);
  const warm = useRef<{ element: HTMLElement; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const cancelWarm = (element?: HTMLElement) => {
    if (!warm.current || (element && warm.current.element !== element)) return;
    clearTimeout(warm.current.timer);
    warm.current = null;
    cancelPreheatedRenderer();
  };
  const { owner, demo, project, view } = scope;
  useLayoutEffect(() => {
    onChange(null);
    cancelWarm();

    function closeOnSession(e: StorageEvent) {
      if (!e.key || e.key === "wb:login-session" || e.key === "wb:demo-mode") onChange(null);
    }
    window.addEventListener("storage", closeOnSession);
    return () => { cancelWarm(); window.removeEventListener("storage", closeOnSession); };
  }, [owner, demo, view, project?.id, project?.archived, project?.files, onChange]);

  const trigger: Trigger = source => {
    if (!available(source)) return {};
    const format = rendererHint(nameOf(source));
    const scheduleWarm = (element: HTMLElement) => {
      if (!format) return;
      cancelWarm();
      warm.current = { element, timer: setTimeout(() => {
        if (element.isConnected && (element.matches(":hover") || document.activeElement === element)) preheatRenderer(format);
      }, 180) };
    };
    const open = (trigger: HTMLElement) => {
      if (format) void loadRendererCode(format).catch(() => {});
      cancelWarm();
      const current = () => getDemoMode() === demo && cloudConversationAccount() === owner && (!("artifact" in source) || (!source.artifact.deleted && !isDemoArtifactDeleted(source.artifact.id) && (!owner || !isCloudReportDeleted(owner,source.artifact.id))));
      const group = "attachment" in source && imageName.test(source.attachment.name)
        ? source.siblings?.filter(a => imageName.test(a.name) && available({ attachment: a })) : undefined;
      const sources = group?.length ? group.map(attachment => ({ attachment })) : [source];
      const loadOne = async (index: number, signal: AbortSignal) => {
        const item = sources[index];
        if (!item || !current() || signal.aborted) throw Error();
        const blob = await read(item, scope, signal);
        if (!current() || signal.aborted || !blob?.size) throw Error();
        return new File([blob], nameOf(item), { type: blob.type });
      };
      const references: PreviewReferenceSource[] = sources.flatMap((item): PreviewReferenceSource[] => {
        if ("artifact" in item) return [{kind:"artifact",artifact:item.artifact}];
        if ("attachment" in item) return [];
        return project ? [{kind:"project",projectId:project.id,group:item.group,file:item.file}] : [];
      });
      onChange({
        references,
        key: ++sequence.current,
        kind: imageName.test(nameOf(source)) ? "image" : "document", names: sources.map(nameOf), trigger, loadOne,
        reportId: "artifact" in source ? source.artifact.id : undefined,
        artifact: "artifact" in source ? source.artifact : undefined,
        current,
        index: "attachment" in source && group ? Math.max(0, group.indexOf(source.attachment)) : 0,
        load: signal => Promise.all(sources.map((_, index) => loadOne(index, signal))),
      });
    };
    return {
      role: "button", tabIndex: 0, "aria-label": "预览 " + nameOf(source),
      onPointerEnter(event) { if (event.pointerType === "mouse") scheduleWarm(event.currentTarget); },
      onPointerLeave(event) { cancelWarm(event.currentTarget); },
      onFocus(event) { if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) scheduleWarm(event.currentTarget); },
      onBlur(event) { cancelWarm(event.currentTarget); },
      onClick(event) { if (!(event.target as HTMLElement).closest("button")) open(event.currentTarget); },
      onKeyDown(event) {
        if (event.target === event.currentTarget && ["Enter", " "].includes(event.key)) {
          event.preventDefault();
          open(event.currentTarget);
        }
      },
    };
  };
  return <Context.Provider value={trigger}>{children}</Context.Provider>;
}
