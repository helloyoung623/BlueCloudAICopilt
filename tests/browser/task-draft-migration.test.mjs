import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickText, makeFixtureFiles, sleep, waitForDemoFlipDone, waitForHome, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { TITLE, createAutomation, armTimerCapture, disarmTimerCapture, fireCapturedTimers, openAutomationMore, clickMenuItem } from "./support/regression-helpers.mjs";
import {
  opts,
  inputValue,
  typeIntoInput,
  clickByText,
  clickSelector,
  PICKER_TRIGGER,
  PINNED_TASK,
  STANDALONE_TASK,
  openMenuPick,
  tokenNames,
  attachmentNames,
  clickSend,
  prepareSendWithDelay,
  tokenStarts,
} from "./support/task-draft-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("创建自动化任务不会带走首页草稿", async () => {
  const { paths } = makeFixtureFiles(["首页草稿附件.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "首页未发送");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput);
    await fileInput.uploadFile(paths[0]);
    await sleep(1500);
    const original = await inputValue(page);

    await createAutomation(page, mock);
    assert.equal(await inputValue(page), "", "自动化新会话不应带入首页草稿");
    assert.equal(await clickText(page, "新任务"), true);
    await sleep(500);
    assert.equal(await inputValue(page), original, "首页草稿文字应保留");
    assert.deepEqual(await tokenNames(page), ["知识库问答"], "首页草稿 token 应保留");
    assert.deepEqual(await attachmentNames(page), ["首页草稿附件.txt"], "首页草稿附件应保留");
  }, opts);
});

test("自动化立即执行：延迟发送前切到别的任务，那条任务的草稿不能被清掉", async () => {
  const { paths } = makeFixtureFiles(["自动化期间新增.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    // 先建一个自动化任务，「立即执行」才有落点会话
    await createAutomation(page, mock);
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await sleep(500);
    assert.ok(await openAutomationMore(page, TITLE), "应能打开任务更多菜单");
    await sleep(300);

    // 把「立即执行」的延迟发送扣下来，等切走之后再放行
    await armTimerCapture(page, 80);
    assert.ok(await clickMenuItem(page, "立即执行"), "应能触发立即执行");
    await disarmTimerCapture(page);

    // 定时器还没触发：切到另一个任务，写下未发送的文字 / token / 附件
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true, "应能切到另一个任务");
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "B的草稿");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1500);
    const before = await inputValue(page);
    assert.ok(before.includes("B的草稿"), "切过去之后要能正常输入");

    // 现在放行延迟发送
    await fireCapturedTimers(page);
    await sleep(2500);

    // 回到那个任务：草稿一个字都不能少
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true, "应能切回那个任务");
    await sleep(600);
    const after = await inputValue(page);
    assert.ok(after.includes("B的草稿"), `自动化发送不能清掉别的任务的草稿，实际是 ${JSON.stringify(after)}`);
    assert.deepEqual(await tokenNames(page), ["知识库问答"], "自动化发送不能清掉别的任务的 token");
    assert.deepEqual(await attachmentNames(page), ["自动化期间新增.txt"], "自动化发送不能清掉别的任务的附件");
  }, opts);
});

