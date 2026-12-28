// 自动化任务「执行记录」里的图钉「定位到消息位置」：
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

// 与演示种子同形（src/app/mode-data.ts 的 demoAutomation），只多一条指向真实会话的执行记录。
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

test("自动化执行记录的定位与资料库定位用同一套闪烁", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    // 故意把执行记录落点指到用户提问：图钉仍应落到这条提问后面的 AI 结果消息。
    const seeded = await page.evaluate(({ conversationsKey, automationKey, taskSchedule }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]");
      const target = conversations.map(item => {
        const messages = item.messages ?? [];
        const messageIndex = messages.findIndex(message => message.role === "user");
        const nextUser = messages.findIndex((message, index) => index > messageIndex && message.role === "user");
        const resultIndex = messages.findIndex((message, index) =>
          index > messageIndex && (nextUser < 0 || index < nextUser) && message.role === "ai"
          && !message.intentConfirmation && !message.automation && !message.hidden && Boolean(message.text?.trim()));
        // Build an actual linked execution fixture, rather than attaching an
        // unrelated task's text to an arbitrary historical answer.
        return { conversationId: item.id, messageIndex, resultIndex,
          prompt: messages[messageIndex]?.text, resultText: messages[resultIndex]?.plainText || messages[resultIndex]?.html || messages[resultIndex]?.text };
      }).find(item => item.messageIndex >= 0 && item.resultIndex >= 0);
      if (!target) return null;
      localStorage.setItem(automationKey, JSON.stringify([{
        id: "automation-locate-1",
        title: "每日早报",
        cycle: "每天 · 08:30",
        description: "每天 08:30执行",
        status: "已启用",
        schedule: taskSchedule,
        prompt: target.prompt,
        icon: "newspaper",
        records: [{
          id: "automation-locate-run-1",
          time: "21:27",
          status: "成功",
          text: target.resultText,
          duration: "4m59s",
          conversationId: target.conversationId,
          messageIndex: target.messageIndex,
        }],
      }]));
      return target;
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY, taskSchedule: schedule });
    assert.ok(seeded, "演示会话应已初始化，才能挂执行记录");
    assert.ok(seeded.resultIndex >= 0, "演示会话里应有提问后面的 AI 回复");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每日早报"), true, "应能打开任务详情");
    await waitForText(page, "执行记录", 8000);
    assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
    await waitForText(page, "4m59s", 8000);

    const clicked = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="定位到消息位置"]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(clicked, true, "执行记录里应有「定位到消息位置」");

    // 跳回会话后高亮的是 AI 结果正文容器，不是发出去的提问（数据切换 + 延迟滚动）
    await page.waitForFunction((index) => {
      const body = document.querySelector(`[data-message-index="${index}"] .ai-locate-body`);
      return (body?.getAnimations?.().length ?? 0) > 0;
    }, { timeout: 8000 }, seeded.resultIndex);

    const blink = await page.evaluate((index) => {
      const row = document.querySelector(`[data-message-index="${index}"]`);
      const body = row?.querySelector(".ai-locate-body");
      if (!row || !body) return null;
      const animation = body.getAnimations()[0];
      const frames = animation?.effect?.getKeyframes?.() ?? [];
      const colors = frames.map(frame => String(frame.backgroundColor));
      const rect = body.getBoundingClientRect();
      return {
        colors,
        pauseMs: (frames[3]?.computedOffset - frames[2]?.computedOffset) * Number(animation?.effect?.getTiming?.().duration),
        duration: animation?.effect?.getTiming?.().duration ?? null,
        lightBlue: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color)).length,
        white: colors.filter(color => /255, 255, 255|#ffffff/i.test(color)).length,
        rowAnimations: row.getAnimations().length,
        borderRadius: getComputedStyle(body).borderTopLeftRadius,
        inViewport: rect.top < window.innerHeight && rect.bottom > 0,
      };
    }, seeded.resultIndex);
    assert.ok(blink, "AI 结果正文容器应挂载");
    assert.ok(blink.lightBlue >= 2, `结果正文应浅蓝闪烁两次 [${blink.colors.join(" → ")}]`);
    assert.ok(blink.white >= 2, `两次呼吸之间应回到白底 [${blink.colors.join(" → ")}]`);
    assert.equal(blink.duration, 1800, "与时间轴（导航）定位同一时长（1.8s）");
    assert.ok(Math.abs(blink.pauseMs - 120) < 0.01, `两次闪烁间关键帧停留应为120ms，实际 ${blink.pauseMs}`);
    assert.equal(blink.rowAnimations, 0, "闪烁作用在结果容器上，不是整行");
    assert.equal(blink.borderRadius, "8px", "高亮块带 8px 圆角");
    assert.equal(blink.inViewport, true, "目标消息应滚入视口");

    // 发出去的那条提问不应该被高亮
    const userFlashing = await page.evaluate((index) => {
      const bubble = document.querySelector(`[data-message-index="${index}"] .user-message`);
      return (bubble?.getAnimations?.().length ?? 0) > 0;
    }, seeded.messageIndex);
    assert.equal(userFlashing, false, "图钉不能停在发出去的提问上");

    // 闪烁播放完自动收尾，不残留内联底色，也不会挡住后续交互。
    await sleep(2000);
    const settled = await page.evaluate((index) => {
      const body = document.querySelector(`[data-message-index="${index}"] .ai-locate-body`);
      if (!body) return null;
      return {
        animating: body.getAnimations().length > 0,
        inline: body.style.backgroundColor,
        background: getComputedStyle(body).backgroundColor,
      };
    }, seeded.resultIndex);
    assert.equal(settled?.animating, false, "闪烁播放完自动收尾");
    assert.equal(settled?.inline, "", "不留内联底色");
  });
});

