import { switchFixtureMode } from "./harness.mjs";
// 验收回归：真实模式的项目文件、两个文件选择面板、自动化执行记录，
// 以及文件内容本身（>512KB 大文件、切换模式、刷新、真实产物导入、保存失败）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickAria, clickText, sleep, waitForText, withPage } from "./harness.mjs";
import { clickMenuItem, openAutomationMore, startAutomationCreation } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const opts = { skipSplash: true };
const DEMO_SOURCE = "项目现场照片.jpeg";
const DEMO_ARTIFACT = "项目方案初稿.DOCX";
const DEMO_MAIL = "Q4 销售数据汇总及分析报告";
const DEMO_CLOUD_FOLDER = "文件夹名称";
const UNCONNECTED = /暂无(邮件|站点|文件)/;
const DIALOG = '[role="dialog"]';
const UPLOAD_INPUT = 'input[aria-label="上传项目来源文件"]';

const bodyText = page => page.evaluate(() => document.body.innerText);

async function setMode(page, demo) {
  await page.evaluate(value => localStorage.setItem("wb:demo-mode", value ? "on" : "off"), demo);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
}

const switchToDemo = page => switchFixtureMode(page, true);
const switchToReal = page => switchFixtureMode(page, false);


async function clickTextInDialog(page, text) {
  const clicked = await page.evaluate(needle => {
    const dialog = document.querySelector('[role="dialog"]');
    const button = [...(dialog?.querySelectorAll("button") ?? [])].find(node => (node.textContent || "").trim() === needle);
    if (!button) return false;
    button.click();
    return true;
  }, text);
  assert.ok(clicked, `弹窗内应有「${text}」`);
}

async function createProject(page, name) {
  assert.ok(await clickText(page, "项目"), "应能进入项目页");
  await waitForText(page, "新建项目", 8000);
  assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
  await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
  await page.type('input[placeholder="请输入项目名称"]', name);
  await clickTextInDialog(page, "确定");
  await waitForText(page, name, 8000);
  await page.waitForSelector("#project-configuration", { timeout: 8000 });
}

async function openProject(page, name) {
  const opened = await page.evaluate(title => {
    const card = [...document.querySelectorAll('[role="button"]')].find(node => (node.textContent || "").includes(title));
    if (!card) return false;
    card.click();
    return true;
  }, name);
  assert.ok(opened, `应能打开项目「${name}」`);
  await page.waitForSelector("#project-configuration", { timeout: 8000 });
}

async function uploadSource(page, filePath) {
  await clickText(page, "来源");
  await page.waitForSelector(UPLOAD_INPUT, { timeout: 8000 });
  const input = await page.$(UPLOAD_INPUT);
  assert.ok(input, "来源页应有上传入口");
  await input.uploadFile(filePath);
}

/** 读 localStorage 里的项目文件（真实 / 演示两套分区各一份）。 */
async function readStoredProjectFiles(page) {
  return page.evaluate(() => {
    const parse = key => {
      try { return JSON.parse(localStorage.getItem(key) || "null") ?? []; } catch { return []; }
    };
    const flatten = list => list.flatMap(project => [
      ...((project.files?.sources ?? []).map(file => ({ ...file, bucket: "sources", projectName: project.name }))),
      ...((project.files?.artifacts ?? []).map(file => ({ ...file, bucket: "artifacts", projectName: project.name }))),
    ]);
    return {
      real: flatten(parse("bluecloud.app.projects")),
      demo: flatten(parse("bluecloud.demo.bluecloud.app.projects")),
    };
  });
}

/** 从浏览器文件库（IndexedDB）读回一个文件的真实内容摘要。 */
async function blobInfo(page, id) {
  return page.evaluate(async fileId => {
    const open = () => new Promise((resolve, reject) => {
      const request = indexedDB.open("bluecloud-file-content", 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("blobs")) database.createObjectStore("blobs");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("打开文件库失败"));
    });
    const database = await open();
    const blob = await new Promise((resolve, reject) => {
      const request = database.transaction("blobs", "readonly").objectStore("blobs").get(fileId);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("读取文件内容失败"));
    });
    database.close();
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let sum = 0;
    for (const byte of bytes) sum = (sum + byte) % 1000000007;
    return { size: bytes.length, type: blob.type, sum };
  }, id);
}

const checksum = buffer => {
  let sum = 0;
  for (const byte of buffer) sum = (sum + byte) % 1000000007;
  return sum;
};

