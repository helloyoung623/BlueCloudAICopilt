import type { ApprovalMessage, HistoryItem, Message } from "./types.ts";
import type { ProjectFile, ProjectItem } from "../projects/types.ts";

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

// ---------------------------------------------------------------------------
// 文件删除仅处理当前浏览器项目里的来源文件。
// ---------------------------------------------------------------------------

export const LOCAL_FILE_DELETION_REFUSAL_MESSAGE = "没有找到可删除的项目来源文件，文件未删除。请核对文件名，或先将文件上传到项目来源。";

const FILE_NAME_EXTENSION_PATTERN = /\.(?:pdf|docx?|xlsx?|pptx?|txt|csv|md|zip|rar|7z|png|jpe?g|gif|webp|svg|json|mp[34]|mov|wav|html?)(?![a-z0-9])/iu;

// 问法/咨询（怎么删、还能恢复吗、有什么影响）仍走原聊天流程，不在这里拦截。
const FILE_CONSULTATION_PATTERN = /[?？]|(?:怎么|如何|怎样|为什么|为啥|是否|吗|呢|还能|恢复|步骤|教程|影响|注意|需要|多久|可不可以|可以吗|能不能|能否|什么|哪些|报错|失败)/u;

const FILE_DELETE_VERB = "(?:删除|删掉|删了|移除|去掉|清掉)";
const FILE_NOUN = "(?:文件|附件|pdf)";

const FILE_DELETE_DIRECT_PATTERN = new RegExp(
  `^(?:(?:请|麻烦|帮我|帮忙)\\s*)*${FILE_DELETE_VERB}\\s*(?:一下|掉)?\\s*(?:这(?:个|些)?|那(?:个|些)?|该|我的|全部|所有|多(?:个|些)?|一些)?\\s*(.*)$`,
  "isu",
);

const FILE_DELETE_BA_PATTERN = new RegExp(
  `^(?:(?:请|麻烦|帮我|帮忙)\\s*)*(?:把|将)\\s*(.+?)\\s*${FILE_DELETE_VERB}\\s*(?:一下|了|掉|吧)*\\s*[。.!！]*$`,
  "isu",
);

const FILE_TARGET_PREFIX_PATTERN = /^[\s：:，,「『“"'（(]/u;

function looksLikeFilePath(value: string): boolean {
  return FILE_NAME_EXTENSION_PATTERN.test(value);
}

// 直接请求：宾语是文件/附件/PDF，或是带扩展名的文件名/带引号的名称。
// 例：删除文件『项目方案.pdf』、删掉附件“简历.docx”、删除项目方案.pdf。
export function isLocalFileDeletionRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || parseLocalConversationDeletionIntent(trimmed)) return false;
  if (FILE_CONSULTATION_PATTERN.test(trimmed)) return false;

  const direct = trimmed.match(FILE_DELETE_DIRECT_PATTERN);
  if (direct) {
    const rest = (direct[1] ?? "").trim();
    const nounMatched = new RegExp(`^${FILE_NOUN}`, "iu").test(rest);
    if (nounMatched) {
      const afterNoun = rest.replace(new RegExp(`^${FILE_NOUN}`, "iu"), "");
      // 允许「删除文件」或后面跟目标（空白/冒号/引号开头，或直接是带扩展名的文件名）；
      // 「删除文件权限」「删除文件中的消息」等不是删除文件本身，交回普通聊天。
      if (afterNoun === "" || FILE_TARGET_PREFIX_PATTERN.test(afterNoun) || looksLikeFilePath(afterNoun)) {
        return true;
      }
    }
    // 省略「文件」二字、直接点名带扩展名的文件：删除项目方案.pdf。
    if (!nounMatched && looksLikeFilePath(rest)) return true;
  }

  const ba = trimmed.match(FILE_DELETE_BA_PATTERN);
  if (ba) {
    const target = (ba[1] ?? "").trim();
    if (new RegExp(FILE_NOUN, "iu").test(target) || looksLikeFilePath(target)) return true;
  }
  return false;
}

