import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, clickText, sendMessage, startInRealMode, waitForHome, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { openRetryTip } from "./support/regression-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

async function ask(mock, page, questions, text, continuation) {
  mock.hold();
  assert.ok(await sendMessage(page, "帮我规划一次活动"));
  const session = await mock.waitForSession();
  session.write(`event: run.end\ndata: ${JSON.stringify({ text, questionRequired: { id: "question-test", questions, ...(continuation ? { continuation } : {}) } })}\n\n`);
  session.endStream();
  await page.waitForSelector('[data-testid="intent-confirmation"]');
  mock.normal();
}

async function assertQuestionAssets(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="intent-confirmation"] img')].every(image => image.complete));
  const assets = await page.$$eval('[data-testid="intent-confirmation"] img', images => images.map(image => ({
    src: image.getAttribute("src"), loaded: image.complete && image.naturalWidth > 0,
    width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height,
  })));
  assert.ok(assets.length);
  for (const asset of assets) assert.deepEqual([asset.loaded, asset.width, asset.height], [true, 16, 16], asset.src);
}

test("单题单选隐藏计数，hover 显示 Enter，选择后提交给 AI", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [{ id: "0", title: "活动用途？", type: "single", options: ["路演", "汇报"], allowOther: true }], "好的，我先确认活动用途。");
    assert.equal(await page.$('[aria-label="问题进度"]'), null);
    const option = await page.$('[data-question-option="0"]');
    assert.equal(await option.evaluate(node => getComputedStyle(node).fontWeight), "400");
    const other = await page.$('input[aria-label="其他"]');
    assert.equal(await other.evaluate(node => node.placeholder), "其他…");
    assert.equal(await other.evaluate(node => getComputedStyle(node).fontSize), await option.evaluate(node => getComputedStyle(node).fontSize));
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), false);
    await waitForText(page, "好的，我先确认活动用途。");
    await option.hover();
    await assertQuestionAssets(page);
    const icon = await option.$("img");
    assert.ok((await icon.evaluate(node => node.getAttribute("src"))).endsWith("question-enter.svg"));
    assert.equal(await icon.evaluate(node => getComputedStyle(node).visibility), "visible");
    assert.deepEqual(await icon.evaluate(node => [node.getBoundingClientRect().width, node.getBoundingClientRect().height]), [16, 16]);
    await option.click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="intent-confirmation"]'));
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /活动用途？\n路演/);
    assert.ok(mock.calls[1].body.messages.some(message => message.role === "assistant" && message.content === "好的，我先确认活动用途。"));
    // 提交后引导文案与回答记录全部收进「用时 X 秒」过程里：收起时看不到引导文案
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.evaluate(() => document.body.textContent?.includes("好的，我先确认活动用途。")), false);
    await page.click('[data-process-phase="closed"] button');
    await waitForText(page, "好的，我先确认活动用途。");
    assert.deepEqual(errors, []);
  });
});

test("演示任务提交回答后交给 Agent 继续完成任务，回答并入执行过程", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    // 演示任务的模型继续执行：withTool=true 模拟带一次工具调用，false 模拟无工具直接结束。
    const continueRun = async (answer, withTool = true) => {
      const session = await mock.waitForSession();
      const send = (event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (withTool) {
        send("plan.summary", {
          text: "正在按回答完善活动方案", title: "完善方案", round: 0,
          intents: [{ type: "generate", text: "生成活动方案", status: "running" }], slots: [0],
        });
        send("tool.call", { callId: "call-1", name: "analyze_plan", label: "整理活动方案", icon: "react-analyze", round: 0, args: {} });
        send("tool.result", { callId: "call-1", name: "analyze_plan", label: "整理活动方案", ok: true, round: 0, output: {} });
      }
      assert.equal(session.beginAnswer(answer), true);
      assert.equal(session.finish(), true);
      mock.normal();
      return session;
    };

    await page.evaluate(() => {
      const key = "bluecloud.demo.bluecloud.app.conversations";
      const tasks = JSON.parse(localStorage.getItem(key));
      const group = tasks.flatMap(task => task.messages).find(message => message.intentConfirmation?.id === "demo-intent-single").intentConfirmation;
      group.questions[0].options.push("庆典");
      localStorage.setItem(key, JSON.stringify(tasks));
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickSidebarTask(page, "意图确认演示（单个问题）"));
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    assert.equal(await page.$$eval('[data-question-option]', nodes => nodes.length), 4);
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node.placeholder), "其他…");
    await waitForText(page, "好的，我先确认几个细节。");
    assert.equal(await page.$('[aria-label="问题进度"]'), null);
    mock.hold();
    await page.click('[data-question-option="0"]');
    // 这一轮模型没调工具、直接回正文：过程也不能消失，要收起成「用时 X 秒」的完成态
    await continueRun("已按你的回答开始策划活动。", false);
    assert.equal(mock.calls.length, 1);
    assert.match(mock.calls[0].userText, /活动的主要用途是什么？\n路演/);
    assert.ok(mock.calls[0].body.messages.some(message => message.role === "assistant" && message.content === "好的，我先确认几个细节。"));
    await waitForText(page, "已按你的回答开始策划活动。");

    // 演示回答同样收进执行过程：不再铺成用户气泡，过程收起为「用时 X 秒」，展开可见回答详情
    assert.deepEqual(await page.$$eval(".user-message", nodes => nodes.map(node => node.textContent.trim())), ["帮我策划一次活动。"]);
    assert.equal(await page.$('[data-intent-answered-variant="standalone"]'), null);
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.match(await page.$eval('[data-process-phase="closed"]', node => node.textContent), /用时 \d+ 秒/);
    assert.equal(await page.$('[data-testid="intent-answered"]'), null, "过程收起时回答记录随过程隐藏");
    await page.click('[data-process-phase="closed"] button');
    await page.waitForSelector('[data-testid="intent-answered"][data-intent-answered-variant="process"]');
    const singleInProcess = await page.evaluate(() => {
      const process = document.querySelector("[data-process-phase]");
      const row = process?.querySelector('[data-testid="intent-answered"]');
      const intro = [...(process?.querySelectorAll("p") ?? [])].find(node => node.textContent.includes("好的，我先确认几个细节。"));
      const introBox = intro?.getBoundingClientRect();
      const rowBox = row?.getBoundingClientRect();
      return { rowInProcess: Boolean(row && process?.contains(row)), introInProcess: Boolean(intro && process?.contains(intro)), gap: introBox && rowBox ? Math.round(rowBox.top - introBox.bottom) : null };
    });
    assert.deepEqual(singleInProcess, { rowInProcess: true, introInProcess: true, gap: 12 });
    assert.equal(await page.$eval('[data-process-phase]', node => node.textContent.includes("任务目标")), false, "无工具轮展开不露任务目标摘要");
    await page.click('[data-testid="intent-answered"] > button');
    await page.waitForSelector('[data-testid="intent-answer-detail"]');
    assert.deepEqual(await page.$$eval('[data-testid="intent-answer-detail"] > div > p:first-child', nodes => nodes.map(node => node.textContent.trim())), ["活动的主要用途是什么？"]);
    assert.deepEqual(await page.$$eval('[data-testid="intent-answer-detail"] > div > p:nth-child(2)', nodes => nodes.map(node => node.textContent.trim())), ["路演"]);

    assert.ok(await clickSidebarTask(page, "意图确认演示（多个问题）"));
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    assert.equal(await page.$eval('[aria-label="问题进度"]', node => node.textContent.trim()), "1/3");
    await page.click('[data-question-option="0"]');
    await waitForText(page, "活动面向哪些受众？");
    await page.click('input[type="checkbox"]');
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), true);
    await clickText(page, "下一题");
    await waitForText(page, "还有什么需要补充的吗？");
    assert.deepEqual(await page.$$eval('[data-testid="intent-confirmation"] > div:last-child > button', nodes => nodes.map(node => getComputedStyle(node).fontWeight)), ["400"]);
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), false);
    await page.type('textarea[aria-label="请输入回答"]', "无需补充");
    mock.hold();
    await clickText(page, "提交");
    await continueRun("已按你的回答整理多题活动方案。");
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /活动的主要用途是什么？\n路演/);
    assert.match(mock.calls[1].userText, /活动面向哪些受众？\n客户/);
    assert.match(mock.calls[1].userText, /还有什么需要补充的吗？\n无需补充/);
    await waitForText(page, "已按你的回答整理多题活动方案。");

    // 多个问题的演示回答同样并入过程，详情卡按题展示回答
    assert.deepEqual(await page.$$eval(".user-message", nodes => nodes.map(node => node.textContent.trim())), ["帮我策划一次活动。"]);
    assert.equal(await page.$('[data-intent-answered-variant="standalone"]'), null);
    await page.waitForSelector('[data-process-phase="closed"]');
    await page.click('[data-process-phase="closed"] button');
    await page.waitForSelector('[data-testid="intent-answered"][data-intent-answered-variant="process"]');
    await page.click('[data-testid="intent-answered"] > button');
    await page.waitForSelector('[data-testid="intent-answer-detail"]');
    assert.deepEqual(await page.$$eval('[data-testid="intent-answer-detail"] > div', nodes => nodes.map(pair => [...pair.children].map(node => node.textContent.trim()))), [
      ["活动的主要用途是什么？", "路演"],
      ["活动面向哪些受众？", "客户"],
      ["还有什么需要补充的吗？", "无需补充"],
    ]);
    assert.deepEqual(errors, []);
  });
});