// 演示种子：mock 的自动化任务要有对应的「创建任务」会话，点执行记录图钉跳过去后
// 同一条会话里能看到创建记录和执行记录。
test("演示自动化执行记录图钉定位到创建会话，能看到创建与执行记录", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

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
    assert.ok(seeded.totalMessages >= 4, "创建会话应同时含创建记录与执行记录");
    // 执行记录正文 = 这次执行 AI 产出的结果（单行预览），不是任务指令本身
    assert.notEqual(seeded.runText, seeded.prompt, "执行记录显示的是执行结果，不是任务指令");
    assert.ok(seeded.runText.includes("每日早报"), `执行记录正文应是简报结果：${seeded.runText.slice(0, 16)}`);

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每日早报"), true, "应能打开任务详情");
    await waitForText(page, "执行记录", 8000);
    assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
    await waitForText(page, seeded.runText.slice(0, 10), 8000);

    const clicked = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="定位到消息位置"]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(clicked, true, "执行记录里应有「定位到消息位置」图钉");

    // 落点是这次执行的结果消息（AI 回复），高亮闪的就是它
    await page.waitForFunction((index) => {
      const body = document.querySelector(`[data-message-index="${index}"] .ai-locate-body`);
      return Boolean(body) && (body?.getAnimations?.().length ?? 0) > 0;
    }, { timeout: 8000 }, seeded.messageIndex);

    const view = await page.evaluate(({ runText }) => {
      const body = document.body.innerText;
      return {
        hasCreation: body.includes("已为你创建自动化任务"),
        // 记录正文是压成单行的预览，会话里是带 markdown 的原文：比首句关键字即可
        // 记录正文首行是「每日早报」，取前 4 个字比标题，避免依赖副标题措辞
        hasRun: body.includes(runText.slice(0, 4)),
        hasCard: Boolean(document.querySelector('[data-automation-card="demo-automation-1"]')),
        // 运行结果是真实内容（简报正文），不是「已按任务要求执行完毕」这种占位
        hasRealResult: body.includes("行业新闻") && body.includes("竞品动态"),
        hasPlaceholder: body.includes("已按任务要求执行完毕"),
      };
    }, { runText: seeded.runText });
    assert.equal(view.hasCreation, true, "定位后应能看到创建记录");
    assert.equal(view.hasRun, true, "定位后应能看到执行记录");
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
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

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
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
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
    await waitForText(page, "执行记录", 8000);
    assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
    assert.equal(await clickAria(page, "定位到消息位置"), true, "升级后图钉应能定位");
    await page.waitForFunction(() => document.body.innerText.includes("已为你创建自动化任务"), { timeout: 8000 });

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("旧数据的每周经营复盘：补齐运行消息后会话有 3 条用户发送的信息", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    // 模拟合并前落盘的旧数据：每周经营复盘已有创建会话（只有创建两轮消息，没有执行过程），
    // 两条执行记录都没有落点——正是截图里「只有 1 条数据」的来源。
    await page.evaluate(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]").map(item =>
        item.id === 9202
          ? { ...item, messages: item.messages.filter(message => message.role !== "process").slice(0, 2) }
          : item);
      localStorage.setItem(conversationsKey, JSON.stringify(conversations));
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]").map(task =>
        task.id === "demo-automation-2"
          ? { ...task, records: (task.records ?? []).map(({ conversationId, messageIndex, ...rest }) => rest) }
          : task);
      localStorage.setItem(automationKey, JSON.stringify(tasks));
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });

    // 刷新触发升级：缺落点的执行记录就地补消息
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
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
    // 两条运行都有真实复盘报告正文，而不是占位回复（两份共有的指标：交付准时率）
    const reports = await page.evaluate(() =>
      [...document.querySelectorAll("[data-message-index]")].filter(row => row.innerText.includes("交付准时率")).length);
    assert.equal(reports, 2, "两次运行都应给出真实复盘报告");

    // 执行记录图钉能定位到对应消息
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每周经营复盘", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每周经营复盘"), true, "应能打开任务详情");
    await waitForText(page, "执行记录", 8000);
    assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
    assert.equal(await clickAria(page, "定位到消息位置"), true, "图钉应能定位到运行消息");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

