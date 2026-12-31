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

test("工作台全屏时收起导航：标题栏左侧出现展开侧边栏按钮，点击可恢复导航", { timeout: 120000 }, async () => {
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

    // 导航还没收起时，全屏标题栏左侧不出现展开侧边栏按钮（侧栏自己还有收起入口）
    assert.equal(await page.$("[data-workbench-panel-fullscreen] [data-sidebar-expand-trigger]"), null, "导航展开时标题栏不显示展开侧边栏按钮");

    // 点侧栏的收起按钮
    await page.click('[aria-label="收起侧边栏"]');
    await page.waitForFunction(() => {
      const shell = document.querySelector(".sidebar-shell");
      return Boolean(shell && shell.getBoundingClientRect().width === 0);
    }, { timeout: 4000 });
    const collapsed = await page.evaluate(() => {
      const panel = document.querySelector("[data-workbench-panel-fullscreen]");
      const trigger = panel?.querySelector("[data-sidebar-expand-trigger]");
      const title = panel?.querySelector("aside > div span.flex-1");
      const iconImg = trigger?.querySelector("img");
      const rect = trigger?.getBoundingClientRect();
      const iconRect = iconImg?.getBoundingClientRect();
      return {
        trigger: Boolean(trigger),
        label: trigger?.getAttribute("aria-label") ?? "",
        icon: iconImg?.getAttribute("data-icon-source") ?? iconImg?.getAttribute("src") ?? "",
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
        iconWidth: iconRect?.width ?? 0,
        iconHeight: iconRect?.height ?? 0,
        title: title?.textContent?.trim() ?? "",
        panelOpen: Boolean(document.querySelector("[data-workbench-panel-fullscreen]")),
      };
    });
    assert.equal(collapsed.panelOpen, true, "收起导航后工作台仍保持全屏");
    assert.equal(collapsed.trigger, true, "全屏标题栏左侧应出现展开侧边栏按钮");
    assert.equal(collapsed.label, "展开侧边栏", "按钮文案与顶栏一致");
    assert.match(collapsed.icon, /0c886\.svg/, "复用顶栏的侧边栏图标");
    assert.ok(collapsed.width >= 24 && collapsed.height >= 24, "按钮保持 24px 点击区域");
    assert.equal(Math.round(collapsed.iconWidth), 16, "图标按设计稿 16px，不随按钮放大");
    assert.equal(Math.round(collapsed.iconHeight), 16, "图标按设计稿 16px，不随按钮放大");
    assert.ok(collapsed.title.length > 0, "标题仍然显示");

    // 点击展开按钮 → 导航恢复，按钮消失
    await page.click("[data-workbench-panel-fullscreen] [data-sidebar-expand-trigger]");
    await page.waitForFunction(() => {
      const shell = document.querySelector(".sidebar-shell");
      return Boolean(shell && shell.getBoundingClientRect().width > 100);
    }, { timeout: 4000 });
    assert.equal(await page.$("[data-workbench-panel-fullscreen] [data-sidebar-expand-trigger]"), null, "导航展开后展开按钮应消失");
    assert.deepEqual(errors, []);
  }, { skipSplash: true });
});
