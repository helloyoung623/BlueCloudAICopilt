// 输入框草稿：切到别的任务再回来，没发出去的内容还在原处。
// 覆盖三个场景：新任务、项目里的新任务、不同任务之间互不覆盖。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickAria, clickText, makeFixtureFiles, sleep, waitForDemoFlipDone, waitForHome, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import {
  opts,
  inputValue,
  typeIntoInput,
  clickByText,
  clickSelector,
  PICKER_TRIGGER,
  PINNED_TASK,
  PROJECT_ROW,
  STANDALONE_TASK,
  openMenuPick,
  tokenNames,
  attachmentNames,
  clickSend,
  tokenIds,
  prepareSendWithDelay,
} from "./support/task-draft-helpers.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const PROJECT_ROW_OTHER = '[data-sidebar-drop-zone="project:9002"]';
const NAV_PROJECTS = '[data-sidebar-nav-item="projects"]';
const PROJECT_CARD = '.chat-layout [role="button"]';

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

// 输入框当前的文字与光标位置
const inputState = page => page.evaluate(() => {
  const ta = [...document.querySelectorAll("textarea")].find(el => {
    const rect = el.getBoundingClientRect();
    return !!el.offsetParent && rect.width > 0 && rect.height > 0;
  });
  if (!ta) return null;
  return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, focused: document.activeElement === ta };
});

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

// 附件卡的 title 是「文件名 · 状态」：就绪时没有状态后缀。
const attachmentTitles = page => page.evaluate(() => [...document.querySelectorAll(".attachment-file, .attachment-image")]
  .map(el => el.getAttribute("title") ?? ""));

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
