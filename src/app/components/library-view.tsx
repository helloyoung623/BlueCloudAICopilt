import { getAttachmentIconName } from "./attachment-file-icon";
import { usePreview } from "../preview/provider";
import { useCallback, useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { toast } from "../toast";
import { OperationMenu } from "./operation-menu";
import { downloadWithToast } from "../chat/report-file";
import { SmallTip } from "./task-artifacts";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";
import { ListPageHeader } from "./list-page-header";
import { FileFilterButton, hasActiveFileFilters, matchFileFilters } from "./file-filter";
import type { FileFormat, TimeFilter } from "./file-filter";
import { resolveLibraryEmptyState } from "./library-empty-state";
import type { LibraryRecoveryAction } from "./library-empty-state";
import { useLocale } from "../i18n";
import { useDemoMode } from "../demo-mode";
import { makeExampleFiles } from "./library-example-files";
import type { LibraryFile } from "./library-example-files";
import { clampWorkbenchName, WORKBENCH_NAME_MAX_LENGTH } from "../workbench/navigation-store";
import "./library-view.css";

const actions = [
  { label: "重命名", icon: "e2b81" },
  { label: "定位到消息位置", icon: "locate-message" },
  { label: "添加到任务", icon: "7f5ce" },
  { label: "下载", icon: "1d2af" },
  { label: "上传到项目", icon: "1d8f2" },
  { label: "删除", icon: "5ff6b" },
];

// 来源显示：项目下的任务产物「项目名称/任务名称」，项目名与任务名各最多 5 个字，超出以 … 截断。
// 独立任务名（无 /）保持原样。
const SOURCE_SEGMENT_MAX = 5;
function formatSource(source: string) {
  if (!source.includes("/")) return source;
  return source.split("/").map(segment => {
    const chars = Array.from(segment);
    return chars.length > SOURCE_SEGMENT_MAX ? chars.slice(0, SOURCE_SEGMENT_MAX).join("") + "…" : segment;
  }).join("/");
}

function FileIcon({ icon }: { icon: string }) {
  return <span className="relative block size-[24px] shrink-0 overflow-hidden">
    <img alt="" src={`/assets/${icon}.svg`} className="block size-[24px] max-w-none" />
  </span>;
}

export function LibraryView({ active, onAddToTask, onLocateMessage, workbenchFiles, onRenameWorkbench, onRenameReport, onDeleteWorkbench, onDeleteReport, onDownloadWorkbench, onOpenWorkbench, projects, onUploadToProject, onCreateProject }: {
  active: boolean;
  onAddToTask?: (file: LibraryFile) => void;
  /** 「定位到消息位置」：交给上层打开来源任务并滚动到文件所在消息 */
  onLocateMessage?: (file: LibraryFile) => void;
  /** 工作台产物行（由 App 从 Artifact + 生成任务派生，显示在列表最上面） */
  workbenchFiles?: LibraryFile[];
  onRenameWorkbench?: (file: LibraryFile, name: string) => void;
  onRenameReport?: (file: LibraryFile, name: string) => void;
  onDeleteWorkbench?: (file: LibraryFile) => void;
  onDeleteReport?: (file: LibraryFile) => void;
  onDownloadWorkbench?: (file: LibraryFile) => void;
  onOpenWorkbench?: (file:LibraryFile)=>void;
  /** 「上传到项目」二级菜单的目标项目（真实项目列表） */
  projects: { id: number; name: string }[];
  onUploadToProject: (file: LibraryFile, projectId: number) => void;
  /** 「上传到项目 → 新建项目」：交给上层唤起创建项目弹窗 */
  onCreateProject: () => void;
}) {
  const preview = usePreview();
  const { t, locale } = useLocale();
  const { isDemoMode } = useDemoMode();
  // 示例文件只属于演示模式；真实模式基础列表为空，由上层传入真实云端报告及工作台条目。
  // 两种模式的文件各自保存在内存快照里：切换不丢改动，不写 localStorage、不动真实数据。
  const scope = isDemoMode ? "demo" : "real";
  const [filesByMode, setFilesByMode] = useState<{ demo: LibraryFile[]; real: LibraryFile[] }>(() => ({ demo: makeExampleFiles(), real: [] }));
  const files = filesByMode[scope];
  const setFiles = useCallback((updater: (current: LibraryFile[]) => LibraryFile[]) => {
    setFilesByMode(prev => ({ ...prev, [scope]: updater(prev[scope]) }));
  }, [scope]);
  const [query, setQuery] = useState("");
  const [selectedFormats, setSelectedFormats] = useState<FileFormat[]>([]);
  const [timeFilter, setTimeFilter] = useState<TimeFilter>(null);
  const [menu, setMenu] = useState<{ file: LibraryFile; anchor: HTMLButtonElement } | null>(null);
  const [projectAnchor, setProjectAnchor] = useState<HTMLButtonElement | null>(null);
  const [dialog, setDialog] = useState<{ type: "rename" | "delete"; file: LibraryFile } | null>(null);
  const [draftName, setDraftName] = useState("");
  // 工作台名称沿用工作台的 10 字上限，普通文件仍为 30 字
  const renameLimit = dialog?.file.workbenchId ? WORKBENCH_NAME_MAX_LENGTH : 30;
  const viewRef = useRef<HTMLDivElement>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const projectCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openProjectMenu = (anchor: HTMLButtonElement) => {
    if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current);
    setProjectAnchor(anchor);
  };
  const deferCloseProjectMenu = () => {
    if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current);
    projectCloseTimer.current = setTimeout(() => setProjectAnchor(null), 140);
  };
  useEffect(() => () => {
    if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current);
  }, []);

  useEffect(() => {
    if (active) return;
    setMenu(null);
    setProjectAnchor(null);
    setDialog(null);
  }, [active]);

  // 模式切换时收起当前模式的浮层与弹窗，避免上一模式的文件操作落到新模式。
  useEffect(() => {
    setMenu(null);
    setProjectAnchor(null);
    setDialog(null);
  }, [scope]);

  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.anchor.contains(event.target) && !rowMenuRef.current?.contains(event.target) && !projectMenuRef.current?.contains(event.target)) {
        setMenu(null);
        setProjectAnchor(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenu(null);
      setProjectAnchor(null);
      menu.anchor.focus();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const allFiles = [...(workbenchFiles ?? []), ...files];
  const visible = allFiles.filter(file => matchFileFilters(file, { query, formats: selectedFormats, timeFilter }));
  // 无结果时给什么文案、给哪个恢复操作，由这一处判定；组件只负责执行恢复动作。
  const emptyState = resolveLibraryEmptyState({
    totalCount: allFiles.length,
    query,
    filtersActive: hasActiveFileFilters(selectedFormats, timeFilter),
  });
  const recovery = emptyState.recovery;

  // 恢复操作只改当前搜索/筛选条件，不删文件、不重载页面、不动文件顺序
  const applyRecovery = (action: LibraryRecoveryAction) => {
    if (action === "clear-search") {
      setQuery("");
      return;
    }
    if (action === "reset-filters") {
      setSelectedFormats([]);
      setTimeFilter(null);
      return;
    }
    setQuery("");
    setSelectedFormats([]);
    setTimeFilter(null);
  };

  const chooseAction = (action: string, file: LibraryFile) => {
    setMenu(null);
    if (action === "重命名") {
      setDraftName(file.workbenchId ? clampWorkbenchName(file.name) : file.name);
      setDialog({ type: "rename", file });
    } else if (action === "删除") {
      setDialog({ type: "delete", file });
    } else if (action === "添加到任务") {
      onAddToTask?.(file);
    } else if (action === "定位到消息位置") {
      // 未传回调的调用方：给明确提示，不静默什么都不做。
      if (onLocateMessage) onLocateMessage(file);
      else toast.info(t("无法定位来源消息"));
    } else if (action === "下载" && file.workbenchId) {
      onDownloadWorkbench?.(file);
    } else if (action === "下载" && file.cloudReport) {
      void downloadWithToast(file.cloudReport.artifact, t);
    } else if (action === "下载" && file.demoFile) {
      // 演示模式原有的示例文件：下载的就是那份真实字节。
      void downloadWithToast(file.demoFile, t);
    } else {
      toast.info(`${t(action)} ${t("为交互示例，未连接真实文件或任务")}`);
    }
  };

  return (
    <div ref={viewRef} className="library-surface library-view">
      <div className="mx-auto w-full max-w-[960px]">
        <ListPageHeader
          title={t("资料库")}
          query={query}
          onQueryChange={setQuery}
          searchPlaceholder={t("搜索文件名称")}
          searchAriaLabel={t("搜索文件名称")}
        >
          <FileFilterButton
            active={active}
            selectedFormats={selectedFormats}
            onFormatsChange={setSelectedFormats}
            timeFilter={timeFilter}
            onTimeFilterChange={setTimeFilter}
          />
        </ListPageHeader>
      </div>

      <div className="library-list">
        {visible.length ? <div className="library-scroll">
          <table className="library-table">
            <colgroup><col /><col className="library-col-source" /><col className="library-col-time" /><col className="library-col-size" /></colgroup>
            <thead><tr><th>{t("文件名")}</th><th className="library-col-source">{t("来源")}</th><th className="library-col-time">{t("更新时间")}</th><th className="library-col-size">{t("大小")}</th></tr></thead>
            <tbody>{visible.map(file => { const artifact = file.cloudReport?.artifact ?? file.demoFile; const { onClick: rowClick, ...open } = artifact ? preview({ artifact }) : {}; const openWorkbench = file.workbenchId && onOpenWorkbench ? () => onOpenWorkbench(file) : undefined; return <tr key={file.id} onClick={openWorkbench ? event => { if (!(event.target as HTMLElement).closest("button")) openWorkbench(); } : rowClick} className={open.role || openWorkbench ? "cursor-pointer" : undefined} data-library-workbench={file.workbenchId || undefined} data-menu-open={menu?.file.id === file.id || undefined}>
              <td><div className="library-filename"><FileIcon icon={file.workbenchId ? file.icon : getAttachmentIconName(file.name.split(".").pop() ?? "",24)} /><SmallTip label={file.name} side="top" className="max-w-[calc(100vw-16px)] whitespace-normal break-all"><span tabIndex={0} {...open} className="min-w-0 max-w-full truncate" {...(openWorkbench ? { role: "button", "aria-label": `打开工作台 ${file.name}`, onKeyDown: (event: React.KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openWorkbench(); } } } : {})}>{file.name}</span></SmallTip></div>
                <button type="button" aria-label={`${t("文件操作")} ${file.name}`} aria-haspopup="menu" aria-expanded={menu?.file.id === file.id} onClick={event => { setProjectAnchor(null); setMenu(current => current?.file.id === file.id ? null : { file, anchor: event.currentTarget }); }} className="library-row-action"><img src="/assets/64110.svg" alt="" /></button>
              </td>
              <td className="library-col-source truncate" title={file.source}>{formatSource(file.source)}</td>
              <td className="library-col-time">{format(file.modified, "yyyy/MM/dd")}</td>
              <td className="library-col-size">{file.size}</td>
            </tr>; })}</tbody>
          </table>
        </div> : <div className={`library-empty${recovery ? " library-empty-recovery" : ""}`}>
          <img src="/assets/c0d09.png" alt="" />
          <span>{t(emptyState.title)}</span>
          {recovery && <button type="button" className="library-empty-action" onClick={() => applyRecovery(recovery.action)}>{t(recovery.label)}</button>}
        </div>}
      </div>

      {active && menu && <OperationMenu ref={rowMenuRef} anchor={menu.anchor} align="end" gap={4} role="menu" onMouseEnter={() => { if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current); }} className="library-surface w-[192px] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
        {actions.map(action => {
          const disabled = Boolean(menu.file.cloudReport && action.label === "重命名" && !onRenameReport);
          const isProject = action.label === "上传到项目";
          return <button key={action.label} type="button" role="menuitem" disabled={disabled} aria-haspopup={isProject ? "menu" : undefined} aria-expanded={isProject ? Boolean(projectAnchor) : undefined}
            onMouseEnter={isProject && !disabled ? event => openProjectMenu(event.currentTarget) : undefined}
            onMouseLeave={isProject && !disabled ? deferCloseProjectMenu : undefined}
            onClick={event => {
              if (disabled) return;
              if (isProject) { openProjectMenu(event.currentTarget); return; }
              chooseAction(action.label, menu.file);
            }} className={`flex h-[44px] w-full items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] text-left disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent ${isProject && projectAnchor ? "bg-[var(--bc-bg-gray-hover)]" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}>
            <img src={`/assets/${action.icon}.svg`} alt="" /><span className="flex-1">{t(action.label)}</span>{isProject && <img src="/assets/chevron-right-line.svg" alt="" aria-hidden />}
          </button>;
        })}
      </OperationMenu>}
      {active && menu && projectAnchor && <OperationMenu ref={projectMenuRef} anchor={projectAnchor} submenu role="menu" aria-label={t("选择项目")} onMouseEnter={() => { if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current); }} onMouseLeave={deferCloseProjectMenu} className="library-surface w-[232px] overflow-hidden rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
        <div className="flex max-h-[480px] flex-col overflow-y-auto py-[var(--bc-space-s1)]">
          {projects.length === 0 && (
            <div className="px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">{t("暂无项目")}</div>
          )}
          {projects.map(project => (
            <button key={project.id} type="button" role="menuitem" onClick={() => {
              const file = menu.file;
              setProjectAnchor(null);
              setMenu(null);
              // 与输入框「选产物/云盘文件」一致：进入文件导入面板，完成后写入该项目的「来源」
              onUploadToProject(file, project.id);
            }} className="flex w-full cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[11px] text-left hover:bg-[var(--bc-bg-gray-hover)]">
              <img src="/assets/d95df.svg" alt="" className="shrink-0" />
              <span className="min-w-0 flex-1 truncate" title={project.name}>{project.name}</span>
            </button>
          ))}
          <div className="relative h-px w-full"><img src="/assets/4b9c6.svg" alt="" className="absolute left-0 top-0" /></div>
          <button type="button" role="menuitem" onClick={() => {
            setProjectAnchor(null);
            setMenu(null);
            onCreateProject();
          }} className="flex w-full cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[11px] text-left hover:bg-[var(--bc-bg-gray-hover)]">
            <img src="/assets/eede2.svg" alt="" className="shrink-0" />{t("新建项目")}
          </button>
        </div>
      </OperationMenu>}
      <Dialog open={active && dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}>
        <DialogContent aria-describedby={undefined} className={`library-surface library-dialog w-[calc(100%-32px)] max-w-[480px] gap-[var(--bc-space-none)] overflow-hidden border-0 bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] ${dialog?.type === "delete" ? "rounded-[var(--bc-radius-r3)]" : "rounded-[var(--bc-radius-r4)]"}`}>
          {dialog?.type === "delete" ? <>
            <div className="flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
              <img src="/assets/dialog-delete-icon.svg" alt="" className="size-[24px] shrink-0" />
              <DialogTitle className="flex-1 text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">{t("确定删除？")}</DialogTitle>
              <DialogClose aria-label={t("关闭")} className="relative flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]">
                <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
              </DialogClose>
            </div>
            <p className="px-[var(--bc-space-s4)] pb-[var(--bc-space-none)] pl-[var(--bc-space-s8)] pt-[var(--bc-space-s4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{locale === "en" ? `${t("确认删除文件")}${dialog.file.name}${t("删除后将不可恢复。")}` : `确认删除“${dialog.file.name}”吗？删除后将不可恢复。`}</p>
            <div className="flex items-center justify-end gap-[var(--bc-space-s6)] px-[var(--bc-space-s4)] pb-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
              <DialogClose asChild><button type="button" className="rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]">{t("取消")}</button></DialogClose>
              <button type="button" onClick={() => {
                if (!dialog) return;
                if (dialog.file.workbenchId) {
                  onDeleteWorkbench?.(dialog.file);
                } else if(dialog.file.cloudReport) {
                  onDeleteReport?.(dialog.file);
                } else {
                  setFiles(current => current.filter(file => file.id !== dialog.file.id));
                }
                setDialog(null);
              }} className="rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]">{t("确定")}</button>
            </div>
          </> : <>
            <div className="flex items-center justify-between px-[var(--bc-space-s6)] pb-[var(--bc-space-s1)] pt-[var(--bc-space-s4)]">
              <DialogTitle className="text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">{t("重命名")}</DialogTitle>
              <DialogClose aria-label={t("关闭")} className="relative flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]">
                <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
              </DialogClose>
            </div>
            <div className="px-[var(--bc-space-s3)] pb-[var(--bc-space-none)] pt-[var(--bc-space-s4)]">
              <div className="px-[var(--bc-space-s3)] pb-[var(--bc-space-s6)]">
                <div className="flex h-[32px] items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s2)] focus-within:border-[var(--bc-line-color-default)]">
                  <input autoFocus value={draftName} maxLength={renameLimit} onChange={event => setDraftName(dialog?.file.workbenchId ? clampWorkbenchName(event.target.value) : event.target.value)} placeholder={t("请输入")} aria-label={t("文件名称")} className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]" />
                  <span className="shrink-0 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">{Array.from(draftName).length}/{renameLimit}</span>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-[var(--bc-space-s6)] border-t border-[var(--bc-line-gray-light)] px-[var(--bc-space-s6)] py-[var(--bc-space-s4)]">
              <DialogClose asChild><button type="button" className="rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]">{t("取消")}</button></DialogClose>
              <button type="button" onClick={() => {
                if (!dialog) return;
                if (!draftName.trim()) { toast.error(t("文件名称不能为空")); return; }
                if (dialog.file.workbenchId) {
                  onRenameWorkbench?.(dialog.file, draftName.trim());
                } else if (dialog.file.cloudReport) {
                  onRenameReport?.(dialog.file, draftName.trim());
                } else {
                  setFiles(current => current.map(file => file.id === dialog.file.id ? { ...file, name: draftName.trim() } : file));
                }
                setDialog(null);
              }} className="rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]">{t("确定")}</button>
            </div>
          </>}
        </DialogContent>
      </Dialog>
    </div>
  );
}
