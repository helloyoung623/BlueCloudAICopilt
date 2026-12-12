// P1-2：工作台作为独立 Artifact 的完整闭环。
// AI 创建 → 消息只存 id → 刷新后从首页重开 → 修改保存 → 历史聊天链路不受影响。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, clickText, sendMessage, startInRealMode, waitForHome, waitForIdle, waitForPause, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const DOC = {
  name: "项目管理工作台",
  purpose: "盯住项目进度与风险。",
  modules: [
    { title: "项目概览", items: ["进行中项目数"], source: "项目资料" },
    { title: "进度看板", items: [], blocks: [{ type: "table", columns: ["阶段", "任务数"], rows: [["需求", "12"]] }] },
  ],
};
const PROMPT = "帮我搭建一个项目管理工作台";

const artifactsInStorage = page => page.evaluate(() => {
  const raw = localStorage.getItem("bluecloud.artifacts.v1");
  return raw ? JSON.parse(raw).artifacts : [];
});

const panelWidth = page => page.evaluate(() => {
  const panel = document.querySelector("aside");
  return panel ? Math.round(panel.getBoundingClientRect().width) : 0;
});

async function createRound(page, mock) {
  assert.ok(await clickAria(page, "启用构建工作台"), "应能进入构建工作台模式");
  mock.hold({ summary: "正在构建项目管理工作台", title: "构建工作台" });
  assert.ok(await sendMessage(page, PROMPT));
  const session = await mock.waitForSession();
  await waitForPause(page);
  assert.equal(session.body.workbench, true);
  assert.equal(session.workbenchBuild(DOC), true);
  await page.waitForFunction(() => document.querySelectorAll("[data-workbench-module]").length === 2, { timeout: 8000 });
  return session;
}

