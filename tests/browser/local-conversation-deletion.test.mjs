import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickSidebarTask, clickText, sendMessage, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

// 演示模式默认命名空间下的会话存储与种子版本（与 mode-data.ts 的 DEMO_STORAGE_PREFIX 对应）。
const DEMO_CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const DEMO_SEED_VERSION_KEY = "bluecloud.demo.bluecloud.app.demoSeedVersion";
const DEMO_SEED_VERSION = 10;
const APPROVAL_CARD = '[data-testid="deletion-approval-card"]';
const CHAT_TEXTAREA = 'textarea[placeholder="有问题，尽管问"]';

const control = {
  id: 920000,
  title: "审批操作会话",
  createdAt: 1700000000000,
  messages: [
    { role: "user", text: "先保留一条控制会话消息", at: 1700000000001 },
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

async function waitForStoredTitle(page, title, present) {
  await page.waitForFunction(({ key, title, present }) => {
    const list = JSON.parse(localStorage.getItem(key) || "[]");
    const has = list.some(item => item.title === title);
    return present ? has : !has;
  }, { timeout: 6000 }, { key: DEMO_CONVERSATIONS_KEY, title, present });
}

const sidebarHasExactTitle = (page, title) => page.evaluate((needle) =>
  [...document.querySelectorAll("*")].some(node =>
    node.children.length === 0
    && node.offsetParent
    && (node.textContent || "").trim() === needle),
  title);

const useApprovalSeed = () => [
  conversation(920001, "一次性验收会话", 1700000001000, "会被批准删除的本地会话"),
  conversation(920002, "保留会话", 1700000002000, "其他会话必须保留"),
  control,
];

test("本地删除批准：聊天触发审批卡、同一 tick 双击只执行一次、只删目标并保留其他会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title), "应能打开审批操作会话");
    assert.ok(await sendMessage(page, "删除会话「一次性验收会话」"));
    await waitForText(page, "允许删除会话「一次性验收会话」吗？", 10000);
    assert.ok(await page.$(APPROVAL_CARD), "应显示会话删除审批卡");
    assert.equal(await page.$('button[aria-label="选择删除审批范围"]'), null, "本地删除第一版只允许单次批准，不应出现范围菜单");
    assert.equal(mock.calls.length, 0, "本地删除不应调用 /api/chat");
    assert.equal(mock.resumeCalls.length, 0, "本地删除不应调用 /api/chat-resume");
    assert.equal(mock.statusCalls.length, 0, "本地删除不应调用 /api/approval-status");
    assert.ok(await sidebarHasExactTitle(page, "一次性验收会话"), "批准前目标会话应存在");
    assert.equal(await sidebarHasExactTitle(page, "保留会话"), true, "批准前其他会话应存在");

    const clicked = await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(node =>
        (node.textContent || "").trim() === "允许本次" && node.offsetParent);
      if (!button) return false;
      button.click();
      button.click();
      return true;
    });
    assert.equal(clicked, true, "审批卡应有可点击的允许本次按钮");
    await waitForText(page, "已删除会话「一次性验收会话」。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "批准后审批卡应消失");
    assert.equal((await chatText(page)).split("已删除会话「一次性验收会话」。").length - 1, 1, "同一 tick 双击只应产生一次删除结果");
    await waitForStoredTitle(page, "一次性验收会话", false);
    const titles = await storedTitles(page);
    assert.ok(!titles.includes("一次性验收会话"), "目标会话应从本地存储移除");
    assert.ok(titles.includes("保留会话"), "其他会话必须保留");
    assert.ok(titles.includes(control.title), "审批所在会话必须保留");
    assert.equal(await sidebarHasExactTitle(page, "一次性验收会话"), false, "目标会话应从侧栏移除");
    assert.equal(await sidebarHasExactTitle(page, "保留会话"), true, "保留会话仍应显示在侧栏");
    assert.equal(mock.calls.length, 0, "整个批准链路仍不应调用服务端聊天");
    assert.equal(mock.resumeCalls.length, 0, "整个批准链路仍不应调用恢复接口");

    // 刷新终态：结果保留、审批卡不回来、不会再次删除或触碰服务端。
    await reloadReady(page);
    await clickSidebarTask(page, control.title);
    await waitForText(page, "已删除会话「一次性验收会话」。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "刷新终态不得重新显示可提交审批卡");
    await sleep(500);
    assert.ok(!(await storedTitles(page)).includes("一次性验收会话"), "刷新后目标会话不应复活");
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, useApprovalSeed()) });
});

