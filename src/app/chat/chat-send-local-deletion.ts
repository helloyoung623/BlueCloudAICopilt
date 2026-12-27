import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { ChatAttachment } from "../components/attachment-tray";
import { getDemoMode } from "../mode-data.ts";
import type { PptStage } from "../ppt/types";
import type { ProjectItem } from "../projects/types";
import { toast } from "../toast";
import {
  createLocalConversationDeletionApproval, createLocalConversationDeletionApprovalId,
  createLocalProjectFileDeletionApproval, findLocalProjectFileTargets,
  localFileDeletionTargetName, LOCAL_DELETION_CLARIFICATION,
  LOCAL_FILE_DELETION_REFUSAL_MESSAGE, localDeletionResolutionMessage,
  type parseLocalConversationDeletionIntent, type parseLocalDeletionReference,
  resolveLocalDeletionReference, resolveLocalConversationDeletionTarget,
} from "./browser-deletion";
import { freezePreviousMessages } from "./conversation-state";
import type { ConversationStore } from "./conversation-store";
import type { GenerationRunController } from "./generation-runs";
import { finalizeInterruptedMessages, isGenerating } from "./generation-state";
import type { InputDraftScope } from "./input-drafts";
import type { HistoryItem, LocalDeletionStage, Message } from "./types";

type LocalDeletionInput = {
  text: string;
  inputTokens: Message["inputTokens"];
  sentAttachments: ChatAttachment[];
  sendScope: InputDraftScope;
  isRetry: boolean;
  deletionReference: ReturnType<typeof parseLocalDeletionReference>;
  conversationDeletion: ReturnType<typeof parseLocalConversationDeletionIntent>;
  fileDeletion: boolean;
  chargeQuestion: () => boolean;
  conversationStore: Pick<ConversationStore, "getState">;
  projectsRef: Readonly<MutableRefObject<ProjectItem[]>>;
  modeSwitchSeq: Readonly<MutableRefObject<number>>;
  activeProjectId: number | null;
  selectedProjectId: number | null;
  nextHistoryId: MutableRefObject<number>;
  generationRuns: Pick<GenerationRunController, "stateOf" | "stop" | "clearState" | "nextRunId" | "begin" | "schedule">;
  applyToConversation: (id: number, update: (messages: Message[]) => Message[]) => void;
  setHistory: Dispatch<SetStateAction<HistoryItem[]>>;
  setActiveHistoryId: (id: number | null) => void;
  setInput: (next: string, scope?: InputDraftScope) => void;
  clearDraftAttachments: (revokePreviews: boolean, scope?: InputDraftScope) => void;
  setPptGeneration: (enabled: boolean) => void;
  setWorkbenchMode: (mode: boolean) => void;
  setSelectedProjectId: (id: number | null) => void;
  setStage: (stage: PptStage) => void;
  persistLocalApproval: () => void;
};

