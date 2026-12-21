import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureDemoAutomationSources, resetDemoAutomationSources } from "./demo-source.ts";
import { DEMO_AUTOMATION_TASKS, DEMO_TASKS } from "../mode-data.ts";
import { runResultPreview } from "./run-preview.ts";

// 演示自动化任务的「创建会话」种子：点运行记录图钉要能跳回会话，
// 并且在那条会话里同时看到创建记录和运行记录。
// 运行记录的正文是这次执行「AI 产出的结果」（单行预览），落点指向那条结果消息。

test("种子任务带落点，且落点指向真实存在的会话消息", () => {
  const byId = new Map(DEMO_TASKS.map(item => [item.id, item]));
  const demoTasks = DEMO_AUTOMATION_TASKS.filter(task => task.id.startsWith("demo-automation-"));
  assert.equal(demoTasks.length, 7, "七个预置演示任务都应参与种子升级");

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
      // 勾了「每次执行都新建任务」的任务：落点是自己那条执行会话，不是创建会话
      const runConversation = task.newSessionEachRun ? byId.get(record.conversationId) : conversation;
      assert.ok(runConversation, `${record.id} 的落点会话应在演示会话种子里`);
      if (!task.newSessionEachRun) assert.equal(record.conversationId, task.sourceConversationId, "运行记录落在创建会话");
      const answer = runConversation.messages[record.messageIndex];
      assert.equal(answer?.role, "ai", `${record.id} 的 messageIndex 应指向这次执行的结果消息`);
      assert.equal(answer.automation, undefined, "落点不能是创建任务那张卡片");
      assert.equal(record.text, runResultPreview(answer.text), `${record.id} 的正文是结果预览`);
      assert.ok(record.text.length > 0, `${record.id} 的结果预览不能为空`);
    }
  }
});

test("「已结束」的种子任务：仅一次、跑过一轮成功、落点在创建会话", () => {
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-5");
  assert.ok(task, "应有已结束的示例任务");
  assert.equal(task.status, "已结束");
  assert.equal(task.schedule.cycle, "仅一次", "跑完即结束的任务应为仅一次");
  const runs = (task.records ?? []).filter(record => record.status !== "未执行");
  assert.equal(runs.length, 1, "仅一次的任务只有这一轮执行");
  assert.equal(runs[0].status, "成功");
  assert.equal(task.targetConversationId, task.sourceConversationId, "「运行于」指向创建任务");
});

test("「每次执行都新建任务」的种子任务：一次执行一条新会话，落点各在各的会话", () => {
  const byId = new Map(DEMO_TASKS.map(item => [item.id, item]));
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-4");
  assert.equal(task.newSessionEachRun, true);
  assert.ok(task.projectId !== undefined, "每次新建的任务要挂项目");
  const runs = (task.records ?? []).filter(record => record.status !== "未执行");
  assert.equal(runs.length, 2, "种子应有两次真实执行");

  const conversationIds = runs.map(record => record.conversationId);
  assert.equal(new Set(conversationIds).size, runs.length, "两次执行不能落在同一条会话");
  assert.ok(!conversationIds.includes(task.sourceConversationId), "执行不能写回创建会话");
  for (const record of runs) {
    const conversation = byId.get(record.conversationId);
    assert.equal(conversation.projectId, task.projectId, "执行会话挂在任务指定的项目下");
    assert.equal(conversation.title, task.title.slice(0, 20), "执行会话标题取任务名");
    assert.equal(conversation.messages.filter(message => message.role === "user").length, 1, "执行会话里只有那一轮提问");
    assert.equal(conversation.messages.at(-1).role, "ai", "落点是这一轮的结果消息");
  }
  // 创建会话里只留创建那一轮，不掺执行轮次
  const created = byId.get(task.sourceConversationId);
  const sent = task.prompt.trim().replace(/\s+/g, " ");
  assert.equal(created.messages.filter(message => message.role === "user" && message.text === sent).length, 0);
});

