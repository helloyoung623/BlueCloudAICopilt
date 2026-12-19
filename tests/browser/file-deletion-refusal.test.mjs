import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, sendMessage, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

const DEMO_CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const DEMO_SEED_VERSION_KEY = "bluecloud.demo.bluecloud.app.demoSeedVersion";
const DEMO_SEED_VERSION = 10;
const APPROVAL_CARD = '[data-testid="deletion-approval-card"]';
const CHAT_TEXTAREA = 'textarea[placeholder="有问题，尽管问"]';
const FILE_REFUSAL = "没有找到可删除的项目来源文件，文件未删除";
const PROJECTS_KEY = "bluecloud.demo.bluecloud.app.projects";

const control = {
  id: 930000,
  title: "文件删除验收会话",
  createdAt: 1700000000000,
  messages: [
    { role: "user", text: "先保留一条会话消息", at: 1700000000001 },
    { role: "ai", text: "可以开始操作。", instant: true },
  ],
};

function conversation(id, title, createdAt, text) {
  return {
    id,
    title,
    createdAt,
    messages: [
      { role: "user", text, at: createdAt + 1 },
      { role: "ai", text: `会话「${title}」的本地内容`, instant: true },
    ],
  };
}

async function seedLocalData(page, conversations) {
  await page.evaluate(({ key, versionKey, version, list }) => {
    localStorage.clear();
    localStorage.setItem(key, JSON.stringify(list));
    localStorage.setItem(versionKey, String(version));
    sessionStorage.setItem("wb:logo-splash-done", "1");
  }, { key: DEMO_CONVERSATIONS_KEY, versionKey: DEMO_SEED_VERSION_KEY, version: DEMO_SEED_VERSION, list: conversations });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
  await sleep(450);
}

async function reloadReady(page) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
  await sleep(350);
}

const storedConversations = (page) => page.evaluate(
  key => JSON.parse(localStorage.getItem(key) || "[]"),
  DEMO_CONVERSATIONS_KEY,
);

const storedTitles = async (page) => (await storedConversations(page)).map(item => item.title);

const sidebarHasExactTitle = (page, title) => page.evaluate((needle) =>
  [...document.querySelectorAll("*")].some(node =>
    node.children.length === 0
    && node.offsetParent
    && (node.textContent || "").trim() === needle),
  title);

const seed = () => [
  conversation(930001, "侧栏完整标题", 1700000001000, "等待审批删除的会话"),
  conversation(930002, "保留会话", 1700000002000, "其他会话必须保留"),
  control,
];

async function seedProjectFiles(page, duplicate = false, conversations = seed()) {
  await seedLocalData(page, conversations);
  await page.evaluate(async ({ key, duplicate }) => {
    const source = (id, name) => ({
      id, name, owner: "测试", createdAt: 1700000001000, status: "enabled", size: 8, kind: "idb", mime: "application/pdf",
    });
    const sources = [
      source("approval-pdf", "项目方案.pdf"),
      source("keep-pdf", "保留.pdf"),
      ...(duplicate ? [source("duplicate-pdf", "项目方案.pdf")] : []),
    ];
    localStorage.setItem(key, JSON.stringify([
      { id: 930003, name: "测试项目", instruction: "", files: { sources, artifacts: [] } },
    ]));
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("bluecloud-file-content", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("blobs");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("blobs", "readwrite");
        for (const file of sources) tx.objectStore("blobs").put(new Blob(["test PDF"]), file.id);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }, { key: PROJECTS_KEY, duplicate });
  await reloadReady(page);
}

const storedProjectFileNames = page => page.evaluate(key =>
  JSON.parse(localStorage.getItem(key))[0].files.sources.map(file => file.name), PROJECTS_KEY);

async function waitForBlobDeletion(page) {
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("bluecloud-file-content", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const get = db.transaction("blobs").objectStore("blobs").get("approval-pdf");
      get.onsuccess = () => { db.close(); resolve(get.result === undefined); };
      get.onerror = () => { db.close(); reject(get.error); };
    };
  }), { timeout: 6000, polling: 100 });
}

