import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, clickSidebarTask, withPage, sleep } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

async function assertMotion(page, containerSelector) {
  const selector = `${containerSelector} kubai-icon[name="newspaper"] svg`;
  await page.waitForSelector(selector, { timeout: 10000 });
  const card = await page.$(containerSelector);
  await card.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.mouse.move(0, 0);
  await sleep(850);
  const initial = await page.$eval(selector, svg => svg.innerHTML);
  assert.equal(await page.$eval(selector, svg => svg.getBoundingClientRect().width), 32);
  await card.hover();
  assert.equal(await card.evaluate(el => el.matches(":hover")), true, "鼠标必须真实进入卡片");
  await page.waitForFunction((selector, initial) => document.querySelector(selector)?.innerHTML !== initial, { timeout: 2000 }, selector, initial);
  await sleep(600);
  const hovered = await page.$eval(selector, svg => svg.innerHTML);
  assert.notEqual(hovered, initial, "悬停应播放原版图标内部图形动效");
  await sleep(200);
  assert.equal(await page.$eval(selector, svg => svg.innerHTML), hovered, "停留时动效不循环");
  await page.mouse.move(0, 0);
  await page.waitForFunction((selector, hovered) => document.querySelector(selector)?.innerHTML !== hovered, { timeout: 2000 }, selector, hovered);
  await sleep(600);
  const rest = await page.$eval(selector, svg => svg.innerHTML);
  assert.notEqual(rest, hovered, "移开时回归静止状态");
  await card.hover();
  await page.waitForFunction((selector, rest) => document.querySelector(selector)?.innerHTML !== rest, { timeout: 2000 }, selector, rest);
  await page.mouse.move(0, 0);
}

test("自动化任务列表和聊天卡片：本地 Kubai 原图悬停动效可重复播放", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"));
    await page.waitForSelector('[data-kubai-trigger] kubai-icon[name="newspaper"] svg');
    await page.evaluate(() => {
      const el = document.querySelector('[data-kubai-trigger] kubai-icon[name="newspaper"]')?.closest('[data-kubai-trigger]');
      el?.setAttribute('data-hover-test', 'true');
    });
    await assertMotion(page, '[data-hover-test="true"]');
    await page.setViewport({ width: 1440, height: 2000, deviceScaleFactor: 1 });
    assert.ok(await clickSidebarTask(page, "每日早报"));
    await sleep(1500);
    await page.waitForSelector('[data-automation-card] kubai-icon[name="newspaper"] svg', { timeout: 10000 });
    await assertMotion(page, '[data-automation-card]:has(kubai-icon[name="newspaper"])');
    assert.deepEqual(errors, []);
  });
});
