// P2-0：工作台基础编辑能力。
// 覆盖：进入编辑 → 改标题/指标/表格单元格 → 保存生成新版本 → 刷新重开仍是新内容；
//       撤销丢弃草稿；未保存时关闭要二次确认，且不写库。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, sendMessage, waitForHome, waitForIdle, waitForPause, withPage } from "./harness.mjs";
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
    { title: "行情", items: [], metrics: [{ label: "上证指数", value: "3320.42" }] },
  ],
};
const PROMPT = "帮我搭建一个项目管理工作台";

const artifactsInStorage = page => page.evaluate(() => {
  const raw = localStorage.getItem("bluecloud.artifacts.v1");
  return raw ? JSON.parse(raw).artifacts : [];
});

/** 受控输入：puppeteer 逐字输入中文会乱序，这里用原生 setter 一次性写入。 */
const setValue = (page, selector, value) => page.$eval(selector, (el, next) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, value);

const asideText = page => page.$eval("aside", el => el.innerText);

const waitForEditState = (page, state) => page.waitForFunction(
  next => document.querySelector("[data-workbench-edit-state]")?.getAttribute("data-workbench-edit-state") === next,
  { timeout: 8000 },
  state,
);

/** 编辑入口在「更多」菜单里（标题栏只保留原设计的「更多」「关闭」）。 */
async function enterEditing(page) {
  await page.waitForSelector("[data-workbench-more]", { timeout: 8000 });
  await page.click("[data-workbench-more]");
  await page.waitForSelector("[data-workbench-edit-enter]", { timeout: 4000 });
  await page.click("[data-workbench-edit-enter]");
  await page.waitForSelector("[data-workbench-editor]", { timeout: 4000 });
}

async function createRound(page, mock) {
  assert.ok(await clickAria(page, "启用构建工作台"), "应能进入构建工作台模式");
  mock.hold({ summary: "正在构建项目管理工作台", title: "构建工作台" });
  assert.ok(await sendMessage(page, PROMPT));
  const session = await mock.waitForSession();
  await waitForPause(page);
  assert.equal(session.workbenchBuild(DOC), true);
  await page.waitForFunction(() => document.querySelectorAll("[data-workbench-module]").length === 3, { timeout: 8000 });
  return session;
}

/**
 * 编辑的 UI 入口按产品要求暂时收起（标题栏与「更多」菜单回到原设计），
 * 因此整条用例默认跳过；接回入口后带 WORKBENCH_EDIT_ENTRY=1 就能继续跑。
 * 已保存/版本追加/脏检查这些不看 UI 的逻辑仍由 src/app/workbench/*.test.mjs 覆盖。
 */
const editTest = process.env.WORKBENCH_EDIT_ENTRY === "1" ? test : test.skip;

