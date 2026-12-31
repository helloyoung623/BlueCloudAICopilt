import { SystemIcon } from "../components/ui/system-icon";
import { useEffect, useRef, useState } from "react";
import { SheetTrigger } from "../components/ui/sheet";
import { TaskArtifactsButton } from "../components/task-artifacts";
import { downloadWithToast } from "./report-file";
import type { LocatedTaskArtifact } from "../components/task-artifacts";
import { RenameTaskDialog, TaskOperationsMenu } from "../sidebar/Sidebar";
import { CreateProjectDialog, showArchiveToast } from "../projects/ProjectViews";
import type { HistoryItem } from "../chat/types";
import type { ProjectItem } from "../projects/types";
import { useLocale } from "../i18n";

function ChatHeader({ title, projectBreadcrumb, projectOverview, menuAction, actions, sidebarOpen, onSidebarToggle, onNewChat, mobile = false }: {
  mobile?: boolean;
  title?: string;
  projectBreadcrumb?: { projectName: string; taskName: string; onSelectProject: () => void };
  projectOverview?: { name: string; onOpenProjects: () => void };
  menuAction?: React.ReactNode;
  actions?: React.ReactNode;
  sidebarOpen?: boolean;
  onSidebarToggle?: () => void;
  onNewChat?: () => void;
}) {
  const { t } = useLocale();
  return (
    <div data-chat-header className={`relative z-30 flex h-[48px] min-h-[48px] w-full shrink-0 items-center bg-transparent px-[var(--bc-space-16)] py-[var(--bc-space-8)] ${projectOverview ? "gap-[var(--bc-space-8)]" : "gap-[var(--bc-space-12)]"}`}>
      {(mobile || !sidebarOpen) && (
        <div className={`flex shrink-0 items-center gap-[var(--bc-space-8)] ${mobile ? "" : "ml-[var(--bc-space-4)]"}`}>
          {mobile ? (
            <>
              <SheetTrigger asChild>
                <button type="button" data-sidebar-expand-trigger aria-label={t("展开导航")} className="relative z-10 flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]">
                  <SystemIcon alt="" src="/assets/81b0c.svg" />
                </button>
              </SheetTrigger>
              <button type="button" onClick={onNewChat} aria-label={t("新建对话")} className="relative z-10 flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]">
                <SystemIcon alt="" src="/assets/200cc.svg" />
              </button>
            </>
          ) : (
            <>
              <button data-sidebar-expand-trigger className="relative z-10 flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]" onClick={onSidebarToggle} aria-label={t("展开侧边栏")}>
                <span aria-hidden className="relative size-[16px] shrink-0">
                  <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/0c886.svg" />
                </span>
              </button>
              <button className="relative z-10 flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]" onClick={onNewChat} aria-label={t("新建对话")}>
                <span aria-hidden className="relative size-[16px] shrink-0">
                  <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/a4798.svg" />
                </span>
              </button>
            </>
          )}
        </div>
      )}
      {(projectOverview || projectBreadcrumb || title || menuAction) && (
        <div data-header-title-group className="flex min-w-0 shrink items-center gap-[var(--bc-space-8)]">
          {projectOverview ? (
            <div data-header-breadcrumb className="flex min-w-0 shrink items-center gap-[var(--bc-space-8)] px-[var(--bc-space-4)]">
              <button type="button" onClick={projectOverview.onOpenProjects} className="shrink-0 cursor-pointer bg-transparent p-[var(--bc-space-none)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)] hover:text-[color:var(--bc-content-primary)]">{t("项目")}</button>
              <span aria-hidden className="shrink-0 text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-quaternary)]">/</span>
              <span data-header-title className="min-w-0 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{projectOverview.name}</span>
            </div>
          ) : projectBreadcrumb ? (
            <div data-header-breadcrumb className="flex min-w-0 shrink items-center gap-[var(--bc-space-8)] px-[var(--bc-space-4)]">
              <button type="button" onClick={projectBreadcrumb.onSelectProject} className="min-w-0 shrink cursor-pointer truncate rounded-[var(--bc-radius-4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)] hover:text-[color:var(--bc-content-primary)] focus-visible:outline-2 focus-visible:outline-[var(--bc-line-color-default)]">
                {projectBreadcrumb.projectName}
              </button>
              <span aria-hidden className="shrink-0 text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-quaternary)]">/</span>
              <span data-header-title className="min-w-0 shrink truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
                {projectBreadcrumb.taskName}
              </span>
            </div>
          ) : title ? (
            <p data-header-title className="min-w-0 truncate text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{title}</p>
          ) : null}
          {menuAction}
        </div>
      )}
      <div className="min-w-0 flex-1" />
      {actions}
    </div>
  );
}

