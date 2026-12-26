import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, sendMessage, sleep, waitForIdle, waitForPause, waitForText, withPage, waitForHome, hasVisibleButton } from "./harness.mjs";
import { STREAM_PROMPT, CHUNK_1, CHUNK_2, RUNNING_TEXT, RUNNING_SUMMARY, LATE_CHUNK } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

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
    await waitForText(page, "正在获取上海天气", 15000);
    assert.ok((await chatText(page)).includes("获取北京天气"), "第一项维持完成态");
    send("tool.result", { callId: "second", name: "second", label: "获取上海天气", ok: true, round: 0, output: {} });
    await page.waitForFunction(
      () => document.body.textContent?.includes("获取上海天气") && !document.body.textContent?.includes("正在获取上海天气"),
      { timeout: 10000 },
    );
    assert.equal(session.beginAnswer("两项查询已完成。"), true);
    assert.equal(session.finish(), true);
    await waitForIdle(page);
    await waitForText(page, "两项查询已完成。");
    await page.click('[data-process-phase="closed"] button');
    await waitForText(page, "获取北京和上海天气");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("实际工具覆盖计划与旧图标，折叠组跟随结果，失败优先", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, "检查工具图标"));
    const session = await mock.waitForSession();
    const send = (event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const steps = [
      ["stock_quote", "查询科技股实时行情", "search"],
      ["get_weather", "获取上海天气", "search"],
      ["web_search", "检索市场动态", "search"],
      ["read_url", "读取网页正文", "react-read"],
      ["get_current_time", "获取当前时间", "clock"],
      ["load_skill", "加载调研技能", "skill"],
      ["calculate", "计算涨跌幅", "react-analyze"],
      ["create_automation", "创建定时任务", "react-execute"],
      ["create_workbench", "构建晨报工作台", "react-generate"],
    ];
    const run = (round, actions, ok) => {
      send("plan.summary", {
        text: "整理市场信息", round, slots: actions.map((_, i) => i),
        intents: actions.map(([, text]) => ({ type: "think", text, status: "running" })),
      });
      for (const [name, label] of actions) {
        const data = { name, label, callId: round + name, round };
        send("tool.call", { ...data, icon: "react-read", args: {} });
        send("tool.result", { ...data, ok, output: {} });
      }
    };
    run(0, steps, true);
    run(1, [steps[0]], false);
    session.beginAnswer("处理结束。");
    session.finish();
    const root = '[data-process-phase="closed"]';
    await page.waitForSelector(root + " > button");
    await page.click(root + " > button");
    const icons = () => page.$$eval(root + " [data-tool-icon]", nodes => nodes.map(node => node.dataset.toolIcon));
    assert.deepEqual(await icons(), ["react-generate", "react-fail"]);
    await page.click(root + " button[aria-expanded=false]");
    assert.deepEqual(await icons(), ["react-generate", ...steps.map(step => step[2]), "react-fail"]);
    assert.deepEqual(errors, []);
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


test("回答被 ```html 围栏包裹时只渲染内容，不显示围栏且引导语与表格留出间距", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, "把重庆四季气候整理成表格"));
    const session = await mock.waitForSession();
    const intro = "当然可以。以下是按重庆四季气候特点整理成表格的格式：";
    const table =
      "<table><thead><tr><th>季节</th><th>气温</th><th>降水</th><th>特点</th></tr></thead>" +
      "<tbody><tr><td>夏季</td><td>35℃以上</td><td>集中</td><td>炎热潮湿，暴雨和雷阵雨频繁</td></tr>" +
      "<tr><td>冬季</td><td>0℃-15℃</td><td>少</td><td>温和少雨，春末秋初多雾</td></tr></tbody></table>";
    assert.equal(session.beginAnswer(`${intro}\n\`\`\`html\n${table}\n\`\`\``), true);
    assert.equal(session.finish(), true);
    await page.waitForFunction(
      () => document.querySelector(".acrt .acrt-table-block") &&
        document.querySelectorAll(".acrt-table tbody tr").length === 2 &&
        [...document.querySelectorAll(".acrt p")].some(p => p.textContent?.includes("重庆四季气候特点整理成表格")),
      { timeout: 15000 },
    );
    await waitForIdle(page);

    const info = await page.evaluate(() => {
      const acrt = document.querySelector(".acrt");
      const p = [...acrt.querySelectorAll(":scope > p")].find(el => el.textContent?.includes("重庆四季气候特点整理成表格"));
      const block = acrt.querySelector(".acrt-table-block");
      return {
        text: acrt.textContent,
        hasIntroP: Boolean(p),
        blockMarginTop: block ? getComputedStyle(block).marginTop : null,
        gap: p && block ? Math.round(block.getBoundingClientRect().top - p.getBoundingClientRect().bottom) : null,
        bodyRows: acrt.querySelectorAll(".acrt-table tbody tr").length,
      };
    });
    assert.ok(!info.text.includes("```"), "围栏标记不能当正文显示");
    assert.equal(info.hasIntroP, true, "引导语应作为段落渲染，而不是裸文本节点");
    assert.equal(info.blockMarginTop, "16px", "表格容器应保留 16px 上边距");
    assert.equal(info.gap, 16, "引导语与表格之间应留出段距");
    assert.equal(info.bodyRows, 2, "表格数据行应完整渲染");

    // 引导语与 ```html 写在同一行的变体也要剥掉围栏
    mock.hold();
    assert.ok(await sendMessage(page, "再整理一遍"));
    const inlineSession = await mock.waitForSession();
    assert.equal(inlineSession.beginAnswer(`${intro}\`\`\`html\n${table}\n\`\`\``), true);
    assert.equal(inlineSession.finish(), true);
    await page.waitForFunction(
      () => {
        const list = document.querySelectorAll(".acrt");
        return list.length >= 2 && (list[list.length - 1].textContent ?? "").includes("炎热潮湿");
      },
      { timeout: 15000 },
    );
    await waitForIdle(page);
    const inlineText = await page.evaluate(() => {
      const list = document.querySelectorAll(".acrt");
      return list[list.length - 1].textContent;
    });
    assert.ok(!inlineText.includes("```"), "同行围栏的标记也不能显示");
    assert.ok(inlineText.includes("炎热潮湿"), "表格内容应正常渲染");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
