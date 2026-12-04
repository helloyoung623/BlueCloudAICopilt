// G1 前端渲染能力验收：用**人工构造的最小 PageSpec** 验证「给了不同结构，前端能不能画对」。
//
// 这里刻意不经过模型：结构是手写的，所以失败只可能是前端渲染的问题。
// 模型会不会自己选布局，是另一件事，用真实任务跑（不进这个用例）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, sendMessage, waitForPause, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const DOC = { name: "审批处理", purpose: "主管先看队列，再点开一单看详情。", modules: [] };

// ① 左右主从：Page > Section > Split(1:2)，左列表 / 右详情
const SPLIT_SPEC = {
  title: "审批处理",
  purpose: "主管先看队列，再点开一单看详情。",
  intent: "早会上主管第一眼要知道有几单卡着，所以左边常驻队列，右边放选中单的明细。",
  root: "root",
  nodes: [
    { id: "root", component: "Page", props: { density: "normal" }, slots: { children: ["sec1"] } },
    { id: "sec1", component: "Section", props: { title: "待我审批" }, slots: { children: ["sp1"] } },
    { id: "sp1", component: "Split", props: { ratio: "1:2" }, slots: { left: "list1", right: "detail1" } },
    {
      id: "list1",
      component: "ListBlock",
      props: { entries: [{ title: "差旅报销 1,200 元", meta: "张三 · 今天 09:12" }, { title: "采购申请 8,600 元", meta: "李四 · 昨天" }] },
    },
    {
      id: "detail1",
      component: "TableBlock",
      props: { columns: ["字段", "内容"], rows: [["申请人", "张三"], ["金额", "1,200 元"], ["事由", "上海出差"]] },
    },
  ],
};

// ② 网格跨列：Page > Section(sample) > GridRow(cols:3) 里第一块跨 2 列
const GRID_SPEC = {
  title: "数据报表",
  purpose: "示例数据，仅用于验证版式。",
  intent: "这页是长报表，首屏要有一个占大头的明细，旁边放两小块说明。",
  root: "root",
  nodes: [
    { id: "root", component: "Page", props: { density: "compact" }, slots: { children: ["sec1"] } },
    { id: "sec1", component: "Section", props: { title: "本月明细", sample: true }, slots: { children: ["grid1"] } },
    { id: "grid1", component: "GridRow", props: { cols: 3 }, slots: { children: ["t1", "l1"] } },
    {
      id: "t1",
      component: "TableBlock",
      span: 2,
      props: { columns: ["区域", "金额"], rows: [["华东", "1,240"], ["华南", "980"]] },
    },
    { id: "l1", component: "ListBlock", props: { entries: [{ title: "环比上升 8%" }, { title: "退货率 1.2%" }] } },
  ],
};

async function startRound(page, mock, spec) {
  assert.ok(await clickAria(page, "启用构建工作台"), "输入框应提供「构建工作台」入口");
  mock.hold({ summary: "正在生成页面", title: "构建工作台" });
  assert.ok(await sendMessage(page, "帮我搭一个工作台"));
  const session = await mock.waitForSession();
  await waitForPause(page);
  assert.equal(session.workbenchBuild(DOC, spec), true, "应能模拟带 spec 的 workbench.build");
  await page.waitForFunction(() => Boolean(window.__wbRun && window.__wbRun.spec), { timeout: 8000 });
  await page.waitForSelector("[data-generative-ui-surface]", { timeout: 8000 });
  return session;
}

const geometry = page => page.evaluate(() => {
  const split = document.querySelector("[data-workbench-split]");
  const grid = document.querySelector("[data-workbench-grid]");
  const pageBox = document.querySelector("[data-workbench-page]");
  const side = el => (el ? Math.round(el.getBoundingClientRect().width) : 0);
  return {
    source: document.querySelector("[data-workbench-renderer]")?.getAttribute("data-workbench-source"),
    legacy: Boolean(document.querySelector("[data-workbench-legacy]")),
    modules: document.querySelectorAll("[data-workbench-module]").length,
    sections: document.querySelectorAll("[data-workbench-section]").length,
    sectionBorder: (() => {
      const el = document.querySelector("[data-workbench-section]");
      return el ? getComputedStyle(el).borderTopWidth : null;
    })(),
    split: split ? { total: side(split), left: side(document.querySelector('[data-workbench-split-side="left"]')), right: side(document.querySelector('[data-workbench-split-side="right"]')) } : null,
    grid: grid
      ? {
          total: side(grid),
          cols: [...document.querySelectorAll("[data-workbench-grid-col]")].map(node => ({
            span: Number(node.getAttribute("data-span")),
            width: side(node),
          })),
        }
      : null,
    overflow: pageBox ? pageBox.scrollWidth - pageBox.clientWidth : 0,
    hud: window.__wbRun?.metrics ?? null,
  };
});

