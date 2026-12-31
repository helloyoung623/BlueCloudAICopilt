// 回归：工作台是产物，生成后必须在资料库有一条记录；与生成它的任务联动。
//  1. 演示模式：资料库最上方是两条 mock 工作台，名称/来源/图标正确；默认导航里有工作台 A，
//     它的生成任务不在任务列表；工作台 B 的任务在任务列表且第一条就是生成工作台的任务。
//  2. 点导航里的工作台默认全屏，收起全屏后左侧是生成它的任务。
//  3. 加入导航后生成它的任务从任务列表移除；取消导航后任务回到任务列表。
//  4. 真实模式生成工作台同样落资料库，来源 = 任务名（任务在项目下显示「项目名/任务名」），
//     改名同步资料库/导航/消息卡片，行尾菜单六项全部生效。
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalArtifactStore } from "../../src/app/workbench/artifact.ts";
import {
  CHAT_TEXTAREA, cloudTestToken,
  clickAria,
  clickText,
  sendMessage,
  sleep,
  startInRealMode,
  waitForIdle,
  waitForPause,
  waitForText,
  withPage,
} from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const opts = { skipSplash: true };
const DEMO_ARTIFACTS_KEY = "bluecloud.demo.bluecloud.artifacts.v1";
const DEMO_NAV_KEY = "bluecloud.demo.bluecloud.nav-workbenches";
const REAL_SOURCE_KEY = "bluecloud.workbench.sources.v1";
const DEMO_CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const REAL_ARTIFACTS_KEY = "bluecloud.artifacts.v1";
const REAL_NAV_KEY = "bluecloud.nav-workbenches";
const REAL_CONVERSATIONS_KEY = "bluecloud.app.conversations";

async function resetDemo(page) {
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
  await sleep(500);
}

// 导航里某个工作台条目的选中态（含「更多」折叠区）；data-active 由选中态直接写入。
const navRowActiveState = (page, workbenchId) => page.evaluate((id) => {
  const row = [...document.querySelectorAll('[data-sidebar-nav-item], [data-nav-workbench]')]
    .find(node => node.getAttribute("data-sidebar-nav-item") === `wb:${id}` || node.getAttribute("data-nav-workbench") === id);
  if (!row) return null;
  return row.hasAttribute("data-active");
}, workbenchId);

// 等导航项进入 / 退出选中态再断言，避开 React 提交与 CSS 过渡的时序。
async function expectNavWorkbenchActive(page, workbenchId, expected) {
  await page.waitForFunction(
    (id, want) => {
      const row = [...document.querySelectorAll('[data-sidebar-nav-item], [data-nav-workbench]')]
        .find(node => node.getAttribute("data-sidebar-nav-item") === `wb:${id}` || node.getAttribute("data-nav-workbench") === id);
      return !!row && row.hasAttribute("data-active") === want;
    },
    { timeout: 8000 },
    workbenchId,
    expected,
  );
  const actual = await navRowActiveState(page, workbenchId);
  assert.equal(actual, expected, `工作台 ${workbenchId} 导航项选中态应为 ${expected}`);
}

async function openLibrary(page) {
  const clicked = await page.evaluate(() => {
    const target = document.querySelector('[data-sidebar-nav-item="library"]');
    if (!(target instanceof HTMLElement)) return false;
    target.click();
    return true;
  });
  assert.equal(clicked, true, "侧栏应有资料库入口");
  await page.waitForSelector(".library-view", { timeout: 8000 });
}

const libraryRows = page => page.evaluate(() =>
  [...document.querySelectorAll(".library-table tbody tr")].map(row => {
    const cells = row.querySelectorAll("td");
    return {
      workbenchId: row.getAttribute("data-library-workbench"),
      name: cells[0]?.innerText.trim() ?? "",
      sourceText: cells[1]?.textContent?.trim() ?? "",
      sourceTitle: cells[1]?.getAttribute("title") ?? "",
      icon: cells[0]?.querySelector("img")?.getAttribute("src") ?? "",
      action: row.querySelector(".library-row-action")?.getAttribute("aria-label") ?? "",
    };
  }));

async function openRowMenu(page, { workbenchId, name }) {
  const opened = await page.evaluate(({ workbenchId, name }) => {
    const rows = [...document.querySelectorAll(".library-table tbody tr")];
    const row = workbenchId
      ? rows.find(node => node.getAttribute("data-library-workbench") === workbenchId)
      : rows.find(node => (node.textContent || "").includes(name));
    const button = row?.querySelector(".library-row-action");
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    return true;
  }, { workbenchId: workbenchId ?? null, name: name ?? "" });
  assert.equal(opened, true, `资料库里应能找到行：${workbenchId ?? name}`);
  await page.waitForSelector('[role="menuitem"]', { timeout: 5000 });
}

async function clickMenu(page, label) {
  const clicked = await page.evaluate((needle) => {
    const items = [...document.querySelectorAll('[role="menuitem"]')]
      .filter(node => (node.textContent || "").trim() === needle);
    const item = items.find(node => node.getClientRects().length > 0) ?? items[0];
    if (!(item instanceof HTMLElement)) return false;
    item.click();
    return true;
  }, label);
  assert.equal(clicked, true, `菜单里应有「${label}」`);
  await sleep(200);
}

/** 输入框原生 setter 写值（puppeteer 逐字输入中文会乱序） */
const setValue = (page, selector, value) => page.$eval(selector, (el, next) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, value);