test("超限的历史问题明确提示，不能静默隐藏选项或题目", { timeout: 90000 }, async () => {
  for (const questions of [
    [{ id: "0", title: "用途", type: "single", options: ["一", "二", "三", "四", "五"], allowOther: true }],
    Array.from({ length: 5 }, (_, id) => ({ id: String(id), title: `问题${id}`, type: "text", options: [], allowOther: false })),
  ]) {
    await withPage(browser, app, async ({ page, mock, errors }) => {
      await ask(mock, page, questions);
      await waitForText(page, "此问题组超出数量限制，无法显示。请关闭后重新发起请求。");
      assert.equal(await page.$$eval('[data-question-option]', nodes => nodes.length), 0);
      await clickText(page, "关闭");
      await page.waitForFunction(() => !document.querySelector('[data-testid="intent-confirmation"]'));
      assert.equal(mock.calls.length, 1);
      assert.deepEqual(errors, []);
    });
  }
});

test("提交后模型失败时保留回答并显示错误", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [{ id: "0", title: "活动用途？", type: "single", options: ["模拟失败"], allowOther: false }]);
    mock.hold();
    await page.click('[data-question-option="0"]');
    const session = await mock.waitForSession();
    session.write('event: run.error\ndata: {"message":"服务暂时不可用"}\n\n');
    session.endStream();
    await waitForText(page, "服务暂时不可用");
    await page.waitForSelector('[data-testid="intent-submit-failure"]');
    assert.deepEqual(await page.$$eval(".user-message",nodes=>nodes.map(n=>n.textContent.trim())),["帮我规划一次活动"]);
    await page.click('[data-testid="intent-answered"] button');
    await waitForText(page,"活动用途？");
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /活动用途？\n模拟失败/);
    mock.normal();
    const retry = await openRetryTip(page);
    assert.ok(retry);
    await retry.click();
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 3);
    assert.match(mock.calls[2].userText, /活动用途？\n模拟失败/);
    assert.deepEqual(errors, []);
  });
});

test("多题可切换和跳过，刷新恢复草稿，最终统一提交", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await ask(mock, page, [
      { id: "0", title: "选择用途", type: "single", options: ["路演", "汇报"], allowOther: false },
      { id: "1", title: "选择受众", type: "multiple", options: ["客户", "同事"], allowOther: true },
      { id: "2", title: "补充说明", type: "text", options: [], allowOther: false },
    ]);
    assert.equal(await page.$eval('[aria-label="问题进度"]', node => node.textContent.trim()), "1/3");
    const option = await page.$('[data-question-option="0"]');
    await option.hover();
    assert.ok((await option.$eval("img", node => node.getAttribute("src"))).endsWith("question-next.svg"));
    await option.click();
    await waitForText(page, "选择受众");
    await assertQuestionAssets(page);
    await page.click('[aria-label="上一个问题"]');
    assert.equal(await page.$eval('[data-question-option="0"]', node => node.getAttribute("aria-pressed")), "true");
    await page.click('[aria-label="下一个问题"]');
    await page.click('input[type="checkbox"]');
    await assertQuestionAssets(page);
    await page.click('[aria-label="输入其他"]');
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node === document.activeElement), true);
    await page.type('input[aria-label="其他"]', "投资者");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickSidebarTask(page, "帮我规划一次活动"));
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await waitForText(page, "待确认");
    await waitForText(page, "等待你的回答");
    assert.equal(await page.$eval('input[type="checkbox"]', node => node.checked), true);
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node.value), "投资者");
    await clickText(page, "下一题");
    await waitForText(page, "补充说明");
    await assertQuestionAssets(page);
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), false);
    await page.type('textarea[aria-label="请输入回答"]', "没有补充");
    await clickText(page, "提交");
    await page.waitForFunction(() => !document.querySelector('[data-testid="intent-confirmation"]'));
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /选择用途\n路演/);
    assert.match(mock.calls[1].userText, /选择受众\n客户、投资者/);
    assert.match(mock.calls[1].userText, /补充说明\n没有补充/);
    assert.deepEqual(errors, []);
  });
});

test("模型给出的其他选项变成输入框，待确认状态在提交后消失", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await ask(mock, page, [{ id: "0", title: "活动用途", type: "single", options: ["路演", "其他"], allowOther: false }]);
    await waitForText(page, "等待你的回答");
    await waitForText(page, "待确认");
    assert.equal(await page.$$eval('[data-question-option]', nodes => nodes.length), 1);
    const other = await page.$('input[aria-label="其他"]');
    assert.ok(other);
    assert.equal(await other.evaluate(node => getComputedStyle(node, "::placeholder").color), "rgba(24, 24, 24, 0.26)");
    await other.click();
    assert.equal(mock.calls.length, 1, "点击其他不得直接提交");
    await other.type("产品发布");
    assert.equal(await other.evaluate(node => node.parentElement.querySelector("button")?.textContent.trim()), "提交");
    assert.equal(await other.evaluate(node => node.parentElement.getBoundingClientRect().height), 48);
    await clickText(page, "提交");
    await page.waitForFunction(() => !document.querySelector('[data-testid="intent-confirmation"]'));
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /活动用途\n产品发布/);
    assert.equal(await page.evaluate(() => document.body.textContent.includes("等待你的回答")), false);
    assert.equal(await page.evaluate(() => document.body.textContent.includes("待确认")), false);
    assert.deepEqual(errors, []);
  });
});

test("多选其他仅在输入内容后显示勾选并随其他选项提交", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [{ id: "0", title: "目标受众", type: "multiple", options: ["客户", "同事", "其他"], allowOther: true }]);
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), false);
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node.placeholder), "其他…");
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] input[type="checkbox"]', nodes => nodes.length), 2);
    assert.deepEqual(await page.$$eval('[data-testid="intent-confirmation"] label', nodes => nodes.map(node => node.getBoundingClientRect().height)), [48, 48]);
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node.parentElement.getBoundingClientRect().height), 48);
    await assertQuestionAssets(page);
    await page.click('input[type="checkbox"]');
    await page.click('[aria-label="输入其他"]');
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node === document.activeElement), true);
    assert.ok((await page.$eval('[aria-label="输入其他"] img', node => node.getAttribute("src"))).endsWith("question-checkbox.svg"));
    await page.type('input[aria-label="其他"]', "投资者");
    assert.ok((await page.$eval('[aria-label="输入其他"] img', node => node.getAttribute("src"))).endsWith("question-checkbox-checked.svg"));
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.match(mock.calls[1].userText, /目标受众\n客户、投资者/);
    assert.deepEqual(errors, []);
  });
});

