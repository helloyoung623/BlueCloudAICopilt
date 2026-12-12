import assert from "node:assert/strict";
import { test } from "node:test";
import { repairLegacyAutomationTargets } from "./target-cleanup.ts";

const conversation = (id, title, messageCount = 1) => ({
  id,
  title,
  messages: Array.from({ length: messageCount }, (_, index) => ({ role: "user", text: `消息 ${index}` })),
});

const task = (extra = {}) => ({
  id: "automation-1",
  title: "总结每日大事新闻",
  cycle: "每天 · 09:00",
  description: "每天 09:00执行",
  status: "已启用",
  schedule: {},
  prompt: "汇总每日大事新闻",
  icon: "newspaper",
  ...extra,
});

test("去掉旧版本多建的「（自动化）」空落点会话，落点指回创建任务的会话", () => {
  const conversations = [
    conversation(1, "总结每日大事新闻"),
    conversation(2, "总结每日大事新闻（自动化）", 0),
  ];
  const result = repairLegacyAutomationTargets(conversations, [task({ sourceConversationId: 1, targetConversationId: 2 })]);
  assert.deepEqual(result.conversations.map(item => item.id), [1], "空落点会话要被移除");
  assert.equal(result.tasks[0].targetConversationId, 1, "落点改到创建本任务的会话");
});

test("清掉落点后任务本身和其它字段不变", () => {
  const conversations = [conversation(1, "总结每日大事新闻"), conversation(2, "总结每日大事新闻（自动化）", 0)];
  const original = task({ sourceConversationId: 1, targetConversationId: 2, newSessionEachRun: false });
  const [next] = repairLegacyAutomationTargets(conversations, [original]).tasks;
  assert.equal(next.title, original.title);
  assert.equal(next.prompt, original.prompt);
  assert.equal(next.status, original.status);
  assert.equal(next.newSessionEachRun, false);
});

test("有执行记录的落点会话不当成遗留垃圾（哪怕标题带后缀）", () => {
  const conversations = [conversation(1, "总结每日大事新闻"), conversation(2, "总结每日大事新闻（自动化）", 2)];
  const result = repairLegacyAutomationTargets(conversations, [task({ sourceConversationId: 1, targetConversationId: 2 })]);
  assert.equal(result.conversations.length, 2);
  assert.equal(result.tasks[0].targetConversationId, 2);
});

test("用户自己选中的已有任务（标题不带后缀）不被删", () => {
  const conversations = [conversation(1, "总结每日大事新闻"), conversation(3, "每日早报", 0)];
  const result = repairLegacyAutomationTargets(conversations, [task({ sourceConversationId: 1, targetConversationId: 3 })]);
  assert.equal(result.conversations.length, 2);
  assert.equal(result.tasks[0].targetConversationId, 3);
});

test("创建任务的会话已不存在时不动数据（找不到可回退的落点）", () => {
  const conversations = [conversation(2, "总结每日大事新闻（自动化）", 0)];
  const result = repairLegacyAutomationTargets(conversations, [task({ sourceConversationId: 1, targetConversationId: 2 })]);
  assert.equal(result.conversations.length, 1);
  assert.equal(result.tasks[0].targetConversationId, 2);
});

test("没有落点会话或没有任务时原样返回", () => {
  const conversations = [conversation(1, "总结每日大事新闻"), conversation(2, "总结每日大事新闻（自动化）", 0)];
  assert.deepEqual(
    repairLegacyAutomationTargets(conversations, []).conversations.map(item => item.id),
    [1, 2],
  );
  assert.deepEqual(
    repairLegacyAutomationTargets(conversations, [task({ sourceConversationId: 1 })]).conversations.map(item => item.id),
    [1, 2],
  );
});