/** 等某个文件真正落进文件库（localStorage 只有引用，内容在 IndexedDB）。 */
async function waitForSavedFile(page, name, expectedSize) {
  const deadline = Date.now() + 20000;
  let lastEntry;
  while (Date.now() < deadline) {
    const files = await readStoredProjectFiles(page);
    lastEntry = files.real.find(file => file.name === name);
    if (lastEntry && lastEntry.kind !== "meta" && lastEntry.kind !== "data") {
      const info = await blobInfo(page, lastEntry.id);
      if (info && (!expectedSize || info.size === expectedSize)) return lastEntry.id;
    }
    await sleep(200);
  }
  throw new Error(`文件「${name}」没有写进浏览器文件库：${JSON.stringify(lastEntry)}；存储键=${JSON.stringify(await page.evaluate(() => Object.keys(localStorage)))}；项目=${(await page.evaluate(() => localStorage.getItem("bluecloud.app.projects") || "")).slice(0, 600)}`);
}

/** 点当前最上层文件面板的文件来源页签（输入框附件面板 / 选择文件弹窗共用）。 */
async function clickFileSourceTab(page, label) {
  const clicked = await page.evaluate(needle => {
    const lists = [...document.querySelectorAll('[role="tablist"][aria-label="文件来源"]')]
      .filter(node => node.getClientRects().length > 0);
    const tablist = lists.at(-1);
    const tab = [...(tablist?.querySelectorAll('[role="tab"]') ?? [])]
      .find(node => (node.textContent || "").trim() === needle);
    if (!tab) return false;
    tab.click();
    return true;
  }, label);
  assert.ok(clicked, `文件面板应有「${label}」页签`);
}

async function assertPickerText(page, { expect = [], reject = [], unconnected = false }) {
  await page.waitForFunction(() => {
    const panel = document.querySelector('[role="tabpanel"][aria-labelledby]');
    const dialog = document.querySelector('[role="dialog"]');
    return Boolean((panel && panel.getClientRects().length > 0) || (dialog && dialog.getClientRects().length > 0));
  }, { timeout: 8000 });
  const text = await bodyText(page);
  // 空态文案限定在面板/弹窗内断言，避免「暂无文件」误命中页面其他位置的同名空态。
  const surfaceText = await page.evaluate(() => {
    const panel = document.querySelector('[role="tabpanel"][aria-labelledby]');
    const dialog = document.querySelector('[role="dialog"]');
    const surface = panel && panel.getClientRects().length > 0 ? panel : dialog;
    return surface ? surface.innerText : "";
  });
  for (const needle of expect) assert.ok(text.includes(needle), `文件面板应显示「${needle}」`);
  for (const needle of reject) assert.ok(!text.includes(needle), `文件面板不应显示「${needle}」`);
  if (unconnected) assert.match(surfaceText, UNCONNECTED, "真实模式未接入的来源要有明确提示");
}

test("真实模式新建项目的来源/产物不回退到演示文件", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await setMode(page, false);
    await createProject(page, "验收-真实项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    let text = await bodyText(page);
    assert.doesNotMatch(text, new RegExp(DEMO_SOURCE.replace(".", "\\.")), "真实模式来源不能有示例文件");
    assert.match(text, /暂无文件/, "真实模式空项目应显示空状态");

    await clickText(page, "产物");
    await page.waitForSelector('[data-project-files="artifacts"]', { timeout: 8000 });
    text = await bodyText(page);
    assert.doesNotMatch(text, /需求确认纪要\.docx/, "真实模式产物不能有示例文件");
    assert.match(text, /暂无文件/);
  }, opts);
});

test("真实项目文件刷新后保留，且不会变成演示示例", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-acceptance-real-file.txt");
    const content = "验收用真实文件内容";
    fs.writeFileSync(filePath, content);
    await setMode(page, false);
    await createProject(page, "验收-持久化项目");
    await uploadSource(page, filePath);
    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 12000 }, "bluecloud-acceptance-real-file.txt");
    const fileId = await waitForSavedFile(page, "bluecloud-acceptance-real-file.txt", Buffer.byteLength(content));
    const before = await blobInfo(page, fileId);
    assert.equal(before.sum, checksum(Buffer.from(content)), "写入内容必须与上传内容一致");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-持久化项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    const text = await bodyText(page);
    assert.match(text, /bluecloud-acceptance-real-file\.txt/, "刷新后真实文件必须还在");
    assert.doesNotMatch(text, /项目现场照片\.jpeg/, "刷新后也不能冒出示例文件");
    const after = await blobInfo(page, fileId);
    assert.ok(after && after.sum === before.sum && after.size === before.size, "刷新后内容必须还能读出来");
    const demoProjects = await page.evaluate(() => localStorage.getItem("bluecloud.demo.bluecloud.app.projects") || "");
    assert.ok(!demoProjects.includes("验收-持久化项目"), "真实项目不应写进演示命名空间");
    assert.ok(!demoProjects.includes("bluecloud-acceptance-real-file.txt"), "真实文件不应写进演示命名空间");
    fs.unlinkSync(filePath);
  }, opts);
});

