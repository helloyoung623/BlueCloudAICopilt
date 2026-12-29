// 输入框内联 token：从「添加内容」大面板添加技能/专家/连接器后的样式与交互。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, startInRealMode, sleep, withPage } from "./harness.mjs";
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
  const bg = el.querySelector("[data-token-hover-bg]");
  const box = el.getBoundingClientRect();
  const bgBox = bg.getBoundingClientRect();
  return {
    kind: el.dataset.inputToken,
    text: name.textContent,
    color: getComputedStyle(el).color,
    nameColor: getComputedStyle(name).color,
    iconSize: [img.width, img.height],
    icon: img.getAttribute("src"),
    imgOpacity: getComputedStyle(img).opacity,
    closeOpacity: getComputedStyle(svg).opacity,
    closeColor: getComputedStyle(svg).color,
    bgColor: getComputedStyle(bg).backgroundColor,
    bgOpacity: getComputedStyle(bg).opacity,
    bgRadius: getComputedStyle(bg).borderRadius,
    bgOverflowLeft: Math.round(box.left - bgBox.left),
    bgOverflowRight: Math.round(bgBox.right - box.right),
    gap: getComputedStyle(el).gap,
    fontSize: getComputedStyle(name).fontSize,
    left: el.getBoundingClientRect().left - el.parentElement.getBoundingClientRect().left,
    leadingGap: el.previousElementSibling?.getBoundingClientRect().width ?? 0,
    label: close.getAttribute("aria-label"),
    armed: close.dataset.tokenArmed ?? null,
  };
}));

const inputValue = page => page.$eval(CHAT_TEXTAREA, el => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd }));

async function checkTwoStepBackspace(page, name) {
  const before = (await inputValue(page)).value;
  const count = (await tokenSnapshot(page)).length;
  assert.ok(before.endsWith(name + " "));
  await page.keyboard.press("Backspace");
  const trimmed = before.slice(0, -1);
  assert.deepEqual(await inputValue(page), { value: trimmed, start: trimmed.length, end: trimmed.length });
  assert.equal((await tokenSnapshot(page)).at(-1).text, name, "第一次退格只删空格，保留完整标签");
  await page.keyboard.press("Backspace");
  const rest = trimmed.slice(0, -name.length);
  assert.deepEqual(await inputValue(page), { value: rest, start: rest.length, end: rest.length });
  assert.equal((await tokenSnapshot(page)).length, count - 1, "第二次退格删除整枚标签");
}

test("添加技能 / 专家 / 连接器：内联 token 颜色与图标一致、自动补空格", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    assert.deepEqual(await page.$eval("[data-input-placeholder] img", img => [img.width, img.height]), [18, 18]);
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
    assert.equal(tokens[0].left, 0, "输入框没有内容时添加，token 左侧不加 4px");
    assert.equal(tokens[0].bgColor, "rgba(30, 99, 245, 0.08)", "第 1 色技能 hover 背景为Color Base/Blue/Soft");
    assert.equal(tokens[0].bgRadius, "4px", "hover 背景圆角 4px");
    assert.equal(tokens[0].bgOpacity, "0", "未 hover 时不显示背景");
    assert.equal(tokens[0].bgOverflowLeft, 2, "hover 背景左侧外扩 2px");
    assert.equal(tokens[0].bgOverflowRight, 2, "hover 背景右侧外扩 2px");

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
    assert.equal(tokens[1].bgColor, "rgba(19, 194, 194, 0.08)", "专家 hover 背景与Color Base/Cyan/Soft 一致");
    assert.equal(tokens[1].leadingGap, 4, "输入框已有内容时，后续 token 左侧加 4px 间距");

    // 连接器：菜单「连接器」→ 大面板选 M365 → 名称用品牌蓝
    await openMenuPick(page, "连接器", "M365");
    tokens = await tokenSnapshot(page);
    assert.equal(tokens.length, 3);
    for (const token of tokens) assert.deepEqual(token.iconSize, [18, 18], token.kind);
    assert.equal(tokens[2].kind, "connector");
    assert.equal(tokens[2].text, "M365");
    assert.equal(tokens[2].nameColor, "rgb(28, 97, 241)", "连接器名称文字使用品牌蓝");
    assert.equal(tokens[2].color, tokens[2].nameColor);
    assert.equal(tokens[2].bgColor, "rgba(30, 99, 245, 0.08)", "连接器 hover 背景固定为第一色蓝色");
    state = await inputValue(page);
    assert.ok(state.value.includes("M365 "), "连接器后自动补空格");
    await checkTwoStepBackspace(page, "M365");

    assert.equal(await page.$(PALETTE), null, "选择后大面板收起");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  }, opts);
});

