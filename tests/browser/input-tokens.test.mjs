// 输入框内联 token：从「添加内容」大面板添加技能/专家/连接器后的样式与交互。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const MAIN_MENU = '[role="menu"][aria-label="添加内容"]';
const PALETTE = '[role="dialog"][aria-label="技能·专家·连接器"]';
const opts = { skipSplash: true };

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

const tokenSnapshot = page => page.evaluate(() => [...document.querySelectorAll("[data-input-token]")].map(el => {
  const name = el.querySelector("[data-token-name]");
  const close = el.querySelector("[data-token-close]");
  const img = el.querySelector("img");
  const svg = el.querySelector("svg");
  return {
    kind: el.dataset.inputToken,
    text: name.textContent,
    color: getComputedStyle(el).color,
    nameColor: getComputedStyle(name).color,
    icon: img.getAttribute("src"),
    imgOpacity: getComputedStyle(img).opacity,
    closeOpacity: getComputedStyle(svg).opacity,
    closeColor: getComputedStyle(svg).color,
    gap: getComputedStyle(el).gap,
    fontSize: getComputedStyle(name).fontSize,
    marginLeft: getComputedStyle(el).marginLeft,
    label: close.getAttribute("aria-label"),
    armed: close.dataset.tokenArmed ?? null,
  };
}));

const inputValue = page => page.$eval(CHAT_TEXTAREA, el => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd }));

