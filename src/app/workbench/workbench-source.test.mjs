// 工作台产物 ↔ 生成任务关联的纯逻辑回归：
// ・隐藏任务集合：只有「工作台已加入导航」对应的任务才从任务列表隐藏，取消导航后自动恢复；
// ・来源列文本：任务在项目下显示「项目名/任务名」，独立任务只显示任务名，任务删除后退回快照；
// ・按稳定标识在消息里找生成该工作台的那条消息（不依赖下标）；
// ・资料库下载导出：doc → Markdown，spec → JSON，文件名去掉非法字符。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findWorkbenchMessageIndex,
  hiddenConversationIds,
  workbenchKeyOfCard,
  workbenchSourceLabel,
} from "./workbench-source.ts";
import { workbenchDocToMarkdown, workbenchDownloadFilename, workbenchSpecToJson } from "./export.ts";
import { DEMO_DOC, DEMO_DOC_B, DEMO_PROJECT_BOARD_SPEC, DEMO_WORKBENCHES, DEMO_WORKBENCH_TASKS } from "./demo-workbench-data.ts";
import { clampWorkbenchName, WORKBENCH_NAME_MAX_LENGTH } from "./navigation-store.ts";

const sources = {
  "artifact-a": { conversationId: 9301, taskTitle: "经营复盘工作台搭建" },
  "artifact-b": { conversationId: 9302, taskTitle: "项目交付看板搭建" },
  "spec:legacy": { conversationId: 9400 },
};

test("隐藏任务集合：只有已加入导航的工作台所对应的任务才隐藏", () => {
  assert.deepEqual([...hiddenConversationIds(["artifact-a"], sources)], [9301]);
  assert.equal(hiddenConversationIds([], sources).size, 0);
  // 两个工作台都在导航里 → 两个任务都挂到导航上
  assert.deepEqual([...hiddenConversationIds(["artifact-b", "spec:legacy"], sources)].sort(), [9302, 9400]);
  // 取消导航（传空）→ 任务回到列表
  assert.equal(hiddenConversationIds([], sources).has(9301), false);
});

test("来源列文本：独立任务显示任务名，项目下任务显示 项目名/任务名，任务删除退回快照", () => {
  assert.equal(workbenchSourceLabel({ link: sources["artifact-a"], conversation: { title: "经营复盘工作台搭建" } }), "经营复盘工作台搭建");
  assert.equal(
    workbenchSourceLabel({ link: sources["artifact-a"], conversation: { title: "经营复盘工作台搭建" }, projectName: "季度经营复盘" }),
    "季度经营复盘/经营复盘工作台搭建",
  );
  assert.equal(workbenchSourceLabel({ link: sources["artifact-a"] }), "经营复盘工作台搭建", "任务被删后退回关联里记录的任务名");
  assert.equal(workbenchSourceLabel({}), "—", "没有任何来源信息时显示占位符");
});

test("工作台标识与消息定位：优先 artifactId，旧 spec-only 卡片用结构哈希，按标识扫描消息", () => {
  assert.equal(workbenchKeyOfCard({ artifactId: "artifact-a" }), "artifact-a");
  const spec = { title: "旧结构", purpose: "p", intent: "i", root: "root", nodes: [{ id: "root", component: "Page" }] };
  const specKey = workbenchKeyOfCard({ spec });
  assert.match(specKey, /^spec:/);
  assert.equal(workbenchKeyOfCard(null), null);

  const messages = [
    { role: "user" },
    { workbench: { artifactId: "artifact-b" } },
    { workbench: { artifactId: "artifact-a" } },
  ];
  assert.equal(findWorkbenchMessageIndex(messages, "artifact-a"), 2);
  assert.equal(findWorkbenchMessageIndex(messages, "artifact-missing"), -1);
  assert.equal(findWorkbenchMessageIndex([{ workbench: { spec } }], specKey), 0);
});

test("演示种子：两个 mock 工作台，一个默认进导航，另一个留在普通任务里", () => {
  assert.equal(DEMO_WORKBENCHES.length, 2);
  const [a, b] = DEMO_WORKBENCHES;
  assert.equal(a.id, "artifact-demo-preview");
  assert.equal(b.id, "artifact-demo-preview-2");
  assert.equal(DEMO_WORKBENCH_TASKS.length, 2);
  // 每个任务的第一条内容是用户让 AI 生成该工作台的提问，AI 回复挂对应工作台卡片
  for (const [index, spec] of DEMO_WORKBENCHES.entries()) {
    const task = DEMO_WORKBENCH_TASKS[index];
    assert.equal(task.id, spec.taskId);
    assert.equal(task.messages[0].role, "user");
    assert.match(task.messages[0].text, /看板|工作台/);
    const ai = task.messages.find(message => message.role === "ai");
    assert.ok(ai, "应有 AI 回复");
    assert.equal(ai.workbench?.artifactId, spec.id);
    // 用户提问与 AI 回复之间要有模拟执行过程（与真实 agent 的 process 结构一致）
    const process = task.messages.find(message => message.role === "process");
    assert.ok(process?.preset, "应有执行过程 preset");
    assert.ok(process.preset.actions.length >= 3, "执行过程应包含多条动作");
    assert.match(process.preset.running, /正在搭建/);
    assert.equal(task.messages[task.messages.length - 1].workbench?.artifactId, spec.id, "AI 回复带工作台卡片应是最后一条");
  }
});

test("下载导出：doc 转 Markdown，spec 转 JSON，文件名清理非法字符", () => {
  const markdown = workbenchDocToMarkdown(DEMO_DOC);
  assert.match(markdown, /^# 项目看板/);
  assert.match(workbenchDocToMarkdown(DEMO_DOC_B), /## 重点项目进度/);
  const charts = DEMO_PROJECT_BOARD_SPEC.nodes.filter(node => node.component === "ChartBlock");
  assert.equal(charts.length, 9, "演示工作台 A 应使用 9 张图表的看板内容");
  assert.equal(charts[0].props?.title, "累计交付");

  const spec = { title: "审批处理", root: "root", nodes: [{ id: "root", component: "Page" }] };
  assert.deepEqual(JSON.parse(workbenchSpecToJson(spec)), spec);

  assert.equal(workbenchDownloadFilename("Q4 华东大区经营复盘", "md"), "Q4 华东大区经营复盘.md");
  assert.equal(workbenchDownloadFilename("A/B:C*D?E", "json"), "A_B_C_D_E.json");
  assert.equal(workbenchDownloadFilename("   ", "md"), "工作台.md");
});

test("工作台名称上限 10 字：超出截断，含 emoji 不切坏", () => {
  assert.equal(WORKBENCH_NAME_MAX_LENGTH, 10);
  assert.equal(clampWorkbenchName("Q4 华东大区经营复盘"), "Q4 华东大区经营复");
  assert.equal(clampWorkbenchName("项目交付看板"), "项目交付看板");
  assert.equal(Array.from(clampWorkbenchName("😀😀😀😀😀😀😀😀😀😀😀")).length, 10);
});
