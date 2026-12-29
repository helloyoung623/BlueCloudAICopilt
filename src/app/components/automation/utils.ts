import type { AutomationTab, AutomationIcon, ScheduleState, RunRecord, CalendarDate, AutomationEndConfig } from "./types";
import { AUTOMATION_ICONS, WEEKDAYS } from "./constants";

const pad2 = (value: number) => String(value).padStart(2, "0");

// 排期默认值一律拉系统当前时间：时刻 = 当前 HH:MM，周几 = 今天，几号 = 今天，
// 每年 = 当前月/日。每次打开新建弹窗都重新取，保证预填的是「此刻」而不是写死值。
export function buildDefaultSchedule(now = new Date()): ScheduleState {
  const monthDay = `${now.getDate()}号`;
  return {
    cycle: "每天",
    // JS getDay(): 0=周日…6=周六；WEEKDAYS 以周一开头，故 (day+6)%7
    weekdays: [WEEKDAYS[(now.getDay() + 6) % 7]],
    monthDays: [monthDay],
    yearMonth: now.getMonth() + 1,
    yearDay: monthDay,
    time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
    customInterval: 1,
    customUnit: "天",
    customMonthDays: [monthDay],
  };
}

// 「仅一次」默认时间（当前时间 + 60 秒向上取整到分钟，纯模块 default-once.ts，Node 单测直接验证）
export { buildDefaultOnceSchedule } from "../../automation/default-once.ts";
// 「重复 N 次后结束」的运行进度与次数下限（纯模块 repeat-progress.ts）
export { countExecutedRuns, repeatMinTimes, repeatRunCount } from "../../automation/repeat-progress.ts";

// 结束时间「指定时间」的预填日期 = 今天 + 1 个月（必须落在未来，否则任务一建即过期）。
// 用 Date(year, month+1, day) 让月末自动归一（如 1/31 → 3/3），再取回合法日期。
function buildDefaultEndDate(now = new Date()): CalendarDate {
  const next = new Date(now.getFullYear(), now.getMonth() + 1, now.getDate());
  return { year: next.getFullYear(), month: next.getMonth() + 1, day: next.getDate() };
}

// 新建弹窗 / 老数据兜底用的结束时间配置：默认「永不」，指定时间预填一个月后。
export function buildDefaultEndConfig(time: string, now = new Date()): AutomationEndConfig {
  return { mode: "永不", date: buildDefaultEndDate(now), time, repeatTimes: 10 };
}

const joinChoices = (values: string[]) => values.join("、");
type Translate = (text: string) => string;

function formatMonthDay(month: number, day: string, english: boolean): string {
  const dayNumber = day.replace(/号$/, "");
  return english ? `${month}/${dayNumber}` : `${month}月${day}`;
}

function formatDayChoices(values: string[], translate: Translate, english: boolean): string {
  if (!english) return joinChoices(values);
  return values.map(value => {
    const day = /^(\d+)号$/.exec(value);
    if (!day) return translate(value);
    const number = Number(day[1]);
    const suffix = number % 100 >= 11 && number % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[number % 10] ?? "th";
    return `${number}${suffix}`;
  }).join(", ");
}

// 把排期条件压成卡片副标题里的「周期 · 说明」两段文本
export function summarizeSchedule(schedule: ScheduleState, t: Translate = text => text): { cycle: string; description: string } {
  const english = t("每天") !== "每天";
  const { time } = schedule;
  switch (schedule.cycle) {
    case "仅一次":
      return { cycle: t(schedule.cycle), description: `${formatMonthDay(schedule.yearMonth, schedule.yearDay, english)} ${time}` };
    case "每周":
      return { cycle: t(schedule.cycle), description: `${formatDayChoices(schedule.weekdays, t, english)} ${time}` };
    case "每月":
      return { cycle: t(schedule.cycle), description: `${formatDayChoices(schedule.monthDays, t, english)} ${time}` };
    case "每年":
      return { cycle: t(schedule.cycle), description: `${formatMonthDay(schedule.yearMonth, schedule.yearDay, english)} ${time}` };
    case "自定义": {
      const unit = t(schedule.customUnit);
      const singularUnit = english && schedule.customInterval === 1 ? unit.replace(/s$/, "") : unit;
      const every = english ? `Every ${schedule.customInterval} ${singularUnit}` : `每 ${schedule.customInterval} ${schedule.customUnit}`;
      // 分 / 小时只到单位为止（Figma 10000:58940），没有具体时刻
      if (schedule.customUnit === "分" || schedule.customUnit === "小时") return { cycle: t(schedule.cycle), description: every };
      if (schedule.customUnit === "周") return { cycle: t(schedule.cycle), description: english ? `${every} on ${formatDayChoices(schedule.weekdays, t, english)} ${time}` : `${every} ${joinChoices(schedule.weekdays)} ${time}` };
      if (schedule.customUnit === "月") return { cycle: t(schedule.cycle), description: english ? `${every} on ${formatDayChoices(schedule.customMonthDays, t, english)} ${time}` : `${every} ${joinChoices(schedule.customMonthDays)} ${time}` };
      return { cycle: t(schedule.cycle), description: english ? `${every} ${time}` : `${every} ${time}` };
    }
    default:
      return { cycle: t(schedule.cycle), description: english ? time : `${time} 自动执行` };
  }
}

