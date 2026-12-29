import assert from "node:assert/strict";
import { test } from "node:test";
import { isEndTimeExpired, isOnceScheduleExpired } from "./schedule-validity.ts";
import { DEMO_AUTOMATION_TASKS } from "../mode-data.ts";

// 「仅一次」排期 / 高级设置「结束时间 = 指定时间」的过期判定：
// 详情栏点保存时才校验并展示红字，过期时拦下不写回。

const schedule = (overrides = {}) => ({
  cycle: "仅一次",
  weekdays: ["周一"],
  monthDays: ["1号"],
  yearMonth: 12,
  yearDay: "10号",
  time: "18:00",
  customInterval: 1,
  customUnit: "天",
  customMonthDays: ["1号"],
  ...overrides,
});

test("仅一次：日期时刻已过 → 过期", () => {
  const now = new Date(2026, 11, 15, 12, 0, 0);
  assert.equal(isOnceScheduleExpired(schedule({ yearMonth: 12, yearDay: "10号", time: "10:00" }), now), true, "12月10号早过了");
  assert.equal(isOnceScheduleExpired(schedule({ yearMonth: 12, yearDay: "15号", time: "11:59" }), now), true, "当天更早时刻也算过期");
  assert.equal(isOnceScheduleExpired(schedule({ yearMonth: 12, yearDay: "15号", time: "12:00" }), now), true, "刚好到点也算过期");
});

test("仅一次：还没到 → 不过期", () => {
  const now = new Date(2026, 11, 15, 12, 0, 0);
  assert.equal(isOnceScheduleExpired(schedule({ yearMonth: 12, yearDay: "15号", time: "12:01" }), now), false, "一分钟后");
  assert.equal(isOnceScheduleExpired(schedule({ yearMonth: 12, yearDay: "20号", time: "09:00" }), now), false, "未来日期");
});

test("周期任务不校验过期", () => {
  const now = new Date(2026, 11, 15, 12, 0, 0);
  assert.equal(isOnceScheduleExpired(schedule({ cycle: "每天", yearMonth: 12, yearDay: "1号", time: "09:00" }), now), false, "每天");
  assert.equal(isOnceScheduleExpired(schedule({ cycle: "每周", weekdays: ["周一"], time: "09:00" }), now), false, "每周");
  assert.equal(isOnceScheduleExpired(schedule({ cycle: "自定义", customUnit: "天", time: "09:00" }), now), false, "自定义");
});

test("指定时间结束时间：到点或已过 → 过期", () => {
  const now = new Date(2026, 11, 15, 12, 0, 0);
  const endConfig = (overrides = {}) => ({
    mode: "指定时间",
    date: { year: 2026, month: 12, day: 8 },
    time: "09:00",
    repeatTimes: 10,
    ...overrides,
  });
  assert.equal(isEndTimeExpired(endConfig(), now), true, "12 月 8 日早过了");
  assert.equal(isEndTimeExpired(endConfig({ date: { year: 2026, month: 12, day: 15 }, time: "12:00" }), now), true, "刚好到点也算过期");
  assert.equal(isEndTimeExpired(endConfig({ date: { year: 2026, month: 12, day: 15 }, time: "12:01" }), now), false, "一分钟后还没到");
  assert.equal(isEndTimeExpired(endConfig({ mode: "永不" }), now), false, "永不不过期");
  assert.equal(isEndTimeExpired(endConfig({ mode: "重复" }), now), false, "重复 N 次不校验时间");
  assert.equal(isEndTimeExpired(undefined, now), false, "没有结束时间配置不过期");
});

test("演示种子：两条已结束任务的结束来源不同", () => {
  const byId = new Map(DEMO_AUTOMATION_TASKS.map(task => [task.id, task]));
  const once = byId.get("demo-automation-5");
  const reachedEnd = byId.get("demo-automation-6");
  assert.equal(once?.status, "已结束");
  assert.equal(once?.schedule.cycle, "仅一次", "仅一次跑完 → 已结束");
  assert.equal(reachedEnd?.status, "已结束");
  assert.equal(reachedEnd?.schedule.cycle, "每周", "循环任务也能因结束时间到了而结束");
  assert.equal(reachedEnd?.endConfig?.mode, "指定时间", "示例任务设置了结束时间");
  assert.ok(reachedEnd?.endConfig?.date.year !== undefined, "结束时间带日期");
});

test("仅一次显式年份跨年后仍为固定日期，闰年有效且非法日期不滚动", () => {
  const future = schedule({onceYear: 2027, yearMonth: 1, yearDay: "1号", time: "00:01"});
  assert.equal(isOnceScheduleExpired(future, new Date(2026, 11, 31, 23, 59)), false);
  assert.equal(isOnceScheduleExpired(future, new Date(2027, 0, 1, 0, 1)), true);
  assert.equal(isOnceScheduleExpired(future, new Date(2028, 0, 1, 0, 0)), true);
  assert.equal(isOnceScheduleExpired(schedule({onceYear: 2028, yearMonth: 2, yearDay: "29号", time: "09:00"}), new Date(2028,1,28,12)), false);
  assert.equal(isOnceScheduleExpired(schedule({onceYear: 2027, yearMonth: 2, yearDay: "29号", time: "09:00"}), new Date(2027,1,28,12)), true);
  assert.equal(isOnceScheduleExpired(schedule({cycle: "每年", onceYear: 2026, yearMonth: 1, yearDay: "1号"}), new Date(2027,1,1)), false);
});
