import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { SheetContent, SheetTitle } from "../components/ui/sheet";
import { Sidebar } from "./Sidebar";
import { clampSidebarWidth, SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_WIDE } from "./sidebar-width";
import { useLatestHandlers } from "../chat/conversation-context";
import { useLocale } from "../i18n";

// 侧栏在两层之间：会话域（任务投影 / 活动会话 / 执行中 / 未读）由 ConversationDomainProvider
// 直接提供给 Sidebar，这里只承接「桌面常驻 / 移动端抽屉」两种装载方式，原来的条件与文案原样保留。
// Sheet 根仍在 App（它包住整个页面）。
type Props = ComponentProps<typeof Sidebar> & {
  isMobile: boolean;
  sidebarOpen: boolean;
  foldAnimating?: boolean;
  onDraggingChange?: (dragging: boolean) => void;
};

export function SidebarHost({ isMobile, sidebarOpen, foldAnimating = false, onDraggingChange, ...sidebarProps }: Props) {
  const { t } = useLocale();
  const [dragging, setDragging] = useState(false);
  const handleDragging = useCallback((value: boolean) => {
    setDragging(value);
    onDraggingChange?.(value);
  }, [onDraggingChange]);
  const [peekOpen, setPeekOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const suppressUntil = useRef(0);
  const closeTimer = useRef<number | undefined>(undefined);
  const peek = !isMobile && !sidebarOpen && peekOpen;
  const previousPeek = useRef(false);
  const exitingPeek = previousPeek.current && !peek && !sidebarOpen;
  useLayoutEffect(() => { previousPeek.current = peek; }, [peek]);
  const closePeek = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    setPeekOpen(false);
  }, []);
  const pinPeek = () => { closePeek(); sidebarProps.onFoldChange?.(false); };
  const actions = useLatestHandlers({
    onClose: () => { if (peek) pinPeek(); else { suppressUntil.current = Date.now() + 250; sidebarProps.onClose(); } },
    onNewChat: () => { closePeek(); sidebarProps.onNewChat(); },
    onOpenProjects: () => { closePeek(); sidebarProps.onOpenProjects(); },
    onOpenAutomation: () => { closePeek(); sidebarProps.onOpenAutomation(); },
    onOpenArchive: () => { closePeek(); sidebarProps.onOpenArchive(); },
    onOpenLibrary: () => { closePeek(); sidebarProps.onOpenLibrary(); },
    onOpenExtensions: () => { closePeek(); sidebarProps.onOpenExtensions(); },
    onNewProjectTask: (id: number) => { closePeek(); sidebarProps.onNewProjectTask(id); },
    onSelect: (id: number) => { closePeek(); sidebarProps.onSelect(id); },
    onSelectProject: (id: number) => { closePeek(); sidebarProps.onSelectProject(id); },
    onSearch: () => { closePeek(); sidebarProps.onSearch(); },
    onOpenWorkbench: (id: string) => { closePeek(); sidebarProps.onOpenWorkbench?.(id); },
  });
  useEffect(() => {
    if (isMobile || sidebarOpen || sidebarProps.fileDragging) { closePeek(); return; }
    const selector = "[data-sidebar-expand-trigger]";
    const menuOpen = () => Boolean(document.querySelector('[data-operation-menu], [role="dialog"][aria-modal="true"]'));
    const inside = (node: EventTarget | null) => node instanceof Element &&
      (Boolean(node.closest(selector)) || Boolean(shellRef.current?.contains(node)) || Boolean(node.closest('[data-operation-menu], [role="dialog"]')));
    const cancelClose = () => window.clearTimeout(closeTimer.current);
    const deferClose = () => {
      cancelClose();
      closeTimer.current = window.setTimeout(function attempt() {
        if (menuOpen() || shellRef.current?.querySelector('[data-sidebar-item-dragging]')) {
          closeTimer.current = window.setTimeout(attempt, 120);
          return;
        }
        if (shellRef.current?.contains(document.activeElement) && document.activeElement?.matches(':focus-visible')) return;
        closePeek();
      }, 150);
    };
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.buttons !== 0 || !(event.target instanceof Element)) return;
      if (inside(event.target)) cancelClose();
      const trigger = event.target.closest<HTMLElement>(selector);
      if (trigger && Date.now() >= suppressUntil.current && !menuOpen() && !inside(event.relatedTarget)) {
        triggerRef.current = trigger;
        setPeekOpen(true);
      }
    };
    const leave = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && inside(event.target) && !inside(event.relatedTarget)) deferClose();
    };
    const outside = (event: PointerEvent) => { if (!inside(event.target)) closePeek(); };
    const focusOutside = (event: FocusEvent) => { if (peek && !inside(event.target) && !menuOpen()) closePeek(); };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && peek && !menuOpen()) {
        event.preventDefault();
        closePeek();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerover', enter);
    document.addEventListener('pointerout', leave);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard);
    document.addEventListener('focusin', focusOutside);
    return () => {
      cancelClose();
      document.removeEventListener('pointerover', enter);
      document.removeEventListener('pointerout', leave);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', keyboard);
      document.removeEventListener('focusin', focusOutside);
    };
  }, [isMobile, sidebarOpen, sidebarProps.fileDragging, peek, closePeek]);
  useEffect(() => { if (shellRef.current) shellRef.current.inert = !sidebarOpen && !peek; }, [sidebarOpen, peek]);
  const sidebar = <Sidebar {...sidebarProps} {...actions} mobile={isMobile} peek={peek} onWidthChange={peek ? undefined : sidebarProps.onWidthChange} onDraggingChange={handleDragging} />;
  // 桌面端侧栏改为常驻挂载：收起时不再直接卸载，而是让外层壳的 width 从实际宽度过渡到 0。
  // 内层 Sidebar 始终按自己的宽度渲染，动画中内容只被 overflow 裁切、不会跟着挤着重排。
  // 收起态加 pointer-events-none + aria-hidden，避免眼睛看不见的按钮还能被点到 / 被读屏读到。
  // 拖动中关掉过渡保证实时跟手；松手时手柄稍后再报 dragging=false，
  // 让最后一次宽度的 React 更新先提交，壳才重新开启过渡（否则会补一段多余动画）。
  const width = clampSidebarWidth(sidebarProps.width ?? SIDEBAR_WIDTH_DEFAULT);

  return (
    <>
      {!isMobile && (
        <div
          ref={shellRef}
          className={`sidebar-shell flex shrink-0 self-stretch overflow-hidden ${peek ? "absolute z-[100] inset-y-0 left-0 [box-shadow:var(--shadow-s)]" : `relative ${(dragging && !foldAnimating) || exitingPeek ? "" : "transition-[width] duration-200 ease-in-out motion-reduce:transition-none"}`} ${sidebarOpen || peek ? "" : "pointer-events-none"}`}
          style={{ width: sidebarOpen || peek ? width : 0 }}
          onClickCapture={event => {
            // The temporary sidebar exactly overlays the docked position. A click at
            // the original expand trigger still docks it, including layouts whose
            // collapsed header trigger is offset from the sidebar header.
            if (!peek || event.detail === 0 || !triggerRef.current?.isConnected) return;
            const r = triggerRef.current.getBoundingClientRect();
            if (event.clientX >= r.left && event.clientX < r.right && event.clientY >= r.top && event.clientY < r.bottom) {
              event.preventDefault(); event.stopPropagation(); pinPeek();
            }
          }}
          data-sidebar-peek={peek ? "" : undefined}
          aria-hidden={!sidebarOpen && !peek}
        >
          {sidebar}
        </div>
      )}
      {isMobile && (
        <SheetContent
          side="left"
          aria-describedby={undefined}
          className="max-w-full gap-[var(--bc-space-none)] border-0 p-[var(--bc-space-none)] shadow-none [&>button]:hidden"
          style={{ width: SIDEBAR_WIDTH_WIDE }}
        >
          <SheetTitle className="sr-only">{t("导航")}</SheetTitle>
          {sidebar}
        </SheetContent>
      )}
    </>
  );
}
