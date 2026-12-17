import assert from "node:assert/strict";
import { clickText, waitForText, waitForPause, waitForIdle, withPage, sendMessage, sleep } from "../harness.mjs";

const TITLE = "汇总未读邮件";

const OTHER_TITLE = "另一个会话B";

const STREAM_PROMPT = "慢速生成测试A";

const CHUNK_1 = "第一段：已读取 3 封未读邮件";

const CHUNK_2 = "第二段：正在汇总要点";

const RUNNING_TEXT = "读取邮箱里的未读邮件";

// 执行过程结束（含暂停）后，界面会把「正在…」改写成「已…」，断言用不受前缀影响的片段。
const RUNNING_SUMMARY = `正在${RUNNING_TEXT}`;

const LATE_CHUNK = "暂停后不应出现的追加内容";

// 自动化创建这一轮收到的一段正文
const AUTOMATION_BODY = "已收到，正在创建自动化任务";

// 旧轮次迟到送来的正文：不该出现在会话里
const LATE_OLD_TEXT = "旧轮次迟到的正文";

async function createAutomation(page, mock, options = {}) {
  assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
  assert.ok(await clickText(page, "新建"), "应能打开新建自动化任务弹窗");
  await page.waitForSelector('textarea[placeholder="希望我干什么？"]', { timeout: 8000 });
  await page.type('textarea[placeholder="希望我干什么？"]', `每天早上${TITLE}`);
  if (options.newSession) {
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await page.waitForSelector('button[role="checkbox"]', { timeout: 8000 });
    assert.ok(await page.evaluate(() => {
      const box = [...document.querySelectorAll('button[role="checkbox"]')].find(
        item => (item.textContent || "").includes("每次执行都新建任务"),
      );
      if (!box) return false;
      box.click();
      return true;
    }), "应能勾选每次执行都新建任务");
  }
  assert.ok(await clickText(page, "创建"), "应能提交创建");
  await page.waitForFunction(() => !!document.querySelector("[data-automation-card]"), { timeout: 15000 });
  await sleep(500);
  assert.ok(mock.calls.length >= 1, "创建走真实会话请求，且被 mock 接管");
  assert.ok(mock.calls[0].automationSeed, "弹窗条件应以 seed 传给会话");
}

async function openAutomationCardPage(page) {
  assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
  await waitForText(page, "已暂停", 8000);
}

// 只在点击期间截获指定延迟的 setTimeout：让 80ms / 0ms 的延迟发送可以按用例控制触发时机，
// 从而稳定复现「定时器还没触发时用户已切换/删除会话」的竞态。
async function armTimerCapture(page, delay) {
  await page.evaluate((ms) => {
    const original = window.setTimeout.bind(window);
    window.__capturedTimers = [];
    window.__captureDelay = ms;
    window.setTimeout = (callback, nextDelay, ...rest) => {
      if (window.__captureDelay === ms && nextDelay === ms) {
        window.__capturedTimers.push(callback);
        return -1;
      }
      return original(callback, nextDelay, ...rest);
    };
  }, delay);
}

async function disarmTimerCapture(page, expected = 1) {
  const count = await page.evaluate(() => {
    window.__captureDelay = null;
    return (window.__capturedTimers ?? []).length;
  });
  assert.equal(count, expected, `应捕获 ${expected} 次目标定时器，实际 ${count}`);
}

async function fireCapturedTimers(page) {
  return page.evaluate(() => {
    const timers = window.__capturedTimers ?? [];
    timers.forEach(callback => callback());
    return timers.length;
  });
}

// 在点击的同一个 JS 任务里立刻触发指定延迟的定时器：用来稳定复现「React 还没提交
// 新建会话/切换状态，延迟发送就到了」的场景，而不是靠真实等待 80ms 碰运气。
async function clickMenuItemWithImmediateTimer(page, label, delay) {
  return page.evaluate(({ needle, ms }) => {
    const original = window.setTimeout.bind(window);
    let armed = false;
    let fired = 0;
    window.setTimeout = (callback, nextDelay, ...rest) => {
      if (armed && nextDelay === ms) {
        fired += 1;
        callback();
        return -1;
      }
      return original(callback, nextDelay, ...rest);
    };
    const button = [...document.querySelectorAll("button,[role=button]")].find(
      item => (item.textContent || "").trim() === needle,
    );
    if (!button) {
      window.setTimeout = original;
      return -1;
    }
    armed = true;
    try { button.click(); } finally { armed = false; window.setTimeout = original; }
    return fired;
  }, { needle: label, ms: delay });
}