test("跳过前面的题目后，最后一题多选只提交一次", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [
      { id: "0", title: "活动用途", type: "single", options: ["路演"], allowOther: false },
      { id: "1", title: "目标受众", type: "multiple", options: ["客户"], allowOther: false },
    ]);
    await clickText(page, "跳过");
    await waitForText(page, "目标受众");
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), false);
    await page.click('input[type="checkbox"]');
    await page.evaluate(() => {
      const checkbox = document.querySelector('[data-testid="intent-confirmation"] input[type="checkbox"]');
      const button = [...document.querySelectorAll("button")].find(node => node.textContent.trim() === "提交" && node.offsetParent);
      checkbox.focus();
      // A keyboard submission followed by duplicate clicks within one render still sends only once.
      checkbox.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
      button.click();
      button.click();
    });
    await page.waitForFunction(() => !document.querySelector('[data-testid="intent-confirmation"]'));
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /活动用途\n已跳过/);
    assert.match(mock.calls[1].userText, /目标受众\n客户/);
    assert.deepEqual(errors, []);
  });
});

test("单题多行输入自动聚焦且没有跳过", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [{ id: "0", title: "补充说明", type: "text", options: [], allowOther: false }]);
    assert.equal(await page.$eval('textarea[aria-label="请输入回答"]', node => node === document.activeElement), true);
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), false);
    const input = 'textarea[aria-label="请输入回答"]';
    await page.keyboard.press("Enter");
    assert.equal(await page.$eval(input, node => node.value), "", "空答案不能提交或误插入换行");
    assert.equal(mock.calls.length, 1);
    await page.type(input, "更多说明");
    await page.keyboard.down("Shift");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Shift");
    await page.type(input, "第二行");
    assert.equal(await page.$eval(input, node => node.value), "更多说明\n第二行", "Shift+Enter 保留多行编辑");
    await page.$eval(input, node => {
      const key = init => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", ...init });
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      node.dispatchEvent(key({}));
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      node.dispatchEvent(key({ isComposing: true }));
      node.dispatchEvent(key({ keyCode: 229 }));
      node.dispatchEvent(key({ repeat: true }));
      document.body.tabIndex = -1;
      document.body.focus();
    });
    await page.keyboard.press("Enter");
    assert.equal(mock.calls.length, 1, "中文选字、按住回车和卡片外按回车均不得提交");
    assert.ok(await page.$('[data-testid="intent-confirmation"]'));
    await page.focus(input);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /补充说明\n更多说明\n第二行/);
    assert.deepEqual(errors, []);
  });
});

test("多题的最后一题单选将其他的提交放在输入行内，不显示跳过", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [
      { id: "0", title: "活动用途", type: "single", options: ["路演"], allowOther: true },
      { id: "1", title: "选择城市", type: "single", options: ["北京"], allowOther: true },
    ]);
    await page.type('input[aria-label="其他"]', "培训");
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node.parentElement.querySelector("button")?.textContent.trim()), "下一题");
    await page.keyboard.press("Enter");
    assert.equal(await page.$eval('[aria-label="问题进度"]', node => node.textContent.trim()), "1/2", "前一题不受新提交快捷键影响");
    assert.equal(mock.calls.length, 1);
    await clickText(page, "下一题");
    await waitForText(page, "选择城市");
    assert.equal(await page.$eval('[aria-label="问题进度"]', node => node.textContent.trim()), "2/2");
    await assertQuestionAssets(page);
    await page.type('input[aria-label="其他"]', "杭州");
    assert.equal(await page.$eval('input[aria-label="其他"]', node => node.parentElement.querySelector("button")?.textContent.trim()), "提交");
    assert.equal(await page.$$eval('[data-testid="intent-confirmation"] button', nodes => nodes.some(node => node.textContent.trim() === "跳过")), false);
    const layout = await page.$eval('input[aria-label="其他"]', node => {
      const row = node.parentElement.getBoundingClientRect();
      const submit = node.parentElement.querySelector("button").getBoundingClientRect();
      return { rowHeight: row.height, submitHeight: submit.height };
    });
    assert.deepEqual(layout, { rowHeight: 48, submitHeight: 32 });
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.match(mock.calls[1].userText, /活动用途\n培训/);
    assert.match(mock.calls[1].userText, /选择城市\n杭州/);
    assert.deepEqual(errors, []);
  });
});

test("切换到另一个多行问题时重新聚焦输入框", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [
      { id: "0", title: "第一项说明", type: "text", options: [], allowOther: false },
      { id: "1", title: "第二项说明", type: "text", options: [], allowOther: false },
    ]);
    assert.equal(await page.$eval('textarea[aria-label="请输入回答"]', node => node === document.activeElement), true);
    await page.type('textarea[aria-label="请输入回答"]', "第一项");
    await clickText(page, "下一题");
    await waitForText(page, "第二项说明");
    assert.equal(await page.$eval('textarea[aria-label="请输入回答"]', node => node === document.activeElement), true);
    assert.deepEqual(errors, []);
  });
});

test("答案中的示例关键词不会拦截 AI 对话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await ask(mock, page, [{ id: "0", title: "请选择结果", type: "single", options: ["模拟失败"], allowOther: false }]);
    await page.click('[data-question-option="0"]');
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /请选择结果\n模拟失败/);
    assert.deepEqual(errors, []);
  });
});

test("切换会话后问题和回答仍属于原会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await ask(mock, page, [{ id: "0", title: "活动用途", type: "single", options: ["路演"], allowOther: false }]);
    assert.ok(await clickText(page, "新任务"));
    await waitForHome(page);
    assert.ok(await sendMessage(page, "另一项独立任务"));
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.ok(await clickSidebarTask(page, "帮我规划一次活动"));
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await page.click('[data-question-option="0"]');
    await page.waitForFunction(() => document.body.textContent?.includes("已收到："));
    assert.equal(mock.calls.length, 3);
    assert.match(mock.calls[2].userText, /活动用途\n路演/);
    assert.ok(!JSON.stringify(mock.calls[2].body.messages).includes("另一项独立任务"));
    assert.deepEqual(errors, []);
  });
});

test("审批恢复后仍可显示结构化确认问题", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ approval: { threadId: "thread-question", approvalId: "approval-question", targetName: "预算草稿" } });
    assert.ok(await sendMessage(page, "删除预算草稿"));
    await waitForText(page, "允许删除「预算草稿」内容吗？");
    mock.respondToNextResume({ events: [
      { type: "run.resume", data: { threadId: "thread-question", approvalId: "approval-question", decision: "approve" } },
      { type: "tool.result", data: { callId: "call", name: "debug_delete_note", label: "删除预算草稿", ok: true, output: {}, approvalId: "approval-question", approvalDecision: "approve", approvalStatus: "approved" } },
      { type: "run.end", data: { questionRequired: { id: "after-approval", questions: [{ id: "0", title: "还要做什么？", type: "text", options: [], allowOther: false }] } } },
      { type: "run.end", data: { text: "", followUps: [] } },
    ] });
    await clickText(page, "允许本次");
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await waitForText(page, "还要做什么？");
    assert.equal(await page.$('[data-testid="deletion-approval-card"]'), null);
    assert.deepEqual(errors, []);
  });
});