// 卡片副标题的「时间」那一段（会话卡片 9925:54915 / 任务列表 9872:63193 共用）。
// 设计稿的副标题是「时间 · 任务内容」两段（如「每天 · 每个工作日晚自动生成并推送日报」），
// 不能直接拿 cycle + description 拼 —— 那会拼出「每周 · 周日 09:00」这种同义重复。
// 这里只保留具体执行时间（周几 / 几号 + 时刻）；「每天」把前缀留下，读起来才完整。
export function cardTimeLabel(schedule: ScheduleState, t: Translate = text => text): string {
  const { description } = summarizeSchedule(schedule, t);
  if (schedule.cycle === "每天") return `${t("每天")} ${description.replace(" 自动执行", "")}`;
  return description;
}

export function cardSubtitleFromSummary(cycle: string, description: string, t: Translate): string {
  const english = t("每天") !== "每天";
  if (!english) return `${cycle} · ${description}`;
  if (cycle === "每天") return `${t(cycle)} ${description.replace(/ 自动执行$/, "")}`;

  const timed = /^(.*?)\s+(\d{1,2}:\d{2})$/.exec(description);
  const scheduleText = timed?.[1] ?? description;
  const time = timed?.[2];
  if (cycle === "每周" || cycle === "每月") {
    const values = scheduleText.split("、");
    const formatted = formatDayChoices(values, t, true);
    return time ? `${formatted} ${time}` : `${t(cycle)} · ${description}`;
  }

  if (cycle === "每年" || cycle === "仅一次") {
    const date = /^(\d+)月(.+)$/.exec(scheduleText);
    if (date && time) return `${formatMonthDay(Number(date[1]), date[2], true)} ${time}`;
  }

  if (cycle === "自定义") {
    const custom = /^每\s+(\d+)\s+(分|小时|天|周|月)(?:\s+(.+))?$/.exec(scheduleText);
    if (custom) {
      const interval = Number(custom[1]);
      const unit = t(custom[2]);
      const singularUnit = interval === 1 ? unit.replace(/s$/, "") : unit;
      const every = `Every ${interval} ${singularUnit}`;
      const detail = custom[3];
      if (detail && (custom[2] === "周" || custom[2] === "月")) {
        return `${every} on ${formatDayChoices(detail.split("、"), t, true)}${time ? ` ${time}` : ""}`;
      }
      return `${every}${time ? ` ${time}` : ""}`;
    }
  }

  return `${t(cycle)} · ${description}`;
}

// 卡片副标题 = 时间 · 任务内容（已暂停时前缀换成「已暂停」，Figma 9872:63219）。
// 例：周日 09:00 · 帮我创建一个自动化任务，每天早上汇总未读邮件
// 指令始终显示：即便任务名与内容相同（新建弹窗里名字回退成内容）也要带上指令，
// 否则副标题只剩「周二 13:30」、看起来像漏了内容（用户反馈过）。title 参数保留兼容调用方。
export function cardSubtitle(schedule: ScheduleState, prompt: string, status?: AutomationTab, _title?: string, t: Translate = text => text): string {
  // 「就」里那段话可能是多行的，压成一行交给 CSS 截断，避免卡片被撑高
  const detail = prompt.trim().replace(/\s+/g, " ");
  // 已结束：与聊天里的自动化卡片同口径，副标题只留「已结束」，不再展示时间与任务内容
  if (status === "已结束") return t("已结束");
  if (status === "已暂停") return detail ? `${t("已暂停")} · ${detail}` : t("已暂停");
  const when = cardTimeLabel(schedule, t);
  return detail ? `${when} · ${detail}` : when;
}

