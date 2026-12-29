import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOCATE_BUBBLE_REST_BG,
  LOCATE_SURFACE_REST_BG,
  resolveRunLocateTarget,
} from "./locate-animation.ts";

// 只测「运行记录图钉该亮哪一块」的选择逻辑：动画本身要真 DOM，交给浏览器回归。
// 用带 querySelector 的假节点即可，不需要 jsdom。

function fakeRow({ body = null, bubble = null } = {}) {
  const row = {
    tag: "row",
    querySelector(selector) {
      if (selector === ".ai-locate-body") return body;
      if (selector === ".user-message") return bubble;
      return null;
    },
  };
  return { row };
}

test("AI 回答：高亮正文+产物容器，静止底色用白底", () => {
  const body = { tag: "ai-body" };
  const bubble = { tag: "user-bubble" };
  const { row } = fakeRow({ body, bubble });
  const target = resolveRunLocateTarget(row);
  assert.equal(target.element, body, "正文容器应优先于气泡被选中");
  assert.equal(target.restColor, LOCATE_SURFACE_REST_BG, "AI 正文落在白底上，静止色应为白");
});

test("用户消息：无正文容器时高亮气泡，静止底色用气泡灰", () => {
  const bubble = { tag: "user-bubble" };
  const { row } = fakeRow({ bubble });
  const target = resolveRunLocateTarget(row);
  assert.equal(target.element, bubble);
  assert.equal(target.restColor, LOCATE_BUBBLE_REST_BG, "气泡静止色应为卡片灰");
});

test("两者都没有：退回整行，避免定位没有任何反馈", () => {
  const { row } = fakeRow();
  const target = resolveRunLocateTarget(row);
  assert.equal(target.element, row);
  assert.equal(target.restColor, LOCATE_SURFACE_REST_BG);
});
