import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, makeFixtureFiles, sleep, waitForDemoFlipDone, waitForHome, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import {
  opts,
  inputValue,
  typeIntoInput,
  openMenuPick,
  tokenNames,
  attachmentNames,
  clickSend,
  prepareSendWithDelay,
} from "./support/task-draft-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("发送等待期间在原文开头输入和原文一样的字：用户新写的那一份不能被删", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    await typeIntoInput(page, "alpha");
    await clickSend(page);

    // 等待期间：把光标放到原文开头，输入 "alpha NEW "（和原文重复的一段）
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.press("Home");
    await page.keyboard.type("alpha NEW ", { delay: 15 });
    await sleep(300);
    const during = await inputValue(page);
    assert.equal(during, "alpha NEW alpha", `等待期间两份 alpha 都要在，实际是 ${JSON.stringify(during)}`);

    // 等凭证返回 + 发送完成
    await sleep(7000);

    const value = await inputValue(page);
    assert.equal(value, "alpha NEW ", `只该删掉发出去的那一份，用户新写的要留着，实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});

// ── 第六轮：选中一段整体替换 ───────────────────────────────────────────────────

// 选中输入框里的全部文字，再用一次输入事件把它整体替换掉。
// 这和「选中后逐字输入」不同：整个替换只发生在一个输入事件里，
// 编辑之后光标落在末尾，光标和文本差异都分不出「替换」还是「追加」。
const replaceInputBySelection = async (page, text) => {
  const picked = await page.evaluate(() => {
    const el = [...document.querySelectorAll("textarea")].find(node => {
      const rect = node.getBoundingClientRect();
      return !!node.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!el) return false;
    el.focus();
    el.setSelectionRange(0, el.value.length);
    return true;
  });
  if (!picked) return false;
  // 浏览器改选区之后才异步派发 select / selectionchange：
  // 先让它们跑完，应用才知道被替换的是哪一段。
  await sleep(200);
  return page.evaluate((next) => {
    const el = [...document.querySelectorAll("textarea")].find(node => {
      const rect = node.getBoundingClientRect();
      return !!node.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, next);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, text);
};

test("发送等待期间选中原文并整体替换：用户写的内容必须完整保留", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    await typeIntoInput(page, "alpha");
    await clickSend(page);

    // 等待期间：选中原文，用一次输入事件把它整体替换成 "alpha NEW "
    await sleep(500);
    assert.equal(await replaceInputBySelection(page, "alpha NEW "), true, "要能选中并替换输入框里的原文");
    await sleep(300);
    assert.equal(await inputValue(page), "alpha NEW ", "替换之后输入框里就是新写的内容");

    // 等凭证返回 + 发送完成
    await sleep(7000);

    const value = await inputValue(page);
    assert.equal(value, "alpha NEW ", `用户写的内容必须完整保留（不能被误删），实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间粘贴替换选中的原文：粘贴的内容要保留", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    // 先把要粘贴的文字放进剪贴板（借用输入框自己的复制），再清空输入框
    await typeIntoInput(page, "粘贴内容");
    const client = await page.createCDPSession();
    const command = async name => {
      await client.send("Input.dispatchKeyEvent", { type: "rawKeyDown", commands: [name] });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp" });
    };
    await command("SelectAll");
    await command("Copy");
    await command("SelectAll");
    await page.keyboard.press("Backspace");
    await sleep(400);
    assert.equal(await inputValue(page), "", "清空后输入框是空的");

    await typeIntoInput(page, "alpha");
    await clickSend(page);

    // 等待期间：选中原文并粘贴
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await page.$eval(CHAT_TEXTAREA, el => el.setSelectionRange(0, el.value.length));
    await sleep(250);
    await command("Paste");
    await sleep(500);
    assert.equal(await inputValue(page), "粘贴内容", "粘贴之后输入框里就是粘贴的内容");

    // 等凭证返回 + 发送完成
    await sleep(7000);

    const value = await inputValue(page);
    assert.equal(value, "粘贴内容", `粘贴的内容必须保留，实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间选中替换：token 与附件按 id 回收，用户新加的留着", async () => {
  const { paths } = makeFixtureFiles(["发送附件.txt", "独立附件.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 8000);

    // 发送前：一枚 token + 文字 + 一个附件
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "alpha");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1200);
    await clickSend(page);

    // 等待期间：选中整体替换，再插一枚 token、传一个新附件
    await sleep(500);
    assert.equal(await replaceInputBySelection(page, "alpha NEW "), true, "要能选中并替换输入框里的原文");
    await sleep(300);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "钉钉专家");
    await sleep(300);
    const secondFile = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(secondFile, "输入框里要有上传文件的入口");
    await secondFile.uploadFile(paths[1]);
    await sleep(1200);

    // 等凭证返回 + 发送完成
    await sleep(9000);

    const value = await inputValue(page);
    assert.ok(value.includes("alpha NEW "), `用户写的内容必须完整保留，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"], "发出去的 token 要回收，等待期间新加的要留着");
    assert.deepEqual(await attachmentNames(page), ["独立附件.txt"], "发出去的附件要回收，等待期间新传的留着");
  }, { ...opts, modelAutostart: false });
});

test("发送失败时：选区替换后的草稿原样留着", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    // 拿不到演示凭证：发送必然失败
    mock.demoModelFail = true;
    await page.evaluate(() => window.localStorage.removeItem("wb:demo-model-access"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    await typeIntoInput(page, "alpha");
    assert.equal(await replaceInputBySelection(page, "alpha NEW "), true, "要能选中并替换输入框里的原文");
    await sleep(300);
    await clickSend(page);
    await sleep(2000);

    const value = await inputValue(page);
    assert.equal(value, "alpha NEW ", `发送失败时草稿要原样留着，实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});
