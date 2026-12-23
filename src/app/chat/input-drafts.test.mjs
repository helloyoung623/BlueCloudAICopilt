// 输入区草稿分槽：切换任务后草稿还在原处，不同任务 / 项目互不串。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dropScopeSlots,
  inputDraftScopeKey,
  readSlot,
  resolveInputDraftScope,
  shouldCarryDraft,
  writeSlot,
  ROOT_NEW_TASK_SCOPE,
} from "./input-drafts.ts";

const taskA = { kind: "conversation", conversationId: 11 };
const taskB = { kind: "conversation", conversationId: 12 };
const projectNewTask = { kind: "new-task", projectId: 7 };

test("落点判断：打开会话就是会话槽，否则是新任务槽（按项目归属分）", () => {
  assert.deepEqual(resolveInputDraftScope(11, 7), taskA);
  assert.deepEqual(resolveInputDraftScope(null, 7), projectNewTask);
  assert.deepEqual(resolveInputDraftScope(null, null), ROOT_NEW_TASK_SCOPE);
});

test("槽位互不相同：不同任务、不同项目、根目录新任务各占一槽", () => {
  const keys = new Set([
    inputDraftScopeKey(taskA),
    inputDraftScopeKey(taskB),
    inputDraftScopeKey(projectNewTask),
    inputDraftScopeKey(ROOT_NEW_TASK_SCOPE),
  ]);
  assert.equal(keys.size, 4, "四种落点必须是四个不同的槽");
});

test("写入只落到自己的槽：别的任务读不到", () => {
  let slots = writeSlot({}, taskA, "任务 A 的草稿");
  slots = writeSlot(slots, taskB, "任务 B 的草稿");
  slots = writeSlot(slots, projectNewTask, "项目里的新任务草稿");
  slots = writeSlot(slots, ROOT_NEW_TASK_SCOPE, "根目录新任务草稿");

  assert.equal(readSlot(slots, taskA, ""), "任务 A 的草稿");
  assert.equal(readSlot(slots, taskB, ""), "任务 B 的草稿");
  assert.equal(readSlot(slots, projectNewTask, ""), "项目里的新任务草稿");
  assert.equal(readSlot(slots, ROOT_NEW_TASK_SCOPE, ""), "根目录新任务草稿");
});

test("切走再回来内容不变：读回来还是原来那份", () => {
  let slots = writeSlot({}, ROOT_NEW_TASK_SCOPE, "还没发出去的输入");
  // 切到别的任务：那一槽不受影响
  slots = writeSlot(slots, taskA, "别的任务的内容");
  assert.equal(readSlot(slots, ROOT_NEW_TASK_SCOPE, ""), "还没发出去的输入");
});

test("没写过的槽读出来是空值", () => {
  assert.equal(readSlot({}, taskA, ""), "");
  assert.deepEqual(readSlot({}, taskA, []), []);
});

test("内容没变时不换引用：避免输入框每帧重渲染", () => {
  const slots = writeSlot({}, taskA, "一样的");
  assert.equal(writeSlot(slots, taskA, "一样的"), slots);
});

test("附件也按槽隔离：任务 A 的文件不会出现在任务 B", () => {
  const fileA = [{ id: "a1", name: "a.png" }];
  const fileB = [{ id: "b1", name: "b.png" }];
  let slots = writeSlot({}, taskA, fileA);
  slots = writeSlot(slots, taskB, fileB);
  assert.deepEqual(readSlot(slots, taskA, []), fileA);
  assert.deepEqual(readSlot(slots, taskB, []), fileB);
});

test("删掉会话时顺手回收它那一槽草稿，其它槽不动", () => {
  let slots = writeSlot({}, taskA, "任务 A 的草稿");
  slots = writeSlot(slots, taskB, "任务 B 的草稿");
  slots = writeSlot(slots, ROOT_NEW_TASK_SCOPE, "根目录新任务草稿");

  const next = dropScopeSlots(slots, [taskA]);
  assert.equal(readSlot(next, taskA, ""), "", "删掉的任务不该还留着输入内容");
  assert.equal(readSlot(next, taskB, ""), "任务 B 的草稿");
  assert.equal(readSlot(next, ROOT_NEW_TASK_SCOPE, ""), "根目录新任务草稿");
});

test("换项目时草稿带不带走：只在「没归项目 ↔ 归项目」之间带", () => {
  assert.equal(shouldCarryDraft(ROOT_NEW_TASK_SCOPE, projectNewTask), true, "没归项目 → 归到项目：跟着走");
  assert.equal(shouldCarryDraft(projectNewTask, ROOT_NEW_TASK_SCOPE), true, "归项目 → 不归项目：跟着走");
  assert.equal(
    shouldCarryDraft(projectNewTask, { kind: "new-task", projectId: 8 }),
    false,
    "项目 ↔ 项目：两个不同的新任务，各留各的",
  );
  assert.equal(shouldCarryDraft(taskA, projectNewTask), false, "会话 → 项目：会话的草稿不带走");
  assert.equal(shouldCarryDraft(taskA, taskB), false, "会话 ↔ 会话：不带走");
});

test("删除没有草稿的会话不会造出空槽", () => {
  const slots = writeSlot({}, taskA, "任务 A 的草稿");
  assert.equal(dropScopeSlots(slots, [{ kind: "conversation", conversationId: 999 }]), slots);
});
