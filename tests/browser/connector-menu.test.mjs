import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

// 打开「添加内容」并悬停「连接器」，等连接器子面板出现（演示数据里飞书为连接异常）
async function openConnectorPanel(page) {
  await page.click('button[aria-label="添加内容"]');
  const rowBox = await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('button[role="menuitem"]')].find(el => el.textContent?.trim() === "连接器");
    if (!row) return null;
    const rect = row.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, { timeout: 5000 }).then(handle => handle.jsonValue());
  await page.mouse.move(rowBox.x, rowBox.y);
  await page.waitForSelector('[role="menu"][aria-label="连接器"] button[aria-label^="连接异常"]', { timeout: 5000 });
}

test("连接异常是 16px 纯图标（无按钮底色），提示条在上方右侧带箭头", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await openConnectorPanel(page);

    const before = await page.evaluate(() => {
      const icon = document.querySelector('[role="menu"][aria-label="连接器"] button[aria-label^="连接异常"]');
      const rect = icon.getBoundingClientRect();
      const img = icon.querySelector("img");
      const cs = getComputedStyle(icon);
      return {
        tag: icon.tagName,
        area: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
        iconArea: img ? `${Math.round(img.getBoundingClientRect().width)}x${Math.round(img.getBoundingClientRect().height)}` : null,
        iconSrc: img?.getAttribute("src") ?? null,
        bg: cs.backgroundColor,
        radius: cs.borderTopLeftRadius,
        center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
        rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
      };
    });
    assert.equal(before.area, "16x16", "警示入口应为 16x16 图标，不再占 24px 按钮位");
    assert.equal(before.iconArea, "16x16", "警示图标按设计稿 16px");
    assert.equal(before.iconSrc, "/assets/connector-warning.svg", "使用设计稿警示图标");
    assert.equal(before.bg, "rgba(0, 0, 0, 0)", "默认无按钮底色");
    assert.equal(before.radius, "0px", "不再带按钮圆角");

    // hover 图标本身：保持透明（设计稿是 icon，不再铺 #FEF9EC 按钮 hover 底色），提示条出现在图标上方
    await page.mouse.move(before.center.x, before.center.y);
    await page.waitForFunction(() => {
      const content = document.querySelector('[data-radix-popper-content-wrapper] [data-side]');
      return content?.textContent?.includes("连接异常，请重新验证");
    }, { timeout: 5000 });

    const hoverState = await page.evaluate(() => {
      const icon = document.querySelector('[role="menu"][aria-label="连接器"] button[aria-label^="连接异常"]');
      const iconRect = icon.getBoundingClientRect();
      const content = document.querySelector('[data-radix-popper-content-wrapper] [data-side]');
      const contentRect = content.getBoundingClientRect();
      const arrow = content.querySelector('img[src="/assets/453fe.svg"]')?.parentElement;
      const arrowRect = arrow?.getBoundingClientRect();
      return {
        iconBg: getComputedStyle(icon).backgroundColor,
        side: content.getAttribute("data-side"),
        align: content.getAttribute("data-align"),
        text: content.textContent,
        contentRect: { top: contentRect.top, bottom: contentRect.bottom, left: contentRect.left, right: contentRect.right },
        iconRect: { top: iconRect.top, bottom: iconRect.bottom, left: iconRect.left, right: iconRect.right },
        arrowRect: arrowRect ? { top: arrowRect.top, bottom: arrowRect.bottom, left: arrowRect.left, right: arrowRect.right } : null,
      };
    });
    assert.equal(hoverState.iconBg, "rgba(0, 0, 0, 0)", "hover 时图标也不铺按钮底色");
    assert.equal(hoverState.side, "top", "提示条改为显示在图标上方");
    assert.equal(hoverState.align, "end", "右对齐，与设计稿小_tips Location=Top Right 一致");
    assert.ok(hoverState.contentRect.bottom <= hoverState.iconRect.top, "提示条整体在图标上方");
    assert.ok(Math.abs(hoverState.contentRect.right - hoverState.iconRect.right) <= 8, "提示条右对齐到图标右侧");
    assert.ok(hoverState.arrowRect, "提示条底部应带小三角");
    assert.ok(hoverState.arrowRect.bottom >= hoverState.contentRect.bottom - 1, "小三角位于提示条底部（朝下指向图标）");
    assert.ok(hoverState.arrowRect.right >= hoverState.contentRect.right - 12, "小三角靠右对齐");
    assert.ok(hoverState.contentRect.left < hoverState.iconRect.left, "提示条位于图标左侧展开");
    assert.equal(errors.length, 0, "页面不应有 JS 错误");
  });
});

test("未连接行的「连接」按钮 hover 有可见底色", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await openConnectorPanel(page);
    const buttonCenter = await page.evaluate(() => {
      const panel = document.querySelector('[role="menu"][aria-label="连接器"]');
      const button = [...panel.querySelectorAll("button")].find(b => b.textContent?.trim() === "连接" && !b.disabled);
      if (!button) return null;
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    assert.ok(buttonCenter, "面板里应有可点的「连接」按钮");
    await page.mouse.move(buttonCenter.x, buttonCenter.y);
    await page.waitForFunction(() => {
      const panel = document.querySelector('[role="menu"][aria-label="连接器"]');
      const button = [...panel.querySelectorAll("button")].find(b => b.textContent?.trim() === "连接" && !b.disabled);
      return button && getComputedStyle(button).backgroundColor === "rgb(230, 230, 230)";
    }, { timeout: 5000 });
    const colors = await page.evaluate(() => {
      const panel = document.querySelector('[role="menu"][aria-label="连接器"]');
      const button = [...panel.querySelectorAll("button")].find(b => b.textContent?.trim() === "连接" && !b.disabled);
      const row = button.closest('[role="menuitem"]');
      return {
        button: getComputedStyle(button).backgroundColor,
        row: getComputedStyle(row).backgroundColor,
        buttonHovered: button.matches(":hover"),
      };
    });
    assert.equal(colors.buttonHovered, true);
    assert.equal(colors.row, "rgb(242, 242, 242)", "整行 hover 仍为 #F2F2F2");
    assert.equal(colors.button, "rgb(230, 230, 230)", "按钮 hover 用更深的 #E6E6E6，避免和行底色相同看不出来");
    assert.notEqual(colors.button, colors.row, "按钮 hover 底色必须与行 hover 区分");
    assert.equal(errors.length, 0, "页面不应有 JS 错误");
  });
});