function TaskHeaderArtifacts({ projects, artifacts, onLocateArtifact, onUploadArtifactToProject, onCreateProjectForUpload }: {
  projects: ProjectItem[];
  artifacts: LocatedTaskArtifact[];
  onLocateArtifact: (artifact: LocatedTaskArtifact) => void;
  onUploadArtifactToProject?: (artifact: LocatedTaskArtifact, projectId: number) => void;
  onCreateProjectForUpload?: () => void;
}) {
  const { t } = useLocale();
  return (
    <TaskArtifactsButton
      artifacts={artifacts}
      onLocate={onLocateArtifact}
      onDownload={artifact => void downloadWithToast(artifact, t)}
      projects={projects.filter(project => !project.archived).map(project => ({ id: project.id, name: project.name }))}
      onUploadToProject={onUploadArtifactToProject}
      onCreateProject={onCreateProjectForUpload}
    />
  );
}

function TaskHeaderMenu({ task, projects, setHistory, setProjects, onRequestDeleteTask }: {
  task: HistoryItem;
  projects: ProjectItem[];
  setHistory: React.Dispatch<React.SetStateAction<HistoryItem[]>>;
  setProjects: React.Dispatch<React.SetStateAction<ProjectItem[]>>;
  // 删除任务先弹确认（Figma 459:38570），由 App 层执行真正的删除
  onRequestDeleteTask: (id: number) => void;
}) {
  const { t } = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!(event.target instanceof Node)) return;
      if (triggerRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[data-operation-menu]")) return;
      setMenuOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [menuOpen]);

  const updateTask = (updates: Partial<HistoryItem>) => {
    setHistory(items => items.map(item => item.id === task.id ? { ...item, ...updates } : item));
  };

  return (
    <div className="relative z-10 flex shrink-0 items-center gap-[var(--bc-space-8)]">
      <button
        ref={triggerRef}
        type="button"
        aria-label={t("任务操作")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen(open => !open)}
        className={`flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)] ${menuOpen ? "bg-[var(--bc-bg-gray-hover)]" : ""}`}
      >
        <span aria-hidden className="relative size-[16px] shrink-0">
          <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/bbe3b.svg" />
        </span>
      </button>
      {menuOpen && (
        <TaskOperationsMenu
          ref={menuRef}
          anchor={triggerRef.current}
          align="start"
          gap={4}
          task={task}
          projects={projects}
          onTogglePin={() => updateTask({ pinned: !task.pinned })}
          onRename={() => setRenameOpen(true)}
          onMove={projectId => updateTask({ projectId })}
          onCreateProject={() => setCreateProjectOpen(true)}
          onArchive={() => {
            updateTask({ archived: true });
            showArchiveToast(() => updateTask({ archived: false }), t);
          }}
          onDelete={() => onRequestDeleteTask(task.id)}
          onClose={() => setMenuOpen(false)}
        />
      )}
      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        onCreate={project => {
          const id = Date.now();
          setProjects(current => [...current, { ...project, id }]);
          updateTask({ projectId: id });
        }}
      />
      <RenameTaskDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        title={task.title}
        onSubmit={title => updateTask({ title })}
      />
    </div>
  );
}

// ── views ─────────────────────────────────────────────────────────────────────


export { ChatHeader, TaskHeaderMenu, TaskHeaderArtifacts };
