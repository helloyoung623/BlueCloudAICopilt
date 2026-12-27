import { collectMaterials } from "./materials.ts";
import { downloadCloudProjectFile } from "../projects/cloud-project-files";
import { isCloudWorkbenchDeleted } from "../workbench/cloud-artifact-store";
import {
  RICH_TEXT_SAMPLE_LEAD, RICH_TEXT_SAMPLE_HTML, RICH_TEXT_SAMPLE_PLAIN,
  RICH_TEXT_FOLLOW_UPS, buildQueryProcess, PPT_FOLLOW_UPS, OUTLOOK_SAMPLE,
  OUTLOOK_FOLLOW_UPS, ONE_DRIVE_SAMPLE, ONEDRIVE_FOLLOW_UPS,
} from "./demo-responses";
import type { useWorkbench } from "../workbench/use-workbench";
import { type useChatDrafts, type PendingSentDraft, EMPTY_INPUT_TOKENS, EMPTY_ATTACHMENTS } from "./use-chat-drafts";
import { useRef } from "react";
import { preloadArtifactIcon } from "../components/task-artifacts";
import type { TaskArtifact } from "../components/task-artifacts";
import { clampWorkbenchRatio } from "../components/workbench-resize-handle";
import { useLocale } from "../i18n";
import { currentModelRequest, ensureDemoModelResult } from "../model-store";
import type { ChatAttachment } from "../components/attachment-tray";
import { toast } from "../toast";
import { streamChat, type AgentEvent } from "../agent-client";
import { condenseAutomationTitle } from "../automation-title";
import { resolveCardSample } from "./shortcut-routing.ts";
import { detectIntent } from "../../../server/intent.mjs";
import { summarizeSchedule, resolveAutomationIcon, buildDefaultSchedule, runResultPreview } from "../components/automation/utils";
import type { AutomationTask, ScheduleState } from "../components/automation/types";
import type { HistoryItem, IntentConfirmation, IntentQuestion, LocalDeletionStage, Message, WorkbenchDoc } from "./types";
import { intentRoundsOf } from "./intent-confirmation";
import { findLastIndex, freezePreviousMessages, retryUserMessages } from "./conversation-state";
import {
  createLocalConversationDeletionApproval, createLocalConversationDeletionApprovalId,
  createLocalProjectFileDeletionApproval, findLocalProjectFileTargets,
  localFileDeletionTargetName, isLocalFileDeletionRequest, LOCAL_DELETION_CLARIFICATION,
  LOCAL_FILE_DELETION_REFUSAL_MESSAGE, localDeletionResolutionMessage,
  parseLocalConversationDeletionIntent, parseLocalDeletionReference,
  resolveLocalDeletionReference, resolveLocalConversationDeletionTarget,
} from "./browser-deletion";
import { finalizeBodyOnlyMessages, finalizeInterruptedMessages, isGenerating } from "./generation-state";
import type { useGenerationRuns } from "./use-generation-runs";
import { startAgentStream } from "./agent-stream";
import { automationSlots, insertAutomation, readOnlyChat, sendOperation } from "./send-operation.ts";
import { newReportExport } from "./report-jobs";
import type { PptStage } from "../ppt/types";
import { type AutomationLaunch } from "../automation/launch";
import { applyExecutionEvent } from "./execution-events";
import { inputDraftScopeKey } from "./input-drafts";
import { cloudConversationAccount, currentCloudSession, flushCloudHistory } from "./cloud-conversations";
import { storeReportFile,isCloudReportDeleted } from "./report-file";
import type { ReportFileEvent } from "./report-file";
import type { ProjectItem } from "../projects/types";
import { readWorkbenchDoc } from "../workbench/doc";
import { type ArtifactStore, opsOf } from "../workbench/artifact";
import { createArtifactFromDoc, createArtifactFromSpec } from "../workbench/artifact-bridge";
import { setWorkbenchSource } from "../workbench/workbench-source";
import { useDemoMode } from "../demo-mode";
import { getDemoMode } from "../mode-data.ts";
import { formatDateTime } from "./message-time";
import { readPageSpec } from "../workbench/spec";
import type { PageSpec } from "../workbench/spec";
import type { ConversationStore } from "./conversation-store";

// 工作台卡片：名称取本轮请求（去掉「帮我/请/一个」等口头前缀，过长截断），日期 YYYY.MM.DD
const condenseWorkbenchName = (raw: string): string => {
  const cleaned = raw
    .replace(/^(请|帮我|帮忙|麻烦)?\s*/u, "")
    .replace(/^(搭建|构建|创建|生成|做|搭建一个|构建一个|创建一个)\s*/u, "")
    .replace(/^一个\s*/u, "")
    .trim();
  const name = cleaned || raw.trim();
  return name.length > 20 ? `${name.slice(0, 20)}…` : name;
};
/**
 * 跑批留档用：把这一次生成的原始输出与结构挂到 window 上，
 * 由 puppeteer 脚本一次读走（raw / spec / problems / 来自 SSE 的 errors）。
 * 只存在内存里，不落库、不参与渲染。
 */
function recordPlaygroundRun(data: Record<string, unknown> | undefined, spec: PageSpec) {
  if (typeof window === "undefined") return;
  const bag = ((window as unknown as Record<string, unknown>).__wbRun ?? {}) as Record<string, unknown>;
  const debug = (data?.debug ?? {}) as Record<string, unknown>;
  (window as unknown as Record<string, unknown>).__wbRun = {
    ...bag,
    raw: debug.raw ?? null,
    spec,
    serverErrors: Array.isArray(debug.errors) ? debug.errors : [],
    attempts: typeof debug.attempts === "number" ? debug.attempts : 1,
    receivedAt: Date.now(),
  };
}

// 自动化任务不再由前端关键词拦截：是不是「要创建一个定时任务」由模型自己判断，
// 条件不齐时模型先追问，齐了才调 create_automation 工具。前端只接工具结果落库。
// 下面三条是任务卡片下方固定的延展问题（与「自动化任务」页创建入口保持一致）。
const AUTOMATION_FOLLOW_UPS = [
  "这个任务的执行记录在哪里查看？",
  "把执行时间改成每天 09:00",
  "给这个任务设置一个结束时间",
];

// 工具返回的自动化任务参数（server/tools.mjs 的 buildAutomation）→ 前端任务卡片结构
// icon：服务端拿 AI 给的关键词去 icons.kubai.design 检索到的图标（url 走 /api/icon 代理）
type AgentAutomationOutput = { created: boolean; missing?: string[]; question?: string; automation?: { title: string; goal: string; cycle: string; time: string; weekdays: string[]; monthDays: string[]; icon?: { name: string; url: string; page?: string; matched?: string[] } } };

// 「新建自动化任务」弹窗发起的一轮：seed 给服务端补参数，meta 用来还原任务与卡片。
type LaunchAutomationPayload = {
  seed: { title?: string; goal: string; cycle?: string; time: string; weekdays: string[]; monthDays: string[] };
  meta: AutomationLaunch["meta"];
};

// 把弹窗里的落点设置收敛成任务字段：选了已有任务直接用它的会话 id。
// 「新建一个任务」= 就在创建这条自动化任务的那条会话（本次新建的任务）里执行，
// 由 handleRunAutomationTask 退回 sourceConversationId 兜底；这里不再额外建一条空会话，
// 否则侧栏会多出一条永远没内容的「xxx（自动化）」，点开一片空白。
const automationTargetFields = (
  runTarget: AutomationLaunch["meta"]["runTarget"],
  newSessionEachRun: boolean,
) => {
  if (!runTarget) return {};
  // 「项目」只在勾选新会话时生效；不勾选时落点会话不挂项目。
  const projectFields = runTarget.projectId !== undefined && newSessionEachRun
    ? { projectId: runTarget.projectId }
    : {};
  // 勾选新会话时每次都新开，不需要落点会话。
  if (newSessionEachRun) return projectFields;
  const chosenId = typeof runTarget.conversationId === "number" ? runTarget.conversationId : undefined;
  return {
    ...projectFields,
    ...(chosenId !== undefined ? { targetConversationId: chosenId } : {}),
  };
};

type SendOptions = {
  inputTokens?: Message["inputTokens"];
  fromInput?: boolean;
  automationRun?: boolean;
  retryFrom?: number;
  launch?: LaunchAutomationPayload;
  conversationTitle?: string;
  forceNewConversation?: boolean;
  runningLabel?: string;
  conversationId?: number;
  intentConfirmationId?: string;
  continuation?: { token: string; answers: Record<string, unknown>; skipped?: boolean };
};

type SendContext = {
  drafts: ReturnType<typeof useChatDrafts>;
  workbench: ReturnType<typeof useWorkbench>;
  artifactStore: ArtifactStore;
  conversationStore: ConversationStore;
  generationRuns: ReturnType<typeof useGenerationRuns>["controller"];
  applyToConversation: (id: number, update: (messages: Message[]) => Message[]) => void;
  setHistory: React.Dispatch<React.SetStateAction<HistoryItem[]>>;
  activeHistoryIdRef: React.RefObject<number | null>;
  nextHistoryId: React.MutableRefObject<number>;
  setActiveHistoryId: (id: number | null) => void;
  activeProjectId: number | null;
  selectedProjectId: number | null;
  setSelectedProjectId: (id: number | null) => void;
  setActiveProjectId: (id: number | null) => void;
  projectsRef: React.MutableRefObject<ProjectItem[]>;
  modeSwitchSeq: React.MutableRefObject<number>;
  persistLocalApproval: () => void;
  applyTasks: React.Dispatch<React.SetStateAction<AutomationTask[]>>;
  detailContentRef: React.RefObject<HTMLDivElement | null>;
  workbenchMode: boolean;
  setWorkbenchMode: (mode: boolean) => void;
  pptGeneration: boolean;
  setPptGeneration: (enabled: boolean) => void;
  setStage: (stage: PptStage) => void;
};