test("人工 spec：Split 左右主从能真实并排渲染", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startRound(page, mock, SPLIT_SPEC);
    await page.waitForSelector("[data-workbench-split]", { timeout: 8000 });

    const geo = await geometry(page);
    assert.equal(geo.source, "spec", "必须走 spec 渲染路径");
    assert.equal(geo.legacy, false, "不能退回本地兜底");
    assert.equal(geo.modules, 0, "spec 路径不该再画旧的模块卡");
    assert.equal(geo.sections, 1);
    assert.equal(geo.sectionBorder, "0px", "Section 是无边框分区，不是卡片");

    assert.ok(geo.split, "应渲染出 Split");
    assert.ok(geo.split.left > 30 && geo.split.right > geo.split.left, "右侧应比左侧宽");
    const leftShare = geo.split.left / geo.split.total;
    assert.ok(leftShare > 0.27 && leftShare < 0.39, `1:2 时左栏应约占 1/3，实际 ${leftShare.toFixed(3)}`);

    // 两侧内容各就各位：左边是队列，右边是明细表
    const leftText = await page.$eval('[data-workbench-split-side="left"]', el => el.innerText);
    const rightText = await page.$eval('[data-workbench-split-side="right"]', el => el.innerText);
    assert.match(leftText, /差旅报销/, "左栏应是被选队列");
    assert.match(rightText, /申请人/, "右栏应是详情");
    assert.match(rightText, /上海出差/);
    assert.equal(geo.overflow <= 1, true, "页面不该横向溢出");

    assert.deepEqual(errors, [], "不该有 JS 报错");
  });
});

test("人工 spec：GridRow 跨列与等宽列都按 span 渲染", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startRound(page, mock, GRID_SPEC);
    await page.waitForSelector("[data-workbench-grid]", { timeout: 8000 });

    const geo = await geometry(page);
    assert.equal(geo.source, "spec");
    assert.ok(geo.grid, "应渲染出 GridRow");
    assert.deepEqual(geo.grid.cols.map(col => col.span), [2, 1], "第一块跨 2 列、第二块 1 列");
    const [first, second] = geo.grid.cols.map(col => col.width);
    const ratio = first / second;
    assert.ok(ratio > 1.7 && ratio < 2.3, `跨 2 列应约为 1 列的 2 倍，实际 ${ratio.toFixed(2)}`);

    // 示例数据必须被明确标出来（不许把编造的数字当真实指标）
    const badge = await page.$eval("[data-workbench-sample]", el => el.textContent?.trim() ?? "");
    assert.equal(badge, "示例数据");

    assert.equal(geo.overflow <= 1, true, "页面不该横向溢出");

    // 结构指纹落到了 window 上（跑批靠它写 metrics.json）
    assert.equal(geo.hud.top, "Section");
    assert.equal(geo.hud.spanUsed, true);
    assert.ok(geo.hud.containers.includes("GridRow"));

    assert.deepEqual(errors, [], "不该有 JS 报错");
  });
});

test("人工 spec：窄面板下不横向溢出", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await startRound(page, mock, SPLIT_SPEC);
    await page.waitForSelector("[data-workbench-split]", { timeout: 8000 });
    for (const width of [1024, 1440]) {
      await page.setViewport({ width, height: 900 });
      await page.waitForFunction(() => {
        const box = document.querySelector("[data-workbench-page]");
        return Boolean(box) && box.scrollWidth - box.clientWidth <= 1;
      }, { timeout: 4000 }).catch(() => {});
      const geo = await geometry(page);
      assert.equal(geo.overflow <= 1, true, `${width}px 窗口下不该横向溢出（溢出 ${geo.overflow}px）`);
    }
    assert.deepEqual(errors, [], "不该有 JS 报错");
  });
});
