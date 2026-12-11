// 智能自动跟随（Smart Auto-Scroll）浏览器回归：
// 1) 流式输出内容变高时，若滚动条在底部附近（80px 内），容器自动跟到底部（缓动逐帧追，不是瞬时吸附）；
// 2) 用户主动往上滚：立即暂停跟随，后续内容长高也不再把人拽回底部；
// 3) 用户自己滚回底部后恢复跟随；
// 4) 本轮回答超过一屏后自动从「钉住提问」接管为贴底跟随，提问随之滚出视口（无需用户手动滚）。
// 全程走本地 mock SSE，不访问模型。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sendMessage, sleep, waitForCalls, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { PARAGRAPH, metrics, scrollToBottom, scrollUpBy, waitForSettled } from "./support/chat-scroll-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("流式输出贴底时自动跟随，用户上滚立即暂停，回到底部后恢复", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    // 视口压低一些，打字机更快把内容撑过一屏
    await page.setViewport({ width: 1440, height: 620, deviceScaleFactor: 1 });
    mock.hold();
    await sendMessage(page, "自动跟随测试");
    const session = await waitForCalls(mock, 1);
    if (!session.answerStarted) session.beginAnswer();
    // 一次性灌入正文：后续「内容长高」全部来自打字机揭示，正好模拟逐字输出
    for (let i = 0; i < 6; i += 1) session.delta(PARAGRAPH);

    // 等它撑出滚动条
    const start = Date.now();
    while (Date.now() - start < 15000) {
      const m = await metrics(page);
      if (m.scrollHeight > m.clientHeight + 300) break;
      await sleep(200);
    }
    const grown = await metrics(page);
    assert.ok(grown.scrollHeight > grown.clientHeight + 300, `内容应撑出滚动条 [${JSON.stringify(grown)}]`);

    // 用户滚到底部 → 进入跟随姿态
    await scrollToBottom(page);
    await sleep(300);
    const anchorTop = (await metrics(page)).scrollTop;

    // 1) 打字机继续输出：不落下一屏，且滚动位置持续下移（缓动跟随）
    const samples = [];
    for (let i = 0; i < 8; i += 1) {
      samples.push(await metrics(page));
      await sleep(150);
    }
    const following = samples.filter((s) => s.distanceToBottom < 80);
    assert.ok(following.length >= 6, `跟随期间应基本贴着底部，实际 ${following.length}/${samples.length} 次在 80px 内`);
    const followed = await waitForSettled(page);
    assert.ok(
      followed.distanceToBottom <= 2,
      `内容停长后应完全贴底，实际距底 ${followed.distanceToBottom}px`,
    );
    assert.ok(followed.scrollTop > anchorTop, "跟随期间滚动位置应持续下移");

    // 2) 用户往上滚：立即暂停，后续内容长高也不能把人拽回底部
    //    （此时可能已经打完，重新开一段流式继续长高，确保「暂停期间内容确实在变高」）
    await scrollUpBy(page, 240);
    await sleep(200);
    const pausedAt = (await metrics(page)).scrollTop;
    const pausedHeight = (await metrics(page)).scrollHeight;
    session.delta(PARAGRAPH);
    session.delta(PARAGRAPH);
    await sleep(1600);
    const paused = await metrics(page);
    assert.ok(
      Math.abs(paused.scrollTop - pausedAt) <= 1,
      `用户上滚后滚动位置不应被改动：暂停在 ${pausedAt}，实际 ${paused.scrollTop}`,
    );
    assert.ok(paused.scrollHeight > pausedHeight, "暂停期间内容应仍在长高（否则等于没测）");
    assert.ok(paused.distanceToBottom > 80, "暂停期间应保持在离底部较远的历史位置");

    // 3) 用户自己滚回底部 → 恢复跟随
    await scrollToBottom(page);
    await sleep(300);
    session.delta(PARAGRAPH);
    session.delta(PARAGRAPH);
    const resumed = await waitForSettled(page);
    assert.ok(
      resumed.distanceToBottom <= 2,
      `滚回底部后应恢复跟随，实际距底 ${resumed.distanceToBottom}px`,
    );

    session.finish();
    await sleep(400);
  });
});

