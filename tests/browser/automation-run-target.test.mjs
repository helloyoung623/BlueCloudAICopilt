// 自动化任务「高级设置」的落点字段回归：
//   不勾选「每次执行都新建任务」→ 显示「运行于」（新建一个任务 / 已有任务）；
//   勾选 → 隐藏「运行于」、显示「项目」，菜单与首页新任务输入框一致（暂无项目 / 项目 / 新建项目 / 不选择项目）。
//   时区选择框与「运行于 / 项目」一样撑满整行；Figma 9783:70644 没有「任务名称」字段。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, clickText, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { TITLE, clickMenuItem, openAutomationMore } from "./support/regression-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const labels = page => page.evaluate(() => [...document.querySelectorAll('[role="dialog"] span')]
  .map(node => node.textContent?.trim() ?? ""));

test("高级设置按执行方式切换「运行于 / 项目」及各自下拉", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    assert.ok(await clickAria(page, "新建"), "应能打开新建自动化任务弹窗");
    await waitForText(page, "新建自动化任务", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await waitForText(page, "运行于", 8000);

    // 默认不勾选：显示「运行于」，值为「新建一个任务」；Figma 没有「任务名称」字段
    let visible = await labels(page);
    assert.ok(visible.includes("运行于"), "未勾选时应显示「运行于」");
    assert.ok(visible.includes("新建一个任务"), "运行于默认值应为「新建一个任务」");
    assert.ok(!visible.includes("项目"), "未勾选时不应显示「项目」字段");
    assert.equal(await page.$('input[aria-label="任务名称"]'), null, "不应有多余的「任务名称」字段");

    // 运行于下拉：第一项固定为「新建一个任务」，其余是已有任务；面板撑满触发框、最大 360px
    await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")]
        .find(node => node.textContent?.trim() === "新建一个任务");
      button?.click();
    });
    await sleep(300);
    const runMenu = await page.evaluate(() => [...document.querySelectorAll('[role="menuitemradio"]')]
      .map(node => node.textContent?.trim() ?? ""));
    assert.ok(runMenu.includes("新建一个任务"), `运行于菜单应含「新建一个任务」，实际 ${JSON.stringify(runMenu)}`);
    const runMenuWidth = await page.evaluate(() => {
      const menu = document.querySelector('[role="menu"][aria-label="运行于"]');
      const trigger = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => (node.textContent || "").includes("新建一个任务"));
      return { menu: menu?.getBoundingClientRect().width ?? 0, trigger: trigger?.getBoundingClientRect().width ?? 0 };
    });
    assert.ok(runMenuWidth.menu > 0 && runMenuWidth.menu <= 360 && runMenuWidth.menu >= Math.min(runMenuWidth.trigger, 360) - 2,
      `运行于面板应撑满触发框且不超过 360px，实际 ${JSON.stringify(runMenuWidth)}`);
    // 面板内边距四边都是 8px（Figma DropdownMenu padding:8），上下不能比左右窄
    const runMenuInset = await page.evaluate(() => {
      const menu = document.querySelector('[role="menu"][aria-label="运行于"]');
      if (!menu) return null;
      const pad = getComputedStyle(menu).padding;
      const mr = menu.getBoundingClientRect();
      const first = menu.children[0]?.getBoundingClientRect();
      return first ? { pad, top: +(first.top - mr.top).toFixed(1), left: +(first.left - mr.left).toFixed(1) } : { pad };
    });
    assert.equal(runMenuInset?.pad, "8px", `运行于面板内边距应为 8px，实际 ${JSON.stringify(runMenuInset)}`);
    assert.ok(runMenuInset && Math.abs(runMenuInset.top - runMenuInset.left) <= 1,
      `面板第一项的上/左边距应一致，实际 ${JSON.stringify(runMenuInset)}`);
    // 没有已有任务时（菜单只有「新建一个任务」一项）不应画那根多余的分隔线
    if (runMenu.length === 1) {
      const hasDivider = await page.evaluate(() => {
        const menu = document.querySelector('[role="menu"][aria-label="运行于"]');
        return !!menu && [...menu.children].some(node => node.className?.includes?.("bg-[var(--bc-bg-gray-hover)]"));
      });
      assert.ok(!hasDivider, "只有「新建一个任务」一项时不应显示分隔线");
    }

    // 勾选「每次执行都新建任务」：字段换成「项目」，值与首页一致是「请选择」
    assert.ok(await clickText(page, "每次执行都新建任务"), "应能勾选新会话执行方式");
    await sleep(300);
    visible = await labels(page);
    assert.ok(!visible.includes("运行于"), "勾选后应隐藏「运行于」");
    assert.ok(visible.includes("项目"), "勾选后应显示「项目」");
    assert.ok(visible.includes("请选择"), "项目未选时应显示「请选择」");

    // 项目下拉与首页输入框同款：项目列表 + 新建项目
    assert.ok(await clickAria(page, "选择项目"), "应能打开项目下拉");
    await sleep(300);
    const projectMenu = await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')]
      .map(node => node.textContent?.trim() ?? ""));
    assert.ok(projectMenu.includes("新建项目"), `项目菜单应含「新建项目」，实际 ${JSON.stringify(projectMenu)}`);
    assert.ok(!projectMenu.includes("不选择项目"), "未选中项目时不应出现「不选择项目」");

    // 与首页输入框同款空态：没有任何项目时显示「暂无项目」占位，不留空白行
    const projectRows = await page.evaluate(() => [...document.querySelectorAll('[role="menuitemradio"]')]
      .map(node => node.textContent?.trim() ?? ""));
    if (projectRows.length === 0) {
      const menuText = await page.evaluate(() => {
        const menu = document.querySelector('[role="menu"][aria-label="选择项目"]');
        return menu?.textContent ?? "";
      });
      assert.ok(menuText.includes("暂无项目"), "无项目时应显示「暂无项目」占位");
    }

    // 时区选择框撑满整行：与「选择项目」触发框同宽（不是 256px 固定宽）
    const widths = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]');
      if (!dlg) return null;
      const buttons = [...dlg.querySelectorAll("button")];
      const projectBtn = buttons.find(node => node.getAttribute("aria-label") === "选择项目");
      const tzBtn = buttons.find(node => (node.textContent || "").includes("UTC+") || (node.textContent || "").includes("中国标准时间"));
      return { project: projectBtn?.getBoundingClientRect().width ?? 0, tz: tzBtn?.getBoundingClientRect().width ?? 0 };
    });
    assert.ok(widths && widths.tz > 0 && Math.abs(widths.project - widths.tz) < 2,
      `时区框应与项目框同宽（撑满），实际 ${JSON.stringify(widths)}`);

    // 时区下拉面板同样撑满触发框、最大 360px
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => (node.textContent || "").includes("UTC+") || (node.textContent || "").includes("中国标准时间"));
      btn?.click();
    });
    await sleep(300);
    const tzMenuWidth = await page.evaluate(() => {
      const menu = [...document.querySelectorAll("[data-operation-menu]")]
        .find(node => (node.textContent || "").includes("UTC+") || (node.textContent || "").includes("中国标准时间"));
      const trigger = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => (node.textContent || "").includes("UTC+") || (node.textContent || "").includes("中国标准时间"));
      return { menu: menu?.getBoundingClientRect().width ?? 0, trigger: trigger?.getBoundingClientRect().width ?? 0 };
    });
    assert.ok(tzMenuWidth.menu > 0 && tzMenuWidth.menu <= 360 && tzMenuWidth.menu >= Math.min(tzMenuWidth.trigger, 360) - 2,
      `时区面板应撑满触发框且不超过 360px，实际 ${JSON.stringify(tzMenuWidth)}`);

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("新会话执行落在所选项目，且不会多建一条用不到的落点会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const project = "自动化落点项目";
    assert.ok(await clickText(page, "项目"), "应能进入项目页");
    assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
    await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
    await page.type('input[placeholder="请输入项目名称"]', project);
    assert.ok(await clickText(page, "确定"), "应能创建项目");
    await waitForText(page, project, 8000);

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    assert.ok(await clickText(page, "新建"), "应能打开新建自动化任务弹窗");
    await page.waitForSelector('textarea[placeholder="希望我干什么？"]', { timeout: 8000 });
    await page.type('textarea[placeholder="希望我干什么？"]', `每天早上${TITLE}`);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    assert.ok(await clickText(page, "每次执行都新建任务"), "应能勾选新会话执行方式");
    assert.ok(await clickAria(page, "选择项目"), "应能打开项目下拉");
    assert.ok(await page.evaluate((name) => {
      const item = [...document.querySelectorAll('[role="menuitemradio"]')]
        .find(node => (node.textContent || "").trim() === name);
      if (!item) return false;
      item.click();
      return true;
    }, project), `应能在项目下拉里选中「${project}」`);
    assert.ok(await clickText(page, "创建"), "应能提交创建");
    await page.waitForFunction(() => !!document.querySelector("[data-automation-card]"), { timeout: 15000 });
    assert.ok(mock.calls.length >= 1, "创建走真实会话请求");

    // 默认「新建一个任务」在勾选新会话后不该再预先建会话，否则侧栏会多一条空任务。
    const sidebar = await page.evaluate(() => [...document.querySelectorAll("*")]
      .filter(node => node.children.length === 0)
      .map(node => (node.textContent || "").trim()));
    assert.ok(
      !sidebar.some(text => text.includes("（自动化）")),
      `勾选新会话后不应预建落点会话，实际侧栏=${JSON.stringify(sidebar.filter(Boolean))}`,
    );

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化列表");
    await waitForText(page, TITLE, 8000);
    assert.ok(await openAutomationMore(page, TITLE), "应能打开任务更多菜单");
    await waitForText(page, "立即执行", 8000);
    mock.hold();
    assert.ok(await clickMenuItem(page, "立即执行"), "应能立即执行任务");
    const session = await mock.waitForSession();
    assert.equal(session.body.automationRun, true, "立即执行应带 automationRun");
    await page.waitForFunction((title) => [...document.querySelectorAll("[data-sidebar-project-task]")]
      .some(node => (node.textContent || "").includes(title)), { timeout: 8000 }, TITLE);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
