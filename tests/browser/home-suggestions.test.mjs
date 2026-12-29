import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHAT_TEXTAREA, clickAria, clickText, cloudTestToken, makeFixtureFiles, switchFixtureMode,
  waitForCalls, waitForHome, waitForText, withPage,
} from "./harness.mjs";
import { clickByText, clickSelector, PICKER_TRIGGER } from "./support/task-draft-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const selector = "[data-home-view] [data-suggest-in]";
async function ids(page) {
  await page.waitForSelector(selector, { visible: true });
  const group = await page.$$eval(selector, nodes => nodes.map(n => n.dataset.suggestionId));
  assert.equal(group.length, 3);
  assert.equal(new Set(group).size, 3);
  return group;
}

test("新任务按实际展示的场景轮换，取消模式和清空草稿恢复原组", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForHome(page);
    const first = await ids(page);
    assert.equal(first[0], "mail-demo");
    assert.ok(await clickAria(page, "启用 PPT 生成"));
    const ppt = await ids(page);
    assert.equal(await page.$eval('button[aria-label="取消 PPT 生成"]',el=>getComputedStyle(el).backgroundColor),"rgba(30, 99, 245, 0.1)","持续选中使用 Low Full/Selected");
    assert.ok(await clickAria(page, "取消 PPT 生成"));
    assert.deepEqual(await ids(page), first);
    assert.ok(await clickAria(page, "启用构建工作台"));
    const board = await ids(page);
    assert.equal(await page.$eval('button[aria-label="取消构建工作台"]',el=>getComputedStyle(el).backgroundColor),"rgba(30, 99, 245, 0.1)");
    assert.equal(new Set([...first, ...ppt, ...board]).size, 9);
    assert.ok(await clickAria(page, "取消构建工作台"));
    assert.ok(await clickAria(page, "启用 PPT 生成"));
    assert.deepEqual(await ids(page), ppt);
    assert.ok(await clickAria(page, "取消 PPT 生成"));

    await page.click(CHAT_TEXTAREA);
    await page.keyboard.type("x");
    await page.waitForSelector(selector, { hidden: true });
    await page.keyboard.press("Backspace");
    assert.deepEqual(await ids(page), first);
    const { paths } = makeFixtureFiles(["suggestion.txt"]);
    const input = await page.$('[data-home-view] input[type="file"]:not([aria-label])');
    await input.uploadFile(paths[0]);
    await page.waitForSelector(selector, { hidden: true });
    await page.waitForSelector('[aria-label="移除附件 suggestion.txt"]');
    assert.ok(await clickAria(page, "移除附件 suggestion.txt"));
    assert.deepEqual(await ids(page), first);

    assert.ok(await clickText(page, "新任务"));
    const second = await ids(page);
    assert.ok(await clickText(page, "新任务"));
    const third = await ids(page);
    assert.equal(new Set([...first, ...second, ...third]).size, 9);
    assert.ok(await clickAria(page, "启用 PPT 生成"));
    assert.equal(new Set([...ppt, ...await ids(page)]).size, 6);
    assert.ok(await clickAria(page, "取消 PPT 生成"));
    assert.ok(await clickAria(page, "启用构建工作台"));
    assert.equal(new Set([...board, ...await ids(page)]).size, 6);
    assert.ok(await clickAria(page, "取消构建工作台"));
    assert.deepEqual(await ids(page), third);
    assert.equal(mock.calls.length, 0);
  }, { isolated: true, skipSplash: true });
});

test("切换账号模式重置推荐，Google 点选通用推荐直接发送所见文案", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const demo = await ids(page);
    assert.ok(await clickText(page, "新任务"));
    await switchFixtureMode(page, false);
    assert.equal((await ids(page))[0], "delay");
    await switchFixtureMode(page, true);
    assert.deepEqual(await ids(page), demo);
    await switchFixtureMode(page, false);
    const text = await page.$eval(selector, node => node.textContent.trim());
    assert.equal(mock.calls.length, 0);
    await page.click(selector);
    await waitForCalls(mock, 1);
    await waitForText(page, `已收到：${text}`);
  }, { isolated: true, skipSplash: true, modelAutostart: false });
});

