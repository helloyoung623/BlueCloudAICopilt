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
  "demo-automation-4": 9204,
  "demo-automation-5": 9205,
  "demo-automation-6": 9206,
  "demo-automation-7": 9207,
};

// 勾选「每次执行都新建任务」的预置任务：每次执行都开一条新会话，所以运行记录不能落在
// 创建会话上，要各自建一条只含那一轮的新会话。会话 id 固定在这里随数据一起落盘，
// 版本迁移时按同一个 id 原地重建，不会越迁越多。
const RUN_SESSION_IDS: Record<string, number[]> = {
  "demo-automation-4": [9211, 9212],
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
 * 1. 记录先按自己的落点认领会话里的运行轮次（记录正文 / 结果消息一一对应），
 *    没有落点的再按结果正文认领，最后才在末尾补「提问 + 过程 + 结果」；
 * 2. 每轮「提问 → 回复」之间缺执行过程（process）的，按创建 / 运行补上（失败轮的步骤写失败）；
 * 3. 已有轮次的结果正文如果是我们生成的旧版本（或旧占位回复），校正成本次应有的结果；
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

  // 某一轮提问后面紧跟的那条 AI 回复 = 这轮的结果；中间又冒出别的提问，就算这轮没有结果。
  const answerAfter = (start: number): number => {
    for (let i = start + 1; i < source.length; i++) {
      if (source[i].role === "user") return -1;
      if (source[i].role === "ai") return i;
    }
    return -1;
  };

  // 会话里现成的运行轮次：真正发出去的任务指令 → 这一轮的结果消息。
  const rounds: { anchor: number; answer: number }[] = [];
  for (let i = 0; i < source.length; i++) {
    if (source[i].role !== "user" || source[i].text !== sent) continue;
    const answer = answerAfter(i);
    if (answer >= 0) rounds.push({ anchor: i, answer });
  }

  // 1) 记录 ↔ 轮次配对：只认记录自己的落点，绝不按「记录序号」去套轮次。
  //
  //    旧实现把记录按时间排序后依次取 anchors[runIndex]，等于强假设「记录顺序 === 会话轮次顺序」。
  //    用户在创建会话里点过「立即执行」后，新轮次追加在会话末尾、时间却最晚，序号就整体错位：
  //    每条图钉都指到别人的结果上（所以会出现「所有定位都跳到同一条消息」）。
  const pairedTo = new Map<RunRecord, number>(); // 记录 → 源消息里的结果下标
  const claimed = new Set<number>();
  const pending: RunRecord[] = [];

  for (const record of managed) {
    const at = Number.isInteger(record.messageIndex) ? Number(record.messageIndex) : undefined;
    if (at === undefined) {
      pending.push(record);
      continue;
    }
    // 记录指到结果就认这条结果；指到提问（老数据）就认这一轮的结果。
    const round = rounds.find(item => item.answer === at) ?? rounds.find(item => item.anchor === at);
    if (round && !claimed.has(round.answer)) {
      pairedTo.set(record, round.answer);
      claimed.add(round.answer);
      continue;
    }
    pending.push(record);
  }

  // 还没有落点的记录（老数据 / 索引漂移到别的消息）：按结果正文认领剩下没被占用的轮次，
  // 同文多轮按时间先后取前一个，仍对不上的留到最后补一轮。
  for (const record of [...pending]) {
    const round = rounds.find(item => !claimed.has(item.answer)
      && runResultPreview(source[item.answer].text) === runResultPreview(record.text));
    if (!round) continue;
    pairedTo.set(record, round.answer);
    claimed.add(round.answer);
    pending.splice(pending.indexOf(record), 1);
  }

  // 这一轮是失败记录吗（过程步骤要写失败）。
  const recordAt = (answer: number) => {
    for (const [record, index] of pairedTo) {
      if (index === answer) return record;
    }
  };

  // 2) 逐条铺开消息：提问后面先挂 process，再是回复（已经是这个结构的就跳过，幂等）。
  const messages: Message[] = [];
  const outIndexOf = new Map<number, number>();
  let changed = false;

  for (let i = 0; i < source.length; i++) {
    const message = source[i];
    outIndexOf.set(i, messages.length);
    messages.push(message);
    if (message.role !== "user") continue;
    const next = source[i + 1];
    const created = next?.role === "ai" && next.automation?.taskId === task.id;
    const isRun = message.text === sent;
    if (!created && !isRun) continue; // 用户自己的追问轮：不塞演示步骤
    if (next?.role === "process") continue;
    if (next?.role !== "ai") continue;
    const record = recordAt(i + 1);
    messages.push(created ? demoCreateProcess() : demoRunProcess(task.id, record?.status === "失败", record?.duration));
    changed = true;
  }

  // 3) 仍然没有轮次的记录（新种子 / 老数据缺这一轮消息）：按时间顺序在末尾补完整一轮。
  const appendedAt = new Map<RunRecord, number>();
  for (const record of pending) {
    const artifacts = demoRunArtifacts(task.id, record.time);
    messages.push(
      { role: "user", text: sent, at: demoMessageAt(messages.length), instant: true },
      demoRunProcess(task.id, record.status === "失败", record.duration),
      {
        role: "ai",
        text: demoRunResult(task.id, record.time, task.prompt),
        instant: true,
        ...(artifacts.length ? { artifacts } : {}),
      },
    );
    appendedAt.set(record, messages.length - 1);
    changed = true;
  }

  // 4) 结果正文校正：只改我们自己的产物（## 开头）与旧占位回复。
  for (const [record, answer] of pairedTo) {
    const at = outIndexOf.get(answer);
    if (at === undefined) continue;
    const node = messages[at];
    if (node?.role !== "ai" || node.automation) continue;
    const expected = demoRunResult(task.id, record.time, task.prompt);
    const expectedArtifacts = demoRunArtifacts(task.id, record.time);
    const missingArtifacts = expectedArtifacts.filter(
      artifact => !node.artifacts?.some(item => item.id === artifact.id),
    );
    if (node.text === expected && missingArtifacts.length === 0) continue;
    if (!GENERATED_ANSWER.test(node.text ?? "") && !PLACEHOLDER_ANSWER.test(node.text ?? "")) continue;
    messages[at] = {
      ...node,
      text: expected,
      ...(missingArtifacts.length ? { artifacts: [...(node.artifacts ?? []), ...missingArtifacts] } : {}),
    };
    changed = true;
  }

  // 5) 记录对齐：正文换成这次执行的结果预览，落点指到那条结果消息。
  const nextRecords = records.map(record => {
    const answer = pairedTo.get(record);
    const messageIndex = answer !== undefined ? outIndexOf.get(answer) : appendedAt.get(record);
    if (messageIndex === undefined) return record;
    const text = runResultPreview(messages[messageIndex]?.text) || record.text;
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
 * 「每次执行都新建任务」的预置任务：一次执行 = 一条新会话。
 * 会话里只有那一轮（提问 → 执行过程 → 结果），标题取任务名（与真实执行新会话的口径一致），
 * 挂了项目就一起带上。
 */
function demoRunSession(task: AutomationTask, id: number, record: RunRecord): HistoryItem {
  const artifacts = demoRunArtifacts(task.id, record.time);
  return {
    id,
    title: task.title.slice(0, 20),
    messages: [
      { role: "user", text: sentText(task), at: demoMessageAt(0), instant: true },
      demoRunProcess(task.id, record.status === "失败", record.duration),
      {
        role: "ai",
        text: demoRunResult(task.id, record.time, task.prompt),
        instant: true,
        ...(artifacts.length ? { artifacts } : {}),
      },
    ],
    createdAt: 1765000000000 + id,
    ...(task.projectId != null ? { projectId: task.projectId } : {}),
  };
}

/**
 * 给「每次执行都新建任务」的预置任务备好每次执行的会话，并把记录落点改到各自会话上。
 *
 * 不勾这个复选框的任务直接返回原记录（它们的执行都写回创建会话，由 syncRunMessages 处理）。
 * 会话 id 优先用记录上已有的落点，其次用 RUN_SESSION_IDS 里的固定值，缺就补、内容与种子
 * 不一致就原地校正 —— 和创建会话一样是幂等的，重复调用不会有新改动。
 */
function syncDemoRunSessions(
  task: AutomationTask,
  conversations: HistoryItem[],
  usedIds: Set<number>,
): { records: RunRecord[]; changed: boolean } {
  const records = task.records ?? [];
  if (!task.newSessionEachRun) return { records, changed: false };
  let changed = false;
  let runIndex = 0;
  const next = records.map(record => {
    if (!hasRun(record)) return record;
    const preferred = record.conversationId
      ?? RUN_SESSION_IDS[task.id]?.[runIndex]
      ?? (SOURCE_IDS[task.id] ?? 9200) + 10 + runIndex;
    runIndex += 1;
    const at = conversations.findIndex(item => item.id === preferred);
    const id = at >= 0 ? preferred : pickFreeId(preferred, usedIds);
    const expected = demoRunSession(task, id, record);
    const answerIndex = expected.messages.length - 1;
    if (at < 0) {
      usedIds.add(id);
      conversations.push(expected);
      changed = true;
    } else {
      const current = conversations[at];
      if (current.messages.length !== expected.messages.length
        || current.messages[answerIndex]?.text !== expected.messages[answerIndex].text) {
        conversations[at] = { ...current, title: expected.title, messages: expected.messages };
        changed = true;
      }
    }
    const text = runResultPreview(expected.messages[answerIndex].text) || record.text;
    if (record.conversationId === id && record.messageIndex === answerIndex && record.text === text) return record;
    changed = true;
    return { ...record, conversationId: id, messageIndex: answerIndex, text };
  });
  return { records: next, changed };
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

    // 勾了「每次执行都新建任务」的预置任务：执行落在各自的新会话，先备好这些会话与落点
    const runSessions = syncDemoRunSessions(task, nextConversations, usedIds);
    if (runSessions.changed) {
      nextTasks = nextTasks.map(item => item.id === task.id ? { ...item, records: runSessions.records } : item);
      changed = true;
    }
    const working: AutomationTask = { ...task, records: runSessions.records };

    // 「运行于」= 这条任务实际执行的那条会话：不勾「每次执行都新建任务」时就是创建会话本身。
    // 写进任务，详情栏才显示具体任务名，而不是永远停在「新建一个任务」。
    const bindTarget = (sourceId: number): Partial<AutomationTask> => (
      working.newSessionEachRun || working.targetConversationId !== undefined ? {} : { targetConversationId: sourceId }
    );

    if (working.sourceConversationId !== undefined) {
      // 来源会话被删（或不在）：不复活、不重建。
      const index = nextConversations.findIndex(item => item.id === working.sourceConversationId);
      if (index < 0) continue;
      const synced = syncRunMessages(nextConversations[index], working);
      const targetPatch = bindTarget(working.sourceConversationId);
      if (!synced.changed && Object.keys(targetPatch).length === 0) continue;
      if (synced.changed) nextConversations[index] = synced.conversation;
      nextTasks = nextTasks.map(item => item.id === task.id
        ? { ...item, ...(synced.changed ? { records: synced.records } : {}), ...targetPatch }
        : item);
      changed = true;
      continue;
    }

    const conversationId = pickFreeId(SOURCE_IDS[task.id], usedIds);
    usedIds.add(conversationId);
    const built = buildDemoAutomationSource(working, conversationId);
    nextConversations.push(built.conversation);
    addedConversations.push(built.conversation);
    // 创建会话落好之后，再补「每次执行都新建任务」各自的执行会话
    const seededRuns = syncDemoRunSessions(
      { ...working, sourceConversationId: conversationId, records: built.records },
      nextConversations,
      usedIds,
    );
    nextTasks = nextTasks.map(item => item.id === task.id
      ? { ...item, sourceConversationId: conversationId, records: seededRuns.records, ...bindTarget(conversationId) }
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

    // 记录集换成当前种子（「每次执行都新建任务」的种子记录自带各自执行会话的落点）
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
    // 勾了「每次执行都新建任务」的任务：执行会话按同 id 原地重建（版本迁移时不重复堆积）
    const runSessions = syncDemoRunSessions(
      { ...merged, sourceConversationId: conversationId, records: built.records },
      nextConversations,
      usedIds,
    );
    // 「运行于」绑到这条任务实际执行的会话（勾了新会话的任务不写）
    const boundTarget = merged.newSessionEachRun || current.targetConversationId !== undefined
      ? {}
      : { targetConversationId: conversationId };
    nextTasks[index] = { ...current, sourceConversationId: conversationId, records: runSessions.records, ...boundTarget };
    changed = true;
  }

  // 种子新增的预置任务：版本迁移时补进来，否则早先打开过的浏览器永远看不到新示例。
  // 代价是用户删掉的预置任务会在下一次版本迁移时回来一条 —— 演示数据，可以接受。
  for (const seed of seedTasks) {
    if (SOURCE_IDS[seed.id] === undefined) continue;
    if (nextTasks.some(task => task.id === seed.id)) continue;
    const conversationId = pickFreeId(SOURCE_IDS[seed.id], usedIds);
    usedIds.add(conversationId);
    const built = buildDemoAutomationSource(seed, conversationId);
    nextConversations.push(built.conversation);
    addedConversations.push(built.conversation);
    const runSessions = syncDemoRunSessions(
      { ...seed, sourceConversationId: conversationId, records: built.records },
      nextConversations,
      usedIds,
    );
    nextTasks.push({
      ...seed,
      sourceConversationId: conversationId,
      records: runSessions.records,
      ...(seed.newSessionEachRun ? {} : { targetConversationId: conversationId }),
    });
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
