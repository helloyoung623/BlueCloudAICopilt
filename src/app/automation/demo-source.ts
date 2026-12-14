// 演示自动化任务的「创建会话」种子与升级。
//
// 演示模式预置的自动化任务（demo-automation-*）原先只写了运行记录，没有对应的
// 创建任务会话，记录也没有 conversationId / messageIndex，导致运行记录的图钉
// 「定位到消息位置」找不到落点，只会提示「该任务已删除」。
//
// 这里把「创建会话」和「运行记录落点」放在同一处生成：一条会话里先有创建任务的
// 两轮消息（用户请求 + 带自动化卡片的回复），再有每次运行的提问与回复；每条运行
// 记录的 messageIndex 精确指向该次运行「真实发出去的那条消息」。这样点图钉跳回来时，
// 创建记录和运行记录在同一条会话里都能看到，且记录正文与消息正文完全一致。
//
// 口径：运行记录正文 = 这次执行真正发送的消息（任务指令本身），
// 不是「按任务要求执行：…」这类结果摘要；AI 回复 = 该次执行的模拟结果
// （简报 / 复盘报告 / 竞品清单，见 demo-results.ts）。
//
// 纯函数模块，不依赖 React / localStorage，浏览器与 Node 单测都能直接导入。

import type { HistoryItem, Message } from "../chat/types.ts";
import type { AutomationTask, RunRecord } from "../components/automation/types.ts";
import { demoRunResult } from "./demo-results.ts";

// 演示种子任务对应的固定会话 id。高段位避开侧栏示例（9101+）与资料库来源任务。
const SOURCE_IDS: Record<string, number> = {
  "demo-automation-1": 9201,
  "demo-automation-2": 9202,
  "demo-automation-3": 9203,
};

export type DemoAutomationSourceResult = {
  conversations: HistoryItem[];
  tasks: AutomationTask[];
  // 本次真正补了来源会话的任务 id（用于调用方决定是否落盘）
  addedConversations: HistoryItem[];
  changed: boolean;
};

// 旧数据里的占位回复：升级时就地换成真实结果，不留「已按任务要求执行完毕」这种空话。
const PLACEHOLDER_ANSWER = /^(已按任务要求执行完毕|已按任务要求完成本轮执行)/;

/** 这次执行真正发出去的消息：任务指令本身（压掉多余空白，不改内容）。 */
function sentText(task: AutomationTask): string {
  return task.prompt.trim().replace(/\s+/g, " ");
}

const hasRun = (record: RunRecord): boolean => record.status !== "未执行" && Boolean(record.duration);

/**
 * 把一条任务的运行记录和会话消息对齐：
 * 1. 已有落点（在这个会话里）→ 只校正正文：记录正文回到「发送的消息」，
 *    紧随其后的占位回复换成真实结果，落点不动；
 * 2. 缺落点且有耗时 → 按时间先后追加「发送的消息 + 真实结果」，回填落点；
 * 3. 落点在别的会话（例如「立即执行」新开的会话）→ 尊重现状，一律不碰。
 */
function syncRunMessages(
  conversation: HistoryItem,
  task: AutomationTask,
): { conversation: HistoryItem; records: RunRecord[]; changed: boolean } {
  const sent = sentText(task);
  const messages = [...conversation.messages];
  let changed = false;
  const pending: RunRecord[] = [];

  const synced = (task.records ?? []).map(record => {
    if (record.conversationId !== undefined) {
      // 落点不完整、或落在别的会话（「立即执行」新开的会话）：尊重现状，不碰。
      if (record.messageIndex === undefined || record.conversationId !== conversation.id) return record;

      const index = record.messageIndex;
      const node = messages[index];
      if (node?.role === "user" && node.text !== sent) {
        messages[index] = { ...node, text: sent };
        changed = true;
      }
      // 运行消息成对出现：发送的消息后面紧跟的就是这次执行的结果。
      const answer = messages[index + 1];
      if (answer?.role === "ai" && PLACEHOLDER_ANSWER.test(answer.text ?? "")) {
        messages[index + 1] = { ...answer, text: demoRunResult(task.id, record.time, task.prompt) };
        changed = true;
      }
      if (record.text === sent) return record;
      changed = true;
      return { ...record, text: sent };
    }
    if (hasRun(record)) pending.push(record);
    return record;
  });

  // 会话里的消息按时间先后排，列表仍按「最新在上」展示。
  const ordered = [...pending].sort((a, b) => a.time.localeCompare(b.time));
  const indexById = new Map<string, number>();
  for (const record of ordered) {
    indexById.set(record.id, messages.length);
    messages.push(
      { role: "user", text: sent, instant: true },
      { role: "ai", text: demoRunResult(task.id, record.time, task.prompt), instant: true },
    );
    changed = true;
  }

  const records = synced.map(record => {
    const index = indexById.get(record.id);
    if (index === undefined) return record;
    return { ...record, text: sent, conversationId: conversation.id, messageIndex: index };
  });

  return {
    conversation: changed ? { ...conversation, messages } : conversation,
    records,
    changed,
  };
}

