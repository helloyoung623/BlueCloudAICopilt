// 对话时间轴导航条的纯逻辑层：不依赖 DOM / React，供组件与 node:test 共用。
// 所有布局阈值集中在此，组件里不再散落魔数。

export const TIMELINE_MIN_ROUNDS = 3; // 提问轮次 <= 3 隐藏
export const TIMELINE_MIN_WIDTH = 868; // 对话区宽度 < 868 隐藏
export const TIMELINE_HOT_ZONE_WIDTH = 24; // 右侧刻度线热区宽度
export const TIMELINE_COLLAPSE_DELAY = 150; // 离开热区后延迟收起（ms）
export const TIMELINE_EXPAND_DURATION = 150; // 浮层展开动画时长（ms）
export const TIMELINE_JUMP_GAP = 20; // 跳转后距离顶部的间距
export const TIMELINE_SCROLL_DURATION = 240; // 跳转滚动时长（ms）：原生 smooth 随距离可到 500ms+，这里固定且可控
export const TIMELINE_LABEL_MAX_WIDTH = 220; // 浮层提问文本最大宽度

// ease-out cubic：起步快、收尾稳，短距离跳转不拖沓；入参夹在 [0,1]。
export function easeOutCubic(t: number): number {
  const p = Math.min(1, Math.max(0, t));
  return 1 - (1 - p) ** 3;
}
export const TIMELINE_ROW_HEIGHT = 30; // 展开态每行高度：文字 22px + 上下 padding 4px（Figma 10385:58327）
export const TIMELINE_ROW_HEIGHT_COLLAPSED = 16; // 收起态刻度行间距（Figma 10385:58174 gap 16px）
export const TIMELINE_MAX_HEIGHT_VH = 40; // 轨道最大高度
export const TIMELINE_PROBE_RATIO = 0.28; // Scroll Spy 判定线在视口中的高度比例

export type UserRound = { messageIndex: number; label: string };

// 从消息里抽出「用户提问」轮次：只取 role=user 的消息下标与文本。
// 顺序即对话时间正序；过滤空文本，避免出现没有标签的刻度。
// hidden 消息（意图确认后自动发出的回答）不是用户提问，不参与时间轴。
export function collectUserRounds(messages: readonly { role: string; text?: string; hidden?: boolean }[]): UserRound[] {
  const rounds: UserRound[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role !== "user" || msg.hidden) continue;
    const label = questionLabel(msg.text ?? "");
    if (!label) continue;
    rounds.push({ messageIndex: i, label });
  }
  return rounds;
}

// 浮层里单行显示的文本：把换行/连续空白压成单个空格，避免高度撑开破坏行对齐。
export function questionLabel(text: string): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

// 三个条件同时满足才渲染：轮次 > 3、有纵向滚动条、对话区宽度 >= 868。
export function shouldShowTimeline(input: {
  roundCount: number;
  hasScrollbar: boolean;
  containerWidth: number;
}): boolean {
  return (
    input.roundCount > TIMELINE_MIN_ROUNDS &&
    input.hasScrollbar &&
    input.containerWidth >= TIMELINE_MIN_WIDTH
  );
}

// Scroll Spy：offsets 是每条提问相对滚动内容顶部的像素位置。
// 判定线 = scrollTop + 视口高度 * 比例；取最后一个越过判定线的轮次。
// 没有任何提问越过判定线时，激活第一条（保证首屏也有激活态）。
export function resolveActiveRound(offsets: readonly number[], scrollTop: number, clientHeight: number): number {
  if (offsets.length === 0) return -1;
  const probe = scrollTop + clientHeight * TIMELINE_PROBE_RATIO;
  let active = 0;
  for (let i = 0; i < offsets.length; i += 1) {
    if (offsets[i] <= probe) active = i;
    else break;
  }
  return active;
}

// 轨道内部滚动：让激活刻度落在可视区内（不够高就不动），并夹在合法范围内。
// 浮层与刻度共用同一轨道，行高固定，因此滚动后两者仍逐行对齐。
export function resolveTrackScrollTop(input: {
  activeIndex: number;
  rowHeight: number;
  trackClientHeight: number;
  currentScrollTop: number;
  rowCount: number;
}): number {
  const { activeIndex, rowHeight, trackClientHeight, currentScrollTop, rowCount } = input;
  if (activeIndex < 0 || rowCount <= 0) return currentScrollTop;
  const maxScrollTop = Math.max(0, rowCount * rowHeight - trackClientHeight);
  const itemTop = activeIndex * rowHeight;
  const itemBottom = itemTop + rowHeight;
  let next = currentScrollTop;
  if (itemTop < next) next = itemTop;
  else if (itemBottom > next + trackClientHeight) next = itemBottom - trackClientHeight;
  return Math.min(maxScrollTop, Math.max(0, next));
}
