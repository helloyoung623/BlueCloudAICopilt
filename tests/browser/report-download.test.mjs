import { switchFixtureMode, cloudTestToken, clickSidebarTask, clickText } from "./harness.mjs";
// 调研报告的可下载文件：聊天里的产物卡片、顶部「产物」面板都必须真的把文件交给浏览器，
// 刷新后仍然能下载；本地存不下时不许留下点不开的卡片，要有明确提示。
//
// 这里的报告文件由服务端真实的渲染器（server/report-file.mjs）生成，前端拿到的就是真字节；
// 断言按 SHA-256 逐字节比对，避免「文件名对了但内容是空的」这类假成功。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickAria, sendMessage, sleep, startInRealMode, waitForDemoFlipDone, waitForIdle, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { renderReportHtml } from "../../server/report-build.mjs";
import { renderReportFile } from "../../server/report-file.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const REPORT = {
  title: "国产大模型价格调研报告",
  summary: "多家厂商调整了价格，具体幅度以官方公告为准。",
  sections: [{ heading: "价格变化", points: [{ text: "有报道提到官员正在调查相关传闻", sources: [1] }] }],
  uncertain: ["未能核实：降幅具体数字（没有找到可对应的资料）"],
  limitations: ["没有拿到官方定价页面"],
  complete: true,
};
const SOURCES = [
  { index: 1, title: "某国官员回应相关传闻", url: "https://example.com/story", snippet: "", demo: false },
  { index: 2, title: "另一则今日要闻摘要", url: "https://example.com/brief", snippet: "", demo: false },
];
const GENERATED_AT = new Date("2026-12-12T10:00:00+08:00");
const DOCX = await renderReportFile(REPORT, { format: "docx", sources: SOURCES, generatedAt: GENERATED_AT });
const PDF = await renderReportFile(REPORT, { format: "pdf", sources: SOURCES, generatedAt: GENERATED_AT });
const MD = await renderReportFile(REPORT, { format: "md", sources: SOURCES, generatedAt: GENERATED_AT });

const sha256 = buffer => createHash("sha256").update(buffer).digest("hex");
const DOCX_SHA = sha256(DOCX.bytes);
const PDF_SHA = sha256(PDF.bytes);
const MD_SHA = sha256(MD.bytes);
const DOCX_NAME = "国产大模型价格调研报告.docx";
const PDF_NAME = "国产大模型价格调研报告.pdf";
const MD_NAME = "国产大模型价格调研报告.md";

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * 播一轮「先检索、再整理成报告」的 SSE：tool.call / tool.result / report.file… / 正文。
 * files 是要下发的报告文件（format + 名称 + 渲染结果）。
 */
async function streamReportTurn(page, mock, files, { answer = renderReportHtml(REPORT,{sources:SOURCES}), requestedFormats = files.map(file=>file.format), failed = [] } = {}) {
  mock.hold({ summary: "正在检索相关资料", title: "资料检索" });
  assert.ok(await sendMessage(page, "帮我调研一下 2026 年国内大模型价格战"), "应能发出调研请求");
  const session = await mock.waitForSession();
  assert.equal(session.body.messages.at(-1).content, "帮我调研一下 2026 年国内大模型价格战");

  assert.equal(session.write(frame("plan.summary", {
    text: "正在整理调研报告",
    title: "调研报告",
    round: 1,
    intents: [{ type: "generate", text: "整理调研报告", status: "running" }],
    slots: [0],
  })), true);
  assert.equal(session.write(frame("tool.call", {
    callId: "report-1",
    name: "report",
    label: "整理调研报告",
    icon: "react-generate",
    running: "正在整理调研报告",
    round: 1,
    args: { formats: requestedFormats },
  })), true);
  assert.equal(session.write(frame("tool.result", {
    callId: "report-1",
    name: "report",
    label: "整理调研报告",
    ok: true,
    round: 1,
    output: {
      formats: requestedFormats,
      files: files.map(file => ({ name: file.name, format: file.format, size: file.rendered.bytes.length })),
      failed,
    },
  })), true);
  files.forEach((file, index) => {
    assert.equal(session.write(frame("report.file", {
      id: file.id ?? `report-${index + 1}`,
      name: file.name,
      format: file.format,
      mime: file.rendered.mime,
      size: file.rendered.bytes.length,
      base64: file.rendered.bytes.toString("base64"),
    })), true, "应能下发报告文件");
  });
  assert.equal(session.beginAnswer(answer), true, "文件之后才开始正文");
  assert.equal(session.finish(), true, "应能正常收尾");
  await waitForIdle(page);
}

/**
 * 拦截 <a download>.click()：不真的写磁盘，但把 browser 真正拿到的 blob 内容抓回来，
 * 这样断言的是「浏览器已经拿到的文件」，而不是「界面显示了下载按钮」。
 */
async function installDownloadCapture(page) {
  await page.evaluate(() => {
    window.__reportDownloads = [];
    const native = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function intercept() {
      if (!this.download) return native.call(this);
      const href = this.href;
      window.__reportDownloads.push(fetch(href)
        .then(response => response.blob())
        .then(async blob => {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let binary = "";
          for (const byte of bytes) binary += String.fromCharCode(byte);
          return { name: this.download, type: blob.type, size: bytes.length, base64: btoa(binary) };
        }));
      return undefined;
    };
  });
}

// 把页面抓到的 blob 取回来（base64），摘要统一在 Node 侧算，避免两边哈希实现不一致。
async function downloadsWithDigest(page) {
  const items = await page.evaluate(async () => {
    const list = await Promise.all(window.__reportDownloads ?? []);
    window.__reportDownloads = [];
    return list;
  });
  return items.map(item => ({ name: item.name, type: item.type, size: item.size, sha: sha256(Buffer.from(item.base64, "base64")) }));
}

const cardSelector = id => `[data-artifact-id="${id}"]`;

// 模式条是鼠标移到页面顶部才出现的，而且刚出现时还在位移动画中：
// 不等它落位，Puppeteer 会判定按钮「不可点击」。


