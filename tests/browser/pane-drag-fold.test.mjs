import assert from "node:assert/strict";
import { test } from "node:test";
import { clickSidebarTask, clickText, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

const LEFT = '[role="separator"][aria-label="调整侧边栏宽度"]';
const DETAIL = '[role="separator"][aria-label="调整详情栏宽度"]';
const WB = '[role="separator"][aria-label="调整对话区宽度"]';
const ASIDE = 'aside[aria-label="自动化任务详情"]';
const WRAP = '[data-workbench-panel-wrap]';
const width = (page, selector) => page.$eval(selector, el => {
  const r = el.getBoundingClientRect();
  return Math.round(Math.max(0, Math.min(r.right, el.parentElement.getBoundingClientRect().right) - r.left));
});
const waitWidth = (page, selector, target, tolerance = target === 0 ? 0.01 : 1) => page.waitForFunction(
  ({ selector, target, tolerance }) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.right, el.parentElement.getBoundingClientRect().right) - r.left);
    return Math.abs(visible - target) <= tolerance;
  }, { timeout: 3000 }, { selector, target, tolerance });

async function begin(page, handle, pane, side) {
  const initial = await width(page, pane);
  const el = await page.$(handle);
  const box = await el.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  return {
    initial, el, x, y,
    async raw(target) {
      await page.mouse.move(x + (target - initial) * (side === "left" ? 1 : -1), y, { steps: 3 });
    },
    async captured() { assert.equal(await el.evaluate(node => node.hasPointerCapture(1)), true); },
    async end() { await page.mouse.up(); await sleep(370); },
  };
}

test("导航按住同一指针跨越100多次可逆收起，松手后展开仍用合法宽度", async () => {
  await withPage(browser, app, async ({ page }) => {
    const drag = await begin(page, LEFT, ".sidebar-shell", "left");
    await drag.raw(100); await waitWidth(page, ".sidebar-shell", 200); await drag.captured();
    await drag.raw(99);
    // Verify visible intermediate frames; reverse before the first closure ends.
    await page.waitForFunction(() => {
      const w = document.querySelector(".sidebar-shell").getBoundingClientRect().width;
      return w > 25 && w < 175;
    }, {timeout: 2000});
    await drag.raw(100); await waitWidth(page, ".sidebar-shell", 200); await drag.captured();
    await drag.raw(99); await waitWidth(page, ".sidebar-shell", 0); await drag.captured();
    assert.equal(await page.$eval(".chat-layout", el => el.getBoundingClientRect().left), 0);
    await drag.raw(100); await waitWidth(page, ".sidebar-shell", 200); await drag.captured();
    await drag.raw(90); await waitWidth(page, ".sidebar-shell", 0);
    await drag.raw(300); await waitWidth(page, ".sidebar-shell", 300);
    await drag.raw(50); await waitWidth(page, ".sidebar-shell", 0);
    await drag.end();
    await waitWidth(page, ".sidebar-shell", 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("sidebar-width")), "200");
    assert.equal(await page.$eval('[data-chat-header] [data-sidebar-expand-trigger]', el => Math.round(el.getBoundingClientRect().left)), 20);
    await page.click('[data-sidebar-expand-trigger]');
    await waitWidth(page, ".sidebar-shell", 200);
    assert.equal(await page.$eval('.sidebar-shell button[aria-label="收起侧边栏"]', el => Math.round(el.getBoundingClientRect().left)), 20);
    await sleep(260);
    const cancelled = await begin(page, LEFT, ".sidebar-shell", "left");
    await cancelled.raw(40); await waitWidth(page, ".sidebar-shell", 0);
    // Native capture loss from a system/interruption path aborts the temporary fold.
    await cancelled.el.evaluate(node => node.releasePointerCapture(1));
    await page.mouse.move(cancelled.x - 140, cancelled.y);
    await cancelled.end();
    await waitWidth(page, ".sidebar-shell", 200);
    assert.equal(await page.evaluate(() => document.body.style.cursor), "");
  }, { isolated: true, skipSplash: true });
});

