// 输入框草稿：切到别的任务再回来，没发出去的内容还在原处。
// 覆盖三个场景：新任务、项目里的新任务、不同任务之间互不覆盖。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickAria, clickText, makeFixtureFiles, sleep, waitForDemoFlipDone, waitForHome, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { TITLE, createAutomation, armTimerCapture, disarmTimerCapture, fireCapturedTimers, openAutomationMore, clickMenuItem } from "./support/regression-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const opts = { skipSplash: true };

// 当前可见的输入框：首页 / 会话 / 项目页各有一处，窄屏宽屏还各渲染一份同名输入框。
const inputValue = page => page.evaluate(() => {
  const areas = [...document.querySelectorAll("textarea")].filter(el => {
    const rect = el.getBoundingClientRect();
    return !!el.offsetParent && rect.width > 0 && rect.height > 0;
  });
  return areas.length ? areas[0].value : null;
});

async function typeIntoInput(page, text) {
  const handles = await page.$$("textarea");
  for (const handle of handles) {
    const visible = await handle.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return !!el.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!visible) continue;
    await handle.click();
    await page.keyboard.type(text, { delay: 10 });
    return true;
  }
  return false;
}

// 按标题点侧栏里的某一行：取标题所在的最深元素，再点它最近的可点行。
const clickByText = (page, selector, title) => page.evaluate((sel, needle) => {
  const roots = [...document.querySelectorAll(sel)].filter(node => (node.textContent || "").includes(needle));
  if (!roots.length) return false;
  let node = roots[roots.length - 1];
  for (;;) {
    const child = [...node.children].find(c => (c.textContent || "").includes(needle));
    if (!child) break;
    node = child;
  }
  const target = node.closest('[role="button"]') || node;
  target.click();
  return true;
}, selector, title);

// 点一个可见的选择器（原生点击，React 的 onClick 照常触发）。
const clickSelector = (page, selector) => page.evaluate((sel) => {
  const el = [...document.querySelectorAll(sel)].find(node => {
    const rect = node.getBoundingClientRect();
    return !!node.offsetParent && rect.width > 0 && rect.height > 0;
  });
  if (!el) return false;
  el.click();
  return true;
}, selector);

const PINNED_TASK = "[data-sidebar-pinned-task]";
const PROJECT_ROW = '[data-sidebar-drop-zone="project:9003"]';
const PROJECT_ROW_OTHER = '[data-sidebar-drop-zone="project:9002"]';
const NAV_PROJECTS = '[data-sidebar-nav-item="projects"]';
const PROJECT_CARD = '.chat-layout [role="button"]';
const PICKER_TRIGGER = '[data-home-view] button[aria-haspopup="menu"]';
const STANDALONE_TASK = '[data-sidebar-drop-zone="tasks"] [data-sidebar-drag-row^="task:"]';

test("新任务里输入的内容，切到别的任务再回来还在", async () => {
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    await typeIntoInput(page, "草稿-新任务");
    assert.equal(await inputValue(page), "草稿-新任务", "新任务里应该能正常输入");

    // 切到另一个任务
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true, "侧栏里要能点到置顶任务");
    await sleep(300);
    assert.equal(await inputValue(page), "", "切到别的任务时不该带上另一个任务的草稿");

    // 回到新任务
    assert.equal(await clickText(page, "新任务"), true, "侧栏里要能点到「新任务」");
    await sleep(300);
    assert.equal(await inputValue(page), "草稿-新任务", "回到新任务，之前输入的内容应该还在");
  }, opts);
});

test("项目页里的新任务，切到别的任务再回来还在", async () => {
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);

    // 侧栏「项目」→ 项目列表 → 点进「客户调研」
    assert.equal(await clickSelector(page, NAV_PROJECTS), true, "侧栏里要有「项目」入口");
    await sleep(400);
    assert.equal(await clickByText(page, PROJECT_CARD, "客户调研"), true, "项目列表里要能点进项目");
    await sleep(500);

    // 项目页里的输入框就是「这个项目的新任务」的落点
    await typeIntoInput(page, "草稿-项目新任务");
    assert.equal(await inputValue(page), "草稿-项目新任务", "项目里的新任务应该能正常输入");

    // 切到别的任务
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true);
    await sleep(300);
    assert.equal(await inputValue(page), "", "切到别的任务时不该带上项目新任务的草稿");

    // 回到这个项目
    assert.equal(await clickSelector(page, NAV_PROJECTS), true);
    await sleep(400);
    assert.equal(await clickByText(page, PROJECT_CARD, "客户调研"), true);
    await sleep(500);
    assert.equal(await inputValue(page), "草稿-项目新任务", "回到项目的新任务，之前输入的内容应该还在");
  }, opts);
});