test("超过 512KB 的真实文件刷新后内容仍完整可读", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-acceptance-large.pdf");
    const bytes = Buffer.alloc(1200 * 1024);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 31 + 7) % 256;
    fs.writeFileSync(filePath, bytes);

    await setMode(page, false);
    await createProject(page, "验收-大文件项目");
    await uploadSource(page, filePath);
    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 15000 }, "bluecloud-acceptance-large.pdf");
    const fileId = await waitForSavedFile(page, "bluecloud-acceptance-large.pdf", bytes.length);

    const saved = await blobInfo(page, fileId);
    assert.ok(saved, "大文件内容必须写进浏览器文件库");
    assert.equal(saved.size, bytes.length, ">512KB 的文件不能被截断或丢弃");
    assert.equal(saved.sum, checksum(bytes), "保存的字节必须与上传一致");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-大文件项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    assert.match(await bodyText(page), /bluecloud-acceptance-large\.pdf/);
    const after = await blobInfo(page, fileId);
    assert.ok(after, "刷新后内容仍应可读取");
    assert.equal(after.size, bytes.length);
    assert.equal(after.sum, checksum(bytes));
    const stored = (await readStoredProjectFiles(page)).real.find(file => file.name === "bluecloud-acceptance-large.pdf");
    assert.equal(stored.kind, "idb", "内容应存进文件库并以引用方式保存，不能只剩元信息");
    fs.unlinkSync(filePath);
  }, opts);
});

test("小文件上传后切换模式再刷新，内容不会被元信息覆盖", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-acceptance-switch.txt");
    const content = "切换模式后原文必须还在";
    fs.writeFileSync(filePath, content);

    await setMode(page, false);
    await createProject(page, "验收-切模式项目");
    await uploadSource(page, filePath);
    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 12000 }, "bluecloud-acceptance-switch.txt");
    const fileId = await waitForSavedFile(page, "bluecloud-acceptance-switch.txt", Buffer.byteLength(content));

    // 先刷新：此刻内存里只剩元信息（内容还在文件库），正是「切模式可能覆盖内容」的触发点。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });

    await switchToDemo(page);
    await switchToReal(page);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-切模式项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    assert.match(await bodyText(page), /bluecloud-acceptance-switch\.txt/, "切换模式 + 刷新后文件条目必须还在");

    const info = await blobInfo(page, fileId);
    assert.ok(info, "切换模式后内容仍应可读取");
    assert.equal(info.size, Buffer.byteLength(content));
    assert.equal(info.sum, checksum(Buffer.from(content)), "内容不能被纯元信息覆盖");
    const stored = (await readStoredProjectFiles(page)).real.find(file => file.name === "bluecloud-acceptance-switch.txt");
    assert.equal(stored.kind, "idb", "切模式后的落盘必须保留内容引用");
    fs.unlinkSync(filePath);
  }, opts);
});

