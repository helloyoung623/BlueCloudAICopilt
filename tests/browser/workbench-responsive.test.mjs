// 回归：工作台三栏（导航 / 对话 / 预览）响应式。
// 对话区与预览区各保 320px：放不下时先自动收起左侧导航；仍放不下（<640）
// 切到窄屏铺满页（Figma 11301:77566）：对话区隐藏、标题栏换成返回箭头，全屏/退出全屏按钮隐藏。
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const metrics = () => {
  const shell = document.querySelector(".sidebar-shell");
  const chat = document.querySelector(".chat-pane");
  const wrap = document.querySelector("[data-workbench-panel-wrap]");
  const chatRect = chat?.getBoundingClientRect();
  const wrapRect = wrap?.getBoundingClientRect();
  return {
    viewport: window.innerWidth,
    sidebarWidth: shell ? shell.getBoundingClientRect().width : null,
    chatDisplay: chat ? getComputedStyle(chat).display : null,
    chatWidth: chatRect?.width ?? 0,
    panelWidth: wrapRect?.width ?? 0,
    compact: Boolean(document.querySelector("[data-workbench-panel-compact]")),
    panelCompactAttr: wrap?.hasAttribute("data-workbench-panel-compact") ?? false,
    fullscreenButton: Boolean(document.querySelector("[data-workbench-fullscreen]")),
    backButton: Boolean(document.querySelector("[data-workbench-compact-back]")),
    moreButton: Boolean(document.querySelector("[data-workbench-more]")),
    closeButton: Boolean(wrap?.querySelector('button[aria-label="关闭"]')),
    expandTrigger: Boolean(document.querySelector("[data-sidebar-expand-trigger]")),
    panelHeaderText: wrap?.querySelector("aside > div span.flex-1")?.textContent?.trim() ?? "",
  };
};

