import type { Dispatch, SetStateAction } from "react";
import type { AgentEvent } from "../agent-client";
import type { useLocale } from "../i18n";
import { toast } from "../toast";
import type { AgentStreamCallbacks } from "./agent-stream";
import { AUTOMATION_FOLLOW_UPS, type createAutomationRun } from "./chat-send-automation";
import { receiveReportFile, takeReadyReportFiles, confirmReportJob, buildReportCompletion, type ReadyReportFiles } from "./chat-send-report";
import type { createWorkbenchRun } from "./chat-send-workbench";
import { flushCloudHistory } from "./cloud-conversations";
import { findLastIndex } from "./conversation-state";
import { applyExecutionEvent } from "./execution-events";
import { finalizeBodyOnlyMessages } from "./generation-state";
import { intentRoundsOf } from "./intent-confirmation";
import { isReportExtension, type ReportExtension, type ReportFileEvent } from "./report-file";
import { backgroundReportText, inlineReportText, reportFormatsOf, reportPlainText } from "./report-message-projection";
import type { ReportExportRequest } from "./report-jobs";
import type { HistoryItem, IntentConfirmation, IntentQuestion, Message } from "./types";

type ApplyToConversation = (id: number, update: (messages: Message[]) => Message[]) => void;

export function createFailedRunCleanup(convId: number, applyToConversation: ApplyToConversation) {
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

  return clearProcessAndFail;
}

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

type RunEventInput = {
  convId: number;
  runId: number;
  text: string;
  processStarted: number;
  sameScope: () => boolean;
  finalizeSaveEvidence: () => void;
  // 保留发送时的同一个对象，材料读取完成后才会确定 materialTurn。
  replyOrigin: Readonly<Required<Pick<Message, "contextScope" | "replyToOperationId" | "materialTurn">>>;
  isOperationConfirmed: () => boolean;
  persistLocalApproval: () => void;
  applyToConversation: ApplyToConversation;
  setHistory: Dispatch<SetStateAction<HistoryItem[]>>;
  activeHistoryIdRef: { readonly current: number | null };
  realToolMode: { current: Map<number, boolean> };
  confirmedByRound: { current: Map<string, number> };
  readyReportFiles: ReadyReportFiles;
  reportOwner: string | null;
  reportExport: ReportExportRequest | undefined;
  modelRequest: { token: string } | null;
  t: ReturnType<typeof useLocale>["t"];
  isRetry: boolean;
  retryBase: Message[];
  retryFrom: number | undefined;
  clearProcessAndFail: (keepPartial?: boolean) => void;
} & Pick<ReturnType<typeof createWorkbenchRun>, "getWorkbenchCard" | "clearWorkbenchIntent" | "handleWorkbenchEvent" | "closeConfirmedFailure">
  & ReturnType<typeof createAutomationRun>;

