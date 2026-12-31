// 流的收尾与异常：answer.end / run.end 的各种到达顺序、连接中途断开、请求失败。
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, startInRealMode, cloudTestToken, CHAT_TEXTAREA, sendMessage, sleep, waitForIdle, waitForPause, waitForText, waitForActions, waitForCalls, withPage as withBrowserPage, hasVisibleActions, hasVisibleButton } from "./harness.mjs";
import { STREAM_PROMPT, CHUNK_1, RUNNING_TEXT, RUNNING_SUMMARY, AUTOMATION_BODY, LATE_OLD_TEXT, startAutomationCreation } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

// These cases test SSE completion/error order, not startup. The dedicated full-logo browser regression remains unchanged.
const withPage = (browser, app, fn, options={})=>withBrowserPage(browser,app,fn,{...options,skipSplash:true});

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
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
    assert.match(chat, /用时 \d+ 秒/, "正常结束的执行过程应显示实际用时");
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
      () => !!document.querySelector('button[aria-label="发送失败"]'),
      { timeout: 8000 },
    );
    const chat = await chatText(page);
    assert.ok(!chat.includes("已停止生成"), "请求失败不是主动停止，不应显示已停止生成");
    await waitForText(page, "响应连接中断", 8000);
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
    await waitForText(page, "响应连接中断", 8000);
    await page.waitForFunction(
      () => !!document.querySelector('button[aria-label="发送失败"]'),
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
    assert.ok(!(await hasVisibleButton(page, "发送失败")), "正文完成了就不该按失败处理");
    assert.ok(await hasVisibleActions(page), "回答下方的操作项应恢复，不能一直等卡片");
    const replyTime = await page.$eval(".conversation-messages .ac-actions .tabular-nums", node => node.textContent);
    assert.match(replyTime, /^\d{2}:\d{2}$/, "正文已结束即显示回答时间");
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
    assert.ok(!(await hasVisibleButton(page, "发送失败")), "后续内容到达不应把正文判失败");
    assert.ok(await hasVisibleButton(page, "发送消息"), "整轮结束后仍可继续发送");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("多轮工具先收起再显示进度，正文等待整个过程收起，回看可独立展开", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: "我会查阅资料。", title: "资料检索" });
    assert.ok(await sendMessage(page, "汇总行业动态"));
    const session = await mock.waitForSession();
    const emit = (type, data) => session.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    const tool = (round, label, ok = true) => {
      const data = { round, name: label.startsWith("读取") ? "read_url" : "web_search", callId: label, label, icon: "search" };
      emit("tool.call", data);
      emit("tool.result", { ...data, ok,
        ...(ok ? {output:{readStatus:"article"}} : {output:{code:"READ_DENIED",error:"内部合成诊断不能显示"}}) });
    };
    tool(0, "搜索行业新闻");
    tool(0, "搜索官网公告");
    await waitForText(page, "搜索官网公告");
    await sleep(450);
    assert.ok((await chatText(page)).includes("搜索行业新闻"));
    await page.evaluate(() => {
      window.framesSeen = [];
      const root = document.querySelector("[data-process-phase]");
      new MutationObserver(() => {
        window.framesSeen.push([root.dataset.processPhase, root.innerText, !!document.querySelector(".conversation-messages .acrt")]);
      }).observe(document.querySelector(".conversation-messages"), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-process-phase"] });
    });
    emit("plan.summary", { round: 1, text: "接下来整理结果。", title: "资料整理" });
    tool(1, "读取行业周报");
    tool(1, "读取竞品月报", false);
    session.beginAnswer("本周行业动态如下");
    session.finish();
    await waitForText(page, "本周行业动态如下", 10000);
    const frames = await page.evaluate(() => window.framesSeen);
    for (const phase of ["fold", "pause", "finish", "closed"]) assert.ok(frames.some(f => f[0] === phase), phase);
    assert.ok(frames.every(([phase, text, body]) => (!body || phase === "closed") &&
      (!["fold", "pause"].includes(phase) || !text.includes("接下来"))));
    assert.ok(frames.some(([phase, text]) => phase === "live" && text.includes("搜索 2 次") && text.includes("接下来")));
    const buttons = '[data-process-phase="closed"] button';
    await page.click(buttons);
    await waitForText(page, "读取竞品月报失败（网站拒绝公开访问）");
    assert.doesNotMatch(await chatText(page), /READ_DENIED|内部合成诊断不能显示/);
    assert.ok(!(await chatText(page)).includes("搜索官网公告"));
    const [, first, second] = await page.$$(buttons);
    const arrowOpacity = () => first.evaluate(button => getComputedStyle(button.lastElementChild).opacity);
    await page.mouse.move(1, 1);
    assert.equal(await arrowOpacity(), "0");
    await first.hover();
    assert.equal(await arrowOpacity(), "1");
    assert.equal(await first.evaluate(button => button.textContent.trim()), "搜索 2 次");
    await first.click();
    const iconOpacity = (button, expected) => page.waitForFunction(
      (node, value) => getComputedStyle(node.querySelector("img")).opacity === value,
      { timeout: 3000 }, button, expected,
    );
    await iconOpacity(second, "0.38");
    await second.hover();
    await iconOpacity(second, "0.88");
    await second.click();
    assert.equal(await arrowOpacity(), "1", "展开后移开鼠标仍显示向上箭头");
    await waitForText(page, "搜索官网公告");
    await page.mouse.move(1, 1);
    await iconOpacity(second, "0.38");
    await waitForText(page, "读取行业周报");
    assert.ok(!(await chatText(page)).includes("已读取行业周报"));
    await first.click();
    await page.mouse.move(1, 1);
    assert.equal(await arrowOpacity(), "0", "重新收起后移开鼠标隐藏箭头");
    assert.equal(await second.evaluate(button => button.getAttribute("aria-expanded")), "true", "另一组保持展开");
    assert.deepEqual(errors, []);
  });
});

