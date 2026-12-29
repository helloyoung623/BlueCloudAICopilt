import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, withPage } from "./harness.mjs";
import { outlineState, requirementState, setupNarrowWindowWithWideSidebar, openRequirementPanel, realClickButton, assertInsideChat } from "./support/sidebar-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("PPT 需求确认弹层真实点击后自动编排大纲并进入页面生成，不再弹人工大纲确认", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    // 仍验证窄屏真实命中与需求确认布局；人工大纲已按新业务明确取消。
    const state = await requirementState(page);
    assertInsideChat(state, "需求确认弹层");
    assert.equal(state.panel.width, state.chat.width - 32, "弹层宽度应随对话区收缩");
    // 等待属于同一个过程；先等待原折叠动画完成，工具组默认收起，仍可手动完整展开。
    await page.waitForFunction(() => {
      const nodes = document.querySelectorAll("[data-chat-scroll] [data-process-phase]");
      const group = [...(nodes[0]?.querySelectorAll("button[aria-expanded]") ?? [])].find(button => button.innerText.includes("完成需求梳理"));
      return nodes.length === 1 && group?.getAttribute("aria-expanded") === "false" && nodes[0].innerText.includes("等待你的回答") && !nodes[0].innerText.includes("读取项目背景与参考资料");
    }, { timeout: 15000 });
    // 窄屏浮层可覆盖工具标题；不穿透浮层模拟点击。确认后从实际可见标题展开完整记录，
    // 宽屏等待阶段真实点击展开的覆盖由双模式实测补足。
    assert.equal(await page.evaluate(() => document.body.innerText.includes("好的，我来帮您生成PPT")), false, "待确认不生成额外的普通AI回复");
    await page.evaluate(() => { window.__samePptProcess = document.querySelector("[data-chat-scroll] [data-process-phase]"); });
    // 真实点击「确认」：走命中测试，不是脚本直接派发 click
    await page.evaluate(() => {
      window.__unexpectedPptOutline = false;
      new MutationObserver(() => {
        if ([...document.querySelectorAll("div.fixed")].some(node => node.innerText.includes("PPT大纲"))) window.__unexpectedPptOutline = true;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await realClickButton(page, "确认制作需求", "确认");
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });

    // 原需手动确认大纲；新业务自动沿用内部大纲进入页面生成，不出现额外弹层或倒计时。
    await page.waitForFunction(() => document.body.innerText.includes("大纲已生成，接下来逐页补充正文、图表和配图。"), { timeout: 60000 });
    assert.equal(await page.evaluate(() => window.__unexpectedPptOutline), false, "进入页面生成前不应出现人工大纲确认");
    assert.equal(await outlineState(page), null, "不应弹出人工大纲确认");
    const groupCollapsed = await page.evaluate(() => [...document.querySelectorAll("[data-chat-scroll] [data-process-phase] button[aria-expanded]")].filter(b => b.innerText.includes("完成需求梳理") || b.innerText.includes("完成大纲编排")).map(b => b.getAttribute("aria-expanded")));
    assert.deepEqual(groupCollapsed, ["false", "false"], "前两个已完成工具组沿用原自动收起");
    const group = await page.evaluateHandle(() => [...document.querySelectorAll("[data-chat-scroll] [data-process-phase] button[aria-expanded]")].find(b => b.innerText.includes("完成需求梳理")));
    await group.asElement().evaluate(b => b.scrollIntoView({block: "center"}));
    await sleep(200);
    await group.asElement().click();
    await page.waitForFunction(() => document.querySelector("[data-chat-scroll] [data-process-phase]")?.innerText.includes("读取项目背景与参考资料"));
    const continued = await page.evaluate(() => {
      const nodes = document.querySelectorAll("[data-chat-scroll] [data-process-phase]");
      const text = nodes[0]?.innerText ?? "";
      const indexes = ["读取项目背景与参考资料", "拆解受众与表达重点", "拟定页数与风格建议", "汇总待确认的需求清单", "用户已回答问题", "按确认的需求排出大纲", "大纲已生成，接下来逐页补充正文、图表和配图"].map(label => text.indexOf(label));
      return { count: nodes.length, same: nodes[0] === window.__samePptProcess, ordered: indexes.every((v, i) => v >= 0 && (i === 0 || v > indexes[i - 1])), text };
    });
    assert.equal(continued.count, 1, continued.text);
    assert.equal(continued.same, true, "继续执行必须复用相同过程 DOM");
    assert.equal(continued.ordered, true, continued.text);
    assert.equal(await page.evaluate(() => document.body.innerText.includes("后自动确认")), false);
  // This fixture asserts real hit testing and layout, not demo waiting duration. Only the
  // existing demo 15/24s timers and unrelated startup logo are accelerated by the harness.
  }, {skipSplash:true,fastPptTimers:true});
});