test("输入框复制、剪切和气泡复制都能粘回完整标签，重复粘贴不产生额外空格", async () => {
  await withPage(browser, app, async ({ page }) => {
    const client = await page.createCDPSession();
    const command = async name => {
      await client.send("Input.dispatchKeyEvent", { type: "rawKeyDown", commands: [name] });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp" });
    };
    const styles = async () => (await tokenSnapshot(page)).map(({ kind, text, icon, color }) => ({ kind, text, icon, color }));
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "Slack 专家");
    await page.keyboard.type("的是的是");
    await openMenuPick(page, "技能", "知识库问答");
    const original = (await inputValue(page)).value;
    const expected = await styles();
    assert.equal(expected.length, 2);
    const point = await textPoint(page, 0, 2);
    await page.mouse.click(point.x, point.y, { count: 2 });
    assert.equal(await page.$$eval("[data-input-selection]", nodes => nodes.length), 1);
    await command("Copy");
    await page.keyboard.press("ArrowRight");
    await command("Paste");
    assert.equal((await inputValue(page)).value, original.repeat(2));
    assert.deepEqual(await styles(), [...expected, ...expected]);
    await page.$eval(CHAT_TEXTAREA, (el, len) => el.setSelectionRange(0, len), original.length);
    await command("Paste");
    assert.deepEqual(await styles(), [...expected, ...expected]);
    await page.$eval(CHAT_TEXTAREA, (el, len) => el.setSelectionRange(len, el.value.length), original.length);
    await page.keyboard.type("模拟提示");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".user-message");
    await page.hover(".user-message");
    await page.click('[data-message-index="0"] button[aria-label="复制"]');
    await sleep(200);
    await page.click(CHAT_TEXTAREA);
    await command("Paste");
    assert.equal((await inputValue(page)).value, original + "模拟提示");
    assert.deepEqual(await styles(), expected);

    // 选区从专家名称中间开始，完整包含技能、换行和连接器。
    await page.keyboard.down("Shift");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Shift");
    await page.keyboard.type("/M365");
    await page.waitForSelector(PALETTE);
    await page.waitForFunction(sel => [...document.querySelectorAll(sel + " button")].some(el => el.textContent.includes("M365")), {}, PALETTE);
    await page.evaluate(sel => [...document.querySelectorAll(sel + " button")].find(el => el.textContent.includes("M365")).click(), PALETTE);
    await page.waitForSelector('[data-input-token="connector"]');
    const all = (await inputValue(page)).value;
    const allStyles = await styles();
    await page.$eval(CHAT_TEXTAREA, el => el.select());
    await command("Cut");
    assert.deepEqual(await inputValue(page), { value: "", start: 0, end: 0 });
    assert.deepEqual(await styles(), []);
    await command("Paste");
    assert.deepEqual(await inputValue(page), { value: all, start: all.length, end: all.length });
    assert.deepEqual(await styles(), allStyles);

    // 只剪切中间的技能，不吞掉后面的空格，连接器的偏移随之更新。
    const start = all.indexOf("知识库问答");
    await page.$eval(CHAT_TEXTAREA, (el, pos) => el.setSelectionRange(pos, pos + 5), start);
    await command("Cut");
    assert.deepEqual(await inputValue(page), { value: all.replace("知识库问答", ""), start, end: start });
    assert.deepEqual(await styles(), [allStyles[0], allStyles[2]]);
    await command("Paste");
    assert.deepEqual(await inputValue(page), { value: all, start: start + 5, end: start + 5 });
    assert.deepEqual(await styles(), allStyles);

    const partial = (await inputValue(page)).value.slice(2);
    const partialStyles = (await styles()).slice(1);
    await page.$eval(CHAT_TEXTAREA, el => el.setSelectionRange(2, el.value.length));
    await command("Copy");
    await page.$eval(CHAT_TEXTAREA, el => el.select());
    await command("Paste");
    assert.equal((await inputValue(page)).value, partial);
    assert.deepEqual(await styles(), partialStyles);
  }, { ...opts, isolated: true });
});