test("侧栏加号新建的项目任务，切到别的任务再回来还在", async () => {
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);

    // 项目行上的「+」只在悬停时出现
    await page.hover(PROJECT_ROW);
    await sleep(200);
    assert.equal(await clickAria(page, "在客户调研中新建任务"), true, "侧栏项目上要有新建任务入口");
    await sleep(400);
    await typeIntoInput(page, "草稿-加号新建");
    assert.equal(await inputValue(page), "草稿-加号新建", "加号新建的项目任务应该能正常输入");

    // 切到别的任务
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true);
    await sleep(300);
    assert.equal(await inputValue(page), "", "切到别的任务时不该带上项目新任务的草稿");

    // 再点一次「+」回到这个项目的新任务
    await page.hover(PROJECT_ROW);
    await sleep(200);
    assert.equal(await clickAria(page, "在客户调研中新建任务"), true);
    await sleep(400);
    assert.equal(await inputValue(page), "草稿-加号新建", "回到这个项目的新任务，之前输入的内容应该还在");
  }, opts);
});

test("首页选项目时，刚输入的内容不丢", async () => {
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    await typeIntoInput(page, "草稿-选项目前");
    assert.equal(await inputValue(page), "草稿-选项目前");

    // 首页输入框上方的项目选择器：选了项目后，任务就属于这个项目
    assert.equal(await clickSelector(page, PICKER_TRIGGER), true, "首页要有项目选择器");
    await sleep(300);
    assert.equal(await clickByText(page, '[role="menuitemradio"]', "客户调研"), true, "项目选择器里要能选项目");
    await sleep(400);
    assert.equal(await inputValue(page), "草稿-选项目前", "选完项目，刚输入的内容不该凭空消失");
  }, opts);
});

// 清空输入框：走原生 setter + input 事件，React 受控组件才认（headless 里 ⌘A 不一定生效）。
const clearInput = async page => page.evaluate(() => {
  const el = [...document.querySelectorAll("textarea")].find(node => {
    const rect = node.getBoundingClientRect();
    return !!node.offsetParent && rect.width > 0 && rect.height > 0;
  });
  if (!el) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  setter.call(el, "");
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
});

// 「添加内容」菜单 → 技能 / 专家 / 连接器面板 → 选一项（与 input-tokens 回归同一套选择器）。
const MAIN_MENU = '[role="menu"][aria-label="添加内容"]';
const PALETTE = '[role="dialog"][aria-label="技能·专家·连接器"]';

async function openMenuPick(page, menuLabel, rowLabel) {
  await page.click('button[aria-label="添加内容"]');
  await page.waitForSelector(MAIN_MENU, { timeout: 5000 });
  await sleep(100);
  await page.evaluate((label, sel) => {
    const row = [...document.querySelectorAll(`${sel} button[role="menuitem"]`)]
      .find(node => node.textContent?.trim() === label);
    row?.click();
  }, menuLabel, MAIN_MENU);
  await page.waitForSelector(PALETTE, { timeout: 5000 });
  await sleep(150);
  await page.evaluate((text, sel) => {
    const dialog = document.querySelector(sel);
    const row = [...dialog.querySelectorAll("button")].find(node => node.textContent?.includes(text));
    row?.click();
  }, rowLabel, PALETTE);
  await sleep(200);
}

// 输入框里的内联 token：渲染成彩色标记时才有这些节点。
const tokenNames = page => page.evaluate(() => [...document.querySelectorAll("[data-input-token]")]
  .map(el => el.querySelector("[data-token-name]")?.textContent ?? ""));

// 输入框当前的文字与光标位置
const inputState = page => page.evaluate(() => {
  const ta = [...document.querySelectorAll("textarea")].find(el => {
    const rect = el.getBoundingClientRect();
    return !!el.offsetParent && rect.width > 0 && rect.height > 0;
  });
  if (!ta) return null;
  return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, focused: document.activeElement === ta };
});

// 输入框上方的附件：移除按钮的 aria-label 里带着文件名。
const attachmentNames = page => page.evaluate(() => [...document.querySelectorAll("button[aria-label^='移除附件']")]
  .map(el => (el.getAttribute("aria-label") || "").replace(/^移除附件\s*/, "")));

test("侧栏项目加号打开独立草稿：首页与项目的文字、token 和附件互不影响", async () => {
  const { paths } = makeFixtureFiles(["首页草稿.txt", "项目草稿.txt"]);
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "首页草稿");
    const rootInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(rootInput);
    await rootInput.uploadFile(paths[0]);
    await sleep(1200);
    const rootText = await inputValue(page);
    assert.ok(rootText.includes("首页草稿"));
    assert.deepEqual(await tokenNames(page), ["知识库问答"]);
    assert.deepEqual(await attachmentNames(page), ["首页草稿.txt"]);

    await page.hover(PROJECT_ROW);
    await sleep(200);
    assert.equal(await clickAria(page, "在客户调研中新建任务"), true);
    await sleep(400);
    assert.equal(await inputValue(page), "", "项目新任务不能带入首页草稿");
    assert.deepEqual(await tokenNames(page), []);
    assert.deepEqual(await attachmentNames(page), []);

    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "钉钉专家");
    await typeIntoInput(page, "项目草稿");
    const projectInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(projectInput);
    await projectInput.uploadFile(paths[1]);
    await sleep(1200);
    const projectText = await inputValue(page);
    assert.ok(projectText.includes("项目草稿"));

    assert.equal(await clickText(page, "新任务"), true);
    await sleep(400);
    assert.equal(await inputValue(page), rootText);
    assert.deepEqual(await tokenNames(page), ["知识库问答"]);
    assert.deepEqual(await attachmentNames(page), ["首页草稿.txt"]);

    await page.hover(PROJECT_ROW);
    await sleep(200);
    assert.equal(await clickAria(page, "在客户调研中新建任务"), true);
    await sleep(400);
    assert.equal(await inputValue(page), projectText);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"]);
    assert.deepEqual(await attachmentNames(page), ["项目草稿.txt"]);
  }, opts);
});

