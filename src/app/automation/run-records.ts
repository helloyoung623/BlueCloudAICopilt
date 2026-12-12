// 自动化运行记录的纯函数：不依赖组件/常量模块，浏览器与 Node 单测都能直接导入。
// 新建的任务没有任何历史执行，记录必须为空；示例记录只属于预置的演示种子任务。

import type { RunRecord } from "../components/automation/types.ts";

const runStamp = (time: string): string => {
  const matched = /^(\d{1,2}):(\d{2})$/.exec(time);
  return matched ? `${matched[1].padStart(2, "0")}:01` : "18:01";
};

// 构造一组示例执行记录，仅用于预置演示种子（mode-data.ts 的 DEMO_AUTOMATION_TASKS 直接写死记录，
// 这里保留纯函数便于单测演示记录的字段口径）。新建任务绝不调用它。
export function buildRunRecords(prompt: string, time: string, conversationId?: number): RunRecord[] {
  const stamp = runStamp(time);
  const goal = prompt.trim().replace(/\s+/g, " ");
  const summary = goal ? `${goal.slice(0, 56)}${goal.length > 56 ? "…" : ""}` : "按计划执行本任务";
  return [
    { id: "run-1", time: stamp, status: "成功", text: `对齐本次任务目标：${summary}`, duration: "4m59s", conversationId },
    { id: "run-2", time: stamp, status: "未执行", text: "本轮未触发（上一轮任务尚未结束，不计入扣费）", conversationId },
    { id: "run-3", time: stamp, status: "失败", text: "执行失败；你的套餐用量已用完，请升级套餐或等待用量重置", duration: "4m59s", conversationId },
    { id: "run-4", time: stamp, status: "成功", text: "复核输出要点：字段口径、空值与缺省策略、示例一致性，确认无前后理解偏差。", duration: "4m59s", conversationId },
  ];
}