test("相同说明的独立轮次和真实校对分别保留，未执行的计划不展示", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const text = "我会查阅报道。";
    mock.hold({ summary: text, title: "资料检索" });
    assert.ok(await sendMessage(page, "整理报道"));
    const session = await mock.waitForSession();
    const emit = (type, data) => session.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    for (const round of [0, 3]) {
      if (round) emit("plan.summary", { round, text, intents: [
        { type: "read", text: "搜索公告" }, { type: "read", text: "未执行的计划" },
      ], slots: [0, 1] });
      const call = { round, name: "web_search", callId: String(round), label: round ? "搜索公告" : "搜索新闻", icon: "search" };
      emit("tool.call", call);
      emit("tool.result", { ...call, ok: true });
    }
    emit("verify.start", { summary: "我会核对摘要。", title: "新闻摘要校对", label: "对照报道校对新闻摘要", attempt: 1 });
    emit("verify.check", { reviewed: true, label: "检查回答完整性" });
    emit("verify.result", { ok: true });
    session.beginAnswer("整理结果如下");
    session.finish();
    await waitForText(page, "整理结果如下", 12000);
    const buttons = '[data-process-phase="closed"] button';
    await page.click(buttons);
    await waitForText(page, "完成新闻摘要校对");
    const history = await chatText(page);
    assert.equal(history.split(text).length - 1, 2);
    assert.match(history, /搜索新闻[\s\S]*搜索公告[\s\S]*我会核对摘要/);
    assert.ok(!history.includes("未执行的计划"));
    await (await page.$$(buttons))[1].click();
    await waitForText(page, "检查回答完整性");
    assert.deepEqual(errors, []);
  });
});

