// 置顶项目展开回归：
// 1) 任务置顶后从项目里移走（和原来一样），项目行（普通/置顶）都显示关闭态图标；
// 2) 项目里还有未置顶任务时，置顶项目仍可像普通项目一样展开/收起。
// 运行：pnpm test:browser（harness 提供本地 Chrome + 生产构建 + SSE mock）
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, clickText, sendMessage, sleep, startInRealMode, waitForIdle, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const PROJECT = "置顶展开项目";
const OTHER_PROJECT = "留在项目分组";
const TASK = "置顶展开验证任务";

async function createProject(page, name) {
  assert.ok(await clickText(page, "项目"), "应能进入项目页");
  assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
  await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
  await page.type('input[placeholder="请输入项目名称"]', name);
  assert.ok(await clickText(page, "确定"), "应能创建项目");
  await waitForText(page, name, 8000);
}

async function hoverSidebarRow(page, text) {
  const row = await page.evaluateHandle(needle => {
    const leaf = [...document.querySelectorAll("*")].find(
      node => node.children.length === 0 && (node.textContent || "").trim() === needle,
    );
    return (leaf?.closest('[role="button"]') || leaf) ?? null;
  }, text);
  assert.ok(row.asElement(), `应能在侧栏定位「${text}」`);
  await row.asElement().hover();
  await sleep(200);
}

async function projectRow(page, name) {
  const handle = await page.evaluateHandle(needle => {
    const rows = [...document.querySelectorAll('[role="button"][aria-expanded]')];
    return rows.find(row => {
      const span = row.querySelector("span");
      return span && (span.textContent || "").trim() === needle;
    }) ?? null;
  }, name);
  assert.ok(handle.asElement(), `应能定位项目行「${name}」`);
  return handle.asElement();
}

async function folderIcon(row) {
  return row.$eval("img", node => (node.getAttribute("data-icon-source")??node.getAttribute("src")));
}

async function waitClosed(row) {
  await row.evaluate(node => {
    if (node.getAttribute("aria-expanded") !== "false") {
      throw new Error(`期望关闭态，实际 aria-expanded=${node.getAttribute("aria-expanded")}`);
    }
    const src = (node.querySelector("img")?.getAttribute("data-icon-source")??node.querySelector("img")?.getAttribute("src")) || "";
    if (!src.endsWith("/6bcaa.svg")) throw new Error(`期望关闭图标，实际 ${src}`);
  });
}

async function waitOpen(row) {
  await row.evaluate(node => {
    if (node.getAttribute("aria-expanded") !== "true") {
      throw new Error(`期望展开态，实际 aria-expanded=${node.getAttribute("aria-expanded")}`);
    }
    const src = (node.querySelector("img")?.getAttribute("data-icon-source")??node.querySelector("img")?.getAttribute("src")) || "";
    if (!src.endsWith("/bf868.svg")) throw new Error(`期望展开图标，实际 ${src}`);
  });
}

test("任务全置顶后项目行显示关闭态，取消置顶后仍可正常展开", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    // 演示模式是产品默认值且会注入演示种子，这里要先回到干净的真实模式基线。
    await startInRealMode(page);
    // 建两个项目：一个稍后置顶，一个留在下方「项目」分组，保证分组标题仍渲染
    await createProject(page, PROJECT);
    await createProject(page, OTHER_PROJECT);

    await hoverSidebarRow(page, PROJECT);
    assert.ok(await clickAria(page, `在${PROJECT}中新建任务`), "应能在项目内新建任务");
    assert.ok(await sendMessage(page, TASK), "应能发送任务首条消息");
    await waitForText(page, `已收到：${TASK}`, 10000);
    await waitForIdle(page);

    // 普通项目：任务置顶后从项目展开列表移除，项目行显示关闭态
    await page.hover('[data-sidebar-project-task]');
    assert.ok(await clickAria(page, "任务更多操作"), "应能打开任务菜单");
    assert.ok(await clickText(page, "置顶此对话"), "应能置顶任务");
    await page.waitForSelector("[data-sidebar-pinned-task]", { timeout: 8000 });
    const normalRow = await projectRow(page, PROJECT);
    await page.mouse.move(1000, 300);
    await waitClosed(normalRow);
    assert.match(await folderIcon(normalRow), /6bcaa\.svg$/, "普通项目任务全置顶后须显示关闭图标");
    assert.equal(await page.$("[data-sidebar-project-task]"), null, "置顶任务不应留在项目展开列表");

    // 再把项目移到置顶区：任务仍是置顶态，置顶项目行也必须是关闭态
    await hoverSidebarRow(page, PROJECT);
    assert.ok(await clickAria(page, "项目更多操作"), "应能打开项目菜单");
    assert.ok(await clickText(page, "置顶此项目"), "应能置顶项目");
    await page.waitForSelector("[data-sidebar-pinned-project]", { timeout: 8000 });
    const pinnedRow = await projectRow(page, PROJECT);
    await page.mouse.move(1000, 300);
    await waitClosed(pinnedRow);
    assert.equal(await page.$("[data-sidebar-pinned-project-task]"), null, "置顶项目不应展开出置顶任务");
    assert.equal(await page.$('[aria-label="折叠所有项目"]'), null, "没有展开的项目时不应出现折叠入口");

    // 取消任务置顶：任务回到项目，置顶项目重新可展开，图标随状态切换
    await page.hover('[data-sidebar-pinned-task]');
    assert.ok(await clickAria(page, "任务更多操作"), "应能打开置顶任务菜单");
    assert.ok(await clickText(page, "取消置顶"), "应能取消任务置顶");
    await page.waitForSelector("[data-sidebar-pinned-project-task]", { timeout: 8000 });
    await page.mouse.move(1000, 300);
    await waitOpen(pinnedRow);

    await pinnedRow.click();
    await page.waitForFunction(
      () => document.querySelector("[data-sidebar-pinned-project]")?.getAttribute("aria-expanded") === "false",
      { timeout: 8000 },
    );
    await page.mouse.move(1000, 300);
    assert.match(await folderIcon(pinnedRow), /6bcaa\.svg$/, "收起时须显示关闭图标");

    await pinnedRow.click();
    await page.waitForSelector("[data-sidebar-pinned-project-task]", { timeout: 8000 });
    await page.mouse.move(1000, 300);
    assert.match(await folderIcon(pinnedRow), /bf868\.svg$/, "再展开时须恢复展开图标");

    assert.equal(await page.$('[aria-label="折叠所有项目"]'), null, "只有置顶区展开时不显示项目分组折叠按钮");
    await hoverSidebarRow(page, OTHER_PROJECT);
    assert.ok(await clickAria(page, `在${OTHER_PROJECT}中新建任务`));
    assert.ok(await sendMessage(page, "普通项目折叠验证任务"));
    await waitForText(page, "已收到：普通项目折叠验证任务", 10000);
    await waitForIdle(page);
    const otherRow = await projectRow(page, OTHER_PROJECT);
    await page.mouse.move(1000, 300);
    await waitOpen(otherRow);
    assert.ok(await clickAria(page, "折叠所有项目"));
    await page.mouse.move(1000, 300);
    await waitClosed(otherRow);
    await page.mouse.move(1000, 300);
    await waitOpen(pinnedRow);
    assert.ok(await page.$("[data-sidebar-pinned-project-task]"), "普通区折叠不能影响置顶区任务");
    assert.equal(await page.$('[aria-label="折叠所有项目"]'), null);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
