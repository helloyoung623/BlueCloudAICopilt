// 预置演示项目的文件边界（回归）：
// ・预置演示项目本身不带 files，界面靠演示兜底显示示例来源；上传一个文件时必须以这份示例为底追加，
//   不能因为「按真实模式取基底」把示例整批覆盖掉（旧实现的 bug）。
// ・新建项目（演示 / 真实）必须保持空数据，自动化的预置任务与模拟记录不能窜进真实模式。
// ・上传还在等待时切走模式：这一批不能写进另一个模式，也不能把原模式的示例抹掉。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickText, sleep, waitForText, withPage } from "./harness.mjs";
import { clickMenuItem, openAutomationMore, startAutomationCreation } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const opts = { skipSplash: true };
const UPLOAD_INPUT = 'input[aria-label="上传项目来源文件"]';
const SOURCES_PANEL = '[data-project-files="sources"]';
// 预置演示项目与其示例来源（DEMO_PROJECT_FILES 的前两条：一条来自 url、一条来自补充种子）
const DEMO_PROJECT = "品牌升级专项";
const DEMO_SOURCE = "项目现场照片.jpeg";
const DEMO_SOURCE_2 = "需求确认纪要.docx";
// 演示种子里的自动化任务与模拟执行记录文案，真实模式一条都不该出现
const DEMO_AUTOMATION = "每日早报";
const DEMO_RUN_TEXT = "汇总行业新闻与竞品动态";
const DEMO_PROJECTS_KEY = "bluecloud.demo.bluecloud.app.projects";
const REAL_PROJECTS_KEY = "bluecloud.app.projects";

const escapeForRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function setMode(page, demo) {
  await page.evaluate(value => localStorage.setItem("wb:demo-mode", value ? "on" : "off"), demo);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
}

/**
 * 在页内切模式（不刷新）：走的就是 demo-mode 组件里跨窗口同步那条路径，
 * 效果与点演示条按钮一致（setGlobalDemoMode + setIsDemoMode），但不用等密码弹窗，
 * 便于把「切模式」精确塞进上传等待窗口里。
 */
async function switchModeInPage(page, demo) {
  await page.evaluate(value => {
    const next = value ? "on" : "off";
    localStorage.setItem("wb:demo-mode", next);
    window.dispatchEvent(new StorageEvent("storage", { key: "wb:demo-mode", newValue: next, storageArea: localStorage }));
  }, demo);
  await page.waitForFunction(value => localStorage.getItem("wb:demo-mode") === (value ? "on" : "off"), { timeout: 8000 }, demo);
}

/** 进「项目」页：按侧栏入口点，避免误点侧栏里的项目行。 */
async function openProjectsPage(page) {
  const clicked = await page.evaluate(() => {
    const target = document.querySelector('[data-sidebar-nav-item="projects"]');
    if (!(target instanceof HTMLElement)) return false;
    target.click();
    return true;
  });
  assert.ok(clicked, "侧栏应有项目入口");
  await waitForText(page, "新建项目", 8000);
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
  await openProjectsPage(page);
  assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
  await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
  await page.type('input[placeholder="请输入项目名称"]', name);
  await clickTextInDialog(page, "确定");
  await waitForText(page, name, 8000);
  await page.waitForSelector("#project-configuration", { timeout: 8000 });
}

/** 只点内容区里的项目卡片：侧栏同名行点开会留在会话页，不是项目详情。 */
async function openProject(page, name) {
  const opened = await page.evaluate(title => {
    const card = [...(document.querySelector("main")?.querySelectorAll('[role="button"]') ?? [])]
      .find(node => (node.textContent || "").includes(title));
    if (!card) return false;
    card.click();
    return true;
  }, name);
  assert.ok(opened, `应能打开项目「${name}」`);
  await page.waitForSelector("#project-configuration", { timeout: 8000 });
}

async function openSources(page) {
  assert.ok(await clickText(page, "来源"), "应能切到「来源」页签");
  await page.waitForSelector(SOURCES_PANEL, { timeout: 8000 });
}

async function uploadFile(page, filePath) {
  await page.waitForSelector(UPLOAD_INPUT, { timeout: 8000 });
  const input = await page.$(UPLOAD_INPUT);
  assert.ok(input, "来源页应有上传入口");
  await input.uploadFile(filePath);
}

/** 直接读 localStorage 里某个模式分区的项目文件（不经产品代码）。 */
async function readStoredFiles(page, key) {
  return page.evaluate(storageKey => {
    try {
      const list = JSON.parse(localStorage.getItem(storageKey) || "[]");
      return list.flatMap(project => (project.files?.sources ?? []).map(file => ({ name: file.name, projectName: project.name, kind: file.kind })));
    } catch {
      return [];
    }
  }, key);
}

async function bodyText(page) {
  return page.evaluate(() => document.body.innerText);
}

