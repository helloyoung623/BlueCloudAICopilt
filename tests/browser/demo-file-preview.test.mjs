// 演示模式「原有示例文件」真实字节的浏览器回归。
//
// 验收口径（对照 #256 基线）：
// ・资料库的行数、文件名、顺序、来源与基线完全一致，没有新增行；
// ・原样例能真的打开：PDF 翻页、Excel 切表、PPT 渲染、图片查看；
// ・下载下来的字节与仓库里的原始文件逐字节一致；
// ・「定位到消息位置」仍然定位到原来那条任务消息，产物卡片能直接预览；
// ・资料库那一行与来源任务里的产物卡片读的是同一份字节；
// ・模式来回切换后仍然真实可预览；切走时还在路上的（迟到的）演示请求不会写进真实账号的文件库；
// ・全程不登录、不调用模型（mock.calls 必须为空）。
//
// 用例按「一个页面尽量覆盖多件事」组织：每新建一个页面都要付一次应用启动 + 资料库渲染的成本，
// 而分片预算是按测试本身耗时算的（95 秒 / 分片），所以共享同一份资料库页面的断言合并到一条用例里。

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { clickText, sleep, switchFixtureMode, waitForText, withPage } from "./harness.mjs";

let app, browser;
setupBrowserFixture(fixture => ({ app, browser } = fixture));

// 演示会话由夹具在页面脚本运行前预置（wb:login-session=demo），不再额外刷新一次页面。
const options = { isolated: true, skipSplash: true };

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

// 经确认后追加的两行（接在原名单末尾）：EML 与真正的 Outlook MSG。
// 原 30 行的文件名与顺序一个都不动。
const APPENDED = [
  ["合同审阅邮件.eml", "合同审阅记录"],
  ["合同审阅来函.msg", "合同审阅记录"],
];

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
 * 预览面板里的渲染帧：预览框会被 React 换掉，所以每次都重新取它的 frame；
 * 并且用调试上下文读内容（预览框是 sandbox 的，页面里读不到 contentDocument）。
 */
