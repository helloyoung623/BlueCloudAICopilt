import JSZip from "jszip";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { Document, Paragraph, Packer, ExternalHyperlink, TextRun } from "docx";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { makeEml, makeMsg, mailAttachment, makeMailPdf, unknownMailAttachment, makeNoAttachmentEml, makeTwoAttachmentEml } from "./support/email-fixtures.mjs";
import { CHAT_TEXTAREA, clickSidebarTask, clickText, cloudTestToken, sendMessage, sleep, waitForText, withPage } from "./harness.mjs";

let app, browser;
setupBrowserFixture(fixture => ({ app, browser } = fixture));
const options = { isolated: true, skipSplash: true, login: false, ready: async page => {
  await page.evaluate(() => localStorage.setItem("wb:login-session", "demo"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA);
} };
const preview = name => `[aria-label="预览 ${name}"]`;
// Wait for the split-pane transition before targeting moving controls.
const settled = page => page.waitForFunction(() => {
  const pane = document.querySelector("[data-file-preview-wrap]");
  return pane?.offsetWidth >= 320 && !pane.getAnimations().length;
}, { timeout: 3000 });
const close = async page => {
  await settled(page);
  await page.click('[aria-label="关闭预览"]');
  await page.waitForSelector("[data-file-preview]", { hidden: true });
  await page.waitForFunction(() => document.querySelector("[data-workbench-panel-wrap]").offsetWidth === 0);
};
async function open(page, name, scope = "") {
  await page.waitForSelector(scope + preview(name), { visible: true, timeout: 10000 });
  await page.click(scope + preview(name));
  await page.waitForSelector(name.endsWith(".xlsx") ? "[data-file-preview] iframe" : "[data-file-preview] footer", { timeout: 15000 });
  await settled(page);
  return (await page.$("[data-file-preview] iframe")).contentFrame();
}
async function upload(page, entries) {
  await page.$eval('input[type="file"]', (input, entries) => {
    const data = new DataTransfer();
    for (const [name, bytes] of entries) {
      const canvas = document.createElement("canvas");
      canvas.width = 900;
      canvas.height = 600;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = name.endsWith("png") ? "#1e63f5" : "green";
      ctx.fillRect(0, 0, 900, 600);
      const content = bytes ?? canvas.toDataURL("image/" + name.split(".").pop()).split(",")[1];
      data.items.add(new File([Uint8Array.from(atob(content), c => c.charCodeAt(0))], name));
    }
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, entries);
  await page.waitForSelector(preview(entries.at(-1)[0]));
}

test("同一消息独立图片组成相册，切换、缩放并释放 URL", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await upload(page, [["A.png"], ["B.webp"], ["C.jpeg"]]);
    mock.normal();
    assert.ok(await sendMessage(page, "查看这些附件"));
    await page.waitForSelector("[data-chat-scroll] " + preview("B.webp"));
    await page.click("[data-chat-scroll] " + preview("B.webp"));
    await page.waitForSelector('[data-image-viewer] .image-viewer-original.is-shown');
    await page.waitForSelector('.image-viewer-thumbnails button img');
    assert.equal(await page.$eval("[data-file-preview] header span[title]", el => el.textContent), "B.webp");
    assert.equal(await page.$('[data-file-preview] header [aria-label="更多"]'),null);
    assert.equal(await page.$(".image-viewer-counter"),null);
    await page.click(`[data-file-preview] [aria-label="全屏"]`);
    await page.waitForFunction(() => document.querySelector(".image-viewer-thumbnails").offsetWidth === 117);
    const url = await page.$eval(".image-viewer-thumbnails img", img => img.src);
    await page.hover('.image-viewer-stage');
    await page.click('[data-image-viewer] [aria-label="下一张"]');
    await page.waitForFunction(() => document.querySelector("[data-file-preview] header span[title]").textContent === "C.jpeg");
    await page.waitForSelector('[data-image-viewer] [aria-label="下一张"]:disabled');
    assert.equal(await page.$eval('[data-image-viewer] [aria-label="下一张"]', el => getComputedStyle(el).cursor), "not-allowed");
    await page.keyboard.press('ArrowRight');
    await waitForText(page,"这是最后一张");
    await page.click('.image-viewer-thumbnails button:has(img)');
    await page.waitForFunction(() => document.querySelector("[data-file-preview] header span[title]").textContent === "A.png");
    assert.equal(await page.$eval('[data-image-viewer] [aria-label="上一张"]', el => getComputedStyle(el).cursor), "not-allowed");
    assert.equal(await page.$(".image-viewer-toolbar [aria-label=\"下载原文件\"]"), null);
    await page.click('[data-image-viewer] [aria-label="放大"]');
    await waitForText(page, "125%");
    await page.waitForSelector('[data-image-viewer] [aria-label="缩小"]:not(:disabled)');
    await page.click('[data-image-viewer] [aria-label="向右旋转"]');
    await page.waitForFunction(() => document.querySelector('.image-viewer-picture').style.transform.includes('rotate(90deg)'));
    assert.equal(await page.$eval('.image-viewer-picture',el=>getComputedStyle(el).boxShadow),'rgba(24, 24, 24, 0.16) 0px 0px 24px 0px');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.image-viewer-picture')?.style.transform.includes('rotate(0deg)') && document.querySelector('.image-viewer-picture').style.transform.includes('scale(1)'));
    await page.setViewport({width:799,height:800});
    await page.waitForFunction(() => document.querySelector('.image-viewer-thumbnails').offsetWidth === 0);
    assert.equal(await page.$eval('[data-file-preview] header span[title]',el=>el.textContent),'B.webp');
    await page.setViewport({width:1440,height:900});
    // The existing outer workbench contract exits explicit fullscreen when a
    // viewport change enters compact mode. Restore it through the real control.
    await page.waitForSelector('[data-file-preview] [aria-label="全屏"]');
    await page.click('[data-file-preview] [aria-label="全屏"]');
    await page.waitForFunction(() => document.querySelector('.image-viewer-thumbnails').offsetWidth === 117);
    await page.click('[data-file-preview] [aria-label="退出全屏"]');
    await page.waitForSelector('[data-file-preview] [aria-label="关闭预览"]');
    await page.click('[data-file-preview] [aria-label="关闭预览"]');
    await page.waitForSelector('[data-image-viewer]',{hidden:true});
    assert.equal(await page.evaluate(url => fetch(url).then(() => false, () => true), url), true);
    assert.ok(await page.$("[data-chat-scroll] " + preview("A.png")));
  }, options);
});