async function clickDialogConfirm(page) {
  const clicked = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const button = [...(dialog?.querySelectorAll("button") ?? [])]
      .find(node => (node.textContent || "").trim() === "确定");
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    return true;
  });
  assert.equal(clicked, true, "弹窗里应有「确定」");
  await sleep(300);
}

async function renameWorkbenchRow(page, workbenchId, nextName) {
  await openRowMenu(page, { workbenchId });
  await clickMenu(page, "重命名");
  await page.waitForSelector('[aria-label="文件名称"]', { timeout: 4000 });
  await setValue(page, '[aria-label="文件名称"]', nextName);
  await clickDialogConfirm(page);
  await page.waitForFunction(({ id, name }) => {
    const row = document.querySelector(`.library-table tbody tr[data-library-workbench="${id}"]`);
    return Boolean(row && (row.innerText || "").includes(name));
  }, { timeout: 5000 }, { id: workbenchId, name: nextName });
}

const taskInSidebar = (page, title) => page.evaluate((needle) => {
  const root = document.querySelector(".sidebar-scroll");
  if (!root) return false;
  return [...root.querySelectorAll('[role="button"]')].some(node =>
    [...node.querySelectorAll("p,span")].some(leaf =>
      leaf.children.length === 0 && (leaf.textContent || "").trim() === needle));
}, title);

async function clickSidebarTask(page, title) {
  const clicked = await page.evaluate((needle) => {
    const root = document.querySelector(".sidebar-scroll");
    if (!root) return false;
    const leaf = [...root.querySelectorAll("p,span")].find(node =>
      node.children.length === 0 && (node.textContent || "").trim() === needle);
    const row = leaf?.closest('[role="button"]');
    if (!(row instanceof HTMLElement)) return false;
    row.click();
    return true;
  }, title);
  assert.equal(clicked, true, `侧栏应能点到任务：${title}`);
  await sleep(350);
}

const readStorage = (page, key) => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? "null"), key);

// 工作台是否在导航里（演示模式导航数据只在内存，不能读 localStorage，只能从界面判断）。
// 导航项可能直接在侧栏显示区，也可能超出显示数折叠进「更多」浮层：两处都查。
async function navWorkbenchEntry(page, workbenchId) {
  const displayed = await page.evaluate((id) => {
    const row = document.querySelector(`[data-sidebar-nav-item="wb:${id}"]`);
    return row ? (row.innerText || "").trim() : null;
  }, workbenchId);
  if (displayed !== null) return displayed;
  await page.hover("[data-sidebar-more-trigger]");
  await page.waitForSelector("[data-sidebar-more-nav]", { timeout: 3000 }).catch(() => {});
  const collapsed = await page.evaluate((id) => {
    const row = document.querySelector(`[data-nav-workbench="${id}"]`);
    return row ? (row.innerText || "").trim() : null;
  }, workbenchId);
  // 移开鼠标收起浮层，避免挡住后续点击
  await page.mouse.move(200, 400);
  await sleep(250);
  return collapsed;
}

// 等导航项进入/退出导航（可能落在显示区或「更多」折叠区），返回最后读到的条目文本。
async function waitForNavWorkbench(page, workbenchId, present, timeout = 6000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await navWorkbenchEntry(page, workbenchId);
    if ((last !== null) === present) return last;
    await sleep(250);
  }
  return last;
}

async function openWorkbenchPanelFromCard(page) {
  const card = await page.waitForSelector("[data-workbench-card]", { timeout: 8000 });
  assert.ok(card, "会话里应有工作台卡片");
  await card.click();
  await page.waitForSelector("[data-workbench-more]", { timeout: 8000 });
  await sleep(300);
}

async function toggleNavigationFromPanel(page) {
  await page.click("[data-workbench-more]");
  await page.waitForSelector('[data-workbench-more-item="navigation"]', { timeout: 4000 });
  const label = await page.$eval('[data-workbench-more-item="navigation"]', node => (node.textContent || "").trim());
  assert.ok(["添加到导航", "取消导航"].includes(label), `导航菜单项文案异常：${label}`);
  await page.click('[data-workbench-more-item="navigation"]');
  await sleep(300);
  return label;
}