test("本地删除拒绝：会话保留，刷新后提示仍在且不会重新出现审批按钮", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await clickSidebarTask(page, control.title);
    assert.ok(await sendMessage(page, "删除会话「一次性验收会话」"));
    await waitForText(page, "允许删除会话「一次性验收会话」吗？", 10000);
    assert.ok(await clickText(page, "拒绝"), "审批卡应提供拒绝按钮");
    await waitForText(page, "已拒绝删除，会话「一次性验收会话」已保留。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "拒绝后审批卡应消失");
    await waitForStoredTitle(page, "一次性验收会话", true);
    assert.ok((await storedTitles(page)).includes("一次性验收会话"), "拒绝后目标会话必须保留");
    assert.equal(await sidebarHasExactTitle(page, "一次性验收会话"), true, "拒绝后目标会话仍应显示在侧栏");
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);

    await reloadReady(page);
    await clickSidebarTask(page, control.title);
    await waitForText(page, "已拒绝删除，会话「一次性验收会话」已保留。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "刷新后已拒绝的审批不得变回可提交卡片");
    await sleep(400);
    assert.ok((await storedTitles(page)).includes("一次性验收会话"), "刷新后目标会话仍应保留");
    assert.ok(!(await chatText(page)).includes("已删除会话"), "拒绝后不应出现已删除提示");
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, useApprovalSeed()) });
});

test("本地删除刷新恢复：待审批不访问服务端、刷新后恢复审批卡，批准只执行一次且终态不重复删除", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await clickSidebarTask(page, control.title);
    assert.ok(await sendMessage(page, "删除会话「一次性验收会话」"));
    await waitForText(page, "允许删除会话「一次性验收会话」吗？", 10000);
    await sleep(400);
    const controlBefore = (await storedConversations(page)).find(item => item.id === control.id);
    const storedApproval = controlBefore.messages.find(message => message.approval)?.approval;
    assert.equal(storedApproval?.local, "conversation", "待审批应持久化为浏览器本地会话审批");
    assert.equal(storedApproval?.status, "pending");
    assert.equal(storedApproval?.targetConversationId, 920001);

    await reloadReady(page);
    assert.equal(mock.statusCalls.length, 0, "刷新本地审批不应发起服务端状态核验");
    assert.equal(await page.$(APPROVAL_CARD), null, "刷新后未进入会话前不应显示审批卡");
    assert.ok(await clickSidebarTask(page, control.title), "刷新后应能进入审批所在会话");
    await waitForText(page, "允许删除会话「一次性验收会话」吗？", 10000);
    assert.ok(await page.$('[data-testid="deletion-approval-card"]'), "刷新后应恢复待审批卡");
    assert.ok(await sidebarHasExactTitle(page, "一次性验收会话"), "恢复待审批时目标会话仍存在");
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);

    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "已删除会话「一次性验收会话」。", 10000);
    await waitForStoredTitle(page, "一次性验收会话", false);
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);

    // 再次刷新终态：不出现审批卡、不再次删除、不写回会话。
    await reloadReady(page);
    await clickSidebarTask(page, control.title);
    await waitForText(page, "已删除会话「一次性验收会话」。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "终态刷新后不得再次出现审批卡");
    await sleep(600);
    assert.ok(!(await storedTitles(page)).includes("一次性验收会话"));
    assert.ok((await storedTitles(page)).includes("保留会话"));
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, useApprovalSeed()) });
});

test("目标不明确或不存在：只提示重新确认，不显示审批卡也不删除任何会话", { timeout: 90000 }, async () => {
  const seed = [
    conversation(921001, "重复会话", 1700000010000, "第一条同名"),
    conversation(921002, "重复会话", 1700000011000, "第二条同名"),
    conversation(921003, "保留会话", 1700000012000, "必须保留"),
    control,
  ];
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await clickSidebarTask(page, control.title);
    assert.ok(await sendMessage(page, "删除会话「重复会话」"));
    await waitForText(page, "目标不明确", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "歧义目标不应出现审批卡");
    assert.ok(await sidebarHasExactTitle(page, "重复会话"), "歧义时目标会话仍应保留");
    await sleep(650);

    assert.ok(await sendMessage(page, "删除会话「不存在会话」"));
    await waitForText(page, "当前浏览器中没有找到标题为「不存在会话」的会话", 10000);
    await waitForText(page, "重新确认", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "不存在目标不应出现审批卡");
    await sleep(650);

    assert.ok(await sendMessage(page, "删除会话"));
    await waitForText(page, "目标不明确：请明确要删除的会话名称", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "未给目标不应出现审批卡");
    await sleep(450);
    const titles = await storedTitles(page);
    assert.equal(titles.filter(title => title === "重复会话").length, 2, "两个同名会话都不能被误删");
    assert.ok(titles.includes("保留会话"));
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, seed) });
});

