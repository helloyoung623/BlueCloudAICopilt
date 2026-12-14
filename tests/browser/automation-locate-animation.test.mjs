// 自动化任务「运行记录」里的图钉「定位到消息位置」：
// 跳回来源会话后，亮起的必须是消息气泡本身，与时间轴（导航）定位完全一致——
// 浅蓝 #EBF4FF 两次柔和闪烁，而不是把整行铺成一条蓝带（也不是一次性淡出的蒙层）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, clickText, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const AUTOMATION_KEY = "bluecloud.demo.bluecloud.app.automation";

// 演示种子也为自动化任务建了同名的创建会话；侧栏也有同名任务，
// 必须点自动化任务卡片本体（aria-pressed）打开详情，不能按通用文字点。
async function openSeedAutomationDetail(page, title) {
  return page.evaluate((needle) => {
    const card = [...document.querySelectorAll('[role="button"][aria-pressed]')]
      .find(item => (item.textContent || "").includes(needle));
    if (!(card instanceof HTMLElement)) return false;
    card.click();
    return true;
  }, title);
}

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
    assert.equal(await openSeedAutomationDetail(page, "每日早报"), true, "应能打开任务详情");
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

// 演示种子：mock 的自动化任务要有对应的「创建任务」会话，点运行记录图钉跳过去后
// 同一条会话里能看到创建记录和运行记录。
test("演示自动化运行记录图钉定位到创建会话，能看到创建与运行记录", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });

    const seeded = await page.evaluate(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]");
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]");
      const task = tasks.find(item => item.id === "demo-automation-1");
      if (!task) return null;
      const conversation = conversations.find(item => item.id === task.sourceConversationId);
      const record = (task.records ?? []).find(item => item.status === "成功");
      if (!conversation || !record) return null;
      return {
        messageIndex: record.messageIndex,
        runText: record.text,
        prompt: task.prompt,
        hasCreationCard: conversation.messages.some(message => message.automation?.taskId === task.id),
        totalMessages: conversation.messages.length,
      };
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });

    assert.ok(seeded, "演示种子应为每日早报建好带落点的创建会话");
    assert.equal(seeded.hasCreationCard, true, "创建会话应带自动化卡片（创建记录）");
    assert.ok(seeded.totalMessages >= 4, "创建会话应同时含创建记录与运行记录");
    // 运行记录正文 = 这次执行真正发出去的消息（任务指令本身），不是结果摘要
    assert.equal(seeded.runText, seeded.prompt, "运行记录应显示发送的消息，而不是结果摘要");

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每日早报"), true, "应能打开任务详情");
    await waitForText(page, "运行记录", 8000);
    assert.ok(await clickText(page, "运行记录"), "应能切到运行记录");
    await waitForText(page, seeded.runText.slice(0, 10), 8000);

    const clicked = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="定位到消息位置"]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(clicked, true, "运行记录里应有「定位到消息位置」图钉");

    await page.waitForFunction((index) => {
      const bubble = document.querySelector(`[data-message-index="${index}"] .user-message`);
      return (bubble?.getAnimations?.().length ?? 0) > 0;
    }, { timeout: 8000 }, seeded.messageIndex);

    const view = await page.evaluate(({ runText }) => {
      const body = document.body.innerText;
      return {
        hasCreation: body.includes("已为你创建自动化任务"),
        hasRun: body.includes(runText),
        hasCard: Boolean(document.querySelector('[data-automation-card="demo-automation-1"]')),
        // 运行结果是真实内容（简报正文），不是「已按任务要求执行完毕」这种占位
        hasRealResult: body.includes("行业新闻") && body.includes("竞品动态"),
        hasPlaceholder: body.includes("已按任务要求执行完毕"),
      };
    }, { runText: seeded.runText });
    assert.equal(view.hasCreation, true, "定位后应能看到创建记录");
    assert.equal(view.hasRun, true, "定位后应能看到运行记录");
    assert.equal(view.hasCard, true, "定位后应能看到创建时的自动化卡片");
    assert.equal(view.hasRealResult, true, "运行结果应是真实简报正文");
    assert.equal(view.hasPlaceholder, false, "不应再出现占位式结果");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("已有本地演示数据缺落点时，加载后自动补齐创建会话", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });

    // 模拟老版本种子：删掉创建会话、任务去掉 sourceConversationId 与记录落点。
    await page.evaluate(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]")
        .filter(item => ![9201, 9202, 9203].includes(item.id));
      localStorage.setItem(conversationsKey, JSON.stringify(conversations));
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]").map(task => ({
        ...task,
        sourceConversationId: undefined,
        records: (task.records ?? []).map(({ conversationId, messageIndex, ...rest }) => rest),
      }));
      localStorage.setItem(automationKey, JSON.stringify(tasks));
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });
    await page.waitForFunction(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]");
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]");
      const task = tasks.find(item => item.id === "demo-automation-1");
      return Boolean(task?.sourceConversationId)
        && conversations.some(item => item.id === task.sourceConversationId);
    }, { timeout: 10000 }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每日早报"), true, "应能打开任务详情");
    await waitForText(page, "运行记录", 8000);
    assert.ok(await clickText(page, "运行记录"), "应能切到运行记录");
    assert.equal(await clickAria(page, "定位到消息位置"), true, "升级后图钉应能定位");
    await page.waitForFunction(() => document.body.innerText.includes("已为你创建自动化任务"), { timeout: 8000 });

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("旧数据的每周经营复盘：补齐运行消息后会话有 3 条用户发送的信息", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });

    // 模拟合并前落盘的旧数据：每周经营复盘已有创建会话（只有创建两轮消息），
    // 两条运行记录都没有落点——正是截图里「只有 1 条数据」的来源。
    await page.evaluate(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]").map(item =>
        item.id === 9202 ? { ...item, messages: item.messages.slice(0, 2) } : item);
      localStorage.setItem(conversationsKey, JSON.stringify(conversations));
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]").map(task =>
        task.id === "demo-automation-2"
          ? { ...task, records: (task.records ?? []).map(({ conversationId, messageIndex, ...rest }) => rest) }
          : task);
      localStorage.setItem(automationKey, JSON.stringify(tasks));
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });

    // 刷新触发升级：缺落点的运行记录就地补消息
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });
    await page.waitForFunction(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]");
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]");
      const task = tasks.find(item => item.id === "demo-automation-2");
      const conv = conversations.find(item => item.id === task?.sourceConversationId);
      const runs = (task?.records ?? []).filter(record => record.status !== "未执行");
      return Boolean(conv) && runs.length >= 2 && runs.every(record => Number.isInteger(record.messageIndex));
    }, { timeout: 10000 }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });

    // 打开这条创建会话：应能看到 1 创建 + 2 运行 = 3 条用户发送的消息
    assert.ok(await clickText(page, "每周经营复盘"), "应能打开每周经营复盘会话");
    await waitForText(page, "汇总本周经营数据并输出复盘报告", 8000);
    const userCount = await page.evaluate(() =>
      [...document.querySelectorAll("[data-message-index]")].filter(row => row.querySelector(".user-message")).length);
    assert.equal(userCount, 3, "会话里应有 3 条用户发送的信息（1 创建 + 2 运行）");
    // 两条运行都有真实复盘报告正文，而不是占位回复
    const reports = await page.evaluate(() =>
      [...document.querySelectorAll("[data-message-index]")].filter(row => row.innerText.includes("关键数据")).length);
    assert.equal(reports, 2, "两次运行都应给出真实复盘报告");

    // 运行记录图钉能定位到对应消息
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每周经营复盘", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每周经营复盘"), true, "应能打开任务详情");
    await waitForText(page, "运行记录", 8000);
    assert.ok(await clickText(page, "运行记录"), "应能切到运行记录");
    assert.equal(await clickAria(page, "定位到消息位置"), true, "图钉应能定位到运行消息");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