test("附件也跟着任务走：切走再回来，已上传的文件还在", async () => {
  const { paths } = makeFixtureFiles(["草稿附件.txt"]);
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    const input = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(input, "输入框里要有上传文件的入口");
    await input.uploadFile(paths[0]);
    await sleep(1200);
    assert.deepEqual(await attachmentNames(page), ["草稿附件.txt"], "附件应该出现在输入框上方");

    // 切到别的任务
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true);
    await sleep(400);
    assert.deepEqual(await attachmentNames(page), [], "切到别的任务不该带上上一个任务的附件");

    // 回到新任务
    assert.equal(await clickText(page, "新任务"), true);
    await sleep(400);
    assert.deepEqual(await attachmentNames(page), ["草稿附件.txt"], "回到新任务，附件应该还在");
  }, opts);
});

test("两个项目的草稿互不关联：项目 1 的内容不会带到项目 2", async () => {
  const { paths } = makeFixtureFiles(["项目一附件.txt"]);
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);

    // 项目 1（季度经营复盘）里新建任务：打字 + 传附件
    await page.hover(PROJECT_ROW_OTHER);
    await sleep(200);
    assert.equal(await clickAria(page, "在季度经营复盘中新建任务"), true);
    await sleep(400);
    await typeIntoInput(page, "项目一的内容");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1200);
    assert.equal(await inputValue(page), "项目一的内容");
    assert.deepEqual(await attachmentNames(page), ["项目一附件.txt"]);

    // 切到项目 2（客户调研）的新任务：不该带过去任何东西
    await page.hover(PROJECT_ROW);
    await sleep(200);
    assert.equal(await clickAria(page, "在客户调研中新建任务"), true);
    await sleep(400);
    assert.equal(await inputValue(page), "", "项目 2 不该带上项目 1 的输入内容");
    assert.deepEqual(await attachmentNames(page), [], "项目 2 不该带上项目 1 的附件");

    // 项目 2 里打字再删掉，不能牵连项目 1
    await typeIntoInput(page, "项目二的临时内容");
    assert.equal(await clearInput(page), true);
    assert.equal(await inputValue(page), "");

    // 回项目 1：文字和附件都还在
    await page.hover(PROJECT_ROW_OTHER);
    await sleep(200);
    assert.equal(await clickAria(page, "在季度经营复盘中新建任务"), true);
    await sleep(400);
    assert.equal(await inputValue(page), "项目一的内容", "项目 1 的内容不该被项目 2 的操作牵连");
    assert.deepEqual(await attachmentNames(page), ["项目一附件.txt"], "项目 1 的附件也还在");

    // 在项目 1 里删掉文字，只影响项目 1 自己
    assert.equal(await clearInput(page), true);
    assert.equal(await inputValue(page), "");
    await page.hover(PROJECT_ROW);
    await sleep(200);
    assert.equal(await clickAria(page, "在客户调研中新建任务"), true);
    await sleep(400);
    assert.equal(await inputValue(page), "", "项目 2 不该被项目 1 的删除牵连");
  }, opts);
});

test("切回来时内联 token 还是彩色标记，光标停在文字末尾", async () => {
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    // 在输入框里加一枚技能 token，再补几个字
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await page.keyboard.type("用这个技能：");
    const before = await inputState(page);
    assert.equal(before.value, "知识库问答 用这个技能：");
    assert.deepEqual(await tokenNames(page), ["知识库问答"], "token 先渲染成彩色标记");

    // 切到别的任务
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true);
    await sleep(400);

    // 回到新任务
    assert.equal(await clickText(page, "新任务"), true);
    await sleep(400);
    assert.deepEqual(await tokenNames(page), ["知识库问答"], "切回来后内联 token 不能变成普通文本");
    const after = await inputState(page);
    assert.equal(after.value, "知识库问答 用这个技能：");
    assert.equal(after.focused, true, "切回来后输入框应获得焦点");
    assert.equal(after.start, after.value.length, "光标要停在文字末尾");
    assert.equal(after.end, after.value.length);
  }, opts);
});

