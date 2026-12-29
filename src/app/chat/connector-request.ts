import type { ConnectorRequest, HistoryItem, Message } from "./types.ts";

export const isConnectorWaiting = (request?: ConnectorRequest) =>
  request?.status === "pending" || request?.status === "connecting" || request?.status === "failed";

export const CONNECTOR_RETURN_TIMEOUT_MS = 15_000;
export const CONNECTOR_DEMO_STEPS = [
  { label: "读取示例邮件内容", icon: "react-read" },
  { label: "分析邮件回复需求", icon: "react-analyze" },
  { label: "撰写邮件回复内容", icon: "react-generate" },
] as const;
export const CONNECTOR_DEMO_REPLY = "演示连接已成功。以下是示例邮件回复，不包含真实邮件内容：感谢您的邮件，我已收到，会尽快确认相关事项并回复您。";

export function createDemoConnectorTask(id: number): HistoryItem {
  return {
    id, title: "连接器模拟连接演示",
    messages: [
      { role: "user", text: "帮我生成邮件回复内容", instant: true },
      {
        role: "process", text: "", instant: true,
        rounds: [{
          summary: "我先查看邮件内容，再帮你起草回复。",
          title: "准备邮件回复",
          actions: [{ label: "检索邮件处理偏好", icon: "memory" }, { label: "确认邮件回复需求", icon: "think" }, { label: "使用邮件回复技能", icon: "skill" }],
          progress: { shown: 3, batchStart: 3 },
        }],
        connectorRequest: { id: `demo-connector-${id}`, connectorId: "m365", demo: true, status: "pending" },
      },
    ],
  };
}

// Demo-only reducer: no provider mutation, no real data access, no duplicate
// continuation, and a late simulated result cannot overwrite a cancellation.
export function transitionDemoConnector(messages: Message[], id: string, next: "connecting" | "connected" | "cancelled" | "failed", expectedAttempt?: number, runId?: number): Message[] {
  const index = messages.findIndex(m => m.role === "process" && m.connectorRequest?.demo && m.connectorRequest.id === id);
  if (index < 0) return messages;
  const request = messages[index].connectorRequest!;
  const allowed = next === "connecting" ? request.status === "pending" || request.status === "failed"
    : next === "cancelled" ? isConnectorWaiting(request) : request.status === "connecting";
  if (!allowed || (expectedAttempt !== undefined && request.attempt !== expectedAttempt)) return messages;
  const result = [...messages];
  result[index] = { ...result[index], connectorRequest: { ...request, status: next, ...(next === "connecting" ? { attempt: (request.attempt ?? 0) + 1 } : {}) } };
  if (next === "connected") result[index] = {
    ...result[index], runId, thinking: true,
    connectorRequest: { ...result[index].connectorRequest!, continuationProgress: 0, continuationStartedAt: Date.now() },
  };
  if (next === "cancelled") {
    result[index] = { ...result[index], thinking: false, processDurationMs: result[index].processDurationMs ?? 0 };
    result.splice(index + 1, 0, {
    role: "ai", text: "没有连接 M365，因此无法读取邮件内容。你可以提供原邮件，我再帮你起草回复。", needsTypewriter: true, at: Date.now(), stopped: true,
    });
  }
  return result;
}

export function advanceDemoConnector(messages: Message[], id: string, attempt: number, step: number, runId?: number): Message[] {
  const index = messages.findIndex(m => m.role === "process" && m.connectorRequest?.demo && m.connectorRequest.id === id);
  if (index < 0) return messages;
  const message = messages[index];
  const request = message.connectorRequest!;
  if (request.status !== "connected" || request.attempt !== attempt || message.runId !== runId || !message.thinking || message.stopped
    || step !== (request.continuationProgress ?? 0) + 1 || step > CONNECTOR_DEMO_STEPS.length) return messages;
  const finished = step === CONNECTOR_DEMO_STEPS.length;
  const result = [...messages];
  result[index] = { ...message, thinking: !finished, ...(finished ? { processDurationMs: (message.processDurationMs ?? 0) + Math.max(0, Date.now() - (request.continuationStartedAt ?? Date.now())) } : {}), connectorRequest: { ...request, continuationProgress: step } };
  if (finished) result.splice(index + 1, 0, {
    role: "ai", text: CONNECTOR_DEMO_REPLY, runId, needsTypewriter: true, bodyDone: true, at: Date.now(),
  });
  return result;
}
