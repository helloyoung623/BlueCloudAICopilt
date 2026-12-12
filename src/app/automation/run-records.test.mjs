import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRunRecords } from "./run-records.ts";

// 示例执行记录只用于预置的演示种子任务；这里守住种子记录的字段口径。
// 用户新建的任务不带任何 mock 记录（App 层落库时直接写 records: []）。
test("演示种子记录含成功/未执行/失败三类且带上会话 id", () => {
  const records = buildRunRecords("每天早上汇总未读邮件", "09:00", 7);
  assert.equal(records.length, 4);
  assert.ok(records.some(record => record.status === "成功"));
  assert.ok(records.some(record => record.status === "未执行"));
  assert.ok(records.some(record => record.status === "失败"));
  assert.ok(records.every(record => record.conversationId === 7));
});
