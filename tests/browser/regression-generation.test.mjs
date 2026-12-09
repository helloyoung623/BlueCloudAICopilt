import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, hasVisibleActions, hasVisibleButton, sendMessage, sleep, waitForIdle, waitForPause, waitForText, waitForActions, waitForCalls, withPage, waitForHome } from "./harness.mjs";
import { STREAM_PROMPT, CHUNK_1, CHUNK_2, RUNNING_TEXT, RUNNING_SUMMARY, LATE_CHUNK, AUTOMATION_BODY, LATE_OLD_TEXT, startAutomationCreation } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

// 80px 而不是 56px：悬浮在输入框上方的「回到底部」按钮约 32px 高，留白不足时
// 最新一行会被它压住（见 chat-auto-scroll 的「底部留白至少 80px」）。
test("对话消息区保留 80px 底部留白", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    assert.ok(await sendMessage(page, "你好"));
    await waitForIdle(page);
    await page.waitForSelector(".conversation-messages");
    const padding = await page.$eval(".conversation-messages", el => getComputedStyle(el).paddingBottom);
    assert.equal(padding, "80px");
  });
});

test("AI 回答中的 Markdown 链接使用富文本链接样式", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, "检查新闻链接"));
    const session = await mock.waitForSession();
    assert.equal(session.beginAnswer(
      '<p>链接：[点击查看](https://news.example.com/article?a=1&amp;b=2)</p>' +
      '<p>已有链接：<a href="https://example.com/">原链接</a></p>' +
      '<p>代码：<code>[示例](https://example.com/code)</code></p>' +
      '<p>不安全：[危险](javascript:alert)</p>',
    ), true);
    assert.equal(session.finish(), true);
    await page.waitForFunction(
      () => document.querySelector(".acrt code")?.textContent?.includes("[示例](https://example.com/code)") &&
        document.querySelector(".acrt")?.textContent?.includes("[危险](javascript:alert)"),
      { timeout: 15000 },
    );
    const rendered = await page.evaluate(() => {
      const root = document.querySelector(".acrt");
      return [...root.querySelectorAll("a")].map(link => ({
        text: link.textContent,
        href: link.href,
        target: link.target,
        rel: link.rel,
        color: getComputedStyle(link).color,
        decoration: getComputedStyle(link).textDecorationLine,
      }));
    });
    assert.equal(rendered.length, 2, "只应渲染有效链接，不应转换代码或不安全链接");
    assert.deepEqual(rendered[0], {
      text: "点击查看",
      href: "https://news.example.com/article?a=1&b=2",
      target: "_blank",
      rel: "noopener noreferrer",
      color: "rgb(28, 97, 241)",
      decoration: "underline",
    });
    assert.equal(rendered[1].text, "原链接");

    await waitForIdle(page);
    mock.hold();
    assert.ok(await sendMessage(page, "检查纯文本链接"));
    const plainSession = await mock.waitForSession();
    assert.equal(plainSession.beginAnswer("链接：[查看原文](https://example.com/news)"), true);
    assert.equal(plainSession.finish(), true);
    await page.waitForFunction(
      () => [...document.querySelectorAll(".acrt a")].some(link => link.textContent === "查看原文"),
      { timeout: 15000 },
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("多个工具步骤只在真实调用后显示，不提前标记完成", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, "检查多步工具调用"));
    const session = await mock.waitForSession();
    const send = (event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("plan.summary", {
      text: "正在查询资料",
      title: "资料查询",
      round: 0,
      intents: [
        { type: "read", text: "获取北京天气", status: "running" },
        { type: "read", text: "获取上海天气", status: "running" },
      ],
      slots: [0, 1],
    });
    send("tool.call", { callId: "first", name: "first", label: "获取北京天气", icon: "react-read", round: 0, args: {} });
    send("tool.result", { callId: "first", name: "first", label: "获取北京天气", ok: true, round: 0, output: {} });
    await waitForText(page, "获取北京天气", 15000);
    assert.ok(!(await chatText(page)).includes("上海"), "未调用的步骤不应显示为正在执行或已完成");

    send("tool.call", { callId: "second", name: "second", label: "获取上海天气", icon: "react-read", round: 0, args: {} });
    await waitForText(page, "正在获取北京和上海天气", 15000);
    send("tool.result", { callId: "second", name: "second", label: "获取上海天气", ok: true, round: 0, output: {} });
    await page.waitForFunction(
      () => document.body.textContent?.includes("获取北京和上海天气") && !document.body.textContent?.includes("正在获取北京和上海天气"),
      { timeout: 10000 },
    );
    assert.equal(session.beginAnswer("两项查询已完成。"), true);
    assert.equal(session.finish(), true);
    await waitForIdle(page);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("生成中切换会话再返回：流式内容落在原会话，新会话不串台也不重复请求", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const session = await mock.waitForSession();

    // 执行过程阶段：侧栏「AI 执行中」与暂停入口同时存在
    await waitForPause(page);
    assert.ok(
      await page.evaluate(() => !!document.querySelector('span[aria-label="AI 执行中"]')),
      "原会话侧栏应显示执行中",
    );

    // 切换前：第一段正文必须真的渲染出来，而不是只在连接里
    assert.equal(session.beginAnswer(CHUNK_1), true, "应能显式开始正文");
    await waitForText(page, CHUNK_1, 10000);
    // 正文还在流，这一轮就属于生成中：暂停入口必须还在，不能变回发送。
    assert.ok(await hasVisibleButton(page, "暂停生成"), "正文流式输出阶段仍应能暂停");
    assert.ok(!(await hasVisibleButton(page, "发送消息")), "正文还在生成，不应出现发送按钮");

    assert.ok(await clickText(page, "新任务"), "生成中应能切到新任务");
    await waitForHome(page);
    const home = await chatText(page);
    assert.ok(!home.includes(CHUNK_1), "新任务不应出现原会话的流式正文");
    assert.ok(!home.includes(STREAM_PROMPT), "新任务不应混入原会话消息");
    // 状态按会话隔离：后台会话还在生成，也不能把它的暂停按钮带到当前会话。
    assert.ok(!(await hasVisibleButton(page, "暂停生成")), "后台会话的暂停按钮不应带到当前会话");
    assert.ok(await hasVisibleButton(page, "发送消息"), "当前会话应照常能发送新消息");

    // 切走期间由测试显式下发第二段：连接仍在，内容只能回到原会话。
    assert.equal(session.delta(CHUNK_2), true, "切走后连接应仍可继续下发");
    await sleep(600);
    const stillHome = await chatText(page);
    assert.ok(!stillHome.includes(CHUNK_2), "第二段不应串到当前正在看的新任务");

    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "应能从侧栏切回原会话");
    await waitForText(page, CHUNK_2, 10000);
    const chat = await chatText(page);
    assert.ok(
      chat.includes(CHUNK_1) && chat.includes(CHUNK_2),
      `两段内容都应落在原会话，实际=${JSON.stringify(chat.slice(0, 240))}`,
    );
    assert.ok(!chat.includes("已收到："), "原会话不应混入其他请求的回答");
    assert.equal(mock.calls.length, 1, "切换会话不应重复发起请求");
    // 切回来后那一轮仍在生成中：暂停入口跟着会话回来。
    assert.ok(await hasVisibleButton(page, "暂停生成"), "切回原会话后仍应能暂停那一轮");

    assert.equal(session.finish(), true, "应能正常收尾这次回答");
    await waitForIdle(page);
    assert.ok(await hasVisibleButton(page, "发送消息"), "正文结束后应恢复发送按钮");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("暂停生成（思考阶段）：连接关闭且显示已停止生成，随后可继续发送", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, "先暂停这条"));
    const session = await mock.waitForSession();
    await waitForPause(page);

    // 暂停前：确认页面上已经出现这一段执行输出，而不是空转。
    await waitForText(page, RUNNING_SUMMARY, 10000);

    assert.ok(await clickAria(page, "暂停生成"), "执行过程中应能暂停");
    assert.equal(await session.waitForClientClose(10000), true, "暂停后服务端应看到连接关闭");
    assert.equal(session.open, false, "连接关闭后会话不应还可写");

    // 连接已关闭：后续 chunk 必须写不进去，而不是悄悄丢给浏览器。
    assert.equal(session.delta(LATE_CHUNK), false, "连接已关闭，不应再写入");

    await waitForIdle(page);
    await sleep(600);
    const chat = await chatText(page);
    assert.ok(!chat.includes(LATE_CHUNK), "暂停后不应再有内容追加到这段输出");
    assert.ok(chat.includes("已停止生成"), "被中断的执行过程应显示「已停止生成」");
    assert.ok(!chat.includes("任务已完成"), "被中断的执行过程不能显示「任务已完成」");
    assert.ok(!chat.includes("（模型未返回内容）"), "暂停不应伪造一条空回答");
    assert.ok(await hasVisibleButton(page, "发送消息"), "暂停后发送按钮应恢复");

    // 收尾后执行过程收进「已停止生成 〉」；展开确认暂停前显示的内容没有被清掉。
    assert.ok(await clickText(page, "已停止生成"), "应能展开已停止的执行过程");
    await waitForText(page, RUNNING_TEXT, 8000);
    assert.ok(!(await chatText(page)).includes(LATE_CHUNK), "展开后也不应出现暂停后的追加内容");
    assert.equal(mock.calls.length, 1, "暂停本身不应触发重试请求");

    mock.normal();
    const before = mock.calls.length;
    assert.ok(await sendMessage(page, "暂停后继续发送"));
    await waitForText(page, "已收到：暂停后继续发送", 10000);
    assert.equal(mock.calls.length, before + 1, "继续发送应新增一次请求");
    assert.equal(mock.calls.at(-1).userText, "暂停后继续发送", "请求内容应为新消息");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("暂停生成（正文阶段）：已收到的正文保留、后续不再追加、可以继续发送", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件", tool: RUNNING_TEXT });
    assert.ok(await sendMessage(page, "正文里停一下"));
    const session = await mock.waitForSession();
    await waitForPause(page);

    assert.equal(session.beginAnswer(CHUNK_1), true, "应能显式开始正文");
    await waitForText(page, CHUNK_1, 10000);
    // 正文还在流，这一轮就属于生成中：暂停入口必须还在。
    assert.ok(await hasVisibleButton(page, "暂停生成"), "正文流式输出阶段仍应能暂停");
    assert.ok(!(await hasVisibleButton(page, "发送消息")), "正文还在生成，不应出现发送按钮");

    assert.ok(await clickAria(page, "暂停生成"), "正文阶段应能暂停");
    assert.equal(await session.waitForClientClose(10000), true, "暂停后服务端应看到连接关闭");
    assert.equal(session.open, false, "连接关闭后会话不应还可写");
    assert.equal(session.delta(LATE_CHUNK), false, "连接已关闭，不应再写入");

    await waitForIdle(page);
    await sleep(600);
    const chat = await chatText(page);
    assert.ok(chat.includes(CHUNK_1), "暂停前已收到的正文要保留");
    assert.ok(!chat.includes(LATE_CHUNK), "暂停后不应再有内容追加");
    assert.ok(chat.includes("已停止生成"), "被中断的这一轮应显示「已停止生成」");
    assert.ok(!chat.includes("任务已完成"), "被中断的这一轮不能显示「任务已完成」");
    assert.ok(!chat.includes("（模型未返回内容）"), "暂停不应伪造一条空回答");

    // 暂停后可以继续发新消息，上一轮的内容不会被冲掉。
    mock.normal();
    const before = mock.calls.length;
    assert.ok(await sendMessage(page, "暂停后继续发送"));
    await waitForText(page, "已收到：暂停后继续发送", 10000);
    assert.equal(mock.calls.length, before + 1, "继续发送应新增一次请求");
    const after = await chatText(page);
    assert.ok(after.includes(CHUNK_1), "新一轮不应冲掉上一轮已收到的正文");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("正文正常结束：answer.end 后恢复发送按钮，不显示已停止生成", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件", tool: RUNNING_TEXT });
    assert.ok(await sendMessage(page, "正常跑完"));
    const session = await mock.waitForSession();
    await waitForPause(page);

    assert.equal(session.beginAnswer(CHUNK_1), true, "应能显式开始正文");
    await waitForText(page, CHUNK_1, 10000);
    assert.ok(await hasVisibleButton(page, "暂停生成"), "正文阶段仍在生成中");

    assert.equal(session.finish(), true, "应能正常收尾这次回答");
    await waitForIdle(page);
    await sleep(400);
    assert.ok(await hasVisibleButton(page, "发送消息"), "正文结束后应恢复发送按钮");
    const chat = await chatText(page);
    assert.ok(chat.includes(CHUNK_1), "完整正文应保留");
    assert.ok(!chat.includes("已停止生成"), "正常结束不应显示已停止生成");
    assert.ok(chat.includes("任务已完成"), "正常结束的执行过程应显示任务已完成");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("请求失败：按失败处理并保留失败提示，不与主动停止混淆", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, "这条会失败"));
    const session = await mock.waitForSession();
    await waitForPause(page);

    // 服务端直接掐断连接：客户端应当按「请求失败」处理。
    assert.equal(session.cancel(), true, "应能掐断这次请求");
    await waitForIdle(page);
    await page.waitForFunction(
      () => !!document.querySelector('button[aria-label="发送失败，点击重试"]'),
      { timeout: 8000 },
    );
    const chat = await chatText(page);
    assert.ok(!chat.includes("已停止生成"), "请求失败不是主动停止，不应显示已停止生成");
    assert.ok(await hasVisibleButton(page, "发送消息"), "失败后应恢复发送按钮");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("非完整 SSE 结束：正文没写完就断开，按失败处理不当成成功", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, "半截就断"));
    const session = await mock.waitForSession();
    await waitForPause(page);

    assert.equal(session.beginAnswer(CHUNK_1), true, "应能显式开始正文");
    await waitForText(page, CHUNK_1, 10000);

    // 服务端没发 answer.end 就把连接关了
    assert.equal(session.endStream(), true, "应能直接结束连接");
    await waitForIdle(page);
    await waitForText(page, "模型调用失败", 8000);
    await page.waitForFunction(
      () => !!document.querySelector('button[aria-label="发送失败，点击重试"]'),
      { timeout: 8000 },
    );
    const chat = await chatText(page);
    assert.ok(!chat.includes("已停止生成"), "异常结束不是用户主动停止，不应显示已停止生成");
    assert.ok(!chat.includes("任务已完成"), "没写完的回答不能显示任务已完成");
    assert.ok(await hasVisibleButton(page, "发送消息"), "异常结束后应恢复发送按钮");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("非完整 SSE 结束：正文写完但追问没来，正文保留、不按失败处理", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await startAutomationCreation(page, mock);

    assert.equal(session.beginAnswer(AUTOMATION_BODY), true, "应能显式开始正文");
    await waitForText(page, AUTOMATION_BODY, 10000);

    // answer.end 到了，推荐追问没来，连接直接关掉
    assert.equal(session.endAfterAnswer(), true, "应能在正文结束后直接关掉连接");
    await waitForIdle(page);
    await waitForActions(page);
    const chat = await chatText(page);
    assert.ok(chat.includes(AUTOMATION_BODY), "已经写完的正文要保留");
    assert.ok(!(await hasVisibleButton(page, "发送失败，点击重试")), "正文完成了就不该按失败处理");
    assert.ok(await hasVisibleActions(page), "回答下方的操作项应恢复，不能一直等卡片");
    assert.equal(
      await page.$$eval("[data-automation-card]", (cards) => cards.length),
      0,
      "没建出来的自动化任务不应出现卡片",
    );
    assert.ok(await hasVisibleButton(page, "发送消息"), "发送按钮应恢复");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("answer.end 单独到达：发送按钮立即恢复，旧轮次迟到事件不影响新一轮", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件", tool: RUNNING_TEXT });
    assert.ok(await sendMessage(page, "第一轮只发正文"));
    const session = await mock.waitForSession();
    await waitForPause(page);

    assert.equal(session.beginAnswer(CHUNK_1), true, "应能显式开始正文");
    await waitForText(page, CHUNK_1, 10000);

    // 只发 answer.end，连接保持打开（推荐追问还在服务端生成）
    assert.equal(session.answerEnd(), true, "应能只发 answer.end");
    await waitForIdle(page);
    assert.ok(await hasVisibleButton(page, "发送消息"), "answer.end 后应立即恢复发送按钮");
    assert.ok(!(await hasVisibleButton(page, "暂停生成")), "run.end 还没到，不该继续显示暂停");
    assert.equal(session.open, true, "answer.end 之后连接应保持打开");

    // 此时再次发送：新一轮开始，旧连接还开着
    assert.ok(await sendMessage(page, "第二轮"));
    const second = await waitForCalls(mock, 2);
    assert.notEqual(second.index, session.index, "第二轮应是另一个请求");
    // 上一轮正文已经说完了（answer.end 到了，只是 run.end 没到）：
    // 新的请求必须带上这段 assistant 正文，模型才看得见自己上一轮说了什么。
    const secondCall = mock.calls[1];
    assert.deepEqual(
      secondCall.body.messages.map((m) => m.role),
      ["user", "assistant", "user"],
      "第二轮请求应带上上一轮已完成的 assistant 正文",
    );
    const assistantTurn = secondCall.body.messages.find((m) => m.role === "assistant");
    assert.ok(
      assistantTurn && assistantTurn.content.includes(CHUNK_1),
      `请求里的 assistant 正文应是上一轮的回答，实际=${JSON.stringify(assistantTurn?.content ?? "")}`,
    );
    await waitForPause(page);
    assert.ok(await hasVisibleButton(page, "暂停生成"), "新一轮应在生成中");

    // 旧轮次迟到的事件：服务端这时才把 run.end 送来
    assert.equal(session.open, true, "旧连接此时仍应是打开的");
    assert.equal(session.runEnd({ text: LATE_OLD_TEXT }), true, "旧轮次的迟到 run.end 应能送达");
    await sleep(800);

    const chat = await chatText(page);
    assert.ok(!chat.includes(LATE_OLD_TEXT), "旧轮次迟到的结束事件不能改到新一轮");
    assert.ok(chat.includes(CHUNK_1), "上一轮已收到的正文仍在");
    assert.ok(await hasVisibleButton(page, "暂停生成"), "新一轮仍在生成中，不该被旧轮次的事件带偏");
    assert.ok(!(await hasVisibleButton(page, "发送消息")), "新一轮生成中不该出现发送按钮");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("answer.end 后开新一轮：旧连接仍可追踪，暂停时两条连接一起关闭", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, "第一轮只发正文"));
    const first = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(first.beginAnswer(CHUNK_1), true);
    await waitForText(page, CHUNK_1, 10000);
    assert.equal(first.answerEnd(), true, "第一轮正文结束但连接仍开着");
    await waitForIdle(page);

    assert.ok(await sendMessage(page, "第二轮"));
    await waitForCalls(mock, 2);
    const second = mock.sessions[1];
    assert.ok(second, "第二轮应另开一条请求");
    await waitForPause(page);
    assert.equal(first.open, true, "暂停前旧连接还没自己结束");

    assert.ok(await clickAria(page, "暂停生成"), "新一轮应能暂停");
    assert.equal(await first.waitForClientClose(10000), true, "暂停应一并关闭 answer.end 后仍开着的旧连接");
    assert.equal(await second.waitForClientClose(10000), true, "暂停应关闭当前连接");
    assert.equal(first.open, false);
    assert.equal(second.open, false);

    assert.equal(first.delta(LATE_OLD_TEXT), false, "旧连接关闭后不能再写入内容");
    await waitForIdle(page);
    assert.ok(await hasVisibleButton(page, "发送消息"), "停止后发送按钮恢复");
    assert.ok(!(await chatText(page)).includes(LATE_OLD_TEXT), "旧连接的迟到内容不应落地");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("正文结束后收到后续 run.end：追问落地，正文不被重判为失败", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const session = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(session.beginAnswer(CHUNK_1), true);
    await waitForText(page, CHUNK_1, 10000);

    // 正文已经说完，发送按钮应立刻恢复；此时推荐追问还在服务端生成。
    assert.equal(session.answerEnd(), true);
    await waitForIdle(page);
    assert.ok(await hasVisibleButton(page, "发送消息"));

    assert.equal(session.runEnd({ text: session.sentText, followUps: ["继续帮我汇总"] }), true);
    await waitForText(page, "继续帮我汇总", 10000);
    const chat = await chatText(page);
    assert.ok(chat.includes(CHUNK_1), "已收到的正文仍在");
    assert.ok(!(await hasVisibleButton(page, "发送失败，点击重试")), "后续内容到达不应把正文判失败");
    assert.ok(await hasVisibleButton(page, "发送消息"), "整轮结束后仍可继续发送");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
