import JSZip from "jszip";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { Document, Paragraph, Packer, ExternalHyperlink, TextRun } from "docx";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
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
  await page.waitForSelector("[data-file-preview] footer", { timeout: 15000 });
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
    await page.waitForSelector(".yarl__thumbnails_thumbnail");
    await settled(page);
    assert.match(await page.$eval("[data-file-preview] header", el => el.innerText), /2 \/ 3/);
    const url = await page.$eval(".yarl__thumbnails_thumbnail img", img => img.src);
    await page.click('[data-file-preview] [aria-label="下一张"]');
    await waitForText(page, "3 / 3");
    await page.click(".yarl__thumbnails_thumbnail:has(img)");
    await waitForText(page, "1 / 3");
    await page.click('[data-file-preview] [aria-label="放大"]');
    await page.waitForSelector('[data-file-preview] [aria-label="缩小"]:not(:disabled)');
    await close(page);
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
      await upload(page, [["sample.pdf", pdf.toString("base64")], ["broken.docx", pdf.toString("base64")]]);
      const frame = await open(page, "sample.pdf");
      await frame.waitForSelector(".pdfViewer canvas");
      await frame.waitForSelector(".linkAnnotation a");
      await frame.evaluate(() => document.querySelector(".linkAnnotation a").click());
      await page.click('[data-file-preview] [aria-label="下一页"]');
      await waitForText(page, "2 / 2");
      const scale = await page.$eval('[data-file-preview] [title="重置缩放"]', el => el.textContent);
      await page.click('[data-file-preview] [aria-label="放大"]');
      await page.waitForFunction(before => document.querySelector('[data-file-preview] [title="重置缩放"]').textContent !== before, {}, scale);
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
      assert.equal(await page.$("[data-file-preview] iframe"), null);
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
    const project = { id: 702, name: "合成预览项目", instruction: "", pinned: false, files: { sources: [
      { id, name, size: bytes.length, kind: "cloud", owner: "我", createdAt: at, status: "enabled" },
    ], artifacts: [] } };
    mock.cloudProjects.set(owner, { revision: 1, projects: [project, { ...project, id: 703, name: "另一个项目", files: {sources: [], artifacts: []} }] });
    mock.cloudProjectFiles.set(owner + "/" + id, { ...file, projectId: project.id });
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
    assert.match(await frame.evaluate(() => document.body.innerText), /Private preview/);
    assert.equal(await frame.$("a[href^=http]"), null);
    await close(page);
    assert.ok(await clickText(page, "资料库"));
    await page.waitForSelector(".library-view " + preview(name));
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

// Small OOXML packages with real relationships and two independently selectable parts.
async function office(slides) {
  const zip = new JSZip();
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const xml = "http://schemas.openxmlformats.org/";
  const mime = "application/vnd.openxmlformats-officedocument.";
  const [dir, main, type, part] = slides
    ? ["ppt", "presentation", "presentationml", "slide"] : ["xl", "workbook", "spreadsheetml", "worksheet"];
  const ns = xml + type + "/2006/main";
  const parts = [1, 2];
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
    ? `<p:presentation xmlns:p="${ns}" xmlns:r="${rel}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`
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
    await workbook.click(".sheet-tab:not(.active)");
    await workbook.waitForFunction(() => document.querySelector(".sheet-tab.active")?.textContent === "Costs");
    const deck = await open(page, "deck.pptx");
    assert.ok(workbook.detached);
    await deck.waitForFunction(() => document.body.innerText.includes("Preview"));
    const zoomButton = '[data-file-preview] [title="重置缩放"]';
    const startZoom = await page.$eval(zoomButton, button => parseFloat(button.textContent));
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
    assert.equal(await page.$eval(zoomButton, button => parseFloat(button.textContent)), startZoom);
    await page.click('[data-file-preview] [aria-label="下一页"]');
    await waitForText(page, "2 / 2");
    const fitBeforeZoom = await slideBounds();
    await page.click('[data-file-preview] [aria-label="放大"]');
    await deck.waitForFunction(before => document.querySelector(".flyfish-pptx-slide-slot .slide").getBoundingClientRect().width > before + 20, {}, fitBeforeZoom.width);
    await page.waitForFunction(({ selector, start }) => parseFloat(document.querySelector(selector)?.textContent) !== start, {}, { selector: zoomButton, start: startZoom });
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
    await page.click(preview("macro.xlsx"));
    await waitForText(page, "暂不支持预览");
    assert.equal(await page.$("[data-file-preview] iframe"), null);
  }, options);
});

test("单张图片由轻量渲染器展示，Escape 回到附件", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.previewAssets = true;
    await upload(page, [["Single.png"]]);
    const frame = await open(page, "Single.png");
    await frame.waitForFunction(() => document.querySelector(".image-stage img")?.naturalWidth === 900);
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
    await open(page, "Single.png");
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-file-preview]", { hidden: true });
    assert.ok(await page.$(preview("Single.png")));
  }, options);
});