test("简单计算只显示算式，常规检查保留在展开记录中", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.hold({});
    assert.ok(await sendMessage(page, "计算 128×36"));
    const session = await mock.waitForSession();
    const emit = (type, data) => session.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    const label = "计算 128×36";
    emit("plan.summary", { round: 0, text: "", title: "算式计算", intents: [{ type: "execute", text: label }], slots: [0] });
    const call = { round: 0, name: "calculate", callId: "calc", label, icon: "execute" };
    emit("tool.call", call);
    emit("tool.result", { ...call, ok: true });
    emit("verify.start", { attempt: 1, label: "检查回答和工具状态" });
    emit("verify.result", { ok: true });
    session.beginAnswer("计算结果是 4608");
    session.finish();
    await waitForText(page, "计算结果是 4608", 10000);
    const root = "[data-process-phase=closed]";
    await page.click(root + " button");
    const group = root + " button[aria-expanded=false]";
    await page.waitForSelector(group, { timeout: 5000 });
    assert.equal(await page.$eval(group, el => el.textContent.trim()), label);
    assert.equal(await page.$$eval(root + " p", els => els.length), 0);
    await page.click(group);
    await waitForText(page, "检查回答和工具状态");
  });
});


test("正文与来源已经送达后服务器异常掐断：保留完成回答及已送达文件，不报失败或重执行", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "资料检索" });
    assert.ok(await sendMessage(page, "整理一份测试资料"));
    const session = await mock.waitForSession();
    await waitForPause(page);
    const data = Buffer.from("# 已生成资料\n");
    assert.equal(session.write(`event: report.file\ndata: ${JSON.stringify({ id: "eof-report-1", name: "断流前报告.md", format: "md", mime: "text/markdown", size: data.length, base64: data.toString("base64") })}\n\n`), true);
    const body = "已完成资料正文";
    assert.equal(session.beginAnswer(body), true);
    await waitForText(page, body, 10000);
    assert.equal(session.write(`event: answer.end\ndata: ${JSON.stringify({ sources: [{ title: "本轮验证来源", kind: "file" }] })}\n\n`), true);
    await waitForIdle(page);
    assert.equal(session.cancel(), true, "真正的异常断流，而不是正常 EOF");
    await waitForActions(page);
    await page.waitForSelector('[data-artifact-id="eof-report-1"]', { visible: true, timeout: 10000 });
    await sleep(300);
    assert.ok((await chatText(page)).includes(body));
    await page.waitForSelector('[aria-label="1个来源"]', { visible: true, timeout: 10000 });
    assert.ok(!(await hasVisibleButton(page, "发送失败")));
    assert.ok(!(await chatText(page)).includes("响应连接中断"));
    assert.ok(await hasVisibleButton(page, "发送消息"));
    assert.equal(mock.calls.length, 1, "不能重新执行未确认的业务动作");
    assert.deepEqual(errors, []);
  });
});


