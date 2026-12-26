import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, withPage } from "./harness.mjs";
import { outlineState, setupNarrowWindowWithWideSidebar, openRequirementPanel, realClickButton, assertInsideChat } from "./support/sidebar-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("PPT 需求确认弹层的确认按钮用真实点击能推进到下一阶段（大纲弹层），大纲弹层也落在对话区内", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    // 真实点击「确认」：走命中测试，不是脚本直接派发 click
    await realClickButton(page, "确认制作需求", "确认");
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });

    // 流程确实进入下一阶段：演示链路 24 秒后出大纲弹层
    await page.waitForFunction(() => document.body.innerText.includes("PPT大纲"), { timeout: 60000 });
    await sleep(600);

    const state = await outlineState(page);
    assert.ok(state, "应进入大纲阶段并弹出大纲弹层");
    assertInsideChat(state, "大纲弹层");
    assert.equal(state.panel.width, state.chat.width - 32, "大纲弹层宽度应随对话区收缩");
  // This fixture asserts real hit testing and layout, not demo waiting duration. Only the
  // existing demo 15/24s timers and unrelated startup logo are accelerated by the harness.
  }, {skipSplash:true,fastPptTimers:true});
});
