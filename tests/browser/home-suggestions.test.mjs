import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHAT_TEXTAREA, clickAria, clickText, makeFixtureFiles, switchFixtureMode,
  waitForCalls, waitForHome, waitForText, withPage,
} from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const selector = "[data-home-view] [data-suggest-in]";
async function ids(page) {
  await page.waitForSelector(selector, { visible: true });
  const group = await page.$$eval(selector, nodes => nodes.map(n => n.dataset.suggestionId));
  assert.equal(group.length, 3);
  assert.equal(new Set(group).size, 3);
  return group;
}

test("新任务按实际展示的场景轮换，取消模式和清空草稿恢复原组", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForHome(page);
    const first = await ids(page);
    assert.equal(first[0], "mail-demo");
    assert.ok(await clickAria(page, "启用 PPT 生成"));
    const ppt = await ids(page);
    assert.ok(await clickAria(page, "取消 PPT 生成"));
    assert.deepEqual(await ids(page), first);
    assert.ok(await clickAria(page, "启用构建工作台"));
    const board = await ids(page);
    assert.equal(new Set([...first, ...ppt, ...board]).size, 9);
    assert.ok(await clickAria(page, "取消构建工作台"));
    assert.ok(await clickAria(page, "启用 PPT 生成"));
    assert.deepEqual(await ids(page), ppt);
    assert.ok(await clickAria(page, "取消 PPT 生成"));

    await page.click(CHAT_TEXTAREA);
    await page.keyboard.type("x");
    await page.waitForSelector(selector, { hidden: true });
    await page.keyboard.press("Backspace");
    assert.deepEqual(await ids(page), first);
    const { paths } = makeFixtureFiles(["suggestion.txt"]);
    const input = await page.$('[data-home-view] input[type="file"]:not([aria-label])');
    await input.uploadFile(paths[0]);
    await page.waitForSelector(selector, { hidden: true });
    await page.waitForSelector('[aria-label="移除附件 suggestion.txt"]');
    assert.ok(await clickAria(page, "移除附件 suggestion.txt"));
    assert.deepEqual(await ids(page), first);

    assert.ok(await clickText(page, "新任务"));
    const second = await ids(page);
    assert.ok(await clickText(page, "新任务"));
    const third = await ids(page);
    assert.equal(new Set([...first, ...second, ...third]).size, 9);
    assert.ok(await clickAria(page, "启用 PPT 生成"));
    assert.equal(new Set([...ppt, ...await ids(page)]).size, 6);
    assert.ok(await clickAria(page, "取消 PPT 生成"));
    assert.ok(await clickAria(page, "启用构建工作台"));
    assert.equal(new Set([...board, ...await ids(page)]).size, 6);
    assert.ok(await clickAria(page, "取消构建工作台"));
    assert.deepEqual(await ids(page), third);
    assert.equal(mock.calls.length, 0);
  }, { isolated: true, skipSplash: true });
});

test("切换账号模式重置推荐，Google 点选通用推荐直接发送所见文案", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const demo = await ids(page);
    assert.ok(await clickText(page, "新任务"));
    await switchFixtureMode(page, false);
    assert.equal((await ids(page))[0], "delay");
    await switchFixtureMode(page, true);
    assert.deepEqual(await ids(page), demo);
    await switchFixtureMode(page, false);
    const text = await page.$eval(selector, node => node.textContent.trim());
    assert.equal(mock.calls.length, 0);
    await page.click(selector);
    await waitForCalls(mock, 1);
    await waitForText(page, `已收到：${text}`);
  }, { isolated: true, skipSplash: true, modelAutostart: false });
});
