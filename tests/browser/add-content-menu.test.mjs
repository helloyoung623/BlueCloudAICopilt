// 「添加内容」面板（输入框 + 号）：两级菜单结构与悬停交互。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const MAIN_MENU = '[role="menu"][aria-label="添加内容"]';
const FILES_MENU = '[role="menu"][aria-label="添加文件"]';
const opts = { skipSplash: true };

async function openMainMenu(page) {
  await page.waitForSelector('button[aria-label="添加内容"]', { timeout: 10000 });
  await page.click('button[aria-label="添加内容"]');
  await page.waitForSelector(MAIN_MENU, { timeout: 5000 });
  await sleep(100);
}

async function menuSnapshot(page, selector) {
  return page.evaluate(sel => {
    const menu = document.querySelector(sel);
    if (!menu) return null;
    const rect = menu.getBoundingClientRect();
    return {
      width: Math.round(rect.width),
      left: rect.left,
      top: rect.top,
      items: [...menu.querySelectorAll('button[role="menuitem"]')].map(node => node.textContent?.trim()),
    };
  }, selector);
}

async function rowCenter(page, menuSelector, label) {
  return page.evaluate((sel, text) => {
    const row = [...document.querySelectorAll(`${sel} button[role="menuitem"]`)]
      .find(node => node.textContent?.trim() === text);
    if (!row) return null;
    const rect = row.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, top: rect.top };
  }, menuSelector, label);
}

