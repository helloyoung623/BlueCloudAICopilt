// 「执行方式」只读判定：纯函数模块，浏览器与 Node 单测都能直接导入。
//
// 语义：自动化任务都由 AI 创建，创建那一刻还没有「已有的任务」，所以高级设置里的
// 「运行于」可以是「新建一个任务」—— 创建流程会新建一条任务来承接这次创建，后续执行就
// 写回这条任务。一旦任务真的触发过一次，落点就落到了具体那条任务上，执行方式随之定格：
// 详情栏里「每次执行都新建任务」复选框变成只读，勾了的不能取消、没勾的也不能改成每次新建，
// 否则已有的运行记录、落点会和执行方式自相矛盾。
//
// 真实模式没有真实执行回执（不写「成功」记录），所以任务上另有一个 triggered 标记兜住；
// 演示种子里的任务只看运行记录就能判断（有失败也算触发过，「未执行」不算）。

import type { AutomationTask } from "../components/automation/types.ts";

export function automationTriggered(task: Pick<AutomationTask, "triggered" | "records">): boolean {
  if (task.triggered) return true;
  return (task.records ?? []).some(record => record.status !== "未执行");
}
