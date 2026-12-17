// 按系统切换「中等字重」的浏览器回归：
// Windows 伪装 UA → html[data-os="win"]、font-medium computed font-weight = 600；
// macOS 伪装 UA → 不设置 data-os、computed font-weight = 500。
// 复用 harness 的本地 Chrome + 生产构建 + mock 服务，不访问真实模型。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import puppeteer from "puppeteer-core";
import { createBrowserTimingRecorder } from "./support/browser-fixture.mjs";
import { BROWSER_ARGS, resolveChrome, startApp, withPage } from "./harness.mjs";

const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

let app;
let browser;
const timing = createBrowserTimingRecorder();

before(timing.before(async () => {
  app = await startApp();
  browser = await puppeteer.launch({
    executablePath: resolveChrome(),
    headless: "new",
    args: BROWSER_ARGS,
  });
}));

after(timing.after(async () => {
  await browser?.close();
  await app?.close();
}));

// setUserAgent 只改 UA 字符串，Chromium 的 navigator.userAgentData.platform
// 仍会是宿主机系统（本机 macOS），而产品逻辑优先读 platform。
// 这里在文档创建前清掉 userAgentData，让测试走「UA 回退」路径并真正模拟目标系统。
async function emulatePlatform(page, userAgent) {
  await page.setUserAgent(userAgent);
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "userAgentData", { value: undefined, configurable: true });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("textarea", { timeout: 10000 });
}

// 探针元素：确认 Tailwind 的 font-medium 工具类确实读 --font-weight-medium。
async function probe(page) {
  return page.evaluate(() => {
    const el = document.createElement("div");
    el.className = "font-medium";
    el.textContent = "probe";
    document.body.appendChild(el);
    const computed = getComputedStyle(el).fontWeight;
    el.remove();
    return {
      os: document.documentElement.dataset.os ?? null,
      weight: computed,
    };
  });
}

test("Windows UA：data-os=win，font-medium=600（亮色与深色）", async () => {
  await withPage(browser, app, async ({ page }) => {
    await emulatePlatform(page, WIN_UA);

    const light = await probe(page);
    assert.equal(light.os, "win", "Windows 应在 html 上打 data-os=win");
    assert.equal(light.weight, "600", "Windows 亮色下 font-medium 应为 600");

    // 深色模式下 .dark 在 html 上，验证 html[data-os="win"] 特异性更高
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    const dark = await probe(page);
    assert.equal(dark.os, "win", "深色模式下标记仍在");
    assert.equal(dark.weight, "600", "深色模式下 font-medium 仍应为 600");
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  });
});

test("macOS UA：不设置 data-os，font-medium=500", async () => {
  await withPage(browser, app, async ({ page }) => {
    await emulatePlatform(page, MAC_UA);

    const light = await probe(page);
    assert.equal(light.os, null, "macOS 不应设置 data-os");
    assert.equal(light.weight, "500", "macOS 亮色下 font-medium 应保持 500");

    await page.evaluate(() => document.documentElement.classList.add("dark"));
    const dark = await probe(page);
    assert.equal(dark.weight, "500", "macOS 深色下 font-medium 应保持 500");
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  });
});
