import { validAnswerQuotes, type AnswerQuote } from "./answer-quotes.mjs";
import { buildChatRequestSnapshot, startChatRequest } from "./chat-send-request";
import { sameContext } from "./turn-context.mjs";
import { createWorkbenchRun } from "./chat-send-workbench";
import { buildQueryProcess } from "./demo-responses";
import { tryHandleDemoImmediate, scheduleDemoResponse } from "./chat-send-demo";
import type { useWorkbench } from "../workbench/use-workbench";
import { type useChatDrafts, type PendingSentDraft, EMPTY_INPUT_TOKENS, EMPTY_ATTACHMENTS } from "./use-chat-drafts";
import { useRef } from "react";
import type { TaskArtifact } from "../components/task-artifacts";
import { createReportReadyCache } from "./report-ready-cache.ts";
import { useLocale } from "../i18n";
import { currentModelRequest, ensureDemoModelResult } from "../model-store";
import type { ChatAttachment } from "../components/attachment-tray";
import { toast } from "../toast";
import { createFailedRunCleanup, createChatRunCallbacks } from "./chat-send-events";
import { createSaveEvidence } from "./save-evidence";
import { registerAutomationLaunch, prepareAutomationReplay, takePreviousAutomationCard, createAutomationRun, type LaunchAutomationPayload } from "./chat-send-automation";
import { resolveCardSample } from "./shortcut-routing.ts";
import { detectIntent } from "../../../server/intent.mjs";
import type { AutomationTask } from "../components/automation/types";
import type { HistoryItem, Message } from "./types";
import { intentRoundsOf } from "./intent-confirmation";
import { findLastIndex, freezePreviousMessages, retryUserMessages } from "./conversation-state";
import { isLocalFileDeletionRequest, parseLocalConversationDeletionIntent, parseLocalDeletionReference } from "./browser-deletion";
import { tryHandleLocalDeletion } from "./chat-send-local-deletion";
import { finalizeInterruptedMessages, isGenerating } from "./generation-state";
import type { useGenerationRuns } from "./use-generation-runs";
import { sendOperation } from "./send-operation.ts";
import { newReportExport } from "./report-jobs";
import type { PptStage, PptPageCount } from "../ppt/types";
import { inputDraftScopeKey } from "./input-drafts";
import { cloudConversationAccount } from "./cloud-conversations";
import type { ProjectItem } from "../projects/types";
import type { ArtifactStore } from "../workbench/artifact";
import { useDemoMode } from "../demo-mode";
import { getDemoMode } from "../mode-data.ts";
import { captureSendTarget, type ConversationStore } from "./conversation-store";

type SendOptions = {
  inputTokens?: Message["inputTokens"];
  answerQuotes?: AnswerQuote[];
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
  pptPages: PptPageCount;
  setPptGeneration: (enabled: boolean) => void;
  setStage: (stage: PptStage) => void;
};

