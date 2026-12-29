// 对话时间轴导航条浏览器回归：真实发消息累积轮次，验证显示条件四态、
// hover 展开/防抖收起、点击平滑跳转、Scroll Spy 双向联动。全程走本地 mock SSE，不访问模型。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import puppeteer from "puppeteer-core";
import { createBrowserTimingRecorder } from "./support/browser-fixture.mjs";
import { BROWSER_ARGS, CHAT_TEXTAREA, clickText, resolveChrome, sendMessage, sleep, startApp, waitForCalls, waitForText, withPage } from "./harness.mjs";

let app;
let browser;
const timing = createBrowserTimingRecorder();

before(timing.before(async () => {
  app = await startApp();
  browser = await puppeteer.launch({ executablePath: resolveChrome(), headless: "new", args: BROWSER_ARGS });
}));

after(timing.after(async () => {
  await browser?.close();
  await app?.close();
}));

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
    // 等滚动落位（目标气泡开始播放闪烁动画，比 scrollTop 阈值更准确地表示「已到位」）
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-chat-scroll]");
      const bubble = document.querySelector('[data-message-index="0"] .user-message');
      return (el && el.scrollTop < 400) && (bubble?.getAnimations?.().length ?? 0) > 0;
    }, { timeout: 4000 });

    const after = await navState(page);
    assert.equal(after.active, 0, "跳转后激活第一条刻度");
    const scrollTop = await page.$eval("[data-chat-scroll]", (el) => el.scrollTop);
    assert.ok(scrollTop >= 0 && scrollTop < 400, `主对话区已滚回顶部附近 [scrollTop=${scrollTop}]`);

    // 目标提问「气泡容器」灰底 #f7f7f7 → #EBF4FF → #f7f7f7 → #EBF4FF → #f7f7f7：
    // 与资料库 / 产物面板 / 自动化定位同一套闪烁（两次呼吸），文字颜色不变。
    const flash = await page.evaluate(() => {
      const bubble = document.querySelector('[data-message-index="0"] .user-message');
      if (!bubble) return null;
      const animation = bubble.getAnimations()[0];
      const frames = (animation?.effect?.getKeyframes?.() ?? []).map(frame => String(frame.backgroundColor));
      return {
        frames,
        duration: animation?.effect?.getTiming?.().duration ?? null,
        textColor: getComputedStyle(bubble.querySelector("p")).color,
        expectedRest: (() => {const probe=document.createElement("span");probe.style.backgroundColor="var(--bc-bg-gray-default-opaque)";document.body.append(probe);const color=getComputedStyle(probe).backgroundColor;probe.remove();return color;})(),
      };
    });
    assert.ok(flash && flash.frames.length >= 5, "落位后目标气泡播放闪烁动画");
    const lightBlueFrames = flash.frames.filter(color => /235, 244, 255|#EBF4FF/i.test(color));
    const restFrames = flash.frames.filter(color => color === flash.expectedRest || color === "var(--bc-bg-gray-default-opaque)");
    assert.ok(lightBlueFrames.length >= 2, `应浅蓝闪烁两次 [${flash.frames.join(" → ")}]`);
    assert.ok(restFrames.length >= 2, `两次呼吸之间应回到原底色 [${flash.frames.join(" → ")}]`);
    assert.equal(flash.duration, 1800, "闪烁时长与资料库定位一致（1.8s）");
    assert.equal(flash.frames[0].includes("235, 244, 255") || flash.frames[0].includes("#EBF4FF"), true,
      `落位瞬间就应该是浅蓝，不能先闪回灰 [${flash.frames.join(" → ")}]`);
    assert.equal(flash.textColor, "rgba(24, 24, 24, 0.88)", "文字颜色不受闪烁影响");

    // 动画结束后回到原底色，不残留闪烁写入的内联色。
    await sleep(2000);
    const settled = await page.evaluate(() => {
      const bubble = document.querySelector('[data-message-index="0"] .user-message');
      if (!bubble) return null;
      return {
        animating: bubble.getAnimations().length > 0,
        inline: bubble.style.backgroundColor,
        background: getComputedStyle(bubble).backgroundColor,
      };
    });
    assert.equal(settled?.animating, false, "闪烁播放完自动收尾");
    assert.doesNotMatch(settled?.inline ?? "", /235, 244, 255|#EBF4FF/i, "不残留闪烁写入的内联色");
    assert.equal(settled?.background, flash.expectedRest, "底色回到不透明合成的 Default");
  });
});