test("批准时目标已变化或已不存在：拒绝执行并提示重新确认，保留其余会话", { timeout: 120000 }, async () => {
  const seed = [
    conversation(922001, "将改名会话", 1700000020000, "稍后被改名"),
    conversation(922002, "稍后消失会话", 1700000021000, "稍后被移除"),
    conversation(922003, "保留会话", 1700000022000, "必须保留"),
    control,
  ];
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await clickSidebarTask(page, control.title);
    assert.ok(await sendMessage(page, "删除会话「将改名会话」"));
    await waitForText(page, "允许删除会话「将改名会话」吗？", 10000);
    await sleep(400);
    // 模拟当前浏览器里的目标在审批前被改名（刷新后审批仍待确认，但目标身份已变化）。
    await page.evaluate((key) => {
      const list = JSON.parse(localStorage.getItem(key) || "[]");
      const target = list.find(item => item.title === "将改名会话");
      if (target) target.title = "已改名会话";
      localStorage.setItem(key, JSON.stringify(list));
    }, DEMO_CONVERSATIONS_KEY);
    await reloadReady(page);
    await clickSidebarTask(page, control.title);
    await waitForText(page, "允许删除会话「将改名会话」吗？", 10000);
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "目标会话已变化（名称或身份不一致），未执行删除；请重新确认目标后再发起。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "目标变化后必须转为终态，不再提供审批按钮");
    await waitForStoredTitle(page, "已改名会话", true);
    assert.ok((await storedTitles(page)).includes("已改名会话"), "目标变化时不能删除该会话");
    assert.equal(await sidebarHasExactTitle(page, "已改名会话"), true, "改名后的会话应仍显示在侧栏");

    // 再验证目标已在审批前消失的情况。
    assert.ok(await sendMessage(page, "删除会话「稍后消失会话」"));
    await waitForText(page, "允许删除会话「稍后消失会话」吗？", 10000);
    await sleep(400);
    await page.evaluate(({ key, title }) => {
      const list = JSON.parse(localStorage.getItem(key) || "[]").filter(item => item.title !== title);
      localStorage.setItem(key, JSON.stringify(list));
    }, { key: DEMO_CONVERSATIONS_KEY, title: "稍后消失会话" });
    await reloadReady(page);
    await clickSidebarTask(page, control.title);
    await waitForText(page, "允许删除会话「稍后消失会话」吗？", 10000);
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "目标会话已不存在，未执行删除；请重新确认目标后再发起。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null, "目标不存在后必须转为终态");
    await sleep(450);
    const titles = await storedTitles(page);
    assert.ok(!titles.includes("稍后消失会话"));
    assert.ok(titles.includes("已改名会话"), "无关的目标变化会话仍应保留");
    assert.ok(titles.includes("保留会话"), "其他会话必须保留");
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.resumeCalls.length, 0);
    assert.equal(mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, seed) });
});

test("删除当前会话的本地保存失败时保留会话和审批结果", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    assert.ok(await clickSidebarTask(page, control.title));
    assert.ok(await sendMessage(page, "删除当前会话"));
    await waitForText(page, `允许删除会话「${control.title}」吗？`, 10000);
    await page.evaluate(({ key, id }) => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key && !JSON.parse(value).some(item => item.id === id)) {
          throw new DOMException("测试本地保存失败", "QuotaExceededError");
        }
        return setItem.call(this, name, value);
      };
    }, { key: DEMO_CONVERSATIONS_KEY, id: control.id });
    assert.ok(await clickText(page, "允许本次"));
    await waitForText(page, "浏览器保存失败，会话未删除。", 10000);
    assert.ok(await sidebarHasExactTitle(page, control.title));
    await reloadReady(page);
    assert.ok(await clickSidebarTask(page, control.title));
    await waitForText(page, "浏览器保存失败，会话未删除。", 10000);
    assert.equal(await page.$(APPROVAL_CARD), null);
    assert.equal(mock.calls.length + mock.resumeCalls.length + mock.statusCalls.length, 0);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true, ready: page => seedLocalData(page, useApprovalSeed()) });
});
