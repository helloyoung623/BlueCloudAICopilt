import { switchFixtureMode, cloudTestToken, clickAria } from "./harness.mjs";
// 验收回归（第二轮）：文件内容的「提交后才算保存」、回填不覆盖并发修改，
// 以及真实邮件 / 后台定时执行未接入时由界面自己说清楚。
//
// 三个关键点各自都有「能抓住旧 bug」的构造：
// ・事务提交：请求成功但事务被 abort，旧实现会在 onsuccess 就返回 true；
// ・上传后立即刷新/切模式：不等防抖、不等「已保存」轮询，直接靠内容已提交+同步落盘；
// ・并发回填：故意把 IndexedDB 打开延迟 2.5 秒，在回填途中改名/停用，旧实现会把旧快照盖回来。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickText, sendMessage, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const opts = { skipSplash: true };
const DIALOG = '[role="dialog"]';
const UPLOAD_INPUT = 'input[aria-label="上传项目来源文件"]';
const IGNORE_FILE_ID = "durability-file";

async function setMode(page, demo) {
  await page.evaluate(value => localStorage.setItem("wb:demo-mode", value ? "on" : "off"), demo);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
}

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

async function readRealFiles(page) {
  return page.evaluate(() => {
    try {
      const list = JSON.parse(localStorage.getItem("bluecloud.app.projects") || "[]");
      return list.flatMap(project => (project.files?.sources ?? []).map(file => ({ ...file, projectName: project.name })));
    } catch {
      return [];
    }
  });
}

/** 从浏览器文件库读回内容摘要（不经过产品代码）。 */
async function blobSum(page, id) {
  return page.evaluate(async fileId => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("bluecloud-file-content", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("blobs")) request.result.createObjectStore("blobs");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("打开文件库失败"));
    });
    const read = store => new Promise((resolve, reject) => {
      const request = store.get(fileId);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("读取内容失败"));
    });
    const transaction = database.transaction("blobs", "readonly");
    const blob = await read(transaction.objectStore("blobs"));
    database.close();
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let sum = 0;
    for (const byte of bytes) sum = (sum + byte) % 1000000007;
    return { size: bytes.length, sum };
  }, id);
}

const checksum = buffer => {
  let sum = 0;
  for (const byte of buffer) sum = (sum + byte) % 1000000007;
  return sum;
};

const switchToDemo = page => switchFixtureMode(page, true);
const switchToReal = page => switchFixtureMode(page, false);


test("上传完成后立即刷新，文件条目与内容都还在", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-durability-refresh.txt");
    const content = "上传后马上刷新的内容";
    fs.writeFileSync(filePath, content);

    await setMode(page, false);
    await createProject(page, "验收-立即刷新项目");
    await uploadSource(page, filePath);
    await page.waitForSelector('section[aria-label="文件导入面板"]');
    // 关键：只等文件行出现，不等任何「已保存」轮询 —— 行出现即代表内容已提交且已落盘。
    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 12000 }, "bluecloud-durability-refresh.txt");
    const files = await readRealFiles(page);
    const entry = files.find(file => file.name === "bluecloud-durability-refresh.txt");
    assert.ok(entry, "上传完成后应立即有落盘记录（不能等到防抖才写）");
    assert.equal(entry.kind, "idb", "内容已提交，元信息可以直接记内容引用");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-立即刷新项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    assert.match(await page.evaluate(() => document.body.innerText), /bluecloud-durability-refresh\.txt/);
    const info = await blobSum(page, entry.id);
    assert.ok(info, "刷新后内容必须仍能读出来");
    assert.equal(info.size, Buffer.byteLength(content));
    assert.equal(info.sum, checksum(Buffer.from(content)));
    fs.unlinkSync(filePath);
  }, opts);
});

test("上传完成后立刻切换模式，再切回来内容仍在", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-durability-switch.txt");
    const content = "切模式前刚上传的内容";
    fs.writeFileSync(filePath, content);

    await setMode(page, false);
    await createProject(page, "验收-立即切模式项目");
    await uploadSource(page, filePath);
    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 12000 }, "bluecloud-durability-switch.txt");
    const entry = (await readRealFiles(page)).find(file => file.name === "bluecloud-durability-switch.txt");
    assert.ok(entry);
    assert.equal(entry.kind, "idb");

    // 上传刚结束就切模式：旧模式的同步落盘必须保住内容引用（不能降级成 meta）。
    await switchToDemo(page);
    await switchToReal(page);
    await sleep(500);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-立即切模式项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    assert.match(await page.evaluate(() => document.body.innerText), /bluecloud-durability-switch\.txt/);
    const info = await blobSum(page, entry.id);
    assert.ok(info, "切模式后内容仍应可读取");
    assert.equal(info.sum, checksum(Buffer.from(content)));
    fs.unlinkSync(filePath);
  }, opts);
});