test("演示模式：资料库最上方是两条 mock 工作台；默认导航工作台打开全屏，收起后左侧是来源任务", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await resetDemo(page);

    // ① 资料库最上方两条是 mock 工作台
    await openLibrary(page);
    await page.waitForFunction(() => document.querySelectorAll(".library-table tbody tr[data-library-workbench]").length === 2, { timeout: 8000 });
    const rows = await libraryRows(page);
    assert.equal(rows.length >= 4, true, "资料库应同时有工作台与示例文件");
    const topTwo = rows.slice(0, 2);
    assert.deepEqual(topTwo.map(row => row.workbenchId).sort(), ["artifact-demo-preview", "artifact-demo-preview-2"]);
    const byId = Object.fromEntries(rows.filter(row => row.workbenchId).map(row => [row.workbenchId, row]));
    assert.equal(byId["artifact-demo-preview"].name, "项目看板");
    assert.equal(byId["artifact-demo-preview"].sourceText, "项目看板搭建");
    assert.match(byId["artifact-demo-preview"].icon, /workbench-icon-app\.svg/, "工作台 A 用应用图标");
    assert.equal(byId["artifact-demo-preview"].action, "文件操作 项目看板");
    assert.equal(byId["artifact-demo-preview-2"].name, "项目交付看板");
    assert.equal(byId["artifact-demo-preview-2"].sourceText, "项目交付看板搭建");
    assert.match(byId["artifact-demo-preview-2"].icon, /workbench-icon-book\.svg/, "工作台 B 用文档图标");
    assert.equal(rows[2].workbenchId, null, "示例文件排在工作台之后");

    // hover 行铺设计稿灰底 #F2F2F2 + 8px 圆角（Figma 9234:27120）
    const libRow = await page.$('.library-table tbody tr[data-library-workbench="artifact-demo-preview"]');
    await libRow.hover();
    await page.waitForFunction(() => {
      const cell = document.querySelector('.library-table tbody tr[data-library-workbench="artifact-demo-preview"] td');
      return cell && getComputedStyle(cell).backgroundColor === "rgba(24, 24, 24, 0.06)";
    }, { timeout: 5000 });
    const libCorners = await libRow.evaluate(node => {
      const cells = [...node.querySelectorAll("td")];
      return { first: getComputedStyle(cells[0]).borderTopLeftRadius, last: getComputedStyle(cells[cells.length - 1]).borderTopRightRadius };
    });
    assert.equal(libCorners.first, "8px", "资料库 hover 背景首列应有 8px 圆角");
    assert.equal(libCorners.last, "8px", "资料库 hover 背景末列应有 8px 圆角");
    const lines = () => libRow.evaluate(row => {
      const current = row.querySelector("td"), next = row.nextElementSibling.querySelector("td");
      return [getComputedStyle(current).borderTopColor,getComputedStyle(next).borderTopColor,current.getBoundingClientRect().height];
    });
    assert.deepEqual(await lines(),["rgba(0, 0, 0, 0)","rgba(0, 0, 0, 0)",48],"hover 隐藏上下线，保留行高");
    await page.hover(".library-table thead th");
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.library-table tbody tr[data-library-workbench="artifact-demo-preview"] td')).borderTopColor==="rgb(242, 242, 242)");
    assert.deepEqual(await lines(),["rgb(242, 242, 242)","rgb(242, 242, 242)",48],"移开恢复两条线");

    // A library workbench row opens the existing workspace itself, not the file viewer.
    assert.equal(await libRow.evaluate(el=>getComputedStyle(el).cursor),"pointer");
    await page.click('.library-table tbody tr[data-library-workbench="artifact-demo-preview"] td.library-col-size');
    const librarySplit = async title => {
      await page.waitForFunction(title=>{
        const panel=document.querySelector("[data-workbench-panel-wrap]"), library=document.querySelector(".library-view");
        return panel?.textContent.includes(title) && panel.offsetWidth>=320 && library?.getBoundingClientRect().width>=320 &&
          !document.querySelector("[data-workbench-panel-fullscreen]") &&
          Math.abs(panel.offsetWidth-document.querySelector(".chat-pane").offsetWidth)<2;
      },{},title);
    };
    await librarySplit("累计交付");
    assert.equal(await page.$("[data-file-preview]"),null);
    await page.waitForSelector('.library-table tbody tr[data-library-workbench="artifact-demo-preview-2"]');
    await page.click('span[aria-label="打开工作台 项目交付看板"]');
    await librarySplit("项目交付看板");
    await page.click('[data-workbench-fullscreen="off"]');
    await page.waitForSelector("[data-workbench-panel-fullscreen]");
    await page.click('[data-workbench-fullscreen="on"]');
    await librarySplit("项目交付看板");
    await openLibrary(page);


    // ② 侧栏：默认导航含工作台 A；A 的生成任务不在任务列表；B 的任务在任务列表且第一条就是生成工作台
    const navItem = await page.evaluate(() =>
      document.querySelector('[data-sidebar-nav-item="wb:artifact-demo-preview"]')?.innerText.trim() ?? null);
    assert.ok(navItem && navItem.includes("项目看板"), "默认导航应有工作台 A");
    // 还没打开工作台时，导航项不应处于选中态
    await expectNavWorkbenchActive(page, "artifact-demo-preview", false);
    assert.equal(await taskInSidebar(page, "项目看板搭建"), false, "A 加入导航后生成它的任务应从任务列表移除");
    assert.equal(await taskInSidebar(page, "项目交付看板搭建"), true, "工作台 B 的生成任务应留在任务列表");
    assert.equal(await page.$('[data-sidebar-nav-item="wb:artifact-demo-preview-2"]'), null, "B 默认不在导航");

    await clickSidebarTask(page, "项目交付看板搭建");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    const firstMessage = await page.evaluate(() => document.querySelector('[data-message-index="0"]')?.innerText ?? "");
    assert.match(firstMessage, /帮我搭建一个「项目交付看板」工作台/, "任务第一条应是生成工作台的需求");
    await page.waitForFunction(() => {
      const card = document.querySelector("[data-workbench-card]");
      return Boolean(card && (card.textContent || "").includes("项目交付看板"));
    }, { timeout: 8000 });
    // mock 任务在提问与回答之间要有 AI 执行过程（不是凭空直接出结果）
    const chatWithProcess = await page.$eval("[data-chat-scroll]", node => node.innerText);
    assert.match(chatWithProcess, /用时 \d+ 秒/, "mock 工作台任务应带执行过程");
    await clickText(page, "用时 ");
    await clickText(page, "生成「项目交付看板」工作台页面");
    await page.waitForFunction(() => {
      const scroller = document.querySelector("[data-chat-scroll]");
      return Boolean(scroller && scroller.innerText.includes("读取在建项目进度与风险数据"));
    }, { timeout: 4000 });

    // ③ 点导航工作台 A：默认全屏
    const clickedNav = await page.evaluate(() => {
      const row = document.querySelector('[data-sidebar-nav-item="wb:artifact-demo-preview"]');
      const button = row?.querySelector("button");
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(clickedNav, true, "应能点击导航里的工作台");
    await page.waitForFunction(() => {
      const panel = document.querySelector("[data-workbench-panel-fullscreen]");
      return Boolean(panel && (panel.textContent || "").includes("累计交付"));
    }, { timeout: 8000 });
    const panelText = await page.$eval("[data-workbench-panel-fullscreen]", node => node.textContent || "");
    assert.match(panelText, /项目看板/);
    // 打开工作台后，它在侧栏的导航项应高亮（选中态）
    await expectNavWorkbenchActive(page, "artifact-demo-preview", true);

    // ④ 收起全屏：回到分栏，左侧显示的就是生成它的任务
    await page.click('[data-workbench-fullscreen="on"]');
    await page.waitForFunction(() => !document.querySelector("[data-workbench-panel-fullscreen]"), { timeout: 5000 });
    await sleep(400);
    const splitChat = await page.$eval("[data-chat-scroll]", node => node.innerText).catch(() => "");
    assert.match(splitChat, /帮我搭建一个「项目看板」，展示目标达成率/, "收起全屏后左侧应是生成 A 的任务");
    const activeCard = await page.evaluate(() => document.querySelector("[data-workbench-card]")?.textContent ?? "");
    assert.match(activeCard, /项目看板/);
    assert.equal(await taskInSidebar(page, "项目看板搭建"), false, "查看期间 A 的任务仍挂在导航上");
    // 收起全屏只是回到分栏，工作台仍开着 → 导航项继续保持高亮
    await expectNavWorkbenchActive(page, "artifact-demo-preview", true);

    // ⑤ 离开工作台（去资料库）→ 面板关闭，导航项取消高亮
    await openLibrary(page);
    await expectNavWorkbenchActive(page, "artifact-demo-preview", false);

    assert.deepEqual(errors, []);
  }, opts);
});

