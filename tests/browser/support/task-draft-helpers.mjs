import assert from "node:assert/strict";
import { sleep, waitForDemoFlipDone, waitForHome } from "../harness.mjs";

export const opts = { skipSplash: true };

// 当前可见的输入框：首页 / 会话 / 项目页各有一处，窄屏宽屏还各渲染一份同名输入框。
export const inputValue = page => page.evaluate(() => {
  const areas = [...document.querySelectorAll("textarea")].filter(el => {
    const rect = el.getBoundingClientRect();
    return !!el.offsetParent && rect.width > 0 && rect.height > 0;
  });
  return areas.length ? areas[0].value : null;
});

export async function typeIntoInput(page, text) {
  const handles = await page.$$("textarea");
  for (const handle of handles) {
    const visible = await handle.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return !!el.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!visible) continue;
    await handle.click();
    await page.keyboard.type(text, { delay: 10 });
    return true;
  }
  return false;
}

// 按标题点侧栏里的某一行：取标题所在的最深元素，再点它最近的可点行。
export const clickByText = (page, selector, title) => page.evaluate((sel, needle) => {
  const roots = [...document.querySelectorAll(sel)].filter(node => (node.textContent || "").includes(needle));
  if (!roots.length) return false;
  let node = roots[roots.length - 1];
  for (;;) {
    const child = [...node.children].find(c => (c.textContent || "").includes(needle));
    if (!child) break;
    node = child;
  }
  const target = node.closest('[role="button"]') || node;
  target.click();
  return true;
}, selector, title);

// 点一个可见的选择器（原生点击，React 的 onClick 照常触发）。
export const clickSelector = (page, selector) => page.evaluate((sel) => {
  const el = [...document.querySelectorAll(sel)].find(node => {
    const rect = node.getBoundingClientRect();
    return !!node.offsetParent && rect.width > 0 && rect.height > 0;
  });
  if (!el) return false;
  el.click();
  return true;
}, selector);

export const PICKER_TRIGGER = '[data-home-view] button[aria-haspopup="menu"]';
export const PINNED_TASK = "[data-sidebar-pinned-task]";
export const PROJECT_ROW = '[data-sidebar-drop-zone="project:9003"]';
export const STANDALONE_TASK = '[data-sidebar-drop-zone="tasks"] [data-sidebar-drag-row^="task:"]';

// 「添加内容」菜单 → 技能 / 专家 / 连接器面板 → 选一项（与 input-tokens 回归同一套选择器）。
const MAIN_MENU = '[role="menu"][aria-label="添加内容"]';
const PALETTE = '[role="dialog"][aria-label="技能·专家·连接器"]';

export async function openMenuPick(page, menuLabel, rowLabel) {
  await page.click('button[aria-label="添加内容"]');
  await page.waitForSelector(MAIN_MENU, { timeout: 5000 });
  await sleep(100);
  await page.evaluate((label, sel) => {
    const row = [...document.querySelectorAll(`${sel} button[role="menuitem"]`)]
      .find(node => node.textContent?.trim() === label);
    row?.click();
  }, menuLabel, MAIN_MENU);
  await page.waitForSelector(PALETTE, { timeout: 5000 });
  await sleep(150);
  await page.evaluate((text, sel) => {
    const dialog = document.querySelector(sel);
    const row = [...dialog.querySelectorAll("button")].find(node => node.textContent?.includes(text));
    row?.click();
  }, rowLabel, PALETTE);
  await sleep(200);
}

// 输入框里的内联 token：渲染成彩色标记时才有这些节点。
export const tokenNames = page => page.evaluate(() => [...document.querySelectorAll("[data-input-token]")]
  .map(el => el.querySelector("[data-token-name]")?.textContent ?? ""));

// 输入框上方的附件：移除按钮的 aria-label 里带着文件名。
export const attachmentNames = page => page.evaluate(() => [...document.querySelectorAll("button[aria-label^='移除附件']")]
  .map(el => (el.getAttribute("aria-label") || "").replace(/^移除附件\s*/, "")));

// 可见的发送按钮：点它才会真正走发送流程。
export const clickSend = async page => {
  const ok = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button[aria-label="发送消息"]')].find(node => {
      const rect = node.getBoundingClientRect();
      return !!node.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!btn) return false;
    btn.click();
    return true;
  });
  assert.equal(ok, true, "要能点到发送按钮");
};

// 输入框里每个内联 token 的 id。
export const tokenIds = page => page.evaluate(() => [...document.querySelectorAll("[data-token-id]")]
  .map(el => el.getAttribute("data-token-id") ?? ""));

// 发送前先清掉已缓存的演示凭证并刷新：保证这次发送一定会去请求 /api/model/demo，
// 也就真的有「等待凭证返回」这个窗口（modelAutostart:false 时占位凭证才不会被顶替）。
export const prepareSendWithDelay = async (page, mock, delayMs) => {
  mock.demoModelDelayMs = delayMs;
  await page.evaluate(() => window.localStorage.removeItem("wb:demo-model-access"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForDemoFlipDone(page);
  await waitForHome(page);
};

// 输入框里每个内联 token 在文字中的起点。
export const tokenStarts = page => page.evaluate(() => [...document.querySelectorAll("[data-token-start]")]
  .map(el => Number(el.getAttribute("data-token-start"))));