test("PDF 翻页和缩放，真实下载字节，拒绝错格式", async () => {
  const doc = new PDFDocument();
  const chunks = [];
  doc.on("data", chunk => chunks.push(chunk));
  const ready = new Promise(resolve => doc.on("end", resolve));
  doc.text("First page", { link: "https://external.invalid/never" });
  doc.addPage().text("Second page");
  doc.end();
  await ready;
  const pdf = Buffer.concat(chunks);
  const dir = await mkdtemp(join(tmpdir(), "bluecloud-preview-"));
  try {
    await withPage(browser, app, async ({ page }) => {
      const client = await page.createCDPSession();
      await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
      const markdown = Buffer.from('# 调研报告\n\n- 第一项\n- 第二项\n\n|项目|状态|\n|---|---|\n|测试|完成|\n\n```text\n示例代码\n```\n\n<img src="https://external.invalid/never" onerror="alert(1)">\n[外链](https://external.invalid/never)\n- ');
      await upload(page, [["sample.pdf", pdf.toString("base64")], ["broken.docx", pdf.toString("base64")], ["report.md", markdown.toString("base64")]]);
      const frame = await open(page, "sample.pdf");
      await frame.waitForSelector(".pdfViewer canvas");
      assert.equal(await page.$eval("[data-preview-surface]", el=>getComputedStyle(el).backgroundColor),"rgba(24, 24, 24, 0.04)","预览外层只铺透明 Gray Default");
      assert.equal(await frame.$eval(".pdf-shell",el=>getComputedStyle(el).backgroundColor),"rgba(0, 0, 0, 0)","PDF 渲染器底板透明，避免重复叠色");
      assert.deepEqual(await frame.$eval(".pdfViewer .page",el=>[getComputedStyle(el).boxShadow,getComputedStyle(el).borderImageSource]),["none","none"]);
      await frame.waitForFunction(() => Math.abs(document.querySelector(".pdfViewer .page").getBoundingClientRect().top-24)<1);
      assert.equal(await page.$eval('[data-file-preview] [aria-label="上一页"] img',el=>(el.getAttribute("data-icon-source")??el.getAttribute("src"))),"/assets/preview-direction-up.svg");
      const direction=await page.$eval('[data-file-preview] [aria-label="下一页"] img',el=>({src:(el.getAttribute("data-icon-source")??el.getAttribute("src")),width:el.getBoundingClientRect().width,opacity:Number(getComputedStyle(el).opacity)}));
      assert.equal(direction.src,"/assets/preview-direction-down.svg");assert.equal(direction.width,24);assert.ok(Math.abs(direction.opacity*.88-.6)<.001);

      await frame.waitForSelector(".linkAnnotation a");
      await frame.evaluate(() => document.querySelector(".linkAnnotation a").click());
      await page.click('[data-file-preview] [aria-label="下一页"]');
      await waitForText(page, "2 / 2");
      const scale = await frame.$eval(".pdfViewer .page", el => el.getBoundingClientRect().width);
      assert.equal(await page.$('[data-file-preview] [title="重置缩放"]'), null);
      assert.equal(await page.$eval('[data-file-preview] footer', el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
      await page.click('[data-file-preview] [aria-label="放大"]');
      await frame.waitForFunction(before => document.querySelector(".pdfViewer .page").getBoundingClientRect().width > before, {}, scale);
      await page.waitForFunction(() => /^\d+(?:\.\d+)?%$/.test(document.querySelector(".image-viewer-zoom-hint.is-visible")?.textContent ?? ""));
      await page.click('[data-file-preview] [aria-label="缩小"]');
      await frame.waitForFunction(before => Math.abs(document.querySelector(".pdfViewer .page").getBoundingClientRect().width - before) < 1, {}, scale);
      await page.waitForSelector(".image-viewer-zoom-hint.is-visible");
      await page.waitForSelector(".image-viewer-zoom-hint.is-visible", { hidden: true });
      await page.click('[data-file-preview] [aria-label="下载原文件"]');
      let bytes;
      for (let i = 0; i < 50 && !bytes; i++) {
        await sleep(100);
        bytes = await readFile(join(dir, "sample.pdf")).catch(() => null);
      }
      assert.deepEqual(bytes, pdf);
      await close(page);
      await page.click(preview("broken.docx"));
      await waitForText(page, "格式不符");
      assert.equal(await page.$('[data-file-preview] [aria-label="下载原文件"]'), null);
      assert.equal(await page.$("[data-file-preview] iframe"), null);
      await close(page);
      await page.click(preview("report.md"));
      await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]');
      await settled(page);
      const mdFrame = await (await page.$("[data-file-preview] iframe")).contentFrame();
      assert.equal(await page.$eval("[data-file-preview] iframe", el => el.getAttribute("sandbox")), "");
      for (const selector of ["h3", "ul", "table", "pre"]) assert.ok(await mdFrame.$(selector));
      assert.equal(await mdFrame.$("img,script,a[href]"), null);
      assert.equal(await page.$("[data-file-preview] footer"), null);
      await page.click('[data-file-preview] header [aria-label="下载原文件"]');
      let saved;
      for (let i = 0; i < 50 && !saved; i++) {
        await sleep(100);
        saved = await readFile(join(dir, "report.md")).catch(() => null);
      }
      assert.deepEqual(saved, markdown);
      await close(page);
    }, options);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("模拟 Google 私有报告卡片、资料库和项目来源，拒绝迟到、已删除和跨账号结果", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const id = "cccccccc-cccc-4ccc-accc-cccccccccccc";
    const name = "Private.docx", title = "合成文件测试", at = Date.now();
    const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph("Private preview"),
      new Paragraph({ children: [new ExternalHyperlink({ link: "https://external.invalid/never", children: [new TextRun("Outside")] })] }),
    ] }] }));
    const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const file = { id, name, bytes, format: "docx", conversationId: 701, mime };
    mock.cloudReports.set(owner + "/" + id, file);
    mock.cloudRows.set(owner, { revision: 1, conversations: [{ id: 701, title, createdAt: at, messages: [
      { role: "user", text: title, instant: true, at },
      { role: "ai", text: "<p>已生成报告</p>", bodyDone: true, instant: true, at, artifacts: [
        { id, name, source: "cloud-report", extension: "docx", size: "9K" },
      ] },
    ] }] });
    const deleteId="dddddddd-dddd-4ddd-accc-dddddddddddd",deleteName="Delete preview.docx";
    const project = { id: 702, name: "合成预览项目", instruction: "", pinned: false, files: { sources: [
      { id, name, size: bytes.length, kind: "cloud", owner: "我", createdAt: at, status: "enabled" },
      {id:deleteId,name:deleteName,size:bytes.length,kind:"cloud",owner:"我",createdAt:at,status:"enabled"},
    ], artifacts: [] } };
    mock.cloudProjects.set(owner, { revision: 1, projects: [project, { ...project, id: 703, name: "另一个项目", files: {sources: [], artifacts: []} }] });
    mock.cloudProjectFiles.set(owner + "/" + id, { ...file, projectId: project.id });
    mock.cloudProjectFiles.set(owner+"/"+deleteId,{...file,id:deleteId,name:deleteName,projectId:project.id});
    await page.evaluate(({ owner, token }) => {
      localStorage.clear();
      localStorage.setItem("wb:login-session", "google:" + owner);
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
    }, { owner, token: cloudTestToken(owner) });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    await waitForText(page, title);
    assert.ok(await clickSidebarTask(page, title));
    const frame = await open(page, name);
    assert.equal(await page.$eval(preview(name), el => getComputedStyle(el).cursor), "pointer");
    assert.equal(await page.$('[data-file-preview] footer [aria-label="下载原文件"]'), null);
    assert.equal(await page.$eval('[data-file-preview] footer', el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
    assert.equal(await page.$eval('[data-file-preview] header [aria-label="下载原文件"] img', el => (el.getAttribute('data-icon-source')??el.getAttribute('src'))), "/assets/download-line-header.svg");
    const headerIcons = await page.$$eval('[data-file-preview] header button img', async images => Promise.all(images.map(async img => {
      // Read the bytes of the actual displayed asset. A data URI is already
      // present locally and need not be fetched through the offline guard.
      const source = img.src.startsWith('data:image/svg+xml,')
        ? decodeURIComponent(img.src.slice('data:image/svg+xml,'.length))
        : await (await fetch(img.src)).text();
      const svg = new DOMParser().parseFromString(source, 'image/svg+xml');
      const path = svg.querySelector('path[fill="black"]');
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 16, 16); ctx.drawImage(img, 0, 0, 16, 16);
      const pixels = ctx.getImageData(0, 0, 16, 16).data;
      return { opacity: path?.getAttribute('fill-opacity'), darkest: Math.min(...Array.from(pixels).filter((_,i) => i % 4 === 0)) };
    })));
    assert.deepEqual(headerIcons.map(icon => icon.opacity), ['0.88', '0.88', '0.88', '0.88']);
    assert.deepEqual(await page.$$eval('[data-file-preview] header button', controls => controls.map(control => control.getAttribute("aria-label"))), ["更多", "下载原文件", "全屏", "关闭预览"]);
    for (const label of ["更多", "下载原文件", "全屏", "关闭预览"]) {
      const control = '[data-file-preview] header [aria-label="' + label + '"]';
      await page.hover(control);
      assert.equal(await page.$eval(control, el => getComputedStyle(el).backgroundColor), "rgba(24, 24, 24, 0.06)");
    }

    assert.ok(headerIcons.every(icon => Math.abs(icon.darkest - 31) <= 2));
    const splitWidth = await page.$eval('[data-file-preview]', el => el.offsetWidth);
    await page.click('[data-file-preview] [aria-label="全屏"]');
    await page.waitForFunction(() => document.querySelector('[data-file-preview-wrap]').dataset.workbenchPanelFs === "on" && Math.abs(document.querySelector('[data-file-preview]').offsetWidth - document.querySelector('.chat-layout').offsetWidth) < 2);
    assert.equal(await page.$eval('[data-file-preview] [aria-label="退出全屏"] img', el => (el.getAttribute('data-icon-source')??el.getAttribute('src'))), "/assets/taskpanel-expand.svg");
    assert.equal(await page.$eval("[data-file-preview]", el => getComputedStyle(el).borderLeftColor), "rgba(0, 0, 0, 0)");
    assert.equal(await page.$('[data-file-preview] [aria-label="关闭预览"]'), null);
    assert.equal(frame.detached, false);
    await page.click('[data-file-preview] [aria-label="退出全屏"]');
    await page.waitForFunction(w => document.querySelector('[data-file-preview-wrap]').dataset.workbenchPanelFs === "off" && Math.abs(document.querySelector('[data-file-preview]').offsetWidth - w) < 2, {}, splitWidth);
    assert.equal(await page.$eval("[data-file-preview]", el => getComputedStyle(el).borderLeftColor), "rgb(242, 242, 242)");
    assert.equal(frame.detached, false);
    assert.match(await frame.evaluate(() => document.body.innerText), /Private preview/);
    assert.equal(await page.$('[data-file-preview] [title="重置缩放"]'), null);
    await page.click('[data-file-preview] [aria-label="放大"]');
    await page.waitForFunction(() => /^\d+(?:\.\d+)?%$/.test(document.querySelector(".image-viewer-zoom-hint.is-visible")?.textContent ?? ""));
    await page.click('[data-file-preview] [aria-label="缩小"]');
    await page.waitForSelector(".image-viewer-zoom-hint.is-visible", { hidden: true });

    assert.equal(await frame.$("a[href^=http]"), null);
    await close(page);
    assert.ok(await clickText(page, "资料库"));
    await page.waitForSelector(".library-view " + preview(name));
    const row = (await page.$(".library-view " + preview(name))).evaluateHandle(el => el.closest('tr'));
    const rowEl = (await row).asElement();
    assert.equal(await rowEl.evaluate(el => getComputedStyle(el).cursor), "pointer");
    await (await rowEl.$('button[aria-label^="文件操作"]')).click();
    await page.waitForSelector('[role="menu"]');
    assert.equal(await page.$('[data-file-preview]'), null);
    await page.keyboard.press('Escape');
    await (await rowEl.$('td.library-col-source')).click();
    await page.waitForSelector('[data-file-preview] footer');
    await settled(page);
    await (await rowEl.$('td:first-child')).hover();
    await page.waitForFunction(() => {
      const row = document.querySelector('.library-table tbody tr:hover');
      const cells = row && [...row.querySelectorAll('td')].filter(cell => getComputedStyle(cell).display !== 'none');
      if (!cells?.length || cells.length === 4) return false;
      const first = getComputedStyle(cells[0]), last = getComputedStyle(cells.at(-1));
      return first.borderTopLeftRadius === '8px' && last.borderTopRightRadius === '8px' && last.borderBottomRightRadius === '8px';
    }, { timeout: 5000 });
    await close(page);
    await open(page, name);
    await close(page);
    mock.cloudReportReadDelay = 1500;
    const pendingRead = page.waitForRequest(r => r.url().includes("/api/generated-reports?id=" + id));
    let onAborted;
    const aborted = new Promise(resolve => {
      onAborted = request => { if (request.url().includes("/api/generated-reports?id=" + id)) resolve(request.failure()?.errorText); };
      page.on("requestfailed", onAborted);
    });
    await page.click(preview(name));
    await page.waitForSelector("[data-file-preview]");
    await pendingRead;
    await close(page);
    try {
      assert.equal(await Promise.race([aborted, sleep(1200).then(() => "not aborted")]), "net::ERR_ABORTED");
    } finally { page.off("requestfailed", onAborted); }
    await sleep(600);
    mock.cloudReportReadDelay = 0;
    assert.equal(await page.$("[data-file-preview]"), null);
    mock.cloudReportReadFail = true;
    await page.click(preview(name));
    await waitForText(page, "无权访问");
    assert.equal(await page.$('[data-file-preview] header [aria-label="更多"]'),null);
    await close(page);
    mock.cloudReportReadFail = false;
    file.deleted_at = new Date().toISOString();
    await page.click(preview(name));
    await waitForText(page, "无权访问");
    await close(page);
    await page.click('[data-sidebar-nav-item="projects"]');
    await page.waitForSelector('main [role="button"]');
    assert.ok(await page.evaluate(name => {
      const card = [...document.querySelectorAll('main [role="button"]')].find(el => el.textContent.includes(name));
      card?.click();
      return !!card;
    }, project.name));
    await page.waitForSelector("#project-configuration");
    assert.ok(await clickText(page, "来源"));
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().includes("project-files?id="), {timeout: 10000}),
      open(page, name, "[data-project-files] "),
    ]);
    assert.match(response.url(), /projectId=702&group=sources&preview=1/);
    await page.waitForSelector('[data-file-preview] header [aria-label="更多"]');
    await page.click('[data-file-preview] header [aria-label="更多"]');
    assert.deepEqual(await page.$$eval('[role="menuitem"]',items=>items.map(item=>[item.textContent.trim(),item.disabled])),[["引用",false],["删除",false]]);
    assert.equal(await page.$eval('[role="menuitem"] img',img=>img.getAttribute("src")),"/assets/answer-quote.svg");
    assert.ok(await clickText(page,"引用"));
    await page.waitForSelector('.attachment-file[title="'+name+'"]',{visible:true});
    assert.ok(await page.$('[data-file-preview]'));
    await close(page);
    assert.ok(await clickText(page,"来源"));
    // A separately authorized project record deletes using the same project
    // confirmation and backing collection; the original record is untouched.
    await open(page,deleteName,"[data-project-files] ");
    await page.waitForSelector('[data-file-preview] header [aria-label="更多"]');
    await page.click('[data-file-preview] header [aria-label="更多"]');
    assert.ok(await clickText(page,"删除"));
    await page.waitForSelector('[role="dialog"]');
    await page.$$eval('[role="dialog"] button',buttons=>buttons.find(b=>b.textContent.trim()==="确定").click());
    await page.waitForSelector('[data-file-preview]',{hidden:true});
    await page.waitForSelector('[data-project-file="'+deleteId+'"]',{hidden:true});
    assert.ok(await page.$('[data-project-file="'+id+'"]'));
    const sourceRow = '[data-project-file="' + id + '"]';
    assert.equal(await page.$eval(sourceRow, el => getComputedStyle(el).cursor), "pointer");
    await page.hover(sourceRow);
    await page.click(sourceRow + ' button[aria-label^="文件操作"]');
    await page.waitForSelector('[aria-label="来源文件操作"]');
    assert.equal(await page.$('[data-file-preview]'), null);
    await page.keyboard.press('Escape');
    await page.click(sourceRow + ' td:nth-child(2)');
    await page.waitForSelector('[data-file-preview] footer');
    await close(page);
    await page.focus('[data-project-files] ' + preview(name));
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-file-preview] footer');

    // Simulate a navigation dispatched while the pane is open.
    assert.ok(await clickText(page, "另一个项目"));
    await page.waitForSelector("[data-file-preview]", { hidden: true });
    await page.waitForFunction(() => Array.from(document.querySelectorAll("p.font-bold")).some(el => el.innerText === "另一个项目"));
    assert.ok(await clickText(page, "合成预览项目"));
    await page.waitForSelector("#project-configuration");
    assert.ok(await clickText(page, "来源"));
    await open(page, name, "[data-project-files] ");
    await page.evaluate(() => {
      localStorage.setItem("wb:login-session", "google:other");
      dispatchEvent(new StorageEvent("storage", { key: "wb:login-session", newValue: "google:other" }));
    });
    await page.waitForSelector("[data-file-preview]", { hidden: true });
  }, { ...options, login: false, modelAutostart: false, ready: async () => {} });
});