test("事务没提交就不算保存：明确提示且不写入来源", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-transaction-abort.pdf");
    const bytes = Buffer.alloc(1200 * 1024);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 17 + 3) % 256;
    fs.writeFileSync(filePath, bytes);

    await setMode(page, false);
    await createProject(page, "验收-事务失败项目");
    // 构造「请求成功、事务没提交」：put 的 success 一到就 abort 整个事务。
    // 旧实现只看 request.onsuccess，会把这个文件当成已保存。
    await page.evaluate(() => {
      const realPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function patchedPut(...args) {
        const request = realPut.apply(this, args);
        const transaction = this.transaction;
        request.addEventListener("success", () => {
          try {
            transaction.abort();
          } catch {
            // 事务已经进入提交阶段，说明这次构造没生效，由断言去暴露
          }
        });
        return request;
      };
    });

    await uploadSource(page, filePath);
    await page.waitForSelector('section[aria-label="文件导入面板"]');
    await page.waitForSelector('[data-import-status="failed"]', {timeout:20000});
    assert.match(await page.$eval('section[aria-label="文件导入面板"]',panel=>panel.innerText),/上传失败/);
    const text = await page.evaluate(() => document.body.innerText);
    assert.match(await page.$eval('[data-import-status="failed"]',row=>row.innerText), /bluecloud-transaction-abort\.pdf[\s\S]*上传失败/, "面板必须明确显示该文件失败");
    assert.doesNotMatch(text, /内容未能保存|未能保存，请重试/, "失败不重复弹Toast");
    assert.doesNotMatch(text, /已添加 1 个文件到来源/, "不能提示导入成功");
    // 导入面板会列出这条失败记录（含文件名），所以只断言「来源表格」里没有它。
    const sourceTable = await page.evaluate(() => document.querySelector('[data-project-files="sources"]')?.innerText ?? "");
    assert.doesNotMatch(sourceTable, /bluecloud-transaction-abort\.pdf/, "失败的文件不能出现在来源列表里");
    assert.match(sourceTable, /暂无文件/, "来源应保持空态");

    const stored = await readRealFiles(page);
    const entry = stored.find(file => file.name === "bluecloud-transaction-abort.pdf");
    assert.equal(entry, undefined, "事务没提交就不能留下内容引用");

    // 刷新后也不能冒出「说有内容、其实读不到」的条目。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-事务失败项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /bluecloud-transaction-abort\.pdf/);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
    fs.unlinkSync(filePath);
  }, opts);
});

