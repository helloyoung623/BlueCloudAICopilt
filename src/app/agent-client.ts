import { parseSseBuffer } from "./chat/agent-events.ts";
import { clearDemoModelAccess, currentDemoModelRequest, ensureDemoModelRequest } from "./model-store.ts";

export type ChatTurn = { role: "user" | "assistant"; content: string };

// 一条回答引用的真实来源（工具返回）。目前只用 title 做展示，保留其余字段便于将来扩展来源详情。
export type AgentSource = { title?: string; url?: string; kind?: string; [key: string]: unknown };

// 一条执行意图：type 只用来选图标（绝不显示文字），text 是用户直接看到的自带动词短句。
export type AgentIntent = { type: string; text: string; status?: "done" | "running" };

export type AgentEvent =
  | { type: "run.start"; data: { runId?: number | null } }
  // 服务端按用户原话判出的意图（工作台 / PPT / 自动化 / 调研），run.start 之后立刻下发
  | { type: "intent.mode"; data: { mode: "workbench" | "ppt" | "automation" | "research" | "chat"; reason?: string } }
  // 本轮首选模型与降级情况：仅用于类型定义和排查，前端不展示模型名。
  | { type: "model.selected"; data: { model: "zhipu" | "deepseek"; tier: "fast" | "strong"; reason: string } }
  | { type: "model.fallback"; data: { from: string; to: string; reason: string } }
  | { type: "tool.phase"; data: { stage: "start" | "end"; steps?: { label: string; icon: string }[] } }
  | { type: "plan.summary"; data: { text: string; title?: string; round?: number; intents?: AgentIntent[]; slots?: number[]; actions?: { label: string; icon: string; running?: string }[] } }
  | { type: "step.end"; data: { index: number; label?: string } }
  | { type: "tool.call"; data: { callId: string; name: string; label: string; icon: string; running: string; round?: number; args: Record<string, unknown> } }
  | { type: "tool.result"; data: { callId: string; name: string; label: string; ok: boolean; round?: number; output: unknown } }
  // 结果自检：正文发出前服务端先跟本轮工具记录对账，不通过就重写一次
  | { type: "verify.start"; data: { attempt: number; label: string } }
  | { type: "verify.retry"; data: { attempt: number; label: string; note?: string } }
  | { type: "verify.result"; data: { ok: boolean; retried?: boolean; note?: string } }
  | { type: "answer.start"; data: Record<string, never> }
  | { type: "message.delta"; data: { text: string } }
  // 调研报告文件：正文之前下发，字节已经随事件带下来（base64），前端落到本机后再挂卡片。
  | { type: "report.file"; data: { id: string; name: string; format: "docx" | "pdf" | "md"; mime: string; size: number; base64: string; demo?: boolean } }
  | { type: "answer.end"; data: Record<string, never> }
  | { type: "run.end"; data: { text?: string; plainText?: string; usage?: unknown; sources?: AgentSource[]; followUps?: string[] } }
  | { type: "run.error"; data: { code?: string | number; message?: string } }
  | { type: string; data: Record<string, unknown> };

export type StreamChatOptions = {
  messages: ChatTurn[];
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
  onEvent: (event: AgentEvent) => void;
};

export async function streamChat({ messages, runId, signal, model, modelToken, demoMode, automationRun, automationSeed, workbench, onEvent }: StreamChatOptions): Promise<void> {
  const send = async (token?: string) => {
    try {
      return await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages,
          runId,
          ...(model ? { model } : {}),
          ...(token ? { modelToken: token } : {}),
          ...(automationRun ? { automationRun: true } : {}),
          ...(automationSeed ? { automationSeed } : {}),
          ...(workbench ? { workbench: true } : {}),
        }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof TypeError || (error instanceof DOMException && error.name === "NetworkError")) {
        throw Object.assign(new Error("无法连接服务，本次请求未完成，请检查网络或稍后重试。"), { cause: error });
      }
      throw error;
    }
  };
  let response = await send(modelToken);
  if (demoMode && response.status === 403 && !signal.aborted) {
    if (currentDemoModelRequest()?.token === modelToken) clearDemoModelAccess();
    const refreshed = await ensureDemoModelRequest({ signal });
    if (refreshed && !signal.aborted) response = await send(refreshed.token);
  }

  if (!response.ok) {
    const detail = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(detail.error ?? `服务返回 ${response.status}`);
  }
  if (!response.body) throw new Error("浏览器不支持流式响应");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawAnswerEnd = false;

  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (signal.aborted) throw error;
        throw Object.assign(new Error("响应连接中断，本次任务未完成；服务可能超时或网络已断开，请稍后重试。"), { cause: error });
      }
      if (chunk.done) {
        // 正文已完成但推荐追问未到时，保留既有的 body-only 收尾。
        if (sawAnswerEnd) return;
        throw new Error("响应连接中断，本次任务未完成；未收到服务端的完成确认，请稍后重试。");
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      const parsed = parseSseBuffer(buffer);
      buffer = parsed.rest;
      for (const event of parsed.events) {
        if (event.type === "answer.end") sawAnswerEnd = true;
        onEvent(event as AgentEvent);
        if (event.type === "run.end" || event.type === "run.error") return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
