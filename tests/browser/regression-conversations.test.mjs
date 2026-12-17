import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, sendMessage, sleep, waitForIdle, waitForPause, waitForText, waitForActions, waitForCalls, withPage, waitForHome } from "./harness.mjs";
import { OTHER_TITLE, STREAM_PROMPT, CHUNK_1, CHUNK_2, RUNNING_SUMMARY, LATE_CHUNK, LATE_OLD_TEXT, armTimerCapture, disarmTimerCapture, fireCapturedTimers, openRetryTip, clickRetryButton, clickRetryButtonDirect, makeFailedMessage } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("后台会话完成后侧栏显示未读，打开该会话即清除", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const session = await mock.waitForSession();
    await waitForPause(page);

    assert.ok(await clickText(page, "新任务"), "生成中切到新任务");
    await waitForHome(page);

    // 切走期间让原会话正常完成：正文落到后台会话，侧栏应从未读图标提示。
    assert.equal(session.beginAnswer(CHUNK_1), true);
    assert.equal(session.finish(), true);
    await page.waitForFunction(
      () => [...document.querySelectorAll('img[aria-label="未查看"]')].length > 0,
      { timeout: 10000 },
    );

    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "从侧栏打开后台会话");
    await waitForText(page, CHUNK_1, 8000);
    await page.waitForFunction(
      () => [...document.querySelectorAll('img[aria-label="未查看"]')].length === 0,
      { timeout: 10000 },
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("删除项目：项目内正在生成的会话请求被中断，迟到正文不落地", { timeout: 90000 }, async () => {
  const PROJECT = "生成中被删项目";
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const hoverByText = async (text) => {
      const row = await page.evaluateHandle(needle => {
        const leaf = [...document.querySelectorAll("*")].find(
          node => node.children.length === 0 && (node.textContent || "").trim() === needle,
        );
        return (leaf?.closest('[role="button"]') || leaf) ?? null;
      }, text);
      assert.ok(row.asElement(), `应能在侧栏定位「${text}」`);
      await row.asElement().hover();
      await sleep(200);
    };

    // 建项目
    assert.ok(await clickText(page, "项目"), "应能进入项目页");
    assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
    await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
    await page.type('input[placeholder="请输入项目名称"]', PROJECT);
    assert.ok(await clickText(page, "确定"), "应能创建项目");
    await waitForText(page, PROJECT, 8000);

    // 从侧栏项目行的「+」在该项目里新建任务
    await hoverByText(PROJECT);
    assert.ok(await clickAria(page, `在${PROJECT}中新建任务`), "应能在项目内新建任务");

    // 这个会话开始生成并保持连接
    mock.hold();
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const session = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(session.beginAnswer(CHUNK_1), true);
    await waitForText(page, CHUNK_1, 10000);

    // 生成中删除整个项目
    await hoverByText(PROJECT);
    assert.ok(await clickAria(page, "项目更多操作"), "应能打开项目操作菜单");
    assert.ok(await clickText(page, "删除"), "应能点删除项目");
    await waitForText(page, "确定要删除此项目吗？", 8000);
    assert.ok(await clickText(page, "确定"), "应能确认删除项目");

    assert.equal(await session.waitForClientClose(10000), true, "删除项目后，项目内会话的生成请求应被中断");
    assert.equal(session.open, false);
    assert.equal(
      session.write(`data: ${JSON.stringify({ type: "message.delta", data: { text: LATE_CHUNK } })}\n\n`),
      false,
      "连接已关闭，迟到的正文写不进来",
    );

    await sleep(500);
    const body = await page.$eval("body", el => el.textContent || "");
    assert.ok(!body.includes(LATE_CHUNK), "迟到的正文不应出现在页面上");
    assert.ok(!body.includes(CHUNK_1), "项目删除后，项目内会话的内容不应还留在页面上");
    assert.ok(!body.includes(PROJECT), "被删除的项目应从侧栏和项目页消失");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：点击提示里的重试后仍在同一会话跑原任务，且不追加重复提问", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    mock.hold();
    // 点错误图标本身不会重试
    await page.click('button[aria-label="发送失败"]');
    await sleep(400);
    assert.equal(mock.calls.length, 1, "点击错误图标本身不应发出重试请求");
    const retryButton = await openRetryTip(page);
    assert.ok(retryButton, "应能打开提示并显示重试按钮");
    assert.equal(
      await retryButton.evaluate(button => button.getAttribute("data-slot")),
      "button",
      "重试应复用通用 Button 组件",
    );
    assert.equal(
      await page.$eval('[data-radix-popper-content-wrapper] > div', element => element.getAttribute("data-side")),
      "bottom",
      "失败提示应显示在错误图标下方",
    );
    const defaultStyle = await retryButton.evaluate(button => {
      const style = getComputedStyle(button);
      return { height: style.height, padding: style.padding, fontWeight: style.fontWeight, color: style.color };
    });
    assert.deepEqual(defaultStyle, { height: "24px", padding: "2px 4px", fontWeight: "400", color: "rgb(30, 99, 245)" }, "重试按钮默认态应符合 Figma");
    await retryButton.hover();
    await sleep(150);
    // hover 底色有 transition-colors，CI 上取色可能落在过渡末尾（如 rgba(235,244,255,0.992)）。
    // 只校验 RGB 分量到位、alpha 接近 1，避免过渡时序造成 flaky。
    const hoverBg = await retryButton.evaluate(button => getComputedStyle(button).backgroundColor);
    const parts = hoverBg.match(/[\d.]+/g)?.map(Number) ?? [];
    const [r, g, b] = parts;
    const alpha = parts.length >= 4 ? parts[3] : 1;
    assert.ok(
      r === 235 && g === 244 && b === 255 && alpha >= 0.95,
      `重试按钮 hover 态应为浅蓝底 #ebf4ff，实际 ${hoverBg}`,
    );
    await page.mouse.move(700, 100);
    await sleep(300);
    assert.equal(await page.$('button[aria-label="重试"]'), null, "鼠标离开图标和提示后提示应关闭");
    const retryButtonAgain = await openRetryTip(page);
    assert.ok(retryButtonAgain, "离开后应能重新 hover 打开提示");
    await retryButtonAgain.click();
    const retrySession = await mock.waitForSession();
    assert.equal(mock.calls.length, 2, "重试应新增一次请求");
    assert.equal(retrySession.body.messages.at(-1)?.content, STREAM_PROMPT, "重试应带上原提问");
    await waitForPause(page);
    assert.equal(
      await page.$$eval('button[aria-label="发送失败"]', nodes => nodes.length),
      0,
      "重试后旧的失败标记应清除",
    );
    assert.deepEqual(
      await page.$$eval(".user-message", nodes => nodes.map(node => (node.textContent || "").trim())),
      [STREAM_PROMPT],
      "重试沿用原用户消息，不追加一条重复提问",
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：用户自己再发新对话后，旧失败消息的提示里不再出现重试", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    mock.normal();
    assert.ok(await sendMessage(page, OTHER_TITLE));
    await waitForText(page, `已收到：${OTHER_TITLE}`, 10000);
    assert.equal(mock.calls.length, 2, "新对话已发出");

    // 旧消息在本轮锚点上方：像用户一样向上滚回旧消息，再 hover 错误图标
    await page.mouse.move(700, 400);
    await page.mouse.wheel({ deltaY: -600 });
    await sleep(500);
    const oldIcon = await page.$('button[aria-label="发送失败"]');
    assert.ok(oldIcon, "旧失败消息的错误图标仍在");
    await oldIcon.hover();
    await sleep(500);
    assert.equal(await page.$('button[aria-label="重试"]'), null, "旧消息提示里不再出现重试按钮");
    const tipText = await page.evaluate(() => [...document.querySelectorAll("div")]
      .filter(el => getComputedStyle(el).backgroundColor === "rgb(24, 24, 24)")
      .map(el => (el.textContent || "").trim())
      .find(text => text.includes("发送失败")) ?? "");
    assert.ok(tipText.includes("发送失败") && !tipText.includes("重试"), `提示仍在，只显示发送失败（实际：${tipText}）`);
    await oldIcon.click();
    await sleep(400);
    assert.equal(mock.calls.length, 2, "旧失败消息不能再触发重试请求");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：0ms 内切换会话，写入与请求都留在原会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    assert.ok(await clickText(page, "新任务"), "应能回到新任务");
    mock.normal();
    assert.ok(await sendMessage(page, OTHER_TITLE));
    await waitForText(page, `已收到：${OTHER_TITLE}`, 10000);
    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "应能回到失败的会话");
    await page.waitForSelector('button[aria-label="发送失败"]', { timeout: 8000 });

    mock.hold();
    const retryButton = await openRetryTip(page);
    assert.ok(retryButton, "应能打开提示并点击失败重试");
    await armTimerCapture(page, 0);
    assert.equal(await clickRetryButtonDirect(page), true, "应能点击重试按钮");
    await disarmTimerCapture(page);
    assert.ok(await clickSidebarTask(page, OTHER_TITLE), "定时器触发前切到另一个会话");
    await fireCapturedTimers(page);

    await waitForCalls(mock, 3);
    const retrySession = mock.sessions[2];
    assert.equal(retrySession.body.messages.at(-1)?.content, STREAM_PROMPT, "重试请求应仍发给原会话");
    assert.ok(!retrySession.body.messages.some((message) => message.content === OTHER_TITLE), "请求不应混入当前会话内容");
    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "应能回到原会话核对失败标记");
    assert.equal(
      await page.$$eval('button[aria-label="发送失败"]', nodes => nodes.length),
      0,
      "失败标记应在原会话清除，而不是被写到当前会话",
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：0ms 内删除原会话则不补发也不复活", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    const retryButton = await openRetryTip(page);
    assert.ok(retryButton, "应能打开提示并点击失败重试");
    await armTimerCapture(page, 0);
    assert.equal(await clickRetryButtonDirect(page), true, "应能点击重试按钮");
    await disarmTimerCapture(page);

    const row = await page.evaluateHandle((needle) => {
      const leaf = [...document.querySelectorAll("*")].find(
        (node) => node.children.length === 0 && (node.textContent || "").trim() === needle,
      );
      return (leaf?.closest('[role="button"]') || leaf) ?? null;
    }, STREAM_PROMPT);
    assert.ok(row.asElement(), "应能找到原会话");
    await row.asElement().hover();
    await sleep(200);
    assert.ok(await clickAria(page, "任务更多操作"));
    assert.ok(await clickText(page, "删除"));
    await waitForText(page, "确定删除此任务？", 8000);
    assert.ok(await clickText(page, "确定"));

    await fireCapturedTimers(page);
    await waitForText(page, "会话已删除，重试已取消", 8000);
    await sleep(400);
    assert.equal(mock.calls.length, 1, "原会话已删除时不应发出重试请求");
    assert.ok(!(await chatText(page)).includes(STREAM_PROMPT), "已删除会话不应被重试内容复活");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("重新生成：旧轮次迟到的 run.end 不污染新一轮，旧回答被替换", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const first = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(first.beginAnswer(CHUNK_1), true);
    await waitForText(page, CHUNK_1, 10000);
    assert.equal(first.finish(), true);
    await waitForIdle(page);
    await waitForActions(page);

    // 点「重新生成」：走 handleRegenerateMessage（与普通 sendMessage 不同的入口）。
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll('button[aria-label="重新生成"]')]
        .filter(b => b.offsetParent).at(-1);
      if (!button) return false;
      button.click();
      return true;
    }), "应能从操作项点重新生成");
    const regen = await waitForCalls(mock, 2);
    assert.equal(regen.body.messages.at(-1)?.content, STREAM_PROMPT, "重新生成应带上原提问");
    await waitForPause(page);

    // 旧轮次迟到的收尾事件不应改到新一轮。
    assert.equal(first.write(`data: ${JSON.stringify({ type: "run.end", data: { text: LATE_OLD_TEXT, followUps: [] } })}\n\n`), false,
      "新一轮开始后旧连接应已被中止");
    assert.equal(regen.beginAnswer(CHUNK_2), true);
    await waitForText(page, CHUNK_2, 10000);
    assert.equal(regen.finish(), true);
    await waitForIdle(page);

    const chat = await chatText(page);
    assert.ok(chat.includes(CHUNK_2), "重新生成的新正文应落地");
    assert.ok(!chat.includes(LATE_OLD_TEXT), "旧轮次迟到内容不应污染新一轮");
    assert.ok(!chat.includes(CHUNK_1), "重新生成后旧回答应被替换");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