test("Google 私有 EML/真实 CFBF MSG 邮件阅读、原件及附件下载和账户隔离", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bluecloud-mail-preview-"));
  try {
    await withPage(browser, app, async ({ page, mock }) => {
      const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", projectId = 704, at = Date.now();
      const entries = [
        { id: "cccccccc-cccc-4ccc-accc-ccccccccccc1", name: "Mail.eml", bytes: makeEml(), mime: "message/rfc822", label: "EML" },
        { id: "cccccccc-cccc-4ccc-accc-ccccccccccc2", name: "Outlook.msg", bytes: makeMsg(), mime: "application/vnd.ms-outlook", label: "MSG" },
        { id: "cccccccc-cccc-4ccc-accc-ccccccccccc3", name: "Broken.msg", bytes: Buffer.from("Not an Outlook message"), mime: "application/vnd.ms-outlook", label: "broken" },
        { id: "cccccccc-cccc-4ccc-accc-ccccccccccc4", name: "NoAttachment.eml", bytes: makeNoAttachmentEml(), mime:"message/rfc822", label:"noAttachments" },
        { id: "cccccccc-cccc-4ccc-accc-ccccccccccc5", name: "TwoAttachments.eml", bytes: makeTwoAttachmentEml(), mime:"message/rfc822", label:"twoAttachments" },
      ];
      mock.cloudProjects.set(owner, { revision: 1, projects: [{ id: projectId, name: "合成邮件项目", instruction: "", pinned: false, files: { artifacts: [], sources: entries.map(f => ({ id:f.id, name:f.name, size:f.bytes.length, kind:"cloud", owner:"我", createdAt:at, status:"enabled" })) } }] });
      for (const file of entries) mock.cloudProjectFiles.set(owner+"/"+file.id, { ...file, projectId });
      await page.evaluate(({ owner, token }) => {
        localStorage.clear(); localStorage.setItem("wb:login-session", "google:" + owner); localStorage.setItem("wb:demo-mode", "off");
        localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
      }, { owner, token: cloudTestToken(owner) });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(CHAT_TEXTAREA);
      await page.click('[data-sidebar-nav-item="projects"]');
      await page.waitForSelector('main [role="button"]');
      assert.ok(await page.evaluate(() => { const card = [...document.querySelectorAll('main [role="button"]')].find(el => el.textContent.includes("合成邮件项目")); card?.click(); return !!card; }));
      await page.waitForSelector("#project-configuration");
      assert.ok(await clickText(page, "来源"));
      const client = await page.createCDPSession();
      await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
      const download = async name => {
        let bytes;
        for (let i=0;i<60&&!bytes;i++){await sleep(100); bytes=await readFile(join(dir,name)).catch(()=>null);}
        assert.ok(bytes, name+" not downloaded");
        return bytes;
      };
      await page.click('[data-project-files] '+preview("Mail.eml"));
      await page.waitForSelector("[data-file-preview]");
      await close(page);
      assert.equal(await page.$("[data-file-preview]"), null);
      for (const file of entries.slice(0,2)) {
        const [response] = await Promise.all([page.waitForResponse(r => r.url().includes("project-files?id="+file.id)), page.click('[data-project-files] '+preview(file.name))]);
        assert.match(response.url(), /projectId=704&group=sources&preview=1/);
        await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]');
        await settled(page);
        const frame = await (await page.$("[data-file-preview] iframe")).contentFrame();
        const header=await frame.$eval(".email-header", el => el.innerText);
        assert.ok(header.includes("Synthetic "+file.label+" preview"));
        assert.ok(header.includes("sender@example.invalid"));
        assert.ok(header.includes("recipient@example.invalid"));
        assert.match(header,/2026/);
        const texts = [await frame.evaluate(()=>document.body.innerText), ...await Promise.all(frame.childFrames().map(f=>f.evaluate(()=>document.body.innerText)))];
        assert.ok(texts.join(" ").includes("Synthetic "+file.label+" body."));
        for(const embedded of frame.childFrames()) assert.equal(await embedded.$('script[src],img[src^="http"],a[href^="http"]'), null);
        assert.equal(await page.$("[data-file-preview] footer"), null);
        assert.equal(await frame.$eval(".body-tabs",el=>getComputedStyle(el).display), "none");
        assert.equal(await frame.$eval(".email-header>span",el=>getComputedStyle(el).display), "none");
        assert.equal(await frame.$eval(".attachment-item",el=>el.getBoundingClientRect().height),56);
        assert.equal(await frame.$eval(".attachment-item span svg",el=>el.getBoundingClientRect().width),32);
        const layout = await frame.evaluate(() => {
          const box = selector => document.querySelector(selector).getBoundingClientRect();
          const labels=[...document.querySelectorAll(".email-meta p strong")];
          const cards=[...document.querySelectorAll(".attachment-item")].map(el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width]});
          return { title:box(".email-header h2").x, header:box(".email-header").x, attachment:box(".attachment-title").x,
            panel:box(".attachment-panel").x, panelRight:box(".attachment-panel").right, body:box(".email-message-content").x,
            after:box(".attachment-panel").y>=box(".email-message-content").bottom-1,
            labels:labels.map(el=>({x:el.getBoundingClientRect().x,weight:getComputedStyle(el).fontWeight,color:getComputedStyle(el).color,value:getComputedStyle(el.parentElement).color})),
            heading:document.querySelector(".attachment-title strong").textContent,
            headingCount:getComputedStyle(document.querySelector(".attachment-title>span")).display,
            panelBg:getComputedStyle(document.querySelector(".attachment-panel")).backgroundColor,
            lines:[getComputedStyle(document.querySelector(".email-header")).borderBottomWidth,getComputedStyle(document.querySelector(".attachment-panel")).borderTopWidth],
            cards };
        });
        for(const x of [layout.header,layout.attachment,layout.panel,layout.body,...layout.labels.map(x=>x.x)]) assert.ok(Math.abs(x-layout.title)<1.1);
        assert.equal(layout.after,true);
        assert.ok(layout.labels.every(x=>x.weight==="400"&&x.color==="rgba(24, 24, 24, 0.6)"&&x.value==="rgba(24, 24, 24, 0.88)"));
        assert.equal(await frame.$eval(".email-header h2",el=>getComputedStyle(el).fontSize),"20px");
        assert.equal(await frame.$eval(".email-meta p",el=>getComputedStyle(el).fontSize),"14px");
        assert.equal(await frame.$eval(".email-header",el=>getComputedStyle(el).borderBottomColor),"rgb(242, 242, 242)");
        assert.equal(await frame.$eval(".attachment-item",el=>getComputedStyle(el).backgroundColor),"rgba(24, 24, 24, 0.04)");
        assert.equal(await frame.$eval(".attachment-item strong",el=>getComputedStyle(el).color),"rgba(24, 24, 24, 0.88)");
        assert.equal(layout.heading,file.label==="EML"?"4 个附件":"1 个附件");
        assert.equal(layout.headingCount,"none");assert.equal(layout.panelBg,"rgb(255, 255, 255)");
        if(file.label==="MSG")assert.ok(Math.abs(layout.cards[0][0]+layout.cards[0][2]-layout.panelRight)<1);
        assert.deepEqual(layout.lines,["1px","1px"]);
        assert.equal(await frame.$eval(".attachment-item span svg linearGradient stop",el=>el.getAttribute("stop-color")),"#4B99FF");
        if(file.label==="EML"){
          assert.equal(await frame.$eval("iframe.email-html",el=>el.getAttribute("sandbox")),"");
          assert.ok(await frame.$eval("iframe.email-html",el=>el.getBoundingClientRect().height)<180);
          const inner=frame.childFrames().find(f=>f.url()==="about:srcdoc");
          assert.ok(inner);
          assert.equal(await inner.$eval("body",el=>getComputedStyle(el).color),"rgba(24, 24, 24, 0.88)");
          assert.equal(await inner.$eval("body",el=>getComputedStyle(el).fontSize),"16px");
          const boundary=await inner.evaluate(()=>{let topDenied=false,storageDenied=false;try{top.document}catch{topDenied=true}try{localStorage.getItem("test")}catch{storageDenied=true}return {topDenied,storageDenied}});
          assert.deepEqual(boundary,{topDenied:true,storageDenied:true});
          await page.click('[data-file-preview] [aria-label="全屏"]');
          await frame.waitForFunction(()=>{const r=document.querySelector(".email-viewer").getBoundingClientRect();return Math.abs(r.width-800)<1&&Math.abs(r.x-(innerWidth-r.width)/2)<1});
          const grid=await frame.$$eval(".attachment-item",els=>els.map(el=>el.getBoundingClientRect().y));
          assert.ok(Math.abs(grid[0]-grid[1])<1&&Math.abs(grid[1]-grid[2])<1&&grid[3]>grid[2]);
          assert.ok(await frame.evaluate(()=>Math.abs(document.querySelectorAll(".attachment-item")[2].getBoundingClientRect().right-document.querySelector(".attachment-panel").getBoundingClientRect().right)<1));
          await page.click('[data-file-preview] [aria-label="退出全屏"]');
          await settled(page);
          await page.setViewport({width:920,height:820});
          await frame.waitForFunction(()=>document.querySelector(".email-viewer").getBoundingClientRect().width<408);
          const narrow=await frame.$$eval(".attachment-item",els=>els.map(el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.right]}));
          assert.ok(narrow.every((r,i)=>!i||(r[0]===narrow[i-1][0]&&r[1]>narrow[i-1][1])));
          const frameWidth=await frame.evaluate(()=>innerWidth);assert.ok(narrow.every(r=>r[2]<=frameWidth));
          assert.ok(await frame.evaluate(()=>[...document.querySelectorAll(".attachment-item")].every(el=>Math.abs(el.getBoundingClientRect().right-document.querySelector(".attachment-panel").getBoundingClientRect().right)<1)));
          await page.setViewport({width:1440,height:900});
          await settled(page);
        }

        const openAttachment = async name => {
          for (const button of await frame.$$(".attachment-item")) {
            if (await button.$eval("strong",el=>el.textContent) === name) {
              await button.click(); break;
            }
          }
          await page.waitForFunction(name=>document.querySelector('[data-file-preview] header span[title]')?.textContent===name,{},name);
        };
        const returnMail = async () => {
          await page.click('[data-file-preview] header [aria-label="关闭预览"]');
          await page.waitForFunction(name=>document.querySelector('[data-file-preview] header span[title]')?.textContent===name,{},file.name);
          assert.equal(frame.detached,false);
        };
        await openAttachment("note.txt");
        await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]');
        assert.equal(await page.$('[data-file-preview] header [aria-label="更多"]'),null);
        const textFrame = await (await page.$('[data-file-preview] iframe')).contentFrame();
        assert.equal(await textFrame.$eval("pre",el=>el.textContent),mailAttachment.toString());
        assert.equal(await page.$eval('[data-file-preview] iframe',el=>el.getAttribute("sandbox")),"");
        assert.equal(await page.$('[data-file-preview] footer'),null);
        await page.click('[data-file-preview] header [aria-label="下载原文件"]');
        assert.deepEqual(await download("note.txt"),mailAttachment);
        await rm(join(dir,"note.txt"));
        await returnMail();
        if (file.label === "EML") {
          assert.equal(await frame.$$eval(".attachment-item",items=>items.length),4);
          await openAttachment("report.pdf");
          await page.waitForSelector('[data-file-preview] footer');
          const attachedPdf=await (await page.$('[data-file-preview] iframe')).contentFrame();
          await attachedPdf.waitForSelector(".pdfViewer canvas");
          await attachedPdf.waitForFunction(()=>Math.abs(document.querySelector(".pdfViewer .page").getBoundingClientRect().top-24)<1);
          assert.equal(await page.$eval('[data-file-preview] [aria-label="下一页"] img',el=>(el.getAttribute("data-icon-source")??el.getAttribute("src"))),"/assets/preview-direction-down.svg");
          await page.click('[data-file-preview] header [aria-label="下载原文件"]');
          assert.deepEqual(await download("report.pdf"),makeMailPdf());
          await returnMail();
          await openAttachment("info.dat");
          await waitForText(page,"暂不支持预览此文件");
          await page.click('[data-file-preview] header [aria-label="下载原文件"]');
          assert.deepEqual(await download("info.dat"),unknownMailAttachment);
          await returnMail();
          await openAttachment("broken.pdf");
          await page.waitForSelector('[data-file-preview] [role="alert"]');
          assert.equal(await page.$('[data-file-preview] header [aria-label="下载原文件"]'),null);
          await returnMail();
        }
        await page.click('[data-file-preview] header [aria-label="下载原文件"]');
        assert.deepEqual(await download(file.name), file.bytes);
        await close(page);
      }
      await page.click('[data-project-files] '+preview("NoAttachment.eml"));
      await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]');
      const emptyFrame=await (await page.$('[data-file-preview] iframe')).contentFrame();
      assert.equal(await emptyFrame.$eval(".attachment-panel",el=>getComputedStyle(el).display),"none");
      assert.match(await emptyFrame.evaluate(()=>document.body.innerText),/An email with no attachments/);
      await close(page);
      await page.click('[data-project-files] '+preview("TwoAttachments.eml"));
      await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]');
      const twoFrame=await (await page.$('[data-file-preview] iframe')).contentFrame();
      assert.equal(await twoFrame.$eval(".attachment-title strong",el=>el.textContent),"2 个附件");
      assert.ok(await twoFrame.evaluate(()=>{const cards=[...document.querySelectorAll(".attachment-item")].map(el=>el.getBoundingClientRect());const panel=document.querySelector(".attachment-panel").getBoundingClientRect();return cards.length===2&&Math.abs(cards[0].width-cards[1].width)<1&&Math.abs(cards[0].top-cards[1].top)<1&&Math.abs(cards[1].right-panel.right)<1}));
      await close(page);
      await page.click('[data-project-files] '+preview("Broken.msg"));
      await page.waitForSelector('[data-file-preview] [role="alert"]');
      assert.equal(await page.$('[data-file-preview] header [aria-label="下载原文件"]'), null);
      await close(page);
      await page.click('[data-project-files] '+preview("Outlook.msg"));
      await page.waitForSelector('[data-file-preview] header [aria-label="下载原文件"]');
      const accountFrame=await (await page.$('[data-file-preview] iframe')).contentFrame();
      await accountFrame.click(".attachment-item");
      await page.waitForFunction(()=>document.querySelector('[data-file-preview] header span[title]')?.textContent==="note.txt");
      await page.evaluate(() => {
        localStorage.setItem("wb:login-session", "google:other");
        dispatchEvent(new StorageEvent("storage", {key:"wb:login-session",newValue:"google:other"}));
      });
      await page.waitForSelector("[data-file-preview]", { hidden:true });
    }, { ...options, login: false, modelAutostart: false, ready: async () => {} });
  } finally { await rm(dir,{ recursive:true,force:true }); }
});