test("添加技能 / 专家 / 连接器：内联 token 颜色与图标一致、自动补空格", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    // 空输入框：文字 / placeholder 字号 16px
    const emptyFonts = await page.evaluate(() => {
      const ta = document.querySelector("[data-chat-input-editor] textarea");
      const mirror = document.querySelector("[data-input-mirror]");
      const placeholder = document.querySelector("[data-input-placeholder]");
      return {
        textarea: getComputedStyle(ta).fontSize,
        mirror: getComputedStyle(mirror).fontSize,
        placeholder: placeholder ? getComputedStyle(placeholder).fontSize : null,
      };
    });
    assert.deepEqual(emptyFonts, { textarea: "16px", mirror: "16px", placeholder: "16px" }, "输入框文字与 placeholder 字号为 16px");
    await page.click(CHAT_TEXTAREA);

    // 技能：知识库问答 → 蓝色（与 palette-doc-01 一致）
    await openMenuPick(page, "技能", "知识库问答");
    let state = await inputValue(page);
    assert.equal(state.value, "知识库问答 ", "添加技能后自动补一个空格");
    assert.equal(state.start, 6, "光标落在自动补的空格之后");
    let tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].kind, "skill");
    assert.equal(tokens[0].text, "知识库问答");
    assert.equal(tokens[0].nameColor, "rgb(30, 99, 245)", "技能名称文字颜色与蓝色图标一致");
    assert.equal(tokens[0].color, tokens[0].nameColor);
    assert.equal(tokens[0].gap, "4px", "图标与名称间距 4px");
    assert.equal(tokens[0].fontSize, "16px", "token 名称字号与输入框一致为 16px");
    assert.equal(tokens[0].marginLeft, "0px", "输入框没有内容时添加，token 左侧不加 4px");

    // 输入文字跟在空格后面
    await page.keyboard.type("使用这个技能帮我：");
    state = await inputValue(page);
    assert.equal(state.value, "知识库问答 使用这个技能帮我：");

    // 专家：钉钉专家（第 2 个，青色 #13C2C2）→ 文字与图标同色
    await openMenuPick(page, "专家", "钉钉专家");
    tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 2);
    assert.equal(tokens[1].kind, "expert");
    assert.equal(tokens[1].text, "钉钉专家");
    assert.equal(tokens[1].nameColor, "rgb(19, 194, 194)", "专家名称文字颜色与青色图标一致");
    assert.equal(tokens[1].color, tokens[1].nameColor);
    assert.equal(tokens[1].marginLeft, "4px", "输入框已有内容时，后续 token 左侧加 4px 间距");

    // 连接器：从 / 大面板选择 M365（连接器菜单项仍保留连接管理子面板，不直接插入 token）
    await page.keyboard.type(" /M365");
    await page.waitForSelector(PALETTE, { timeout: 5000 });
    await sleep(150);
    await page.evaluate((sel) => {
      const dialog = document.querySelector(sel);
      const row = [...dialog.querySelectorAll("button")].find(node => node.textContent?.includes("M365"));
      row?.click();
    }, PALETTE);
    await sleep(200);
    tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 3);
    assert.equal(tokens[2].kind, "connector");
    assert.equal(tokens[2].text, "M365");
    assert.equal(tokens[2].nameColor, "rgb(28, 97, 241)", "连接器名称文字使用品牌蓝");
    assert.equal(tokens[2].color, tokens[2].nameColor);
    state = await inputValue(page);
    assert.ok(state.value.includes("M365 "), "连接器后自动补空格");

    assert.equal(await page.$(PALETTE), null, "选择后大面板收起");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("hover icon 出现同色 close，需点两下才删除 token", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await page.keyboard.type("后续文字");

    let tokens = await tokenSnapshot(page);
    assert.equal(tokens[0].imgOpacity, "1");
    assert.equal(tokens[0].closeOpacity, "0", "未 hover 时显示原图标");

    const point = await page.evaluate(() => {
      const button = document.querySelector("[data-token-close]");
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    // hover 名称文字也能触发整枚 token 的 close 显示（扩大命中区域）
    const namePoint = await page.evaluate(() => {
      const name = document.querySelector("[data-token-name]");
      const rect = name.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await page.mouse.move(namePoint.x, namePoint.y);
    await sleep(150);
    tokens = await tokenSnapshot(page);
    assert.equal(tokens[0].imgOpacity, "0", "hover 到 token 名称时也隐藏原图标");
    assert.equal(tokens[0].closeOpacity, "1", "hover 到 token 名称时也显示 close 图标");

    await page.mouse.move(point.x, point.y);
    await sleep(150);
    tokens = await tokenSnapshot(page);
    assert.equal(tokens[0].imgOpacity, "0", "hover icon 位置隐藏原图标");
    assert.equal(tokens[0].closeOpacity, "1", "hover 显示 close 图标");
    assert.equal(tokens[0].closeColor, tokens[0].nameColor, "close 图标颜色与名称文字一致");

    await page.mouse.click(point.x, point.y);
    await sleep(120);
    tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 1, "第一下点击 close 不删除");
    assert.equal(tokens[0].armed, "true");
    // 第一下之后待删除状态在整枚 token 内保持：第二下点在名称上也能确认删除
    await page.mouse.move(namePoint.x, namePoint.y);
    await sleep(80);
    await page.mouse.click(namePoint.x, namePoint.y);
    await sleep(180);
    tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 0, "第二下点击 close 才删除 token");
    assert.equal((await inputValue(page)).value, "后续文字", "删除 token 时连带移除它后面的自动空格");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("输入 / 唤起大面板：选中后用 token 替换查询串", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.type("/数据");
    await page.waitForSelector(PALETTE, { timeout: 5000 });
    await sleep(150);
    await page.evaluate((sel) => {
      const dialog = document.querySelector(sel);
      const row = [...dialog.querySelectorAll("button")].find(node => node.textContent?.includes("数据分析"));
      row?.click();
    }, PALETTE);
    await sleep(200);
    const state = await inputValue(page);
    assert.equal(state.value, "数据分析 ", "斜杠查询串被替换为 token + 空格");
    const tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].kind, "skill");
    assert.equal(tokens[0].nameColor, "rgb(245, 34, 45)", "第 4 个技能为红色，名称与图标同色");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("开头或空格后输入 / 唤起面板，选中后只替换 /查询词", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.type("企业微信的/数据");
    await sleep(250);
    assert.equal(await page.$(PALETTE), null, "紧贴文字输入的 / 不唤起面板");
    await page.keyboard.type(" ");
    await page.keyboard.type("/数据");
    await page.waitForSelector(PALETTE, { timeout: 5000 });
    await sleep(150);
    await page.evaluate((sel) => {
      const dialog = document.querySelector(sel);
      const row = [...dialog.querySelectorAll("button")].find(node => node.textContent?.includes("数据分析"));
      row?.click();
    }, PALETTE);
    await sleep(200);
    const state = await inputValue(page);
    assert.equal(state.value, "企业微信的/数据 数据分析 ", "只替换空格后的 /查询词，保留前面的文字");
    const tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].kind, "skill");
    assert.equal(tokens[0].text, "数据分析");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("IME 组合输入时原生 textarea 透明，不露出高亮底/下划线残留", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await page.click(CHAT_TEXTAREA);
    const client = await page.target().createCDPSession();
    try {
      await client.send("Input.imeSetComposition", { text: "s", selectionStart: 1, selectionEnd: 1 });
      await sleep(200);
    } catch {
      return;
    }
    const during = await page.$eval(CHAT_TEXTAREA, el => ({
      value: el.value,
      opacity: getComputedStyle(el).opacity,
      mirror: document.querySelector("[data-input-mirror]")?.textContent ?? "",
    }));
    assert.equal(during.opacity, "0", "组合输入期间隐藏原生层（否则会出现 IME 下划线/高亮残留）");
    assert.equal(during.mirror, "s", "镜像层仍显示正在输入的内容");
    await client.send("Input.insertText", { text: "是" });
    await sleep(200);
    const after = await page.$eval(CHAT_TEXTAREA, el => ({ value: el.value, opacity: getComputedStyle(el).opacity }));
    assert.equal(after.value, "是");
    assert.equal(after.opacity, "1", "组合结束后恢复原生层");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});