test("「运行于」绑到具体任务：不勾新会话的种子任务落点是自己的创建会话", () => {
  for (const task of DEMO_AUTOMATION_TASKS) {
    if (task.newSessionEachRun) {
      assert.equal(task.targetConversationId, undefined, "每次执行都新建任务的不写落点会话");
      continue;
    }
    assert.equal(task.targetConversationId, task.sourceConversationId, `${task.id} 的「运行于」应指向它的创建任务`);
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
  // 7 条创建会话（「每次执行都新建任务」那条任务的执行会话另算，不进 addedConversations）
  assert.equal(source.addedConversations.length, 7);
  for (const task of source.tasks) {
    if (task.id === "my-own-task") {
      assert.equal(task.sourceConversationId, undefined, "用户自建任务不被改写");
      continue;
    }
    assert.ok(task.sourceConversationId !== undefined);
    assert.ok(source.conversations.some(item => item.id === task.sourceConversationId));
    // 「未执行」没有图钉，本来就没有落点；勾了新会话的任务落点在各自的执行会话上，
    // 其余运行记录都落在创建会话。
    assert.ok((task.records ?? []).every(record => record.status === "未执行"
      || (task.newSessionEachRun
        ? record.conversationId !== undefined && record.conversationId !== task.sourceConversationId
        : record.conversationId === task.sourceConversationId)));
  }
});

test("每周经营复盘：2 条运行记录 → 创建会话里 3 条用户发送消息", () => {
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-2");
  assert.ok(task, "应有「每周经营复盘」预置任务");
  const runs = (task.records ?? []).filter(record => record.status !== "未执行");
  assert.equal(runs.length, 2, "「每周经营复盘」应有两条运行记录");
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  assert.ok(conversation);
  const userMessages = conversation.messages.filter(message => message.role === "user");
  assert.equal(userMessages.length, 3, "会话里应有 1 条创建 + 2 条运行 = 3 条用户发送消息");
  // 每条运行记录的落点都指向一条结果消息，落点前面两行才是这次的提问
  for (const record of runs) {
    assert.equal(conversation.messages[record.messageIndex]?.role, "ai");
    assert.equal(conversation.messages[record.messageIndex]?.text
      ? runResultPreview(conversation.messages[record.messageIndex].text) : "", record.text);
    assert.equal(conversation.messages[record.messageIndex - 2]?.text, task.prompt, "结果前面是这次真正发出去的指令");
    assert.ok(record.text.includes("本周经营复盘"), `记录正文是复盘结果：${record.text.slice(0, 16)}`);
  }
  // 会话里两次运行按时间先后排（17:00 在前、23:09 在后），列表仍是最新在上
  const runIndexes = runs.map(record => record.messageIndex).sort((a, b) => a - b);
  assert.equal(conversation.messages[runIndexes[0] - 2]?.text, task.prompt);
  assert.ok(runIndexes[0] < runIndexes[1], "运行消息按时间先后追加");
  const [earlier, later] = [...runs].sort((a, b) => a.time.localeCompare(b.time));
  assert.equal(later.time, "23:09", "列表中最新的一条是 23:09");
  assert.ok(later.messageIndex > earlier.messageIndex, "更晚执行的运行消息排在后面");
});

test("两次运行都给真实结果，不是占位回复", () => {
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-2");
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  const answers = conversation.messages
    .filter(message => message.role === "ai" && !message.automation)
    .map(message => message.text);
  assert.equal(answers.length, 2, "两次运行各有一条 AI 回复");
  for (const text of answers) {
    assert.ok(text.includes("本周经营复盘"), `复盘应有标题：${text.slice(0, 20)}`);
    assert.ok(/关键数据|数据截至/.test(text), `复盘应给出当次数据区：${text.slice(0, 20)}`);
    assert.ok(!/^已按任务要求执行完毕/.test(text), "不应是占位式结果");
  }
  assert.notEqual(answers[0], answers[1], "两次运行的结果不应一模一样");
  // 两次取数时间不同，数据也必须不同：17:00 是盘中快照，23:09 是晚间回流后的复算。
  const [earlier, later] = [...answers].sort((a, b) => (a.match(/1\.24|1\.27/)?.[0] ?? "").localeCompare(b.match(/1\.24|1\.27/)?.[0] ?? ""));
  assert.ok(earlier.includes("1.24 万") && later.includes("1.27 万"), "两次运行的周活跃用户数应不同");
});

test("每日早报一份记录里覆盖成功 / 失败 / 未执行三种状态", () => {
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-1");
  const statuses = (task.records ?? []).map(record => record.status);
  assert.ok(statuses.includes("成功"), "要有成功的运行记录");
  assert.ok(statuses.includes("失败"), "要有失败的运行记录");
  assert.ok(statuses.includes("未执行"), "要有未执行的运行记录");

  const failed = (task.records ?? []).find(record => record.status === "失败");
  assert.ok(failed?.duration, "失败记录同样有耗时");
  // 失败轮也要有落点：点图钉能看到这轮发出的消息和失败说明
  assert.equal(failed.conversationId, task.sourceConversationId);
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  const answer = conversation.messages[failed.messageIndex];
  assert.equal(answer?.role, "ai");
  assert.ok(answer.text.includes("失败原因"), "失败轮的结果是失败说明，不是简报");
  assert.ok(!answer.text.includes("每日早报\n\n**行业新闻**"), "失败轮不应给出完整简报");
  assert.equal(failed.text, runResultPreview(answer.text), "记录正文是失败说明的预览");
  assert.ok(failed.text.includes("504"), `失败记录的正文写明失败原因：${failed.text.slice(0, 20)}`);
  assert.equal(conversation.messages[failed.messageIndex - 2]?.text, task.prompt, "失败轮前面是这次发出的指令");

  // 「未执行」没有图钉，也就没有落点
  const skipped = (task.records ?? []).find(record => record.status === "未执行");
  assert.equal(skipped?.messageIndex, undefined);
  assert.equal(skipped?.duration, undefined);
});

test("每一轮都有执行过程：创建一轮 + 每次运行一轮", () => {
  for (const taskId of ["demo-automation-1", "demo-automation-2", "demo-automation-3"]) {
    const task = DEMO_AUTOMATION_TASKS.find(item => item.id === taskId);
    const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
    const processes = conversation.messages.filter(message => message.role === "process");
    const runs = (task.records ?? []).filter(record => record.status !== "未执行");
    assert.equal(processes.length, runs.length + 1, `${taskId} 应有一轮创建过程 + 每次运行一份过程`);
    assert.ok(processes.every(message => (message.preset?.actions ?? []).length >= 2), "过程要带动作行");
    assert.ok(processes.every(message => Boolean(message.preset?.summary)), "过程要有一句行动说明");

    // 提问 → 过程 → 回复：记录落点在结果上，前面两行是过程与提问
    for (const record of runs) {
      const prev = conversation.messages[record.messageIndex - 1];
      assert.equal(prev?.role, "process", `${record.id} 的结果前面应是执行过程`);
      const seconds = prev.processDurationMs / 1000;
      assert.equal(`${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`, record.duration);
      assert.equal(conversation.messages[record.messageIndex - 2]?.role, "user", "过程前面才是提问");
      assert.equal(conversation.messages[record.messageIndex]?.role, "ai", "过程后面才是结果");
    }
  }
  // 失败轮的过程里要写明失败步骤
  const morning = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-1");
  const conversation = DEMO_TASKS.find(item => item.id === morning.sourceConversationId);
  const failed = (morning.records ?? []).find(record => record.status === "失败");
  const failedProcess = conversation.messages[failed.messageIndex - 1];
  assert.ok(
    failedProcess.preset.actions.some(action => action.icon === "fail"),
    "失败轮的执行过程里应有失败步骤",
  );
});

test("旧数据升级：已有创建会话但运行记录缺落点时，就地补齐运行消息（幂等）", () => {
  // 模拟合并前落盘的数据：任务已有 sourceConversationId，会话里只有创建两条消息，
  // 运行记录没有 conversationId / messageIndex —— 这正是点图钉看不到运行消息的场景。
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-2");
  const fullConversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  // 只保留创建那一轮（提问 + 带卡片的回复，不含执行过程）
  const legacyMessages = fullConversation.messages.filter(message => message.role !== "process").slice(0, 2);
  const legacyConversation = { ...fullConversation, messages: legacyMessages };
  const legacyTask = {
    ...task,
    records: (task.records ?? []).map(({ conversationId, messageIndex, ...rest }) => rest),
  };
  const userTask = { ...legacyTask, id: "my-own-task", title: "我自己的任务" };

  const source = ensureDemoAutomationSources([legacyConversation], [legacyTask, userTask]);
  const upgraded = source.conversations.find(item => item.id === legacyConversation.id);
  assert.ok(upgraded);
  // 创建一轮 3 条（提问 + 过程 + 卡片回复）+ 两次运行各 3 条（提问 + 过程 + 结果）
  assert.equal(upgraded.messages.length, 9, "补齐后应有 3 条创建轮 + 两次运行各 3 条 = 9 条消息");
  assert.equal(upgraded.messages.filter(message => message.role === "user").length, 3);
  assert.equal(upgraded.messages.filter(message => message.role === "process").length, 3, "创建与每次运行都要有执行过程");

  const upgradedTask = source.tasks.find(item => item.id === task.id);
  for (const record of (upgradedTask.records ?? []).filter(record => record.status !== "未执行")) {
    assert.equal(record.conversationId, legacyConversation.id);
    const answer = upgraded.messages[record.messageIndex];
    assert.equal(answer?.role, "ai", "图钉落点指向这次执行的结果消息");
    assert.equal(record.text, runResultPreview(answer.text), "记录正文是结果预览");
  }
  assert.equal(source.tasks.find(item => item.id === "my-own-task").sourceConversationId, legacyTask.sourceConversationId, "用户自建任务不被改写");

  // 再升级一次不应重复追加
  const again = ensureDemoAutomationSources(source.conversations, source.tasks);
  assert.equal(again.changed, false, "升级应幂等");
  assert.equal(again.conversations.find(item => item.id === legacyConversation.id).messages.length, 9);
});

test("旧数据的文案校正：占位回复换成真实结果，记录正文跟着换成结果预览", () => {
  // 合并前落盘的数据：记录有落点，但正文是「按任务要求执行：…」的结果摘要，
  // 对应的 AI 回复是「已按任务要求执行完毕…」占位。
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-1");
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  const legacyMessages = conversation.messages.map(message => (
    message.role === "ai" && !message.automation
      ? { ...message, text: "已按任务要求执行完毕，结果已更新到本会话。" }
      : message
  ));
  const legacyTask = {
    ...task,
    records: (task.records ?? []).map(record => ({
      ...record,
      text: "按任务要求执行：汇总行业新闻与竞品动态。",
    })),
  };

  const source = ensureDemoAutomationSources([{ ...conversation, messages: legacyMessages }], [legacyTask]);
  const upgraded = source.conversations.find(item => item.id === conversation.id);
  const upgradedTask = source.tasks.find(item => item.id === task.id);

  for (const record of (upgradedTask.records ?? []).filter(item => item.status !== "未执行")) {
    // 提问 → 执行过程 → 结果：落点在结果上，正文是结果的预览
    const answer = upgraded.messages[record.messageIndex];
    assert.equal(upgraded.messages[record.messageIndex - 2]?.text, task.prompt, "提问正文不变");
    assert.equal(answer.role, "ai");
    assert.ok(answer.text.includes("行业新闻") || answer.text.includes("失败原因"), "占位回复换成真实简报或失败说明");
    assert.ok(!/^已按任务要求执行完毕/.test(answer.text));
    assert.equal(record.text, runResultPreview(answer.text), "记录正文改成这次执行的结果预览");
    assert.ok(!record.text.includes("按任务要求执行："), "旧的结果摘要被换掉");
  }
  assert.equal(upgraded.messages.length, legacyMessages.length, "只校正文案，不重复追加消息");
  assert.equal(ensureDemoAutomationSources(source.conversations, source.tasks).changed, false, "校正后幂等");
});

test("旧落盘数据的三态记录：就地补齐删不掉，按版本重建才能看到失败 / 未执行", () => {
  // 模拟合并前落盘的每日早报：只有两条「成功」记录，正文还是「按任务要求执行：…」摘要。
  const seedTask = DEMO_AUTOMATION_TASKS.find(task => task.id === "demo-automation-1");
  const conversation = DEMO_TASKS.find(item => item.id === seedTask.sourceConversationId);
  const legacyTask = {
    ...seedTask,
    records: [
      { id: "demo-run-1", time: "08:30", status: "成功", text: "按任务要求执行：汇总行业新闻与竞品动态。", duration: "3m12s" },
      { id: "demo-run-2", time: "08:31", status: "成功", text: "按任务要求执行：汇总行业新闻与竞品动态。", duration: "2m48s" },
    ],
  };
  const userTask = { ...legacyTask, id: "my-own-task", title: "我自己的任务", sourceConversationId: undefined };

  // 就地补齐只补不删：这就是旧浏览器一直全「成功」的原因。
  const patched = ensureDemoAutomationSources([conversation], [legacyTask, userTask]);
  const patchedTask = patched.tasks.find(task => task.id === "demo-automation-1");
  assert.equal(patchedTask.records.length, 2, "就地补齐不会删掉旧记录");
  assert.ok(patchedTask.records.every(record => record.status === "成功"), "三态进不来");

  // 版本迁移：记录集回到种子，成功 / 失败 / 未执行都在，正文是结果预览。
  const reset = resetDemoAutomationSources([conversation], [legacyTask, userTask], DEMO_AUTOMATION_TASKS);
  const resetTask = reset.tasks.find(task => task.id === "demo-automation-1");
  const resetConversation = reset.conversations.find(item => item.id === resetTask.sourceConversationId);
  const statuses = resetTask.records.map(record => record.status);
  assert.ok(statuses.includes("成功") && statuses.includes("失败") && statuses.includes("未执行"), "三态齐了");
  assert.equal(resetTask.records.length, seedTask.records.length, "记录集与当前种子一致");

  for (const record of resetTask.records) {
    if (record.status === "未执行") {
      assert.equal(record.duration, undefined, "未执行没有耗时和图钉");
      continue;
    }
    const answer = resetConversation.messages[record.messageIndex];
    assert.equal(answer?.role, "ai", `${record.id} 的落点应是结果消息`);
    assert.equal(record.text, runResultPreview(answer.text), `${record.id} 的正文是结果预览`);
    assert.ok(!record.text.includes("按任务要求执行："), "旧的结果摘要不再出现");
  }

  const untouched = reset.tasks.find(task => task.id === "my-own-task");
  assert.deepEqual(untouched, userTask, "用户自建任务原样返回");
});

test("用户在创建会话里点过「立即执行」后，每条记录仍各回各的结果", () => {
  // 截图里的场景：创建会话里既有两个种子轮次（17:00 / 23:09），
  // 又有用户当场点「立即执行」追加的两轮（15:45 成功 / 15:46 失败）。
  // 追加的轮次排在会话末尾、时间却最早 —— 旧实现按「记录序号」套轮次，
  // 于是每条记录的落点都挪到了别人的结果上（表现为所有图钉跳到同一条消息）。
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-2");
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  const seedAnswer = conversation.messages.find(message => message.role === "ai" && !message.automation).text;
  const round = (text) => ([
    { role: "user", text: task.prompt, instant: true },
    { role: "process", preset: { summary: "执行中", actions: [{ icon: "ok", text: "读取数据" }] }, instant: true },
    { role: "ai", text, instant: true },
  ]);
  const firstRunAt = conversation.messages.length;
  const messages = [...conversation.messages, ...round(seedAnswer), ...round(seedAnswer)];
  // 真实执行落点先记成这条提问，run.end 时才换成结果消息
  const liveRecords = [
    { id: "run-1546", time: "15:46", status: "失败", text: "本轮执行失败：上游超时", duration: "4m59s", conversationId: conversation.id, messageIndex: firstRunAt + 3 },
    { id: "run-1545", time: "15:45", status: "成功", text: runResultPreview(seedAnswer), duration: "4m59s", conversationId: conversation.id, messageIndex: firstRunAt },
  ];
  const withLive = { ...task, records: [...liveRecords, ...task.records] };

  const synced = ensureDemoAutomationSources([{ ...conversation, messages }], [withLive]);
  const nextTask = synced.tasks[0];
  const nextConversation = synced.conversations[0];

  // 落点不再按序号挪动：每条记录都指着自己的那一轮结果
  const byId = new Map(nextTask.records.map(record => [record.id, record]));
  assert.equal(byId.get("run-1545").messageIndex, firstRunAt + 2, "15:45 的记录落回自己那轮的结果");
  assert.equal(byId.get("run-1546").messageIndex, firstRunAt + 5, "15:46 的记录落回自己那轮的结果");
  for (const id of ["demo-run-3", "demo-run-5"]) {
    const record = byId.get(id);
    assert.ok(record.messageIndex < firstRunAt, `${id} 不应被追加轮次挤到别人的结果上`);
  }
  const pinned = nextTask.records.filter(record => record.status !== "未执行");
  assert.equal(
    new Set(pinned.map(record => record.messageIndex)).size,
    pinned.length,
    "每条记录的落点必须互不相同（不能都定位到同一条消息）",
  );
  for (const record of nextTask.records) {
    if (record.status === "未执行") continue;
    assert.equal(nextConversation.messages[record.messageIndex]?.role, "ai", `${record.id} 落点应是结果消息`);
    assert.equal(nextConversation.messages[record.messageIndex - 2]?.text, task.prompt, `${record.id} 结果前面是这次发出去的指令`);
  }
  // 幂等：再升级一次不应挪动任何落点
  const again = ensureDemoAutomationSources(synced.conversations, synced.tasks);
  assert.equal(again.changed, false, "对齐后应幂等");
});

test("演示种子版本号变更前落盘的错位落点：重建后回到正确结果", () => {
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-2");
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  // 旧版本写坏的落点：两条记录都指到同一条结果，正文也跟着是别人的
  const broken = {
    ...task,
    records: (task.records ?? []).map(record => record.status === "未执行" ? record : ({
      ...record,
      messageIndex: conversation.messages.length - 1,
      text: "本周经营复盘 关键数据 · 周活跃用户 1.24 万",
    })),
  };
  const reset = resetDemoAutomationSources([conversation], [broken], DEMO_AUTOMATION_TASKS);
  const records = reset.tasks[0].records.filter(record => record.status !== "未执行");
  assert.equal(new Set(records.map(record => record.messageIndex)).size, records.length, "重建后落点各不相同");
  for (const record of records) {
    assert.equal(record.text, runResultPreview(reset.conversations[0].messages[record.messageIndex].text));
  }
});

test("每周经营复盘 23:09 结果挂文件卡片，17:00 那轮没有产物", () => {
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-2");
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  const later = task.records.find(item => item.time === "23:09");
  const earlier = task.records.find(item => item.time === "17:00");
  const laterAnswer = conversation.messages[later.messageIndex];
  const earlierAnswer = conversation.messages[earlier.messageIndex];

  assert.equal(laterAnswer.artifacts?.length, 1, "23:09 那轮挂出一张文件卡片");
  assert.deepEqual(
    {
      id: laterAnswer.artifacts[0].id,
      name: laterAnswer.artifacts[0].name,
      extension: laterAnswer.artifacts[0].extension,
    },
    { id: "demo-artifact-weekly-review", name: "本周经营复盘.xlsx", extension: "xlsx" },
  );
  assert.equal(earlierAnswer.artifacts, undefined, "17:00 那轮没有产物");

  // 运行记录预览仍是纯正文，不把产物名字混进去
  assert.ok(!conversation.messages[later.messageIndex].text.includes("本周经营复盘.xlsx"));
});

test("版本迁移重建后产物不丢，已有产物时升级幂等", () => {
  const task = DEMO_AUTOMATION_TASKS.find(item => item.id === "demo-automation-2");
  const conversation = DEMO_TASKS.find(item => item.id === task.sourceConversationId);
  // 模拟旧浏览器：结果消息没有 artifacts 字段
  const legacy = {
    ...conversation,
    messages: conversation.messages.map(message =>
      message.artifacts ? { ...message, artifacts: undefined } : message),
  };
  const reset = resetDemoAutomationSources([legacy], [task], DEMO_AUTOMATION_TASKS);
  const resetTask = reset.tasks[0];
  const resetConversation = reset.conversations.find(item => item.id === resetTask.sourceConversationId);
  const record = resetTask.records.find(item => item.time === "23:09");
  assert.equal(resetConversation.messages[record.messageIndex].artifacts?.length, 1, "重建后产物仍在");

  const again = ensureDemoAutomationSources(reset.conversations, reset.tasks);
  assert.equal(again.changed, false, "已有产物时不重复补");
});