test("关闭问题不发送新消息，刷新后不再出现", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await ask(mock, page, [{ id: "0", title: "请说明要求", type: "text", options: [], allowOther: false }], undefined, { token: "test-client-continuation", source: "clarification" });
    await waitForText(page, "等待你的回答");
    await page.click('[aria-label="关闭确认问题"]');
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.match(await page.$eval('[data-process-phase="closed"]',node=>node.textContent),/用时 \d+ 秒/);
    await page.click('[data-process-phase="closed"] button[aria-expanded="false"]');
    await waitForText(page, "已取消回答");
    assert.equal(await page.$eval('[data-tool-icon="react-cancel"] img', img => img.getAttribute("src")), "/assets/react-cancel.svg");
    await waitForText(page,"由于未收到回答，无法继续处理");
    assert.equal(mock.calls.length,1);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickSidebarTask(page, "帮我规划一次活动"));
    assert.equal(await page.$('[data-testid="intent-confirmation"]'), null);
    await page.waitForSelector('[data-process-phase="closed"]');
    await page.click('[data-process-phase="closed"] button[aria-expanded="false"]');
    await waitForText(page,"已取消回答");
    assert.equal(await page.$eval('[data-tool-icon="react-cancel"] img', img => img.getAttribute("src")), "/assets/react-cancel.svg");
    assert.equal(mock.calls.length, 1);
    assert.deepEqual(errors, []);
  });
});

test("演示意图关闭后保留收起过程、无真实调用", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, "意图确认演示（单个问题）"));
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await waitForText(page, "等待你的回答");
    await page.click('[aria-label="关闭确认问题"]');
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.match(await page.$eval('[data-process-phase="closed"]', node => node.textContent), /用时 \d+ 秒/);
    assert.equal(await page.$('[data-testid="intent-confirmation"]'), null);
    await page.click('[data-process-phase="closed"] button[aria-expanded="false"]');
    await waitForText(page, "已取消回答");
    assert.equal(await page.$eval('[data-tool-icon="react-cancel"] img', img => img.getAttribute("src")), "/assets/react-cancel.svg");
    assert.equal(mock.calls.length, 0);
    await startInRealMode(page);
    assert.equal(await page.$('[data-intent-status="cancelled"]'), null);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true });
});