test("报告正文逐字显示完才挂文件卡片，双位数序号不折行也不挤正文", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await startInRealMode(page);
    await page.setCacheEnabled(false);
    const items = Array.from({ length: 12 }, (_, i) => `<li>参考资料第${i + 1}篇</li>`).join("");
    const answer = `<ol>${items}</ol><p>完整链接见下载文件的「参考来源」。</p>`;
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const body = document.querySelector(".artifact-grid")?.closest(".ai-locate-body");
        if (!body) return;
        window.firstCardText = body.querySelector(".acrt")?.textContent;
        const icon = body.querySelector(".artifact-grid img");
        window.iconPreloaded = performance.getEntriesByName(icon.src).length > 0;
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await streamReportTurn(page, mock, [{ name: DOCX_NAME, format: "docx", rendered: DOCX }], { answer });
    await page.waitForSelector(cardSelector("report-1"), { timeout: 10000 });
    assert.ok(await page.evaluate(() => window.firstCardText?.endsWith("「参考来源」。")), "卡片首次出现时应已显示正文末尾");
    assert.ok(await page.evaluate(() => window.iconPreloaded), "挂载卡片之前应已加载图标");
    await page.waitForSelector(cardSelector("report-1"), { visible: true, timeout: 10000 });
    assert.ok(await page.$eval(".artifact-grid img", img => img.complete && img.naturalWidth > 0));
    const rows = await page.$$eval(".ai-locate-body .acrt-ol > li", nodes => nodes.map(node => {
      const marker = getComputedStyle(node, "::before");
      return {
        height: parseFloat(marker.height),
        line: parseFloat(marker.lineHeight),
        gap: -parseFloat(marker.left) - parseFloat(marker.width),
        x: node.getBoundingClientRect().left,
      };
    }));
    assert.equal(rows.length, 12);
    for (const row of rows.slice(9)) {
      assert.equal(row.height, row.line);
      assert.ok(row.gap > 0);
      assert.equal(row.x, rows[0].x);
    }
  });
});