// 执行记录图钉必须真的停在目标消息上：早前没有上定位锁，切会话后聊天视图的
// 「贴底跟随」会把滚动拉回最后一条，用户看到的是「跳过去了，但停在别处」。
// 这里挑最早的一次执行（会话最上方），如果还被拉到底，目标行就不在视口里。
test("执行记录图钉把目标消息滚进视口，并带出该轮执行过程", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    const seeded = await page.evaluate(({ conversationsKey, automationKey }) => {
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]");
      const task = tasks.find(item => item.id === "demo-automation-1");
      if (!task) return null;
      // 有耗时的记录才有图钉；面板按记录顺序渲染。
      const pinned = (task.records ?? []).filter(record => Boolean(record.duration));
      const oldest = pinned[pinned.length - 1];
      const failed = pinned.find(record => record.status === "失败");
      return {
        pinnedCount: pinned.length,
        oldestPin: pinned.length - 1,
        oldestIndex: oldest.messageIndex,
        oldestPrompt: task.prompt,
        failedPin: pinned.indexOf(failed),
        failedIndex: failed?.messageIndex,
      };
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });
    assert.ok(seeded, "演示种子应已就绪");
    assert.equal(seeded.pinnedCount, 3, "成功 / 失败各一条图钉，加上重试成功共三条");

    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每日早报"), true, "应能打开任务详情");
    await waitForText(page, "执行记录", 8000);
    assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
    await waitForText(page, "未执行", 8000);

    const clickPin = pinIndex => page.evaluate((index) => {
      const pins = [...document.querySelectorAll('button[aria-label="定位到消息位置"]')];
      const button = pins[index];
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    }, pinIndex);

    // ① 点最早那条（08:30）的图钉：落点是这轮的结果消息，要停在视口里，且不能是「被拉到底」。
    assert.equal(await clickPin(seeded.oldestPin), true, "最早那条记录应有图钉");
    await page.waitForFunction((index) => {
      const body = document.querySelector(`[data-message-index="${index}"] .ai-locate-body`);
      return Boolean(body) && (body?.getAnimations?.().length ?? 0) > 0;
    }, { timeout: 8000 }, seeded.oldestIndex);
    await sleep(600);

    const located = await page.evaluate((index) => {
      const scroller = document.querySelector("[data-chat-scroll]");
      const row = document.querySelector(`[data-message-index="${index}"]`);
      if (!scroller || !row) return null;
      const sr = scroller.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      const process = row.previousElementSibling;
      const question = process?.previousElementSibling;
      return {
        inViewport: rr.top >= sr.top - 4 && rr.bottom <= sr.bottom + 4,
        scrollTop: Math.round(scroller.scrollTop),
        maxScroll: Math.round(scroller.scrollHeight - scroller.clientHeight),
        resultText: (row.textContent || "").replace(/\s+/g, " ").trim(),
        processText: (process?.textContent || "").replace(/\s+/g, " ").trim(),
        questionText: (question?.textContent || "").replace(/\s+/g, " ").trim(),
      };
    }, seeded.oldestIndex);

    assert.ok(located, "目标消息行应挂载");
    assert.equal(located.inViewport, true, "定位后目标结果应在视口内");
    assert.ok(located.scrollTop < located.maxScroll - 40, "不应被贴底跟随拉到底部");
    assert.ok(located.resultText.includes("行业新闻"), "落点就是这次执行的结果（简报正文）");
    assert.equal(located.processText, "用时 3 分钟 12 秒", "显示这条运行记录的时长");
    const process = `[data-message-index="${seeded.oldestIndex - 1}"] [data-process-phase="closed"]`;
    await page.click(`${process} button`);
    await page.waitForFunction(selector => document.querySelectorAll(selector + " button").length === 3, {}, process);
    const [, first] = await page.$$(`${process} button`);
    assert.equal(await first.evaluate(node => node.textContent.trim()), "收集行业新闻与竞品动态");
    await first.click();
    await waitForText(page, "读取任务配置与已授权的数据源");
    assert.ok(located.questionText.includes(seeded.oldestPrompt.slice(0, 10)), "过程前面是这次真正发出的指令");

    // ② 点失败那条（08:31）的图钉：过程里写明失败步骤，结果是失败说明。
    // 定位会切回会话，先回到自动化任务页重新打开详情。
    assert.ok(await clickText(page, "自动化任务"), "应能回到自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每日早报"), true, "应能重新打开任务详情");
    await waitForText(page, "执行记录", 8000);
    assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
    await waitForText(page, "失败", 8000);
    assert.equal(await clickPin(seeded.failedPin), true, "失败记录应有图钉");
    await page.waitForFunction((index) => {
      const body = document.querySelector(`[data-message-index="${index}"] .ai-locate-body`);
      return Boolean(body) && (body?.getAnimations?.().length ?? 0) > 0;
    }, { timeout: 8000 }, seeded.failedIndex);
    await sleep(600);

    const failure = await page.evaluate((index) => {
      const row = document.querySelector(`[data-message-index="${index}"]`);
      if (!row) return null;
      const process = row.previousElementSibling;
      return {
        resultText: (row.textContent || "").replace(/\s+/g, " ").trim(),
        processText: (process?.textContent || "").replace(/\s+/g, " ").trim(),
      };
    }, seeded.failedIndex);
    assert.ok(failure?.processText.includes("用时 1 分钟 5 秒"), "失败轮同样有执行过程");
    assert.equal(failure?.processText.includes("部分步骤失败"), false, "失败过程不再追加失败状态后缀");
    assert.ok(failure?.resultText.includes("失败原因"), "失败轮的结果是失败说明");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

