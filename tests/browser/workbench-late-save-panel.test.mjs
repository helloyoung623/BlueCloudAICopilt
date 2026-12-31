import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage, sendMessage, waitForText, waitForIdle, waitForPause, clickText, clickAria, cloudTestToken, sleep } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => ({ app, browser } = fixture));
const OWNER = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const options = { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} };

async function login(page) {
  page.on("dialog", dialog => { if (dialog.type() === "beforeunload") void dialog.accept(); });
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.evaluate(({ owner, token }) => {
    localStorage.clear();
    localStorage.setItem("wb:login-session", "google:" + owner);
    localStorage.setItem("wb:demo-mode", "off");
    localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
  }, { owner: OWNER, token: cloudTestToken(OWNER) });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 15000 });
}
async function until(predicate, label) {
  for (let n = 0; n < 60 && !predicate(); n++) await sleep(100);
  assert.ok(predicate(), label);
}
const doc = title => ({ name: title, purpose: "隔离测试", modules: [{ title: "项目概览", items: ["隔离资料"], source: "项目资料" }] });
const spec = title => ({ title, root: "page", nodes: [
  { id: "page", component: "Page", slots: { children: ["section"] } },
  { id: "section", component: "Section", props: { title: "独立模块" }, slots: { children: ["list"] } },
  { id: "list", component: "FieldsBlock", props: { items: ["隔离资料"] } },
] });
const panelTitle = page => page.evaluate(() => document.querySelector("[data-workbench-more]")?.closest("aside")?.firstElementChild?.innerText ?? "");
async function waitPanel(page, title) {
  await page.waitForFunction(title => document.querySelector("[data-workbench-more]")?.closest("aside")?.firstElementChild?.innerText.includes(title), { timeout: 8000 }, title);
}
const history = mock => mock.cloudRows.get(OWNER)?.conversations ?? [];
const card = (mock, title) => history(mock).flatMap(c => c.messages).find(m => m.workbench?.name === title);
function deferPut(mock, index) {
  let release, count = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const original = mock.handleCloudWorkbenches;
  mock.handleCloudWorkbenches = async (req, res) => {
    if (req.method === "PUT" && ++count === index) await gate;
    return original(req, res);
  };
  return { release, count: () => count };
}
async function build(page, mock, title, kind) {
  await page.waitForFunction(() => !document.querySelector('button[aria-label="暂停生成"]') && !document.querySelector('button[aria-label="发送消息"] img[data-icon-source="/assets/send-loading.svg"]'));

  // 面板已经打开时输入区没有工作台开关；真实后端仍可按意图进入工作台流程。
  if (await page.$('button[aria-label="启用构建工作台"]')) assert.ok(await clickAria(page, "启用构建工作台"));
  mock.hold({ summary: "正在构建工作台", title: "工作台构建" });
  assert.ok(await sendMessage(page, "帮我搭建" + title));
  const run = await mock.waitForSession();
  await waitForPause(page);
  assert.ok(run.write('event: intent.mode\ndata: {"mode":"workbench"}\n\n'));
  assert.ok(run.workbenchBuild(doc(title), kind === "spec" ? spec(title) : undefined));
  run.beginAnswer("已搭建" + title);
  run.finish();
  await waitForText(page, "已搭建" + title);
  await waitForIdle(page);
  await waitPanel(page, title);
  await until(() => !!card(mock, title), "原消息卡片已经同步");
}
async function waitSaved(mock, title) {
  await until(() => !!card(mock, title)?.workbench?.artifactId, "消息产物已保存");
}
async function openCard(page, title) {
  await page.waitForFunction(title => [...document.querySelectorAll("[data-workbench-card]")].some(node => node.innerText.includes(title)), { timeout: 8000 }, title);
  await page.evaluate(title => [...document.querySelectorAll("[data-workbench-card]")].find(node => node.innerText.includes(title)).click(), title);
  await waitPanel(page, title);
}

