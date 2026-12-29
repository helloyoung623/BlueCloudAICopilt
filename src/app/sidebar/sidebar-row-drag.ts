import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

/**
 * 侧栏「任务 / 项目」行的整行拖拽（Figma 10494:46818 对应的交互）。
 *
 * 只做跨组移动，不做组内排序：拖动时原位留灰底占位卡片、鼠标跟随一张卡片，
 * 悬停到哪个投放区哪个区变灰；松手把「谁、从哪、到哪」交给调用方改数据。
 *
 * - 整行按住即可拖，但位移不到阈值算纯点击，行原本的 onClick 照常触发；
 * - 投放区用 data-sidebar-drop-zone 标记，调用方给对应区域加灰底 class；
 * - 指针事件挂在 window 上，离开侧栏/窗口也能收到 up，不会卡在拖动中。
 */

/** 拖动位移超过这个像素才算「真的在拖」（纯点击不改数据）。 */
const DRAG_THRESHOLD = 4;
/** 靠近滚动区上下边缘时自动滚动，速度随距离平滑变化。 */
const AUTO_SCROLL_EDGE = 40;
const AUTO_SCROLL_MAX_PX_PER_FRAME = 14;

/** 内部行拖拽与外部文件拖拽共用同一速度、边缘范围与实际滚动视口判断。 */
export function sidebarEdgeScrollDelta(rect: DOMRect, point: {x: number; y: number}, elapsed: number): number {
  const edge = Math.min(AUTO_SCROLL_EDGE, rect.height / 2);
  if (edge <= 0 || point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom) return 0;
  const top = point.y - rect.top, bottom = rect.bottom - point.y;
  const strength = top < edge ? -(1 - top / edge) : bottom < edge ? 1 - bottom / edge : 0;
  return strength ? Math.sign(strength) * Math.max(1, Math.abs(strength) * AUTO_SCROLL_MAX_PX_PER_FRAME * Math.min(50, elapsed) / (1000 / 60)) : 0;
}

export type SidebarDragKind = "task" | "project";
/** 投放区：置顶分组（整组一块） / 项目分组的空态落区 / 任务分组（整组一块） / 某个项目（项目分组里每个项目各自一块）。 */
export type SidebarDropZone =
  | { kind: "pinned" }
  | { kind: "pinned-slot"; target: string; edge: "before" | "after" }
  | { kind: "projects" }
  | { kind: "tasks" }
  /** fromPinned：这个项目块在置顶分组里。任务可以拖进去，项目不能拖进置顶项目块（只能靠外层置顶区）。 */
  | { kind: "project"; projectId: number; fromPinned?: boolean };

export type SidebarDragItem = {
  /** 行内唯一 key（key 形如 task:12 / project:7），用于原位点亮的匹配。 */
  key: string;
  kind: SidebarDragKind;
  id: number;
  title: string;
  /** 跟随卡片左侧的图标。 */
  icon: string;
  /** 起点所在分组，供调用方判断「拖出置顶 = 取消置顶」。 */
  from: "pinned" | "project" | "tasks";
};

export type SidebarDrop = {
  item: SidebarDragItem;
  zone: SidebarDropZone | null;
};

type DragState = SidebarDragItem & {
  pointerId: number;
  startX: number;
  startY: number;
  /** 原行在视口里的位置和尺寸：灰底占位留在原位，跟随卡片照抄它。 */
  left: number;
  top: number;
  width: number;
  height: number;
};

function parseDropZone(value: string | null | undefined): SidebarDropZone | null {
  if (!value) return null;
  if (value === "pinned") return { kind: "pinned" };
  const slot = /^pinned-slot:(before|after):((?:task|project):\d+)$/.exec(value);
  if (slot) return { kind: "pinned-slot", edge: slot[1] as "before" | "after", target: slot[2] };
  if (value === "projects") return { kind: "projects" };
  if (value === "tasks") return { kind: "tasks" };
  if (value.startsWith("pinned-project:")) {
    const projectId = Number(value.slice("pinned-project:".length));
    if (Number.isFinite(projectId)) return { kind: "project", projectId, fromPinned: true };
  }
  if (value.startsWith("project:")) {
    const projectId = Number(value.slice("project:".length));
    if (Number.isFinite(projectId)) return { kind: "project", projectId };
  }
  return null;
}