async function openDetail(page, entry) {
  if (entry === "list") {
    assert.ok(await clickText(page, "自动化任务"));
    await page.waitForSelector('div[role="button"][data-kubai-trigger]');
    assert.ok(await page.evaluate(() => {
      const card = [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')].find(node => node.textContent.includes("每日早报"));
      if (!card) return false;
      card.click(); return true;
    }));
  } else {
    await clickSidebarTask(page, "每日早报");
    await page.waitForSelector('[data-automation-card="demo-automation-1"]');
    await page.click('[data-automation-card="demo-automation-1"]');
  }
  await page.waitForSelector(DETAIL, { visible: true });
  await sleep(100);
}
for (const entry of ["list", "chat"]) test(`自动化详情 ${entry} 查看态同指针收起/展开，脏草稿只夹在320`, async () => {
  await withPage(browser, app, async ({ page }) => {
    await openDetail(page, entry);
    const title = ASIDE + ' input[aria-label="自动化任务名称"]';
    const before = await page.$eval(title, el => el.value);
    const drag = await begin(page, DETAIL, ASIDE, "right");
    await drag.raw(160); await waitWidth(page, ASIDE, 320);
    await drag.raw(159);
    await page.waitForFunction(selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      const visible = Math.max(0, Math.min(r.right, window.innerWidth) - r.left);
      return visible > 30 && visible < 290;
    }, {timeout: 2000}, ASIDE);
    await waitWidth(page, ASIDE, 0); await drag.captured();
    assert.equal(await page.$eval(title, el => el.value), before, "mounted form is still intact");
    await drag.raw(160); await waitWidth(page, ASIDE, 320); await drag.captured();
    await drag.raw(80); await waitWidth(page, ASIDE, 0);
    await drag.raw(400); await waitWidth(page, ASIDE, 400);
    await drag.raw(70); await waitWidth(page, ASIDE, 0);
    await drag.end();
    await page.waitForFunction(selector => !document.querySelector(selector), {}, ASIDE);
    await openDetail(page, entry);
    await page.focus(title);
    await page.keyboard.type("修订");
    const edited = await page.$eval(title, el => el.value);
    assert.notEqual(edited, before);
    assert.equal(await page.$eval(ASIDE, el => el.dataset.automationDirty), "true");
    const guarded = await begin(page, DETAIL, ASIDE, "right");
    await guarded.raw(80); await waitWidth(page, ASIDE, 320);
    await guarded.end();
    assert.equal(await page.$eval(title, el => el.value), edited);
    assert.equal(await page.$eval(ASIDE, el => el.dataset.automationDirty), "true");
    assert.equal(await width(page, ASIDE), 320);
    if (entry === "list") {
      const taskCard = async name => {
        const handle = await page.evaluateHandle(name => [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')].find(node => node.textContent.includes(name)), name);
        return handle.asElement();
      };
      const other = await taskCard("每日客服反馈汇总");
      assert.ok(other);
      await other.click();
      await page.waitForFunction(selector => document.querySelector(selector)?.value === "每日客服反馈汇总", {}, title);
      const closing = await begin(page, DETAIL, ASIDE, "right");
      await closing.raw(50); await waitWidth(page, ASIDE, 0);
      const original = await taskCard("每日早报");
      assert.ok(original);
      await page.mouse.up();
      // Real user click during the previous task's delayed close must leave the newly selected task open.
      await original.click();
      await sleep(450);
      assert.equal(await page.$eval(title, el => el.value), before);
      await waitWidth(page, ASIDE, 320);
    }
  }, { isolated: true, skipSplash: true });
});

test("工作台右分栏160阈值与单指针可逆，释放关闭仍可原卡片打开", async () => {
  await withPage(browser, app, async ({ page }) => {
    await clickSidebarTask(page, "项目交付看板搭建");
    await page.waitForSelector("[data-workbench-card]");
    await page.click("[data-workbench-card]");
    await page.waitForSelector(WB, { visible: true });
    await sleep(450);
    const drag = await begin(page, WB, WRAP, "right");
    await drag.raw(160); await waitWidth(page, WRAP, 320);
    await drag.raw(159);
    await page.waitForFunction(selector => {
      const w = document.querySelector(selector).getBoundingClientRect().width;
      return w > 30 && w < 290;
    }, {timeout: 2000}, WRAP);
    await waitWidth(page, WRAP, 0); await drag.captured();
    assert.ok(await page.$(WRAP + " aside"));
    await drag.raw(160); await waitWidth(page, WRAP, 320); await drag.captured();
    await drag.raw(90); await waitWidth(page, WRAP, 0);
    await drag.raw(400); await waitWidth(page, WRAP, 400);
    await drag.raw(70); await waitWidth(page, WRAP, 0);
    await drag.end();
    await page.waitForFunction(selector => !document.querySelector(selector), {}, WB);
    await page.click("[data-workbench-card]");
    await waitWidth(page, WRAP, 320);
    assert.ok(await page.$(WRAP + ' button[aria-label="关闭"]'));
    await page.setViewport({ width: 600, height: 900 });
    await page.waitForSelector("[data-workbench-panel-compact]", { visible: true });
    assert.equal(await page.$(WB), null);
  }, { isolated: true, skipSplash: true });
});
