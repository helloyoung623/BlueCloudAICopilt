import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, sleep, withPage } from "./harness.mjs";
import { HANDLE, DEFAULT_WIDTH, MIN_WIDTH, MAX_WIDTH, requirementState, waitLineOpacity, measure, dragHandle, resetWidth, setupNarrowWindowWithWideSidebar, openRequirementPanel, waitChatSettled, assertInsideChat } from "./support/sidebar-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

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

    await dragHandle(page, -100);
    assert.equal((await measure(page)).sidebarWidth, MIN_WIDTH, "目标宽140（未越过半最小宽）应夹在200");

    await dragHandle(page, 900);
    assert.equal((await measure(page)).sidebarWidth, MAX_WIDTH, "拖到最右应夹在 480");

    // 从 480 往回拖，起点宽度换成 480 再夹紧
    await dragHandle(page, -340);
    assert.equal((await measure(page)).sidebarWidth, MIN_WIDTH, "从最宽拖到目标140应夹在200");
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