test("混排消息行高 26px，图标上下留白相等", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.hold();
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "专家", "Notion 专家");
    await page.keyboard.type("是的");
    await openMenuPick(page, "专家", "腾讯会议专家");
    await page.keyboard.type("是");
    await openMenuPick(page, "技能", "会议纪要");
    await page.click('button[aria-label="发送消息"]');
    await page.waitForSelector(".user-message [data-message-token]", { timeout: 5000 });
    const measure = () => page.$eval(".user-message", el => {
      const box = el.getBoundingClientRect();
      const icons = [...el.querySelectorAll("img")].map(img => img.getBoundingClientRect());
      return {
        height: box.height,
        top: Math.round(icons[0].top - box.top),
        bottom: Math.round(box.bottom - icons.at(-1).bottom),
      };
    });
    const assertMeasure = ({ height, top, bottom }, expectedHeight) => {
      assert.ok(Math.abs(height - expectedHeight) < 0.01, `消息高度应为 ${expectedHeight}px，实际为 ${height}px`);
      assert.deepEqual({ top, bottom }, { top: 12, bottom: 12 });
    };
    assertMeasure(await measure(), 42);
    await page.$eval(".user-message", el => { el.style.width = "300px"; });
    assertMeasure(await measure(), 68);
  }, opts);
});

test("发送后消息气泡保留标签图标和颜色，刷新后仍可恢复", async () => {
  await withPage(browser, app, async ({ page }) => {
    await startInRealMode(page);
    // 此用例验证已连接连接器 token 的发送与持久化，不需要实际发起真实授权。
    await page.evaluate(()=>localStorage.setItem("bluecloud.connectors",JSON.stringify({connectedIds:["m365"],enabledIds:["m365"],errorIds:[]})));
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA);
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.type("  ");
    await openMenuPick(page, "技能", "代码助手");
    await page.keyboard.type("代码助手 模拟提示");
    await openMenuPick(page, "专家", "钉钉专家");
    await page.keyboard.type(" /M365");
    await page.waitForSelector(PALETTE);
    await page.waitForFunction(sel => [...document.querySelectorAll(sel + " button")].some(el => el.textContent.includes("M365")), {}, PALETTE);
    await page.evaluate(sel => [...document.querySelectorAll(sel + " button")].find(el => el.textContent.includes("M365")).click(), PALETTE);
    await page.waitForSelector('[data-input-token="connector"]');
    const expected = (await tokenSnapshot(page)).map(({ kind, text, icon, nameColor }) =>
      ({ kind, text, icon, nameColor, width: 18, height: 18 }));
    assert.equal(expected.length, 3);
    const text = (await inputValue(page)).value.trim();
    const checkBubble = async () => {
      await page.waitForSelector(".user-message [data-message-token]", { timeout: 5000 });
      const actual = await page.$$eval(".user-message [data-message-token]", nodes => nodes.map(el => {
        const img = el.querySelector("img");
        return { kind: el.dataset.messageToken, text: el.textContent, icon: img.getAttribute("src"),
          nameColor: getComputedStyle(el).color, width: img.width, height: img.height };
      }));
      assert.deepEqual(actual, expected);
      assert.equal(await page.$eval(".user-message p", el => el.textContent), text);
    };
    await page.keyboard.press("Enter");
    await checkBubble();
    await sleep(500);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA);
    const title = text.slice(0, 20).trim();
    await sleep(500);
    if (!await page.$(".user-message")) assert.ok(await clickSidebarTask(page, title));
    await checkBubble();
  }, { ...opts, isolated: true });
});

