import type { AnswerQuote } from "./chat/answer-quotes.mjs";
import type { ChatMaterials } from "./chat/materials";
import { parseSseBuffer } from "./chat/agent-events.ts";
import { clearDemoModelAccess, currentDemoModelRequest, ensureDemoModelRequest } from "./model-store.ts";
import type { IntentQuestion } from "./chat/types.ts";

export type ChatTurn = { role: "user" | "assistant"; content: string };

// 一条回答引用的真实来源（工具返回）。目前只用 title 做展示，保留其余字段便于将来扩展来源详情。
export type AgentSource = { title?: string; url?: string; kind?: string; [key: string]: unknown };

// 一条执行意图：type 只用来选图标（绝不显示文字），text 是用户直接看到的自带动词短句。
export type AgentIntent = { type: string; text: string; status?: "done" | "running" };

export type AgentEvent =
  | { type: "run.start"; data: { runId?: number | null } }
  | { type: "approval.required"; data: { threadId: string; approvalId: string; tool: string; label: string; summary: string; risk: "dangerous"; targetName?: string; conversationKey?: string } }
  | { type: "run.paused"; data: { threadId: string; approvalId: string } }
  | { type: "run.resume"; data: { threadId: string; approvalId: string; decision: "approve" | "reject"; conversationKey?: string } }
  | { type: "tool.result"; data: { callId: string; name: string; label: string; ok: boolean; round?: number; output: unknown; approvalId?: string; approvalDecision?: "approve" | "reject"; approvalStatus?: "approved" | "rejected" | "failed" } }
  // 服务端按用户原话判出的意图（工作台 / PPT / 自动化 / 调研），run.start 之后立刻下发
  | { type: "intent.mode"; data: { mode: "workbench" | "ppt" | "automation" | "research" | "chat"; reason?: string } }
  // 本轮首选模型与降级情况：仅用于类型定义和排查，前端不展示模型名。
  | { type: "model.selected"; data: { model: "zhipu" | "deepseek"; tier: "fast" | "strong"; reason: string } }
  | { type: "model.fallback"; data: { from: string; to: string; reason: string } }
  | { type: "tool.phase"; data: { stage: "start" | "end"; steps?: { label: string; icon: string }[] } }
  | { type: "plan.summary"; data: { text: string; title?: string; round?: number; intents?: AgentIntent[]; slots?: number[]; actions?: { label: string; icon: string; running?: string }[] } }
  | { type: "step.end"; data: { index: number; label?: string } }
  | { type: "tool.call"; data: { callId: string; name: string; label: string; icon: string; running: string; round?: number; args: Record<string, unknown> } }

  // 结果自检：正文发出前服务端先跟本轮工具记录对账，不通过就重写一次
  | { type: "verify.start"; data: { attempt: number; label: string; summary?: string; title?: string } }
  | { type: "verify.retry"; data: { attempt: number; label: string; summary?: string; title?: string; note?: string } }
  | { type: "verify.check"; data: { reviewed: boolean; label: string } }
  | { type: "verify.result"; data: { ok: boolean; retried?: boolean; note?: string; delivery?: "partial" | "failed" | "unknown" } }
  | { type: "answer.start"; data: Record<string, never> }
  | { type: "message.delta"; data: { text: string } }
  // 调研报告文件：正文之前下发，字节已经随事件带下来（base64），前端落到本机后再挂卡片。
  | { type: "report.file"; data: { id: string; name: string; format: "docx" | "pdf" | "md"; mime: string; size: number; base64: string; demo?: boolean; dataTaskReceipt?: string } }
  | { type: "answer.end"; data: {sources?:AgentSource[];reportJobKey?:string} }
  | { type: "run.end"; data: { text?: string; plainText?: string; usage?: unknown; sources?: AgentSource[]; followUps?: string[]; reportJobKey?:string; reportJobExisting?:boolean; questionRequired?: { id: string; questions: IntentQuestion[]; intro?: string; continuation?: { token: string; fields?: string[]; source?: string } } } }
  | { type: "run.error"; data: { code?: string | number; message?: string; outcome?: "not_executed" | "executed" | "unknown"; retryable?: boolean } }
  | { type: string; data: Record<string, unknown> };

