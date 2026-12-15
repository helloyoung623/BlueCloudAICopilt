// 「重复 N 次后结束」的运行进度与次数下限。纯函数，浏览器与 Node 单测共用。
//
// 统计口径：只算真正执行过的记录（成功 / 失败），「未执行」不计。
// 从「永不 / 指定时间」改成「重复」时，以当时已有的执行次数作为基线，
// 之前的执行不计数 —— 所以刚切过去显示 0/N，之后每跑一次才 +1。
import type { AutomationEndConfig, RunRecord } from "../components/automation/types.ts";

export function countExecutedRuns(records?: RunRecord[]): number {
  return (records ?? []).filter(record => record.status === "成功" || record.status === "失败").length;
}

export function repeatRunCount(
  endConfig: AutomationEndConfig | undefined,
  repeatRunBase: number | undefined,
  records?: RunRecord[],
): number {
  if (endConfig?.mode !== "重复") return 0;
  return Math.max(0, countExecutedRuns(records) - (repeatRunBase ?? 0));
}

// 用户可设置的最小总次数：必须比已经运行过的次数多一次。
// 注意：已结束任务可能停在 2/2（等于运行次数），打开详情时保持原值不动，
// 只有用户减次数或手动输入小于下限时才自动回到这个下限。
export function repeatMinTimes(runCount: number): number {
  return runCount + 1;
}