// Small OOXML packages with real relationships and two independently selectable parts.
async function office(slides, count=2) {
  const zip = new JSZip();
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const xml = "http://schemas.openxmlformats.org/";
  const mime = "application/vnd.openxmlformats-officedocument.";
  const [dir, main, type, part] = slides
    ? ["ppt", "presentation", "presentationml", "slide"] : ["xl", "workbook", "spreadsheetml", "worksheet"];
  const ns = xml + type + "/2006/main";
  const parts = Array.from({length:slides?count:2},(_,i)=>i+1);
  const target = i => `${part}s/${part}${i}.xml`;
  const rels = items => `<Relationships xmlns="${xml}package/2006/relationships">${items.map(([kind, path], i) =>
    `<Relationship Id="rId${i + 1}" Type="${rel}/${kind}" Target="${path}"/>`).join("")}</Relationships>`;
  zip.file("_rels/.rels", rels([["officeDocument", dir + "/" + main + ".xml"]]));
  zip.file(dir + "/_rels/" + main + ".xml.rels", rels(parts.map(i => [part, target(i)])));
  zip.file("[Content_Types].xml", `<Types xmlns="${xml}package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/${dir}/${main}.xml" ContentType="${mime}${type}.${slides ? "presentation" : "sheet"}.main+xml"/>
    ${parts.map(i => `<Override PartName="/${dir}/${target(i)}" ContentType="${mime}${type}.${part}+xml"/>`).join("")}</Types>`);
  zip.file(dir + "/" + main + ".xml", slides
    ? `<p:presentation xmlns:p="${ns}" xmlns:r="${rel}"><p:sldIdLst>${parts.map(i=>`<p:sldId id="${255+i}" r:id="rId${i}"/>`).join("")}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`
    : `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="Costs" sheetId="2" r:id="rId2"/></sheets></workbook>`);
  for (const i of parts) zip.file(dir + "/" + target(i), slides
    ? `<p:sld xmlns:p="${ns}" xmlns:a="${xml}drawingml/2006/main"><p:cSld><p:spTree><p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="20000" y="20000"/><a:ext cx="4000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Preview ${i}</a:t></a:r></a:p></p:txBody>
      </p:sp></p:spTree></p:cSld></p:sld>`
    : `<worksheet xmlns="${ns}"><dimension ref="A1"/><sheetData><row r="1"><c r="A1" t="n"><v>${i * 100}</v></c></row></sheetData></worksheet>`);
  return zip.generateAsync({ type: "base64" });
}