export type StreamChatOptions = {
  messages: ChatTurn[];
  answerQuotes?: AnswerQuote[];
  runId: number;
  signal: AbortSignal;
  // 本轮用哪个模型 + 开关密码换来的凭证（服务端校验不过一律拒答）
  model?: "zhipu" | "deepseek";
  modelToken?: string;
  demoMode?: boolean;
  // 本轮是「已有自动化任务的立即执行」：服务端据此禁止再创建自动化任务。
  automationRun?: boolean;
  // 本轮来自「新建自动化任务」弹窗：条件已填齐，服务端据此补齐 create_automation 的参数。
  automationSeed?: { title?: string; goal: string; cycle?: string; time: string; weekdays: string[]; monthDays: string[] };
  // 本轮是「构建工作台」入口发起的：服务端据此摘掉 create_automation，并改用工作台专用的系统提示，
  // 避免把「帮我搭建一个项目管理工作台」答成「创建定时汇总任务」。
  workbench?: boolean;
  // 意图确认卡片提交时回传的结构化标记（服务端签发 token + 用户的结构化回答）。
  continuation?: { token: string; answers: Record<string, unknown>; skipped?: boolean };
  conversationKey?: string;
  turnContext?: import("./chat/turn-context.mjs").ContextScope & { summary?: import("./chat/turn-context.mjs").HistoryNote[] };
  contextCurrent?: () => boolean;
  personalMemoryRequest?: { conversationId: number; operationId: string };
  materials?: ChatMaterials;
  canSendMaterials?: () => boolean;
  operationUnconfirmed?: boolean;
  reportExport?: { conversationId: number; key: string };
  dataTaskExport?: { conversationId: number; operationId: string };
  dataTaskOperation?: { conversationId: number; operationId: string };
  dataTaskScopeCurrent?: () => boolean;
  onEvent: (event: AgentEvent) => void;
};

async function consumeSseResponse(response: Response, signal: AbortSignal, onEvent: (event: AgentEvent) => void, allowCompletedBodyDisconnect = false): Promise<void> {
  if (!response.ok) {
    const detail = await response.json().catch(() => ({})) as { error?: string; code?: string; outcome?: "not_executed" | "executed" | "unknown"; retryable?: boolean }
    throw Object.assign(new Error(detail.error ?? `服务返回 ${response.status}`), { status: response.status, code: detail.code, outcome: detail.outcome, retryable: detail.retryable })
  }
  if (!response.body) throw new Error("浏览器不支持流式响应")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let sawAnswerEnd = false
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>
      try { chunk = await reader.read() } catch (error) {
        if (signal.aborted) throw error
        // 普通聊天已收到正文完成确认：异常断流与正常 EOF 一样，只缺后续内容。
        // 审批恢复仍保留原有的失败处理，不把未知执行结果视作成功。
        if (allowCompletedBodyDisconnect && sawAnswerEnd) return
        throw Object.assign(new Error("响应连接中断，本次任务未完成；服务可能超时或网络已断开，请稍后重试。"), { cause: error })
      }
      if (chunk.done) {
        if (sawAnswerEnd) return
        throw new Error("响应连接中断，本次任务未完成；未收到服务端的完成确认，请稍后重试。")
      }
      buffer += decoder.decode(chunk.value, { stream: true })
      const parsed = parseSseBuffer(buffer)
      buffer = parsed.rest
      for (const event of parsed.events) {
        if (event.type === "answer.end") sawAnswerEnd = true
        onEvent(event as AgentEvent)
        if (event.type === "run.end" || event.type === "run.error" || event.type === "run.paused") return
      }
    }
  } finally { reader.releaseLock() }
}
export async function streamChat(options: StreamChatOptions): Promise<void> {
  const { messages, runId, signal, model, modelToken, demoMode, automationRun, automationSeed, workbench, continuation, conversationKey, reportExport, onEvent } = options
  const send = async (token?: string) => {
    if ((options.turnContext && !options.contextCurrent?.()) || (options.materials && !options.canSendMaterials?.()) || (options.dataTaskOperation && !options.dataTaskScopeCurrent?.())) throw new DOMException("Aborted", "AbortError");
    try {
      return await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages, runId, ...(options.answerQuotes?.length ? { answerQuotes: options.answerQuotes } : {}), ...(options.turnContext ? { turnContext: options.turnContext } : {}), ...(options.personalMemoryRequest ? { personalMemoryRequest: options.personalMemoryRequest } : {}), ...(options.materials ? { materials: options.materials } : {}), ...(options.materials && options.dataTaskExport && !options.operationUnconfirmed ? { dataTaskExport: options.dataTaskExport } : {}), ...(options.dataTaskOperation && !options.operationUnconfirmed ? { dataTaskOperation: options.dataTaskOperation } : {}), ...(options.operationUnconfirmed ? { operationUnconfirmed: true } : {}), ...(model ? { model } : {}), ...(token ? { modelToken: token } : {}), ...(automationRun ? { automationRun: true } : {}), ...(automationSeed ? { automationSeed } : {}), ...(workbench ? { workbench: true } : {}), ...(continuation ? { continuation } : {}), ...(conversationKey ? { conversationKey } : {}), ...(reportExport ? { reportExport } : {}) }),
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof TypeError || (error instanceof DOMException && error.name === "NetworkError")) throw Object.assign(new Error("无法连接服务，本次请求未完成，请检查网络或稍后重试。"), { cause: error })
      throw error
    }
  }
  let response = await send(modelToken)
  if (demoMode && response.status === 403 && !signal.aborted) {
    if (currentDemoModelRequest()?.token === modelToken) clearDemoModelAccess()
    const refreshed = await ensureDemoModelRequest({ signal })
    if (refreshed && !signal.aborted) response = await send(refreshed.token)
  }
  await consumeSseResponse(response, signal, onEvent, true)
}
export type ApprovalStatusResult = {
  // submitted：本条决定已提交，但同批危险工具尚未全部获批、整批还没执行（工具未执行）。
  status: "pending" | "submitted" | "consumed" | "expired" | "in_progress" | "unavailable" | "invalid";
  approvalId?: string; threadId?: string; targetName?: string; label?: string; summary?: string; conversationKey?: string;
  outcome?: "not_executed" | "executed" | "unknown"; code?: string; error?: string;
};