test("提交回答后并入执行过程，过程内可展开回答详情且刷新后保留", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await ask(mock, page, [
      { id: "0", title: "活动用途", type: "single", options: ["路演", "汇报"], allowOther: false },
      { id: "1", title: "目标受众", type: "single", options: ["客户", "同事"], allowOther: false },
      { id: "2", title: "补充说明", type: "text", options: [], allowOther: false },
    ], "好的，我先确认活动用途。");
    await page.click('[data-question-option="0"]');
    await waitForText(page, "目标受众");
    await clickText(page, "跳过");
    await waitForText(page, "补充说明");
    await page.type('textarea[aria-label="请输入回答"]', "更多说明");
    mock.hold();
    await clickText(page, "提交");
    const session = await mock.waitForSession();
    const send = (event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("plan.summary", {
      text: "正在梳理活动方案", title: "需求梳理", round: 0,
      intents: [{ type: "generate", text: "生成活动方案", status: "running" }], slots: [0],
    });
    send("tool.call", { callId: "call-1", name: "create_workbench", label: "生成活动方案", icon: "react-generate", round: 0, args: {} });
    send("tool.result", { callId: "call-1", name: "create_workbench", label: "生成活动方案", ok: true, round: 0, output: {} });
    assert.equal(session.beginAnswer("已按你的回答开始整理。"), true);
    assert.equal(session.finish(), true);
    await waitForText(page, "已按你的回答开始整理。");
    await page.waitForSelector('[data-process-phase="closed"]');

    // 回答不再铺成用户气泡，也不再作为独立消息露在过程外
    assert.deepEqual(await page.$$eval(".user-message", nodes => nodes.map(node => node.textContent.trim())), ["帮我规划一次活动"]);
    assert.equal(await page.$('[data-testid="intent-answered"]'), null, "过程收起时回答记录随过程一起隐藏");

    // 展开执行过程：引导文案在最上，其下是「用户已回答问题」一行
    await page.click('[data-process-phase="closed"] button');
    await page.waitForSelector('[data-testid="intent-answered"][data-intent-answered-variant="process"]');
    const inProcess = await page.evaluate(() => {
      const process = document.querySelector("[data-process-phase]");
      const row = process?.querySelector('[data-testid="intent-answered"]');
      const intro = [...(process?.querySelectorAll("p") ?? [])].find(node => node.textContent.includes("好的，我先确认活动用途。"));
      const introBox = intro?.getBoundingClientRect();
      const rowBox = row?.getBoundingClientRect();
      return {
        rowInProcess: Boolean(row && process?.contains(row)),
        introInProcess: Boolean(intro && process?.contains(intro)),
        introAboveRow: Boolean(introBox && rowBox && Math.round(rowBox.top - introBox.bottom) === 12),
      };
    });
    assert.deepEqual(inProcess, { rowInProcess: true, introInProcess: true, introAboveRow: true });

    // hover 前箭头不可见；点击行展开回答详情卡
    const rowButton = await page.$('[data-testid="intent-answered"] > button');
    assert.equal(await rowButton.evaluate(node => getComputedStyle(node.querySelector("span[aria-hidden]")).opacity), "0");
    await rowButton.click();
    await page.waitForSelector('[data-testid="intent-answer-detail"]');
    const detail = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="intent-answer-detail"]');
      const style = getComputedStyle(card);
      return {
        background: style.backgroundColor, borderRadius: style.borderRadius, marginLeft: style.marginLeft,
        padding: `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`,
        rows: [...card.children].map(pair => [...pair.children].map(node => ({
          text: node.textContent.trim(), color: getComputedStyle(node).color, weight: getComputedStyle(node).fontWeight,
        }))),
      };
    });
    assert.equal(detail.background, "rgba(24, 24, 24, 0.04)");
    assert.equal(detail.borderRadius, "12px");
    assert.equal(detail.marginLeft, "24px");
    assert.equal(detail.padding, "12px 16px 12px 16px");
    assert.deepEqual(detail.rows.map(pair => pair.map(cell => cell.text)), [
      ["活动用途", "路演"], ["目标受众", "跳过"], ["补充说明", "更多说明"],
    ]);
    assert.equal(detail.rows[0][0].weight, "500");
    assert.equal(detail.rows[0][1].weight, "400");
    assert.equal(detail.rows[1][1].color, "rgba(24, 24, 24, 0.38)");

    // 刷新后回答记录仍随执行过程保留
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickSidebarTask(page, "帮我规划一次活动"));
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.deepEqual(await page.$$eval(".user-message", nodes => nodes.map(node => node.textContent.trim())), ["帮我规划一次活动"]);
    await page.click('[data-process-phase="closed"] button');
    await page.waitForSelector('[data-testid="intent-answered"][data-intent-answered-variant="process"]');
    await waitForText(page, "好的，我先确认活动用途。");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("回答后 Agent 无工具直接结束时仍收起为「用时」过程，回答记录留在过程内", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await ask(mock, page, [
      { id: "0", title: "活动用途", type: "single", options: ["路演", "汇报"], allowOther: false },
    ], "好的，我先确认活动用途。");
    mock.hold();
    await page.click('[data-question-option="0"]');
    const session = await mock.waitForSession();
    // 模型这一轮不调任何工具，直接返回正文
    assert.equal(session.beginAnswer("明白，下面直接给出活动方案。"), true);
    assert.equal(session.finish(), true);
    mock.normal();
    await waitForText(page, "明白，下面直接给出活动方案。");

    // 结束时仍是标准的「用时 X 秒 >」收起态，不再把引导文案和回答记录裸摆在消息里
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.match(await page.$eval('[data-process-phase="closed"]', node => node.textContent), /用时 \d+ 秒/);
    assert.equal(await page.$('[data-testid="intent-answered"][data-intent-answered-variant="standalone"]'), null);
    assert.equal(await page.$('[data-testid="intent-answered"]'), null, "过程收起时回答记录随过程隐藏");
    assert.deepEqual(await page.$$eval(".user-message", nodes => nodes.map(node => node.textContent.trim())), ["帮我规划一次活动"]);
    // 引导文案不应以正文形式露在过程外
    const beforeProcess = await page.evaluate(() => {
      const process = document.querySelector("[data-process-phase]");
      const messages = [...document.querySelectorAll("[data-message-index]")];
      return messages.filter(node => !node.contains(process)).some(node => (node.textContent || "").includes("好的，我先确认活动用途。"));
    });
    assert.equal(beforeProcess, false);

    await page.click('[data-process-phase="closed"] button');
    await page.waitForSelector('[data-testid="intent-answered"][data-intent-answered-variant="process"]');
    await waitForText(page, "好的，我先确认活动用途。");
    assert.equal(await page.$eval('[data-process-phase]', node => node.textContent.includes("任务目标")), false);
    const inside = await page.evaluate(() => {
      const process = document.querySelector("[data-process-phase]");
      const row = process?.querySelector('[data-testid="intent-answered"]');
      const intro = [...(process?.querySelectorAll("p") ?? [])].find(node => node.textContent.includes("好的，我先确认活动用途。"));
      return Boolean(row && process?.contains(row) && intro && process?.contains(intro));
    });
    assert.equal(inside, true);

    // 刷新后同样保持「用时」收起态，展开仍在过程内
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickSidebarTask(page, "帮我规划一次活动"));
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.$('[data-testid="intent-answered"]'), null);
    await page.click('[data-process-phase="closed"] button');
    await page.waitForSelector('[data-testid="intent-answered"][data-intent-answered-variant="process"]');
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("多轮意图确认沿用同一条执行过程，前几轮回答与等待态都收在过程内", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await ask(mock, page, [
      { id: "0", title: "活动用途", type: "single", options: ["路演", "汇报"], allowOther: false },
    ], "好的，我先确认活动用途。");

    // 第一轮回答后 Agent 再次发起确认（同一任务中途的第二轮问题）
    mock.hold();
    await page.click('[data-question-option="0"]');
    const first = await mock.waitForSession();
    first.write(`event: run.end\ndata: ${JSON.stringify({
      text: "好的，再确认一下受众。",
      questionRequired: { id: "question-round-2", questions: [{ id: "0", title: "目标受众", type: "single", options: ["客户", "同事"], allowOther: false }] },
    })}\n\n`);
    first.endStream();
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await waitForText(page, "目标受众");
    await waitForText(page, "好的，再确认一下受众。");

    // 等待第二轮确认期间：第一轮的回答记录、第二轮引导文案与「等待你的回答」全部在同一条过程里，
    // 不再出现过程外的独立「用户已回答问题」或重复引导文案
    const waiting = await page.evaluate(() => {
      const process = document.querySelector('[data-testid="process-waiting-intent"]');
      const rows = [...document.querySelectorAll('[data-testid="intent-answered"]')];
      const text = document.body.textContent ?? "";
      const count = needle => text.split(needle).length - 1;
      return {
        hasProcess: Boolean(process),
        standaloneRows: rows.filter(row => row.getAttribute("data-intent-answered-variant") === "standalone").length,
        processRows: rows.filter(row => row.getAttribute("data-intent-answered-variant") === "process").length,
        rowsInside: rows.every(row => Boolean(process?.contains(row))),
        introCount: count("好的，我先确认活动用途。"),
        nextIntroCount: count("好的，再确认一下受众。"),
        answeredLabelCount: count("用户已回答问题"),
        waitingInside: Boolean(process && process.textContent?.includes("等待你的回答")),
        nextIntroInsideProcess: Boolean(process && process.textContent?.includes("好的，再确认一下受众。")),
        introInsideProcess: Boolean(process && process.textContent?.includes("好的，我先确认活动用途。")),
      };
    });
    assert.deepEqual(waiting, {
      hasProcess: true, standaloneRows: 0, processRows: 1, rowsInside: true,
      introCount: 1, nextIntroCount: 1, answeredLabelCount: 1,
      waitingInside: true, nextIntroInsideProcess: true, introInsideProcess: true,
    });

    // 第二轮回答：Agent 继续执行并完成任务
    mock.hold();
    await page.click('[data-question-option="0"]');
    const second = await mock.waitForSession();
    const send = (event, data) => second.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("plan.summary", {
      text: "正在按两轮回答完善方案", title: "完善方案", round: 0,
      intents: [{ type: "generate", text: "生成活动方案", status: "running" }], slots: [0],
    });
    send("tool.call", { callId: "call-1", name: "create_workbench", label: "生成活动方案", icon: "react-generate", round: 0, args: {} });
    send("tool.result", { callId: "call-1", name: "create_workbench", label: "生成活动方案", ok: true, round: 0, output: {} });
    assert.equal(second.beginAnswer("已按两轮回答完成活动方案。"), true);
    assert.equal(second.finish(), true);
    mock.normal();
    await waitForText(page, "已按两轮回答完成活动方案。");
    await page.waitForFunction(() => !document.querySelector('[data-testid="intent-confirmation"]'));
    assert.equal(mock.calls.length, 3);
    assert.match(mock.calls[1].userText, /活动用途\n路演/);
    assert.match(mock.calls[2].userText, /目标受众\n客户/);
    assert.ok(mock.calls[2].body.messages.some(message => message.role === "assistant" && message.content === "好的，我先确认活动用途。"));
    assert.ok(mock.calls[2].body.messages.some(message => message.role === "assistant" && message.content === "好的，再确认一下受众。"));
    assert.ok(mock.calls[2].body.messages.some(message => message.role === "user" && /活动用途\n路演/.test(message.content)));

    // 结束后统一收进唯一一条「用时 X 秒」过程，过程外没有任何回答记录 / 引导文案
    assert.deepEqual(await page.$$eval(".user-message", nodes => nodes.map(node => node.textContent.trim())), ["帮我规划一次活动"]);
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.$('[data-testid="process-waiting-intent"]'), null);
    assert.equal(await page.$$eval('[data-process-phase="closed"]', nodes => nodes.length), 1, "整个多轮流程只留一条执行过程");
    assert.match(await page.$eval('[data-process-phase="closed"]', node => node.textContent), /用时 \d+ 秒/);
    assert.equal(await page.$$eval('[data-testid="intent-answered"]', nodes => nodes.length), 0, "过程收起时回答记录随过程隐藏");
    const outsideLeaks = await page.evaluate(() => {
      const process = document.querySelector("[data-process-phase]");
      return [...document.querySelectorAll("[data-message-index]")].filter(node => !node.contains(process))
        .some(node => /好的，我先确认活动用途。|好的，再确认一下受众。|用户已回答问题/.test(node.textContent ?? ""));
    });
    assert.equal(outsideLeaks, false);

    // 展开执行过程：两轮「引导文案 + 用户已回答问题」按顺序都在过程里，块间距 12px
    await page.click('[data-process-phase="closed"] button');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="intent-answered"][data-intent-answered-variant="process"]').length === 2);
    const expanded = await page.evaluate(() => {
      const process = document.querySelector("[data-process-phase]");
      const rows = [...(process?.querySelectorAll('[data-testid="intent-answered"]') ?? [])];
      const intros = [...(process?.querySelectorAll("p") ?? [])].filter(node => /好的，我先确认活动用途。|好的，再确认一下受众。/.test(node.textContent ?? ""));
      const box = node => node?.getBoundingClientRect();
      const ordered = [...intros, ...rows].sort((a, b) => box(a).top - box(b).top);
      const gaps = ordered.slice(1).map((node, i) => Math.round(box(node).top - box(ordered[i]).bottom));
      return {
        rows: rows.length,
        rowsInside: rows.every(row => Boolean(process?.contains(row))),
        intros: intros.map(node => node.textContent.trim()),
        introsInside: intros.every(node => Boolean(process?.contains(node))),
        order: ordered.map(node => node.getAttribute("data-testid") === "intent-answered" ? "row" : node.textContent.trim()),
        gaps,
        hasGoal: Boolean(process?.textContent?.includes("任务目标")),
      };
    });
    assert.deepEqual(expanded, {
      rows: 2, rowsInside: true,
      intros: ["好的，我先确认活动用途。", "好的，再确认一下受众。"], introsInside: true,
      order: ["好的，我先确认活动用途。", "row", "好的，再确认一下受众。", "row"],
      gaps: [12, 12, 12], hasGoal: false,
    });

    // 两行回答记录各自能展开对应轮的详情卡
    const rowButtons = await page.$$('[data-testid="intent-answered"] > button');
    await rowButtons[0].click();
    await page.waitForSelector('[data-testid="intent-answer-detail"]');
    assert.deepEqual(await page.$$eval('[data-testid="intent-answer-detail"] > div > p:first-child', nodes => nodes.map(node => node.textContent.trim())), ["活动用途"]);
    await rowButtons[1].click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="intent-answer-detail"]').length === 2);
    assert.deepEqual(await page.$$eval('[data-testid="intent-answer-detail"]', nodes => nodes.map(card => [...card.querySelectorAll("p")].map(node => node.textContent.trim()))), [
      ["活动用途", "路演"], ["目标受众", "客户"],
    ]);

    // 刷新后仍是同一条收起的过程，展开两轮记录都在过程内
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickSidebarTask(page, "帮我规划一次活动"));
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.$$eval('[data-process-phase="closed"]', nodes => nodes.length), 1);
    assert.equal(await page.$('[data-testid="intent-answered"]'), null);
    await page.click('[data-process-phase="closed"] button');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="intent-answered"][data-intent-answered-variant="process"]').length === 2);
    assert.equal(await page.$('[data-testid="intent-answered"][data-intent-answered-variant="standalone"]'), null);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("首轮调过工具再弹卡时，等待态与提交后都只保留一条「用时」过程", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    mock.hold();
    assert.ok(await sendMessage(page, "创建一个自动化任务，每天早上汇总未读邮件"));
    const first = await mock.waitForSession();
    const emit = (session, event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    emit(first, "plan.summary", {
      text: "正在检查自动化执行条件", title: "检查执行条件", round: 0,
      intents: [{ type: "execute", text: "创建自动化任务", status: "running" }], slots: [0],
    });
    emit(first, "tool.call", { callId: "auto-1", name: "create_automation", label: "检查自动化条件", icon: "react-check", round: 0, args: {} });
    emit(first, "tool.result", { callId: "auto-1", name: "create_automation", label: "检查自动化条件", ok: true, round: 0, output: { created: false, missing: ["time"] } });
    emit(first, "run.end", {
      text: "好的，我先确认一下任务的执行条件。",
      questionRequired: { id: "question-time", questions: [{ id: "0", title: "希望每天几点执行？", type: "single", options: ["08:00", "09:00", "10:00"], allowOther: true }] },
    });
    first.endStream();
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    mock.normal();

    // 等待确认期间：同一条过程进入等待态，而不是先收成一条「用时 4 秒」
    await page.waitForSelector('[data-testid="process-waiting-intent"]');
    await waitForText(page, "好的，我先确认一下任务的执行条件。");
    assert.equal(await page.$$eval('[data-process-phase="closed"]', nodes => nodes.length), 0);
    const waitingText = await page.$eval('[data-testid="process-waiting-intent"]', node => node.textContent);
    assert.match(waitingText, /好的，我先确认一下任务的执行条件。/);
    assert.match(waitingText, /等待你的回答/);

    // 提交 08:00 后 Agent 继续执行：整条流程只留一条「用时 X 秒」过程
    mock.hold();
    await page.click('[data-question-option="0"]');
    const second = await mock.waitForSession();
    emit(second, "plan.summary", {
      text: "正在创建自动化任务", title: "创建任务", round: 0,
      intents: [{ type: "execute", text: "创建自动化任务", status: "running" }], slots: [0],
    });
    emit(second, "tool.call", { callId: "auto-2", name: "create_automation", label: "创建任务", icon: "react-check", round: 0, args: {} });
    emit(second, "tool.result", { callId: "auto-2", name: "create_automation", label: "创建任务", ok: true, round: 0, output: {} });
    assert.equal(second.beginAnswer("自动化任务已创建成功，每天早上8点会自动汇总未读邮件。"), true);
    assert.equal(second.finish(), true);
    mock.normal();
    await waitForText(page, "自动化任务已创建成功");
    await page.waitForFunction(() => !document.querySelector('[data-testid="intent-confirmation"]'));
    assert.equal(mock.calls.length, 2);
    assert.match(mock.calls[1].userText, /希望每天几点执行？\n08:00/);

    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.$$eval('[data-process-phase="closed"]', nodes => nodes.length), 1, "只留一条完成态执行过程");
    assert.equal(await page.$$eval('[data-testid="process-waiting-intent"]', nodes => nodes.length), 0);
    assert.equal(await page.$$eval('[data-testid="intent-answered"]', nodes => nodes.length), 0);
    await page.click('[data-process-phase="closed"] button');
    await page.waitForSelector('[data-testid="intent-answered"][data-intent-answered-variant="process"]');
    assert.equal(await page.$$eval('[data-testid="intent-answered"][data-intent-answered-variant="process"]', nodes => nodes.length), 1);
    assert.deepEqual(errors, []);
  });
});