for (const kind of ["doc", "spec"]) {
  test(`${kind}：旧轮晚到的云端保存只补原消息，不覆盖同会话后生成的工作台`, { timeout: 90000 }, async () => {
    await withPage(browser, app, async ({ page, mock }) => {
      await login(page);
      const delayed = deferPut(mock, 1);
      try {
        await build(page, mock, "旧工作台甲", kind);
        assert.equal(delayed.count(), 1);
        assert.equal(mock.cloudWorkbenches.size, 0);
        await build(page, mock, "新工作台乙", kind);
        await waitSaved(mock, "新工作台乙");
        assert.equal(mock.cloudWorkbenches.size, 1);
        const task = history(mock).find(c => c.messages.some(m => m.workbench?.name === "旧工作台甲"));
        assert.ok(task.messages.some(m => m.workbench?.name === "新工作台乙"), "两轮属于同会话");
        delayed.release();
        await waitSaved(mock, "旧工作台甲");
        assert.equal(mock.cloudWorkbenches.size, 2);
        const old = card(mock, "旧工作台甲"), next = card(mock, "新工作台乙");
        assert.notEqual(old.runId, next.runId);
        assert.notEqual(old.workbench.artifactId, next.workbench.artifactId);
        assert.match(await panelTitle(page), /新工作台乙/);
        assert.doesNotMatch(await panelTitle(page), /旧工作台甲/);
        // 两张历史卡片都能打开持久化产物。
        await openCard(page, "旧工作台甲");
        await openCard(page, "新工作台乙");
      } finally { delayed.release(); }
    }, options);
  });
}
test("当前轮晚保存仍绑定原产物；手动打开另一产物后不被旧保存抢占", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await login(page);
    const delayed = deferPut(mock, 1);
    try {
      await build(page, mock, "当前待保存", "spec");
      delayed.release();
      await waitSaved(mock, "当前待保存");
      assert.match(await panelTitle(page), /当前待保存/);
      // 从当前面板编辑信息：若没绑定真实 artifactId，则云端产物标题不会更新。
      await page.click("[data-workbench-more]");
      assert.ok(await clickText(page, "编辑信息"));
      await page.waitForSelector('[aria-label="工作台名称"]');
      await page.$eval('[aria-label="工作台名称"]', (input) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "当前已绑定");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.click('form button[type="submit"]');
      await until(() => [...mock.cloudWorkbenches.values()].some(row => row.payload.title === "当前已绑定"), "面板已绑定实际云端产物");
      await waitPanel(page, "当前已绑定");
      await page.waitForSelector('[aria-label="工作台名称"]', { hidden: true, timeout: 8000 });
      await sleep(800);

      const second = deferPut(mock, 1);
      try {
        await build(page, mock, "另一个待保存", "spec");
        await openCard(page, "当前已绑定");
        second.release();
        await waitSaved(mock, "另一个待保存");
        assert.match(await panelTitle(page), /当前已绑定/);
        assert.doesNotMatch(await panelTitle(page), /另一个待保存/);
      } finally { second.release(); }
    } finally { delayed.release(); }
  }, options);
});
test("关闭面板或切换会话后晚保存：原卡片仍持久化，当前页面不重新打开旧面板", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await login(page);
    const delayed = deferPut(mock, 1);
    try {
      await build(page, mock, "关闭后待保存", "doc");
      await page.click('aside button[aria-label="关闭"]');
      await page.waitForFunction(() => !document.querySelector("[data-workbench-more]"));
      delayed.release();
      await waitSaved(mock, "关闭后待保存");
      assert.equal(await panelTitle(page), "");

      const second = deferPut(mock, 1);
      try {
        await build(page, mock, "切换后待保存", "spec");
        assert.ok(await clickText(page, "新任务"));
        await page.waitForSelector('textarea[placeholder="描述任务"]');
        await page.waitForFunction(() => !document.querySelector("[data-workbench-more]"));
        second.release();
        await waitSaved(mock, "切换后待保存");
        assert.equal(await panelTitle(page), "");
        assert.equal(await page.$("[data-workbench-card]"), null);
      } finally { second.release(); }
    } finally { delayed.release(); }
  }, options);
});