test("输入框自动折行和手动换行后 token 贴齐行首，恢复行内时留 4px", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.click(CHAT_TEXTAREA);
    await page.keyboard.type("前文");
    await openMenuPick(page, "技能", "知识库问答");
    const position = width => page.$eval("[data-input-mirror]", (mirror, width) => {
      mirror.style.width = width;
      const token = mirror.querySelector("[data-input-token]").getBoundingClientRect();
      const box = mirror.getBoundingClientRect();
      const text = mirror.querySelector("[data-part-start]").getBoundingClientRect();
      return { left: token.left - box.left, top: token.top - box.top, gap: token.left - text.right };
    }, width);
    // 不同系统的中文回退字体宽度不同。给单个标签留足空间，但放不下前文和标签。
    const wrapWidth = await page.$eval("[data-input-mirror]", async mirror => {
      await document.fonts.ready;
      const token = mirror.querySelector("[data-input-token]").getBoundingClientRect();
      const text = mirror.querySelector("[data-part-start]").getBoundingClientRect();
      return Math.ceil(Math.max(token.width, text.width));
    });
    const wrapped = await position(`${wrapWidth}px`);
    assert.ok(wrapped.top > 0);
    assert.equal(wrapped.left, 0);
    assert.equal((await position("")).gap, 4);
    await page.$eval(CHAT_TEXTAREA, el => el.setSelectionRange(2, 2));
    await page.keyboard.down("Shift");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Shift");
    const nextLine = await position("");
    assert.ok(nextLine.top > 0);
    assert.equal(nextLine.left, 0);
  }, opts);
});

test("空输入框和输入后光标持续闪烁，失焦隐藏", async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
    const waitForCaret = opacity => page.waitForFunction(expected => {
      const caret = document.querySelector("[data-input-caret]");
      return caret && getComputedStyle(caret).opacity === expected;
    }, { timeout: 3000 }, opacity);
    await page.click(CHAT_TEXTAREA);
    await waitForCaret("1");
    await waitForCaret("0");
    await page.keyboard.type("a");
    await waitForCaret("1");
    await waitForCaret("0");
    await waitForCaret("1");
    await page.$eval(CHAT_TEXTAREA, el => el.blur());
    await page.waitForSelector("[data-input-caret]", { hidden: true });
  }, opts);
});

async function textPoint(page, index, offset) {
  return page.$$eval("[data-part-start]", (parts, i, pos) => {
    const range = document.createRange();
    range.setStart(parts[i].firstChild, pos);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  }, index, offset);
}

test("多标签混排：部分拖选、跨行反向拖选、双击全选和替换", async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "深度调研");
    await page.keyboard.type("第三方是的是的但是");
    await openMenuPick(page, "技能", "代码助手");
    await page.keyboard.type("费水电费的幅度大是的发生的但是是的的的的发的发的发的");
    await openMenuPick(page, "专家", "GitHub 专家");
    await page.keyboard.type("地方 的的");
    const { value } = await inputValue(page);
    assert.equal((await tokenSnapshot(page)).length, 3);
    // 用第一段的实际宽度约束输入区，让后面的内容在不同平台上都能自动折行。
    await page.$eval("[data-chat-input-editor]", async editor => {
      await document.fonts.ready;
      const firstToken = editor.querySelector("[data-input-token]").getBoundingClientRect();
      const firstText = editor.querySelector("[data-part-start]").getBoundingClientRect();
      editor.style.width = `${Math.ceil(firstText.right - firstToken.left)}px`;
    });
    const first = await textPoint(page, 0, 2);
    const middle = await textPoint(page, 0, 6);
    const last = await textPoint(page, 2, 4);
    assert.ok(last.y > first.y);
    const drag = async (from, to) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 10 });
      await page.mouse.up();
      await page.waitForSelector("[data-input-selection]");
      const state = await inputValue(page);
      return value.slice(state.start, state.end);
    };
    assert.equal(await drag(first, middle), "三方是的");
    assert.equal(await drag(last, first), value.slice(value.indexOf("三方"), value.lastIndexOf("的的")));
    assert.equal(await page.$("[data-input-caret]"), null);
    await page.mouse.click(middle.x, middle.y, { count: 2 });
    assert.deepEqual(await inputValue(page), { value, start: 0, end: value.length });
    const rows = await page.$$eval("[data-input-selection]", nodes => nodes.map(el => el.offsetTop));
    assert.ok(rows.length >= 2);
    assert.equal(new Set(rows).size, rows.length, "双击全选时每行连续高亮，标签前没有白缝");
    await page.keyboard.type("新");
    assert.equal((await inputValue(page)).value, "新");
    assert.equal((await tokenSnapshot(page)).length, 0);
    await page.keyboard.type("的正文");
    const point = await textPoint(page, 0, 2);
    await page.mouse.click(point.x, point.y, { count: 2 });
    assert.deepEqual(await inputValue(page), { value: "新的正文", start: 0, end: 4 });
  }, opts);
});