test("发送等待期间继续输入：补充的草稿要跟着进新会话，不能留在「新任务」的槽里", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 4000);

    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间继续输入（没有切走）
    await sleep(400);
    await typeIntoInput(page, "后续补充");

    // 等凭证返回 + 发送完成（发送后进入新会话）
    await sleep(5000);

    const value = await inputValue(page);
    assert.ok(value.includes("后续补充"), `补充的草稿应在当前会话可见，实际是 ${JSON.stringify(value)}`);
    assert.ok(!value.includes("发出去的内容"), "已发送的内容不该留在输入框");

    // 「新任务」那一槽应该是空的：补充的草稿归这个新会话
    assert.equal(await clickText(page, "新任务"), true, "应能回到新任务");
    await sleep(600);
    assert.equal(await inputValue(page), "", "补充的草稿不该留在「新任务」的槽里");
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间在开头编辑：没被删的 token 要保住样式和位置", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    // 发送前：一枚技能 token + 要发出去的内容
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间：在开头插入文字（当前文字不再以发送快照开头），末尾再插一枚 token
    await sleep(400);
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.press("Home");
    await page.keyboard.type("前缀", { delay: 15 });
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.press("End");
    await openMenuPick(page, "专家", "钉钉专家");
    await sleep(400);

    await sleep(6000);

    const value = await inputValue(page);
    assert.ok(!value.includes("发出去的内容"), `已发送的内容不该留在输入框，实际是 ${JSON.stringify(value)}`);
    assert.ok(value.includes("前缀"), `用户在等待期间写的字不能被删，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"], "只剩等待期间新加的那枚 token");
    const starts = await tokenStarts(page);
    assert.equal(starts[0], value.indexOf("钉钉专家"), "token 的位置必须和它在文字里的下标一致");
  }, { ...opts, modelAutostart: false });
});

// ── 第五轮：迁移后的实际落点 + 重复文字不能误删 ─────────────────────────────────

test("发送等待期间把草稿迁进项目、再回「新任务」写独立草稿：独立草稿不能被搬走，页面也不能被切走", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间：草稿换归属，被迁到项目那一槽
    await sleep(400);
    assert.equal(await clickSelector(page, PICKER_TRIGGER), true, "首页要有项目选择器");
    await sleep(300);
    assert.equal(await clickByText(page, '[role="menuitemradio"]', "客户调研"), true, "项目选择器里要能选项目");
    await sleep(500);
    assert.equal(await inputValue(page), "发出去的内容", "草稿跟着换了归属");

    // 回「新任务」（根目录），写一份和发出去的那份无关的独立草稿
    assert.equal(await clickText(page, "新任务"), true, "要能回到新任务");
    await sleep(500);
    await typeIntoInput(page, "独立草稿");
    await sleep(300);
    assert.equal(await inputValue(page), "独立草稿", "新任务这一槽里应该是独立草稿");

    // 等凭证返回 + 发送完成
    await sleep(7000);

    // 页面没有被切走：还在新任务，独立草稿还在
    const value = await inputValue(page);
    assert.equal(value, "独立草稿", `独立草稿不能被搬进原发送创建的会话，也不能被删，实际是 ${JSON.stringify(value)}`);

    // 侧栏里那个任务就是发出去的那条消息
    assert.equal(await clickByText(page, STANDALONE_TASK, "发出去的内容"), true, "要能在侧栏找到刚发出的那个任务");
    await sleep(700);
    assert.equal(await inputValue(page), "", "独立草稿不能被搬进这个会话，已发送的内容也不能留成草稿");

    // 回到新任务：独立草稿还在原处
    assert.equal(await clickText(page, "新任务"), true, "要能回到新任务");
    await sleep(600);
    assert.equal(await inputValue(page), "独立草稿", "独立草稿要留在新任务这一槽里");
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间换归属再回「新任务」：独立草稿的文字、token、附件都不能被搬走", async () => {
  const { paths } = makeFixtureFiles(["发送附件.txt", "独立附件.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 8000);

    // 发送前：一枚 token + 文字 + 一个附件
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "发出去的内容");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1200);
    await clickSend(page);

    // 等待期间：换归属，再回「新任务」写独立草稿（文字 + token + 附件）
    await sleep(400);
    assert.equal(await clickSelector(page, PICKER_TRIGGER), true, "首页要有项目选择器");
    await sleep(300);
    assert.equal(await clickByText(page, '[role="menuitemradio"]', "客户调研"), true, "项目选择器里要能选项目");
    await sleep(500);
    assert.equal(await clickText(page, "新任务"), true, "要能回到新任务");
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "钉钉专家");
    await typeIntoInput(page, "独立草稿");
    const secondFile = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(secondFile, "输入框里要有上传文件的入口");
    await secondFile.uploadFile(paths[1]);
    await sleep(1200);

    // 等凭证返回 + 发送完成
    await sleep(9000);

    // 独立草稿的文字 / token / 附件都留在新任务这一槽
    const value = await inputValue(page);
    assert.ok(value.includes("独立草稿"), `独立草稿的文字不能被搬走或删掉，实际是 ${JSON.stringify(value)}`);
    assert.ok(!value.includes("发出去的内容"), `已发送的内容不能留在新任务这一槽，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"], "独立草稿的 token 不能被搬走");
    assert.deepEqual(await attachmentNames(page), ["独立附件.txt"], "独立草稿的附件不能被搬走");

    // 刚发出去的那个会话里不能塞进独立草稿
    assert.equal(await clickByText(page, STANDALONE_TASK, "发出去的内容"), true, "要能在侧栏找到刚发出的那个任务");
    await sleep(700);
    assert.equal(await inputValue(page), "", "独立草稿不能被搬进这个会话");
    assert.deepEqual(await tokenNames(page), [], "发出去的 token 被回收后这里不该再有 token");
    assert.deepEqual(await attachmentNames(page), [], "发出去的附件被回收后这里不该再有附件");
  }, { ...opts, modelAutostart: false });
});
