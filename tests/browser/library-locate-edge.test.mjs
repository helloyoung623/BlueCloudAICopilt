import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
// 真实历史数据快照：老数据用例直接注入这些落盘数据，不用待测构造器生成输入。
import {
  intermediateQuarterMessages,
  legacyQuarterMessages,
  withTypewriterFlags,
} from "../../src/app/components/library-locate.legacy-snapshots.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const LINKS_KEY = "bluecloud.demo.bluecloud.library.source-links.v1";

async function libraryStillVisible(page) {
  return page.evaluate(() => {
    const view = document.querySelector(".library-view");
    return Boolean(view && view.getClientRects().length > 0);
  });
}
const opts = { modelAutostart: false, skipSplash: true };

async function openLibrary(page) {
  const clicked = await page.evaluate(() => {
    const target = document.querySelector('[data-sidebar-nav-item="library"]');
    if (!(target instanceof HTMLElement)) return false;
    target.click();
    return true;
  });
  assert.equal(clicked, true, "侧栏应存在资料库入口");
  await page.waitForSelector(".library-view", { timeout: 8000 });
}

/** 打开某文件的行菜单并点「定位到消息位置」。 */
async function clickLocate(page, fileName) {
  const opened = await page.evaluate((name) => {
    const rows = [...document.querySelectorAll(".library-table tbody tr")];
    const row = rows.find(node => (node.textContent || "").includes(name));
    const button = row?.querySelector(".library-row-action");
    if (!button) return false;
    button.click();
    return true;
  }, fileName);
  assert.equal(opened, true, `资料库里找不到文件：${fileName}`);
  await page.waitForSelector('[role="menuitem"]', { timeout: 5000 });
  const picked = await page.evaluate(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')]
      .find(node => (node.textContent || "").trim() === "定位到消息位置");
    if (!item) return false;
    item.click();
    return true;
  });
  assert.equal(picked, true, "行菜单里找不到「定位到消息位置」");
}

/** 按来源文本找到演示任务，返回它的 id（找不到返回 null）。 */
async function taskIdBySource(page, source) {
  return page.evaluate(({ key, source }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    if (!id) return null;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    return conversations.some(item => item.id === id) ? id : null;
  }, { key: CONVERSATIONS_KEY, source });
}

/** 把某个来源任务的消息换成给定的真实历史快照，其余任务保持不动。 */
async function setTaskMessages(page, source, messages) {
  const id = await page.evaluate(({ key, source, messages }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    const task = conversations.find(item => item.id === id);
    if (!task) return null;
    task.messages = messages;
    localStorage.setItem(key, JSON.stringify(conversations));
    return id;
  }, { key: CONVERSATIONS_KEY, source, messages });
  assert.ok(id, `找不到来源任务：${source}`);
  return id;
}

/** 读取某个来源任务当前落盘的消息。 */
async function readTaskMessages(page, source) {
  return page.evaluate(({ key, source }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    return conversations.find(item => item.id === id)?.messages ?? null;
  }, { key: CONVERSATIONS_KEY, source });
}

/** 当前聊天区里真正带产物卡片的那条 AI 消息行（不是提到文件名的用户需求行）。 */
async function messageRowFor(page, fileName) {
  return page.evaluate((name) => {
    const rows = [...document.querySelectorAll("[data-message-index]")];
    const row = rows.find(node => (node.innerText || "").includes(name) && node.querySelector("[data-artifact-id]"));
    if (!row) return null;
    const card = row.querySelector("[data-artifact-id]");
    const rect = card.getBoundingClientRect();
    const animation = card.getAnimations()[0];
    const keyframes = animation?.effect?.getKeyframes?.() ?? [];
    const colors = keyframes.map(frame => frame.backgroundColor);
    return {
      index: Number(row.dataset.messageIndex),
      artifactId: card.dataset.artifactId ?? null,
      inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      animating: Boolean(animation),
      // 浅蓝 → 灰 → 浅蓝 → 灰：两次闪烁，只作用在卡片上
      blink: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color ?? "")).length >= 2
        && colors.some(color => /247, 247, 247|#f7f7f7/i.test(color ?? "")),
      rowAnimating: row.getAnimations().length > 0,
    };
  }, fileName);
}

test("定位等待期间切换会话/页面，不再滚动到目标消息", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });
    await page.evaluate(() => {
      // 只记录「定位高亮」特有的动画调用：文件卡片上的浅蓝闪烁，整行高亮不算。
      window.__locateAnimations = [];
      const nativeAnimate = Element.prototype.animate;
      Element.prototype.animate = function patchedAnimate(keyframes, options) {
        if (this.dataset?.artifactId && JSON.stringify(keyframes).includes("EBF4FF")) {
          window.__locateAnimations.push(this.dataset.artifactId);
        }
        return nativeAnimate.call(this, keyframes, options);
      };
      // 把定位等待的下一帧推迟，模拟「目标消息还没渲染出来」时用户已切走。
      const nativeRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => nativeRaf(() => window.setTimeout(callback, 400));
    });

    // 切会话：点定位后立刻切到另一任务，等待窗口内不应发生滚动。
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await page.evaluate(() => document.querySelector("[data-sidebar-pinned-task]")?.click());
    await sleep(700);
    assert.deepEqual(await page.evaluate(() => window.__locateAnimations), [], "切会话后不应滚动到目标消息");

    // 切页面：同理不应滚动。
    await openLibrary(page);
    await clickLocate(page, "合同.pdf");
    await page.evaluate(() => document.querySelector('[data-sidebar-nav-item="projects"]')?.click());
    await sleep(700);
    assert.deepEqual(await page.evaluate(() => window.__locateAnimations), [], "切页面后不应滚动到目标消息");
  }, opts);
});

test("真实模式：资料库默认为空，不混入演示示例文件", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    // 真实模式需要有效凭证，按正常入口解锁；只写 wb:demo-mode 会被读成演示模式。
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".demo-mode-bar button", { timeout: 10000 });
    await page.bringToFront();
    await page.mouse.move(720, 5);
    await page.waitForFunction(
      () => Math.abs((document.querySelector(".demo-mode-bar button")?.getBoundingClientRect().top ?? 99)) < 0.1,
      { timeout: 5000 },
    );
    await page.click(".demo-mode-bar button");
    await page.waitForSelector(".mpd-input", { timeout: 5000 });
    await page.click(".mpd-input");
    await page.keyboard.type("123456", { delay: 30 });
    await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") === "off", { timeout: 8000 });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]', { timeout: 10000 });

    await openLibrary(page);
    await waitForText(page, "暂无资料", 8000);
    assert.equal(await page.evaluate(() => document.querySelectorAll(".library-table tbody tr").length), 0,
      "真实模式资料库不应出现演示文件");
    assert.equal(await page.evaluate(() => localStorage.getItem("bluecloud.library.source-links.v1")), null,
      "真实模式不应写入来源关联（当前没有资料库真实数据源）");
  }, opts);
});