test("Agent 透明度文案逐字出现：等待确认引导语与续跑摘要不再整段蹦出", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    // 在页面里按帧采样过程区段落文本，确认是逐字揭示而不是一次性出现
    const startSampling = () => page.evaluate(() => {
      window.__agentTypeSamples = [];
      const timer = window.setInterval(() => {
        const nodes = [...document.querySelectorAll('[data-testid="process-waiting-intent"] p, [data-process-phase="live"] p')];
        const texts = nodes.map(node => node.textContent ?? "").filter(Boolean);
        if (texts.length) window.__agentTypeSamples.push(texts);
      }, 12);
      window.__agentTypeStop = () => window.clearInterval(timer);
    });
    const stopSampling = () => page.evaluate(() => {
      window.__agentTypeStop?.();
      return window.__agentTypeSamples ?? [];
    });
    const sawProgressiveTyping = (samples, full) => samples.some(texts =>
      texts.some(text => text.length > 0 && text.length < full.length && full.startsWith(text)));

    mock.hold();
    assert.ok(await sendMessage(page, "创建一个自动化任务，每天早上汇总未读邮件"));
    const first = await mock.waitForSession();
    const emit = (session, event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    emit(first, "plan.summary", {
      text: "正在检查自动化执行条件", title: "检查执行条件", round: 0,
      intents: [{ type: "execute", text: "创建自动化任务", status: "running" }], slots: [0],
    });
    emit(first, "tool.call", { callId: "auto-typing-1", name: "create_automation", label: "检查自动化条件", icon: "react-check", round: 0, args: {} });
    emit(first, "tool.result", { callId: "auto-typing-1", name: "create_automation", label: "检查自动化条件", ok: true, round: 0, output: { created: false, missing: ["time"] } });
    await startSampling();
    const waitingIntro = "好的，我先确认一下任务的执行条件。";
    emit(first, "run.end", {
      text: waitingIntro,
      questionRequired: { id: "question-typing", questions: [{ id: "0", title: "希望每天几点执行？", type: "single", options: ["08:00", "09:00", "10:00"], allowOther: true }] },
    });
    first.endStream();
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    mock.normal();
    await waitForText(page, waitingIntro);
    const waitingSamples = await stopSampling();
    assert.ok(sawProgressiveTyping(waitingSamples, waitingIntro), "等待确认的引导文案应逐字出现");

    mock.hold();
    await page.click('[data-question-option="0"]');
    const second = await mock.waitForSession();
    await startSampling();
    const liveSummary = "我会检查每日邮件汇总的定时任务设置是否齐全。";
    emit(second, "plan.summary", {
      text: liveSummary, title: "检查定时任务", round: 0,
      intents: [{ type: "execute", text: "创建自动化任务", status: "running" }], slots: [0],
    });
    await waitForText(page, liveSummary);
    const liveSamples = await stopSampling();
    assert.ok(sawProgressiveTyping(liveSamples, liveSummary), "续跑后的阶段摘要应逐字出现，而不是整段蹦出");
    assert.equal(await page.$$eval('[data-process-phase="closed"]', nodes => nodes.length), 0, "续跑过程仍在进行时不应提前收成用时");
    emit(second, "tool.call", { callId: "auto-typing-2", name: "create_automation", label: "创建自动化任务", icon: "react-execute", round: 0, args: {} });
    emit(second, "tool.result", { callId: "auto-typing-2", name: "create_automation", label: "创建自动化任务", ok: true, round: 0, output: {} });
    assert.equal(second.beginAnswer("自动化任务已创建成功。"), true);
    assert.equal(second.finish(), true);
    mock.normal();
    await waitForText(page, "自动化任务已创建成功。");
    assert.deepEqual(errors, []);
  });
});

