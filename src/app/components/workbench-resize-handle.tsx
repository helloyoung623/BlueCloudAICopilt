import { shouldFoldPane } from "./pane-drag-fold";
import { useEffect, useRef, useState } from "react";

// 工作台分栏：对话区 / 预览区的最小宽度，以及默认占比（对话区 1/4）。
export const WORKBENCH_MIN_WIDTH = 320;
/** 对话区与预览区并排所需的最小内容宽度：两侧各 320px。 */
export const WORKBENCH_SPLIT_MIN_WIDTH = WORKBENCH_MIN_WIDTH * 2;
export const WORKBENCH_DEFAULT_RATIO = 0.25;
const STORAGE_KEY = "wb:workbench-split-ratio";

export function clampWorkbenchRatio(ratio: number, containerWidth: number): number {
  if (!(containerWidth > 0)) return ratio;
  const minRatio = WORKBENCH_MIN_WIDTH / containerWidth;
  // 两侧都要 ≥ 320px：对话区占比落在 [minRatio, 1 - minRatio]
  const maxRatio = 1 - minRatio;
  if (minRatio > maxRatio) return 0.5;
  return Math.min(maxRatio, Math.max(minRatio, ratio));
}

export function readWorkbenchRatio(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return WORKBENCH_DEFAULT_RATIO;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 && value < 1 ? value : WORKBENCH_DEFAULT_RATIO;
  } catch {
    return WORKBENCH_DEFAULT_RATIO;
  }
}

export function saveWorkbenchRatio(ratio: number): void {
  try { window.localStorage.setItem(STORAGE_KEY, String(ratio)); } catch { /* 隐私模式忽略 */ }
}

/**
 * 工作台分栏中间的拖拽手柄：按住左右拖动改对话区宽度，双击回到默认 1/4，
 * 两侧都保留 320px 最小宽度。宽度以「对话区占比」表示，窗口缩放时比例稳定。
 */
export function WorkbenchResizeHandle({ ratio, onRatioChange, onResizingChange, onFoldChange, onFoldClose, defaultRatio = WORKBENCH_DEFAULT_RATIO, label = "调整对话区宽度" }: {
  defaultRatio?: number;
  label?: string;
  ratio: number;
  onRatioChange: (ratio: number) => void;
  onFoldChange?: (folded: boolean) => void;
  onFoldClose?: () => void;
  /** 拖拽开始/结束：拖拽期间要关掉分栏的宽度过渡，否则手柄会跟不上指针 */
  onResizingChange?: (resizing: boolean) => void;
}) {
  const drag = useRef<{ startX: number; startWidth: number; containerWidth: number; startRatio: number; folded: boolean; pointerId: number } | null>(null);
  const lastDown = useRef<{ time: number; x: number; y: number } | null>(null);
  const live = useRef({ ratio, onRatioChange, onResizingChange, onFoldChange, onFoldClose });
  live.current = { ratio, onRatioChange, onResizingChange, onFoldChange, onFoldClose };
  const [active, setActive] = useState(false);

  useEffect(() => () => {
    if (drag.current) {
      live.current.onRatioChange(drag.current.startRatio);
      live.current.onFoldChange?.(false);
      live.current.onResizingChange?.(false);
    }
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  }, []);

  const endDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (cancelled) live.current.onRatioChange(current.startRatio);
    if (current.folded) live.current.onFoldChange?.(false);
    setActive(false);
    live.current.onResizingChange?.(false);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (current.folded && !cancelled) live.current.onFoldClose?.();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={WORKBENCH_MIN_WIDTH}
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      className="absolute right-[-4px] top-0 z-30 h-full w-[8px] cursor-col-resize touch-none focus-visible:outline-2 focus-visible:outline-[var(--bc-line-color-default)]"
      onPointerEnter={() => setActive(true)}
      onPointerLeave={() => { if (!drag.current) setActive(false); }}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        // 双击（320ms 内、位置基本没动）复位到默认 1/4
        const previous = lastDown.current;
        if (previous && Date.now() - previous.time < 320
          && Math.abs(previous.x - event.clientX) < 6 && Math.abs(previous.y - event.clientY) < 6) {
          lastDown.current = null;
          const container = event.currentTarget.parentElement?.parentElement;
          const width = container?.getBoundingClientRect().width ?? 0;
          live.current.onRatioChange(clampWorkbenchRatio(defaultRatio, width));
          return;
        }
        lastDown.current = { time: Date.now(), x: event.clientX, y: event.clientY };
        const leftCol = event.currentTarget.parentElement as HTMLElement | null;
        const container = leftCol?.parentElement;
        const containerWidth = container?.getBoundingClientRect().width ?? 0;
        drag.current = { startX: event.clientX, startWidth: leftCol?.getBoundingClientRect().width ?? 0, containerWidth, startRatio: live.current.ratio, folded: false, pointerId: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
        setActive(true);
        live.current.onResizingChange?.(true);
        document.body.style.userSelect = "none";
        document.body.style.cursor = "col-resize";
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        // 手柄在对话区右缘：往右拖 = 对话区变宽
        const nextWidth = current.startWidth + (event.clientX - current.startX);
        live.current.onRatioChange(clampWorkbenchRatio(nextWidth / current.containerWidth, current.containerWidth));
        const folded = Boolean(live.current.onFoldClose) && shouldFoldPane(current.containerWidth - nextWidth, WORKBENCH_MIN_WIDTH);
        if (folded !== current.folded) {
          current.folded = folded;
          live.current.onFoldChange?.(folded);
        }
      }}
      onPointerUp={event => endDrag(event)}
      onPointerCancel={event => endDrag(event, true)}
      onLostPointerCapture={event => endDrag(event, true)}
      onKeyDown={event => {
        if (event.key === "Home") {
          event.preventDefault();
          const container = event.currentTarget.parentElement?.parentElement;
          const width = container?.getBoundingClientRect().width ?? 0;
          live.current.onRatioChange(clampWorkbenchRatio(defaultRatio, width));
          return;
        }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.shiftKey ? 0.05 : 0.01;
        const width = event.currentTarget.parentElement?.parentElement?.clientWidth ?? 0;
        live.current.onRatioChange(clampWorkbenchRatio(live.current.ratio + (event.key === "ArrowLeft" ? -step : step), width));
      }}
    >
      <span aria-hidden className="resize-indicator left-1/2 -translate-x-1/2" style={{ opacity: active ? 1 : 0 }} />
    </div>
  );
}