test("不同任务的草稿各留各的，不互相覆盖", async () => {
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);

    // 任务 A：输入一段
    assert.equal(await clickByText(page, STANDALONE_TASK, "独立任务：竞品分析"), true, "侧栏里要能点到独立任务");
    await sleep(300);
    await typeIntoInput(page, "任务 A 的草稿");
    assert.equal(await inputValue(page), "任务 A 的草稿");

    // 任务 B：应该是空的，再输入自己的
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true);
    await sleep(300);
    assert.equal(await inputValue(page), "", "任务 B 里不该看到任务 A 的草稿");
    await typeIntoInput(page, "任务 B 的草稿");
    assert.equal(await inputValue(page), "任务 B 的草稿");

    // 切回任务 A：还是 A 的草稿
    assert.equal(await clickByText(page, STANDALONE_TASK, "独立任务：竞品分析"), true);
    await sleep(300);
    assert.equal(await inputValue(page), "任务 A 的草稿", "任务 A 的草稿应该还在，没被任务 B 覆盖");

    // 再切到任务 B：还是 B 的草稿
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true);
    await sleep(300);
    assert.equal(await inputValue(page), "任务 B 的草稿", "任务 B 的草稿应该还在");
  }, opts);
});

// ── 发送途中切走 / 上传途中换归属 / token id 唯一 ────────────────────────────

// 可见的发送按钮：点它才会真正走发送流程。
const clickSend = async page => {
  const ok = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button[aria-label="发送消息"]')].find(node => {
      const rect = node.getBoundingClientRect();
      return !!node.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!btn) return false;
    btn.click();
    return true;
  });
  assert.equal(ok, true, "要能点到发送按钮");
};

// 附件卡的 title 是「文件名 · 状态」：就绪时没有状态后缀。
const attachmentTitles = page => page.evaluate(() => [...document.querySelectorAll(".attachment-file, .attachment-image")]
  .map(el => el.getAttribute("title") ?? ""));

// 输入框里每个内联 token 的 id。
const tokenIds = page => page.evaluate(() => [...document.querySelectorAll("[data-token-id]")]
  .map(el => el.getAttribute("data-token-id") ?? ""));

// 删掉一枚 token：先点一下进入待删除态，再点一下才真删。
const deleteTokenById = async (page, id) => {
  const selector = `[data-token-close="${id}"]`;
  await page.click(selector);
  await sleep(200);
  await page.click(selector);
  await sleep(250);
};

test("发送途中切到别的任务：不清空新任务的草稿，消息也不发到新任务", async () => {
  // modelAutostart: false —— 回归默认会预置一个本地占位凭证，
  // 演示凭证就一直命中缓存、根本不会请求 /api/model/demo（也就没有等待窗口）。
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    // 演示凭证请求吊在途：模拟真实网络等待。
    mock.demoModelDelayMs = 1500;
    // 清掉已缓存的演示凭证，保证这次发送一定会去请求凭证（否则直接命中缓存，没有等待窗口）。
    await page.evaluate(() => window.localStorage.removeItem("wb:demo-model-access"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    // 在新任务里写内容并发送
    await typeIntoInput(page, "发往A的消息");
    await clickSend(page);

    // 等待期间切到任务 B，并在 B 里写草稿
    await sleep(300);
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true, "等待期间要能切到别的任务");
    await sleep(400);
    await typeIntoInput(page, "B的草稿");
    assert.equal(await inputValue(page), "B的草稿");

    // 等凭证返回 + 这一轮跑完
    await sleep(4000);

    // 1) 任务 B 的草稿还在：发送只清「发起发送那一槽」
    assert.equal(await inputValue(page), "B的草稿", "任务 B 的草稿不能被这次发送清空");
    // 2) 消息没有落到任务 B
    const chatB = await page.$eval("[data-chat-scroll]", el => el.innerText).catch(() => "");
    assert.ok(!chatB.includes("发往A的消息"), "消息不能发到任务 B");
    // 3) 消息落在发起发送的那个落点（侧栏里按消息内容命名的任务）
    const sidebarText = await page.evaluate(() => document.body.innerText);
    assert.ok(sidebarText.includes("发往A的消息"), "消息应该留在发起发送的那个落点");
  }, { ...opts, modelAutostart: false });
});

test("附件还在上传时换归属：上传要接着完成，不能卡在上传中", async () => {
  const { paths } = makeFixtureFiles(["上传中迁移.txt"]);
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(150);

    // 首页选项目：草稿换归属，附件被搬到项目那一槽
    assert.equal(await clickSelector(page, PICKER_TRIGGER), true, "首页要有项目选择器");
    await sleep(300);
    assert.equal(await clickByText(page, '[role="menuitemradio"]', "客户调研"), true, "项目选择器里要能选项目");
    await sleep(300);

    const during = await attachmentTitles(page);
    assert.equal(during.length, 1, "附件要跟着草稿搬到项目那一槽");
    assert.ok(during[0].startsWith("上传中迁移.txt"), "搬过去的还是同一个附件");

    // 等上传跑完：状态推进要写回附件当前所在的那一槽
    await sleep(2500);
    assert.deepEqual(await attachmentTitles(page), ["上传中迁移.txt"], "换过归属后上传要接着完成，不能卡在上传中");
  }, opts);
});