test("Artifact 闭环：创建 → 刷新重开 → 修改保存 → 再次打开", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    // 演示模式是产品默认值且会注入演示种子，这里要先回到干净的真实模式基线。
    await startInRealMode(page);
    // 同一个 browser context 里的页面共享 localStorage，每个用例先清干净
    await page.evaluate(() => localStorage.removeItem("bluecloud.artifacts.v1"));
    const session = await createRound(page, mock);
    session.beginAnswer("<p>已按「项目管理工作台」搭好工作台。</p>");
    session.write('event: answer.end\ndata: {}\n\n');
    session.finish();
    await waitForIdle(page);

    // ① AI 生成后要有独立 Artifact，且消息卡片不再持有整份 doc
    await page.waitForFunction(() => {
      const raw = localStorage.getItem("bluecloud.artifacts.v1");
      return Boolean(raw && JSON.parse(raw).artifacts.length === 1);
    }, { timeout: 8000 });
    const created = await artifactsInStorage(page);
    assert.equal(created.length, 1);
    assert.equal(created[0].title, DOC.name);
    assert.equal(created[0].currentVersion, 1);
    assert.equal(created[0].versions[0].ops[0].version, "1.0", "Artifact 里存的是 A2UI 操作");

    // ② 单一渲染路径：只有一份 surface / 一份页面，legacy 不出现
    await page.waitForSelector("[data-generative-ui-surface]", { timeout: 8000 });
    assert.equal(await page.$$eval("[data-workbench-renderer]", nodes => nodes.length), 1);
    assert.equal(await page.$$eval("[data-generative-ui-surface]", nodes => nodes.length), 1);
    assert.equal(await page.$$eval("[data-workbench-preview]", nodes => nodes.length), 1);
    assert.equal(await page.$("[data-workbench-legacy]"), null);
    assert.equal(await page.$eval("[data-workbench-renderer]", el => el.getAttribute("data-workbench-source")), "artifact");
    await waitForText(page, "搭好工作台", 8000);

    // ③ 刷新页面：聊天消息只在内存里，但 Artifact 能从首页入口独立重开
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForHome(page);
    await page.waitForSelector("[data-home-artifact]", { timeout: 8000 });
    assert.equal(await page.$$eval("[data-home-artifact]", nodes => nodes.length), 1);
    assert.equal(await page.$eval("[data-home-artifact]", (el, name) => el.textContent.includes(name), DOC.name), true);
    await page.click("[data-home-artifact]");
    await page.waitForFunction(() => document.querySelectorAll("[data-workbench-module]").length === 2, { timeout: 8000 });
    assert.ok((await panelWidth(page)) > 0);
    assert.deepEqual(
      await page.$$eval("[data-workbench-module]", nodes => nodes.map(node => node.querySelector("span:nth-of-type(2)")?.textContent?.trim())),
      ["项目概览", "进度看板"],
      "刷新后从 Artifact 回放出的模块与生成时一致",
    );

    // ④ 修改（重命名）+ 保存；⑤ 再次刷新重开
    //    编辑 / 重命名的 UI 入口按产品要求暂时收起（标题栏与「更多」菜单回到原设计），
    //    因此这两步默认跳过；接回入口后带 WORKBENCH_EDIT_ENTRY=1 就能继续跑。
    if (process.env.WORKBENCH_EDIT_ENTRY === "1") {
    await page.waitForSelector("[data-workbench-more]", { timeout: 4000 });
    await page.evaluate(() => document.querySelector("[data-workbench-more]")?.click());
    await page.waitForSelector('[data-workbench-menu-item="rename"]', { timeout: 4000 });
    await page.evaluate(() => document.querySelector('[data-workbench-menu-item="rename"]')?.click());
    await page.waitForSelector("[data-workbench-title-input]", { timeout: 4000 });
    // puppeteer 的 type() 逐字符输入中文会乱序，用原生 setter 一次性写入受控 input
    await page.$eval("[data-workbench-title-input]", el => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(el, "销售工作台");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (document.querySelector("aside")?.innerText ?? "").includes("销售工作台"), { timeout: 8000 });
    // 面板从 0 宽度展开：等「编辑」入口出现（说明 Artifact 已就绪）再点「更多」，
    // 避免展开动画期间命中错位
    await page.waitForSelector("[data-workbench-edit-enter]", { timeout: 4000 });
    await new Promise(resolve => setTimeout(resolve, 400));
    await page.click("[data-workbench-more]");
    await page.waitForSelector('[data-workbench-more-menu] [role="menuitem"]', { timeout: 4000 });
    await page.click('[data-workbench-more-menu] [role="menuitem"]');
    await page.waitForFunction(() => {
      const raw = localStorage.getItem("bluecloud.artifacts.v1");
      return Boolean(raw && JSON.parse(raw).artifacts[0]?.currentVersion === 2);
    }, { timeout: 8000 });
    const saved = await artifactsInStorage(page);
    assert.equal(saved[0].versions.length, 2, "保存修改不能丢历史版本");
    assert.equal(saved[0].title, "销售工作台");

    // ⑤ 再次刷新重开：看到修改后的标题和内容
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForHome(page);
    await page.waitForSelector("[data-home-artifact]", { timeout: 8000 });
    assert.ok(await page.$eval("[data-home-artifact]", el => el.textContent.includes("销售工作台")));
    await page.click("[data-home-artifact]");
    await page.waitForFunction(() => (document.querySelector("aside")?.innerText ?? "").includes("销售工作台"), { timeout: 8000 });
    await page.waitForSelector("[data-generative-ui-surface]", { timeout: 8000 });
    assert.equal(await page.$("[data-workbench-legacy]"), null, "保存后的多版本 ops 仍应由 surface 回放");
    assert.equal(await page.$$eval("[data-workbench-preview]", nodes => nodes.length), 1, "重开后仍只有一份工作台");
    assert.equal(await page.$$eval("[data-generative-ui-surface]", nodes => nodes.length), 1);
    }
    assert.deepEqual(errors, [], "整条闭环不该有 JS 报错");
  });
});

test("主聊天链路不受影响：普通提问不打开工作台，也不创建 Artifact", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await page.evaluate(() => localStorage.removeItem("bluecloud.artifacts.v1"));
    mock.hold();
    assert.ok(await sendMessage(page, "帮我看下今天的日程"));
    const session = await mock.waitForSession();
    await waitForPause(page);
    session.beginAnswer("<p>今天有两场会议。</p>");
    session.finish();
    await waitForIdle(page);
    assert.equal(await panelWidth(page), 0, "普通提问不推分栏");
    assert.equal((await artifactsInStorage(page)).length, 0, "普通提问不创建 Artifact");
    await waitForText(page, "两场会议", 8000);
    assert.ok(await clickText(page, "新任务"));
    await waitForHome(page);
    assert.deepEqual(errors, []);
  });
});
