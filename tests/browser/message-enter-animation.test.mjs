// 消息气泡入场动画浏览器回归：
// 1) 每条新消息挂载时播一次「下移 32px + 透明 → 原位」，300ms；流式重渲染不重播；
// 2) 切换会话 / 载入历史不播入场（历史消息不能整片滑进来）。
// 全程走本地 mock SSE，不访问模型。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import puppeteer from "puppeteer-core";
import { createBrowserTimingRecorder } from "./support/browser-fixture.mjs";
import { BROWSER_ARGS, clickSidebarTask, clickText, resolveChrome, sendMessage, sleep, startApp, waitForCalls, withPage } from "./harness.mjs";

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

// 页面加载后装探针：MutationObserver 记录每个新插入的 .msg-enter 元素，
// 抓的是「插入瞬间」的 computed style —— 也就是动画第一帧（下移 32px + 透明）。
async function installEnterProbe(page) {
  await page.evaluate(() => {
    window.__enters = [];
    const seen = new WeakSet();
    const record = (node) => {
      if (!(node instanceof Element)) return;
      const nodes = [];
      if (node.classList.contains("msg-enter")) nodes.push(node);
      node.querySelectorAll?.(".msg-enter").forEach((el) => nodes.push(el));
      nodes.forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        const style = getComputedStyle(el);
        const row = el.closest("[data-message-index]");
        const first = el.firstElementChild?.className ?? "";
        window.__enters.push({
          index: row?.getAttribute("data-message-index") ?? null,
          // 同一 index 上可能先后坐过「执行过程」和「AI 回答」两块，按角色区分身份
          kind: first.includes("group/user") ? "user" : first.includes("group/ai") ? "ai" : "process",
          name: style.animationName,
          duration: style.animationDuration,
          opacity: Number(style.opacity),
          // matrix(a, b, c, d, tx, ty)：第 6 个数就是还没滑上去的纵向位移
          translateY: (() => {
            const match = /matrix\(([^)]+)\)/.exec(style.transform);
            return match ? Number(match[1].split(",")[5]) : 0;
          })(),
        });
      });
    };
    new MutationObserver((records) => {
      records.forEach((mutation) => mutation.addedNodes.forEach((node) => record(node)));
    }).observe(document.body, { childList: true, subtree: true });
  });
}

const enterLog = (page) => page.evaluate(() => window.__enters ?? []);
const resetEnterLog = (page) => page.evaluate(() => { window.__enters = []; });
const msgEnterCount = (page) => page.evaluate(() => document.querySelectorAll(".msg-enter").length);

test("每条新消息只播一次入场：初始下移 32px + 透明，300ms 回到原位", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await installEnterProbe(page);
    mock.hold();
    await sendMessage(page, "入场动画第一条");
    const session = await waitForCalls(mock, 1);
    if (!session.answerStarted) session.beginAnswer();
    session.delta("第一段流式正文。");
    await sleep(450); // 等 AI 回答这一块挂载并演完入场
    // 流式继续吐字：只是重渲染，不该再出现新的入场
    const beforeMore = (await enterLog(page)).length;
    session.delta("第二段流式正文，长度足够触发一次完整重渲染。");
    await sleep(200);
    session.delta("第三段收尾。");
    await sleep(200);
    assert.equal((await enterLog(page)).length, beforeMore, "流式继续输出时不应再播入场");
    session.finish();
    await sleep(700);

    const enters = await enterLog(page);
    assert.ok(enters.length >= 2, `用户提问与 AI 回答都应播入场，实际记录 ${enters.length} 条`);

    // 同一条消息（同一个 index + 角色）只允许播一次
    const byMessage = new Map();
    enters.forEach((item) => {
      const key = `${item.index}-${item.kind}`;
      byMessage.set(key, (byMessage.get(key) ?? 0) + 1);
    });
    byMessage.forEach((count, key) => {
      assert.equal(count, 1, `${key} 这条消息播了 ${count} 次入场，重渲染不该重播`);
    });

    enters.forEach((item) => {
      assert.equal(item.name, "msgEnter", "入场的动画名应为 msgEnter");
      assert.equal(item.duration, "0.3s", "入场动画时长应为 300ms");
      assert.ok(item.opacity <= 0.9, `入场首帧应该是透明的，实际 opacity=${item.opacity}`);
      assert.ok(item.translateY > 20, `入场首帧应下移约 32px，实际 translateY=${item.translateY}`);
    });

    // 动画跑完后必须回到「不透明、无位移」——fill 用 backwards，
    // 结束后不能留 transform（否则会变成 position:fixed 子元素的包含块）。
    const settled = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll(".msg-enter")];
      return nodes.map((el) => {
        const style = getComputedStyle(el);
        return { opacity: style.opacity, transform: style.transform };
      });
    });
    assert.ok(settled.length > 0, "新消息应当带上 .msg-enter");
    settled.forEach((item) => {
      assert.equal(item.opacity, "1", "入场结束后应完全不透明");
      assert.equal(item.transform, "none", "入场结束后不应保留 transform");
    });
  });
});

test("切换会话载入历史不播入场", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await installEnterProbe(page);
    mock.hold();
    await sendMessage(page, "历史不播入场");
    const session = await waitForCalls(mock, 1);
    if (!session.answerStarted) session.beginAnswer();
    session.delta("这一轮先正常播入场。");
    session.finish();
    await sleep(600);
    assert.ok((await msgEnterCount(page)) > 0, "本轮新消息应播过入场");

    // 回首页再点回这个会话：历史消息整批挂载，不能滑入
    assert.ok(await clickText(page, "新任务"), "应能回到新任务首页");
    await sleep(300);
    await resetEnterLog(page);
    assert.ok(await clickSidebarTask(page, "历史不播入场"), "应能点回刚才的会话");
    await sleep(500);

    assert.deepEqual(await enterLog(page), [], "载入历史时不应有任何入场动画");
    assert.equal(await msgEnterCount(page), 0, "历史消息不应带 .msg-enter");
  });
});
