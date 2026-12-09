import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPinnedEntries, pinnedEntryKey, showPinnedTaskIcon } from "./pinned-group.ts";

const task = (id, overrides = {}) => ({
  id,
  title: `任务 ${id}`,
  createdAt: id * 100,
  messages: [],
  ...overrides,
});
const project = (id, overrides = {}) => ({
  id,
  name: `项目 ${id}`,
  instruction: "",
  ...overrides,
});

test("置顶分组聚合任务与项目，任务在前且各自按最近排序", () => {
  const entries = buildPinnedEntries(
    [task(1, { pinned: true }), task(3, { pinned: true }), task(2), task(4, { pinned: true, archived: true })],
    [project(9, { pinned: true }), project(8), project(10, { pinned: true }), project(11, { pinned: true, archived: true })],
  );
  assert.deepEqual(entries.map(pinnedEntryKey), ["task:3", "task:1", "project:10", "project:9"]);
});

test("全是任务时不显示聊天气泡图标；有项目时所有任务行都显示", () => {
  const standalone = { kind: "task", task: task(1, { pinned: true }) };
  const fromProject = { kind: "task", task: task(2, { pinned: true, projectId: 9 }) };
  const pinnedProject = { kind: "project", project: project(9, { pinned: true }) };

  assert.equal(showPinnedTaskIcon(standalone, false), false);
  assert.equal(showPinnedTaskIcon(fromProject, false), false);
  assert.equal(showPinnedTaskIcon(standalone, true), true);
  assert.equal(showPinnedTaskIcon(fromProject, true), true);
  assert.equal(showPinnedTaskIcon(pinnedProject, true), false);
});