// 会话里点开自动化卡片（Figma 9908:45451）：详情栏在旁边打开，左侧导航不能被收起，
// 刚点的那张卡片也不能被聊天视图的贴底跟随拽走；执行记录正文是这次执行的结果。
test("会话里点开自动化卡片：左侧导航留着，卡片仍停在视口，执行记录显示执行结果", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    // 窄窗口：以前这里会因为「内容 320 + 详情 320」自动收起左侧导航
    await page.setViewport({ width: 820, height: 820, deviceScaleFactor: 1 });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    // 打开演示种子里的「每日早报」创建会话（侧栏任务行，不是自动化任务页里的卡片）
    // 侧栏任务行有拖拽手势，必须用真实指针点，el.click() 不会触发选中。
    const rowHandle = await page.evaluateHandle(() => {
      const hit = [...document.querySelectorAll(".sidebar-shell button, .sidebar-shell [role=button], .sidebar-shell div")]
        .find(node => (node.textContent || "").replace(/\s+/g, " ").trim() === "每日早报");
      return hit?.closest("button,[role=button]") ?? hit ?? null;
    });
    const rowEl = rowHandle.asElement();
    assert.ok(rowEl, "侧栏应有「每日早报」会话");
    await rowEl.click();
    await page.waitForSelector('[data-automation-card="demo-automation-1"]', { timeout: 10000 });

    const clicked = await page.evaluate(() => {
      const card = document.querySelector('[data-automation-card="demo-automation-1"]');
      if (!(card instanceof HTMLElement)) return false;
      card.scrollIntoView({ behavior: "instant", block: "center" });
      card.click();
      return true;
    });
    assert.equal(clicked, true, "应能点开会话里的自动化卡片");
    await page.waitForSelector('aside[aria-label="自动化任务详情"]', { timeout: 8000 });
    await sleep(1600);

    const view = await page.evaluate(() => {
      const shell = document.querySelector(".sidebar-shell");
      const scroller = document.querySelector("[data-chat-scroll]");
      const card = document.querySelector('[data-automation-card="demo-automation-1"]');
      const sr = scroller?.getBoundingClientRect();
      const cr = card?.getBoundingClientRect();
      return {
        sidebarWidth: shell ? Math.round(shell.getBoundingClientRect().width) : -1,
        cardInViewport: Boolean(sr && cr) && cr.top >= sr.top - 4 && cr.bottom <= sr.bottom + 4,
      };
    });
    assert.ok(view.sidebarWidth > 0, "打开会话里的自动化详情不应收起左侧导航");
    assert.equal(view.cardInViewport, true, "点开卡片后卡片应仍在视口里（不被贴底跟随拉走）");

    // 执行记录：正文是这次执行的结果（不是任务指令）；图钉按原设计只在 hover 记录行时出现
    assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
    await waitForText(page, "每日早报 行业新闻", 8000);
    const panel = await page.evaluate(() => {
      const aside = document.querySelector('aside[aria-label="自动化任务详情"]');
      const pins = [...(aside?.querySelectorAll('button[aria-label="定位到消息位置"]') ?? [])];
      return {
        text: (aside?.innerText ?? "").replace(/\s+/g, " "),
        pinCount: pins.length,
        pinsHidden: pins.every(pin => getComputedStyle(pin).opacity === "0"),
      };
    });
    assert.ok(panel.text.includes("每日早报 行业新闻"), "记录正文应是这次执行的结果");
    assert.ok(!panel.text.includes("每天早上汇总行业新闻与竞品动态"), "记录正文不再重复任务指令");
    assert.ok(!panel.text.includes("AI 执行结果"), "记录里没有的标签不要额外加");
    assert.ok(!panel.text.includes("未执行说明"), "记录里没有的标签不要额外加");
    assert.ok(panel.pinCount > 0, "执行记录应有定位图钉");
    assert.equal(panel.pinsHidden, true, "定位图钉不该常显，默认应是隐藏的");

    // 鼠标移到第一条记录上：那一行的图钉才出现
    const pinBox = await page.evaluate(() => {
      const aside = document.querySelector('aside[aria-label="自动化任务详情"]');
      const pin = aside?.querySelector('button[aria-label="定位到消息位置"]');
      const row = pin?.closest(".group");
      if (!(row instanceof HTMLElement)) return null;
      const r = row.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    assert.ok(pinBox, "执行记录行应可 hover");
    await page.mouse.move(pinBox.x, pinBox.y);
    await sleep(400);
    const hoveredOpacity = await page.evaluate(() => {
      const aside = document.querySelector('aside[aria-label="自动化任务详情"]');
      const pin = aside?.querySelector('button[aria-label="定位到消息位置"]');
      return pin ? getComputedStyle(pin).opacity : null;
    });
    assert.equal(hoveredOpacity, "1", "hover 记录行时图钉应出现");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
