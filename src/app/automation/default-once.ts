// 「仅一次」默认时间：当前时间 + 60 秒，再向上取整到分钟（时间选择器只到分钟）。
// 例：13:17:30 → +60s 13:18:30 → 向上取整 13:19；13:17:00 → 13:18。
// 新建切到「仅一次」、已结束任务从其他周期切回「仅一次」都按这套默认规则。
import type { ScheduleState } from "../components/automation/types.ts";

const pad2 = (value: number) => String(value).padStart(2, "0");

export function buildDefaultOnceSchedule(now = new Date()): Pick<ScheduleState, "onceYear" | "yearMonth" | "yearDay" | "time"> {
  const rounded = new Date(Math.ceil((now.getTime() + 60_000) / 60_000) * 60_000);
  return {
    onceYear: rounded.getFullYear(),
    yearMonth: rounded.getMonth() + 1,
    yearDay: `${rounded.getDate()}号`,
    time: `${pad2(rounded.getHours())}:${pad2(rounded.getMinutes())}`,
  };
}
