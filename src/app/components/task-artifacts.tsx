import { SystemIcon } from "./ui/system-icon";
import { BundledIcon } from "./ui/bundled-icon";
import { getAttachmentIcon } from "./attachment-file-icon";
import { usePreview } from "../preview/provider";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode, Ref } from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { toast } from "../toast";
import { OperationMenu } from "./operation-menu";
import { cn } from "./ui/utils";
import { useLocale } from "../i18n";
import { canReferenceTaskArtifact, canDeleteTaskArtifact, isAccessibleTaskArtifact } from "../chat/report-file";
import { localReportRecord, subscribeLocalReports } from "../chat/local-report-catalog";
import { Dialog, DialogContent } from "./ui/dialog";
import { FileDeleteConfirmation, fileDeleteDialogClass } from "./file-delete-confirmation";

export type TaskArtifactExtension = "pdf" | "docx" | "xlsx" | "pptx" | "html" | "eml" | "msg" | "md" | "png" | "jpeg";
// source="report" 指本机 IndexedDB；"cloud-report" 指 Google 账号私有云仓库。
// 点下载要真的取出来存盘；没有 source 的是旧卡片（示例产物），保持原来的示例提示。
export type TaskArtifact = { id: string; name: string; extension: TaskArtifactExtension; size: string; deleted?: boolean; source?: "report" | "cloud-report" };
export type LocatedTaskArtifact = TaskArtifact & { messageIndex: number };

const ARTIFACT_ICONS: Record<TaskArtifactExtension,string> = Object.fromEntries(
  (["pdf","docx","xlsx","eml","msg","pptx","html","md","png","jpeg"] as const).map(extension => [extension,getAttachmentIcon(extension)]),
) as Record<TaskArtifactExtension,string>;

// 报告文件先于正文到达，趁写盘和打字时加载图标，避免卡片出现后才发请求。
export function preloadArtifactIcon(extension: TaskArtifactExtension) {
  const icon = new Image();
  icon.src = ARTIFACT_ICONS[extension];
  void icon.decode().catch(() => {}); // 预加载失败时仍由卡片正常请求
}

const ARTIFACT_LABELS: Record<TaskArtifactExtension, string> = {
  pdf: "PDF",
  docx: "Word",
  xlsx: "Excel",
  eml: "EML",
  msg: "MSG",
  pptx: "PPT",
  html: "HTML",
  md: "Markdown",
  png: "PNG",
  jpeg: "JPEG",
};