test("密集真实工具终态及时收起，回答首字符不被积压动画挡住，全部步骤仍可展开", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    mock.hold({});
    assert.ok(await sendMessage(page, "密集工具延迟验收"));
    const session = await mock.waitForSession();
    const emit = (type, data) => session.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    const labels = [];
    for (let round = 0; round < 8; round++) {
      const actions = Array.from({ length: 3 }, (_, i) => `读取第${round + 1}组第${i + 1}项资料`);
      labels.push(...actions);
      emit("plan.summary", { round, text: `正在整理第${round + 1}组真实工具资料并核对内容`, title: `第${round + 1}组资料`,
        intents: actions.map(text => ({ type: "read", text, status: "running" })), slots: [0, 1, 2] });
      actions.forEach((label, i) => {
        const call = { round, callId: `${round}:${i}`, name: "web_search", label, icon: "search", args: {} };
        emit("tool.call", call);
        emit("tool.result", { ...call, ok: true, output: {} });
      });
    }
    // 实际回答正文首次挂载的可见字符，而非网络帧到达或整段本地动画完成时间。
    await page.evaluate(() => {
      window.__denseAnswerStart = performance.now();
      window.__denseAnswerFirst = null;
      const observer = new MutationObserver(() => {
        const text = document.querySelector(".conversation-messages .acrt")?.textContent ?? "";
        if (text.trim().length && window.__denseAnswerFirst == null) {
          window.__denseAnswerFirst = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    assert.equal(session.beginAnswer("密集工具已完成，正文开始。"), true);
    assert.equal(session.finish(), true);
    await page.waitForFunction(() => window.__denseAnswerFirst != null, { timeout: 35000 });
    const elapsed = await page.evaluate(() => window.__denseAnswerFirst - window.__denseAnswerStart);
    console.log(`密集SSE答复首字等待 ${Math.round(elapsed)}ms`);
    assert.ok(elapsed < 1800, `密集工具结束后首字等待应小于1.8秒，实际 ${elapsed}ms`);
    await page.waitForSelector('[data-process-phase="closed"]');
    const root = '[data-process-phase="closed"]';
    assert.match(await page.$eval(root, node => node.textContent), /用时 \d+ 秒/);
    await page.click(root + " button");
    const groups = await page.$$(root + ' button[aria-expanded="false"]');
    assert.equal(groups.length, 8, "所有真实阶段必须保留");
    for (const group of groups) await group.click();
    const history = await page.$eval(root, node => node.textContent);
    let previous = -1;
    for (const label of labels) {
      const current = history.indexOf(label);
      assert.ok(current > previous, `步骤丢失或顺序错误：${label}`);
      assert.equal(history.split(label).length - 1, 1, `步骤重复：${label}`);
      previous = current;
    }
    assert.deepEqual(errors, []);
  });
});

test("短流程保留原逐字逐行和最后收起节奏", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    mock.hold({});
    assert.ok(await sendMessage(page, "短流程动画验收"));
    const session = await mock.waitForSession();
    const emit = (type, data) => session.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    await page.evaluate(() => {
      window.__short = { text: [], phases: [], start: null, first: null };
      new MutationObserver(() => {
        const root = document.querySelector("[data-process-phase]");
        if (root) {
          window.__short.phases.push(root.getAttribute("data-process-phase"));
          const summary = root.querySelector("p")?.textContent;
          if (summary) window.__short.text.push(summary);
        }
        if (window.__short.start != null && window.__short.first == null && document.querySelector(".conversation-messages .acrt")?.textContent.trim()) {
          window.__short.first = performance.now();
        }
      }).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true, attributeFilter: ["data-process-phase"] });
    });
    const summary = "正在阅读简短资料";
    emit("plan.summary", { round: 0, text: summary, title: "简短资料" });
    const call = { round: 0, callId: "one", name: "web_search", label: "读取简短资料", icon: "search", args: {} };
    emit("tool.call", call);
    emit("tool.result", { ...call, ok: true, output: {} });
    await page.evaluate(() => { window.__short.start = performance.now(); });
    session.beginAnswer("短流程完成。");
    session.finish();
    await page.waitForFunction(() => window.__short.first != null, { timeout: 10000 });
    const observed = await page.evaluate(() => window.__short);
    console.log(`短流程首字等待 ${Math.round(observed.first - observed.start)}ms`);
    assert.ok(observed.text.some(text => text.length < summary.length && summary.startsWith(text)), "短流程仍逐字展示");
    assert.ok(observed.phases.includes("finish") && observed.phases.includes("closed"), "保留结束收起动画");
    assert.deepEqual(errors, []);
  });
});