test("项目 PDF 待审批可刷新恢复，批准后只删除目标文件与本地内容", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    await page.evaluate(() => {
      window.deletionFrames = [];
      const observer = new MutationObserver(() => {
        const stage = document.querySelector('[data-testid="local-deletion-process"]')?.getAttribute("data-deletion-stage");
        const card = Boolean(document.querySelector('[data-testid="deletion-approval-card"]'));
        if (!stage) return;
        const previous = window.deletionFrames.at(-1);
        if (previous?.stage !== stage || previous.card !== card) window.deletionFrames.push({ stage, card });
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    assert.ok(await sendMessage(page, "删除文件「项目方案.pdf」"));
    await waitForText(page, "允许删除文件「项目方案.pdf」吗？", 10000);
    await waitForText(page, "正在等待删除审批");
    const process = '[data-testid="local-deletion-process"]';
    await page.waitForFunction(selector => document.querySelector(`${selector} p`)?.textContent === "正在处理删除请求", {}, process);
    assert.deepEqual(await page.$eval(process, node => [
      node.querySelector("button")?.textContent,
      node.querySelector(".tool-loading")?.innerText,
      getComputedStyle(node.querySelector(".tool-loading")).animationName,
    ]), ["删除审批", "正在等待删除审批", "toolScan"]);
    assert.ok(!(await chatText(page)).includes("请确认是否"));
    await page.click(`${process} button[aria-expanded="true"]`);
    await page.waitForSelector(`${process} button[aria-expanded="false"]`);
    assert.equal(await page.$(`${process} .tool-loading`), null);
    assert.ok(await page.$(APPROVAL_CARD));
    await page.click(`${process} button[aria-expanded="false"]`);
    const frames = await page.evaluate(() => window.deletionFrames);
    assert.ok(frames.some(frame => frame.stage === "identify" && !frame.card));
    assert.ok(frames.some(frame => frame.stage === "check" && !frame.card));
    assert.equal(frames.find(frame => frame.card)?.stage, "waiting");
    assert.ok(!(await chatText(page)).includes("任务已完成"));
    assert.deepEqual(await storedProjectFileNames(page), ["项目方案.pdf", "保留.pdf"]);
    await reloadReady(page);
    assert.ok(await clickSidebarTask(page, control.title));
    await waitForText(page, "允许删除文件「项目方案.pdf」吗？", 10000);
    await waitForText(page, "正在等待删除审批");
    assert.equal(await page.$('button[aria-label="选择删除审批范围"]'), null);
    await page.evaluate(() => {
      const approve = [...document.querySelector('[data-testid="deletion-approval-card"]').querySelectorAll("button")]
        .find(button => button.textContent.trim() === "允许本次");
      approve.click();
      approve.click();
    });
    await waitForText(page, "已从项目来源删除文件「项目方案.pdf」。", 10000);
    const completed = `${process}[data-deletion-stage="deleted"]`;
    const disclosure = `${completed} button`;
    assert.equal(await page.$eval(disclosure, node => node.textContent), "任务已完成");
    assert.ok(await page.$(`${disclosure}[aria-expanded="false"]`));
    assert.equal(await page.$(`${completed} [role="status"]`), null);
    assert.equal(await page.$(APPROVAL_CARD), null);
    await page.click(disclosure);
    await page.waitForSelector(`${disclosure}[aria-expanded="true"]`);
    assert.equal(await page.$eval(`${completed} [role="status"]`, node => node.textContent), "已执行删除");
    assert.deepEqual(await storedProjectFileNames(page), ["保留.pdf"]);
    await waitForBlobDeletion(page);
    await reloadReady(page);
    assert.ok(await clickSidebarTask(page, control.title));
    await page.waitForSelector(`${disclosure}[aria-expanded="false"]`);
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.deepEqual(await storedProjectFileNames(page), ["保留.pdf"]);
    assert.equal(mock.calls.length + mock.resumeCalls.length + mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedProjectFiles(page) });
});

test("拒绝删除文件保留内容，同名文件不会生成审批", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "删除文件「项目方案.pdf」"));
    await waitForText(page, "允许删除文件「项目方案.pdf」吗？", 10000);
    assert.ok(await clickText(page, "拒绝"));
    await waitForText(page, "已拒绝删除，文件「项目方案.pdf」已保留。", 10000);
    const completed = '[data-testid="local-deletion-process"][data-deletion-stage="kept"]';
    const disclosure = `${completed} button`;
    assert.equal(await page.$eval(disclosure, node => node.textContent), "任务已完成");
    assert.ok(await page.$(`${disclosure}[aria-expanded="false"]`));
    assert.equal(await page.$(`${completed} [role="status"]`), null);
    assert.equal(await page.$(APPROVAL_CARD), null);
    await page.click(disclosure);
    await page.waitForSelector(`${disclosure}[aria-expanded="true"]`);
    assert.equal(await page.$eval(`${completed} [role="status"]`, node => node.textContent), "已拒绝删除");
    assert.deepEqual(await storedProjectFileNames(page), ["项目方案.pdf", "保留.pdf"]);
    await seedProjectFiles(page, true);
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "删除文件「项目方案.pdf」"));
    await waitForText(page, "找到多个同名的项目来源文件", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.deepEqual(await storedProjectFileNames(page), ["项目方案.pdf", "保留.pdf", "项目方案.pdf"]);
    assert.equal(mock.calls.length + mock.resumeCalls.length + mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedProjectFiles(page) });
});