export function SmallTip({ label, side = "bottom", children, className, open: openProp, onOpenChange, ariaLabel, align = "center", hoverable = false, transientAnchor = false }: { label: ReactNode; side?: "top" | "bottom"; children: ReactNode; className?: string; open?: boolean; onOpenChange?: (open: boolean) => void; ariaLabel?: string; align?: "start" | "center" | "end"; // hoverable：提示条内容可悬停、可点击（如「连接异常，请重新验证 / 验证」）
  hoverable?: boolean; transientAnchor?: boolean }) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = openProp ?? uncontrolledOpen;
  const closeTimerRef = useRef<number | null>(null);
  const cancelClose = () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  // 图标与提示之间留一小段移动时间；离开两者后必须关闭，不能悬停残留。
  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, 120);
  };
  useEffect(() => () => cancelClose(), []);

  return (
    <TooltipPrimitive.Provider delayDuration={200}>
      <TooltipPrimitive.Root
        open={open}
        onOpenChange={(next) => { if (next) { cancelClose(); setOpen(true); } else if (transientAnchor) { cancelClose(); setOpen(false); } else scheduleClose(); }}
        disableHoverableContent={!hoverable}
      >
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={side}
            align={align}
            sideOffset={4}
            collisionPadding={8}
            hideWhenDetached={transientAnchor}
            aria-label={ariaLabel}
            onPointerEnter={cancelClose}
            onPointerLeave={transientAnchor ? () => { cancelClose(); setOpen(false); } : scheduleClose}
            className={cn("relative z-[500] rounded-[var(--bc-radius-4)] bg-[#181818] px-[var(--bc-space-8)] py-[var(--bc-space-4)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] whitespace-nowrap text-[color:var(--bc-content-fixed-white-primary)] drop-shadow-[0_0_12px_rgba(0,0,0,0.08)]", className)}
          >
            {label}
            {/* 箭头用组件自带的 453fe.svg，与编辑/复制/删除等提示一致。
                align=end 时 Radix 会把箭头算到对准 trigger，但会顺手设 visibility:hidden，这里覆盖回可见。 */}
            <TooltipPrimitive.Arrow asChild width={27} height={4}>
              <span className="relative block h-[4px] w-[27px] overflow-hidden" style={{ visibility: "visible" }}>
                <span className="absolute inset-[-182.84%_0_0_0]">
                  <img alt="" className="block size-full max-w-none" src="/assets/453fe.svg" />
                </span>
              </span>
            </TooltipPrimitive.Arrow>
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

export function ArtifactIconButton({ label, icon, iconData, onClick, neutral = false, transientAnchor = false, buttonRef, menuOpen, disabled = false, disabledReason }: { label: string; icon: string; iconData?: string; onClick: () => void; neutral?: boolean; transientAnchor?: boolean; buttonRef?: Ref<HTMLButtonElement>; menuOpen?: boolean; disabled?: boolean; disabledReason?: string }) {
  return (
    <SmallTip label={label} side="top" transientAnchor={transientAnchor}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup={menuOpen === undefined ? undefined : "menu"}
        aria-expanded={menuOpen}
        disabled={disabled}
        title={disabledReason}
        onClick={onClick}
        className={`flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] focus-visible:outline-none disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent ${neutral ? "hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]" : "hover:bg-[var(--bc-bg-color-low-hover)] focus-visible:bg-[var(--bc-bg-color-low-hover)]"} ${menuOpen && !neutral ? "bg-[var(--bc-bg-color-low-hover)] active:bg-[var(--bc-bg-color-low-pressed)]" : ""}`}
      >
        <span aria-hidden className="relative size-[16px] shrink-0">
          {iconData ? <BundledIcon alt="" className="absolute inset-0 block size-full max-w-none" src={icon} bundled={iconData} /> : <SystemIcon alt="" className="absolute inset-0 block size-full max-w-none" src={icon} />}
        </span>
      </button>
    </SmallTip>
  );
}

// 产物面板每行的「更多」菜单：与资料库行菜单同一套内容与顺序
// （Figma DropdownMenu 9694:58995：重命名 / 定位到消息位置 / 添加到任务 / 下载 / 上传到项目 / 删除）
const ARTIFACT_MENU_ACTIONS = [
  { label: "重命名", icon: "e2b81" },
  { label: "定位到消息位置", icon: "locate-message" },
  { label: "添加到任务", icon: "7f5ce" },
  { label: "下载", icon: "1d2af" },
  { label: "上传到项目", icon: "1d8f2" },
  { label: "删除", icon: "5ff6b" },
];

function ArtifactMoreButton({ open, onOpen, onLeave }: { open: boolean; onOpen: (anchor: HTMLButtonElement) => void; onLeave: () => void }) {
  const { t } = useLocale();
  // 不再挂 tips：hover 就会展开菜单，tips 会和菜单叠在一起
  return (
    <button
      type="button"
      aria-label={t("更多")}
      aria-haspopup="menu"
      aria-expanded={open}
      // hover 即展开（设计要求），点击对键盘/触屏作为等价入口；不在此处收起，
      // 否则「悬停展开后顺手点一下」会把刚打开的菜单关掉。
      onMouseEnter={event => onOpen(event.currentTarget)}
      onMouseLeave={onLeave}
      onClick={event => onOpen(event.currentTarget)}
      className={cn(
        "flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] focus-visible:outline-none",
        open ? "bg-[var(--bc-bg-color-low-hover)]" : "hover:bg-[var(--bc-bg-color-low-hover)] focus-visible:bg-[var(--bc-bg-color-low-hover)]",
      )}
    >
      <span aria-hidden className="relative size-[16px] shrink-0">
        <img alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/connector-more.svg" />
      </span>
    </button>
  );
}

function ArtifactFileInfo({ artifact, onIconSettled }: { artifact: TaskArtifact; onIconSettled?: () => void }) {
  const { t } = useLocale();
  return (
    <>
      <span aria-hidden data-artifact-file-icon className={cn("relative size-[32px] shrink-0", artifact.deleted && "opacity-30")}>
        <img alt="" className="absolute inset-0 block size-full max-w-none" src={ARTIFACT_ICONS[artifact.extension]} onLoad={onIconSettled} onError={onIconSettled} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start whitespace-nowrap font-normal">
        <span className={cn("w-full truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px]", artifact.deleted ? "text-[color:var(--bc-content-quaternary)] line-through" : "text-[color:var(--bc-content-primary)]")}>{artifact.name}</span>
        <span className="w-full truncate text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">
          {artifact.deleted ? t("已删除") : `${ARTIFACT_LABELS[artifact.extension]} · ${artifact.size}`}
        </span>
      </span>
    </>
  );
}

/** Ordinary file actions in both the message card and preview header. */
export function ArtifactFileActionMenu({ anchor, menuRef, onQuote, onDelete, quoteDisabledReason, deleteDisabledReason }: {
  anchor: HTMLElement | null;
  menuRef: Ref<HTMLDivElement>;
  onQuote?: () => void;
  onDelete: () => void;
  quoteDisabledReason?: string;
  deleteDisabledReason?: string;
}) {
  const { t } = useLocale();
  useEffect(()=>{
    if(!anchor?.matches(":focus-visible"))return;
    const frame=requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('[data-artifact-file-menu] [role="menuitem"]:not(:disabled)')?.focus());
    return()=>cancelAnimationFrame(frame);
  },[anchor]);
  const itemClass = "flex h-[44px] w-full items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left hover:bg-[var(--bc-bg-gray-hover)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent";
  return <OperationMenu ref={menuRef} anchor={anchor} align="end" gap={4} role="menu" data-artifact-file-menu onKeyDown={event=>{
    if(!["ArrowDown","ArrowUp"].includes(event.key))return;
    const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
    if(!items.length)return;
    event.preventDefault();const i=items.indexOf(document.activeElement as HTMLButtonElement);
    items[(i+(event.key==="ArrowDown"?1:-1)+items.length)%items.length]?.focus();
  }} className="library-surface w-[192px] rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-8)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
    {(onQuote || quoteDisabledReason) && <button type="button" role="menuitem" disabled={Boolean(quoteDisabledReason)} title={quoteDisabledReason} onClick={onQuote} className={itemClass}><img src="/assets/answer-quote.svg" alt="" /><span className="flex-1">{t("引用")}</span></button>}
    <button type="button" role="menuitem" disabled={Boolean(deleteDisabledReason)} title={deleteDisabledReason} onClick={onDelete} className={itemClass}><img src="/assets/5ff6b.svg" alt="" /><span className="flex-1">{t("删除")}</span></button>
  </OperationMenu>;
}