test("本地 Office Worker 切换工作表、幻灯片，拒绝宏文件", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    const sheet = await office(false);
    const macro = await JSZip.loadAsync(sheet, {base64: true});
    macro.file("xl/vbaProject.bin", "inert test marker");
    await upload(page, [["book.xlsx", sheet], ["deck.pptx", await office(true)], ["macro.xlsx", await macro.generateAsync({type:"base64"})]]);
    const workbook = await open(page, "book.xlsx");
    await workbook.waitForSelector(".sheet-tab.active");
    assert.equal(await page.$("[data-file-preview] footer"), null);
    assert.equal(await page.$eval('[data-file-preview] header [aria-label="下载原文件"] img', el => (el.getAttribute("data-icon-source")??el.getAttribute("src"))), "/assets/download-line-header.svg");
    await workbook.click(".sheet-tab:not(.active)");
    await workbook.waitForFunction(() => document.querySelector(".sheet-tab.active")?.textContent === "Costs");
    const deck = await open(page, "deck.pptx");
    assert.equal(await page.$eval('[data-file-preview] [aria-label="下一页"] img',el=>(el.getAttribute("data-icon-source")??el.getAttribute("src"))),"/assets/preview-direction-down.svg");
    assert.equal(await page.$eval('[data-file-preview] footer', el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
    assert.ok(workbook.detached);
    await deck.waitForFunction(() => document.body.innerText.includes("Preview"));
    assert.equal(await deck.$eval(".flyfish-pptx-content .slide",el=>getComputedStyle(el).boxShadow),"rgba(24, 24, 24, 0.16) 0px 0px 24px 0px");
    assert.equal(await page.$('[data-file-preview] [title="重置缩放"]'), null);
    assert.equal(await page.$(".image-viewer-zoom-hint.is-visible"), null);
    await deck.waitForSelector(".ppt-file-navigation button");
    await deck.waitForFunction(()=>[...document.querySelectorAll("[data-ppt-thumbnail-page]")].every(el=>el.dataset.ready==="true"));
    const thumbs=await deck.$$eval("[data-ppt-thumbnail-page]",nodes=>nodes.map(el=>[el.offsetWidth,el.offsetHeight,el.shadowRoot?.querySelector(".slide")?.textContent]));
    assert.deepEqual(thumbs,[[120,68,"Preview 1"],[120,68,"Preview 2"]]);
    await deck.evaluate(()=>document.fonts.load('14px "TCloudNumber:Regular"'));
    assert.equal(await deck.$eval(".ppt-file-navigation button span", el=>getComputedStyle(el).fontFamily.split(",")[0].replace(/"/g,"")), "TCloudNumber:Regular");
    assert.equal(await deck.evaluate(()=>[...document.fonts].some(font=>font.family.replace(/"/g,"")==="TCloudNumber:Regular"&&font.status==="loaded")),true);
    assert.equal(await deck.$eval(".ppt-file-navigation", el=>getComputedStyle(el).backgroundColor),"rgb(255, 255, 255)");
    const centered = async inset => page.waitForFunction(inset=>{
      const outer=document.querySelector("[data-file-preview] iframe")?.getBoundingClientRect(),bar=document.querySelector("[data-file-preview] footer .preview-toolbar")?.getBoundingClientRect();
      const hint=document.querySelector("[data-file-preview] .image-viewer-zoom-hint")?.getBoundingClientRect();
      return outer&&bar&&hint&&Math.abs((bar.left+bar.right)/2-(outer.left+outer.right+inset)/2)<1.5 &&
        Math.abs((hint.left+hint.right)/2-(outer.left+outer.right+inset)/2)<1.5;
    },{},inset);
    await centered(168);
    await deck.click('.ppt-file-navigation button[aria-label="第 2 页"]');
    await deck.waitForSelector('.ppt-file-navigation button[aria-label="第 2 页"][aria-current="page"]');
    await waitForText(page,"2 / 2");
    await deck.click('.ppt-file-navigation button[aria-label="第 1 页"]');
    await waitForText(page,"1 / 2");
    const originalWidth = await page.$eval("[data-file-preview]", el => el.offsetWidth);
    const slideBounds = () => deck.$eval(".flyfish-pptx-slide-slot .slide", el => {
      const { width, height, left, right } = el.getBoundingClientRect();
      return { width, height, left, right, viewport: innerWidth };
    });
    const initial = await slideBounds();
    const dragTo = async target => {
      const currentWidth = await page.$eval("[data-file-preview]", el => el.offsetWidth);
      const resize = await (await page.$('[aria-label="调整文件预览宽度"]')).boundingBox();
      const x = resize.x + resize.width / 2, y = resize.y + resize.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - (target - currentWidth), y, { steps: 5 });
      await page.mouse.up();
      await page.waitForFunction(target => Math.abs(document.querySelector("[data-file-preview]").offsetWidth - target) < 2, {}, target);
    };
    await dragTo(780);
    // PPTX uses 100% as a relative fit scale, not physical pixel size.
    // Assert the actual slide grows with the viewport and preserves its aspect ratio.
    await deck.waitForFunction(({ original, delta }) => {
      const slide = document.querySelector(".flyfish-pptx-slide-slot .slide");
      const r = slide?.getBoundingClientRect();
      return r && Math.abs(r.width - original.width - delta) < 2 &&
        Math.abs(r.width / r.height - 16 / 9) < 0.01 && r.left >= -1 && r.right <= innerWidth + 1;
    }, {}, { original: initial, delta: 780 - originalWidth });
    assert.equal(await page.$(".image-viewer-zoom-hint.is-visible"), null);
    await dragTo(520);
    await deck.waitForFunction(()=>getComputedStyle(document.querySelector(".ppt-file-navigation")).display==="none");
    await centered(0);
    await dragTo(780);
    await deck.waitForFunction(()=>getComputedStyle(document.querySelector(".ppt-file-navigation")).display==="flex");
    await centered(168);
    await page.click('[data-file-preview] [aria-label="下一页"]');
    await waitForText(page, "2 / 2");
    const fitBeforeZoom = await slideBounds();
    await page.click('[data-file-preview] [aria-label="放大"]');
    await deck.waitForFunction(before => document.querySelector(".flyfish-pptx-slide-slot .slide").getBoundingClientRect().width > before + 20, {}, fitBeforeZoom.width);
    await page.waitForFunction(() => /^\d+(?:\.\d+)?%$/.test(document.querySelector(".image-viewer-zoom-hint.is-visible")?.textContent ?? ""));
    await centered(168);
    const manualBounds = await slideBounds();
    const manualScale = manualBounds.width / fitBeforeZoom.width;
    await dragTo(700);
    // The native viewer retains the user's relative zoom multiplier on resize.
    // Absolute pixel size changes with the fitted viewport, so test the ratio.
    await deck.waitForFunction(({ multiplier, fitWidth }) => {
      const r = document.querySelector(".flyfish-pptx-slide-slot .slide")?.getBoundingClientRect();
      return r && Math.abs(r.width / fitWidth - multiplier) < 0.015 &&
        Math.abs(r.width / r.height - 16 / 9) < 0.01 && r.width > fitWidth;
    }, {}, { multiplier: manualScale, fitWidth: fitBeforeZoom.width - 80 });
    await close(page);
    await upload(page,[["long-deck.pptx",await office(true,20)]]);
    const longDeck=await open(page,"long-deck.pptx");
    await longDeck.waitForSelector(".ppt-file-navigation button");
    await longDeck.waitForFunction(()=>document.querySelectorAll("[data-ppt-thumbnail-page]").length===20&&document.querySelector('[data-ppt-thumbnail-page="1"]')?.dataset.ready==="true");
    assert.equal(await longDeck.$eval('[data-ppt-thumbnail-page="20"]',el=>el.dataset.ready),undefined,"offscreen thumbnail is not rendered eagerly");
    await longDeck.$eval(".ppt-file-navigation",el=>el.scrollTop=el.scrollHeight);
    await longDeck.waitForFunction(()=>document.querySelector('[data-ppt-thumbnail-page="20"]')?.dataset.ready==="true");
    assert.equal(await longDeck.$eval('[data-ppt-thumbnail-page="20"]',el=>el.shadowRoot?.querySelector(".slide")?.textContent),"Preview 20");
    await longDeck.click('.ppt-file-navigation button[aria-label="第 20 页"]');
    await waitForText(page,"20 / 20");
    await close(page);
    await page.click(preview("macro.xlsx"));
    await waitForText(page, "暂不支持预览");
    assert.ok(await page.$('[data-file-preview] header [aria-label="下载原文件"]'));
    assert.equal(await page.$("[data-file-preview] footer"), null);
    assert.equal(await page.$("[data-file-preview] iframe"), null);
  }, options);
});

test("单张图片右栏无翻页或缩略图，Escape 归焦；文档右侧仍可调宽", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    const doc = await Packer.toBuffer(new Document({sections:[{children:[new Paragraph("Right pane")] }]}));
    await upload(page, [["Single.png"], ["Pane.docx",doc.toString('base64')]]);
    await page.click(preview("Single.png"));
    await page.waitForFunction(() => document.querySelector('.image-viewer-original')?.naturalWidth === 900);
    assert.equal(await page.$('.image-viewer-counter'),null);
    assert.equal(await page.$('.image-viewer-thumbnails'),null);
    assert.equal(await page.$('.image-viewer-arrows'),null);
    for (let i=0;i<8;i++) await page.keyboard.press('-');
    await page.waitForSelector('[data-image-viewer] [aria-label="缩小"]:disabled');
    for (let i=0;i<15;i++) await page.keyboard.press('+');
    await page.waitForSelector('[data-image-viewer] [aria-label="放大"]:disabled');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-image-viewer]',{hidden:true});
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '预览 Single.png');
    const frame = await open(page, "Pane.docx");
    await frame.waitForFunction(() => document.body.innerText.includes('Right pane'));
    assert.equal(await frame.$eval('section.docx',el=>getComputedStyle(el).boxShadow),'none');
    const width = expected => page.waitForFunction(expected => {
      const panel = document.querySelector("[data-file-preview]");
      return Math.abs(panel.offsetWidth - (expected || document.querySelector(".chat-layout").offsetWidth / 2)) < 2;
    }, { timeout: 3000 }, expected);
    await width(0);
    assert.equal(await page.$('dialog[open], [aria-modal="true"]'), null);
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.type("hello");
    assert.equal(await page.$eval(CHAT_TEXTAREA, n => n.value), "hello");
    const handle = await page.$('[aria-label="调整文件预览宽度"]');
    const box = await handle.boundingBox();
    const move = x => page.mouse.move(x, box.y + box.height / 2, { steps: 5 });
    await move(box.x + box.width / 2);
    await page.mouse.down();
    await move(1140);
    await width(320);
    await move(940);
    await width(500);
    await move(1340);
    await page.waitForFunction(() => document.querySelector("[data-workbench-panel-wrap]").offsetWidth === 0);
    assert.equal(await handle.evaluate(el => el.hasPointerCapture(1)), true);
    await move(940);
    await width(500);
    assert.equal(await handle.evaluate(el => el.hasPointerCapture(1)), true);
    await page.mouse.up();
    await page.setViewport({ width: 640, height: 800 });
    await width(320);
    await page.setViewport({ width: 390, height: 800 });
    await width(390);
    await page.click('[data-file-preview] [aria-label="返回"]');
    await page.waitForSelector("[data-file-preview]", { hidden: true });
    await page.setViewport({ width: 1440, height: 900 });
    await page.waitForFunction(() => document.querySelector("[data-workbench-panel-wrap]").offsetWidth === 0);
    await open(page, "Pane.docx");
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-file-preview]", { hidden: true });
    assert.ok(await page.$(preview("Single.png")));
  }, options);
});

