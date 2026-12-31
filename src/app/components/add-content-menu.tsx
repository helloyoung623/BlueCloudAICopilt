import { MenuIcon } from "./ui/menu-icon";
import { useEffect, useRef, useState } from "react";
import { toast } from "../toast";
import { OperationMenu } from "./operation-menu";
import type { AttachmentSource } from "./attachment-picker";
import { ConnectorMenuPanel } from "./connector-menu-panel";
import { SmallTip } from "./task-artifacts";
import { useLocale } from "../i18n";
import type { ExtensionsTab } from "../extensions/tabs";

// ============================================================================
// 「添加内容」面板（Figma 11126:59125）
// 输入框左下角的 + 与自动化任务弹窗里的 + 共用这一份实现：同一个菜单、同一组选项、
// 同样的点击/关闭行为，避免各处各写一遍走偏。
// 主面板：添加文件（hover 子菜单：上传本地文件 / 产物 / 项目资料 / OneDrive / Outlook / SharePoint）
//        → 技能 / 专家 /（传入回调时）连接器 → 来源（占位）
// 连接器子面板（Figma 10117:78156）：连接器开关/连接 +「管理连接器」跳管理页
// ============================================================================

type SourceItem = { label: string; icon: string; source: AttachmentSource };
type PlaceholderItem = { label: string; icon: string; message: string };
type SubmenuKey = "files" | "connectors";

// 专家/技能/连接器三项对应的大面板分组
const EXTENSION_TAB_BY_LABEL: Record<string, ExtensionsTab> = {
  "专家": "experts",
  "技能": "skills",
  "连接器": "connectors",
};

const LOCAL_SOURCE_ITEMS: SourceItem[] = [
  { label: "从产物中添加", icon: "ec778", source: "产物" },
  { label: "从项目资料中添加", icon: "1d8f2", source: "项目资料" },
];

const CLOUD_SOURCE_ITEMS: SourceItem[] = [
  { label: "从 OneDrive 中添加", icon: "d70fd", source: "OneDrive" },
  { label: "从 Outlook 中添加", icon: "cc7e9", source: "Outlook" },
  { label: "从 SharePoint 中添加", icon: "9c4f2", source: "SharePoint" },
];

const PLACEHOLDER_ITEMS: PlaceholderItem[] = [
  { label: "技能", icon: "add-menu-skill", message: "技能功能暂未接入" },
  { label: "专家", icon: "add-menu-expert", message: "专家功能暂未接入" },
];

const ACCEPT = ".png,.jpg,.jpeg,.webp,.pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.csv,.txt,.md,.html,.eml,.msg";

const ROW_CLASS = "flex w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[11px] text-left font-normal";
const ROW_IDLE_CLASS = "hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]";
const ROW_ACTIVE_CLASS = "bg-[var(--bc-bg-gray-hover)]";
const LABEL_CLASS = "min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]";
const MENU_CLASS = "overflow-hidden rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-8)] py-[var(--bc-space-4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]";
const SEPARATOR_CLASS = "mx-[var(--bc-space-8)] h-px bg-[var(--bc-line-gray-light)]";

