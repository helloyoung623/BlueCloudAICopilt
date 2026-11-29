// 侧边栏拖拽调宽的浏览器回归。运行：pnpm test:browser
// 复用 harness 的本机 Chrome + 本地静态服务；全程离线、不访问真实模型、不改产品代码。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import puppeteer from "puppeteer-core";
import { CHAT_TEXTAREA, clickAria, resolveChrome, sendMessage, sleep, startApp, typeVisible, withPage } from "./harness.mjs";

const HANDLE = '[role="separator"][aria-label="调整侧边栏宽度"]';
const STORAGE_KEY = "sidebar-width";
const DEFAULT_WIDTH = 240;
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
// 复现验收场景：窗口 1024、侧栏拖到 480 时，PPT 需求确认弹层的关闭按钮会跑到屏幕外
const NARROW_VIEWPORT = { width: 1024, height: 768 };
// 移动端回归：375px 宽的窄屏
const MOBILE_VIEWPORT = { width: 375, height: 667 };

let app;
let browser;

before(async () => {
  app = await startApp();
  browser = await puppeteer.launch({
    executablePath: resolveChrome(),
    headless: "new",
    args: ["--no-sandbox"],
  });
});

after(async () => {
  await browser?.close();
  await app?.close();
});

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

test("拖动改变侧栏宽度时，logo 位置保持不变", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await resetWidth(page);
    const logoLeft = () =>
      page.evaluate(() => {
        const img = document.querySelector('img[alt="世纪互联办公智能体"]');
        return Math.round(img.getBoundingClientRect().left);
      });

    const before = await logoLeft();
    await dragHandle(page, 120);
    assert.equal((await measure(page)).sidebarWidth, DEFAULT_WIDTH + 120, "侧栏应变宽到 360");
    assert.equal(await logoLeft(), before, "加宽后 logo 位置不应变化");

    await dragHandle(page, -240);
    assert.equal((await measure(page)).sidebarWidth, MIN_WIDTH, "侧栏应变窄到 200");
    assert.equal(await logoLeft(), before, "变窄后 logo 位置也不应变化");
  });
});

test("拖动时侧栏右边缘显示渐变指示线（Figma 10209:42379）", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await resetWidth(page);
    const handle = await page.$(HANDLE);
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    // 这条线的样式与设计稿一致：2px 宽、品牌蓝垂直渐变、压在右侧 1px 边框上
    const style = await page.$eval(HANDLE, (el) => {
      const line = el.querySelector(".resize-indicator");
      if (!line) throw new Error("找不到渐变指示线");
      const cs = getComputedStyle(line);
      const lr = line.getBoundingClientRect();
      const pr = el.parentElement.getBoundingClientRect();
      return {
        width: cs.width,
        background: cs.backgroundImage,
        right: cs.right,
        lineRight: lr.right,
        panelRight: pr.right,
        borderRightColor: getComputedStyle(el.parentElement).borderRightColor,
      };
    });
    assert.equal(style.width, "2px", "指示线应为 2px 宽");
    assert.match(style.background, /linear-gradient/, "指示线应为渐变背景");
    assert.match(style.background, /rgba\(32, 100, 245/, "渐变应为品牌蓝 #2064F5");
    assert.equal(style.right, "-1px", "侧栏指示线需外移 1px 压住分隔边框");
    // 关键回归：蓝线右边缘必须与侧栏右边缘重合。若停在边框内侧，
    // 2px 蓝 + 1px 灰并排就会变成视觉上的 3px（用户实测反馈过）
    assert.equal(style.lineRight, style.panelRight, "蓝线右边缘应与侧栏右边缘重合（不叠出灰边）");
    assert.equal(style.borderRightColor, "rgb(242, 242, 242)", "父容器分隔线保持浅灰");

    const lineOpacity = () => page.$eval(HANDLE, (el) => getComputedStyle(el.querySelector(".resize-indicator")).opacity);
    assert.equal(await lineOpacity(), "0", "未悬停时指示线隐藏");

    // hover 热区 → 线淡入
    await page.mouse.move(x, y);
    await waitLineOpacity(page, "1");
    assert.equal(await lineOpacity(), "1", "悬停热区时指示线显示");

    // 拖动中保持显示
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 8 });
    await waitLineOpacity(page, "1");
    assert.equal(await lineOpacity(), "1", "拖动中指示线保持显示");

    // 鼠标操作不应留下焦点环
    const focus = await page.$eval(HANDLE, (el) => ({ focusVisible: el.matches(":focus-visible"), outlineStyle: getComputedStyle(el).outlineStyle }));
    assert.equal(focus.focusVisible, false, "鼠标拖动不应触发焦点环");
    assert.equal(focus.outlineStyle, "none", "拖动时不应有描边");

    await page.mouse.up();
    // 松手时鼠标仍停在热区（手柄随侧栏移到了 x+60），保持显示
    await waitLineOpacity(page, "1");
    assert.equal(await lineOpacity(), "1", "松手后鼠标仍在热区，指示线保持显示");

    // 鼠标真正移开热区后隐藏
    await page.mouse.move(x + 120, y);
    await waitLineOpacity(page, "0");
    assert.equal(await lineOpacity(), "0", "鼠标移开热区后指示线隐藏");
  });
});

