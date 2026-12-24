import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHAT_TEXTAREA,
  clickSidebarTask,
  clickText,
  sendMessage,
  waitForCalls,
  waitForHome,
  waitForIdle,
  waitForDemoFlipDone,
  waitForText,
  withPage,
} from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const BAR_BUTTON = ".demo-mode-bar button";
const DIALOG = '[role="dialog"]';
const EMAIL_SHORTCUT = "找出近一周的邮件";
const AUTOMATION_SHORTCUT = "创建一个自动化任务，每天早上汇总未读邮件";

const opts = { modelAutostart: false, skipSplash: true };

async function revealBar(page) {
  await page.bringToFront();
  await page.mouse.move(720, 5);
  await page.waitForFunction(
    () => document.querySelector(".demo-mode-bar")?.classList.contains("demo-mode-bar--visible"),
    { timeout: 5000 },
  );
  // 等按钮落到原位再点：演示条刚显示时还在位移动画中，Puppeteer 会判为不可点击。
  await page.waitForFunction(
    () => Math.abs((document.querySelector(".demo-mode-bar button")?.getBoundingClientRect().top ?? 99)) < 0.1,
    { timeout: 5000 },
  );
}

async function typePassword(page, code) {
  await page.waitForSelector(DIALOG, { timeout: 5000 });
  await page.waitForSelector(".mpd-input", { timeout: 5000 });
  await page.click(".mpd-input");
  await page.keyboard.type(code, { delay: 30 });
}

/** 从演示模式解锁到真实模式（正常走密码校验）。 */
async function enterRealMode(page) {
  await page.evaluate(() => {
    localStorage.removeItem("wb:demo-mode");
    localStorage.removeItem("wb:model-access");
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(BAR_BUTTON, { timeout: 10000 });
  await revealBar(page);
  await page.click(BAR_BUTTON);
  await typePassword(page, "123456");
  await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") === "off", { timeout: 8000 });
  await waitForText(page, "进入演示模式");
  await page.waitForSelector(DIALOG, { hidden: true, timeout: 8000 });
  await waitForDemoFlipDone(page);
}

/** 不校验密码地退回演示模式（进入演示模式本来就不需要密码）。 */
async function enterDemoMode(page) {
  await revealBar(page);
  await page.click(BAR_BUTTON);
  await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") !== "off", { timeout: 8000 });
  await waitForDemoFlipDone(page);
}

/**
 * 确认真实模式真的生效了，而不是「以为在真实模式、其实回落成演示模式」。
 * 产品行为：wb:demo-mode=off 但拿不到有效凭证时，readDemoMode 会把开关写回 on。
 * 所以必须同时核对开关、凭证、界面文案三件事；只改 localStorage 开关是不够的。
 */
async function assertRealMode(page) {
  const state = await page.evaluate(() => {
    let access = null;
    try { access = JSON.parse(localStorage.getItem("wb:model-access") || "null"); } catch { access = null; }
    return {
      flag: localStorage.getItem("wb:demo-mode"),
      hasAccess: Boolean(
        access
        && typeof access.token === "string" && access.token
        && typeof access.expiresAt === "number" && access.expiresAt > Date.now(),
      ),
      barText: (document.querySelector(".demo-mode-bar button")?.textContent || "").trim(),
    };
  });
  assert.equal(state.flag, "off", "真实模式开关必须是 off（被写回 on 就说明回落成演示模式了）");
  assert.ok(state.hasAccess, "真实模式必须有未过期的模型凭证，否则产品会回落演示模式");
  assert.match(state.barText, /进入演示模式/, "演示条文案应显示「进入演示模式」才是真实模式");
}

/** 回到新任务首页并点某条推荐问题。 */
async function clickShortcut(page, text) {
  if (!(await page.$("[data-home-view]"))) {
    assert.ok(await clickText(page, "新任务"), "应能回到新任务页");
  }
  await waitForHome(page);
  const clicked = await page.evaluate((needle) => {
    const leaf = [...document.querySelectorAll("button")].find(node => (node.textContent || "").trim() === needle);
    if (!leaf) return false;
    leaf.click();
    return true;
  }, text);
  assert.equal(clicked, true, `找不到快捷入口：${text}`);
}

/** 点左侧「资料库」导航。 */
async function openLibrary(page) {
  const clicked = await page.evaluate(() => {
    const target = document.querySelector('[data-sidebar-nav-item="library"]');
    if (!(target instanceof HTMLElement)) return false;
    target.click();
    return true;
  });
  assert.equal(clicked, true, "侧栏应存在资料库入口");
  await page.waitForSelector(".library-view", { timeout: 8000 });
}

test("真实模式资料库不显示示例文件，切回演示模式恢复示例，刷新后各自保持", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON, { timeout: 10000 });

    // 演示模式：项目来源/资料库仍有示例文件，示例行为不受真实模式修复影响。
    await page.click('[data-sidebar-nav-item="projects"]');
    await waitForText(page, "品牌升级专项", 8000);
    const opened = await page.evaluate(() => {
      const target = [...(document.querySelector("main")?.querySelectorAll('[role="button"]') ?? [])]
        .find(node => (node.textContent || "").includes("品牌升级专项"));
      if (!target) return false;
      target.click();
      return true;
    });
    assert.equal(opened, true, "应能打开演示项目");
    assert.ok(await clickText(page, "来源"), "项目详情页应有「来源」页签");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    assert.match(await page.evaluate(() => document.body.innerText), /项目现场照片\.jpeg/);

    await openLibrary(page);
    assert.match(await page.evaluate(() => document.body.innerText), /项目方案\.pdf/);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /尚未接入真实数据/);

    await enterRealMode(page);
    await openLibrary(page);
    const realText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(realText, /项目方案\.pdf/, "真实模式不能出现示例文件");
    assert.match(realText, /暂无资料/, "真实模式需要明确的空状态");

    // 刷新后真实模式仍是空状态
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON, { timeout: 10000 });
    await openLibrary(page);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /项目方案\.pdf/);

    // 切回演示模式：示例恢复
    await enterDemoMode(page);
    await openLibrary(page);
    assert.match(await page.evaluate(() => document.body.innerText), /项目方案\.pdf/);
  }, opts);
});

