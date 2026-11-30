import assert from "node:assert/strict";
import { CHAT_TEXTAREA, sendMessage, sleep } from "../harness.mjs";

const HANDLE = '[role="separator"][aria-label="调整侧边栏宽度"]';

const STORAGE_KEY = "sidebar-width";

const DEFAULT_WIDTH = 240;

const MIN_WIDTH = 200;

const MAX_WIDTH = 480;

// 复现验收场景：窗口 1024、侧栏拖到 480 时，PPT 需求确认弹层的关闭按钮会跑到屏幕外
const NARROW_VIEWPORT = { width: 1024, height: 768 };

// 移动端回归：375px 宽的窄屏
const MOBILE_VIEWPORT = { width: 375, height: 667 };

// 等指示线 opacity 走到期望值（CSS 过渡结束），替代固定 sleep 猜时间。
// 断言本身仍由调用方的 assert.equal 负责，这里只负责「等到可以断言的时刻」。
async function waitLineOpacity(page, expected) {
  await page.waitForFunction(
    ({ sel, expected }) => {
      const el = document.querySelector(sel)?.querySelector(".resize-indicator");
      return !!el && getComputedStyle(el).opacity === expected;
    },
    { timeout: 3000 },
    { sel: HANDLE, expected },
  );
}

// 侧栏宽度、主内容区的位置、手柄自己报的宽度（aria-valuenow）
async function measure(page) {
  return page.evaluate((selector) => {
    const handle = document.querySelector(selector);
    if (!handle) throw new Error("页面上找不到侧边栏拖拽手柄");
    const sidebar = handle.parentElement;
    const main = document.querySelector(".chat-layout");
    return {
      sidebarWidth: Math.round(sidebar.getBoundingClientRect().width),
      mainLeft: main ? Math.round(main.getBoundingClientRect().left) : null,
      mainWidth: main ? Math.round(main.getBoundingClientRect().width) : null,
      valueNow: Number(handle.getAttribute("aria-valuenow")),
    };
  }, HANDLE);
}

// 从手柄当前位置往右（正数）/往左（负数）拖 dx 像素
async function dragHandle(page, dx) {
  const handle = await page.$(HANDLE);
  assert.ok(handle, "应能拿到侧边栏拖拽手柄");
  const box = await handle.boundingBox();
  assert.ok(box, "手柄应有位置");
  const startX = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(startX + dx, y, { steps: 10 });
  await page.mouse.up();
  await sleep(120);
}

// 清掉上次记住的宽度并重新加载，回到默认状态
async function resetWidth(page) {
  await page.evaluate((key) => window.localStorage.removeItem(key), STORAGE_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
  await sleep(300);
}

// 窗口 1024 + 侧栏 480：验收里出问题的那个组合
async function setupNarrowWindowWithWideSidebar(page) {
  await page.setViewport({ ...NARROW_VIEWPORT, deviceScaleFactor: 1 });
  await page.evaluate((key) => window.localStorage.setItem(key, "480"), STORAGE_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
  await sleep(300);
  const width = await page.$eval(HANDLE, (el) => Math.round(el.parentElement.getBoundingClientRect().width));
  assert.equal(width, 480, "侧栏宽度应被记成 480");
}

// 走产品自带的演示链路（正文提到 PPT → 本地脚本 → 约 15 秒后弹出需求确认）
async function openRequirementPanel(page) {
  await sendMessage(page, "帮我生成一份PPT");
  await page.waitForFunction(() => document.body.innerText.includes("确认制作需求"), { timeout: 45000 });
  await sleep(600); // 等弹层入场动画结束
}

// 真实鼠标点击：按按钮中心派发鼠标事件（走命中测试，不是脚本直接调 .click()）
async function realClickButton(page, panelTitle, text) {
  const handle = await page.evaluateHandle((panelTitle, text) => {
    const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes(panelTitle));
    if (!panel) return null;
    return [...panel.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  }, panelTitle, text);
  const element = handle.asElement();
  assert.ok(element, `应能在「${panelTitle}」弹层里找到「${text}」按钮`);
  await element.click();
}

// 弹层里某个选项的边框颜色（选中态是蓝色 #1e63f5）
async function optionBorderColor(page, panelTitle, label) {
  return page.evaluate(({ panelTitle, label }) => {
    const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes(panelTitle));
    if (!panel) return null;
    const span = [...panel.querySelectorAll("span")].find((s) => s.textContent.trim() === label);
    if (!span) return null;
    const item = span.closest("div.relative");
    return getComputedStyle(item.querySelector(":scope > div")).borderTopColor;
  }, { panelTitle, label });
}

// 弹层、对话区（.chat-layout）、左侧导航与两个控件的位置。
// rect 看彼此的边界关系，hitIsSelf 看那个点上最上层是不是它自己（= 真的点得到）。
async function panelState(page, title, closeLabel) {
  return page.evaluate(({ title, closeLabel }) => {
    const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes(title));
    if (!panel) return null;
    const describe = (el) => {
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        hitIsSelf: hit === el || el.contains(hit),
      };
    };
    const box = (el) => {
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) };
    };
    const handle = document.querySelector('[role="separator"][aria-label="调整侧边栏宽度"]');
    // 收起后侧栏外层壳 width=0（内层仍挂载），要以壳的实际宽度为准判断有没有盖住对话区
    const shell = document.querySelector(".sidebar-shell");
    return {
      viewportWidth: window.innerWidth,
      // 对话区 = 侧栏右边那块主内容区
      chat: box(document.querySelector(".chat-layout")),
      sidebar: box(shell ?? (handle ? handle.parentElement : null)),
      panel: box(panel),
      close: describe(panel.querySelector(`[aria-label="${closeLabel}"]`)),
      confirm: describe([...panel.querySelectorAll("button")].find((b) => b.textContent.trim() === "确认")),
    };
  }, { title, closeLabel });
}

