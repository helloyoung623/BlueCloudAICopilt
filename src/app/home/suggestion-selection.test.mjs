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