test("真实数据不丢失：真实模式会话在模式切换与刷新后仍在，演示会话互不串", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON, { timeout: 10000 });

    await enterRealMode(page);
    await sendMessage(page, "真实数据保留验证消息");
    await waitForText(page, "已收到：真实数据保留验证消息");
    await waitForIdle(page);
    await page.waitForFunction(() => {
      const raw = localStorage.getItem("bluecloud.app.conversations") || "";
      return raw.includes("真实数据保留验证消息");
    }, { timeout: 8000 });

    await enterDemoMode(page);
    await page.waitForFunction(() => !document.body.innerText.includes("真实数据保留验证消息"), { timeout: 8000 });
    await waitForHome(page);
    await sendMessage(page, "演示数据隔离验证消息");
    // 演示模式用户操作只写内存、不落盘：消息在页面内可见，但不会写进演示命名空间。
    await page.waitForFunction(() => document.body.innerText.includes("演示数据隔离验证消息"), { timeout: 8000 });
    assert.ok(await page.evaluate(() => !(localStorage.getItem("bluecloud.demo.bluecloud.app.conversations") || "").includes("演示数据隔离验证消息")),
      "演示模式消息不应落盘");
    assert.ok(!(await page.evaluate(() => (localStorage.getItem("bluecloud.demo.bluecloud.app.conversations") || "").includes("真实数据保留验证消息"))));

    await enterRealMode(page);
    await page.waitForFunction(() => document.body.innerText.includes("真实数据保留验证消息"), { timeout: 8000 });
    assert.ok(!(await page.evaluate(() => document.body.innerText.includes("演示数据隔离验证消息"))));

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("真实数据保留验证消息"), { timeout: 10000 });
    assert.ok(!(await page.evaluate(() => document.body.innerText.includes("演示数据隔离验证消息"))));
  }, opts);
});