test("侧栏展开/收起带 200ms 宽度过渡，--nav-width 同步过渡", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await resetWidth(page);
    const SHELL = ".sidebar-shell";

    const css = await page.$eval(SHELL, (el) => {
      const cs = getComputedStyle(el);
      return { prop: cs.transitionProperty, dur: cs.transitionDuration };
    });
    assert.match(css.prop, /width/, "外壳应对 width 做过渡");
    assert.match(css.dur, /0\.2s/, "过渡时长应为 200ms");
    const navProp = await page.$eval(".app-shell", (el) => getComputedStyle(el).transitionProperty);
    assert.match(navProp, /--nav-width/, "--nav-width 也应参与过渡，PPT 弹层才跟着移动");

    // 监听 width 的 transitionend，证明确实是动画而不是瞬间切换
    await page.$eval(SHELL, (el) => {
      window.__sidebarWidthEnded = false;
      el.addEventListener("transitionend", (event) => {
        if (event.propertyName === "width") window.__sidebarWidthEnded = true;
      });
    });

    await page.click('[aria-label="收起侧边栏"]');
    await page.waitForFunction(() => window.__sidebarWidthEnded === true, { timeout: 3000 });
    await sleep(60);
    assert.equal(await page.$eval(SHELL, (el) => Math.round(el.getBoundingClientRect().width)), 0, "收起后外壳宽度应为 0");
    assert.equal((await measure(page)).mainLeft, 0, "收起后主内容区应顶到最左");

    await page.$eval(SHELL, (el) => { window.__sidebarWidthEnded = false; });
    await page.click('[aria-label="展开侧边栏"]');
    await page.waitForFunction(() => window.__sidebarWidthEnded === true, { timeout: 3000 });
    await sleep(60);
    assert.equal(await page.$eval(SHELL, (el) => Math.round(el.getBoundingClientRect().width)), DEFAULT_WIDTH, "展开后外壳应回到默认宽度");
    assert.equal((await measure(page)).mainLeft, DEFAULT_WIDTH, "展开后主内容区应让位到 240");
  });
});