test("弹卡时序：引导文案打完、等待态行出现后，卡片再错帧挂出", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    mock.hold();
    assert.ok(await sendMessage(page, "创建一个自动化任务，每天早上汇总未读邮件"));
    const first = await mock.waitForSession();
    const emit = (session, event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    emit(first, "plan.summary", {
      text: "正在检查自动化执行条件", title: "检查执行条件", round: 0,
      intents: [{ type: "execute", text: "创建自动化任务", status: "running" }], slots: [0],
    });
    emit(first, "tool.call", { callId: "auto-order-1", name: "create_automation", label: "检查自动化条件", icon: "react-check", round: 0, args: {} });
    emit(first, "tool.result", { callId: "auto-order-1", name: "create_automation", label: "检查自动化条件", ok: true, round: 0, output: { created: false, missing: ["time"] } });
    // 页面内用 MutationObserver 记录三件事首次出现的时刻：引导文案打完 → 等待态行 → 卡片
    await page.evaluate(() => {
      const intro = "好的，我先确认一下任务的执行条件。";
      window.__intentOrder = { introAt: null, waitingAt: null, cardAt: null };
      const check = () => {
        const order = window.__intentOrder;
        const now = performance.now();
        const process = document.querySelector('[data-testid="process-waiting-intent"]');
        const introEl = process?.querySelector('[data-testid="process-waiting-intro"]');
        if (order.introAt === null && introEl && introEl.textContent === intro) order.introAt = now;
        if (order.waitingAt === null && process && process.textContent.includes("等待你的回答")) order.waitingAt = now;
        if (order.cardAt === null && document.querySelector('[data-testid="intent-confirmation"]')) order.cardAt = now;
      };
      const observer = new MutationObserver(check);
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      window.__intentOrderStop = () => observer.disconnect();
      window.__intentOrderCheck = check;
    });
    const waitingIntro = "好的，我先确认一下任务的执行条件。";
    emit(first, "run.end", {
      text: waitingIntro,
      questionRequired: { id: "question-order", questions: [{ id: "0", title: "希望每天几点执行？", type: "single", options: ["08:00", "09:00", "10:00"], allowOther: true }] },
    });
    first.endStream();
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    const order = await page.evaluate(() => {
      window.__intentOrderCheck?.();
      window.__intentOrderStop?.();
      return window.__intentOrder;
    });
    assert.ok(order.introAt !== null, "引导文案应逐字打完");
    assert.ok(order.waitingAt !== null, "等待态行应在引导文案打完后出现");
    assert.ok(order.cardAt !== null, "卡片应已出现");
    assert.ok(order.waitingAt >= order.introAt - 20, "等待态行不应早于引导文案打完");
    assert.ok(order.cardAt >= order.waitingAt + 60, "卡片应比等待态行再晚一点（错帧）出现");
    assert.ok(order.cardAt >= order.introAt + 80, "卡片应等引导文案打完后错帧出现");
    mock.normal();
    assert.deepEqual(errors, []);
  });
});

test("两次意图确认跨三个请求保留真实工具轮组，按发生顺序回看且刷新不丢", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    const emit = (session, event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const phases = ["确认前核对资料", "第一次确认后整理", "第二次确认后完成"];
    const labels = [
      ["搜索原始资料甲", "读取原始资料乙"],
      ["搜索受众资料甲", "读取受众资料乙"],
      ["搜索执行依据甲", "读取执行依据乙"],
    ];
    const intros = ["好的，先确认会场。", "好的，再确认人数。"];
    const runTools = (session, stage) => {
      // 每次请求都从 round=0、slot=0、callId=相同值开始：不能更新上一请求的历史。
      emit(session, "plan.summary", { text: phases[stage], title: `阶段 ${stage + 1} 工具`, round: 0,
        intents: labels[stage].map(text => ({ type: "read", text, status: "running" })), slots: [0, 1] });
      labels[stage].forEach((label, slot) => {
        const call = { callId: `call-${slot}`, name: "web_search", label, icon: "search", round: 0, args: {} };
        emit(session, "tool.call", call);
        emit(session, "tool.result", { ...call, ok: true, output: {} });
      });
    };
    const requestConfirmation = (session, index) => {
      emit(session, "run.end", { text: intros[index], questionRequired: { id: `phase-question-${index}`,
        questions: [{ id: "0", title: index ? "参与人数" : "活动会场", type: "single", options: index ? ["十人", "二十人"] : ["大会议室", "小会议室"], allowOther: false }] } });
      session.endStream();
    };
    const ordered = (text, tokens) => {
      let end = -1;
      for (const token of tokens) {
        const next = text.indexOf(token, end + 1);
        assert.ok(next > end, `执行过程顺序/内容缺失：${token}，实际=${text}`);
        assert.equal(text.split(token).length - 1, 1, `重复记录：${token}`);
        end = next;
      }
    };
    const expandToolGroups = async selector => {
      const groups = await page.$$(selector + ' button[aria-expanded="false"]');
      for (const group of groups) {
        if (await group.evaluate(node => !node.closest('[data-testid="intent-answered"]') && !node.textContent.includes("用时"))) await group.click();
      }
    };
    mock.hold();
    assert.ok(await sendMessage(page, "多阶段会场方案验收"));
    const first = await mock.waitForSession();
    runTools(first, 0);
    // 仅发生 tool.call 没有回执的步骤也保留，但不能标成已完成。
    emit(first, "plan.summary", { text: "确认前补充检索", round: 1 });
    emit(first, "tool.call", { callId: "unfinished", name: "web_search", label: "搜索待核实资料", icon: "search", round: 1, args: {} });
    requestConfirmation(first, 0);
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await waitForText(page, intros[0]);
    await expandToolGroups('[data-testid="process-waiting-intent"]');
    ordered(await page.$eval('[data-testid="process-waiting-intent"]', node => node.textContent), [phases[0], ...labels[0], "未确认工具结果：搜索待核实资料", intros[0]]);
    mock.hold();
    await page.click('[data-question-option="0"]');
    const middle = await mock.waitForSession();
    runTools(middle, 1);
    requestConfirmation(middle, 1);
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await waitForText(page, intros[1]);
    await expandToolGroups('[data-testid="process-waiting-intent"]');
    const waiting = await page.$eval('[data-testid="process-waiting-intent"]', node => node.textContent);
    ordered(waiting, [phases[0], ...labels[0], "未确认工具结果：搜索待核实资料", intros[0], phases[1], ...labels[1], intros[1]]);
    assert.equal(await page.$$eval('[data-testid="process-waiting-intent"]', nodes => nodes.length), 1);
    mock.hold();
    await page.click('[data-question-option="0"]');
    const last = await mock.waitForSession();
    runTools(last, 2);
    last.beginAnswer("已按两次确认完成会场方案。");
    last.finish();
    await waitForText(page, "已按两次确认完成会场方案。");
    await page.waitForSelector('[data-process-phase="closed"]');
    const closed = '[data-process-phase="closed"]';
    const checkExpanded = async () => {
      assert.equal(await page.$$eval(closed, nodes => nodes.length), 1, "只有一条用时过程");
      assert.match(await page.$eval(closed, node => node.textContent), /用时 \d+ 秒/);
      assert.ok(!(await page.$eval(closed, node => node.textContent)).includes(phases[0]), "收起时隐藏旧步骤");
      await page.click(closed + " button");
      await expandToolGroups(closed);
      ordered(await page.$eval(closed, node => node.textContent), [phases[0], ...labels[0], "未确认工具结果：搜索待核实资料", intros[0], phases[1], ...labels[1], intros[1], phases[2], ...labels[2]]);
      assert.equal(await page.$$eval(closed + ' [data-testid="intent-answered"]', nodes => nodes.length), 2);
      const rowButtons = await page.$$(closed + ' [data-testid="intent-answered"] > button');
      await rowButtons[0].click();
      await rowButtons[1].click();
      assert.deepEqual(await page.$$eval(closed + ' [data-testid="intent-answer-detail"]', nodes => nodes.map(node => [...node.querySelectorAll("p")].map(p => p.textContent.trim()))), [["活动会场", "大会议室"], ["参与人数", "十人"]]);
      await page.click(closed + " button");
      assert.equal(await page.$$eval(closed + ' [data-testid="intent-answered"]', nodes => nodes.length), 0);
    };
    await checkExpanded();
    assert.equal(mock.calls.length, 3);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickSidebarTask(page, "多阶段会场方案验收"));
    await page.waitForSelector(closed);
    await checkExpanded();
    assert.deepEqual(errors, []);
  });
});