test("产物卡片：下载的是真实 Word 文件，字节与文件名都对得上", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await streamReportTurn(page, mock, [{ name: DOCX_NAME, format: "docx", rendered: DOCX }]);

    await page.waitForSelector(cardSelector("report-1"), { timeout: 10000 });
    const cardText = await page.$eval(cardSelector("report-1"), node => node.innerText);
    assert.ok(cardText.includes(DOCX_NAME), `卡片应显示文件名：${cardText}`);
    assert.ok(cardText.includes("Word"), "卡片应标出格式");

    await installDownloadCapture(page);
    await page.hover(cardSelector("report-1"));
    assert.deepEqual(await page.$$eval(cardSelector("report-1")+" button",buttons=>buttons.map(button=>button.getAttribute("aria-label"))),["引用","下载","更多"]);
    await page.click(cardSelector("report-1")+' button[aria-label="更多"]');
    assert.deepEqual(await page.$$eval('[role="menuitem"]',items=>items.map(item=>[item.textContent.trim(),item.disabled])),[["删除",false]]);
    await page.keyboard.press("Escape");
    await page.click(`${cardSelector("report-1")} button[aria-label="下载"]`);
    await page.waitForFunction(() => (window.__reportDownloads ?? []).length === 1, { timeout: 8000 });

    const [download] = await downloadsWithDigest(page);
    assert.equal(download.name, DOCX_NAME, "下载文件名应与卡片一致");
    assert.equal(download.type, DOCX.mime, "Blob 类型应是 Word 的 MIME");
    assert.equal(download.size, DOCX.bytes.length, "字节数应与服务端渲染结果一致");
    assert.equal(download.sha, DOCX_SHA, "下载内容应与服务端渲染的 Word 逐字节一致");
    // A real local report is managed by Library, not classified as an
    // undeletable temporary card. Open the exact same file from either view.
    await clickText(page,"资料库");
    await page.waitForSelector('.library-view [aria-label="预览 '+DOCX_NAME+'"]');
    await page.click('.library-view [aria-label="预览 '+DOCX_NAME+'"]');
    await page.waitForSelector('[data-file-preview] header [aria-label="更多"]');
    await page.click('[data-file-preview] header [aria-label="更多"]');
    assert.deepEqual(await page.$$eval('[data-artifact-file-menu] [role="menuitem"]',items=>items.map(e=>[e.textContent.trim(),e.disabled])),[["引用",false],["删除",false]]);
    await page.keyboard.press("Escape");
    await page.click('[data-file-preview] [aria-label="关闭预览"]');
    await page.waitForSelector('[data-file-preview]',{hidden:true});
    await page.click('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    await clickText(page,"定位到消息位置");
    await page.waitForSelector(cardSelector("report-1"), { visible: true });
    await page.hover(cardSelector("report-1"));
    await page.click(cardSelector("report-1")+' button[aria-label="更多"]');
    await page.click('[data-artifact-file-menu] [role="menuitem"]');
    await page.waitForSelector('[role="dialog"]');
    await clickText(page,"确定");
    await page.waitForSelector(cardSelector("report-1")+'[data-artifact-deleted]');
    await clickText(page,"资料库");
    await page.waitForSelector('.library-view [aria-label="预览 '+DOCX_NAME+'"]',{hidden:true});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA);
    await clickText(page,"资料库");
    await page.waitForSelector('.library-view [aria-label="预览 '+DOCX_NAME+'"]',{hidden:true});

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("顶部产物面板：同一份报告也能真的下载，多格式各下一份", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await streamReportTurn(page, mock, [
      { name: DOCX_NAME, format: "docx", rendered: DOCX },
      { name: PDF_NAME, format: "pdf", rendered: PDF },
      { name: MD_NAME, format: "md", rendered: MD },
    ]);
    await page.waitForSelector(cardSelector("report-1"), { timeout: 10000 });
    await installDownloadCapture(page);

    // 打开顶部「产物」面板：面板里的行是第二个同名节点（卡片在会话里，面板在 portal 里）
    await clickAria(page, "产物");
    const clickPanelDownload = async (id) => {
      const handles = await page.$$(cardSelector(id));
      assert.ok(handles.length >= 2, "面板里应有这一行");
      const row = handles[handles.length - 1];
      // 行内按钮平时是 hidden，hover 这一行才出现；菜单又是「悬停更多按钮」才展开的。
      await row.hover();
      const more = await row.$('button[aria-label="更多"]');
      assert.ok(more, "行内应有「更多」按钮");
      await more.hover();
      await page.waitForFunction(
        () => [...document.querySelectorAll("[data-operation-menu] [role=button], [data-operation-menu] button")]
          .some(node => (node.textContent || "").trim() === "下载"),
        { timeout: 8000 },
      );
      await page.evaluate(() => {
        const target = [...document.querySelectorAll("[data-operation-menu] [role=button], [data-operation-menu] button")]
          .find(node => (node.textContent || "").trim() === "下载");
        target.click();
      });
    };

    await clickPanelDownload("report-1");
    await page.waitForFunction(() => (window.__reportDownloads ?? []).length === 1, { timeout: 8000 });
    await clickPanelDownload("report-2");
    await page.waitForFunction(() => (window.__reportDownloads ?? []).length === 2, { timeout: 8000 });
    await clickPanelDownload("report-3");
    await page.waitForFunction(() => (window.__reportDownloads ?? []).length === 3, { timeout: 8000 });

    const downloads = await downloadsWithDigest(page);
    assert.deepEqual(downloads.map(item => item.name).sort(), [DOCX_NAME, PDF_NAME, MD_NAME].sort());
    const byName = new Map(downloads.map(item => [item.name, item]));
    assert.equal(byName.get(DOCX_NAME).sha, DOCX_SHA);
    assert.equal(byName.get(PDF_NAME).sha, PDF_SHA);
    assert.equal(byName.get(MD_NAME).sha, MD_SHA);
    assert.equal(byName.get(PDF_NAME).type, PDF.mime);
    assert.match(byName.get(MD_NAME).type, /text\/markdown/);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("刷新后仍可下载：文件内容留在本机，没有重新生成也能取到同一份", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await streamReportTurn(page, mock, [{ name: DOCX_NAME, format: "docx", rendered: DOCX }]);
    await page.waitForSelector(cardSelector("report-1"), { timeout: 10000 });
    // Simulate a pre-catalog version: old task metadata and actual Word bytes
    // remain, but the newly introduced local catalog hasn't existed yet.
    await sleep(1200);
    await page.evaluate(()=>localStorage.removeItem("bluecloud.local-reports.v1"));

    await page.reload({ waitUntil: "domcontentloaded" });
    // 刷新后回到首页，从左侧「任务」里点回这条会话（历史恢复沿用既有行为）
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    // 等左侧「任务」里的会话行渲染出来再点，刚刷新时列表是空的
    await page.waitForFunction(
      () => [...document.querySelectorAll("*")]
        .some(node => node.children.length === 0 && (node.textContent || "").trim().startsWith("帮我调研一下")),
      { timeout: 10000 },
    );
    await page.evaluate(() => {
      const leaf = [...document.querySelectorAll("*")]
        .find(node => node.children.length === 0 && (node.textContent || "").trim().startsWith("帮我调研一下"));
      const target = leaf?.closest('[role="button"],button') ?? leaf;
      target?.click();
    });
    await waitForText(page, "有报道提到官员正在调查相关传闻", 15000);
    await page.waitForSelector('[data-chat-scroll] a[href="https://example.com/story"]',{timeout:10000});
    assert.equal(await page.$eval("[data-chat-scroll]",node=>/已根据本轮|可下载 Word 文件|来源编号|\[1\]/.test(node.innerText)),false);
    await page.waitForSelector(cardSelector("report-1"), { timeout: 10000 });

    await installDownloadCapture(page);
    await page.hover(cardSelector("report-1"));
    await page.click(`${cardSelector("report-1")} button[aria-label="下载"]`);
    await page.waitForFunction(() => (window.__reportDownloads ?? []).length === 1, { timeout: 8000 });
    const [download] = await downloadsWithDigest(page);
    assert.equal(download.sha, DOCX_SHA, "刷新后下载的仍是同一份文件");
    await page.hover(cardSelector("report-1"));
    await page.click(cardSelector("report-1")+' button[aria-label="更多"]');
    assert.equal(await page.$eval('[data-artifact-file-menu] [role="menuitem"]',e=>e.disabled),false);
    await page.keyboard.press("Escape");
    await clickText(page,"资料库");
    await page.waitForSelector('.library-view [aria-label="预览 '+DOCX_NAME+'"]');
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("本地存不下文件时：不挂产物卡片，明确提示没能保存", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    // IndexedDB 不可用（隐私模式 / 站点数据被禁）：在页面脚本运行前就把这个 API 摘掉，
    // 这样仓库连"能不能用"都只能得到否定答案，走的是产品自己的降级分支。
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(window, "indexedDB", { configurable: true, get: () => undefined });
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await streamReportTurn(page, mock, [{ name: DOCX_NAME, format: "docx", rendered: DOCX }]);

    await waitForText(page, "文件没能保存到本地浏览器", 12000);
    // 保存失败提示可能早于执行过程收起，等正文确实显示后再检查是否挂了无效卡片。
    await waitForText(page, "有报道提到官员正在调查相关传闻", 15000);
    await page.waitForSelector('[data-chat-scroll] a[href="https://example.com/story"]',{timeout:10000});
    assert.equal(await page.$eval("[data-chat-scroll]",node=>/已根据本轮|可下载 Word 文件|来源编号|\[1\]/.test(node.innerText)),false);
    const cards = await page.$$(cardSelector("report-1"));
    assert.equal(cards.length, 0, "写盘失败时不应出现产物卡片");
    const chat = await page.$eval("[data-chat-scroll]", node => node.innerText);
    assert.ok(chat.includes("有报道提到官员正在调查相关传闻"), "正文照常给出，只是没有文件");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("切到演示模式：看不到真实模式生成的报告卡片，切回来还在", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await streamReportTurn(page, mock, [{ name: DOCX_NAME, format: "docx", rendered: DOCX }]);
    await page.waitForSelector(cardSelector("report-1"), { timeout: 10000 });

    await switchFixtureMode(page, true);
    await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") !== "off", { timeout: 10000 });
    await waitForDemoFlipDone(page);
    await sleep(600);
    assert.equal((await page.$$(cardSelector("report-1"))).length, 0, "演示模式的会话里不该出现真实报告卡片");
    const demoText = await page.evaluate(() => document.body.innerText);
    assert.ok(!demoText.includes(DOCX_NAME), "演示模式不该出现真实报告的文件名");

    await switchFixtureMode(page, false);
    await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") === "off", { timeout: 10000 });
    await waitForDemoFlipDone(page);
    await page.evaluate(() => {
      const leaf = [...document.querySelectorAll("*")]
        .find(node => node.children.length === 0 && (node.textContent || "").trim().startsWith("帮我调研一下"));
      (leaf?.closest('[role="button"],button') ?? leaf)?.click();
    });
    await page.waitForSelector(cardSelector("report-1"), { timeout: 10000 });
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("Google 报告只存在云端，清理浏览器后会话及资料库下载同一字节，另一个账号无权读取", {timeout:90000}, async () => {
  await withPage(browser,app,async ({page,mock}) => {
    const owner="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const other="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    const id="cccccccc-cccc-4ccc-cccc-cccccccccccc";
    page.on("dialog",dialog=>{if(dialog.type()==="beforeunload")void dialog.accept();});
    const login = async who => {
      await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
      await page.evaluate(({who,token})=>{
        localStorage.clear();
        localStorage.setItem("wb:login-session","google:"+who);
        localStorage.setItem("wb:demo-mode","off");
        localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
      }, {who,token:cloudTestToken(who)});
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    };
    await login(owner);
    await streamReportTurn(page,mock,[{id,name:DOCX_NAME,format:"docx",rendered:DOCX}]);
    await page.waitForSelector(cardSelector(id),{timeout:10000});
    assert.equal(mock.cloudReports.size,1);
    for(let i=0;i<50 && !mock.cloudRows.get(owner)?.conversations.some(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===id)));i++) await sleep(200);
    assert.ok(mock.cloudRows.get(owner)?.conversations.some(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===id && a.source==="cloud-report"))));
    await page.evaluate(async ()=>{ for(const db of await indexedDB.databases()) if(db.name) indexedDB.deleteDatabase(db.name); });
    await login(owner);
    const task=mock.cloudRows.get(owner).conversations.find(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===id)));
    await waitForText(page,task.title);
    assert.ok(await clickSidebarTask(page,task.title), "source conversation should open");
    await page.waitForSelector(cardSelector(id),{timeout:10000});
    await installDownloadCapture(page);
    await page.hover(cardSelector(id));
    await page.click(cardSelector(id)+' button[aria-label="下载"]');
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
    // Card and preview quote use the actual private bytes, append to this draft,
    // and never open a new task or a preview by accident.
    await page.hover(cardSelector(id));
    await page.click(cardSelector(id)+' button[aria-label="引用"]');
    await page.waitForSelector('.attachment-file[title="'+DOCX_NAME+'"]',{visible:true});
    assert.equal(await page.$('[data-file-preview]'),null);
    await page.hover(cardSelector(id));
    await page.click(cardSelector(id)+' button[aria-label="引用"]');
    assert.equal(await page.$$eval('.attachment-file[title="'+DOCX_NAME+'"]',cards=>cards.length),1);
    await page.click('.attachment-file[title="'+DOCX_NAME+'"]');
    await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]');
    assert.equal(await page.$('[data-file-preview] header [aria-label="更多"]'),null);
    await page.click('[data-file-preview] header [aria-label="下载原文件"]');
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
    await page.click('[data-file-preview] header [aria-label="关闭预览"]');
    assert.ok(await clickText(page,"资料库"));
    await page.waitForSelector('button[aria-label="文件操作 '+DOCX_NAME+'"]',{timeout:10000});
    await page.click('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    assert.deepEqual(await page.$$eval('[role="menu"] [role="menuitem"]',items=>items.map(item=>({label:item.textContent.trim(),disabled:item.disabled}))),[
      {label:"重命名",disabled:false},{label:"定位到消息位置",disabled:false},{label:"添加到任务",disabled:false},{label:"下载",disabled:false},{label:"上传到项目",disabled:false},{label:"删除",disabled:false}
    ]);
    assert.ok(await clickText(page,"下载"));
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
    assert.equal(mock.cloudReports.size,1);
    await login(other);
    assert.ok(await clickText(page,"资料库"));
    await waitForText(page,"资料库");
    assert.equal(await page.evaluate(name=>document.body.innerText.includes(name),DOCX_NAME),false);
    assert.equal(await page.evaluate(async id=>(await fetch("/api/generated-reports?id="+id,{headers:{Authorization:"Bearer "+JSON.parse(localStorage.getItem("wb:model-access")).token}})).status,id),404);
    await login(owner);await clickSidebarTask(page,task.title);await page.waitForSelector(cardSelector(id));
    await clickAria(page,"任务操作");assert.ok(await clickText(page,"删除"));await page.waitForSelector('[role="dialog"]');assert.ok(await clickText(page,"确定"));
    for(let i=0;i<50&&mock.cloudRows.get(owner)?.conversations.some(c=>c.id===task.id);i++)await sleep(200);assert.ok(!mock.cloudRows.get(owner)?.conversations.some(c=>c.id===task.id));
    assert.ok(await clickText(page,"资料库"));await page.waitForSelector('button[aria-label="文件操作 '+DOCX_NAME+'"]');await page.click('button[aria-label="文件操作 '+DOCX_NAME+'"]');assert.ok(await clickText(page,"删除"));await page.waitForSelector('[role="dialog"]');assert.ok(await clickText(page,"确定"));for(let i=0;i<50&&!mock.cloudReports.get(owner+'/'+id)?.deleted_at;i++)await sleep(100);assert.ok(mock.cloudReports.get(owner+'/'+id)?.deleted_at);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(e => e.textContent.includes("删除成功") && getComputedStyle(e).borderColor === "rgb(56, 227, 138)" && e.querySelector('img[data-icon-source="/assets/3486a.svg"]')), {timeout:8000});
    const secondId="dddddddd-dddd-4ddd-addd-dddddddddddd";assert.ok(await clickText(page,"新任务"));await streamReportTurn(page,mock,[{id:secondId,name:DOCX_NAME,format:"docx",rendered:DOCX}]);await page.waitForSelector(cardSelector(secondId));await page.hover(cardSelector(secondId));
    assert.deepEqual(await page.$$eval(cardSelector(secondId)+" button",buttons=>buttons.map(b=>b.getAttribute("aria-label"))),["引用","下载","更多"],"报告卡片三个纯图标按设计排列");
    for(let i=0;i<50&&!mock.cloudRows.get(owner)?.conversations.some(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===secondId)));i++)await sleep(100);
    const secondTask=mock.cloudRows.get(owner).conversations.find(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===secondId)));
    await page.hover(cardSelector(secondId));await page.click(cardSelector(secondId)+' button[aria-label="更多"]');assert.deepEqual(await page.$$eval('[role="menu"] [role="menuitem"]',items=>items.map(item=>item.textContent.trim())),["删除"]);assert.ok(await clickText(page,"删除"));await page.waitForSelector('[role="dialog"]');assert.ok(await clickText(page,"确定"));for(let i=0;i<50&&!mock.cloudReports.get(owner+'/'+secondId)?.deleted_at;i++)await sleep(100);assert.ok(mock.cloudReports.get(owner+'/'+secondId)?.deleted_at);assert.ok(await clickSidebarTask(page,secondTask.title));await page.waitForSelector(cardSelector(secondId)+"[data-artifact-deleted]");
    assert.ok(await page.$eval(cardSelector(secondId),el=>el.innerText.includes("已删除") && !el.querySelector("button") && !el.getAttribute("role") && getComputedStyle(el.querySelectorAll("span")[2]).textDecorationLine.includes("line-through")));
    for(let i=0;i<50&&!mock.cloudRows.get(owner)?.conversations.some(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===secondId&&a.deleted)));i++)await sleep(100);
    await login(owner); await clickSidebarTask(page,secondTask.title); await page.waitForSelector(cardSelector(secondId)+"[data-artifact-deleted]");
    await login(owner);assert.ok(await clickText(page,"资料库"));assert.equal(await page.evaluate(name=>document.body.innerText.includes(name),DOCX_NAME),false);

  }, {isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("Google 后台报告：离开页面后恢复队列，失败重试，私有文件在会话和资料库可下载且删除不复活", {timeout:90000}, async () => {
  await withPage(browser, app, async ({page,mock}) => {
    const owner="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", other="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    const jobId="dddddddd-dddd-4ddd-addd-dddddddddddd", fileId="cccccccc-cccc-4ccc-accc-cccccccccccc", fileId2="eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee";
    const secondName="后台补充报告.md";
    mock.reportJobsEnabled=true;
    page.on("dialog",dialog=>{if(dialog.type()==="beforeunload")void dialog.accept();});
    const login=async who=>{
      await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
      await page.evaluate(({who,token})=>{
        localStorage.clear();
        localStorage.setItem("wb:login-session","google:"+who);
        localStorage.setItem("wb:demo-mode","off");
        localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
      },{who,token:cloudTestToken(who)});
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    };
    await login(owner);
    mock.hold({summary:"正在检索相关资料",title:"资料检索"});
    assert.ok(await sendMessage(page,"生成后台导出报告"));
    const session=await mock.waitForSession();
    assert.ok(session.body.reportExport?.key.match(/^[0-9a-f-]{36}$/i));
    const conversationId=session.body.reportExport.conversationId;
    const job={owner,conversationId,id:jobId,requestKey:session.body.reportExport.key,title:REPORT.title,formats:["docx","md"],state:"queued",notified:false,fileIds:[]};
    mock.reportJobs.set(jobId,job);
    assert.equal(session.write(frame("tool.result",{
      callId:"report-queue",name:"report",label:"整理调研报告",ok:true,
      output:{formats:job.formats,files:[],failed:[],background:{accepted:true}},
    })),true);
    assert.equal(session.beginAnswer(`<p>已根据本轮检索到的资料整理成《${REPORT.title}》。</p><p>正文原样保留。</p>`),true);
    assert.equal(session.finish(),true);
    await waitForIdle(page);
    await waitForText(page,"未能确认后台队列通知，请刷新后重试");
    await waitForText(page,"正文原样保留。");
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 Word")),false);
    assert.ok(await clickText(page,"重试"));
    for(let i=0;i<50&&!job.notified;i++)await sleep(100);
    assert.equal(job.notified,true);
    assert.equal(await page.evaluate(()=>document.body.innerText.includes("后台导出排队中")),false);
    for(let i=0;i<50&&!mock.cloudRows.get(owner)?.conversations.some(c=>c.id===conversationId);i++)await sleep(200);
    const task=mock.cloudRows.get(owner)?.conversations.find(c=>c.id===conversationId);
    assert.ok(task,"origin conversation persisted");
    assert.equal(task.messages.find(message=>message.role==="user")?.reportExportKey,session.body.reportExport.key,"network retry key also survives browser clearing");
    // Clear the browser session while the job remains in the server fixture.
    // Emulate persisted #181 text exactly; no rewrite of normal user text.
    const oldAnswer=mock.cloudRows.get(owner)?.conversations.find(c=>c.id===conversationId)?.messages.find(m=>m.role==="ai");
    assert.ok(oldAnswer);
    oldAnswer.text += "<p>报告内容已整理，文件会在后台导出。关闭网页不影响已经启动的导出；状态、文件及重试入口在本会话下方。</p>";
    await login(owner);
    mock.cloudReports.set(owner+"/"+fileId,{id:fileId,conversationId,runId:session.body.runId,name:DOCX_NAME,format:"docx",mime:DOCX.mime,bytes:DOCX.bytes,reportRequestKey:job.requestKey});
    job.fileIds.push(fileId);job.state="failed";
    await waitForText(page,task.title);
    assert.ok(await clickSidebarTask(page,task.title));
    await waitForText(page,"部分或全部报告文件导出失败");
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 Word 文件")),false);
    await waitForText(page,"Markdown 格式未生成成功。");
    await page.waitForSelector(cardSelector(fileId),{visible:true});
    assert.equal(await page.$$(cardSelector(fileId2)).then(values=>values.length),0);
    assert.ok(await clickText(page,"重试"));
    for(let i=0;i<50&&job.state!=="queued";i++)await sleep(100);
    assert.equal(job.state,"queued");
    mock.cloudReports.set(owner+"/"+fileId,{id:fileId,conversationId,runId:session.body.runId,name:DOCX_NAME,format:"docx",mime:DOCX.mime,bytes:DOCX.bytes,reportRequestKey:job.requestKey});
    mock.cloudReports.set(owner+"/"+fileId2,{id:fileId2,conversationId,runId:session.body.runId,name:secondName,format:"md",mime:"text/markdown",bytes:Buffer.from("# retained"),reportRequestKey:job.requestKey});
    job.fileIds.push(fileId2);job.state="succeeded";
    await page.waitForSelector(cardSelector(fileId),{visible:true,timeout:10000});
    // Word was already visible in the partial state; wait for the new Markdown card as well.
    await page.waitForSelector(cardSelector(fileId2),{visible:true,timeout:10000});
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 Word / Markdown 文件")),false);
    assert.equal(mock.cloudReports.size,2);
    // Same ready projection powers the original task artifact menu.
    await clickAria(page,"产物");
    assert.equal((await page.$$(cardSelector(fileId))).length,2);
    assert.equal((await page.$$(cardSelector(fileId2))).length,2);
    const menuRows=await page.$$(cardSelector(fileId));
    await menuRows.at(-1).hover();
    const more=await menuRows.at(-1).$('button[aria-label="更多"]');
    await more.hover();
    assert.ok(await clickText(page,"定位到消息位置"));
    await page.waitForSelector(".ai-locate-body "+cardSelector(fileId));
    await page.keyboard.press("Escape");
    // The browser never uploaded bytes; only server publication created the file.
    await installDownloadCapture(page);
    await page.hover(cardSelector(fileId));
    await page.click(cardSelector(fileId)+' button[aria-label="下载"]');
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
    assert.ok(await clickText(page,"资料库"));
    await page.waitForSelector('button[aria-label="文件操作 '+DOCX_NAME+'"]',{timeout:10000});
    await page.click('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    assert.ok(await clickText(page,"下载"));
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
    await page.click('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    assert.ok(await clickText(page,"定位到消息位置"));
    await page.waitForSelector('.ai-locate-body .artifact-grid '+cardSelector(fileId),{visible:true,timeout:10000});
    await page.waitForFunction(id=>{const c=document.querySelector(`[data-artifact-id="${id}"]`);const row=c?.closest("[data-message-index]"); const actions=row?.querySelector(".ac-actions");return c&&actions&&c.compareDocumentPosition(actions)&Node.DOCUMENT_POSITION_FOLLOWING;},{timeout:10000},fileId);
    assert.equal(await page.evaluate(()=>document.body.innerText.includes("报告内容已整理，文件会在后台导出")),false);
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 Word / Markdown 文件")),false);
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("Markdown 格式未生成成功。")),false);
    // Other account cannot read the queue or published file.
    await login(other);
    assert.deepEqual(await page.evaluate(async conversationId=>(await (await fetch("/api/agent-jobs?conversationId="+conversationId,{headers:{Authorization:"Bearer "+JSON.parse(localStorage.getItem("wb:model-access")).token}})).json()).jobs,conversationId),[]);
    assert.equal(await page.evaluate(async id=>(await fetch("/api/generated-reports?id="+id,{headers:{Authorization:"Bearer "+JSON.parse(localStorage.getItem("wb:model-access")).token}})).status,fileId),404);
    // Ready metadata is hydrated at the existing login boundary, before opening
    // the history. Even a stalled per-conversation job request must not pop in
    // cards after rendering the existing body. Hold job requests indefinitely.
    mock.reportJobsReadDelay=6000;
    await login(owner);
    await waitForText(page,task.title);
    await page.evaluate(id=>{
      window.__bcrMissingCardFrames=[];
      const check=()=>{const row=[...document.querySelectorAll("[data-message-index]")].find(node=>node.textContent.includes("正文原样保留。"));
        if(row&&!row.querySelector(`[data-artifact-id="${id}"]`))window.__bcrMissingCardFrames.push(row.textContent);};
      window.__bcrCardObserver=new MutationObserver(check);window.__bcrCardObserver.observe(document.body,{childList:true,subtree:true});check();
    },fileId);
    assert.ok(await clickSidebarTask(page,task.title));
    await page.waitForSelector(cardSelector(fileId),{timeout:2000});
    await page.waitForSelector(cardSelector(fileId2),{timeout:2000});
    assert.ok(await clickText(page,"新任务"));
    assert.ok(await clickSidebarTask(page,task.title));
    await page.waitForSelector(cardSelector(fileId),{timeout:2000});
    assert.deepEqual(await page.evaluate(()=>{window.__bcrCardObserver.disconnect();return window.__bcrMissingCardFrames;}),[]);
    mock.reportJobsReadDelay=0;
    // Explicit deletion still tombstones the real, hydrated file.
    await page.waitForSelector(cardSelector(fileId));
    await page.hover(cardSelector(fileId));
    assert.deepEqual(await page.$$eval(cardSelector(fileId)+" button",buttons=>buttons.map(b=>b.getAttribute("aria-label"))),["引用","下载","更多"],"后台报告沿用同一产物卡片操作");
    assert.ok(await clickText(page,"资料库"));
    await page.waitForSelector('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    await page.click('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    assert.ok(await clickText(page,"删除"));await page.waitForSelector('[role="dialog"]');assert.ok(await clickText(page,"确定"));
    for(let i=0;i<50&&!mock.cloudReports.get(owner+'/'+fileId)?.deleted_at;i++)await sleep(100);
    assert.ok(mock.cloudReports.get(owner+'/'+fileId)?.deleted_at);
    assert.ok(await clickSidebarTask(page,task.title));
    await page.waitForSelector(cardSelector(fileId)+"[data-artifact-deleted]");
    assert.ok(await page.$eval(cardSelector(fileId),el=>el.innerText.includes("已删除") && !el.querySelector("button") && !el.getAttribute("role") && getComputedStyle(el.querySelectorAll("span")[2]).textDecorationLine.includes("line-through")));
    await page.waitForSelector(cardSelector(fileId2));
    await waitForText(page,"Word 格式已生成，当前没有可下载文件。");
    // Simulate deleting the source and recreating a task with its recycled numeric ID.
    const old=mock.cloudRows.get(owner);
    mock.cloudRows.set(owner,{...old,revision:old.revision+1,conversations:[{...task,title:"新任务不应关联旧报告",messages:task.messages.map(m=>({...m,reportExportKey:"aaaaaaaa-bbbb-4ccc-addd-eeeeeeeeeeee"}))}]});
    await login(owner);await waitForText(page,"新任务不应关联旧报告");
    assert.ok(await clickSidebarTask(page,"新任务不应关联旧报告"));
    await sleep(600);
    assert.equal((await page.$$(cardSelector(fileId2))).length,0);
    assert.ok(await clickText(page,"资料库"));
    await page.waitForSelector('button[aria-label="文件操作 '+secondName+'"]');
    assert.equal(await page.$eval('button[aria-label="文件操作 '+secondName+'"]',button=>button.closest("tr").querySelector("td.library-col-source").textContent),"—");
    await page.click('button[aria-label="文件操作 '+secondName+'"]');
    assert.ok(await clickText(page,"删除"));await page.waitForSelector('[role="dialog"]');assert.ok(await clickText(page,"确定"));
    for(let i=0;i<50&&!mock.cloudReports.get(owner+'/'+fileId2)?.deleted_at;i++)await sleep(100);
    assert.ok(mock.cloudReports.get(owner+'/'+fileId2)?.deleted_at);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("同步报告部分生成成功：正文区分生成与实际下载，可下载成功文件且失败格式不出现假卡片", {timeout:90000}, async () => {
  await withPage(browser,app,async ({page,mock}) => {
    await startInRealMode(page);
    const answer=`<p>已根据本轮检索到的资料整理成《${REPORT.title}》，可下载 Word 文件。</p><p>报告正文。</p><p>PDF 格式这次没有生成成功，其他格式和上面的内容照常可用。</p>`;
    await streamReportTurn(page,mock,[{name:DOCX_NAME,format:"docx",rendered:DOCX}],{answer,requestedFormats:["docx","pdf"],failed:["pdf"]});
    await waitForText(page,"报告正文。");
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 Word 文件")),false);
    await waitForText(page,"PDF 文件未生成成功。");
    await page.waitForSelector(cardSelector("report-1"),{visible:true});
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 PDF")),false);
    assert.equal(await page.$$(cardSelector("report-2")).then(values=>values.length),0);
    await installDownloadCapture(page);
    await page.hover(cardSelector("report-1"));
    await page.click(cardSelector("report-1")+' button[aria-label="下载"]');
    await page.waitForFunction(()=>window.__reportDownloads?.length===1);
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
  },{isolated:true,skipSplash:true});
});

test("同步报告已生成但实际保存失败：正文绝不宣称可下载", {timeout:90000}, async () => {
  await withPage(browser,app,async ({page,mock}) => {
    await startInRealMode(page);
    await page.evaluateOnNewDocument(()=>Object.defineProperty(window,"indexedDB",{configurable:true,get:()=>undefined}));
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA);
    const answer=`<p>已根据本轮检索到的资料整理成《${REPORT.title}》，可下载 Word 文件。</p><p>报告正文。</p>`;
    await streamReportTurn(page,mock,[{name:DOCX_NAME,format:"docx",rendered:DOCX}],{answer});
    await waitForText(page,"Word 文件已生成，尚未确认保存。");
    await waitForText(page,"文件没能保存到本地浏览器");
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 Word")),false);
    assert.equal(await page.$$(cardSelector("report-1")).then(values=>values.length),0);
  },{isolated:true,skipSplash:true});
});


test("Google 资料库三项真实操作：改名刷新一致、Markdown 添加任务读取原文、Word 导入指定项目原字节、失败和账号隔离", {timeout:180000}, async () => {
  await withPage(browser,app,async ({page,mock}) => {
    const owner="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", other="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    const docId="cccccccc-cccc-4ccc-cccc-cccccccccccc", mdId="dddddddd-dddd-4ddd-addd-dddddddddddd";
    const projectId=7001, projectName="资料库真实导入目标", renamed="已改名调研报告.docx";
    mock.cloudProjects.set(owner,{revision:1,projects:[{id:projectId,name:projectName,description:"",instruction:"",owner:"测试",pinned:false,files:{sources:[],artifacts:[]}}]});
    const login = async who => {
      await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
      await page.evaluate(({who,token})=>{localStorage.clear();localStorage.setItem("wb:login-session","google:"+who);localStorage.setItem("wb:demo-mode","off");localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));},{who,token:cloudTestToken(who)});
      await page.reload({waitUntil:"domcontentloaded"});await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    };
    const openLibrary = async () => {assert.ok(await clickText(page,"资料库"));await page.waitForSelector(".library-view");};
    const openMenu = async name => {const selector='button[aria-label="文件操作 '+name+'"]';await page.waitForSelector(selector,{timeout:10000});await page.click(selector);};
    const rename = async (original,name) => {
      await openMenu(original);assert.ok(await clickText(page,"重命名"));
      const input='input[aria-label="文件名称"]';await page.waitForSelector(input);await page.focus(input);await page.keyboard.press("Home");await page.keyboard.down("Shift");await page.keyboard.press("End");await page.keyboard.up("Shift");await page.type(input,name);assert.equal(await page.$eval(input,node=>node.value),name);assert.ok(await clickText(page,"确定"));
    };
    await login(owner);
    await streamReportTurn(page,mock,[{id:docId,name:DOCX_NAME,format:"docx",rendered:DOCX},{id:mdId,name:MD_NAME,format:"md",rendered:MD}]);
    for(let i=0;i<60&&!mock.cloudRows.get(owner)?.conversations.some(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===docId)));i++)await sleep(150);
    const source=mock.cloudRows.get(owner).conversations.find(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===docId)));
    await openLibrary();const patchResponse=page.waitForResponse(response=>response.request().method()==="PATCH"&&response.url().includes("/api/generated-reports"),{timeout:8000});await rename(DOCX_NAME,renamed);
    const patch=await patchResponse;assert.equal(patch.status(),200,await patch.text());
    await page.waitForSelector('button[aria-label="文件操作 '+renamed+'"]',{timeout:10000});
    assert.equal(mock.cloudReports.get(owner+"/"+docId).name,renamed);
    assert.deepEqual(mock.cloudReports.get(owner+"/"+docId).bytes,DOCX.bytes);
    assert.equal(mock.cloudReports.size,2);
    // A failed rename must retain the actual name, never just alter the UI.
    mock.cloudReportRenameFail=true;await rename(renamed,"不应生效.docx");await waitForText(page,"重命名失败，请稍后重试");mock.cloudReportRenameFail=false;
    assert.equal(mock.cloudReports.get(owner+"/"+docId).name,renamed);
    await login(owner);await clickSidebarTask(page,source.title);await page.waitForSelector(cardSelector(docId));
    assert.match(await page.$eval(cardSelector(docId),node=>node.textContent),/已改名调研报告/);
    await installDownloadCapture(page);await page.hover(cardSelector(docId));await page.click(cardSelector(docId)+' button[aria-label="下载"]');
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    const [download]=await downloadsWithDigest(page);assert.equal(download.name,renamed);assert.equal(download.sha,DOCX_SHA);
    await openLibrary();await openMenu(renamed);assert.ok(await clickText(page,"上传到项目"));
    await page.waitForSelector('[role="menu"][aria-label="选择项目"]');
    assert.equal(await page.evaluate(name=>{const item=[...document.querySelectorAll('[role="menu"][aria-label="选择项目"] [role="menuitem"]')].find(node=>node.textContent.trim()===name);if(!item)return false;item.click();return true;},projectName),true);
    await page.waitForSelector('section[aria-label="文件导入面板"]',{timeout:8000});
    const project=()=>mock.cloudProjects.get(owner).projects.find(item=>item.id===projectId);
    for(let i=0;i<60&&!project().files.sources.some(f=>f.name===renamed&&f.kind==="cloud");i++)await sleep(200);
    const imported=project().files.sources.find(f=>f.name===renamed&&f.kind==="cloud");assert.ok(imported,await page.evaluate(()=>document.body.innerText));
    assert.deepEqual(mock.cloudProjectFiles.get(owner+"/"+imported.id).bytes,DOCX.bytes);
    assert.equal(mock.cloudReports.size,2,"import does not replace original artifact");
    // Failed reads must not create a fake ready attachment or navigate away.
    mock.cloudReportReadFail=true;await openMenu(MD_NAME);assert.ok(await clickText(page,"添加到任务"));await waitForText(page,"文件读取失败，请稍后重试");mock.cloudReportReadFail=false;
    assert.ok(await page.$('button[aria-label="文件操作 '+MD_NAME+'"]'));
    await openMenu(MD_NAME);assert.ok(await clickText(page,"添加到任务"));await page.waitForSelector("[data-home-view]");await waitForText(page,MD_NAME);
    mock.hold({summary:"正在读取资料",title:"阅读资料"});assert.ok(await sendMessage(page,"帮我总结这份附件"));const next=await mock.waitForSession();
    const material=next.body.materials.entries.find(item=>item.name===MD_NAME);
    assert.ok(material?.text);assert.equal(material.text.trim(),MD.bytes.toString("utf8").trim());
    next.beginAnswer("<p>附件内容已读取。</p>");next.finish();await waitForIdle(page);
    await login(other);await openLibrary();assert.equal(await page.evaluate(name=>document.body.innerText.includes(name),renamed),false);
    assert.equal(await page.evaluate(async id=>(await fetch("/api/generated-reports?id="+id,{method:"PATCH",headers:{Authorization:"Bearer "+JSON.parse(localStorage.getItem("wb:model-access")).token,"Content-Type":"application/json"},body:JSON.stringify({name:"越权.docx"})})).status,docId),404);
    assert.equal(mock.cloudReports.get(owner+"/"+docId).name,renamed);
    await login(owner);await openLibrary();await page.waitForSelector('button[aria-label="文件操作 '+renamed+'"]');
    // Delay a private read, leave the Library and return: stale operation is discarded.
    mock.cloudReportReadDelay=1200;await openMenu(MD_NAME);assert.ok(await clickText(page,"添加到任务"));assert.ok(await clickText(page,"新任务"));await openLibrary();await sleep(1500);mock.cloudReportReadDelay=0;
    assert.ok(await page.$('button[aria-label="文件操作 '+MD_NAME+'"]'));
    await switchFixtureMode(page,true);await openLibrary();assert.equal(await page.evaluate(name=>document.body.innerText.includes(name),renamed),false);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("服务端定时报告：既有卡片仅在真实导出后出现，刷新可下载同字节且资料库独立保存", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock})=>{
    const owner="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", cid=987654, key="dddddddd-dddd-4ddd-addd-dddddddddddd",
      jobId="eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee", fid="cccccccc-cccc-4ccc-accc-cccccccccccc", title="定时调研报告测试", at=Date.now();
    const scope={owner,demo:false,projectId:null,conversationId:cid};
    mock.offlineCompanyFavicon=true; // existing explicit synthetic source fixture, no external access
    page.on("dialog",dialog=>{if(dialog.type()==="beforeunload")void dialog.accept();});
    // Exactly the server-owned prepare message shape; no client send/stream.
    mock.cloudRows.set(owner,{revision:1,conversations:[{id:cid,title,createdAt:at,messages:[
      {role:"user",text:"今天发生了什么大事，分析研究形成报告",at,instant:true,operationId:key,reportExportKey:key,contextScope:scope},
      {role:"ai",text:`<p>已根据本轮检索到的资料整理成《${REPORT.title}》。</p><p>本报告只依据本轮检索结果的标题与摘要整理，没有读取网页正文；编号只表示资料对应关系。</p><h3>结论摘要</h3><p>真实定时合成正文。</p><h3>定价</h3><ul><li>实际证据 [1]</li></ul><h3>参考来源</h3><ol><li>${SOURCES[0].title}</li></ol><p>来源编号与上文 [n] 一一对应；完整链接见下载文件的「参考来源」。</p>`,plainText:"真实定时合成正文。",at,instant:true,bodyDone:true,runId:at,replyToOperationId:key,reportJobKey:key,contextScope:scope,materialTurn:false,sources:[{title:SOURCES[0].title,url:"https://example.org/scheduled-source",kind:"web"}]}
    ]}]});
    mock.reportJobsEnabled=true;
    const job={owner,conversationId:cid,id:jobId,requestKey:key,title:REPORT.title,formats:["docx"],state:"queued",notified:true,fileIds:[]};
    mock.reportJobs.set(jobId,job);
    const login=async()=>{
      await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
      await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem("wb:login-session","google:"+owner);
        localStorage.setItem("wb:demo-mode","off");localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));},
        {owner,token:cloudTestToken(owner)});
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    };
    await login();await waitForText(page,title);assert.ok(await clickSidebarTask(page,title));
    await waitForText(page,"真实定时合成正文。");
    assert.equal((await page.$$(cardSelector(fid))).length,0);
    assert.equal(await page.$eval("[data-chat-scroll]",node=>node.innerText.includes("可下载 Word")),false);
    mock.cloudReports.set(owner+"/"+fid,{id:fid,conversationId:cid,runId:at,name:DOCX_NAME,format:"docx",mime:DOCX.mime,bytes:DOCX.bytes,reportRequestKey:key});
    job.fileIds.push(fid);job.state="succeeded";
    // Simulate a completely different browser session receiving the same
    // already-persisted report, not an SSE-triggered client-side save.
    await login();await waitForText(page,title);assert.ok(await clickSidebarTask(page,title));
    await page.waitForSelector(cardSelector(fid),{visible:true,timeout:10000});
    await waitForText(page,"真实定时合成正文。");
    await page.waitForSelector('[data-chat-scroll] a[href="https://example.org/scheduled-source"]');
    assert.equal(await page.$eval("[data-chat-scroll]",node=>/已根据本轮|可下载 Word 文件|参考来源|来源编号|\[1\]/.test(node.innerText)),false);
    await installDownloadCapture(page);await page.hover(cardSelector(fid));
    await page.click(cardSelector(fid)+' button[aria-label="下载"]');
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
    assert.ok(await clickText(page,"资料库"));
    await page.waitForSelector('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    assert.equal(await page.$eval('button[aria-label="文件操作 '+DOCX_NAME+'"]',button=>button.closest("tr").querySelector("td.library-col-source").textContent),title);
    await page.click('button[aria-label="文件操作 '+DOCX_NAME+'"]');assert.ok(await clickText(page,"下载"));
    await page.waitForFunction(()=>window.__reportDownloads?.length===1,{timeout:8000});
    assert.equal((await downloadsWithDigest(page))[0].sha,DOCX_SHA);
    mock.cloudRows.set(owner,{revision:2,conversations:[]});
    await login();assert.ok(await clickText(page,"资料库"));
    await page.waitForSelector('button[aria-label="文件操作 '+DOCX_NAME+'"]');
    assert.equal(await page.$eval('button[aria-label="文件操作 '+DOCX_NAME+'"]',button=>button.closest("tr").querySelector("td.library-col-source").textContent),"—");
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});
