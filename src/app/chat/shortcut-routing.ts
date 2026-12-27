// 首页推荐问题的路由判定（纯函数，便于单元测试）。
//
// 规则（2026-12-11 用户明确）：
// ・固定示例回复（Outlook / OneDrive 卡片）只属于演示模式；
// ・非演示模式下两个快捷入口必须交给真实 AI（DeepSeek 优先、失败降级智谱），
//   不能命中任何写死的示例答案；
// ・真实邮件 / 自动化执行能力尚未接入，由服务端的能力边界提示如实告知用户。

export const EMAIL_LOOKUP_SHORTCUT = "找出近一周的邮件";
export const EMAIL_LOOKUP_SHORTCUT_EN = "Find emails from the past week";
export const AUTOMATION_SHORTCUT = "创建一个自动化任务，每天早上汇总未读邮件";

export type CardSample = "outlook" | "onedrive" | null;

/** 这两条推荐问题涉及尚未接入的真实能力。 */
export function isCapabilityShortcut(text: string): boolean {
  return text.includes(EMAIL_LOOKUP_SHORTCUT) || text === EMAIL_LOOKUP_SHORTCUT_EN || text.includes(AUTOMATION_SHORTCUT);
}

/**
 * 这一轮是否走写死的示例卡片回答。
 * 演示模式保留示例数据；真实模式一律返回 null，让消息进入 /api/chat 真实模型链路。
 */
export function resolveCardSample(text: string, demoMode: boolean): CardSample {
  if (!demoMode) return null;
  if (text.includes("邮件卡片") || text.includes(EMAIL_LOOKUP_SHORTCUT) || text === EMAIL_LOOKUP_SHORTCUT_EN) return "outlook";
  if (text.includes("文件卡片")) return "onedrive";
  return null;
}