test("意图续跑失败仍按原语义允许重试：确认答案保留，旧工具不冒充新请求结果", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    const emit = (session, event, data) => session.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    mock.hold();
    assert.ok(await sendMessage(page, "确认后重试验收"));
    const first = await mock.waitForSession();
    emit(first, "plan.summary", { text: "预先检索", title: "预先整理", round: 0 });
    const call = { callId: "call-1", name: "web_search", label: "搜索历史资料", icon: "search", round: 0, args: {} };
    emit(first, "tool.call", call);
    emit(first, "tool.result", { ...call, ok: true, output: {} });
    emit(first, "run.end", { text: "好的，请确认范围。", questionRequired: { id: "retry-clarification",
      questions: [{ id: "0", title: "确认范围", type: "single", options: ["内部", "外部"], allowOther: false }],intro:"",continuation:{token:"signed-retry-fixture",source:"clarification"} } });
    first.endStream();
    await page.waitForSelector('[data-testid="intent-confirmation"]');
    await waitForText(page, "搜索历史资料");
    mock.hold();
    await page.click('[data-question-option="0"]');
    const failed = await mock.waitForSession();
    emit(failed, "run.error", { message: "续跑失败，服务暂时不可用" });
    failed.endStream();
    await waitForText(page, "续跑失败，服务暂时不可用");
    await page.waitForSelector('[data-testid="intent-submit-failure"]');
    assert.deepEqual(await page.$$eval(".user-message",nodes=>nodes.map(n=>n.textContent.trim())),["确认后重试验收"]);
    assert.equal(mock.calls[1].body.continuation.token,"signed-retry-fixture");
    const retry = await openRetryTip(page);
    assert.ok(retry);
    mock.hold();
    await retry.click();
    const resumed = await mock.waitForSession();
    assert.match(mock.calls[2].userText, /确认范围\n内部/);
    assert.deepEqual(mock.calls[2].body.continuation,mock.calls[1].body.continuation);
    emit(resumed, "plan.summary", { text: "重新核对结果", title: "结果核对", round: 0 });
    const nextCall = { ...call, label: "搜索重试资料" };
    emit(resumed, "tool.call", nextCall);
    emit(resumed, "tool.result", { ...nextCall, ok: true, output: {} });
    resumed.beginAnswer("重试后已完成。");
    resumed.finish();
    await waitForText(page, "重试后已完成。");
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.$$eval('[data-process-phase="closed"]', nodes => nodes.length), 1);
    await page.click('[data-process-phase="closed"] button');
    await waitForText(page, "搜索重试资料");
    assert.equal(await page.$$eval('[data-testid="intent-answered"]', nodes => nodes.length), 1);
    assert.ok(!(await page.$eval('[data-process-phase="closed"]', node => node.textContent)).includes("搜索历史资料"), "既有失败语义清除本轮过程，不把旧工具回填到重试新过程");
    assert.equal(mock.calls.length, 3);
    assert.deepEqual(errors, []);
  });
});


test("真实通用卡多选保留两个选择和原任务，省略固定开头", {timeout:90000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await startInRealMode(page)
  mock.hold()
  const original="请根据我选择的类型整理重庆与北京的景点成表格"
  assert.ok(await sendMessage(page,original))
  const first=await mock.waitForSession()
  const title="希望包含哪些类型的景点？"
  const question={id:"0",title,type:"multiple",options:["自然风光","历史文化","美术馆"],allowOther:true}
  first.write('event: run.end\ndata: '+JSON.stringify({text:title,questionRequired:{id:"multi-place",questions:[question],intro:"",continuation:{source:"clarification",token:"signed-multi-fixture"}}})+'\n\n')
  first.endStream()
  await page.waitForSelector('[data-testid="intent-confirmation"]')
  assert.equal(await page.$('[data-testid="intent-confirmation"] textarea'),null)
  assert.equal(await page.$eval('[data-testid="intent-confirmation"] h2',el=>el.textContent),title)
  assert.ok(!(await page.$eval('[data-intent-status="pending"]',el=>el.textContent)).includes("好的，我先确认"))
  assert.ok(!(await page.$eval('[data-intent-status="pending"]',el=>el.textContent)).includes(title),"无信息开场应不重复题目")
  mock.hold()
  const boxes=await page.$$('[data-testid="intent-confirmation"] input[type="checkbox"]')
  assert.equal(boxes.length,3);await boxes[0].click();await boxes[1].click()
  assert.ok(await clickText(page,"提交"))
  const next=await mock.waitForSession()
  assert.deepEqual(mock.calls[1].body.messages.slice(-3).map(m=>m.content),[original,title,title+"\n自然风光、历史文化"])
  assert.deepEqual(mock.calls[1].body.continuation.answers["0"].values,["自然风光","历史文化"])
  assert.equal(mock.calls[1].body.continuation.token,"signed-multi-fixture")
  next.beginAnswer("已按两个确认类型整理。");next.finish()
  await waitForText(page,"已按两个确认类型整理。")
  assert.deepEqual(await page.$$eval(".user-message",nodes=>nodes.map(n=>n.textContent.trim())),[original])
  assert.deepEqual(errors,[])
 })
})
