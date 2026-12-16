// 演示种子的发送时间：从「2026-12-18 09:19」起、每条消息间隔 1 分钟。
// 真实历史以各自的 at 为准；这里只是让演示数据打开就能在操作栏看到时间，而不是一片空白。
// 用固定的 UTC 分量而不是 Date.now()：种子必须可复现，单测才不会随运行日期飘。
export const DEMO_MESSAGE_BASE_AT = Date.UTC(2026, 11, 18, 1, 19);

export function demoMessageAt(step = 0): number {
  return DEMO_MESSAGE_BASE_AT + Math.max(0, step) * 60_000;
}

type WithMessages = { messages: Array<{ role: string; at?: number }> };

// 只有用户消息与 AI 回复的操作栏显示时间；执行过程等中间消息不补、不占位。
const hasTime = (role: string) => role === "user" || role === "ai";

/**
 * 给早于「发送时间」落盘的演示数据补上时间。
 *
 * 演示种子只在首次加载注入一次，之后一律以落盘结果为准 —— 所以在加了这个字段之前
 * 打开过的浏览器，仓库里的老消息都没有 at，操作栏会一直是空的。这里只补缺的 at，
 * 不动正文、不动用户改过的内容；真实模式不调用，老的真实历史仍然不显示时间。
 * 用户消息与 AI 回复都补：Figma 160:191757 的 MessageActions 在来源右侧也带回答时间。
 */
export function withDemoSendTimes<T extends WithMessages>(items: T[]): T[] {
  return items.map(item => {
    if (!item.messages?.some(message => hasTime(message.role) && message.at === undefined)) return item;
    return {
      ...item,
      messages: item.messages.map((message, index) =>
        hasTime(message.role) && message.at === undefined ? { ...message, at: demoMessageAt(index) } : message,
      ),
    };
  });
}

