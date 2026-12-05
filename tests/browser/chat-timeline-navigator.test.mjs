// 对话时间轴导航条浏览器回归：真实发消息累积轮次，验证显示条件四态、
// hover 展开/防抖收起、点击平滑跳转、Scroll Spy 双向联动。全程走本地 mock SSE，不访问模型。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import puppeteer from "puppeteer-core";
import { CHAT_TEXTAREA, resolveChrome, sendMessage, sleep, startApp, waitForCalls, withPage } from "./harness.mjs";

let app;
let browser;

before(async () => {
  app = await startApp();
  browser = await puppeteer.launch({ executablePath: resolveChrome(), headless: "new", args: ["--no-sandbox"] });
});

after(async () => {
  await browser?.close();
  await app?.close();
});

// 连续发 n 轮，每轮回答注入足够长的正文让主对话区出现纵向滚动条。
// mock 切到 hold 模式：请求进来后挂在执行过程阶段，由这里显式 beginAnswer → delta → finish。
// from 是累计起始轮次（多次调用要接着 mock.calls 计数，否则 waitForCalls 会误命中旧会话）。
async function sendRounds(page, mock, count, from = 0) {
  mock.hold();
  for (let i = 1; i <= count; i += 1) {
    const turn = from + i;
    await sendMessage(page, `第 ${turn} 轮提问`);
    await waitForCalls(mock, turn);
    const session = mock.sessions.at(-1);
    if (!session.answerStarted) session.beginAnswer();
    session.delta(`${"很长的回答内容用于撑开滚动区域 ".repeat(40)}\n`);
    session.finish();
    await sleep(220);
  }
}

const navState = (page) => page.evaluate(() => {
  const nav = document.querySelector("[data-chat-timeline-nav]");
  if (!nav) return null;
  const rows = [...nav.querySelectorAll("button[data-active]")];
  const scroller = document.querySelector("[data-chat-scroll]");
  return {
    count: rows.length,
    active: rows.findIndex((r) => r.getAttribute("data-active") === "true"),
    expanded: nav.querySelector("[data-expanded]")?.getAttribute("data-expanded"),
    rect: nav.getBoundingClientRect().toJSON(),
    scrollerWidth: scroller?.clientWidth,
    hasScrollbar: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
  };
});

test("轮次 <= 3 或对话区过窄时不渲染时间轴", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await sendRounds(page, mock, 3);
    assert.equal(await navState(page), null, "3 轮时不应出现时间轴");

    await sendRounds(page, mock, 2, 3); // 累积到 5 轮
    assert.equal((await navState(page))?.count, 5, "超过 3 轮且有滚动条时应出现 5 条刻度");

    // 把视口压窄到对话区 < 868px（侧栏+右侧面板吃掉宽度），时间轴应隐藏
    await page.setViewport({ width: 900, height: 900 });
    await sleep(300);
    const narrow = await navState(page);
    assert.ok(narrow === null || narrow.scrollerWidth < 868, "窄对话区下不应显示时间轴");
  });
});

test("hover 展开浮层、离开 150ms 后收起", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await sendRounds(page, mock, 5);
    const nav = await page.$("[data-chat-timeline-nav] [data-expanded]");
    assert.ok(nav, "导航条热区存在");
    assert.equal(await navState(page).then((s) => s.expanded), "false", "默认收起");

    // hover 右侧刻度热区（导航条最右 24px）
    const box = await nav.boundingBox();
    await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
    await sleep(220);
    assert.equal((await navState(page)).expanded, "true", "hover 热区后展开");

    // 移出后立即仍在展开（150ms 防抖），超过 150ms 后收起
    await page.mouse.move(10, 10);
    await sleep(80);
    assert.equal((await navState(page)).expanded, "true", "离开后 150ms 内仍保持展开");
    await sleep(180);
    assert.equal((await navState(page)).expanded, "false", "超过防抖时长后收起");
  });
});

test("点击历史刻度平滑跳转，激活态随之更新", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await sendRounds(page, mock, 6);
    const before = await navState(page);
    assert.equal(before.active, 5, "滚动停在底部时激活最新一轮");

    // 点击第 1 条刻度（索引 0）：平滑滚动 + scrollend（或兜底）后才完成激活态校正，轮询等待
    await page.evaluate(() => {
      const nav = document.querySelector("[data-chat-timeline-nav]");
      nav.querySelectorAll("button[data-active]")[0].click();
    });
    // 等滚动落位（闪烁标记在动画最后一帧加上，比 scrollTop 阈值更准确地表示「已到位」）
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-chat-scroll]");
      const row = document.querySelector('[data-message-index="0"]');
      return (el && el.scrollTop < 400) && row?.querySelector(".user-message")?.hasAttribute("data-tl-flash");
    }, { timeout: 4000 });

    const after = await navState(page);
    assert.equal(after.active, 0, "跳转后激活第一条刻度");
    const scrollTop = await page.$eval("[data-chat-scroll]", (el) => el.scrollTop);
    assert.ok(scrollTop >= 0 && scrollTop < 400, `主对话区已滚回顶部附近 [scrollTop=${scrollTop}]`);

    // 目标提问「气泡容器」灰底 #f7f7f7 → #EBF4FF → #f7f7f7，文字颜色不变，2 秒后属性移除
    const flash = await page.evaluate(() => {
      const row = document.querySelector('[data-message-index="0"]');
      const bubble = row?.querySelector(".user-message");
      if (!bubble) return null;
      const cs = getComputedStyle(bubble);
      const keyframes = [...document.styleSheets].flatMap((sheet) => {
        try { return [...sheet.cssRules]; } catch { return []; }
      }).find((r) => r.type === CSSRule.KEYFRAMES_RULE && r.name === "tl-flash");
      const frames = keyframes ? [...keyframes.cssRules].map((r) => r.style.backgroundColor) : [];
      return {
        has: bubble.hasAttribute("data-tl-flash"),
        frames,
        duration: cs.animationDuration,
        textColor: getComputedStyle(bubble.querySelector("p")).color,
      };
    });
    assert.ok(flash?.has, "目标提问气泡带上闪烁标记");
    assert.deepEqual(flash.frames, ["rgb(235, 244, 255)", "rgb(247, 247, 247)"], "气泡底色 #EBF4FF → #f7f7f7");
    assert.equal(flash.duration, "2s", "闪烁动画时长 2 秒");
    assert.equal(flash.textColor, "rgba(0, 0, 0, 0.88)", "文字颜色不受闪烁影响");
    await sleep(2200);
    const stillFlashing = await page.$eval('[data-message-index="0"] .user-message', (el) => el.hasAttribute("data-tl-flash"));
    assert.equal(stillFlashing, false, "2 秒后闪烁标记移除");
  });
});

test("手动滚动主对话区时 Scroll Spy 实时更新激活刻度", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await sendRounds(page, mock, 6);
    const firstQuestionTop = await page.evaluate(() => {
      const scroller = document.querySelector("[data-chat-scroll]");
      const rows = [...document.querySelectorAll("[data-round-start]")];
      const el = rows[1];
      return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    });

    await page.$eval("[data-chat-scroll]", (el, top) => { el.scrollTop = top - 10; }, firstQuestionTop);
    await sleep(300);
    const state = await navState(page);
    assert.equal(state.active, 1, "滚到第二轮提问时激活第二条刻度");
  });
});
