import { SystemIcon } from "../components/ui/system-icon";
import { cloudConversationAccount } from "../chat/cloud-conversations";
import { logout } from "../login-session";
import { forwardRef, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "../toast";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "../components/ui/dialog";
import { Badge } from "../components/ui/badge";
import { DotmCircular2 } from "../components/dotm-circular-2";
import { OperationMenu } from "../components/operation-menu";
import { SmallTip } from "../components/task-artifacts";
import { UserAvatar } from "../components/user-avatar";
import { useUserProfile } from "../user-profile";
import { useLocale } from "../i18n";
import { useDemoMode } from "../demo-mode";
import { useMemorySettings, memoryEntryLabel } from "./memory-settings";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import { clampSidebarWidth, SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_WIDE } from "./sidebar-width";
import svgSidebar from "@/imports/历史对话操作项/svg-1dh84d0t2n";
import { CreateProjectDialog, ProjectActionsMenu, TaskProjectMoveMenu, showArchiveToast } from "../projects/ProjectViews";
import { useConversationDomain } from "../chat/conversation-context";
import { removeNavWorkbench, setMoreNavSelected, setNavEditorOpen, useMoreNavSelected, useMoreNavSelectedId, useNavEditorOpen, useNavFlyActive, useNavWorkbenches } from "../workbench/navigation-store";
import { hiddenConversationIds, useWorkbenchSources } from "../workbench/workbench-source";
import { useNavEntries } from "./nav-items";
import { NavEditorDialog } from "./nav-editor-dialog";
import { buildPinnedEntries, pinnedEntryKey, showPinnedTaskIcon, applyPinnedOrder, movePinnedKey, normalizePinnedOrder } from "./pinned-group";
import { usePinnedSortPreference } from "./pinned-sort-preference";
import { PinnedSortMenu } from "./pinned-sort-menu";
import { NavDropIndicator } from "./nav-drop-indicator";
import { useSidebarRowDrag, type SidebarDragItem, type SidebarDrop, type SidebarDropZone } from "./sidebar-row-drag";
import type { SidebarTask } from "../chat/conversation-state";
import type { ProjectItem } from "../projects/types";

function UsageIndicator({ suspended = false }: { suspended?: boolean }) {
  const { isDemoMode, demoUsageRemaining } = useDemoMode();
  const { locale, t } = useLocale();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remaining = isDemoMode ? demoUsageRemaining : 90;
  const startAngle = 2.456553936 * 180 / Math.PI;
  const sweepAngle = (6.980447292 - 2.456553936) * 180 / Math.PI;
  const sweepPercent = sweepAngle / 360 * 100;
  const progress = sweepPercent * remaining / 100;
  const color = remaining > 30 ? "#5e5e5e" : remaining > 10 ? "#f3c63d" : "#fc5926";
  const needleColor = remaining === 0 ? "#dcdcdc" : "#5e5e5e";
  const resetDate = new Date();
  resetDate.setDate(resetDate.getDate() + 1);
  const formattedResetDate = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "zh-CN", { month: "long", day: "numeric" }).format(resetDate);
  const cancelClose = () => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (triggerRef.current?.matches(":hover") || panelRef.current?.matches(":hover")) return;
      if (triggerRef.current?.contains(document.activeElement) || panelRef.current?.contains(document.activeElement)) return;
      setOpen(false);
    }, 150);
  };
  const openPanel = () => {
    if (suspended) return;
    cancelClose();
    setOpen(true);
  };

  useEffect(() => () => cancelClose(), []);
  useEffect(() => {
    if (suspended) { cancelClose(); setOpen(false); }
  }, [suspended]);
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      cancelClose();
      setOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [open]);

  return (
    <>
      {/* 额度图标只有 hover 态：不是按钮、没有点击行为，指针悬停（或面板内交互）时才展开用量面板 */}
      <div ref={triggerRef} role="meter" aria-label={t("剩余用量")}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={remaining} data-usage-trigger=""
        onMouseEnter={event => { if (event.buttons === 0) openPanel(); }} onMouseLeave={scheduleClose}
        className={`flex size-[32px] shrink-0 cursor-default items-center justify-center rounded-[var(--bc-radius-full)] ${open && !suspended ? "bg-[var(--bc-bg-gray-hover)]" : ""}`}>
        {remaining === 0 ? (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" data-usage-empty="">
            <path d="M2.25605 16.327C1.05543 14.8575 0.297702 13.0767 0.0713784 11.1927C-0.154945 9.30861 0.159477 7.39903 0.97792 5.68699C1.79636 3.97494 3.08504 2.53111 4.69343 1.52413C6.30183 0.517149 8.16354 -0.0114107 10.0611 0.00018676C11.9587 0.0117842 13.8138 0.56306 15.4098 1.58963C17.0057 2.61619 18.2767 4.07567 19.0741 5.79759C19.8716 7.5195 20.1626 9.43278 19.9133 11.3139C19.664 13.1951 18.8845 14.9665 17.666 16.4212L16.1328 15.137C17.1076 13.9732 17.7312 12.5561 17.9306 11.0512C18.1301 9.54622 17.8973 8.0156 17.2593 6.63807C16.6213 5.26053 15.6046 4.09295 14.3278 3.2717C13.051 2.45045 11.567 2.00943 10.0489 2.00015C8.53083 1.99087 7.04146 2.41372 5.75475 3.2193C4.46803 4.02489 3.43709 5.17996 2.78234 6.54959C2.12758 7.91922 1.87604 9.44688 2.0571 10.9541C2.23816 12.4614 2.84434 13.886 3.80484 15.0616L2.25605 16.327Z" fill="#DCDCDC" />
            <path d="M10.7505 13.9948C10.7502 13.9976 10.7478 13.9998 10.745 13.9998L9.255 13.9998C9.25217 13.9998 9.2498 13.9976 9.24953 13.9948L8.64001 7.49324C8.56489 6.692 9.19524 5.99979 10 5.99979C10.8048 5.99979 11.4351 6.692 11.36 7.49324L10.7505 13.9948Z" fill="#DCDCDC" />
            <rect x="9" y="15.5" width="2" height="2" fill="#D9D9D9" />
          </svg>
        ) : (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="9" stroke="#dcdcdc" strokeWidth="2" pathLength="100"
              strokeDasharray={`${sweepPercent} 100`} transform={`rotate(${startAngle} 10 10)`} />
            <circle data-usage-fill cx="10" cy="10" r="9" stroke={color} strokeWidth="2" pathLength="100"
              strokeDasharray={`${progress} 100`} transform={`rotate(${startAngle} 10 10)`} />
            <path data-usage-needle d="M10 8.5 20 9.5 20 10.5 10 11.5Z" fill={needleColor}
              transform={`rotate(${startAngle + sweepAngle * remaining / 100} 10 10)`} />
            <circle cx="10" cy="10" r="2" fill={needleColor} />
          </svg>
        )}
      </div>
      {open && !suspended && (
        <OperationMenu ref={panelRef} anchor={triggerRef.current} align="start" gap={8} role="dialog" aria-label={t("剩余用量")}
          portalContainer={triggerRef.current?.closest<HTMLElement>('[data-slot="sheet-content"]')}
          onMouseEnter={cancelClose} onMouseLeave={scheduleClose} onFocus={cancelClose} onBlur={scheduleClose}
          className={`${locale === "en" ? "w-[256px]" : "w-[224px]"} rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-white px-[calc(var(--bc-space-16)_-_1px)] py-[var(--bc-space-12)] shadow-[0_0_12px_rgba(24,24,24,0.08)]`}>
          <div className="flex h-[32px] items-baseline justify-between gap-[var(--bc-space-4)]">
            <div className="flex items-baseline gap-[var(--bc-space-4)] whitespace-nowrap">
              <span className="font-['TCloudNumber:Regular'] text-[length:var(--bc-font-size-number-s6)] font-bold leading-[var(--bc-line-height-number-h6)] text-[color:var(--bc-content-primary)]">{remaining}%</span>
              <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">{t("剩余")}</span>
            </div>
            <button type="button" onClick={() => toast.info(t("用量中心暂未开放"))}
              className="flex shrink-0 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[2px] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]">
              <span>{t("用量中心")}</span>
              <SystemIcon src="/assets/usage-center-external.svg" alt="" width="12" height="12" />
            </button>
          </div>
          <div className="mt-[var(--bc-space-8)] h-[6px] overflow-hidden rounded-[var(--bc-radius-full)] bg-[#dcdcdc]">
            <div data-usage-progress className="h-full rounded-[var(--bc-radius-full)]" style={{ width: `${remaining}%`, backgroundColor: color }} />
          </div>
          <p className="mt-[var(--bc-space-8)] whitespace-nowrap text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">
            {t("已使用{percent}%，{date}重置用量").replace("{percent}", String(100 - remaining)).replace("{date}", formattedResetDate)}
          </p>
        </OperationMenu>
      )}
    </>
  );
}

function MemoryModal({ onClose, memory }: { onClose: () => void; memory: ReturnType<typeof useMemorySettings> }) {
  const { t, locale } = useLocale();
  const enabled = memory.snapshot?.enabled ?? false;
  const memories = memory.snapshot?.entries.map(entry => memoryEntryLabel(entry, locale)) ?? [];
  const [memoryInput, setMemoryInput] = useState("");
  const [success, setSuccess] = useState(false);
  const updateStatus = memory.busy ? "updating" : success ? "success" : "idle";
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);
  useEffect(() => { if (success) { const timer=window.setTimeout(()=>setSuccess(false),3000); return ()=>window.clearTimeout(timer); } }, [success]);
  const addMemory = async (event: React.FormEvent) => {
    event.preventDefault();
    const value=memoryInput.trim(); if(!value || memory.busy) return;
    if(await memory.change(value)){setMemoryInput("");setSuccess(true);}
  };

  return (
    <div className="fixed inset-0 z-[300] overflow-hidden bg-[rgba(0,0,0,0.5)]">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="memory-title"
        className="fixed bottom-0 flex h-[calc(100vh-72px)] max-h-[828px] w-[min(800px,calc(100vw-32px))] -translate-x-1/2 flex-col overflow-hidden rounded-t-[var(--bc-radius-16)] bg-white"
        style={{ left: "calc(50% + min(40px, 3vw))" }}
      >
        <header className="relative h-[76px] shrink-0">
          <h2
            id="memory-title"
            className="absolute left-[24px] top-[26px] text-[length:var(--bc-font-size-default-s4)] font-semibold leading-[var(--bc-line-height-default-h4)] tracking-[0.02px] text-[color:var(--bc-content-primary)]"
          >
            {t("记忆")}
          </h2>
          <button
            type="button"
            aria-label={t("关闭记忆管理")}
            onClick={onClose}
            className="absolute right-[24px] top-[24px] flex size-[32px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <img src="/assets/30367.svg" alt="" />
          </button>
        </header>

        <div className="flex shrink-0 items-center gap-[var(--bc-space-12)] px-[var(--bc-space-24)]">
          <div className="min-w-0 flex-1">
            <p className=" text-[length:var(--bc-font-size-default-s3)] font-semibold leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">{t("允许记忆")}</p>
            <p className="mt-[var(--bc-space-4)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">
              {t(memory.demo ? "演示记忆只在本次演示中显示，不参与模型回答。" : "允许 AI 使用您明确保存的个人回答偏好。")}
            </p>
          </div>
          {memory.available && (
            <>
              <button
                type="button"
                disabled={memory.busy}
                onClick={() => { void memory.change("清空记忆"); }}
                className="shrink-0 cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-functional-error-default)]"
              >
                {t("重置")}
              </button>
              <button
                type="button"
                disabled
                title={t("记忆暂不可用")}
                className="shrink-0 cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-color-default)]"
              >
                {t("导入")}
              </button>
            </>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={t("允许记忆")}
            disabled={!memory.available || memory.busy}
            onClick={() => { void memory.change(enabled ? "disable" : "enable", true); }}
            className="shrink-0 cursor-pointer rounded-[var(--bc-radius-full)]"
          >
            <img src={enabled ? "/assets/07533.svg" : "/assets/29026.svg"} alt="" />
          </button>
        </div>

        {memory.available && (
          <>
            <div className="mt-[var(--bc-space-16)] min-h-0 flex-1 overflow-y-auto px-[var(--bc-space-24)] pb-[72px]">
              {memories.map((memory, index) => (
                <div key={`${memory.title}-${index}`} className="mb-[var(--bc-space-24)]">
                  <p className=" text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
                    {memory.title}
                  </p>
                  <p className="mt-[var(--bc-space-12)] break-words text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
                    {memory.content}
                  </p>
                </div>
              ))}
            </div>
            {updateStatus === "idle" && (
              <form onSubmit={addMemory} className="absolute bottom-0 left-0 flex w-full items-center bg-[rgba(255,255,255,0.01)] p-[var(--bc-space-16)]">
                <div className="flex h-[40px] flex-1 items-center overflow-hidden rounded-[var(--bc-radius-full)] border border-[var(--bc-line-gray-default)] bg-white pl-[calc(var(--bc-space-16)_-_1px)] pr-[calc(var(--bc-space-8)_-_1px)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
                  <input
                    value={memoryInput}
                    onChange={event => setMemoryInput(event.target.value)}
                    aria-label={t("添加或删除记忆")}
                    placeholder={t("告诉我记住什么？忘记什么？")}
                    className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
                  />
                  <button
                    type="submit"
                    aria-label={t("提交记忆")}
                    disabled={!memoryInput.trim()}
                    className={`flex size-[24px] shrink-0 items-center justify-center rounded-[var(--bc-radius-full)] ${
                      memoryInput.trim() ? "cursor-pointer bg-[var(--bc-bg-color-full-default)]" : "cursor-default bg-[var(--bc-bg-gray-disabled)]"
                    }`}
                  >
                    <img src={memoryInput.trim() ? "/assets/3b7df.svg" : "/assets/23b2e.svg"} alt="" />
                  </button>
                </div>
              </form>
            )}
            {updateStatus === "updating" && (
              <div
                role="status"
                className="absolute bottom-[32px] left-1/2 flex min-h-[44px] -translate-x-1/2 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-full)] bg-white py-[var(--bc-space-8)] pl-[var(--bc-space-8)] pr-[var(--bc-space-16)] shadow-[0_0_6px_rgba(0,0,0,0.08)]"
              >
                <img src="/assets/34657.svg" alt="" className="shrink-0 animate-spin" />
                <span className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
                  {t("正在更新记忆")}
                </span>
              </div>
            )}
          </>
        )}
      </section>
      {updateStatus === "success" && (
        <div
          role="status"
          className="fixed top-[24px] z-[310] flex min-h-[44px] -translate-x-1/2 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-full)] border border-[var(--bc-functional-success-default)] bg-white py-[var(--bc-space-8)] pl-[var(--bc-space-8)] pr-[var(--bc-space-16)] shadow-[0_0_6px_rgba(0,0,0,0.08)]"
          style={{ left: "calc(50% + min(40px, 3vw))" }}
        >
          <img src="/assets/00c34.svg" alt="" className="shrink-0" />
          <span className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
            {t("记忆更新成功")}
          </span>
        </div>
      )}
    </div>
  );
}

// ── sidebar ───────────────────────────────────────────────────────────────────



const TaskOperationsMenu = forwardRef<HTMLDivElement, {
  anchor: HTMLElement | null;
  task: SidebarTask;
  projects: ProjectItem[];
  align?: "start" | "end";
  gap?: number;
  onTogglePin: () => void;
  onRename: () => void;
  onMove: (projectId: number | undefined) => void;
  onCreateProject: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onClose: () => void;
}>(({ anchor, task, projects, align, gap, onTogglePin, onRename, onMove, onCreateProject, onArchive, onDelete, onClose }, ref) => {
  const { t } = useLocale();
  const itemClassName = "flex w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] hover:bg-[var(--bc-bg-gray-hover)]";
  const labelClassName = "whitespace-nowrap  font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]";
  return (
    <OperationMenu
      anchor={anchor}
      ref={ref}
      align={align}
      gap={gap}
      role="menu"
      aria-label={t("任务操作")}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        onClose();
        anchor?.focus();
      }}
      className="w-[192px] overflow-visible rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-white px-[var(--bc-space-8)] py-[var(--bc-space-4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
    >
      <div className="flex flex-col py-[var(--bc-space-4)]">
        <button type="button" role="menuitem" onClick={() => { onTogglePin(); onClose(); }} className={itemClassName}>
          <SystemIcon src={task.pinned ? "/assets/67fe6.svg" : "/assets/4363a.svg"} alt="" className="shrink-0" />
          <span className={labelClassName}>{t(task.pinned ? "取消置顶" : "置顶此对话")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => { onRename(); onClose(); }}
          className={itemClassName}
        >
          <SystemIcon src="/assets/e2b81.svg" alt="" className="shrink-0" />
          <span className={labelClassName}>{t("重命名")}</span>
        </button>
        <TaskProjectMoveMenu
          key={task.id}
          projects={projects}
          projectId={task.projectId}
          onMove={projectId => { onMove(projectId); onClose(); }}
          onCreate={() => { onClose(); onCreateProject(); }}
        />
        <button type="button" role="menuitem" onClick={() => { onArchive(); onClose(); }} className={itemClassName}>
          <SystemIcon src="/assets/ae0d0.svg" alt="" className="shrink-0" />
          <span className={labelClassName}>{t("归档")}</span>
        </button>
        <button type="button" role="menuitem" onClick={() => { onDelete(); onClose(); }} className={itemClassName}>
          <SystemIcon src="/assets/5ff6b.svg" alt="" className="shrink-0" />
          <span className={labelClassName}>{t("删除")}</span>
        </button>
      </div>
    </OperationMenu>
  );
});
TaskOperationsMenu.displayName = "TaskOperationsMenu";