test("回填期间改名 / 停用的状态不会被旧快照覆盖", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    const content = "回填期间用户改了状态的原文";
    const bytes = Buffer.from(content);
    // 先种好内容 + 「内容在文件库」的元信息，模拟刷新后的待回填状态。
    await page.evaluate(async ({ text, fileId }) => {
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
        transaction.objectStore("blobs").put(new Blob([text], { type: "text/plain" }), fileId);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("bluecloud.app.projects", JSON.stringify([{
        id: 99101,
        name: "验收-回填并发项目",
        instruction: "",
        files: {
          sources: [{
            id: fileId,
            name: "回填前名字.txt",
            owner: "我",
            createdAt: Date.now(),
            status: "enabled",
            kind: "idb",
            mime: "text/plain",
            size: text.length,
          }],
          artifacts: [],
        },
      }]));
    }, { text: content, fileId: IGNORE_FILE_ID });

    // 把第一次 IndexedDB 打开延迟 2.5 秒：让「文件已显示、内容还在回填」这个窗口真实存在。
    await page.evaluateOnNewDocument(() => {
      window.__delayFirstIdbOpen = true;
      const realOpen = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function patchedOpen(...args) {
        const request = realOpen.apply(this, args);
        if (!window.__delayFirstIdbOpen) return request;
        window.__delayFirstIdbOpen = false;
        let handler = null;
        Object.defineProperty(request, "onsuccess", {
          configurable: true,
          get: () => handler,
          set(fn) {
            handler = fn;
            request.addEventListener("success", event => window.setTimeout(() => fn.call(request, event), 2500));
          },
        });
        return request;
      };
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-回填并发项目");
    await clickText(page, "来源");
    await page.waitForSelector(`[data-project-file="${IGNORE_FILE_ID}"]`, { timeout: 8000 });

    // 回填还没回来（IndexedDB 打开被延迟）：现在就停用它。
    const toggled = await page.evaluate(fileId => {
      const row = document.querySelector(`[data-project-file="${fileId}"]`);
      const button = [...(row?.querySelectorAll("button") ?? [])].find(node => (node.getAttribute("aria-label") || "").startsWith("文件操作"));
      if (!button) return false;
      button.click();
      return true;
    }, IGNORE_FILE_ID);
    assert.ok(toggled, "文件行应有操作菜单");
    await page.waitForSelector('[role="menu"]', { timeout: 5000 });
    assert.ok(await clickText(page, "停用"), "操作菜单应有「停用」");

    // 等回填真正完成（延迟 2.5 秒 + 读回内容）
    await sleep(3500);
    const row = await page.evaluate(fileId => {
      const node = document.querySelector(`[data-project-file="${fileId}"]`);
      return node ? { status: node.getAttribute("data-file-status"), text: node.innerText } : null;
    }, IGNORE_FILE_ID);
    assert.ok(row, "回填完成后文件条目必须还在");
    assert.equal(row.status, "disabled", "回填不能把用户停用的状态改回启用");
    assert.match(row.text, /回填前名字\.txt/, "回填不能让名字消失");
    assert.doesNotMatch(row.text, /内容缺失|无法读取/, "内容已取回，不能标成缺失");

    const info = await blobSum(page, IGNORE_FILE_ID);
    assert.ok(info, "回填后内容应可读取");
    assert.equal(info.sum, checksum(bytes), "回填的内容必须与原文一致");
  }, opts);
});

test("邮件与自动化的「未接入」提示条都不再出现", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await setMode(page, false);
    mock.hold({});
    assert.ok(await sendMessage(page, "找出近一周的邮件"), "应能发出邮件类问题");
    const session = await mock.waitForSession(10000);
    session.beginAnswer("已为你读取近一周的 32 封邮件，摘要如下……");
    session.finish();
    await waitForText(page, "已为你读取近一周的 32 封邮件", 10000);
    assert.equal(await page.$("[data-capability-notice]"), null, "会话里不应再出现邮件未接入提示条");

    // 新建弹窗也不再展示「后台定时执行尚未接入」提示条。
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    assert.ok(await clickText(page, "新建"), "应能打开新建自动化弹窗");
    await page.waitForSelector(DIALOG, { timeout: 8000 });
    assert.equal(await page.$("[data-capability-notice]"), null, "新建弹窗不应再出现未接入提示条");
    await page.keyboard.press("Escape");

    // 演示模式同样没有这类提示条。
    await switchToDemo(page);
    assert.equal(await page.$("[data-capability-notice]"), null, "演示模式不应出现未接入提示条");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("小文件写入文件库失败后靠内联真正落盘，立即刷新内容仍在", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-inline-small.txt");
    const content = "小文件写不进文件库时靠内联保住的内容";
    fs.writeFileSync(filePath, content);

    await setMode(page, false);
    await createProject(page, "验收-小文件内联项目");
    // 让所有 put 事务在 success 后 abort：模拟 IndexedDB 写入失败（小文件应走内联兜底）。
    // FileReader 不受影响，因此 commitFileContents 必须能把内容真正读成 data URL 才算成功。
    await page.evaluate(() => {
      const realPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function patchedPut(...args) {
        const request = realPut.apply(this, args);
        const transaction = this.transaction;
        request.addEventListener("success", () => {
          try { transaction.abort(); } catch { /* 已提交则忽略 */ }
        });
        return request;
      };
    });

    await uploadSource(page, filePath);
    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 20000 }, "bluecloud-inline-small.txt");

    // 内联兜底成功：应进入来源，且不能提示「内容未能保存」。
    const bodyText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(bodyText, /bluecloud-inline-small\.txt 内容未能保存/, "内联成功就不该报内容保存失败");
    const stored = await readRealFiles(page);
    const entry = stored.find(file => file.name === "bluecloud-inline-small.txt");
    assert.ok(entry, "内联成功的文件应进入来源并落盘");
    assert.equal(entry.kind, "data", "IndexedDB 写失败的小文件应以内联 data URL 落盘");
    assert.ok(entry.dataUrl?.startsWith("data:"), "落盘记录必须带真实内容");

    // 立即刷新：同步落盘里已有内联内容，刷新后仍能读回，不能变成「内容缺失」。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-小文件内联项目");
    await clickText(page, "来源");
    await page.waitForSelector('[data-project-files="sources"]', { timeout: 8000 });
    const afterReload = await page.evaluate(() => document.body.innerText);
    assert.match(afterReload, /bluecloud-inline-small\.txt/, "刷新后文件条目必须还在");
    assert.doesNotMatch(afterReload, /内容缺失|无法读取/, "内联内容不应在刷新后丢失");
    const after = (await readRealFiles(page)).find(file => file.name === "bluecloud-inline-small.txt");
    assert.ok(after, "刷新后落盘记录必须还在");
    assert.ok(after.kind === "data" || after.kind === "idb", "刷新后内容必须有有效载体");
    if (after.kind === "data") {
      assert.equal(Buffer.from(after.dataUrl.split(",")[1], "base64").toString("utf8"), content, "内联内容必须与原文一致");
    } else {
      // 刷新后 IndexedDB 写入恢复正常，内容被正常落进文件库 —— 同样是可读的有效形态。
      const info = await blobSum(page, after.id);
      assert.ok(info, "刷新后文件内容必须可读");
      assert.equal(info.sum, checksum(Buffer.from(content)), "文件库内容必须与原文一致");
    }
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
    fs.unlinkSync(filePath);
  }, opts);
});