export function ArtifactFileCard({ artifact, onDownload, onQuote, onDelete }: {
  artifact: TaskArtifact;
  onDownload: (artifact: TaskArtifact) => void;
  onQuote?: (artifact: TaskArtifact) => void;
  onDelete?: (artifact: TaskArtifact) => void;
}) {
  const { t } = useLocale();
  const preview = usePreview();
  const [iconSettled, setIconSettled] = useState(false);
  const [menuOpen,setMenuOpen] = useState(false);
  const [confirmOpen,setConfirmOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = artifact.deleted ? {} : preview({ artifact });
  // Historical report registration is asynchronous; the card itself must
  // react to the catalog rather than rely on a memoized conversation row.
  useSyncExternalStore(subscribeLocalReports, () =>
    artifact.source === "report" ? localReportRecord(artifact.id) : undefined);
  const realFile = isAccessibleTaskArtifact(artifact);
  const canQuote = Boolean(onQuote && canReferenceTaskArtifact(artifact));
  const canDelete = Boolean(onDelete && canDeleteTaskArtifact(artifact));
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event:MouseEvent) => {
      if (!moreRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const key = (event:KeyboardEvent) => {
      if (event.key==="Escape") { event.preventDefault(); setMenuOpen(false); moreRef.current?.focus(); }
    };
    document.addEventListener("mousedown",close);
    document.addEventListener("keydown",key);
    return () => { document.removeEventListener("mousedown",close); document.removeEventListener("keydown",key); };
  },[menuOpen]);
  return (<>
    <div {...open} style={{ visibility: iconSettled ? undefined : "hidden" }} data-artifact-id={artifact.id} data-artifact-deleted={artifact.deleted || undefined} aria-disabled={artifact.deleted || undefined} className={`group flex h-[50px] min-w-0 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-8)] transition-colors ${open.role ? "cursor-pointer" : ""}`}>
      <ArtifactFileInfo artifact={artifact} onIconSettled={() => setIconSettled(true)} />
      {!artifact.deleted && <span className={`shrink-0 items-center gap-[var(--bc-space-8)] ${menuOpen || confirmOpen ? "flex" : "hidden group-hover:flex group-focus-visible:flex group-has-[:focus-visible]:flex"}`}>
        {realFile && <ArtifactIconButton transientAnchor label={t("引用")} icon="/assets/file-result-quote.svg" disabled={!canQuote} disabledReason={!canQuote?t("当前无法引用"):undefined} onClick={() => {if(canQuote)onQuote?.(artifact);}} />}
        <ArtifactIconButton transientAnchor label={t("下载")} icon="/assets/2aa92.svg" onClick={() => onDownload(artifact)} />
        {realFile && <ArtifactIconButton transientAnchor label={t("更多")} icon="/assets/card-more.svg" buttonRef={moreRef} menuOpen={menuOpen} onClick={() => setMenuOpen(value=>!value)} />}
      </span>}
    </div>
    {realFile && menuOpen && <ArtifactFileActionMenu menuRef={menuRef} anchor={moreRef.current} deleteDisabledReason={canDelete?undefined:t("不能从预览删除原始文件")} onDelete={()=>{setMenuOpen(false);if(canDelete)setConfirmOpen(true);}} />}
    {canDelete && <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
      <DialogContent aria-describedby={undefined} className={fileDeleteDialogClass} onCloseAutoFocus={event=>{if(moreRef.current){event.preventDefault();moreRef.current.focus();}}}>
        <FileDeleteConfirmation name={artifact.name} onConfirm={()=>{setConfirmOpen(false);onDelete?.(artifact);}} />
      </DialogContent>
    </Dialog>}
  </>);
}

