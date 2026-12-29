// 侧栏任务/项目整行拖拽回归：只做跨组移动——
// 区域边界按设计稿：置顶整块一个区、项目里每个项目块各一个区、普通任务整块一个区。
// 置顶区为空时不渲染，故先通过菜单置顶一条任务作锚点，再测拖放。
// 运行：pnpm exec node --test tests/browser/sidebar-row-drag.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, clickText, sendMessage, sleep, startInRealMode, waitForIdle, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const PROJECT_A = "拖拽项目甲";
const PROJECT_B = "拖拽项目乙";
const ANCHOR = "拖拽锚点任务";
const ANCHOR_IN_TASKS = "独立区锚点任务";
const TASK = "拖拽验证任务";

async function createProject(page, name) {
  assert.ok(await clickText(page, "项目"), "应能进入项目页");
  assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
  await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
  await page.type('input[placeholder="请输入项目名称"]', name);
  assert.ok(await clickText(page, "确定"), "应能创建项目");
  await waitForText(page, name, 8000);
}

async function hoverRow(page, text) {
  await page.mouse.move(400, 400);
  const row = await page.evaluateHandle(needle => {
    const leaf = [...document.querySelectorAll("*")].find(
      node => node.children.length === 0 && (node.textContent || "").trim() === needle,
    );
    return (leaf?.closest('[role="button"]') || leaf) ?? null;
  }, text);
  assert.ok(row.asElement(), `应能在侧栏定位「${text}」`);
  await row.asElement().hover();
  await sleep(200);
}

/** 在含 needle 文本的 role=button 里找一个（用于按标题定位行，不依赖动态 id）。 */
async function rowByText(page, selector, needle) {
  const handle = await page.evaluateHandle(({ selector, needle }) => {
    const rows = [...document.querySelectorAll(`${selector} [role="button"], ${selector}[role="button"]`)];
    return rows.find(node => (node.textContent || "").includes(needle)) ?? null;
  }, { selector, needle });
  assert.ok(handle.asElement(), `应能定位行「${needle}」（${selector}）`);
  return handle.asElement();
}

/** 按项目名找到它所在的投放区容器（data-sidebar-drop-zone=project:*）。 */
async function projectZone(page, name) {
  const handle = await page.evaluateHandle(needle => {
    const zones = [...document.querySelectorAll('[data-sidebar-drop-zone^="project:"]')];
    return zones.find(node => (node.textContent || "").includes(needle)) ?? null;
  }, name);
  assert.ok(handle.asElement(), `应能定位项目「${name}」的投放区`);
  return handle.asElement();
}

/** 按项目名找到「置顶区里的项目块」投放区（data-sidebar-drop-zone=pinned-project:*）。 */
async function pinnedProjectZone(page, name) {
  const handle = await page.evaluateHandle(needle => {
    const zones = [...document.querySelectorAll('[data-sidebar-drop-zone^="pinned-project:"]')];
    return zones.find(node => (node.textContent || "").includes(needle)) ?? null;
  }, name);
  assert.ok(handle.asElement(), `应能定位置顶项目「${name}」的投放区`);
  return handle.asElement();
}

async function pinByMenu(page, task) {
  await page.hover(`[data-sidebar-project-task]`);
  assert.ok(await clickAria(page, "任务更多操作"), "应能打开任务菜单");
  assert.ok(await clickText(page, "置顶此对话"), "应能置顶任务");
  await page.waitForFunction(
    needle => [...document.querySelectorAll("[data-sidebar-pinned-task]")]
      .some(n => (n.textContent || "").includes(needle)),
    { timeout: 8000 },
    task,
  );
}

async function createTaskIn(page, project, text) {
  await hoverRow(page, project);
  assert.ok(await clickAria(page, `在${project}中新建任务`), `应能在${project}内新建任务`);
  assert.ok(await sendMessage(page, text), "应能发送任务首条消息");
  await waitForText(page, `已收到：${text}`, 10000);
  await waitForIdle(page);
}

/**
 * 真实鼠标拖拽：按下源行 → 移动越过 4px 阈值 → 再找投放区
 * → 移到投放区中心 → 断言只有目标区灰底 → 松开。
 */