function LogoutDialog({ open, onOpenChange, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useLocale();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[480px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-8)] border-0 bg-white p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        <div className="flex flex-col gap-[var(--bc-space-16)] px-[var(--bc-space-16)] pt-[var(--bc-space-24)]">
          <div className="flex items-center gap-[var(--bc-space-8)]">
            <img src="/assets/c6dca.svg" alt="" className="size-[24px] shrink-0" />
            <DialogTitle className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
              {t("确认退出登录？")}
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={t("关闭退出登录弹窗")}
                className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <SystemIcon src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
              </button>
            </DialogClose>
          </div>
          <p className="pl-[var(--bc-space-32)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
            {t("退出登录不会丢失任何数据，你仍可以登录此账号。")}
          </p>
          <div className="flex items-center justify-end gap-[var(--bc-space-24)] pb-[var(--bc-space-16)] pt-[var(--bc-space-16)]">
            <DialogClose asChild>
              <button
                type="button"
                className="cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                {t("取消")}
              </button>
            </DialogClose>
            <DialogClose asChild>
              <button
                type="button"
                onClick={onConfirm}
                className="cursor-pointer rounded-[var(--bc-radius-4)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-16)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]"
              >
                {t("确定")}
              </button>
            </DialogClose>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ *
 * 任务重命名弹窗 — Figma「AI Chat Component / 重命名」(160:189900)
 * 480 宽对话框：标题「重命名」+ 关闭 X，输入框 32px 高、1px 品牌蓝边框、
 * 字数限制 0/30，底部取消 + 确定（确定时空标题禁用）
 * ------------------------------------------------------------------ */
export function RenameTaskDialog({ open, onOpenChange, title: initialTitle, onSubmit }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  onSubmit: (title: string) => void;
}) {
  const { t } = useLocale();
  const [value, setValue] = useState("");
  useEffect(() => {
    if (open) setValue(initialTitle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[480px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-12)] border-0 bg-white p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        <form onSubmit={submit}>
          <div className="flex flex-col gap-[var(--bc-space-4)] px-[var(--bc-space-24)] pb-[var(--bc-space-16)] pt-[var(--bc-space-16)]">
            <div className="relative h-[24px] w-full">
              <DialogTitle className=" text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
                {t("重命名")}
              </DialogTitle>
              <DialogClose asChild>
                <button
                  type="button"
                  aria-label={t("关闭重命名弹窗")}
                  className="absolute right-0 top-0 flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
                >
                  <SystemIcon src="/assets/f802d.svg" alt="" className="size-[16px]" />
                </button>
              </DialogClose>
            </div>
          </div>
          <div className="px-[var(--bc-space-24)] pb-[var(--bc-space-24)]">
            <div className="flex h-[32px] w-full items-center gap-[var(--bc-space-4)] rounded-[var(--bc-radius-8)] border border-[var(--bc-line-color-default)] px-[var(--bc-space-8)]">
              <input
                autoFocus
                required
                maxLength={30}
                value={value}
                onChange={event => setValue(event.target.value)}
                placeholder={t("请输入")}
                aria-label={t("任务名称")}
                className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
              />
              <span className="shrink-0 text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">
                {value.length}/30
              </span>
            </div>
          </div>
          <div className="flex h-[68px] w-full items-center justify-end gap-[var(--bc-space-24)] border-t border-[var(--bc-line-gray-light)] px-[var(--bc-space-24)]">
            <DialogClose asChild>
              <button
                type="button"
                className="cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                {t("取消")}
              </button>
            </DialogClose>
            <button
              type="submit"
              disabled={!value.trim()}
              className="cursor-pointer rounded-[var(--bc-radius-4)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-16)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:hover:bg-[var(--bc-bg-color-full-disabled)]"
            >
              {t("确定")}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ *
 * 「任务」列表进出场错帧动画（样式见 src/styles/index.css 的 sidebar-task-*）：
 * - 取消工作台导航后，生成它的任务回到列表原位置：行高 0→40px 撑开（下方任务往下落），
 *   任务名透明度 0%→100%（延迟 80ms 错帧，与行高并行，不是先后串行）。
 * - 删除任务时：任务名透明度 100%→0%，行高 40→0 收起（下方任务往上挪），
 *   同样错开 80ms 并行；被删的行保留一个不可交互的 ghost 直到动画结束再移除。
 * ------------------------------------------------------------------ */
const TASK_ROW_ANIM_MS = 520;

type TaskExitGhost = { task: SidebarTask; index: number };

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function useStandaloneTaskMotion(
  standaloneTasks: SidebarTask[],
  hiddenTaskIds: Set<number>,
  domainTasks: SidebarTask[],
) {
  // 正在播放「回到列表」进入动画的任务 id
  const [enteringIds, setEnteringIds] = useState<Set<number>>(() => new Set());
  // 正在播放「删除」退出动画的 ghost 行（带它在上一帧列表里的原始位置）
  const [ghosts, setGhosts] = useState<TaskExitGhost[]>([]);
  // 上一帧渲染时的任务列表与因加入导航而隐藏的任务集合
  const prevRef = useRef<{ tasks: SidebarTask[]; hidden: Set<number> }>({ tasks: [], hidden: new Set() });
  const enteringTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const ghostTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  // 在 paint 前完成状态切换（layout effect），避免出现一帧没有动画的闪现
  useLayoutEffect(() => {
    const prev = prevRef.current;
    const currentIds = new Set(standaloneTasks.map(item => item.id));
    const currentDomainIds = new Set(domainTasks.map(item => item.id));
    prevRef.current = { tasks: standaloneTasks, hidden: hiddenTaskIds };

    if (prefersReducedMotion()) return;

    // 1) 上一帧因加入导航被隐藏、这一帧重新回到任务列表 → 播放进入动画
    const returning = standaloneTasks.filter(
      item => !prev.tasks.some(old => old.id === item.id) && prev.hidden.has(item.id),
    );
    if (returning.length > 0) {
      returning.forEach(item => {
        if (enteringTimersRef.current.has(item.id)) return;
        enteringTimersRef.current.set(item.id, setTimeout(() => {
          enteringTimersRef.current.delete(item.id);
          setEnteringIds(current => {
            if (!current.has(item.id)) return current;
            const next = new Set(current);
            next.delete(item.id);
            return next;
          });
        }, TASK_ROW_ANIM_MS));
      });
      setEnteringIds(current => {
        const next = new Set(current);
        returning.forEach(item => next.add(item.id));
        return next;
      });
    }

    // 2) 上一帧还在任务列表、这一帧被删除（会话已从会话域消失，且不是因加入导航才隐藏）→ 播放退出动画
    const removed = prev.tasks
      .map((task, index) => ({ task, index }))
      .filter(({ task }) => !currentIds.has(task.id) && !hiddenTaskIds.has(task.id) && !currentDomainIds.has(task.id));
    if (removed.length > 0) {
      removed.forEach(ghost => {
        if (ghostTimersRef.current.has(ghost.task.id)) return;
        ghostTimersRef.current.set(ghost.task.id, setTimeout(() => {
          ghostTimersRef.current.delete(ghost.task.id);
          setGhosts(current => current.filter(item => item.task.id !== ghost.task.id));
        }, TASK_ROW_ANIM_MS));
      });
      setGhosts(current => {
        const existing = new Set(current.map(item => item.task.id));
        const additions = removed.filter(ghost => !existing.has(ghost.task.id));
        return additions.length > 0 ? [...current, ...additions] : current;
      });
    }
  }, [standaloneTasks, hiddenTaskIds, domainTasks]);

  // 组件卸载时清掉所有计时器，避免卸载后 setState
  useEffect(() => () => {
    enteringTimersRef.current.forEach(timer => clearTimeout(timer));
    enteringTimersRef.current.clear();
    ghostTimersRef.current.forEach(timer => clearTimeout(timer));
    ghostTimersRef.current.clear();
  }, []);

  return { enteringIds, ghosts };
}

/* ------------------------------------------------------------------ *
 * 搜索弹窗 — Figma「AI Chat Component / - Search」(8844:40946)
 * 弹窗固定 560 高；搜索框激活仅放大镜 icon 变色；
 * 列表滚动到底部自动加载，每批 10 条，「没有更多了」仅在发生一次加载后出现
 * ------------------------------------------------------------------ */


// Figma 101:1826: project rows retain the original folder except while hovered.
function projectRowIcon(expanded: boolean, hovered: boolean): string {
  if (hovered) return expanded ? "/assets/question-down.svg" : "/assets/sidebar-project-chevron-right.svg";
  return expanded ? "/assets/bf868.svg" : "/assets/6bcaa.svg";
}

function SidebarImpl({ projects, setProjects, onClose, onNewChat, onOpenProjects, onOpenAutomation, onOpenArchive, onOpenLibrary, onOpenExtensions, onNewProjectTask, projectListOpen, automationOpen, libraryOpen, extensionsOpen, activeProjectId, activeWorkbenchId, cloudWorkbenchSources, fileDropTaskId = null, fileDragging = false, onSelect, onSelectProject, onSearch, onRequestDeleteProject, onRequestDeleteTask, onRequestTransfer, onOpenWorkbench, mobile = false, peek = false, width, onWidthChange, onDraggingChange, onFoldChange }: {
  onSearch: () => void;
  mobile?: boolean;
  peek?: boolean;
  // 侧边栏宽度：桌面端可拖右边缘调整，由 App 持有（窄屏自动收起的阈值要跟着实际宽度走）
  width?: number;
  onWidthChange?: (width: number) => void;
  onFoldChange?: (folded: boolean) => void;
  // 拖动中：外层壳据此关掉宽度过渡，保证拖动实时跟手
  onDraggingChange?: (dragging: boolean) => void;
  projects: ProjectItem[];
  setProjects: React.Dispatch<React.SetStateAction<ProjectItem[]>>;
  onRequestDeleteProject?: (id: number) => void;
  // 移交项目统一先弹确认（Figma 9244:31238），由 App 层持有弹窗
  onRequestTransfer: (projectId: number, member: string) => void;
  // 删除任务（会话）统一先弹确认（Figma 459:38570），由 App 层持有弹窗
  onRequestDeleteTask: (id: number) => void;
  onClose: () => void;
  onNewChat: () => void;
  onOpenProjects: () => void;
  onOpenAutomation: () => void;
  onOpenArchive: () => void;
  onOpenLibrary: () => void;
  /** 侧栏导航「技能·专家·连接器」→ 打开模块页（默认「专家」页签）。 */
  onOpenExtensions: () => void;
  /** 侧栏「更多」导航面板里点已添加的工作台 → 重新打开对应 Artifact。 */
  onOpenWorkbench?: (id: string) => void;
  onNewProjectTask: (projectId: number) => void;
  projectListOpen: boolean;
  automationOpen: boolean;
  libraryOpen: boolean;
  extensionsOpen: boolean;
  activeProjectId: number | null;
  /** 当前右侧打开的工作台 id（artifact id 或 spec key）；导航项命中它时高亮。 */
  activeWorkbenchId?: string | null;
  cloudWorkbenchSources?: Record<string,{conversationId:number;taskTitle?:string}>;
  fileDropTaskId?: number | null;
  fileDragging?: boolean;
  onSelect: (id: number) => void;
  onSelectProject: (id: number) => void;
}) {
  const { locale, setLocale, t } = useLocale();
  // 会话域：任务投影（不含 messages）、活动会话、执行中/未读标记，以及置顶/重命名/移动/归档这些操作。
  // 从 Context 取而不是由 App 逐层传，流式正文变化时这里不会跟着重渲染。
  const { tasks: domainTasks, activeId, runningTaskIds, unreadTaskIds, pendingApprovalTaskIds, actions: taskActions } = useConversationDomain();
  // 工作台加入导航后，生成它的任务挂在导航项上、不再出现在侧栏任务列表；
  // 工作台取消导航后（nav store 变化触发重渲染）任务自动回到列表。
  const navWorkbenches = useNavWorkbenches();
  const workbenchSources = useWorkbenchSources();
  const hiddenTaskIds = useMemo(
    () => hiddenConversationIds(navWorkbenches.map(item => item.id), cloudWorkbenchSources??workbenchSources),
    [navWorkbenches, workbenchSources,cloudWorkbenchSources],
  );
  const tasks = useMemo(
    () => (hiddenTaskIds.size ? domainTasks.filter(item => !hiddenTaskIds.has(item.id)) : domainTasks),
    [domainTasks, hiddenTaskIds],
  );
  // 底部用户信息：现在来自本地随机档案，接入真实登录后自动换成账号里的名字
  const profile = useUserProfile();
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [menuId, setMenuId] = useState<number | null>(null);
  const [hoverProjectId, setHoverProjectId] = useState<number | null>(null);
  const [projectMenuId, setProjectMenuId] = useState<number | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  // 侧栏项目菜单「编辑项目信息」：与项目卡片/项目详情共用 CreateProjectDialog 编辑态
  const [sidebarEditProjectId, setSidebarEditProjectId] = useState<number | null>(null);
  // 任务重命名弹窗：点菜单「重命名」后记下这条任务，弹窗确定时提交新标题
  const [renameTaskId, setRenameTaskId] = useState<number | null>(null);
  const [profileHovered, setProfileHovered] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [languagePanelOpen, setLanguagePanelOpen] = useState(false);
  // 退出登录先弹确认，确定后才跳回登录页
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryPanelOpen, setMemoryPanelOpen] = useState(false);
  const { isDemoMode: memoryDemo } = useDemoMode();
  const memory = useMemorySettings(memoryDemo, memoryOpen || memoryPanelOpen);
  const memoryEnabled = memory.snapshot?.enabled ?? false;
  // 置顶分组：任务/项目共用一组折叠状态；hover 状态与下方原分组分开，避免同一行在两处一起高亮
  const [pinnedExpanded, setPinnedExpanded] = useState(true);
  const [pinnedSortAnchor, setPinnedSortAnchor] = useState<HTMLElement | null>(null);
  const [hoverPinnedTaskId, setHoverPinnedTaskId] = useState<number | null>(null);
  const [hoverPinnedProjectId, setHoverPinnedProjectId] = useState<number | null>(null);
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [tasksExpanded, setTasksExpanded] = useState(true);
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<number>>(() => new Set());
  // 项目下任务 >= 10 时默认只显示前 5 条，点「更多任务」后该项目显示完整任务列表
  const [expandedTaskProjectIds, setExpandedTaskProjectIds] = useState<Set<number>>(() => new Set());
  // 项目 >= 10 时默认只显示前 5 个，点「更多项目」后显示全部（Figma 101:1826）
  const [projectsShowAll, setProjectsShowAll] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [pendingTaskMoveId, setPendingTaskMoveId] = useState<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 12px 白色安全区：只要侧栏不是停在顶部（已经有内容滚到「新任务」下方）就常驻，
  // 不做「停止滚动后消失」的计时，回到顶部才收起，避免内容被切成半行贴在按钮下面。
  const [sidebarScrolled, setSidebarScrolled] = useState(false);
  const [stuckSidebarGroup, setStuckSidebarGroup] = useState<string | null>(null);
  const syncSidebarStickyMask = () => {
    const el = scrollRef.current;
    let stuck: string | null = null;
    if (el && el.scrollTop > 0) {
      const top = el.getBoundingClientRect().top + el.clientTop;
      for (const heading of el.querySelectorAll<HTMLElement>("[data-sidebar-sticky-heading]")) {
        const bounds = heading.getBoundingClientRect();
        const parent = heading.parentElement?.getBoundingClientRect();
        const rows = heading.nextElementSibling?.getBoundingClientRect();
        // 只在分组标题实际吸顶、且有内容从下方经过时遮住上下各 8px；不改变布局。
        if (parent && rows && Math.abs(bounds.top - top - 8) < 1 && bounds.top > parent.top + 0.5 && rows.bottom > bounds.bottom + 0.5) {
          stuck = heading.dataset.sidebarStickyHeading ?? null;
        }
      }
    }
    setStuckSidebarGroup(current => current === stuck ? current : stuck);
  };
  useLayoutEffect(() => { syncSidebarStickyMask(); });
  const handleSidebarScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const next = el.scrollTop > 1;
    setSidebarScrolled(current => (current === next ? current : next));
    syncSidebarStickyMask();
  };
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const languageRowRef = useRef<HTMLButtonElement>(null);
  const languagePanelRef = useRef<HTMLDivElement>(null);
  const languagePanelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const memoryRowRef = useRef<HTMLButtonElement>(null);
  const memoryPanelRef = useRef<HTMLDivElement>(null);
  const memoryPanelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 侧栏「更多」导航面板：会议助手 + 用户添加到导航的工作台 + 自定义导航
  // 设计稿是 hover「更多」就在右侧弹出浮层（不是点击后在下方展开），这里两种都支持。
  const [moreNavOpen, setMoreNavOpen] = useState(false);
  const moreNavSelected = useMoreNavSelected();
  const moreNavSelectedId = useMoreNavSelectedId();
  const moreNavRef = useRef<HTMLButtonElement>(null);
  const moreNavPanelRef = useRef<HTMLDivElement>(null);
  const moreNavTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openMoreNav = () => {
    if (moreNavTimer.current) clearTimeout(moreNavTimer.current);
    setMoreNavOpen(true);
  };
  const deferCloseMoreNav = () => {
    if (moreNavTimer.current) clearTimeout(moreNavTimer.current);
    moreNavTimer.current = setTimeout(() => setMoreNavOpen(false), 140);
  };
  const { displayed: navDisplayed, collapsed: navCollapsed } = useNavEntries(cloudWorkbenchSources);
  /**
   * 一个导航项当前是不是正在看的那一页。
   * 工作台项用 workbenchId 和右侧打开的工作台比对；内置项按各自的页面开关。
   * 「更多」按钮也要跟着高亮，否则从「更多」里点进去之后，侧栏看不出自己在哪一页。
   */
  const navEntryActive = (entry: { id: string; workbenchId?: string }) =>
    entry.workbenchId ? entry.workbenchId === activeWorkbenchId
      : entry.id === "projects" ? projectListOpen
      : entry.id === "automation" ? automationOpen
      : entry.id === "library" ? libraryOpen
      : entry.id === "extensions" ? extensionsOpen
      : false;
  const navFlyActive = useNavFlyActive();
  const moreNavActive = !navFlyActive && (moreNavSelected || moreNavOpen || navCollapsed.some(navEntryActive));
  // 文字加粗跟「当前页是某个收起项」或「添加到导航动效结束后自动选中」走；
  // 单纯 hover 弹出浮层（moreNavOpen）只变背景，不加粗（用户明确要求）
  const moreNavBold = !navFlyActive && (moreNavSelected || navCollapsed.some(navEntryActive));
  // 动效结束只高亮「更多」行，不自动展开浮层；hover「更多」时再把新挂入的工作台标成选中
  // 「更多 → 自定义导航」的编辑器（Figma 10427:65864）。
  // 状态放全局 store：工作台面板「添加到导航」后的 toast 也能拉起同一个弹窗。
  const navEditorOpen = useNavEditorOpen();
  const standaloneTasks = tasks.filter(item => (item.projectId === undefined || (cloudConversationAccount() && !projects.some(project => project.id === item.projectId))) && !item.archived && !item.pinned);
  const { enteringIds: enteringTaskIds, ghosts: taskExitGhosts } = useStandaloneTaskMotion(standaloneTasks, hiddenTaskIds, domainTasks);
  // 把退出中的 ghost 行插回它原来在列表里的位置：同一时刻删掉多条时，后面的 ghost 依次前移一位
  const taskListEntries: Array<{ kind: "task"; task: SidebarTask } | { kind: "ghost"; ghost: TaskExitGhost }> = [];
  if (taskExitGhosts.length === 0) {
    standaloneTasks.forEach(task => taskListEntries.push({ kind: "task", task }));
  } else {
    const ghostsBySlot = new Map<number, TaskExitGhost[]>();
    [...taskExitGhosts]
      .sort((a, b) => a.index - b.index)
      .forEach((ghost, ghostOrder) => {
        const slot = Math.max(0, Math.min(standaloneTasks.length, ghost.index - ghostOrder));
        const bucket = ghostsBySlot.get(slot);
        if (bucket) bucket.push(ghost);
        else ghostsBySlot.set(slot, [ghost]);
      });
    for (let slot = 0; slot <= standaloneTasks.length; slot += 1) {
      (ghostsBySlot.get(slot) ?? []).forEach(ghost => taskListEntries.push({ kind: "ghost", ghost }));
      if (slot < standaloneTasks.length) taskListEntries.push({ kind: "task", task: standaloneTasks[slot] });
    }
  }
  // 置顶是「移入置顶区」：置顶的任务 / 项目从下方原来的「任务 / 项目」分组里移出，不再重复出现
  const recentPinnedEntries = buildPinnedEntries(tasks, projects, domainTasks);
  const allPinnedKeys = buildPinnedEntries(domainTasks, projects).map(pinnedEntryKey);
  const { preference: pinnedSort, update: updatePinnedSort } = usePinnedSortPreference(memoryDemo, allPinnedKeys);
  const manualPinned = pinnedSort.mode === "manual";
  const manualOrder = normalizePinnedOrder(pinnedSort.order, allPinnedKeys);
  const pinnedEntries = manualPinned ? applyPinnedOrder(recentPinnedEntries, manualOrder) : recentPinnedEntries;
  const hasPinnedProject = pinnedEntries.some(entry => entry.kind === "project");
  // 项目下的任务把已置顶的移走（它们在置顶区单独成行）；置顶项目与普通项目共用这一口径
  const projectTasksOf = (projectId: number) =>
    tasks.filter(item => item.projectId === projectId && !item.archived && !item.pinned);
  // 归档项目从侧栏「项目」分组移除（归档页仍可查看/取消归档），与项目列表页口径一致
  const visibleSidebarProjects = projects.filter(project => !project.archived && !project.pinned);
  // 项目 >= 10 时默认只显示前 5 个，点「更多项目」后显示全部；折叠判断用全部项目
  const projectsCollapsed = visibleSidebarProjects.length >= 10 && !projectsShowAll;
  const displayedSidebarProjects = projectsCollapsed ? visibleSidebarProjects.slice(0, 5) : visibleSidebarProjects;
  // 「项目」分组的入口只处理本组项目，置顶区展开状态独立保留。
  const hasExpandedProjects = projectsExpanded && visibleSidebarProjects.some(project =>
    expandedProjectIds.has(project.id) && projectTasksOf(project.id).length > 0);
  // 整行拖拽：只做跨组移动（置顶 / 归属项目 / 从置顶拖回普通区），组内顺序不变。
  // 任务拖进项目后取消置顶、回到该项目的展开列表；拖回普通任务区则脱离项目成为独立任务。
  const handleRowDrop = ({ item, zone }: SidebarDrop) => {
    if (!zone) return;
    if (zone.kind === "pinned-slot") {
      if (!manualPinned || !canDropRow(item, zone)) return;
      updatePinnedSort({ mode: "manual", order: movePinnedKey(manualOrder, item.key, zone.target, zone.edge) });
      if (item.kind === "task") taskActions.togglePinned(item.id, true);
      else setProjects(items => items.map(project => project.id === item.id ? { ...project, pinned: true } : project));
      return;
    }
    if (item.kind === "task") {
      if (zone.kind === "pinned") {
        taskActions.togglePinned(item.id, true);
      } else if (zone.kind === "project") {
        taskActions.togglePinned(item.id, false);
        taskActions.moveTask(item.id, zone.projectId);
        setExpandedProjectIds(current => new Set(current).add(zone.projectId));
      } else if (zone.kind === "tasks") {
        taskActions.togglePinned(item.id, false);
        taskActions.moveTask(item.id, undefined);
      }
    } else {
      if (zone.kind === "pinned") {
        setProjects(items => items.map(p => p.id === item.id ? { ...p, pinned: true } : p));
      } else if (zone.kind === "projects") {
        // 项目拖到项目区（整块一个区，不区分落在哪个项目上）＝ 取消置顶
        setProjects(items => items.map(p => p.id === item.id ? { ...p, pinned: false } : p));
      }
    }
  };
  // 只有「投下去会发生可见变化」才亮灰底、才落数据。
  // 拖回原区域（任务已在目标分组 / 项目已在目标状态）不算有效投放。
  const canDropRow = (item: SidebarDragItem, zone: SidebarDropZone) => {
    if (zone.kind === "pinned-slot") {
      if (!manualPinned || !pinnedEntries.some(entry => pinnedEntryKey(entry) === zone.target) || item.key === zone.target) return false;
      const valid = item.kind === "task" ? tasks.some(task => task.id === item.id && !task.archived) : projects.some(project => project.id === item.id && !project.archived);
      if (!valid) return false;
      const next = movePinnedKey(manualOrder, item.key, zone.target, zone.edge);
      return next.length !== manualOrder.length || next.some((id, index) => id !== manualOrder[index]);
    }
    if (item.kind === "task") {
      const task = tasks.find(t => t.id === item.id);
      if (!task) return false;
      if (zone.kind === "pinned") return !task.pinned;
      if (zone.kind === "project") return task.pinned || task.projectId !== zone.projectId;
      if (zone.kind === "tasks") return task.pinned || task.projectId !== undefined;
      return false; // projects 空区对任务无意义
    }
    const project = projects.find(p => p.id === item.id);
    if (!project) return false;
    // 项目不能拖到项目里（含置顶项目块）：项目区整块只承担「取消置顶」，落点不落到某个项目
    if (zone.kind === "pinned") return !project.pinned;
    if (zone.kind === "projects") return !!project.pinned;
    return false;
  };
  const { beginDrag, drag, isDragOrigin, hoverZone, zoneClass, cloneRef, cloneOffsetRef, insertTop } = useSidebarRowDrag(handleRowDrop, canDropRow, scrollRef);
  // 与技能菜单一致的上下各 8px 纯白遮罩；拖放时不覆盖插入线或投放反馈。
  const itemDragging = drag !== null || fileDragging;
  const stickyMaskClass = (group: string) => !itemDragging && stuckSidebarGroup === group
    ? "before:pointer-events-none before:absolute before:inset-x-0 before:-top-[8px] before:h-[8px] before:bg-white after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-[8px] after:h-[8px] after:bg-white"
    : "";
  useEffect(() => {
    if (!itemDragging) return;
    if (moreNavTimer.current) { clearTimeout(moreNavTimer.current); moreNavTimer.current = null; }
    setMoreNavOpen(false);
    setProfileHovered(false);
  }, [itemDragging]);
  const dragItemProps = (item: SidebarDragItem) => ({
    "data-sidebar-drag-row": item.key,
    "data-sidebar-file-drop-target": item.kind === "task" && fileDropTaskId === item.id ? "" : undefined,
    style: item.kind === "task" && fileDropTaskId === item.id ? { backgroundColor: "var(--bc-bg-gray-default)" } : undefined,
    onPointerDown: (event: React.PointerEvent) => beginDrag(event, item),
  });
  /** 拖拽中的原位行：不要灰底占位，只把标题文字压到 26% 灰（Figma 拖拽态）。 */
  const dragOriginText = (key: string) =>
    isDragOrigin(key) ? "text-[color:var(--bc-content-quaternary)]" : "text-[color:var(--bc-content-primary)]";
  /** 原位行的前置图标也跟着压灰：图标是 0.88 黑，再乘 0.295 ≈ 文字那层 rgba(0,0,0,0.26)。 */
  const dragOriginIcon = (key: string) => (isDragOrigin(key) ? "opacity-[0.295]" : "");
  /** 拖拽中不要再出现行级 hover 灰底：鼠标扫过哪行哪行变深不是投放反馈，只有命中的投放区才变灰。 */
  const hoverBg = (hovered: boolean) => (hovered && !itemDragging ? "bg-[var(--bc-bg-gray-hover)]" : "");
  const openMemoryPanel = () => {
    if (memoryPanelTimer.current) clearTimeout(memoryPanelTimer.current);
    setMemoryPanelOpen(true);
  };
  const deferCloseMemoryPanel = () => {
    if (memoryPanelTimer.current) clearTimeout(memoryPanelTimer.current);
    memoryPanelTimer.current = setTimeout(() => setMemoryPanelOpen(false), 140);
  };
  const openLanguagePanel = () => {
    if (languagePanelTimer.current) clearTimeout(languagePanelTimer.current);
    setLanguagePanelOpen(true);
  };
  const deferCloseLanguagePanel = () => {
    if (languagePanelTimer.current) clearTimeout(languagePanelTimer.current);
    languagePanelTimer.current = setTimeout(() => setLanguagePanelOpen(false), 140);
  };

  useEffect(() => () => {
    if (memoryPanelTimer.current) clearTimeout(memoryPanelTimer.current);
    if (languagePanelTimer.current) clearTimeout(languagePanelTimer.current);
  }, []);

  useEffect(() => {
    if (!profileMenuOpen) {
      setMemoryPanelOpen(false);
      setLanguagePanelOpen(false);
    }
  }, [profileMenuOpen]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuId(null);
        setProjectMenuId(null);
      }
      if (
        profileMenuOpen &&
        !profileMenuRef.current?.contains(e.target as Node) &&
        !memoryPanelRef.current?.contains(e.target as Node) &&
        !languagePanelRef.current?.contains(e.target as Node) &&
        !profileTriggerRef.current?.contains(e.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [profileMenuOpen]);

  // 「更多」导航面板：点面板外或 Esc 收起
  useEffect(() => {
    if (!moreNavOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (moreNavRef.current?.contains(target) || target.closest("[data-sidebar-more-nav]")) return;
      setMoreNavOpen(false);
      setMoreNavSelected(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMoreNavOpen(false);
      setMoreNavSelected(null);
      moreNavRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreNavOpen]);

  useEffect(() => {
    if (activeId === null) return;
    const activeTask = tasks.find(item => item.id === activeId);
    if (activeTask?.projectId === undefined) return;
    setExpandedProjectIds(current => {
      if (current.has(activeTask.projectId!)) return current;
      return new Set(current).add(activeTask.projectId!);
    });
    // 只在切换任务时自动展开所属项目；history 变化（执行中不断写入）不再强制展开，
    // 否则运行中手动折叠的项目会被立刻撑开，项目行的 loading / 未读就没机会显示
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const menuTask = menuId === null ? null : tasks.find(item => item.id === menuId) ?? null;
  const menuProject = projectMenuId === null ? null : projects.find(item => item.id === projectMenuId) ?? null;
  // 状态图标常驻 24px 位置；hover / 菜单展开时「...」直接盖在同一位置上，行内布局不移动（Figma 5053:14694）
  const renderStatusIcon = (isRunning: boolean, isUnread: boolean) => {
    if (isRunning) {
      return (
        <span aria-label={t("AI 执行中")} className="flex size-[24px] items-center justify-center">
          {/* dotSize 2.4：与对话内 RadarArcLoader 同尺寸（16px 框内实际点径 2.42px），
              此时 gap 正好是整数 1px（2.4×5 + 1×4 = 16），两点阵的疏密才对得上 */}
          <DotmCircular2 className="text-[color:var(--bc-content-primary)]" size={16} dotSize={2.4} speed={1.8} opacityBase={0.12} opacityMid={0.42} opacityPeak={1} />
        </span>
      );
    }
    if (isUnread) {
      return <img src="/assets/task-unread.svg" alt={t("未查看")} aria-label={t("未查看")} className="size-[24px]" />;
    }
    return null;
  };
  const renderTaskStatus = (taskId: number) =>
    renderStatusIcon(
      runningTaskIds.has(taskId) && !pendingApprovalTaskIds.has(taskId),
      unreadTaskIds.has(taskId),
    );
  // 项目折叠时把子任务状态冒泡成「一个」标记到项目行：待确认 > 未读 > 执行中。
  // 注意优先级与任务行不同（任务行是执行中 > 未读，且待确认徽标可与状态并存）；
  // 这里按约定三者只取其一，待确认最优先。
  const projectHasStatus = (projectTasks: SidebarTask[]) =>
    projectTasks.some(task =>
      pendingApprovalTaskIds.has(task.id) || unreadTaskIds.has(task.id) || runningTaskIds.has(task.id));
  const renderProjectStatus = (projectTasks: SidebarTask[]) => {
    if (projectTasks.some(task => pendingApprovalTaskIds.has(task.id))) {
      return (
        <span className="flex shrink-0 items-center px-[var(--bc-space-4)]">
          <Badge className="rounded-[var(--bc-radius-4)] border-0 bg-[var(--bc-bg-color-low-default)] px-[var(--bc-space-4)] py-[1px] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-color-default)]">
            {t("待确认")}
          </Badge>
        </span>
      );
    }
    const hasUnread = projectTasks.some(task => unreadTaskIds.has(task.id));
    const hasRunning = projectTasks.some(task => runningTaskIds.has(task.id));
    return (
      <span className="flex size-[24px] shrink-0 items-center justify-center bg-transparent">
        {renderStatusIcon(hasRunning && !hasUnread, hasUnread)}
      </span>
    );
  };
  const renderTaskTrailing = (taskId: number, pinned: boolean, isHover: boolean, hasMenu: boolean) => {
    const status = renderTaskStatus(taskId);
    const pinIcon = !status && pinned ? (
      <svg width="12" height="13" viewBox="0 0 12 12.6667" fill="none">
        <path d={svgSidebar.p3170f400} fill="black" fillOpacity="0.26" />
        <path d="M0 0H12V1.33333H0V0Z" fill="black" fillOpacity="0.26" />
      </svg>
    ) : null;
    const moreButton = (
      <button
        type="button"
        aria-label={t("任务更多操作")}
        onClick={event => {
          event.stopPropagation();
          if (hasMenu) {
            setMenuId(null);
            return;
          }
          setMenuAnchor(event.currentTarget);
          setProjectMenuId(null);
          setMenuId(taskId);
          setHoverId(taskId);
        }}
        className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
      >
        <svg width="3" height="12" viewBox="0 0 2.66667 12" fill="none">
          <path d={svgSidebar.p19c91c80} fill="black" fillOpacity="0.38" />
        </svg>
      </button>
    );
    const showMore = isHover || hasMenu;
    if (pendingApprovalTaskIds.has(taskId)) {
      return (
        <span className="flex shrink-0 items-center gap-[var(--bc-space-8)]">
          {showMore ? moreButton : <span className="flex items-center px-[var(--bc-space-4)]">
            <Badge className="rounded-[var(--bc-radius-4)] border-0 bg-[var(--bc-bg-color-low-default)] px-[var(--bc-space-4)] py-[1px] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-color-default)]">
              {t("待确认")}
            </Badge>
          </span>}
          {status ?? pinIcon}
        </span>
      );
    }
    // 有状态图标 / 置顶标记：保留常驻 24px 槽位（信息本身要占地方），hover 时「...」替换该图标，不叠加半透明行底色
    if (status || pinIcon) {
      return (
        <span className="flex size-[24px] shrink-0 items-center justify-center bg-transparent">
          {showMore ? moreButton : status ?? pinIcon}
        </span>
      );
    }
    // 无状态、未 hover：完全不占槽位，标题撑满整行；hover 时才渲染「...」把标题挤短
    if (showMore) {
      return (
        <span className="flex size-[24px] shrink-0 items-center justify-center bg-transparent">{moreButton}</span>
      );
    }
    return null;
  };
  const closeContextMenu = () => {
    setMenuId(null);
    setProjectMenuId(null);
  };
  // 移动端是抽屉，宽度固定 240；桌面端按用户拖出来的宽度走
  const sidebarWidth = clampSidebarWidth(width ?? SIDEBAR_WIDTH_DEFAULT);
  // 拖动反馈由手柄里那条渐变指示线承担（Figma 10209:42379，左右两处同款），
  // 父容器的 1px 分隔线保持静态浅灰，不再跟着变色。

  // 宽度 240→272 对应窄版→宽版布局（Figma 10197:26519）：
  // logo 从 y=52 上移到 y=20、新任务从 y=84 上移到 y=52、head 从 124 缩到 92，
  // 同时「logo 上方」那组操作项淡出、「logo 右侧」那组淡入。
  // 拖动中随宽度实时插值跟手，松手吸附瞬间到位——不引入 CSS 过渡：
  // 过渡会让「松手/键盘/刷新后立即读宽度」落到动画中间值，破坏磁吸的确定性。
  // 移动端抽屉固定走宽版布局（Figma 9254:45576）；桌面临时展开保留左上操作组，
  // 只有固定展开时按已保存的宽度恢复 240→272 布局插值。
  const layoutT = mobile ? 1 : peek ? 0 : Math.min(1, Math.max(0, (sidebarWidth - 240) / 32));
  const headHeight = 124 - 32 * layoutT;
  const logoTop = 52 - 32 * layoutT;
  const newChatTop = 84 - 32 * layoutT;

  return (
    <div
      data-sidebar-item-dragging={itemDragging ? "" : undefined}
      data-sidebar-file-dragging={fileDragging ? "" : undefined}
      className={`relative shrink-0 self-stretch border-r border-[var(--bc-line-gray-light)] bg-white p-[var(--bc-space-none)] flex flex-col items-center${mobile ? " h-full min-h-0" : ""}`}
      style={{ width: mobile ? SIDEBAR_WIDTH_WIDE : sidebarWidth }}
    >
      {/* head —— 只有 logo / 搜索 / 新任务固定；新任务以下全部进入下方滚动区 */}
      <div data-sidebar-nondrop className="relative w-full shrink-0 bg-white" style={{ height: headHeight }}>
        {/* logo：窄版居中在 y=52，宽版上移到 y=20（Figma 宽版稿），左边距始终 24px */}
        <div className="absolute left-[24px] h-[16px] w-[160.403px]" style={{ top: logoTop }}>
          <img
            alt={t("世纪互联办公智能体")}
            className="block h-4 w-auto"
            src={locale === "en" ? "/assets/21v-office-agent-en.svg" : "/assets/9d907.svg"}
          />
        </div>
        {/* 窄版操作项组：logo 上方（y=12），随拖宽淡出到 0% */}
        <div aria-hidden={layoutT > 0.5 ? true : undefined} className="absolute left-[20px] top-[12px] flex items-center gap-[var(--bc-space-8)]" style={{ opacity: 1 - layoutT, pointerEvents: layoutT > 0.5 ? "none" : undefined }}>
          {/* sidebar toggle (close) */}
          <button
            type="button"
            onClick={onClose}
            aria-label={layoutT > 0.5 ? undefined : t(peek ? "展开侧边栏" : "收起侧边栏")}
            className="flex size-[24px] cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <span className="relative h-full min-w-px flex-1">
              <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src={mobile ? "/assets/a8ef3.svg" : "/assets/0c886.svg"} />
            </span>
          </button>
          {/* search button */}
          <button
            type="button"
            aria-label={layoutT > 0.5 ? undefined : t("搜索")}
            onClick={onSearch}
            className="flex size-[24px] cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <span className="relative h-full min-w-px flex-1">
              <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/ed737.svg" />
            </span>
          </button>
        </div>
        {/* 宽版操作项组：logo 右边（Figma x=204/y=16，距右 12px），随拖宽淡入到 100% */}
        <div aria-hidden={layoutT > 0.5 ? undefined : true} className="absolute right-[12px] top-[16px] flex items-center gap-[var(--bc-space-8)]" style={{ opacity: layoutT, pointerEvents: layoutT > 0.5 ? undefined : "none" }}>
          {/* search button */}
          <button
            type="button"
            aria-label={layoutT > 0.5 ? t("搜索") : undefined}
            onClick={onSearch}
            className="flex size-[24px] cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <span className="relative h-full min-w-px flex-1">
              <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/ed737.svg" />
            </span>
          </button>
          {/* sidebar toggle：桌面是折叠 icon，浮层抽屉是关闭 icon（Figma 9254:45576） */}
          <button
            type="button"
            onClick={onClose}
            aria-label={layoutT > 0.5 ? t(mobile ? "关闭侧边栏" : peek ? "展开侧边栏" : "收起侧边栏") : undefined}
            className="flex size-[24px] cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <span className="relative h-full min-w-px flex-1">
              <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src={mobile ? "/assets/automation-close.svg" : "/assets/0c886.svg"} />
            </span>
          </button>
        </div>
        {/* 新任务 */}
        <button
          type="button"
          onClick={onNewChat}
          className={`absolute left-[12px] right-[12px] flex h-[40px] cursor-pointer items-center gap-[var(--bc-space-8)] overflow-clip rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] transition-colors ${
            !projectListOpen && !automationOpen && !libraryOpen && !extensionsOpen && activeId === null && activeProjectId === null ? "bg-[var(--bc-bg-gray-selected)]" : "hover:bg-[var(--bc-bg-gray-hover)]"
          }`}
          style={{ top: newChatTop }}
        >
          <span className="relative size-[16px] shrink-0">
            <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/a4798.svg" />
          </span>
          <span
            className={`min-w-px flex-1 truncate text-left  text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${
              !projectListOpen && !automationOpen && !libraryOpen && !extensionsOpen && activeId === null && activeProjectId === null
                ? "font-medium"
                : "font-normal"
            }`}
          >
            {t("新任务")}
          </span>
        </button>
      </div>

      {/* 滚动后常驻的 12px 白色安全区：盖住「新任务」按钮下方被切半行的内容；只做遮罩、不参与布局 */}
      {sidebarScrolled && (
        <div aria-hidden className="pointer-events-none absolute left-0 right-0 z-[15] h-[12px] bg-white" style={{ top: headHeight }} />
      )}

      {/* 滚动区域：新任务以下所有内容（导航 / 项目 / 任务）整体滚动；容器铺满 240px，滚动条贴侧栏最右侧 */}
      <div ref={scrollRef} onScroll={handleSidebarScroll} className="sidebar-scroll flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-[var(--bc-space-12)]">
        {/* 导航项：顺序和显示数量来自「更多 → 自定义导航」（默认 3 个 + 更多）。
            「新任务」在上面的固定 head 里，不参与排序；「更多」永远最后一项，收纳折叠的导航项 */}
        <div className="flex w-full shrink-0 flex-col pb-[var(--bc-space-12)]" data-sidebar-nav data-sidebar-nondrop>
          {navDisplayed.map(entry => {
            const active = navEntryActive(entry);
            const handleNavClick = entry.workbenchId
              ? () => onOpenWorkbench?.(entry.workbenchId as string)
              : entry.id === "projects" ? onOpenProjects
              : entry.id === "automation" ? onOpenAutomation
              : entry.id === "library" ? onOpenLibrary
              : entry.id === "extensions" ? onOpenExtensions
              // 会议助手暂无独立页面，点一下只收起浮层
              : () => setMoreNavOpen(false);
            const handleClick = () => {
              setMoreNavSelected(null);
              handleNavClick();
            };
            // 自定义工作台行：hover 整行时行尾浮出「取消导航」（Figma 10444:69362），
            // 按钮绝对定位、不占位，所以平时标题撑满、不位移
            if (entry.workbenchId) {
              return (
                <div
                  key={entry.id}
                  data-sidebar-nav-item={entry.id}
                  data-active={active ? "" : undefined}
                  aria-current={active ? "page" : undefined}
                  className={`group relative flex h-[40px] w-full items-center gap-[var(--bc-space-8)] overflow-clip rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] transition-colors ${
                    active ? "bg-[var(--bc-bg-gray-selected)]" : "hover:bg-[var(--bc-bg-gray-hover)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={handleClick}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-[var(--bc-space-8)] text-left"
                  >
                    <span className="relative size-[16px] shrink-0">
                      <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src={entry.icon} />
                    </span>
                    <span
                      className={`min-w-px flex-1 truncate text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${
                        active ? "font-medium" : "font-normal"
                      } group-hover:pr-[26px]`}
                    >
                      {entry.label}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t("取消导航")}
                    data-sidebar-nav-remove={entry.workbenchId}
                    onClick={() => removeNavWorkbench(entry.workbenchId as string)}
                    className="absolute right-[4px] top-1/2 flex size-[24px] -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] opacity-0 pointer-events-none transition-opacity hover:bg-[var(--bc-bg-gray-hover)] focus-visible:opacity-100 focus-visible:pointer-events-auto group-hover:opacity-100 group-hover:pointer-events-auto"
                  >
                    <SystemIcon src="/assets/workbench-menu-unsubscribe.svg" alt="" className="size-[16px]" />
                  </button>
                </div>
              );
            }
            return (
              <button
                key={entry.id}
                type="button"
                data-sidebar-nav-item={entry.id}
                onClick={handleClick}
                className={`flex h-[40px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] overflow-clip rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] transition-colors ${
                  active ? "bg-[var(--bc-bg-gray-selected)]" : "hover:bg-[var(--bc-bg-gray-hover)]"
                }`}
              >
                <span className="relative size-[16px] shrink-0">
                  <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src={entry.icon} />
                </span>
                <span
                  className={`min-w-px flex-1 truncate text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${
                    active ? "font-medium" : "font-normal"
                  }`}
                >
                  {entry.label}
                </span>
              </button>
            );
          })}
          {/* 更多 — Figma 10427:67437：右侧弹出浮层，收纳折叠的导航项 + 自定义导航入口 */}
          <button
            ref={moreNavRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={moreNavOpen && !itemDragging}
            data-sidebar-more-trigger
            onMouseEnter={itemDragging ? undefined : event => { if (event.buttons === 0) openMoreNav(); }}
            onMouseLeave={itemDragging ? undefined : deferCloseMoreNav}
            onClick={openMoreNav}
            data-active={(itemDragging ? moreNavBold : moreNavActive) ? "" : undefined}
            className={`flex h-[40px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] overflow-clip rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] transition-colors ${
              (itemDragging ? moreNavBold : moreNavActive) ? "bg-[var(--bc-bg-gray-selected)]" : "hover:bg-[var(--bc-bg-gray-hover)]"
            }`}
          >
            <span className="relative size-[16px] shrink-0">
              <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/workbench-nav-more.svg" />
            </span>
            <span
              className={`min-w-px flex-1 truncate text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${
                moreNavBold ? "font-medium" : "font-normal"
              }`}
            >
              {t("更多")}
            </span>
          </button>
        </div>

        {moreNavOpen && !itemDragging && (
          <OperationMenu
            ref={moreNavPanelRef}
            anchor={moreNavRef.current}
            submenu
            submenuAlign="top"
            gap={4}
            animateIn
            role="menu"
            aria-label={t("更多")}
            data-sidebar-more-nav=""
            onMouseEnter={openMoreNav}
            onMouseLeave={deferCloseMoreNav}
            // 子面板默认离锚点 4px，设计稿是 8px（侧栏 228 → 面板 236）
            style={{ marginLeft: 4 }}
            className="w-[192px] overflow-visible rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-white px-[var(--bc-space-8)] py-[var(--bc-space-4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
          >
            <div className="flex flex-col py-[var(--bc-space-4)]">
              {/* 折叠区：没显示在侧栏的导航项按编辑器里的顺序排在这里。
                  自定义工作台点开对应 Artifact，行尾「取消导航」只在 hover 该行时出现（设计稿 10444:69362） */}
              {navCollapsed.map(entry => entry.workbenchId ? (() => {
                const selectedHere = moreNavOpen && moreNavSelectedId === entry.workbenchId;
                const rowActive = !navFlyActive && (navEntryActive(entry) || selectedHere);
                return (
                <div
                  key={entry.id}
                  className={`group relative flex w-full items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[11px] ${
                    rowActive ? "bg-[var(--bc-bg-gray-selected)]" : "hover:bg-[var(--bc-bg-gray-hover)]"
                  }`}
                  data-nav-workbench={entry.workbenchId}
                  data-active={rowActive ? "" : undefined}
                  data-selected={selectedHere ? "" : undefined}
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-active={rowActive ? "" : undefined}
                    aria-current={navEntryActive(entry) ? "page" : undefined}
                    onClick={() => { setMoreNavOpen(false); onOpenWorkbench?.(entry.workbenchId as string); }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-[var(--bc-space-8)] text-left"
                  >
                    <SystemIcon src={entry.icon} alt="" className="size-[16px] shrink-0" />
                    {/* 默认文字撑满容器（取消按钮绝对定位、不占位）；hover 出行尾按钮时右侧留 30px 让位 */}
                    <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] group-hover:pr-[30px] ${rowActive ? "font-medium" : "font-normal"}`}>{entry.label}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t("取消导航")}
                    data-nav-workbench-remove
                    onClick={() => removeNavWorkbench(entry.workbenchId as string)}
                    className="absolute right-[8px] top-1/2 flex size-[24px] -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] opacity-0 pointer-events-none transition-opacity hover:bg-[var(--bc-bg-gray-hover)] focus-visible:opacity-100 focus-visible:pointer-events-auto group-hover:opacity-100 group-hover:pointer-events-auto"
                  >
                    <SystemIcon src="/assets/workbench-menu-unsubscribe.svg" alt="" className="size-[16px]" />
                  </button>
                </div>
                );
              })() : (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitem"
                  data-nav-collapsed-item={entry.id}
                  data-active={navEntryActive(entry) ? "" : undefined}
                  onClick={() => {
                    setMoreNavOpen(false);
                    if (entry.id === "projects") onOpenProjects();
                    else if (entry.id === "automation") onOpenAutomation();
                    else if (entry.id === "library") onOpenLibrary();
                    else if (entry.id === "extensions") onOpenExtensions();
                  }}
                  className={`flex w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] ${
                    navEntryActive(entry) ? "bg-[var(--bc-bg-gray-selected)] font-medium" : "font-normal hover:bg-[var(--bc-bg-gray-hover)]"
                  }`}
                >
                  <SystemIcon src={entry.icon} alt="" className="size-[16px] shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                </button>
              ))}

              {/* 分组分隔线：「工作台条目之后、自定义导航之前」，1px #F2F2F2，左右各缩进 8px（10444:69362）。
                  一个工作台都没加进导航时上面没有行，这条线就失去分组意义，直接隐藏。 */}
              {navCollapsed.length > 0 && (
                <div className="px-[var(--bc-space-8)]" data-sidebar-more-divider aria-hidden>
                  <div className="h-px w-full bg-[var(--bc-line-gray-light)]" />
                </div>
              )}

              {/* 自定义导航 */}
              <button
                type="button"
                role="menuitem"
                data-sidebar-nav-customize
                onClick={() => { setMoreNavOpen(false); setNavEditorOpen(true); }}
                className="flex w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <SystemIcon src="/assets/workbench-nav-custom.svg" alt="" className="size-[16px] shrink-0" />
                <span className="whitespace-nowrap">{t("自定义导航")}</span>
              </button>
            </div>
          </OperationMenu>
        )}

      {/* 置顶分组（Figma 101:1826）：置顶的任务 + 项目共用一组，排在导航项之后、项目分组之前。
          置顶项从下方「任务 / 项目」分组移出，只在这里出现；组内有项目时任务行带聊天气泡图标，全是任务时都不带。
          置顶项目可点行展开/收起其下任务，与普通项目共用 expandedProjectIds，但分组折叠各自独立。 */}
      {pinnedEntries.length > 0 && (
      <div
        className={`shrink-0 w-full pb-[var(--bc-space-16)] flex flex-col items-start rounded-[var(--bc-radius-8)] transition-colors ${zoneClass("pinned")}`}
        data-sidebar-pinned
        data-sidebar-drop-zone={manualPinned ? undefined : "pinned"}
      >
        {/* 分组标题：属于置顶投放区的一部分，拖拽命中时跟整块一起变灰（data-sidebar-drop-ignore 只用于压掉标题内的 hover 灰块） */}
        <div className={`group sticky ${!itemDragging ? "top-[8px]" : "top-0"} z-20 flex w-full items-center p-[var(--bc-space-none)] transition-colors ${zoneClass("pinned") ? "rounded-t-[var(--bc-radius-8)] bg-transparent" : "bg-white"} ${stickyMaskClass("pinned")}`} data-sidebar-sticky-heading="pinned" data-sidebar-drop-ignore>
          <button
            type="button"
            aria-expanded={pinnedExpanded}
            onClick={() => setPinnedExpanded(expanded => !expanded)}
            className="flex w-full cursor-pointer items-center gap-[var(--bc-space-4)] rounded-[var(--bc-radius-4)] px-[var(--bc-space-12)] py-[var(--spacing)] pr-[36px] text-left"
          >
            <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">{t("置顶")}</span>
            <svg
              aria-hidden
              className={`size-[16px] shrink-0 text-[color:var(--bc-content-tertiary)] transition-opacity ${pinnedExpanded ? `opacity-0 ${!itemDragging ? "group-hover:opacity-100" : ""}` : "opacity-100"}`}
              viewBox="0 0 16 16"
              fill="none"
            >
              <path d={pinnedExpanded ? "M4 6L8 10L12 6" : "M6 4L10 8L6 12"} stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" aria-label={t("置顶排序")} aria-haspopup="menu"
            aria-expanded={Boolean(pinnedSortAnchor)} data-sidebar-pinned-sort-trigger
            onClick={event => setPinnedSortAnchor(pinnedSortAnchor ? null : event.currentTarget)}
            className={`absolute right-[4px] top-[3px] flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] transition-opacity hover:bg-[var(--bc-bg-gray-hover)] focus-visible:opacity-100 focus-visible:pointer-events-auto ${pinnedSortAnchor ? "bg-[var(--bc-bg-gray-hover)]" : !itemDragging ? "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto" : "opacity-0 pointer-events-none"}`}>
            <SystemIcon src="/assets/workbench-nav-more.svg" alt="" className="size-[16px] opacity-[0.43]" />
          </button>
          {pinnedSortAnchor && <PinnedSortMenu anchor={pinnedSortAnchor} mode={pinnedSort.mode}
            onSelect={mode => updatePinnedSort({ mode, order: mode === "manual" || pinnedSort.order.length ? manualOrder : [] })}
            onClose={() => setPinnedSortAnchor(null)} />}
        </div>
        {pinnedExpanded && (
          <div className="relative flex w-full flex-col items-start" data-sidebar-manual-pinned-list={manualPinned ? "" : undefined}>
            {pinnedEntries.map(entry => {
              const key = pinnedEntryKey(entry);
              if (entry.kind === "task") {
                const item = entry.task;
                const isActive = activeId === item.id;
                const isHover = hoverPinnedTaskId === item.id && !itemDragging;
                const hasMenu = menuId === item.id;
                return (
                  <div
                    key={key}
                    role="button"
                    tabIndex={0}
                    data-sidebar-pinned-task={item.id}
                    data-sidebar-pinned-entry={key}
                    data-sidebar-pinned-target={key}
                    {...dragItemProps({
                      key, kind: "task", id: item.id, title: item.title,
                      icon: "/assets/sidebar-task-chat.svg", from: "pinned",
                    })}
                    onMouseEnter={() => setHoverPinnedTaskId(item.id)}
                    onMouseLeave={() => { if (menuId !== item.id) setHoverPinnedTaskId(null); }}
                    onClick={() => { onSelect(item.id); setMenuId(null); }}
                    onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(item.id); setMenuId(null); } }}
                    className={`flex h-[40px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] overflow-hidden rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] text-left transition-colors ${isDragOrigin(key) ? "" : isActive ? "bg-[var(--bc-bg-gray-selected)]" : hoverBg(isHover)}`}
                  >
                    {showPinnedTaskIcon(entry, hasPinnedProject) && (
                      <SystemIcon src="/assets/sidebar-task-chat.svg" alt="" className={`shrink-0 ${dragOriginIcon(key)}`} />
                    )}
                    <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${dragOriginText(key)} ${isActive ? "font-medium" : "font-normal"}`}>
                      {item.title}
                    </span>
                    {/* 置顶分组里不再重复显示置顶标记；loading / 未读 / 更多操作照常 */}
                    {renderTaskTrailing(item.id, false, isHover, hasMenu)}
                  </div>
                );
              }
              const project = entry.project;
              const isHover = hoverPinnedProjectId === project.id && !itemDragging;
              const hasMenu = projectMenuId === project.id;
              const projectTasks = projectTasksOf(project.id);
              // 置顶项目与普通项目共用展开状态：点行展开/收起其下任务。
              // 任务全被置顶时列表为空，按关闭态显示（即便之前已被自动展开），点行仍直达项目页
              const isProjectExpanded = projectTasks.length > 0 && expandedProjectIds.has(project.id);
              const tasksCollapsed = projectTasks.length >= 10 && !expandedTaskProjectIds.has(project.id);
              const visibleProjectTasks = tasksCollapsed ? projectTasks.slice(0, 5) : projectTasks;
              // 置顶项目：折叠时把子任务状态冒泡到项目行（待确认 > 未读 > 执行中，只显示一个）
              const showStatus = !isProjectExpanded && !isHover && !hasMenu && projectHasStatus(projectTasks);
              const togglePinnedProject = () => {
                setProjectMenuId(null);
                if (projectTasks.length === 0) {
                  onSelectProject(project.id);
                  return;
                }
                setExpandedProjectIds(current => {
                  const next = new Set(current);
                  if (next.has(project.id)) next.delete(project.id);
                  else next.add(project.id);
                  return next;
                });
              };
              return (
                <div
                  key={key}
                  data-sidebar-pinned-entry={key}
                  className={`w-full rounded-[var(--bc-radius-8)] transition-colors ${zoneClass(`pinned-project:${project.id}`)}`}
                  data-sidebar-drop-zone={`pinned-project:${project.id}`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={isProjectExpanded}
                    data-sidebar-pinned-project={project.id}
                    data-sidebar-pinned-target={key}
                    {...dragItemProps({
                      key, kind: "project", id: project.id, title: project.name,
                      icon: "/assets/6bcaa.svg", from: "pinned",
                    })}
                    onMouseEnter={() => setHoverPinnedProjectId(project.id)}
                    onMouseLeave={() => { if (!hasMenu) setHoverPinnedProjectId(null); }}
                    onClick={togglePinnedProject}
                    onKeyDown={event => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      togglePinnedProject();
                    }}
                    className={`flex h-[40px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] overflow-hidden rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] text-left transition-colors ${isDragOrigin(key) ? "" : hoverBg(isHover)}`}
                  >
                    <SystemIcon src={projectRowIcon(isProjectExpanded, !mobile && projectTasks.length > 0 && isHover)} alt="" className={`shrink-0 ${dragOriginIcon(key)}`} />
                    <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${dragOriginText(key)}`}>
                      {project.name}
                    </span>
                    {showStatus && renderProjectStatus(projectTasks)}
                    {(isHover || hasMenu) && (
                      <>
                        <button
                          type="button"
                          aria-label={t("项目更多操作")}
                          onClick={event => {
                            event.stopPropagation();
                            if (hasMenu) { setProjectMenuId(null); return; }
                            setMenuAnchor(event.currentTarget);
                            setMenuId(null);
                            setProjectMenuId(project.id);
                            setHoverPinnedProjectId(project.id);
                          }}
                          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
                        >
                          <svg width="3" height="12" viewBox="0 0 2.66667 12" fill="none">
                            <path d={svgSidebar.p19c91c80} fill="black" fillOpacity="0.38" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          aria-label={`在${project.name}中新建任务`}
                          onClick={event => {
                            event.stopPropagation();
                            setProjectMenuId(null);
                            onNewProjectTask(project.id);
                          }}
                          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
                        >
                          <SystemIcon src="/assets/49891.svg" alt="" />
                        </button>
                      </>
                    )}
                  </div>
                  {isProjectExpanded && visibleProjectTasks.map(task => {
                    const isTaskActive = activeId === task.id;
                    const isTaskHover = hoverId === task.id && !itemDragging;
                    const hasTaskMenu = menuId === task.id;
                    return (
                      <div
                        key={task.id}
                        role="button"
                        tabIndex={0}
                        data-sidebar-pinned-project-task={task.id}
                        {...dragItemProps({
                          key: `task:${task.id}`, kind: "task", id: task.id, title: task.title,
                          icon: "/assets/sidebar-task-chat.svg", from: "project",
                        })}
                        onMouseEnter={() => setHoverId(task.id)}
                        onMouseLeave={() => { if (!hasTaskMenu) setHoverId(null); }}
                        onClick={() => { onSelect(task.id); setMenuId(null); }}
                        onKeyDown={event => {
                          if (event.key !== "Enter" && event.key !== " ") return;
                          event.preventDefault();
                          onSelect(task.id);
                          setMenuId(null);
                        }}
                        className={`flex h-[40px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] overflow-hidden rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[36px] pr-[var(--bc-space-4)] text-left transition-colors ${isDragOrigin(`task:${task.id}`) ? "" : isTaskActive ? "bg-[var(--bc-bg-gray-selected)]" : hoverBg(isTaskHover)}`}
                      >
                        <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${dragOriginText(`task:${task.id}`)} ${isTaskActive ? "font-medium" : "font-normal"}`}>
                          {task.title}
                        </span>
                        {renderTaskTrailing(task.id, Boolean(task.pinned), isTaskHover, hasTaskMenu)}
                      </div>
                    );
                  })}
                  {isProjectExpanded && projectTasks.length >= 10 && (
                    <div className="flex w-full flex-col items-start px-[var(--bc-space-32)] pb-[var(--bc-space-8)]">
                      <button
                        type="button"
                        aria-label={tasksCollapsed ? `展开${project.name}的全部任务` : `收起${project.name}的任务`}
                        onClick={() => setExpandedTaskProjectIds(current => {
                          const next = new Set(current);
                          if (next.has(project.id)) next.delete(project.id);
                          else next.add(project.id);
                          return next;
                        })}
                        className="cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)] hover:bg-[var(--bc-bg-gray-hover)]"
                      >
                        {t(tasksCollapsed ? "更多任务" : "收起")}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {manualPinned && drag && insertTop !== null && <NavDropIndicator top={insertTop} rowHeight={40} attribute="pinned" />}
          </div>
        )}
      </div>
      )}

      {/* projects */}
      {visibleSidebarProjects.length > 0 && (
      <div className="shrink-0 w-full pb-[var(--bc-space-16)] flex flex-col items-start">
        {/* 项目分组整块就是「拖出置顶」的投放区：置顶项目拖回来时整块变灰，
            与「任务」区（置顶任务拖回普通任务）的反馈保持一致；项目块之间的落点不再各自点亮 */}
        <div
          className={`flex w-full flex-col items-start rounded-[var(--bc-radius-8)] transition-colors ${zoneClass("projects")}`}
          data-sidebar-drop-zone={drag !== null ? "projects" : undefined}
        >
        {/* 分组标题吸顶：滚到「新任务」下方时固定，项目列表从标题底下滚过；命中本区时标题跟整块一起变灰 */}
        <div className={`group sticky ${!itemDragging ? "top-[8px]" : "top-0"} z-20 m-[var(--bc-space-none)] flex w-full items-center p-[var(--bc-space-none)] transition-colors ${zoneClass("projects") ? "rounded-t-[var(--bc-radius-8)] bg-transparent" : "bg-white"} ${stickyMaskClass("projects")}`} data-sidebar-sticky-heading="projects" data-sidebar-drop-ignore>
          <button
            type="button"
            aria-expanded={projectsExpanded}
            onClick={() => setProjectsExpanded(expanded => !expanded)}
            className="flex w-full cursor-pointer items-center gap-[var(--bc-space-4)] rounded-[var(--bc-radius-4)] px-[var(--bc-space-12)] py-[var(--spacing)] pr-[36px] text-left"
          >
            <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">{t("项目")}</span>
            <svg
              aria-hidden
              className={`size-[16px] shrink-0 text-[color:var(--bc-content-tertiary)] transition-opacity ${projectsExpanded ? `opacity-0 ${!itemDragging ? "group-hover:opacity-100" : ""}` : "opacity-100"}`}
              viewBox="0 0 16 16"
              fill="none"
            >
              <path d={projectsExpanded ? "M4 6L8 10L12 6" : "M6 4L10 8L6 12"} stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {(!projectsExpanded || visibleSidebarProjects.length > 0) && (
            <button
              type="button"
              aria-label={t("新建项目")}
              onClick={() => setCreateProjectOpen(true)}
              className={`absolute ${hasExpandedProjects ? "right-[36px]" : "right-[4px]"} top-[3px] flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)] transition-opacity ${itemDragging ? "opacity-0 pointer-events-none" : mobile ? "" : "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"}`}
            >
              <SystemIcon src="/assets/project-add.svg" alt="" className="shrink-0" />
            </button>
          )}
          {/* Figma 101:1826：有项目展开时，x=156 处出现「折叠所有项目」入口；全部收起后自行消失 */}
          {hasExpandedProjects && (
            <SmallTip key={itemDragging ? "item-drag" : "idle"} open={itemDragging ? false : undefined} label={t("折叠所有项目")} side="top">
              <button
                type="button"
                aria-label={t("折叠所有项目")}
                onClick={() => setExpandedProjectIds(previous => new Set([...previous].filter(id => !visibleSidebarProjects.some(project => project.id === id))))}
                className="absolute right-[4px] top-[3px] flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <SystemIcon src="/assets/sidebar-collapse.svg" alt="" className="shrink-0" />
              </button>
            </SmallTip>
          )}
        </div>
        {projectsExpanded && visibleSidebarProjects.length === 0 && (
          <div className="flex w-full flex-col items-start p-[var(--bc-space-8)]">
            <button
              type="button"
              aria-label={t("新建项目")}
              onClick={() => setCreateProjectOpen(true)}
              className="flex cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[3px] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <SystemIcon src="/assets/4fe43.svg" alt="" className="shrink-0" />
              <span className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("新建项目")}</span>
            </button>
          </div>
        )}
        {projectsExpanded && visibleSidebarProjects.length > 0 && (
          <div className="flex w-full flex-col items-start">
            {displayedSidebarProjects.map(project => {
              const projectTasks = projectTasksOf(project.id);
              // 10 条及以上先露 5 条；「更多 / 收起」只在展开的项目下出现
              const tasksCollapsed = projectTasks.length >= 10 && !expandedTaskProjectIds.has(project.id);
              const visibleProjectTasks = tasksCollapsed ? projectTasks.slice(0, 5) : projectTasks;
              const isActiveProjectContext = activeProjectId === project.id;
              const isActiveProjectHome = isActiveProjectContext && activeId === null;
              // 任务全被置顶（已移到置顶区）时列表为空：即便之前自动展开过，也要显示关闭态
              const isProjectExpanded = projectTasks.length > 0 && expandedProjectIds.has(project.id);
              const isProjectHover = hoverProjectId === project.id && !itemDragging;
              const hasProjectMenu = projectMenuId === project.id;
              // 项目折叠时，子任务状态冒泡到项目行：待确认 > 未读 > 执行中，只显示一个；展开后状态回到各自任务行
              const showProjectStatus =
                !isProjectExpanded && !isProjectHover && !hasProjectMenu && projectHasStatus(projectTasks);
              return (
                <div
                  key={project.id}
                  className={`w-full rounded-[var(--bc-radius-8)] transition-colors ${zoneClass(`project:${project.id}`)}`}
                  data-sidebar-drop-zone={`project:${project.id}`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={isProjectExpanded}
                    {...dragItemProps({
                      key: `project:${project.id}`, kind: "project", id: project.id, title: project.name,
                      icon: "/assets/6bcaa.svg", from: "project",
                    })}
                    onMouseEnter={() => setHoverProjectId(project.id)}
                    onMouseLeave={() => { if (!hasProjectMenu) setHoverProjectId(null); }}
                    onClick={() => {
                      if (projectTasks.length === 0) {
                        onSelectProject(project.id);
                        return;
                      }
                      setExpandedProjectIds(current => {
                        const next = new Set(current);
                        if (next.has(project.id)) next.delete(project.id);
                        else next.add(project.id);
                        return next;
                      });
                    }}
                    onKeyDown={event => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      if (projectTasks.length === 0) onSelectProject(project.id);
                      else {
                        setExpandedProjectIds(current => {
                          const next = new Set(current);
                          if (next.has(project.id)) next.delete(project.id);
                          else next.add(project.id);
                          return next;
                        });
                      }
                    }}
                    className={`flex h-[40px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] overflow-hidden rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] text-left transition-colors ${isDragOrigin(`project:${project.id}`) ? "" : isActiveProjectHome ? "bg-[var(--bc-bg-gray-selected)]" : hoverBg(isProjectHover)}`}
                  >
                    <SystemIcon src={projectRowIcon(isProjectExpanded, !mobile && projectTasks.length > 0 && isProjectHover)} alt="" className={`shrink-0 ${dragOriginIcon(`project:${project.id}`)}`} />
                    <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${dragOriginText(`project:${project.id}`)}`}>
                      {project.name}
                    </span>
                    {showProjectStatus && renderProjectStatus(projectTasks)}
                    {project.pinned && !showProjectStatus && !isProjectHover && !hasProjectMenu && (
                      <div className="flex size-[24px] shrink-0 items-center justify-center">
                        <svg width="12" height="13" viewBox="0 0 12 12.6667" fill="none">
                          <path d={svgSidebar.p3170f400} fill="black" fillOpacity="0.26" />
                          <path d="M0 0H12V1.33333H0V0Z" fill="black" fillOpacity="0.26" />
                        </svg>
                      </div>
                    )}
                    {(isProjectHover || hasProjectMenu) && (
                      <>
                        <button
                          type="button"
                          aria-label={t("项目更多操作")}
                          onClick={event => {
                            event.stopPropagation();
                            if (hasProjectMenu) {
                              setProjectMenuId(null);
                              return;
                            }
                            setMenuAnchor(event.currentTarget);
                            setMenuId(null);
                            setProjectMenuId(project.id);
                            setHoverProjectId(project.id);
                          }}
                          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
                        >
                          <svg width="3" height="12" viewBox="0 0 2.66667 12" fill="none">
                            <path d={svgSidebar.p19c91c80} fill="black" fillOpacity="0.38" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          aria-label={`在${project.name}中新建任务`}
                          onClick={event => {
                            event.stopPropagation();
                            setProjectMenuId(null);
                            onNewProjectTask(project.id);
                          }}
                          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
                        >
                          <SystemIcon src="/assets/49891.svg" alt="" />
                        </button>
                      </>
                    )}
                  </div>
                  {isProjectExpanded && visibleProjectTasks.map(task => {
                    const isTaskActive = activeId === task.id;
                    const isTaskHover = hoverId === task.id && !itemDragging;
                    const hasTaskMenu = menuId === task.id;
                    return (
                      <div
                        key={task.id}
                        role="button"
                        tabIndex={0}
                        data-sidebar-project-task={task.id}
                        {...dragItemProps({
                          key: `task:${task.id}`, kind: "task", id: task.id, title: task.title,
                          icon: "/assets/sidebar-task-chat.svg", from: "project",
                        })}
                        onMouseEnter={() => setHoverId(task.id)}
                        onMouseLeave={() => { if (!hasTaskMenu) setHoverId(null); }}
                        onClick={() => { onSelect(task.id); setMenuId(null); }}
                        onKeyDown={event => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelect(task.id);
                            setMenuId(null);
                          }
                        }}
                        className={`flex h-[40px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] overflow-hidden rounded-[var(--bc-radius-8)] py-[var(--bc-space-8)] pl-[36px] pr-[var(--bc-space-4)] text-left transition-colors ${isDragOrigin(`task:${task.id}`) ? "" : isTaskActive ? "bg-[var(--bc-bg-gray-selected)]" : hoverBg(isTaskHover)}`}
                      >
                        <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${dragOriginText(`task:${task.id}`)} ${isTaskActive ? "font-medium" : "font-normal"}`}>
                          {task.title}
                        </span>
                        {renderTaskTrailing(task.id, Boolean(task.pinned), isTaskHover, hasTaskMenu)}
                      </div>
                    );
                  })}
                  {/* 去掉上方的 pt-[10px]：这层留白把按钮和上一行任务隔开，悬停底色看着悬空；
                      下方 pb-[var(--bc-space-8)] 保留，左右缩进用来和任务文字对齐 */}
                  {isProjectExpanded && projectTasks.length >= 10 && (
                    <div className="flex w-full flex-col items-start px-[var(--bc-space-32)] pb-[var(--bc-space-8)]">
                      <button
                        type="button"
                        aria-label={tasksCollapsed ? `展开${project.name}的全部任务` : `收起${project.name}的任务`}
                        onClick={() => setExpandedTaskProjectIds(current => {
                          const next = new Set(current);
                          if (next.has(project.id)) next.delete(project.id);
                          else next.add(project.id);
                          return next;
                        })}
                        className="cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)] hover:bg-[var(--bc-bg-gray-hover)]"
                      >
                        {t(tasksCollapsed ? "更多任务" : "收起")}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {/* 项目 >= 10 时折叠，点「更多项目 / 收起」切换全部（Figma 101:1826） */}
            {/* 设计稿：「更多项目」与项目图标左对齐（缩进 12px），不同于「更多任务」与任务文字对齐（36px） */}
            {visibleSidebarProjects.length >= 10 && (
              <div className="flex w-full flex-col items-start px-[var(--bc-space-8)] pb-[var(--bc-space-8)]">
                <button
                  type="button"
                  aria-label={t(projectsCollapsed ? "展开全部项目" : "收起部分项目")}
                  onClick={() => setProjectsShowAll(showAll => !showAll)}
                  className="cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)] hover:bg-[var(--bc-bg-gray-hover)]"
                >
                  {t(projectsCollapsed ? "更多项目" : "收起")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      </div>
      )}

      {/* tasks */}
      {(standaloneTasks.length > 0 || taskListEntries.length > 0) && (
      <div className={`flex w-full flex-col items-start rounded-[var(--bc-radius-8)] transition-colors ${zoneClass("tasks")}`} data-sidebar-drop-zone="tasks">
        {/* 分组标题吸顶：升到顶部时把「项目」标题顶走，任务列表从其下方滚过；拖拽命中本区时标题跟整块一起变灰 */}
        <div className={`group sticky ${!itemDragging ? "top-[8px]" : "top-0"} z-20 flex w-full shrink-0 items-center p-[var(--bc-space-none)] transition-colors ${zoneClass("tasks") ? "rounded-t-[var(--bc-radius-8)] bg-transparent" : "bg-white"} ${stickyMaskClass("tasks")}`} data-sidebar-sticky-heading="tasks" data-sidebar-drop-ignore>
          <button
            type="button"
            aria-expanded={tasksExpanded}
            onClick={() => setTasksExpanded(expanded => !expanded)}
            className="flex w-full cursor-pointer items-center gap-[var(--bc-space-4)] rounded-[var(--bc-radius-4)] px-[var(--bc-space-12)] py-[var(--spacing)] text-left"
          >
            <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">{t("任务")}</span>
            <svg
              aria-hidden
              className={`size-[16px] shrink-0 text-[color:var(--bc-content-tertiary)] transition-opacity ${tasksExpanded ? `opacity-0 ${!itemDragging ? "group-hover:opacity-100" : ""}` : "opacity-100"}`}
              viewBox="0 0 16 16"
              fill="none"
            >
              <path d={tasksExpanded ? "M4 6L8 10L12 6" : "M6 4L10 8L6 12"} stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {tasksExpanded && <div className="flex w-full flex-col">
          {taskListEntries.map(entry => {
              if (entry.kind === "ghost") {
                const { task, index } = entry.ghost;
                return (
                  <div key={`ghost:${task.id}`} className="relative pointer-events-none" aria-hidden data-sidebar-task-ghost={task.id} data-sidebar-task-ghost-title={task.title} data-task-index={index}>
                    <div className="sidebar-task-row-exit overflow-hidden">
                      <div className="w-full h-[40px] rounded-[var(--bc-radius-8)] flex items-center gap-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] py-[var(--bc-space-8)] text-left">
                        <p className="sidebar-task-title-exit flex-1 min-w-0 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] truncate" data-ghost-title={task.title} />
                      </div>
                    </div>
                  </div>
                );
              }
              const item = entry.task;
              const isEntering = enteringTaskIds.has(item.id);
              const isActive = activeId === item.id;
              const isHover = hoverId === item.id && !itemDragging;
              const hasMenu = menuId === item.id;
              return (
                <div key={item.id} className={`relative ${isEntering ? "sidebar-task-row-enter overflow-hidden" : ""}`} data-sidebar-task-row={item.id} data-sidebar-task-enter={isEntering ? "" : undefined}>
                  <div
                    role="button"
                    tabIndex={0}
                    {...dragItemProps({
                      key: `task:${item.id}`, kind: "task", id: item.id, title: item.title,
                      icon: "/assets/sidebar-task-chat.svg", from: "tasks",
                    })}
                    onMouseEnter={() => setHoverId(item.id)}
                    onMouseLeave={() => { if (menuId !== item.id) setHoverId(null); }}
                    onClick={() => { onSelect(item.id); setMenuId(null); }}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { onSelect(item.id); setMenuId(null); } }}
                    className={`w-full h-[40px] rounded-[var(--bc-radius-8)] flex items-center gap-[var(--bc-space-8)] pl-[var(--bc-space-12)] pr-[var(--bc-space-4)] py-[var(--bc-space-8)] text-left transition-colors cursor-pointer
                      ${isDragOrigin(`task:${item.id}`) ? "" : isActive ? "bg-[var(--bc-bg-gray-selected)]" : hoverBg(isHover)}`}
                  >
                    <p className={`flex-1 min-w-0 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] truncate ${isActive ? "font-medium" : ""} ${isEntering ? "sidebar-task-title-enter" : ""} ${dragOriginText(`task:${item.id}`)}`}>{item.title}</p>
                    {renderTaskTrailing(item.id, Boolean(item.pinned), isHover, hasMenu)}
                  </div>
                </div>
              );
            })}
        </div>}
      </div>
      )}
      </div>

      {/* 整行拖拽跟手卡片：位置直接写 transform（不走 React），松手后随 drag 清空一起消失 */}
      {drag && (
        <div
          ref={cloneRef}
          aria-hidden
          data-sidebar-drag-clone
          className="pointer-events-none fixed left-0 top-0 z-[320]"
          style={{
            left: drag.left,
            top: 0,
            width: drag.width,
            height: drag.height,
            transform: `translate3d(${cloneOffsetRef.current.x}px, ${cloneOffsetRef.current.y}px, 0)`,
          }}
        >
          <div className="sidebar-drag-lift flex h-full w-full items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] bg-[rgba(255,255,255,0.86)] px-[var(--bc-space-12)] py-[var(--bc-space-8)] shadow-[0_2px_6px_rgba(0,0,0,0.06),0_10px_28px_rgba(0,0,0,0.12)]">
            <img src={drag.icon} alt="" className="size-[16px] shrink-0 opacity-80" />
            <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
              {drag.title}
            </span>
          </div>
        </div>
      )}

      {/* context menu — fixed to escape overflow clip */}
      {/* 侧栏项目菜单与项目页卡片菜单共用 ProjectActionsMenu，操作项保持一致（编辑项目信息/移交项目/归档/删除） */}
      {menuProject && menuAnchor && (
        <ProjectActionsMenu
          project={menuProject}
          anchor={menuAnchor}
          innerRef={menuRef}
          onClose={closeContextMenu}
          onEdit={() => { setSidebarEditProjectId(menuProject.id); closeContextMenu(); }}
          onTogglePinned={(id, pinned) => setProjects(items => items.map(item => item.id === id ? { ...item, pinned } : item))}
          onTransfer={member => onRequestTransfer(menuProject.id, member)}
          onArchive={() => {
            const projectId = menuProject.id;
            setProjects(items => items.map(item => item.id === projectId ? { ...item, archived: true } : item));
            taskActions.archiveProjectTasks(projectId, true);
            showArchiveToast(() => {
              setProjects(items => items.map(item => item.id === projectId ? { ...item, archived: false } : item));
              taskActions.archiveProjectTasks(projectId, false);
            }, t);
            onOpenProjects();
          }}
          onDelete={() => {
            // 统一走确认弹窗：由 App 层弹「确定要删除此项目吗？」再执行删除
            if (onRequestDeleteProject) {
              onRequestDeleteProject(menuProject.id);
              return;
            }
            setProjects(items => items.filter(item => item.id !== menuProject.id));
            taskActions.removeProjectTasks(menuProject.id);
          }}
        />
      )}

      {/* 侧栏「编辑项目信息」弹窗：编辑态预填当前项目，保存后 toast 反馈 */}
      <CreateProjectDialog
        open={sidebarEditProjectId !== null}
        onOpenChange={open => { if (!open) setSidebarEditProjectId(null); }}
        onCreate={() => {}}
        editProject={sidebarEditProjectId === null ? null : projects.find(item => item.id === sidebarEditProjectId) ?? null}
        onEdit={updates => {
          setProjects(items => items.map(item => item.id === sidebarEditProjectId ? { ...item, name: updates.name, description: updates.description } : item));
          toast.success(t("项目信息已更新"));
        }}
      />

      {/* 任务重命名弹窗：预填当前标题，确定后调用 renameTask 提交 */}
      <RenameTaskDialog
        open={renameTaskId !== null}
        onOpenChange={open => { if (!open) setRenameTaskId(null); }}
        title={renameTaskId === null ? "" : tasks.find(item => item.id === renameTaskId)?.title ?? ""}
        onSubmit={title => { if (renameTaskId !== null) taskActions.renameTask(renameTaskId, title); }}
      />

      {menuTask && (
        <TaskOperationsMenu
          ref={menuRef}
          anchor={menuAnchor}
          task={menuTask}
          projects={projects}
          onTogglePin={() => taskActions.togglePinned(menuTask.id, !menuTask.pinned)}
          onRename={() => setRenameTaskId(menuTask.id)}
          onMove={projectId => {
            taskActions.moveTask(menuTask.id, projectId);
            if (projectId !== undefined) setExpandedProjectIds(current => new Set(current).add(projectId));
          }}
          onCreateProject={() => {
            setPendingTaskMoveId(menuTask.id);
            setCreateProjectOpen(true);
          }}
          onArchive={() => {
            taskActions.archiveTask(menuTask.id, true);
            showArchiveToast(() => taskActions.archiveTask(menuTask.id, false), t);
          }}
          onDelete={() => onRequestDeleteTask(menuTask.id)}
          onClose={closeContextMenu}
        />
      )}

      {profileMenuOpen && (
        <OperationMenu anchor={profileTriggerRef.current}
          ref={profileMenuRef}
          role="menu"
          aria-label={t("用户菜单")}
          className={`${locale === "en" ? "w-[224px]" : "w-[192px]"} overflow-hidden rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-white px-[var(--bc-space-8)] py-[var(--bc-space-4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]`}
        >
          <div className="flex w-full flex-col py-[var(--bc-space-4)]">
            <button
              ref={memoryRowRef}
              type="button"
              role="menuitem"
              aria-haspopup="dialog"
              aria-expanded={memoryPanelOpen}
              onMouseEnter={openMemoryPanel}
              onMouseLeave={deferCloseMemoryPanel}
              onFocus={openMemoryPanel}
              onClick={() => { setProfileMenuOpen(false); setMemoryPanelOpen(false); setMemoryOpen(true); }}
              className={`flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${memoryPanelOpen ? "bg-[var(--bc-bg-gray-hover)]" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}
            >
              <SystemIcon src="/assets/7ba18.svg" alt="" className="size-[16px] shrink-0" />
              <span className="min-w-0 flex-1 whitespace-nowrap font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("记忆")}</span>
              <span className="flex shrink-0 items-center gap-[var(--bc-space-4)]">
                <span className="whitespace-nowrap font-normal text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-secondary)]">{t(memoryEnabled ? "已开启" : "已关闭")}</span>
                <SystemIcon src="/assets/c29c9.svg" alt="" className="size-[16px] shrink-0" />
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => { setProfileMenuOpen(false); onOpenArchive(); }}
              className="flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0" aria-hidden>
                {/* 图形本体的可视范围是 13.333×12（x 0~13.333，y 2~14），
                    平移必须让它落在 1.333~14.667 / 2~14 —— 与其它 16×16 图标同外框居中，
                    否则会整体偏下 2px、贴到框底，看起来就是歪的。 */}
                <path d="M13.333 13.333V4.667L12 2H1.333L0 4.669V13.333C0 13.702.298 14 .667 14H12.667C13.035 14 13.333 13.702 13.333 13.333ZM1.333 6H12V12.667H1.333V6ZM2.157 3.333H11.176L11.843 4.667H1.491L2.157 3.333ZM8.667 7.333H4.667V8.667H8.667V7.333Z" transform="translate(1.333 0)" fill="black" fillOpacity="0.26" />
              </svg>
              <span className="whitespace-nowrap font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("归档数据")}</span>
            </button>
            <button
              ref={languageRowRef}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={languagePanelOpen}
              onMouseEnter={openLanguagePanel}
              onMouseLeave={deferCloseLanguagePanel}
              onFocus={openLanguagePanel}
              onClick={openLanguagePanel}
              className={`flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${languagePanelOpen ? "bg-[var(--bc-bg-gray-hover)]" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}
            >
              <SystemIcon src="/assets/language-globe.svg" alt="" className="size-[16px] shrink-0" />
              <span className="min-w-0 flex-1 whitespace-nowrap text-[color:var(--bc-content-primary)]">{t("语言")}</span>
              <SystemIcon src="/assets/c29c9.svg" alt="" className="size-[16px] shrink-0" />
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => setProfileMenuOpen(false)}
              className="flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <SystemIcon src="/assets/89936.svg" alt="" className="size-[16px] shrink-0" />
              <span className="whitespace-nowrap font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("问题反馈")}</span>
            </button>
            <div className="mx-[var(--bc-space-8)] h-px bg-[var(--bc-line-gray-light)]" />
            <button
              type="button"
              role="menuitem"
              onClick={() => { setProfileMenuOpen(false); setLogoutConfirmOpen(true); }}
              className="flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <SystemIcon src="/assets/9a53a.svg" alt="" className="size-[16px] shrink-0" />
              <span className="whitespace-nowrap font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("退出登录")}</span>
            </button>
          </div>
        </OperationMenu>
      )}
      {profileMenuOpen && memoryPanelOpen && (
        <OperationMenu
          ref={memoryPanelRef}
          submenu
          anchor={memoryRowRef.current}
          role="dialog"
          aria-label={t("记忆")}
          onMouseEnter={openMemoryPanel}
          onMouseLeave={deferCloseMemoryPanel}
          className="w-[192px] rounded-[var(--bc-radius-12)] bg-white p-[var(--bc-space-16)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="flex h-[24px] items-center justify-between">
            <SystemIcon src="/assets/7ba18.svg" alt="" className="size-[24px] shrink-0" />
            <button
              type="button"
              role="switch"
              aria-checked={memoryEnabled}
              aria-label={t("允许记忆")}
              disabled={!memory.available || memory.busy}
              onClick={() => { void memory.change(memoryEnabled ? "disable" : "enable", true); }}
              className="flex h-[20px] w-[40px] shrink-0 cursor-pointer items-center"
            >
              <img src={memoryEnabled ? "/assets/07533.svg" : "/assets/29026.svg"} alt="" className="h-[20px] w-[40px]" />
            </button>
          </div>
          <div className="mt-[var(--bc-space-12)] w-[160px]">
            <p className=" text-[length:var(--bc-font-size-default-s3)] font-semibold leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">{t("允许记忆")}</p>
            <p className="mt-[var(--bc-space-4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">
              {t(memory.demo ? "演示记忆只在本次演示中显示，不参与模型回答。" : "允许 AI 使用您明确保存的个人回答偏好。")}
            </p>
          </div>
        </OperationMenu>
      )}
      {profileMenuOpen && languagePanelOpen && (
        <OperationMenu
          ref={languagePanelRef}
          submenu
          anchor={languageRowRef.current}
          role="menu"
          aria-label={t("语言")}
          onMouseEnter={openLanguagePanel}
          onMouseLeave={deferCloseLanguagePanel}
          className="w-[168px] rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-white px-[var(--bc-space-8)] py-[var(--bc-space-8)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          {(["zh-CN", "en"] as const).map(option => {
            const selected = locale === option;
            const label = option === "zh-CN" ? "简体中文" : "English";
            return (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  setLocale(option);
                  setLanguagePanelOpen(false);
                }}
                className={`flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] ${selected ? "font-medium" : "font-normal"}`}
              >
                <span className="min-w-0 flex-1 whitespace-nowrap">{t(label)}</span>
                {selected && <SystemIcon src="/assets/language-selected.svg" alt="" className="size-[16px] shrink-0" />}
              </button>
            );
          })}
        </OperationMenu>
      )}

      <div data-sidebar-nondrop className="shrink-0 flex w-full items-center px-[var(--bc-space-12)] py-[var(--bc-space-8)] bg-white">
        <button
          ref={profileTriggerRef}
          type="button"
          data-sidebar-profile-trigger
          aria-haspopup="menu"
          aria-expanded={profileMenuOpen}
          onMouseEnter={event => { if (!itemDragging && event.buttons === 0) setProfileHovered(true); }}
          onMouseLeave={() => setProfileHovered(false)}
          onClick={() => {
            setMenuId(null);
            setProjectMenuId(null);
            setProfileMenuOpen(open => !open);
          }}
          className="flex h-[32px] flex-1 min-w-0 cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-12)] py-[var(--bc-space-4)] text-left"
        >
          <UserAvatar name={profile.displayName} seed={profile.avatarSeed} size={24} className="shrink-0" />
          <span className="min-w-0 w-fit grow-0 basis-auto truncate whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{profile.displayName}</span>
          {((profileHovered && !itemDragging) || profileMenuOpen) && (
            <SystemIcon src="/assets/05ead.svg" alt="" className="shrink-0" />
          )}
        </button>
        <UsageIndicator suspended={itemDragging} />
      </div>
      <LogoutDialog
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          logout();
        }}
      />
      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={open => {
          setCreateProjectOpen(open);
          if (!open) setPendingTaskMoveId(null);
        }}
        onCreate={project => {
          const id = Date.now();
          setProjects(current => [...current, { ...project, id }]);
          setProjectsExpanded(true);
          if (pendingTaskMoveId !== null) {
            taskActions.moveTask(pendingTaskMoveId, id);
            setExpandedProjectIds(current => new Set(current).add(id));
            setPendingTaskMoveId(null);
          } else {
            onSelectProject(id);
          }
        }}
      />
      <NavEditorDialog cloudWorkbenchSources={cloudWorkbenchSources} open={navEditorOpen} onClose={() => setNavEditorOpen(false)} />
      {memoryOpen && <MemoryModal key={memory.identity} onClose={() => setMemoryOpen(false)} memory={memory} />}
      {/* 右边缘的拖拽手柄：只在桌面端出现，移动端是固定宽度的抽屉 */}
      {!mobile && onWidthChange && (
        <SidebarResizeHandle itemDragging={itemDragging} width={sidebarWidth} onWidthChange={onWidthChange} onDraggingChange={onDraggingChange} onFoldChange={onFoldChange} />
      )}
    </div>
  );
}

// ── chat input ────────────────────────────────────────────────────────────────


// 流式正文渲染时 App 会高频重渲染：数据 props（任务投影、执行中/未读集合）引用稳定，
// 回调统一用 useLatestHandlers 包成稳定引用，所以这里的 memo 能真正跳过整侧栏重渲染。
export const Sidebar = memo(SidebarImpl);
export { TaskOperationsMenu };