test("工作台与导航联动：取消导航任务回到列表，重新加回再移除；工作台 B 同理", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await resetDemo(page);
    assert.equal(await taskInSidebar(page, "项目看板搭建"), false);

    // ① 取消 A 的导航 → 生成任务回到任务列表
    const removed = await page.evaluate(() => {
      const button = document.querySelector('[data-sidebar-nav-remove="artifact-demo-preview"]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(removed, true, "导航里的工作台应有取消导航按钮");
    await page.waitForFunction(() => document.querySelector(".sidebar-scroll")?.innerHTML.includes("项目看板搭建"), { timeout: 6000 });
    assert.equal(await taskInSidebar(page, "项目看板搭建"), true, "A 取消导航后任务应回到列表");
    // 演示模式导航数据不落盘（只在页面内存），导航状态以界面为准：A 的导航项应消失。
    assert.equal(await waitForNavWorkbench(page, "artifact-demo-preview", false), null, "A 取消导航后导航项应消失");

    // ② 从 A 的工作台卡片重新打开并加入导航 → 任务再次从列表移除
    await clickSidebarTask(page, "项目看板搭建");
    await openWorkbenchPanelFromCard(page);
    assert.equal(await toggleNavigationFromPanel(page), "添加到导航");
    const reAdded = await waitForNavWorkbench(page, "artifact-demo-preview", true);
    assert.ok((reAdded || "").includes("项目看板"), "A 加回导航后导航项应恢复且名称正确");
    assert.equal(await taskInSidebar(page, "项目看板搭建"), false, "A 加回导航后任务应再次移除");

    // ③ 工作台 B：加入导航 → 任务 B 从列表移除；取消导航 → 任务 B 回到列表
    await clickSidebarTask(page, "项目交付看板搭建");
    await openWorkbenchPanelFromCard(page);
    assert.equal(await toggleNavigationFromPanel(page), "添加到导航");
    assert.ok(await waitForNavWorkbench(page, "artifact-demo-preview-2", true), "B 加入导航后应出现在导航里");
    assert.equal(await taskInSidebar(page, "项目交付看板搭建"), false, "B 加入导航后任务应移除");

    assert.equal(await toggleNavigationFromPanel(page), "取消导航");
    await page.waitForFunction(() => document.querySelector(".sidebar-scroll")?.innerHTML.includes("项目交付看板搭建"), { timeout: 6000 });
    assert.equal(await taskInSidebar(page, "项目交付看板搭建"), true, "B 取消导航后任务应回到列表");
    assert.equal(await waitForNavWorkbench(page, "artifact-demo-preview-2", false), null, "B 取消导航后导航项应消失");

    assert.deepEqual(errors, []);
  }, opts);
});

const DOC = {
  name: "项目管理工作台",
  purpose: "盯住项目进度与风险。",
  modules: [
    { title: "项目概览", items: ["进行中项目数"], source: "项目资料" },
    { title: "进度看板", items: [], blocks: [{ type: "table", columns: ["阶段", "任务数"], rows: [["需求", "12"]] }] },
  ],
};
const PROMPT = "帮我搭建一个项目管理工作台";
const PROJECT_NAME = "火星计划";

async function createProject(page, name) {
  assert.ok(await clickText(page, "项目"), "应能进入项目页");
  assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
  await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
  await page.type('input[placeholder="请输入项目名称"]', name);
  assert.ok(await clickText(page, "确定"), "应能创建项目");
  await waitForText(page, name, 8000);
}