const withPreviewFrame = async (page, fn, timeout = 25000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const handle = await page.$("[data-file-preview] iframe");
    const frame = await handle?.contentFrame();
    if (frame) {
      const result = await fn(frame).catch(() => null);
      if (result) return result;
    }
    await sleep(100);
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
/** 打开资料库并等列表渲染出来（真实账号里资料库是空的，只等容器）。 */
const openLibrary = async (page, { empty = false } = {}) => {
  assert.ok(await clickText(page, "资料库"), "打不开资料库");
  await page.waitForSelector(empty ? ".library-view" : ".library-view tbody tr", { timeout: 20000 });
};
/** 真实账号的浏览器文件库里不能出现演示字节。 */
const realStoreKeys = page => page.evaluate(async () => {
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

test("资料库与 #256 基线一致，原样例能真的打开，各类格式能预览，资料库与任务产物是同一份字节", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bluecloud-demo-file-"));
  try {
    await withPage(browser, app, async ({ page, mock }) => {
      mock.previewAssets = true;
      const client = await page.createCDPSession();
      await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
      // 1) 资料库与 #256 基线逐项一致：行数、文件名、顺序、大小都是真实字节
      await openLibrary(page);
      const rows = await page.$$eval(".library-view tbody tr", list => list.map(row => [...row.querySelectorAll("td")].map(cell => (cell.textContent ?? "").trim())));
      assert.equal(rows.length, BASELINE.length + APPENDED.length + BASELINE_WORKBENCH_ROWS, `资料库行数变了：${rows.length}`);
      const fileRows = rows.slice(BASELINE_WORKBENCH_ROWS);
      // 原 30 行逐项不变（文件名、顺序），追加的两行接在末尾。
      assert.deepEqual(fileRows.slice(0, BASELINE.length).map(row => row[0]), BASELINE.map(([name]) => name), "文件名或顺序变了");
      assert.deepEqual(fileRows.slice(BASELINE.length).map(row => [row[0], row[1]]), APPENDED, "追加的两行不是确认过的 EML / MSG");
      for (const row of fileRows) assert.match(row[3], /^\d+(\.\d+)?[KM]$/, `大小不是真实字节：${row[3]}`);
      // 2) 打开原样例：真的渲染出 PDF 并能翻页
      await page.click(".library-view " + preview("项目方案.pdf"));
      await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 8000 }).then(() => true));
      await settled(page);
      await page.waitForSelector('[data-file-preview] [aria-label="下一页"]', { timeout: 25000 });
      await page.click('[data-file-preview] [aria-label="下一页"]');
      await waitForText(page, "2 / 3");
      // 3) 下载的字节与仓库里的原始文件一致
      await downloadOriginal(page);
      const fromLibrary = await waitForDownload(dir, "项目方案.pdf");
      assert.ok(fromLibrary, "原件没有下载下来");
      assert.deepEqual(fromLibrary, await sampleBytes("demo-file-01.pdf"));
      await close(page);
      // 4) 定位到消息位置：仍然是原来那条任务消息，产物卡片能直接预览
      await openRowMenu(page, "项目方案.pdf");
      assert.ok(await clickText(page, "定位到消息位置"));
      await waitForText(page, "已按需求整理并生成《项目方案.pdf》");
      await page.waitForSelector("[data-chat-scroll] " + preview("项目方案.pdf"), { timeout: 20000 });
      await page.click("[data-chat-scroll] " + preview("项目方案.pdf"));
      await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 8000 }).then(() => true));
      await downloadOriginal(page);
      const fromTask = await waitForDownload(dir, "项目方案.pdf");
      assert.ok(fromTask, "任务里的产物没有下载下来");
      assert.deepEqual(fromTask, fromLibrary, "资料库与任务产物不是同一份字节");
      await close(page);
      // 5) 各类文件都能预览：Word 正文 / Excel 切表 / PPT 渲染 / 图片查看器
      await openLibrary(page);
      await page.click(".library-view " + preview("调研报告.docx"));
      const docText = await withPreviewFrame(page, async frame => {
        const text = await frame.evaluate(() => document.body?.innerText ?? "").catch(() => "");
        return text.includes("调研报告") ? text : null;
      });
      assert.match(docText, /调研报告/);
      await close(page);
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
      await page.click(".library-view " + preview("演示.pptx"));
      const deckText = await withPreviewFrame(page, async frame => {
        const text = await frame.evaluate(() => document.body?.innerText ?? "").catch(() => "");
        return text.includes("演示.pptx") ? text : null;
      });
      assert.match(deckText, /演示\.pptx/);
      await close(page);
      await page.click(".library-view " + preview("设计参考.png"));
      await page.waitForSelector("[data-image-viewer] .image-viewer-original.is-shown", { timeout: 25000 });
      await close(page);
      // 6) 邮件：EML 正文 + 两个真实附件；Outlook MSG 正文 + 附件
      const mailView = async (name, subject, body, attachments) => {
        await page.click(".library-view " + preview(name));
        const info = await withPreviewFrame(page, async frame => {
          const header = await frame.evaluate(() => document.querySelector(".email-header h2")?.textContent ?? "").catch(() => "");
          if (!header) return null;
          const texts = [
            await frame.evaluate(() => document.body?.innerText ?? "").catch(() => ""),
            ...await Promise.all(frame.childFrames().map(child => child.evaluate(() => document.body?.innerText ?? "").catch(() => ""))),
          ];
          const items = await frame.evaluate(() => document.querySelectorAll(".attachment-item").length).catch(() => 0);
          return { header, body: texts.join(" "), attachments: items };
        });
        assert.ok(info, `${name} 没有渲染出邮件`);
        assert.ok(info.header.includes(subject), `${name} 的主题不对：${info.header}`);
        assert.ok(info.body.includes(body), `${name} 的正文不对`);
        assert.equal(info.attachments, attachments, `${name} 的附件数量不对`);
        await close(page);
      };
      await mailView("合同审阅邮件.eml", "Synthetic mail with two attachments", "Two actual attachments.", 2);
      await mailView("合同审阅来函.msg", "Synthetic MSG preview", "Synthetic MSG body.", 1);
      // 7) 追加的行同样能定位到来源任务消息
      await openRowMenu(page, "合同审阅邮件.eml");
      assert.ok(await clickText(page, "定位到消息位置"));
      await waitForText(page, "已按需求整理并生成《合同审阅邮件.eml》");
      assert.equal(mock.calls.length, 0);
    }, options);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("模式来回切换与慢请求迟到：演示样例仍可预览，真实账号的文件库里没有演示字节", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    // 给本地请求加 1.2 秒延迟：演示文件的请求会在切模式之后才落地（迟到的请求）。
    const client = await page.createCDPSession();
    await client.send("Network.enable");
    const throttle = latency => client.send("Network.emulateNetworkConditions", {
      offline: false, latency, downloadThroughput: -1, uploadThroughput: -1,
    });
    // 观察演示文件的请求确实已经发出去了
    let assetRequested;
    const assetSeen = new Promise(resolve => { assetRequested = resolve; });
    page.on("request", request => {
      if (request.url().includes("/assets/demo-files/")) assetRequested();
    });
    await openLibrary(page);
    // 只给接下来这个请求加延迟：应用启动与真实模式的数据请求都不受影响
    await throttle(1000);
    await page.click(".library-view " + preview("项目方案.pdf"));
    await assetSeen;
    // 请求还在路上时切到真实账号
    await switchFixtureMode(page, false);
    await sleep(1000);
    await throttle(0);
    // 迟到的响应不能写进真实账号的文件库
    const stored = await realStoreKeys(page);
    assert.ok(!stored || !stored.some(key => String(key).startsWith("demo-lib-file-")), "演示字节写进了真实账号的文件库");
    // 真实模式里资料库没有演示文件
    await openLibrary(page, { empty: true });
    await page.waitForFunction(() => document.querySelectorAll(".library-view tbody tr").length === 0, { timeout: 15000 });
    // 切回演示：仍然真实可预览（重新取字节，不依赖真实账号的任何数据）
    await switchFixtureMode(page, true);
    await openLibrary(page);
    await page.click(".library-view " + preview("项目方案.pdf"));
    await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 8000 }).then(() => true));
    await close(page);
    assert.equal(mock.calls.length, 0);
  }, options);
});

