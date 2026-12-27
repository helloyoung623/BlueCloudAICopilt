import assert from "node:assert/strict";
import test from "node:test";
import { insertDemoResultTasks } from "./demo-result-tasks.ts";
import { ONE_DRIVE_SAMPLE, OUTLOOK_SAMPLE } from "./demo-responses.ts";

test("两个结果演示紧随原三个示例，沿用原卡片数据，既有任务原样保留", () => {
  const initial = [
    { id: 11, title: "确认一", messages: [{ intentConfirmation: { demo: true } }] },
    { id: 12, title: "确认二", messages: [{ intentConfirmation: { demo: true } }] },
    { id: 13, title: "审批", messages: [{ approval: { demo: true } }] },
    { id: 14, title: "置顶", pinned: true, messages: [] },
    { id: 15, title: "项目任务", projectId: 1, messages: [] },
    { id: 16, title: "普通任务", messages: [] },
  ];
  const next = insertDemoResultTasks(initial);
  assert.deepEqual(next.map(item => item.title), ["确认一", "确认二", "审批", "找出最近一周的邮件", "找文件", "置顶", "项目任务", "普通任务"]);
  assert.deepEqual(next.filter(item => item.id <= 16), initial);
  assert.equal(new Set(next.map(item => item.id)).size, next.length);
  assert.equal(next[3].messages[2].outlookMails, OUTLOOK_SAMPLE);
  const files = next[4].messages[2].oneDriveFiles;
  assert.deepEqual(files.slice(0, 2), ONE_DRIVE_SAMPLE.slice(0, 2));
  assert.equal(files[2].name, ONE_DRIVE_SAMPLE[2].name);
  assert.equal(files[2].meta, ONE_DRIVE_SAMPLE[2].meta);
  assert.equal(files[2].kind, ONE_DRIVE_SAMPLE[2].kind);
  assert.equal(files[2].highlight, undefined);
  assert.ok(ONE_DRIVE_SAMPLE[2].highlight, "原快捷入口示例不变");
  assert.ok(next[3].messages[2].text.includes("非真实"));
  assert.ok(next[4].messages[2].text.includes("非真实"));
  assert.equal(next[3].messages[1].thinking, false);
  assert.equal(next[4].messages[1].thinking, false);
});
