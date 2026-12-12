// 自动化任务「运行记录」里的图钉「定位到消息位置」：
// 跳回来源会话后，亮起的必须是消息气泡本身，与时间轴（导航）定位完全一致——
// 浅蓝 #EBF4FF 两次柔和闪烁，而不是把整行铺成一条蓝带（也不是一次性淡出的蒙层）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const AUTOMATION_KEY = "bluecloud.demo.bluecloud.app.automation";

// 与演示种子同形（src/app/mode-data.ts 的 demoAutomation），只多一条指向真实会话的运行记录。
const schedule = {
  cycle: "每天",
  weekdays: ["周一", "周二", "周三", "周四", "周五"],
  monthDays: ["1号"],
  yearMonth: 12,
  yearDay: "1号",
  time: "08:30",
  customInterval: 1,
  customUnit: "天",
  customMonthDays: ["1号"],
};

test("自动化运行记录的定位与资料库定位用同一套闪烁", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });

    // 挑一条已有演示会话作为这次执行的落点，把运行记录指到它的某条用户消息上。
    const seeded = await page.evaluate(({ conversationsKey, automationKey, taskSchedule }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]");
      const target = conversations.find(item => (item.messages ?? []).some(message => message.role === "user"))
        ?? conversations.find(item => (item.messages ?? []).length);
      if (!target) return null;
      const messageIndex = target.messages.findIndex(message => message.role === "user");
      localStorage.setItem(automationKey, JSON.stringify([{
        id: "automation-locate-1",
        title: "每日早报",
        cycle: "每天 · 08:30",
        description: "每天 08:30执行",
        status: "已启用",
        schedule: taskSchedule,
        prompt: "每天早上汇总行业新闻与竞品动态，发一份简报到会话。",
        icon: "newspaper",
        records: [{
          id: "automation-locate-run-1",
          time: "21:27",
          status: "成功",
          text: "按任务要求执行：汇总行业新闻与竞品动态。",
          duration: "4m59s",
          conversationId: target.id,
          messageIndex: messageIndex < 0 ? 0 : messageIndex,
        }],
      }]));
      return { conversationId: target.id, messageIndex: messageIndex < 0 ? 0 : messageIndex };
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY, taskSchedule: schedule });
    assert.ok(seeded, "演示会话应已初始化，才能挂运行记录");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.ok(await clickText(page, "每日早报"), "应能打开任务详情");
    await waitForText(page, "运行记录", 8000);
    assert.ok(await clickText(page, "运行记录"), "应能切到运行记录");
    await waitForText(page, "4m59s", 8000);

    const clicked = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="定位到消息位置"]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(clicked, true, "运行记录里应有「定位到消息位置」");

    // 跳回会话后目标消息气泡开始闪烁（数据切换 + 260ms 延迟滚动）
    await page.waitForFunction((index) => {
      const bubble = document.querySelector(`[data-message-index="${index}"] .user-message`);
      return (bubble?.getAnimations?.().length ?? 0) > 0;
    }, { timeout: 8000 }, seeded.messageIndex);

    const blink = await page.evaluate((index) => {
      const row = document.querySelector(`[data-message-index="${index}"]`);
      const bubble = row?.querySelector(".user-message");
      if (!row || !bubble) return null;
      const animation = bubble.getAnimations()[0];
      const colors = (animation?.effect?.getKeyframes?.() ?? []).map(frame => String(frame.backgroundColor));
      const bubbleRect = bubble.getBoundingClientRect();
      return {
        colors,
        duration: animation?.effect?.getTiming?.().duration ?? null,
        lightBlue: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color)).length,
        gray: colors.filter(color => /247, 247, 247|#f7f7f7/i.test(color)).length,
        white: colors.filter(color => /255, 255, 255|#ffffff/i.test(color)).length,
        rowAnimations: row.getAnimations().length,
        borderRadius: getComputedStyle(bubble).borderTopLeftRadius,
        inViewport: bubbleRect.top < window.innerHeight && bubbleRect.bottom > 0,
      };
    }, seeded.messageIndex);
    assert.ok(blink, "目标消息气泡应挂载");
    assert.ok(blink.lightBlue >= 2, `气泡应浅蓝闪烁两次 [${blink.colors.join(" → ")}]`);
    assert.ok(blink.gray >= 2, `两次呼吸之间应回到气泡原底色 #f7f7f7 [${blink.colors.join(" → ")}]`);
    assert.equal(blink.white, 0, `不应把整行铺成页面白底的蓝带 [${blink.colors.join(" → ")}]`);
    assert.equal(blink.duration, 3200, "与时间轴（导航）定位同一时长（3.2s）");
    assert.equal(blink.rowAnimations, 0, "闪烁作用在气泡上，不是整行");
    assert.equal(blink.borderRadius, "8px", "高亮块带气泡圆角，与导航定位提示块一致");
    assert.equal(blink.inViewport, true, "目标消息应滚入视口");

    // 闪烁播放完自动收尾，不残留内联底色，也不会挡住后续交互。
    await sleep(3400);
    const settled = await page.evaluate((index) => {
      const row = document.querySelector(`[data-message-index="${index}"]`);
      const bubble = row?.querySelector(".user-message");
      if (!row || !bubble) return null;
      return {
        animating: bubble.getAnimations().length > 0,
        inline: bubble.style.backgroundColor,
        background: getComputedStyle(bubble).backgroundColor,
      };
    }, seeded.messageIndex);
    assert.equal(settled?.animating, false, "闪烁播放完自动收尾");
    assert.equal(settled?.inline, "var(--user-bubble-bg, #f7f7f7)", "不留内联底色");
    assert.equal(settled?.background, "rgb(247, 247, 247)", "底色回到 #f7f7f7");
  });
});