test("从选择文件面板导入真实产物时带上真实内容", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const seedContent = "真实产物正文：导入后必须能读到这段内容";
    const seedBytes = Buffer.from(seedContent);
    await page.evaluate(async text => {
      // 产物内容先放进文件库，localStorage 只记引用：模拟「已有真实产物」。
      const blob = new Blob([text], { type: "text/plain" });
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open("bluecloud-file-content", 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains("blobs")) request.result.createObjectStore("blobs");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error("打开文件库失败"));
      });
      await new Promise((resolve, reject) => {
        const transaction = database.transaction("blobs", "readwrite");
        transaction.objectStore("blobs").put(blob, "seed-artifact-1");
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("bluecloud.app.projects", JSON.stringify([{
        id: 99011,
        name: "验收-真实产物导入项目",
        instruction: "",
        files: {
          sources: [],
          artifacts: [{
            id: "seed-artifact-1",
            name: "真实产物导入.docx",
            owner: "验收任务",
            createdAt: Date.now(),
            status: "enabled",
            kind: "idb",
            mime: "text/plain",
            size: text.length,
          }],
        },
      }]));
    }, seedContent);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-真实产物导入项目");
    await clickText(page, "产物");
    await page.waitForSelector('[data-project-files="artifacts"]', { timeout: 8000 });
    assert.match(await bodyText(page), /真实产物导入\.docx/, "产物页应显示已有真实产物");

    // 「上传文件」入口在「来源」页签上；从产物中添加后弹窗默认停在产物页。
    await clickText(page, "来源");
    assert.ok(await clickText(page, "上传文件"), "应能打开上传文件菜单");
    assert.ok(await clickText(page, "从产物中添加"), "应能打开选择文件弹窗");
    await page.waitForSelector(DIALOG, { timeout: 8000 });
    await assertPickerText(page, { expect: ["真实产物导入.docx"], reject: [DEMO_ARTIFACT] });

    const toggled = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const row = [...(dialog?.querySelectorAll('[role="checkbox"]') ?? [])]
        .find(node => (node.textContent || "").includes("真实产物导入.docx"));
      if (!row) return false;
      row.click();
      return true;
    });
    assert.ok(toggled, "应能勾选真实产物");
    await clickTextInDialog(page, "确定");
    await page.waitForSelector('[data-import-status="done"]', {timeout:15000});
    assert.doesNotMatch(await bodyText(page),/已添加 1 个文件到来源/);

    // 新加入「来源」的文件必须带内容：字节与原产物一致，而不是只复制了名字和大小。
    const deadline = Date.now() + 20000;
    let imported;
    while (Date.now() < deadline) {
      const files = await readStoredProjectFiles(page);
      imported = files.real.find(file => file.bucket === "sources" && file.name === "真实产物导入.docx");
      if (imported) break;
      await sleep(200);
    }
    assert.ok(imported, "导入后来源里应出现该文件");
    assert.notEqual(imported.kind, "meta", "导入不能只留元信息");
    const info = await blobInfo(page, imported.id);
    assert.ok(info, "导入的文件内容必须真的存进文件库");
    assert.equal(info.size, seedBytes.length);
    assert.equal(info.sum, checksum(seedBytes), "导入的字节必须与原产物一致");
    // Existing seeded project artifact: cancel must not remove it; confirmation must.
    await clickText(page, "产物");
    const row = '[data-project-files="artifacts"] [data-project-file="seed-artifact-1"]';
    await page.waitForSelector(row, {timeout:8000});
    const openDelete = async () => {
      await page.$eval(row+' button[aria-label^="文件操作"]', el=>el.click());
      await page.waitForSelector('[role="menu"][aria-label="产物文件操作"]', {timeout:8000});
      await page.$$eval('[role="menu"][aria-label="产物文件操作"] button', buttons=>buttons.find(b=>b.textContent.trim()==="删除").click());
      await page.waitForSelector(DIALOG,{timeout:8000});
    };
    await openDelete();
    assert.match(await page.$eval(DIALOG,el=>el.innerText),/确认删除“真实产物导入\.docx”吗？删除后将不可恢复。/);
    assert.ok(await page.$(row),"确认前产物仍在");
    await clickTextInDialog(page,"取消");
    await page.waitForSelector(DIALOG,{hidden:true});
    assert.ok(await page.$(row),"取消后产物仍在");
    await openDelete();
    await clickTextInDialog(page,"确定");
    await page.waitForSelector(row,{hidden:true,timeout:8000});
    await page.waitForFunction(() => [...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(e => e.textContent.includes("删除成功") && getComputedStyle(e).borderColor === "rgb(56, 227, 138)" && e.querySelector('img[data-icon-source="/assets/3486a.svg"]')), {timeout:8000});

  }, opts);
});