test("本轮回答超过一屏后自动接管贴底跟随，提问随之滚出视口", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.setViewport({ width: 1440, height: 620, deviceScaleFactor: 1 });
    mock.hold();
    await sendMessage(page, "自动接管测试");
    const session = await waitForCalls(mock, 1);
    if (!session.answerStarted) session.beginAnswer();
    for (let i = 0; i < 6; i += 1) session.delta(PARAGRAPH);

    // 全程不手动滚动：内容长过一屏后应自己接管，一路贴到底
    const begin = Date.now();
    while (Date.now() < begin + 15000) {
      const m = await metrics(page);
      if (m.scrollHeight > m.clientHeight + 300) break;
      await sleep(200);
    }
    const settled = await waitForSettled(page);
    assert.ok(settled.scrollHeight > settled.clientHeight + 300, `内容应超过一屏 [${JSON.stringify(settled)}]`);
    assert.ok(settled.scrollTop > 0, "超过一屏后应自动向下滚动，而不是把提问钉在原地");
    assert.ok(
      settled.distanceToBottom <= 2,
      `接管后应一路跟到底，实际距底 ${settled.distanceToBottom}px`,
    );

    // 提问已随跟随滚出视口顶部
    const geometry = await page.evaluate(() => {
      const scroller = document.querySelector("[data-chat-scroll]");
      const row = document.querySelector('[data-message-index="0"]');
      if (!scroller || !row) return null;
      return { rowTop: row.getBoundingClientRect().top, viewportTop: scroller.getBoundingClientRect().top };
    });
    assert.ok(geometry, "应能找到首条提问行");
    assert.ok(
      geometry.rowTop < geometry.viewportTop,
      `提问应滚出视口（rowTop ${geometry.rowTop} < 视口顶 ${geometry.viewportTop}）`,
    );

    session.finish();
    await sleep(400);
  });
});

test("接管后内容长高快于缓动也不会中途停跟", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.setViewport({ width: 1440, height: 620, deviceScaleFactor: 1 });
    mock.hold();
    await sendMessage(page, "跟随稳定性测试");
    const session = await waitForCalls(mock, 1);
    if (!session.answerStarted) session.beginAnswer();

    // 一次灌一大段：内容长高的速度会明显快于每帧 30% 的缓动，
    // 距离底部会短暂超过 80px —— 这种情况属于「在追」，不能判成用户离开而停跟。
    for (let i = 0; i < 8; i += 1) {
      session.delta(PARAGRAPH);
      await sleep(40);
    }

    // 打字机揭示期间持续采样：一旦接管，之后每次采样都应比上一次更靠下（或已贴底），
    // 且不允许出现「scrollTop 定住不动、内容却还在长」的停跟状态。
    let stuck = 0;
    let prev = await metrics(page);
    for (let i = 0; i < 30; i += 1) {
      await sleep(200);
      const now = await metrics(page);
      const grew = now.scrollHeight > prev.scrollHeight;
      const moved = Math.abs(now.scrollTop - prev.scrollTop) > 1;
      if (grew && !moved && now.distanceToBottom > 80) stuck += 1;
      prev = now;
    }
    const settled = await waitForSettled(page);
    assert.equal(stuck, 0, `${stuck} 次采样出现「内容长高但滚动停住且远离底部」，跟随不应中途停`);
    assert.ok(
      settled.distanceToBottom <= 2,
      `最终应贴底，实际距底 ${settled.distanceToBottom}px`,
    );

    session.finish();
    await sleep(400);
  });
});

// 真实预览里的坑：执行过程收起 / 占位块被替换时内容会变短，浏览器把 scrollTop 夹紧往下，
// 以前这种「没有用户输入却变小」被当成上滚，跟随从此永久暂停（回复很长却不跟着滚）。