test("切任务再加 token：id 必须唯一，删掉一个不能误删另一个", async () => {
  await withPage(browser, app, async ({ page }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    // 先加一枚技能 token
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await sleep(200);
    assert.equal((await tokenIds(page)).length, 1);

    // 切走再回来（输入框会重挂载），再加一枚专家 token
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true);
    await sleep(400);
    assert.equal(await clickText(page, "新任务"), true);
    await sleep(400);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "钉钉专家");
    await sleep(250);

    const ids = await tokenIds(page);
    assert.equal(ids.length, 2, "应该有两枚 token");
    assert.equal(new Set(ids).size, 2, `token id 必须唯一，实际是 ${JSON.stringify(ids)}`);

    // 删掉其中一枚：另一枚必须还在
    await deleteTokenById(page, ids[0]);
    const rest = await tokenIds(page);
    assert.deepEqual(rest, [ids[1]], "删掉一个 token 不能连带删掉另一个");
  }, opts);
});

// ── 发送等待期间的时序：继续编辑 / 换归属 / 发送失败 ──────────────────────────

// 发送前先清掉已缓存的演示凭证并刷新：保证这次发送一定会去请求 /api/model/demo，
// 也就真的有「等待凭证返回」这个窗口（modelAutostart:false 时占位凭证才不会被顶替）。
const prepareSendWithDelay = async (page, mock, delayMs) => {
  mock.demoModelDelayMs = delayMs;
  await page.evaluate(() => window.localStorage.removeItem("wb:demo-model-access"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForDemoFlipDone(page);
  await waitForHome(page);
};

test("发送等待期间继续编辑原落点：新写的内容不能被这次发送清空", async () => {
  const { paths } = makeFixtureFiles(["等待期新增.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 6000);

    // 发送前：加一枚技能 token，再写要发出去的内容
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间：继续在原落点编辑（补字、传附件、插第二枚 token）
    await sleep(500);
    await typeIntoInput(page, "后续补充");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(300);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "钉钉专家");
    await sleep(300);
    // 然后切走
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true, "等待期间要能切到别的任务");
    await sleep(400);

    // 等凭证返回 + 这一轮跑完
    await sleep(7000);

    // 新任务变成了会话：剩下没发出去的草稿归这个会话（新任务那一槽不再留）
    assert.equal(await clickByText(page, STANDALONE_TASK, "发出去的内容"), true, "要能在侧栏找到刚发出的那个任务");
    await sleep(600);
    const value = await inputValue(page);
    assert.ok(!value.includes("发出去的内容"), `已发送的内容不该留在输入框，实际是 ${JSON.stringify(value)}`);
    assert.ok(value.includes("后续补充"), `用户等待期间写的字不能被清空，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"], "发出去的 token 要去掉，等待期间新加的要留着");
    assert.deepEqual(await attachmentNames(page), ["等待期新增.txt"], "等待期间新传的附件要留着");

    // 「新任务」那一槽不该还留着这段草稿
    assert.equal(await clickText(page, "新任务"), true, "要能回到新任务");
    await sleep(500);
    assert.equal(await inputValue(page), "", "剩下的草稿归新会话，不该留在「新任务」的槽里");
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间换归属：已发送的内容不能留成草稿，用户新写的不能被删", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 4000);

    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间用项目选择器换归属：草稿被迁到项目那一槽
    await sleep(400);
    assert.equal(await clickSelector(page, PICKER_TRIGGER), true, "首页要有项目选择器");
    await sleep(300);
    assert.equal(await clickByText(page, '[role="menuitemradio"]', "客户调研"), true, "项目选择器里要能选项目");
    await sleep(400);
    // 用户在新归属下继续写
    await typeIntoInput(page, "用户补充");

    // 等发送完成
    await sleep(6000);

    const value = await inputValue(page);
    assert.ok(!value.includes("发出去的内容"), `已发送的内容不能作为未发送草稿残留，实际是 ${JSON.stringify(value)}`);
    assert.ok(value.includes("用户补充"), `不能误删用户等待期间新增的内容，实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});

test("发送失败时草稿原样留着", async () => {
  const { paths } = makeFixtureFiles(["失败也要留着.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    // 拿不到演示凭证：发送必然失败
    mock.demoModelFail = true;
    await page.evaluate(() => window.localStorage.removeItem("wb:demo-model-access"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "失败也要留着");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1200);
    await clickSend(page);
    await sleep(1500);

    // 没发出去：文字、token、附件都要原样留着
    const value = await inputValue(page);
    assert.ok(value.includes("失败也要留着"), `发送失败时草稿要留着，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["知识库问答"], "发送失败时 token 要留着");
    assert.deepEqual(await attachmentNames(page), ["失败也要留着.txt"], "发送失败时附件要留着");
  }, { ...opts, modelAutostart: false });
});

// ── 第四轮：发送回收的三条边界 ───────────────────────────────────────────────

// 输入框里每个内联 token 在文字中的起点。
const tokenStarts = page => page.evaluate(() => [...document.querySelectorAll("[data-token-start]")]
  .map(el => Number(el.getAttribute("data-token-start"))));

test("创建自动化任务不会带走首页草稿", async () => {
  const { paths } = makeFixtureFiles(["首页草稿附件.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "首页未发送");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput);
    await fileInput.uploadFile(paths[0]);
    await sleep(1500);
    const original = await inputValue(page);

    await createAutomation(page, mock);
    assert.equal(await inputValue(page), "", "自动化新会话不应带入首页草稿");
    assert.equal(await clickText(page, "新任务"), true);
    await sleep(500);
    assert.equal(await inputValue(page), original, "首页草稿文字应保留");
    assert.deepEqual(await tokenNames(page), ["知识库问答"], "首页草稿 token 应保留");
    assert.deepEqual(await attachmentNames(page), ["首页草稿附件.txt"], "首页草稿附件应保留");
  }, opts);
});

test("自动化立即执行：延迟发送前切到别的任务，那条任务的草稿不能被清掉", async () => {
  const { paths } = makeFixtureFiles(["自动化期间新增.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    // 先建一个自动化任务，「立即执行」才有落点会话
    await createAutomation(page, mock);
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await sleep(500);
    assert.ok(await openAutomationMore(page, TITLE), "应能打开任务更多菜单");
    await sleep(300);

    // 把「立即执行」的延迟发送扣下来，等切走之后再放行
    await armTimerCapture(page, 80);
    assert.ok(await clickMenuItem(page, "立即执行"), "应能触发立即执行");
    await disarmTimerCapture(page);

    // 定时器还没触发：切到另一个任务，写下未发送的文字 / token / 附件
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true, "应能切到另一个任务");
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "B的草稿");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1500);
    const before = await inputValue(page);
    assert.ok(before.includes("B的草稿"), "切过去之后要能正常输入");

    // 现在放行延迟发送
    await fireCapturedTimers(page);
    await sleep(2500);

    // 回到那个任务：草稿一个字都不能少
    assert.equal(await clickByText(page, PINNED_TASK, "置顶：下周例会纪要"), true, "应能切回那个任务");
    await sleep(600);
    const after = await inputValue(page);
    assert.ok(after.includes("B的草稿"), `自动化发送不能清掉别的任务的草稿，实际是 ${JSON.stringify(after)}`);
    assert.deepEqual(await tokenNames(page), ["知识库问答"], "自动化发送不能清掉别的任务的 token");
    assert.deepEqual(await attachmentNames(page), ["自动化期间新增.txt"], "自动化发送不能清掉别的任务的附件");
  }, opts);
});

test("发送等待期间继续输入：补充的草稿要跟着进新会话，不能留在「新任务」的槽里", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 4000);

    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间继续输入（没有切走）
    await sleep(400);
    await typeIntoInput(page, "后续补充");

    // 等凭证返回 + 发送完成（发送后进入新会话）
    await sleep(5000);

    const value = await inputValue(page);
    assert.ok(value.includes("后续补充"), `补充的草稿应在当前会话可见，实际是 ${JSON.stringify(value)}`);
    assert.ok(!value.includes("发出去的内容"), "已发送的内容不该留在输入框");

    // 「新任务」那一槽应该是空的：补充的草稿归这个新会话
    assert.equal(await clickText(page, "新任务"), true, "应能回到新任务");
    await sleep(600);
    assert.equal(await inputValue(page), "", "补充的草稿不该留在「新任务」的槽里");
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间在开头编辑：没被删的 token 要保住样式和位置", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    // 发送前：一枚技能 token + 要发出去的内容
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间：在开头插入文字（当前文字不再以发送快照开头），末尾再插一枚 token
    await sleep(400);
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.press("Home");
    await page.keyboard.type("前缀", { delay: 15 });
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.press("End");
    await openMenuPick(page, "专家", "钉钉专家");
    await sleep(400);

    await sleep(6000);

    const value = await inputValue(page);
    assert.ok(!value.includes("发出去的内容"), `已发送的内容不该留在输入框，实际是 ${JSON.stringify(value)}`);
    assert.ok(value.includes("前缀"), `用户在等待期间写的字不能被删，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"], "只剩等待期间新加的那枚 token");
    const starts = await tokenStarts(page);
    assert.equal(starts[0], value.indexOf("钉钉专家"), "token 的位置必须和它在文字里的下标一致");
  }, { ...opts, modelAutostart: false });
});

// ── 第五轮：迁移后的实际落点 + 重复文字不能误删 ─────────────────────────────────

test("发送等待期间把草稿迁进项目、再回「新任务」写独立草稿：独立草稿不能被搬走，页面也不能被切走", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    await typeIntoInput(page, "发出去的内容");
    await clickSend(page);

    // 等待期间：草稿换归属，被迁到项目那一槽
    await sleep(400);
    assert.equal(await clickSelector(page, PICKER_TRIGGER), true, "首页要有项目选择器");
    await sleep(300);
    assert.equal(await clickByText(page, '[role="menuitemradio"]', "客户调研"), true, "项目选择器里要能选项目");
    await sleep(500);
    assert.equal(await inputValue(page), "发出去的内容", "草稿跟着换了归属");

    // 回「新任务」（根目录），写一份和发出去的那份无关的独立草稿
    assert.equal(await clickText(page, "新任务"), true, "要能回到新任务");
    await sleep(500);
    await typeIntoInput(page, "独立草稿");
    await sleep(300);
    assert.equal(await inputValue(page), "独立草稿", "新任务这一槽里应该是独立草稿");

    // 等凭证返回 + 发送完成
    await sleep(7000);

    // 页面没有被切走：还在新任务，独立草稿还在
    const value = await inputValue(page);
    assert.equal(value, "独立草稿", `独立草稿不能被搬进原发送创建的会话，也不能被删，实际是 ${JSON.stringify(value)}`);

    // 侧栏里那个任务就是发出去的那条消息
    assert.equal(await clickByText(page, STANDALONE_TASK, "发出去的内容"), true, "要能在侧栏找到刚发出的那个任务");
    await sleep(700);
    assert.equal(await inputValue(page), "", "独立草稿不能被搬进这个会话，已发送的内容也不能留成草稿");

    // 回到新任务：独立草稿还在原处
    assert.equal(await clickText(page, "新任务"), true, "要能回到新任务");
    await sleep(600);
    assert.equal(await inputValue(page), "独立草稿", "独立草稿要留在新任务这一槽里");
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间换归属再回「新任务」：独立草稿的文字、token、附件都不能被搬走", async () => {
  const { paths } = makeFixtureFiles(["发送附件.txt", "独立附件.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 8000);

    // 发送前：一枚 token + 文字 + 一个附件
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "发出去的内容");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1200);
    await clickSend(page);

    // 等待期间：换归属，再回「新任务」写独立草稿（文字 + token + 附件）
    await sleep(400);
    assert.equal(await clickSelector(page, PICKER_TRIGGER), true, "首页要有项目选择器");
    await sleep(300);
    assert.equal(await clickByText(page, '[role="menuitemradio"]', "客户调研"), true, "项目选择器里要能选项目");
    await sleep(500);
    assert.equal(await clickText(page, "新任务"), true, "要能回到新任务");
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "钉钉专家");
    await typeIntoInput(page, "独立草稿");
    const secondFile = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(secondFile, "输入框里要有上传文件的入口");
    await secondFile.uploadFile(paths[1]);
    await sleep(1200);

    // 等凭证返回 + 发送完成
    await sleep(9000);

    // 独立草稿的文字 / token / 附件都留在新任务这一槽
    const value = await inputValue(page);
    assert.ok(value.includes("独立草稿"), `独立草稿的文字不能被搬走或删掉，实际是 ${JSON.stringify(value)}`);
    assert.ok(!value.includes("发出去的内容"), `已发送的内容不能留在新任务这一槽，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"], "独立草稿的 token 不能被搬走");
    assert.deepEqual(await attachmentNames(page), ["独立附件.txt"], "独立草稿的附件不能被搬走");

    // 刚发出去的那个会话里不能塞进独立草稿
    assert.equal(await clickByText(page, STANDALONE_TASK, "发出去的内容"), true, "要能在侧栏找到刚发出的那个任务");
    await sleep(700);
    assert.equal(await inputValue(page), "", "独立草稿不能被搬进这个会话");
    assert.deepEqual(await tokenNames(page), [], "发出去的 token 被回收后这里不该再有 token");
    assert.deepEqual(await attachmentNames(page), [], "发出去的附件被回收后这里不该再有附件");
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间在原文开头输入和原文一样的字：用户新写的那一份不能被删", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    await typeIntoInput(page, "alpha");
    await clickSend(page);

    // 等待期间：把光标放到原文开头，输入 "alpha NEW "（和原文重复的一段）
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.press("Home");
    await page.keyboard.type("alpha NEW ", { delay: 15 });
    await sleep(300);
    const during = await inputValue(page);
    assert.equal(during, "alpha NEW alpha", `等待期间两份 alpha 都要在，实际是 ${JSON.stringify(during)}`);

    // 等凭证返回 + 发送完成
    await sleep(7000);

    const value = await inputValue(page);
    assert.equal(value, "alpha NEW ", `只该删掉发出去的那一份，用户新写的要留着，实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});

// ── 第六轮：选中一段整体替换 ───────────────────────────────────────────────────

// 选中输入框里的全部文字，再用一次输入事件把它整体替换掉。
// 这和「选中后逐字输入」不同：整个替换只发生在一个输入事件里，
// 编辑之后光标落在末尾，光标和文本差异都分不出「替换」还是「追加」。
const replaceInputBySelection = async (page, text) => {
  const picked = await page.evaluate(() => {
    const el = [...document.querySelectorAll("textarea")].find(node => {
      const rect = node.getBoundingClientRect();
      return !!node.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!el) return false;
    el.focus();
    el.setSelectionRange(0, el.value.length);
    return true;
  });
  if (!picked) return false;
  // 浏览器改选区之后才异步派发 select / selectionchange：
  // 先让它们跑完，应用才知道被替换的是哪一段。
  await sleep(200);
  return page.evaluate((next) => {
    const el = [...document.querySelectorAll("textarea")].find(node => {
      const rect = node.getBoundingClientRect();
      return !!node.offsetParent && rect.width > 0 && rect.height > 0;
    });
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, next);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, text);
};

test("发送等待期间选中原文并整体替换：用户写的内容必须完整保留", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    await typeIntoInput(page, "alpha");
    await clickSend(page);

    // 等待期间：选中原文，用一次输入事件把它整体替换成 "alpha NEW "
    await sleep(500);
    assert.equal(await replaceInputBySelection(page, "alpha NEW "), true, "要能选中并替换输入框里的原文");
    await sleep(300);
    assert.equal(await inputValue(page), "alpha NEW ", "替换之后输入框里就是新写的内容");

    // 等凭证返回 + 发送完成
    await sleep(7000);

    const value = await inputValue(page);
    assert.equal(value, "alpha NEW ", `用户写的内容必须完整保留（不能被误删），实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间粘贴替换选中的原文：粘贴的内容要保留", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 5000);

    // 先把要粘贴的文字放进剪贴板（借用输入框自己的复制），再清空输入框
    await typeIntoInput(page, "粘贴内容");
    const client = await page.createCDPSession();
    const command = async name => {
      await client.send("Input.dispatchKeyEvent", { type: "rawKeyDown", commands: [name] });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp" });
    };
    await command("SelectAll");
    await command("Copy");
    await command("SelectAll");
    await page.keyboard.press("Backspace");
    await sleep(400);
    assert.equal(await inputValue(page), "", "清空后输入框是空的");

    await typeIntoInput(page, "alpha");
    await clickSend(page);

    // 等待期间：选中原文并粘贴
    await sleep(500);
    await page.click(CHAT_TEXTAREA);
    await page.$eval(CHAT_TEXTAREA, el => el.setSelectionRange(0, el.value.length));
    await sleep(250);
    await command("Paste");
    await sleep(500);
    assert.equal(await inputValue(page), "粘贴内容", "粘贴之后输入框里就是粘贴的内容");

    // 等凭证返回 + 发送完成
    await sleep(7000);

    const value = await inputValue(page);
    assert.equal(value, "粘贴内容", `粘贴的内容必须保留，实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});

test("发送等待期间选中替换：token 与附件按 id 回收，用户新加的留着", async () => {
  const { paths } = makeFixtureFiles(["发送附件.txt", "独立附件.txt"]);
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    await prepareSendWithDelay(page, mock, 8000);

    // 发送前：一枚 token + 文字 + 一个附件
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await typeIntoInput(page, "alpha");
    const fileInput = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(fileInput, "输入框里要有上传文件的入口");
    await fileInput.uploadFile(paths[0]);
    await sleep(1200);
    await clickSend(page);

    // 等待期间：选中整体替换，再插一枚 token、传一个新附件
    await sleep(500);
    assert.equal(await replaceInputBySelection(page, "alpha NEW "), true, "要能选中并替换输入框里的原文");
    await sleep(300);
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "钉钉专家");
    await sleep(300);
    const secondFile = await page.$('input[type="file"]:not([aria-label])');
    assert.ok(secondFile, "输入框里要有上传文件的入口");
    await secondFile.uploadFile(paths[1]);
    await sleep(1200);

    // 等凭证返回 + 发送完成
    await sleep(9000);

    const value = await inputValue(page);
    assert.ok(value.includes("alpha NEW "), `用户写的内容必须完整保留，实际是 ${JSON.stringify(value)}`);
    assert.deepEqual(await tokenNames(page), ["钉钉专家"], "发出去的 token 要回收，等待期间新加的要留着");
    assert.deepEqual(await attachmentNames(page), ["独立附件.txt"], "发出去的附件要回收，等待期间新传的留着");
  }, { ...opts, modelAutostart: false });
});

test("发送失败时：选区替换后的草稿原样留着", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForDemoFlipDone(page);
    await waitForHome(page);
    // 拿不到演示凭证：发送必然失败
    mock.demoModelFail = true;
    await page.evaluate(() => window.localStorage.removeItem("wb:demo-model-access"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForDemoFlipDone(page);
    await waitForHome(page);

    await typeIntoInput(page, "alpha");
    assert.equal(await replaceInputBySelection(page, "alpha NEW "), true, "要能选中并替换输入框里的原文");
    await sleep(300);
    await clickSend(page);
    await sleep(2000);

    const value = await inputValue(page);
    assert.equal(value, "alpha NEW ", `发送失败时草稿要原样留着，实际是 ${JSON.stringify(value)}`);
  }, { ...opts, modelAutostart: false });
});
