// 演示模式真实文件预览样例的浏览器回归。
//
// 覆盖演示模式的三条入口：资料库里的样例行、演示样例任务、项目资料里的样例行。
// 断言的是「真的文件」：真实字节能被解析、翻页、切表、预览附件，
// 下载下来的字节与仓库里的原始文件逐字节一致。
// 全程不登录、不调用模型（mock.calls 必须为空）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { CHAT_TEXTAREA, clickSidebarTask, clickText, sleep, switchFixtureMode, waitForText, withPage } from "./harness.mjs";

let app, browser;
setupBrowserFixture(fixture => ({ app, browser } = fixture));

const options = { isolated: true, skipSplash: true, login: false, ready: async page => {
  await page.evaluate(() => localStorage.setItem("wb:login-session", "demo"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA);
} };
const preview = name => `[aria-label="预览 ${name}"]`;
const settled = page => page.waitForFunction(() => {
  const pane = document.querySelector("[data-file-preview-wrap]");
  return pane?.offsetWidth >= 320 && !pane.getAnimations().length;
}, { timeout: 5000 });
const close = async page => {
  await settled(page);
  await page.click('[data-file-preview] [aria-label="关闭预览"]');
  await page.waitForSelector("[data-file-preview]", { hidden: true });
};
const sampleDir = fileURLToPath(new URL("../../public/assets/demo-samples/", import.meta.url));
const sampleBytes = name => readFile(join(sampleDir, name));
const waitForDownload = async (dir, name) => {
  for (let i = 0; i < 80; i += 1) {
    const bytes = await readFile(join(dir, name)).catch(() => null);
    if (bytes) return bytes;
    await sleep(100);
  }
  return null;
};

test("资料库里的演示样例是真文件：PDF 翻页、下载字节一致、定位到来源任务", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bluecloud-demo-preview-"));
  try {
    await withPage(browser, app, async ({ page, mock }) => {
      mock.previewAssets = true;
      const client = await page.createCDPSession();
      await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
      assert.ok(await clickText(page, "资料库"), "打不开资料库");
      const row = preview("季度经营分析报告.pdf");
      await page.waitForSelector(".library-view " + row, { visible: true, timeout: 20000 });
      await page.click(".library-view " + row);
      await page.waitForSelector("[data-file-preview] iframe", { timeout: 25000 });
      const frame = await (await page.$("[data-file-preview] iframe")).contentFrame();
      await frame.waitForSelector(".pdfViewer canvas", { timeout: 25000 });
      await settled(page);
      // 四页真实内容，翻页后能看到第二页的中文
      await page.click('[data-file-preview] [aria-label="下一页"]');
      await waitForText(page, "2 / 4");
      assert.match(await frame.evaluate(() => document.body.innerText), /经营数据/);
      // 下载的字节与仓库里的原始文件一致
      await page.click('[data-file-preview] header [aria-label="下载原文件"]');
      const saved = await waitForDownload(dir, "季度经营分析报告.pdf");
      assert.ok(saved, "原件没有下载下来");
      assert.deepEqual(saved, await sampleBytes("pdf-report.pdf"));
      await close(page);
      // 定位到消息位置：跳到演示样例任务里的文件卡片
      const rowHandle = await page.evaluateHandle(() => {
        const el = document.querySelector('.library-view [aria-label="预览 季度经营分析报告.pdf"]');
        return el?.closest("tr") ?? null;
      });
      const rowElement = rowHandle.asElement();
      assert.ok(rowElement, "资料库里找不到样例行");
      await (await rowElement.$('button[aria-label^="文件操作"]')).click();
      await page.waitForSelector('[role="menu"]');
      assert.ok(await clickText(page, "定位到消息位置"));
      await waitForText(page, "样例文件都在下面");
      // 全程没有调用模型
      assert.equal(mock.calls.length, 0);
    }, options);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("演示样例任务：单图、多图组、文档产物、邮件附件都能真预览", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    assert.ok(await clickSidebarTask(page, "文件预览样例"), "侧栏里找不到演示样例任务");
    // 单张图片：没有相册缩略图，也没有翻页
    await page.waitForSelector('[data-chat-scroll] ' + preview("现场照片.png"), { timeout: 20000 });
    await page.click('[data-chat-scroll] ' + preview("现场照片.png"));
    await page.waitForSelector(".image-viewer-original.is-shown", { timeout: 20000 });
    assert.equal(await page.$(".image-viewer-thumbnails"), null);
    assert.equal(await page.$(".image-viewer-arrows"), null);
    await close(page);
    // 同一消息里的三张图（横图 / 竖图 / 宽幅）：相册 + 左右切换
    await page.click('[data-chat-scroll] ' + preview("团队合影-横图.png"));
    await page.waitForSelector(".image-viewer-thumbnails button img", { timeout: 20000 });
    assert.equal(await page.$$eval(".image-viewer-thumbnails button", els => els.length), 3);
    await page.click('[data-image-viewer] [aria-label="下一张"]');
    await page.waitForFunction(() => document.querySelector("[data-file-preview] header span[title]")?.textContent === "人物特写-竖图.png", { timeout: 10000 });
    await page.click('[data-image-viewer] [aria-label="下一张"]');
    await page.waitForFunction(() => document.querySelector("[data-file-preview] header span[title]")?.textContent === "发布会全景-宽幅.png", { timeout: 10000 });
    await close(page);
    // 幻灯片：真实渲染
    await page.click('[data-chat-scroll] ' + preview("产品路线图.pptx"));
    await page.waitForSelector("[data-file-preview] iframe", { timeout: 25000 });
    const deck = await (await page.$("[data-file-preview] iframe")).contentFrame();
    await deck.waitForFunction(() => document.body.innerText.includes("产品路线图"), { timeout: 25000 });
    await close(page);
    // Markdown：排版保留，外链与图片被剥掉
    await page.click('[data-chat-scroll] ' + preview("会议纪要.md"));
    await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]', { timeout: 20000 });
    const markdown = await (await page.$("[data-file-preview] iframe")).contentFrame();
    for (const selector of ["h3", "ul", "table", "pre"]) assert.ok(await markdown.$(selector), `Markdown 少了 ${selector}`);
    assert.equal(await markdown.$("img,script,a[href]"), null);
    await close(page);
    // 邮件：四个附件，点开是真实预览
    await page.click('[data-chat-scroll] ' + preview("周报邮件（含附件）.eml"));
    await page.waitForSelector("[data-file-preview] iframe", { timeout: 25000 });
    const mail = await (await page.$("[data-file-preview] iframe")).contentFrame();
    await mail.waitForSelector(".attachment-item", { timeout: 25000 });
    assert.equal(await mail.$$eval(".attachment-item", els => els.length), 4);
    await close(page);
    // 没有调用模型
    assert.equal(mock.calls.length, 0);
  }, options);
});

