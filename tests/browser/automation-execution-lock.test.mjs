// 自动化任务「执行方式」只读回归：
//   任务触发过（有真实执行记录）→ 详情栏「每次执行都新建任务」复选框只读（勾着的不能取消、
//   没勾的不能改成每次新建）；没跑过的任务仍可切换。
//   「运行于」显示的是具体任务名（创建本任务的那条会话），不再停在「新建一个任务」。
//   勾了「每次执行都新建任务」的种子任务（每日客服反馈汇总）落点走「项目」，复选框勾上且灰掉。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

/** 点开某条自动化任务的详情栏（卡片本体是 div[role=button]）。 */
const openTaskDetail = (page, title) => page.evaluate(needle => {
  const card = [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')]
    .find(node => (node.textContent || "").includes(needle));
  if (!card) return false;
  card.click();
  return true;
}, title);

/** 执行方式复选框的当前状态：是否勾选、是否只读。 */
const checkBox = page => page.evaluate(() => {
  const box = [...document.querySelectorAll('[role="checkbox"]')]
    .find(node => (node.textContent || "").includes("每次执行都新建任务"));
  if (!box) return null;
  return {
    checked: box.getAttribute("aria-checked") === "true",
    disabled: box.disabled === true || box.getAttribute("aria-disabled") === "true",
    cursor: getComputedStyle(box).cursor,
  };
});

/** 详情栏里某个字段（运行于 / 项目）当前展示的值。 */
const fieldValue = (page, label) => page.evaluate(needle => {
  const node = [...document.querySelectorAll("aside span")]
    .find(item => item.children.length === 0 && (item.textContent || "").trim() === needle);
  return node?.parentElement?.querySelector("button")?.textContent?.trim() ?? null;
}, label);

/** 只读时复选框文字颜色（按设计稿：禁用态整行变灰 rgba(24,24,24,0.26)）。返回值归一化掉空格。 */
const checkBoxTextColor = page => page.evaluate(() => {
  const box = [...document.querySelectorAll('[role="checkbox"]')]
    .find(node => (node.textContent || "").includes("每次执行都新建任务"));
  return box ? getComputedStyle(box).color.replace(/\s/g, "") : null;
});

/** 只读时复选框图标用的是设计稿的禁用态图标（automation-checkbox-disabled-off.svg）。 */
const checkBoxIcon = page => page.evaluate(() => {
  const box = [...document.querySelectorAll('[role="checkbox"]')]
    .find(node => (node.textContent || "").includes("每次执行都新建任务"));
  const img = box?.querySelector("img");
  if (img) return img.getAttribute("src");
  const rect = box?.querySelector("svg rect");
  return rect ? rect.getAttribute("fill") : null;
});

/** 点开「运行于」下拉，返回菜单项文本列表和菜单里的分隔线条数。 */
const openRunInMenu = async (page, label) => {
  const opened = await page.evaluate(needle => {
    const node = [...document.querySelectorAll("aside span")]
      .find(item => item.children.length === 0 && (item.textContent || "").trim() === needle);
    const button = node?.parentElement?.querySelector("button");
    if (!button) return false;
    button.click();
    return true;
  }, label);
  assert.ok(opened, `应能点开「${label}」下拉`);
  await sleep(250);
  return page.evaluate(() => {
    const menu = document.querySelector('[role="menu"]');
    if (!menu) return null;
    return {
      items: [...menu.querySelectorAll('[role="menuitemradio"]')].map(item => (item.textContent || "").trim()),
      dividers: menu.querySelectorAll("div.h-px").length,
    };
  });
};

// 详情栏是草稿态编辑，换任务时高级设置保持展开：按 aria-expanded 判断，不按有没有复选框判断
// （「仅一次」的任务高级设置里不渲染执行方式复选框，不能拿它当展开标志）
const expandAdvanced = async page => {
  const expanded = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("aside button")]
      .find(item => (item.textContent || "").trim() === "高级设置");
    return btn?.getAttribute("aria-expanded") === "true";
  });
  if (expanded) return;
  assert.ok(await clickText(page, "高级设置"), "应能展开高级设置");
  await sleep(300);
  await waitForText(page, "时区", 8000);
};