test("工作台窄宽先自动收起导航，仍不足 640 切到窄屏铺满页并隐藏全屏按钮", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.setViewport({ width: 820, height: 900, deviceScaleFactor: 1 });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
    await sleep(400);

    // 820px：导航 240 + 对话 320 + 预览 320 放不下；打开工作台后会自动收起导航，
    // 收起后主区 820 足够分栏，仍是并排布局。
    await clickSidebarTask(page, "项目交付看板搭建");
    await page.waitForSelector("[data-workbench-card]", { timeout: 8000 });
    const beforeOpen = await page.evaluate(metrics);
    assert.ok(beforeOpen.sidebarWidth > 100, "打开工作台前导航是展开的");
    await page.click("[data-workbench-card]");
    await page.waitForSelector("[data-workbench-panel-wrap]");
    await page.waitForFunction(() => {
      const shell = document.querySelector(".sidebar-shell");
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      return shell?.getBoundingClientRect().width === 0 && (wrap?.getBoundingClientRect().width ?? 0) >= 320;
    }, { timeout: 4000 });
    await sleep(500);
    const collapsed = await page.evaluate(metrics);
    assert.equal(collapsed.sidebarWidth, 0, "宽度不足时侧栏应自动收起");
    assert.equal(collapsed.expandTrigger, true, "收起后顶栏显示展开侧边栏入口");
    assert.equal(collapsed.compact, false, "收起侧栏后 820 足够并排，不进入铺满页");
    assert.equal(collapsed.chatDisplay, "flex");
    assert.ok(collapsed.chatWidth >= 320, `对话区至少 320px，实际 ${collapsed.chatWidth}`);
    assert.ok(collapsed.panelWidth >= 320, `预览区至少 320px，实际 ${collapsed.panelWidth}`);
    assert.equal(collapsed.fullscreenButton, true, "并排态保留全屏按钮");
    assert.ok(collapsed.chatWidth + collapsed.panelWidth <= 820 + 1, "两栏合计不超过主区宽度");

    // 拉宽到 1000：自动收起的导航还原（240 + 640 = 880 ≤ 1000）。
    await page.setViewport({ width: 1000, height: 900, deviceScaleFactor: 1 });
    await page.waitForFunction(() => {
      const shell = document.querySelector(".sidebar-shell");
      return (shell?.getBoundingClientRect().width ?? 0) > 100;
    }, { timeout: 4000 });
    const restored = await page.evaluate(metrics);
    assert.ok(restored.chatWidth >= 320 && restored.panelWidth >= 320, "还原导航后两栏仍各保 320px");
    assert.equal(restored.compact, false);

    // 600px：<800 导航变抽屉不占位，但主区仍不足 640 → 窄屏铺满页。
    await page.setViewport({ width: 600, height: 900, deviceScaleFactor: 1 });
    await page.waitForSelector("[data-workbench-panel-compact]", { timeout: 4000 });
    await sleep(300);
    const compact = await page.evaluate(metrics);
    assert.equal(compact.compact, true);
    assert.equal(compact.panelCompactAttr, true);
    assert.equal(compact.chatDisplay, "none", "铺满页隐藏对话区");
    assert.equal(compact.panelWidth, 600, "工作台铺满主内容区");
    assert.equal(compact.fullscreenButton, false, "铺满页隐藏全屏/退出全屏按钮");
    assert.equal(compact.closeButton, false, "铺满页不显示独立关闭按钮");
    assert.equal(compact.backButton, true, "铺满页标题栏左侧显示返回箭头");
    assert.equal(compact.moreButton, true, "铺满页保留更多操作");
    assert.ok(compact.panelHeaderText.length > 0, "铺满页标题栏显示工作台标题");

    // 点返回：回到对话页，工作台收起，对话区恢复整宽。
    await page.click("[data-workbench-compact-back]");
    await page.waitForFunction(() => {
      const chat = document.querySelector(".chat-pane");
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      return chat && getComputedStyle(chat).display !== "none"
        && getComputedStyle(chat).width === `${window.innerWidth}px`
        && (wrap?.getBoundingClientRect().width ?? 0) === 0;
    }, { timeout: 4000 });
    const back = await page.evaluate(metrics);
    assert.equal(back.chatWidth, 600, "返回后对话区占满主区");
    assert.equal(back.compact, false);

    // 640px 边界：正好 320 + 320，仍并排显示；639px 则进入铺满页。
    await page.setViewport({ width: 640, height: 900, deviceScaleFactor: 1 });
    await sleep(300);
    await page.click("[data-workbench-card]");
    await page.waitForFunction(() => {
      const chat = document.querySelector(".chat-pane");
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      return chat && getComputedStyle(chat).display !== "none"
        && Math.round(wrap?.getBoundingClientRect().width ?? 0) === 320;
    }, { timeout: 4000 });
    const edge = await page.evaluate(metrics);
    assert.equal(edge.compact, false, "640px 仍保持并排");
    assert.equal(Math.round(edge.chatWidth), 320);
    assert.equal(Math.round(edge.panelWidth), 320);
    assert.equal(edge.fullscreenButton, true);

    await page.setViewport({ width: 639, height: 900, deviceScaleFactor: 1 });
    await page.waitForSelector("[data-workbench-panel-compact]", { timeout: 4000 });
    await sleep(300);
    const under = await page.evaluate(metrics);
    assert.equal(under.compact, true, "639px 进入铺满页");
    assert.equal(under.fullscreenButton, false);
    assert.deepEqual(errors, []);
  }, { skipSplash: true });
});