test("聊天明确要求删除文件：本地提示无法删除且文件未删除，不出审批卡也不调用模型", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title), "应能打开验收会话");
    assert.ok(await sendMessage(page, "删除文件『项目方案.pdf』"));
    await waitForText(page, FILE_REFUSAL, 10000);

    assert.equal(await page.$(APPROVAL_CARD), null, "文件删除请求不应出现审批卡");
    assert.equal(mock.calls.length, 0, "文件删除请求不应调用 /api/chat 让模型自由回复");
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    const text = await chatText(page);
    assert.ok(text.includes(FILE_REFUSAL), "聊天应显示无法删除文件且文件未删除");
    assert.ok(!text.includes("已成功删除"), "不得出现模型编造的已删除结果");
    assert.ok(!text.includes("文件「项目方案.pdf」已成功删除"), "不得出现截图中的误报回复");
    assert.ok(!text.includes("已删除会话"), "不应误走会话删除结果");

    // 本地记录应持久化用户原话与拒绝说明，刷新后仍一致且不重新编译出“已删除”。
    await page.waitForFunction(({ key, id, needle }) => {
      const list = JSON.parse(localStorage.getItem(key) || "[]");
      const conv = list.find(item => item.id === id);
      return (conv?.messages ?? []).some(message => String(message.text || "").includes(needle));
    }, { timeout: 6000 }, { key: DEMO_CONVERSATIONS_KEY, id: control.id, needle: FILE_REFUSAL });
    const stored = (await storedConversations(page)).find(item => item.id === control.id);
    const messages = stored?.messages ?? [];
    assert.equal(messages.at(-3)?.role, "user");
    assert.equal(messages.at(-3)?.text, "删除文件『项目方案.pdf』");
    assert.equal(messages.at(-2)?.localDeletionProcess?.stage, "needs-target");
    assert.equal(messages.at(-1)?.role, "ai");
    assert.ok(String(messages.at(-1)?.text).includes(FILE_REFUSAL));
    const titles = await storedTitles(page);
    assert.ok(titles.includes("侧栏完整标题"), "其他会话应保持不变");

    await reloadReady(page);
    await clickSidebarTask(page, control.title);
    await waitForText(page, FILE_REFUSAL, 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "刷新后也不应出现审批卡");
    assert.ok(!(await chatText(page)).includes("已成功删除"));
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, seed()) });
});

test("删除文件的本地拒绝在重新生成后仍不调用模型、不重复追加用户消息", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "删除文件『项目方案.pdf』"));
    await waitForText(page, FILE_REFUSAL, 10000);
    assert.equal(mock.calls.length, 0);

    await page.waitForSelector('button[aria-label="重新生成"]', { visible: true });
    assert.equal(await clickAria(page, "重新生成"), true, "拒绝说明下方应提供重新生成入口");
    await waitForText(page, FILE_REFUSAL, 10000);
    assert.equal(mock.calls.length, 0, "重新生成文件删除请求也不得交给模型编造结果");
    const stored = (await storedConversations(page)).find(item => item.id === control.id);
    const userMessages = (stored?.messages ?? []).filter(message => message.role === "user" && message.text === "删除文件『项目方案.pdf』");
    const refusals = (stored?.messages ?? []).filter(message => message.role === "ai" && String(message.text).includes(FILE_REFUSAL));
    assert.equal(userMessages.length, 1, "重新生成不应重复追加用户消息");
    assert.equal(refusals.length, 1, "重新生成后应只保留一条拒绝说明");
    assert.ok(!(await chatText(page)).includes("已成功删除"));
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, seed()) });
});

