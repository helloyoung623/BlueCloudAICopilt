import { NavDropIndicator } from "./nav-drop-indicator";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../i18n";
import {
  applyNavLayout,
  moveInLayout,
  NAV_MAX_DISPLAYED,
  removeNavWorkbench,
  type NavDropSection,
  type NavLayout,
} from "../workbench/navigation-store";
import { splitNavRows, useNavEntries, type NavEntry } from "./nav-items";

/**
 * 「更多 → 自定义导航」打开的编辑弹窗（Figma 10427:65864 / 10439:69260 / 10447:69538）：
 * 显示（n/5）区 + 收起区，两段是同一份顺序的前后两截，整行拖动即可换位、也能在「显示」与「收起」之间移动。
 *
 * 拖动手感（四件事）：
 * 1. 跟手：卡片位置用 transform 直接写 DOM（x / y 都以按下点为原点），指针往左往右都跟着走；
 *    指针坐标不进 React state，所以不会每动 1px 就重渲染一次。
 * 2. 不留空位：被捏起来的行高度收成 0（150ms），列表自然合上，原位什么都不显示。
 * 3. 落点看得见：插入位用「行中线」判定（越过中线 ±6px 才换），只画一条 2px 蓝线 + 圆环。
 * 4. 归属看得懂：插入位正好落在「显示 / 收起」分界时，以显示区最后一行的下沿为准 ——
 *    指针还在最后一行下半部分就是「排在最后一个之后」，再往下才收进「更多」。
 * 松手才把顺序写回 store；放下的那一行从 0 高度展开，其余行跟着滑到位。
 */

/** 指针越过行中线多少像素才算换位，避免边界处抖动。 */
const SLOT_HYSTERESIS = 6;
/** 指针动过这个距离才算「真的在拖」：纯点击（按下即松手）不改任何东西。 */
const DRAG_THRESHOLD = 3;

type NavRowSection = "shown" | "collapsed";

type DragState = {
  id: string;
  /** 当前下标（order 里的位置）。 */
  from: number;
  /** 插入位：在「去掉被拖行之后」的列表里的下标，0 = 最前，rows.length - 1 = 最后。 */
  slot: number;
  /** 落点归属：显示区还是收起区。 */
  section: NavDropSection;
  /** 按下时这一行属于哪个区，全程不变；「原位还在」后用它区分「展示区只剩被拖行自己」和「展示区本来就空」。 */
  originSection: NavDropSection;
  /** 落点蓝线在列表内部的 y；null = 收起区为空，靠虚线落区提示。 */
  gapTop: number | null;
  /** 行在视口里的位置 / 尺寸，克隆卡片照抄。 */
  left: number;
  rowTop: number;
  width: number;
  height: number;
  /** 按下时的指针位置：卡片以它为原点跟手。 */
  startX: number;
  startY: number;
  /** 捕获在弹窗上的指针 id，松手时用它释放。 */
  pointerId: number;
};

type DragGeom = {
  /** 行高：拖动开始时量一次，收 / 展开动画按它走。 */
  height: number;
};

