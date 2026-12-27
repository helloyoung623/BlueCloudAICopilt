import assert from "node:assert/strict";
import { test } from "node:test";
import { detectIntent } from "../../../server/intent.mjs";
import { resolveCardSample } from "../chat/shortcut-routing.ts";
import { catalog } from "./suggestion-catalog.ts";
import { initialRotation, nextTask, selectSuggestions } from "./suggestion-selection.ts";

test("三个独立场景各 18 条，双语完整、不同场景无重复、无需材料", () => {
  const all = Object.values(catalog).flat(2);
  for (const field of ["id", "zh", "en"]) {
    assert.equal(new Set(all.map(item => item[field])).size, 54);
  }
  for (const [mode, topics] of Object.entries(catalog)) {
    assert.equal(topics.length, 6);
    for (const topic of topics) {
      assert.equal(topic.length, 3);
      assert.ok(topic.filter(item => !item.demoOnly).length >= 2);
      for (const { zh, en } of topic) {
        assert.match(zh, /[\u4e00-\u9fa5]/);
        assert.match(en, /^[A-Z]/);
        assert.doesNotMatch(zh, /这份|附件|上述/);
        for (const text of [zh, en]) {
          const intent = detectIntent(text).mode;
          if (mode === "default") assert.ok(["chat", "research"].includes(intent), text);
          if (mode === "workbench") assert.equal(intent, mode, text);
          // 英文 PPT 由已选中的 PPT 开关强制路由。
          if (mode === "ppt") assert.match(text, /PPT|deck|slides/, text);
        }
      }
    }
  }
});

for (const mode of Object.keys(catalog)) {
  for (const demo of [true, false]) {
    test(`${mode} / demo=${demo}：同轮稳定，三主题，跨周期避开最近两组并覆盖全部可用条目`, () => {
      const previous = [];
      const seen = new Set();
      for (let round = 0; round < 36; round++) {
        const group = selectSuggestions(mode, round, demo);
        assert.deepEqual(selectSuggestions(mode, round, demo), group);
        assert.equal(group.length, 3);
        assert.equal(new Set(group.map(item => item.topic)).size, 3);
        for (const item of group) {
          assert.ok(!previous.flat().includes(item.id));
          seen.add(item.id);
        }
        previous.push(group.map(item => item.id));
        if (previous.length > 2) previous.shift();
      }
      const allowed = catalog[mode].flat().filter(item => demo || !item.demoOnly);
      assert.deepEqual(seen, new Set(allowed.map(item => item.id)));
    });
  }
}

test("演示首组保留双语邮件卡片，真实模式不推荐也不命中", () => {
  const [mail] = selectSuggestions("default", 0, true);
  for (const text of [mail.zh, mail.en]) {
    assert.equal(resolveCardSample(text, true), "outlook");
    assert.equal(resolveCardSample(text, false), null);
  }
  assert.equal(selectSuggestions("default", 0, false)[0].id, "delay");
});

test("只推进本次展示过的场景，未展示不跳组，切账号重新开始", () => {
  const state = initialRotation("demo");
  state.seen.default = state.seen.ppt = true;
  const next = nextTask(state);
  assert.deepEqual(next.rounds, { default: 1, ppt: 1, workbench: 0 });
  assert.deepEqual(nextTask(next), next);
  assert.deepEqual(initialRotation("real:test").rounds, { default: 0, ppt: 0, workbench: 0 });
});

test("主题缺失、池为空、过滤后不足、重复条目与非法轮次均返回同场景独立安全三条", () => {
  const allSafeIds = new Set();
  for (const mode of Object.keys(catalog)) {
    const three = selectSuggestions(mode, 0, false, { ...catalog, [mode]: [] });
    assert.equal(three.length, 3);
    assert.equal(new Set(three.map(item => item.topic)).size, 3);
    for (const key of ["id", "zh", "en"]) assert.equal(new Set(three.map(item => item[key])).size, 3);
    assert.ok(Object.isFrozen(three));
    for (const item of three) {
      assert.ok(Object.isFrozen(item));
      assert.ok(!item.demoOnly);
      assert.ok(!allSafeIds.has(item.id));
      allSafeIds.add(item.id);
      for (const text of [item.zh, item.en]) {
        if (mode === "default") assert.ok(["chat", "research"].includes(detectIntent(text).mode), text);
        if (mode === "workbench") assert.equal(detectIntent(text).mode, "workbench", text);
        if (mode === "ppt") assert.match(text, /PPT|deck|slides/, text);
      }
    }
    for (const topics of [
      [[], ...catalog[mode].slice(1)],
      [[{ ...catalog[mode][0][0], demoOnly: true }], ...catalog[mode].slice(1)],
      catalog[mode].slice(0, 2),
      [catalog[mode][0], catalog[mode][0], ...catalog[mode].slice(2)],
    ]) {
      assert.deepEqual(selectSuggestions(mode, 0, false, { ...catalog, [mode]: topics }), three);
    }
    assert.deepEqual(selectSuggestions(mode, 0, true, { ...catalog, [mode]: [] }), three);
    assert.deepEqual(selectSuggestions(mode, 0, false, {}), three);
    assert.deepEqual(selectSuggestions(mode, -1, false), three);
    assert.deepEqual(selectSuggestions(mode, NaN, false), three);
  }
});

test("工作台推荐只承诺当前展示组件可实现的结构或模板，不承诺不存在的实时交互", () => {
  for (const item of [...catalog.workbench.flat(), ...selectSuggestions("workbench", 0, false, { ...catalog, workbench: [] })]) {
    assert.doesNotMatch(item.zh, /可按|筛选|排序|切换月份|可登记|分派|拖动|调整班次|可记录|预警|可更新|计时器|打卡/);
    assert.doesNotMatch(item.en, /sortable|filter|switch month|editable|routing|drag|timer|timed|alert|check.?in/i);
  }
});