const APPROVAL_STATUSES = new Set<ApprovalStatusResult["status"]>([
  "pending", "submitted", "consumed", "expired", "in_progress", "unavailable", "invalid",
]);
const APPROVAL_OUTCOMES = new Set<NonNullable<ApprovalStatusResult["outcome"]>>([
  "not_executed", "executed", "unknown",
]);

// 只读核验：刷新后确认服务端是否仍有这条待审批。绝不批准 / 恢复 / 执行工具。
// 网络失败 / 非 2xx / 结构不对 / 审批 id 对不上都必须抛错，让调用方显示"暂时无法确认"，
// 绝不能仅凭响应 JSON 里写着 pending 就恢复可点击按钮（哪怕 HTTP 是 500）。
export async function checkApprovalStatus({ threadId, approvalId, signal }: { threadId: string; approvalId: string; signal?: AbortSignal }): Promise<ApprovalStatusResult> {
  const url = `/api/approval-status?threadId=${encodeURIComponent(threadId)}&approvalId=${encodeURIComponent(approvalId)}`
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw Object.assign(new Error(`审批状态核验失败（HTTP ${response.status}）`), { status: response.status })
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    throw Object.assign(new Error("审批状态核验响应格式错误"), { cause: error })
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("审批状态核验响应格式错误")
  }
  const data = payload as Record<string, unknown>
  if (typeof data.status !== "string" || !APPROVAL_STATUSES.has(data.status as ApprovalStatusResult["status"])) {
    throw new Error("审批状态核验响应包含未知状态")
  }
  const result = data as ApprovalStatusResult
  // 除非法响应外，服务端必须回显原审批身份；pending 更必须严格等于本次请求，
  // 防止并发/串会话响应或错误响应伪造出另一条可点击审批。
  if (result.status !== "invalid") {
    if (result.approvalId !== approvalId || result.threadId !== threadId) {
      throw new Error("审批状态响应与本次核验的审批不匹配")
    }
  }
  if (result.status === "consumed") {
    if (typeof result.outcome !== "string" || !APPROVAL_OUTCOMES.has(result.outcome as NonNullable<ApprovalStatusResult["outcome"]>)) {
      throw new Error("审批已处理状态的执行结果缺失或非法")
    }
  }
  if (result.outcome !== undefined && (typeof result.outcome !== "string" || !APPROVAL_OUTCOMES.has(result.outcome as NonNullable<ApprovalStatusResult["outcome"]>))) {
    throw new Error("审批状态的执行结果字段非法")
  }
  return result
}

export type ResumeChatOptions = {
  threadId: string; approvalId: string; decision: "approve" | "reject"; scope: "once" | "conversation";
  model?: "zhipu" | "deepseek"; modelToken?: string; signal: AbortSignal; onEvent: (event: AgentEvent) => void;
}
export async function resumeChat({ threadId, approvalId, decision, scope, model, modelToken, signal, onEvent }: ResumeChatOptions): Promise<void> {
  const response = await fetch("/api/chat-resume", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ threadId, approvalId, decision, scope, ...(model ? { model } : {}), ...(modelToken ? { modelToken } : {}) }),
    signal,
  })
  await consumeSseResponse(response, signal, onEvent)
}