/**
 * 确认真实模式真的生效：开关 off，且演示条文案变成「进入演示模式」。
 * 这两条已经由产品自己判定过凭证（readDemoMode 在凭证无效时会把开关写回 on），
 * 所以只要开关没被写回 on，就说明产品认可这次切换。
 * 本文件用回归探针的预置凭证（只在内存里），因此不要求 localStorage 里有持久化凭证；
 * 「密码解锁 → 凭证落盘」那条链路由 mode-data-isolation 的搜索用例专门覆盖。
 */
async function assertRealMode(page) {
  const state = await page.evaluate(() => ({
    flag: localStorage.getItem("wb:demo-mode"),
    barText: (document.querySelector(".demo-mode-bar button")?.textContent || "").trim(),
  }));
  assert.equal(state.flag, "off", "切到真实模式后开关必须是 off（被写回 on 就说明回落成演示模式了）");
  assert.match(state.barText, /进入演示模式/, "演示条应显示「进入演示模式」才是真实模式");
}

test("预置演示项目上传文件后示例来源仍在，刷新后也保留", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-demo-keep-examples.txt");
    fs.writeFileSync(filePath, "演示项目上传后示例不能被覆盖");

    await setMode(page, true);
    await openProjectsPage(page);
    await waitForText(page, DEMO_PROJECT, 8000);
    await openProject(page, DEMO_PROJECT);
    await openSources(page);

    // 预置演示项目没有显式 files：界面显示的是演示兜底的那批示例来源。
    const before = await bodyText(page);
    assert.match(before, new RegExp(escapeForRegExp(DEMO_SOURCE)), "预置演示项目应显示示例来源");
    assert.match(before, new RegExp(escapeForRegExp(DEMO_SOURCE_2)), "预置演示项目应显示补充示例来源");

    await uploadFile(page, filePath);
    await waitForText(page, "bluecloud-demo-keep-examples.txt", 20000);

    // 关键断言：上传只应「追加」，示例来源不能被替换掉。
    const afterUpload = await bodyText(page);
    assert.match(afterUpload, /bluecloud-demo-keep-examples\.txt/, "上传的文件应出现在来源里");
    assert.match(afterUpload, new RegExp(escapeForRegExp(DEMO_SOURCE)), "上传后示例来源不能丢失");
    assert.match(afterUpload, new RegExp(escapeForRegExp(DEMO_SOURCE_2)), "上传后补充示例来源不能丢失");

    // 落盘也应是「示例 + 新文件」，而不是只剩新文件。
    const stored = await readStoredFiles(page, DEMO_PROJECTS_KEY);
    const storedForProject = stored.filter(file => file.projectName === DEMO_PROJECT);
    assert.ok(storedForProject.some(file => file.name === DEMO_SOURCE), "演示分区落盘必须保留示例来源");
    assert.ok(storedForProject.some(file => file.name === "bluecloud-demo-keep-examples.txt"), "演示分区落盘应写入新文件");

    // 立即刷新：示例与新文件都还在。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProjectsPage(page);
    await waitForText(page, DEMO_PROJECT, 8000);
    await openProject(page, DEMO_PROJECT);
    await openSources(page);
    await waitForText(page, "bluecloud-demo-keep-examples.txt", 10000);
    const afterReload = await bodyText(page);
    assert.match(afterReload, new RegExp(escapeForRegExp(DEMO_SOURCE)), "刷新后示例来源必须还在");
    assert.match(afterReload, new RegExp(escapeForRegExp(DEMO_SOURCE_2)), "刷新后补充示例来源必须还在");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
    fs.unlinkSync(filePath);
  }, opts);
});