export function AddContentMenu({
  hasProject,
  onAddFiles,
  onSelectSource,
  iconSrc = "/assets/afee9.svg",
  iconClassName,
  className,
  menuClassName,
  onOpenChange,
  onOpenConnectors,
  onOpenExtensions,
  extensionsOpen = false,
  onCloseExtensions,
  onCancelDictation,
}: {
  // 无项目时隐藏「从项目资料中添加」，与输入框保持一致
  hasProject: boolean;
  onAddFiles: (files: File[]) => void;
  onSelectSource: (source: AttachmentSource) => void;
  // 触发按钮里的 + 图标（输入框与自动化弹窗各用各的切图）
  iconSrc?: string;
  iconClassName?: string;
  className?: string;
  // 设计稿 DropdownMenu 宽 240px；自动化弹窗仍可单独传宽度
  menuClassName?: string;
  onOpenChange?: (open: boolean) => void;
  // 传入后才显示「连接器」入口（Figma 10117:83601）
  onOpenConnectors?: () => void;
  // 传入后，专家/技能/连接器三项点击唤起「拓展 plan」大面板并定位到对应分组；
  // 未传时保留原占位行为，兼容自动化弹窗等复用处。
  onOpenExtensions?: (tab: ExtensionsTab) => void;
  extensionsOpen?: boolean;
  onCloseExtensions?: () => void;
  /** Only the shared chat input switches its existing + into a rotating ×. */
  onCancelDictation?: () => void;
}) {
  const { t } = useLocale();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const filesRowRef = useRef<HTMLButtonElement>(null);
  const connectorRowRef = useRef<HTMLButtonElement>(null);
  const closeSubmenuTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<SubmenuKey | null>(null);
  const [tipOpen, setTipOpen] = useState(false);
  const dictating = !!onCancelDictation;
  useEffect(() => { if (dictating) { setOpen(false); setSubmenu(null); setTipOpen(false); } }, [dictating]);

  const setMenuOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setSubmenu(null);
    onOpenChange?.(next);
  };

  const openSubmenu = (key: SubmenuKey) => {
    if (closeSubmenuTimer.current) clearTimeout(closeSubmenuTimer.current);
    setSubmenu(key);
  };
  const deferCloseSubmenu = () => {
    if (closeSubmenuTimer.current) clearTimeout(closeSubmenuTimer.current);
    closeSubmenuTimer.current = setTimeout(() => setSubmenu(null), 140);
  };
  useEffect(() => () => {
    if (closeSubmenuTimer.current) clearTimeout(closeSubmenuTimer.current);
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  // Esc 只收起菜单，不连带关闭外层弹窗（自动化任务弹窗里 + 的菜单需要这一层）。
  // 挂在 window 的捕获阶段：比 Radix Dialog 挂在 document 上的 Esc 监听更早执行。
  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      buttonRef.current?.focus();
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [open]);

  const widthClass = menuClassName ?? "w-[240px]";

  const chooseSource = (source: AttachmentSource) => {
    setMenuOpen(false);
    onSelectSource(source);
  };

  const renderSourceRow = (item: SourceItem) => (
    <button
      key={item.label}
      type="button"
      role="menuitem"
      onClick={() => chooseSource(item.source)}
      className={`${ROW_CLASS} ${ROW_IDLE_CLASS}`}
    >
      <MenuIcon src={`/assets/${item.icon}.svg`} alt="" className="shrink-0" />
      <span className={LABEL_CLASS}>{t(item.label)}</span>
    </button>
  );

  return (
    <div ref={rootRef} className={`relative shrink-0 ${className ?? ""}`}>
      <SmallTip
        label={t(dictating ? "取消" : "添加文件、技能、专家、连接器等")}
        side="top"
        open={tipOpen && !open && !extensionsOpen}
        onOpenChange={next => setTipOpen(next && !open && !extensionsOpen)}
      >
        <button
          ref={buttonRef}
          type="button"
          aria-label={t(dictating ? "取消" : "添加内容")}
          aria-haspopup={dictating ? undefined : "menu"}
          aria-expanded={dictating ? undefined : open || extensionsOpen}
          data-add-content-trigger={dictating ? undefined : ""}
          data-dictation={dictating ? "cancel" : undefined}
          onMouseDown={dictating ? e => e.preventDefault() : undefined}
          onClick={() => {
            if (onCancelDictation) { onCancelDictation(); setTipOpen(false); return; }
            if (extensionsOpen) { onCloseExtensions?.(); setTipOpen(false); return; }
            setMenuOpen(!open);
          }}
          className={`flex size-[30px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-full)] border-0 ${!dictating && (open || extensionsOpen) ? "bg-[var(--bc-bg-gray-hover)]" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}
        >
          {/* 展开时 + 顺时针转 45° 变「×」：用同一个图标转出来，不换切图，收起时自然转回 */}
          <MenuIcon src={iconSrc} alt="" className={`${iconClassName ?? ""} transition-transform duration-200 ease-out motion-reduce:transition-none ${open || dictating ? "rotate-45" : ""}`} />
        </button>
      </SmallTip>
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        accept={ACCEPT}
        multiple
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          if (files.length) onAddFiles(files);
          event.currentTarget.value = "";
          setMenuOpen(false);
        }}
      />
      {open && !dictating && (
        <>
        <OperationMenu
          anchor={buttonRef.current}
          gap={8}
          role="menu"
          aria-label={t("添加内容")}
          className={`${widthClass} ${MENU_CLASS}`}
        >
          <div className="flex w-full flex-col py-[var(--bc-space-4)]">
            <button
              ref={filesRowRef}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu === "files"}
              onMouseEnter={() => openSubmenu("files")}
              onMouseLeave={deferCloseSubmenu}
              onFocus={() => openSubmenu("files")}
              onClick={() => openSubmenu("files")}
              className={`${ROW_CLASS} ${submenu === "files" ? ROW_ACTIVE_CLASS : ROW_IDLE_CLASS}`}
            >
              <MenuIcon src="/assets/f811e.svg" alt="" className="shrink-0" />
              <span className={LABEL_CLASS}>{t("添加文件")}</span>
              <MenuIcon src="/assets/fb6a4.svg" alt="" className="shrink-0" />
            </button>
            <div role="separator" className={SEPARATOR_CLASS} />
            {PLACEHOLDER_ITEMS.map(item => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  if (onOpenExtensions) onOpenExtensions(EXTENSION_TAB_BY_LABEL[item.label]);
                  else toast.info(t(item.message));
                }}
                className={`${ROW_CLASS} ${ROW_IDLE_CLASS}`}
              >
                <MenuIcon src={`/assets/${item.icon}.svg`} alt="" className="shrink-0" />
                <span className={LABEL_CLASS}>{t(item.label)}</span>
              </button>
            ))}
            {onOpenConnectors && (
              <button
                ref={connectorRowRef}
                type="button"
                role="menuitem"
                aria-haspopup={onOpenExtensions ? undefined : "menu"}
                aria-expanded={onOpenExtensions ? undefined : submenu === "connectors"}
                onMouseEnter={onOpenExtensions ? undefined : () => openSubmenu("connectors")}
                onMouseLeave={onOpenExtensions ? undefined : deferCloseSubmenu}
                onFocus={onOpenExtensions ? undefined : () => openSubmenu("connectors")}
                onClick={() => {
                  if (onOpenExtensions) {
                    setMenuOpen(false);
                    onOpenExtensions("connectors");
                  } else {
                    openSubmenu("connectors");
                  }
                }}
                className={`${ROW_CLASS} ${!onOpenExtensions && submenu === "connectors" ? ROW_ACTIVE_CLASS : ROW_IDLE_CLASS}`}
              >
                <MenuIcon src="/assets/connector-plug.svg" alt="" className="shrink-0" />
                <span className={LABEL_CLASS}>{t("连接器")}</span>
              </button>
            )}
            <div role="separator" className={SEPARATOR_CLASS} />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                toast.info(t("来源功能暂未接入"));
              }}
              className={`${ROW_CLASS} ${ROW_IDLE_CLASS}`}
            >
              <MenuIcon src="/assets/29219.svg" alt="" className="shrink-0" />
              <span className={LABEL_CLASS}>{t("来源")}</span>
              <MenuIcon src="/assets/fb6a4.svg" alt="" className="shrink-0" />
            </button>
          </div>
        </OperationMenu>
        {submenu === "files" && filesRowRef.current && (
          <OperationMenu
            submenu
            anchor={filesRowRef.current}
            role="menu"
            aria-label={t("添加文件")}
            onMouseEnter={() => openSubmenu("files")}
            onMouseLeave={deferCloseSubmenu}
            className={`${widthClass} ${MENU_CLASS}`}
          >
            <div className="flex w-full flex-col py-[var(--bc-space-4)]">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  fileInputRef.current?.click();
                  setMenuOpen(false);
                }}
                className={`${ROW_CLASS} ${ROW_IDLE_CLASS}`}
              >
                <MenuIcon src="/assets/d6cab.svg" alt="" className="shrink-0" />
                <span className={LABEL_CLASS}>{t("上传本地文件")}</span>
              </button>
              {LOCAL_SOURCE_ITEMS
                .filter(item => item.source !== "项目资料" || hasProject)
                .map(renderSourceRow)}
              <div role="separator" className={SEPARATOR_CLASS} />
              {CLOUD_SOURCE_ITEMS.map(renderSourceRow)}
            </div>
          </OperationMenu>
        )}
        {submenu === "connectors" && onOpenConnectors && !onOpenExtensions && connectorRowRef.current && (
          <OperationMenu
            submenu
            anchor={connectorRowRef.current}
            role="menu"
            aria-label={t("连接器")}
            onMouseEnter={() => openSubmenu("connectors")}
            onMouseLeave={deferCloseSubmenu}
            className={`${widthClass} ${MENU_CLASS}`}
          >
            <ConnectorMenuPanel onManage={() => { setMenuOpen(false); onOpenConnectors(); }} />
          </OperationMenu>
        )}
        </>
      )}
    </div>
  );
}