test("侧边栏默认 240，拖右边缘可以改宽，主内容区跟着让位", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await resetWidth(page);
    const initial = await measure(page);
    assert.equal(initial.sidebarWidth, DEFAULT_WIDTH, "默认宽度应为 240");
    assert.equal(initial.valueNow, DEFAULT_WIDTH, "手柄上报的宽度应为 240");
    assert.equal(initial.mainLeft, DEFAULT_WIDTH, "主内容区应贴在侧栏右边");

    await dragHandle(page, 80);
    const widened = await measure(page);
    assert.equal(widened.sidebarWidth, DEFAULT_WIDTH + 80, "往右拖 80 应变成 320");
    assert.equal(widened.valueNow, DEFAULT_WIDTH + 80, "手柄上报的宽度应跟着变");
    assert.equal(widened.mainLeft, DEFAULT_WIDTH + 80, "主内容区应跟着侧栏让位");
    assert.equal(widened.mainWidth, 1440 - (DEFAULT_WIDTH + 80), "主内容区宽度应相应变窄");

    await dragHandle(page, -40);
    const narrowed = await measure(page);
    assert.equal(narrowed.sidebarWidth, DEFAULT_WIDTH + 40, "往左拖 40 应回到 280");
    assert.equal(narrowed.mainLeft, DEFAULT_WIDTH + 40, "主内容区应跟着回位");
  });
});

test("侧边栏宽度被夹在 200 ~ 480 之间", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await resetWidth(page);

    await dragHandle(page, -400);
    assert.equal((await measure(page)).sidebarWidth, MIN_WIDTH, "拖到最左应夹在 200");

    await dragHandle(page, 900);
    assert.equal((await measure(page)).sidebarWidth, MAX_WIDTH, "拖到最右应夹在 480");

    // 从 480 往回拖，起点宽度换成 480 再夹紧
    await dragHandle(page, -500);
    assert.equal((await measure(page)).sidebarWidth, MIN_WIDTH, "从最宽往左拖应夹在 200");
  });
});

test("刷新后仍记住上次拖到的宽度", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await resetWidth(page);
    await dragHandle(page, 60);
    assert.equal((await measure(page)).sidebarWidth, DEFAULT_WIDTH + 60, "拖动后宽度应为 300");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await sleep(300);

    const restored = await measure(page);
    assert.equal(restored.sidebarWidth, DEFAULT_WIDTH + 60, "刷新后应恢复上次宽度 300");
    assert.equal(restored.mainLeft, DEFAULT_WIDTH + 60, "主内容区位置应跟着恢复");
  });
});

test("方向键可以微调宽度，双击手柄回到默认宽度", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await resetWidth(page);

    await page.focus(HANDLE);
    await page.keyboard.press("ArrowRight");
    await sleep(80);
    assert.equal((await measure(page)).sidebarWidth, DEFAULT_WIDTH + 16, "方向键右应加 16");

    await page.keyboard.press("ArrowLeft");
    await sleep(80);
    assert.equal((await measure(page)).sidebarWidth, DEFAULT_WIDTH, "方向键左应减 16");

    // 先把宽度调到非 240，再双击复位：
    // 直接在 240 上双击的话，「双击后是 240」这条断言什么都没验到。
    await dragHandle(page, 60);
    assert.equal((await measure(page)).sidebarWidth, DEFAULT_WIDTH + 60, "拖动后宽度应为 300");

    // 双击复位：两下连点（间隔 < 320ms、位置几乎不动）。
    // 先等一下，让上一次按下（拖动那一下）的时间戳过期，免得被误判成双击。
    await sleep(400);
    const handle = await page.$(HANDLE);
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await page.mouse.click(x, y);
    await sleep(200);
    assert.equal((await measure(page)).sidebarWidth, DEFAULT_WIDTH, "双击手柄应回到默认宽度 240");
  });
});

test("侧栏拖宽、窗口 1024 时，PPT 需求确认弹层整体落在对话区内，宽度随对话区收缩", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    const state = await requirementState(page);
    assertInsideChat(state, "侧栏 480");

    // 对话区 = 1024 - 480 = 544；弹层宽度应等于对话区宽度减两侧留白（32），而不是撑满 800
    assert.equal(state.chat.left, 480, "对话区左边缘应贴着侧栏右边");
    assert.equal(state.chat.right, 1024, "对话区右边缘应是窗口右边缘");
    assert.equal(state.panel.width, state.chat.width - 32, "弹层宽度应随对话区收缩");
    assert.ok(state.panel.width < 800, "对话区变窄后弹层不应还占 800");
  }, { fastPptTimers: true });
});

