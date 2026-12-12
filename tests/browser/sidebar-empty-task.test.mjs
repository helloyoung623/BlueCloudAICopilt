// 回归：侧栏点开一条「空任务」（一条消息都没有的会话）时，正文必须是会话视图，
// 不能跳回「新任务」首页——页面若拿「消息条数」判断要不要渲染会话视图，就会落回首页
// （顶栏显示任务名、正文却是新任务页）。
//
// 空会话仍然会自然出现（新建任务后还没发消息、任务被清空等），所以这条判据要一直留着。
// 判据只认页面结构，不认文案：会话视图有 [data-chat-scroll]，首页有 [data-home-view]。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

// 演示模式的数据键（与 src/app/mode-data.ts 的 scopedKeyFor 一致）
const CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const EMPTY_TITLE = "空任务：还没有任何消息";

test("点击空任务：渲染会话视图，不落回「新任务」首页", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    // 先让应用把演示种子写进 localStorage，再往里塞一条零消息的会话。
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    const seeded = await page.evaluate(({ key, title }) => {
      const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (!Array.isArray(conversations)) return false;
      const maxId = conversations.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
      conversations.unshift({ id: maxId + 10, title, messages: [], createdAt: Date.now() });
      localStorage.setItem(key, JSON.stringify(conversations));
      return true;
    }, { key: CONVERSATIONS_KEY, title: EMPTY_TITLE });
    assert.ok(seeded, "演示会话应已初始化，才能塞入空任务");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    assert.ok(await clickSidebarTask(page, EMPTY_TITLE), "应能从侧栏点开这条空任务");
    await sleep(500);

    assert.equal(await page.$("[data-home-view]"), null, "空任务不应落回「新任务」首页");
    assert.ok(await page.$("[data-chat-scroll]"), "空任务应渲染会话视图");
    assert.ok(await page.$(CHAT_TEXTAREA), "空任务里仍应能直接提问");
    const body = await page.evaluate(() => document.body.innerText);
    assert.ok(body.includes(EMPTY_TITLE), "顶栏应显示这条任务的标题");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
