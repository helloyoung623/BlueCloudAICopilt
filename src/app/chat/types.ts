import type { AnswerQuote } from "./answer-quotes.mjs";
import type { PptRequirementSelection, OutlinePage } from "../ppt/types";
import type { AutomationLaunch } from "../automation/launch";
import type { InputToken } from "./input-tokens";
import type { OneDriveFile, OutlookMail } from "../components/result-cards";
import type { ChatAttachment } from "../components/attachment-tray";
import type { TaskArtifact } from "../components/task-artifacts";
import type { AgentSource } from "../agent-client";
import type { AutomationIcon, AutomationCardStatus, ScheduleState } from "../components/automation/types";
import type { PageSpec } from "../workbench/spec";

import type { ToolKind } from "../components/agent-process";
export type { ToolKind } from "../components/agent-process";

export type ProcessVariant = "requirement" | "outline" | "ppt";

// 演示链路与真 agent 共用的行动说明规范：
//   summary = 「正在…」一句；title = 静态折叠短语；actions = 自带动词的动作行。
export type ProcessPreset = { goal?: string; running: string; summary?: string; title?: string; actions: { label: string; icon: ToolKind }[] };

// 真 agent 的一轮「行动说明 + 执行意图」：每轮工具调用产生一组。
export type DrawingGroup = { title: string; actions: ProcessPreset["actions"]; done: boolean };
export type AgentRound = { drawing?: DrawingGroup[]; round?: number; summary: string; title?: string; actions: ProcessPreset["actions"]; progress: { shown: number; batchStart: number }; slots?: number[] };

// 右侧分栏渲染的工作台结构：服务端 create_workbench 的产出（或从正文反推的等价结构）。
// module.source 是数据来源短标签（连接器 / 项目资料 / 手动录入），没有就不画。
// module.metrics 是服务端已经取到真实数值的指标（行情 / 天气），取不到数值时只有 label。
export type WorkbenchMetric = { label: string; value?: string; note?: string };

