import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDefaultOnceSchedule } from "./default-once.ts";

// 「仅一次」默认时间：当前时间 + 60 秒，向上取整到分钟。

test("整分钟：+60 秒 → 下一分钟整", () => {
  const result = buildDefaultOnceSchedule(new Date(2026, 11, 15, 13, 17, 0));
  assert.deepEqual(result, { yearMonth: 12, yearDay: "15号", time: "13:18" });
});

test("带秒：+60 秒后向上取整到再下一分钟", () => {
  const result = buildDefaultOnceSchedule(new Date(2026, 11, 15, 13, 17, 30));
  assert.deepEqual(result, { yearMonth: 12, yearDay: "15号", time: "13:19" });
  const edge = buildDefaultOnceSchedule(new Date(2026, 11, 15, 13, 17, 1));
  assert.deepEqual(edge, { yearMonth: 12, yearDay: "15号", time: "13:19" });
});

test("跨天：月 / 日跟着进位", () => {
  const result = buildDefaultOnceSchedule(new Date(2026, 11, 15, 23, 59, 0));
  assert.deepEqual(result, { yearMonth: 12, yearDay: "16号", time: "00:00" });
  const withSeconds = buildDefaultOnceSchedule(new Date(2026, 11, 15, 23, 59, 30));
  assert.deepEqual(withSeconds, { yearMonth: 12, yearDay: "16号", time: "00:01" });
});
