// 回归：工作台全屏覆盖对话区时，输入框内部的高 z-index 占位层不能穿透到面板上方。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("工作台全屏时输入框占位文字不应浮在面板上方", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await sleep(400);

    await clickSidebarTask(page, "项目交付看板搭建");
    await page.waitForSelector("[data-workbench-card]", { timeout: 8000 });
    await page.click("[data-workbench-card]");
    await page.waitForSelector('[data-workbench-fullscreen="off"]', { timeout: 8000 });
    await page.click('[data-workbench-fullscreen="off"]');
    await page.waitForSelector("[data-workbench-panel-fullscreen]", { timeout: 8000 });
    await sleep(400);

    const placeholderCovered = await page.evaluate(() => {
      const placeholder = document.querySelector("[data-input-placeholder]");
      if (!placeholder) return true;
      const rect = placeholder.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return true;
      const x = rect.left + Math.min(rect.width / 2, 40);
      const y = rect.top + rect.height / 2;
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return true;
      // 占位层默认 pointer-events:none，命中测试会跳过它；临时打开指针事件来测真实层叠顺序
      placeholder.style.pointerEvents = "auto";
      const top = document.elementFromPoint(x, y);
      placeholder.style.pointerEvents = "";
      return !top?.closest("[data-input-placeholder]");
    });
    assert.equal(placeholderCovered, true, "全屏工作台下输入框占位文字不应盖在面板上方");
    assert.deepEqual(errors, []);
  }, { skipSplash: true });
});