test("执行方式：触发过的任务只读、没跑过的仍可切换，运行于显示具体任务", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每日早报", 8000);

    // 每日早报：跑过 4 轮 → 复选框没勾但只读，运行于 = 创建本任务的那条任务
    assert.ok(await openTaskDetail(page, "每日早报"), "应能打开「每日早报」详情");
    await waitForText(page, "高级设置", 8000);
    await expandAdvanced(page);
    const morning = await checkBox(page);
    assert.ok(morning, "详情栏应渲染「每次执行都新建任务」复选框");
    assert.equal(morning.checked, false, "每日早报没勾「每次执行都新建任务」");
    assert.equal(morning.disabled, true, "跑过的任务复选框应只读");
    assert.equal(morning.cursor, "not-allowed", "只读时鼠标应为 not-allowed");
    assert.equal(await fieldValue(page, "运行于"), "每日早报", "「运行于」应显示具体任务，而不是「新建一个任务」");
    // 按设计稿：只读时整行进禁用态 —— 文字也是灰的（rgba(24,24,24,0.26)），方框换成禁用态图标
    assert.equal((await checkBoxTextColor(page))?.replace(/\s/g, ""), "rgba(24,24,24,0.26)", "只读时复选框文字应是设计稿的禁用灰");
    assert.equal(await checkBoxIcon(page), "/assets/automation-checkbox-disabled-off.svg", "只读且未勾选时用设计稿的禁用态方框");

    // 跑过的任务落点已定：下拉里不再给「新建一个任务」，也没有它下面那条分隔线
    const morningMenu = await openRunInMenu(page, "运行于");
    assert.ok(morningMenu, "应渲染「运行于」菜单");
    assert.ok(!morningMenu.items.includes("新建一个任务"), "触发过的任务不应再出现「新建一个任务」");
    assert.equal(morningMenu.dividers, 0, "「新建一个任务」去掉后不应留下分隔线");
    assert.ok(morningMenu.items.length > 0, "菜单里仍应有可切换的任务");
    // 再点一次按钮收起菜单，避免影响后续字段断言
    await page.evaluate(needle => {
      const node = [...document.querySelectorAll("aside span")]
        .find(item => item.children.length === 0 && (item.textContent || "").trim() === needle);
      node?.parentElement?.querySelector("button")?.click();
    }, "运行于");
    await sleep(250);

    // 只读状态下点不动：状态不会翻转
    await page.evaluate(() => {
      [...document.querySelectorAll('[role="checkbox"]')]
        .find(node => (node.textContent || "").includes("每次执行都新建任务"))?.click();
    });
    await sleep(200);
    assert.equal((await checkBox(page)).checked, false, "只读状态下点击不应改变勾选状态");

    // 每日客服反馈汇总：勾了「每次执行都新建任务」且跑过 2 轮 → 勾上 + 只读，落点走「项目」
    assert.ok(await openTaskDetail(page, "每日客服反馈汇总"), "应能打开「每日客服反馈汇总」详情");
    await sleep(400);
    await expandAdvanced(page);
    const feedback = await checkBox(page);
    assert.equal(feedback.checked, true, "种子任务应勾选「每次执行都新建任务」");
    assert.equal(feedback.disabled, true, "勾选过的任务触发后同样只读");
    assert.equal((await checkBoxTextColor(page))?.replace(/\s/g, ""), "rgba(24,24,24,0.26)", "勾选态的只读同样变灰");
    assert.equal(await checkBoxIcon(page), "#C2DDFF", "勾选态禁用用设计系统的浅主色方框");
    assert.equal(await fieldValue(page, "项目"), "客户调研", "勾了新会话的任务落点走「项目」");
    assert.equal(await fieldValue(page, "运行于"), null, "勾了新会话时不再显示「运行于」");

    // 竞品监控只有一条「未执行」记录：不算触发过，复选框可点、能切换执行方式
    assert.ok(await clickText(page, "已暂停"), "应能切到「已暂停」分组");
    assert.ok(await openTaskDetail(page, "竞品监控"), "应能打开「竞品监控」详情");
    await sleep(400);
    await expandAdvanced(page);
    const paused = await checkBox(page);
    assert.equal(paused.disabled, false, "没跑过的任务复选框不应只读");
    assert.equal(paused.cursor, "pointer", "可点时鼠标应为 pointer");
    assert.equal(await fieldValue(page, "运行于"), "竞品监控", "「运行于」显示它绑定的具体任务");
    assert.ok(await clickText(page, "每次执行都新建任务"), "应能勾选");
    await sleep(300);
    assert.equal((await checkBox(page)).checked, true, "没跑过的任务应能切换执行方式");
    assert.equal(await fieldValue(page, "项目"), "请选择", "勾选后落点换成「项目」");

    // 已结束的仅一次任务：保留「更多」入口，不给暂停；高级设置不出「结束时间」「执行方式」
    assert.ok(await clickText(page, "已结束"), "应能切到「已结束」分组");
    await waitForText(page, "月度经营简报", 8000);
    const endedCard = await page.evaluate(() => {
      const card = [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')]
        .find(node => (node.textContent || "").includes("月度经营简报"));
      if (!card) return null;
      return {
        text: card.textContent || "",
        buttons: [...card.querySelectorAll("button")].map(button => button.getAttribute("aria-label") || ""),
      };
    });
    assert.ok(endedCard, "已结束分组里应有示例任务");
    assert.equal(endedCard.text.includes("已结束"), true, "已结束任务的副标题只显示「已结束」");
    assert.deepEqual(endedCard.buttons, ["更多操作 月度经营简报"], "已结束的卡片保留「更多」按钮，不给暂停");
    assert.ok(await openTaskDetail(page, "月度经营简报"), "已结束的任务仍可点开详情");
    await waitForText(page, "高级设置", 8000);
    const endedHeader = await page.evaluate(() => {
      const aside = document.querySelector("aside");
      return aside ? [...aside.querySelectorAll("header button")].map(button => button.getAttribute("aria-label") || "") : null;
    });
    assert.ok(endedHeader, "应渲染详情栏");
    assert.ok(endedHeader.includes("更多操作"), "已结束的详情头部保留「更多」按钮");
    assert.ok(!endedHeader.includes("暂停任务") && !endedHeader.includes("启用任务"), "已结束的详情头部不给暂停 / 启用");
    // 已结束 → 详情照常可编辑：名称 / 排期 / 指令都能改，底部有保存按钮
    const endedForm = await page.evaluate(() => {
      const aside = document.querySelector("aside");
      if (!aside) return null;
      const titleInput = aside.querySelector('input[aria-label="自动化任务名称"]');
      const textarea = aside.querySelector("textarea");
      const scheduleButtons = [...aside.querySelectorAll("button")]
        .filter(button => ["仅一次", "12月10号", "10:00"].includes((button.textContent || "").trim()));
      return {
        titleDisabled: titleInput?.disabled === true,
        titleColor: titleInput ? getComputedStyle(titleInput).color.replace(/\s/g, "") : null,
        promptDisabled: textarea?.disabled === true,
        promptColor: textarea ? getComputedStyle(textarea).color.replace(/\s/g, "") : null,
        scheduleButtons: scheduleButtons.length,
        scheduleAnyDisabled: scheduleButtons.some(button => button.disabled === true),
        hasSave: [...aside.querySelectorAll("button")].some(button => (button.textContent || "").trim() === "保存"),
      };
    });
    assert.ok(endedForm, "应渲染详情栏");
    assert.equal(endedForm.titleDisabled, false, "已结束任务的名称输入框可编辑");
    assert.equal(endedForm.titleColor, "rgba(24,24,24,0.88)", "已结束任务的名称文字是正常颜色");
    assert.equal(endedForm.promptDisabled, false, "已结束任务的指令输入框可编辑");
    assert.equal(endedForm.promptColor, "rgba(24,24,24,0.88)", "已结束任务的指令文字是正常颜色");
    assert.ok(endedForm.scheduleButtons > 0, "排期 chip 应照常展示");
    assert.equal(endedForm.scheduleAnyDisabled, false, "已结束任务的排期 chip 可点击");
    assert.equal(endedForm.hasSave, true, "已结束的任务仍显示保存按钮");
    await expandAdvanced(page);
    // 仅一次 → 高级设置里不出现「结束时间」「执行方式」两块
    const endedBox = await checkBox(page);
    assert.equal(endedBox, null, "「仅一次」的任务不渲染「执行方式」复选框");
    assert.equal(await fieldValue(page, "运行于"), "月度经营简报", "已结束任务的「运行于」指向具体任务");
    const endedAdvanced = await page.evaluate(() => {
      const aside = document.querySelector("aside");
      if (!aside) return null;
      const labels = [...aside.querySelectorAll("span")]
        .filter(item => item.children.length === 0)
        .map(item => (item.textContent || "").trim());
      const runIn = [...aside.querySelectorAll("span")]
        .filter(item => item.children.length === 0 && (item.textContent || "").trim() === "运行于")
        .map(item => item.parentElement?.querySelector("button"))
        .find(Boolean);
      const timezone = [...aside.querySelectorAll("span")]
        .filter(item => item.children.length === 0 && (item.textContent || "").trim() === "时区")
        .map(item => item.parentElement?.querySelector("button"))
        .find(Boolean);
      return {
        hasEndLabel: labels.includes("结束时间"),
        hasModeLabel: labels.includes("执行方式"),
        radioCount: aside.querySelectorAll('[role="radio"]').length,
        runInDisabled: runIn?.disabled === true,
        timezoneDisabled: timezone?.disabled === true,
      };
    });
    assert.ok(endedAdvanced, "应渲染高级设置");
    assert.equal(endedAdvanced.hasEndLabel, false, "「仅一次」不渲染「结束时间」");
    assert.equal(endedAdvanced.hasModeLabel, false, "「仅一次」不渲染「执行方式」");
    assert.equal(endedAdvanced.radioCount, 0, "「仅一次」不渲染结束时间单选项");
    assert.equal(endedAdvanced.runInDisabled, false, "运行于下拉可点击");
    assert.equal(endedAdvanced.timezoneDisabled, false, "时区下拉可点击");

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