test("产物下载提示离开卡片、滚动或换卡片时不漂到页面左上角", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const title = "下载提示验收", at = Date.now();
    const ids = ["cccccccc-cccc-4ccc-accc-cccccccccccc", "dddddddd-dddd-4ddd-addd-dddddddddddd"];
    await page.evaluate(({title,at,ids})=>localStorage.setItem("bluecloud.demo.bluecloud.app.conversations",JSON.stringify([{id:701,title,createdAt:at,messages:[
      {role:"user",text:title,instant:true,at},
      {role:"ai",text:"<p>已生成报告</p>",bodyDone:true,instant:true,at,artifacts:ids.map((id,i)=>({id,name:`Report-${i}.docx`,extension:"docx",size:"9K"}))},
    ]}])),{title,at,ids});
    await page.reload({waitUntil:"domcontentloaded"}); await page.waitForSelector(CHAT_TEXTAREA); await waitForText(page,title); assert.ok(await clickSidebarTask(page,title));
    const card = id=>`[data-artifact-id="${id}"]`;
    const trigger = id=>card(id)+' [aria-label="下载"]';
    async function show(id) {
      await page.waitForSelector(card(id),{visible:true}); await page.hover(card(id)); await page.waitForSelector(trigger(id),{visible:true}); await page.hover(trigger(id));
      await page.waitForFunction(()=>[...document.querySelectorAll('[data-radix-popper-content-wrapper]')].some(el=>el.textContent.trim()==="下载下载" || el.textContent.trim()==="下载"));
      return await (await page.$(trigger(id))).boundingBox();
    }
    async function observe(action, label) {
      await page.evaluate(()=>{window.__artifactTipFrames=[];const end=performance.now()+260;function frame(){const visible=[...document.querySelectorAll('[data-radix-popper-content-wrapper]')].filter(el=>el.textContent.includes('下载')&&getComputedStyle(el).visibility!=="hidden"&&el.getBoundingClientRect().width>0).map(el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};});window.__artifactTipFrames.push(visible);if(performance.now()<end)requestAnimationFrame(frame);}requestAnimationFrame(frame);});
      await action(); await sleep(300);
      const frames=await page.evaluate(()=>window.__artifactTipFrames); const wrong=frames.flat().filter(r=>r.x<100&&r.y<100);
      assert.deepEqual(wrong,[],`${label}: ${JSON.stringify(wrong)}`);
      assert.equal(await page.$$eval('[data-radix-popper-content-wrapper]',els=>els.filter(el=>el.textContent.includes('下载')&&getComputedStyle(el).visibility!=="hidden").length),0);
    }
    let r=await show(ids[0]); await observe(()=>page.mouse.move(r.x+r.width/2,r.y+r.height+65),"向下离开");
    r=await show(ids[1]); await observe(()=>page.mouse.move(20,r.y),"移动到导航栏");
    r=await show(ids[0]); await observe(async()=>{await page.mouse.wheel({deltaY:130});await page.mouse.move(r.x-90,r.y+80);},"滚动离开");
    await show(ids[1]);
  }, options);
});