async function openAutomationMore(page, title) {
  return page.evaluate((needle) => {
    const button = [...document.querySelectorAll("button")].find((item) => {
      const aria = item.getAttribute("aria-label") || "";
      return aria.includes("更多操作") && aria.includes(needle);
    });
    if (!button) return false;
    button.click();
    return true;
  }, title);
}

function clickMenuItem(page, label) {
  return page.evaluate((needle) => {
    const button = [...document.querySelectorAll("button,[role=button]")].find(
      (item) => (item.textContent || "").trim() === needle,
    );
    if (!button) return false;
    button.click();
    return true;
  }, label);
}

// 重试按钮在错误图标的 hover 提示里，图标本身不再触发重试。
// 先等消息入场动画（300ms）结束再 hover，否则按钮还在滑动，指针会离开触发区导致提示收起。
async function openRetryTip(page) {
  await sleep(400);
  const icon = await page.$('button[aria-label="发送失败"]');
  if (!icon) return null;
  // 先移开再 hover，覆盖“刚点过图标、提示已关闭”的场景，避免指针没移动导致不重新触发。
  await page.mouse.move(0, 0);
  await sleep(180);
  await icon.hover();
  return page.waitForSelector('button[aria-label="重试"]', { timeout: 3000 }).catch(() => null);
}

async function clickRetryButton(page) {
  const button = await openRetryTip(page);
  if (!button) return false;
  await button.click();
  return true;
}

// 提示已打开时直接触发按钮的 click：用来隔离「点重试后延迟发送」的 setTimeout，
// 不让鼠标移动 / 失焦产生的其他 0ms 定时器混进 armTimerCapture 的计数。
function clickRetryButtonDirect(page) {
  return page.evaluate(() => {
    const button = document.querySelector('button[aria-label="重试"]');
    if (!button) return false;
    button.click();
    return true;
  });
}

// 从「新建自动化任务」弹窗发起一轮真实会话：
// 条件以 seed 传给服务端，自动化卡片要等 run.end 兜底生成（正文先到、卡片后到）。
// 这一轮里回答会挂上 automationPending，卡片不到就一直等。
async function startAutomationCreation(page, mock) {
  mock.hold();
  assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
  assert.ok(await clickText(page, "新建"), "应能打开新建自动化任务弹窗");
  await page.waitForSelector('textarea[placeholder="希望我干什么？"]', { timeout: 8000 });
  await page.type('textarea[placeholder="希望我干什么？"]', `每天早上${TITLE}`);
  assert.ok(await clickText(page, "创建"), "应能提交创建");
  const session = await mock.waitForSession();
  assert.ok(session.body.automationSeed, "弹窗条件应以 seed 传给会话");
  await waitForPause(page);
  return session;
}

async function makeFailedMessage(page, mock, text) {
  mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
  assert.ok(await sendMessage(page, text));
  const session = await mock.waitForSession();
  await waitForPause(page);
  assert.equal(session.cancel(), true, "应能掐断请求制造失败消息");
  await waitForIdle(page);
  await page.waitForSelector('button[aria-label="发送失败"]', { timeout: 8000 });
  return session;
}

// ── 会话 store ↔ React 桥接：真实挂载（React 开发版 StrictMode）──────────────
// 这些用例跑的是 App 用的同一份 useConversationStore，断言「已提交的 DOM」与
// 「store 的同步状态」一致，不看 reducer 重放，也不给 store 换 API。
const probeReady = (page) =>
  page.waitForFunction(() => window.__probe?.ready === true, { timeout: 20000 });

const probeSnapshot = (page) => page.evaluate(() => window.__probe.snapshot());

const probeSettle = (page) => page.evaluate(() => window.__probe.settle());

function createOpenProbe(getApp) {
  return async function openProbe(browser, fn) {
  return withPage(browser, getApp(), async ({ page, errors }) => {
    await fn({ page, errors });
    assert.deepEqual(errors, [], "探针页不应有 JS 错误");
  }, { path: "probe/", ready: probeReady });
}
}

const ids = (snapshot) => snapshot.conversations.map((item) => item.id);

const texts = (snapshot) => snapshot.conversations.flatMap((item) => item.messages);

export { TITLE, OTHER_TITLE, STREAM_PROMPT, CHUNK_1, CHUNK_2, RUNNING_TEXT, RUNNING_SUMMARY, LATE_CHUNK, AUTOMATION_BODY, LATE_OLD_TEXT, probeSnapshot, probeSettle, ids, texts, createAutomation, openAutomationCardPage, armTimerCapture, disarmTimerCapture, fireCapturedTimers, clickMenuItemWithImmediateTimer, openAutomationMore, clickMenuItem, openRetryTip, clickRetryButton, clickRetryButtonDirect, startAutomationCreation, makeFailedMessage, createOpenProbe };
