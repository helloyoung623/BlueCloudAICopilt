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

    // 详情页「执行记录」也应是空态，且不出现种子里的模拟耗时 / 模拟失败文案。
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "整理本周竞品动态", 8000);
    assert.ok(await openAutomationMore(page, "整理本周竞品动态"), "应能打开任务更多菜单");
    assert.ok(await clickMenuItem(page, "执行记录"), "应能打开执行记录");
    await clickMenuItem(page, "执行记录");
    await waitForText(page, "暂无执行记录", 8000);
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

test("来源里的文件夹下钻成文件夹页（面包屑），行 hover 用设计稿灰底", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await setMode(page, true);
    await openProjectsPage(page);
    await waitForText(page, DEMO_PROJECT, 8000);
    await openProject(page, DEMO_PROJECT);
    await openSources(page);

    const folderRow = '[data-project-file="source-folder-demo"]';
    await page.waitForSelector(folderRow, { timeout: 8000 });

    // 文件夹行：黄色文件夹图标 + 展开按钮 + hover 才出现的三角。
    const folder = await page.$(folderRow);
    assert.ok(folder, "来源列表应显示演示文件夹行");
    assert.equal(await folder.evaluate(node => node.getAttribute("data-folder-row")), "true", "该行应标记为文件夹");
    const iconSrc = await folder.$eval("td img", node => node.getAttribute("src"));
    assert.match(iconSrc, /cloud-folder\.png/, "文件夹应用黄色文件夹图标");

    // 名称排版对齐设计稿 Text Regular/T2（Figma 10827:59773）：14px / 400 / 22px 行高。
    // button 默认样式曾把它顶成 16px/500，这里回归防止再被覆盖。
    const nameStyle = await folder.$eval("td button span", node => {
      const cs = getComputedStyle(node);
      return { fontSize: cs.fontSize, fontWeight: cs.fontWeight, lineHeight: cs.lineHeight };
    });
    assert.equal(nameStyle.fontSize, "14px", "文件夹名称字号应为 14px（与表格正文一致）");
    assert.equal(nameStyle.fontWeight, "400", "文件夹名称字重应为 400 Regular");
    assert.equal(nameStyle.lineHeight, "22px", "文件夹名称行高应为 22px");

    // 下钻按钮用设计稿的细 chevron，不是粗 drill-right 箭头。
    const enter = await folder.$('button[aria-label^="进入文件夹"]');
    assert.ok(enter, "文件夹行应有进入文件夹的按钮");
    const chevronSrc = await enter.$eval("img", node => node.getAttribute("src"));
    assert.match(chevronSrc, /chevron-right-line\.svg/, "进入三角应用设计稿细 chevron 图标");

    // 根级：显示 tab，不显示面包屑；子文件默认不显示。
    assert.equal(await page.$eval('[role="tablist"]', node => !!node), true, "根级应显示 tab 群");
    assert.equal(await page.$$eval("[data-folder-breadcrumb]", nodes => nodes.length), 0, "根级不应显示文件夹面包屑");
    assert.equal(await page.$$eval('[data-folder-child="true"]', nodes => nodes.length), 0, "根级不应有子文件行");
    const uploadButtonCount = () => page.$$eval('[aria-haspopup="menu"]', nodes => nodes.filter(node => node.textContent?.includes("上传文件")).length);
    assert.equal(await uploadButtonCount(), 1, "根级来源应显示「上传文件」按钮");

    // 下钻进入文件夹页：tab 消失，出现面包屑「全部文件 / 文件夹名称」，列表变成子文件。
    await enter.click();
    await page.waitForSelector("[data-folder-breadcrumb]", { timeout: 5000 });
    const crumb = await page.$eval("[data-folder-breadcrumb]", node => node.textContent?.replace(/\s+/g, ""));
    assert.equal(crumb, "全部文件/文件夹名称", "面包屑应为「全部文件 / 文件夹名称」");
    assert.equal(await page.$eval("[data-folder-breadcrumb-current]", node => node.textContent?.trim()), "文件夹名称", "面包屑当前段应为文件夹名");
    // 面包屑样式与顶部「项目 / 品牌升级专项」一致：父级 14px/400/0.38、分隔符 12px、当前级 14px/400/0.88。
    const crumbStyle = await page.evaluate(() => {
      const nav = document.querySelector("[data-folder-breadcrumb]");
      const st = el => { const c = getComputedStyle(el); return { size: c.fontSize, weight: c.fontWeight, color: c.color }; };
      return {
        parent: st(nav.querySelector("button")),
        slash: st(nav.querySelector("span[aria-hidden]")),
        current: st(nav.querySelector("[data-folder-breadcrumb-current]")),
      };
    });
    assert.deepEqual(crumbStyle.parent, { size: "14px", weight: "400", color: "rgba(0, 0, 0, 0.38)" }, "面包屑父级应为 14px/400/0.38");
    assert.deepEqual(crumbStyle.slash, { size: "12px", weight: "400", color: "rgba(0, 0, 0, 0.26)" }, "面包屑分隔符应为 12px/0.26");
    assert.deepEqual(crumbStyle.current, { size: "14px", weight: "400", color: "rgba(0, 0, 0, 0.88)" }, "面包屑当前级应为 14px/400/0.88");
    assert.equal(await page.$$eval('[role="tablist"]', nodes => nodes.length), 0, "文件夹页不应显示 tab 群");
    assert.equal(await page.$$eval('[data-folder-row="true"]', nodes => nodes.length), 0, "文件夹页不应再显示文件夹行");
    const childNames = await page.$$eval('[data-project-file] td:first-child', nodes => nodes.map(node => node.textContent?.trim()));
    assert.ok(childNames.includes("星河项目方案.docx"), "文件夹页应显示子文件「星河项目方案.docx」");
    assert.ok(childNames.includes("季度经营数据.xlsx"), "文件夹页应显示子文件「季度经营数据.xlsx」");
    assert.equal(await uploadButtonCount(), 0, "文件夹页不应显示「上传文件」按钮");

    // 点「全部文件」返回根级：面包屑消失，tab 与文件夹行恢复。
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll("[data-folder-breadcrumb] button")].find(b => b.textContent?.includes("全部文件"));
      btn?.click();
    });
    await page.waitForFunction(() => !document.querySelector("[data-folder-breadcrumb]"), { timeout: 5000 });
    assert.equal(await page.$$eval('[role="tablist"]', nodes => nodes.length), 1, "返回后应恢复 tab 群");
    assert.equal(await page.$$eval('[data-folder-row="true"]', nodes => nodes.length), 1, "返回后应恢复文件夹行");
    assert.equal(await uploadButtonCount(), 1, "返回根级后应恢复「上传文件」按钮");

    // hover：行背景应为设计稿 #F2F2F2（rgb(242,242,242)），圆角 8px 落在首末 td。
    // 下钻返回后 DOM 已重建，重新取文件夹行句柄。
    const folderBack = await page.$(folderRow);
    assert.ok(folderBack, "返回后应能重新拿到文件夹行");
    await folderBack.hover();
    await page.waitForFunction(() => {
      const cell = document.querySelector('[data-project-file="source-folder-demo"] td');
      return cell && getComputedStyle(cell).backgroundColor === "rgb(242, 242, 242)";
    }, { timeout: 5000 });
    const corners = await folderBack.evaluate(node => {
      const cells = [...node.querySelectorAll("td")];
      return { first: getComputedStyle(cells[0]).borderTopLeftRadius, last: getComputedStyle(cells[cells.length - 1]).borderTopRightRadius };
    });
    assert.equal(corners.first, "8px", "hover 背景首列应有 8px 圆角");
    assert.equal(corners.last, "8px", "hover 背景末列应有 8px 圆角");

    // hover 时灰底上下的分割线要隐藏：自身顶线与下一行顶线（灰底下方那条）都应变透明。
    const divider = await folderBack.evaluate(node => {
      const next = node.nextElementSibling;
      return {
        self: getComputedStyle(node).borderTopColor,
        next: next ? getComputedStyle(next).borderTopColor : null,
      };
    });
    assert.equal(divider.self, "rgba(0, 0, 0, 0)", "hover 行自身顶部分割线应隐藏");
    assert.equal(divider.next, "rgba(0, 0, 0, 0)", "hover 行下方的分割线应隐藏");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("旧版 localStorage 里退化成普通文件的文件夹行会还原成文件夹", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await setMode(page, true);
    await openProjectsPage(page);
    await waitForText(page, DEMO_PROJECT, 8000);
    // 模拟旧版持久化：isFolder / children 丢失，只剩一条普通来源文件「文件夹名称」。
    await page.evaluate(name => {
      const key = "bluecloud.demo.bluecloud.app.projects";
      const list = JSON.parse(localStorage.getItem(key) ?? "[]");
      const project = list.find(item => item.name === name);
      if (project) {
        project.files = {
          sources: [{
            id: "source-folder-demo", name: "文件夹名称", owner: "Aiden Chen",
            createdAt: 1766000000000, status: "enabled", size: 2048, kind: "url", url: "https://example.com/demo.pdf",
          }],
          artifacts: [],
        };
      }
      localStorage.setItem(key, JSON.stringify(list));
    }, DEMO_PROJECT);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await openProjectsPage(page);
    await waitForText(page, DEMO_PROJECT, 8000);
    await openProject(page, DEMO_PROJECT);
    await openSources(page);
    await page.waitForSelector('[data-project-file="source-folder-demo"]', { timeout: 8000 });
    const src = await page.$eval('[data-project-file="source-folder-demo"] td img', node => node.getAttribute("src"));
    assert.match(src, /cloud-folder\.png/, "旧数据里的文件夹行应还原为黄色文件夹图标");
    await page.click('[data-project-file="source-folder-demo"] button[aria-label^="进入文件夹"]');
    await page.waitForSelector("[data-folder-breadcrumb]", { timeout: 5000 });
    const names = await page.$$eval("[data-project-file] td:first-child", nodes => nodes.map(node => node.textContent?.trim()));
    assert.ok(names.includes("星河项目方案.docx"), "还原后的文件夹应能下钻看到子文件");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});