test("侧栏收起后，PPT 需求确认弹层回到对话区中央且不越界", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    // 收起左侧导航：对话区变成整个窗口
    await page.click('[aria-label="收起侧边栏"]');
    await waitChatSettled(page);

    const state = await requirementState(page);
    assertInsideChat(state, "侧栏收起");
    assert.equal(state.chat.left, 0, "侧栏收起后对话区应从窗口最左边开始");
    assert.equal(state.panel.width, 800, "对话区够宽时弹层回到 800");
    const panelCenter = Math.round((state.panel.left + state.panel.right) / 2);
    const chatCenter = Math.round((state.chat.left + state.chat.right) / 2);
    assert.equal(panelCenter, chatCenter, "弹层应居中在对话区里");
  }, { fastPptTimers: true });
});

test("窗口尺寸变化后，PPT 需求确认弹层跟着对话区收缩", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    await page.setViewport({ width: 800, height: 700, deviceScaleFactor: 1 });
    await waitChatSettled(page);

    const state = await requirementState(page);
    assertInsideChat(state, "窗口缩到 800");
    assert.equal(state.chat.width, 320, "对话区应被压到最小宽度 320");
    assert.equal(state.panel.width, 288, "弹层宽度应跟着对话区收缩到 288");
  }, { fastPptTimers: true });
});

test("PPT 需求确认弹层的确认按钮用真实点击能推进到下一阶段（大纲弹层），大纲弹层也落在对话区内", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    // 真实点击「确认」：走命中测试，不是脚本直接派发 click
    await realClickButton(page, "确认制作需求", "确认");
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });

    // 流程确实进入下一阶段：演示链路 24 秒后出大纲弹层
    await page.waitForFunction(() => document.body.innerText.includes("PPT大纲"), { timeout: 60000 });
    await sleep(600);

    const state = await outlineState(page);
    assert.ok(state, "应进入大纲阶段并弹出大纲弹层");
    assertInsideChat(state, "大纲弹层");
    assert.equal(state.panel.width, state.chat.width - 32, "大纲弹层宽度应随对话区收缩");
  });
});

test("PPT 需求确认弹层：底栏不再有模式下拉框，四组选项宽度一致", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    const detail = await page.evaluate(() => {
      const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes("确认制作需求"));
      const labels = ["视觉风格", "演示场景（可多选）", "受众对象（可多选）", "页数"];
      const groups = labels.map((label) => {
        const labelEl = [...panel.querySelectorAll("span")].find((s) => s.textContent.trim() === label);
        const grid = labelEl.parentElement.querySelector(".grid");
        return {
          label,
          columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
          widths: [...grid.children].map((c) => Math.round(c.getBoundingClientRect().width)),
        };
      });
      return {
        groups,
        // 底栏（下边框上方那一行）里还有没有下拉按钮
        footerHasMenu: [...panel.querySelectorAll('[aria-haspopup="menu"]')].length > 0,
        footerText: panel.innerText,
      };
    });

    assert.equal(detail.footerHasMenu, false, "弹层里不应再有下拉按钮");
    assert.ok(!detail.footerText.includes("PowerPoint"), "底栏不应再出现 PPT 模式选项");

    // 四组选项用同一套栅格 → 每个选项框宽度一致（不能一排三个一排两个）
    const widths = detail.groups.flatMap((g) => g.widths);
    assert.ok(widths.length >= 12, "应能取到四组选项的宽度");
    assert.equal(new Set(widths).size, 1, `四组选项宽度应一致，实际是 ${JSON.stringify(detail.groups)}`);
    const columns = new Set(detail.groups.map((g) => g.columns));
    assert.equal(columns.size, 1, `四组选项列数应一致，实际是 ${JSON.stringify(detail.groups.map((g) => g.columns))}`);
  }, { fastPptTimers: true });
});

test("侧栏拖宽、窗口 1024 时，PPT 需求确认弹层的关闭按钮能真正关掉弹层", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    await page.click('[aria-label="关闭需求确认"]');
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });
    assert.equal(await requirementState(page), null, "点关闭后弹层应消失");
  }, { fastPptTimers: true });
});

