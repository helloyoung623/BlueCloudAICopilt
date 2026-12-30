import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { AgentEvent } from "../agent-client";
import { runDurationText } from "../automation/run-preview.ts";
import type { AutomationLaunch } from "../automation/launch";
import { condenseAutomationTitle } from "../automation-title";
import type { AutomationTask, ScheduleState } from "../components/automation/types";
import { summarizeSchedule, resolveAutomationIcon, buildDefaultSchedule, runResultPreview } from "../components/automation/utils";
import type { ConversationStore } from "./conversation-store";
import { automationSlots, insertAutomation, type sendOperation } from "./send-operation.ts";
import type { Message } from "./types";
import { currentCloudSession, sanitizeAutomationTasks } from "../automation/cloud-automation";
import { saveJSON, scopedKeyFor } from "../mode-data";
import { APP_AUTOMATION_KEY } from "../mode-snapshot";
import type { SaveEvidence } from "./save-evidence";

// 自动化任务不再由前端关键词拦截：是不是「要创建一个定时任务」由模型自己判断，
// 条件不齐时模型先追问，齐了才调 create_automation 工具。前端只接工具结果落库。
// 下面三条是任务卡片下方固定的延展问题（与「自动化任务」页创建入口保持一致）。
export const AUTOMATION_FOLLOW_UPS = [
  "这个任务的执行记录在哪里查看？",
  "把执行时间改成每天 09:00",
  "给这个任务设置一个结束时间",
];

// 工具返回的自动化任务参数（server/tools.mjs 的 buildAutomation）→ 前端任务卡片结构
// icon：服务端拿 AI 给的关键词去 icons.kubai.design 检索到的图标（url 走 /api/icon 代理）
type AgentAutomationOutput = { created: boolean; missing?: string[]; question?: string; automation?: { title: string; goal: string; cycle: string; time: string; weekdays: string[]; monthDays: string[]; icon?: { name: string; url: string; page?: string; matched?: string[] } } };