export function useChatSend({
    drafts, workbench, artifactStore, conversationStore, generationRuns, applyToConversation,
    setHistory, activeHistoryIdRef, nextHistoryId, setActiveHistoryId, activeProjectId,
    selectedProjectId, setSelectedProjectId, setActiveProjectId, projectsRef,
    modeSwitchSeq, persistLocalApproval, applyTasks, detailContentRef, workbenchMode,
    setWorkbenchMode, pptGeneration, pptPages, setPptGeneration, setStage,
}: SendContext) {
  const { t } = useLocale();
  const { hasDemoUsage, consumeDemoUsage, usageNotice } = useDemoMode();
  const {
    draftScopeRef, input, setInput, clearDraftAttachments, inputDraftsRef, inputTokenDraftsRef,
    attachmentSlotsRef, pendingSentDraftsRef, releaseSentDraft, moveDraftToScope,
  } = drafts;
  const {
    applyWorkbenchDoc, setWorkbenchRatio, workbenchRatioRef, setWorkbenchPanelOpen, workbenchPresentationRef,
    setWorkbenchCardSeed, setWorkbenchFailedRun, setWorkbenchPreview, closeWorkbenchPanel, confirmedWorkbenchRef,
    applyWorkbenchSpec, refreshRecentArtifacts,
  } = workbench;
  // 模型调 create_automation 成功时，任务先落库、卡片先缓存；
  // 等这条回答的 run.end 落地，再把卡片挂到对应的 AI 消息上（卡片必须在回复下方）。
  const pendingAutomation = useRef(new Map<string, NonNullable<Message["automation"]>>());
  // 「新建自动化任务」弹窗发起的一轮：带上弹窗里填好的结构化条件。
  // seed 传给服务端（模型不用再追问、参数以用户填写为准），meta 留在前端保证任务与卡片跟弹窗一致。
  const launchAutomation = useRef(new Map<string, LaunchAutomationPayload>());

  // 标记某会话本轮是否已收到真实工具事件：首个 tool.call 到来时清掉本地占位步骤
  const realToolMode = useRef(new Map<number, boolean>());
  // plan.summary 会预置本轮动作（先展示 loading），tool.call 按顺序认领这些动作，
  // 记下每轮已认领数量，避免同一条动作被追加两次。
  const confirmedByRound = useRef(new Map<string, number>());

  // 演示模式「立即执行」刚插进去的运行记录：正文先占位，等这次回答落地后再换成结果预览。
  // 按会话 id 记待收尾的那一条（同一会话连点两次时后一次覆盖前一次）。
  const pendingRunRecord = useRef(new Map<number, { taskId: string; messageIndex: number; recordId?: string }>());


  const handleSend = async (suggestion?: string, sentAttachments: ChatAttachment[] = [], options?: SendOptions) => {
    // 发送目标与草稿清理都绑定「发起发送时」的落点：
    // 拿演示凭证要等一次网络请求，等待期间用户可能切到别的任务并开始输入。
    // 那时既不能清掉新落点的草稿，也不能把这条消息发到新落点去。
    const sendScope = draftScopeRef.current;
    const target = captureSendTarget(conversationStore, options, activeProjectId ?? selectedProjectId, projectsRef);
    const explicitConversationId = options?.conversationId;
    const isNewConversation = target.id === null;
    const { projectId, project, conversation: retryConversation } = target;
    const rawText = suggestion ?? input;
    const text = rawText.trim();
    // 发送时移除开头空白，消息中标签的位置也要相应前移。模型仍只接收正文。
    const leading = rawText.length - rawText.trimStart().length;
    const inputTokens = options?.inputTokens?.map(token => ({
      ...token, start: token.start - leading, end: token.end - leading,
    }));
    if (!text) return;
    const retryIndex = options?.retryFrom;
    const original = typeof retryIndex === "number"
      ? (retryConversation?.messages ?? conversationStore.getState().draft)[retryIndex]
      : undefined;
    const answerQuotes = (original?.answerQuotes ?? (options?.fromInput ? options.answerQuotes : undefined) ?? [])
      .map(q => ({ id: q.id, sourceMessageId: q.sourceMessageId, text: q.text }));
    if (answerQuotes.length && !validAnswerQuotes(answerQuotes)) {
      toast.error(t("引用数量或文字长度超过限制，请缩短引用")); return;
    }
    if (sentAttachments.some(attachment => attachment.status !== "ready")) return;
    // 重试：沿用原用户消息重新跑任务，不追加新消息，也不碰输入框
    const retryFrom = typeof options?.retryFrom === "number" ? options.retryFrom : undefined;
    const isRetry = retryFrom !== undefined;
    const retryCard=retryFrom!==undefined&&original?.hidden ? retryConversation?.messages[retryFrom-1]?.intentConfirmation : undefined;
    const isIntentAnswer = Boolean(options?.intentConfirmationId) || retryCard?.status === "completed";
    // A failed submission remains a response to the same signed card. Never
    // resend only its internal flattened answer as a new independent task.
    const intentContinuation=options?.continuation ?? (retryCard?.status==="completed"&&retryCard.continuation
      ? {token:retryCard.continuation.token,answers:retryCard.answers,skipped:retryCard.questions.some(q=>retryCard.answers[q.id]?.skipped)}
      : undefined);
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

    if (!answerQuotes.length && tryHandleLocalDeletion({
      text, inputTokens, sentAttachments, sendScope, isRetry,
      deletionReference, conversationDeletion, fileDeletion, chargeQuestion,
      conversationStore, projectsRef, modeSwitchSeq, activeProjectId, selectedProjectId,
      nextHistoryId, generationRuns, applyToConversation, setHistory, setActiveHistoryId,
      setInput, clearDraftAttachments, setPptGeneration, setWorkbenchMode,
      setSelectedProjectId, setStage, persistLocalApproval,
    })) return;

    const workbenchRequest = !isIntentAnswer && !isRetry && workbenchMode ? text : null;
    const shouldGeneratePpt = !answerQuotes.length && !isIntentAnswer && !isRetry && (pptGeneration || detectIntent(text).mode === "ppt");
    // 演示入口（模拟失败/模拟提示）、富文本示例、卡片示例都不打真实模型；
    // 其余路径都必须先拿到可用模型 —— 这道拦截放在清空草稿之前，用户输入的内容要原样留在输入框里。
    const sendState: Message["sendState"] = !answerQuotes.length && !isIntentAnswer && text.includes("模拟失败") ? "failed" : !answerQuotes.length && !isIntentAnswer && text.includes("模拟提示") ? "info" : undefined;
    const isRichSample = !answerQuotes.length && !isIntentAnswer && text.includes("富文本示例");
    // 演示模式真实调用智谱：/api/model/demo 换「只允许智谱」的演示凭证（即使浏览器持有完整凭证也不用）；
    // 非演示模式默认 DeepSeek（服务端降级智谱），需已解锁（退出演示模式时验证过）。
    const demoMode = getDemoMode();
    const accountAtSend = cloudConversationAccount();
    const reportOwner = demoMode ? null : accountAtSend;
    const modeSequence = modeSwitchSeq.current;
    const sameOwner = () => modeSequence === modeSwitchSeq.current && demoMode === getDemoMode()
      && accountAtSend === cloudConversationAccount();
    // 快捷入口的示例卡片只在演示模式命中；真实模式这些消息必须走 /api/chat。
    const cardSample = isIntentAnswer || answerQuotes.length ? null : resolveCardSample(text, demoMode);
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
      quoteIds: answerQuotes.map(q => q.id),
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
    if (!target.current()) {
      // 落点已失效。只注销待发送快照，不释放草稿、扣用量或创建操作。
      dropSentDraft();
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
    const retryScope = retryFrom === undefined ? undefined : retryConversation?.messages[retryFrom]?.contextScope;
    if (retryScope && retryConversation && !sameContext(retryScope, {
      demo: demoMode, owner: accountAtSend, conversationId: retryConversation.id,
      projectId: snapshot.conversations.find(item => item.id === retryConversation.id)?.projectId ?? null,
    })) {
      dropSentDraft();
      toast.error(t("模式已切换，请重新发送"));
      return;
    }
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
    const runId = generationRuns.nextRunId();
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
    let conversationId = target.id;
    if (conversationId === null) {
      conversationId = nextHistoryId.current++;
      setHistory(h => [{ id: conversationId as number, title: historyTitle.slice(0, 20), createdAt: Date.now(), messages: [], ...(projectId !== undefined ? { projectId } : {}) }, ...h]);
      // 用户还在原来的落点：照旧切到新会话。等待期间已经切走就别抢他的界面，
      // 新会话照样建好、消息照样写进去，他在侧栏里点得到。
      if (stillAtSendScope) {
        setActiveHistoryId(conversationId);
        setActiveProjectId(projectId ?? null);
      }
    }
    const convId = conversationId;
    const stillInProject = target.stillBound ?? conversationStore.captureScope(convId);
    if (!stillInProject()) return;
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
    const launchRequest = registerAutomationLaunch({ priorSend, options, convId, runId, launchAutomation });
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
    if (tryHandleDemoImmediate({
      convId, text, inputTokens, sentAttachments, demoState, isRichSample, applyToConversation,
    })) return;
    // 搜索结果卡片示例：和普通提问一样先跑执行过程，结束后再返回 OneDrive / Outlook 卡片
    // 首页推荐问题「找出近一周的邮件」也走 Outlook 邮件卡片演示
    const cardDemo = cardSample;
    const useRealAgent = !shouldGeneratePpt && !cardDemo;
    const operation = sendOperation(priorSend);
    const automationReplay = prepareAutomationReplay({ priorSend, operation, convId, demoMode });
    const automationRun = options?.automationRun === true || priorSend?.automationRun === true;
    const reportExport = useRealAgent ? newReportExport(convId, demoMode, operation.operationId) : undefined;
    const contextScope = { demo: demoMode, owner: accountAtSend, projectId: projectId ?? null, conversationId: convId };
    const sendMetadata = {
      ...(useRealAgent ? { ...operation, contextScope } : {}),
      ...(automationRun ? { automationRun: true } : {}),
      ...(reportExport ? { reportExportKey: reportExport.key } : {}),
      ...(launchRequest ? { automationLaunch: {
        seed: launchRequest.seed, meta: { ...launchRequest.meta, attachments: undefined },
      } } : {}),
    };
    const intentCardIndex=isIntentAnswer?ownerMessages.findIndex(m=>m.intentConfirmation?.id===(options?.intentConfirmationId??retryCard?.id)):-1;
    const processText = (intentCardIndex>=0?ownerMessages.slice(0,intentCardIndex).reverse().find(m=>m.role==="user"&&!m.hidden)?.text:undefined) || text || "处理上传的文件";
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
      const previousCard = takePreviousAutomationCard({ previousRunId, convId, pendingAutomation, launchAutomation });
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
      ? { role: "process", text: "", thinking: true, variant: "requirement", runId, pptRun: true }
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
        const hiddenAnswer: Message = { role: "user", text, inputTokens, ...(answerQuotes.length ? { answerQuotes } : {}), at: Date.now(), attachments: sentAttachments, ...sendMetadata, ...(isIntentAnswer ? { hidden: true } : {}) };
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
            answeredIntents: [...intentRoundsOf(waiting), {
              ...answeredRound,
              // 旧工具轮组与这次确认绑定，不再混进新请求的轮号/slots。
              ...(waiting.rounds?.length ? { precedingRounds: waiting.rounds } : {}),
            }],
            waitingIntentId: undefined,
            // 当前请求从空白过程记步骤；之前的工具组已归档到对应确认记录。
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

      const { messages: apiMessages, summary } = buildChatRequestSnapshot({
        isRetry, retryBase, retryFrom, ownerMessages, text, contextScope,
      });
      const sameScope = () => sameOwner() && stillInProject();
      const replyOrigin = { contextScope, replyToOperationId: operation.operationId, materialTurn: !!priorSend?.materialTurn };

      const saveEvidence = createSaveEvidence({
        runId, operationId: operation.operationId, sameScope,
        update: update => applyToConversation(convId, update),
        persist: persistLocalApproval,
      });
      const { getWorkbenchCard, isWorkbenchRun, clearWorkbenchIntent, handleWorkbenchEvent, closeConfirmedFailure } = createWorkbenchRun({
        convId, runId, text, workbenchRequest, reportOwner, sameScope, markSave: saveEvidence.mark, artifactStore, conversationStore,
        activeHistoryIdRef, detailContentRef, applyToConversation,
        applyWorkbenchDoc, setWorkbenchRatio, workbenchRatioRef, setWorkbenchPanelOpen, workbenchPresentationRef,
        setWorkbenchCardSeed, setWorkbenchFailedRun, setWorkbenchPreview, closeWorkbenchPanel, confirmedWorkbenchRef,
        applyWorkbenchSpec, refreshRecentArtifacts,
      });
      const clearProcessAndFail = createFailedRunCleanup(convId, applyToConversation);

      const {
        settleRunRecord, failRunRecord, isAutomationRejected, handleAutomationToolResult,
        completeAutomation, readPendingCard, clearPendingCards, takePendingCard,
      } = createAutomationRun({
        convId, runId, processStarted, operation, pendingAutomation, launchAutomation, pendingRunRecord,
        conversationStore, applyTasks, applyToConversation, clearProcessAndFail, persistLocalApproval,
        sameScope, markSave: saveEvidence.mark, cloudOwner: reportOwner, demoMode,
        ...automationReplay,
      });
      let operationConfirmed = false;
      // 仅这一轮尚未收尾时缓存已经保存的文件，晚到文件直接补挂原回答。
      const readyReportFiles = createReportReadyCache<TaskArtifact>();
      const callbacks = createChatRunCallbacks({
        convId, runId, text, processStarted, sameScope, replyOrigin, finalizeSaveEvidence: saveEvidence.finalize,
        isOperationConfirmed: () => operationConfirmed, persistLocalApproval,
        applyToConversation, setHistory, activeHistoryIdRef, realToolMode, confirmedByRound, readyReportFiles,
        reportOwner, reportExport, modelRequest, t, isRetry, retryBase, retryFrom, clearProcessAndFail,
        getWorkbenchCard, clearWorkbenchIntent, handleWorkbenchEvent, closeConfirmedFailure,
        settleRunRecord, failRunRecord, isAutomationRejected, handleAutomationToolResult,
        completeAutomation, readPendingCard, clearPendingCards, takePendingCard,
      });

      // 请求生命周期（AbortController、事件守卫、连接结束后的四种结局）交给服务；
      // 这里只负责把收尾结果写回消息和自动化卡片缓存。
      startChatRequest({
        generationRuns, convId, runId, apiMessages, modelRequest, demoMode, automationRun,
        launchRequest, workbenchRun: isWorkbenchRun(), options:{...options,continuation:intentContinuation}, conversationStore, reportExport, sameScope,
        reportOwner, operation, setOperationConfirmed: confirmed => { operationConfirmed = confirmed; },
        projectId, project, projectsRef, text, sentAttachments, accountAtSend, t,
        contextScope, summary, answerQuotes,
        markMaterialTurn: () => {
          replyOrigin.materialTurn = true;
          // 先标记原消息再开始流式回答，刷新、重试和定时执行均不得回放文件分析正文。
          applyToConversation(convId, messages => messages.map(message =>
            message.role === "user" && message.operationId === operation.operationId ? { ...message, materialTurn: true } : message));
        },
        callbacks,
      });
      return;
    }

    scheduleDemoResponse({
      convId, runId, shouldGeneratePpt, pptPages, cardDemo, processStarted,
      generationRuns, applyToConversation, activeHistoryIdRef, setStage,
    });
  };

  return { handleSend, pendingAutomation, launchAutomation, pendingRunRecord, realToolMode, confirmedByRound };
}