test("项目数据写入失败时不提示导入成功，文件不进入来源", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-save-fail.txt");
    fs.writeFileSync(filePath, "项目数据写失败时不能谎报成功");

    await setMode(page, false);
    await createProject(page, "验收-项目数据写失败");
    // 让「真实模式项目数据」在写入这次上传的文件时抛配额错误，模拟 localStorage 写失败。
    // 不能只让「下一次写」失败：页面在上传前后还可能有别的项目写入（自动保存、规范化）
    // 先把那一枪吃掉，真正带文件的那次反而写成功，用例就会假通过/假失败。
    await page.evaluate(() => {
      const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        const name = String(key);
        const payload = String(value);
        if (name.includes("bluecloud.app.projects") && !name.includes("demo")
          && payload.includes("bluecloud-save-fail.txt")) {
          const error = new Error("quota exceeded");
          error.name = "QuotaExceededError";
          throw error;
        }
        return real.call(this, key, value);
      };
    });
    await uploadSource(page, filePath);

    // 写失败必须明确提示，且绝不能提示「已添加」。
    await page.waitForSelector('[data-import-status="failed"]', {timeout:20000});
    assert.match(await page.$eval('[data-import-status="failed"]',row=>row.innerText), /bluecloud-save-fail\.txt[\s\S]*上传失败/);
    const body = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(body, /项目数据保存失败|内容未能保存|已添加 1 个文件到来源/, "项目数据写失败时不能提示导入成功");
    const stored = await readRealFiles(page);
    assert.equal(stored.find(file => file.name === "bluecloud-save-fail.txt"), undefined, "写失败的文件不能进入来源");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
    fs.unlinkSync(filePath);
  }, opts);
});