// 模块的展示形态：模型在 create_workbench 里自己挑，页面按块画，不再只有「一排灰标签」。
// fields 是没有数据时的兜底（只有字段名），其余四种都要求真实内容。
export type WorkbenchBlock =
  | { type: "fields"; items: string[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "list"; entries: { title: string; meta?: string; status?: "ok" | "warn" | "risk" | "todo" }[] }
  | { type: "progress"; bars: { label: string; value: number }[] }
  | { type: "timeline"; events: { time: string; title: string; detail?: string }[] };

export type WorkbenchModule = {
  title: string;
  items: string[];
  source?: string;
  metrics?: WorkbenchMetric[];
  blocks?: WorkbenchBlock[];
};
export type WorkbenchDoc = { name: string; purpose?: string; modules: WorkbenchModule[] };

export type ApprovalMessage = {
  threadId: string; approvalId: string; label: string; summary: string;
  // verifying：刷新后正在向服务端只读核验；其余终态由核验 / 恢复事件写入。
  // submitted：本条决定已提交，但同批危险工具尚未全部获批、整批还没执行（工具未执行）；
  // 不是待审批（不给按钮），也不是结果未知（不能提示"可能已删除"）。
  status: "verifying" | "pending" | "submitted" | "approved" | "rejected" | "failed" | "expired" | "not_executed" | "unknown" | "consumed" | "in_progress" | "unavailable" | "verify_failed";
  // 服务端核验返回的真实执行结果（consumed / expired 时持久化，刷新后据此区分安全提示）。
  outcome?: "not_executed" | "executed" | "unknown";
  targetName?: string; conversationKey?: string; submitting?: boolean;
  // 浏览器本地删除审批：只允许删除当前浏览器中的单个目标；刷新不核验服务端、不调用恢复接口。
  local?: "conversation" | "project-file";
  demo?: true;
  targetProjectId?: number;
  targetProjectName?: string;
  targetFileId?: string;
  targetConversationId?: number;
  targetCreatedAt?: number;
};
export type IntentQuestion = {
  id: string;
  title: string;
  type: "single" | "multiple" | "text";
  options: string[];
  allowOther: boolean;
};
export type IntentAnswer = { values: string[]; other: string; otherSelected: boolean; text: string; skipped: boolean };
export type IntentContinuation = { token: string; fields?: string[]; source?: string };
export type IntentConfirmation = {
  id: string;
  demo?: true;
  // PPT 需求使用同一待确认/回答记录生命周期，但在专用表单中编辑。
  pptRequirement?: PptRequirementSelection;
  questions: IntentQuestion[];
  answers: Record<string, IntentAnswer>;
  current: number;
  status: "pending" | "completed" | "cancelled";
  // 服务端签发的结构化续接凭证：提交卡片时回传，不再依赖上一条助手消息的文字判断意图。
  continuation?: IntentContinuation;
  /** Server may deliberately omit redundant intro; question text remains in history. */
  intro?: string;
};
// 一轮意图确认的回答记录：引导文案 + 用户回答的完整确认组，按轮次顺序挂在同一条执行过程上。
// 每次确认前的工具记录与该确认一起归档；服务端下一次请求的 round 会重新从 0 开始。
export type IntentAnswerRound = { intro: string; group: IntentConfirmation; precedingRounds?: AgentRound[] };
export type LocalDeletionStage = "identify" | "check" | "waiting" | "needs-target" | "deleted" | "kept" | "simulated" | "failed";

export type ChatInputSend = (
  text?: string,
  attachments?: ChatAttachment[],
  // fromInput：这次发送的文字确实来自输入框。
  // 推荐问题、自动化延迟发送、重试用的都是外部文字，
  // 那时输入框里的草稿一个字都不能动。
  options?: { inputTokens?: InputToken[]; answerQuotes?: AnswerQuote[]; fromInput?: boolean },
) => void;

// Per-turn connection request. Only the demo producer exists until a verified
// provider authorization adapter is available; never infer authorization from local flags.
export type ConnectorRequest = {
  id: string;
  connectorId: string;
  demo: boolean;
  attempt?: number;
  continuationProgress?: number;
  continuationStartedAt?: number;
  status: "pending" | "connecting" | "connected" | "cancelled" | "failed";
};

export type Message = {
  connectorRequest?: ConnectorRequest;
  role: "user" | "ai" | "process" | "result";
  text: string;
  inputTokens?: InputToken[];
  answerQuotes?: AnswerQuote[];
  contextScope?: import("./turn-context.mjs").ContextScope;
  materialTurn?: boolean;
  replyToOperationId?: string;
  contextDetached?: boolean;
  // 同一次发送跨断流和刷新复用；附件仅保留在原消息，避免重复持久化 Blob。
  operationId?: string;
  automationRun?: boolean;
  automationActions?: string[];
  automationReceipts?: Record<string, "applied" | "deleted">;
  automationLaunch?: { seed: AutomationLaunch["seed"]; meta: Omit<AutomationLaunch["meta"], "attachments"> };
  // Stable per user send, retained only to recover the same background export on network retry.
  reportExportKey?: string;
  // Server-confirmed product entry, kept with its actual AI answer.
  reportJobKey?: string;
  // PPT 模拟内部大纲，非用户已确认大纲，不渲染确认卡。
  pptOutline?: OutlinePage[];
  // 标记真实同一轮的本地 PPT 模拟过程（旧历史仍沿用原合并方式）。
  pptRun?: true;
  approval?: ApprovalMessage;
  intentConfirmation?: IntentConfirmation;
  // 意图确认提交后自动发出的回答消息：仍进入请求上下文与历史，但不渲染成用户气泡——
  // 回答折叠在 Agent 执行过程的「用户已回答问题」详情里（失败仅显示状态及重试，不把答案变成新消息）。
  hidden?: boolean;
  // 确认完成后归属到本轮执行过程的意图确认记录与引导文案：作为过程里的步骤展示，
  // 不再单独占一条消息（过程被移除时旧消息自动回退独立展示）。
  // 多轮确认（Agent 收到回答后再次提问）继续沿用同一条过程，按轮次累积在 answeredIntents。
  answeredIntent?: IntentConfirmation;
  intentIntro?: string;
  answeredIntents?: IntentAnswerRound[];
  // 这条执行过程正在等待用户回答的下一轮意图确认 id：等待期间引导文案与等待态都收在过程里，
  // 对应的确认消息不单独渲染；回答后继续沿用这条过程。
  waitingIntentId?: string;
  cancelledIntentId?: string;
  // 前面几轮「已回答但还没收尾」累积的过程耗时，最终收起时与最后一轮耗时相加。
  intentElapsedMs?: number;
  // 用户发送或助手结束回复的毫秒时间戳；缺少时间的历史消息保留占位。
  at?: number;
  html?: string;
  plainText?: string;
  animateRich?: boolean;
  oneDriveFiles?: OneDriveFile[];
  outlookMails?: OutlookMail[];
  attachments?: ChatAttachment[];
  thinking?: boolean;
  waitingApproval?: boolean;
  localDeletionProcess?: { id: string; stage: LocalDeletionStage };
  processStatus?: "failed" | "executed" | "unknown";
  // 这一轮被中断（用户点「暂停生成」）：执行过程显示「已停止生成」，不显示「任务已完成」
  stopped?: boolean;
  variant?: ProcessVariant;
  preset?: ProcessPreset;
  artifacts?: TaskArtifact[];
  automation?: { taskId: string; title: string; cycle: string; description: string; icon: AutomationIcon; iconUrl?: string; status?: AutomationCardStatus; schedule?: ScheduleState; prompt?: string };
  // 工作台构建完成后挂在回答下方的卡片（Figma 10310:68244）：点击重新展开右侧工作台预览。
  // 新消息只存 artifactId（内容独立持久化）；旧消息保留 doc，保证历史记录照常显示。
  workbench?: { name: string; date: string; artifactId?: string; doc?: WorkbenchDoc; spec?: PageSpec; deleted?: boolean };
  automationPending?: boolean;
  followUps?: string[];
  verify?: { ok: boolean; retried?: boolean; note?: string };
  followUpsReady?: boolean;
  sendState?: "failed" | "info";
  instant?: boolean;
  streaming?: boolean;
  bodyDone?: boolean;
  runId?: number;
  streamError?: string;
  progress?: { shown: number; batchStart: number };
  controlledProcess?: boolean;
  summary?: string;
  rounds?: AgentRound[];
  processDurationMs?: number;
  sources?: AgentSource[];
  needsTypewriter?: boolean;
};

// 一条历史会话。消息只在内存里，没有服务端持久化。
export type HistoryItem = {
  id: number;
  conversationKey?: string;
  title: string;
  pinned?: boolean;
  messages: Message[];
  projectId?: number;
  createdAt?: number;
  archived?: boolean;
};