editTest("P2-0 编辑 → 保存新版本 → 刷新重开；撤销与关闭确认不写库", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await page.evaluate(() => localStorage.removeItem("bluecloud.artifacts.v1"));
    const session = await createRound(page, mock);
    session.beginAnswer("<p>已按「项目管理工作台」搭好工作台。</p>");
    session.write('event: answer.end\ndata: {}\n\n');
    session.finish();
    await waitForIdle(page);
    await page.waitForSelector("[data-generative-ui-surface]", { timeout: 8000 });

    // ① 进入编辑：只画编辑层，不再叠一份 surface
    await enterEditing(page);
    assert.equal(await page.$("[data-generative-ui-surface]"), null, "编辑态不叠 surface，避免两套 DOM 抢同一份内容");
    assert.equal(await page.$$eval("[data-workbench-preview]", nodes => nodes.length), 1, "编辑态也只有一份工作台");
    await waitForEditState(page, "saved");

    // ② 改标题 / 指标 / 表格单元格：状态从已保存变成有未保存修改
    await setValue(page, "[data-workbench-edit-title]", "销售工作台");
    await setValue(page, '[data-workbench-edit-module-title="0"]', "销售概览");
    await setValue(page, '[data-workbench-edit-metric-value="0"]', "3400.00");
    await setValue(page, '[data-workbench-edit-cell="0-1"]', "20");
    await waitForEditState(page, "dirty");
    assert.equal(await page.$eval("[data-workbench-edit-save]", el => el.disabled), false, "有改动时保存按钮可用");

    // ③ 保存 → 生成 v2，历史版本保留，回到 surface
    await page.click("[data-workbench-edit-save]");
    await page.waitForFunction(() => {
      const raw = localStorage.getItem("bluecloud.artifacts.v1");
      return Boolean(raw && JSON.parse(raw).artifacts[0]?.currentVersion === 2);
    }, { timeout: 8000 });
    await page.waitForSelector("[data-generative-ui-surface]", { timeout: 8000 });
    assert.equal(await page.$("[data-workbench-editor]"), null, "保存成功后退回只读渲染");
    // surface 是异步 ingest 的，等新内容真的画上去再断言
    await page.waitForFunction(() => (document.querySelector("aside")?.innerText ?? "").includes("销售概览"), { timeout: 8000 });
    const saved = await artifactsInStorage(page);
    assert.equal(saved[0].versions.length, 2, "保存不能丢历史版本");
    assert.equal(saved[0].title, "销售工作台", "编辑态改的标题要写回 Artifact");
    const savedText = await asideText(page);
    assert.ok(savedText.includes("销售概览"), "保存后立刻看到新的模块标题");
    assert.ok(savedText.includes("3400.00"), "指标数值已更新");
    assert.ok(savedText.includes("20"), "表格单元格已更新");

    // ④ 刷新重开：恢复的是最后一次保存的内容
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForHome(page);
    await page.waitForSelector("[data-home-artifact]", { timeout: 8000 });
    assert.ok(await page.$eval("[data-home-artifact]", el => el.textContent.includes("销售工作台")));
    assert.ok(await page.$eval("[data-home-artifact]", el => el.textContent.includes("v2")), "首页入口显示当前版本");
    await page.click("[data-home-artifact]");
    await page.waitForSelector("[data-generative-ui-surface]", { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector("aside")?.innerText ?? "").includes("3400.00"), { timeout: 8000 });
    const reopened = await asideText(page);
    assert.ok(reopened.includes("销售概览"), "刷新后仍是编辑后的模块标题");
    assert.ok(reopened.includes("3400.00"), "刷新后仍是编辑后的指标");
    assert.ok(reopened.includes("20"), "刷新后仍是编辑后的单元格");

    // ⑤ 撤销：改了不保存，直接回到已保存内容，版本不变
    await enterEditing(page);
    await setValue(page, '[data-workbench-edit-module-title="0"]', "临时改名");
    await waitForEditState(page, "dirty");
    await page.click("[data-workbench-edit-cancel]");
    await page.waitForSelector("[data-generative-ui-surface]", { timeout: 8000 });
    const afterCancel = await asideText(page);
    assert.ok(afterCancel.includes("销售概览"));
    assert.equal(afterCancel.includes("临时改名"), false, "撤销要丢掉草稿");
    assert.equal((await artifactsInStorage(page))[0].currentVersion, 2, "撤销不产生版本");

    // ⑥ 未保存时关闭：先确认；继续编辑 / 放弃并关闭都不写库
    await page.evaluate(() => document.querySelector("[data-workbench-edit-enter]")?.click());
    await page.waitForSelector("[data-workbench-editor]", { timeout: 4000 });
    await setValue(page, '[data-workbench-edit-module-title="0"]', "又要改名");
    await waitForEditState(page, "dirty");
    await page.click('aside [aria-label="关闭"]');
    await page.waitForSelector("[data-workbench-close-confirm]", { timeout: 4000 });
    await page.click("[data-workbench-close-resume]");
    assert.ok(await page.$("[data-workbench-editor]"), "「继续编辑」要留在编辑态");
    await page.click('aside [aria-label="关闭"]');
    await page.waitForSelector("[data-workbench-close-confirm]", { timeout: 4000 });
    await page.click("[data-workbench-close-discard]");
    await page.waitForFunction(() => !document.querySelector("aside"), { timeout: 8000 });
    const afterDiscard = await artifactsInStorage(page);
    assert.equal(afterDiscard[0].currentVersion, 2, "放弃修改不能写库");
    assert.equal(afterDiscard[0].title, "销售工作台");

    assert.deepEqual(errors, [], "编辑闭环不该有 JS 报错");
  });
});
