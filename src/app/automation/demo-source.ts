// 演示自动化任务的「创建会话」种子与升级。
//
// 演示模式预置的自动化任务（demo-automation-*）原先只写了运行记录，没有对应的
// 创建任务会话，记录也没有 conversationId / messageIndex，导致运行记录的图钉
// 「定位到消息位置」找不到落点，只会提示「该任务已删除」。
//
// 这里把「创建会话」和「运行记录落点」放在同一处生成，并且每一轮都按真实聊天的结构
// 铺开：提问 → 执行过程（process）→ 回复。
//   ・创建任务那一轮：一句「帮我建个任务」+ 创建过程 + 带自动化卡片的回复；
//   ・每次执行那一轮：真正发出去的任务指令 + 本次执行过程 + 本次结果
//     （成功是简报/复盘正文，失败是失败说明）。
// 运行记录的 messageIndex 精确指向该次运行「AI 产出的那条结果消息」，记录正文就是这份结果的
// 单行预览（AI 执行结果），所以点图钉跳回来时正好落在那次执行的结果上，
// 往上还能看到这一次真正的提问与执行过程。
//
// 纯函数模块，不依赖 React / localStorage，浏览器与 Node 单测都能直接导入。

import type { HistoryItem, Message } from "../chat/types.ts";
import { demoMessageAt } from "../chat/demo-message-times.ts";
import type { AutomationTask, RunRecord } from "../components/automation/types.ts";
import { runResultPreview } from "./run-preview.ts";
import { demoRunArtifacts, demoRunResult } from "./demo-results.ts";
import { demoCreateProcess, demoRunProcess } from "./demo-process.ts";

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

// 我们自己生成的回复正文都以 markdown 标题开头（## 每日早报 …）。
// 校正正文时只认这个形状，避免把用户在那个会话里追问得到的内容覆盖掉。
const GENERATED_ANSWER = /^##\s/;

/** 这次执行真正发出去的消息：任务指令本身（压掉多余空白，不改内容）。 */
function sentText(task: AutomationTask): string {
  return task.prompt.trim().replace(/\s+/g, " ");
}

const hasRun = (record: RunRecord): boolean => record.status !== "未执行" && Boolean(record.duration);

/**
 * 把一条任务的运行记录和会话消息对齐。
 *
 * 1. 每轮「提问 → 回复」之间缺执行过程（process）的，按创建 / 第几次运行补上；
 * 2. 运行记录比对会话里已有的运行轮次：少几轮就在末尾追加「提问 + 过程 + 结果」；
 * 3. 已有轮次的结果正文如果是我们生成的旧版本（或旧占位回复），校正成本次应有的结果，
 *    失败轮因此会换成失败说明；
 * 4. 记录正文 = 这次执行「AI 产出的结果」（压成单行预览），messageIndex 指到那条结果消息 ——
 *    图钉跳回来正好落在这一轮的执行结果上，中间插了过程消息也不会漂。
 *
 * 不参与管理的记录（「未执行」没有图钉；落在别的会话的「立即执行」）一律原样返回。
 */