function pickFreeId(preferred: number, used: ReadonlySet<number>): number {
  let id = preferred;
  while (used.has(id)) id += 1;
  return id;
}

/**
 * 给一条演示自动化任务造一条「创建会话」，并把运行记录补上落点。
 * 已有真实落点的记录保持落点不变，只校正正文与真实结果。
 */
export function buildDemoAutomationSource(
  task: AutomationTask,
  conversationId: number,
): { conversation: HistoryItem; records: RunRecord[] } {
  const created: HistoryItem = {
    id: conversationId,
    title: task.title,
    messages: [
      {
        role: "user",
        text: `帮我建个自动化任务：${task.prompt}（${task.cycle}执行）`,
        instant: true,
      },
      {
        role: "ai",
        text: `已为你创建自动化任务「${task.title}」，将按设定周期自动执行。`,
        automation: {
          taskId: task.id,
          title: task.title,
          cycle: task.cycle,
          description: task.description,
          icon: task.icon,
          iconUrl: task.iconUrl,
          status: task.status,
          schedule: task.schedule,
          prompt: task.prompt,
        },
        instant: true,
      },
    ] satisfies Message[],
    createdAt: 1765000000000 + conversationId,
  };
  const synced = syncRunMessages(created, task);
  return { conversation: synced.conversation, records: synced.records };
}

/**
 * 幂等地给演示种子任务补齐创建会话与运行记录落点。
 *
 * - 只处理 id 命中 SOURCE_IDS 的预置演示任务；用户自己新建的任务一律不碰。
 * - 没有 sourceConversationId：新建创建会话 + 回填全部落点（首次种子 / 极老数据）。
 * - 已有 sourceConversationId：会话还在就就地补齐「缺落点」的运行记录，并把旧文案
 *   校正成真实发送内容与真实结果（合并前落盘的数据就是这么升级的）；
 *   会话被用户删了则不复活，点图钉按既有逻辑提示已删除。
 * - 已有落点且不在本会话的记录（用户点过「立即执行」开的新会话）尊重现状。
 */
export function ensureDemoAutomationSources(
  conversations: readonly HistoryItem[],
  tasks: readonly AutomationTask[],
): DemoAutomationSourceResult {
  const nextConversations = [...conversations];
  let nextTasks = [...tasks];
  const usedIds = new Set(nextConversations.map(item => item.id));
  const addedConversations: HistoryItem[] = [];
  let changed = false;

  for (const task of tasks) {
    if (SOURCE_IDS[task.id] === undefined) continue;

    if (task.sourceConversationId !== undefined) {
      // 来源会话被删（或不在）：不复活、不重建。
      const index = nextConversations.findIndex(item => item.id === task.sourceConversationId);
      if (index < 0) continue;
      const synced = syncRunMessages(nextConversations[index], task);
      if (!synced.changed) continue;
      nextConversations[index] = synced.conversation;
      nextTasks = nextTasks.map(item => item.id === task.id
        ? { ...item, records: synced.records }
        : item);
      changed = true;
      continue;
    }

    const conversationId = pickFreeId(SOURCE_IDS[task.id], usedIds);
    usedIds.add(conversationId);
    const built = buildDemoAutomationSource(task, conversationId);
    nextConversations.push(built.conversation);
    addedConversations.push(built.conversation);
    nextTasks = nextTasks.map(item => item.id === task.id
      ? { ...item, sourceConversationId: conversationId, records: built.records }
      : item);
    changed = true;
  }

  return {
    conversations: nextConversations,
    tasks: nextTasks,
    addedConversations,
    changed: changed || addedConversations.length > 0,
  };
}

/** 供浏览器测试断言种子任务 id → 会话 id 的映射。 */
export function demoAutomationSourceId(taskId: string): number | undefined {
  return SOURCE_IDS[taskId];
}

/** 供测试断言：某次执行真正发送的消息正文。 */
export function demoSentText(task: AutomationTask): string {
  return sentText(task);
}
