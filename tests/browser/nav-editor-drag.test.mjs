// 回归：自定义导航弹窗拖拽的三个边界行为。
//
// ① 收起区只剩一项时，往上拖到展示区最后一行下沿下方松手也要能进展示区。
//    曾因「去掉被拖行后收起区为空」把判定窗口从下沿+16px 收窄到 +0px，
//    同样的落点手势在还剩别的收起项时成功、只剩一项时失效（用户实测）。
// ② 展示区唯一的项被拖起时，原位仍留一张 ghost 卡片，所以「展示（n/5）」标题照常显示、
//    不换成虚线落区（与收起区同一套逻辑：原位还在，title 就在）；松手原位放回保持。
// ③ 侧栏「更多」hover 时文字加粗（font-weight 500），与选中态一致。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, startInRealMode, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

/** 打开「更多 → 自定义导航」弹窗 */
async function openNavEditor(page) {
  await page.waitForSelector("[data-sidebar-more-trigger]", { timeout: 8000 });
  await page.hover("[data-sidebar-more-trigger]");
  await sleep(400);
  await page.evaluate(() => {
    const item = [...document.querySelectorAll("[data-sidebar-more-nav] button, [data-sidebar-more-nav] [role='menuitem']")]
      .find(b => (b.textContent || "").includes("自定义导航"));
    item?.click();
  });
  await page.waitForSelector("[data-nav-row-drag]", { timeout: 6000 });
}

const rowState = page => page.evaluate(() => ({
  title: document.querySelector("[data-nav-col-title='shown']")?.textContent ?? null,
  rows: [...document.querySelectorAll("[data-nav-row]")].map(r => ({
    id: r.getAttribute("data-nav-row"),
    collapsed: r.closest("[data-nav-fold-zone]")?.getAttribute("data-nav-fold-empty") === "false",
  })),
}));

/** 把某行拖到指定视口坐标松手（先小幅移动越过 DRAG_THRESHOLD） */
async function dragRowTo(page, rowId, toX, toY) {
  const handle = await page.$(`[data-nav-row-drag="${rowId}"]`);
  const box = await handle.boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx, cy - 30, { steps: 4 });
  await sleep(300); // 等被拖行收成 0 高、弹窗重新居中
  const live = await page.$(`[data-nav-row="${rowId}"]`);
  void live;
  await page.mouse.move(toX, toY, { steps: 8 });
  await sleep(250);
  await page.mouse.up();
  await sleep(450);
}

test("自定义导航：收起区末项可拖进展示区（最后一行下沿下方）", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.waitForSelector("textarea", { timeout: 20000 });
    await openNavEditor(page);

    // 默认布局：演示模式默认带一个 mock 工作台导航项，
    // 展示 [projects, automation, library, wb:artifact-demo-preview]，收起 [meeting, extensions]
    const before = await rowState(page);
    assert.deepEqual(before.rows.map(r => r.id), [
      "projects", "automation", "library", "wb:artifact-demo-preview", "meeting", "extensions",
    ]);

    // 拖起收起区唯一的 meeting，实时重测 library 位置，落在其下沿 +10px（旧代码窗口收窄后这里失效）
    const handle = await page.$('[data-nav-row-drag="meeting"]');
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 40, { steps: 6 });
    await sleep(350);
    const live = await page.$('[data-nav-row="library"]').then(el => el.boundingBox());
    assert.ok(await page.evaluate(() => Boolean(document.querySelector("[data-nav-drop-indicator]"))), "悬停最后一行下方应出现落点蓝线（归属=展示）");
    await page.mouse.move(live.x + live.width / 2, live.y + live.height + 10, { steps: 8 });
    await sleep(250);
    await page.mouse.up();
    await sleep(450);

    const after = await rowState(page);
    assert.equal(after.title, "展示（4/5）", "收起区末项拖进展示区后计数 +1");
    assert.deepEqual(after.rows.map(r => `${r.id}:${r.collapsed ? "收起" : "展示"}`), [
      "projects:展示", "automation:展示", "library:展示", "meeting:展示", "wb:artifact-demo-preview:收起", "extensions:收起",
    ], "meeting 应进入展示区，原展示区末项的工作台退回收起区");
  });
});

test("自定义导航：展示区唯一项拖起时标题仍显示（原位行淡显）", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    // 演示模式是产品默认值且会注入演示种子，这里要先回到干净的真实模式基线。
    await startInRealMode(page);
    await page.waitForSelector("textarea", { timeout: 20000 });
    await openNavEditor(page);

    // 先把 automation、library 拖进收起区（拖到收起区首行中部），让展示区只剩 projects
    for (const id of ["automation", "library"]) {
      const target = await page.$('[data-nav-row="meeting"]').then(el => el.boundingBox());
      await dragRowTo(page, id, target.x + target.width / 2, target.y + target.height / 2);
    }
    const mid = await rowState(page);
    assert.deepEqual(mid.rows.filter(r => !r.collapsed).map(r => r.id), ["projects"], "应只剩 projects 在展示区");
    assert.match(mid.title ?? "", /展示（1\/5）/, "唯一项在展示区时标题显示 1/5");

    // 拖起唯一的 projects：原位还留着 ghost 卡片，标题照常显示、不出虚线落区
    const handle = await page.$('[data-nav-row-drag="projects"]');
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 30, { steps: 4 });
    await sleep(350);
    const during = await page.evaluate(() => ({
      title: document.querySelector("[data-nav-col-title='shown']")?.textContent ?? null,
      shownDrop: Boolean(document.querySelector("[data-nav-shown-drop]")),
      ghost: Boolean(document.querySelector("[data-nav-drag-origin]")),
    }));
    assert.equal(during.title, "展示（1/5）", "原位有 ghost，标题仍显示");
    assert.ok(during.ghost, "原位卡片应存在");
    assert.equal(during.shownDrop, false, "原本有项时不应出现「拖动到这将直接展示」虚线落区");

    // 原位放回：标题恢复
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    await sleep(200);
    await page.mouse.up();
    await sleep(450);
    const restored = await rowState(page);
    assert.match(restored.title ?? "", /展示（1\/5）/, "原位松手后标题恢复");
  });
});

test("侧栏「更多」hover 文字不加粗", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.waitForSelector("[data-sidebar-more-trigger]", { timeout: 20000 });
    const weightOf = () => page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      const span = [...trigger.querySelectorAll("span")].find(s => (s.textContent || "").includes("更多"));
      return getComputedStyle(span).fontWeight;
    });
    assert.equal(await weightOf(), "400", "默认 Regular");
    // hover 弹出浮层时也保持 Regular：只变背景，不加粗（用户明确要求）
    await page.hover("[data-sidebar-more-trigger]");
    await sleep(150);
    assert.equal(await weightOf(), "400", "hover 后仍是 Regular，不变粗");
  });
});
