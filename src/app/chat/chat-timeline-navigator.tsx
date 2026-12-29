import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  TIMELINE_COLLAPSE_DELAY,
  TIMELINE_EXPAND_DURATION,
  TIMELINE_JUMP_GAP,
  TIMELINE_MAX_HEIGHT_VH,
  TIMELINE_ROW_HEIGHT,
  TIMELINE_ROW_HEIGHT_COLLAPSED,
  questionLabel,
  resolveActiveRound,
  resolveTrackScrollTop,
  shouldShowTimeline,
} from "./timeline-navigator-core.ts";
import type { UserRound } from "./timeline-navigator-core.ts";

// 对话时间轴导航条（Figma 10385:58174 收起态 / 10385:58327 展开态）。
//
// 结构（严格对齐 Figma 3199:9777「.Conversation Trace（会话追溯）」组件）：
//   - 展开态：248px 卡片（padding 8 / 圆角 12 / 1px #F2F2F2 / shadowS），行 = [提问文本(fill, 左对齐) | 刻度]
//     行 padding 4px 8px、gap 8px、高 30px → 卡片内容区 232×150，行内容区 216×22（Figma 实测）。
//   - 收起态：无卡片背景，行无 padding、gap 16px，只有刻度贴右；容器仅 24px 热区。
// 浮层与刻度共用同一轨道，逐行天然对齐；容器右缘固定，靠宽度 24→248 向左展开。
//
// 与主对话流的联动全部通过 props 完成，不直接改 ChatView 内部状态：
//   - scrollRef：主对话滚动容器，用于测量提问 offsetTop 与监听滚动；
//   - rounds：由 messages 抽出的用户提问轮次；
//   - onJump：请求跳转到某轮（由 ChatView 执行 smooth scroll 并切到 free 跟随态）。

const JUMP_SETTLE_FALLBACK_MS = 600; // onDone 未回调时的兜底解锁时间（动画 240ms + 余量）

// 设计稿语义 token（Figma lozdW8OTkgL8sM546gweEm 10385:58174 / 10385:58327）：
// 组件复用会话追溯组件的既有语义色——T2 文字 0.38 / 强调 0.88、描边 F2F2F2、
// 刻度 C5C5C5 / 激活 5E5E5E。集中在这里，避免散落硬编码；暗色主题下跟随变量覆盖。
const TIMELINE_TOKENS = `
[data-chat-timeline-nav] {
  --ctn-text: var(--bc-content-tertiary);
  --ctn-text-active: var(--bc-content-primary);
  --ctn-surface: #ffffff;
  --ctn-border: #f2f2f2;
  --ctn-row-hover: var(--bc-bg-gray-hover);
  --ctn-tick: #c5c5c5;
  --ctn-tick-active: #5e5e5e;
}
.dark [data-chat-timeline-nav] {
  --ctn-text: var(--bc-content-tertiary);
  --ctn-text-active: var(--bc-content-primary);
  --ctn-surface: oklch(0.205 0 0);
  --ctn-border: oklch(0.3 0 0);
  --ctn-row-hover: var(--bc-bg-gray-hover);
  --ctn-tick: oklch(0.55 0 0);
  --ctn-tick-active: oklch(0.8 0 0);
}
@media (prefers-reduced-motion: reduce) {
  [data-chat-timeline-nav] .ctn-animated { transition-duration: 0ms !important; }
}
`;

type ChatTimelineNavigatorProps = {
  scrollRef: RefObject<HTMLDivElement | null>;
  rounds: readonly UserRound[];
  onJump: (messageIndex: number, onDone?: () => void) => void;
};

// 读取每条提问相对滚动内容顶部的像素位置。
// 用 getBoundingClientRect 差值而非 offsetTop：不受中间 flex/margin 影响。
function measureOffsets(scrollEl: HTMLElement, rounds: readonly UserRound[]): number[] {
  const scrollerTop = scrollEl.getBoundingClientRect().top;
  return rounds.map(round => {
    const row = scrollEl.querySelector<HTMLElement>(`[data-message-index="${round.messageIndex}"]`);
    if (!row) return Number.MAX_SAFE_INTEGER; // 尚未揭示的消息不当作可激活项
    return row.getBoundingClientRect().top - scrollerTop + scrollEl.scrollTop;
  });
}

function hasVerticalScrollbar(scrollEl: HTMLElement): boolean {
  return scrollEl.scrollHeight > scrollEl.clientHeight + 1;
}

