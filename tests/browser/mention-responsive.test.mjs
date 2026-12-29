import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CHAT_TEXTAREA, startInRealMode, sleep, withPage, waitForCalls } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => ({ app, browser } = fixture));
const MENU = '[role="menu"][aria-label="添加内容"]';
const PALETTE = '[role="dialog"][aria-label="技能·专家·连接器"]';
async function pick(page, label, name) {
  await page.click('button[aria-label="添加内容"]');
  await page.waitForSelector(MENU);
  await page.waitForFunction((sel, label) => [...document.querySelectorAll(sel + ' button[role="menuitem"]')].some(el => el.textContent.trim() === label), {}, MENU, label);
  await page.evaluate((sel, label) => [...document.querySelectorAll(sel + ' button[role="menuitem"]')].find(el => el.textContent.trim() === label).click(), MENU, label);
  await page.waitForSelector(PALETTE);
  await page.waitForFunction((sel, name) => [...document.querySelectorAll(sel + " button")].some(el => el.textContent.includes(name)), {}, PALETTE, name);
  await page.evaluate((sel, name) => [...document.querySelectorAll(sel + " button")].find(el => el.textContent.includes(name)).click(), PALETTE, name);
  await page.waitForFunction(name => [...document.querySelectorAll("[data-token-name]")].some(el => el.textContent === name), {}, name);
  await sleep(100); // 菜单关闭和光标回到输入框后再添加下一枚。
}
async function metrics(page) {
  return page.evaluate(() => {
    const rows = (selector, input) => [...document.querySelectorAll(selector)].map(el => {
      const name = input ? el.querySelector("[data-token-name]") : el;
      const button = input ? el.querySelector("[data-token-close]") : el.querySelector("img");
      const icon = el.querySelector("img");
      const r = el.getBoundingClientRect(), b = button.getBoundingClientRect();
      return {
        kind: input ? el.dataset.inputToken : el.dataset.messageToken,
        name: getComputedStyle(name).fontSize,
        img: [icon.width, icon.height],
        button: [Math.round(b.width), Math.round(b.height)],
        gap: getComputedStyle(el).gap,
        centered: Math.abs((b.top - r.top) - (r.bottom - b.bottom)) < 1,
      };
    });
    const style = selector => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).fontSize : null;
    };
    return {
      pane: Math.round(document.querySelector(".chat-pane").getBoundingClientRect().width),
      textarea: style("[data-chat-input-editor] textarea"),
      mirror: style("[data-input-mirror]"),
      placeholder: style("[data-input-placeholder]"),
      bubbles: [...document.querySelectorAll(".user-message > p")].map(el => ({ size: getComputedStyle(el).fontSize, line: getComputedStyle(el).lineHeight, text: el.textContent })),
      ai: style(".acrt"),
      aiLine: document.querySelector(".acrt") ? getComputedStyle(document.querySelector(".acrt")).lineHeight : null,
      input: rows("[data-input-token]", true),
      sent: rows("[data-message-token]", false),
    };
  });
}
async function checkWidths(page, demo, stage) {
  for (const [viewport, pane] of [[1440, 1200], [561, 561], [560, 560], [559, 559], [375, 375]]) {
    await page.setViewport({ width: viewport, height: 900, deviceScaleFactor: 1 });
    await page.waitForFunction(pane => Math.round(document.querySelector(".chat-pane").getBoundingClientRect().width) === pane, {}, pane);
    const m = await metrics(page);
    assert.equal(m.pane, pane);
    assert.equal(m.textarea, "16px");
    assert.equal(m.mirror, "16px");
    const narrow = pane < 560;
    const rows = m[stage];
    const shrink = stage === "sent" && narrow;
    assert.deepEqual(rows.map(r => r.kind), ["skill", "expert", "connector"]);
    for (const row of rows) {
      assert.equal(row.name, shrink ? "14px" : "16px");
      assert.deepEqual(row.img, shrink ? [16, 16] : [18, 18]);
      assert.deepEqual(row.button, row.img);
      assert.equal(row.gap, "4px");
      assert.equal(row.centered, true);
    }
    if (stage === "sent") {
      assert.ok(m.bubbles.some(bubble => bubble.text.includes("独立测试")));
      for (const bubble of m.bubbles) {
        assert.equal(bubble.size, narrow ? "14px" : "16px");
        assert.equal(bubble.line, narrow ? "24px" : "26px");
      }
      assert.equal(m.ai, narrow ? "14px" : "16px");
      assert.equal(m.aiLine, narrow ? "24px" : "26px");
      assert.equal(m.placeholder, "16px");
    }
    if (process.env.MENTION_SCREENSHOTS_DIR && [561, 559].includes(viewport)) {
      mkdirSync(process.env.MENTION_SCREENSHOTS_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.MENTION_SCREENSHOTS_DIR, `${demo}-${stage}-${viewport}.png`) });
    }
  }
}

for (const demo of [true, false]) {
  test(`仅真实对话区小于560px的已发用户正文和三类标签缩小，输入不变（demo=${demo}）`, { timeout: 90000 }, async () => {
    await withPage(browser, app, async ({ page, mock }) => {
      if (!demo) {
        await startInRealMode(page);
        // 本用例只验三种已插入标签的响应式布局，真实授权未接入；准备已连接的模拟数据。
        await page.evaluate(()=>localStorage.setItem("bluecloud.connectors",JSON.stringify({connectedIds:["m365"],enabledIds:["m365"],errorIds:[]})));
        await page.reload({waitUntil:"domcontentloaded"});
      }
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await page.waitForSelector(CHAT_TEXTAREA);
      await page.click(CHAT_TEXTAREA);
      await pick(page, "技能", "知识库问答");
      await pick(page, "专家", "钉钉专家");
      await pick(page, "连接器", "M365");
      await checkWidths(page, demo, "input");

      // 窄版仍使用镜像的实际定位：点击连接器名称右半区，光标跨过整枚标签和补空格。
      const point = await page.$eval('[data-input-token="connector"]', element => {
        const rect = element.querySelector("[data-token-name]").getBoundingClientRect();
        return { x: rect.right - 1, y: rect.top + rect.height / 2, end: Number(element.dataset.tokenEnd) + 1 };
      });
      await page.mouse.click(point.x, point.y);
      await page.waitForFunction(end => document.querySelector("[data-chat-input-editor] textarea").selectionStart === end, {}, point.end);
      await page.waitForSelector("[data-input-caret]");
      await page.keyboard.type(" 独立测试");
      await page.keyboard.press("Enter");
      await waitForCalls(mock, 1);
      await page.waitForSelector(".user-message [data-message-token]");
      await page.waitForSelector(".acrt");
      await checkWidths(page, demo, "sent");
      assert.equal(mock.calls.length, 1);
    }, { isolated: true, skipSplash: true });
  });
}