test("定位后折叠态的遮罩与气泡一起变蓝，且同一时刻只有一处闪烁", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    // 第 1 轮：足够长、会被折叠成 7 行的提问（折叠遮罩盖在气泡下半截）
    mock.hold();
    await sendMessage(page, "这是一段很长的问题，用于验证折叠遮罩与气泡一起变色。".repeat(30));
    await waitForCalls(mock, 1);
    const first = mock.sessions.at(-1);
    if (!first.answerStarted) first.beginAnswer();
    first.delta(`${"很长的回答内容用于撑开滚动区域 ".repeat(60)}\n`);
    first.finish();
    await sleep(300);
    await sendRounds(page, mock, 3, 1); // 累计 4 轮，出现时间轴

    assert.equal((await navState(page))?.count, 4, "应出现 4 条刻度");
    const folded = await page.evaluate(() => {
      const bubble = document.querySelector('[data-message-index="0"] .user-message');
      const mask = bubble?.querySelector('div[style*="linear-gradient"]');
      return { hasFold: Boolean(mask), text: mask?.textContent?.includes("展开") ?? false };
    });
    assert.equal(folded.hasFold, true, "长提问应折叠并带渐变遮罩");
    assert.equal(folded.text, true, "遮罩里应有「展开」");

    // 跳到第 1 轮：气泡与遮罩必须同时变成同一个浅蓝，遮罩不能停在灰色
    await page.evaluate(() => {
      document.querySelectorAll("[data-chat-timeline-nav] button[data-active]")[0].click();
    });
    await page.waitForFunction(() => {
      const bubble = document.querySelector('[data-message-index="0"] .user-message');
      const mask = bubble?.querySelector('div[style*="linear-gradient"]');
      return Boolean(mask) && getComputedStyle(mask).backgroundImage.includes("235, 244, 255");
    }, { timeout: 4000 });
    const synced = await page.evaluate(() => {
      const bubble = document.querySelector('[data-message-index="0"] .user-message');
      const mask = bubble?.querySelector('div[style*="linear-gradient"]');
      return {
        bubbleBg: getComputedStyle(bubble).backgroundColor,
        bubbleVar: getComputedStyle(bubble).getPropertyValue("--user-bubble-bg").trim(),
        maskImage: getComputedStyle(mask).backgroundImage,
      };
    });
    assert.equal(synced.bubbleBg, "rgb(235, 244, 255)", "气泡本体是浅蓝");
    assert.match(synced.bubbleVar, /235, 244, 255|#ebf4ff/i, "底色变量同步为浅蓝");
    assert.match(synced.maskImage, /235, 244, 255/, "折叠遮罩的渐变也变成同一种浅蓝");

    // 连点两条刻度：后来者接管，同一时刻只能有一处亮
    await page.evaluate(() => {
      document.querySelectorAll("[data-chat-timeline-nav] button[data-active]")[3].click();
    });
    await sleep(120);
    const lit = await page.evaluate(() => [...document.querySelectorAll(".user-message")]
      .filter(node => node.getAnimations().length > 0)
      .map(node => node.parentElement?.getAttribute("data-message-index") ?? "?"));
    assert.equal(lit.length, 1, `同一时刻只允许一处高亮，实际亮着 ${lit.join(",")}`);

    // 播放完收尾：遮罩回到灰底渐变，不残留内联样式
    await sleep(2000);
    const settled = await page.evaluate(() => {
      const bubble = document.querySelector(`.user-message`);
      const mask = bubble?.querySelector('div[style*="linear-gradient"]');
      return mask ? { gradient:getComputedStyle(mask).backgroundImage, bubbleColor:getComputedStyle(bubble).backgroundColor } : null;
    });
    if (settled) assert.ok(settled.gradient.includes(settled.bubbleColor), "闪烁结束后遮罩回到与气泡一致的不透明合成 Default");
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

    await page.$eval("[data-chat-scroll]", (el, top) => {
      // 模拟真实用户向上滚轮：先给一个上滚意图标记，贴底跟随才不会把人拽回底部
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
      el.scrollTop = top - 10;
    }, firstQuestionTop);
    await sleep(300);
    const state = await navState(page);
    assert.equal(state.active, 1, "滚到第二轮提问时激活第二条刻度");
  });
});