function syncRunMessages(
  conversation: HistoryItem,
  task: AutomationTask,
): { conversation: HistoryItem; records: RunRecord[]; changed: boolean } {
  const sent = sentText(task);
  const records = task.records ?? [];
  // 会话里的轮次按执行时间先后排（列表仍按「最新在上」展示）。
  const managed = records
    .map((record, order) => ({ record, order }))
    .filter(item => hasRun(item.record)
      && (item.record.conversationId === undefined || item.record.conversationId === conversation.id))
    .sort((a, b) => a.record.time.localeCompare(b.record.time) || a.order - b.order)
    .map(item => item.record);

  const source = conversation.messages;
  const messages: Message[] = [];
  let changed = false;
  let runOrdinal = 0;

  // 1) 逐轮补执行过程：提问后面先挂 process，再是回复（已经是这个结构的就跳过，幂等）。
  for (let i = 0; i < source.length; i++) {
    const message = source[i];
    messages.push(message);
    if (message.role !== "user") continue;
    const next = source[i + 1];
    const created = next?.role === "ai" && next.automation?.taskId === task.id;
    const isRun = message.text === sent;
    if (!created && !isRun) continue; // 用户自己的追问轮：不塞演示步骤
    const run = isRun && !created ? managed[runOrdinal++] : undefined;
    if (next?.role === "process") continue;
    if (next?.role !== "ai") continue;
    messages.push(created ? demoCreateProcess() : demoRunProcess(task.id, run?.status === "失败"));
    changed = true;
  }

  // 某轮提问之后的第一条 AI 回复 = 这轮的执行结果（卡片那条不带结果，这里也用不到它）。
  const answerIndexOf = (start: number) => {
    for (let i = start + 1; i < messages.length; i++) {
      if (messages[i].role === "ai") return i;
    }
    return -1;
  };

  // 2) 运行轮次比记录少：按时间顺序在末尾补完整的一轮（提问 + 过程 + 结果）。
  const anchors = messages.reduce<number[]>((acc, message, index) => {
    if (message.role === "user" && message.text === sent) acc.push(index);
    return acc;
  }, []);
  for (let i = anchors.length; i < managed.length; i++) {
    const record = managed[i];
    const artifacts = demoRunArtifacts(task.id, record.time);
    anchors.push(messages.length);
    messages.push(
      { role: "user", text: sent, at: demoMessageAt(messages.length), instant: true },
      demoRunProcess(task.id, record.status === "失败"),
      {
        role: "ai",
        text: demoRunResult(task.id, record.time, task.prompt),
        instant: true,
        ...(artifacts.length ? { artifacts } : {}),
      },
    );
    changed = true;
  }

  // 3) 结果正文校正：只改我们自己的产物（## 开头）与旧占位回复。
  for (let i = 0; i < anchors.length && i < managed.length; i++) {
    const answerIndex = answerIndexOf(anchors[i]);
    const node = messages[answerIndex];
    if (answerIndex < 0 || node?.role !== "ai" || node.automation) continue;
    const expected = demoRunResult(task.id, managed[i].time, task.prompt);
    const expectedArtifacts = demoRunArtifacts(task.id, managed[i].time);
    const missingArtifacts = expectedArtifacts.filter(
      artifact => !node.artifacts?.some(item => item.id === artifact.id),
    );
    if (node.text === expected && missingArtifacts.length === 0) continue;
    if (!GENERATED_ANSWER.test(node.text ?? "") && !PLACEHOLDER_ANSWER.test(node.text ?? "")) continue;
    messages[answerIndex] = {
      ...node,
      text: expected,
      ...(missingArtifacts.length ? { artifacts: [...(node.artifacts ?? []), ...missingArtifacts] } : {}),
    };
    changed = true;
  }

  // 4) 记录对齐：正文换成这次执行的结果预览，落点指到那条结果消息。
  const nextRecords = records.map(record => {
    const runIndex = managed.indexOf(record);
    if (runIndex < 0) return record;
    const messageIndex = answerIndexOf(anchors[runIndex]);
    if (messageIndex < 0) return record;
    const text = runResultPreview(messages[messageIndex]?.text);
    if (record.conversationId === conversation.id
      && record.messageIndex === messageIndex
      && record.text === text) return record;
    changed = true;
    return { ...record, conversationId: conversation.id, messageIndex, text };
  });

  return {
    conversation: changed ? { ...conversation, messages } : conversation,
    records: nextRecords,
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
 * 创建轮的执行过程由 syncRunMessages 统一插入，和运行轮保持同一套结构。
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
        at: demoMessageAt(0),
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
 * - 已有 sourceConversationId：会话还在就就地补齐「缺过程 / 缺轮次 / 缺落点」的部分，
 *   并把旧文案校正成真实发送内容与真实结果（合并前落盘的数据就是这么升级的）；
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

/**
 * 演示种子版本迁移：把「预置演示任务」的运行记录与会话按当前种子整体重建。
 *
 * 为什么需要单独一个函数：ensureDemoAutomationSources 是「就地补齐」——补缺的会话、
 * 缺的过程、缺的落点，并把能认出来的占位正文换成真实结果；它**不会删除**落盘里多出来的
 * 记录，也不会替换记录状态。而演示数据改版时（例如从「全成功」改成
 * 成功 / 失败 / 未执行三态），旧浏览器里那几条成功记录会被一直保留，三态永远看不到。
 * 所以版本号变化时走这里：记录集直接用种子，来源会话按种子重建。
 *
 * 边界：
 * ・只处理 id 与种子重合的任务；用户自建任务原样返回（不进 seedById 就跳过）。
 * ・任务被用户删掉了就不复活；仍在则复用它的 sourceConversationId 原地重建会话，
 *   会话被删过（找不到 id）就按固定 id 新建，保证图钉有落点。
 * ・任务自身除 records / sourceConversationId 之外的字段（改过的标题、周期、启停）
 *   保留用户版本，只把记录换回种子。
 */
export function resetDemoAutomationSources(
  conversations: readonly HistoryItem[],
  tasks: readonly AutomationTask[],
  seedTasks: readonly AutomationTask[],
): DemoAutomationSourceResult {
  const nextConversations = [...conversations];
  const nextTasks = [...tasks];
  const usedIds = new Set(nextConversations.map(item => item.id));
  const addedConversations: HistoryItem[] = [];
  const seedById = new Map(seedTasks.map(task => [task.id, task]));
  let changed = false;

  for (let index = 0; index < nextTasks.length; index++) {
    const current = nextTasks[index];
    const seed = seedById.get(current.id);
    if (!seed) continue;

    const merged: AutomationTask = { ...current, records: seed.records ?? [] };
    const reuseIndex = current.sourceConversationId === undefined
      ? -1
      : nextConversations.findIndex(item => item.id === current.sourceConversationId);
    const conversationId = current.sourceConversationId
      ?? pickFreeId(SOURCE_IDS[current.id] ?? 9200, usedIds);
    const built = buildDemoAutomationSource(merged, conversationId);

    if (reuseIndex >= 0) {
      nextConversations[reuseIndex] = built.conversation;
    } else {
      usedIds.add(conversationId);
      nextConversations.push(built.conversation);
      addedConversations.push(built.conversation);
    }
    nextTasks[index] = { ...current, sourceConversationId: conversationId, records: built.records };
    changed = true;
  }

  return { conversations: nextConversations, tasks: nextTasks, addedConversations, changed };
}

/** 供浏览器测试断言种子任务 id → 会话 id 的映射。 */
export function demoAutomationSourceId(taskId: string): number | undefined {
  return SOURCE_IDS[taskId];
}

/** 供测试断言：某次执行真正发送的消息正文。 */
export function demoSentText(task: AutomationTask): string {
  return sentText(task);
}