test("PR #119 会话删除审批保留：输入删除会话仍出审批卡，批准后才删除该会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "删除会话『侧栏完整标题』"));
    await waitForText(page, "允许删除会话「侧栏完整标题」吗？", 10000);
    assert.ok(await page.$(APPROVAL_CARD), "会话删除应继续显示审批卡");
    assert.ok(!(await chatText(page)).includes(FILE_REFUSAL), "会话删除不应被文件删除提示拦截");
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.equal(await sidebarHasExactTitle(page, "侧栏完整标题"), true, "批准前目标会话应存在");

    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "已删除会话「侧栏完整标题」。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null);
    await page.waitForFunction(({ key, title }) => {
      const list = JSON.parse(localStorage.getItem(key) || "[]");
      return !list.some(item => item.title === title);
    }, { timeout: 6000 }, { key: DEMO_CONVERSATIONS_KEY, title: "侧栏完整标题" });
    const titles = await storedTitles(page);
    assert.ok(!titles.includes("侧栏完整标题"), "批准后应只删除目标会话");
    assert.ok(titles.includes("保留会话"), "其他会话必须保留");
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, seed()) });
});

test("普通咨询仍走原聊天流程：怎么删除文件、删除后还能恢复吗不被拦截", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "怎么删除文件？"));
    await waitForText(page, "已收到：怎么删除文件？", 10000);
    assert.equal(mock.calls.length, 1, "普通咨询应调用 /api/chat");
    assert.equal(mock.calls[0].userText.includes("怎么删除文件？"), true);
    assert.ok(!(await chatText(page)).includes(FILE_REFUSAL), "咨询不应被替换成本地拒绝说明");
    assert.equal(await page.$(APPROVAL_CARD), null);
    await sleep(650);

    assert.ok(await sendMessage(page, "删除后还能恢复吗？"));
    await waitForText(page, "已收到：删除后还能恢复吗？", 10000);
    assert.equal(mock.calls.length, 2, "第二句咨询也应调用 /api/chat");
    assert.equal(mock.calls[1].userText.includes("删除后还能恢复吗？"), true);
    assert.ok(!(await chatText(page)).includes(FILE_REFUSAL), "恢复咨询不应被拦截");
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, seed()) });
});

function seedDeletionContext(page, text) {
  return seedProjectFiles(page, false, seed().map(item => item.id === control.id
    ? { ...item, messages: [{ ...item.messages[0], text }, item.messages[1]] }
    : item));
}

test("上文提到多个文件时要求明确目标，不打开审批卡", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "把刚才那个删了"));
    await waitForText(page, "还不能确定你想删除哪一项", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.deepEqual(await storedProjectFileNames(page), ["项目方案.pdf", "保留.pdf"]);
    assert.equal(mock.calls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedDeletionContext(page, "比较「项目方案.pdf」和「保留.pdf」") });
});

test("上文唯一的项目来源文件经批准后实际删除", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "把刚才那个删掉"));
    await waitForText(page, "允许删除文件「项目方案.pdf」吗？", 10000);
    assert.deepEqual(await storedProjectFileNames(page), ["项目方案.pdf", "保留.pdf"]);
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "已从项目来源删除文件「项目方案.pdf」。", 10000);
    assert.deepEqual(await storedProjectFileNames(page), ["保留.pdf"]);
    await waitForBlobDeletion(page);
    assert.equal(mock.calls.length + mock.resumeCalls.length + mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedDeletionContext(page, "请看看「项目方案.pdf」") });
});

test("核对目标时暂停，结束本轮且不会迟到弹出审批卡", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "删除文件「项目方案.pdf」"));
    await page.waitForSelector('[data-testid="local-deletion-process"][data-deletion-stage="identify"]');
    assert.ok(await clickAria(page, "暂停生成"));
    await waitForText(page, "已停止，未执行删除");
    await sleep(650);
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.deepEqual(await storedProjectFileNames(page), ["项目方案.pdf", "保留.pdf"]);
    assert.equal(mock.calls.length + mock.resumeCalls.length + mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedProjectFiles(page) });
});