// Existing #256 browsers have the original 30 real-shaped source records,
// including old display-only sizes. Adding the two new emails must append to
// the original contract task without replacing any of its earlier messages.
test("旧演示会话补邮件锚点，旧文件显示真实大小，加载只显示动效", async () => {
  const { exampleFileSeeds, libraryFileId } = await import("../../src/app/components/library-example-seeds.ts");
  const { buildDemoLibrarySources } = await import("../../src/app/components/library-locate.ts");
  const base = buildDemoLibrarySources(exampleFileSeeds.slice(0,30).map(([name,source,,size])=>({id:libraryFileId(name),name,source,size})));
  await withPage(browser, app, async ({page,mock})=>{
    mock.previewAssets=true;
    await page.evaluate(seed=>{
      const key="bluecloud.demo.bluecloud.app.conversations";
      const list=JSON.parse(localStorage.getItem(key));
      const ids=new Set(seed.conversations.map(x=>x.id));
      const old=seed.conversations.map(x=>({id:x.id,title:x.title,messages:x.messages,createdAt:Date.now()}));
      localStorage.setItem(key,JSON.stringify([...list.filter(m=>!ids.has(m.id)),...old]));
      localStorage.setItem("bluecloud.demo.bluecloud.library.source-links.v1",JSON.stringify(seed.links));
      localStorage.removeItem("bluecloud.demo.bluecloud.demoMailSourceSeededV1");
    },base);
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('textarea[placeholder="描述任务"]');
    const actual=await page.evaluate(()=>{
      const links=JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1"));
      const conversations=JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.app.conversations"));
      return {links,task:conversations.find(c=>c.id===links["example-file:合同.pdf"].conversationId)};
    });
    for(const [id,link] of Object.entries(base.links))assert.deepEqual(actual.links[id],link);
    const oldTask=base.conversations.find(c=>c.id===actual.task.id);
    assert.deepEqual(actual.task.messages.slice(0,oldTask.messages.length),oldTask.messages);
    for(const name of ["合同审阅邮件.eml","合同审阅来函.msg"]){
      const link=actual.links[libraryFileId(name)];
      assert.equal(link.conversationId,actual.task.id);
      assert.equal(actual.task.messages[link.messageIndex].artifacts[0].name,name);
    }
    await openLibrary(page);
    const size = await page.$eval('.library-view [aria-label="预览 合同.pdf"]',el=>el.closest("tr").querySelector(".library-col-size").textContent.trim());
    const client=await page.createCDPSession();
    await client.send("Network.enable");
    await client.send("Network.emulateNetworkConditions",{offline:false,latency:1200,downloadThroughput:-1,uploadThroughput:-1});
    await page.click(".library-view "+preview("合同.pdf"));
    await page.waitForSelector('[data-testid="preview-loading"]');
    assert.equal(await page.$eval('[data-testid="preview-loading"]',el=>el.textContent.trim()),"");
    assert.equal(await page.$eval('[data-testid="preview-loading"] .preview-loading-spinner',el=>getComputedStyle(el).backgroundColor),"rgba(24, 24, 24, 0.6)");
    assert.match(await page.$eval('[data-testid="preview-loading"] .preview-loading-spinner',el=>getComputedStyle(el).maskImage),/attachment-loading\.svg/);
    await client.send("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    await page.waitForSelector('[data-testid="preview-loading"]',{hidden:true,timeout:25000});
    await close(page);
    await openRowMenu(page,"合同审阅邮件.eml");
    assert.ok(await clickText(page,"定位到消息位置"));
    await waitForText(page,"已按需求整理并生成《合同审阅邮件.eml》");
    const originalCard=await page.$('[data-artifact-id="demo-lib-file-example-file:合同.pdf"]');
    assert.ok(originalCard);
    assert.match(await originalCard.evaluate(el=>el.textContent),new RegExp(size));
    assert.doesNotMatch(await originalCard.evaluate(el=>el.textContent),/1\.6MB/);
    const msgCard=await page.$('[data-artifact-id="demo-lib-file-example-file:合同审阅来函.msg"]');
    assert.ok(msgCard);
    assert.match(await msgCard.evaluate(el=>el.textContent),/MSG ·/);
    assert.equal(await msgCard.$eval('img',el=>el.getAttribute("src")),"/assets/attachment-email.svg");
    await msgCard.hover();
    const hoverVisible=()=>msgCard.$eval('button[aria-label="下载"]',el=>!!el.getClientRects().length);
    assert.equal(await hoverVisible(),true);
    await msgCard.click();
    await page.waitForSelector("[data-file-preview]");
    await page.mouse.move(20,20);
    await page.waitForFunction(()=>!document.querySelector('[data-artifact-id="demo-lib-file-example-file:合同审阅来函.msg"] button[aria-label="下载"]')?.getClientRects().length);
    assert.equal(await hoverVisible(),false);
    await close(page);
    assert.equal(mock.calls.length,0);
  },{...options,isolated:true});
});

test("冷预览按需并行、单格式悬停可中止、暖开复用且不读取私有内容", { timeout: 30000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.previewAssets = true;
    const renderer = /\/assets\/preview-renderer-(pdf|docx|pptx|xlsx|email|image)-[^/]+\.js$/;
    assert.deepEqual(await page.evaluate(() => performance.getEntriesByType("resource").filter(r => /\/assets\/preview-renderer-/.test(r.name)).map(r => r.name)), []);
    await openLibrary(page);
    await page.mouse.move(10, 10);
    const requests = [], failed = [];
    page.on("request", request => requests.push(request.url()));
    page.on("requestfailed", request => failed.push(request.url()));
    const pdfSelector = ".library-view " + preview("项目方案.pdf");
    const sheetSelector = ".library-view " + preview("数据统计.xlsx");
    await page.hover(pdfSelector);
    await page.mouse.move(10, 10);
    await new Promise(resolve => setTimeout(resolve, 240));
    assert.equal(requests.filter(url => renderer.test(url)).length, 0);
    const client = await page.createCDPSession();
    await client.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: 2000000, uploadThroughput: 500000 });
    const preheat = page.waitForRequest(request => /\/preview-renderer-pdf-/.test(request.url()));
    await page.hover(pdfSelector);
    await preheat;
    assert.equal(requests.filter(url => /\/assets\/demo-files\//.test(url)).length, 0, "悬停不读取文件内容");
    await page.mouse.move(10, 10);
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.ok(failed.some(url => /\/preview-renderer-pdf-/.test(url)), "离开后正在加载的错格式公开代码中止");
    await page.click(sheetSelector);
    await withPreviewFrame(page, frame => frame.waitForSelector(".sheet-tab", { timeout: 15000 }).then(() => true));
    assert.equal(requests.filter(url => /\/preview-renderer-xlsx-/.test(url)).length, 1);
    assert.equal(requests.filter(url => /\/assets\/demo-files\//.test(url)).length, 1);
    assert.ok(requests.findIndex(url => /\/preview-renderer-xlsx-/.test(url)) < requests.findIndex(url => /\/assets\/demo-files\//.test(url)), "真实点击并行启动公开代码加载，不再等待文件读取");
    await close(page);
    await page.click(sheetSelector);
    await withPreviewFrame(page, frame => frame.waitForSelector(".sheet-tab", { timeout: 10000 }).then(() => true));
    assert.equal(requests.filter(url => /\/preview-renderer-xlsx-/.test(url)).length, 1, "热开复用代码，不重新下载");
    await close(page);
    await client.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await page.click(pdfSelector);
    await withPreviewFrame(page, frame => frame.waitForSelector(".pdfViewer canvas", { timeout: 15000 }).then(() => true));
    assert.equal(requests.filter(url => /\/preview-renderer-pdf-/.test(url)).length, 2, "被取消的预热不会毒化后续真实点击");
    assert.deepEqual(errors, []);
    assert.equal(mock.calls.length, 0);
  }, options);
});
