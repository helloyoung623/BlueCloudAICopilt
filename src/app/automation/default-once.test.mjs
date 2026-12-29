import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDefaultOnceSchedule } from "./default-once.ts";

// 「仅一次」默认时间：当前时间 + 60 秒，向上取整到分钟。

test("整分钟：+60 秒 → 下一分钟整", () => {
  const result = buildDefaultOnceSchedule(new Date(2026, 11, 15, 13, 17, 0));
  assert.deepEqual(result, { onceYear: 2026, yearMonth: 12, yearDay: "15号", time: "13:18" });
});

test("带秒：+60 秒后向上取整到再下一分钟", () => {
  const result = buildDefaultOnceSchedule(new Date(2026, 11, 15, 13, 17, 30));
  assert.deepEqual(result, { onceYear: 2026, yearMonth: 12, yearDay: "15号", time: "13:19" });
  const edge = buildDefaultOnceSchedule(new Date(2026, 11, 15, 13, 17, 1));
  assert.deepEqual(edge, { onceYear: 2026, yearMonth: 12, yearDay: "15号", time: "13:19" });
});

test("跨天：月 / 日跟着进位", () => {
  const result = buildDefaultOnceSchedule(new Date(2026, 11, 15, 23, 59, 0));
  assert.deepEqual(result, { onceYear: 2026, yearMonth: 12, yearDay: "16号", time: "00:00" });
  const withSeconds = buildDefaultOnceSchedule(new Date(2026, 11, 15, 23, 59, 30));
  assert.deepEqual(withSeconds, { onceYear: 2026, yearMonth: 12, yearDay: "16号", time: "00:01" });
});

test("跨年及闰日默认排期保留完整真实年份", () => {
  assert.deepEqual(buildDefaultOnceSchedule(new Date(2026, 11, 31, 23, 59, 30)), { onceYear: 2027, yearMonth: 1, yearDay: "1号", time: "00:01" });
  assert.deepEqual(buildDefaultOnceSchedule(new Date(2028, 1, 28, 23, 59, 0)), { onceYear: 2028, yearMonth: 2, yearDay: "29号", time: "00:00" });
});
