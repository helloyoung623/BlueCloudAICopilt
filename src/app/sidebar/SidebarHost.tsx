import { useCallback, useState, type ComponentProps } from "react";
import { SheetContent, SheetTitle } from "../components/ui/sheet";
import { Sidebar } from "./Sidebar";
import { clampSidebarWidth, SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_WIDE } from "./sidebar-width";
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
  const sidebar = <Sidebar {...sidebarProps} mobile={isMobile} onDraggingChange={handleDragging} />;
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
          className={`sidebar-shell relative flex shrink-0 self-stretch overflow-hidden ${dragging && !foldAnimating ? "" : "transition-[width] duration-200 ease-in-out motion-reduce:transition-none"} ${sidebarOpen ? "" : "pointer-events-none"}`}
          style={{ width: sidebarOpen ? width : 0 }}
          aria-hidden={!sidebarOpen}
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
