// 内容变短被夹紧、底部留白：贴底跟随的边界条件。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sendMessage, sleep, waitForCalls, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { PARAGRAPH, metrics, scrollToBottom, waitForSettled } from "./support/chat-scroll-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("内容变短被夹紧不会被误判成用户上滚，之后仍然跟着滚", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.setViewport({ width: 1440, height: 620, deviceScaleFactor: 1 });
    mock.hold();
    await sendMessage(page, "内容变短测试");
    const session = await waitForCalls(mock, 1);
    if (!session.answerStarted) session.beginAnswer();
    for (let i = 0; i < 6; i += 1) session.delta(PARAGRAPH);

    const begin = Date.now();
    while (Date.now() < begin + 15000) {
      const m = await metrics(page);
      if (m.scrollHeight > m.clientHeight + 300) break;
      await sleep(200);
    }
    await waitForSettled(page);

    // 尾部插一段 600px 占位（模拟执行过程/生成中占位块），贴底；再撤掉——内容变短，
    // scrollTop 会被夹紧往下，delta < 0 但没有用户输入。
    await page.evaluate(() => {
      const content = document.querySelector(".conversation-messages");
      const probe = document.createElement("div");
      probe.id = "shrink-probe";
      probe.style.height = "600px";
      content.appendChild(probe);
    });
    await scrollToBottom(page);
    await sleep(300);
    const expanded = await metrics(page);
    await page.evaluate(() => document.getElementById("shrink-probe")?.remove());
    await sleep(400);
    const shrunk = await metrics(page);
    assert.ok(
      shrunk.scrollTop < expanded.scrollTop - 100,
      `占位撤掉后滚动位置应被夹紧下移（${expanded.scrollTop} → ${shrunk.scrollTop}）`,
    );

    // 之后继续输出：仍然要跟到底（误判成上滚的话这里会停在半路）
    session.delta(PARAGRAPH);
    session.delta(PARAGRAPH);
    const settled = await waitForSettled(page);
    assert.ok(
      settled.distanceToBottom <= 2,
      `内容变短后仍应保持跟随，实际距底 ${settled.distanceToBottom}px`,
    );

    session.finish();
    await sleep(400);
  });
});

test("底部留白至少 80px，最新一行不会压在悬浮的回到底部按钮下", async () => {  await withPage(browser, app, async ({ page, mock }) => {
    mock.hold();
    await sendMessage(page, "底部留白检查");
    const session = await waitForCalls(mock, 1);
    if (!session.answerStarted) session.beginAnswer("短回答。");
    await sleep(400);

    const padding = await page.evaluate(() => {
      const content = document.querySelector(".conversation-messages");
      return content ? Number.parseFloat(getComputedStyle(content).paddingBottom) : null;
    });
    assert.ok(padding !== null && padding >= 80, `底部留白应不少于 80px，实际 ${padding}px`);

    session.finish();
    await sleep(300);
  });
});
