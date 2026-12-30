import { saveCloudProjectsNow } from "../projects/cloud-projects";
import { cloudConversationAccount, saveCloudHistoryNow } from "./cloud-conversations";
import { useRef } from "react";
import { currentModelRequest, ensureDemoModelResult } from "../model-store";
import { toast } from "../toast";
import type { HistoryItem, IntentQuestion, IntentConfirmation, LocalDeletionStage, Message } from "./types";
import { findLastIndex } from "./conversation-state";
import {
  claimLocalConversationDeletionDecision, removeApprovedLocalProjectFile,
  localDeletionFailureMessage, validateLocalConversationDeletionTarget,
} from "./browser-deletion";
import { resumeChat } from "../agent-client";
import type { ProjectItem } from "../projects/types";
import { deleteFileContent } from "../projects/file-content-store";
import { getDemoMode, loadJSON, saveJSON, scopedKey, scopedKeyFor } from "../mode-data.ts";
import type { StoredProjectItem } from "../projects/project-file-persistence.ts";
import type { ConversationStore } from "./conversation-store";
import { APP_PROJECTS_KEY, APP_CONVERSATIONS_KEY, sanitizeConversationsForPersist } from "../mode-snapshot";

export function useApprovalDecisions({
    activeHistoryIdRef, conversationStore, applyToConversation, persistLocalApproval,
    projectsRef, persistProjects, setProjects, performDeleteChatTask, activeHistoryId,
    isDemoMode, modeSwitchSeq, setHistory
}: {
  activeHistoryIdRef: React.RefObject<number | null>;
  conversationStore: ConversationStore;
  applyToConversation: (id: number, update: (messages: Message[]) => Message[]) => void;
  persistLocalApproval: () => void;
  projectsRef: React.MutableRefObject<ProjectItem[]>;
  persistProjects: (demo: boolean, list: ProjectItem[]) => boolean;
  setProjects: React.Dispatch<React.SetStateAction<ProjectItem[]>>;
  performDeleteChatTask: (id: number) => void;
  activeHistoryId: number | null;
  isDemoMode: boolean;
  modeSwitchSeq: React.RefObject<number>;
  setHistory: React.Dispatch<React.SetStateAction<HistoryItem[]>>;
}) {
  // 审批恢复的同步防重：submitting 是 React state（异步），同一 tick 双击时两次读到的都是 false，
  // 会发出两次 /api/chat-resume。用 ref 在发起请求的同一刻同步占位，保证每个 approvalId 只发一次。
  // 发出后不移除（与服务端 processedApprovals 一致）：结果未知时重试可能重复删除，绝不重发。
  const resumeStartedApprovals = useRef(new Set<string>());
  const cloudReal = useRef(Boolean(cloudConversationAccount()));
  // 浏览器本地会话删除的同步防重：审批决定与删除都在当前前端完成，同一 approvalId 只处理一次。
  const localDeletionLocks = useRef(new Set<string>());

  // 浏览器本地删除的决定与执行均在当前模式下完成。
  // 第一版只接受单次批准；拒绝/成功/失效都是当前浏览器内的终态，刷新后不会再次删除。
  const resolveLocalDeletion = async (approval: import("./types").ApprovalMessage, decision: "approve" | "reject") => {
    if (!approval.local || !approval.approvalId) return;
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const live = conversationStore.getState();
    const currentApproval = live.conversations
      .find(item => item.id === convId)
      ?.messages.find(message => message.approval?.approvalId === approval.approvalId)
      ?.approval;
    if (!currentApproval || currentApproval.local !== approval.local || currentApproval.status !== "pending" || currentApproval.submitting) return;
    // 同步锁与服务端恢复的 resumeStartedApprovals 同理：同一 tick 双击也只允许一次决定。
    if (!claimLocalConversationDeletionDecision(localDeletionLocks.current, approval.approvalId)) return;
    const decisionStarted = Date.now();
    const updateApprovalMessage = (text: string, patch: Partial<import("./types").ApprovalMessage>) => {
      const answeredAt = Date.now();
      const stage: LocalDeletionStage = patch.outcome === "executed" ? "deleted" : patch.status === "rejected" ? "kept" : "failed";
      applyToConversation(convId, prev => prev.map(message => {
        if (message.localDeletionProcess?.id === approval.approvalId) {
          return { ...message, thinking: false, waitingApproval: false, processDurationMs: (message.processDurationMs ?? 0) + answeredAt - decisionStarted, localDeletionProcess: { id: approval.approvalId, stage } };
        }
        return message.approval?.approvalId === approval.approvalId
          ? { ...message, text, needsTypewriter: true, at: answeredAt, approval: { ...message.approval, ...patch, submitting: false } }
          : message;
      }));
      persistLocalApproval();
    };
    const targetName = currentApproval.targetName ?? "未知目标";
    const targetKind = currentApproval.local === "project-file" ? "文件" : "会话";
    if (decision === "reject") {
      updateApprovalMessage(`已拒绝删除，${targetKind}「${targetName}」已保留。`, {
        status: "rejected",
        outcome: "not_executed",
      });
      return;
    }
    if (currentApproval.local === "project-file") {
      const result = removeApprovedLocalProjectFile(projectsRef.current, currentApproval);
      if (!result) {
        updateApprovalMessage("目标文件已不存在、已变化或不再唯一，文件未删除。请重新确认。", {
          status: "expired", outcome: "not_executed",
        });
        return;
      }
      const demo = getDemoMode();
      const owner=demo ? null : cloudConversationAccount();
      const saved=!demo && cloudReal.current ? await saveCloudProjectsNow(result.projects) : persistProjects(demo,result.projects);
      if (getDemoMode()!==demo || (owner && cloudConversationAccount()!==owner)) return;
      if (!saved) {
        updateApprovalMessage("项目保存失败，文件未删除。请重新发起删除请求。", {
          status: "failed", outcome: "not_executed",
        });
        return;
      }
      projectsRef.current = result.projects;
      setProjects(result.projects);
      // 先持久化项目列表，再回收 IndexedDB 中没有其他项目引用的内容。
      const otherProjects = loadJSON<StoredProjectItem[]>(scopedKeyFor(!demo, APP_PROJECTS_KEY)) ?? [];
      const referenced = [...result.projects, ...otherProjects].some(project =>
        project.files?.sources.some(file => file.id === result.file.id)
        || project.files?.artifacts.some(file => file.id === result.file.id));
      if (!referenced && (demo || !cloudReal.current)) void deleteFileContent(result.file.id);
      updateApprovalMessage(`已从项目来源删除文件「${result.file.name}」。`, {
        status: "consumed", outcome: "executed",
      });
      return;
    }
    const validation = validateLocalConversationDeletionTarget(live.conversations, currentApproval);
    if (!validation.ok) {
      const text = localDeletionFailureMessage(validation.reason);
      updateApprovalMessage(text, { status: "expired", outcome: "not_executed" });
      toast.error(text);
      return;
    }
    // 先确认删除结果已落盘，立即刷新不会把已删除的会话恢复回来。
    const remaining = live.conversations.filter(item => item.id !== validation.target.id);
    const sanitized = sanitizeConversationsForPersist(remaining);
    if (cloudReal.current && !getDemoMode()) {
      // Remove from the live store first so a concurrent streaming update cannot reinsert
      // this conversation into the save queue. Only report success after a server acknowledgement.
      performDeleteChatTask(validation.target.id);
      if (!(await saveCloudHistoryNow(sanitizeConversationsForPersist(conversationStore.getState().conversations)))) {
        updateApprovalMessage("云端删除结果未确认，请重试同步并核对记录。", {
          status: "unknown", outcome: "unknown",
        });
        return;
      }
    } else {
      if (!saveJSON(scopedKey(APP_CONVERSATIONS_KEY), sanitized)) {
        updateApprovalMessage("浏览器保存失败，会话未删除。请重新发起删除请求。", {
          status: "failed", outcome: "not_executed",
        });
        return;
      }
      performDeleteChatTask(validation.target.id);
    }
    const success = `已删除会话「${validation.target.title}」。`;
    if (validation.target.id === convId) {
      toast.success(success);
      return;
    }
    updateApprovalMessage(success, {
      status: "consumed",
      outcome: "executed",
    });
  };
  const resolveLiveDeletionApproval = async (approval: import("./types").ApprovalMessage, decision: "approve" | "reject", scope: "once" | "conversation") => {
    if (approval.demo) {
      const convId = activeHistoryIdRef.current;
      if (!getDemoMode() || convId === null) return;
      const approved = decision === "approve";
      const answeredAt = Date.now();
      const text = !approved ? "已拒绝删除。仅演示审批结果，文件未删除。"
        : scope === "conversation" ? "已允许此对话中的删除。仅演示审批结果，文件未删除。"
        : "已允许本次删除。仅演示审批结果，文件未删除。";
      applyToConversation(convId, prev => {
        if (!prev.some(message => message.approval?.demo && message.approval.approvalId === approval.approvalId
          && message.approval.status === "pending")) return prev;
        return prev.map(message => {
          if (message.localDeletionProcess?.id === approval.approvalId) {
            // 明确的本地审批演示保留原 5 秒样例预设；真实审批绝不走此分支。
            return { ...message, waitingApproval: false, processDurationMs: message.processDurationMs ?? 5000,
              localDeletionProcess: { id: approval.approvalId, stage: approved ? "simulated" : "kept" } };
          }
          if (message.approval?.demo && message.approval.approvalId === approval.approvalId) {
            return { ...message, text, needsTypewriter: true, at: answeredAt, approval: { ...message.approval, status: approved ? "approved" : "rejected", outcome: "not_executed" } };
          }
          return message;
        });
      });
      persistLocalApproval();
      return;
    }
    if (approval.local) {
      void resolveLocalDeletion(approval, decision);
      return;
    }
    if (activeHistoryId === null || approval.status !== "pending" || approval.submitting) return;
    // 同步占位必须先于任何 await：同一 tick 的双击 / 并发点击都走到这里时，
    // submitting 还是旧值，只有这个 ref 能当场拦住第二次请求。
    if (resumeStartedApprovals.current.has(approval.approvalId)) return;
    resumeStartedApprovals.current.add(approval.approvalId);
    // 错误分类必须保守：只有服务端明确给出 outcome=not_executed 且 retryable=true，
    // 才把同一审批恢复成可重试（并释放上面的同步占位）。缺 outcome / unknown /
    // 已执行 / 不可重试的终态一律继续锁死，绝不因为网络故障猜成"没执行、可重试"。
    const classifyResumeFailure = (expired: boolean, rawOutcome: unknown, rawRetryable: unknown) => {
      const outcome: "not_executed" | "executed" | "unknown" =
        rawOutcome === "not_executed" || rawOutcome === "executed" || rawOutcome === "unknown" ? rawOutcome : "unknown";
      const retryable = !expired && outcome === "not_executed" && rawRetryable === true;
      const status: import("./types").ApprovalMessage["status"] = expired
        ? "expired"
        : outcome === "executed"
          ? "approved"
          : outcome === "unknown"
            ? "unknown"
            : retryable ? "pending" : "not_executed";
      const processStatus: Message["processStatus"] = outcome === "executed" ? "executed" : outcome === "unknown" ? "unknown" : expired || !retryable ? "failed" : undefined;
      return { outcome, retryable, status, processStatus };
    };
    const convId = activeHistoryId;
    // 恢复流没有首轮闭包，沿用审批卡自身的来源，不按最后一条用户消息猜测归属。
    const source = conversationStore.getState().conversations.find(item => item.id === convId)
      ?.messages.find(item => item.approval?.approvalId === approval.approvalId);
    const replyOrigin = { contextScope: source?.contextScope, replyToOperationId: source?.replyToOperationId,
      materialTurn: source?.materialTurn, contextDetached: source?.contextDetached };
    const stillInProject = conversationStore.captureScope(convId);
    const modeAtStart = modeSwitchSeq.current;
    const owner = cloudConversationAccount();
    const sameScope = () => isDemoMode === getDemoMode() && owner === cloudConversationAccount()
      && modeAtStart === modeSwitchSeq.current && stillInProject();
    const demoOutcome = isDemoMode ? await ensureDemoModelResult() : null;
    const request = isDemoMode ? (demoOutcome && "request" in demoOutcome ? demoOutcome.request : null) : currentModelRequest();
    if (!sameScope()) {
      resumeStartedApprovals.current.delete(approval.approvalId);
      return;
    }
    if (!request) {
      // 还没真正发出请求就放弃：释放占位，避免演示模式下一次偶发失败把审批永久锁死。
      resumeStartedApprovals.current.delete(approval.approvalId);
      toast.error(isDemoMode ? "演示模式暂时不可用，请稍后重试" : "模型访问已失效，请重新验证");
      return;
    }
    applyToConversation(convId, prev => prev.map(message => message.approval?.approvalId === approval.approvalId ? { ...message, approval: { ...message.approval, submitting: true } } : message));
    const controller = new AbortController();
    // 只累计执行时间，排除等待用户决定的时间。
    const resumeStarted = Date.now();
    void resumeChat({ threadId: approval.threadId, approvalId: approval.approvalId, decision, scope, model: request.model, modelToken: request.token, signal: controller.signal, onEvent: event => {
      if (!sameScope()) return;
      if (event.type === "run.resume" || event.type === "approval.required" || event.type === "answer.start" || event.type === "message.delta" || event.type === "run.end" || event.type === "run.paused" || event.type === "run.error" || event.type === "tool.result") {
        // 交给与首轮相同的 reducer/事件映射：这里在刷新恢复时不依赖旧闭包，按消息的 runId 回填。
        const data = event.data as Record<string, unknown>;
        if (event.type === "run.resume") {
          applyToConversation(convId, prev => prev.map(message => {
            const current = message.approval;
            return current?.approvalId === String(data.approvalId) ? { ...message, approval: { ...current, submitting: true, ...(typeof data.conversationKey === "string" ? { conversationKey: data.conversationKey } : {}) } } : message;
          }).map(message => {
            const targetRunId = prev.find(item => item.approval?.approvalId === String(data.approvalId))?.runId;
            return message.role === "process" && message.runId === targetRunId ? { ...message, thinking: true, waitingApproval: false, processStatus: undefined } : message;
          }));
          if (typeof data.conversationKey === "string") setHistory(items => items.map(item => item.id === convId ? { ...item, conversationKey: data.conversationKey as string } : item));
        } else if (event.type === "approval.required") {
          applyToConversation(convId, prev => [...prev, { role: "ai", ...replyOrigin, text: "", runId: prev.slice().reverse().find(message => message.runId !== undefined)?.runId, instant: true, approval: { threadId: String(data.threadId), approvalId: String(data.approvalId), label: String(data.label), summary: String(data.summary), targetName: typeof data.targetName === "string" ? data.targetName : undefined, status: "pending", conversationKey: typeof data.conversationKey === "string" ? data.conversationKey : undefined } }]);
        } else if (event.type === "tool.result" && typeof data.approvalId === "string") {
          applyToConversation(convId, prev => {
            // A resumed authorization rejection is a cancellation, not a tool failure.
            // Bind the record to this exact approval's run and never replay it twice.
            const target = prev.find(message => message.approval?.approvalId === data.approvalId);
            const cancelled = data.approvalStatus === "rejected" || data.approvalDecision === "reject";
            const recordCancellation = cancelled && target?.runId != null && target.approval?.status !== "rejected" && !!target.approval?.threadId && !!target.approval.label && !!target.approval.summary;
            return prev.map(message => {
              const current = message.approval;
              if (current && current.approvalId === data.approvalId && current.threadId && current.label && current.summary) {
                return { ...message, approval: { ...current, status: cancelled ? "rejected" : data.approvalStatus === "failed" || data.ok !== true ? "failed" : "approved", submitting: false } };
              }
              if (!recordCancellation || message.role !== "process" || message.runId !== target?.runId) return message;
              const label = typeof data.label === "string" && /已取消|已拒绝/.test(data.label) ? data.label : "已取消授权";
              const action = { label, icon: "react-cancel" as const };
              const rounds = [...(message.rounds ?? [])];
              const roundIndex = typeof data.round === "number" ? rounds.findIndex(item => item.round === data.round) : rounds.length - 1;
              const round = rounds[roundIndex];
              const matchingAction = round?.actions.findIndex(item => item.label === data.label) ?? -1;
              if (round && matchingAction >= 0) {
                rounds[roundIndex] = { ...round, actions: round.actions.map((item, index) => index === matchingAction ? action : item),
                  progress: { shown: Math.max(round.progress.shown, matchingAction + 1), batchStart: Math.max(round.progress.batchStart, matchingAction + 1) } };
              } else {
                if (!rounds.length && message.preset) {
                  const shown = Math.min(message.progress?.shown ?? 0, message.preset.actions.length);
                  if (shown) rounds.push({ summary: message.preset.summary ?? message.summary ?? "", title: message.preset.title,
                    actions: message.preset.actions.slice(0, shown), progress: { shown, batchStart: shown } });
                }
                rounds.push({ summary: "", actions: [action], progress: { shown: 1, batchStart: 1 } });
              }
              return { ...message, rounds };
            });
          });
        } else if (event.type === "run.paused") {
          // 恢复后出现新的 approval.required + run.paused，说明同批还有下一项要审批。
          // 本条决定已提交、但整批工具还没执行：把刚处理的这条从 pending 更新为 submitted，
          // 历史消息显示"决定已提交、等待同批"的内联提示，绝不让它继续像待审批（不给按钮）。
          applyToConversation(convId, prev => {
            const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
            return prev.map(message => message.approval?.approvalId === approval.approvalId
              ? { ...message, approval: { ...message.approval, status: message.approval.status === "pending" ? "submitted" : message.approval.status, submitting: false } }
              : message)
              .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: true, processDurationMs: (message.processDurationMs ?? 0) + Date.now() - resumeStarted, processStatus: undefined } : message);
          });
        } else if (event.type === "run.error") {
          const expired = data.code === "APPROVAL_EXPIRED";
          const { outcome, retryable, status, processStatus } = classifyResumeFailure(expired, data.outcome, data.retryable);
          // 只有明确可重试才释放同步占位；其余终态保持锁死，避免"按钮回来但点了没反应"。
          if (retryable) resumeStartedApprovals.current.delete(approval.approvalId);
          applyToConversation(convId, prev => {
            const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
            return prev.map(message => message.approval?.approvalId === approval.approvalId ? { ...message, approval: { ...message.approval, status, outcome, submitting: false } } : message)
              .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: false, processStatus } : message);
          });
          toast.error(String(data.message ?? "审批恢复失败"));
        } else if (event.type === "answer.start") {
          applyToConversation(convId, prev => [...prev, { role: "ai", ...replyOrigin, text: "", streaming: true, needsTypewriter: true, runId: prev.find(message => message.approval?.approvalId === approval.approvalId)?.runId }]);
        } else if (event.type === "message.delta") {
          applyToConversation(convId, prev => { const i = findLastIndex(prev, message => message.role === "ai" && message.streaming && message.runId === source?.runId); return i < 0 ? prev : prev.map((message, index) => index === i ? { ...message, text: message.text + String(data.text ?? "") } : message); });
        } else if (event.type === "run.end") {
          applyToConversation(convId, prev => {
            const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
            const next = prev.map(message => message.role === "ai" && message.streaming && message.runId === targetRunId ? { ...message, streaming: false, bodyDone: true, followUps: Array.isArray(data.followUps) ? data.followUps as string[] : [], followUpsReady: true, at: Date.now(), instant: true } : message)
              .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: false, processDurationMs: (message.processDurationMs ?? 0) + Date.now() - resumeStarted, processStatus: undefined } : message);
            if (!data.questionRequired) return next;
            const question = data.questionRequired as { id: string; questions: IntentQuestion[]; intro?: string; continuation?: IntentConfirmation["continuation"] };
            const intro = typeof data.text === "string" && data.text.trim() ? data.text : "好的，我先确认几个细节。";
            return [...next, { role: "ai", ...replyOrigin, text: intro, runId: targetRunId, intentConfirmation: { id: question.id, questions: question.questions, answers: {}, current: 0, status: "pending",...(typeof question.intro==="string"?{intro:question.intro}:{}),...(question.continuation?{continuation:question.continuation}:{}) } }];
          });
          if (data.questionRequired) persistLocalApproval();
        }
      }
    }     }).catch(error => {
      if (!sameScope()) return;
      const text = String(error?.message ?? "审批恢复失败");
      const failure = error as Error & { status?: number; code?: string; outcome?: "not_executed" | "executed" | "unknown"; retryable?: boolean };
      const expired = Number(failure.status) === 410 || failure.code === "APPROVAL_EXPIRED";
      const { outcome, retryable, status, processStatus } = classifyResumeFailure(expired, failure.outcome, failure.retryable);
      // HTTP 错误同理：仅明确可重试时解锁；缺 outcome 的 4xx/5xx 一律 unknown 锁死。
      if (retryable) resumeStartedApprovals.current.delete(approval.approvalId);
      applyToConversation(convId, prev => {
        const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
        return prev.map(message => message.approval?.approvalId === approval.approvalId ? { ...message, approval: { ...message.approval, status, outcome, submitting: false } } : message)
          .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: retryable, processStatus } : message);
      });
      toast.error(text);
    });
  };

  return {
    resolveLiveDeletionApproval,
  };
}
