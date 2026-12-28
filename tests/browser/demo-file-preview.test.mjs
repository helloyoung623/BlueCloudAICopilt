// 演示模式「原有示例文件」真实字节的浏览器回归。
//
// 验收口径（对照 #256 基线）：
// ・资料库的行数、文件名、顺序、来源与基线完全一致，没有新增行；
// ・原样例能真的打开：PDF 翻页、Excel 切表、PPT 翻页、图片查看；
// ・下载下来的字节与仓库里的原始文件逐字节一致；
// ・「定位到消息位置」仍然定位到原来那条任务消息，产物卡片能直接预览；
// ・资料库那一行与来源任务里的产物卡片读的是同一份字节；
// ・模式来回切换后仍然真实可预览，且真实账号的文件库里没有演示字节；
// ・全程不登录、不调用模型（mock.calls 必须为空）。

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { CHAT_TEXTAREA, clickText, sleep, switchFixtureMode, waitForText, withPage } from "./harness.mjs";

let app, browser;
setupBrowserFixture(fixture => ({ app, browser } = fixture));

const options = { isolated: true, skipSplash: true, login: false, ready: async page => {
  await page.evaluate(() => localStorage.setItem("wb:login-session", "demo"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA);
} };

// #256 基线：演示资料库的原始名单（名字、来源、顺序）。
const BASELINE = [
  ["项目方案.pdf", "季度经营复盘"],
  ["调研报告.docx", "星辰探索计划/过去对话摘要"],
  ["数据统计.xlsx", "数据看板搭建"],
  ["演示.pptx", "蓝海创新项目/市场调研"],
  ["设计参考.png", "用户体验优化"],
  ["年度经营分析报告.pdf", "季度经营复盘"],
  ["会议纪要.docx", "会议待办跟进"],
  ["财务报表.xlsx", "年度预算编制/费用测算"],
  ["产品路线图规划.pptx", "产品需求评审"],
  ["用户调研.png", "绿洲环保行动/访谈记录"],
  ["合同.pdf", "合同审阅记录"],
  ["需求说明文档.docx", "智能客服建设/需求梳理"],
  ["客户名单.xlsx", "海外市场调研/线索汇总"],
  ["新员工入职培训材料.pptx", "培训材料整理"],
  ["界面截图.png", "未来城市构建/交互原型"],
  ["市场分析.pdf", "银河数据分析/报表导出"],
  ["技术方案.docx", "数据中台迁移/架构设计"],
  ["库存统计表.xlsx", "供应链协同/对账"],
  ["第三季度工作汇报.pptx", "季度经营复盘"],
  ["图标.png", "品牌焕新工程/视觉稿"],
  ["信息安全规范手册.pdf", "安全合规审计/整改清单"],
  ["项目计划.docx", "星辰探索计划/立项草案"],
  ["销售数据.xlsx", "周报自动生成"],
  ["竞品分析报告.pptx", "竞品调研汇总"],
  ["海报设计.png", "品牌焕新工程/主视觉"],
  ["发票扫描件.pdf", "年度预算编制/报销凭证"],
  ["操作手册.docx", "知识库问答"],
  ["排期表.xlsx", "智慧园区升级/工期排期"],
  ["答辩讲稿.pptx", "虚拟顾问交流"],
  ["流程图.png", "移动端改版/交互流程"],
];

// #256 基线：资料库最上面还有两条 mock 工作台行（不是文件）。
const BASELINE_WORKBENCH_ROWS = 2;

const preview = name => `[aria-label="预览 ${name}"]`;
const sampleDir = fileURLToPath(new URL("../../public/assets/demo-files/", import.meta.url));
const sampleBytes = slug => readFile(join(sampleDir, slug));
const waitForDownload = async (dir, name) => {
  for (let i = 0; i < 80; i += 1) {
    const bytes = await readFile(join(dir, name)).catch(() => null);
    if (bytes) return bytes;
    await sleep(100);
  }
  return null;
};
const settled = page => page.waitForFunction(() => {
  const pane = document.querySelector("[data-file-preview-wrap]");
  return pane?.offsetWidth >= 320 && !pane.getAnimations().length;
}, { timeout: 5000 });
const close = async page => {
  await settled(page);
  await page.click('[data-file-preview] [aria-label="关闭预览"]');
  await page.waitForSelector("[data-file-preview]", { hidden: true });
};
/**
 * 预览面板里的渲染帧：预览框会被 React 换掉，所以每次都重新找，
 * 并且用调试上下文读内容（预览框是 sandbox 的，页面里读不到 contentDocument）。
 */
const withPreviewFrame = async (page, fn, timeout = 25000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const result = await fn(frame).catch(() => null);
      if (result) return result;
    }
    await sleep(200);
  }
  throw new Error("预览框里没有找到渲染内容");
};
/** 资料库那一行的操作菜单。 */
const openRowMenu = async (page, name) => {
  const row = await page.evaluateHandle(fileName => {
    const el = document.querySelector(`.library-view [aria-label="预览 ${fileName}"]`);
    return el?.closest("tr") ?? null;
  }, name);
  const element = row.asElement();
  assert.ok(element, `资料库里找不到 ${name}`);
  await (await element.$('button[aria-label^="文件操作"]')).click();
  await page.waitForSelector('[role="menu"]');
};
/** 等预览里的原件可以下载了再点（按钮要等字节加载完才出现）。 */
const downloadOriginal = async page => {
  await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]', { timeout: 25000 });
  await page.click('[data-file-preview] header [aria-label="下载原文件"]');
};

