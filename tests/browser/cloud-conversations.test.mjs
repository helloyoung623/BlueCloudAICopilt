import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage, sendMessage, waitForText, clickSidebarTask, clickText, cloudTestToken, sleep } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });
const A = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const legacyKey = "bluecloud.app.conversations";
async function login(page, owner, clear = false) {
  await page.evaluate(({ owner, token, clear }) => {
    if (clear) localStorage.clear();
    localStorage.setItem("wb:login-session", "google:" + owner);
    localStorage.setItem("wb:demo-mode", "off");
    localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
  }, { owner, token: cloudTestToken(owner), clear });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 15000 });
}

test("Google 会话仅写云端，模拟新设备可读取，同浏览器换账号不串历史", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const calls = [];
    page.on("response", async r => {
      if (r.url().includes("/api/conversations")) {
        const req = r.request();
        calls.push({ method: req.method(), status: r.status(), result: (await r.text().catch(() => "")).slice(0, 200) });
      }
    });
    await login(page, A, true);
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify([{ id: 99, title: "旧浏览器数据", messages: [] }])), legacyKey);
    await sendMessage(page, "云端记录验收");
    await waitForText(page, "已收到：云端记录验收");
    for (let i = 0; i < 50 && !(mock.cloudRows.get(A)?.conversations.some(c => c.messages.some(m => m.text.includes("已收到：云端记录验收")))); i++) await sleep(200);
    const result = mock.cloudRows.get(A)?.conversations;
    assert.ok(result?.some(c => c.messages.some(m => m.text.includes("已收到：云端记录验收"))), JSON.stringify({ calls, result, body: await page.evaluate(() => document.body.innerText.slice(-1000)) }));
    assert.match(await page.evaluate(key => localStorage.getItem(key), legacyKey), /旧浏览器数据/);
    assert.doesNotMatch(await page.evaluate(key => localStorage.getItem(key), legacyKey), /云端记录验收/);
    await login(page, A, true);
    await waitForText(page, "云端记录验收");
    await clickSidebarTask(page, "云端记录验收");
    await waitForText(page, "已收到：云端记录验收");
    await login(page, B, true);
    assert.equal(await page.evaluate(() => document.body.innerText.includes("云端记录验收")), false);
    assert.equal(mock.cloudRows.has(B), false);
    await login(page, A, true);
    await waitForText(page, "云端记录验收");
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});


test("云端写失败不回落浏览器，阻止无提示离开并允许重试", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await login(page, A, true);
    mock.cloudFailWrite = true;
    await sendMessage(page, "云端保存失败验收");
    await waitForText(page, "已收到：云端保存失败验收");
    await waitForText(page, "聊天记录未保存到云端，请重试。");
    assert.equal(await page.evaluate(key => localStorage.getItem(key), legacyKey), null);
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
    mock.cloudFailWrite = false;
    assert.ok(await clickText(page, "重试保存"));
    await waitForText(page, "聊天记录已保存到云端");
    assert.ok(mock.cloudRows.get(A)?.conversations.some(c => c.messages.some(m => m.text.includes("已收到：云端保存失败验收"))));
    assert.equal(await page.evaluate(key => localStorage.getItem(key), legacyKey), null);
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});