test("真实历史没有可信耗时只显示执行过程，已有真实计时正常展示", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const process = {
      role: "process", text: "", thinking: false, controlledProcess: true,
      rounds: [{ round: 0, summary: "历史真实工具", actions: [{ label: "读取历史资料", icon: "read" }], progress: { shown: 1, batchStart: 1 } }],
    };
    const messages = (title, duration) => [{ role: "user", text: title }, { ...process, ...(duration !== undefined ? { processDurationMs: duration } : {}) }, { role: "ai", text: title + "答复" }];
    mock.cloudRows.set(owner, { revision: 1, conversations: [
      { id: 201, title: "旧记录缺时长", messages: messages("旧记录缺时长") },
      { id: 202, title: "旧记录无效时长", messages: messages("旧记录无效时长", -1000) },
      { id: 203, title: "旧记录真实时长", messages: messages("旧记录真实时长", 4200) },
      { id: 204, title: "旧真实审批缺时长", messages: [
        { role: "user", text: "旧真实审批缺时长" },
        { role: "process", text: "", thinking: false, localDeletionProcess: { id: "local-old", stage: "kept" } },
        { role: "ai", text: "旧真实审批已保留" },
      ] },
    ] });
    await page.evaluate(({ owner, token }) => {
      localStorage.clear();
      localStorage.setItem("wb:login-session", "google:" + owner);
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
    }, { owner, token: cloudTestToken(owner) });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 15000 });
    for (const [title, expected] of [["旧记录缺时长", "执行过程"], ["旧记录无效时长", "执行过程"], ["旧记录真实时长", "用时 4 秒"]]) {
      await waitForText(page, title);
      assert.ok(await clickSidebarTask(page, title));
      await waitForText(page, title + "答复");
      const root = '[data-process-phase="closed"]';
      await page.waitForFunction(expected => document.querySelector('[data-process-phase="closed"] button')?.textContent.trim() === expected, { timeout: 10000 }, expected);
      await page.click(root + " button");
      await waitForText(page, "读取历史资料");
      assert.ok((await chatText(page)).includes(title + "答复"));
    }
    await clickSidebarTask(page, "旧真实审批缺时长");
    await waitForText(page, "旧真实审批已保留");
    const approvalProcess = '[data-testid="local-deletion-process"]';
    await page.waitForSelector(approvalProcess + " button");
    assert.equal(await page.$eval(approvalProcess + " button", node => node.textContent.trim()), "执行过程");
    await page.click(approvalProcess + " button");
    await waitForText(page, "拒绝删除");
    assert.deepEqual(errors, []);
  }, { isolated: true, login: false, modelAutostart: false, ready: async () => {} });
});

test("可靠静态演示预设保留示例用时，不为额外未知的演示历史猜测时长", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await waitForText(page, "找文件");
    assert.ok(await clickSidebarTask(page, "找文件"));
    await waitForText(page, "以下为 OneDrive 演示文件");
    const root = '[data-process-phase="closed"]';
    await page.waitForSelector(root);
    assert.match(await page.$eval(root, node => node.textContent), /用时 \d+ 秒/);
    await page.click(root + " button");
    assert.ok((await page.$eval(root, node => node.textContent)).length > 10);
    // 插入未知历史到独立浏览器夹具，不改应用默认样例。仅有preset、无runId绝不代表已知模拟。
    await page.evaluate(() => {
      const key = "bluecloud.demo.bluecloud.app.conversations";
      const list = JSON.parse(localStorage.getItem(key) ?? "[]");
      list.push({ id: 987654, title: "未知旧演示历史", messages: [
        { role: "user", text: "未知旧演示历史" },
        { role: "process", text: "", thinking: false, instant: true,
          preset: { summary: "未知历史摘要", running: "读取", actions: [{ icon: "read", label: "未知历史真实记录" }] } },
        { role: "ai", text: "未知旧演示答复" },
      ] });
      localStorage.setItem(key, JSON.stringify(list));
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForText(page, "未知旧演示历史");
    assert.ok(await clickSidebarTask(page, "未知旧演示历史"));
    await waitForText(page, "未知旧演示答复");
    await page.waitForSelector(root);
    assert.equal(await page.$eval(root + " button", node => node.textContent.trim()), "执行过程");
    await page.click(root + " button");
    await waitForText(page, "未知历史真实记录");
    assert.equal(mock.calls.length, 0, "静态演示无需调用真实 Agent");
    assert.deepEqual(errors, []);
  }, { isolated: true });
});