test("演示模式追问演示数据时走真实对话，不进入 PPT 流程", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await sendMessage(page, "今天北京天气如何啊");
    await waitForCalls(mock, 1);
    await waitForIdle(page);
    await sendMessage(page, "为什么是演示数据啊？");
    await waitForCalls(mock, 2);
    await waitForText(page, "已收到：为什么是演示数据啊？");
    await waitForIdle(page);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /好的，我来帮您生成PPT/);
  }, opts);
});

test("非演示模式的两个快捷入口交给真实模型，不返回固定示例回复", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await enterRealMode(page);

    // 邮件快捷入口：应产生 /api/chat 请求，而不是写死的 Outlook 卡片示例。
    await clickShortcut(page, EMAIL_SHORTCUT);
    await waitForCalls(mock, 1);
    await waitForText(page, `已收到：${EMAIL_SHORTCUT}`);
    await waitForIdle(page);
    const firstText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(firstText, /查到了以下邮件，共 3 封/, "不能命中写死的邮件示例回复");
    assert.equal(mock.calls[0].body.model, "deepseek", "真实模式应走 DeepSeek 优先链路");
    assert.ok(mock.calls[0].body.modelToken, "真实模式应携带已解锁的模型凭证");

    // 自动化快捷入口：同样交给真实模型，不返回写死的「已创建自动化任务」示例。
    await clickShortcut(page, AUTOMATION_SHORTCUT);
    await waitForCalls(mock, 2);
    await waitForText(page, `已收到：${AUTOMATION_SHORTCUT.slice(0, 30)}`);
    await waitForIdle(page);
    const secondText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(secondText, /已创建自动化任务，之后会按你设定的周期自动执行/, "不能命中写死的自动化示例回复");
    assert.equal(mock.calls[1].body.model, "deepseek");
  }, opts);
});

test("演示模式仍保留新任务页示例卡片链路不受影响", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON, { timeout: 10000 });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });

    // 演示模式种子工作台仍存在（数据不删），但新任务页不展示「最近工作台」入口。
    // 演示数据不落盘：种子在内存里，不再断言 localStorage 里有 artifacts 基线。
    assert.equal(await page.$("[data-home-artifacts]"), null, "演示模式新任务页不应出现「最近工作台」");

    await clickShortcut(page, EMAIL_SHORTCUT);
    await waitForText(page, "查到了以下邮件，共 3 封。", 20000);
    assert.equal(mock.calls.length, 0, "演示模式的示例卡片不应打真实 /api/chat");
  }, { ...opts, fastPptTimers: true });
});

