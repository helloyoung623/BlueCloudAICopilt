import test from "node:test";
import assert from "node:assert/strict";
import { formatMessageTime } from "./message-time.ts";

// 用本地时间构造，断言不受运行机器时区影响。
const localTime = (y, m, d, h, min) => new Date(y, m - 1, d, h, min).getTime();

test("按本地时区格式化为 YYYY.MM.DD HH:mm", () => {
  assert.equal(formatMessageTime(localTime(2026, 12, 18, 9, 19)), "2026.12.18 09:19");
  assert.equal(formatMessageTime(localTime(2026, 1, 2, 23, 5)), "2026.01.02 23:05");
});

test("没有时间戳（历史老消息）不显示", () => {
  assert.equal(formatMessageTime(undefined), "");
  assert.equal(formatMessageTime(Number.NaN), "");
  assert.equal(formatMessageTime(Number.POSITIVE_INFINITY), "");
});
