import assert from "node:assert/strict";
import { test } from "node:test";
import { withKnownDemoPresetDurations } from "./demo-preset-duration.ts";

const fixture = {
  id: 123, title: "固定演示", messages: [
    { role: "user", text: "演示提问", instant: true },
    { role: "process", text: "", instant: true, thinking: false, preset: { summary: "演示摘要", running: "演示中", actions: [{ icon: "read", label: "示例读取" }, { icon: "search", label: "示例检索" }] } },
    { role: "ai", text: "真实内置示例结果", instant: true },
  ],
};

test("静态演示仅在可靠固定身份及原前后消息/过程精确匹配时保留预设用时", () => {
  const [matched] = withKnownDemoPresetDurations([fixture], [fixture]);
  assert.equal(matched.messages[1].processDurationMs, 7000);
  assert.equal(fixture.messages[1].processDurationMs, undefined);
  const [legacy] = withKnownDemoPresetDurations([{ ...fixture, messages: fixture.messages.map(message => ({ ...message, at: 50, instant: true, needsTypewriter: false })) }], [fixture]);
  assert.equal(legacy.messages[1].processDurationMs, 7000);
  const actual = { ...fixture, messages: fixture.messages.map((message, index) => index === 1 ? { ...message, processDurationMs: 2300 } : message) };
  assert.equal(withKnownDemoPresetDurations([actual], [fixture])[0], actual);
  for (const unknown of [
    { ...fixture, id: 124 },
    { ...fixture, title: "用户自己创建" },
    { ...fixture, messages: [fixture.messages[0], { ...fixture.messages[1], runId: 1 }, fixture.messages[2]] },
    { ...fixture, messages: [fixture.messages[0], { ...fixture.messages[1], summary: "真实运行" }, fixture.messages[2]] },
    { ...fixture, messages: [fixture.messages[0], fixture.messages[1], { ...fixture.messages[2], text: "真实答复" }] },
  ]) {
    const list = [unknown];
    assert.equal(withKnownDemoPresetDurations(list, [fixture]), list, "不能猜测真实或未知历史时长");
  }
  const dynamic = [{ ...fixture, id: 124 }];
  assert.equal(withKnownDemoPresetDurations(dynamic, [fixture], true)[0].messages[1].processDurationMs, 7000);
  const appended = [{ ...fixture, messages: [...fixture.messages, { role: "user", text: "新增" }] }];
  assert.equal(withKnownDemoPresetDurations(appended, [fixture], true), appended);
});
