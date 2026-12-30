import { dataTaskExportRequest, dataTaskOperationRequest } from "./data-task-export.mjs";
import type { AnswerQuote } from "./answer-quotes.mjs";
import type { MutableRefObject } from "react";
import { streamChat } from "../agent-client";
import { personalMemoryQuery } from "../../../server/memory-contract.mjs";
import type { ChatAttachment } from "../components/attachment-tray";
import type { useLocale } from "../i18n";
import { downloadCloudProjectFile } from "../projects/cloud-project-files";
import type { ProjectItem } from "../projects/types";
import { startAgentStream, type StartAgentStreamOptions, type AgentStreamCallbacks } from "./agent-stream";
import { currentCloudSession } from "./cloud-conversations";
import type { ConversationStore } from "./conversation-store";
import { collectMaterials } from "./materials.ts";
import { readOnlyChat, type sendOperation } from "./send-operation.ts";
import { historyTurns, packTurns, type ContextScope, type HistoryNote } from "./turn-context.mjs";
import type { Message } from "./types";

type RequestSnapshotInput = {
  isRetry: boolean;
  retryBase: Message[];
  retryFrom: number | undefined;
  ownerMessages: Message[];
  text: string;
  contextScope: ContextScope;
};

export function buildChatRequestSnapshot({
  isRetry, retryBase, retryFrom, ownerMessages, text, contextScope,
}: RequestSnapshotInput) {
  // 上下文要带上这一会话里已经说出口的内容。
  // 正文已结束（answer.end 到了）但这一轮还没收尾（run.end 没到）时，这条回答的状态
  // 还是 streaming，可它其实已经说完了 —— 不能因为状态没收尾就把这段 assistant 正文漏掉，
  // 否则下一轮请求里模型看不到自己上一轮的回答。
  // 重试的上下文截止到原提问之前（原提问作为本轮提问重新附在 messages 末尾）。
  const priorSource = isRetry
    ? retryBase.slice(0, retryFrom!)
    : ownerMessages;
  return packTurns(historyTurns(priorSource, contextScope), text);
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
  contextScope: ContextScope;
  summary?: HistoryNote[];
  answerQuotes?: AnswerQuote[];
  markMaterialTurn: () => void;
  sameScope: () => boolean;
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
  launchRequest, workbenchRun, options, conversationStore, reportExport, sameScope,
  reportOwner, operation, setOperationConfirmed, projectId, project, projectsRef,
  text, sentAttachments, accountAtSend, t, contextScope, summary, answerQuotes, markMaterialTurn, callbacks,
}: ChatRequestInput): void {
  startAgentStream({
    controller: generationRuns,
    scopeCurrent: sameScope,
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
      const current = () => !request.signal.aborted && sameScope() && generationRuns.isCurrent(convId, runId);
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
      if (answerQuotes?.length) request = { ...request, answerQuotes };
      const memoryRequested = !!reportOwner && !request.operationUnconfirmed && projectId === undefined && !demoMode && !automationRun
        && !request.workbench && !request.continuation && !launchRequest && !sentAttachments.length && !answerQuotes?.length && !!personalMemoryQuery(text);
      if (apiMessages.length > 1 || summary || memoryRequested || answerQuotes?.length) {
        request = { ...request, contextCurrent: current, turnContext: { ...contextScope, owner: reportOwner, summary } };
      }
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
          markMaterialTurn();
          // Private materials never enter the durable report queue. A distinct
          // locator carries only the saved operation identity for explicit
          // Markdown output; it is independently checked by the server.
          const dataTaskExport = dataTaskExportRequest({text,owner:reportOwner,demo:demoMode,
            operationUnconfirmed:request.operationUnconfirmed,conversationId:convId,operationId:operation.operationId});
          request = { ...request, materials, canSendMaterials: inScope, reportExport: undefined,
            ...(dataTaskExport ? { dataTaskExport } : {}) };
        }
      }
      if (!launchRequest && !request.workbench && !request.continuation && !automationRun && current()) {
        const structuredData=!!request.materials?.entries.some(item=>"xlsx" in item||/\.csv$/i.test(item.name));
        const dataTaskOperation=dataTaskOperationRequest({text,structuredData,owner:reportOwner,demo:demoMode,
          operationUnconfirmed:request.operationUnconfirmed,conversationId:convId,operationId:operation.operationId});
        if(dataTaskOperation)request={...request,dataTaskOperation,dataTaskScopeCurrent:current};
      }
      if (memoryRequested && !request.materials && current()) request = { ...request, personalMemoryRequest: { conversationId: convId, operationId: operation.operationId } };
      return streamChat(request);
    },
    callbacks,
  });
}
