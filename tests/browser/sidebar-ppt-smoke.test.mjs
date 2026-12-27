import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, withPage } from "./harness.mjs";
import { outlineState, requirementState, setupNarrowWindowWithWideSidebar, openRequirementPanel, realClickButton, assertInsideChat } from "./support/sidebar-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("PPT 需求确认弹层真实点击后自动编排大纲并进入页面生成，不再弹人工大纲确认", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    // 仍验证窄屏真实命中与需求确认布局；人工大纲已按新业务明确取消。
    const state = await requirementState(page);
    assertInsideChat(state, "需求确认弹层");
    assert.equal(state.panel.width, state.chat.width - 32, "弹层宽度应随对话区收缩");
    // 真实点击「确认」：走命中测试，不是脚本直接派发 click
    await page.evaluate(() => {
      window.__unexpectedPptOutline = false;
      new MutationObserver(() => {
        if ([...document.querySelectorAll("div.fixed")].some(node => node.innerText.includes("PPT大纲"))) window.__unexpectedPptOutline = true;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await realClickButton(page, "确认制作需求", "确认");
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });

    // 原需手动确认大纲；新业务自动沿用内部大纲进入页面生成，不出现额外弹层或倒计时。
    await page.waitForFunction(() => document.body.innerText.includes("大纲已生成，接下来逐页补充正文、图表和配图。"), { timeout: 60000 });
    assert.equal(await page.evaluate(() => window.__unexpectedPptOutline), false, "进入页面生成前不应出现人工大纲确认");
    assert.equal(await outlineState(page), null, "不应弹出人工大纲确认");
    assert.equal(await page.evaluate(() => document.body.innerText.includes("后自动确认")), false);
  // This fixture asserts real hit testing and layout, not demo waiting duration. Only the
  // existing demo 15/24s timers and unrelated startup logo are accelerated by the harness.
  }, {skipSplash:true,fastPptTimers:true});
});