test("长 DOCX 无显式分页时按原纸张尺寸自动分页且保留完整内容", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const paragraphs = Array.from({length: 100}, (_, i) => new Paragraph({text: `Long document paragraph ${String(i + 1).padStart(3, "0")} — original text`, spacing: {after: 200}}));
    const bytes = await Packer.toBuffer(new Document({sections: [{properties:{page:{size:{width:11906,height:16838},margin:{top:1440,bottom:1440,left:1440,right:1440}}},children:paragraphs}]}));
    await upload(page, [["long-document.docx", bytes.toString("base64")]]);
    const frame = await open(page, "long-document.docx");
    await frame.waitForFunction(() => document.querySelectorAll("section.docx").length > 1);
    const actual = await frame.$$eval("section.docx", pages => pages.map(p => ({text:p.textContent,width: p.style.width, height:p.style.minHeight})));
    for (let i = 1; i <= 100; i++) {
      const needle = `Long document paragraph ${String(i).padStart(3, "0")} — original text`;
      assert.equal(actual.filter(p => p.text.includes(needle)).length, 1, needle);
    }
    assert.ok(actual.every(p => p.width === actual[0].width && p.height === actual[0].height));
    await page.waitForFunction(() => document.querySelector("[data-file-preview] footer")?.textContent.includes("/"));
    await close(page);
    assert.equal(mock.calls.length, 0);
  }, options);
});

