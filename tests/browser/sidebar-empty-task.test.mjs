// 回归：侧栏点开一条「空任务」时，正文必须是会话视图，不能跳回「新任务」首页。
//
// 空任务的来源：自动化默认落点是「新建一个任务」——创建时先建一条没有任何消息的会话，
// 之后每次执行写回它。这类会话一条消息都没有，页面若拿「消息条数」判断要不要渲染
// 会话视图，就会落回首页（顶栏显示任务名、正文却是新任务页）。
//
// 判据只认页面结构，不认文案：会话视图有 [data-chat-scroll]，首页有 [data-home-view]。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, sleep, withPage } from "./harness.mjs";
import { createAutomation } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

// 侧栏里名字以「（自动化）」结尾的任务 = 自动化落点会话（创建时新建、还没有消息）。
async function findAutomationTargetTitle(page) {
  return page.evaluate(() => {
    const node = [...document.querySelectorAll("*")].find(
      item => item.children.length === 0 && (item.textContent || "").trim().endsWith("（自动化）"),
    );
    return node?.textContent?.trim() ?? "";
  });
}

test("点击空任务：渲染会话视图，不落回「新任务」首页", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await createAutomation(page, mock);

    const targetTitle = await findAutomationTargetTitle(page);
    assert.ok(targetTitle, "自动化创建后应留下一条空的落点任务");

    assert.ok(await clickSidebarTask(page, targetTitle), "应能从侧栏点开这条空任务");
    await sleep(500);

    assert.equal(await page.$("[data-home-view]"), null, "空任务不应落回「新任务」首页");
    assert.ok(await page.$("[data-chat-scroll]"), "空任务应渲染会话视图");
    assert.ok(await page.$(CHAT_TEXTAREA), "空任务里仍应能直接提问");
    const body = await page.evaluate(() => document.body.innerText);
    assert.ok(body.includes(targetTitle), "顶栏应显示这条任务的标题");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