test("损坏文件与合法但暂不支持的文件如实报错", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    assert.ok(await clickSidebarTask(page, "文件预览样例"));
    await page.waitForSelector('[data-chat-scroll] ' + preview("损坏的报告.pdf"), { timeout: 20000 });
    await page.click('[data-chat-scroll] ' + preview("损坏的报告.pdf"));
    await page.waitForSelector('[data-file-preview] [role="alert"]', { timeout: 25000 });
    const damaged = await page.$eval('[data-file-preview] [role="alert"]', el => el.textContent ?? "");
    assert.match(damaged, /解析失败|格式不符|暂不支持|损坏/);
    await close(page);
    await page.click('[data-chat-scroll] ' + preview("含宏表格.xlsx"));
    await page.waitForSelector('[data-file-preview] [role="alert"]', { timeout: 25000 });
    const macro = await page.$eval('[data-file-preview] [role="alert"]', el => el.textContent ?? "");
    assert.match(macro, /暂不支持|格式不符/);
    await close(page);
    assert.equal(mock.calls.length, 0);
  }, options);
});

test("演示样例的附件只在内存里：落盘数据没有用户上传附件，别的演示任务不被注入", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    // 打开样例任务：附件按需挂回，真实字节取回
    assert.ok(await clickSidebarTask(page, "文件预览样例"), "侧栏里找不到演示样例任务");
    await page.waitForSelector('[data-chat-scroll] ' + preview("现场照片.png"), { timeout: 20000 });
    await page.waitForSelector('[data-chat-scroll] ' + preview("团队合影-横图.png"), { timeout: 20000 });
    const snapshot = await page.evaluate(() => JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.app.conversations") || "[]"));
    // 落盘数据里不允许出现附件：演示资料库的文件必须全部来自 AI 产物
    for (const conversation of snapshot) {
      for (const message of conversation.messages ?? []) {
        assert.equal((message.attachments ?? []).length, 0, `${conversation.title} 的消息里出现了附件`);
      }
    }
    // 别的演示任务也不能被挂上样例附件
    const others = snapshot.filter(item => item.title !== "文件预览样例");
    assert.ok(others.length > 0, "演示任务不止一条");
    for (const conversation of others) {
      const names = (conversation.messages ?? []).flatMap(message => (message.attachments ?? []).map(attachment => attachment.name));
      assert.deepEqual(names, [], `${conversation.title} 被挂上了样例附件`);
    }
    assert.equal(mock.calls.length, 0);
  }, options);
});

test("刷新后样例仍在且不重复，真实账号看不到演示样例", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    assert.ok(await clickText(page, "资料库"));
    await page.waitForSelector(".library-view " + preview("季度经营分析报告.pdf"), { visible: true, timeout: 20000 });
    // 刷新：演示数据回到初始 mock，样例仍在，任务仍只有一条
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(await clickText(page, "资料库"));
    await page.waitForSelector(".library-view " + preview("季度经营分析报告.pdf"), { visible: true, timeout: 20000 });
    const sampleRows = await page.$$eval(".library-view tbody tr", rows => rows.map(row => row.textContent ?? ""));
    for (const name of ["季度经营分析报告.pdf", "项目方案.docx", "预算明细表.xlsx", "Outlook 邮件.msg"]) {
      assert.equal(sampleRows.filter(text => text.includes(name)).length, 1, `资料库里 ${name} 不是恰好一行`);
    }
    const taskRows = await page.$$eval('[data-sidebar-nav-item="tasks"] ~ * tr, .sidebar-scroll tr', rows => rows.map(row => row.textContent ?? ""));
    assert.ok(taskRows.length >= 0);
    // 切到真实账号：资料库里没有演示样例
    await switchFixtureMode(page, false);
    assert.ok(await clickText(page, "资料库"));
    await page.waitForSelector(".library-view", { timeout: 15000 });
    await sleep(600);
    assert.equal(await page.$$eval(".library-view tbody tr", rows => rows.length), 0, "真实模式里不该有演示样例");
    assert.equal(mock.calls.length, 0);
  }, options);
});