async function dragTo(page, sourceHandle, resolveTarget, label, alsoCheck, expectGray = true) {
  const a = await sourceHandle.boundingBox();
  assert.ok(a, "拖拽源应有可见尺寸");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 12, a.y + a.height / 2 + 12, { steps: 4 });
  await page.waitForSelector('[data-sidebar-drag-clone]', { timeout: 5000 });
  const targetHandle = await resolveTarget();
  assert.ok(targetHandle, `应能定位投放区 ${label}`);
  const b = await targetHandle.boundingBox();
  assert.ok(b, `投放区 ${label} 应有可见尺寸`);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await sleep(150);
  const highlighted = await targetHandle.evaluate(node => node.className.includes("bg-[var(--bc-bg-gray-default)]"));
  assert.equal(highlighted, expectGray, `拖到 ${label} 时目标区灰底应为 ${expectGray}`);
  if (alsoCheck) await alsoCheck();
  await page.mouse.up();
  await sleep(300);
}

test("整行拖拽：区域边界与任务跨组移动", { timeout: 150000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    // 演示模式是产品默认值且会注入演示种子，这里要先回到干净的真实模式基线。
    await startInRealMode(page);
    // 空区不强行出现：先造一条独立任务做「普通任务区」锚点、一条置顶任务做「置顶区」锚点
    assert.ok(await sendMessage(page, ANCHOR_IN_TASKS), "应能创建独立任务");
    await waitForText(page, `已收到：${ANCHOR_IN_TASKS}`, 10000);
    await waitForIdle(page);

    await createProject(page, PROJECT_A);
    await createProject(page, PROJECT_B);
    await createTaskIn(page, PROJECT_A, ANCHOR);
    await pinByMenu(page, ANCHOR);
    assert.ok(await page.$("[data-sidebar-pinned]"), "置顶区应因锚点任务而渲染");

    // 项目甲下再建一条任务用于拖拽
    await createTaskIn(page, PROJECT_A, TASK);
    const projectTask = await rowByText(page, "[data-sidebar-project-task]", TASK);
    assert.ok(projectTask, "项目甲展开后应出现该任务");

    // ① 任务（项目甲下）拖到置顶区 → 置顶（整块置顶区变灰，不是某一行）
    await dragTo(page, projectTask, () => page.$("[data-sidebar-pinned]"), "置顶区");
    await page.waitForFunction(
      needle => [...document.querySelectorAll("[data-sidebar-pinned-task]")]
        .filter(n => (n.textContent || "").includes(needle)).length === 1,
      { timeout: 8000 },
      TASK,
    );
    assert.equal(await page.$("[data-sidebar-project-task]"), null, "置顶后不应留在项目展开列表");

    // ①-b 无效投放：已置顶任务拖回置顶区（原区域）→ 不给灰底、仍保持置顶
    const pinnedAnchor = await rowByText(page, "[data-sidebar-pinned]", ANCHOR);
    await dragTo(page, pinnedAnchor, () => page.$("[data-sidebar-pinned]"), "置顶区（原区域）", null, false);
    assert.ok(
      await page.$("[data-sidebar-pinned-task]"),
      "已置顶任务拖回置顶区不应被取消置顶",
    );

    // ② 置顶任务拖回普通任务区 → 取消置顶、脱离项目，成为独立任务
    const pinnedTask = await rowByText(page, "[data-sidebar-pinned]", TASK);
    await dragTo(page, pinnedTask, () => page.$('[data-sidebar-drop-zone="tasks"]'), "普通任务区");
    await page.waitForFunction(
      needle => ![...document.querySelectorAll("[data-sidebar-pinned-task]")]
        .some(n => (n.textContent || "").includes(needle)) &&
        [...document.querySelectorAll('[data-sidebar-drop-zone="tasks"] [role="button"]')]
          .some(n => (n.textContent || "").includes(needle)),
      { timeout: 8000 },
      TASK,
    );

    // ③ 独立任务拖进项目乙 → 归属项目乙；灰底只落在项目乙块，项目甲块不应跟着灰
    const standalone = await rowByText(page, '[data-sidebar-drop-zone="tasks"]', TASK);
    const zoneA = await projectZone(page, PROJECT_A);
    await dragTo(page, standalone, () => projectZone(page, PROJECT_B), `项目「${PROJECT_B}」块`, async () => {
      const aGray = await zoneA.evaluate(node => node.className.includes("bg-[var(--bc-bg-gray-default)]"));
      assert.equal(aGray, false, "拖到项目乙时，项目甲块不应变灰（每个项目各自是一个区域）");
    });
    await page.waitForFunction(
      needle => [...document.querySelectorAll("[data-sidebar-project-task]")]
        .some(n => (n.textContent || "").includes(needle)),
      { timeout: 8000 },
      TASK,
    );

    // ③-b 无效投放：项目甲（普通项目）拖到项目乙块 → 不给灰底、不改变数据
    const normalProjectForInvalid = await rowByText(page, '[data-sidebar-drop-zone^="project:"]', PROJECT_A);
    await dragTo(page, normalProjectForInvalid, () => projectZone(page, PROJECT_B), `项目「${PROJECT_B}」块（无效）`, null, false);
    assert.equal(
      await page.$eval("[data-sidebar-drop-zone]", (_node, name) => [...document.querySelectorAll("[data-sidebar-pinned-project]")]
        .some(n => (n.textContent || "").includes(name)), PROJECT_A),
      false,
      "普通项目拖到项目块不应被置顶",
    );

    // ③-c 无效投放：独立任务拖回普通任务区（原区域）→ 不给灰底
    const standaloneAgain = await rowByText(page, '[data-sidebar-drop-zone="tasks"]', ANCHOR_IN_TASKS);
    await dragTo(page, standaloneAgain, () => page.$('[data-sidebar-drop-zone="tasks"]'), "普通任务区（原区域）", null, false);

    // ④ 项目甲（普通项目）拖到置顶区 → 项目置顶
    const normalProject = await rowByText(page, '[data-sidebar-drop-zone^="project:"]', PROJECT_A);
    await dragTo(page, normalProject, () => page.$("[data-sidebar-pinned]"), "置顶区");
    await page.waitForFunction(
      needle => [...document.querySelectorAll("[data-sidebar-pinned-project]")]
        .some(n => (n.textContent || "").includes(needle)),
      { timeout: 8000 },
      PROJECT_A,
    );

    // ④-b 无效投放：已置顶项目拖回置顶区（原区域）→ 不给灰底
    const pinnedProjectOrigin = await rowByText(page, "[data-sidebar-pinned]", PROJECT_A);
    await dragTo(page, pinnedProjectOrigin, () => page.$("[data-sidebar-pinned]"), "置顶区（原区域）", null, false);
    assert.ok(
      await page.$("[data-sidebar-pinned-project]"),
      "已置顶项目拖回置顶区不应被取消置顶",
    );

    // ⑤ 置顶项目拖回项目区 → 取消置顶；项目区整块一个投放区（与置顶任务拖回普通任务区一致），
    //    灰底落在整块项目区上，不再落到某一个项目块
    const pinnedProject = await rowByText(page, "[data-sidebar-pinned]", PROJECT_A);
    const zoneB = await projectZone(page, PROJECT_B);
    await dragTo(page, pinnedProject, () => page.$('[data-sidebar-drop-zone="projects"]'), "项目区（整块）", async () => {
      const bGray = await zoneB.evaluate(node => node.className.includes("bg-[var(--bc-bg-gray-default)]"));
      assert.equal(bGray, false, "拖置顶项目回项目区时，单个项目块不应各自变灰（整块一个区）");
      const chevronOpacity = await page.$eval(
        '[data-sidebar-drop-zone="projects"] [data-sidebar-drop-ignore] svg',
        node => getComputedStyle(node).opacity,
      );
      assert.equal(chevronOpacity, "0", "拖拽中分组标题不应露出折叠箭头");
    });
    await page.waitForFunction(
      needle => ![...document.querySelectorAll("[data-sidebar-pinned-project]")]
        .some(n => (n.textContent || "").includes(needle)) &&
        [...document.querySelectorAll('[data-sidebar-drop-zone^="project:"] [role="button"]')]
          .some(n => (n.textContent || "").includes(needle)),
      { timeout: 8000 },
      PROJECT_A,
    );

    // ⑥ 项目乙（普通，含 TASK）拖到置顶区 → 项目置顶，用于验证「任务 → 置顶项目块」
    const projectBRow = await rowByText(page, '[data-sidebar-drop-zone^="project:"]', PROJECT_B);
    await dragTo(page, projectBRow, () => page.$("[data-sidebar-pinned]"), "置顶区");
    await page.waitForFunction(
      needle => [...document.querySelectorAll("[data-sidebar-pinned-project]")]
        .some(n => (n.textContent || "").includes(needle)),
      { timeout: 8000 },
      PROJECT_B,
    );

    // ⑦ 置顶任务拖到置顶项目块 → 归属该项目（取消置顶、进项目展开列表）
    const pinnedTaskToProject = await rowByText(page, "[data-sidebar-pinned]", ANCHOR);
    await dragTo(
      page,
      pinnedTaskToProject,
      () => pinnedProjectZone(page, PROJECT_B),
      `置顶项目「${PROJECT_B}」块`,
    );
    await page.waitForFunction(
      needle => ![...document.querySelectorAll("[data-sidebar-pinned-task]")]
        .some(n => (n.textContent || "").includes(needle)) &&
        [...document.querySelectorAll("[data-sidebar-pinned-project-task]")]
          .some(n => (n.textContent || "").includes(needle)),
      { timeout: 8000 },
      ANCHOR,
    );

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