test("两步退格和 Delete 整体删除标签，保留周围文字和相邻标签", async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    await checkTwoStepBackspace(page, "知识库问答");
    await openMenuPick(page, "专家", "GitHub 专家");
    await checkTwoStepBackspace(page, "GitHub 专家");
    await page.keyboard.type("前");
    await openMenuPick(page, "技能", "深度调研");
    await openMenuPick(page, "专家", "GitHub 专家");
    await page.keyboard.type("后文");
    await page.keyboard.press("Backspace");
    assert.equal((await inputValue(page)).value, "前深度调研 GitHub 专家 后");
    await page.$eval(CHAT_TEXTAREA, el => el.setSelectionRange(1, 1));
    await page.keyboard.press("Delete");
    assert.deepEqual(await inputValue(page), { value: "前GitHub 专家 后", start: 1, end: 1 });
    assert.equal((await tokenSnapshot(page))[0].kind, "expert");
    await page.$eval(CHAT_TEXTAREA, el => el.setSelectionRange(2, 4));
    await page.keyboard.press("Backspace");
    assert.deepEqual(await inputValue(page), { value: "前后", start: 1, end: 1 });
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
    assert.equal(tokens[0].bgOpacity, "0", "未 hover 时不显示背景");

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
    assert.equal(tokens[0].bgOpacity, "1", "hover 到 token 名称时也显示对应底色背景");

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

test("标签内不能停放光标：点击按左右半区吸附边界，方向键整枚跨过", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await page.click(CHAT_TEXTAREA);
    await openMenuPick(page, "技能", "知识库问答");
    // value 为 "知识库问答 "：token 0-5，右侧含自动空格为 6
    const namePoint = ratio => page.evaluate(ratio => {
      const rect = document.querySelector("[data-token-name]").getBoundingClientRect();
      return { x: rect.left + rect.width * ratio, y: rect.top + rect.height / 2 };
    }, ratio);

    let point = await namePoint(0.75);
    await page.mouse.click(point.x, point.y);
    await sleep(80);
    let state = await inputValue(page);
    assert.deepEqual({ start: state.start, end: state.end }, { start: 6, end: 6 }, "点击标签右半区，光标停在标签右侧（含自动空格后）");

    point = await namePoint(0.25);
    await page.mouse.click(point.x, point.y);
    await sleep(80);
    state = await inputValue(page);
    assert.deepEqual({ start: state.start, end: state.end }, { start: 0, end: 0 }, "点击标签左半区，光标停在标签左侧");

    await page.keyboard.press("ArrowRight");
    state = await inputValue(page);
    assert.deepEqual({ start: state.start, end: state.end }, { start: 6, end: 6 }, "向右方向键整枚跨过标签");
    await page.keyboard.press("ArrowLeft");
    state = await inputValue(page);
    assert.deepEqual({ start: state.start, end: state.end }, { start: 0, end: 0 }, "向左方向键整枚跨过标签");

    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("补");
    state = await inputValue(page);
    assert.equal(state.value, "知识库问答 补", "在标签右侧光标处输入文字，不破坏标签");
    assert.equal((await tokenSnapshot(page)).length, 1, "输入文字后标签仍完整保留");

    // 第一个标签的 hover 背景左扩 2px 不应被滚动容器裁掉
    const clip = await page.evaluate(() => {
      const editor = document.querySelector("[data-chat-input-editor]").getBoundingClientRect();
      const bg = document.querySelector("[data-token-hover-bg]").getBoundingClientRect();
      return { editorLeft: editor.left, bgLeft: bg.left };
    });
    assert.ok(clip.bgLeft >= clip.editorLeft - 0.5, "第一个标签 hover 背景左扩 2px 不被容器裁切");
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
    assert.equal(tokens[0].bgColor, "rgba(245, 34, 45, 0.08)", "红色技能 hover 背景为 Color Base/Red/Soft");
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