export function TaskArtifactsButton({ artifacts, onLocate, onDownload, projects = [], onUploadToProject, onCreateProject }: {
  artifacts: LocatedTaskArtifact[];
  onLocate: (artifact: LocatedTaskArtifact) => void;
  onDownload: (artifact: TaskArtifact) => void;
  /** 「上传到项目」二级菜单的目标项目（与资料库同一份项目列表） */
  projects?: { id: number; name: string }[];
  /** 「上传到项目」：走与资料库一致的导入流程；未接入时给明确提示 */
  onUploadToProject?: (artifact: LocatedTaskArtifact, projectId: number) => void;
  /** 「上传到项目 → 新建项目」：交给上层唤起创建项目弹窗 */
  onCreateProject?: () => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  // 「更多」菜单挂在哪一行：面板关掉时一并收起
  const [rowMenu, setRowMenu] = useState<{ artifact: LocatedTaskArtifact; anchor: HTMLButtonElement } | null>(null);
  // 「上传到项目」二级菜单的锚点（项目列表浮层）
  const [projectAnchor, setProjectAnchor] = useState<HTMLButtonElement | null>(null);
  const projectCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // hover 展开、指针离开「行 + 菜单」才收：留 140ms 给跨过按钮与菜单之间那点间隙
  const cancelCloseRowMenu = () => {
    if (rowCloseTimer.current) clearTimeout(rowCloseTimer.current);
    rowCloseTimer.current = null;
  };
  const openRowMenu = (artifact: LocatedTaskArtifact, anchor: HTMLButtonElement) => {
    cancelCloseRowMenu();
    setRowMenu({ artifact, anchor });
  };
  const deferCloseRowMenu = () => {
    cancelCloseRowMenu();
    rowCloseTimer.current = setTimeout(() => setRowMenu(null), 140);
  };

  const openProjectMenu = (anchor: HTMLButtonElement) => {
    if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current);
    setProjectAnchor(anchor);
  };
  const deferCloseProjectMenu = () => {
    if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current);
    projectCloseTimer.current = setTimeout(() => setProjectAnchor(null), 140);
  };
  const cancelCloseProjectMenu = () => {
    if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current);
    projectCloseTimer.current = null;
  };
  useEffect(() => () => {
    if (projectCloseTimer.current) clearTimeout(projectCloseTimer.current);
    if (rowCloseTimer.current) clearTimeout(rowCloseTimer.current);
  }, []);
  // 换行 / 收起行菜单时二级菜单跟着收
  useEffect(() => {
    setProjectAnchor(null);
  }, [rowMenu]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      // 行菜单 / 项目列表都是 portal 到 body 的，点它们里面的项不能把整个面板关掉（否则点击落在已卸载的节点上）
      if (target instanceof Element && target.closest("[data-operation-menu]")) return;
      if (target instanceof Element && target.closest("[data-radix-popper-content-wrapper]")) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 一次 Escape 只退一层：项目列表 → 行菜单 → 面板
      if (projectAnchor) {
        setProjectAnchor(null);
        return;
      }
      if (rowMenu) {
        setRowMenu(null);
        rowMenu.anchor.focus();
        return;
      }
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, rowMenu, projectAnchor]);

  useEffect(() => {
    if (!open) setRowMenu(null);
  }, [open]);

  const chooseArtifactAction = (label: string, artifact: LocatedTaskArtifact, projectId?: number) => {
    setRowMenu(null);
    setProjectAnchor(null);
    if (label === "定位到消息位置") {
      // 定位要切滚动位置，先收起面板，免得面板一直压在上面
      setOpen(false);
      onLocate(artifact);
      return;
    }
    if (label === "下载") {
      onDownload(artifact);
      return;
    }
    if (label === "上传到项目" && projectId !== undefined && onUploadToProject) {
      // 与资料库同一条链路：进入文件导入面板，完成后写进该项目的「来源」
      setOpen(false);
      onUploadToProject(artifact, projectId);
      return;
    }
    // 其余操作还没有真实文件/任务可落地：给明确提示，不静默什么都不做。
    toast.info(`${t(label)} ${t("为交互示例，未连接真实文件或任务")}`);
  };

  return (
    <>
      <SmallTip label={t("产物")}>
        <button
          ref={triggerRef}
          type="button"
          aria-label={t("产物")}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(current => !current)}
          className={`flex size-[24px] shrink-0 cursor-pointer items-start overflow-clip rounded-[var(--bc-radius-4)] border p-[3px] ${open ? "border-white bg-[var(--bc-bg-gray-hover)]" : "border-transparent hover:bg-[var(--bc-bg-gray-hover)]"}`}
        >
          <span aria-hidden className="relative size-[16px] shrink-0">
            <img alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/2e4bf.svg" />
          </span>
        </button>
      </SmallTip>
      {open && (
        <OperationMenu
          ref={panelRef}
          anchor={triggerRef.current}
          align="end"
          gap={2}
          role="dialog"
          aria-label={t("产物")}
          className={`flex w-[256px] flex-col gap-[var(--bc-space-12)] rounded-[var(--bc-radius-8)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-12)] drop-shadow-[0_0_6px_rgba(0,0,0,0.08)] ${artifacts.length ? "items-start" : "items-center"}`}
        >
          {artifacts.length ? artifacts.map(artifact => {
            const menuOpen = rowMenu?.artifact.id === artifact.id;
            return (
              <div
                key={artifact.id}
                data-artifact-id={artifact.id}
                data-menu-open={menuOpen || undefined}
                className="group flex h-[56px] w-full shrink-0 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-8)]"
              >
                <ArtifactFileInfo artifact={artifact} />
                {/* 菜单打开时指针已经离开这一行：强制保留两个按钮，否则锚点卸载、菜单跟着消失 */}
                <span
                  onMouseEnter={cancelCloseRowMenu}
                  onMouseLeave={deferCloseRowMenu}
                  className={cn("items-center gap-[var(--bc-space-8)]", menuOpen ? "flex" : "hidden group-hover:flex group-focus-within:flex")}
                >
                  <ArtifactIconButton label={t("定位到消息位置")} icon="/assets/b120a.svg" onClick={() => { setRowMenu(null); setOpen(false); onLocate(artifact); }} />
                  <ArtifactMoreButton
                    open={menuOpen}
                    onOpen={anchor => openRowMenu(artifact, anchor)}
                    onLeave={deferCloseRowMenu}
                  />
                </span>
              </div>
            );
          }) : (
            <div className="flex w-[200px] shrink-0 flex-col items-center justify-end">
              <div className="relative mb-[-22px] size-[200px] shrink-0 overflow-clip">
                <img alt="" className="pointer-events-none absolute inset-0 size-full max-w-none object-cover" src="/assets/c0d09.png" />
              </div>
              <p className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">{t("暂无文件")}</p>
            </div>
          )}
        </OperationMenu>
      )}
      {open && rowMenu && (
        <OperationMenu
          anchor={rowMenu.anchor}
          align="end"
          gap={4}
          role="menu"
          aria-label={t("文件操作")}
          onMouseEnter={() => { cancelCloseRowMenu(); cancelCloseProjectMenu(); }}
          onMouseLeave={deferCloseRowMenu}
          className="w-[192px] rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-8)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          {ARTIFACT_MENU_ACTIONS.map(action => {
            const isProject = action.label === "上传到项目";
            const submenuOpen = isProject && Boolean(projectAnchor);
            return (
              <button
                key={action.label}
                type="button"
                role="menuitem"
                aria-haspopup={isProject ? "menu" : undefined}
                aria-expanded={isProject ? Boolean(projectAnchor) : undefined}
                onMouseEnter={isProject ? event => openProjectMenu(event.currentTarget) : undefined}
                onMouseLeave={isProject ? deferCloseProjectMenu : undefined}
                onClick={event => {
                  // 子菜单同时支持悬停和点击展开（键盘/触屏只有点击）
                  if (isProject) { openProjectMenu(event.currentTarget); return; }
                  chooseArtifactAction(action.label, rowMenu.artifact);
                }}
                className={cn(
                  "flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] focus-visible:bg-[var(--bc-bg-gray-hover)] focus-visible:outline-none",
                  submenuOpen ? "bg-[var(--bc-bg-gray-hover)]" : "hover:bg-[var(--bc-bg-gray-hover)]",
                )}
              >
                <img src={`/assets/${action.icon}.svg`} alt="" className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{t(action.label)}</span>
                {isProject && <img src="/assets/chevron-right-line.svg" alt="" aria-hidden className="shrink-0" />}
              </button>
            );
          })}
        </OperationMenu>
      )}
      {open && rowMenu && projectAnchor && (
        <OperationMenu
          anchor={projectAnchor}
          submenu
          role="menu"
          aria-label={t("选择项目")}
          onMouseEnter={() => { cancelCloseProjectMenu(); cancelCloseRowMenu(); }}
          onMouseLeave={() => { deferCloseProjectMenu(); deferCloseRowMenu(); }}
          className="w-[232px] overflow-hidden rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-8)] py-[var(--bc-space-4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="flex max-h-[480px] flex-col overflow-y-auto py-[var(--bc-space-4)]">
            {projects.length === 0 && (
              <div className="px-[var(--bc-space-8)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">{t("暂无项目")}</div>
            )}
            {projects.map(project => (
              <button
                key={project.id}
                type="button"
                role="menuitem"
                onClick={() => chooseArtifactAction("上传到项目", rowMenu.artifact, project.id)}
                className="flex w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)] focus-visible:outline-none"
              >
                <img src="/assets/d95df.svg" alt="" className="shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={project.name}>{project.name}</span>
              </button>
            ))}
            <div className="relative h-px w-full"><img src="/assets/4b9c6.svg" alt="" className="absolute left-0 top-0" /></div>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setProjectAnchor(null);
                setRowMenu(null);
                setOpen(false);
                onCreateProject?.();
              }}
              className="flex w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)] focus-visible:outline-none"
            >
              <img src="/assets/eede2.svg" alt="" className="shrink-0" />{t("新建项目")}
            </button>
          </div>
        </OperationMenu>
      )}
    </>
  );
}