async function generateWorkbench(page, mock, { prompt, doc }) {
  assert.ok(await clickAria(page, "启用构建工作台"), "应能进入构建工作台模式");
  mock.hold({ summary: "正在构建工作台", title: "构建工作台" });
  assert.ok(await sendMessage(page, prompt));
  const session = await mock.waitForSession();
  await waitForPause(page);
  assert.equal(session.body.workbench, true);
  assert.equal(session.workbenchBuild(doc), true);
  await page.waitForFunction((count) => document.querySelectorAll("[data-workbench-module]").length === count, { timeout: 8000 }, doc.modules.length);
  session.beginAnswer(`<p>已按「${doc.name}」搭好工作台。</p>`);
  session.write('event: answer.end\ndata: {}\n\n');
  session.finish();
  await waitForIdle(page);
  await page.waitForFunction((key) => {
    const raw = localStorage.getItem(key);
    return Boolean(raw && JSON.parse(raw).artifacts?.length === 1);
  }, { timeout: 8000 }, REAL_ARTIFACTS_KEY);
  // 会话落盘有 250ms 防抖：等生成任务连同首条需求一起写进本地存储
  await page.waitForFunction(({ key, text }) => {
    const list = JSON.parse(localStorage.getItem(key) ?? "[]");
    return list.some(item => item.messages?.some(msg => msg.role === "user" && msg.text === text));
  }, { timeout: 6000 }, { key: REAL_CONVERSATIONS_KEY, text: prompt });
  return session;
}

