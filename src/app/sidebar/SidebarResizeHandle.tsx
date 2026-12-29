import { shouldFoldPane } from "../components/pane-drag-fold";
import { useEffect, useRef, useState } from "react";
import {
  clampSidebarWidth,
  resolveDraggedSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
  SIDEBAR_WIDTH_STEP_LARGE,
} from "./sidebar-width";

// 侧边栏右边缘的拖拽手柄：按住左右拖动改宽，双击回到默认宽度，方向键微调。
// 交互与右侧详情栏的手柄（use-detail-panel-width）保持一致。
export function SidebarResizeHandle({ width, onWidthChange, onDraggingChange, onHoverChange, onFoldChange, itemDragging = false }: {
  width: number;
  itemDragging?: boolean;
  onWidthChange: (width: number) => void;
  onFoldChange?: (folded: boolean) => void;
  // 拖动状态回报给外层：拖动时把侧栏右边缘那条分隔线换成品牌蓝，作为拖动反馈
  onDraggingChange?: (dragging: boolean) => void;
  // 悬停状态回报给外层：鼠标移到右边缘那条线（热区）上就把分隔线换成品牌蓝
  onHoverChange?: (hovering: boolean) => void;
}) {
  const drag = useRef<{ startX: number; startWidth: number; latestWidth: number; folded: boolean; pointerId: number } | null>(null);
  // 松手后延迟解除 dragging 的计时器；下一次 pointerdown 要取消它，
  // 否则旧计时器会在新拖动中途恢复宽度过渡，导致主内容区滞后。
  const dragEndTimer = useRef<number | null>(null);
  // hover 或拖动时显示那条渐变指示线（与详情栏拖动线统一样式，Figma 10209:42379）
  const [lineActive, setLineActive] = useState(false);
  // 双击复位：pointerdown 里自己记时间戳判断，不依赖 dblclick
  // （手柄上有 preventDefault + 指针捕获，部分路径下 dblclick 不会触发）
  const lastDown = useRef<{ time: number; x: number; y: number } | null>(null);
  // 拖动过程要读最新的宽度与回调，避免闭包拿到旧值
  const live = useRef({ width, onWidthChange, onDraggingChange, onHoverChange, onFoldChange });
  live.current = { width, onWidthChange, onDraggingChange, onHoverChange, onFoldChange };

  useEffect(() => () => {
    if (drag.current) {
      live.current.onWidthChange(drag.current.startWidth);
      if (drag.current.folded) live.current.onFoldChange?.(false);
      live.current.onDraggingChange?.(false);
    }
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    if (dragEndTimer.current !== null) window.clearTimeout(dragEndTimer.current);
  }, []);

  const endDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    const current = drag.current;
    drag.current = null;
    // 松手时若鼠标已离开热区则收起指示线（事件序列里 pointerleave 可能被吞）
    if (!event.currentTarget.matches(":hover")) setLineActive(false);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    // 松手落在 241~271 的过渡带：按拖动方向吸附到稳定态
    // 往宽拖 → 272（左 logo 右操作项）；往窄拖 → 240（操作项在 logo 上方）
    const target = current.latestWidth;
    if (cancelled) {
      live.current.onWidthChange(current.startWidth);
      if (current.folded) live.current.onFoldChange?.(false);
    } else if (target > 240 && target < 272) {
      const movingWider = target >= current.startWidth;
      live.current.onWidthChange(movingWider ? 272 : 240);
    }
    // 稍后再解除拖动标记：pointerup 里可能有吸附宽度要提交，React 的渲染时机
    // 不保证赶在同一帧的 rAF 之前；提前恢复过渡会让壳从旧宽度补一段多余动画。
    // 下一次 pointerdown 会取消这个计时器，避免连续拖动时旧计时器中途恢复过渡。
    const notifyDragEnd = live.current.onDraggingChange;
    if (dragEndTimer.current !== null) window.clearTimeout(dragEndTimer.current);
    dragEndTimer.current = window.setTimeout(() => {
      dragEndTimer.current = null;
      notifyDragEnd?.(false);
    }, 220);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  useEffect(() => {
    if (!itemDragging) return;
    setLineActive(false);
    lastDown.current = null;
    live.current.onHoverChange?.(false);
  }, [itemDragging]);

  const handleProps = {
    role: "separator" as const,
    "aria-orientation": "vertical" as const,
    "aria-label": "调整侧边栏宽度",
    "aria-valuemin": SIDEBAR_WIDTH_MIN,
    "aria-valuemax": SIDEBAR_WIDTH_MAX,
    "aria-valuenow": width,
    tabIndex: itemDragging ? -1 : 0,
    "aria-disabled": itemDragging || undefined,
    // 悬停到右边缘热区就显示渐变指示线（不需要真的按住拖动）
    onPointerEnter: (event: React.PointerEvent<HTMLDivElement>) => { if (itemDragging || (event.buttons !== 0 && !drag.current)) return; setLineActive(true); live.current.onHoverChange?.(true); },
    onPointerLeave: () => { if (!drag.current) setLineActive(false); live.current.onHoverChange?.(false); },
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      if (itemDragging || event.button !== 0 || drag.current) return;
      event.preventDefault();
      if (dragEndTimer.current !== null) {
        window.clearTimeout(dragEndTimer.current);
        dragEndTimer.current = null;
      }
      // 第二下（320ms 内、位置基本没动）视为双击 → 复位到默认宽度
      const previous = lastDown.current;
      if (previous && Date.now() - previous.time < 320
        && Math.abs(previous.x - event.clientX) < 6 && Math.abs(previous.y - event.clientY) < 6) {
        lastDown.current = null;
        live.current.onWidthChange(SIDEBAR_WIDTH_DEFAULT);
        return;
      }
      lastDown.current = { time: Date.now(), x: event.clientX, y: event.clientY };
      // 不在这里手动 focus：浏览器把程序化聚焦也当成 focus-visible，
      // 会在右边缘画出一圈 2px 蓝色描边，拖动时看着像多出来的一条线。
      // 焦点环留给键盘（Tab 过来时显示），鼠标拖动只留 col-resize 光标。
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { startX: event.clientX, startWidth: live.current.width, latestWidth: live.current.width, folded: false, pointerId: event.pointerId };
      setLineActive(true);
      live.current.onDraggingChange?.(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      // 侧边栏在左边：往右拖 = 变宽
      const nextWidth = resolveDraggedSidebarWidth(current.startWidth, current.startX, event.clientX);
      current.latestWidth = nextWidth;
      live.current.onWidthChange(nextWidth);
      const folded = shouldFoldPane(current.startWidth + event.clientX - current.startX, SIDEBAR_WIDTH_MIN);
      if (folded !== current.folded) {
        current.folded = folded;
        live.current.onFoldChange?.(folded);
      }
    },
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => endDrag(event),
    // 手指被系统手势打断 / pointercancel 时也要收尾，别把 body 的 cursor 留在 col-resize
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => endDrag(event, true),
    onLostPointerCapture: (event: React.PointerEvent<HTMLDivElement>) => endDrag(event, true),
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (itemDragging) return;
      if (event.key === "Home") {
        event.preventDefault();
        live.current.onWidthChange(SIDEBAR_WIDTH_DEFAULT);
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const step = event.shiftKey ? SIDEBAR_WIDTH_STEP_LARGE : SIDEBAR_WIDTH_STEP;
      // 侧边栏在左边：ArrowLeft = 变窄
      const next = live.current.width + (event.key === "ArrowLeft" ? -step : step);
      live.current.onWidthChange(clampSidebarWidth(next));
    },
  };

  return (
    <div
      {...handleProps}
      className={`absolute right-0 top-0 z-30 h-full w-[8px] cursor-col-resize touch-none focus-visible:outline-2 focus-visible:outline-[var(--bc-line-color-default)] ${itemDragging ? "pointer-events-none" : ""}`}
    >
      {/* 渐变指示线：与详情栏左边缘那条完全同款（Figma 10209:42379）。
          right-[-1px] 把它压到侧栏那 1px 分隔边框上——蓝线 2px 直接替代原边框；
          若与边框并排会变成「2px 蓝 + 1px 灰 = 3px」，看着比设计稿粗。 */}
      <span
        aria-hidden
        className="resize-indicator right-[-1px]"
        style={{ opacity: !itemDragging && lineActive ? 1 : 0, transition: itemDragging ? "none" : undefined }}
      />
    </div>
  );
}
