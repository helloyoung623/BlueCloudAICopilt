import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickAria, sleep, typeVisible, withPage } from "./harness.mjs";
import { MOBILE_VIEWPORT, requirementState, setupNarrowWindowWithWideSidebar, openRequirementPanel, realClickButton, optionBorderColor, waitChatSettled, assertInsideChat } from "./support/sidebar-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("侧栏拖宽、窗口 1024 时，PPT 需求确认弹层整体落在对话区内，宽度随对话区收缩", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    const state = await requirementState(page);
    assertInsideChat(state, "侧栏 480");

    // 对话区 = 1024 - 480 = 544；弹层宽度应等于对话区宽度减两侧留白（32），而不是撑满 800
    assert.equal(state.chat.left, 480, "对话区左边缘应贴着侧栏右边");
    assert.equal(state.chat.right, 1024, "对话区右边缘应是窗口右边缘");
    assert.equal(state.panel.width, state.chat.width - 32, "弹层宽度应随对话区收缩");
    assert.ok(state.panel.width < 800, "对话区变窄后弹层不应还占 800");
  }, { fastPptTimers: true });
});

test("侧栏收起后，PPT 需求确认弹层回到对话区中央且不越界", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    // 收起左侧导航：对话区变成整个窗口
    await page.click('[aria-label="收起侧边栏"]');
    await waitChatSettled(page);

    const state = await requirementState(page);
    assertInsideChat(state, "侧栏收起");
    assert.equal(state.chat.left, 0, "侧栏收起后对话区应从窗口最左边开始");
    assert.equal(state.panel.width, 800, "对话区够宽时弹层回到 800");
    const panelCenter = Math.round((state.panel.left + state.panel.right) / 2);
    const chatCenter = Math.round((state.chat.left + state.chat.right) / 2);
    assert.equal(panelCenter, chatCenter, "弹层应居中在对话区里");
  }, { fastPptTimers: true });
});

test("PPT 需求确认弹层：底栏不再有模式下拉框，四组选项宽度一致", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    const detail = await page.evaluate(() => {
      const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes("确认制作需求"));
      const labels = ["视觉风格", "演示场景（可多选）", "受众对象（可多选）", "页数"];
      const groups = labels.map((label) => {
        const labelEl = [...panel.querySelectorAll("span")].find((s) => s.textContent.trim() === label);
        const grid = labelEl.parentElement.querySelector(".grid");
        return {
          label,
          columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
          widths: [...grid.children].map((c) => Math.round(c.getBoundingClientRect().width)),
        };
      });
      return {
        groups,
        // 底栏（下边框上方那一行）里还有没有下拉按钮
        footerHasMenu: [...panel.querySelectorAll('[aria-haspopup="menu"]')].length > 0,
        footerText: panel.innerText,
      };
    });

    assert.equal(detail.footerHasMenu, false, "弹层里不应再有下拉按钮");
    assert.ok(!detail.footerText.includes("PowerPoint"), "底栏不应再出现 PPT 模式选项");

    // 四组选项用同一套栅格 → 每个选项框宽度一致（不能一排三个一排两个）
    const widths = detail.groups.flatMap((g) => g.widths);
    assert.ok(widths.length >= 12, "应能取到四组选项的宽度");
    assert.equal(new Set(widths).size, 1, `四组选项宽度应一致，实际是 ${JSON.stringify(detail.groups)}`);
    const columns = new Set(detail.groups.map((g) => g.columns));
    assert.equal(columns.size, 1, `四组选项列数应一致，实际是 ${JSON.stringify(detail.groups.map((g) => g.columns))}`);
  }, { fastPptTimers: true });
});

test("侧栏拖宽、窗口 1024 时，PPT 需求确认弹层的关闭按钮能真正关掉弹层", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    await page.click('[aria-label="关闭需求确认"]');
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });
    assert.equal(await requirementState(page), null, "点关闭后弹层应消失");
  }, { fastPptTimers: true });
});

test("侧栏拖宽、窗口 1024 时，PPT 需求确认弹层的确认按钮能真正推进流程", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    const state = await requirementState(page);
    assert.ok(state?.confirm, "弹层里应有确认按钮");
    // 真实点击（鼠标事件），不是脚本调 .click()
    await realClickButton(page, "确认制作需求", "确认");
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });
    assert.equal(await requirementState(page), null, "点确认后需求确认弹层应消失");
  }, { fastPptTimers: true });
});

test("375px 移动端：PPT 需求确认弹层落在对话区内，内容与控件可操作", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.setViewport({ ...MOBILE_VIEWPORT, deviceScaleFactor: 1 });
    await sleep(500);

    // 移动端是抽屉式导航，对话区占满窗口；宽窄两份输入框只给可见的那份输入
    assert.ok(await typeVisible(page, CHAT_TEXTAREA, "帮我生成一份PPT"), "应能在移动端输入内容");
    assert.ok(await clickAria(page, "发送消息"), "应有发送按钮");
    await page.waitForFunction(() => document.body.innerText.includes("确认制作需求"), { timeout: 45000 });
    await sleep(600);

    const state = await requirementState(page);
    assertInsideChat(state, "375 移动端");
    assert.equal(state.chat.left, 0, "移动端对话区应从窗口最左边开始");
    assert.equal(state.chat.right, MOBILE_VIEWPORT.width, "移动端对话区应到窗口右边缘");
    assert.equal(state.panel.width, MOBILE_VIEWPORT.width - 32, "弹层宽度应为窗口宽减两侧留白");
    assert.equal(state.sidebar, null, "移动端导航是抽屉，不占对话区宽度");

    // 内容可读：各组选项的文字都完整落在自己的框里
    const clipped = await page.evaluate(() => {
      const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes("确认制作需求"));
      const labels = ["科技现代", "商务风", "XXX", "商业路演", "内部汇报", "投资人", "管理层", "客户", "团队成员", "5～8页", "8～12页", "12～18页"];
      const bad = [];
      for (const label of labels) {
        const span = [...panel.querySelectorAll("span")].find((s) => s.textContent.trim() === label);
        if (!span) { bad.push(`${label}(找不到)`); continue; }
        const item = span.closest("div.relative");
        const ir = item.getBoundingClientRect();
        const sr = span.getBoundingClientRect();
        if (ir.width <= 0 || ir.height <= 0) bad.push(`${label}(框不可见)`);
        else if (sr.right > ir.right + 1 || sr.left < ir.left - 1) bad.push(`${label}(文字超出框)`);
      }
      return bad;
    });
    assert.deepEqual(clipped, [], "移动端各选项文字应完整落在自己的框内");

    // 内容可操作：真实点一个「演示场景」选项，它应变成选中态（蓝色边框）
    const before = await optionBorderColor(page, "确认制作需求", "内部汇报");
    assert.notEqual(before, "rgb(30, 99, 245)", "点之前「内部汇报」不应是选中态");
    const point = await page.evaluate(() => {
      const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes("确认制作需求"));
      const span = [...panel.querySelectorAll("span")].find((s) => s.textContent.trim() === "内部汇报");
      const r = span.closest("div.relative").getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(point.x, point.y);
    await sleep(200);
    assert.equal(
      await optionBorderColor(page, "确认制作需求", "内部汇报"),
      "rgb(30, 99, 245)",
      "真实点击后「内部汇报」应变成选中态",
    );

    // 控件可操作：真实点关闭按钮，弹层应消失
    await page.click('[aria-label="关闭需求确认"]');
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });
    assert.equal(await requirementState(page), null, "点关闭后弹层应消失");
  }, { fastPptTimers: true });
});