// Exercise the actual server graph with offline model responses, then replay
// its original SSE frames into Chrome. No model network or production account.
test("明确计算只显示本轮真实结果，换账号后无权限不能借历史，有权限漏算会补做", {timeout:90000}, async()=>{
  const {buildChatGraph,initialChatState}=await import("../../server/agent-graph.mjs");
  const {selectToolSchemas}=await import("../../server/tools.mjs");
  const {htmlToPlain,plainToHtml,stripPlanJson}=await import("../../server/chat-text.mjs");
  const {describeToolAction,buildPlanRound}=await import("../../server/chat-plan-labels.mjs");
  const {createTaskOutcome}=await import("../../server/task-outcome.mjs");
  const prompt="计算8000元扣除3268元与1725元后的余额。";
  const ownerA="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",ownerB="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
  await withPage(browser,app,async({page,mock,errors})=>{
    const login=async owner=>{
      await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
      await page.evaluate(({owner,token})=>{
        localStorage.clear();
        localStorage.setItem("wb:login-session","google:"+owner);
        localStorage.setItem("wb:demo-mode","off");
        localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
      },{owner,token:cloudTestToken(owner)});
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    };
    const round=async mode=>{
      const allowed = mode !== 'unavailable';
      const activeToolNames = allowed ? ['calculate'] : [];
      mock.hold({});
      assert.ok(await sendMessage(page,prompt));
      const session=await mock.waitForSession();
      const events=[],outcome=createTaskOutcome();
      const response=allowed?"剩余预算为2000元。":"剩余预算为3007元。";
      const replies=[{text:response,textChunks:[response],toolCalls:[]}];
      if(mode === 'model')replies.unshift({text:"",textChunks:[],toolCalls:[{id:"fixture-calc",type:"function",function:{name:"calculate",arguments:JSON.stringify({expression:"8000-3268-1725"})}}]});
      const ctx={isClosed:()=>false,activeTools:selectToolSchemas({activeToolNames},false),htmlToPlain,plainToHtml,stripPlanJson,describeToolAction,buildPlanRound,
        callModel:async()=>{assert.ok(replies.length);return replies.shift()},
        rewriteAnswer:async()=>assert.fail("无需额外改写"),generateFollowUps:async()=>[],
        taskSignal:signal=>outcome.event("task.signal",signal),
        emit(type,data){events.push({type,data});outcome.event(type,data);}
      };
      await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:prompt,activeToolNames},[{role:"system",content:""},{role:"user",content:prompt}]));
      const expected=allowed?"8000-3268-1725 = 3007 元":"没有找到与其余要求对应的成功执行记录";
      assert.equal(outcome.finish().status,allowed?"completed":"failed");
      const results = events.filter(e => e.type === "tool.result");
      assert.equal(results.length, allowed ? 1 : 0);
      if (allowed) assert.deepEqual(results[0].data.output, { expression: "8000-3268-1725", result: 3007 });
      for(const {type,data} of events) assert.equal(session.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`),true);
      assert.equal(session.endStream(),true);
      await waitForText(page,expected,15000);
      await waitForIdle(page);
      const actual=await chatText(page);
      assert.ok(actual.includes(expected));
      assert.ok(!actual.includes(allowed?"2000":"3007"));
      return session.body.reportExport?.conversationId;
    };
    await login(ownerA);
    await round('model');
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.$$('[data-process-phase="closed"]').then(rows=>rows.length),1);
    for(let i=0;i<50&&!mock.cloudRows.get(ownerA)?.conversations.some(c=>c.messages.some(m=>m.role==="ai"&&m.text.includes("3007")));i++)await sleep(100);
    const task=mock.cloudRows.get(ownerA)?.conversations.find(c=>c.messages.some(m=>m.role==="ai"&&m.text.includes("3007")));
    assert.ok(task,"真实纠正后的正文应保存在正确账号");
    await login(ownerB);
    await round('unavailable');
    assert.ok(!mock.cloudRows.get(ownerB)?.conversations.some(c=>c.messages.some(m=>m.role==="ai"&&m.text.includes("3007"))));
    await round('repaired');
    await login(ownerA);
    assert.ok(await clickSidebarTask(page,task.title));
    await waitForText(page,"8000-3268-1725 = 3007 元",15000);
    assert.ok(!(await chatText(page)).includes("2000"));
    assert.deepEqual(errors,[]);
  },{isolated:true,login:false,modelAutostart:false,ready:async()=>{}});
});