test("真实模式：生成工作台落资料库，改名/定位/下载/添加到任务/上传到项目/删除全部生效", { timeout: 240000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await page.evaluate((key) => localStorage.removeItem(key), REAL_ARTIFACTS_KEY);
    await createProject(page, PROJECT_NAME);
    assert.ok(await clickText(page, "新任务"), "应能回到新任务页");
    await sleep(300);

    await generateWorkbench(page, mock, { prompt: PROMPT, doc: DOC });
    const artifacts = await readStorage(page, REAL_ARTIFACTS_KEY);
    const artifact = artifacts.artifacts[0];
    assert.equal(artifact.title, DOC.name);
    const conversation = await page.evaluate((key) => {
      const list = JSON.parse(localStorage.getItem(key) ?? "[]");
      return list.find(item => item.messages?.some(msg => msg.role === "user" && msg.text === "帮我搭建一个项目管理工作台")) ?? null;
    }, REAL_CONVERSATIONS_KEY);
    assert.ok(conversation, "生成工作台的任务应已落盘");
    const taskTitle = conversation.title;
    assert.ok(taskTitle, "任务应有标题");

    // ① 加入导航：导航项出现，任务从侧栏任务列表移除
    await toggleNavigationFromPanel(page);
    await page.waitForFunction((key) => {
      const data = JSON.parse(localStorage.getItem(key) ?? "null");
      return Boolean(data?.items?.some(item => item.id === "artifact-demo-preview") === false && data?.items?.length === 1);
    }, { timeout: 5000 }, REAL_NAV_KEY);
    let nav = await readStorage(page, REAL_NAV_KEY);
    assert.equal(nav.items[0].id, artifact.id);
    assert.equal(nav.items[0].name, DOC.name);
    assert.equal(await taskInSidebar(page, taskTitle), false, "工作台加入导航后生成它的任务不应在任务列表");

    // ② 资料库出现记录：名称 = 工作台名，来源 = 任务名
    await openLibrary(page);
    await page.waitForFunction(() => document.querySelectorAll(".library-table tbody tr[data-library-workbench]").length === 1, { timeout: 8000 });
    let workRow = (await libraryRows(page)).find(row => row.workbenchId === artifact.id);
    assert.ok(workRow, "资料库应有工作台记录");
    assert.equal(workRow.name, DOC.name);
    assert.equal(workRow.sourceText, taskTitle);
    assert.equal(workRow.sourceTitle, taskTitle);
    assert.match(workRow.icon, /workbench-icon-app\.svg/);

    // ③ 改名：资料库、导航、消息卡片同步
    const nextName = "经营驾驶舱";
    await renameWorkbenchRow(page, artifact.id, nextName);
    const renamed = await readStorage(page, REAL_ARTIFACTS_KEY);
    assert.equal(renamed.artifacts[0].title, nextName, "Artifact 标题应更新");
    await page.waitForFunction((key) => {
      const data = JSON.parse(localStorage.getItem(key) ?? "null");
      return data?.items?.[0]?.name === "经营驾驶舱";
    }, { timeout: 5000 }, REAL_NAV_KEY);
    nav = await readStorage(page, REAL_NAV_KEY);
    assert.equal(nav.items[0].name, nextName, "导航项名称应跟随改名");
    await page.waitForFunction((key) => {
      const list = JSON.parse(localStorage.getItem(key) ?? "[]");
      const task = list.find(item => item.messages?.some(msg => msg.workbench));
      return Boolean(task?.messages?.some(msg => msg.workbench?.name === "经营驾驶舱"));
    }, { timeout: 5000 }, REAL_CONVERSATIONS_KEY);

    // ④ 定位到消息位置：切到来源任务并高亮工作台卡片
    await openRowMenu(page, { workbenchId: artifact.id });
    await clickMenu(page, "定位到消息位置");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    await page.waitForFunction(() => {
      const card = document.querySelector("[data-workbench-card]");
      return Boolean(card && (card.textContent || "").includes("经营驾驶舱"));
    }, { timeout: 8000 });
    await sleep(500);
    const located = await page.evaluate(() => {
      const card = document.querySelector("[data-workbench-card]");
      if (!card) return null;
      const animation = card.getAnimations().find(item => (item.effect?.getKeyframes?.() ?? []).length > 0);
      const colors = (animation?.effect?.getKeyframes?.() ?? []).map(frame => frame.backgroundColor);
      return {
        animating: Boolean(animation),
        blink: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color ?? "")).length >= 2,
      };
    });
    assert.ok(located, "定位后应显示工作台卡片");
    assert.equal(located.animating, true, "工作台卡片应播高亮动画");
    assert.equal(located.blink, true, "应与普通文件定位一致：浅蓝闪烁");

    // ⑤ 下载：生成同名 Markdown 下载
    await openLibrary(page);
    await page.waitForSelector(`.library-table tbody tr[data-library-workbench="${artifact.id}"]`, { timeout: 8000 });
    await page.evaluate(() => {
      window.__wbDownloads = [];
      const proto = HTMLAnchorElement.prototype;
      if (!proto.__wbPatched) {
        const original = proto.click;
        proto.click = function patchedClick(...args) {
          window.__wbDownloads.push({ download: this.download, href: this.href });
          return original.apply(this, args);
        };
        proto.__wbPatched = true;
      }
    });
    await openRowMenu(page, { workbenchId: artifact.id });
    await clickMenu(page, "下载");
    await page.waitForFunction(() => (window.__wbDownloads?.length ?? 0) > 0, { timeout: 5000 });
    const downloads = await page.evaluate(() => window.__wbDownloads);
    assert.equal(downloads[0].download, "经营驾驶舱.md", "下载文件名应跟随工作台名");
    assert.match(downloads[0].href, /^blob:/);

    // ⑥ 添加到任务：进入新任务并带上同名 JSON 附件
    await openRowMenu(page, { workbenchId: artifact.id });
    await clickMenu(page, "添加到任务");
    await page.waitForSelector("[data-home-view]", { timeout: 8000 });
    await sleep(300);
    await page.waitForFunction(() => document.body.innerText.includes("经营驾驶舱.json"), { timeout: 5000 });

    // ⑦ 上传到项目：进入目标项目的文件导入面板
    await openLibrary(page);
    await page.waitForSelector(`.library-table tbody tr[data-library-workbench="${artifact.id}"]`, { timeout: 8000 });
    await openRowMenu(page, { workbenchId: artifact.id });
    await clickMenu(page, "上传到项目");
    await page.waitForSelector('[role="menu"][aria-label="选择项目"]', { timeout: 5000 });
    const picked = await page.evaluate((name) => {
      const items = [...document.querySelectorAll('[role="menu"][aria-label="选择项目"] [role="menuitem"]')];
      const item = items.find(node => (node.textContent || "").trim() === name);
      if (!(item instanceof HTMLElement)) return false;
      item.click();
      return true;
    }, PROJECT_NAME);
    assert.equal(picked, true, "项目列表里应有目标项目");
    await page.waitForSelector('section[aria-label="文件导入面板"]', { timeout: 8000 });
    assert.match(await page.evaluate(() => document.body.innerText), new RegExp(PROJECT_NAME));

    // ⑧ 删除：资料库记录消失、导航项移除、生成任务回到任务列表
    await openLibrary(page);
    await page.waitForSelector(`.library-table tbody tr[data-library-workbench="${artifact.id}"]`, { timeout: 8000 });
    await openRowMenu(page, { workbenchId: artifact.id });
    await clickMenu(page, "删除");
    await page.waitForSelector('[role="dialog"]', { timeout: 4000 });
    await clickDialogConfirm(page);
    await page.waitForFunction((id) => !document.querySelector(`.library-table tbody tr[data-library-workbench="${id}"]`), { timeout: 6000 }, artifact.id);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(e => e.textContent.includes("删除成功") && getComputedStyle(e).borderColor === "rgb(56, 227, 138)" && e.querySelector('img[data-icon-source="/assets/3486a.svg"]')), {timeout:8000});
    const afterDelete = await readStorage(page, REAL_ARTIFACTS_KEY);
    assert.equal((afterDelete?.artifacts?.length ?? 0), 0, "Artifact 应被删除");
    nav = await readStorage(page, REAL_NAV_KEY);
    assert.equal(nav.items.some(item => item.id === artifact.id), false, "导航项应随删除移除");
    const sources = await readStorage(page, REAL_SOURCE_KEY);
    assert.equal(sources?.[artifact.id], undefined);
    await page.waitForFunction((title) => {
      const root = document.querySelector(".sidebar-scroll");
      return Boolean(root && [...root.querySelectorAll('[role="button"]')].some(node => (node.textContent || "").includes(title)));
    }, { timeout: 6000 }, taskTitle);
    assert.equal(await taskInSidebar(page, taskTitle), true, "删除工作台后生成它的任务应回到任务列表");

    assert.deepEqual(errors, []);
  }, opts);
});

