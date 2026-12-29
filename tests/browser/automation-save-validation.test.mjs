// 自动化任务过期校验与状态切换回归：
//   1. 「仅一次」时间已过 → 刚进详情不提示；改名称不触发校验；
//      日期面板里过期日期不可选，改动「当」排期到今天后立即出红字，保存被拦下（面板不关、不写回）；
//      把时间改到未来后红字消失，保存成功，已结束的任务按新排期切回「已启用」。
//   2. 因「结束时间 = 指定时间」到了而结束的任务 → 刚进详情不提示；
//      只改名称不触发校验、保存后保持已结束；改动「当」周期会连带校验结束时间（旧的结束时间过期立即出红字、保存被拦下）；
//      改动结束时刻到已过后立即出红字、保存被拦下；
//      改掉结束时间（永不）保存后状态切回「已启用」。
//   3. 「仅一次」默认时间：当前时间 + 60 秒向上取整到分钟；已结束任务从其他周期切回「仅一次」也套用。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, cloudTestToken, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const openTaskDetail = (page, title) => page.evaluate(needle => {
  const card = [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')]
    .find(node => (node.textContent || "").includes(needle));
  if (!card) return false;
  card.click();
  return true;
}, title);

const clickAsideButton = (page, label) => page.evaluate(needle => {
  const button = [...document.querySelectorAll("aside button")]
    .find(node => (node.textContent || "").trim() === needle);
  if (!button) return false;
  button.click();
  return true;
}, label);

const setTaskName = (page, value) => page.evaluate(next => {
  const input = document.querySelector('aside input[aria-label="自动化任务名称"]');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, next);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}, value);