test("DOCX 初始自动适宽与面板调整", async () => {
  await withPage(browser, app, async ({page,mock}) => {
    const entries = await Promise.all([["portrait",11906,16838],["landscape",16838,11906],["wide",30000,12000]].map(async ([name,width,height])=>{
      const bytes=await Packer.toBuffer(new Document({sections:[{properties:{page:{size:{width,height},margin:{top:1440,bottom:1440,left:1440,right:1440}}},children:[new Paragraph({text:"Synthetic "+name+" document"})]}]}));
      return [name+".docx",bytes.toString("base64")];
    }));
    await upload(page, entries);
    for(const [name] of entries) {
      const frame=await open(page,name);
      await frame.waitForSelector(".docx-page-frame section.docx");
      await sleep(300);
      const geometry=()=>frame.evaluate(()=>{const p=document.querySelector("section.docx"), v=document.querySelector(".docx-fit-viewer"), b=p.getBoundingClientRect(), w=v.getBoundingClientRect();return {left:b.left-w.left,right:w.right-b.right,width:b.width,viewport:v.clientWidth,scrollWidth:v.scrollWidth,style:p.style.transform,pageWidth:p.offsetWidth,innerWidth:innerWidth};});
      const fit=async label=>{
        const g=await geometry();
        assert.ok(g.left>=13 && g.right>=13, label+" gutters: "+JSON.stringify(g));
        assert.ok(g.scrollWidth<=g.viewport+1, label+" overflow: "+JSON.stringify(g));
        assert.ok(Math.abs(g.width-Math.min(g.pageWidth,g.viewport-28))<2, label+" sizing: "+JSON.stringify(g));
        return g;
      };
      await fit(name+" initial");
      if(name==="wide.docx") {
        const handle=await page.$('[aria-label="调整文件预览宽度"]');
        const box=await handle.boundingBox();
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
        await page.mouse.down();
        await page.mouse.move(940,box.y+box.height/2,{steps:5});
        await page.mouse.up();
        await page.waitForFunction(()=>Math.abs(document.querySelector("[data-file-preview]").offsetWidth-500)<2);
        await sleep(300);
        await fit(name+" dragged");
      }
      await page.click('[data-file-preview] [aria-label="全屏"]');
      await page.waitForFunction(() => document.querySelector("[data-file-preview-wrap]").dataset.workbenchPanelFs === "on");await sleep(300);await fit(name+" fullscreen");
      await page.click('[data-file-preview] [aria-label="退出全屏"]');
      await settled(page);await sleep(300);
      await page.setViewport({width:640,height:800});await sleep(300);const narrow=await fit(name+" narrow");
      await page.click('[data-file-preview] [aria-label="放大"]');
      await sleep(300);
      const zoomed=await geometry();
      assert.ok(zoomed.width>narrow.width+5, name+" explicit zoom");
      assert.ok(zoomed.scrollWidth>zoomed.viewport, name+" explicit zoom remains scrollable");
      assert.match(await frame.evaluate(()=>document.querySelector("section.docx").textContent),/Synthetic/);
      await page.click('[data-file-preview] [aria-label="缩小"]');
      await sleep(300);
      await fit(name+" zoom back to auto");
      await page.setViewport({width:1440,height:900});await sleep(400);await settled(page);await close(page);
    }
    assert.equal(mock.calls.length,0);
  },options);
});