test("搜索弹窗：真实模式对应真实任务/项目且无 mock，演示模式显示演示数据", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const openSearch = async () => {
      // 切模式会翻页 700ms：翻到 rotateY 90° 时页面被压成一条线，
      // 元素有 DOM 但面积为 0，直接 click 会被判成「not clickable」。先等翻页收尾。
      await waitForDemoFlipDone(page);
      await page.waitForSelector('button[aria-label="搜索"]', { timeout: 8000 });
      await page.click('button[aria-label="搜索"]');
      await page.waitForSelector(`${DIALOG}[aria-label="搜索"]`, { timeout: 8000 });
    };

    // 真实模式：清空数据后，走产品自己的「密码解锁」路径进真实模式。
    // 不能只把 wb:demo-mode 写成 off —— 没有有效凭证时产品会如实回落演示模式（既有行为，不改），
    // 那样这条用例就会在演示模式里断言真实模式的行为，之前的失败正是这么来的。
    await page.evaluate(() => localStorage.clear());
    await enterRealMode(page);
    await assertRealMode(page);
    await openSearch();
    let text = await page.$eval(`${DIALOG}[aria-label="搜索"]`, node => node.innerText);
    assert.doesNotMatch(text, /智能助手对话|星辰探索计划|智能助手对话|季度经营复盘/, "搜索不应出现硬编码 mock");
    assert.ok(await page.$(`${DIALOG} img[src*="search-dialog-empty"]`), "真实模式无数据时搜索应显示空态");
    await page.keyboard.press("Escape");

    // 刷新一次仍应留在真实模式：凭证有效时 readDemoMode 不会把开关写回 on。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await assertRealMode(page);

    // 演示模式：搜索对应演示种子任务/项目，且仍无旧 mock 任务名。
    await enterDemoMode(page);
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openSearch();
    text = await page.$eval(`${DIALOG}[aria-label="搜索"]`, node => node.innerText);
    assert.match(text, /下周例会纪要/, "演示模式搜索应显示演示任务");
    assert.doesNotMatch(text, /智能助手对话|机器学习对话/, "演示模式也不应出现旧 mock 任务名");

    // 点搜索结果进入对应详情：任务 → 该会话，项目 → 项目详情；点完弹窗关闭。
    const clickInSearch = async (needle) => {
      const clicked = await page.evaluate(text => {
        const dialog = document.querySelector('[role="dialog"][aria-label="搜索"]');
        if (!dialog) return false;
        const row = [...dialog.querySelectorAll('[role="button"]')].find(node => (node.textContent || "").includes(text));
        if (!row) return false;
        row.click();
        return true;
      }, needle);
      assert.ok(clicked, `搜索弹窗应能点击「${needle}」`);
    };

    await clickInSearch("品牌视觉稿整理");
    await page.waitForSelector(`${DIALOG}[aria-label="搜索"]`, { hidden: true, timeout: 8000 });
    await waitForText(page, "已收到：品牌视觉稿整理", 10000);

    await openSearch();
    // 只在弹窗内点「项目」Tab，避免命中侧栏同名入口。
    const switched = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"][aria-label="搜索"]');
      if (!dialog) return false;
      const tab = [...dialog.querySelectorAll("button")].find(node => (node.textContent || "").trim() === "项目");
      if (!tab) return false;
      tab.click();
      return true;
    });
    assert.ok(switched, "搜索弹窗应能切到「项目」Tab");
    await page.waitForFunction(() => {
      const dialog = document.querySelector('[role="dialog"][aria-label="搜索"]');
      return Boolean(dialog && dialog.innerText.includes("品牌升级专项"));
    }, { timeout: 8000 });
    await clickInSearch("品牌升级专项");
    await page.waitForSelector(`${DIALOG}[aria-label="搜索"]`, { hidden: true, timeout: 8000 });
    await waitForText(page, "品牌升级专项", 10000);
  }, opts);
});

