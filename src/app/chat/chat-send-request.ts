import type { MutableRefObject } from "react";
import { streamChat } from "../agent-client";
import type { ChatAttachment } from "../components/attachment-tray";
import type { useLocale } from "../i18n";
import { downloadCloudProjectFile } from "../projects/cloud-project-files";
import type { ProjectItem } from "../projects/types";
import { startAgentStream, type StartAgentStreamOptions, type AgentStreamCallbacks } from "./agent-stream";
import { currentCloudSession } from "./cloud-conversations";
import type { ConversationStore } from "./conversation-store";
import { collectMaterials } from "./materials.ts";
import { readOnlyChat, type sendOperation } from "./send-operation.ts";
import type { Message } from "./types";

type RequestSnapshotInput = {
  isRetry: boolean;
  retryBase: Message[];
  retryFrom: number | undefined;
  ownerMessages: Message[];
  text: string;
  live: ReturnType<ConversationStore["getState"]>;
  convId: number;
  projectsRef: Readonly<MutableRefObject<ProjectItem[]>>;
};

export function buildChatRequestSnapshot({
  isRetry, retryBase, retryFrom, ownerMessages, text, live, convId, projectsRef,
}: RequestSnapshotInput) {
  // 上下文要带上这一会话里已经说出口的内容。
  // 正文已结束（answer.end 到了）但这一轮还没收尾（run.end 没到）时，这条回答的状态
  // 还是 streaming，可它其实已经说完了 —— 不能因为状态没收尾就把这段 assistant 正文漏掉，
  // 否则下一轮请求里模型看不到自己上一轮的回答。
  // 重试的上下文截止到原提问之前（原提问作为本轮提问重新附在 messages 末尾）。
  const priorSource = isRetry
    ? retryBase.slice(0, retryFrom!)
    : ownerMessages;
  const prior = priorSource
    .filter(m => (m.role === "user" || m.role === "ai") && !(m.streaming && !m.bodyDone) && !m.sendState)
    // 空白的 assistant 轮次不发给服务端：模型会当成自己说过一句空话。
    .filter(m => m.role === "user" || Boolean((m.plainText || m.text).trim()))
    .map(m => ({ role: (m.role === "ai" ? "assistant" : "user") as "user" | "assistant", content: (m.plainText || m.text).slice(0, 8000) }));
  // 文件名与正文均不参与意图路由、工具授权、检索词或历史消息拼接。
  const apiMessages = [...prior, { role: "user" as const, content: text.slice(0, 8000) }];
  const projectId = live.conversations.find(item => item.id === convId)?.projectId;
  const project = projectsRef.current.find(item => item.id === projectId);
  return { apiMessages, projectId, project };
}

type ChatRequestInput = {
  generationRuns: StartAgentStreamOptions["controller"];
  convId: number;
  runId: number;
  apiMessages: StartAgentStreamOptions["messages"];
  modelRequest: { model: "zhipu" | "deepseek"; token: string } | null;
  demoMode: boolean;
  automationRun: boolean;
  launchRequest?: { seed: NonNullable<StartAgentStreamOptions["automationSeed"]> };
  workbenchRun: boolean;
  options?: { continuation?: StartAgentStreamOptions["continuation"] };
  conversationStore: Pick<ConversationStore, "getState">;
  reportExport?: StartAgentStreamOptions["reportExport"];
  sameOwner: () => boolean;
  reportOwner: string | null;
  operation: ReturnType<typeof sendOperation>;
  setOperationConfirmed: (confirmed: boolean) => void;
  projectId: number | undefined;
  project: ProjectItem | undefined;
  projectsRef: Readonly<MutableRefObject<ProjectItem[]>>;
  text: string;
  sentAttachments: ChatAttachment[];
  accountAtSend: string | null;
  t: ReturnType<typeof useLocale>["t"];
  callbacks: AgentStreamCallbacks;
};

// 同步登记 SSE；仅原 stream 回调内保留云端确认、材料读取的两个异步等待。
export function startChatRequest({
  generationRuns, convId, runId, apiMessages, modelRequest, demoMode, automationRun,
  launchRequest, workbenchRun, options, conversationStore, reportExport, sameOwner,
  reportOwner, operation, setOperationConfirmed, projectId, project, projectsRef,
  text, sentAttachments, accountAtSend, t, callbacks,
}: ChatRequestInput): void {
  startAgentStream({
    controller: generationRuns,
    conversationId: convId,
    runId,
    messages: apiMessages,
    model: modelRequest?.model,
    modelToken: modelRequest?.token,
    demoMode,
    automationRun,
    automationSeed: launchRequest?.seed,
    // 本轮是工作台任务：服务端据此摘掉
    // create_automation 并换用工作台系统提示，不能再把「搭建工作台」答成定时任务。
    workbench: workbenchRun,
    continuation: options?.continuation,
    conversationKey: conversationStore.getState().conversations.find(item => item.id === convId)?.conversationKey,
    reportExport,
    // 演示模式也已真实调用模型（只允许智谱），统一走 /api/chat，不再有本地模拟流。
    stream: async request => {
      const current = () => !request.signal.aborted && sameOwner() && generationRuns.isCurrent(convId, runId);
      if (reportOwner) {
        // Google 历史先确认发送标识，避免刷新后只剩下没有归属的任务或导出。
        const session = currentCloudSession();
        const saved = await session?.flush();
        if (!current()) return;
        const operationConfirmed = Boolean(saved && session === currentCloudSession() && session?.hasOperation(convId, operation.operationId));
        setOperationConfirmed(operationConfirmed);
        if (!operationConfirmed) request = readOnlyChat(request);
      }
      if (!current()) return;
      if (!launchRequest && !request.workbench && !request.continuation) {
        const inScope = () => current()
          && conversationStore.getState().conversations.some(item => item.id === convId && item.projectId === projectId)
          && projectsRef.current.find(item => item.id === projectId) === project;
        const materials = await collectMaterials({
          question: text, attachments: sentAttachments, demo: demoMode, owner: accountAtSend,
          project, projectId, signal: request.signal, token: request.modelToken,
          current: inScope, download: downloadCloudProjectFile,
        });
        if (!current()) return;
        if (materials) {
          if (!inScope()) throw new Error(t("模式已切换，请重新发送"));
          request = { ...request, materials, canSendMaterials: inScope, reportExport: undefined };
        }
      }
      return streamChat(request);
    },
    callbacks,
  });
}
