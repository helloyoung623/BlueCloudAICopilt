// 发送在途时的文字编辑定位：不能把用户新写的内容当成发出去的删掉。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyEditToRange,
  deriveEdit,
  removeSpansById,
} from "./draft-edit.ts";

// 模拟用户逐字输入：每敲一个字符，光标停在刚写下的那个字符后面。
const typeAt = (prev, prefix) => {
  let text = prev;
  let caret = 0;
  for (const char of prefix) {
    text = text.slice(0, caret) + char + text.slice(caret);
    caret += 1;
  }
  return { text, caret };
};

test("光标在末尾时的插入：位置由光标推出，不用猜", () => {
  const edit = deriveEdit("alpha", "alpha beta", { caret: 10 });
  assert.deepEqual(edit, { start: 5, removed: 0, inserted: 5, precise: true });
});

test("开头插入：位置在光标之前", () => {
  const edit = deriveEdit("alpha", "NEW alpha", { caret: 4 });
  assert.deepEqual(edit, { start: 0, removed: 0, inserted: 4, precise: true });
});

test("删除：删除区间从光标处开始", () => {
  const edit = deriveEdit("alpha beta", "alpha", { caret: 5 });
  assert.deepEqual(edit, { start: 5, removed: 5, inserted: 0, precise: true });
});

test("没有光标时退回公共前后缀：位置只是近似值", () => {
  const edit = deriveEdit("alpha", "alpha beta");
  assert.deepEqual(edit, { start: 5, removed: 0, inserted: 5, precise: false });
});

test("光标不可信时（脚本派发的事件）：位置标为不可信", () => {
  const edit = deriveEdit("alpha", "alpha beta", { caret: 10, trusted: false });
  assert.equal(edit.precise, false, "不可信的光标不能用来定位");
});

test("内容没变就没有编辑", () => {
  assert.equal(deriveEdit("alpha", "alpha", { caret: 3 }), null);
});

test("选中一段替换掉：按选区算出被替换的区间", () => {
  const edit = deriveEdit("alpha", "alpha NEW ", { caret: 10, selection: { start: 0, end: 5 } });
  assert.deepEqual(edit, { start: 0, removed: 5, inserted: 10, precise: true });
});

test("选中一段替换掉：和光标推出来的位置不一样，以选区为准", () => {
  // 光标在末尾，光标推法会当成「在后面追加」；选区说明是整段替换。
  const edit = deriveEdit("alpha", "alpha NEW ", { caret: 10, selection: { start: 0, end: 5 } });
  assert.equal(edit.removed, 5, "被替换掉的是选中的那一段");
  assert.equal(edit.start, 0);
});

test("选区是过期的：回放对不上就退回光标推断", () => {
  const edit = deriveEdit("alpha", "alpha beta", { caret: 10, selection: { start: 1, end: 3 } });
  assert.deepEqual(edit, { start: 5, removed: 0, inserted: 5, precise: true });
});

test("插在区间前面：已发送的那一段整体后移", () => {
  const range = { start: 0, end: 5, reliable: true };
  applyEditToRange(range, { start: 0, removed: 0, inserted: 4 });
  assert.deepEqual(range, { start: 4, end: 9, reliable: true });
});

test("插在区间后面：区间不动", () => {
  const range = { start: 0, end: 5, reliable: true };
  applyEditToRange(range, { start: 5, removed: 0, inserted: 4 });
  assert.deepEqual(range, { start: 0, end: 5, reliable: true });
});

test("插进区间中间：分不清哪一段发出去，标记为不可靠", () => {
  const range = { start: 0, end: 5, reliable: true };
  applyEditToRange(range, { start: 2, removed: 0, inserted: 1 });
  assert.equal(range.reliable, false);
});

test("删在区间前面：区间整体前移", () => {
  const range = { start: 2, end: 7, reliable: true };
  applyEditToRange(range, { start: 0, removed: 2, inserted: 0 });
  assert.deepEqual(range, { start: 0, end: 5, reliable: true });
});

test("删在区间后面：区间不动", () => {
  const range = { start: 0, end: 5, reliable: true };
  applyEditToRange(range, { start: 5, removed: 3, inserted: 0 });
  assert.deepEqual(range, { start: 0, end: 5, reliable: true });
});

test("改到已发送内容本身：标记为不可靠，之后一个字都不删", () => {
  const range = { start: 0, end: 5, reliable: true };
  applyEditToRange(range, { start: 1, removed: 2, inserted: 0 });
  assert.equal(range.reliable, false);
  applyEditToRange(range, { start: 0, removed: 0, inserted: 3 });
  assert.equal(range.reliable, false, "不可靠之后不再被后续编辑改回来");
});

test("用户新写了和原文一样的字：删掉的是发出去的那一份", () => {
  const sent = "alpha";
  let text = sent;
  const range = { start: 0, end: sent.length, reliable: true };
  // 用户在原文开头逐字输入 "alpha NEW "
  let caret = 0;
  for (const char of "alpha NEW ") {
    const next = text.slice(0, caret) + char + text.slice(caret);
    caret += 1;
    const edit = deriveEdit(text, next, { caret, trusted: true });
    applyEditToRange(range, edit);
    text = next;
  }
  assert.equal(text, "alpha NEW alpha", "当前文字里原文和用户新写的那份都在");
  assert.equal(text.slice(range.start, range.end), sent, "区间要指向发出去的那一份");
  const kept = text.slice(0, range.start) + text.slice(range.end);
  assert.equal(kept, "alpha NEW ", "用户新写的必须留着");
});

test("用户只是在后面接着写：区间仍在开头", () => {
  const sent = "alpha";
  let text = sent;
  const range = { start: 0, end: sent.length, reliable: true };
  for (const char of " 更多") {
    const next = text + char;
    const edit = deriveEdit(text, next, { caret: next.length, trusted: true });
    applyEditToRange(range, edit);
    text = next;
  }
  assert.deepEqual(range, { start: 0, end: 5, reliable: true });
  assert.equal(text.slice(0, range.start) + text.slice(range.end), " 更多");
});

test("选中原文整体替换：已发送的内容被换掉，区间不再可信，一个字都不删", () => {
  const sent = "alpha";
  const range = { start: 0, end: sent.length, reliable: true };
  const next = "alpha NEW ";
  const edit = deriveEdit(sent, next, { caret: next.length, selection: { start: 0, end: sent.length } });
  applyEditToRange(range, edit);
  assert.equal(range.reliable, false, "用户改了已发送内容本身");
  // 回收时不可信就不删：用户写的 "alpha NEW " 完整保留
  assert.equal(range.reliable ? "" : next, "alpha NEW ");
});

test("按 id 精确删掉某几段文字，其余位置跟着前移", () => {
  const text = "知识库问答 发出去的内容";
  const spans = [{ id: "t1", start: 0, end: 5 }, { id: "t2", start: 6, end: 9 }];
  const removed = removeSpansById(text, spans, ["t1"]);
  assert.equal(removed.text, " 发出去的内容");
  assert.deepEqual(removed.spans, [{ id: "t2", start: 1, end: 4 }]);
});

test("按 id 删不存在的段：一个字都不动", () => {
  const text = "abc";
  const spans = [{ id: "t1", start: 0, end: 1 }];
  const removed = removeSpansById(text, spans, ["nope"]);
  assert.equal(removed.text, text);
  assert.deepEqual(removed.spans, spans);
});