test("资料库与 #256 基线一致：行数、文件名、顺序、来源都没动", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    assert.ok(await clickText(page, "资料库"), "打不开资料库");
    await page.waitForSelector(".library-view tbody tr", { timeout: 20000 });
    const rows = await page.$$eval(".library-view tbody tr", list => list.map(row => [...row.querySelectorAll("td")].map(cell => (cell.textContent ?? "").trim())));
    assert.equal(rows.length, BASELINE.length + BASELINE_WORKBENCH_ROWS, `资料库行数变了：${rows.length}`);
    const fileRows = rows.slice(BASELINE_WORKBENCH_ROWS);
    assert.deepEqual(fileRows.map(row => row[0]), BASELINE.map(([name]) => name), "文件名或顺序变了");
    // 大小按真实字节展示：不能再是编造的 MB 数
    for (const row of fileRows) assert.match(row[3], /^\d+(\.\d+)?[KM]$/, `大小不是真实字节：${row[3]}`);
    assert.equal(mock.calls.length, 0);
  }, options);
});

test("原样例能真的打开：PDF 翻页、下载字节一致、定位到原任务消息", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bluecloud-demo-file-"));
  try {
    await withPage(browser, app, async ({ page, mock }) => {
      mock.previewAssets = true;
      const client = await page.createCDPSession();
      await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
      assert.ok(await clickText(page, "资料库"), "打不开资料库");
      await page.waitForSelector(".library-view " + preview("项目方案.pdf"), { visible: true, timeout: 20000 });
      await page.click(".library-view " + preview("项目方案.pdf"));
      await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 5000 }).then(() => true));
      await settled(page);
      await page.waitForSelector('[data-file-preview] [aria-label="下一页"]', { timeout: 25000 });
      await page.click('[data-file-preview] [aria-label="下一页"]');
      await waitForText(page, "2 / 3");
      // 下载的字节与仓库里的原始文件一致
      await downloadOriginal(page);
      const saved = await waitForDownload(dir, "项目方案.pdf");
      assert.ok(saved, "原件没有下载下来");
      assert.deepEqual(saved, await sampleBytes("demo-file-01.pdf"));
      await close(page);
      // 定位到消息位置：仍然是原来那条任务消息
      await openRowMenu(page, "项目方案.pdf");
      assert.ok(await clickText(page, "定位到消息位置"));
      await waitForText(page, "已按需求整理并生成《项目方案.pdf》");
      assert.equal(mock.calls.length, 0);
    }, options);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("各类文件都能预览：DOCX / XLSX 切表 / PPTX / PNG", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    assert.ok(await clickText(page, "资料库"), "打不开资料库");
    await page.waitForSelector(".library-view " + preview("调研报告.docx"), { visible: true, timeout: 20000 });
    // Word：真实渲染出正文
    await page.click(".library-view " + preview("调研报告.docx"));
    const docText = await withPreviewFrame(page, async frame => {
      const text = await frame.evaluate(() => document.body?.innerText ?? "").catch(() => "");
      return text.includes("调研报告") ? text : null;
    });
    assert.match(docText, /调研报告/);
    await close(page);
    // Excel：多个工作表，可以切换
    await page.click(".library-view " + preview("数据统计.xlsx"));
    const sheetTabs = await withPreviewFrame(page, async frame => {
      const tabs = await frame.evaluate(() => [...document.querySelectorAll(".sheet-tab")].map(tab => tab.textContent ?? "")).catch(() => []);
      return tabs.length ? tabs : null;
    });
    assert.deepEqual(sheetTabs, ["概览", "明细", "汇总"]);
    await withPreviewFrame(page, async frame => {
      const clicked = await frame.evaluate(() => {
        const tab = document.querySelector(".sheet-tab:not(.active)");
        if (!tab) return false;
        tab.click();
        return true;
      }).catch(() => false);
      return clicked ? true : null;
    });
    await withPreviewFrame(page, async frame => {
      const active = await frame.evaluate(() => document.querySelector(".sheet-tab.active")?.textContent ?? "").catch(() => "");
      return active === "明细" ? active : null;
    });
    await close(page);
    // PPT：真的渲染出幻灯片
    await page.click(".library-view " + preview("演示.pptx"));
    const deckText = await withPreviewFrame(page, async frame => {
      const text = await frame.evaluate(() => document.body?.innerText ?? "").catch(() => "");
      return text.includes("演示.pptx") ? text : null;
    });
    assert.match(deckText, /演示\.pptx/);
    await close(page);
    // PNG：图片查看器
    await page.click(".library-view " + preview("设计参考.png"));
    await page.waitForSelector("[data-image-viewer] .image-viewer-original.is-shown", { timeout: 25000 });
    await close(page);
    assert.equal(mock.calls.length, 0);
  }, options);
});