function ChatTimelineNavigator({ scrollRef, rounds, onJump }: ChatTimelineNavigatorProps) {
  const [visible, setVisible] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, rounds.length - 1));

  const trackRef = useRef<HTMLDivElement>(null);
  const collapseTimerRef = useRef<number | null>(null);
  const jumpLockRef = useRef<number | null>(null); // 跳转期间锁住激活项，避免中间轮次抢高亮
  const jumpSettleRef = useRef<number | null>(null);
  const offsetsRef = useRef<number[]>([]);
  const activeRef = useRef(activeIndex);
  activeRef.current = activeIndex;
  const roundsRef = useRef(rounds);
  roundsRef.current = rounds;

  // 显示条件：轮次 > 3、有纵向滚动条、对话区宽度 >= 868。
  // 同时观察滚动容器自身（宽度/视口高变化）与内容包裹层（流式输出导致内容变高）。
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    const measureVisibility = () => {
      setVisible(shouldShowTimeline({
        roundCount: roundsRef.current.length,
        hasScrollbar: hasVerticalScrollbar(scrollEl),
        containerWidth: scrollEl.clientWidth,
      }));
    };
    measureVisibility();
    const ro = new ResizeObserver(measureVisibility);
    ro.observe(scrollEl);
    if (scrollEl.firstElementChild) ro.observe(scrollEl.firstElementChild);
    return () => ro.disconnect();
  }, [scrollRef]);

  // 轮次增减（尤其流式追加新提问）后重算显示条件与 offset，并把激活项夹在合法范围。
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    setVisible(shouldShowTimeline({
      roundCount: rounds.length,
      hasScrollbar: hasVerticalScrollbar(scrollEl),
      containerWidth: scrollEl.clientWidth,
    }));
    offsetsRef.current = measureOffsets(scrollEl, rounds);
    setActiveIndex(current => Math.min(Math.max(current, 0), Math.max(0, rounds.length - 1)));
    // 新提问追加且当前没有点击锁定时，让它成为激活项（保持最新轮次高亮）
    if (jumpLockRef.current === null && rounds.length > 0 && activeRef.current >= rounds.length - 1) {
      setActiveIndex(rounds.length - 1);
    }
  }, [rounds, scrollRef]);

  // 让激活刻度落进轨道可视区；首帧与每次展开也各调一次。
  // 收起/展开行高不同（16 / 30），按当前实际行高计算，避免切换后激活项错位。
  const syncTrackScroll = useCallback((index: number, rowHeight: number) => {
    const track = trackRef.current;
    if (!track) return;
    const next = resolveTrackScrollTop({
      activeIndex: index,
      rowHeight,
      trackClientHeight: track.clientHeight,
      currentScrollTop: track.scrollTop,
      rowCount: roundsRef.current.length,
    });
    if (Math.abs(next - track.scrollTop) > 0.5) track.scrollTop = next;
  }, []);

  useEffect(() => {
    syncTrackScroll(activeIndex, expanded ? TIMELINE_ROW_HEIGHT : TIMELINE_ROW_HEIGHT_COLLAPSED);
  }, [activeIndex, expanded, syncTrackScroll]);

  // 双向滚动联动：手动滚动主对话区时实时更新激活刻度。
  // 点击跳转期间由 jumpLockRef 锁住，避免平滑滚动经过的中间轮次抢高亮。
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    let frame = 0;
    const onScroll = () => {
      if (jumpLockRef.current !== null) return;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        offsetsRef.current = measureOffsets(scrollEl, roundsRef.current);
        const next = resolveActiveRound(offsetsRef.current, scrollEl.scrollTop, scrollEl.clientHeight);
        if (next >= 0 && next !== activeRef.current) setActiveIndex(next);
      });
    };
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollRef]);

  // 清理所有定时器
  useEffect(() => () => {
    if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current);
    if (jumpSettleRef.current !== null) window.clearTimeout(jumpSettleRef.current);
  }, []);

  const handleEnter = useCallback(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
    setExpanded(true);
  }, []);

  const handleLeave = useCallback(() => {
    if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current);
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null;
      setExpanded(false);
      setHoveredIndex(null);
    }, TIMELINE_COLLAPSE_DELAY);
  }, []);

  // 点击某条提问或刻度线：锁住激活项 → 请求跳转 → 滚动完成后解锁并按真实位置校正。
  const handleJump = useCallback((index: number) => {
    const round = roundsRef.current[index];
    const scrollEl = scrollRef.current;
    if (!round || !scrollEl) return;

    jumpLockRef.current = index;
    setActiveIndex(index);

    const settle = () => {
      if (jumpLockRef.current === null) return;
      jumpLockRef.current = null;
      if (jumpSettleRef.current !== null) {
        window.clearTimeout(jumpSettleRef.current);
        jumpSettleRef.current = null;
      }
      // 跳转落定后按真实滚动位置校正激活项
      offsetsRef.current = measureOffsets(scrollEl, roundsRef.current);
      const next = resolveActiveRound(offsetsRef.current, scrollEl.scrollTop, scrollEl.clientHeight);
      if (next >= 0) setActiveIndex(next);
    };

    // 自定义 rAF 滚动不触发 scrollend：收口统一由 ChatView 的动画完成回调驱动。
    onJump(round.messageIndex, settle);
    // onDone 因异常未回调时的兜底，避免激活态被永久锁住。
    if (jumpSettleRef.current !== null) window.clearTimeout(jumpSettleRef.current);
    jumpSettleRef.current = window.setTimeout(settle, JUMP_SETTLE_FALLBACK_MS);
  }, [onJump, scrollRef]);

  if (!visible || rounds.length === 0) return null;

  const rowHeight = expanded ? TIMELINE_ROW_HEIGHT : TIMELINE_ROW_HEIGHT_COLLAPSED;

  return (
    <nav
      data-chat-timeline-nav
      aria-label="会话追溯"
      // Figma 10385:58327：组件实例右缘距画布右缘 16px（x=1176 + 宽 248 = 1424，画布 1440）
      className="pointer-events-none absolute right-[16px] top-1/2 z-20 -translate-y-1/2"
    >
      <style>{TIMELINE_TOKENS}</style>
      <div
        data-expanded={expanded}
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
        className="pointer-events-auto relative"
        style={{ width: expanded ? "248px" : "24px" }}
      >
        {/* 浮层卡片背景（Figma：248×hug / 12px 圆角 / 1px #F2F2F2 / shadowS）。
            右缘与容器对齐，容器由 24px 向左展开到 248px，故卡片只需淡入 + 微滑。 */}
        <div
          aria-hidden
          className={`ctn-animated pointer-events-none absolute inset-0 origin-right rounded-[var(--bc-radius-r4)] border border-[var(--ctn-border)] bg-[var(--ctn-surface)] shadow-[0_0_12px_0_rgba(0,0,0,0.08)] transition-[opacity,transform] ease-out ${expanded ? "translate-x-0 opacity-100" : "translate-x-[8px] opacity-0"}`}
          style={{ transitionDuration: `${TIMELINE_EXPAND_DURATION}ms` }}
        />

        {/* 单一滚动轨道。展开=padding 8px（卡片内边距，Figma 卡片内容区 232）；收起=无 padding。
            行 = [提问文本 | gap 8px | 刻度]，逐行水平对齐且只有一处纵向滚动条。 */}
        <div
          ref={trackRef}
          className={`ctn-animated relative flex flex-col overflow-y-auto overflow-x-hidden transition-[padding] ease-out ${expanded ? "px-[var(--bc-space-s2)] py-[var(--bc-space-s2)]" : "p-[var(--bc-space-none)]"}`}
          style={{ maxHeight: `${TIMELINE_MAX_HEIGHT_VH}vh`, transitionDuration: `${TIMELINE_EXPAND_DURATION}ms` }}
        >
          {rounds.map((round, index) => {
            const isActive = index === activeIndex;
            const isHovered = index === hoveredIndex;
            return (
              <button
                key={round.messageIndex}
                type="button"
                data-active={isActive}
                data-hovered={isHovered}
                aria-label={`跳转到第 ${index + 1} 轮提问：${questionLabel(round.label)}`}
                aria-current={isActive ? "step" : undefined}
                title={round.label}
                onClick={() => handleJump(index)}
                onMouseEnter={() => setHoveredIndex(index)}
                onMouseLeave={() => setHoveredIndex(null)}
                className={`ctn-animated group relative flex w-full shrink-0 items-center justify-end gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] transition-[height,padding,background-color] ${isHovered && expanded ? "bg-[var(--ctn-row-hover)]" : "bg-transparent"} ${expanded ? "px-[var(--bc-space-s2)]" : "px-[var(--bc-space-none)]"}`}
                style={{ height: `${rowHeight}px`, transitionDuration: `${TIMELINE_EXPAND_DURATION}ms` }}
              >
                {/* 提问文本（Text Regular/T2 14/22，0.38；激活 T2 Medium/0.88）。
                    Figma：文字节点 horizontal=fill + textAlign=LEFT → 占满行内剩余宽度、短文本靠左，
                    不是 shrink-to-fit 贴刻度。收起时 width 归零隐藏，展开时 flex-1 撑满并单行省略。 */}
                <span
                  className={`ctn-animated min-w-0 overflow-hidden whitespace-nowrap text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.001em] text-ellipsis transition-[opacity,color,font-weight] ease-out ${expanded ? "flex-1 translate-x-0 opacity-100" : "w-0 flex-none -translate-x-[8px] opacity-0"} ${isActive ? "font-medium text-[var(--ctn-text-active)]" : "font-normal text-[var(--ctn-text)]"}`}
                  style={{ transitionDuration: `${TIMELINE_EXPAND_DURATION}ms` }}
                >
                  {round.label}
                </span>
                {/* 刻度线（Figma：默认 8px / #C5C5C5，激活 12px / #5E5E5E，2px 粗，贴行内容区右端）。
                    收起态整行 24px 即热区；展开态刻度仍贴右，与卡片右内边距对齐。 */}
                <span
                  aria-hidden
                  className={`ctn-animated block h-[2px] shrink-0 transition-[width,background-color] ease-out ${isActive ? "w-[12px] bg-[var(--ctn-tick-active)]" : "w-[8px] bg-[var(--ctn-tick)]"}`}
                  style={{ transitionDuration: `${TIMELINE_EXPAND_DURATION}ms` }}
                />
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}

export { ChatTimelineNavigator };
export type { ChatTimelineNavigatorProps };