test("主面板结构 + 添加文件悬停子菜单", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await openMainMenu(page);
    const main = await menuSnapshot(page, MAIN_MENU);
    assert.ok(main, "应打开主面板");
    assert.deepEqual(main.items, ["添加文件", "技能", "专家", "连接器", "来源"], "主面板按设计稿分组：添加文件 / 技能 / 专家 / 连接器 / 来源");
    assert.equal(main.width, 240, "主面板宽 240px");
    const filesRow = await rowCenter(page, MAIN_MENU, "添加文件");
    assert.ok(filesRow, "应有「添加文件」入口");
    assert.equal(await page.$(FILES_MENU), null, "未悬停时不应展开子菜单");

    await page.mouse.move(filesRow.x, filesRow.y);
    await page.waitForSelector(FILES_MENU, { timeout: 5000 });
    await sleep(100);
    const sub = await menuSnapshot(page, FILES_MENU);
    assert.ok(sub, "悬停「添加文件」应展开右侧子菜单");
    assert.deepEqual(sub.items, ["上传本地文件", "从产物中添加", "从 OneDrive 中添加", "从 Outlook 中添加", "从 SharePoint 中添加"], "无项目时子菜单不显示「从项目资料中添加」");
    assert.equal(sub.width, 240, "子菜单与主面板同宽 240px");
    assert.ok(Math.abs(sub.left - (main.left + main.width + 4)) <= 1, "子菜单在主面板右侧 4px 处展开");
    assert.ok(Math.abs(sub.top - filesRow.top) <= 1, "子菜单顶部与触发行的顶部对齐");

    // 鼠标跨过主面板与子菜单间的缝隙进入子菜单，子菜单不能收起
    const target = await rowCenter(page, FILES_MENU, "从产物中添加");
    await page.mouse.move(target.x, target.y, { steps: 8 });
    await sleep(300);
    assert.ok(await page.$(FILES_MENU), "鼠标移入子菜单后仍保持展开");

    await page.keyboard.press("Escape");
    await sleep(120);
    assert.equal(await page.$("[data-operation-menu]"), null, "Esc 收起菜单");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("技能 / 专家 / 连接器点击打开大面板并收起菜单，来源仍为占位提示", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    const PALETTE = '[role="dialog"][aria-label="技能·专家·连接器"]';
    for (const [label, expectRow] of [["技能", "知识库问答"], ["专家", "钉钉专家"], ["连接器", "M365"]]) {
      await openMainMenu(page);
      const row = await rowCenter(page, MAIN_MENU, label);
      assert.ok(row, `主面板应有「${label}」入口`);
      await page.mouse.click(row.x, row.y);
      await page.waitForSelector(PALETTE, { timeout: 5000 });
      await sleep(150);
      assert.equal(await page.$(MAIN_MENU), null, `点击「${label}」后收起主面板`);
      const hasRow = await page.evaluate((sel, text) => {
        const dialog = document.querySelector(sel);
        return [...dialog.querySelectorAll("button")].some(node => node.textContent?.includes(text));
      }, PALETTE, expectRow);
      assert.ok(hasRow, `大面板应展示「${expectRow}」`);
      if (label === "连接器") {
        const anchor = await page.evaluate(sel => {
          const dialog = document.querySelector(sel);
          const header = [...dialog.querySelectorAll("button")].find(node => node.textContent?.trim() === "连接器");
          const d = dialog.getBoundingClientRect();
          const h = header.getBoundingClientRect();
          return { scrollTop: dialog.scrollTop, visible: h.top >= d.top - 1 && h.bottom <= d.bottom + 1 };
        }, PALETTE);
        assert.ok(anchor.scrollTop > 0, "点击「连接器」后大面板锚定到连接器分组");
        assert.ok(anchor.visible, "连接器分组标题应出现在面板可视区域内");
      }
      await page.keyboard.press("Escape");
      await sleep(150);
      assert.equal(await page.$(PALETTE), null, "Esc 收起大面板");
    }

    await openMainMenu(page);
    const sourceRow = await rowCenter(page, MAIN_MENU, "来源");
    await page.mouse.click(sourceRow.x, sourceRow.y);
    await waitForText(page, "来源功能暂未接入", 5000);
    await sleep(120);
    assert.equal(await page.$(MAIN_MENU), null, "点击「来源」后收起主面板");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("打开菜单后布局移动（侧栏改宽）菜单仍紧跟 + 按钮", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await openMainMenu(page);
    const measure = () =>
      page.evaluate(() => {
        const button = document.querySelector('button[aria-label="添加内容"]');
        const menu = document.querySelector('[role="menu"][aria-label="添加内容"]');
        if (!button || !menu) return null;
        const b = button.getBoundingClientRect();
        const m = menu.getBoundingClientRect();
        return { buttonLeft: Math.round(b.left), dx: Math.round(m.left - b.left), dy: Math.round(m.top - b.bottom) };
      });
    const before = await measure();
    assert.ok(before, "应打开主面板");
    assert.ok(Math.abs(before.dx) <= 1, "菜单左边缘应与 + 按钮左边缘对齐");

    // 模拟拖动侧栏改宽：布局位移不触发 window resize，菜单必须自己跟随锚点。
    await page.evaluate(() => {
      const shell = document.querySelector(".sidebar-shell");
      const app = document.querySelector(".app-shell");
      shell.style.transition = "none";
      app.style.transition = "none";
      shell.style.width = "360px";
      app.style.setProperty("--nav-width", "360px");
    });
    await sleep(200);
    const after = await measure();
    assert.ok(after, "布局变化后菜单不应被关闭");
    assert.notEqual(after.buttonLeft, before.buttonLeft, "改宽侧栏后 + 按钮应发生位移");
    assert.ok(Math.abs(after.dx - before.dx) <= 1, "菜单应随 + 按钮水平移动，不能留在原地");
    assert.ok(Math.abs(after.dy - before.dy) <= 1, "菜单与 + 按钮的垂直间距应保持不变");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("hover + 按钮显示暗色 tips「添加文件、技能、专家、连接器等」", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector('button[aria-label="添加内容"]', { timeout: 10000 });
    const button = await page.$eval('button[aria-label="添加内容"]', el => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top };
    });
    assert.equal(await page.$eval('button[aria-label="添加内容"]', el => el.getAttribute("title")), null, "不再用原生 title 提示");

    await page.mouse.move(button.x, button.y);
    await page.waitForFunction(() => {
      const tip = document.querySelector('[data-radix-popper-content-wrapper] [data-side]');
      return tip?.textContent?.includes("添加文件、技能、专家、连接器等");
    }, { timeout: 5000 });
    const tip = await page.evaluate(() => {
      const content = document.querySelector('[data-radix-popper-content-wrapper] [data-side]');
      const cs = getComputedStyle(content);
      const r = content.getBoundingClientRect();
      return {
        // Radix 会在气泡内再塞一个屏幕阅读器用的隐藏副本，这里只看可见文本
        text: [...content.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent).join(""),
        side: content.getAttribute("data-side"),
        bg: cs.backgroundColor,
        top: r.top,
        bottom: r.bottom,
        hasArrow: !!content.querySelector('img[src="/assets/453fe.svg"]'),
      };
    });
    assert.equal(tip.text, "添加文件、技能、专家、连接器等", "tips 文案与设计稿一致");
    assert.equal(tip.side, "top", "tips 显示在 + 上方");
    assert.equal(tip.bg, "rgb(24, 24, 24)", "tips 使用 #181818 暗色气泡");
    assert.ok(tip.bottom <= button.top, "tips 整体位于按钮上方");
    assert.ok(tip.hasArrow, "tips 带 453fe 小三角箭头");

    await page.mouse.click(button.x, button.y);
    await page.waitForSelector(MAIN_MENU, { timeout: 5000 });
    await page.waitForFunction(() => !document.body.textContent?.includes("添加文件、技能、专家、连接器等"), { timeout: 5000 });
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});