const cardTitles = page => page.evaluate(() =>
  [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')]
    .map(node => (node.textContent || "").trim()));

const expiredHintCount = page => page.evaluate(() =>
  [...document.querySelectorAll("aside span")]
    .filter(item => item.children.length === 0 && (item.textContent || "").trim() === "时间已过，请选择一个未来的时间").length);

// 日期面板打开在已选月份。临近月底时，未来日期可能已经到了下个月/下一年；
// 使用面板真实翻月按钮移动到目标月份，不改变日期及过期校验断言。
const navigateScheduleMonth = async (page, target) => {
  const match = /^(\d{4})年(\d{1,2})月\d{1,2}日$/.exec(target);
  assert.ok(match, `日期格式异常：${target}`);
  const targetMonth = Number(match[1]) * 12 + Number(match[2]);
  for (let i = 0; i < 24; i++) {
    const label = await page.evaluate(() => [...document.querySelectorAll("button[aria-label]")].map(
      node => node.getAttribute("aria-label")).find(value => /^\d{4}年\d{1,2}月\d{1,2}日$/.test(value || "")));
    const current = /^(\d{4})年(\d{1,2})月/.exec(label || "");
    assert.ok(current, "日期选择面板应该显示真实的年月日");
    const delta = targetMonth - (Number(current[1]) * 12 + Number(current[2]));
    if (!delta) return;
    await page.click(`button[aria-label="${delta > 0 ? "下个月" : "上个月"}"]`);
    await page.waitForFunction(previous => !document.querySelector(`button[aria-label="${previous}"]`), {}, label);
  }
  assert.fail(`无法通过日历按钮定位目标日期 ${target}`);
};

// 打开「当」里的月日 chip 日期面板并选中某一天（真实鼠标点击，贴近用户操作）
const pickScheduleDay = async (page, target) => {
  const point = await page.evaluate(() => {
    const chip = [...document.querySelectorAll("aside button")]
      .find(node => /^(?:\d{4}年)?\d{1,2}月\d{1,2}号$/.test((node.textContent || "").trim()));
    if (!chip) return null;
    const rect = chip.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  assert.ok(point, "应能找到排期日期 chip");
  await page.mouse.click(point.x, point.y);
  await sleep(500);
  await navigateScheduleMonth(page, target);
  const picked = await page.evaluate(label => {
    const button = document.querySelector(`button[aria-label="${label}"]`);
    if (!button) return false;
    button.click();
    return true;
  }, target);
  if (!picked) {
    const labels = await page.evaluate(() => [...document.querySelectorAll("button[aria-label]")]
      .map(button => button.getAttribute("aria-label")).filter(label => /月\d+日/.test(label || "")));
    throw new Error(`找不到目标日期 ${target}；面板里可用的日期：${labels.join("、")}`);
  }
  await sleep(300);
};

// 切换「当」的周期 chip：点开当前 chip → 在菜单里选目标周期
const pickCycle = async (page, from, to) => {
  const opened = await page.evaluate(current => {
    const chip = [...document.querySelectorAll("aside button")]
      .find(node => (node.textContent || "").trim() === current);
    if (!chip) return false;
    chip.click();
    return true;
  }, from);
  assert.equal(opened, true, `应能找到周期 chip「${from}」`);
  await sleep(300);
  const clicked = await page.evaluate(target => {
    const item = [...document.querySelectorAll("[data-operation-menu] button")]
      .find(node => (node.textContent || "").trim() === target);
    if (!item) return false;
    item.click();
    return true;
  }, to);
  assert.equal(clicked, true, `应能在周期菜单选择「${to}」`);
  await sleep(300);
};

// 注意：同文件里各用例共用同源 localStorage，改动会留到后面的用例；
// 「仅一次默认时间」只校验草稿不保存，放在最前面，避免影响后面用例的种子数据。
test("仅一次默认时间：切回「仅一次」取当前时间 + 60 秒向上取整（含已结束任务切走再切回）", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.ok(await clickText(page, "已结束"), "应能切到「已结束」分组");
    await waitForText(page, "月度经营简报", 8000);

    assert.ok(await openTaskDetail(page, "月度经营简报"), "应能打开月度经营简报详情");
    await waitForText(page, "高级设置", 8000);
    await sleep(300);

    // 打开详情时先回显任务原排期，不自动改默认
    const initialChips = await page.evaluate(() => [...document.querySelectorAll("aside button")]
      .map(node => (node.textContent || "").trim()));
    assert.ok(initialChips.includes("12月10号") && initialChips.includes("10:00"), "仅一次回显原排期 12月10号 10:00");

    // 仅一次 → 每天 → 仅一次
    await pickCycle(page, "仅一次", "每天");
    const beforeSwitch = Date.now();
    await pickCycle(page, "每天", "仅一次");
    const afterSwitch = Date.now();
    await sleep(200);

    const chips = await page.evaluate(() => {
      const texts = [...document.querySelectorAll("aside button")].map(node => (node.textContent || "").trim());
      return {
        day: texts.find(text => /^\d{1,2}月\d{1,2}号$/.test(text)) || null,
        time: texts.find(text => /^\d{2}:\d{2}$/.test(text)) || null,
      };
    });
    assert.ok(chips.day && chips.time, "切回仅一次后应展示新的月日与时间");
    assert.notEqual(chips.day, "12月10号", "旧排期被默认规则替换");
    const dayMatch = /^(\d{1,2})月(\d{1,2})号$/.exec(chips.day);
    const [hour, minute] = chips.time.split(":").map(Number);
    const when = new Date(new Date().getFullYear(), Number(dayMatch[1]) - 1, Number(dayMatch[2]), hour, minute, 0, 0);
    const diff = when.getTime() - beforeSwitch;
    assert.ok(diff >= 59_000, `默认时间至少在当前 +60 秒向上取整之后（实际 +${diff}ms）`);
    assert.ok(diff <= afterSwitch - beforeSwitch + 121_000, `默认时间应为当前 +60 秒向上取整到分钟（实际 +${diff}ms）`);
    assert.equal(await expiredHintCount(page), 0, "默认时间在未来，不出现过期红字");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("仅一次过期：改排期即校验出红字 + 保存拦下；改成未来时间保存后切回已启用", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.ok(await clickText(page, "已结束"), "应能切到「已结束」分组");
    await waitForText(page, "月度经营简报", 8000);

    assert.ok(await openTaskDetail(page, "月度经营简报"), "应能打开月度经营简报详情");
    await waitForText(page, "高级设置", 8000);
    await sleep(400);
    assert.equal(await expiredHintCount(page), 0, "刚进详情只是查看，不展示过期红字");

    // 改名称不触发排期校验
    assert.ok(await setTaskName(page, "月度经营简报·新"), "应能改名");
    await sleep(200);
    assert.equal(await expiredHintCount(page), 0, "改名称不校验排期字段");

    // 打开排期日期选择：过期日期（昨天）不可选、置灰；今天可选
    const now = new Date();
    const todayLabel = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;
    const point = await page.evaluate(() => {
      const chip = [...document.querySelectorAll("aside button")]
        .find(node => /^\d{1,2}月\d{1,2}号$/.test((node.textContent || "").trim()));
      if (!chip) return null;
      const rect = chip.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    assert.ok(point, "应能找到排期日期 chip");
    await page.mouse.click(point.x, point.y);
    await sleep(400);

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const yesterdayLabel = `${yesterday.getFullYear()}年${yesterday.getMonth() + 1}月${yesterday.getDate()}日`;
    const pastState = await page.evaluate(label => {
      const button = document.querySelector(`button[aria-label="${label}"]`);
      if (!button) return null;
      const text = button.querySelector("span");
      return { disabled: button.disabled, color: text ? getComputedStyle(text).color.replace(/\s/g, "") : null };
    }, yesterdayLabel);
    assert.equal(pastState?.disabled, true, "过期日期不可选（按钮 disabled）");
    assert.equal(pastState?.color, "rgba(24,24,24,0.26)", "过期日期置灰");
    const todayDisabled = await page.evaluate(label => {
      const button = document.querySelector(`button[aria-label="${label}"]`);
      return button ? button.disabled : null;
    }, todayLabel);
    assert.equal(todayDisabled, false, "今天仍可选");

    // 改「当」日期到今天，并把时刻改到 00:00（今天 00:00 在任何时区、任何时刻都已是过去）
    // 不能假设「今天 10:00 已过」：CI 跑在 UTC 凌晨时 10:00 还在未来，红字不会出现
    const pickedToday = await page.evaluate(label => {
      const button = document.querySelector(`button[aria-label="${label}"]`);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }, todayLabel);
    assert.equal(pickedToday, true, "应能选中今天");
    await sleep(300);

    const openedTime = await page.evaluate(() => {
      const button = [...document.querySelectorAll("aside button")]
        .find(node => /^\d{2}:\d{2}$/.test((node.textContent || "").trim()) && !node.className.includes("border"));
      if (!button) return false;
      button.click();
      return true;
    });
    assert.equal(openedTime, true, "应能打开排期时间选择");
    await sleep(300);
    const pickedHour = await page.evaluate(() => {
      // 时列在前、分列在后；选 00 时（分已是 00）→ 00:00
      const item = [...document.querySelectorAll("[data-operation-menu] button")]
        .find(node => (node.textContent || "").trim() === "00");
      if (!item) return false;
      item.click();
      return true;
    });
    assert.equal(pickedHour, true, "应能在时间面板选中 00 时");
    await sleep(200);
    // 点空白处收起时间面板（派发 pointerdown，触发 useDismissOnOutside）
    await page.evaluate(() => {
      document.querySelector("aside")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await sleep(300);
    assert.equal(await expiredHintCount(page), 1, "改动排期后立即展示过期红字（无需点保存）");

    const errorStyle = await page.evaluate(() => {
      const node = [...document.querySelectorAll("aside span")]
        .find(item => item.children.length === 0 && (item.textContent || "").trim() === "时间已过，请选择一个未来的时间");
      if (!node) return null;
      const style = getComputedStyle(node);
      return { color: style.color.replace(/\s/g, ""), fontSize: style.fontSize };
    });
    assert.equal(errorStyle?.color, "rgb(252,89,38)", "提示色是设计稿的 #FC5926");
    assert.equal(errorStyle?.fontSize, "12px", "提示字号 12");

    // 保存按钮仍可点（不置灰），但点保存会被过期校验拦下
    const saveState = await page.evaluate(() => {
      const button = [...document.querySelectorAll("aside button")]
        .find(node => (node.textContent || "").trim() === "保存");
      return button ? { disabled: button.disabled } : null;
    });
    assert.equal(saveState?.disabled, false, "保存按钮可点（只出红字不置灰）");
    assert.ok(await clickAsideButton(page, "保存"), "应能点击保存");
    await sleep(400);
    assert.ok(await page.evaluate(() => !!document.querySelector("aside")), "过期时点保存被拦下，详情栏不关闭");
    assert.ok((await cardTitles(page)).some(text => text.includes("月度经营简报") && !text.includes("月度经营简报·新")), "列表标题还没被改掉");

    // 把仅一次的日期改到未来：红字消失，再点保存成功，状态切回已启用
    const futureDay = new Date();
    futureDay.setDate(futureDay.getDate() + 3);
    const futureLabel = `${futureDay.getFullYear()}年${futureDay.getMonth() + 1}月${futureDay.getDate()}日`;
    await pickScheduleDay(page, futureLabel);
    assert.equal(await expiredHintCount(page), 0, "改成未来时间后红字消失");

    assert.ok(await clickAsideButton(page, "保存"), "应能点保存");
    await waitForText(page, "已启用", 8000);
    await sleep(600);
    assert.ok(await clickText(page, "已启用"), "应能切到「已启用」分组");
    await waitForText(page, "月度经营简报·新", 8000);
    // 保存后重新打开，日历必须直接定位到真实保存的年份和已选日期。
    assert.ok(await openTaskDetail(page, "月度经营简报·新"));
    await waitForText(page, "高级设置", 8000);
    const chipLabel = `${futureDay.getFullYear() !== now.getFullYear() ? `${futureDay.getFullYear()}年` : ""}${futureDay.getMonth()+1}月${futureDay.getDate()}号`;
    assert.ok(await clickAsideButton(page, chipLabel), "重新打开时应回显已保存的日期");
    await page.waitForSelector(`button[aria-label="${futureLabel}"]`);
    assert.ok(await page.$eval(`button[aria-label="${futureLabel}"] span`, n => n.classList.contains("bg-[#1e63f5]")), "实际保存的年月日仍是选中态");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("指定时间过期：改名字不校验；改结束日期立即出红字并拦保存；改永不保存后切回已启用", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.ok(await clickText(page, "已结束"), "应能切到「已结束」分组");
    await waitForText(page, "销售线索周报", 8000);

    assert.ok(await openTaskDetail(page, "销售线索周报"), "应能打开销售线索周报详情");
    await waitForText(page, "高级设置", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await sleep(400);

    // 结束时间回显：指定时间 + 2026/12/08 + 09:00
    const endState = await page.evaluate(() => {
      const aside = document.querySelector("aside");
      if (!aside) return null;
      const selected = aside.querySelector('[role="radio"][aria-checked="true"]');
      return {
        selectedMode: (selected?.textContent || "").trim(),
        hasDate: (aside.textContent || "").includes("2026/12/08"),
      };
    });
    assert.equal(endState?.selectedMode, "指定时间", "结束时间应回显为「指定时间」");
    assert.equal(endState?.hasDate, true, "结束日期应回显 2026/12/08");
    assert.equal(await expiredHintCount(page), 0, "刚进详情只是查看，不展示过期红字");

    // 只改名称：不触发结束时间校验，保存成功且仍保持已结束
    assert.ok(await setTaskName(page, "销售线索周报·改"), "应能改名");
    await sleep(200);
    assert.equal(await expiredHintCount(page), 0, "改名称不校验结束时间字段");
    assert.ok(await clickAsideButton(page, "保存"), "应能点保存");
    await sleep(700);
    await waitForText(page, "销售线索周报·改", 8000);
    assert.equal(await page.evaluate(() => !!document.querySelector("aside")), false, "只改名称保存后详情栏收起");
    assert.ok((await cardTitles(page)).some(text => text.includes("销售线索周报·改")), "仍留在已结束分组，名称已更新");

    // 再次打开，改结束时刻到过去的 00:00 → 立即出红字
    assert.ok(await openTaskDetail(page, "销售线索周报·改"), "应能再次打开详情");
    await waitForText(page, "高级设置", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await sleep(400);
    assert.equal(await expiredHintCount(page), 0, "再次进来仍不主动提示");

    // 只改「当」的周期（每周 → 每天）：不碰结束时间字段，也要连带校验结束时间 → 旧结束时间已过立即出红字
    await pickCycle(page, "每周", "每天");
    assert.equal(await expiredHintCount(page), 1, "改了「当」也要校验结束时间：结束时间已过立即出红字");
    assert.ok(await clickAsideButton(page, "保存"), "应能点保存");
    await sleep(400);
    assert.ok(await page.evaluate(() => !!document.querySelector("aside")), "结束时间过期时点保存被拦下，详情栏不关闭");
    assert.ok((await page.evaluate(() => [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')]
      .map(node => (node.textContent || "").trim()))).some(text => text.includes("销售线索周报·改")), "任务尚未写回");

    // 改结束时刻到 00:00（日期仍是已过的 2026/12/08）→ 立即出红字
    const openedTime = await page.evaluate(() => {
      const button = [...document.querySelectorAll("aside button")]
        .find(node => (node.textContent || "").trim() === "09:00" && node.className.includes("border"));
      if (!button) return false;
      button.click();
      return true;
    });
    assert.equal(openedTime, true, "应能打开结束时间选择");
    await sleep(300);
    const pickedHour = await page.evaluate(() => {
      const item = [...document.querySelectorAll("[data-operation-menu] button")]
        .find(node => (node.textContent || "").trim() === "00");
      if (!item) return false;
      item.click();
      return true;
    });
    assert.equal(pickedHour, true, "应能在时间面板选中 00 时");
    await sleep(300);
    assert.equal(await expiredHintCount(page), 1, "改结束时间后立即展示过期红字（无需点保存）");

    // 点保存被拦下
    assert.ok(await clickAsideButton(page, "保存"), "应能点保存");
    await sleep(400);
    assert.ok(await page.evaluate(() => !!document.querySelector("aside")), "过期时点保存被拦下，详情栏不关闭");

    // 结束时间改成「永不」：红字消失，保存成功并切回已启用
    const pickedNever = await page.evaluate(() => {
      const radio = [...document.querySelectorAll("aside [role='radio']")]
        .find(node => (node.textContent || "").trim() === "永不");
      if (!radio) return false;
      radio.click();
      return true;
    });
    assert.equal(pickedNever, true, "应能选中「永不」");
    await sleep(300);
    assert.equal(await expiredHintCount(page), 0, "改成永不过期后红字消失");
    assert.ok(await clickAsideButton(page, "保存"), "应能点保存");
    await sleep(700);

    assert.ok(await clickText(page, "已启用"), "应能切到「已启用」分组");
    await waitForText(page, "销售线索周报·改", 8000);
    assert.ok(await clickText(page, "已结束"), "应能切回「已结束」分组");
    await sleep(400);
    const endedTitles = await cardTitles(page);
    assert.equal(endedTitles.some(text => text.includes("销售线索周报·改")), false, "改结束时间保存后已不在已结束分组");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

// 新建弹窗的过期校验：进弹窗只回显默认（未来）时间不报错；改到已过时间立即出红字并拦创建；
// 改成未来日期后红字消失、可正常创建。使用真实鼠标点击日期 chip，与用户操作一致。
test("新建任务：仅一次时间过期实时校验并拦创建；改成未来后可创建", { timeout: 90000 }, async () => {
  const dialogHintCount = page => page.evaluate(() =>
    [...document.querySelectorAll('[role="dialog"] span')]
      .filter(item => item.children.length === 0 && (item.textContent || "").trim() === "时间已过，请选择一个未来的时间").length);

  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(node => node.getAttribute("aria-label") === "新建");
      if (!button) return false;
      button.click();
      return true;
    }), "应能打开新建自动化任务弹窗");
    await waitForText(page, "新建自动化任务", 8000);

    // 切到「仅一次」：默认当前 +60 秒（未来），不提示
    assert.ok(await page.evaluate(() => {
      const chip = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => (node.textContent || "").trim() === "每天");
      if (!chip) return false;
      chip.click();
      return true;
    }), "应能找到周期 chip");
    await sleep(300);
    assert.ok(await page.evaluate(() => {
      const item = [...document.querySelectorAll("[data-operation-menu] button")]
        .find(node => (node.textContent || "").trim() === "仅一次");
      if (!item) return false;
      item.click();
      return true;
    }), "应能切换到「仅一次」");
    await sleep(300);
    assert.equal(await dialogHintCount(page), 0, "默认时间在未来，不出现过期红字");

    // 改时刻到 00:00：今天 00:00 任何时刻都已过去 → 立即出红字
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => /^\d{2}:\d{2}$/.test((node.textContent || "").trim()) && !node.className.includes("border"));
      if (!button) return false;
      button.click();
      return true;
    }), "应能打开排期时间选择");
    await sleep(300);
    assert.ok(await page.evaluate(() => {
      const item = [...document.querySelectorAll("[data-operation-menu] button")]
        .find(node => (node.textContent || "").trim() === "00");
      if (!item) return false;
      item.click();
      return true;
    }), "应能选中 00 时");
    await sleep(200);
    await page.evaluate(() => {
      document.querySelector('[role="dialog"]')?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await sleep(300);
    assert.equal(await dialogHintCount(page), 1, "改到已过时间后立即出红字（无需点创建）");

    // 填指令后点创建：校验拦下，弹窗不关
    assert.ok(await page.evaluate(() => {
      const textarea = document.querySelector('[role="dialog"] textarea');
      if (!textarea) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      setter.call(textarea, "时间校验回归");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }), "应能填写指令");
    await sleep(200);
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => (node.textContent || "").trim() === "创建");
      if (!button) return false;
      button.click();
      return true;
    }), "应能点击创建");
    await sleep(500);
    assert.ok(await page.evaluate(() => !!document.querySelector('[role="dialog"]')), "过期时点创建被拦下，弹窗不关闭");
    assert.equal(await dialogHintCount(page), 1, "被拦下后红字仍在");

    // 把日期改到未来：红字消失，创建成功
    const future = new Date();
    future.setDate(future.getDate() + 3);
    const futureLabel = `${future.getFullYear()}年${future.getMonth() + 1}月${future.getDate()}日`;
    const point = await page.evaluate(() => {
      const chip = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => /^\d{1,2}月\d{1,2}号$/.test((node.textContent || "").trim()));
      if (!chip) return null;
      const rect = chip.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    assert.ok(point, "应能找到排期日期 chip");
    await page.mouse.click(point.x, point.y);
    await sleep(400);
    await navigateScheduleMonth(page, futureLabel);
    assert.ok(await page.evaluate(label => {
      const button = document.querySelector(`button[aria-label="${label}"]`);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }, futureLabel), `应能选中未来日期 ${futureLabel}`);
    await sleep(300);
    assert.equal(await dialogHintCount(page), 0, "改成未来时间后红字消失");

    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => (node.textContent || "").trim() === "创建");
      if (!button) return false;
      button.click();
      return true;
    }), "应能再次点击创建");
    await sleep(700);
    assert.equal(await page.evaluate(() => !!document.querySelector('[role="dialog"]')), false, "时间有效时创建成功，弹窗关闭");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

// 「重复 N 次后结束」的运行进度与次数下限：
//   1. 已跑 2 次的预置任务详情显示 2/10，最小次数 = 3（手动输入更小自动回到 3、减号不能继续减）；
//   2. 从「永不」切到「重复」时旧执行不计数，保存后再打开显示 0/10；
//   3. 新建弹窗里选「重复」显示 0/N，创建后任务详情仍显示 0/N。
test("重复次数进度：2/10 与下限 3；从永不切到重复后 0/10", { timeout: 90000 }, async () => {
  const scopeText = (page, scope) => page.evaluate(selector => (document.querySelector(selector)?.textContent || ""), scope);
  const clickRadio = (page, scope, label) => page.evaluate(({ selector, needle }) => {
    const radio = [...document.querySelectorAll(`${selector} [role="radio"]`)]
      .find(node => (node.textContent || "").trim() === needle);
    if (!radio) return false;
    radio.click();
    return true;
  }, { selector: scope, needle: label });
  const repeatInputValue = page => page.evaluate(() => {
    const input = document.querySelector('aside input[inputmode="numeric"]');
    return input ? input.value : null;
  });
  const setRepeatInput = (page, value) => page.evaluate(next => {
    const input = document.querySelector('aside input[inputmode="numeric"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, next);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, value);

  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);

    // 预置任务：重复 10 次后结束，已成功执行 2 次（失败那条也算一次）
    assert.ok(await openTaskDetail(page, "客服知识库巡检"), "应能打开客服知识库巡检详情");
    await waitForText(page, "高级设置", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await sleep(400);
    assert.ok((await scopeText(page, "aside")).includes("2/10"), "详情应显示运行进度 2/10");
    assert.equal(await repeatInputValue(page), "10", "次数输入回显 10");

    // 下限 = 运行次数 + 1 = 3：手动填 2 / 1 都回到 3，到 3 后减号不能再往下
    assert.ok(await setRepeatInput(page, "2"), "应能编辑次数");
    await sleep(200);
    assert.equal(await repeatInputValue(page), "3", "填 2 自动回到下限 3");
    assert.ok(await setRepeatInput(page, "1"), "应能再次编辑次数");
    await sleep(200);
    assert.equal(await repeatInputValue(page), "3", "填 1 自动回到下限 3");
    const decreaseDisabled = await page.evaluate(() => {
      const button = [...document.querySelectorAll('aside button[aria-label="减少"]')][0];
      return button ? button.disabled : null;
    });
    assert.equal(decreaseDisabled, true, "已经到下限，减号应禁用");
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll('aside button')].find(node => node.getAttribute("aria-label") === "关闭详情");
      if (!button) return false;
      button.click();
      return true;
    }), "应能关闭详情且不保存改动");

    // 从「永不」切到「重复」：之前跑过的次数不计，显示 0/10；保存再打开仍是 0/10
    assert.ok(await openTaskDetail(page, "每日早报"), "应能打开每日早报详情");
    await waitForText(page, "高级设置", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await sleep(400);
    assert.ok(await clickRadio(page, "aside", "重复"), "应能切换结束方式为「重复」");
    await sleep(300);
    assert.ok((await scopeText(page, "aside")).includes("0/10"), "切到重复后旧执行不计数，显示 0/10");
    assert.ok(await clickAsideButton(page, "保存"), "应能保存");
    await sleep(700);
    assert.ok(await openTaskDetail(page, "每日早报"), "应能再次打开详情");
    await waitForText(page, "高级设置", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await sleep(400);
    assert.ok((await scopeText(page, "aside")).includes("0/10"), "保存后再打开仍显示 0/10");
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll('aside button')].find(node => node.getAttribute("aria-label") === "关闭详情");
      if (!button) return false;
      button.click();
      return true;
    }), "应能关闭详情");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("新建弹窗选「重复」不显示进度，创建后的任务详情显示 0/10", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(node => node.getAttribute("aria-label") === "新建");
      if (!button) return false;
      button.click();
      return true;
    }), "应能打开新建弹窗");
    await waitForText(page, "新建自动化任务", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await sleep(300);
    const clicked = await page.evaluate(() => {
      const radio = [...document.querySelectorAll('[role="dialog"] [role="radio"]')]
        .find(node => (node.textContent || "").trim() === "重复");
      if (!radio) return false;
      radio.click();
      return true;
    });
    assert.equal(clicked, true, "应能在新建弹窗选「重复」");
    await sleep(300);
    const dialogText = await page.evaluate(() => document.querySelector('[role="dialog"]')?.textContent || "");
    assert.equal(dialogText.includes("0/10"), false, "新建弹窗里选重复不显示 0/10 进度");

    assert.ok(await page.evaluate(() => {
      const textarea = document.querySelector('[role="dialog"] textarea');
      if (!textarea) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      setter.call(textarea, "检查帮助中心失效链接");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }), "应能填写指令");
    await sleep(200);
    assert.ok(await page.evaluate(() => {
      const button = [...document.querySelectorAll('[role="dialog"] button')]
        .find(node => (node.textContent || "").trim() === "创建");
      if (!button) return false;
      button.click();
      return true;
    }), "应能点创建");
    await sleep(1200);

    assert.ok(await clickText(page, "自动化任务"), "应能回到自动化任务页");
    await waitForText(page, "客服知识库巡检", 8000);
    assert.ok(await openTaskDetail(page, "帮助中心"), "新建任务应出现在列表并可打开详情");
    await waitForText(page, "高级设置", 8000);
    assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
    await sleep(400);
    const detailText = await page.evaluate(() => document.querySelector("aside")?.textContent || "");
    assert.ok(detailText.includes("0/10"), "创建时选重复的任务，详情显示 0/10");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("Google 单次任务年界编辑保存后重载仍选中真实年份", { timeout: 90000 }, async () => {
  const owner="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  await withPage(browser, app, async ({page,mock,errors}) => {
    const startYear = new Date().getFullYear() + 1;
    const title="跨年排期云端验证";
    const task={id:"once-cross-year",title,prompt:title,cycle:"仅一次",description:"未来单次任务",status:"已启用",icon:"clock",
      schedule:{cycle:"仅一次",onceYear:startYear,yearMonth:12,yearDay:"31号",time:"09:00",weekdays:[],monthDays:[],customInterval:1,customUnit:"天",customMonthDays:[]},records:[]};
    mock.automationRows.set(owner,{revision:1,tasks:[task]});
    mock.cloudRows.set(owner,{revision:1,conversations:[]});
    await page.evaluate(({owner,token})=>{
      localStorage.clear();
      localStorage.setItem("wb:login-session","google:"+owner);
      localStorage.setItem("wb:demo-mode","off");
      localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
    },{owner,token:cloudTestToken(owner)});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000});
    assert.ok(await clickText(page,"自动化任务"));
    await waitForText(page,title);
    assert.ok(await openTaskDetail(page,title));
    await waitForText(page,"高级设置");
    const target=`${startYear+1}年1月1日`;
    await pickScheduleDay(page,target);
    assert.equal(await expiredHintCount(page),0);
    assert.ok(await clickAsideButton(page,"保存"));
    for(let i=0;i<50 && mock.automationRows.get(owner)?.tasks[0]?.schedule.onceYear!==startYear+1;i++) await sleep(100);
    assert.deepEqual(mock.automationRows.get(owner)?.tasks[0]?.schedule,{...task.schedule,onceYear:startYear+1,yearMonth:1,yearDay:"1号"});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000});
    assert.ok(await clickText(page,"自动化任务"));
    await waitForText(page,title);
    assert.ok(await openTaskDetail(page,title));
    await waitForText(page,"高级设置");
    assert.ok(await clickAsideButton(page,`${startYear+1}年1月1号`));
    await page.waitForSelector(`button[aria-label="${target}"]`);
    assert.ok(await page.$eval(`button[aria-label="${target}"] span`,n=>n.classList.contains("bg-[#1e63f5]")));
    assert.equal(mock.calls.length,0,"编辑时间无需模型请求");
    assert.deepEqual(errors,[]);
  }, {isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});
