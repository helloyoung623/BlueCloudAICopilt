// 回归：工作台三栏（导航 / 对话 / 预览）响应式。
// 对话区与预览区各保 320px：放不下时先自动收起左侧导航；仍放不下（<640）
// 切到窄屏铺满页（Figma 11301:77566）：对话区隐藏、标题栏换成返回箭头，全屏/退出全屏按钮隐藏。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const metrics = () => {
  const shell = document.querySelector(".sidebar-shell");
  const chat = document.querySelector(".chat-pane");
  const wrap = document.querySelector("[data-workbench-panel-wrap]");
  const chatRect = chat?.getBoundingClientRect();
  const wrapRect = wrap?.getBoundingClientRect();
  return {
    viewport: window.innerWidth,
    sidebarWidth: shell ? shell.getBoundingClientRect().width : null,
    chatDisplay: chat ? getComputedStyle(chat).display : null,
    chatWidth: chatRect?.width ?? 0,
    panelWidth: wrapRect?.width ?? 0,
    compact: Boolean(document.querySelector("[data-workbench-panel-compact]")),
    panelCompactAttr: wrap?.hasAttribute("data-workbench-panel-compact") ?? false,
    fullscreenButton: Boolean(document.querySelector("[data-workbench-fullscreen]")),
    backButton: Boolean(document.querySelector("[data-workbench-compact-back]")),
    moreButton: Boolean(document.querySelector("[data-workbench-more]")),
    closeButton: Boolean(wrap?.querySelector('button[aria-label="关闭"]')),
    expandTrigger: Boolean(document.querySelector("[data-sidebar-expand-trigger]")),
    panelHeaderText: wrap?.querySelector("aside > div span.flex-1")?.textContent?.trim() ?? "",
  };
};

test("工作台窄宽先自动收起导航，仍不足 640 切到窄屏铺满页并隐藏全屏按钮", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.setViewport({ width: 820, height: 900, deviceScaleFactor: 1 });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await sleep(400);

    // 820px：导航 240 + 对话 320 + 预览 320 放不下；打开工作台后会自动收起导航，
    // 收起后主区 820 足够分栏，仍是并排布局。
    await clickSidebarTask(page, "项目交付看板搭建");
    await page.waitForSelector("[data-workbench-card]", { timeout: 8000 });
    const beforeOpen = await page.evaluate(metrics);
    assert.ok(beforeOpen.sidebarWidth > 100, "打开工作台前导航是展开的");
    await page.click("[data-workbench-card]");
    await page.waitForSelector("[data-workbench-panel-wrap]");
    await page.waitForFunction(() => {
      const shell = document.querySelector(".sidebar-shell");
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      return shell?.getBoundingClientRect().width === 0 && (wrap?.getBoundingClientRect().width ?? 0) >= 320;
    }, { timeout: 4000 });
    await sleep(500);
    const collapsed = await page.evaluate(metrics);
    assert.equal(collapsed.sidebarWidth, 0, "宽度不足时侧栏应自动收起");
    assert.equal(collapsed.expandTrigger, true, "收起后顶栏显示展开侧边栏入口");
    assert.equal(collapsed.compact, false, "收起侧栏后 820 足够并排，不进入铺满页");
    assert.equal(collapsed.chatDisplay, "flex");
    assert.ok(collapsed.chatWidth >= 320, `对话区至少 320px，实际 ${collapsed.chatWidth}`);
    assert.ok(collapsed.panelWidth >= 320, `预览区至少 320px，实际 ${collapsed.panelWidth}`);
    assert.equal(collapsed.fullscreenButton, true, "并排态保留全屏按钮");
    assert.ok(collapsed.chatWidth + collapsed.panelWidth <= 820 + 1, "两栏合计不超过主区宽度");

    // 拉宽到 1000：自动收起的导航还原（240 + 640 = 880 ≤ 1000）。
    await page.setViewport({ width: 1000, height: 900, deviceScaleFactor: 1 });
    await page.waitForFunction(() => {
      const shell = document.querySelector(".sidebar-shell");
      return (shell?.getBoundingClientRect().width ?? 0) > 100;
    }, { timeout: 4000 });
    const restored = await page.evaluate(metrics);
    assert.ok(restored.chatWidth >= 320 && restored.panelWidth >= 320, "还原导航后两栏仍各保 320px");
    assert.equal(restored.compact, false);

    // 600px：<800 导航变抽屉不占位，但主区仍不足 640 → 窄屏铺满页。
    await page.setViewport({ width: 600, height: 900, deviceScaleFactor: 1 });
    await page.waitForSelector("[data-workbench-panel-compact]", { timeout: 4000 });
    await sleep(300);
    const compact = await page.evaluate(metrics);
    assert.equal(compact.compact, true);
    assert.equal(compact.panelCompactAttr, true);
    assert.equal(compact.chatDisplay, "none", "铺满页隐藏对话区");
    assert.equal(compact.panelWidth, 600, "工作台铺满主内容区");
    assert.equal(compact.fullscreenButton, false, "铺满页隐藏全屏/退出全屏按钮");
    assert.equal(compact.closeButton, false, "铺满页不显示独立关闭按钮");
    assert.equal(compact.backButton, true, "铺满页标题栏左侧显示返回箭头");
    assert.equal(compact.moreButton, true, "铺满页保留更多操作");
    assert.ok(compact.panelHeaderText.length > 0, "铺满页标题栏显示工作台标题");

    // 点返回：回到对话页，工作台收起，对话区恢复整宽。
    await page.click("[data-workbench-compact-back]");
    await page.waitForFunction(() => {
      const chat = document.querySelector(".chat-pane");
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      return chat && getComputedStyle(chat).display !== "none"
        && getComputedStyle(chat).width === `${window.innerWidth}px`
        && (wrap?.getBoundingClientRect().width ?? 0) === 0;
    }, { timeout: 4000 });
    const back = await page.evaluate(metrics);
    assert.equal(back.chatWidth, 600, "返回后对话区占满主区");
    assert.equal(back.compact, false);

    // 640px 边界：正好 320 + 320，仍并排显示；639px 则进入铺满页。
    await page.setViewport({ width: 640, height: 900, deviceScaleFactor: 1 });
    await sleep(300);
    await page.click("[data-workbench-card]");
    await page.waitForFunction(() => {
      const chat = document.querySelector(".chat-pane");
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      return chat && getComputedStyle(chat).display !== "none"
        && Math.round(wrap?.getBoundingClientRect().width ?? 0) === 320;
    }, { timeout: 4000 });
    const edge = await page.evaluate(metrics);
    assert.equal(edge.compact, false, "640px 仍保持并排");
    assert.equal(Math.round(edge.chatWidth), 320);
    assert.equal(Math.round(edge.panelWidth), 320);
    assert.equal(edge.fullscreenButton, true);

    await page.setViewport({ width: 639, height: 900, deviceScaleFactor: 1 });
    await page.waitForSelector("[data-workbench-panel-compact]", { timeout: 4000 });
    await sleep(300);
    const under = await page.evaluate(metrics);
    assert.equal(under.compact, true, "639px 进入铺满页");
    assert.equal(under.fullscreenButton, false);
    assert.deepEqual(errors, []);
  }, { skipSplash: true });
});