export function NavEditorDialog({ open, onClose,cloudWorkbenchSources }: { open: boolean; onClose: () => void;cloudWorkbenchSources?:Record<string,unknown> }) {
  const { t, locale } = useLocale();
  const { byId, layout } = useNavEntries(cloudWorkbenchSources);
  const layoutRef = useRef<NavLayout>(layout);
  layoutRef.current = layout;
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const applyDrag = (next: DragState | null) => {
    dragStateRef.current = next;
    setDrag(next);
  };
  /** 克隆卡片当前的位移：直接写 DOM，同步记一份 ref，松手后还用同一个位置渲染。 */
  const cloneOffsetRef = useRef({ x: 0, y: 0 });
  const cloneRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  /** 记下正在拖的是哪一项，松手后落点动画还要用它渲染卡片。 */
  const dragEntryRef = useRef<NavEntry | null>(null);
  const geomRef = useRef<DragGeom | null>(null);
  /** 指针是否真的动过：纯点击拖动手柄不该改顺序，也不该播放下落动画。 */
  const movedRef = useRef(false);
  /** 松手后卡片原地淡出；这段时间还靠它渲染卡片。 */
  const [settle, setSettle] = useState<{ entry: NavEntry; left: number; width: number; height: number; fading: boolean } | null>(null);
  /** 刚放下的那一行：从 0 高度展开，它下面的行跟着滑开。seq 让「同一行连续拖两次」也能重播。 */
  const [expanding, setExpanding] = useState<{ id: string; seq: number; height: number } | null>(null);
  const expandSeqRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const clearTimers = () => {
    timersRef.current.forEach(id => window.clearTimeout(id));
    timersRef.current = [];
  };

  const { rows, displayed, collapsed } = splitNavRows(byId, layout);
  const total = rows.length;
  const dragging = byId.get(drag?.id ?? "");
  // 原位会留一张 ghost 卡片，所以「分区是否为空 / 标题是否显示」都按原始布局判断，
  // 不把正在拖的那一项抽掉——否则原位明明还有卡片，标题却先消失了。
  const dropToCollapsed = drag?.section === "collapsed" && collapsed.length === 0;
  const dropToShown = drag?.section === "shown" && displayed.length === 0;

  useEffect(() => {
    if (open) return;
    applyDrag(null);
    geomRef.current = null;
    dragEntryRef.current = null;
    movedRef.current = false;
    clearTimers();
    setSettle(null);
    setExpanding(null);
  }, [open]);

  useEffect(() => clearTimers, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  /* 落下的那一行：先按 0 高度排版（这一帧还没绘制），再挂过渡展开到整行，
     于是它下面的行是滑下去的，不会硬跳。 */
  useLayoutEffect(() => {
    if (!expanding) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-nav-row="${expanding.id}"]`);
    if (!el) {
      setExpanding(null);
      return;
    }
    el.style.transition = "none";
    el.style.height = "0px";
    el.style.paddingTop = "0px";
    el.style.paddingBottom = "0px";
    el.style.overflow = "hidden";
    void el.offsetHeight;
    el.style.transition = "height 160ms cubic-bezier(0.2, 0, 0, 1), padding 160ms cubic-bezier(0.2, 0, 0, 1)";
    el.style.height = `${expanding.height}px`;
    el.style.paddingTop = "11px";
    el.style.paddingBottom = "11px";
    const timer = window.setTimeout(() => {
      el.style.transition = "";
      el.style.height = "";
      el.style.paddingTop = "";
      el.style.paddingBottom = "";
      el.style.overflow = "";
      setExpanding(current => (current && current.seq === expanding.seq ? null : current));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [expanding]);

  const beginDrag = (event: React.PointerEvent, entry: NavEntry, index: number) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    const rowEl = (event.currentTarget as HTMLElement).closest<HTMLElement>("[data-nav-row]");
    const listEl = listRef.current;
    if (!rowEl || !listEl) return;
    const rect = rowEl.getBoundingClientRect();
    const listRect = listEl.getBoundingClientRect();
    geomRef.current = { height: rect.height };
    const originSection: NavDropSection = index < displayed.length ? "shown" : "collapsed";
    // 把指针捕获在弹窗上：即使松手时指针已经离开窗口，也能收到 pointerup，不会卡在「拖动中」
    try {
      sectionRef.current?.setPointerCapture(event.pointerId);
    } catch {
      /* 捕获失败就退回纯 window 监听 */
    }
    cloneOffsetRef.current = { x: 0, y: rect.top };
    movedRef.current = false;
    dragEntryRef.current = entry;
    clearTimers();
    setSettle(null);
    setExpanding(null);
    applyDrag({
      id: entry.id,
      from: index,
      // 插入位以「去掉自己之后」的列表为下标：下标等于自己时视觉上正好是原位
      slot: index,
      section: originSection,
      originSection,
      gapTop: null,
      left: rect.left,
      rowTop: rect.top,
      width: rect.width,
      height: rect.height,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
    });
  };

  const dragId = drag?.id ?? null;
  useEffect(() => {
    if (!dragId) return;
    const handleMove = (event: PointerEvent) => {
      const active = dragStateRef.current;
      const g = geomRef.current;
      if (!active || !g) return;
      // ① 跟手：卡片跟着指针走（左右都跟），直接写 transform，不经 state
      const dx = event.clientX - active.startX;
      const dy = event.clientY - active.startY;
      if (Math.abs(dx) > DRAG_THRESHOLD || Math.abs(dy) > DRAG_THRESHOLD) movedRef.current = true;
      cloneOffsetRef.current = { x: dx, y: active.rowTop + dy };
      const el = cloneRef.current;
      if (el) {
        el.style.transition = "none";
        el.style.transform = `translate3d(${dx}px, ${active.rowTop + dy}px, 0)`;
      }

      // ② 插入位：被拖行已经收成 0 高度退出布局，所以按「去掉它之后」的实测量算。
      //    弹窗高度会随被拖行退出而变、整体还会重新居中，行位置每帧都在动，
      //    因此不用拖动开始时量到的旧坐标，直接读当前 DOM。
      const listEl = listRef.current;
      if (!listEl) return;
      const listRect = listEl.getBoundingClientRect();
      const yLocal = event.clientY - listRect.top;
      const restRows = Array.from(listEl.querySelectorAll<HTMLElement>("[data-nav-row]"))
        .filter(row => row.getAttribute("data-nav-row") !== active.id)
        .map(row => {
          const rowRect = row.getBoundingClientRect();
          return {
            top: rowRect.top - listRect.top,
            height: rowRect.height,
            // 收起区的行都包在 [data-nav-fold-zone] 里；空收起区那块虚线落区也带这个属性但没有行。
            // 不能写成 [data-nav-fold-zone="false"]——属性值是空串，那个选择器永远匹配不到，
            // 于是所有行都被当成展示区，往下拖永远过不了分界线（「拖到收起释放不成功」的根因）。
            collapsed: row.closest<HTMLElement>("[data-nav-fold-zone]")?.getAttribute("data-nav-fold-empty") === "false",
          };
        });
      const midOf = (row: (typeof restRows)[number]) => row.top + row.height / 2;
      let slot = Math.min(active.slot, restRows.length);
      while (slot < restRows.length && yLocal > midOf(restRows[slot]) + SLOT_HYSTERESIS) slot += 1;
      while (slot > 0 && yLocal < midOf(restRows[slot - 1]) - SLOT_HYSTERESIS) slot -= 1;

      // ③ 归属：落在分界线上时，指针还在显示区最后一行的下半部分就算「显示区末尾」
      const shownHidden = restRows.filter(row => !row.collapsed).length;
      const lastShown = shownHidden > 0 ? restRows[shownHidden - 1] : null;
      const hasCollapsed = restRows.length > shownHidden;
      const emptyShownRect = listEl.querySelector<HTMLElement>("[data-nav-shown-drop]")?.getBoundingClientRect();
      let section: NavDropSection = active.section;
      if (shownHidden === 0 && emptyShownRect) {
        // 一个都没展示：上方那块虚线落区就是「展示」，其余位置一律算收起
        section = event.clientY <= emptyShownRect.bottom + SLOT_HYSTERESIS ? "shown" : "collapsed";
      } else if (slot < shownHidden) section = "shown";
      else if (slot > shownHidden) section = "collapsed";
      else {
        // 分界 = 展示区最后一行的下沿：还在这一行的下半部分就是「排在最后一个之后」，再往下才收起。
        // 原位还在，展示区只剩被拖的这一行自己时 lastShown=null，但这一行仍占着原来的高度——
        // 拿它自己的下沿当分界。否则 base=0 会把第一行的中心当作收起区，松手就把唯一展示项收起了。
        let base: number;
        if (lastShown) base = lastShown.top + lastShown.height;
        else if (active.originSection === "shown") {
          const originEl = listEl.querySelector<HTMLElement>(`[data-nav-row="${active.id}"]`)?.getBoundingClientRect();
          base = originEl ? originEl.bottom - listRect.top : active.rowTop - listRect.top + active.height;
        } else base = 0;
        // 从收起区往上拖：不管收起区还剩没剩别的行，贴着最后一行下沿（含下方 ~16px 空隙）都算
        // 「展示区末尾」。之前窗口在「收起区只剩被拖的这一行」时收窄到下沿 +0px，同样的落点
        // 手势在还剩别的行时能进展示区、只剩一项时进不去（用户实测「剩一个拖不到上面去」）。
        // 从展示区往下拖的判定不动：下方那块「拖动到这将其收起」的虚线落区仍然算收起。
        const upward = active.section === "collapsed";
        const refHeight = lastShown?.height ?? g.height;
        const threshold = base + (hasCollapsed || upward ? refHeight / 2 : 6);
        if (upward) {
          if (yLocal < threshold - SLOT_HYSTERESIS) section = "shown";
        } else if (yLocal > threshold + SLOT_HYSTERESIS) section = "collapsed";
      }

      // ④ 蓝线位置（列表内部坐标）；收起区 / 展示区为空时没有行可插，改由虚线落区表态
      const collapsedHidden = restRows.length - shownHidden;
      const bottomOf = (row: (typeof restRows)[number]) => row.top + row.height;
      let gapTop: number | null;
      if (restRows.length === 0
        || (section === "collapsed" && collapsedHidden === 0)
        || (section === "shown" && shownHidden === 0)) {
        // 没有行可插（空分区）：交给虚线落区表态
        gapTop = null;
      } else if (section === "shown" && slot >= shownHidden) {
        // 落在展示区末尾：线要画在展示区最后一项的下沿。
        // 画在「收起」第一行的上沿会在分区标题下面，看着像要收进「更多」，
        // 用户就一直以为拖不到「会议助手下面」（实际松手是对的）。
        gapTop = bottomOf(restRows[shownHidden - 1]);
      } else if (slot >= restRows.length) {
        gapTop = bottomOf(restRows[restRows.length - 1]);
      } else {
        gapTop = restRows[slot].top;
      }

      if (slot !== active.slot || section !== active.section || gapTop !== active.gapTop) {
        applyDrag({ ...active, slot, section, gapTop });
      }
    };
    const handleEnd = () => {
      const current = dragStateRef.current;
      const entry = dragEntryRef.current;
      const moved = movedRef.current;
      applyDrag(null);
      geomRef.current = null;
      dragEntryRef.current = null;
      movedRef.current = false;
      if (current) {
        try {
          if (sectionRef.current?.hasPointerCapture(current.pointerId)) {
            sectionRef.current.releasePointerCapture(current.pointerId);
          }
        } catch {
          /* 已经释放过就忽略 */
        }
      }
      if (!current || !entry) return;
      // 只是点了一下拖动手柄：顺序不动，也不播落下动画
      if (!moved) return;
      const order = layoutRef.current.order;
      const to = Math.min(Math.max(current.slot, 0), order.length - 1);
      const next = moveInLayout(layoutRef.current, current.from, to, current.section);
      const changed = next.displayed !== layoutRef.current.displayed
        || next.order.some((id, index) => id !== layoutRef.current.order[index]);
      // 卡片原地淡出（列表已经合上，飞到落点反而像去盖住别人），对应行同时展开
      setSettle({ entry, left: current.left, width: current.width, height: current.height, fading: false });
      timersRef.current.push(window.setTimeout(() => setSettle(state => (state ? { ...state, fading: true } : state)), 0));
      timersRef.current.push(window.setTimeout(() => setSettle(null), 140));
      if (changed) {
        expandSeqRef.current += 1;
        setExpanding({ id: entry.id, seq: expandSeqRef.current, height: current.height });
      }
      applyNavLayout(next);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
    window.addEventListener("blur", handleEnd);
    document.addEventListener("lostpointercapture", handleEnd);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
      window.removeEventListener("blur", handleEnd);
      document.removeEventListener("lostpointercapture", handleEnd);
    };
  }, [dragId]);

  if (!open) return null;

  // dim = 拖动时留在原位的那张卡片（Figma 10439:69271）：灰底 + 26% 文字，不是消失
  const rowInner = (entry: NavEntry, dragHandle: React.ReactNode, clone = false, dim = false) => (
    <>
      <img src={entry.icon} alt="" className={`size-[16px] shrink-0 ${dim ? "opacity-30" : ""}`} />
      <span
        className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${
          dim ? "text-[color:var(--bc-content-quaternary)]" : clone ? "text-[color:var(--bc-content-primary)]" : "text-[color:var(--bc-content-primary)]"
        }`}
      >
        {entry.label}
      </span>
      {/* 只有自定义工作台能「取消导航」；内置项只能收起，不能删。平时不显示，hover 整行才浮出来 */}
      {entry.workbenchId && !clone && (
        <button
          type="button"
          aria-label={t("取消导航")}
          data-nav-row-remove={entry.id}
          onClick={() => removeNavWorkbench(entry.workbenchId as string)}
          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] opacity-0 pointer-events-none transition-[opacity,background-color] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:opacity-100 focus-visible:pointer-events-auto group-hover:opacity-100 group-hover:pointer-events-auto"
        >
          <img src="/assets/workbench-menu-unsubscribe.svg" alt="" className="size-[16px]" />
        </button>
      )}
      {/* 行内被 hover 时文字右侧留出按钮的位置，避免标题被挤压换行 */}
      {dragHandle}
    </>
  );

  const rowHeight = geomRef.current?.height ?? 44;

  const renderRow = (entry: NavEntry, index: number) => {
    const isDragged = drag?.id === entry.id;
    const handle = (
      <button
        type="button"
        aria-label={t("拖动排序")}
        data-nav-row-drag={entry.id}
        onPointerDown={event => beginDrag(event, entry, index)}
        className="flex size-[24px] shrink-0 cursor-grab touch-none items-center justify-center rounded-[var(--bc-radius-r2)] active:cursor-grabbing"
      >
        <img src="/assets/nav-drag-vertical.svg" alt="" className="size-[16px]" />
      </button>
    );
    // 原位还在：被拖的这一行保持在原位、占着原来的高度（后面的行不上移），只是内容淡显。
    // 跟手的是另外一张卡片（下面的 clone）。之前把行收成 0 高 + 另画 ghost 是错解。
    return (
      <div
        key={entry.id}
        data-nav-row={entry.id}
        data-nav-row-index={index}
        className={`group relative flex h-[44px] w-full items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[var(--bc-space-none)] ${
          isDragged
            ? "bg-[var(--bc-bg-gray-default)]"
            : `transition-colors duration-150 ${drag ? "" : "hover:bg-[var(--bc-bg-gray-hover)]"}`
        }`}
      >
        {isDragged ? (
          <div aria-hidden data-nav-drag-origin className="flex w-full items-center gap-[var(--bc-space-s2)]">
            {rowInner(
              entry,
              // 原位占位卡片：前面的项图标保留（dim 时 opacity-30 淡显），
              // 但右侧拖拽手柄不画图片，只留 24px 空槽保持文字位置不跳动。
              <span className="flex size-[24px] shrink-0 items-center justify-center" />,
              true,
              true,
            )}
          </div>
        ) : rowInner(entry, handle)}
      </div>
    );
  };

  return (
    <div
      data-nav-editor-overlay=""
      className={`fixed inset-0 z-[300] flex items-center justify-center bg-[rgba(0,0,0,0.5)] ${drag ? "select-none" : ""}`}
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        ref={sectionRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="nav-editor-title"
        data-nav-editor=""
        // 设计稿弹窗比视口中心右移 40px（内容区避开侧栏），用独立的 translate 属性叠加，
        // 不吃 keyframes 里的 transform，入场动画照常
        style={{ translate: "min(40px, 3vw) 0" }}
        className={`nav-editor-in w-[320px] max-w-[calc(100vw-32px)] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)] ${
          drag ? "select-none" : ""
        }`}
      >
        <div className="flex h-[32px] items-center justify-between pl-[var(--bc-space-s2)] pr-[var(--bc-space-s1)]">
          <h2 id="nav-editor-title" className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
            {t("自定义导航")}
          </h2>
          <button
            type="button"
            aria-label={t("关闭")}
            data-nav-editor-close
            onClick={onClose}
            className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] transition-colors hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <img src="/assets/nav-editor-close.svg" alt="" className="size-[16px]" />
          </button>
        </div>

        <div ref={listRef} className="relative flex flex-col">
          {/* 分区标题按「原始布局是否非空」判断：拖动时原位还留着一张 ghost 卡片，
              这一区就不是空的，标题必须跟着在（用户截图反馈「原位还在，title 就要在」）。
              两个区用同一套逻辑；只有原本就一个都没有，才不出标题、直接给虚线落区。 */}
          {displayed.length > 0 && (
            <p
              data-nav-col-title="shown"
              className="select-none px-[var(--bc-space-s2)] pt-[var(--bc-space-s3)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]"
            >
              {t("展示")}（{displayed.length}/{NAV_MAX_DISPLAYED}）
            </p>
          )}
          {displayed.map((entry, index) => renderRow(entry, index))}

          {/* 原本一个都没展示时（Figma 10460:69682）：展示区的位置换成虚线落区，收起区照常列在下面 */}
          {displayed.length === 0 && (
            <div className="px-[var(--bc-space-s2)] pb-[var(--bc-space-s2)] pt-[var(--bc-space-s3)]">
              <div
                data-nav-shown-drop=""
                className={`flex h-[44px] items-center justify-center rounded-[var(--bc-radius-r3)] border border-dashed transition-colors duration-150 ${
                  dropToShown ? "border-[var(--bc-line-color-default)] bg-[var(--bc-bg-gray-default)]" : "border-[var(--bc-line-gray-dark)] bg-[var(--bc-bg-gray-default)]"
                }`}
              >
                <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">
                  {locale === "en" ? "Drag here to show" : t("拖动到这将直接展示")}
                </span>
              </div>
            </div>
          )}

          {/* 收起区按原始布局判断是否为空：原本有项（含拖动中原位还留着 ghost 的那一项）
              就照常出「收起」标题；只有原本一个都没有才换成虚线落区（Figma 10447:69538）。 */}
          {collapsed.length === 0 ? (
            <div className="px-[var(--bc-space-s2)] pb-[var(--bc-space-s2)] pt-[var(--bc-space-s3)]">
              <div
                data-nav-fold-zone=""
                data-nav-fold-empty="true"
                className={`flex h-[44px] items-center justify-center rounded-[var(--bc-radius-r3)] border border-dashed transition-colors duration-150 ${
                  dropToCollapsed ? "border-[var(--bc-line-color-default)] bg-[var(--bc-bg-gray-default)]" : "border-[var(--bc-line-gray-dark)] bg-[var(--bc-bg-gray-default)]"
                }`}
              >
                <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">
                  {locale === "en" ? "Drag here to collapse" : t("拖动到这将其收起")}
                </span>
              </div>
            </div>
          ) : (
            <>
              <p
                data-nav-col-title="collapsed"
                className="select-none px-[var(--bc-space-s2)] pt-[var(--bc-space-s3)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]"
              >
                {locale === "en" ? "Collapsed" : "收起"}
              </p>
              <div data-nav-fold-zone="" data-nav-fold-empty="false" className="flex flex-col">
                {collapsed.map((entry, offset) => renderRow(entry, displayed.length + offset))}
              </div>
            </>
          )}

          {/* 落点：Figma 10439:69320 的双向箭头——2px 蓝线 + 两端 11px 实心三角，跟着插入位滑动 */}
          {drag && drag.gapTop != null && <NavDropIndicator top={drag.gapTop} rowHeight={rowHeight} />}
        </div>
      </section>

      {/* 跟着指针走的卡片：本体已经从列表里抽走，视觉上只有它在动。
          位置用 transform 直接改（不走 React），松手后原地淡出，对应行同时展开 */}
      {(drag && dragging) || settle ? (
        <div
          ref={cloneRef}
          aria-hidden
          data-nav-drag-clone
          className="pointer-events-none fixed left-0 top-0 z-[310]"
          style={{
            left: (drag ? drag.left : settle?.left) ?? 0,
            top: 0,
            width: drag ? drag.width : settle?.width,
            height: drag ? drag.height : settle?.height,
            transform: `translate3d(${cloneOffsetRef.current.x}px, ${cloneOffsetRef.current.y}px, 0)`,
            opacity: settle?.fading ? 0 : 1,
            transition: settle?.fading ? "opacity 120ms ease-out" : undefined,
          }}
        >
          <div
            className={`${drag ? "nav-drag-lift" : ""} flex h-full w-full items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] bg-[rgba(255,255,255,0.8)] px-[var(--bc-space-s2)] py-[11px] shadow-[0_2px_6px_rgba(0,0,0,0.06),0_10px_28px_rgba(0,0,0,0.12)]`}
          >
            {rowInner(
              (drag ? dragging : settle?.entry) as NavEntry,
              <span className="flex size-[24px] shrink-0 items-center justify-center">
                <img src="/assets/nav-drag-vertical.svg" alt="" className="size-[16px]" />
              </span>,
              true,
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
