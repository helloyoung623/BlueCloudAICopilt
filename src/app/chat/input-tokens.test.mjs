import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deleteTokenRange, insertToken, reconcileTokens, removeToken, tokenParts,
} from "./input-tokens.ts";

const skill = { kind: "skill", name: "知识库问答", icon: "/assets/palette-doc-01.svg", color: "#1E63F5" };

test("插入 token 自动补一个空格，光标落在空格之后", () => {
  const result = insertToken("", [], { start: 0, end: 0 }, skill, "tk1");
  assert.equal(result.value, "知识库问答 ");
  assert.equal(result.caret, 6);
  assert.deepEqual(result.tokens, [{ ...skill, id: "tk1", start: 0, end: 5 }]);
});

test("插入文本中间时替换选中区间并平移后面的 token", () => {
  const first = insertToken("开头结尾", [], { start: 2, end: 2 }, skill, "tk1");
  assert.equal(first.value, "开头知识库问答 结尾");
  const second = insertToken(first.value, first.tokens, { start: first.caret, end: first.caret }, { ...skill, name: "专家" }, "tk2");
  assert.equal(second.value, "开头知识库问答 专家 结尾");
  const parts = tokenParts(second.value, second.tokens);
  assert.deepEqual(parts.map(p => p.type), ["text", "token", "text", "token", "text"]);
  assert.equal(parts[1].token.name, "知识库问答");
  assert.equal(parts[3].token.name, "专家");
  assert.equal(parts[3].token.start, 8);
});

test("用 token 替换 / 查询串（区间覆盖整段）", () => {
  const result = insertToken("/知识", [], { start: 0, end: 3 }, skill, "tk1");
  assert.equal(result.value, "知识库问答 ");
  assert.equal(result.tokens.length, 1);
  assert.equal(result.caret, 6);
});

test("输入变化只在 token 外时平移区间，改到名称内部时取消富文本", () => {
  const inserted = insertToken("abc ", [], { start: 4, end: 4 }, skill, "tk1");
  // 在开头插入文字：token 整体右移
  const shifted = reconcileTokens("abc 知识库问答 ", "Xabc 知识库问答 ", inserted.tokens);
  assert.equal(shifted.length, 1);
  assert.equal(shifted[0].start, 5);
  assert.equal(shifted[0].end, 10);
  // 在 token 名称内插入字符：不再是完整 token
  const broken = reconcileTokens("abc 知识库问答 ", "abc 知识问答库 ", inserted.tokens);
  assert.equal(broken.length, 0);
});

test("删除 token 连带移除自动补的空格；仅删除时不触碰其他 token", () => {
  const one = insertToken("", [], { start: 0, end: 0 }, skill, "tk1");
  const two = insertToken(one.value, one.tokens, { start: one.value.length, end: one.value.length }, { ...skill, name: "专家" }, "tk2");
  assert.equal(two.value, "知识库问答 专家 ");
  const removed = removeToken(two.value, two.tokens, "tk1");
  assert.equal(removed.value, "专家 ");
  assert.equal(removed.caret, 0);
  assert.deepEqual(removed.tokens.map(t => [t.id, t.start, t.end]), [["tk2", 0, 2]]);
});

test("tokenParts 忽略区间已失效的 token", () => {
  const inserted = insertToken("hi ", [], { start: 3, end: 3 }, skill, "tk1");
  const parts = tokenParts("hi 改了", inserted.tokens);
  assert.deepEqual(parts, [{ type: "text", start: 0, end: 5, text: "hi 改了" }]);
});

test("slashTrigger：开头或空格后的 /查询词 才触发，空白后结束", async () => {
  const { slashTrigger } = await import("./input-tokens.ts");
  assert.deepEqual(slashTrigger("/数据", 3), { start: 0, end: 3, query: "数据" });
  assert.deepEqual(slashTrigger("企业微信的 /", 7), { start: 6, end: 7, query: "" });
  assert.deepEqual(slashTrigger("企业微信的 /深度", 9), { start: 6, end: 9, query: "深度" });
  assert.equal(slashTrigger("企业微信的/", 6), null, "紧贴普通文字的 / 不触发");
  assert.equal(slashTrigger("企业微信的/深度", 8), null, "紧贴普通文字的 / 不触发");
  assert.equal(slashTrigger("a / b", 5), null, "查询词里出现空格后不再触发");
  assert.equal(slashTrigger("没有斜杠", 4), null);
  assert.deepEqual(slashTrigger("a /b", 4), { start: 2, end: 4, query: "b" });
  assert.deepEqual(slashTrigger("/", 1), { start: 0, end: 1, query: "" });
  assert.equal(slashTrigger("a/b", 3), null, "无空格紧贴文字不触发");
});


test("方向键整枚跨过标签，光标不进入名称内部", async () => {
  const { stepTokenCaret, tokenEndOffset } = await import("./input-tokens.ts");
  const first = insertToken("", [], { start: 0, end: 0 }, skill, "tk1");
  // "知识库问答 "：token 0-5，右侧含自动空格为 6
  assert.equal(tokenEndOffset(first.value, first.tokens[0]), 6);
  assert.equal(stepTokenCaret(first.value, first.tokens, 6, "left"), 0, "从标签右侧按左键直接到左侧");
  assert.equal(stepTokenCaret(first.value, first.tokens, 5, "left"), 0, "位于名称末尾时也跨过整个标签");
  assert.equal(stepTokenCaret(first.value, first.tokens, 0, "right"), 6, "从标签左侧按右键直接到右侧（含空格）");
  assert.equal(stepTokenCaret(first.value, first.tokens, 3, "left"), 0, "名称内部向左吸附到左侧");
  assert.equal(stepTokenCaret(first.value, first.tokens, 3, "right"), 6, "名称内部向右吸附到右侧");
});

test("needsTokenLeadingGap：输入框为空添加时左侧不留 4px，已有内容（非行首）才加", async () => {
  const { needsTokenLeadingGap } = await import("./input-tokens.ts");
  assert.equal(needsTokenLeadingGap("知识库问答 ", { start: 0 }), false, "开头添加不留间距");
  assert.equal(needsTokenLeadingGap("使用这个技能 ", { start: 3 }), true, "前面有文字时留 4px");
  assert.equal(needsTokenLeadingGap("first\n", { start: 6 }), false, "换行后位于行首不留间距");
  assert.equal(needsTokenLeadingGap(" ", { start: 1 }), true, "前面有空格等其它内容时留 4px");
});

test("按删除方向判断标签边界，跨标签选区不残留名称碎片", () => {
  const a = insertToken("前后", [], { start: 1, end: 1 }, skill, "a");
  const b = insertToken(a.value, a.tokens, { start: 7, end: 7 }, skill, "b");
  const remove = (start, end, backward) => deleteTokenRange(b.value, b.tokens, start, end, backward);
  assert.equal(remove(1, 1, true), null);
  assert.equal(remove(13, 13, false), null);
  assert.equal(remove(7, 7, true), null, "先让原生退格删除空格");
  assert.equal(remove(6, 6, true).tokens[0].id, "b");
  assert.equal(remove(7, 7, false).tokens[0].id, "a");
  assert.equal(remove(6, 6, true).value, "前知识库问答 后");
  assert.deepEqual(remove(3, 9, true), { value: "前后", tokens: [], caret: 1 });
});