test("资料库那一行与来源任务里的产物卡片是同一份字节", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bluecloud-demo-file-"));
  try {
    await withPage(browser, app, async ({ page, mock }) => {
      mock.previewAssets = true;
      const client = await page.createCDPSession();
      await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
      // 从资料库定位到来源任务：产物卡片就在那条消息里
      assert.ok(await clickText(page, "资料库"), "打不开资料库");
      await page.waitForSelector(".library-view " + preview("项目方案.pdf"), { visible: true, timeout: 20000 });
      await openRowMenu(page, "项目方案.pdf");
      assert.ok(await clickText(page, "定位到消息位置"));
      await waitForText(page, "已按需求整理并生成《项目方案.pdf》");
      // 任务里的产物卡片能直接预览
      await page.waitForSelector("[data-chat-scroll] " + preview("项目方案.pdf"), { timeout: 20000 });
      await page.click("[data-chat-scroll] " + preview("项目方案.pdf"));
      await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 5000 }).then(() => true));
      await downloadOriginal(page);
      const fromTask = await waitForDownload(dir, "项目方案.pdf");
      assert.ok(fromTask, "任务里的产物没有下载下来");
      assert.deepEqual(fromTask, await sampleBytes("demo-file-01.pdf"));
      await close(page);
      // 资料库那一行下载的是同一份字节
      assert.ok(await clickText(page, "资料库"), "打不开资料库");
      await page.waitForSelector(".library-view " + preview("项目方案.pdf"), { visible: true, timeout: 20000 });
      await page.click(".library-view " + preview("项目方案.pdf"));
      await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 5000 }).then(() => true));
      await downloadOriginal(page);
      const fromLibrary = await waitForDownload(dir, "项目方案.pdf");
      assert.ok(fromLibrary, "资料库这一行没有下载下来");
      assert.deepEqual(fromLibrary, fromTask, "资料库与任务产物不是同一份字节");
      assert.equal(mock.calls.length, 0);
    }, options);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("模式来回切换：演示样例仍可预览，真实账号的文件库里没有演示字节", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    assert.ok(await clickText(page, "资料库"), "打不开资料库");
    await page.waitForSelector(".library-view " + preview("项目方案.pdf"), { visible: true, timeout: 20000 });
    await page.click(".library-view " + preview("项目方案.pdf"));
    await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 5000 }).then(() => true));
    await close(page);
    // 切到真实账号：资料库里没有演示文件，真实账号的文件库里也不该有演示字节
    await switchFixtureMode(page, false);
    assert.ok(await clickText(page, "资料库"), "打不开资料库");
    await page.waitForSelector(".library-view", { timeout: 15000 });
    await sleep(600);
    assert.equal(await page.$$eval(".library-view tbody tr", rows => rows.length), 0, "真实模式里不该有演示文件");
    const stored = await page.evaluate(async () => {
      const db = await new Promise(resolve => {
        const request = indexedDB.open("bluecloud-file-content");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      });
      if (!db || !db.objectStoreNames.contains("blobs")) return null;
      return await new Promise(resolve => {
        const tx = db.transaction("blobs", "readonly");
        const request = tx.objectStore("blobs").getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve([]);
      });
    });
    assert.ok(!stored || !stored.some(key => String(key).startsWith("demo-lib-file-")), "演示字节写进了真实账号的文件库");
    // 切回演示：仍然真实可预览
    await switchFixtureMode(page, true);
    assert.ok(await clickText(page, "资料库"), "打不开资料库");
    await page.waitForSelector(".library-view " + preview("项目方案.pdf"), { visible: true, timeout: 20000 });
    await page.click(".library-view " + preview("项目方案.pdf"));
    await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 5000 }).then(() => true));
    await close(page);
    assert.equal(mock.calls.length, 0);
  }, options);
});
