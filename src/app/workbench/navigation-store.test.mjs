// 「显示 / 收起」两段是同一份顺序的前后两截：光看落点下标分不出归属，
// 所以拖动结束要带上目标分区。这里锁住 moveInLayout 的三种分区语义。
import test from "node:test";
import assert from "node:assert/strict";

import { addNavWorkbench, getNavWorkbenchIcon, removeNavWorkbench, moveInLayout, setNavWorkbenchIcon, specWorkbenchKey } from "./navigation-store.ts";

/** 4 项、显示 3 个：显示 [projects, automation, library]，收起 [meeting]。 */
const base = { order: ["projects", "automation", "library", "meeting"], displayed: 3 };

test("auto：下标没变就是原地不动", () => {
  assert.equal(moveInLayout(base, 2, 2), base);
});

test("collapsed：最后一项拖到分界线上（下标没变）也要收起来", () => {
  // from === to，但分区从「显示」变成「收起」→ 顺序不变、显示数量收到它的下标
  const next = moveInLayout(base, 2, 2, "collapsed");
  assert.deepEqual(next.order, base.order);
  assert.equal(next.displayed, 2, "资料库应该被收起，显示区只剩前两项");
});

test("collapsed：拖到收起区更靠下的位置就排到那一项之前", () => {
  const next = moveInLayout(base, 2, 3, "collapsed");
  assert.deepEqual(next.order, ["projects", "automation", "meeting", "library"]);
  // 收起一项展示区就少一项：不会把原本收起的会议助手顶上来（用户看到的「展示 n/5」要跟着减 1）
  assert.equal(next.displayed, 2, "会议助手仍收起，资料库排到它后面");
});

test("collapsed：展示区最后一项收起后展示数量能减到 0", () => {
  const one = { order: ["projects", "automation"], displayed: 1 };
  const next = moveInLayout(one, 0, 1, "collapsed");
  assert.deepEqual(next.order, ["automation", "projects"]);
  assert.equal(next.displayed, 0, "全部收进「更多」时编辑器显示「展示（0/5）」");
});

test("collapsed：第一项被拖进收起区时，中间项跟着上移", () => {
  const next = moveInLayout(base, 0, 2, "collapsed");
  assert.deepEqual(next.order, ["automation", "library", "projects", "meeting"]);
  assert.equal(next.displayed, 2);
});

test("shown：收起区里的一项原地松手就显示出来（显示 3→4）", () => {
  const next = moveInLayout(base, 3, 3, "shown");
  assert.deepEqual(next.order, base.order);
  assert.equal(next.displayed, 4, "会议助手进入侧栏，四项全显示");
});

test("shown：拖到首位时连它一起显示，被挤下去的退回收起区", () => {
  const next = moveInLayout(base, 3, 0, "shown");
  assert.deepEqual(next.order, ["meeting", "projects", "automation", "library"]);
  assert.equal(next.displayed, 3);
});

test("shown：显示数量不超过上限 5", () => {
  const six = { order: ["projects", "automation", "library", "meeting", "wb:a", "wb:b"], displayed: 4 };
  const next = moveInLayout(six, 5, 5, "shown");
  assert.equal(next.displayed, 5, "最多 5 个，超出的仍留在收起区");
});

test("越界下标原样返回", () => {
  assert.equal(moveInLayout(base, 9, 0, "shown"), base);
  assert.equal(moveInLayout(base, 0, 9, "collapsed"), base);
});

// 工作台图标单独存一份：消息里的工作台卡片要显示「编辑信息」里选的那个图标，
// 而这个工作台可能还没加进导航（甚至已经从导航里删掉），所以不能只挂在导航项上。
test("图标表：加入导航时记住图标，取消导航后仍保留", () => {
  addNavWorkbench({ id: "wb:icon", name: "图标测试", icon: "book" });
  assert.equal(getNavWorkbenchIcon("wb:icon"), "book");
  removeNavWorkbench("wb:icon");
  assert.equal(getNavWorkbenchIcon("wb:icon"), "book", "卡片还要用，不能跟着导航项一起消失");
});

test("图标表：编辑信息改图标后立刻生效", () => {
  setNavWorkbenchIcon("wb:icon", "table");
  assert.equal(getNavWorkbenchIcon("wb:icon"), "table");
  assert.equal(getNavWorkbenchIcon("wb:unknown"), undefined, "没设置过就返回 undefined，由调用方兜底");
});

// spec 路径的 key：面板改名后 spec.title 变了，消息卡片里的 spec 还是旧标题——
// key 一旦含 title，两边就各算各的，「编辑信息」改的图标 / 名字永远同步不到卡片。
test("specWorkbenchKey：改名（title 变）前后 key 稳定", () => {
  const spec = { title: "项目管理台", purpose: "盯进度", intent: "首屏看风险", root: "root", nodes: [{ id: "root" }, { id: "s1" }] };
  const renamed = { ...spec, title: "项目工作台啊啊啊啊啊" };
  assert.equal(specWorkbenchKey(renamed), specWorkbenchKey(spec), "title 不参与 key，改名前后必须同一个 key");
});

test("specWorkbenchKey：purpose / intent / 结构不同则 key 不同", () => {
  const spec = { title: "A", purpose: "盯进度", intent: "", root: "root", nodes: [{ id: "root" }] };
  const otherPurpose = { ...spec, purpose: "管预算" };
  const otherIntent = { ...spec, intent: "末屏看明细" };
  const otherNodes = { ...spec, nodes: [{ id: "root" }, { id: "s1" }] };
  const keys = new Set([specWorkbenchKey(spec), specWorkbenchKey(otherPurpose), specWorkbenchKey(otherIntent), specWorkbenchKey(otherNodes)]);
  assert.equal(keys.size, 4, "四份不同结构应得到四个不同 key（防止不同工作台撞车合并）");
});