test("真实模式：项目下任务生成的工作台，资料库来源显示「项目名/任务名」", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startInRealMode(page);
    await page.evaluate((key) => localStorage.removeItem(key), REAL_ARTIFACTS_KEY);
    const project = "星火计划";
    const taskPrompt = "经营分析工作台搭建";
    const doc = { ...DOC, name: "经营分析看板" };
    await createProject(page, project);

    const projectRow = await page.evaluateHandle((name) => {
      const root = document.querySelector(".sidebar-scroll");
      const leaf = [...(root?.querySelectorAll("span,p") ?? [])].find(node =>
        node.children.length === 0 && (node.textContent || "").trim() === name);
      return (leaf?.closest('[role="button"]') || leaf) ?? null;
    }, project);
    assert.ok(projectRow.asElement(), "侧栏应能找到项目行");
    await projectRow.asElement().hover();
    await sleep(200);
    assert.ok(await clickAria(page, `在${project}中新建任务`), "应在项目下新建任务");
    await sleep(300);

    await generateWorkbench(page, mock, { prompt: taskPrompt, doc });
    const artifacts = await readStorage(page, REAL_ARTIFACTS_KEY);
    const artifact = artifacts.artifacts[0];
    const conversation = await page.evaluate(({ key, prompt }) => {
      const list = JSON.parse(localStorage.getItem(key) ?? "[]");
      return list.find(item => item.messages?.some(msg => msg.role === "user" && msg.text === prompt)) ?? null;
    }, { key: REAL_CONVERSATIONS_KEY, prompt: taskPrompt });
    assert.ok(conversation && conversation.projectId !== undefined, "任务应归属于项目");
    const taskTitle = conversation.title;

    await openLibrary(page);
    await page.waitForFunction(() => document.querySelectorAll(".library-table tbody tr[data-library-workbench]").length === 1, { timeout: 8000 });
    const workRow = (await libraryRows(page)).find(row => row.workbenchId === artifact.id);
    assert.ok(workRow);
    assert.equal(workRow.sourceTitle, `${project}/${taskTitle}`, "来源完整文本应是「项目名/任务名」");
    const chars = Array.from(taskTitle);
    const expectedText = `${project}/${chars.length > 5 ? `${chars.slice(0, 5).join("")}…` : taskTitle}`;
    assert.equal(workRow.sourceText, expectedText, "来源列按既有截断规则显示项目名/任务名");

    assert.deepEqual(errors, []);
  }, opts);
});

