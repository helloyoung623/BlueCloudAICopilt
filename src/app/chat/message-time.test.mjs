import test from "node:test";
import assert from "node:assert/strict";
import { formatMessageTime, formatDateTime, formatListTime, parseListTime } from "./message-time.ts";
import { withDemoSendTimes, demoMessageAt } from "./demo-message-times.ts";

// 用本地时间构造，断言不受运行机器时区影响。
const localTime = (y, m, d, h, min) => new Date(y, m - 1, d, h, min).getTime();

test("消息时间按列表分级：当日 HH:mm / 跨日 MM-DD HH:mm / 跨年 YYYY-MM-DD HH:mm", () => {
  const now = new Date(2026, 11, 16, 21, 30);
  assert.equal(formatMessageTime(localTime(2026, 12, 16, 9, 19), now), "09:19", "当日只显时分");
  assert.equal(formatMessageTime(localTime(2026, 12, 15, 23, 5), now), "12-15 23:05", "同年跨日显月日时分");
  assert.equal(formatMessageTime(localTime(2026, 1, 2, 9, 19), now), "01-02 09:19", "同年更早月份显月日时分");
  assert.equal(formatMessageTime(localTime(2025, 1, 2, 23, 5), now), "2025-01-02 23:05", "跨年显完整日期时间");
});

test("formatDateTime 统一格式：月日时分一律补零，分隔符为短横线/冒号", () => {
  assert.equal(formatDateTime(new Date(2017, 7, 1, 17, 49)), "2017-08-01 17:49");
  assert.equal(formatDateTime(new Date(2026, 1, 5, 8, 3)), "2026-02-05 08:03");
  assert.equal(formatDateTime(new Date("invalid")), "--");
});

test("formatListTime 列表分级：当日 HH:mm / 跨日 MM-DD HH:mm / 跨年 YYYY-MM-DD HH:mm", () => {
  const now = new Date(2026, 11, 16, 21, 30);
  assert.equal(formatListTime(localTime(2026, 12, 16, 8, 5), now), "08:05", "当日只显时分，且补零");
  assert.equal(formatListTime(localTime(2026, 12, 15, 23, 9), now), "12-15 23:09", "同年跨日显月日时分");
  assert.equal(formatListTime(localTime(2026, 1, 2, 9, 19), now), "01-02 09:19", "同年更早月份也显月日时分");
  assert.equal(formatListTime(localTime(2025, 12, 31, 18, 42), now), "2025-12-31 18:42", "跨年显完整日期时间");
  assert.equal(formatListTime(undefined, now), "--", "空值占位");
  assert.equal(formatListTime(Number.NaN, now), "--", "无效值占位");
});

test("parseListTime 反解析三级格式（供列表时间筛选）", () => {
  const now = new Date(2026, 11, 16, 21, 30);
  assert.equal(formatDateTime(new Date(parseListTime("21:05", now))), "2026-12-16 21:05", "当日补今天日期");
  assert.equal(formatDateTime(new Date(parseListTime("12-15 23:09", now))), "2026-12-15 23:09", "跨日补当年");
  assert.equal(formatDateTime(new Date(parseListTime("2025-12-31 18:42", now))), "2025-12-31 18:42", "跨年完整解析");
  assert.equal(formatDateTime(new Date(parseListTime("36 MB · 11-12 09:30", now))), "2026-11-12 09:30", "能从带前缀的 meta 文本里解析");
  assert.equal(parseListTime("随便文本", now), undefined, "解析失败返回 undefined");
});

test("空/无效值统一占位 --，不拿现在冒充", () => {
  assert.equal(formatMessageTime(undefined), "--");
  assert.equal(formatMessageTime(Number.NaN), "--");
  assert.equal(formatMessageTime(Number.POSITIVE_INFINITY), "--");
});

test("演示数据补齐时间：用户消息和 AI 回复都补，中间消息不补", () => {
  const items = [{
    messages: [
      { role: "user", text: "问" },
      { role: "process", text: "执行中" },
      { role: "ai", text: "答" },
    ],
  }];
  const [fixed] = withDemoSendTimes(items);
  assert.equal(fixed.messages[0].at, demoMessageAt(0), "用户消息按自己的位置补时间");
  assert.equal(fixed.messages[1].at, undefined, "执行过程不补时间，不占位");
  assert.equal(fixed.messages[2].at, demoMessageAt(2), "AI 回复按自己的位置补时间");
  assert.equal(formatMessageTime(fixed.messages[2].at).length > 0, true, "AI 回复时间可格式化显示");
});

test("已有时间的消息不被覆盖", () => {
  const existing = 12345;
  const [fixed] = withDemoSendTimes([{ messages: [
    { role: "user", text: "问", at: existing },
    { role: "ai", text: "答" },
  ] }]);
  assert.equal(fixed.messages[0].at, existing, "用户已有时间保持不动");
  assert.equal(fixed.messages[1].at, demoMessageAt(1), "只补缺的 AI 时间");
});