test("并发上传两个文件：串行落盘后两个都在，不互相覆盖", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await setMode(page, false);
    await createProject(page, "验收-并发上传项目");
    await clickText(page, "来源");
    await page.waitForSelector(UPLOAD_INPUT, { timeout: 8000 });

    // 用两个几乎同时的 change 事件制造并发上传窗口。修复前两个回调各自读旧快照、
    // 后写的覆盖先写的，只会留下一个文件；串行化后两个都应进入来源。
    await page.evaluate(() => {
      const input = document.querySelector('input[aria-label="上传项目来源文件"]');
      const pairs = [
        ["并行文件A.txt", "A 的内容"],
        ["并行文件B.txt", "B 的内容"],
      ];
      for (const [name, text] of pairs) {
        const data = new DataTransfer();
        data.items.add(new File([text], name, { type: "text/plain" }));
        input.files = data.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 20000 }, "并行文件A.txt");
    await page.waitForFunction(name => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name), { timeout: 20000 }, "并行文件B.txt");
    // 等同步落盘完成（两个文件都应写进 localStorage）。
    await sleep(800);
    const stored = await readRealFiles(page);
    assert.ok(stored.find(file => file.name === "并行文件A.txt"), "并发上传的 A 不应被覆盖");
    assert.ok(stored.find(file => file.name === "并行文件B.txt"), "并发上传的 B 不应被覆盖");

    // 立即刷新两份内容都还在。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProject(page, "验收-并发上传项目");
    await clickText(page, "来源");
    const after = await page.evaluate(() => document.body.innerText);
    assert.match(after, /并行文件A\.txt/, "刷新后 A 必须还在");
    assert.match(after, /并行文件B\.txt/, "刷新后 B 必须还在");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("Google 项目配置、文件字节与资料库归属：清空项目缓存、跨账号隔离、删除来源、保留旧工作台", {timeout:120000},async()=>{
  await withPage(browser,app,async({page,mock})=>{
    // 数据隔离用例不重复计时品牌动画；完整动效在 cloud-conversations 专项测试。
    await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
    const A="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",B="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    const name="Google项目验收", filename="bluecloud-cloud-project-file.txt", content="云端项目源文件测试";
    const filePath=path.join(os.tmpdir(),filename); fs.writeFileSync(filePath,content);
    const owned="artifact-authorized", orphan1="artifact-test-old-one", orphan2="artifact-test-old-two";
    const now=new Date().toISOString();
    const makeArtifact=(id,title)=>({id,title,schemaVersion:1,mode:"dashboard",visibility:"private",createdAt:now,updatedAt:now,currentVersion:1,versions:[{id:"version-"+id,version:1,createdAt:now,ops:[]}]});
    const artifacts=[makeArtifact(owned,"合法工作台"),makeArtifact(orphan1,"旧测试工作台一"),makeArtifact(orphan2,"旧测试工作台二")];
    const sources={
      [owned]:{conversationId:999,taskTitle:"错误本地来源"},
      [orphan1]:{conversationId:7,taskTitle:"实际云端来源"},
      [orphan2]:{conversationId:7,taskTitle:"实际云端来源"},
    };
    mock.cloudRows.set(A,{revision:1,conversations:[{id:7,title:"实际云端来源",messages:[{role:"ai",text:"当前账号生成",workbench:{name:"合法工作台",date:now,artifactId:owned}},{role:"ai",text:"删除测试",workbench:{name:"旧测试工作台二",date:now,artifactId:orphan2,deleted:true}}]}]});
    mock.cloudRows.set(B,{revision:1,conversations:[{id:7,title:"另一账号任务",messages:[{role:"ai",text:"不同工作台",workbench:{name:"合法工作台",date:now,artifactId:"different-id"}}]}]});
    const projectTab=async label=>{
      assert.ok(await page.evaluate(label=>{
        const button=[...document.querySelectorAll('[role="tablist"][aria-label="项目内容"] [role="tab"]')].find(t=>t.textContent.trim()===label);
        if(!button)return false;button.click();return true;
      },label));
      await page.waitForFunction(label=>[...document.querySelectorAll('[role="tablist"][aria-label="项目内容"] [role="tab"]')].some(t=>t.textContent.trim()===label && t.getAttribute("aria-selected")==="true"),{},label);
    };
    const checkLibrary=async owner=>{
      assert.ok(await page.evaluate(()=>{
        const target=document.querySelector('[data-sidebar-nav-item="library"]');
        if(!(target instanceof HTMLElement))return false;
        target.click();return true;
      }));
      await page.waitForSelector(".library-view");
      if(owner===A) await page.waitForSelector('[data-library-workbench="'+owned+'"]',{timeout:10000});
      const rows=await page.evaluate(()=>[...document.querySelectorAll("[data-library-workbench]")].map(row=>({id:row.getAttribute("data-library-workbench"),source:row.querySelectorAll("td")[1]?.getAttribute("title")})));
      assert.deepEqual(rows,owner===A?[{id:owned,source:"实际云端来源"}]:[]);
      assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem("bluecloud.artifacts.v1")).artifacts),artifacts);
    };
    page.on("dialog",dialog=>{if(dialog.type()==="beforeunload") void dialog.accept();});
    const login=async (owner,clear=true)=>{
      await page.evaluate(({owner,token,clear,artifacts,sources})=>{
        if(clear) {
          // 清空项目/对话数据以模拟新设备；同一台设备的历史本地工作台缓存是另一条隔离断言，原样保留。
          const oldArtifacts=localStorage.getItem("bluecloud.artifacts.v1"), oldSources=localStorage.getItem("bluecloud.workbench.sources.v1");
          localStorage.clear();
          localStorage.setItem("bluecloud.artifacts.v1",oldArtifacts??JSON.stringify({schemaVersion:1,artifacts}));
          localStorage.setItem("bluecloud.workbench.sources.v1",oldSources??JSON.stringify(sources));
        }
        localStorage.setItem("wb:login-session","google:"+owner);
        localStorage.setItem("wb:demo-mode","off");
        localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
      },{owner,token:cloudTestToken(owner),clear,artifacts,sources});
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    };
    const project=()=>mock.cloudProjects.get(A)?.projects.find(p=>p.name===name);
    const wait=async predicate=>{for(let i=0;i<60 && !predicate();i++)await sleep(200);assert.ok(predicate());};
    try{
      await login(A);
      await checkLibrary(A);
      await page.evaluate(()=>localStorage.setItem("bluecloud.app.projects",JSON.stringify([{id:1,name:"无归属旧项目",instruction:""}])));
      await createProject(page,name);
      await page.evaluate(()=>{document.querySelector('button[aria-label="编辑指令"]')?.click()});
      await page.waitForSelector('textarea[aria-label="项目指令"]');
      await page.type('textarea[aria-label="项目指令"]',"云端配置指令");
      await clickTextInDialog(page,"确定");
      await wait(()=>project()?.instruction==="云端配置指令");
      assert.equal(mock.cloudProjects.get(A).projects.some(p=>p.name==="无归属旧项目"),false);
      await uploadSource(page,filePath);
      await waitForText(page,filename,15000);
      await wait(()=>project()?.files.sources.some(f=>f.name===filename && f.kind==="cloud"));
      const entry=project().files.sources.find(f=>f.name===filename);
      assert.equal(mock.cloudProjectFiles.size,1);
      assert.deepEqual(mock.cloudProjectFiles.get(A+"/"+entry.id).bytes,Buffer.from(content));
      assert.equal(await blobSum(page,entry.id),null);
      assert.doesNotMatch(await page.evaluate(()=>localStorage.getItem("bluecloud.app.projects")??""),new RegExp(name));
      await login(A);
      await waitForText(page,name);
      await openProject(page,name);
      await waitForText(page,"云端配置指令");
      await projectTab("来源");
      await page.waitForSelector('[data-project-file="'+entry.id+'"]');
      await page.evaluate(()=>{
        window.__downloaded=[];
        const native=HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click=function(){if(!this.download)return native.call(this);window.__downloaded.push(fetch(this.href).then(r=>r.text()));};
      });
      await page.evaluate(id=>document.querySelector('[data-project-file="'+id+'"] button[aria-label^="文件操作"]')?.click(),entry.id);
      assert.ok(await clickText(page,"下载"));
      await page.waitForFunction(()=>window.__downloaded?.length===1,{timeout:10000});
      assert.deepEqual(await page.evaluate(()=>Promise.all(window.__downloaded)),[content]);
      await projectTab("任务");
      const input='textarea[placeholder="在“'+name+'”中开始对话"]';
      await page.waitForSelector(input,{timeout:10000});
      await page.type(input,"项目关联任务验收");
      assert.ok(await clickAria(page,"发送消息"));
      await waitForText(page,"已收到：项目关联任务验收");
      await wait(()=>mock.cloudRows.get(A)?.conversations.some(c=>c.projectId===project().id && c.messages.some(m=>m.text.includes("项目关联任务验收"))));
      // Another authenticated account must not see project metadata or fetch the bytes.
      await login(B,false);
      await checkLibrary(B);
      assert.equal(await page.evaluate(text=>document.body.innerText.includes(text),name),false);
      assert.equal(await page.evaluate(async id=>(await fetch("/api/project-files?id="+id,{headers:{Authorization:"Bearer "+JSON.parse(localStorage.getItem("wb:model-access")).token}})).status,entry.id),404);
      await login(A,false);
      await checkLibrary(A);
      await waitForText(page,name);
      assert.ok(await clickText(page,"项目"));
      await waitForText(page,"新建项目");
      assert.ok(await page.evaluate(title=>{
        const card=[...document.querySelectorAll('[role="button"]')].find(node=>!node.closest("[data-sidebar-drop-zone]") && (node.textContent||"").includes(title));
        if(!card)return false;card.click();return true;
      },name));
      await waitForText(page,"来源");
      await projectTab("来源");
      await page.waitForSelector('[data-project-file="'+entry.id+'"]');
      await page.evaluate(id=>document.querySelector('[data-project-file="'+id+'"] button[aria-label^="文件操作"]')?.click(),entry.id);
      assert.ok(await clickText(page,"删除"));
      await page.waitForSelector(DIALOG);
      assert.match(await page.$eval(DIALOG, dialog => dialog.innerText), /项目内所有成员将无法再引用此文件，且操作不可恢复/);
      assert.equal(project().files.sources.length,1,"确认前项目的源文件仍在");
      await clickTextInDialog(page,"取消");
      await page.waitForSelector(DIALOG,{hidden:true});
      assert.equal(project().files.sources.length,1,"取消不能删除文件");
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(e=>e.textContent.includes("删除成功"))),false);
      await page.evaluate(id=>document.querySelector('[data-project-file="'+id+'"] button[aria-label^="文件操作"]')?.click(),entry.id);
      assert.ok(await clickText(page,"删除"));
      await page.waitForSelector(DIALOG);
      await clickTextInDialog(page,"确定");
      await wait(()=>project()?.files.sources.length===0);
      await page.waitForFunction(() => [...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(e => e.textContent.includes("删除成功") && getComputedStyle(e).borderColor === "rgb(56, 227, 138)" && e.querySelector('img[data-icon-source="/assets/3486a.svg"]')), {timeout:8000});
      assert.equal(await page.evaluate(async id=>(await fetch("/api/project-files?id="+id,{headers:{Authorization:"Bearer "+JSON.parse(localStorage.getItem("wb:model-access")).token}})).status,entry.id),404);
    } finally { fs.unlinkSync(filePath); }
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("导入面板：移除进行中及失败项只影响对应记录，重试和成功来源保持原逻辑", {timeout:90000}, async()=>{
 await withPage(browser,app,async({page,errors})=>{
  const name="验收-导入任务移除";
  await page.evaluate(name=>{
   localStorage.setItem("wb:demo-mode","off");
   localStorage.setItem("bluecloud.app.projects",JSON.stringify([{id:99821,name,instruction:"",files:{sources:[],artifacts:Array.from({length:4},(_,i)=>({
    id:'cancel-import-artifact-'+i,name:'导入验收-'+(i+1)+'.pdf',owner:"我",createdAt:Date.now()-i,status:"enabled",kind:"url",url:"/assets/demo-files/demo-file-01.pdf",size:1024
   }))}}]));
  },name);
  await page.reload({waitUntil:"domcontentloaded"});
  await page.waitForSelector(CHAT_TEXTAREA,{timeout:10000});
  await openProject(page,name);await clickText(page,"来源");
  assert.ok(await clickText(page,"上传文件"));assert.ok(await clickText(page,"从产物中添加"));
  await page.waitForSelector(DIALOG);
  const selected=await page.$$eval(DIALOG+' [role="checkbox"]',rows=>{const targets=rows.filter(row=>row.textContent.includes('导入验收-'));targets.forEach(row=>row.click());return targets.length});
  assert.equal(selected,4);await clickTextInDialog(page,"确定");
  const panel='section[aria-label="文件导入面板"]';
  await page.waitForFunction(selector=>document.querySelector(selector)?.querySelectorAll('[data-import-task]').length===4,{},panel);
  const margin=()=>page.$eval(panel,el=>{const r=el.getBoundingClientRect();return {right:window.innerWidth-r.right,bottom:window.innerHeight-r.bottom}});
  assert.deepEqual(await margin(),{right:24,bottom:24});
  assert.equal(await page.$(panel+' button[aria-label="关闭文件导入面板"]'),null);
  const tasks=await page.$$eval(panel+' [data-import-task]',rows=>rows.map(r=>({id:r.dataset.importTask,status:r.dataset.importStatus,name:r.querySelector('span.min-w-0>span').textContent,desc:r.innerText})));
  const cancelled=tasks.filter(t=>t.status==='uploading').at(-1);
  assert.ok(cancelled);
  const retry=tasks.find(t=>t.desc.includes('解析失败')),failed=tasks.find(t=>t.desc.includes('上传失败'));
  assert.ok(retry&&failed);
  const row=id=>panel+' [data-import-task="'+id+'"]';
  await page.hover(row(cancelled.id));
  await page.click(row(cancelled.id)+' button[aria-label^="移除附件"]');
  await page.waitForSelector(row(cancelled.id),{hidden:true});
  await page.hover(row(failed.id));await page.click(row(failed.id)+' button[aria-label^="移除附件"]');
  await page.waitForSelector(row(failed.id),{hidden:true});
  await page.click(row(retry.id)+' button[aria-label^="重试"]');
  await page.waitForSelector(row(retry.id)+'[data-import-status="uploading"]');
  assert.equal(await page.$(panel+' button[aria-label="关闭文件导入面板"]'),null);
  await page.waitForSelector(row(retry.id)+'[data-import-status="done"]',{timeout:10000});
  await sleep(3000); // both original timers and retried import had time to finish.
  const current=await page.$$eval(panel+' [data-import-task]',rows=>rows.map(r=>({status:r.dataset.importStatus,name:r.querySelector('span.min-w-0>span').textContent,remove:!!r.querySelector('button[aria-label^="移除附件"]')})));
  assert.equal(current.length,2);assert.ok(current.every(r=>r.status==='done'&&!r.remove));
  assert.equal(await page.$$eval('[data-sonner-toast]',rows=>rows.filter(r=>/已添加 .* 文件到来源|未能保存|保存失败/.test(r.textContent)).length),0);
  const files=await readRealFiles(page);const actual=files.filter(f=>f.projectName===name).map(f=>f.name).sort();
  assert.deepEqual(actual,current.map(r=>r.name).sort());
  assert.ok(!actual.includes(cancelled.name)&&!actual.includes(failed.name));
  const sources=await page.$eval('[data-project-files="sources"]',el=>el.innerText);
  assert.ok(!sources.includes(cancelled.name)&&!sources.includes(failed.name));
  assert.ok(await page.$(panel+' button[aria-label="关闭文件导入面板"]'));
  await page.click(panel+' button[aria-label="收起文件导入面板"]');
  await page.waitForSelector(panel+' button[aria-label="展开文件导入面板"]');
  assert.deepEqual(await margin(),{right:24,bottom:24});
  await page.click(panel+' button[aria-label="展开文件导入面板"]');
  await page.waitForSelector(panel+' button[aria-label="关闭文件导入面板"]');
  assert.deepEqual(await margin(),{right:24,bottom:24});
  await page.click(panel+' button[aria-label="关闭文件导入面板"]');
  await page.waitForSelector(panel,{hidden:true});
  const after=await readRealFiles(page);assert.deepEqual(after.filter(f=>f.projectName===name).map(f=>f.name).sort(),actual);
  assert.deepEqual(errors,[]);
 },opts);
});

test("真实本地导入：已开始写入内容但未提交项目元信息时取消，不会迟到写入来源", {timeout:90000}, async()=>{
 await withPage(browser,app,async({page,errors})=>{
  const fixture=path.join(os.tmpdir(),"bluecloud-import-cancel-before-publish.txt");
  fs.writeFileSync(fixture,"仅用于本地测试的虚构文件");
  try{
   await setMode(page,false);await createProject(page,"验收-本地导入取消");
   await page.evaluate(()=>{
    const original=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      const tx=this.transaction,complete=tx.oncomplete;
      if(this.name==='blobs'&&complete&&!window.__importCancelStage){
        window.__importCancelStage=true;
        tx.oncomplete=function(event){setTimeout(()=>complete.call(this,event),2000)};
      }
      return original.apply(this,args);
    };
   });
   await uploadSource(page,fixture);
   await page.waitForFunction(()=>window.__importCancelStage===true);
   const row='[data-import-status="uploading"]';
   await page.waitForSelector(row);
   await page.hover(row);await page.click(row+' button[aria-label^="移除附件"]');
   await page.waitForSelector('section[aria-label="文件导入面板"]',{hidden:true});
   await sleep(2500);
   assert.doesNotMatch(await page.$eval('[data-project-files="sources"]',el=>el.innerText),/bluecloud-import-cancel-before-publish\.txt/);
   assert.ok(!(await readRealFiles(page)).some(f=>f.name==='bluecloud-import-cancel-before-publish.txt'));
   assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/已添加 1 个文件到来源/);
   assert.deepEqual(errors,[]);
  }finally{fs.unlinkSync(fixture)}
 },opts);
});