export function useChatSend({
    drafts, workbench, artifactStore, conversationStore, generationRuns, applyToConversation,
    setHistory, activeHistoryIdRef, nextHistoryId, setActiveHistoryId, activeProjectId,
    selectedProjectId, setSelectedProjectId, setActiveProjectId, projectsRef,
    modeSwitchSeq, persistLocalApproval, applyTasks, detailContentRef, workbenchMode,
    setWorkbenchMode, pptGeneration, setPptGeneration, setStage,
}: SendContext) {
  const { t } = useLocale();
  const { hasDemoUsage, consumeDemoUsage, usageNotice } = useDemoMode();
  const {
    draftScopeRef, input, setInput, clearDraftAttachments, inputDraftsRef, inputTokenDraftsRef,
    attachmentSlotsRef, pendingSentDraftsRef, releaseSentDraft, moveDraftToScope,
  } = drafts;
  const {
    applyWorkbenchDoc, setWorkbenchRatio, workbenchRatioRef, setWorkbenchPanelOpen,
    setWorkbenchCardSeed, setWorkbenchFailedRun, setWorkbenchPreview, closeWorkbenchPanel,
    applyWorkbenchSpec, refreshRecentArtifacts,
  } = workbench;
  // 模型调 create_automation 成功时，任务先落库、卡片先缓存；
  // 等这条回答的 run.end 落地，再把卡片挂到对应的 AI 消息上（卡片必须在回复下方）。
  const pendingAutomation = useRef(new Map<string, NonNullable<Message["automation"]>>());
  // 「新建自动化任务」弹窗发起的一轮：带上弹窗里填好的结构化条件。
  // seed 传给服务端（模型不用再追问、参数以用户填写为准），meta 留在前端保证任务与卡片跟弹窗一致。
  const launchAutomation = useRef(new Map<string, LaunchAutomationPayload>());
  // 本轮下发且已经确认写进本地仓库的调研报告文件（key = 会话:runId）。
  // 只有事务真的提交成功才记进来：写盘失败一律不挂卡片，绝不出现点不开的产物。
  const readyReportFiles = useRef(new Map<string, TaskArtifact[]>());

  // 标记某会话本轮是否已收到真实工具事件：首个 tool.call 到来时清掉本地占位步骤
  const realToolMode = useRef(new Map<number, boolean>());
  // plan.summary 会预置本轮动作（先展示 loading），tool.call 按顺序认领这些动作，
  // 记下每轮已认领数量，避免同一条动作被追加两次。
  const confirmedByRound = useRef(new Map<string, number>());

  // 演示模式「立即执行」刚插进去的运行记录：正文先占位，等这次回答落地后再换成结果预览。
  // 按会话 id 记待收尾的那一条（同一会话连点两次时后一次覆盖前一次）。
  const pendingRunRecord = useRef(new Map<number, { taskId: string; messageIndex: number; recordId?: string }>());

  // 报告卡片补挂：文件写盘晚于 run.end 时，靠 runId 找回这条回答再挂上去。
  // 找不到（还没落地 / 已被删除 / 这轮被中断）就什么都不做 —— 卡片宁可少挂，也不能挂错消息。
  const attachReportArtifacts = (conversationId: number, forRunId: number, artifacts: TaskArtifact[]) => {
    if (!artifacts.length) return;
    applyToConversation(conversationId, prev => {
      const idx = prev.findIndex(msg => msg.role === "ai" && msg.runId === forRunId);
      if (idx === -1) return prev;
      const existing = prev[idx].artifacts ?? [];
      const added = artifacts.filter(artifact => !existing.some(item => item.id === artifact.id));
      if (!added.length) return prev;
      const next = [...prev];
      next[idx] = { ...next[idx], artifacts: [...existing, ...added] };
      return next;
    });
  };

  const handleSend = async (suggestion?: string, sentAttachments: ChatAttachment[] = [], options?: SendOptions) => {
    // 发送目标与草稿清理都绑定「发起发送时」的落点：
    // 拿演示凭证要等一次网络请求，等待期间用户可能切到别的任务并开始输入。
    // 那时既不能清掉新落点的草稿，也不能把这条消息发到新落点去。
    const sendScope = draftScopeRef.current;
    const sendSnapshot = conversationStore.getState();
    const rawText = suggestion ?? input;
    const text = rawText.trim();
    // 发送时移除开头空白，消息中标签的位置也要相应前移。模型仍只接收正文。
    const leading = rawText.length - rawText.trimStart().length;
    const inputTokens = options?.inputTokens?.map(token => ({
      ...token, start: token.start - leading, end: token.end - leading,
    }));
    if (!text) return;
    if (sentAttachments.some(attachment => attachment.status !== "ready")) return;
    // 重试：沿用原用户消息重新跑任务，不追加新消息，也不碰输入框
    const retryFrom = typeof options?.retryFrom === "number" ? options.retryFrom : undefined;
    const isRetry = retryFrom !== undefined;
    const retryConversation = sendSnapshot.conversations.find(item => item.id === (options?.conversationId ?? sendSnapshot.activeId));
    const isIntentAnswer = Boolean(options?.intentConfirmationId) || (retryFrom !== undefined
      && retryConversation?.messages[retryFrom - 1]?.intentConfirmation?.status === "completed");
    const usesDemoUsage = () => getDemoMode() && !isRetry && !options?.automationRun && !options?.launch;
    const blockedUsageMessage = () => usageNotice === "expired" ? t("套餐已过期") : t("演示用量已用完，刷新页面后可继续提问");
    if (usesDemoUsage() && !hasDemoUsage()) {
      toast.error(blockedUsageMessage());
      return;
    }
    const chargeQuestion = () => {
      if (!usesDemoUsage()) return true;
      if (consumeDemoUsage()) return true;
      toast.error(blockedUsageMessage());
      return false;
    };
    // 明确的删除请求和指代在当前浏览器解析，模型不参与目标选择或执行。
    const manual = !isIntentAnswer && !options?.automationRun && !options?.launch
      && !options?.forceNewConversation && options?.conversationId === undefined;
    const deletionReference = manual ? parseLocalDeletionReference(text) : null;
    const conversationDeletion = manual ? parseLocalConversationDeletionIntent(text) : null;
    const fileDeletion = manual && isLocalFileDeletionRequest(text);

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
        return;
      }

      if (sentAttachments.length) {
        // 保留未发送的附件与草稿。用户能修改后重新发送。
        toast.error("附件不会作为删除目标。请移除输入框中的附件，再发送要删除的文件或会话完整名称。", { id: "local-delete-attachments" });
        return;
      }
      if (!chargeQuestion()) return;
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
      return;
    }
    const workbenchRequest = !isIntentAnswer && !isRetry && workbenchMode ? text : null;
    // 弹窗创建自动化任务时强制开新会话：不能落到用户上一次看的那条任务里
    const forceNew = options?.forceNewConversation === true;
    const targetProjectId = forceNew ? null : (activeProjectId ?? selectedProjectId);
    const shouldGeneratePpt = !isIntentAnswer && !isRetry && (pptGeneration || detectIntent(text).mode === "ppt");
    const runId = generationRuns.nextRunId();
    // 演示入口（模拟失败/模拟提示）、富文本示例、卡片示例都不打真实模型；
    // 其余路径都必须先拿到可用模型 —— 这道拦截放在清空草稿之前，用户输入的内容要原样留在输入框里。
    const sendState: Message["sendState"] = !isIntentAnswer && text.includes("模拟失败") ? "failed" : !isIntentAnswer && text.includes("模拟提示") ? "info" : undefined;
    const isRichSample = !isIntentAnswer && text.includes("富文本示例");
    // 演示模式真实调用智谱：/api/model/demo 换「只允许智谱」的演示凭证（即使浏览器持有完整凭证也不用）；
    // 非演示模式默认 DeepSeek（服务端降级智谱），需已解锁（退出演示模式时验证过）。
    const demoMode = getDemoMode();
    const accountAtSend = cloudConversationAccount();
    const reportOwner = demoMode ? null : accountAtSend;
    const modeSequence = modeSwitchSeq.current;
    const sameOwner = () => modeSequence === modeSwitchSeq.current && demoMode === getDemoMode()
      && accountAtSend === cloudConversationAccount();
    // 快捷入口的示例卡片只在演示模式命中；真实模式这些消息必须走 /api/chat。
    const cardSample = isIntentAnswer ? null : resolveCardSample(text, demoMode);
    // 「立即执行」和普通提问一样真实走模型（演示模式用智谱演示凭证），不发本地模拟流。
    const needsRealModel = !shouldGeneratePpt && !sendState && !isRichSample && !cardSample;
    // 发起发送时草稿槽里是什么，先记一份快照：
    // 等凭证返回时只回收这一份，用户期间新写的字、传的文件、插的 token 都不动。
    // 重试本来就不碰草稿，不用记。
    // 只有「确实来自输入框并且这次真的发出去」的内容才回收：
    // 推荐问题、自动化延迟发送用的都是外部文字，那时输入框里的草稿一个字都不能动。
    const sentScopeKey = inputDraftScopeKey(sendScope);
    const sentText = inputDraftsRef.current[sentScopeKey] ?? "";
    const sentDraftSnapshot: PendingSentDraft | null = (
      !isRetry && options?.fromInput === true
    ) ? {
      scopeKey: sentScopeKey,
      text: sentText,
      tokenIds: (inputTokenDraftsRef.current[sentScopeKey] ?? EMPTY_INPUT_TOKENS)
        .map(token => token.id),
      attachmentIds: (attachmentSlotsRef.current[sentScopeKey] ?? EMPTY_ATTACHMENTS)
        .map(file => file.id),
      // 发送时草稿占的是这一槽的整段文字；之后每次编辑都把这个区间推进一次。
      range: { start: 0, end: sentText.length, reliable: true },
    } : null;
    if (sentDraftSnapshot) pendingSentDraftsRef.current = [...pendingSentDraftsRef.current, sentDraftSnapshot];
    const dropSentDraft = () => {
      if (!sentDraftSnapshot) return;
      pendingSentDraftsRef.current = pendingSentDraftsRef.current.filter(item => item !== sentDraftSnapshot);
    };
    // 演示凭证拿不到时要分清原因：服务端没配签名密钥 / 本机服务没起 / 限流，
    // 都直接说出来，不能只弹一句「暂时不可用」让人反复重试。
    let modelRequest: { model: "zhipu" | "deepseek"; token: string } | null = null;
    let demoFailure: string | null = null;
    if (needsRealModel) {
      if (demoMode) {
        const outcome = await ensureDemoModelResult();
        if ("request" in outcome) modelRequest = outcome.request;
        else demoFailure = outcome.error;
      } else {
        modelRequest = currentModelRequest();
      }
    }
    if (!sameOwner()) {
      // 没发出去：草稿原样留着，凭证请求的结果也不作数。
      dropSentDraft();
      toast.error(t("模式已切换，请重新发送"));
      return;
    }
    if (needsRealModel && !modelRequest) {
      // 没发出去：草稿原样留着，用户改一改还能重试。
      dropSentDraft();
      toast.error(demoMode
        ? (demoFailure || t("演示模式暂时不可用，请稍后重试"))
        : t("模型访问已失效，请重新验证"));
      return;
    }
    const snapshot = conversationStore.getState();
    const explicitConversationId = options?.conversationId;
    if (explicitConversationId !== undefined && !snapshot.conversations.some(item => item.id === explicitConversationId)) {
      dropSentDraft();
      return;
    }
    if (options?.intentConfirmationId && !snapshot.conversations.find(item => item.id === explicitConversationId)?.messages.some(message =>
      message.intentConfirmation && message.intentConfirmation.id === options.intentConfirmationId && message.intentConfirmation.status === "pending")) {
      dropSentDraft();
      return;
    }
    if (!chargeQuestion()) {
      dropSentDraft();
      return;
    }
    // 真实模式下这两条快捷入口涉及尚未接入的能力：交给真实模型说明，不再弹 toast 打断。
    // 重试不应清空用户正在编辑的草稿
    // 等待演示凭证期间用户可能已经切到别的任务并开始输入：
    // 这时只回收「发起发送时那一份」草稿，绝不去动用户当前所在任务的内容。
    // 回收与搬迁都要以「实际落点」为准：
    // 等待期间草稿可能被迁到别的槽（换归属），用户也可能回到原落点写了新的独立草稿。
    // 草稿还在原落点 → 原落点里剩下的就是同一份草稿的后续，可以跟着新会话走；
    // 草稿被搬走了 → 原落点里是用户新写的独立草稿，不能动、不能搬，也不该切走他的页面。
    const sentDraftStillAtOrigin = !sentDraftSnapshot || sentDraftSnapshot.scopeKey === sentScopeKey;
    // 用户还在发起发送时那个落点（模式开关、归属属于这里）。
    const atSendScope = inputDraftScopeKey(draftScopeRef.current) === sentScopeKey;
    // 页面归属要看草稿的实际落点：草稿被搬走时，用户在原落点写的是另一份草稿，
    // 这时切走他的页面就是抢他的界面。
    const stillAtSendScope = atSendScope && sentDraftStillAtOrigin;
    if (!isRetry) {
      // 只回收「发起发送时那一份」：等待期间用户继续编辑的、换归属后迁走的内容都要留住。
      if (sentDraftSnapshot) releaseSentDraft(sentDraftSnapshot);
      // 模式开关是全局状态：用户已经切走时它们属于新落点，不能被这次发送复位。
      if (atSendScope) {
        setPptGeneration(false);
        setWorkbenchMode(false);
      }
      // 发新消息不收起工作台预览：用户可能正对着预览区问下一句，
      // 收起来再被 agent 重新打开会闪一下，也打断了正在看的内容。
    }
    // 自动化任务不再在这里拦截：说「以后每天早上九点提醒我」时，
    // 由模型自己判断是自动化意图 → 条件齐全才调 create_automation 工具，
    // 前端在 tool.result 里落库并挂出任务卡片（条件不齐时模型会先追问，不会走到创建）。
    const historyTitle = options?.conversationTitle?.trim() || text || sentAttachments[0]?.name || "附件会话";
    // 延迟触发的发送（自动化立即执行、失败重试）带显式落点：只写回这个会话，
    // 不看用户此刻在看哪里；原定会话已删除就直接放弃，绝不另建或投到当前会话。
    // 这里只查同步 store：新建会话即使 React 还没提交也已经存在，不会被误判为「已删除」。
    // create a history entry when starting a brand-new conversation
    // 目标会话取「发起发送时」的那一个：等待期间用户切到别的任务，
    // 这条消息也必须回到发起时的落点，不能落到用户后来所在的任务里。
    const isNewConversation = explicitConversationId === undefined && (sendSnapshot.activeId === null || forceNew);
    let conversationId = explicitConversationId ?? (isNewConversation ? null : sendSnapshot.activeId);
    if (conversationId === null) {
      conversationId = nextHistoryId.current++;
      setHistory(h => [{ id: conversationId as number, title: historyTitle.slice(0, 20), createdAt: Date.now(), messages: [], ...(targetProjectId !== null ? { projectId: targetProjectId } : {}) }, ...h]);
      // 用户还在原来的落点：照旧切到新会话。等待期间已经切走就别抢他的界面，
      // 新会话照样建好、消息照样写进去，他在侧栏里点得到。
      if (stillAtSendScope) {
        setActiveHistoryId(conversationId);
        setActiveProjectId(targetProjectId);
      }
    }
    const convId = conversationId;
    if (options?.intentConfirmationId) {
      applyToConversation(convId, prev => prev.map(message => message.intentConfirmation && message.intentConfirmation.id === options.intentConfirmationId
        ? { ...message, intentConfirmation: { ...message.intentConfirmation, status: "completed" as const } }
        : message));
    }
    // 发送把「新任务」变成了会话：剩下没发出去的草稿要跟着进这个会话，
    // 用户在当前会话里能接着写；留在「新任务」那一槽里就成了别的任务的开场白。
    // 只有草稿还在原来那个新任务槽里时才搬：草稿被迁到别的槽时，
    // 原落点里是用户新写的独立草稿，搬过去就是把别的草稿塞进这个会话。
    if (isNewConversation && sentDraftSnapshot && sendScope.kind === "new-task" && sentDraftStillAtOrigin) {
      moveDraftToScope(sendScope, { kind: "conversation", conversationId: convId });
    }
    // 请求上下文在追加本轮消息之前取快照：否则 store 会把刚追加的用户消息也算进去，
    // 请求里就多出一条重复提问。
    const live = conversationStore.getState();
    const ownerMessages = isNewConversation
      ? []
      : (live.conversations.find(item => item.id === convId)?.messages ?? (live.activeId === convId ? live.draft : []));
    // 重试沿用原用户消息：草稿重试要从草稿里取回原消息，不能建完新会话只剩一条空历史。
    const retryBase = isRetry ? (isNewConversation ? snapshot.draft : ownerMessages) : ownerMessages;
    // 该会话的最新运行轮次：切到别的任务不会作废它，只有本会话再发新一轮才会
    generationRuns.claimRun(convId, runId);
    // 弹窗创建自动化任务：这一轮的结构化条件按「会话+轮次」登记，
    // 服务端据此补齐工具参数（模型不用再追问），前端据此保证任务与卡片跟弹窗一致
    const priorSend = isRetry ? retryBase[retryFrom!] : undefined;
    const savedLaunch = priorSend?.automationLaunch;
    const launchRequest = options?.launch ?? (savedLaunch ? {
      seed: savedLaunch.seed, meta: { ...savedLaunch.meta, attachments: priorSend?.attachments },
    } : undefined);
    if (launchRequest) launchAutomation.current.set(`${convId}:${runId}`, launchRequest);
    // 项目选择器属于「用户当前所在落点」：等待期间用户已经切走时，这里复位的是别人的项目。
    if (atSendScope) setSelectedProjectId(null);
    // 演示入口（Figma 9369:50206 用户消息变体）：
    //   「模拟失败」→ 红色感叹号 + 发送失败/重试；「模拟提示」→ info 图标。
    // 二者作为独立消息展示，不进入 AI 流程；其余普通提问保持原样。（sendState 已在前面判定）
    const demoState = sendState;
    // 新一轮消息进来前，先把之前的消息标记成「历史态」（instant）：
    // 旧回答不该再播一次打字 / 卡片入场，否则新消息一落地，上面的 AI 回复看起来像重新加载了一遍。
    // 仍在执行中的 process（thinking）跳过，避免把它切成"恢复进度"态。
    const freezePrevious = freezePreviousMessages;
    if (demoState) {
      const appendUser: (list: Message[]) => Message[] = prev => [...freezePrevious(prev), { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments, sendState: demoState }];
      applyToConversation(convId, appendUser);
      return;
    }
    // 富文本示例：跳过 15s 执行过程，直接给出一条覆盖全部标签的 AI 回答
    if (isRichSample) {
      const appendRich: (list: Message[]) => Message[] = prev => [
        ...freezePrevious(prev),
        { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments },
        { role: "ai", needsTypewriter: true, at: Date.now(), text: RICH_TEXT_SAMPLE_LEAD, html: RICH_TEXT_SAMPLE_HTML, plainText: RICH_TEXT_SAMPLE_PLAIN, animateRich: true, followUps: RICH_TEXT_FOLLOW_UPS },
      ];
      applyToConversation(convId, appendRich);
      return;
    }
    // 搜索结果卡片示例：和普通提问一样先跑执行过程，结束后再返回 OneDrive / Outlook 卡片
    // 首页推荐问题「找出近一周的邮件」也走 Outlook 邮件卡片演示
    const cardDemo = cardSample;
    const useRealAgent = !shouldGeneratePpt && !cardDemo;
    const operation = sendOperation(priorSend);
    const automationActions = Array.isArray(priorSend?.automationActions) ? [...priorSend.automationActions] : [];
    const replayAutomation = automationActions.length > 0;
    const receipts = { ...priorSend?.automationReceipts };
    const nextAutomationId = automationSlots(operation, convId, demoMode, automationActions);
    const automationRun = options?.automationRun === true || priorSend?.automationRun === true;
    const reportExport = useRealAgent ? newReportExport(convId, demoMode, operation.operationId) : undefined;
    const sendMetadata = {
      ...(useRealAgent ? operation : {}),
      ...(automationRun ? { automationRun: true } : {}),
      ...(reportExport ? { reportExportKey: reportExport.key } : {}),
      ...(launchRequest ? { automationLaunch: {
        seed: launchRequest.seed, meta: { ...launchRequest.meta, attachments: undefined },
      } } : {}),
    };
    const processText = text || "处理上传的文件";
    // 同一会话里发起新一轮前，先把上一轮没收尾的残留收掉：断开旧请求、保留已收到的正文、
    // 把没跑完的执行过程标记为「已停止生成」。否则旧轮次会一直转圈，正文也永远打不完。
    // 正文已经发完的上一轮例外：不掐断它的连接，让服务端把剩下的部分（推荐追问）发完；
    // 它迟到的结束事件会被运行号守卫丢弃，不会改到新一轮。
    let keepPreviousStream = false;
    if (!isNewConversation) {
      // 读控制器里的实时状态，不读 React 快照：answer.end 到达即已 phase=idle，
      // 但 React 可能还没提交这一帧，拿旧快照会把「正文已发完、等追问」的上一轮误判成仍在生成，
      // 于是多掐断一条本该自己走完的连接（追问就永远不来了）。与延迟发送同一原则：不等提交。
      const previous = generationRuns.stateOf(convId);
      const wasGenerating = isGenerating(previous);
      const previousRunId = previous?.runId;
      keepPreviousStream = previous?.phase === "idle";
      if (!keepPreviousStream) generationRuns.abort(convId);
      // 上一轮不会再兑现的等待：卡片缓存与弹窗发起参数。真的建出来的卡片挂回上一轮的回答，
      // 没建出来的绝不伪造成功。
      const previousKey = previousRunId !== undefined ? `${convId}:${previousRunId}` : undefined;
      const previousCard = previousKey ? pendingAutomation.current.get(previousKey) : undefined;
      if (previousKey) {
        pendingAutomation.current.delete(previousKey);
        launchAutomation.current.delete(previousKey);
      }
      // 上一轮还在生成中才把它算作「已停止生成」；已经正常结束的轮次保持「任务已完成」。
      applyToConversation(convId, prev => finalizeInterruptedMessages(prev, {
        runId: previousRunId,
        interrupted: wasGenerating,
        automation: previousCard,
      }));
    }
    // 真 agent 链路不预置任何本地工具步骤：模型没发 tool.call 前只显示中性的「正在理解」，
    // 收到真实 tool.call 后才按模型选择的工具追加步骤；若整轮无工具，answer.start 会直接收起这条 process。
    const processStarted = Date.now();
    const initialProcess: Message = shouldGeneratePpt
      ? { role: "process", text: "", thinking: true, variant: "requirement", runId }
      : useRealAgent
        ? {
          role: "process",
          text: "",
          thinking: true,
          variant: "requirement",
          controlledProcess: true,
          runId,
          // 弹窗创建自动化任务：过程里的说话人改成任务口吻（步骤仍由真实工具调用驱动）
          preset: options?.launch
            ? { goal: "好的，我来帮你创建这个自动化任务", running: options.runningLabel ?? "正在思考", actions: [] }
            : { goal: `任务目标：${processText}`, running: options?.runningLabel ?? "正在思考", actions: [] },
        }
        : { role: "process", text: "", thinking: true, variant: "requirement", runId, preset: buildQueryProcess(processText, cardDemo === "onedrive" ? "onedrive" : "outlook") };
    {
      const appendRun: (list: Message[]) => Message[] = prev => {
        // 意图确认提交（含失败后的重试）：把原确认消息的引导文案与回答记录随本轮执行过程一起带走，
        // 过程详情里展示「用户已回答问题」，原确认消息与隐藏回答不再单独占位；
        // 若本轮过程被清掉（如无工具轮或发送失败），旧消息会自动回退独立展示，回答记录不丢。
        const intentSource = isIntentAnswer
          ? [...(isRetry ? prev.slice(0, retryFrom) : prev)].reverse().find(m =>
              m.intentConfirmation && (options?.intentConfirmationId ? m.intentConfirmation.id === options.intentConfirmationId : m.intentConfirmation.status === "completed"))
          : undefined;
        const answeredRound = intentSource?.intentConfirmation
          ? {
              intro: intentSource.plainText || intentSource.text,
              group: { ...intentSource.intentConfirmation, status: "completed" as const },
            }
          : undefined;
        const processWithIntent: Message = answeredRound
          ? { ...initialProcess, answeredIntents: [answeredRound] }
          : initialProcess;
        // 重试：保留原用户消息本身，清掉失败标记后重新挂上执行过程，不追加一条重复提问
        if (isRetry) {
          const source = isNewConversation ? retryBase : prev;
          const next = retryUserMessages(source, retryFrom!, processWithIntent);
          if (next[retryFrom!]?.role === "user") next[retryFrom!] = { ...next[retryFrom!], ...sendMetadata };
          return next;
        }
        const hiddenAnswer: Message = { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments, ...sendMetadata, ...(isIntentAnswer ? { hidden: true } : {}) };
        // 多轮意图确认：上一轮的同一条执行过程正等着这次确认，回答后继续沿用它，
        // 把本轮引导文案与回答记录追加到过程里（不再另起过程，记录也不会掉到过程外）。
        const waitingIndex = answeredRound
          ? findLastIndex(prev, m => m.role === "process" && m.waitingIntentId === answeredRound.group.id)
          : -1;
        if (waitingIndex !== -1 && answeredRound) {
          const next = freezePrevious(prev);
          const waiting = next[waitingIndex];
          next[waitingIndex] = {
            ...waiting,
            ...initialProcess,
            // freezePrevious 会把等待中的过程标成历史态（instant），但这条过程马上要接着跑新一轮，
            // 退回实时态，新阶段的摘要和步骤才会继续播放打字 / 逐条展示动画。
            instant: false,
            // 等待前的耗时先记着，最后收起时和本轮耗时合在一起显示
            intentElapsedMs: (waiting.intentElapsedMs ?? 0) + (waiting.processDurationMs ?? 0),
            answeredIntents: [...intentRoundsOf(waiting), answeredRound],
            waitingIntentId: undefined,
            // 新一轮重新从空白过程开始记步骤（服务端 round 从 0 重新编号，旧 rounds 留着会串轮）
            rounds: undefined,
            progress: undefined,
            summary: undefined,
            processDurationMs: undefined,
          };
          return [...next, hiddenAnswer];
        }
        return [...freezePrevious(prev), hiddenAnswer, processWithIntent];
      };
      applyToConversation(convId, appendRun);
      if (useRealAgent || options?.intentConfirmationId) persistLocalApproval();
    }
    // 这一轮进入「生成中」：请求开始 → 正文结束（answer.end）之间，发送按钮是「暂停生成」。
    generationRuns.begin(convId, runId);

    // 普通提问：走真实模型流式输出；PPT / 卡片演示仍保留原模拟链路
    if (useRealAgent) {
      // 上一轮正文已经发完时保留它的连接（让它自己走完）；其余情况在前面已掐断。
      // 旧连接按 runId 单独登记，新一轮登记不会覆盖它，停止/删除/卸载仍能中止。
      realToolMode.current.delete(convId);
      for (const key of [...confirmedByRound.current.keys()]) {
        if (key.startsWith(`${convId}:`)) confirmedByRound.current.delete(key);
      }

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

      let aiAppended = false;
      let fullText = "";
      let answerStarted = false;
      let workbenchOpening = Boolean(workbenchRequest);
      // 本轮是不是工作台任务：开关显式发起，或者服务端按用户原话判成工作台意图（intent.mode）。
      // 后者是「说了要做工作台却没进流程」的修复点 —— 面板与卡片都以它为准。
      let workbenchRun = Boolean(workbenchRequest);
      let workbenchDocForRun: WorkbenchDoc | null = null;
      // spec 路径的页面结构：只挂在消息上（刷新即失），不建 Artifact。
      let workbenchSpecForRun: PageSpec | null = null;
      // 新消息只存 artifactId；创建失败时退回旧结构（doc），旧消息本来也只有 doc。
      let workbenchArtifactIdForRun: string | null = null;
      const getWorkbenchCard = (): Message["workbench"] => workbenchRun && (workbenchDocForRun || workbenchSpecForRun)
        ? {
            name: workbenchDocForRun?.name || workbenchSpecForRun?.title || condenseWorkbenchName(workbenchRequest ?? text),
            date: formatDateTime(new Date()),
            ...(workbenchArtifactIdForRun
              ? reportOwner&&isCloudWorkbenchDeleted(reportOwner,workbenchArtifactIdForRun)?{deleted:true}:{artifactId:workbenchArtifactIdForRun}
              : workbenchSpecForRun
                ? { spec: workbenchSpecForRun }
                : { doc: workbenchDocForRun! }),
          }
        : undefined;
      // 结果自检结论：verify.result 在 answer.start 之前就到，先存着，建消息时带上
      let verifyState: Message["verify"];

      const clearProcessAndFail = (keepPartial = false) => {
        applyToConversation(convId, prev => {
          // 刷新也可能先触发连接错误。保留已收到的正文，失败标记仍允许用户重试。
          const next = prev.filter(m => !(m.role === "process" && m.thinking)
            && !(m.role === "ai" && m.streaming && (!keepPartial || !m.text.trim())))
            .map(m => m.streaming ? { ...m, streaming: false, needsTypewriter: false, automationPending: false } : m);
          const lastUser = findLastIndex(next, m => m.role === "user");
          if (lastUser !== -1) next[lastUser] = { ...next[lastUser], sendState: "failed" as const };
          return next;
        });
      };

      // 轮次收尾时如何处置仍在思考的执行过程：
      // - 有真实工具调用 → 收起为已完成的执行过程（「用时 X 秒」，可展开看步骤）；
      // - 没调工具但带着意图确认记录（引导文案 / 用户已回答问题）→ 同样收起保留；
      //   直接删掉过程会让回答记录掉到过程外变成一块裸文本，不再是统一的完成态；
      // - 其余无工具轮 → 直接移除过程，不留下空壳。
      const settleThinkingProcesses = (list: Message[], hadRealTools: boolean, durationMs: number): Message[] => list.flatMap(m => {
        if (!(m.role === "process" && m.thinking)) return [m];
        const intentRounds = intentRoundsOf(m);
        if (!hadRealTools && !intentRounds.length) return [];
        return [{
          ...m,
          thinking: false,
          waitingIntentId: undefined,
          processDurationMs: (m.intentElapsedMs ?? 0) + durationMs,
          // 无工具轮没有 rounds，展开时别把 preset.goal（「任务目标：…」）当过程摘要露出来
          ...(!m.rounds?.length && intentRounds.length ? { summary: m.summary ?? "" } : {}),
        }];
      });

      // 「立即执行」那条运行记录的两种收尾：拿到结果就换成结果预览、落点改到结果消息；
      // 没跑成就标失败并写明原因。绝不能让它停在「成功 + 任务指令」——
      // 那是一条从来没执行过的假记录，图钉点过去也没有结果可定位。
      const settleRunRecord = () => {
        const pending = pendingRunRecord.current.get(convId);
        if (!pending) return;
        pendingRunRecord.current.delete(convId);
        const conversation = conversationStore.getState().conversations.find(item => item.id === convId);
        const answerIndex = conversation ? conversation.messages.length - 1 : -1;
        const answer = answerIndex >= 0 ? conversation!.messages[answerIndex] : undefined;
        if (answer?.role !== "ai") return;
        const text = runResultPreview(answer.text) || "（本轮没有产出正文）";
        applyTasks(current => current.map(item => (item.id !== pending.taskId ? item : {
          ...item,
          records: (item.records ?? []).map(record => record.conversationId === convId && record.messageIndex === pending.messageIndex
            ? { ...record, text, messageIndex: answerIndex }
            : record),
        })));
      };

      const failRunRecord = (reason: string) => {
        const pending = pendingRunRecord.current.get(convId);
        if (!pending) return;
        pendingRunRecord.current.delete(convId);
        applyTasks(current => current.map(item => (item.id !== pending.taskId ? item : {
          ...item,
          records: (item.records ?? []).map(record => record.conversationId === convId && record.messageIndex === pending.messageIndex
            ? { ...record, status: "失败", text: `本轮执行失败：${reason}` }
            : record),
        })));
      };

      // 会话 + runId 守卫和结束事件判定由 agent-stream 服务负责；这里只把事件映射成消息。
      // applyTasks 在同步任务快照上执行更新。已有任务（含暂停、编辑和历史记录）永远优先。
      let automationRejected = false;
      const rejectAutomation = () => {
        automationRejected = true;
        pendingAutomation.current.delete(`${convId}:${runId}`);
        launchAutomation.current.delete(`${convId}:${runId}`);
        // 与已有发送失败一致，不展示模型声称创建成功的后续正文或卡片。
        clearProcessAndFail();
        persistLocalApproval();
      };
      const saveAutomation = (candidate: AutomationTask) => {
        let card: Message["automation"];
        applyTasks(current => {
          const saved = insertAutomation(current, candidate, receipts, replayAutomation);
          card = saved.card;
          return saved.tasks;
        });
        if (card) {
          receipts[candidate.id] = "applied";
          const actions = [...automationActions];
          applyToConversation(convId, messages => messages.map(message =>
            message.role === "user" && message.operationId === operation.operationId
              ? { ...message, automationActions: actions, automationReceipts: { ...receipts, ...message.automationReceipts } } : message));
          persistLocalApproval();
        }
        return card;
      };
      let operationConfirmed = false;
      const saveAnswer = () => {
        if (!operationConfirmed || !sameOwner()) return;
        // 同步 store 先于 React 提交，不能等待下一次防抖才写入完成的正文。
        persistLocalApproval();
        void flushCloudHistory();
      };
      const handleEvent = (event: AgentEvent) => {
        if (!sameOwner() || automationRejected) return;
        if (event.type === "approval.required") {
          const data = event.data as Record<string, unknown>;
          const approval = { threadId: String(data.threadId), approvalId: String(data.approvalId), label: String(data.label), summary: String(data.summary), status: "pending" as const, targetName: typeof data.targetName === "string" ? data.targetName : undefined, conversationKey: typeof data.conversationKey === "string" ? data.conversationKey : undefined };
          applyToConversation(convId, prev => {
            const existing = findLastIndex(prev, message => message.role === "ai" && message.runId === runId);
            if (existing >= 0) return prev.map((message, index) => index === existing ? { ...message, approval } : message);
            return [...prev, { role: "ai", text: "", approval, runId, instant: true }];
          });
          if (typeof data.conversationKey === "string") setHistory(items => items.map(item => item.id === convId ? { ...item, conversationKey: data.conversationKey as string } : item));
        }
        if (event.type === "tool.result") {
          const result = event.data as Record<string, unknown>;
          if(result.name==="report"&&result.output&&typeof result.output==="object"&&(result.output as {background?:{uncertain?:boolean}}).background?.uncertain&&activeHistoryIdRef.current===convId) toast.error("未能确认后台队列通知，请刷新后重试");
          if (typeof result.approvalId === "string") applyToConversation(convId, prev => prev.map(message => {
            const current = message.approval;
            if (!current || current.approvalId !== result.approvalId || !current.threadId || !current.label || !current.summary) return message;
            return { ...message, approval: { ...current, status: result.approvalStatus === "rejected" || result.approvalDecision === "reject" ? "rejected" : result.approvalStatus === "failed" || result.ok !== true ? "failed" : "approved", submitting: false } };
          }));
        }
        if (event.type === "run.paused") {
          applyToConversation(convId, prev => prev.map(message => message.role === "process" && message.runId === runId ? { ...message, thinking: false, waitingApproval: true, processDurationMs: Date.now() - processStarted, processStatus: undefined } : message));
        }
        if (event.type === "run.resume") {
          const data = event.data as Record<string, unknown>;
          applyToConversation(convId, prev => prev.map(message => {
            const current = message.approval;
            return current?.approvalId === String(data.approvalId) ? { ...message, approval: { ...current, submitting: true, ...(typeof data.conversationKey === "string" ? { conversationKey: data.conversationKey } : {}) } } : message;
          }));
          if (typeof data.conversationKey === "string") setHistory(items => items.map(item => item.id === convId ? { ...item, conversationKey: data.conversationKey as string } : item));
        }
        // 服务端按用户原话判出的意图：判成工作台时，即便用户没点开关也要进流程。
        // 这条事件在 run.start 之后紧接着到达，早于任何工具调用与正文。
        if (event.type === "intent.mode") {
          if (event.data?.reason === "workbench:clarify") {
            // 工作台请求模糊：先等用户在确认卡片里补充，不提前打开右侧面板
            workbenchRun = false;
            workbenchOpening = false;
          } else if (event.data?.mode === "workbench") {
            workbenchRun = true;
            workbenchOpening = true;
          }
        }
        // 工作台预览分栏：不是消息一发出就弹，而是 agent 真的开始构建工作台才出现。
        // 触发点：① 工作台相关的工具调用（tool.call 的 name/label 命中工作台）
        //        ② plan.summary 里下发的执行意图明确写了工作台
        //        ③ 兜底：整轮没有可识别的工具事件时，正文开始（answer.start）再打开
        // 只开一次；用户手动关掉后本轮不再自动弹出。
        if (workbenchOpening) {
          const data = event.data as Record<string, unknown>;
          const toolText = `${data.name ?? ""} ${data.label ?? ""} ${data.running ?? ""}`;
          const planIntents = Array.isArray(data.intents) ? data.intents : [];
          const planText = [data.text, data.title, ...planIntents.map(i => i?.text)]
            .filter(part => typeof part === "string").join(" ");
          const workbenchStarting =
            (event.type === "tool.call" && /workbench|工作台|构建.{0,4}应用/i.test(toolText))
            || (event.type === "plan.summary" && /workbench|工作台/i.test(planText));
          if (workbenchStarting || event.type === "workbench.build" || event.type === "answer.start") {
            workbenchOpening = false;
            // 新一轮工作台先清掉上一份结构，面板回到「正在生成工作台」动效
            if (activeHistoryIdRef.current === convId) {
              applyWorkbenchDoc(null);
              // 窄窗口下按实际内容区宽度夹紧：两侧都要保住 320px 下限
              const containerWidth = detailContentRef.current?.getBoundingClientRect().width ?? 0;
              if (containerWidth)               setWorkbenchRatio(clampWorkbenchRatio(workbenchRatioRef.current, containerWidth));
              setWorkbenchPanelOpen(true);
              setWorkbenchCardSeed({
                conversationId: convId,
                runId,
                name: condenseWorkbenchName(workbenchRequest ?? text),
                date: formatDateTime(new Date()),
              });
              setWorkbenchFailedRun(null);
            }
          }
        }
        // 预览只属于当前轮次，不能触发消息卡片、导航或 Artifact 写入。
        if (event.type === "workbench.preview" && workbenchRun) {
          if (activeHistoryIdRef.current === convId) {
            const { title, purpose, intent, spec, retry } = event.data;
            const liveIntent = typeof intent === "string" ? intent.trim() : "";
            if (liveIntent.length >= 8) {
              // 把模型流式吐出的设计思考（intent）同步写入当前执行过程，实现「一边想、一边画」。
              applyToConversation(convId, list => list.map(message => {
                if (message.role !== "process" || message.runId !== runId || message.stopped || !message.rounds?.length) return message;
                const rounds = [...message.rounds];
                const idx = rounds.findIndex(round => round.round === 0);
                const target = idx < 0 ? 0 : idx;
                if (rounds[target].summary === liveIntent) return message;
                rounds[target] = { ...rounds[target], summary: liveIntent };
                return { ...message, rounds };
              }));
            }
            setWorkbenchPreview({
              runId,
              title: typeof title === "string" ? title : "",
              purpose: typeof purpose === "string" ? purpose : "",
              spec: readPageSpec(spec),
              retry: retry === true,
            });
          }
          return;
        }
        if (event.type === "workbench.build") {
          setWorkbenchPreview(current => current?.runId === runId ? null : current);
          // 服务端已在正文之前把结构算好（create_workbench 产出，或从正文 h3/li 反推）。
          // 收到就立刻把「正在生成工作台」的动效换成真的页面。
          //
          // 两条路：spec = 模型直接给的组件树（页面形状由它决定，只放内存）；
          //         doc  = 旧的固定骨架（走 Artifact，完全不变）。
          const spec = readPageSpec((event.data as { spec?: unknown } | undefined)?.spec);
          const doc = readWorkbenchDoc(event.data.workbench);
          const specFailed = Boolean((event.data as { debug?: { failed?: unknown } } | undefined)?.debug?.failed);
          if (spec && workbenchRun && specFailed) {
            // 生成失败：自动收起右侧工作台渲染区，不挂工作台卡片，也不建 Artifact / 进导航。
            if (activeHistoryIdRef.current === convId) {
              closeWorkbenchPanel();
            }
            recordPlaygroundRun(event.data, spec);
          } else if (spec && workbenchRun) {
            workbenchDocForRun = { name: spec.title, ...(spec.purpose ? { purpose: spec.purpose } : {}), modules: [] };
            workbenchSpecForRun = spec;
            if (activeHistoryIdRef.current === convId) applyWorkbenchSpec(spec);
            recordPlaygroundRun(event.data, spec);
            const workbench = getWorkbenchCard();
            applyToConversation(convId, prev => prev.map(m =>
              m.role === "ai" && m.streaming && m.runId === runId ? { ...m, workbench } : m,
            ));
            // 工作台是产物：spec 路径同样落一份 Artifact（结构随 Artifact 保存）进资料库，
            // 并记下「生成它的任务」；消息卡片回填 artifactId，后续改名 / 导航 / 定位都以它为准。
            createArtifactFromSpec(artifactStore, spec, { ...(reportOwner ? { cloudOwner:reportOwner, source:{conversationId:convId,taskTitle:conversationStore.getState().conversations.find(item=>item.id===convId)?.title} } : {}) }).then(artifact => {
              if(reportOwner && (getDemoMode() || cloudConversationAccount()!==reportOwner))return;
              workbenchArtifactIdForRun = artifact.id;
              const taskTitle = conversationStore.getState().conversations.find(item => item.id === convId)?.title;
              if(!reportOwner) setWorkbenchSource(artifact.id, { conversationId: convId, ...(taskTitle ? { taskTitle } : {}) });
              if (activeHistoryIdRef.current === convId) {
                applyWorkbenchSpec({ ...spec, title: artifact.title }, artifact.id, artifact.currentVersion);
              }
              applyToConversation(convId, prev => prev.map(m =>
                m.role === "ai" && m.runId === runId && m.workbench
                  ? { ...m, workbench: { name: m.workbench.name, date: m.workbench.date, artifactId: artifact.id } }
                  : m,
              ));
              refreshRecentArtifacts();
            }).catch(() => { if(reportOwner && !getDemoMode() && cloudConversationAccount()===reportOwner) toast.error("工作台云端保存失败，请重试生成"); });
          }
          if (doc && workbenchRun && !spec) {
            workbenchDocForRun = doc;
            if (activeHistoryIdRef.current === convId) applyWorkbenchDoc(doc);
            // 工作台成为独立 Artifact：消息只持 id，面板改为回放它的操作日志。
            // 存储失败时保留 doc-only 消息，旧渲染路径照常工作。
            createArtifactFromDoc(artifactStore, doc, { ...(reportOwner ? { cloudOwner:reportOwner, source:{conversationId:convId,taskTitle:conversationStore.getState().conversations.find(item=>item.id===convId)?.title} } : {}) }).then(artifact => {
              if(reportOwner && (getDemoMode() || cloudConversationAccount()!==reportOwner))return;
              workbenchArtifactIdForRun = artifact.id;
              const taskTitle = conversationStore.getState().conversations.find(item => item.id === convId)?.title;
              if(!reportOwner) setWorkbenchSource(artifact.id, { conversationId: convId, ...(taskTitle ? { taskTitle } : {}) });
              if (activeHistoryIdRef.current === convId) applyWorkbenchDoc(doc, artifact.id, opsOf(artifact), artifact.currentVersion);
              // 卡片可能已先写入 doc-only 版本，这里回填 id 引用；两种到达顺序都要对。
              applyToConversation(convId, prev => prev.map(m =>
                m.role === "ai" && m.runId === runId && m.workbench
                  ? { ...m, workbench: { name: m.workbench.name, date: m.workbench.date, artifactId: artifact.id } }
                  : m,
              ));
              refreshRecentArtifacts();
            }).catch(() => { if(reportOwner && !getDemoMode() && cloudConversationAccount()===reportOwner) toast.error("工作台云端保存失败，请重试生成"); });
            const workbench = getWorkbenchCard();
            applyToConversation(convId, prev => prev.map(m =>
              m.role === "ai" && m.streaming && m.runId === runId ? { ...m, workbench } : m,
            ));
          }
        }
        applyExecutionEvent(event, { convId, text, applyToConversation, realToolMode, confirmedByRound });
        if (event.type === "verify.result") {
          verifyState = {
            ok: event.data.ok === true,
            retried: event.data.retried === true,
            note: typeof event.data.note === "string" ? event.data.note : "",
          };
        } else if (event.type === "tool.result") {
          // 模型调了 create_automation 且条件齐全：任务立刻落到「自动化任务」列表，
          // 卡片暂存在 pendingAutomation，等 run.end 落地时挂到这条回答下方。
          // 条件不齐时服务端返回 created:false（只有 question），这里不会建任何任务。
          if (event.data.name === "create_automation" && event.data.ok) {
            const output = event.data.output as AgentAutomationOutput | undefined;
            const created = output?.created ? output.automation : undefined;
            if (created) {
              // 从弹窗发起时，排期 / 任务名以弹窗里填的为准（模型只负责确认 + 给图标关键词）；
              // 纯对话里创建的任务没有 launch，就按模型返回的参数还原。
              const launch = launchAutomation.current.get(`${convId}:${runId}`);
              const base = buildDefaultSchedule();
              const schedule: ScheduleState = launch?.meta.schedule ?? {
                ...base,
                cycle: created.cycle as ScheduleState["cycle"],
                time: created.time,
                weekdays: created.weekdays.length ? created.weekdays : base.weekdays,
                monthDays: created.monthDays.length ? created.monthDays : base.monthDays,
              };
              const summary = summarizeSchedule(schedule);
              // 标题是任务的概括：模型给的（服务端已收敛）优先，其次弹窗里填的名字，
              // 最后才是「就」的内容；到这里再过一次收敛，保证 15 字左右、最多 30 字。
              const goal = launch?.meta.goal ?? created.goal;
              const title = condenseAutomationTitle(created.title, launch?.meta.title || goal);
              const taskId = nextAutomationId(goal, schedule, Boolean(launch));
              if (!taskId) return rejectAutomation();
              // 图标优先用服务端到 icons.kubai.design 检索到的那个（/api/icon 代理，统一主色）；
              // 检索失败时按任务语义退回本地图标。
              const icon = resolveAutomationIcon(`${title} ${goal} ${created.icon?.name ?? ""}`);
              const iconUrl = created.icon?.url;
              const targetFields = launch
                ? automationTargetFields(launch.meta.runTarget, launch.meta.newSessionEachRun)
                : {};
              const card = saveAutomation({
                id: taskId,
                title,
                cycle: summary.cycle,
                description: summary.description,
                status: "已启用",
                schedule,
                prompt: goal,
                icon,
                ...(iconUrl ? { iconUrl } : {}),
                // 新建任务没有任何历史执行：运行记录留空，示例记录只属于预置演示种子。
                // 用户主动「立即执行」时才由 makeRunRecord 追加真实（演示为模拟）记录。
                records: [],
                newSessionEachRun: launch?.meta.newSessionEachRun ?? false,
                // 高级设置里选的结束时间 / 时区随任务落库；重复模式从 0 次开始计
                ...(launch?.meta.endConfig ? { endConfig: launch.meta.endConfig } : {}),
                ...(launch?.meta.timezone ? { timezone: launch.meta.timezone } : {}),
                ...(launch?.meta.endConfig?.mode === "重复" ? { repeatRunBase: 0 } : {}),
                sourceConversationId: convId,
                ...targetFields,
                ...(launch?.meta.attachments?.length ? { attachments: launch.meta.attachments } : {}),
              });
              if (!card) return rejectAutomation();
              pendingAutomation.current.set(`${convId}:${runId}`, card);
            }
          }
        } else if (event.type === "answer.start") {
          // 工具处理全部结束，这一刻才允许正文出现。
          // 没有真实 tool.call 的轮次直接移除 process，不再留下本地预置的假工具步骤；
          // 有真实工具调用时才收起执行过程供展开查看。
          answerStarted = true;
          // 正文开始流式输出：整轮仍在生成中，发送按钮继续是「暂停生成」。
          const hadRealTools = realToolMode.current.get(convId) === true;
          const processDurationMs = Date.now() - processStarted;
          applyToConversation(convId, prev => {
            const next = settleThinkingProcesses(prev, hadRealTools, processDurationMs);
            // 本轮工具已经建好任务时，卡片在这里就先挂上（不等 run.end），
            // 否则操作项会按「无卡片」的 120ms 先冒出来，卡片晚到再插到它上面把操作项顶下去。
            const pendingCard = pendingAutomation.current.get(`${convId}:${runId}`);
            // 从弹窗发起创建时卡片要等 run.end 兜底生成，这期间也别先出操作项。
            const cardPending = !pendingCard && launchAutomation.current.has(`${convId}:${runId}`);
            const workbench = getWorkbenchCard();
            if (!next.some(m => m.role === "ai" && m.streaming)) next.push({ role: "ai", text: "", instant: true, streaming: true, needsTypewriter: true, runId, ...(workbench ? { workbench } : {}), ...(pendingCard ? { automation: pendingCard } : {}), ...(cardPending ? { automationPending: true } : {}), ...(verifyState ? { verify: verifyState } : {}) });
            return next;
          });
          // 指针推进由 ChatView 内部的 ChatMessageRow（打字完成回调 advance）负责，
          // 这里不要再调 advance —— App 作用域里没有该函数，调用会抛错并被 SSE 解析静默吞掉。
        } else if (event.type === "message.delta") {
          const delta = typeof event.data.text === "string" ? event.data.text : "";
          if (!delta) return;
          fullText += delta;
          // answer.start 之前的 delta 一律不渲染（服务端正常情况下不会这样发，这里是防御）
          if (!answerStarted) return;
          applyToConversation(convId, prev => {
            const next = [...prev];
            const idx = findLastIndex(next, m => m.role === "ai" && m.streaming);
            if (idx !== -1) {
              next[idx] = { ...next[idx], text: fullText, instant: true, needsTypewriter: true };
            } else {
              aiAppended = true;
              const pendingCard = pendingAutomation.current.get(`${convId}:${runId}`);
              const cardPending = !pendingCard && launchAutomation.current.has(`${convId}:${runId}`);
              const workbench = getWorkbenchCard();
              next.push({ role: "ai", text: fullText, instant: true, streaming: true, needsTypewriter: true, runId, ...(workbench ? { workbench } : {}), ...(pendingCard ? { automation: pendingCard } : {}), ...(cardPending ? { automationPending: true } : {}), ...(verifyState ? { verify: verifyState } : {}) });
            }
            return next;
          });
        } else if (event.type === "report.file") {
          // 报告文件：Google 账号上传私有云端，演示模式仍存 IndexedDB。
          // 写入是异步的：成功才把卡片挂到这条回答下方；失败就明确提示「没能保存」，不挂卡片。
          const stored = storeReportFile(event.data as ReportFileEvent, reportOwner
            ? { owner: reportOwner, token: modelRequest?.token ?? "", conversationId: convId, runId }
            : undefined);
          if (!stored) {
            toast.error(t("报告文件接收失败，请重新生成"));
          } else {
            const key = `${convId}:${runId}`;
            preloadArtifactIcon(stored.artifact.extension);
            void stored.saved.then(saved => {
              if (!saved) {
                if (activeHistoryIdRef.current === convId) toast.error(t(reportOwner ? "报告已生成，但云端文件保存失败（文件最大 2.5MB），请重试生成" : "报告已生成，但文件没能保存到本地浏览器，请重新生成"));
                return;
              }
              if (reportOwner && (getDemoMode() || cloudConversationAccount() !== reportOwner || isCloudReportDeleted(reportOwner,stored.artifact.id))) return;
              const list = readyReportFiles.current.get(key) ?? [];
              list.push(stored.artifact);
              readyReportFiles.current.set(key, list);
              // 消息可能已经落地（本轮已收尾）：立刻补挂；还没落地就等 run.end 一起挂。
              attachReportArtifacts(convId, runId, [stored.artifact]);
            });
          }
        } else if (event.type === "answer.end") {
          // 正文已发完，推荐追问还在服务端生成：先标记 bodyDone，
          // 打字机收尾后操作项立即出现，不再跟推荐问题一起出来。
          // 正文结束＝整轮生成结束：恢复发送按钮，不因为推荐追问还在生成就一直是「暂停生成」。
          // 来源随 answer.end 一起提前到达（工具阶段就收齐了）：这里就挂到消息上，
          // 让来源徽标和操作项同时出现，不再等到 run.end（要等推荐追问）才冒出来。
          const sources = Array.isArray(event.data.sources) && event.data.sources.length ? event.data.sources : undefined;
          const answeredAt = Date.now();
          const confirmedReport = reportExport && event.data.reportJobKey===reportExport.key ? {reportJobKey:reportExport.key} : {};
          applyToConversation(convId, prev => {
            const next = [...prev];
            const idx = findLastIndex(next, m => m.role === "ai" && m.streaming);
            if (idx !== -1) next[idx] = { ...next[idx], bodyDone: true, at: next[idx].at ?? answeredAt, ...(sources ? { sources } : {}), ...confirmedReport };
            return next;
          });
          saveAnswer();
        } else if (event.type === "run.end") {
          if (event.data.questionRequired) {
            // 需要用户确认/追问时不开工作台分栏，等确认提交后再进入构建流程
            workbenchOpening = false;
            workbenchRun = false;
            const data = event.data.questionRequired as { id: string; questions: IntentQuestion[]; continuation?: IntentConfirmation["continuation"] };
            const intentConfirmation: IntentConfirmation = { id: data.id, questions: data.questions, answers: {}, current: 0, status: "pending", ...(data.continuation ? { continuation: data.continuation } : {}) };
            applyToConversation(convId, prev => {
              const intro = typeof event.data.text === "string" && event.data.text.trim() ? event.data.text : "好的，我先确认几个细节。";
              const thinkingIndex = findLastIndex(prev, message => message.role === "process" && message.thinking);
              const thinkingProcess = thinkingIndex >= 0 ? prev[thinkingIndex] : undefined;
              // 同一任务的 Agent 流程中途再问一轮：这条已经带着回答记录的过程不删也不另起，
              // 标记为等待这次确认（引导文案与等待态收进过程展示），下一轮回答继续挂回同一条过程。
              if (thinkingProcess && intentRoundsOf(thinkingProcess).length) {
                const next = prev.map((message, i) => i === thinkingIndex
                  ? { ...message, thinking: false, processDurationMs: Date.now() - processStarted, waitingIntentId: data.id }
                  : message);
                return [...next, { role: "ai", text: intro, runId, intentConfirmation }];
              }
              // 首轮就调过工具再弹卡（如 create_automation 缺参）：这条过程也要打上 waitingIntentId，
              // 让提交回答时沿用同一条过程，而不是另起第二条「用时 X 秒」。
              const next = realToolMode.current.get(convId)
                ? prev.map(message => message.role === "process" && message.runId === runId && message.thinking
                  ? { ...message, thinking: false, processDurationMs: Date.now() - processStarted, waitingIntentId: data.id } : message)
                : prev.filter(message => !(message.role === "process" && message.runId === runId && message.thinking));
              return [...next, { role: "ai", text: intro, runId, intentConfirmation }];
            });
            persistLocalApproval();
            return;
          }
          const finalText = typeof event.data.text === "string" && event.data.text ? event.data.text : fullText;
          // 本轮调研报告：只挂已经确认写进本地仓库的文件（还没结算的等它成功后自己补挂）。
          const reportKey = `${convId}:${runId}`;
          const reportArtifacts = (readyReportFiles.current.get(reportKey) ?? []).filter(a=>!reportOwner||!isCloudReportDeleted(reportOwner,a.id));
          readyReportFiles.current.delete(reportKey);
          const plainText = typeof event.data.plainText === "string" && event.data.plainText ? event.data.plainText : undefined;
          // 来源只有服务端真实下发且非空时才落到消息；无来源的回答不带此字段，徽标不显示。
          const sources = Array.isArray(event.data.sources) && event.data.sources.length ? event.data.sources : undefined;
          // 推荐追问由服务端按当前回答生成；没有就不显示，不再兜底到万金油模板。
          const followUps = Array.isArray(event.data.followUps)
            ? event.data.followUps.filter((q): q is string => typeof q === "string" && Boolean(q.trim())).slice(0, 3)
            : [];
          const hadRealTools = realToolMode.current.get(convId) === true;
          const processDurationMs = Date.now() - processStarted;
          // 本轮真的创建了自动化任务：卡片挂在回答下方，延展问题换成任务相关那三条
          // （模型生成追问时还不知道卡片的存在，给不出「执行记录在哪看」这类问题）。
          const automationKey = `${convId}:${runId}`;
          let automation = pendingAutomation.current.get(automationKey);
          pendingAutomation.current.delete(automationKey);
          const launch = launchAutomation.current.get(automationKey);
          launchAutomation.current.delete(automationKey);
          // 兜底：从弹窗发起时条件本来就齐全，模型偶尔只回一句话、没真的调工具，
          // 这时按弹窗里的条件把任务补上，避免「点了创建却没生成任务」。
          if (!automation && launch) {
            const summary = summarizeSchedule(launch.meta.schedule);
            const taskId = nextAutomationId(launch.meta.goal, launch.meta.schedule, true);
            const seedTitle = condenseAutomationTitle(launch.meta.title, launch.meta.goal);
            const icon = resolveAutomationIcon(`${seedTitle} ${launch.meta.goal}`);
            const targetFields = automationTargetFields(launch.meta.runTarget, launch.meta.newSessionEachRun);
            if (taskId) automation = saveAutomation({
              id: taskId,
              title: seedTitle,
              cycle: summary.cycle,
              description: summary.description,
              status: "已启用",
              schedule: launch.meta.schedule,
              prompt: launch.meta.goal,
              icon,
              // 兜底新建的任务同样没有历史执行记录（示例记录只属于预置演示种子）。
              records: [],
              newSessionEachRun: launch.meta.newSessionEachRun,
              // 兜底创建同样要带上高级设置：重复模式从 0 次开始计，详情回显 N/设置次数
              ...(launch.meta.endConfig ? { endConfig: launch.meta.endConfig } : {}),
              ...(launch.meta.timezone ? { timezone: launch.meta.timezone } : {}),
              ...(launch.meta.endConfig?.mode === "重复" ? { repeatRunBase: 0 } : {}),
              sourceConversationId: convId,
              ...targetFields,
              ...(launch.meta.attachments?.length ? { attachments: launch.meta.attachments } : {}),
            });
          }
          if (!automation && launch) return rejectAutomation();
          // 工作台任务：构建完成后把卡片挂到回答下方（名称取本轮请求，日期取当天）
          const workbenchCard = getWorkbenchCard();
          // 调研报告卡片：本机仓库里已有内容的文件才挂（格式、字节都在 storeReportFile 里校验过）。
          const confirmedReport = reportExport && event.data.reportJobKey===reportExport.key ? {reportJobKey:reportExport.key} : {};
          const recovered = Boolean(confirmedReport.reportJobKey && event.data.reportJobExisting);
          const priorReport = recovered && !finalText && isRetry ? retryBase.slice(retryFrom! + 1).find(message=>message.role==="ai"&&(message.bodyDone||!message.streaming)&&message.reportJobKey===confirmedReport.reportJobKey) : undefined;
          const reportCard: Partial<Message> = {...(reportArtifacts.length ? {artifacts:reportArtifacts} : {}),...confirmedReport};
          applyToConversation(convId, prev => {
            const next = settleThinkingProcesses(prev, hadRealTools, processDurationMs);
            const idx = findLastIndex(next, m => m.role === "ai" && m.streaming);
            const content = (recovered && priorReport?.text) || finalText || (recovered ? "" : "（模型未返回内容）");
            const follow = automation ? AUTOMATION_FOLLOW_UPS : (followUps.length ? followUps : undefined);
            // AI 回复的完成时间：操作栏「来源」右侧显示（Figma 160:191757）。老历史没有就不补。
            const answeredAt = Date.now();
            if (idx !== -1) {
              next[idx] = { ...next[idx], text: content, plainText: priorReport?.plainText??plainText, streaming: false, followUps: follow, followUpsReady: true, instant: true, sources:priorReport?.sources??sources, needsTypewriter: !recovered, runId, automationPending: false, at: priorReport?.at??next[idx].at??answeredAt, ...(automation ? { automation } : {}), ...(workbenchCard ? { workbench: workbenchCard } : {}), ...(reportCard) };
            } else {
              next.push({ role: "ai", text: content, plainText: priorReport?.plainText??plainText, followUps: follow, followUpsReady: true, instant: true, sources:priorReport?.sources??sources, needsTypewriter: !recovered, runId, automationPending: false, at: priorReport?.at??answeredAt, ...(automation ? { automation } : {}), ...(workbenchCard ? { workbench: workbenchCard } : {}), ...(reportCard) });
            }
            return next;
          });
          // 「立即执行」插的那条运行记录：正文是这次 AI 产出的结果（单行预览），
          // 落点换成刚写进会话的这条结果消息 —— 图钉跳回来正好停在结果上。
          // store 是同步算完再推给 React 的，这里读到的就是上面刚写回去的那一份。
          settleRunRecord();
          saveAnswer();
        } else if (event.type === "run.error") {
          const message = typeof event.data.message === "string" ? event.data.message : "模型调用失败";
          const automationKey = `${convId}:${runId}`;
          pendingAutomation.current.delete(automationKey);
          launchAutomation.current.delete(automationKey);
          // 「立即执行」那条记录还没来得及拿到结果就失败了：状态改失败、正文写清原因，
          // 别把这次指令一直留在记录里冒充结果。
          failRunRecord(message);
          clearProcessAndFail();
          if (activeHistoryIdRef.current === convId) toast.error(message);
        }
      };

      // 请求生命周期（AbortController、事件守卫、连接结束后的四种结局）交给服务；
      // 这里只负责把收尾结果写回消息和自动化卡片缓存。
      const takePendingCard = () => {
        const automationKey = `${convId}:${runId}`;
        const card = pendingAutomation.current.get(automationKey);
        pendingAutomation.current.delete(automationKey);
        launchAutomation.current.delete(automationKey);
        return card;
      };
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
            operationConfirmed = Boolean(saved && session === currentCloudSession() && session?.hasOperation(convId, operation.operationId));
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
        callbacks: {
          onEvent: handleEvent,
          onBodyOnly: () => {
            if (automationRejected || !sameOwner()) return;
            // 正文写完、追问没来：正文保留并收尾，不按失败处理。
            const card = takePendingCard();
            applyToConversation(convId, prev => finalizeBodyOnlyMessages(prev, { runId, automation: card }));
            // 正文是真的：记录也换成这段真实结果，别停在任务指令上。
            settleRunRecord();
            saveAnswer();
          },
          onFailed: () => {
            takePendingCard();
            clearProcessAndFail(true);
          },
          // 连接在事件到达前就失败了（凭证失效 / 服务端报错）：这时没有 run.error，
          // 运行记录还挂着「成功」，必须在这里改成失败并写明原因。
          onError: message => {
            failRunRecord(message);
            if (activeHistoryIdRef.current === convId) toast.error(message);
          },
        },
      });
      return;
    }

    // 以下为演示态：PPT 生成 / OneDrive / Outlook 卡片仍使用本地脚本
    generationRuns.schedule(convId, runId, () => {
      if (shouldGeneratePpt) {
        applyToConversation(convId, prev => {
          const next = [...prev];
          const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
          if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
          next.push({ role: "ai", needsTypewriter: true, at: Date.now(), text: "好的，我来帮您生成PPT。需要先确认演示场景、受众、页数和风格，以便提供针对性的内容结构。", followUps: PPT_FOLLOW_UPS });
          return next;
        });
        generationRuns.schedule(convId, runId, () => { if (activeHistoryIdRef.current === convId) setStage("requirement"); }, 400);
      } else if (cardDemo) {
        applyToConversation(convId, prev => {
          const next = [...prev];
          const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
          if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
          // 搜索卡片本身就是「来源」：用真实返回的条目数作为来源徽标数量，不再写死 9。
          next.push(cardDemo === "outlook"
            ? { role: "ai", needsTypewriter: true, at: Date.now(), text: "查到了以下邮件，共 3 封。", outlookMails: OUTLOOK_SAMPLE, sources: OUTLOOK_SAMPLE.map(m => ({ title: m.title, kind: "outlook" })), followUps: OUTLOOK_FOLLOW_UPS }
            : { role: "ai", needsTypewriter: true, at: Date.now(), text: "在 OneDrive 里找到 3 个相关文件。", oneDriveFiles: ONE_DRIVE_SAMPLE, sources: ONE_DRIVE_SAMPLE.map(f => ({ title: f.name, kind: "onedrive" })), followUps: ONEDRIVE_FOLLOW_UPS });
          return next;
        });
      }
      // 演示链路跑完：这一轮不再生成中，发送按钮恢复。
      generationRuns.clearState(convId, runId);
    }, 15000);
  };

  return { handleSend, pendingAutomation, launchAutomation, pendingRunRecord, realToolMode, confirmedByRound };
}