export function useSidebarRowDrag(
  onDrop: (drop: SidebarDrop) => void,
  /** 投放是否真的会改变数据。无效投放（含拖回原区域）不给灰底、也不落数据。 */
  canDrop: (item: SidebarDragItem, zone: SidebarDropZone) => boolean,
  scrollRef: RefObject<HTMLDivElement>,
) {
  const [drag, setDrag] = useState<DragState | null>(null);
  /** 当前悬停的投放区（只在变化时触发渲染，供调用方给区域加灰底）。 */
  const [hoverZone, setHoverZone] = useState<string | null>(null);
  const [insertTop, setInsertTop] = useState<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const canDropRef = useRef(canDrop);
  canDropRef.current = canDrop;
  /** 跟随卡片的位移直接写 DOM，不进 state，避免每动 1px 重渲染侧栏。 */
  const cloneRef = useRef<HTMLDivElement>(null);
  const cloneOffsetRef = useRef({ x: 0, y: 0 });
  const hoverZoneRef = useRef<string | null>(null);
  /** 已经拖动过，紧接着的那次 click 要吞掉（否则拖完还会打开会话/项目）。 */
  const suppressClickRef = useRef(false);
  const cancelledPointerRef = useRef<number | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  const beginDrag = useCallback((event: ReactPointerEvent, item: SidebarDragItem) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // 行内按钮（更多操作 / 新建任务 / 折叠）优先响应点击，不启动整行拖拽
    if ((event.target as HTMLElement).closest("button")) return;
    const row = (event.currentTarget as HTMLElement).closest<HTMLElement>("[data-sidebar-drag-row]");
    if (!row) return;
    const rect = row.getBoundingClientRect();
    suppressClickRef.current = false;
    cancelledPointerRef.current = null;
    lastPointerRef.current = null;
    cloneOffsetRef.current = { x: 0, y: rect.top };
    dragRef.current = {
      ...item,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    // 先不 setDrag：纯点击（按下即松）不出现占位卡片，也不该有落下动画
  }, []);

  const dragging = drag !== null;
  // 拖拽中给 html 挂 sidebar-dragging：全局抓取光标 + 压掉行/标题/按钮的 hover 底色。
  // 必须放在独立 effect 里按 dragging 增删：放在 pointermove 里加会被下面那个 effect 的重跑 cleanup 立刻移除。
  useEffect(() => {
    if (!dragging) return;
    document.documentElement.classList.add("sidebar-dragging");
    return () => document.documentElement.classList.remove("sidebar-dragging");
  }, [dragging]);

  useEffect(() => {
    // 鼠标移动及边缘滚动均重新命中真实 DOM，确保插入线和落区随着列表滚动更新。
    const updateDropAt = (active: DragState, x: number, y: number) => {
      // 投放区：从指针下方的元素往上找标记；跟随卡片本身 pointer-events-none，不会挡住命中。
      // 分组标题仍算它所在的投放区（区域照常变灰、可以投放），标题自身不出 hover 灰块由 CSS 压掉。
      // 从内到外取第一个「投下去真会生效」的区：置顶项目行自己是 project 区、外层还有整块置顶区，
      // 任务拖到项目行要落进项目，项目拖到项目行则退回外层置顶区。都无效就不亮。
      const under = document.elementFromPoint(x, y) as HTMLElement | null;
      let next: string | null = null;
      let line: number | null = null;
      const manualList = under?.closest<HTMLElement>("[data-sidebar-manual-pinned-list]");
      const targetRow = under?.closest<HTMLElement>("[data-sidebar-pinned-target]");
      if (manualList && targetRow) {
        const key = targetRow.dataset.sidebarPinnedTarget!;
        const entry = targetRow.closest<HTMLElement>("[data-sidebar-pinned-entry]")!;
        const rect = targetRow.getBoundingClientRect();
        const prior = parseDropZone(hoverZoneRef.current);
        const middle = rect.top + rect.height / 2;
        const edge = prior?.kind === "pinned-slot" && prior.target === key && Math.abs(y - middle) <= 6
          ? prior.edge : y < middle ? "before" : "after";
        const raw = `pinned-slot:${edge}:${key}`;
        const zone = parseDropZone(raw)!;
        // A top-level project row in manual mode is an insertion target, not a move-into-project target.
        if (canDropRef.current(active, zone)) {
          next = raw;
          const bounds = entry.getBoundingClientRect();
          line = (edge === "before" ? bounds.top : bounds.bottom) - manualList.getBoundingClientRect().top - 6;
        }
      } else if (under) {
        let node = under.closest<HTMLElement>("[data-sidebar-drop-zone]");
        while (node) {
          const raw = node.getAttribute("data-sidebar-drop-zone");
          const zone = parseDropZone(raw);
          if (zone && canDropRef.current(active, zone)) {
            next = raw;
            break;
          }
          node = node.parentElement?.closest<HTMLElement>("[data-sidebar-drop-zone]") ?? null;
        }
      }
      setInsertTop(current => current === line ? current : line);
      if (next !== hoverZoneRef.current) {
        hoverZoneRef.current = next;
        setHoverZone(next);
      }
    };
    const handleMove = (event: PointerEvent) => {
      const active = dragRef.current;
      if (!active || event.pointerId !== active.pointerId) return;
      const dx = event.clientX - active.startX;
      const dy = event.clientY - active.startY;
      if (!dragging && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      if (!dragging) {
        setDrag({ ...active });
        document.body.style.userSelect = "none";
      }
      cloneOffsetRef.current = { x: dx, y: active.top + dy };
      const el = cloneRef.current;
      if (el) el.style.transform = `translate3d(${dx}px, ${active.top + dy}px, 0)`;
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      updateDropAt(active, event.clientX, event.clientY);
    };

    let frame = 0;
    let lastFrameTime = 0;
    const autoScroll = (now: number) => {
      const active = dragRef.current;
      const point = lastPointerRef.current;
      const scroller = scrollRef.current;
      if (!active || !point || !scroller || !dragging) return;
      const speed = sidebarEdgeScrollDelta(scroller.getBoundingClientRect(), point, lastFrameTime ? now - lastFrameTime : 1000 / 60);
      if (speed) {
        const before = scroller.scrollTop;
        scroller.scrollTop += speed;
        if (scroller.scrollTop !== before) updateDropAt(active, point.x, point.y);
      }
      lastFrameTime = now;
      frame = window.requestAnimationFrame(autoScroll);
    };
    if (dragging) frame = window.requestAnimationFrame(autoScroll);
    const cleanup = (event: Event) => {
      const active = dragRef.current;
      if (!active && event instanceof PointerEvent && cancelledPointerRef.current === event.pointerId) {
        cancelledPointerRef.current = null;
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
        return;
      }
      if (active && event instanceof PointerEvent && active.pointerId !== event.pointerId) return;
      const wasDragging = dragging;
      window.cancelAnimationFrame(frame);
      if (active && wasDragging && event instanceof PointerEvent && event.type === "pointerup") updateDropAt(active, event.clientX, event.clientY);
      dragRef.current = null;
      lastPointerRef.current = null;
      if (wasDragging) {
        document.body.style.userSelect = "";
        suppressClickRef.current = true;
        const zone = parseDropZone(hoverZoneRef.current);
        if (event.type === "pointerup") onDropRef.current({ item: active as SidebarDragItem, zone });
      }
      hoverZoneRef.current = null;
      setHoverZone(null);
      setInsertTop(null);
      setDrag(null);
      // click 在 pointerup 之后紧接着派发；下一帧再放开标记，避免拖完误打开会话
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !dragging || !dragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelledPointerRef.current = dragRef.current.pointerId;
      cleanup(event);
    };
    const handleClick = (event: MouseEvent) => {
      if (!suppressClickRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClickRef.current = false;
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
    window.addEventListener("blur", cleanup);
    document.addEventListener("click", handleClick, true);
    document.addEventListener("keydown", handleEscape, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      window.removeEventListener("blur", cleanup);
      document.removeEventListener("click", handleClick, true);
      document.removeEventListener("keydown", handleEscape, true);
    };
  }, [dragging, scrollRef]);

  /** 原位灰底占位：被拖的那一行留在原处、只是内容淡显（对应导航拖拽的 Figma 10439:69271）。 */
  const isDragOrigin = (key: string) => drag?.key === key;
  /** 灰底只落在命中的那一块：置顶整块 / 某一个项目块 / 普通任务整块，互不扩散。 */
  const zoneClass = (zone: string) => (hoverZone === zone ? "bg-[var(--bc-bg-gray-default)]" : "");

  return { beginDrag, drag, isDragOrigin, hoverZone, zoneClass, cloneRef, cloneOffsetRef, insertTop };
}
