import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, hasVisibleActions, hasVisibleButton, sendMessage, sleep, waitForIdle, waitForPause, waitForText, waitForActions, withPage } from "./harness.mjs";
import { TITLE, LATE_CHUNK, AUTOMATION_BODY, createAutomation, openAutomationCardPage, openAutomationMore, clickMenuItem, startAutomationCreation } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("停止自动化创建：清掉不会兑现的卡片等待，正文保留、操作项恢复", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await startAutomationCreation(page, mock);

    // 创建过程中先收到一部分正文
    assert.equal(session.beginAnswer(AUTOMATION_BODY), true, "应能显式开始正文");
    await waitForText(page, AUTOMATION_BODY, 10000);
    // 卡片还没到：回答此刻在等卡片，操作项先不出现
    assert.ok(!(await hasVisibleActions(page)), "卡片还没到时操作项应先压住");

    // 用户在这一轮里点了暂停
    assert.ok(await clickAria(page, "暂停生成"), "创建过程中应能暂停");
    assert.equal(await session.waitForClientClose(10000), true, "暂停后服务端应看到连接关闭");
    assert.equal(session.delta(LATE_CHUNK), false, "连接已关闭，不应再写入");

    await waitForIdle(page);
    await waitForActions(page);
    const chat = await chatText(page);
    assert.ok(chat.includes(AUTOMATION_BODY), "暂停前已收到的正文要保留");
    assert.ok(!chat.includes(LATE_CHUNK), "暂停后不应再有内容追加");
    assert.ok(!chat.includes("任务已完成"), "被中断的这一轮不能显示「任务已完成」");
    // 没建出来的任务不能伪造成功：这一轮只收到了正文，没有工具创建任务。
    assert.equal(
      await page.$$eval("[data-automation-card]", (cards) => cards.length),
      0,
      "没建出来的自动化任务不应出现卡片",
    );
    // 操作项恢复：不能永远停在「等卡片」状态。
    assert.ok(await hasVisibleActions(page), "回答下方的操作项应恢复");
    assert.ok(await hasVisibleButton(page, "发送消息"), "暂停后发送按钮应恢复");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("停止自动化创建（任务已建出、正文还没开始）：任务与卡片都保留", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, "建一个整理本周竞品动态的任务"));
    const session = await mock.waitForSession();
    await waitForPause(page);

    // 模型真的调了 create_automation 并建出任务，但正文还没开始
    assert.equal(session.createAutomationTask(), true, "应能模拟工具创建成功");
    await waitForText(page, "创建自动化任务", 10000);
    await sleep(400);

    assert.ok(await clickAria(page, "暂停生成"), "创建过程中应能暂停");
    assert.equal(await session.waitForClientClose(10000), true, "暂停后服务端应看到连接关闭");
    await waitForIdle(page);

    // 会话卡片要保留：任务是真的建出来了
    await page.waitForFunction(() => !!document.querySelector("[data-automation-card]"), { timeout: 8000 });
    const card = await page.$eval("[data-automation-card]", (el) => ({
      status: el.dataset.automationStatus,
      title: el.querySelector(".ac-title")?.textContent?.trim() ?? "",
    }));
    assert.ok(
      card.title.includes("整理本周竞品动态"),
      `会话卡片标题应来自建出来的任务，实际=${card.title}`,
    );
    assert.equal(card.status, "已启用", "建出来的任务仍是启用状态");
    // 没有正文就不该出现占位回答：不伪造正文，也不伪造任务成功。
    const chat = await chatText(page);
    assert.ok(!chat.includes("（模型未返回内容）"), "没有正文就不该出现占位回答");
    assert.ok(!chat.includes("任务已完成"), "被中断的这一轮不能显示「任务已完成」");

    // 任务列表里也保留
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "整理本周竞品动态", 8000);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("自动化卡片状态同步：卡片暂停后列表同步为已暂停", { timeout: 90000 }, async () => {  await withPage(browser, app, async ({ page, mock, errors }) => {
    await createAutomation(page, mock);
    const card = await page.$eval("[data-automation-card]", (el) => ({
      status: el.dataset.automationStatus,
      title: el.querySelector(".ac-title")?.textContent?.trim() ?? "",
    }));
    assert.equal(card.status, "已启用", "创建后卡片应为已启用");
    assert.ok(card.title.includes(TITLE), "卡片标题应来自弹窗内容");

    const pausedFromCard = await page.evaluate(() => {
      const button = [...document.querySelectorAll("[data-automation-card] button")].find((b) =>
        (b.getAttribute("aria-label") || "").startsWith("暂停"),
      );
      if (!button) return false;
      button.click();
      return true;
    });
    assert.ok(pausedFromCard, "会话内卡片应提供暂停操作");
    await page.waitForFunction(
      () => document.querySelector("[data-automation-card]")?.dataset.automationStatus === "已暂停",
      { timeout: 8000 },
    );
    assert.match(await page.$eval("[data-automation-card] .ac-sub", (el) => el.textContent || ""), /已暂停/);

    await openAutomationCardPage(page);
    assert.ok(await clickText(page, "已暂停"), "应能切到已暂停 Tab");
    await waitForText(page, TITLE, 8000);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("自动化删除状态同步：列表删除后会话卡片变为已删除", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await createAutomation(page, mock);
    await openAutomationCardPage(page);

    const openedMore = await page.evaluate((title) => {
      const button = [...document.querySelectorAll("button")].find((b) => {
        const aria = b.getAttribute("aria-label") || "";
        return aria.includes("更多操作") && aria.includes(title);
      });
      if (!button) return false;
      button.click();
      return true;
    }, TITLE);
    assert.ok(openedMore, "列表卡片应提供「更多操作」菜单");
    assert.ok(await clickText(page, "删除"), "菜单中应有删除项");
    await waitForText(page, "确定删除？", 8000);
    assert.ok(await clickText(page, "确定"), "应能确认删除");
    // 侧栏会话行仍保留标题，所以只断言自动化列表里的任务卡片消失。
    await page.waitForFunction(
      (title) =>
        ![...document.querySelectorAll('div[role="button"][aria-pressed]')].some((card) =>
          (card.textContent || "").includes(title),
        ),
      { timeout: 8000 },
      TITLE,
    );

    assert.ok(await clickSidebarTask(page, TITLE), "删除后应能回到创建任务的会话");
    await page.waitForFunction(
      () => document.querySelector("[data-automation-card]")?.dataset.automationStatus === "已删除",
      { timeout: 8000 },
    );
    const deleted = await page.$eval("[data-automation-card]", (el) => ({
      disabled: el.getAttribute("aria-disabled"),
      subtitle: el.querySelector(".ac-sub")?.textContent ?? "",
      buttons: el.querySelectorAll("button").length,
    }));
    assert.equal(deleted.disabled, "true", "已删除卡片不可点击");
    assert.match(deleted.subtitle, /已删除/, "副标题应说明已删除");
    assert.equal(deleted.buttons, 0, "已删除卡片不应再给操作按钮");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("立即执行：请求带 automationRun 且写回创建任务的那条会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await createAutomation(page, mock);
    await clickText(page, "自动化任务");
    await waitForText(page, TITLE, 8000);
    assert.ok(await openAutomationMore(page, TITLE), "应能打开任务更多菜单");
    await waitForText(page, "立即执行", 8000);

    mock.hold();
    assert.ok(await clickMenuItem(page, "立即执行"), "应能触发立即执行");
    const session = await mock.waitForSession();
    // 「立即执行」必须真实走模型：带 automationRun 标志，不是本地 mock 流。
    assert.equal(mock.calls.length, 2, "立即执行应新增一次真实模型请求");
    assert.equal(session.body.automationRun, true, "立即执行应带 automationRun");
    const userTurns = session.body.messages.filter((message) => message.role === "user");
    assert.ok(userTurns.some((turn) => turn.content.includes(`每天早上${TITLE}`)), "请求应带上任务内容");
    // 「新建一个任务」= 就在创建这条自动化任务的会话里执行，不再另建一条空会话。
    assert.ok(await clickSidebarTask(page, TITLE), "执行时应落在创建任务的那条会话");
    assert.ok(!(await page.evaluate(text => [...document.querySelectorAll("*")]
      .some(node => node.children.length === 0 && (node.textContent || "").trim() === `${text}（自动化）`), TITLE)),
      "不应再多建一条「（自动化）」空任务");
    assert.ok((await chatText(page)).includes(`每天早上${TITLE}`), "任务内容应出现在落点会话");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("自动化详情 header 图标按钮按设计稿 32×32 / 图标 20×20 / 间距 8px", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });
    assert.ok(await clickText(page, "自动化任务"), "应进入自动化任务页");
    // 演示种子会给每个任务配一条同名「创建会话」，按文字点击会落到侧栏会话；
    // 这里要打开的是自动化详情，改为精确点击自动化任务卡片本体。
    await page.waitForFunction(
      (title) => [...document.querySelectorAll('div[role="button"][aria-pressed]')]
        .some(card => (card.textContent || "").includes(title)),
      { timeout: 8000 },
      "每日早报",
    );
    assert.ok(await page.evaluate((title) => {
      const card = [...document.querySelectorAll('div[role="button"][aria-pressed]')]
        .find(item => (item.textContent || "").includes(title));
      if (!(card instanceof HTMLElement)) return false;
      card.click();
      return true;
    }, "每日早报"), "应通过任务卡片打开任务详情");

    // Figma 9937:57105：header 48 高、左 16 / 右 8 内边距、按钮间距 8；
    // 暂停/更多/关闭三个图标按钮统一 32×32、内含 20×20 图标。
    const header = await page.$eval('aside[aria-label="自动化任务详情"] header', el => ({
      gap: getComputedStyle(el).columnGap,
      height: Math.round(el.getBoundingClientRect().height),
      paddingLeft: getComputedStyle(el).paddingLeft,
      paddingRight: getComputedStyle(el).paddingRight,
      buttons: [...el.querySelectorAll(":scope > button")].map(btn => ({
        label: btn.getAttribute("aria-label"),
        w: Math.round(btn.getBoundingClientRect().width),
        h: Math.round(btn.getBoundingClientRect().height),
        iconW: btn.querySelector("img") ? Math.round(btn.querySelector("img").getBoundingClientRect().width) : null,
      })),
    }));
    assert.equal(header.gap, "8px", "header 按钮间距应为 8px");
    assert.equal(header.height, 48, "header 高度应为 48px");
    assert.equal(header.paddingLeft, "16px", "header 左内边距应为 16px");
    assert.equal(header.paddingRight, "8px", "header 右内边距应为 8px");
    assert.deepEqual(
      header.buttons.map(b => ({ label: b.label, w: b.w, h: b.h, iconW: b.iconW })),
      [
        { label: "暂停任务", w: 32, h: 32, iconW: 20 },
        { label: "更多操作", w: 32, h: 32, iconW: 20 },
        { label: "关闭详情", w: 32, h: 32, iconW: 20 },
      ],
      "三个图标按钮应统一 32×32、图标 20×20",
    );
  });
});
