import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTOMATION_SHORTCUT,
  EMAIL_LOOKUP_SHORTCUT,
  isCapabilityShortcut,
  resolveCardSample,
} from "./shortcut-routing.ts";

test("演示模式保留示例卡片，非演示模式两条快捷入口都不命中固定示例", () => {
  assert.equal(resolveCardSample(EMAIL_LOOKUP_SHORTCUT, true), "outlook");
  assert.equal(resolveCardSample("邮件卡片", true), "outlook");
  assert.equal(resolveCardSample("文件卡片", true), "onedrive");

  for (const demo of [false]) {
    assert.equal(resolveCardSample(EMAIL_LOOKUP_SHORTCUT, demo), null);
    assert.equal(resolveCardSample(AUTOMATION_SHORTCUT, demo), null);
    assert.equal(resolveCardSample("邮件卡片", demo), null);
    assert.equal(resolveCardSample("文件卡片", demo), null);
  }
});

test("真实模式的普通提问与自动化快捷入口都不走示例卡片", () => {
  assert.equal(resolveCardSample("你好", false), null);
  assert.equal(resolveCardSample(EMAIL_LOOKUP_SHORTCUT, false), null);
  assert.equal(resolveCardSample(AUTOMATION_SHORTCUT, false), null);
});

test("能力边界识别覆盖两条快捷入口，不误报普通邮件措辞", () => {
  assert.equal(isCapabilityShortcut(EMAIL_LOOKUP_SHORTCUT), true);
  assert.equal(isCapabilityShortcut(AUTOMATION_SHORTCUT), true);
  assert.equal(isCapabilityShortcut("帮我写一封邮件"), false);
  assert.equal(isCapabilityShortcut("创建一个每天提醒我喝水的任务"), false);
});
