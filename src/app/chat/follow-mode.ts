import type { Message } from "./types.ts";

// 对话区滚动的三种跟随姿态：
//   anchor —— 钉住「当前这一轮」（最近一条用户提问），它停在视口顶部，
//              之前那轮的回答被整体推到上面；用户每次都像在开一个新对话。
//              本轮回答长过一屏后会让位给 tail：提问滚出视口，正文一直在视野里。
//   tail   —— 用户已经滚到底部在读最新一段，后续内容变高就跟着长。
//   free   —— 用户自己在翻历史，不去抢滚动条。
export type FollowMode = "anchor" | "tail" | "free";

// 离内容底部不超过这个距离就算「贴着底」。
// 80px 是「智能跟随」的判定带：留一点余量，用户只是轻微回滚、还想继续看新内容时
// 不会被判成「在翻历史」而丢掉跟随；超过 80px 就认为他确实在往回看了。
export const FOLLOW_THRESHOLD = 80;
// 锚点上方留出的呼吸位：提问不贴视口顶边。
export const ANCHOR_GAP = 16;
// 离锚点这么近以内，仍算「还停在当前这一轮上」。
export const ANCHOR_TOLERANCE = 8;
// 「用户上滚」的意图有效期：滚轮/触摸/方向键/按下鼠标之后这段时间内 scrollTop 变小，
// 才算用户真的在往上翻。超过这个窗口还变小，只可能是内容变短被浏览器夹紧。
export const USER_SCROLL_INTENT_MS = 800;

// 最近一条用户提问所在的下标，也就是「当前这一轮」的锚点；没有提问时返回 -1。
export function findLastUserIndex(messages: readonly Pick<Message, "role">[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return i;
  }
  return -1;
}

// 滚到了某个位置时，该用哪种跟随姿态。
// anchorDelta = 当前滚动位置 − 锚点目标位置；还没有锚点时为 null。
export function resolveFollowMode(input: { anchorDelta: number | null; distanceToBottom: number }): FollowMode {
  if (input.anchorDelta !== null && Math.abs(input.anchorDelta) <= ANCHOR_TOLERANCE) return "anchor";
  if (input.distanceToBottom <= FOLLOW_THRESHOLD) return "tail";
  return "free";
}