const requirementState = (page) => panelState(page, "确认制作需求", "关闭需求确认");

const outlineState = (page) => panelState(page, "PPT大纲", "关闭大纲");

// 等对话区布局稳定（侧栏收起 / viewport 变化后）：chat 宽度连续两帧一致。
// 原来固定 sleep(400)，现在改为等可观察条件，不削弱任何位置断言。
async function waitChatSettled(page) {
  await page.waitForFunction(
    () => {
      const chat = document.querySelector(".chat-layout");
      if (!chat) return false;
      const width = Math.round(chat.getBoundingClientRect().width);
      const stable = window.__chatStable;
      if (stable && stable.width === width && stable.frame >= 1) {
        window.__chatStable = null;
        return true;
      }
      window.__chatStable = { width, frame: stable?.width === width ? stable.frame + 1 : 0 };
      return false;
    },
    { timeout: 5000, polling: "raf" },
  );
}

// 弹层必须整体落在对话区里：不越过左侧导航，右边缘不超出对话区
function assertInsideChat(state, label) {
  assert.ok(state, `${label}：弹层应存在`);
  assert.ok(
    state.panel.left >= state.chat.left - 1,
    `${label}：弹层左边缘 ${state.panel.left} 不应越过对话区左边缘 ${state.chat.left}`,
  );
  assert.ok(
    state.panel.right <= state.chat.right + 1,
    `${label}：弹层右边缘 ${state.panel.right} 不应超出对话区右边缘 ${state.chat.right}`,
  );
  if (state.sidebar) {
    assert.ok(
      state.panel.left >= state.sidebar.right - 1,
      `${label}：弹层左边缘 ${state.panel.left} 不应盖住左侧导航（右边缘 ${state.sidebar.right}）`,
    );
  }
  assert.ok(
    state.close && state.close.left >= state.chat.left - 1 && state.close.right <= state.chat.right + 1,
    `${label}：关闭按钮应在对话区内`,
  );
  assert.ok(state.close?.hitIsSelf, `${label}：关闭按钮那个点上最上层应是它自己（点得到）`);
  assert.ok(
    state.confirm && state.confirm.left >= state.chat.left - 1 && state.confirm.right <= state.chat.right + 1,
    `${label}：确认按钮应在对话区内`,
  );
  assert.ok(state.confirm?.hitIsSelf, `${label}：确认按钮那个点上最上层应是它自己（点得到）`);
}

export { HANDLE, STORAGE_KEY, DEFAULT_WIDTH, MIN_WIDTH, MAX_WIDTH, NARROW_VIEWPORT, MOBILE_VIEWPORT, requirementState, outlineState, waitLineOpacity, measure, dragHandle, resetWidth, setupNarrowWindowWithWideSidebar, openRequirementPanel, realClickButton, optionBorderColor, panelState, waitChatSettled, assertInsideChat };