test("删除审批演示使用普通任务入口，审批不调用 API，真实模式不显示该任务", { timeout: 90000 }, async () => {
  const taskTitle = "删除审批演示";
  for (const [decision, result] of [["拒绝", "已拒绝删除。"], ["允许本次", "已允许本次删除。"]]) {
    await withPage(browser, app, async ({ page, errors }) => {
      const apiRequests = [];
      page.on("request", request => {
        if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.method());
      });
      await revealBar(page);
      assert.deepEqual(await page.$$eval(".demo-mode-bar button, .demo-mode-bar a",
        controls => controls.map(control => control.textContent.trim())), ["退出演示模式"]);
      assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null);

      // 待确认徽标样式（Figma 101:1826）：浅蓝底蓝字、4px 圆角，菜单行 40 高 / 8px 间距 / 内边距一致
      await page.waitForFunction(title => [...document.querySelectorAll('[role="button"] *')].some(node =>
        node.children.length === 0 && node.textContent?.trim() === title), { timeout: 5000 }, taskTitle);
      const pendingBadge = await page.evaluate(title => {
        const label = [...document.querySelectorAll('[role="button"] *')].find(node =>
          node.children.length === 0 && node.textContent?.trim() === title);
        const row = label?.closest('[role="button"]');
        const badge = row?.querySelector('[data-slot="badge"]');
        const wrapper = badge?.parentElement;
        if (!row || !badge || !wrapper) return null;
        const styleOf = el => {
          const style = getComputedStyle(el);
          return {
            height: Math.round(el.getBoundingClientRect().height),
            width: el.getBoundingClientRect().width,
            background: style.backgroundColor,
            color: style.color,
            radius: style.borderRadius,
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            lineHeight: style.lineHeight,
            padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
            columnGap: style.columnGap,
          };
        };
        return { row: styleOf(row), wrapper: styleOf(wrapper), badge: styleOf(badge), text: badge.textContent?.trim() };
      }, taskTitle);
      assert.ok(pendingBadge, "应渲染待确认任务行");
      assert.equal(pendingBadge.text, "待确认");
      assert.equal(pendingBadge.badge.background, "rgb(235, 244, 255)", "待确认徽标浅蓝底 #EBF4FF");
      assert.equal(pendingBadge.badge.color, "rgb(30, 99, 245)", "待确认徽标蓝字 #1E63F5");
      assert.equal(pendingBadge.badge.radius, "4px");
      assert.equal(pendingBadge.badge.fontSize, "12px");
      assert.equal(pendingBadge.badge.fontWeight, "400");
      assert.equal(pendingBadge.badge.lineHeight, "20px");
      assert.deepEqual(pendingBadge.badge.padding, ["1px", "4px", "1px", "4px"]);
      assert.equal(pendingBadge.badge.height, 22);
      assert.deepEqual(pendingBadge.wrapper.padding, ["0px", "4px", "0px", "4px"], "徽标外层左右各 4px");
      assert.equal(pendingBadge.row.height, 40);
      assert.equal(pendingBadge.row.radius, "8px");
      assert.deepEqual(pendingBadge.row.padding, ["8px", "4px", "8px", "12px"]);
      assert.equal(pendingBadge.row.columnGap, "8px", "菜单行间距 8px");

      assert.ok(await clickSidebarTask(page, taskTitle));
      await waitForText(page, "允许删除「旧版销售报表.xlsx」内容吗？");
      await waitForText(page, "正在等待删除审批");
      await waitForText(page, "好的，我会先去找这个文件。");
      assert.equal(await page.$('[data-testid="local-deletion-process"] button'), null);
      assert.ok(await page.$('[data-testid="local-deletion-process"] .tool-loading'));
      await waitForText(page, "这是演示示例，批准或拒绝都不会删除文件。");
      const fullReply = result + "仅演示审批结果，文件未删除。";
      await page.evaluate(reply => {
        window.demoReplyFrames = [];
        const observer = new MutationObserver(() => {
          const node = document.querySelector(".conversation-messages .acrt");
          const text = node?.textContent?.trim() ?? "";
          if (!text || !reply.startsWith(text)) return;
          window.demoReplyFrames.push({ text, actions: Boolean(node.closest(".group\\/ai")?.querySelector(".ac-actions")) });
          if (text === reply) observer.disconnect();
        });
        observer.observe(document.querySelector(".conversation-messages"), { subtree: true, childList: true, characterData: true });
      }, fullReply);
      assert.ok(await clickText(page, decision));
      await waitForText(page, fullReply);
      const frames = await page.evaluate(() => window.demoReplyFrames);
      assert.ok(frames.some(frame => frame.text.length < fullReply.length && !frame.actions));
      assert.equal(frames.at(-1)?.text, fullReply);
      await waitForText(page, "用时 ");
      const replyTime = () => page.$eval(".conversation-messages .ac-actions .tabular-nums", node => node.textContent);
      await page.waitForSelector(".conversation-messages .ac-actions .tabular-nums");
      const visibleTime = await replyTime();
      assert.match(visibleTime, /^\d{2}:\d{2}$/);
      assert.equal(await page.$('button[aria-label="重新生成"]'), null);
      assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null);
      assert.deepEqual(apiRequests, []);

      // 演示模式刷新回到初始 mock：审批结果不落盘，演示任务回到待审批初始态。
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForHome(page);
      assert.ok(await clickSidebarTask(page, taskTitle));
      await waitForText(page, "允许删除「旧版销售报表.xlsx」内容吗？");
      assert.ok(await page.$('[data-testid="deletion-approval-card"]'), "刷新后演示审批回到待审批初始态");
      assert.deepEqual(apiRequests, []);

      await enterRealMode(page);
      await waitForHome(page);
      assert.equal(await clickSidebarTask(page, taskTitle), false);
      assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null);
      assert.deepEqual(errors, []);
    }, { ...opts, isolated: true });
  }
});

test("直接输入删除审批演示进入普通对话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const title = "删除审批演示";
    assert.ok(await sendMessage(page, title));
    await waitForCalls(mock, 1);
    await waitForText(page, `已收到：${title}`);
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null);
  }, { ...opts, isolated: true });
});
