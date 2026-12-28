// 「定位到消息位置」期间的滚动锁。
//
// 定位（资料库文件、任务产物面板、自动化运行记录）会打开来源会话，然后自己把目标
// 消息/文件卡片滚进视口。聊天视图另有一套自动滚动：切会话时「钉住当前一轮」、
// 本轮回答超过一屏后交给「贴底跟随」、字体/图标加载完还会二次布局再贴一次。
// 它不知道这次滚动来自定位，会按自己的节奏把视图拉回最后一轮提问或会话底部，
// 用户看到的就是「跳过去了，但没停在文件上」。所以定位期间要明确告诉它：别抢。
//
// 锁只是一个时间窗，不跨会话保留任何状态：
// ・时长默认覆盖定位闪烁（2.4s）并保留充足余量，足够撑过字体/图标引起的二次布局。
// ・到期自动失效；用户手动滚动、「回到底部」这类显式操作照常生效，那是用户意图。
// ・定位失败提前返回时必须主动释放，不能把锁留给下一场景。

/** 定位锁时长：保留原 3.6s 滚动保护窗口，覆盖 2.4s 定位闪烁与余量，覆盖加载后的二次布局。 */
export const LOCATE_SCROLL_LOCK_MS = 3600;

let lockedUntil = 0;

/** 开始（或延长）定位锁。多次定位取更晚的到期时间，连点不会让锁提前失效。 */
export function lockLocateScroll(ms: number = LOCATE_SCROLL_LOCK_MS): void {
  const now = Date.now();
  lockedUntil = Math.max(lockedUntil, now + Math.max(0, ms));
}

/** 提前结束定位锁（定位失败、离开视图时调用）。 */
export function releaseLocateScroll(): void {
  lockedUntil = 0;
}

/** 当前是否处于定位锁定期内。 */
export function isLocateScrollLocked(now: number = Date.now()): boolean {
  return now < lockedUntil;
}