// 「新建自动化任务」弹窗发起的一轮：seed 给服务端补参数，meta 用来还原任务与卡片。
export type LaunchAutomationPayload = {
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

type AutomationRefs = {
  pendingAutomation: MutableRefObject<Map<string, NonNullable<Message["automation"]>>>;
  launchAutomation: MutableRefObject<Map<string, LaunchAutomationPayload>>;
};

// 原有弹窗参数/重试来源只在同一轮的 Map 项登记，调用方仍拥有该 Map。
export function registerAutomationLaunch({
  priorSend, options, convId, runId, launchAutomation,
}: Pick<AutomationRefs, "launchAutomation"> & {
  priorSend: Message | undefined; options?: { launch?: LaunchAutomationPayload }; convId: number; runId: number;
}) {
  const savedLaunch = priorSend?.automationLaunch;
  const launchRequest = options?.launch ?? (savedLaunch ? {
    seed: savedLaunch.seed, meta: { ...savedLaunch.meta, attachments: priorSend?.attachments },
  } : undefined);
  if (launchRequest) launchAutomation.current.set(`${convId}:${runId}`, launchRequest);
  return launchRequest;
}

// operation 的生成继续在主发送编排；只初始化本轮自动化位置和回执引用。
export function prepareAutomationReplay({ priorSend, operation, convId, demoMode }: {
  priorSend: Message | undefined; operation: ReturnType<typeof sendOperation>; convId: number; demoMode: boolean;
}) {
  const automationActions = Array.isArray(priorSend?.automationActions) ? [...priorSend.automationActions] : [];
  const replayAutomation = automationActions.length > 0;
  const receipts = { ...priorSend?.automationReceipts };
  const nextAutomationId = automationSlots(operation, convId, demoMode, automationActions);
  return { automationActions, replayAutomation, receipts, nextAutomationId };
}

export function takePreviousAutomationCard({ previousRunId, convId, pendingAutomation, launchAutomation }: AutomationRefs & {
  previousRunId: number | undefined; convId: number;
}) {
  const previousKey = previousRunId !== undefined ? `${convId}:${previousRunId}` : undefined;
  const previousCard = previousKey ? pendingAutomation.current.get(previousKey) : undefined;
  if (previousKey) {
    pendingAutomation.current.delete(previousKey);
    launchAutomation.current.delete(previousKey);
  }
  return previousCard;
}

type AutomationRunInput = AutomationRefs & ReturnType<typeof prepareAutomationReplay> & {
  convId: number;
  runId: number;
  processStarted: number;
  operation: ReturnType<typeof sendOperation>;
  pendingRunRecord: MutableRefObject<Map<number, { taskId: string; messageIndex: number; recordId?: string }>>;
  conversationStore: Pick<ConversationStore, "getState">;
  applyTasks: Dispatch<SetStateAction<AutomationTask[]>>;
  applyToConversation: (id: number, update: (messages: Message[]) => Message[]) => void;
  clearProcessAndFail: (keepPartial?: boolean) => void;
  persistLocalApproval: () => void;
  sameScope: () => boolean;
  markSave: SaveEvidence;
  cloudOwner: string | null;
  demoMode: boolean;
};

// 每个真实run的唯一业务闭包，沿用原 Map 和动作/回执引用，不创建第二份状态。
export function createAutomationRun({
  convId, runId, processStarted, operation, pendingAutomation, launchAutomation, pendingRunRecord,
  conversationStore, applyTasks, applyToConversation, clearProcessAndFail, persistLocalApproval,
  sameScope, markSave, cloudOwner, demoMode,
  automationActions, replayAutomation, receipts, nextAutomationId,
}: AutomationRunInput) {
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
        ? { ...record, text, duration: runDurationText(Date.now() - processStarted), messageIndex: answerIndex }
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
        ? { ...record, status: "失败", text: `本轮执行失败：${runResultPreview(reason)}`, duration: runDurationText(Date.now() - processStarted) }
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
    let snapshot: AutomationTask[] = [];
    applyTasks(current => {
      const saved = insertAutomation(current, candidate, receipts, replayAutomation);
      card = saved.card;
      snapshot = saved.tasks;
      return saved.tasks;
    });
    if (card) {
      receipts[candidate.id] = "applied";
      const actions = [...automationActions];
      applyToConversation(convId, messages => messages.map(message =>
        message.role === "user" && message.operationId === operation.operationId
          ? { ...message, automationActions: actions, automationReceipts: { ...receipts, ...message.automationReceipts } } : message));
      persistLocalApproval();
      markSave("自动化任务", candidate.id, "pending");
      if (cloudOwner) {
        const session = currentCloudSession();
        const desired = sanitizeAutomationTasks(snapshot);
        const target = desired.find(task => task.id === candidate.id);
        if (!session || session.owner !== cloudOwner || !target || !sameScope()) {
          markSave("自动化任务", candidate.id, "unknown");
        } else if (session.hasConfirmedTask(target)) {
          markSave("自动化任务", candidate.id, "confirmed");
        } else {
          session.queue(desired);
          void session.flush().then(() => {
            if (!sameScope() || currentCloudSession() !== session) return;
            markSave("自动化任务", candidate.id, session.hasConfirmedTask(target) ? "confirmed" : "unknown");
          }).catch(() => markSave("自动化任务", candidate.id, "unknown"));
        }
      } else {
        // Demo remains its existing browser-session store; do not claim cloud durability.
        markSave("自动化任务", candidate.id, saveJSON(scopedKeyFor(demoMode, APP_AUTOMATION_KEY), snapshot) ? "confirmed" : "unknown");
      }
    }
    return card;
  };
  const handleAutomationToolResult = (event: Pick<Extract<AgentEvent, { type: "tool.result" }>, "data"> | { data: Record<string, unknown> }): boolean => {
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
        if (!taskId) { rejectAutomation(); return true; }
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
        if (!card) { rejectAutomation(); return true; }
        pendingAutomation.current.set(`${convId}:${runId}`, card);
      }
    }
    return false;
  };

  const completeAutomation = () => {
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
    if (!automation && launch) { rejectAutomation(); return { rejected: true } as const; }
    return { rejected: false, automation } as const;
  };

  const readPendingCard = () => {
    const pendingCard = pendingAutomation.current.get(`${convId}:${runId}`);
    const cardPending = !pendingCard && launchAutomation.current.has(`${convId}:${runId}`);
    return { pendingCard, cardPending };
  };

  const clearPendingCards = () => {
    const automationKey = `${convId}:${runId}`;
    pendingAutomation.current.delete(automationKey);
    launchAutomation.current.delete(automationKey);
  };

  const takePendingCard = () => {
    const automationKey = `${convId}:${runId}`;
    const card = pendingAutomation.current.get(automationKey);
    pendingAutomation.current.delete(automationKey);
    launchAutomation.current.delete(automationKey);
    return card;
  };
  return {
    settleRunRecord, failRunRecord, isAutomationRejected: () => automationRejected,
    handleAutomationToolResult, completeAutomation, readPendingCard, clearPendingCards, takePendingCard,
  };
}