test("Google 工作台独立云存储：任务删除保留、资料库和任务内显式删除、跨设备隔离",{timeout:90000},async()=>{
  await withPage(browser,app,async({page,mock})=>{
    const A="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",B="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    page.on("dialog",dialog=>{if(dialog.type()==="beforeunload")void dialog.accept();});
    await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
    const login=async owner=>{await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem("wb:login-session","google:"+owner);localStorage.setItem("wb:demo-mode","off");localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));},{owner,token:cloudTestToken(owner)});await page.reload({waitUntil:"domcontentloaded"});await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});};
    const wait=async pred=>{for(let i=0;i<60&&!pred();i++)await sleep(200);assert.ok(pred());};
    async function create(title){
      const doc={...DOC,name:title};await clickAria(page,"启用构建工作台");mock.hold({summary:"正在构建工作台",title:"构建工作台"});assert.ok(await sendMessage(page,"帮我搭建"+title));const session=await mock.waitForSession();await waitForPause(page);assert.equal(session.workbenchBuild(doc),true);session.beginAnswer(`<p>已搭好${title}</p>`);session.write('event: answer.end\ndata: {}\n\n');session.finish();await waitForIdle(page);
      await wait(()=>[...mock.cloudWorkbenches.values()].some(row=>row.payload?.title===title));const row=[...mock.cloudWorkbenches.values()].find(row=>row.payload?.title===title);await wait(()=>mock.cloudRows.get(A)?.conversations.some(c=>c.messages.some(m=>m.workbench?.artifactId===row.artifact_id)));return {id:row.artifact_id,task:mock.cloudRows.get(A).conversations.find(c=>c.messages.some(m=>m.workbench?.artifactId===row.artifact_id))};
    }
    await login(A);const first=await create("云端工作台一");assert.equal(await page.evaluate(k=>localStorage.getItem(k),REAL_ARTIFACTS_KEY),null);
    await clickAria(page,"任务操作");await clickMenu(page,"删除");await page.waitForSelector('[role="dialog"]');await clickDialogConfirm(page);await wait(()=>!mock.cloudRows.get(A)?.conversations.some(c=>c.id===first.task.id));
    await openLibrary(page);await page.waitForSelector(`[data-library-workbench="${first.id}"]`);assert.equal((await libraryRows(page)).find(r=>r.workbenchId===first.id).sourceTitle,"—");
    await page.click('span[aria-label="打开工作台 云端工作台一"]');await page.waitForFunction(()=>document.querySelector("[data-workbench-panel-wrap]")?.textContent.includes("项目概览")&&document.querySelector(".library-view").getBoundingClientRect().width>=320&&!document.querySelector("[data-workbench-panel-fullscreen]"));await openLibrary(page);
    await login(B);await openLibrary(page);assert.equal((await libraryRows(page)).some(r=>r.workbenchId===first.id),false);
    await login(A);await openLibrary(page);await page.waitForSelector(`[data-library-workbench="${first.id}"]`);await openRowMenu(page,{workbenchId:first.id});await clickMenu(page,"删除");await page.waitForSelector('[role="dialog"]');await clickDialogConfirm(page);await wait(()=>mock.cloudWorkbenches.get(A+'/'+first.id)?.deleted);await page.waitForFunction(id=>!document.querySelector(`[data-library-workbench="${id}"]`),{},first.id);
    await clickText(page,"新任务");const second=await create("云端工作台二");await page.waitForSelector('[data-workbench-card-more]');await page.evaluate(()=>document.querySelector('[data-workbench-card-more]').click());await page.waitForSelector('[data-workbench-card-more-item]');await page.evaluate(()=>[...document.querySelectorAll('[data-workbench-card-more-item]')].find(x=>x.textContent.includes("删除")).click());await page.waitForSelector('[data-workbench-card-delete-confirm]');await page.click('[data-workbench-card-delete-confirm]');await wait(()=>mock.cloudWorkbenches.get(A+'/'+second.id)?.deleted);await waitForText(page,"已删除");await wait(()=>mock.cloudRows.get(A)?.conversations.some(c=>c.id===second.task.id&&c.messages.some(m=>m.workbench?.deleted)));await openLibrary(page);assert.equal((await libraryRows(page)).some(r=>r.workbenchId===second.id),false);
    await login(A);await openLibrary(page);assert.equal((await libraryRows(page)).some(r=>[first.id,second.id].includes(r.workbenchId)),false);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("Google 普通聊天的21次正文流不重查工作台资料库，主动打开资料库仍刷新", { timeout: 40000 }, async () => {
  await withPage(browser,app,async({page,mock,errors})=>{
    const owner="cccccccc-cccc-4ccc-accc-cccccccccccc";
    let lists=0;
    page.on("request",request=>{
      const url=new URL(request.url());
      if(url.pathname==="/api/workbenches" && request.method()==="GET" && !url.searchParams.has("id")) lists++;
    });
    await page.evaluate(({owner,token})=>{
      localStorage.clear();
      localStorage.setItem("wb:login-session","google:"+owner);
      localStorage.setItem("wb:demo-mode","off");
      localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
    },{owner,token:cloudTestToken(owner)});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    await sleep(1000);
    assert.ok(lists>0,"进入账号必须真实读取资料库");
    const initial=lists;
    mock.hold({summary:"普通回答",title:"处理问题"});
    assert.ok(await sendMessage(page,"普通文字回答"));
    const session=await mock.waitForSession();
    await waitForPause(page);
    session.beginAnswer("<p>");
    for(let i=0;i<21;i++){
      assert.equal(session.delta("正文流"+i+" "),true);
      await sleep(180);
    }
    session.delta("</p>");
    session.write("event: answer.end\ndata: {}\n\n");
    session.finish(); await waitForIdle(page); await sleep(500);
    assert.equal(lists-initial,0,"普通回复不得触发无关资料库列表请求");
    assert.equal(mock.cloudWorkbenches.size,0);
    await openLibrary(page); await sleep(500);
    assert.ok(lists>initial,"显式进入资料库仍须刷新");
    assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("Google 旧工作台只迁移当前账号与云端历史共同确认的引用，显式刷新仍读取他端更新", { timeout: 40000 }, async () => {
  await withPage(browser,app,async({page,mock,errors})=>{
    const owner="dddddddd-dddd-4ddd-addd-dddddddddddd";
    const localValues=new Map();
    const store=new LocalArtifactStore({getItem:key=>localValues.get(key)??null,setItem:(key,value)=>localValues.set(key,value),removeItem:key=>localValues.delete(key)});
    const owned=await store.create({id:"artifact-owned-legacy",title:"旧工作台有来源",ops:[]});
    const orphan=await store.create({id:"artifact-orphan-legacy",title:"无来源不能迁移",ops:[]});
    const dead=await store.create({id:"artifact-dead-legacy",title:"删除不可复活",ops:[]});
    mock.cloudRows.set(owner,{revision:1,conversations:[{id:123,title:"旧工作台来源任务",messages:[
      {role:"user",text:"搭建工作台"},
      {role:"ai",text:"<p>已经搭好</p>",instant:true,workbench:{name:owned.title,date:"2026.12.01",artifactId:owned.id}},
      {role:"ai",text:"<p>已删除的工作台</p>",instant:true,workbench:{name:dead.title,date:"2026.12.01",artifactId:dead.id,deleted:true}}
    ]}]});
    mock.cloudWorkbenches.set(owner+"/"+dead.id,{artifact_id:dead.id,revision:1,payload:null,deleted:true});
    await page.evaluate(({owner,token,local})=>{
      localStorage.clear();
      localStorage.setItem("wb:login-session","google:"+owner);
      localStorage.setItem("wb:demo-mode","off");
      localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
      localStorage.setItem("bluecloud.artifacts.v1",local);
    },{owner,token:cloudTestToken(owner),local:JSON.stringify({schemaVersion:1,artifacts:[owned,orphan,dead]})});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    await openLibrary(page);
    await page.waitForSelector(`[data-library-workbench="${owned.id}"]`,{timeout:10000});
    assert.deepEqual(mock.cloudWorkbenches.get(owner+"/"+owned.id)?.payload.source,{conversationId:123,taskTitle:"旧工作台来源任务"});
    assert.equal(mock.cloudWorkbenches.has(owner+"/"+orphan.id),false);
    assert.equal(mock.cloudWorkbenches.get(owner+"/"+dead.id)?.deleted,true);
    assert.equal((await libraryRows(page)).filter(row=>row.workbenchId).length,1);
    // Same owner, different device changes the real row. Explicit open must reload.
    const row=mock.cloudWorkbenches.get(owner+"/"+owned.id);
    row.payload={...row.payload,title:"他端工作台改名"};
    row.revision++;
    await clickText(page,"新任务");
    await openLibrary(page);
    await page.waitForFunction(id=>document.querySelector(`[data-library-workbench="${id}"]`)?.textContent.includes("他端工作台改名"),{},owned.id);
    assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});