test("新建项目在演示 / 真实模式都保持空数据，真实模式不出现预置自动化任务", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    // 演示模式：新建项目不能凭空长出示例来源。
    await setMode(page, true);
    await createProject(page, "验收-演示新建空项目");
    await openSources(page);
    const demoBody = await bodyText(page);
    assert.match(demoBody, /暂无文件/, "演示模式新建项目应显示空态");
    assert.doesNotMatch(demoBody, new RegExp(escapeForRegExp(DEMO_SOURCE)), "演示模式新建项目不得填充示例来源");

    // 真实模式：同样必须是空的。
    await setMode(page, false);
    await createProject(page, "验收-真实新建空项目");
    await openSources(page);
    const realBody = await bodyText(page);
    assert.match(realBody, /暂无文件/, "真实模式新建项目应显示空态");
    assert.doesNotMatch(realBody, new RegExp(escapeForRegExp(DEMO_SOURCE)), "真实模式新建项目不得填充示例来源");

    // 自动化：真实模式不能冒出演示用的预置任务与模拟执行记录。
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await page.waitForFunction(() => document.body.innerText.includes("已暂停"), { timeout: 8000 });
    const automationBody = await bodyText(page);
    assert.doesNotMatch(automationBody, new RegExp(escapeForRegExp(DEMO_AUTOMATION)), "真实模式不应出现演示预置自动化任务");
    assert.doesNotMatch(automationBody, new RegExp(escapeForRegExp(DEMO_RUN_TEXT)), "真实模式不应出现模拟执行记录");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("演示模式新建自动化任务不带预置执行记录", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    // 同一浏览器实例里前面的用例会留下 localStorage；先清干净，避免拿到别人建的同名任务。
    await page.evaluate(() => localStorage.clear());
    await setMode(page, true);

    // 走真实的「新建自动化任务」链路（弹窗 → 会话 → create_automation 落库），
    // 模型由回归 mock 扮演；任务本身仍是用户新建的，不能继承任何示例执行记录。
    const session = await startAutomationCreation(page, mock);
    assert.equal(session.createAutomationTask(), true, "应模拟模型真的建出任务");
    assert.equal(session.finish(), true);
    await waitForText(page, "整理本周竞品动态", 10000);

    // 落库层面直接核对：新任务 records 必须是空数组，而不是种子那几条示例。
    // 任务落盘有 250ms 防抖，先等它进存储再断言。
    await page.waitForFunction(() => {
      const tasks = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.app.automation") ?? "[]");
      return tasks.some(item => item.title === "整理本周竞品动态");
    }, { timeout: 8000 });
    const createdRecords = await page.evaluate(() => {
      const tasks = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.app.automation") ?? "[]");
      const created = tasks.find(item => item.title === "整理本周竞品动态");
      return created ? (created.records?.length ?? 0) : -1;
    });
    assert.equal(createdRecords, 0, "新建的演示自动化任务不能带预置执行记录");

    // 详情页「运行记录」也应是空态，且不出现种子里的模拟耗时 / 模拟失败文案。
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "整理本周竞品动态", 8000);
    assert.ok(await openAutomationMore(page, "整理本周竞品动态"), "应能打开任务更多菜单");
    assert.ok(await clickMenuItem(page, "执行记录"), "应能打开执行记录");
    await clickMenuItem(page, "运行记录");
    await waitForText(page, "暂无运行记录", 8000);
    const detail = await bodyText(page);
    assert.doesNotMatch(detail, /耗时：4m59s/, "新建任务不能出现预置模拟耗时");
    assert.doesNotMatch(detail, /套餐用量已用完/, "新建任务不能出现预置模拟失败记录");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("上传等待期间切模式：不写进另一个模式，原模式示例不被抹掉", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    const filePath = path.join(os.tmpdir(), "bluecloud-mode-switch-upload.txt");
    fs.writeFileSync(filePath, "切模式期间还在飞的上传");

    // 同一浏览器实例里前面的用例上传过文件，演示分区里会留下 idb 来源；
    // 那些来源在加载时会触发文件库回填（提前 open），本用例就测不到「上传卡住」的窗口。
    // 所以先清空 localStorage，让演示种子重新干净落一遍。
    await page.evaluate(() => localStorage.clear());
    await setMode(page, true);
    await openProjectsPage(page);
    await waitForText(page, DEMO_PROJECT, 8000);
    await openProject(page, DEMO_PROJECT);
    await openSources(page);

    // 把文件库打开延后 2.5 秒，并给这次打开打点：
    // 打点就是「上传还在等待」的客观证据，而不是靠 sleep 猜时机。
    await page.evaluate(() => {
      const realOpen = IDBFactory.prototype.open;
      window.__contentOpenStarts = 0;
      IDBFactory.prototype.open = function patchedOpen(name, ...rest) {
        const request = realOpen.call(this, name, ...rest);
        if (String(name) === "bluecloud-file-content") window.__contentOpenStarts += 1;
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

    await uploadFile(page, filePath);
    // 先确认上传确实卡在等待中：内容写入已经开始（打点命中），但文件还没进来源、也还没落盘。
    await page.waitForFunction(() => (window.__contentOpenStarts || 0) > 0, { timeout: 8000 });
    assert.doesNotMatch(await bodyText(page), /bluecloud-mode-switch-upload\.txt/, "上传完成前不应出现在来源里");
    const pendingStored = await readStoredFiles(page, DEMO_PROJECTS_KEY);
    assert.equal(pendingStored.filter(file => file.name === "bluecloud-mode-switch-upload.txt").length, 0,
      "上传完成前不应已经落盘");

    // 确认上传在等待之后，再切走模式。
    await switchModeInPage(page, false);
    // 切模式必须真的生效，否则「没写进真实模式」就成了空断言。
    await assertRealMode(page);
    await sleep(4000);

    // 这一批针对的是旧模式，不能写进真实模式。
    const real = await readStoredFiles(page, REAL_PROJECTS_KEY);
    assert.equal(real.filter(file => file.name === "bluecloud-mode-switch-upload.txt").length, 0, "切到真实模式后，演示模式的上传不能写进真实项目");

    // 切回演示模式：示例来源原样保留，也没有留下半截的上传条目。
    await switchModeInPage(page, true);
    await openProjectsPage(page);
    await waitForText(page, DEMO_PROJECT, 8000);
    await openProject(page, DEMO_PROJECT);
    await openSources(page);
    const demoBody = await bodyText(page);
    assert.match(demoBody, new RegExp(escapeForRegExp(DEMO_SOURCE)), "切模式不应抹掉预置示例来源");
    assert.doesNotMatch(demoBody, /bluecloud-mode-switch-upload\.txt/, "等待期间切走模式的上传不应写入来源");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
    fs.unlinkSync(filePath);
  }, opts);
});
