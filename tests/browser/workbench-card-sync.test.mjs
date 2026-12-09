// 回归：工作台「编辑信息」改名 / 换图标后，回答下方的消息卡片必须同步。
//
// 曾出过的两个坑：
// ① spec 路径（无 Artifact）改名时 App 只改面板内存，消息卡片名字不动；
// ② specWorkbenchKey 把 title 算进哈希，改名后面板 key 漂移，之后再改的图标写到新 key，
//    卡片（旧 key）永远同步不到。
// 这里走真实 UI：面板「更多 → 编辑信息」改名字 + 换图标 → 断言卡片名字与图标 img src。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, clickText, sendMessage, waitForPause, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const SPEC = {
  title: "项目管理台",
  purpose: "监控项目进度、团队协作",
  intent: "首屏看进度与风险。",
  root: "root",
  nodes: [
    { id: "root", component: "Page", props: { density: "normal" }, slots: { children: ["s1"] } },
    { id: "s1", component: "Section", props: { title: "项目概览" }, slots: { children: ["m1"] } },
    { id: "m1", component: "MetricRow", props: { items: [{ name: "进行中", value: "12" }] } },
  ],
};

const cardInfo = page => page.evaluate(() => {
  const card = document.querySelector("[data-workbench-card]");
  if (!card) return null;
  return {
    name: card.querySelector("[data-workbench-card-name]")?.textContent?.trim()
      ?? card.innerText.split("\n")[0]?.trim(),
    icon: card.querySelector("img")?.getAttribute("src"),
  };
});

/** 输入框原生 setter 写值（puppeteer 逐字输入中文会乱序） */
const setValue = (page, selector, value) => page.$eval(selector, (el, next) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, value);

test("编辑信息：改名 + 换图标后消息卡片同步", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    assert.ok(await clickAria(page, "启用构建工作台"), "应能进入构建工作台模式");
    mock.hold({ summary: "正在编排工作台页面", title: "工作台构建" });
    assert.ok(await sendMessage(page, "帮我搭建一个项目管理工作台"));
    const session = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(session.workbenchBuild({ name: SPEC.title, purpose: SPEC.purpose, modules: [] }, SPEC), true, "应能模拟带 spec 的 workbench.build");
    // 卡片挂在 AI 回答消息上，且要等正文打完（textDone）才渲染
    session.beginAnswer("已按「项目管理工作台」生成页面。");
    session.finish();
    await page.waitForSelector("[data-workbench-card]", { timeout: 8000 });

    const before = await cardInfo(page);
    assert.equal(before.name, "项目管理台", "卡片初始名字来自 spec.title");
    assert.match(before.icon ?? "", /workbench-icon-app\.svg/, "卡片初始图标是默认应用图标");

    // 面板「更多 → 编辑信息」：改名为「项目工作台啊啊啊啊啊」+ 换成「文档」图标
    await page.waitForSelector("[data-workbench-more]", { timeout: 8000 });
    await page.click("[data-workbench-more]");
    await clickText(page, "编辑信息");
    await page.waitForSelector("[aria-label='工作台名称']", { timeout: 4000 });
    await setValue(page, "[aria-label='工作台名称']", "项目工作台啊啊啊啊啊");
    await page.click("[aria-label='选择图标']");
    await page.click("[aria-label='文档']");
    await page.click("form button[type='submit']");

    // 卡片名字与图标都要跟上
    await page.waitForFunction(() => {
      const card = document.querySelector("[data-workbench-card]");
      return card && card.innerText.includes("项目工作台啊啊啊啊啊");
    }, { timeout: 4000 });
    const after = await cardInfo(page);
    assert.equal(after.name, "项目工作台啊啊啊啊啊", "卡片名字应同步改名");
    assert.match(after.icon ?? "", /workbench-icon-book\.svg/, "卡片图标应同步换成「文档」");

    assert.deepEqual(mock.errors, [], "不该有 JS 报错");
  });
});