// 把排期条件说成人话，用于新会话里 AI 的回复文案（「每天 18:00」「每周六 18:00」）
export function describeSchedule(schedule: ScheduleState): string {
  const { time } = schedule;
  switch (schedule.cycle) {
    case "每天":
      return `每天 ${time}`;
    case "每周":
      return `每${joinChoices(schedule.weekdays)} ${time}`;
    case "每月":
      return `每月${joinChoices(schedule.monthDays)} ${time}`;
    case "每年":
      return `每年${schedule.yearMonth}月${schedule.yearDay} ${time}`;
    case "仅一次":
      return `${schedule.onceYear !== undefined ? `${schedule.onceYear}年` : ""}${schedule.yearMonth}月${schedule.yearDay} ${time}`;
    case "自定义": {
      const every = `每 ${schedule.customInterval} ${schedule.customUnit}`;
      if (schedule.customUnit === "分" || schedule.customUnit === "小时") return every;
      if (schedule.customUnit === "周") return `${every}的${joinChoices(schedule.weekdays)} ${time}`;
      if (schedule.customUnit === "月") return `${every}的${joinChoices(schedule.customMonthDays)} ${time}`;
      return `${every} ${time}`;
    }
    default:
      return time;
  }
}

// 分词匹配：中文按词表最长命中，英文按单词边界命中；同分时取词表里更靠前的图标
export function resolveAutomationIcon(text: string): AutomationIcon {
  const source = text.toLowerCase();
  let bestIcon: AutomationIcon = "file-text";
  let bestScore = 0;
  (Object.keys(AUTOMATION_ICONS) as AutomationIcon[]).forEach(icon => {
    let score = 0;
    for (const keyword of AUTOMATION_ICONS[icon]) {
      const word = keyword.toLowerCase();
      if (!word) continue;
      if (/^[a-z0-9 -]+$/.test(word)) {
        // 英文关键词按单词匹配，避免 daily 命中 day
        if (new RegExp(`(^|[^a-z])${word}([^a-z]|$)`).test(source)) score += word.length * 2;
      } else if (source.includes(word)) {
        score += word.length; // 中文按命中词长度加权，长词更具体
      }
    }
    if (score > bestScore) { bestScore = score; bestIcon = icon; }
  });
  return bestIcon;
}

export function automationIconSrc(icon: AutomationIcon | string): string {
  return `/assets/kubai/${icon}.svg`;
}

// 任务/卡片的图标地址：优先用真实检索到的那个（/api/icon?name=xxx），
// 拿不到时按任务语义退回本地图标，保证任何情况下都有图。
export function taskIconSrc(task: { icon: AutomationIcon | string; iconUrl?: string }): string {
  return task.iconUrl || automationIconSrc(task.icon);
}

// 排期时刻（18:00）→ 首次执行时刻（18:01），与设计稿一致
function runStamp(time: string): string {
  const matched = /^(\d{1,2}):(\d{2})$/.exec(time);
  return matched ? `${matched[1].padStart(2, "0")}:01` : "18:01";
}

// 运行记录构造放在纯模块里，方便 Node 单测直接验证示例记录的字段口径。
// 新建任务不铺示例记录：示例记录只属于预置的演示种子。
export { buildRunRecords } from "../../automation/run-records.ts";

// 运行记录正文 = 这次执行「AI 产出的结果」的单行预览（纯函数放在 automation/run-preview.ts，
// 那边的模块不带扩展名导入，Node 单测能直接跑）。指令在任务详情里已有，记录再重复一遍没有信息量。
export { runResultPreview } from "../../automation/run-preview.ts";

// 任务是否已经触发过（跑过至少一次）→ 决定详情栏「每次执行都新建任务」复选框是否只读。
// 判定口径放在纯模块里（automation/execution-mode.ts），Node 单测直接验证。
export { automationTriggered } from "../../automation/execution-mode.ts";

// 排期 / 结束时间是否已经过期（判定在纯模块 schedule-validity.ts 里，Node 单测直接验证）。
export { isOnceScheduleExpired, isEndTimeExpired } from "../../automation/schedule-validity.ts";

// 「立即执行」补一条成功记录，插到最前面（最新在上）
// conversationId / messageIndex：这次执行落在哪个对话的第几条消息（AI 那条结果消息），供图钉定位。
// text 先占位成本次指令，等 run.end 拿到真实回答后再换成结果预览（替换逻辑在 App 的 run.end 里）。
export function makeRunRecord(prompt: string, conversationId?: number, messageIndex?: number): RunRecord {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const sent = prompt.trim().replace(/\s+/g, " ");
  return {
    id: `run-${now.getTime()}`,
    time,
    status: "成功",
    text: sent || "按计划执行本任务",
    duration: "4m59s",
    conversationId,
    messageIndex,
  };
}

export { pad2, buildDefaultEndDate, joinChoices, runStamp };
