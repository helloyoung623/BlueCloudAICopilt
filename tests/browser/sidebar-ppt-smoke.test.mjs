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
    // 等待态不得替换原工具过程，也不得先显示一个独立用时。
    await page.waitForFunction(() => {
      const nodes = document.querySelectorAll("[data-chat-scroll] [data-process-phase]");
      const text = nodes[0]?.innerText ?? "";
      return nodes.length === 1 && ["读取项目背景与参考资料", "拆解受众与表达重点", "拟定页数与风格建议", "汇总待确认的需求清单", "正在等待确认"].every(label => text.includes(label));
    }, { timeout: 15000 });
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
