import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureDemoAutomationSources } from "./demo-source.ts";
import { DEMO_AUTOMATION_TASKS, DEMO_TASKS } from "../mode-data.ts";

// 演示自动化任务的「创建会话」种子：点运行记录图钉要能跳回会话，
// 并且在那条会话里同时看到创建记录和运行记录。

test("种子任务带落点，且落点指向真实存在的会话消息", () => {
  const byId = new Map(DEMO_TASKS.map(item => [item.id, item]));
  const demoTasks = DEMO_AUTOMATION_TASKS.filter(task => task.id.startsWith("demo-automation-"));
  assert.equal(demoTasks.length, 3, "三个预置演示任务都应参与种子升级");

  for (const task of demoTasks) {
    assert.ok(task.sourceConversationId !== undefined, `${task.id} 应有创建会话 id`);
    const conversation = byId.get(task.sourceConversationId);
    assert.ok(conversation, `${task.id} 的创建会话应在演示会话种子里`);
    // 创建记录：带自动化卡片的 AI 消息
    assert.ok(
      conversation.messages.some(message => message.automation?.taskId === task.id),
      `${task.id} 的会话里应有创建记录`,
    );
    for (const record of task.records ?? []) {
      if (record.status === "未执行") continue;
      assert.equal(record.conversationId, task.sourceConversationId, "运行记录落在创建会话");
      assert.ok(
        typeof record.messageIndex === "number"
          && conversation.messages[record.messageIndex]?.text === record.text,
        `${record.id} 的 messageIndex 应指向该次运行的提问消息`,
      );
    }
  }
});

test("重复升级幂等：已有创建会话的任务不重复添加", () => {
  const again = ensureDemoAutomationSources(DEMO_TASKS, DEMO_AUTOMATION_TASKS);
  assert.equal(again.changed, false, "种子已经升级过，不应再改动");
  assert.equal(again.conversations.length, DEMO_TASKS.length);
});

test("旧种子（缺创建会话/落点）就地补齐，用户自建任务不碰", () => {
  const legacyTasks = DEMO_AUTOMATION_TASKS
    .filter(task => task.id.startsWith("demo-automation-"))
    .map(task => ({
      ...task,
      sourceConversationId: undefined,
      records: (task.records ?? []).map(({ conversationId, messageIndex, ...rest }) => rest),
    }));
  const userTask = { ...legacyTasks[0], id: "my-own-task", title: "我自己的任务" };
  const source = ensureDemoAutomationSources([], [...legacyTasks, userTask]);

  assert.equal(source.changed, true);
  assert.equal(source.addedConversations.length, 3);
  for (const task of source.tasks) {
    if (task.id === "my-own-task") {
      assert.equal(task.sourceConversationId, undefined, "用户自建任务不被改写");
      continue;
    }
    assert.ok(task.sourceConversationId !== undefined);
    assert.ok(source.conversations.some(item => item.id === task.sourceConversationId));
    // 「未执行」没有图钉，本来就没有落点；其余运行记录都要落在创建会话上。
    assert.ok((task.records ?? []).every(record =>
      record.status === "未执行" || record.conversationId === task.sourceConversationId));
  }
});
