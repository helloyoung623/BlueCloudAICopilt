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

export function NavEditorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, locale } = useLocale();
  const { byId, layout } = useNavEntries();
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
  // 被捏起来的那一项已经离开列表：收起区是否变空，要按「抽走它之后」算
  const collapsedAfter = drag ? collapsed.filter(entry => entry.id !== drag.id) : collapsed;
  const dropToCollapsed = drag?.section === "collapsed" && collapsedAfter.length === 0;
  // 一个都没展示（含拖动中唯一的展示项被捏走的空窗）：上方那块虚线落区就是「展示」，落进去要跟着高亮
  const dropToShown = drag?.section === "shown" && displayed.filter(entry => entry.id !== drag.id).length === 0;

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
      section: index < displayed.length ? "shown" : "collapsed",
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
        // 分界 = 显示区最后一行的下沿：还在这一行的下半部分就是「排在最后一个之后」，再往下才收起
        const base = lastShown ? lastShown.top + lastShown.height : 0;
        // 从收起区往上拖：不管收起区还剩没剩别的行，贴着最后一行下沿（含下方 ~16px 空隙）都算
        // 「展示区末尾」。之前窗口在「收起区只剩被拖的这一行」时收窄到下沿 +0px，同样的落点
        // 手势在还剩别的行时能进展示区、只剩一项时进不去（用户实测「剩一个拖不到上面去」）。
        // 从展示区往下拖的判定不动：下方那块「拖动到这将其收起」的虚线落区仍然算收起。
        const upward = active.section === "collapsed";
        const threshold = base + (hasCollapsed || upward ? (lastShown?.height ?? g.height) / 2 : 6);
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

  const rowInner = (entry: NavEntry, dragHandle: React.ReactNode, clone = false) => (
    <>
      <img src={entry.icon} alt="" className="size-[16px] shrink-0" />
      <span
        className={`min-w-0 flex-1 truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] ${
          clone ? "text-[rgba(0,0,0,0.8)]" : "text-[rgba(0,0,0,0.88)]"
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
          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] opacity-0 pointer-events-none transition-[opacity,background-color] hover:bg-[#e6e6e6] focus-visible:opacity-100 focus-visible:pointer-events-auto group-hover:opacity-100 group-hover:pointer-events-auto"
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
    return (
      <div
        key={entry.id}
        data-nav-row={entry.id}
        data-nav-row-index={index}
        // 被捏起来的行收成 0 高度：列表自然合上、原位不显示任何东西（150ms 是给上下两行滑的，
        // 不是硬切）。用的都是内联样式，松手后 React 一渲染就回到整行。
        style={isDragged ? {
          height: 0,
          paddingTop: 0,
          paddingBottom: 0,
          opacity: 0,
          overflow: "hidden",
          transition: "height 150ms cubic-bezier(0.2, 0, 0, 1), padding 150ms cubic-bezier(0.2, 0, 0, 1), opacity 90ms linear",
        } : undefined}
        className={`group relative flex h-[44px] w-full items-center gap-[8px] rounded-[8px] px-[8px] py-[11px] ${
          isDragged ? "" : `transition-colors duration-150 ${drag ? "" : "hover:bg-[#f7f7f7]"}`
        }`}
      >
        {rowInner(
          entry,
          <button
            type="button"
            aria-label={t("拖动排序")}
            data-nav-row-drag={entry.id}
            onPointerDown={event => beginDrag(event, entry, index)}
            className="flex size-[24px] shrink-0 cursor-grab touch-none items-center justify-center rounded-[4px] active:cursor-grabbing"
          >
            <img src="/assets/nav-drag-vertical.svg" alt="" className="size-[16px]" />
          </button>,
        )}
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
        className={`nav-editor-in w-[320px] max-w-[calc(100vw-32px)] rounded-[12px] border border-[#f2f2f2] bg-white p-[8px] shadow-[0_0_12px_rgba(0,0,0,0.08)] ${
          drag ? "select-none" : ""
        }`}
      >
        <div className="flex h-[32px] items-center justify-between pl-[8px] pr-[4px]">
          <h2 id="nav-editor-title" className="text-[14px] font-medium leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">
            {t("自定义导航")}
          </h2>
          <button
            type="button"
            aria-label={t("关闭")}
            data-nav-editor-close
            onClick={onClose}
            className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] transition-colors hover:bg-[#f7f7f7]"
          >
            <img src="/assets/nav-editor-close.svg" alt="" className="size-[16px]" />
          </button>
        </div>

        <div ref={listRef} className="relative flex flex-col">
          {/* 展示区一个都没有时和收起区空态一致：不出标题，直接给虚线落区。
              拖动中展示区唯一的项被捏走（原位收成 0 高度）后视觉上也是空的，同样算——
              否则标题孤零零悬在空区域上，用户以为没生效（截图反馈过）。 */}
          {displayed.filter(entry => entry.id !== drag?.id).length > 0 && (
            <p
              data-nav-col-title="shown"
              className="select-none px-[8px] pt-[12px] text-[12px] font-normal leading-[20px] tracking-[0.012px] text-[rgba(0,0,0,0.38)]"
            >
              {t("展示")}（{displayed.length}/{NAV_MAX_DISPLAYED}）
            </p>
          )}
          {displayed.map((entry, index) => renderRow(entry, index))}

          {/* 一个都没展示时（Figma 10460:69682）：展示区的位置换成虚线落区，收起区照常列在下面 */}
          {displayed.filter(entry => entry.id !== drag?.id).length === 0 && (
            <div className="px-[8px] pb-[8px] pt-[12px]">
              <div
                data-nav-shown-drop=""
                className={`flex h-[44px] items-center justify-center rounded-[8px] border border-dashed transition-colors duration-150 ${
                  dropToShown ? "border-[#1E63F5] bg-[#f7f7f7]" : "border-[#c5c5c5] bg-[#f7f7f7]"
                }`}
              >
                <span className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.6)]">
                  {locale === "en" ? "Drag here to show" : t("拖动到这将直接展示")}
                </span>
              </div>
            </div>
          )}

          {/* 收起区为空时不留分区标题，直接给一块虚线落区（Figma 10447:69538） */}
          {collapsedAfter.length === 0 ? (
            <div className="px-[8px] pb-[8px] pt-[12px]">
              <div
                data-nav-fold-zone=""
                data-nav-fold-empty="true"
                className={`flex h-[44px] items-center justify-center rounded-[8px] border border-dashed transition-colors duration-150 ${
                  dropToCollapsed ? "border-[#1E63F5] bg-[#f7f7f7]" : "border-[#c5c5c5] bg-[#f7f7f7]"
                }`}
              >
                <span className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.6)]">
                  {locale === "en" ? "Drag here to collapse" : t("拖动到这将其收起")}
                </span>
              </div>
            </div>
          ) : (
            <>
              <p
                data-nav-col-title="collapsed"
                className="select-none px-[8px] pt-[12px] text-[12px] font-normal leading-[20px] tracking-[0.012px] text-[rgba(0,0,0,0.38)]"
              >
                {locale === "en" ? "Collapsed" : "收起"}
              </p>
              <div data-nav-fold-zone="" data-nav-fold-empty="false" className="flex flex-col">
                {collapsed.map((entry, offset) => renderRow(entry, displayed.length + offset))}
              </div>
            </>
          )}

          {/* 落点：列表已经合上，只留一条 2px 蓝线 + 圆环，跟着插入位滑动 */}
          {drag && drag.gapTop != null && (
            <div
              aria-hidden
              data-nav-drop-indicator
              className="pointer-events-none absolute inset-x-0 top-0"
              style={{
                height: rowHeight,
                transform: `translateY(${drag.gapTop}px)`,
                transition: "transform 150ms cubic-bezier(0.2, 0, 0, 1)",
              }}
            >
              <div className="nav-drop-in flex h-[2px] w-full items-center">
                <span className="size-[12px] shrink-0 -translate-x-[2px] rounded-full border-2 border-[#1E63F5] bg-white" />
                <span className="-ml-[10px] h-[2px] flex-1 bg-[#1E63F5]" />
              </div>
            </div>
          )}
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
            className={`${drag ? "nav-drag-lift" : ""} flex h-full w-full items-center gap-[8px] rounded-[8px] bg-[rgba(255,255,255,0.8)] px-[8px] py-[11px] shadow-[0_2px_6px_rgba(0,0,0,0.06),0_10px_28px_rgba(0,0,0,0.12)]`}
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
