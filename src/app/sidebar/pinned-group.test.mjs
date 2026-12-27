import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPinnedEntries, pinnedEntryKey, showPinnedTaskIcon, applyPinnedOrder, normalizePinnedOrder, movePinnedKey } from "./pinned-group.ts";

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

test("最近更新混排按实际记录时间：项目取全部关联任务最大值，未知时间稳定放后", () => {
  const tasks = [
    task(1,{pinned:true, latestActivityAt:1000}), task(2,{pinned:true, latestActivityAt:500}),
    task(3,{projectId:9, latestActivityAt:1500}), task(4,{projectId:9, latestActivityAt:700}),
    task(999999,{pinned:true,createdAt:undefined}),
  ];
  const projects=[project(9,{pinned:true}),project(10,{pinned:true})];
  assert.deepEqual(buildPinnedEntries(tasks,projects).map(pinnedEntryKey),["project:9","task:1","task:2","task:999999","project:10"]);
  const updated=tasks.map(item=>item.id===3?{...item,latestActivityAt:600}:item);
  assert.deepEqual(buildPinnedEntries(updated,projects).map(pinnedEntryKey),["task:1","project:9","task:2","task:999999","project:10"]);
});

test("手动模式跨任务和项目保留顺序，新置顶追加、取消置顶清除，插入不会重复", () => {
  const entries=buildPinnedEntries([task(1,{pinned:true}),task(2,{pinned:true})],[project(9,{pinned:true})]);
  assert.deepEqual(applyPinnedOrder(entries,["project:9","task:1"]).map(pinnedEntryKey),["project:9","task:1","task:2"]);
  assert.deepEqual(normalizePinnedOrder(["project:9","task:1","task:1","task:8"],["task:1","task:2","project:9"]),["project:9","task:1","task:2"]);
  assert.deepEqual(movePinnedKey(["project:9","task:1","task:2"],"task:2","project:9","before"),["task:2","project:9","task:1"]);
  assert.deepEqual(movePinnedKey(["project:9","task:1"],"task:4","project:9","after"),["project:9","task:4","task:1"]);
});
