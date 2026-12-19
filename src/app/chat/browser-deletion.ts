import type { ApprovalMessage, HistoryItem } from "./types.ts";

// 浏览器本地会话删除：意图识别、唯一目标解析与审批目标校验。
// 这一条链路完全限定在当前浏览器：不调用服务端审批/恢复接口，也不删除服务端资源。

export type ConversationDeletionIntent = {
  targetName: string;
};

export type DeletionTarget = {
  id: number;
  title: string;
  createdAt?: number;
};

export type DeletionResolution =
  | { kind: "resolved"; target: DeletionTarget }
  | { kind: "empty" }
  | { kind: "not_found"; query: string }
  | { kind: "ambiguous"; query: string; count: number };

export type LocalDeletionValidation =
  | { ok: true; target: DeletionTarget }
  | { ok: false; reason: "target_missing" | "target_changed" };

const QUOTE_PAIRS: Record<string, string> = {
  "「": "」",
  "『": "』",
  "“": "”",
  "‘": "’",
  '"': '"',
  "'": "'",
};

const INTENT_PATTERN = /^(?:(?:请|麻烦|帮我|帮忙)\s*)*(?:删除|删掉|移除)\s*(?:一个|一下|这个)?\s*(?:会话|对话|任务)\s*(.*)$/su;

function normalizeTargetQuery(value: string): string {
  let out = value.trim().replace(/[。.!！?？~～]+$/u, "").trim();
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && out.length >= 2 && QUOTE_PAIRS[first] === last) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

// 只识别明确的「删除/删掉/移除 + 会话/对话/任务」请求；普通聊天仍走原模型链路。
export function parseLocalConversationDeletionIntent(text: string): ConversationDeletionIntent | null {
  const matched = text.trim().match(INTENT_PATTERN);
  if (!matched) return null;
  const targetName = normalizeTargetQuery(matched[1] ?? "");
  // 「删除会话中的消息/文件」是在聊会话内容，不是删除整个会话，交回原模型链路。
  if (/^(?:中|里|内|的)/u.test(targetName)) return null;
  return { targetName };
}

export function resolveLocalConversationDeletionTarget(
  conversations: readonly HistoryItem[],
  query: string,
): DeletionResolution {
  const needle = normalizeTargetQuery(query);
  if (!needle) return { kind: "empty" };
  const matches = conversations.filter(item => item.title.trim() === needle);
  if (matches.length === 1) {
    const target = matches[0];
    return {
      kind: "resolved",
      target: {
        id: target.id,
        title: target.title,
        ...(target.createdAt !== undefined ? { createdAt: target.createdAt } : {}),
      },
    };
  }
  if (matches.length > 1) return { kind: "ambiguous", query: needle, count: matches.length };
  return { kind: "not_found", query: needle };
}

export function localDeletionResolutionMessage(resolution: Exclude<DeletionResolution, { kind: "resolved" }>): string {
  if (resolution.kind === "empty") return "目标不明确：请明确要删除的会话名称，例如：删除会话「项目周报」。";
  if (resolution.kind === "ambiguous") {
    return `找到 ${resolution.count} 个标题为「${resolution.query}」的会话，目标不明确，请重新确认会话后再发起删除。`;
  }
  return `当前浏览器中没有找到标题为「${resolution.query}」的会话，请重新确认目标后再发起删除。`;
}

let localApprovalSequence = 0;

export function createLocalConversationDeletionApprovalId(now = Date.now(), random = Math.random): string {
  localApprovalSequence += 1;
  const randomPart = Math.floor(random() * 0x7fffffff).toString(36);
  return `local-conversation-${now.toString(36)}-${localApprovalSequence.toString(36)}-${randomPart}`;
}

// 同步占位：同一 approvalId 只能被处理一次；同一 tick 的双击也不会两次进入删除路径。
export function claimLocalConversationDeletionDecision(locks: Set<string>, approvalId: string): boolean {
  if (!approvalId || locks.has(approvalId)) return false;
  locks.add(approvalId);
  return true;
}

export function createLocalConversationDeletionApproval(
  target: DeletionTarget,
  approvalId = createLocalConversationDeletionApprovalId(),
): ApprovalMessage {
  return {
    // 本地审批不使用服务端 thread；threadId 仅保留既有类型字段，不参与鉴权或查询。
    threadId: "",
    approvalId,
    label: "删除会话",
    summary: `删除当前浏览器中的会话「${target.title}」`,
    status: "pending",
    targetName: target.title,
    local: "conversation",
    targetConversationId: target.id,
    ...(target.createdAt !== undefined ? { targetCreatedAt: target.createdAt } : {}),
  };
}

function toDeletionTarget(item: HistoryItem): DeletionTarget {
  return {
    id: item.id,
    title: item.title,
    ...(item.createdAt !== undefined ? { createdAt: item.createdAt } : {}),
  };
}

// 批准时重新核对目标身份：必须仍是同一会话（id、标题、创建时间均未变化）。
export function validateLocalConversationDeletionTarget(
  conversations: readonly HistoryItem[],
  approval: ApprovalMessage,
): LocalDeletionValidation {
  if (approval.local !== "conversation" || typeof approval.targetConversationId !== "number") {
    return { ok: false, reason: "target_missing" };
  }
  const matches = conversations.filter(item => item.id === approval.targetConversationId);
  if (!matches.length) return { ok: false, reason: "target_missing" };
  const target = matches[0];
  if (
    matches.length !== 1
    || target.title !== approval.targetName
    || target.createdAt !== approval.targetCreatedAt
  ) {
    return { ok: false, reason: "target_changed" };
  }
  return { ok: true, target: toDeletionTarget(target) };
}

export function localDeletionFailureMessage(reason: "target_missing" | "target_changed"): string {
  return reason === "target_missing"
    ? "目标会话已不存在，未执行删除；请重新确认目标后再发起。"
    : "目标会话已变化（名称或身份不一致），未执行删除；请重新确认目标后再发起。";
}
