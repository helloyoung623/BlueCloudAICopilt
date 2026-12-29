// 过期校验纯函数，浏览器与 Node 单测都能直接导入。
//
// 「仅一次」新排期保留用户明确选中的年份，旧数据缺失时维持按当前年份解释；
// 高级设置「结束时间 = 指定时间」带完整年月日。两者都到点或已过算过期 ——
// 点保存时才校验：发现过期在对应字段下方出红字（#FC5926），并拦下保存不写回。
import type { AutomationEndConfig, ScheduleState } from "../components/automation/types.ts";

export function isOnceScheduleExpired(schedule: ScheduleState, now = new Date()): boolean {
  if (schedule.cycle !== "仅一次") return false;
  const day = parseInt(schedule.yearDay, 10);
  const [hour, minute] = schedule.time.split(":").map(Number);
  if (!day || Number.isNaN(hour) || Number.isNaN(minute)) return false;
  const year = schedule.onceYear ?? now.getFullYear();
  const when = new Date(year, schedule.yearMonth - 1, day, hour, minute, 0, 0);
  // 非法显式日期（例如非闰年的 2/29）不可归一化到另一天，也不可保存。
  if (schedule.onceYear !== undefined && (!Number.isInteger(year) || year < 1000 || year > 9999 ||
      when.getFullYear() !== year || when.getMonth() + 1 !== schedule.yearMonth || when.getDate() !== day)) return true;
  return when.getTime() <= now.getTime();
}

export function isEndTimeExpired(endConfig: AutomationEndConfig | undefined, now = new Date()): boolean {
  if (!endConfig || endConfig.mode !== "指定时间") return false;
  const { year, month, day } = endConfig.date;
  const [hour, minute] = endConfig.time.split(":").map(Number);
  if (!year || !month || !day || Number.isNaN(hour) || Number.isNaN(minute)) return false;
  const when = new Date(year, month - 1, day, hour, minute, 0, 0);
  return when.getTime() <= now.getTime();
}
