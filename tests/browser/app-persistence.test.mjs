import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, sendMessage, startInRealMode, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const options = { isolated: true, skipSplash: true };
const key = "bluecloud.app.conversations";

async function blockWrites(page, key) {
  await page.evaluate(key => {
    const original = Storage.prototype.setItem;
    window.restoreStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("full", "QuotaExceededError");
      return original.call(this, name, value);
    };
  }, key);
}

const canLeave = page => page.evaluate(() =>
  window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

test("真实会话保存失败，提示重试并保留最新回复，恢复后立即刷新可读", async () => {
  await withPage(browser, app, async ({ page }) => {
    await startInRealMode(page);
    await blockWrites(page, key);
    await sendMessage(page, "保存失败验收");
    await waitForText(page, "已收到：保存失败验收");
    await waitForText(page, "会话数据保存失败");
    assert.equal(await page.evaluate(key => (localStorage.getItem(key) ?? "").includes("保存失败验收"), key), false);
    assert.equal(await canLeave(page), false, "有未保存的改动时应阻止直接离开");
    assert.ok(await clickText(page, "重试保存"));
    await waitForText(page, "会话数据保存失败");
    await page.evaluate(() => window.restoreStorage());
    assert.ok(await clickText(page, "重试保存"));
    await waitForText(page, "已重新保存");
    assert.equal(await canLeave(page), true, "重试成功后可以直接离开");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForText(page, "保存失败验收");
    assert.ok(await page.evaluate(key => localStorage.getItem(key).includes("已收到：保存失败验收"), key));
  }, options);
});

test("流式正文仍在防抖窗口时刷新，保留已经收到的文字", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await startInRealMode(page);
    mock.hold();
    await sendMessage(page, "流式刷新验收");
    const session = await mock.waitForSession();
    session.beginAnswer("首段已收到");
    await waitForText(page, "首段已收到");
    session.delta("第二段已收到");
    await waitForText(page, "第二段已收到");
    await page.reload({ waitUntil: "domcontentloaded" });
    const stored = await page.evaluate(key => localStorage.getItem(key), key);
    assert.match(stored, /第二段已收到/);
  }, options);
});

test("自动化保存失败，切到演示模式重试也只写真实任务", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await startInRealMode(page);
    const automationKey = "bluecloud.app.automation";
    await blockWrites(page, automationKey);
    mock.hold();
    await sendMessage(page, "每天汇总邮件");
    const session = await mock.waitForSession();
    session.createAutomationTask({ title: "真实邮件汇总" });
    session.beginAnswer("测试任务已创建");
    session.finish();
    await waitForText(page, "自动化任务数据保存失败");
    await page.evaluate(() => document.querySelector(".demo-mode-bar button").click());
    await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") === "on");
    await waitForText(page, "退出演示模式");
    await page.evaluate(() => window.restoreStorage());
    assert.ok(await clickText(page, "重试保存"));
    await waitForText(page, "已重新保存");
    const tasks = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), automationKey);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].title, "真实邮件汇总");
  }, options);
});

test("读取损坏的会话时明确提示，新消息不会覆盖原始记录", async () => {
  await withPage(browser, app, async ({ page }) => {
    await startInRealMode(page);
    await page.evaluate(key => localStorage.setItem(key, "[invalid"), key);
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForText(page, "已保护原记录");
    await sendMessage(page, "读取失败测试");
    await waitForText(page, "新更改未保存");
    assert.equal(await page.evaluate(key => localStorage.getItem(key), key), "[invalid");
  }, options);
});