// 返回 true 表示本地删除路径已处理（包括拒绝与等待审批），调用方不再发模型请求。
export function tryHandleLocalDeletion({
  text, inputTokens, sentAttachments, sendScope, isRetry,
  deletionReference, conversationDeletion, fileDeletion, chargeQuestion,
  conversationStore, projectsRef, modeSwitchSeq, activeProjectId, selectedProjectId,
  nextHistoryId, generationRuns, applyToConversation, setHistory, setActiveHistoryId,
  setInput, clearDraftAttachments, setPptGeneration, setWorkbenchMode,
  setSelectedProjectId, setStage, persistLocalApproval,
}: LocalDeletionInput): boolean {
  // 本地消息（删除审批 / 文件删除拒绝）共用：未阻止上一轮生成时按暂停同一收尾，
  // 避免迟到事件写入本轮本地消息。
  const interruptLocalPreviousRun = (convId: number) => {
    const previousRun = generationRuns.stateOf(convId);
    if (!isGenerating(previousRun)) return;
    generationRuns.stop(convId);
    generationRuns.clearState(convId, previousRun?.runId);
    applyToConversation(convId, prev => finalizeInterruptedMessages(prev, {
      runId: previousRun?.runId,
      interrupted: true,
    }));
    setStage("idle");
  };

  // 在当前浏览器会话里复用当前会话（没有则新建），并清理本轮输入/模式。
  const prepareLocalConversation = (): number => {
    const live = conversationStore.getState();
    const localProjectId = activeProjectId ?? selectedProjectId;
    let convId: number;
    if (live.activeId === null) {
      convId = nextHistoryId.current++;
      setHistory(h => [{
        id: convId,
        title: text.slice(0, 20),
        createdAt: Date.now(),
        messages: [],
        ...(localProjectId !== null ? { projectId: localProjectId } : {}),
      }, ...h]);
      setActiveHistoryId(convId);
    } else {
      convId = live.activeId;
    }
    interruptLocalPreviousRun(convId);
    return convId;
  };

  if (deletionReference || conversationDeletion || fileDeletion) {
    const live = conversationStore.getState();
    if (isRetry) {
      // 重试不重新建立审批，也不把删除交给模型。
      return true;
    }

    if (sentAttachments.length) {
      // 保留未发送的附件与草稿。用户能修改后重新发送。
      toast.error("附件不会作为删除目标。请移除输入框中的附件，再发送要删除的文件或会话完整名称。", { id: "local-delete-attachments" });
      return true;
    }
    if (!chargeQuestion()) return true;
    const priorMessages = live.conversations.find(item => item.id === live.activeId)?.messages ?? [];
    const demo = getDemoMode();
    const modeSequence = modeSwitchSeq.current;
    const convId = prepareLocalConversation();
    const runId = generationRuns.nextRunId();
    const processId = createLocalConversationDeletionApprovalId();
    setInput("", sendScope);
    clearDraftAttachments(false, sendScope);
    setPptGeneration(false);
    setWorkbenchMode(false);
    setSelectedProjectId(null);
    generationRuns.begin(convId, runId);
    const deletionStarted = Date.now();
    const userMessage: Message = { role: "user", text, inputTokens, at: deletionStarted };
    const process: Message = {
      role: "process", text: "", runId, thinking: true,
      localDeletionProcess: { id: processId, stage: "identify" },
    };
    applyToConversation(convId, prev => [...freezePreviousMessages(prev), userMessage, process]);

    // 两段 UI 布局更新对应两次真实本地检查。查到目标才写入审批并暂停当前任务。
    const sameMode = () => modeSwitchSeq.current === modeSequence && getDemoMode() === demo;
    generationRuns.schedule(convId, runId, () => {
      if (!sameMode()) return;
      applyToConversation(convId, prev => prev.map(message => message.localDeletionProcess?.id === processId
        ? { ...message, localDeletionProcess: { id: processId, stage: "check" } } : message));

      generationRuns.schedule(convId, runId, () => {
        if (!sameMode()) return;
        const current = conversationStore.getState();
        let approval: Message["approval"];
        let notice = LOCAL_DELETION_CLARIFICATION;
        if (deletionReference) {
          approval = resolveLocalDeletionReference(deletionReference, current.conversations, projectsRef.current, live.activeId, priorMessages) ?? undefined;
        } else if (conversationDeletion) {
          const resolution = resolveLocalConversationDeletionTarget(current.conversations, conversationDeletion.targetName);
          if (resolution.kind === "resolved") approval = createLocalConversationDeletionApproval(resolution.target);
          else notice = localDeletionResolutionMessage(resolution);
        } else {
          const targets = findLocalProjectFileTargets(projectsRef.current, localFileDeletionTargetName(text));
          const target = targets.length === 1 ? targets[0] : undefined;
          if (target) approval = createLocalProjectFileDeletionApproval(target.project, target.file);
          else notice = targets.length > 1
            ? "找到多个同名的项目来源文件，文件未删除。请先为目标文件使用唯一名称。"
            : LOCAL_FILE_DELETION_REFUSAL_MESSAGE;
        }
        const stage: LocalDeletionStage = approval ? "waiting" : "needs-target";
        const response: Message = {
          role: "ai",
          text: approval ? "" : notice,
          ...(approval ? { approval } : { needsTypewriter: true, at: Date.now() }),
          instant: true,
        };
        // 等待审批时，Agent 已暂停，不再显示生成中的加载或停止按钮。
        generationRuns.clearState(convId, runId);
        applyToConversation(convId, prev => [
          ...prev.map(message => message.localDeletionProcess?.id === processId
            ? { ...message, thinking: false, waitingApproval: Boolean(approval), processDurationMs: Date.now() - deletionStarted,
                localDeletionProcess: { id: approval?.approvalId ?? processId, stage } }
            : message),
          response,
        ]);
        persistLocalApproval();
      }, 340);
    }, 240);
    return true;
  }
  return false;
}
