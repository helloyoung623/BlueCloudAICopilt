import type { HistoryItem, Message } from "./types.ts";

// 静态内置演示预设保留原展示时间，但须先精确匹配到当前版本的样例。
// 只剥离纯展示字段；不凭演示模式、缺少runId、标题相似等推断某条真实历史是模拟数据。
function comparable(message: Message) {
  const { at: _at, instant: _instant, needsTypewriter: _typing, ...content } = message;
  return content;
}

function sameMessage(actual: Message | undefined, sample: Message | undefined) {
  if (!actual || !sample) return false;
  return JSON.stringify(comparable(actual)) === JSON.stringify(comparable(sample));
}

export function withKnownDemoPresetDurations(
  conversations: HistoryItem[],
  samples: ReadonlyArray<Pick<HistoryItem, "id" | "title" | "messages">>,
  dynamicSampleIds = false,
): HistoryItem[] {
  let changed = false;
  const result = conversations.map(conversation => {
    // 邮件和文件独立演示任务首次分配id，但仍要求完整样例三条消息精确匹配。
    const sample = samples.find(item => item.title === conversation.title && (dynamicSampleIds || item.id === conversation.id));
    if (!sample || (dynamicSampleIds && sample.messages.length !== conversation.messages.length)) return conversation;
    let touched = false;
    const messages = conversation.messages.map((message, index) => {
      const fixed = sample.messages[index];
      if (message.role !== "process" || message.processDurationMs != null || !message.preset || message.runId != null
        || !fixed || fixed.role !== "process" || fixed.thinking || !fixed.preset || fixed.runId != null
        || !sameMessage(message, fixed) || !sameMessage(conversation.messages[index - 1], sample.messages[index - 1])
        || !sameMessage(conversation.messages[index + 1], sample.messages[index + 1])) return message;
      touched = true;
      const count = fixed.rounds?.reduce((sum, round) => sum + Math.min(round.progress.shown, round.actions.length), 0) ?? fixed.preset.actions.length;
      return { ...message, processDurationMs: fixed.processDurationMs ?? (3 + count * 2) * 1000 };
    });
    if (!touched) return conversation;
    changed = true;
    return { ...conversation, messages };
  });
  return changed ? result : conversations;
}