test("侧栏拖宽、窗口 1024 时，PPT 需求确认弹层的确认按钮能真正推进流程", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setupNarrowWindowWithWideSidebar(page);
    await openRequirementPanel(page);

    const state = await requirementState(page);
    assert.ok(state?.confirm, "弹层里应有确认按钮");
    // 真实点击（鼠标事件），不是脚本调 .click()
    await realClickButton(page, "确认制作需求", "确认");
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });
    assert.equal(await requirementState(page), null, "点确认后需求确认弹层应消失");
  }, { fastPptTimers: true });
});

test("375px 移动端：PPT 需求确认弹层落在对话区内，内容与控件可操作", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.setViewport({ ...MOBILE_VIEWPORT, deviceScaleFactor: 1 });
    await sleep(500);

    // 移动端是抽屉式导航，对话区占满窗口；宽窄两份输入框只给可见的那份输入
    assert.ok(await typeVisible(page, CHAT_TEXTAREA, "帮我生成一份PPT"), "应能在移动端输入内容");
    assert.ok(await clickAria(page, "发送消息"), "应有发送按钮");
    await page.waitForFunction(() => document.body.innerText.includes("确认制作需求"), { timeout: 45000 });
    await sleep(600);

    const state = await requirementState(page);
    assertInsideChat(state, "375 移动端");
    assert.equal(state.chat.left, 0, "移动端对话区应从窗口最左边开始");
    assert.equal(state.chat.right, MOBILE_VIEWPORT.width, "移动端对话区应到窗口右边缘");
    assert.equal(state.panel.width, MOBILE_VIEWPORT.width - 32, "弹层宽度应为窗口宽减两侧留白");
    assert.equal(state.sidebar, null, "移动端导航是抽屉，不占对话区宽度");

    // 内容可读：各组选项的文字都完整落在自己的框里
    const clipped = await page.evaluate(() => {
      const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes("确认制作需求"));
      const labels = ["科技现代", "商务风", "XXX", "商业路演", "内部汇报", "投资人", "管理层", "客户", "团队成员", "5～8页", "8～12页", "12～18页"];
      const bad = [];
      for (const label of labels) {
        const span = [...panel.querySelectorAll("span")].find((s) => s.textContent.trim() === label);
        if (!span) { bad.push(`${label}(找不到)`); continue; }
        const item = span.closest("div.relative");
        const ir = item.getBoundingClientRect();
        const sr = span.getBoundingClientRect();
        if (ir.width <= 0 || ir.height <= 0) bad.push(`${label}(框不可见)`);
        else if (sr.right > ir.right + 1 || sr.left < ir.left - 1) bad.push(`${label}(文字超出框)`);
      }
      return bad;
    });
    assert.deepEqual(clipped, [], "移动端各选项文字应完整落在自己的框内");

    // 内容可操作：真实点一个「演示场景」选项，它应变成选中态（蓝色边框）
    const before = await optionBorderColor(page, "确认制作需求", "内部汇报");
    assert.notEqual(before, "rgb(30, 99, 245)", "点之前「内部汇报」不应是选中态");
    const point = await page.evaluate(() => {
      const panel = [...document.querySelectorAll("div.fixed")].find((el) => el.textContent.includes("确认制作需求"));
      const span = [...panel.querySelectorAll("span")].find((s) => s.textContent.trim() === "内部汇报");
      const r = span.closest("div.relative").getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(point.x, point.y);
    await sleep(200);
    assert.equal(
      await optionBorderColor(page, "确认制作需求", "内部汇报"),
      "rgb(30, 99, 245)",
      "真实点击后「内部汇报」应变成选中态",
    );

    // 控件可操作：真实点关闭按钮，弹层应消失
    await page.click('[aria-label="关闭需求确认"]');
    await page.waitForFunction(() => !document.body.innerText.includes("确认制作需求"), { timeout: 8000 });
    assert.equal(await requirementState(page), null, "点关闭后弹层应消失");
  }, { fastPptTimers: true });
});