test("首页选择项目即时切换三场景推荐，取消项目恢复原组，不请求模型", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await waitForHome(page);
    const original = await ids(page);
    // The picker overlaps the animated dot pattern. Its gray state must use an opaque
    // Container + Default composite rather than a transparent fill over moving dots.
    const pickerColors = await page.evaluate(() => {
      const button = [...document.querySelectorAll('[data-home-view] button[aria-haspopup="menu"]')]
        .find(node => node.textContent.trim() === "选择项目");
      const picker = button.parentElement;
      const root = document.documentElement;
      const wasDark = root.classList.contains("dark");
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      try {
        return [false, true].map(dark => {
          root.classList.toggle("dark", dark);
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = getComputedStyle(picker).backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data];
        });
      } finally { root.classList.toggle("dark", wasDark); }
    });
    assert.deepEqual(pickerColors, [[246, 246, 246, 255], [37, 37, 37, 255]], "项目和连接器工具栏不应透出点阵，且保持主题灰色");
    const pick = async (role, text) => {
      assert.ok(await clickSelector(page, PICKER_TRIGGER));
      const selector = `[role="${role}"]`;
      await page.waitForSelector(selector, { visible: true });
      assert.ok(await clickByText(page, selector, text));
    };
    await pick("menuitemradio", "客户调研");
    const project = await ids(page);
    assert.ok(project.every(id => id.startsWith("project-default-")));
    for (const [label, mode] of [[" PPT 生成", "ppt"], ["构建工作台", "workbench"]]) {
      assert.ok(await clickAria(page, `启用${label}`));
      assert.ok((await ids(page)).every(id => id.startsWith(`project-${mode}-`)));
      assert.ok(await clickAria(page, `取消${label}`));
      assert.deepEqual(await ids(page), project);
    }
    await pick("menuitem", "不选择项目");
    assert.deepEqual(await ids(page), original);
    await pick("menuitemradio", "客户调研");
    assert.deepEqual(await ids(page), project);
    assert.equal(mock.calls.length, 0);
  }, { isolated: true, skipSplash: true });
});

test("真实项目材料推荐在当前凭证过期时自动退回模板，不读取资料或请求模型", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const file = { id: "cccccccc-cccc-4ccc-accc-cccccccccccc", name: "样本.md", owner: "测试",
      status: "enabled", size: 6, kind: "cloud", createdAt: Date.now() };
    mock.cloudProjects.set(owner, { revision: 1, projects: [{ id: 7001, name: "临时授权资料",
      description: "", instruction: "", owner: "测试", pinned: false, files: { sources: [file], artifacts: [] } }] });
    const requests = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/project-files") requests.push(request.method());
    });
    await page.evaluate(({ owner, token }) => {
      localStorage.clear();
      localStorage.setItem("wb:login-session", "google:" + owner);
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 5000 }));
    }, { owner, token: cloudTestToken(owner) });
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForHome(page);
    assert.ok(await clickSelector(page, PICKER_TRIGGER));
    await page.waitForSelector('[role="menuitemradio"]', { visible: true });
    assert.ok(await clickByText(page, '[role="menuitemradio"]', "临时授权资料"));
    const before = await ids(page);
    assert.match(await page.$eval(selector, node => node.textContent), /全部项目资料/);
    await page.waitForFunction(sel => !document.querySelector(sel)?.textContent.includes("全部项目资料"), { timeout: 6500 }, selector);
    assert.deepEqual(await ids(page), before);
    assert.match(await page.$eval(selector, node => node.textContent), /模板/);
    assert.equal(mock.calls.length, 0);
    assert.deepEqual(requests, []);
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});