test("保存失败时明确提示，不谎报保存成功", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-acceptance-quota.txt");
    fs.writeFileSync(filePath, "配额失败校验");
    await setMode(page, false);
    await createProject(page, "验收-保存失败项目");
    const invalidPath=path.join(os.tmpdir(),"bluecloud-invalid-upload.exe");
    fs.writeFileSync(invalidPath,"invalid format");
    try {
      await uploadSource(page,invalidPath);
      await page.waitForFunction(()=>[...document.querySelectorAll('[data-sonner-toast]')].some(node=>node.textContent.includes("不支持该文件格式")));
      assert.equal(await page.$('[data-import-task]'),null,"前置格式校验不得产生上传任务");
    } finally { fs.unlinkSync(invalidPath); }
    // 只让项目数据这一步写入失败：模拟配额满 / 隐私模式。
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      window.__restoreProjectSave=()=>{Storage.prototype.setItem=original};
      Storage.prototype.setItem = function setItem(key, value) {
        if (String(key).includes("bluecloud.app.projects")) throw new DOMException("QuotaExceededError", "QuotaExceededError");
        return original.call(this, key, value);
      };
    });
    await uploadSource(page, filePath);
    await page.waitForSelector('[data-import-status="failed"]', {timeout:20000});
    const text = await bodyText(page);
    assert.match(await page.$eval('[data-import-status="failed"]',row=>row.innerText),/bluecloud-acceptance-quota\.txt[\s\S]*上传失败/, "面板明确提示失败");
    assert.doesNotMatch(text,/项目数据保存失败|内容未能保存|已添加 1 个文件到来源/);
    await page.evaluate(()=>window.__restoreProjectSave());
    await page.click('[data-import-status="failed"] button[aria-label^="重试"]');
    await page.waitForSelector('[data-import-status="done"]',{timeout:20000});
    assert.match(await page.$eval('[data-project-files="sources"]',node=>node.innerText),/bluecloud-acceptance-quota\.txt/);
    assert.doesNotMatch(await bodyText(page),/项目数据保存失败|内容未能保存|已添加 1 个文件到来源/);
    fs.unlinkSync(filePath);
  }, opts);
});

test("两个选择面板：真实模式无示例，已有真实产物仍可见", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("bluecloud.app.projects", JSON.stringify([{
        id: 99001,
        name: "验收-真实产物项目",
        instruction: "",
        files: {
          sources: [],
          artifacts: [{
            id: "real-artifact-1",
            name: "真实产物验收.docx",
            owner: "验收任务",
            createdAt: Date.now(),
            status: "enabled",
            kind: "url",
            url: "/uploads/real.docx",
            size: 2048,
          }],
        },
      }]));
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-真实产物项目");
    await clickText(page, "产物");
    await page.waitForSelector('[data-project-files="artifacts"]', { timeout: 8000 });
    assert.match(await bodyText(page), /真实产物验收\.docx/, "项目产物页应显示真实产物");

    // 输入框附件面板：产物页保留真实产物，其余页签无示例。
    // 项目详情页的输入框只在「任务」页签渲染，先切回去再打开添加内容菜单。
    await clickText(page, "任务");
    await page.waitForSelector('button[aria-label="添加内容"]', { timeout: 8000 });
    assert.ok(await clickAria(page, "添加内容"), "应能打开添加内容菜单");
    const filesRow = await page.evaluate(() => {
      const row = [...document.querySelectorAll('button[role="menuitem"]')].find(node => node.textContent?.trim() === "添加文件");
      if (!row) return null;
      const rect = row.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    assert.ok(filesRow, "主面板应显示「添加文件」入口");
    await page.mouse.move(filesRow.x, filesRow.y);
    await page.waitForSelector('[role="menu"][aria-label="添加文件"]', { timeout: 5000 });
    assert.ok(await clickText(page, "从产物中添加"), "应能打开输入框附件面板");
    await assertPickerText(page, { expect: ["真实产物验收.docx"], reject: [DEMO_ARTIFACT] });
    for (const tab of ["Outlook", "OneDrive", "SharePoint"]) {
      await clickFileSourceTab(page, tab);
      await assertPickerText(page, { reject: [DEMO_MAIL, DEMO_CLOUD_FOLDER], unconnected: true });
    }
    await clickFileSourceTab(page, "产物");
    await assertPickerText(page, { expect: ["真实产物验收.docx"], reject: [DEMO_ARTIFACT] });
    await page.keyboard.press("Escape");

    // 「选择文件」弹窗：产物页同样不能被真实产物缺席的示例数据顶掉。
    await clickText(page, "来源");
    assert.ok(await clickText(page, "上传文件"), "应能打开上传文件菜单");
    assert.ok(await clickText(page, "从产物中添加"), "应能打开选择文件弹窗");
    await page.waitForSelector(DIALOG, { timeout: 8000 });
    await assertPickerText(page, { expect: ["真实产物验收.docx"], reject: [DEMO_ARTIFACT] });
    for (const tab of ["Outlook", "OneDrive", "SharePoint"]) {
      await clickFileSourceTab(page, tab);
      await assertPickerText(page, { reject: [DEMO_MAIL, DEMO_CLOUD_FOLDER], unconnected: true });
    }
    assert.ok(await clickAria(page, "关闭选择文件弹窗"), "应能关闭选择文件弹窗");
  }, opts);
});