// 每次真实发送独立创建回调，仍由原请求控制器负责连接和轮次守卫。
export function createChatRunCallbacks({
  convId, runId, text, processStarted, sameScope, replyOrigin, finalizeSaveEvidence, isOperationConfirmed, persistLocalApproval,
  applyToConversation, setHistory, activeHistoryIdRef, realToolMode, confirmedByRound, readyReportFiles,
  reportOwner, reportExport, modelRequest, t, isRetry, retryBase, retryFrom, clearProcessAndFail,
  getWorkbenchCard, clearWorkbenchIntent, handleWorkbenchEvent, closeConfirmedFailure,
  settleRunRecord, failRunRecord, isAutomationRejected, handleAutomationToolResult,
  completeAutomation, readPendingCard, clearPendingCards, takePendingCard,
}: RunEventInput): AgentStreamCallbacks {
  let aiAppended = false;
  let fullText = "";
  let answerStarted = false;
  const generatedReportFormats: ReportExtension[] = [];
  let inlineReportReceived = false;
  let pendingReportFormats: ReportExtension[] = [];
  const reportText = (text: string, artifacts: Message["artifacts"] = [], sources?:Message["sources"]) => inlineReportReceived
    ? inlineReportText(text, generatedReportFormats, artifacts, sources)
    : pendingReportFormats.length ? backgroundReportText(text, pendingReportFormats, sources) : text;
  // 结果自检结论：verify.result 在 answer.start 之前就到，先存着，建消息时带上
  let verifyState: Message["verify"];

  const saveAnswer = () => {
    if (!isOperationConfirmed() || !sameScope()) return;
    // 同步 store 先于 React 提交，不能等待下一次防抖才写入完成的正文。
    persistLocalApproval();
    void flushCloudHistory();
  };
  const handleEvent = (event: AgentEvent) => {
    if (!sameScope() || isAutomationRejected()) return;
    if (event.type === "approval.required") {
      const data = event.data as Record<string, unknown>;
      const approval = { threadId: String(data.threadId), approvalId: String(data.approvalId), label: String(data.label), summary: String(data.summary), status: "pending" as const, targetName: typeof data.targetName === "string" ? data.targetName : undefined, conversationKey: typeof data.conversationKey === "string" ? data.conversationKey : undefined };
      applyToConversation(convId, prev => {
        const existing = findLastIndex(prev, message => message.role === "ai" && message.runId === runId);
        if (existing >= 0) return prev.map((message, index) => index === existing ? { ...message, approval } : message);
        return [...prev, { role: "ai", ...replyOrigin, text: "", approval, runId, instant: true }];
      });
      if (typeof data.conversationKey === "string") setHistory(items => items.map(item => item.id === convId ? { ...item, conversationKey: data.conversationKey as string } : item));
    }
    if (event.type === "tool.result") {
      const result = event.data as Record<string, unknown>;
      if (result.name==="report" && result.output && typeof result.output==="object") {
        const output = result.output as {formats?: unknown; files?: unknown; background?: { accepted?: boolean; uncertain?: boolean }};
        if (output.background?.accepted || output.background?.uncertain) pendingReportFormats=reportFormatsOf(output.formats);
        else if (!output.background && Array.isArray(output.files) && output.files.length) inlineReportReceived=true;
      }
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
    if (handleWorkbenchEvent(event)) return;
    applyExecutionEvent(event, { convId, text, applyToConversation, realToolMode, confirmedByRound });
    if (event.type === "verify.result") {
      verifyState = {
        ok: event.data.ok === true,
        retried: event.data.retried === true,
        note: typeof event.data.note === "string" ? event.data.note : "",
      };
    } else if (event.type === "tool.result") {
      if (handleAutomationToolResult(event)) return;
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
        // 从弹窗发起创建时卡片要等 run.end 兜底生成，这期间也别先出操作项。
        const { pendingCard, cardPending } = readPendingCard();
        const workbench = getWorkbenchCard();
        if (!next.some(m => m.role === "ai" && m.streaming)) next.push({ role: "ai", ...replyOrigin, text: "", instant: true, streaming: true, needsTypewriter: true, runId, ...(workbench ? { workbench } : {}), ...(pendingCard ? { automation: pendingCard } : {}), ...(cardPending ? { automationPending: true } : {}), ...(verifyState ? { verify: verifyState } : {}) });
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
          const displayed = reportText(fullText,next[idx].artifacts);
          next[idx] = { ...next[idx], text: displayed, ...(displayed!==fullText?{plainText:reportPlainText(displayed)}:{}), instant: true, needsTypewriter: true };
        } else {
          aiAppended = true;
          const { pendingCard, cardPending } = readPendingCard();
          const workbench = getWorkbenchCard();
          const displayed = reportText(fullText);
          next.push({ role: "ai", ...replyOrigin, text: displayed, ...(displayed!==fullText?{plainText:reportPlainText(displayed)}:{}), instant: true, streaming: true, needsTypewriter: true, runId, ...(workbench ? { workbench } : {}), ...(pendingCard ? { automation: pendingCard } : {}), ...(cardPending ? { automationPending: true } : {}), ...(verifyState ? { verify: verifyState } : {}) });
        }
        return next;
      });
    } else if (event.type === "report.file") {
      inlineReportReceived = true;
      const generated = receiveReportFile({ data: event.data as ReportFileEvent, reportOwner, sameScope, modelRequest, convId, runId,
        readyReportFiles, activeHistoryIdRef, applyToConversation, t });
      if (isReportExtension(generated) && !generatedReportFormats.includes(generated)) generatedReportFormats.push(generated);
    } else if (event.type === "answer.end") {
      // 正文已发完，推荐追问还在服务端生成：先标记 bodyDone，
      // 打字机收尾后操作项立即出现，不再跟推荐问题一起出来。
      // 正文结束＝整轮生成结束：恢复发送按钮，不因为推荐追问还在生成就一直是「暂停生成」。
      // 来源随 answer.end 一起提前到达（工具阶段就收齐了）：这里就挂到消息上，
      // 让来源徽标和操作项同时出现，不再等到 run.end（要等推荐追问）才冒出来。
      const sources = Array.isArray(event.data.sources) && event.data.sources.length ? event.data.sources : undefined;
      const answeredAt = Date.now();
      const confirmedReport = confirmReportJob(reportExport, event.data.reportJobKey);
      applyToConversation(convId, prev => {
        const next = [...prev];
        const idx = findLastIndex(next, m => m.role === "ai" && m.streaming);
        if (idx !== -1) next[idx] = { ...next[idx], bodyDone: true, at: next[idx].at ?? answeredAt, ...(sources ? { sources } : {}), ...confirmedReport };
        return next;
      });
      finalizeSaveEvidence();
      saveAnswer();
    } else if (event.type === "run.end") {
      if (event.data.questionRequired) {
        // 需要用户确认/追问时不开工作台分栏，等确认提交后再进入构建流程
        clearWorkbenchIntent();
        const data = event.data.questionRequired as { id: string; questions: IntentQuestion[]; intro?: string; continuation?: IntentConfirmation["continuation"] };
        const intentConfirmation: IntentConfirmation = { id: data.id, questions: data.questions, answers: {}, current: 0, status: "pending", ...(typeof data.intro==="string"?{intro:data.intro}:{}), ...(data.continuation ? { continuation: data.continuation } : {}) };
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
            return [...next, { role: "ai", ...replyOrigin, text: intro, runId, processDurationMs: Date.now() - processStarted, intentConfirmation }];
          }
          // 首轮就调过工具再弹卡（如 create_automation 缺参）：这条过程也要打上 waitingIntentId，
          // 让提交回答时沿用同一条过程，而不是另起第二条「用时 X 秒」。
          const next = realToolMode.current.get(convId)
            ? prev.map(message => message.role === "process" && message.runId === runId && message.thinking
              ? { ...message, thinking: false, processDurationMs: Date.now() - processStarted, waitingIntentId: data.id } : message)
            : prev.filter(message => !(message.role === "process" && message.runId === runId && message.thinking));
          return [...next, { role: "ai", ...replyOrigin, text: intro, runId, processDurationMs: Date.now() - processStarted, intentConfirmation }];
        });
        persistLocalApproval();
        return;
      }
      const rawFinalText = typeof event.data.text === "string" && event.data.text ? event.data.text : fullText;
      const reportArtifacts = takeReadyReportFiles(readyReportFiles, reportOwner);
      // 来源只有服务端真实下发且非空时才落到消息；无来源的回答不带此字段，徽标不显示。
      const sources = Array.isArray(event.data.sources) && event.data.sources.length ? event.data.sources : undefined;
      const finalText = reportText(rawFinalText,reportArtifacts,sources);
      const plainText = finalText!==rawFinalText ? reportPlainText(finalText)
        : typeof event.data.plainText === "string" && event.data.plainText ? event.data.plainText : undefined;
      // 推荐追问由服务端按当前回答生成；没有就不显示，不再兜底到万金油模板。
      const followUps = Array.isArray(event.data.followUps)
        ? event.data.followUps.filter((q): q is string => typeof q === "string" && Boolean(q.trim())).slice(0, 3)
        : [];
      const hadRealTools = realToolMode.current.get(convId) === true;
      const processDurationMs = Date.now() - processStarted;
      // 本轮真的创建了自动化任务：卡片挂在回答下方，延展问题换成任务相关那三条
      // （模型生成追问时还不知道卡片的存在，给不出「执行记录在哪看」这类问题）。
      const completion = completeAutomation();
      if (completion.rejected) return;
      const automation = completion.automation;
      // 工作台任务：构建完成后把卡片挂到回答下方（名称取本轮请求，日期取当天）
      const workbenchCard = getWorkbenchCard();
      const { recovered, priorReport, reportCard } = buildReportCompletion({
        reportExport, reportJobKey: event.data.reportJobKey, reportJobExisting: event.data.reportJobExisting,
        reportArtifacts, finalText, isRetry, retryBase, retryFrom,
      });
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
          next.push({ role: "ai", ...replyOrigin, text: content, plainText: priorReport?.plainText??plainText, followUps: follow, followUpsReady: true, instant: true, sources:priorReport?.sources??sources, needsTypewriter: !recovered, runId, automationPending: false, at: priorReport?.at??answeredAt, ...(automation ? { automation } : {}), ...(workbenchCard ? { workbench: workbenchCard } : {}), ...(reportCard) });
        }
        return next;
      });
      // 「立即执行」插的那条运行记录：正文是这次 AI 产出的结果（单行预览），
      // 落点换成刚写进会话的这条结果消息 —— 图钉跳回来正好停在结果上。
      // store 是同步算完再推给 React 的，这里读到的就是上面刚写回去的那一份。
      finalizeSaveEvidence();
      settleRunRecord();
      saveAnswer();
    } else if (event.type === "run.error") {
      const message = typeof event.data.message === "string" ? event.data.message : "模型调用失败";
      clearPendingCards();
      // 「立即执行」那条记录还没来得及拿到结果就失败了：状态改失败、正文写清原因，
      // 别把这次指令一直留在记录里冒充结果。
      failRunRecord(message);
      clearProcessAndFail();
      if (activeHistoryIdRef.current === convId) toast.error(message);
    }
  };

  return {
    onEvent: handleEvent,
    onSettled: readyReportFiles.close,
    onBodyOnly: () => {
      if (isAutomationRejected() || !sameScope()) return;
      // 正文写完、追问没来：正文保留并收尾，不按失败处理。
      const card = takePendingCard();
      applyToConversation(convId, prev => finalizeBodyOnlyMessages(prev, { runId, automation: card }));
      // 正文是真的：记录也换成这段真实结果，别停在任务指令上。
      finalizeSaveEvidence();
      settleRunRecord();
      saveAnswer();
    },
    onFailed: () => {
      if (!sameScope()) return;
      closeConfirmedFailure();
      takePendingCard();
      clearProcessAndFail(true);
    },
    // 连接在事件到达前就失败了（凭证失效 / 服务端报错）：这时没有 run.error，
    // 运行记录还挂着「成功」，必须在这里改成失败并写明原因。
    onError: message => {
      if (!sameScope()) return;
      failRunRecord(message);
      if (activeHistoryIdRef.current === convId) toast.error(message);
    },
  };
}
