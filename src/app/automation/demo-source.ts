// 演示自动化任务的「创建会话」种子与升级。
//
// 演示模式预置的自动化任务（demo-automation-*）原先只写了运行记录，没有对应的
// 创建任务会话，记录也没有 conversationId / messageIndex，导致运行记录的图钉
// 「定位到消息位置」找不到落点，只会提示「该任务已删除」。
//
// 这里把「创建会话」和「运行记录落点」放在同一处生成：一条会话里先有创建任务的
// 两轮消息（用户请求 + 带自动化卡片的回复），再有每次运行的提问与回复；每条运行
// 记录的 messageIndex 精确指向该次运行的提问消息。这样点图钉跳回来时，创建记录和
// 运行记录在同一条会话里都能看到。
//
// 纯函数模块，不依赖 React / localStorage，浏览器与 Node 单测都能直接导入。

import type { HistoryItem, Message } from "../chat/types.ts";
import type { AutomationTask, RunRecord } from "../components/automation/types.ts";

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

function pickFreeId(preferred: number, used: ReadonlySet<number>): number {
  let id = preferred;
  while (used.has(id)) id += 1;
  return id;
}

/**
 * 给一条演示自动化任务造一条「创建会话」，并把运行记录补上落点。
 * 已有 conversationId 的记录保持原样（例如用户点过「立即执行」产生的真实落点），
 * 不覆盖、不重指；没有耗时的「未执行」记录本来就没有图钉，也不造消息。
 */
export function buildDemoAutomationSource(
  task: AutomationTask,
  conversationId: number,
): { conversation: HistoryItem; records: RunRecord[] } {
  const messages: Message[] = [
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
  ];

  const records = (task.records ?? []).map(record => {
    // 真实执行留下的落点要尊重，不能被种子覆盖。
    if (record.conversationId !== undefined) return record;
    // 「未执行」没有图钉，也不产生运行消息。
    if (!record.duration) return record;
    const userIndex = messages.length;
    messages.push(
      { role: "user", text: record.text, instant: true },
      { role: "ai", text: "已按任务要求执行完毕，结果已更新到本会话。", instant: true },
    );
    return { ...record, conversationId, messageIndex: userIndex };
  });

  return {
    conversation: {
      id: conversationId,
      title: task.title,
      messages,
      createdAt: 1765000000000 + conversationId,
    },
    records,
  };
}

/**
 * 幂等地给演示种子任务补齐创建会话与落点。
 *
 * - 只处理 id 命中 SOURCE_IDS 的预置演示任务；用户自己新建的任务一律不碰。
 * - sourceConversationId 已有值就尊重现状：会话还在说明已升级；会话被用户删了也
 *   不复活（点图钉会按既有逻辑提示「该任务已删除」）。
 * - 新种子注入时 tasks 的 records 尚无落点，这里一次性生成会话并回填；
 *   已有本地旧数据时同样补上，不需要用户清 localStorage。
 */
export function ensureDemoAutomationSources(
  conversations: readonly HistoryItem[],
  tasks: readonly AutomationTask[],
): DemoAutomationSourceResult {
  const nextConversations = [...conversations];
  let nextTasks = [...tasks];
  const usedIds = new Set(nextConversations.map(item => item.id));
  const addedConversations: HistoryItem[] = [];

  for (const task of tasks) {
    if (SOURCE_IDS[task.id] === undefined) continue;
    // 已有来源会话（含用户删掉的情况）：尊重现状，不重建、不复活。
    if (task.sourceConversationId !== undefined) continue;

    const conversationId = pickFreeId(SOURCE_IDS[task.id], usedIds);
    usedIds.add(conversationId);
    const built = buildDemoAutomationSource(task, conversationId);
    nextConversations.push(built.conversation);
    addedConversations.push(built.conversation);
    nextTasks = nextTasks.map(item => item.id === task.id
      ? { ...item, sourceConversationId: conversationId, records: built.records }
      : item);
  }

  return {
    conversations: nextConversations,
    tasks: nextTasks,
    addedConversations,
    changed: addedConversations.length > 0,
  };
}

/** 供浏览器测试断言种子任务 id → 会话 id 的映射。 */
export function demoAutomationSourceId(taskId: string): number | undefined {
  return SOURCE_IDS[taskId];
}
