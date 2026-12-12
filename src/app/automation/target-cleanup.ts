// 清理历史遗留的「空落点会话」。
//
// 背景：早先选「运行于：新建一个任务」时，除了创建自动化任务的那条会话，还会额外建一条
// 名字带「（自动化）」后缀的空会话当落点。结果是侧栏多出一条点开什么都没有的任务，
// 而任务本身明明已经挂在创建它的那条会话里。现在语义统一成「新建一个任务 = 就在这条任务里跑」，
// 旧数据在加载时顺手把这条多余的空会话去掉，并把落点指回创建任务的会话。
//
// 只处理同时满足以下条件的会话，避免误删用户数据：
// ・是某条自动化任务的落点；・标题以「（自动化）」结尾；・一条消息都没有（从没执行过）；
// ・创建本任务的会话还在，且不是它自己。

import type { HistoryItem } from "../chat/types";
import type { AutomationTask } from "../components/automation/types";

export const LEGACY_TARGET_SUFFIX = "（自动化）";

export function repairLegacyAutomationTargets(
  conversations: readonly HistoryItem[],
  tasks: readonly AutomationTask[],
): { conversations: HistoryItem[]; tasks: AutomationTask[] } {
  const byId = new Map(conversations.map(item => [item.id, item]));
  const legacyIds = new Set<number>();
  for (const task of tasks) {
    const targetId = task.targetConversationId;
    if (targetId === undefined) continue;
    const target = byId.get(targetId);
    if (!target) continue;
    if (!target.title.trimEnd().endsWith(LEGACY_TARGET_SUFFIX)) continue;
    if ((target.messages?.length ?? 0) > 0) continue;
    const sourceId = task.sourceConversationId;
    const source = sourceId !== undefined ? byId.get(sourceId) : undefined;
    if (!source || source.id === targetId) continue;
    legacyIds.add(targetId);
  }
  if (!legacyIds.size) return { conversations: [...conversations], tasks: [...tasks] };
  return {
    conversations: conversations.filter(item => !legacyIds.has(item.id)),
    tasks: tasks.map(task => {
      const targetId = task.targetConversationId;
      if (targetId === undefined || !legacyIds.has(targetId)) return task;
      // 落点指回创建本任务的会话；没有来源会话时留空，执行时按「新开一条」兜底。
      const { targetConversationId: _dropped, ...rest } = task;
      return task.sourceConversationId !== undefined
        ? { ...rest, targetConversationId: task.sourceConversationId }
        : rest;
    }),
  };
}