export function localFileDeletionTargetName(text: string): string {
  const trimmed = text.trim();
  if (/(?:全部|所有|多个|多些|一些)\s*(?:文件|附件|PDF)/iu.test(trimmed)) return "";
  const target = trimmed.match(FILE_DELETE_DIRECT_PATTERN)?.[1]
    ?? trimmed.match(FILE_DELETE_BA_PATTERN)?.[1]
    ?? "";
  return normalizeTargetQuery(target.trim().replace(new RegExp(`^${FILE_NOUN}(?=$|[\\s：:「『“"'（(])\\s*[：:]?\\s*`, "iu"), ""));
}

function isLocalSourceFile(file: ProjectFile): boolean {
  return !file.isFolder && !file.cloudSource && !file.webUrl
    && (!file.url || /^(?:data|blob):/iu.test(file.url));
}

export function findLocalProjectFileTargets(projects: readonly ProjectItem[], name: string) {
  if (!name) return [];
  return projects.flatMap(project => project.archived ? [] : (project.files?.sources ?? [])
    .filter(file => isLocalSourceFile(file) && file.name.trim() === name)
    .map(file => ({ project, file })));
}

export function createLocalProjectFileDeletionApproval(project: ProjectItem, file: ProjectFile): ApprovalMessage {
  return {
    threadId: "",
    approvalId: createLocalConversationDeletionApprovalId(),
    label: "删除文件",
    summary: `从项目「${project.name}」的来源删除文件「${file.name}」`,
    status: "pending",
    targetName: file.name,
    local: "project-file",
    targetProjectId: project.id,
    targetProjectName: project.name,
    targetFileId: file.id,
    targetCreatedAt: file.createdAt,
  };
}

export function removeApprovedLocalProjectFile(projects: ProjectItem[], approval: ApprovalMessage) {
  if (approval.local !== "project-file" || !approval.targetFileId || !approval.targetName) return null;
  const matches = findLocalProjectFileTargets(projects, approval.targetName.trim());
  if (matches.length !== 1) return null;
  const [{ project, file }] = matches;
  if (project.id !== approval.targetProjectId || project.name !== approval.targetProjectName
    || file.id !== approval.targetFileId || file.name !== approval.targetName
    || file.createdAt !== approval.targetCreatedAt || !project.files
    || project.files.sources.filter(item => item.id === file.id).length !== 1) return null;
  const files = { ...project.files, sources: project.files.sources.filter(item => item.id !== file.id) };
  return { file, projects: projects.map(item => item === project ? { ...item, files } : item) };
}

export type LocalDeletionReference = "current-conversation" | "recent-file" | "recent-conversation" | "recent";

const REFERENCE_PREFIX = "^(?:(?:请|麻烦|帮我|帮忙)\\s*)*";
const REFERENCE_VERB = "(?:删除|删掉|删了|删|移除|去掉|清掉)";
const REFERENCE_AFTER = "(?:一下|了|掉|吧)*[。！!]*$";
const REFERENCE_DIRECT = new RegExp(
  `${REFERENCE_PREFIX}${REFERENCE_VERB}\\s*(.+?)${REFERENCE_AFTER}`, "u",
);
const REFERENCE_BA = new RegExp(
  `${REFERENCE_PREFIX}(?:把|将)\\s*(.+?)\\s*${REFERENCE_VERB}${REFERENCE_AFTER}`, "u",
);

export function parseLocalDeletionReference(text: string): LocalDeletionReference | null {
  const request = text.trim();
  const subject = (request.match(REFERENCE_BA)?.[1] ?? request.match(REFERENCE_DIRECT)?.[1])?.trim();
  if (!subject) return null;
  if (/^(?:当前|这(?:个|条)|本)(?:会话|对话|任务)$/u.test(subject)) return "current-conversation";
  const recent = subject.match(
    /^(?:刚(?:才|刚)(?:提到|说|说到|聊到)?(?:的)?(?:那(?:个|份|条)|这(?:个|份|条))?|上(?:一|个)(?:个|份|条)?|前面(?:提到)?的?(?:那(?:个|份|条))?|那(?:个|份|条)|这(?:个|份|条))(文件|附件|文档|会话|对话|任务)?$/u,
  );
  if (!recent) return null;
  if (!recent[1]) return "recent";
  return /^(?:会话|对话|任务)$/u.test(recent[1]) ? "recent-conversation" : "recent-file";
}