test("真实模式创建自动化任务没有模拟成功/失败记录", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await setMode(page, false);
    const session = await startAutomationCreation(page, mock);
    assert.equal(session.createAutomationTask(), true, "应模拟模型真的建出任务");
    assert.equal(session.finish(), true);
    await waitForText(page, "整理本周竞品动态", 10000);

    await clickText(page, "自动化任务");
    await waitForText(page, "整理本周竞品动态", 8000);
    assert.ok(await openAutomationMore(page, "整理本周竞品动态"), "应能打开任务更多菜单");
    assert.ok(await clickMenuItem(page, "执行记录"), "应能打开执行记录");
    await clickMenuItem(page, "执行记录");
    await waitForText(page, "暂无执行记录", 8000);
    const detailText = await bodyText(page);
    assert.doesNotMatch(detailText, /耗时：4m59s/, "真实模式不能出现模拟耗时");
    assert.doesNotMatch(detailText, /套餐用量已用完/, "真实模式不能出现模拟失败记录");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("演示模式：新建项目无 mock 来源/产物，预置项目仍有 mock", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });

    // 演示模式下新建项目：来源 / 产物都应为空，不能回退到预置演示文件。
    await createProject(page, "演示-新建项目无 mock");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    let text = await bodyText(page);
    assert.match(text, /暂无文件/, "新建项目来源应为空状态");
    assert.doesNotMatch(text, /项目现场照片\.jpeg/, "新建项目不应混入示例来源");

    await clickText(page, "产物");
    await page.waitForSelector('[data-project-files="artifacts"]', { timeout: 8000 });
    text = await bodyText(page);
    assert.match(text, /暂无文件/, "新建项目产物应为空状态");
    assert.doesNotMatch(text, /需求确认纪要\.docx/, "新建项目不应混入示例产物");

    // 预置种子项目仍保留 mock，演示体验不变。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    const opened = await page.evaluate(() => {
      const target = document.querySelector('[data-sidebar-nav-item="projects"]');
      if (!(target instanceof HTMLElement)) return false;
      target.click();
      return true;
    });
    assert.ok(opened, "侧栏应有项目入口");
    await waitForText(page, "品牌升级专项", 8000);
    const clicked = await page.evaluate(() => {
      const card = [...(document.querySelector("main")?.querySelectorAll('[role="button"]') ?? [])]
        .find(node => (node.textContent || "").includes("品牌升级专项"));
      if (!card) return false;
      card.click();
      return true;
    });
    assert.ok(clicked, "应能打开预置演示项目");
    await page.waitForSelector("#project-configuration", { timeout: 8000 });
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    assert.match(await bodyText(page), /项目现场照片\.jpeg/, "预置项目仍应有示例来源");
  }, opts);
});

test("演示模式：新建自动化任务无 mock 执行记录", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });

    const session = await startAutomationCreation(page, mock);
    assert.equal(session.createAutomationTask(), true, "应模拟模型真的建出任务");
    assert.equal(session.finish(), true);
    await waitForText(page, "整理本周竞品动态", 10000);

    // 新建任务：执行记录为空。
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "整理本周竞品动态", 8000);
    assert.ok(await openAutomationMore(page, "整理本周竞品动态"), "应能打开任务更多菜单");
    assert.ok(await clickMenuItem(page, "执行记录"), "应能打开执行记录");
    await clickMenuItem(page, "执行记录");
    await waitForText(page, "暂无执行记录", 8000);
    const detailText = await bodyText(page);
    assert.doesNotMatch(detailText, /耗时：4m59s/, "新建任务不能出现模拟耗时");
    assert.doesNotMatch(detailText, /套餐用量已用完/, "新建任务不能出现模拟失败记录");

    // 预置种子任务仍带示例记录（种子数据在 mode-data.ts 写死，这里核对落库）。
    const seeded = await page.evaluate(() => {
      const tasks = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.app.automation") ?? "[]");
      const daily = tasks.find(item => item.id === "demo-automation-1");
      return { hasDaily: Boolean(daily), records: daily?.records?.length ?? 0 };
    });
    assert.ok(seeded.hasDaily && seeded.records > 0, "预置任务仍应保留示例执行记录");
  }, opts);
});