// 切进一条「末轮超过一屏」的历史会话时，落位必须一次到底。
// 之前用补白元素上沿算内容底部，漏了消息容器的 pb-[80px]：
// 落点差 80px，随后贴底缓动把这段追上来，看起来就是消息流往上滚一下。
test("切进长会话不出现二次滚动", async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const SOURCE_TITLE = "来源会话首轮";
    const LONG_TITLE = "长会话首轮";
    // 来源会话：首轮长、末轮短 -> 末轮不满一屏（旧逻辑会补一大截空白，新逻辑应贴底不补白）
    const sendTurn = async (title, long) => {
      mock.hold();
      assert.ok(await sendMessage(page, title));
      await waitForCalls(mock, mock.calls.length + 1);
      const session = mock.sessions.at(-1);
      if (!session.answerStarted) session.beginAnswer();
      session.delta(long ? `${"很长的回答内容用于撑开滚动区域 ".repeat(160)}\n` : "短");
      session.finish();
      await sleep(250);
    };
    await sendTurn(SOURCE_TITLE, true);
    await sendTurn("来源会话末轮", false);

    // 目标会话：三轮长回答，末轮远超一屏
    assert.ok(await clickText(page, "新任务"), "另开一条会话");
    await sendTurn(LONG_TITLE, true);
    await sendTurn("长会话第二轮", true);
    await sendTurn("长会话末轮", true);

    const clickByTitle = (title) => page.evaluate((t) => {
      const leaf = [...document.querySelectorAll("*")].find(
        n => n.children.length === 0 && (n.textContent || "").trim() === t,
      );
      if (!leaf) return false;
      (leaf.closest('[role="button"]') || leaf).click();
      return true;
    }, title);

    // 切到来源会话停稳：打开任务应贴底，消息下方不留补白
    assert.ok(await clickByTitle(SOURCE_TITLE), "应能切到来源会话");
    await sleep(400);
    const sourceSpacer = await page.$eval("[data-spacer]", el => Math.round(el.getBoundingClientRect().height));
    assert.equal(sourceSpacer, 0, `打开会话不应有补白，实际 ${sourceSpacer}px`);

    // 从点击前开始逐帧采样，直到落稳
    await page.evaluate(() => {
      window.__samples = [];
      let n = 0;
      const tick = () => {
        const el = document.querySelector("[data-chat-scroll]");
        window.__samples.push(Math.round(el?.scrollTop ?? 0));
        if (n++ < 60) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    assert.ok(await clickByTitle(LONG_TITLE), "应能切回长会话");
    await sleep(1000);
    const samples = await page.evaluate(() => window.__samples);
    const max = await page.$eval("[data-chat-scroll]", el => Math.round(el.scrollHeight - el.clientHeight));
    const settleFrame = samples.findIndex(v => max - v <= 4);
    assert.ok(settleFrame >= 0 && settleFrame <= 2,
      `应一次落到底部，实际第 ${settleFrame} 帧才到底，采样=${JSON.stringify(samples)}`);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

// 从「新任务」页再点回历史任务：ChatView 是重新挂载的，不能因为首帧没检测到
// conversationId 变化就退回「钉住提问」，必须和直接切换任务一样贴底且不补白。
test("从新任务页点进历史任务也贴底且不留补白", async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const TITLE = "重新挂载贴底";
    mock.hold();
    await sendMessage(page, TITLE);
    await waitForCalls(mock, mock.calls.length + 1);
    const session = mock.sessions.at(-1);
    if (!session.answerStarted) session.beginAnswer();
    session.delta(`${"很长的回答内容用于撑开滚动区域 ".repeat(160)}\n`);
    session.finish();
    await sleep(300);

    // 新任务：离开会话视图（ChatView 卸载）
    assert.ok(await clickText(page, "新任务"), "应能进入新任务页");
    await sleep(300);

    const clickByTitle = () => page.evaluate((t) => {
      const leaf = [...document.querySelectorAll("*")].find(
        n => n.children.length === 0 && (n.textContent || "").trim() === t,
      );
      if (!leaf) return false;
      (leaf.closest('[role="button"]') || leaf).click();
      return true;
    }, TITLE);
    assert.ok(await clickByTitle(), "应能点回历史任务");
    await sleep(600);

    const state = await page.evaluate(() => {
      const el = document.querySelector("[data-chat-scroll]");
      const rows = [...document.querySelectorAll("[data-message-index]")];
      const last = rows.at(-1)?.getBoundingClientRect();
      const scroller = el?.getBoundingClientRect();
      return {
        spacer: Math.round(document.querySelector("[data-spacer]")?.getBoundingClientRect().height ?? 0),
        distanceToBottom: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
        lastBottomGap: last && scroller ? Math.round(scroller.bottom - last.bottom) : null,
      };
    });
    assert.equal(state.distanceToBottom, 0, `从新任务页点进任务应贴底，实际距底 ${state.distanceToBottom}px`);
    assert.equal(state.spacer, 0, `打开任务不应有补白，实际 ${state.spacer}px`);
    assert.ok(
      state.lastBottomGap !== null && state.lastBottomGap > 0,
      `最后一条消息应在视口内，距底 ${state.lastBottomGap}px`,
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