function getExplicitContextName(text: string): string | null {
  const quoted = [...text.matchAll(/「([^」]+)」|『([^』]+)』|“([^”]+)”|"([^"]+)"/gu)]
    .map(match => normalizeTargetQuery(match.slice(1).find(Boolean) ?? ""))
    .filter(Boolean);
  // 也检查引号之外的文件名，避免从「A.pdf」或 B.pdf 的说法中选中其中一个。
  const unquoted = text.replace(/「[^」]+」|『[^』]+』|“[^”]+”|"[^"]+"/gu, " ");
  const filenames = unquoted.split(/[\s，、；：。！？,!?;:（）()]+/u)
    .map(normalizeTargetQuery)
    .filter(value => FILE_NAME_EXTENSION_PATTERN.test(value) && /\.[a-z0-9]+$/iu.test(value));
  const names = [...new Set([...quoted, ...filenames])];
  if (names.length > 1) return null;
  return names[0] ?? (normalizeTargetQuery(text) || null);
}

export function resolveLocalDeletionReference(
  reference: LocalDeletionReference,
  conversations: readonly HistoryItem[],
  projects: readonly ProjectItem[],
  activeId: number | null,
  priorMessages?: readonly Message[],
): ApprovalMessage | null {
  const current = conversations.find(item => item.id === activeId);
  if (reference === "current-conversation") {
    return current ? createLocalConversationDeletionApproval(toDeletionTarget(current)) : null;
  }
  // 只接受当前会话上一条用户消息里的明确名称；不从模型回复猜测资源。
  const previousUserMessage = (priorMessages ?? current?.messages)?.slice().reverse().find(message => message.role === "user");
  // 同名附件可能是在引用外部文件，不能凭名字把它绑定到项目来源。
  if (!previousUserMessage || previousUserMessage.attachments?.length) return null;
  const name = getExplicitContextName(previousUserMessage.text);
  if (!name) return null;

  const conversation = reference === "recent-file"
    ? { kind: "empty" as const }
    : resolveLocalConversationDeletionTarget(conversations, name);
  const files = reference === "recent-conversation" ? [] : findLocalProjectFileTargets(projects, name);
  if (conversation.kind === "ambiguous" || files.length > 1) return null;
  if (conversation.kind === "resolved") {
    return files.length ? null : createLocalConversationDeletionApproval(conversation.target);
  }
  return files.length === 1 ? createLocalProjectFileDeletionApproval(files[0].project, files[0].file) : null;
}

export const LOCAL_DELETION_CLARIFICATION =
  "还不能确定你想删除哪一项。请告诉我完整名称，例如：删除文件「项目方案.pdf」或删除会话「项目周报」。";

// 只识别明确的「删除/删掉/移除 + 会话/对话/任务」请求；普通聊天仍走原模型链路。
export function parseLocalConversationDeletionIntent(text: string): ConversationDeletionIntent | null {
  const request = text.trim();
  const name = request.match(INTENT_PATTERN)?.[1]
    ?? request.match(REFERENCE_BA)?.[1].match(/^(?:会话|对话|任务)\s*(.*)$/u)?.[1];
  if (name === undefined) return null;
  const targetName = normalizeTargetQuery(name);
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

// 正在核对的轮次不能跨页面恢复；已写入的审批仍可继续。旧版待审批补齐过程行。
export function restoreLocalDeletionProcesses(messages: Message[]): Message[] {
  const processIds = new Set(messages.flatMap(message => message.localDeletionProcess ? [message.localDeletionProcess.id] : []));
  return messages.flatMap(message => {
    if (message.localDeletionProcess && message.thinking) {
      return [{ ...message, thinking: false, stopped: true }];
    }
    const approval = message.approval;
    if (approval?.local && approval.status === "pending" && !processIds.has(approval.approvalId)) {
      processIds.add(approval.approvalId);
      const process: Message = {
        role: "process", text: "", instant: true, thinking: false, waitingApproval: true,
        localDeletionProcess: { id: approval.approvalId, stage: "waiting" },
      };
      return [process, message];
    }
    return [message];
  });
}

export function localDeletionFailureMessage(reason: "target_missing" | "target_changed"): string {
  return reason === "target_missing"
    ? "目标会话已不存在，未执行删除；请重新确认目标后再发起。"
    : "目标会话已变化（名称或身份不一致），未执行删除；请重新确认目标后再发起。";
}