// Keep the real chart plot boxes and their data mapping; never stretch ink with
// different horizontal/vertical scaling when the cards resize or change mode.
test("工作台图表在分栏、窄屏和全屏中保持圆点与笔画比例，数据点和悬停仍对应原值", { timeout: 120000 }, async () => {
  const { PROJECT_BOARD_CHARTS } = await import("../../server/project-board-spec.mjs");
  const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < .15, `${label}: ${actual} vs ${expected}`);
  const inspect = async page => {
    // The resize observer can schedule another layout between two browser
    // evaluations. Capture the data geometry in the very same frame in which
    // the readiness condition holds; keep every original precision assertion.
    const snapshot = await page.waitForFunction(() => {
      const ready = ["area", "line", "bars", "trend"].every(kind => {
        const svg = document.querySelector(`[data-workbench-chart="${kind}"] svg`);
        const hits = [...(svg?.querySelectorAll('rect[fill="transparent"]') ?? [])];
        const last = hits.at(-1);
        return last && Math.abs(Number(last.getAttribute("x")) + Number(last.getAttribute("width")) - svg.getBoundingClientRect().width) < .15;
      });
      if (!ready) return false;
      return [...document.querySelectorAll("[data-workbench-chart]")].map(card => {
      const svg = card.querySelector("svg");
      if (!svg) return { kind: card.dataset.workbenchChart };
      const m = svg.getScreenCTM(), box = svg.getBoundingClientRect();
      const circle = svg.querySelector("circle"), dot = circle?.getBoundingClientRect();
      const line = svg.querySelector('path[stroke-width="2"], polyline');
      const lineLength = line?.getTotalLength();
      const bar = svg.querySelector('rect[rx]');
      const points = line?.tagName === "polyline" ? [...line.points].map(p => [p.x, p.y]) : null;
      return { kind: card.dataset.workbenchChart, w: box.width, h: box.height,
        xScale: Math.hypot(m.a, m.b), yScale: Math.hypot(m.c, m.d),
        dot: dot && [dot.width, dot.height], dotPosition: circle && [circle.cx.baseVal.value, circle.cy.baseVal.value],
        lineStroke: line && Number(line.getAttribute("stroke-width")), points,
        lineEnds: line && [line.getPointAtLength(0), line.getPointAtLength(lineLength)].map(p => [p.x, p.y]),
        bar: bar && ["x", "y", "width", "height", "rx"].map(name => Number(bar.getAttribute(name))),
      };
      });
    }, { timeout: 4000 });
    const cards = await snapshot.jsonValue();
    await snapshot.dispose();
    assert.equal(cards.length, 9);
    // The five charts with a large value and an adjacent small unit share a
    // baseline, but the period/description still sits centered in the same row.
    const stats = await page.$$eval("[data-workbench-chart] .wb-stat", stats => stats.map(stat => {
      const number = stat.querySelector("strong"), group = number.parentElement;
      const unit = number.nextSibling, range = document.createRange();
      range.selectNodeContents(number);
      const num = range.getBoundingClientRect();
      range.selectNodeContents(unit);
      const small = range.getBoundingClientRect();
      const row = stat.getBoundingClientRect(), right = stat.querySelector("span").getBoundingClientRect();
      let period = null;
      if (stat.closest("[data-workbench-chart]").dataset.workbenchChart === "trend") {
        range.setStartAfter(unit);
        range.setEnd(group, group.childNodes.length);
        period = range.getBoundingClientRect();
      }
      return { kind: stat.closest("[data-workbench-chart]").dataset.workbenchChart,
        unit: unit.textContent, align: getComputedStyle(group).alignItems,
        numberFont: getComputedStyle(number).fontSize, unitFont: getComputedStyle(group).fontSize,
        gap: small.left - num.right, rowHeight: row.height,
        bottomDifference: num.bottom - small.bottom,
        unitCenterOffset: (small.top + small.bottom - row.top - row.bottom) / 2,
        rightCenterOffset: (right.top + right.bottom - row.top - row.bottom) / 2,
        periodCenterOffset: period && (period.top + period.bottom - small.top - small.bottom) / 2,
      };
    }));
    assert.deepEqual(stats.map(s => s.kind).sort(), ["area", "bars", "heatmap", "line", "trend"]);
    for (const stat of stats) {
      assert.equal(stat.unit, "项");
      assert.equal(stat.align, "baseline");
      assert.equal(stat.numberFont, "24px");
      assert.equal(stat.unitFont, "12px");
      close(stat.gap, 6, "number-unit gap");
      close(stat.rowHeight, 28, "unchanged numeric row height");
      assert.ok(Math.abs(stat.bottomDifference) < 5 && stat.unitCenterOffset > 1.5, "small unit follows the lower numeric baseline instead of the row center");
      close(stat.rightCenterOffset, 0, "right description remains centered");
      if (stat.kind === "trend") close(stat.periodCenterOffset, 0, "adjacent trend period aligns with its unit");
    }
    for (const card of cards) {
      const values = PROJECT_BOARD_CHARTS.find(c => c.kind === card.kind).values;
      if (["line", "area", "bars", "trend"].includes(card.kind)) {
        close(card.xScale, 1, `${card.kind} horizontal stroke scale`);
        close(card.yScale, 1, `${card.kind} vertical stroke scale`);
        if (card.kind !== "trend") close(card.h, 52, "metric plot height");
      }
      if (["area", "line"].includes(card.kind)) {
        close(card.dot[0], 7, "circle width"); close(card.dot[1], 7, "circle height");
        close(card.lineStroke, 2, "line width");
        const inset = Math.min(card.w / 2, Math.max(4, 4 * card.w / 240));
        const hi = Math.max(...values), lo = Math.min(...values);
        const y = v => hi === lo ? 25 : 48 - 42 * (v - lo) / (hi - lo);
        close(card.lineEnds[0][0], inset, "first data point x");
        close(card.lineEnds[0][1], y(values[0]), "first data point y");
        close(card.lineEnds[1][0], card.w - inset, "last data point x");
        close(card.lineEnds[1][1], y(values.at(-1)), "last data point y");
        close(card.dotPosition[0], card.lineEnds[1][0], "circle on data endpoint x");
        close(card.dotPosition[1], card.lineEnds[1][1], "circle on data endpoint y");
      } else if (card.kind === "bars") {
        close(card.bar[2], card.w / values.length * .78, "bar width");
        close(card.bar[3], 42 * values[0] / Math.max(...values), "bar height");
        close(card.bar[4], 2, "bar corner radius");
      } else if (card.kind === "trend") {
        assert.ok([110, 150].includes(card.h));
        assert.equal(card.points.length, values.length);
        close(card.lineStroke, 2.3, "moving-average stroke");
        close(card.bar[4], 2.5, "trend bar radius");
        const max = Math.max(1, ...values);
        card.points.forEach(([x, y], index) => {
          const window = values.slice(Math.max(0, index - 3), index + 1);
          const average = window.reduce((a,b) => a+b, 0) / window.length;
          close(x, card.w / values.length * (index + .5), "average x");
          close(y, (116 - 110 * average / max) * card.h / 120, "average y");
        });
      } else if (["rings", "donut", "radar"].includes(card.kind)) {
        close(card.xScale, card.yScale, "existing uniform scale");
        close(card.dot[0], card.dot[1], "existing circular point");
      }
    }
  };
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector('[data-sidebar-nav-item="wb:artifact-demo-preview"] button');
    await page.click('[data-sidebar-nav-item="wb:artifact-demo-preview"] button');
    await page.waitForSelector('[data-workbench-chart="line"]');
    await inspect(page);
    await page.click('[data-workbench-fullscreen="on"]');
    await page.waitForFunction(() => !document.querySelector("[data-workbench-panel-fullscreen]"));
    for (const width of [1440, 820, 600]) {
      await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
      await inspect(page);
    }
    const selector = '[data-workbench-chart="area"]';
    const values = PROJECT_BOARD_CHARTS.find(c => c.kind === "area").values;
    await page.hover(`${selector} svg rect[fill="transparent"]`);
    await page.waitForFunction((selector, first) => document.querySelector(`${selector} .wb-stat strong`)?.textContent === first,
      { timeout: 4000 }, selector, values[0].toLocaleString("zh-CN", { maximumFractionDigits: 1 }));
    await page.hover(`${selector} header`);
    await page.waitForFunction((selector, last) => document.querySelector(`${selector} .wb-stat strong`)?.textContent === last,
      { timeout: 4000 }, selector, values.at(-1).toLocaleString("zh-CN", { maximumFractionDigits: 1 }));
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true });
});
