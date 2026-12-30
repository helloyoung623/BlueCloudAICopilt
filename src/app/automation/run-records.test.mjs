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

test("自动化记录摘要：安全压平 HTML 段落、列表、实体，且旧 Markdown 摘要不变",async()=>{
 const {runResultPreview,runDurationText}=await import("./run-preview.ts");
 assert.equal(runResultPreview("<p>今日新闻 &amp; 事件</p><ul><li>第一项</li><li><strong>第二项</strong></li></ul>"),"今日新闻 & 事件 · 第一项 · 第二项");
 assert.equal(runResultPreview("<script>恶意内容</script><p>正常正文</p><img src='https://example.test/pixel'>"),"正常正文");
 assert.equal(runResultPreview("## 工作总结\n- **任务**\n- 第二项"),"工作总结 · 任务 · 第二项");
 assert.equal(runDurationText(13020),"13s");
 assert.equal(runDurationText(65000),"1m05s");
});
