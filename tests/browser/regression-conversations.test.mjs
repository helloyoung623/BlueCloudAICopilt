import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, makeFixtureFiles, sendMessage, sleep, typeVisible, waitForIdle, waitForPause, waitForText, waitForActions, waitForCalls, withPage, waitForHome } from "./harness.mjs";
import { OTHER_TITLE, STREAM_PROMPT, CHUNK_1, CHUNK_2, RUNNING_SUMMARY, LATE_CHUNK, LATE_OLD_TEXT, armTimerCapture, disarmTimerCapture, fireCapturedTimers, clickRetryButton, makeFailedMessage } from "./support/regression-helpers.mjs";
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

test("消息重试：失败后重试仍在同一会话发送且清除失败标记", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    mock.hold();
    assert.ok(await clickRetryButton(page), "应能点击失败重试");
    const retrySession = await mock.waitForSession();
    assert.equal(mock.calls.length, 2, "重试应新增一次请求");
    assert.equal(retrySession.body.messages.at(-1)?.content, STREAM_PROMPT, "重试应带上原提问");
    await waitForPause(page);
    assert.equal(
      await page.$$eval('button[aria-label="发送失败，点击重试"]', nodes => nodes.length),
      0,
      "重试后旧的失败标记应清除",
    );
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
    await page.waitForSelector('button[aria-label="发送失败，点击重试"]', { timeout: 8000 });

    mock.hold();
    await armTimerCapture(page, 0);
    assert.ok(await clickRetryButton(page), "应能点击失败重试");
    await disarmTimerCapture(page);
    assert.ok(await clickSidebarTask(page, OTHER_TITLE), "定时器触发前切到另一个会话");
    await fireCapturedTimers(page);

    await waitForCalls(mock, 3);
    const retrySession = mock.sessions[2];
    assert.equal(retrySession.body.messages.at(-1)?.content, STREAM_PROMPT, "重试请求应仍发给原会话");
    assert.ok(!retrySession.body.messages.some((message) => message.content === OTHER_TITLE), "请求不应混入当前会话内容");
    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "应能回到原会话核对失败标记");
    assert.equal(
      await page.$$eval('button[aria-label="发送失败，点击重试"]', nodes => nodes.length),
      0,
      "失败标记应在原会话清除，而不是被写到当前会话",
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：0ms 内删除原会话则不补发也不复活", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    await armTimerCapture(page, 0);
    assert.ok(await clickRetryButton(page), "应能点击失败重试");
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

test("测试守卫：出现外部请求会被判为失败，不会静默放过", { timeout: 60000 }, async () => {
  // 反向自检：这段用例故意让页面访问外网，断言 withPage 必须因此报错。
  // 它保证「mock / 拦截异常导致测试失败」不是一句口号，而是真的会红。
  await assert.rejects(
    withPage(browser, app, async ({ page }) => {
      await page.evaluate(() => fetch("https://example.com/offline-guard").catch(() => "blocked"));
      await sleep(500);
    }),
    /外部网络请求/,
  );
});

test("测试守卫：页面 JavaScript 异常会被判为失败", { timeout: 60000 }, async () => {
  await assert.rejects(
    withPage(browser, app, async ({ page }) => {
      const pageError = new Promise(resolve => page.once("pageerror", resolve));
      await page.evaluate(() => setTimeout(() => { throw new Error("页面异常探针"); }, 0));
      await pageError;
    }),
    /页面 JavaScript 异常：[\s\S]*页面异常探针/,
  );
});

test("测试守卫：保留原始失败并附上页面和 mock 异常", { timeout: 60000 }, async () => {
  const original = new Error("原始测试失败");
  await assert.rejects(
    withPage(browser, app, async ({ page, mock }) => {
      const pageError = new Promise(resolve => page.once("pageerror", resolve));
      await page.evaluate(() => setTimeout(() => { throw new Error("页面异常探针"); }, 0));
      await pageError;
      mock.recordError("mock 异常探针");
      throw original;
    }),
    error => {
      assert.equal(error, original);
      assert.match(error.message, /原始测试失败/);
      assert.match(error.message, /页面 JavaScript 异常：[\s\S]*页面异常探针/);
      assert.match(error.message, /mock \/ 拦截记录到的异常：[\s\S]*mock 异常探针/);
      return true;
    },
  );
});

test("项目文件筛选：格式筛选只留匹配行，重置后恢复", { timeout: 90000 }, async () => {
  const fixture = makeFixtureFiles(["report.pdf", "metrics.xlsx", "notes.txt"]);
  try {
    await withPage(browser, app, async ({ page, errors }) => {
      assert.ok(await clickText(page, "项目"), "应能进入项目页");
      assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
      await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
      await page.type('input[placeholder="请输入项目名称"]', "筛选回归项目");
      assert.ok(await clickText(page, "确定"), "应能创建项目");
      await waitForText(page, "筛选回归项目", 8000);

      const opened = await page.evaluate((title) => {
        const card = [...document.querySelectorAll('[role="button"]')].find((n) =>
          (n.textContent || "").includes(title),
        );
        if (!card) return false;
        card.click();
        return true;
      }, "筛选回归项目");
      assert.ok(opened, "应能进入项目详情");
      await page.waitForSelector('[role="tablist"][aria-label="项目内容"]', { timeout: 8000 });
      assert.ok(await clickText(page, "来源"), "应能切到来源 Tab");

      const upload = await page.$('input[aria-label="上传项目来源文件"]');
      assert.ok(upload, "来源页应有上传入口");
      await upload.uploadFile(...fixture.paths);
      // 项目自带演示文件，不能按总数断言；只确认刚上传的三个文件真的进了列表。
      await page.waitForFunction(
        () => ["report.pdf", "metrics.xlsx", "notes.txt"].every((name) => document.body.innerText.includes(name)),
        { timeout: 10000 },
      );
      const baselineRows = await page.$$eval("tr[data-project-file]", (rows) => rows.length);
      assert.ok(baselineRows >= 3, `上传后应至少有三行，实际=${baselineRows}`);

      // 先用名称搜索把演示文件收窄到「项目」相关，再叠加格式筛选，
      // 这样「表格」是否真的筛掉文档可以从行数与文件名上验证，而不是只看控件存在。
      assert.ok(await typeVisible(page, 'input[aria-label="搜索文件名称"]', "项目"), "应能搜索文件名称");
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll("tr[data-project-file]")];
        return rows.length > 0 && rows.length < 30 && rows.every((r) => r.innerText.includes("项目"));
      }, { timeout: 8000 });
      const beforeFormat = await page.$$eval("tr[data-project-file]", (rows) => rows.length);

      assert.ok(await clickAria(page, "筛选"), "应能打开筛选面板");
      await page.waitForSelector('[role="dialog"][aria-label="筛选"]', { timeout: 8000 });
      const checked = await page.evaluate(() => {
        const option = [...document.querySelectorAll('[role="dialog"][aria-label="筛选"] button[role="checkbox"]')]
          .find((b) => (b.textContent || "").trim() === "表格");
        if (!option) return false;
        option.click();
        return true;
      });
      assert.ok(checked, "筛选面板应有「表格」选项");

      await page.waitForFunction(
        (expected) => document.querySelectorAll("tr[data-project-file]").length < expected,
        { timeout: 8000 },
        beforeFormat,
      );
      const visible = await page.$$eval("tr[data-project-file]", (rows) => rows.map((r) => r.innerText));
      assert.ok(visible.length > 0, "项目相关文件里应有表格文件");
      assert.ok(
        visible.every((text) => /\.(xlsx|xls|csv)/i.test(text)),
        `表格筛选后只剩表格文件，实际=${JSON.stringify(visible)}`,
      );
      assert.ok(
        await page.evaluate(() => !!document.querySelector(".library-filter-active")),
        "生效的筛选项应在触发按钮上留痕",
      );

      assert.ok(await clickText(page, "重置筛选项"), "应能重置筛选");
      await page.waitForFunction(
        (expected) => document.querySelectorAll("tr[data-project-file]").length === expected,
        { timeout: 8000 },
        beforeFormat,
      );
      assert.ok(await clickAria(page, "清空搜索"), "应能清空名称搜索");
      await page.waitForFunction(
        (expected) => document.querySelectorAll("tr[data-project-file]").length === expected,
        { timeout: 8000 },
        baselineRows,
      );
      assert.deepEqual(errors, [], "页面不应有 JS 错误");
    });
  } finally {
    rmSync(dirname(fixture.paths[0]), { recursive: true, force: true });
  }
});

