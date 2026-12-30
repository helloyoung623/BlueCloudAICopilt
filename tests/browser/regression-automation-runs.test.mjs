import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, hasVisibleButton, sendMessage, sleep, waitForPause, waitForText, waitForCalls, withPage, waitForHome } from "./harness.mjs";
import { TITLE, OTHER_TITLE, STREAM_PROMPT, CHUNK_1, CHUNK_2, RUNNING_SUMMARY, LATE_CHUNK, createAutomation, armTimerCapture, disarmTimerCapture, fireCapturedTimers, clickMenuItemWithImmediateTimer, openAutomationMore, clickMenuItem } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("删除正在生成的会话：连接被中断，迟到的正文不会重建会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const session = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(session.beginAnswer(CHUNK_1), true);
    await waitForText(page, CHUNK_1, 10000);

    // 「…」只在任务行 hover 时渲染，先把鼠标移到这条任务上。
    const row = await page.evaluateHandle(needle => {
      const leaf = [...document.querySelectorAll("*")].find(
        node => node.children.length === 0 && (node.textContent || "").trim() === needle,
      );
      return (leaf?.closest('[role="button"]') || leaf) ?? null;
    }, STREAM_PROMPT);
    assert.ok(row.asElement(), "应能找到侧栏里的这条任务");
    await row.asElement().hover();
    await sleep(200);
    assert.ok(await clickAria(page, "任务更多操作"), "应能打开当前任务的操作菜单");
    assert.ok(await clickText(page, "删除"), "应能点删除任务");
    await waitForText(page, "确定删除此任务？", 8000);
    assert.ok(await clickText(page, "确定"), "应能确认删除");
    assert.equal(await session.waitForClientClose(10000), true, "删除后服务端应看到连接关闭");
    assert.equal(session.open, false);
    assert.equal(session.write(`data: ${JSON.stringify({ type: "message.delta", data: { text: LATE_CHUNK } })}\n\n`), false);

    await waitForHome(page);
    const home = await chatText(page);
    assert.ok(!home.includes(CHUNK_1), "删除后不应还看得到原会话内容");
    assert.ok(!home.includes(LATE_CHUNK), "删除后的迟到事件不应重建会话");
    assert.ok(!(await hasVisibleButton(page, "暂停生成")), "删除后不应残留生成中状态");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("删除带未读的会话：只移除这一条，其他会话的未读保留", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const unreadCount = () => page.evaluate(() => document.querySelectorAll('img[aria-label="未查看"]').length);
    const hoverTaskRow = async (title) => {
      const row = await page.evaluateHandle(needle => {
        const leaf = [...document.querySelectorAll("*")].find(
          node => node.children.length === 0 && (node.textContent || "").trim() === needle,
        );
        return (leaf?.closest('[role="button"]') || leaf) ?? null;
      }, title);
      assert.ok(row.asElement(), `应能找到侧栏里的任务「${title}」`);
      await row.asElement().hover();
      await sleep(200);
    };

    // 会话 A：切走后在后台完成 → 未读
    mock.hold();
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const sessionA = await mock.waitForSession();
    await waitForPause(page);
    assert.ok(await clickText(page, "新任务"), "生成中切到新任务");
    await waitForHome(page);
    assert.equal(sessionA.beginAnswer(CHUNK_1), true);
    assert.equal(sessionA.finish(), true);
    await page.waitForFunction(() => document.querySelectorAll('img[aria-label="未查看"]').length === 1, { timeout: 10000 });

    // 会话 B：同样在后台完成 → 两条都是未读
    assert.ok(await sendMessage(page, OTHER_TITLE));
    const sessionB = await mock.waitForSession();
    await waitForPause(page);
    assert.ok(await clickText(page, "新任务"), "再次切到新任务");
    await waitForHome(page);
    assert.equal(sessionB.beginAnswer(CHUNK_2), true);
    assert.equal(sessionB.finish(), true);
    await page.waitForFunction(() => document.querySelectorAll('img[aria-label="未查看"]').length === 2, { timeout: 10000 });

    // 删掉 A
    await hoverTaskRow(STREAM_PROMPT);
    assert.ok(await clickAria(page, "任务更多操作"), "应能打开任务操作菜单");
    assert.ok(await clickText(page, "删除"), "应能点删除任务");
    await waitForText(page, "确定删除此任务？", 8000);
    assert.ok(await clickText(page, "确定"), "应能确认删除");

    await page.waitForFunction(() => document.querySelectorAll('img[aria-label="未查看"]').length === 1, { timeout: 10000 });
    const sidebarText = await page.$eval("body", el => el.textContent || "");
    assert.ok(!sidebarText.includes(STREAM_PROMPT), "被删除的会话应从侧栏消失");
    assert.ok(sidebarText.includes(OTHER_TITLE), "另一个会话必须还在");
    assert.equal(await unreadCount(), 1, "只清掉被删会话的未读，另一条未读保留");
    assert.ok(await hasVisibleButton(page, "发送消息"), "删除后仍可继续发送");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("自动化立即执行：新建会话尚未提交就触发，仍写回新会话且不串台", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await createAutomation(page, mock, { newSession: true });
    // 另一个已完成会话，用来确认请求上下文不会误用「当前正在看」的会话
    assert.ok(await clickText(page, "新任务"), "应能回到新任务");
    mock.normal();
    assert.ok(await sendMessage(page, OTHER_TITLE));
    await waitForText(page, `已收到：${OTHER_TITLE}`, 10000);

    await clickText(page, "自动化任务");
    await waitForText(page, TITLE, 8000);
    assert.ok(await openAutomationMore(page, TITLE), "应能打开任务更多菜单");
    await waitForText(page, "立即执行", 8000);
    mock.hold();
    const fired = await clickMenuItemWithImmediateTimer(page, "立即执行", 80);
    assert.equal(fired, 1, "应捕获并立即触发这次延迟发送");

    await waitForCalls(mock, 3);
    const session = mock.sessions[2];
    assert.equal(session.body.automationRun, true);
    const userTurns = session.body.messages.filter(message => message.role === "user").map(turn => turn.content);
    assert.ok(userTurns.some(text => text.includes(`每天早上${TITLE}`)), "任务内容应写回新建会话");
    assert.ok(!userTurns.some(text => text.includes(OTHER_TITLE)), "请求上下文不应混入别的会话");
    assert.equal(userTurns.length, 1, "新建会话没有历史消息，请求里只应有任务本身");
    assert.ok((await chatText(page)).includes(`每天早上${TITLE}`), "执行时应切到新建的落点会话");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("自动化立即执行：80ms 内切换会话仍写回原定会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await createAutomation(page, mock);
    // 另开一个会话，用于在这 80ms 窗口里切走
    assert.ok(await clickText(page, "新任务"), "应能回到新任务");
    mock.normal();
    assert.ok(await sendMessage(page, OTHER_TITLE));
    await waitForText(page, `已收到：${OTHER_TITLE}`, 10000);

    await clickText(page, "自动化任务");
    await waitForText(page, TITLE, 8000);
    assert.ok(await openAutomationMore(page, TITLE));
    await waitForText(page, "立即执行", 8000);
    mock.hold();
    await armTimerCapture(page, 80);
    assert.ok(await clickMenuItem(page, "立即执行"), "应能触发立即执行");
    await disarmTimerCapture(page);
    // 定时器还没触发就切到另一个会话
    assert.ok(await clickSidebarTask(page, OTHER_TITLE), "应能切到另一个会话");
    await fireCapturedTimers(page);

    await waitForCalls(mock, 3);
    const session = mock.sessions[2];
    assert.equal(session.body.automationRun, true);
    const userTurns = session.body.messages.filter((message) => message.role === "user").map((turn) => turn.content);
    assert.ok(userTurns.some((text) => text.includes(`每天早上${TITLE}`)), "任务内容应写回「运行于」指定的会话");
    assert.ok(!userTurns.some((text) => text.includes(OTHER_TITLE)), "任务内容不应串到当前会话");
    assert.ok(!(await chatText(page)).includes(`每天早上${TITLE}`), "用户切换到别的会话后不应被强行带回");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("自动化立即执行：落点会话在 80ms 内被删除则不补发", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await createAutomation(page, mock);
    await clickText(page, "自动化任务");
    await waitForText(page, TITLE, 8000);
    assert.ok(await openAutomationMore(page, TITLE));
    await waitForText(page, "立即执行", 8000);
    mock.hold();
    await armTimerCapture(page, 80);
    assert.ok(await clickMenuItem(page, "立即执行"));
    await disarmTimerCapture(page);

    // 定时器触发前删掉落点会话：与「删除正在生成的会话」一致，延迟发送直接作废。
    // 「新建一个任务」的落点就是创建这条自动化任务的那条会话，没有额外的空会话。
    const targetTitle = TITLE;
    const row = await page.evaluateHandle((needle) => {
      // 只认侧栏任务区的行：自动化列表里也有同名条目，不能点错。
      const zone = document.querySelector('[data-sidebar-drop-zone="tasks"]');
      const leaf = [...(zone?.querySelectorAll("*") ?? [])].find(
        (node) => node.children.length === 0 && (node.textContent || "").trim() === needle,
      );
      return (leaf?.closest('[role="button"]') || leaf) ?? null;
    }, targetTitle);
    assert.ok(row.asElement(), "应能找到落点会话");
    await row.asElement().hover();
    await sleep(200);
    assert.ok(await clickAria(page, "任务更多操作"));
    assert.ok(await clickText(page, "删除"));
    await waitForText(page, "确定删除此任务？", 8000);
    assert.ok(await clickText(page, "确定"));

    await fireCapturedTimers(page);
    await waitForText(page, "目标会话已删除，任务未执行", 8000);
    await sleep(400);
    assert.equal(mock.calls.length, 1, "目标已删除时不应发出新请求，也不该新建会话兜底");
    assert.ok(!(await chatText(page)).includes(`每天早上${TITLE}`), "已删除会话不应被任务内容复活");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("立即执行产生的 HTML 结果在执行记录仅展示摘要与实际耗时", {timeout:90000}, async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await createAutomation(page,mock);
  await clickText(page,"自动化任务");
  await waitForText(page,TITLE,8000);
  assert.ok(await openAutomationMore(page,TITLE));
  await waitForText(page,"立即执行",8000);
  mock.hold();
  await clickMenuItemWithImmediateTimer(page,"立即执行",80);
  await waitForCalls(mock,2);
  const session=mock.sessions[1];
  assert.equal(session.body.automationRun,true);
  await sleep(1200);
  assert.equal(session.beginAnswer("<p>今日事件摘要</p><ul><li>第一条内容</li><li>第二条内容</li></ul>"),true);
  assert.equal(session.finish(),true);
  await waitForText(page,"第二条内容",10000);
  assert.ok(await clickText(page,"自动化任务"));
  await waitForText(page,TITLE,8000);
  assert.ok(await page.evaluate(title=>{const el=[...document.querySelectorAll('[role="button"][aria-pressed]')].find(e=>e.textContent.includes(title));if(!el)return false;el.click();return true;},TITLE));
  assert.ok(await clickText(page,"执行记录"));
  await page.waitForFunction(()=>document.querySelector('aside[aria-label="自动化任务详情"]')?.innerText.includes("第二条内容"));
  const panel=await page.$eval('aside[aria-label="自动化任务详情"]',el=>el.innerText);
  assert.ok(!panel.includes("<p>")&&!panel.includes("<li>"));
  assert.match(panel,/今日事件摘要 · 第一条内容 · 第二条内容/);
  const duration=panel.match(/耗时：\s*(\d+)s/)?.[1];
  assert.ok(duration && Number(duration)>=1 && Number(duration)<30,panel);
  assert.deepEqual(errors,[]);
 });
});
