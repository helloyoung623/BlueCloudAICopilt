// 自动化「执行记录」图钉的落点选择：无论记录里存的是哪条消息，都只落到这次执行的
// AI 结果消息，绝不停在发出去的那条提问上，也绝不落到别的运行轮次的结果上。
//
// 纯函数，不依赖 DOM / React，浏览器和 Node 单测都能直接跑。以完整会话模型为准，
// 不用切换过程中尚未完整渲染的 DOM 猜测。
import type { Message } from "./types";
import { runResultPreview } from "../automation/run-preview.ts";

export type RunLocateRow = {
  index: number;
  isUser: boolean;
  isResult: boolean;
  text: string;
};

export type RunLocateTargetOptions = {
  // 记录里存的落点；老数据可能指到用户提问或执行过程，需要往前找到结果消息。
  messageIndex?: number;
  // 记录正文（这次执行结果的单行预览），索引漂移时按它找回正确的那条结果。
  resultText?: string;
  // 任务指令，用于按「发出去的提问」找到它后面那条 AI 回复。
  sentText?: string;
};

// 记录正文是压成单行的预览（列表符号统一成「·」），会话里是渲染后的原文（列表项没有符号）。
// 比对前把空白、列表符号和常见标点去掉，免得「· / ：」这种渲染差异让正文对不上。
const normalize = (text: string): string =>
  text.replace(/<[^>]+>/g, "").replace(/[\s·•:：;；,，.。\-—–…()（）[\]【】"“”'‘’*#`]/g, "");

// 取开头一小段就够定位：同一任务的多次执行正文往往只在前几句不同。
const SNIPPET_LENGTH = 12;

/**
 * 选出图钉应该定位到的消息索引；找不到任何能核对的结果时返回 null（不定位，绝不退回提问）。
 *
 * 判断顺序刻意如此：先信「落点 + 正文对得上」，再信「正文唯一命中」，最后才退回落点本身。
 * 不能一上来就拿落点当答案 —— 索引漂移时它会静静指到别人的结果上（所有图钉跳到同一条消息）。
 */
export function pickRunResultIndex(rows: readonly RunLocateRow[], options: RunLocateTargetOptions): number | null {
  const needle = normalize(options.resultText ?? "").slice(0, SNIPPET_LENGTH);
  const hit = (row: RunLocateRow): boolean => row.isResult
    && (!needle || normalize(row.text).includes(needle));
  const exactPosition = options.messageIndex === undefined
    ? -1
    : rows.findIndex(row => row.index === options.messageIndex);
  const exact = exactPosition >= 0 ? rows[exactPosition] : undefined;

  // 从某行之后的第一条 AI 结果（含该行本身之后）。
  const resultAfter = (position: number): number | null => {
    for (let i = position + 1; i < rows.length; i++) {
      if (rows[i].isUser) return null; // 下一轮提问不是本轮
      if (rows[i].isResult) return rows[i].index;
    }
    return null;
  };

  // 1) 落点就是这次执行的结果，且正文对得上：直接用。
  if (exact && hit(exact)) return exact.index;

  // 旧后台记录常指向这次执行的 user 行。若同轮后续结果正文吻合，
  // 优先选择同轮，不因创建回复/上一次运行有相同摘要而跳回前一轮。
  const sameRound = exact && !exact.isResult ? resultAfter(exactPosition) : null;
  if (sameRound !== null && rows.some(row => row.index === sameRound && hit(row))) return sameRound;
  if (exact && !exact.isResult && sameRound === null) return null;

  // 2) 正文命中一条 AI 结果：就是它；同文多轮时取离落点最近的那条（索引漂移通常只偏几行）。
  const sent = normalize(options.sentText ?? "");
  const candidates = needle ? rows.filter((row,position) => {
    if (!hit(row)) return false;
    // An absent explicit anchor may be a stale cloud snapshot/deletion.
    // Do not use an earlier creation instruction merely containing the task prompt.
    if (!exact && options.messageIndex !== undefined && sent) {
      for (let i=position-1;i>=0;i--) {
        if (rows[i].isUser) return normalize(rows[i].text) === sent;
      }
      return false;
    }
    return true;
  }) : [];
  if (candidates.length === 1) return candidates[0].index;
  if (candidates.length > 1) {
    if (options.messageIndex === undefined) return candidates[candidates.length - 1].index;
    const anchor = options.messageIndex;
    return candidates.reduce((best, row) =>
      Math.abs(row.index - anchor) < Math.abs(best.index - anchor) ? row : best,
    ).index;
  }

  // 3) 落点本身是结果、只是正文被换过（失败说明 / 旧版本）：信任落点，不要再挪到别的轮次。
  if (exact?.isResult) return exact.index;

  // 4) 落点指到提问 / 执行过程：顺延到这一轮的结果。
  if (sameRound !== null) return sameRound;
  if (exact) return null;

  // 5) 老记录正文就是任务指令：找到发出去的那条提问，再取它后面的 AI 回复。
  // 有明确落点但完整会话没有这条记录，且正文也无法核对，
  // 不应误用唯一可见创建轮。没有明确索引的老演示记录才按指令回退。
  if (options.messageIndex !== undefined) return null;
  if (sent) {
    const asked = rows
      .map((row, position) => ({ row, position }))
      .filter(item => item.row.isUser && normalize(item.row.text) === sent)
      // 离落点最近的那一轮优先，全部没有落点时取最后一轮（最新的一次执行）。
      .sort((a, b) => options.messageIndex === undefined
        ? 0
        : Math.abs(a.row.index - options.messageIndex) - Math.abs(b.row.index - options.messageIndex));
    for (const item of asked) {
      const following = resultAfter(item.position);
      if (following !== null) return following;
    }
  }

  // 6) 会话里只有一条结果：没有别的可错，用它。
  const results = rows.filter(row => row.isResult);
  return results.length === 1 ? results[0].index : null;
}

/** Use original message indices, including gaps for hidden/intent/process rows. */
export function locateRunResultMessage(messages: readonly Message[], options: RunLocateTargetOptions): number | null {
  const rows: RunLocateRow[] = messages.flatMap((message,index) => {
    if ((message.hidden && !message.sendState) || message.approval || message.intentConfirmation) return [];
    return [{
      index,
      isUser: message.role === "user",
      isResult: message.role === "ai" && !message.thinking && !message.automation,
      text: message.role === "ai"
        ? runResultPreview(message.plainText ?? message.html ?? message.text)
        : message.text ?? "",
    }];
  });
  return pickRunResultIndex(rows, options);
}

/**
 * Eligibility for a visible run-record pin: a saved per-record anchor in the
 * current account's conversation, with an actual answer in that same round.
 * Never fall back to the automation's creation conversation or an answer
 * found elsewhere by similarity. Legacy user/process anchors remain valid
 * only when their own round has a verifiable answer.
 */
export function resolveRunRecordTarget(
  conversations: readonly import("./types").HistoryItem[],
  record: import("../components/automation/types").RunRecord,
  sentText: string,
): { conversation: import("./types").HistoryItem; resultIndex: number; expected: Message } | null {
  if (record.status === "未执行" || record.conversationId === undefined
    || typeof record.messageIndex !== "number" || !Number.isSafeInteger(record.messageIndex) || record.messageIndex < 0) return null;
  const conversation = conversations.find(item => item.id === record.conversationId);
  const messages = conversation?.messages;
  if (!conversation || !messages) return null;
  const anchor = messages[record.messageIndex];
  if (!anchor || (anchor.hidden && !anchor.sendState) || anchor.approval || anchor.intentConfirmation) return null;
  const isResult = (message: Message) => message.role === "ai" && !message.thinking && !message.automation
    && !message.streaming && !message.hidden && !message.approval && !message.intentConfirmation
    && Boolean(normalize(runResultPreview(message.plainText ?? message.html ?? message.text)));
  let resultIndex = record.messageIndex;
  if (!isResult(anchor)) {
    if (anchor.role !== "user" && anchor.role !== "process") return null;
    resultIndex = -1;
    for (let i = record.messageIndex + 1; i < messages.length; i++) {
      const message = messages[i];
      if (message.role === "user") break;
      if (isResult(message)) { resultIndex = i; break; }
    }
    if (resultIndex < 0) return null;
  }
  const expected = messages[resultIndex];
  const preview = normalize(runResultPreview(expected.plainText ?? expected.html ?? expected.text));
  const recorded = normalize(runResultPreview(record.text));
  // Full stored prefix, not a short search across the conversation. The
  // scheduler caps the stored text at 500 characters.
  if (recorded && preview.startsWith(recorded)) return { conversation, resultIndex, expected };
  // A legacy user anchor sometimes stored the instruction rather than the
  // result. A real terminal failed send may also leave a saved partial answer
  // with a separate failure reason in the record. Both require this exact
  // anchored user turn and an actual completed/non-streaming answer.
  if (anchor.role === "user" && resultIndex > record.messageIndex) {
    const instruction = normalize(anchor.text);
    if (instruction && (instruction === recorded || (
      record.status === "失败" && anchor.sendState === "failed" && instruction === normalize(sentText)
    ))) return { conversation, resultIndex, expected };
  }
  return null;
}
