// 回归：工作台生成好后，回答下方的卡片 hover 出现「更多」，功能与右侧面板标题栏「更多」一致。
// 菜单固定三项：编辑信息 / 添加到导航（已加入则取消导航） / 删除（Figma 10427:67458 / 10427:66147）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, clickText, sendMessage, sleep, waitForHome, waitForIdle, waitForPause, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const SPEC = {
  title: "项目管理台",
  purpose: "监控项目进度、团队协作",
  intent: "首屏看进度与风险。",
  root: "root",
  nodes: [
    { id: "root", component: "Page", props: { density: "normal" }, slots: { children: ["s1"] } },
    { id: "s1", component: "Section", props: { title: "项目概览" }, slots: { children: ["m1"] } },
    { id: "m1", component: "MetricRow", props: { items: [{ name: "进行中", value: "12" }] } },
  ],
};

const setValue = (page, selector, value) => page.$eval(selector, (el, next) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, value);

async function buildWorkbenchCard(page, mock) {
  assert.ok(await clickAria(page, "启用构建工作台"), "应能进入构建工作台模式");
  mock.hold({ summary: "正在编排工作台页面", title: "工作台构建" });
  assert.ok(await sendMessage(page, "帮我搭建一个项目管理工作台"));
  const session = await mock.waitForSession();
  await waitForPause(page);
  assert.equal(session.workbenchBuild({ name: SPEC.title, purpose: SPEC.purpose, modules: [] }, SPEC), true, "应能模拟带 spec 的 workbench.build");
  session.beginAnswer("已按「项目管理工作台」生成页面。");
  session.finish();
  await page.waitForSelector("[data-workbench-card]", { timeout: 8000 });
}

async function openCardMore(page) {
  // 先移开指针确认默认隐藏，再 hover 卡片让「更多」显现
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => {
    const button = document.querySelector("[data-workbench-card-more]");
    return button && getComputedStyle(button.parentElement).opacity === "0";
  }, { timeout: 4000 });
  await page.hover("[data-workbench-card]");
  await page.waitForFunction(() => {
    const button = document.querySelector("[data-workbench-card-more]");
    return button && getComputedStyle(button.parentElement).opacity === "1";
  }, { timeout: 4000 });
  await page.click("[data-workbench-card-more]");
  await page.waitForSelector("[data-workbench-card-more-menu]", { timeout: 4000 });
}

/* ------------------------------------------------------------------ *
 * 侧栏任务列表进出场错帧动画：
 * - 取消工作台导航后任务回到原位置：行高 0→40px 撑开（下方任务往下落），任务名透明度 0%→100%，
 *   两个属性各 400ms、错开 80ms 并行（先把 CSS 动画元数据读出来，再用 rAF 采样验证并行/位移）。
 * - 删除任务：任务名透明度 100%→0%，行高 40→0 收起（下方任务往上挪），同样错开 80ms 并行；
 *   退出中的 ghost 行动画结束（约 480ms）后移除。
 * ------------------------------------------------------------------ */
const TASK_TITLE = "帮我搭建一个项目管理工作台"; // 生成工作台的那条任务（发送的首条消息即任务标题）
const LOWER_TASK_TITLE = "下方的旧任务"; // 先创建的旧任务，排在工作台任务下方

const cssMs = (value) => {
  const text = String(value ?? "0").trim();
  if (text.endsWith("ms")) return parseFloat(text);
  if (text.endsWith("s")) return parseFloat(text) * 1000;
  return parseFloat(text) || 0;
};

async function createLowerTask(page, mock, title, reply) {
  mock.hold({ summary: "旧任务已完成", title: "旧任务完成" });
  assert.ok(await sendMessage(page, title), "应能发送旧任务消息");
  const session = await mock.waitForSession();
  await waitForPause(page);
  assert.equal(session.beginAnswer(reply), true, "旧任务应开始回答");
  assert.equal(session.finish(), true, "旧任务应完成回答");
  await waitForIdle(page);
  assert.ok(await clickText(page, "新任务"), "应能切到新任务回到首页");
  await waitForHome(page);
}

async function taskRowTitles(page) {
  return page.$$eval('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row] p', nodes =>
    nodes.map(node => (node.textContent || "").trim()));
}

async function startTaskMotionSampler(page, { target, lower, duration = 1400 }) {
  await page.evaluate(({ target, lower, duration }) => {
    const t0 = performance.now();
    const state = { frames: [], done: false };
    window.__taskMotion = state;
    const infoOf = (el) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      return {
        height: el.getBoundingClientRect().height,
        top: el.getBoundingClientRect().top,
        anim: style.animationName,
        delay: style.animationDelay,
        duration: style.animationDuration,
      };
    };
    const tick = () => {
      const rows = [...document.querySelectorAll('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row]')];
      const findRow = (title) => rows.find(row => (row.querySelector("p")?.textContent || "").trim() === title) ?? null;
      const targetRow = findRow(target);
      const lowerRow = findRow(lower);
      const targetTitle = targetRow?.querySelector("p") ?? null;
      const ghost = document.querySelector("[data-sidebar-task-ghost]");
      const ghostRow = ghost?.querySelector(".sidebar-task-row-exit") ?? null;
      const ghostTitle = ghost?.querySelector(".sidebar-task-title-exit") ?? null;
      state.frames.push({
        t: performance.now() - t0,
        target: targetRow ? {
          ...infoOf(targetRow),
          titleOpacity: targetTitle ? Number(getComputedStyle(targetTitle).opacity) : null,
          title: targetTitle ? infoOf(targetTitle) : null,
        } : null,
        lowerTop: lowerRow ? lowerRow.getBoundingClientRect().top : null,
        ghost: ghost && ghostRow ? {
          row: infoOf(ghostRow),
          titleOpacity: ghostTitle ? Number(getComputedStyle(ghostTitle).opacity) : null,
          title: ghostTitle ? infoOf(ghostTitle) : null,
          ariaHidden: ghost.getAttribute("aria-hidden"),
          pointerEvents: getComputedStyle(ghost).pointerEvents,
          // ghost 标题由 CSS 伪元素 attr(data-ghost-title) 绘制，DOM 文本为空，这里读属性验证文案
          text: ghost.getAttribute("data-sidebar-task-ghost-title") ?? "",
          domText: (ghost.textContent || "").trim(),
        } : null,
        ghosts: document.querySelectorAll("[data-sidebar-task-ghost]").length,
        entering: document.querySelectorAll("[data-sidebar-task-enter]").length,
      });
      if (performance.now() - t0 >= duration) {
        state.done = true;
        return;
      }
      requestAnimationFrame(tick);
    };
    // 先同步采一帧基准位置，避免慢机器上点击先于首个 rAF 完成导致漏采操作前状态
    tick();
  }, { target, lower, duration });
}

async function collectTaskMotion(page) {
  await page.waitForFunction(() => window.__taskMotion?.done === true, { timeout: 8000 });
  return page.evaluate(() => window.__taskMotion.frames);
}

test("卡片 hover 更多：菜单三项与面板一致，编辑信息与添加到导航生效；取消导航/删除任务错帧进出场", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    // 先建一条旧任务排在工作台任务下方，用来验证任务回到/离开列表时下方任务跟着位移
    await createLowerTask(page, mock, LOWER_TASK_TITLE, "旧任务已完成");
    await buildWorkbenchCard(page, mock);
    const initialTitles = await taskRowTitles(page);
    const taskIndex = initialTitles.indexOf(TASK_TITLE);
    assert.ok(taskIndex >= 0, "任务列表应包含生成工作台的任务");
    assert.equal(initialTitles[taskIndex + 1], LOWER_TASK_TITLE, "旧任务应排在工作台任务正下方");
    // Figma 10427:67458：卡片宽度撑满消息列，而不是固定 448px 留右侧空白
    const stretch = await page.evaluate(() => {
      const card = document.querySelector("[data-workbench-card]");
      const parent = card.parentElement;
      const style = getComputedStyle(parent);
      const contentWidth = parent.getBoundingClientRect().width
        - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { cardWidth: card.getBoundingClientRect().width, contentWidth };
    });
    assert.ok(Math.abs(stretch.cardWidth - stretch.contentWidth) <= 1,
      `卡片宽度应撑满消息列（${stretch.cardWidth} vs ${stretch.contentWidth}）`);
    await openCardMore(page);

    const items = await page.$$eval("[data-workbench-card-more-menu] [role='menuitem']", nodes =>
      nodes.map(node => (node.textContent || "").trim()));
    assert.deepEqual(items, ["编辑信息", "添加到导航", "删除"], "卡片菜单文案与面板「更多」一致");
    const icons = await page.$$eval("[data-workbench-card-more-menu] [role='menuitem'] img", nodes =>
      nodes.map(node => node.getAttribute("src")));
    assert.deepEqual(icons, [
      "/assets/workbench-menu-edit.svg",
      "/assets/workbench-menu-subscribe.svg",
      "/assets/workbench-menu-delete.svg",
    ], "卡片菜单图标与面板一致");

    // 编辑信息：改名 + 换图标
    await page.click('[data-workbench-card-more-item="edit"]');
    await page.waitForSelector("[aria-label='工作台名称']", { timeout: 4000 });
    await setValue(page, "[aria-label='工作台名称']", "卡片编辑台");
    await page.click("[aria-label='选择图标']");
    await page.click("[aria-label='文档']");
    await page.click("form button[type='submit']");
    await page.waitForFunction(() => {
      const card = document.querySelector("[data-workbench-card]");
      return card && (card.textContent || "").includes("卡片编辑台");
    }, { timeout: 4000 });
    const changed = await page.evaluate(() => {
      const card = document.querySelector("[data-workbench-card]");
      return { name: card?.innerText.split("\n")[0]?.trim(), icon: card?.querySelector("img")?.getAttribute("src") };
    });
    assert.equal(changed.name, "卡片编辑台", "卡片名字应同步改名");
    assert.match(changed.icon ?? "", /workbench-icon-book\.svg/, "卡片图标应同步换图标");

    // 添加到导航：先把侧栏滚到「更多」不可见处，验证动效前自动回顶
    await page.evaluate(() => {
      const scroller = document.querySelector(".sidebar-scroll");
      const spacer = document.createElement("div");
      spacer.setAttribute("data-test-scroll-spacer", "");
      spacer.style.height = "900px";
      scroller.appendChild(spacer);
      scroller.scrollTop = 400;
    });
    const scrolledAway = await page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      const scroller = document.querySelector(".sidebar-scroll");
      return { scrollTop: scroller.scrollTop, triggerTop: trigger.getBoundingClientRect().top, scrollerTop: scroller.getBoundingClientRect().top };
    });
    assert.ok(scrolledAway.scrollTop > 100 && scrolledAway.triggerTop < scrolledAway.scrollerTop,
      "测试前置：「更多」导航应已滚出侧栏可视区");

    // 纯工作台 icon 飞向侧栏「更多」icon 并替换它；回弹开始的同时换成工作台名称并 550ms 圆角渐变描边扫光
    await openCardMore(page);
    // 记录落地（icon 替换）与扫光出现的时刻，验证「更多 → 工作台名称」与扫光在回弹开始时就同步执行
    await page.evaluate(() => {
      window.__navTiming = {
        landedAt: null, sweepAt: null, labelAtLanding: null, labelDuringSweep: null,
        firstD: "", firstGrad: [], peak: 0,
      };
      window.__sweepLastD = "";
      window.__sweepTimes = [];
      window.__sweepObserver?.disconnect();
      const tick = () => {
        const timing = window.__navTiming;
        const trigger = document.querySelector("[data-sidebar-more-trigger]");
        const target = trigger?.querySelector("span img");
        const flyer = document.querySelector("[data-workbench-nav-fly]");
        if (flyer) timing.peak = Math.max(timing.peak, flyer.getBoundingClientRect().width);
        if (timing.landedAt === null && target?.style.visibility === "hidden") {
          timing.landedAt = performance.now();
          timing.labelAtLanding = trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "";
        }
        const sweep = document.querySelector("[data-workbench-nav-sweep]");
        if (timing.sweepAt === null && sweep) {
          timing.sweepAt = performance.now();
          timing.labelDuringSweep = trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "";
          const beam = sweep.querySelector("[data-workbench-nav-sweep-beam]");
          timing.firstD = beam?.getAttribute("d") ?? "";
          window.__sweepLastD = timing.firstD;
          const strokeRef = beam?.getAttribute("stroke") ?? "";
          const gradId = strokeRef.match(/^url\(#(.+)\)$/)?.[1] ?? "";
          const gradient = gradId ? document.getElementById(gradId) : null;
          timing.firstGrad = gradient ? ["x1", "y1", "x2", "y2"].map(key => gradient.getAttribute(key) ?? "") : [];
          const observer = new MutationObserver(records => {
            const node = records[records.length - 1]?.target ?? document.querySelector("[data-workbench-nav-sweep-beam]");
            if (!node) return;
            window.__sweepLastD = node.getAttribute("d") ?? "";
            window.__sweepTimes.push(performance.now());
          });
          if (beam) observer.observe(beam, { attributes: true, attributeFilter: ["d"] });
          window.__sweepObserver = observer;
        }
        // 回弹 180ms：扫光出现后再采样 ~260ms 足够覆盖回弹峰值
        if (timing.sweepAt !== null && performance.now() - timing.sweepAt > 260) return;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.click('[data-workbench-card-more-item="navigation"]');
    await page.waitForSelector("[data-workbench-nav-fly]", { timeout: 3000 });
    const fly = await page.evaluate(() => {
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = document.querySelector("[data-sidebar-more-trigger] span img");
      const scroller = document.querySelector(".sidebar-scroll");
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      const style = flyer ? getComputedStyle(flyer) : null;
      return {
        tag: flyer?.tagName ?? "",
        icon: flyer?.getAttribute("src") ?? "",
        backgroundImage: style?.backgroundImage ?? "",
        backgroundColor: style?.backgroundColor ?? "",
        targetVisibilityAtStart: target?.style.visibility ?? "",
        scrollTop: scroller.scrollTop,
        triggerTop: trigger?.getBoundingClientRect().top ?? 0,
        scrollerTop: scroller.getBoundingClientRect().top,
        targetRect: target?.getBoundingClientRect().toJSON(),
        labelAtStart: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
      };
    });
    assert.ok(fly.scrollTop <= 1 && fly.triggerTop >= fly.scrollerTop - 1,
      "侧栏应先自动滚回顶部、让「更多」回到可视区后再执行动效");
    assert.notEqual(fly.targetVisibilityAtStart, "hidden", "工作台 icon 未抵达前，「更多」icon 不该提前隐藏");
    assert.equal(fly.tag, "IMG", "飞出的应是纯工作台 icon，不带白色背景容器");
    assert.match(fly.icon, /workbench-icon-book\.svg/, "飞出的应是当前卡片上的图标");
    assert.equal(fly.backgroundImage, "none", "飞出的 icon 不该带背景图");
    assert.equal(fly.backgroundColor, "rgba(0, 0, 0, 0)", "飞出的 icon 不该带白色容器底色");
    assert.equal(fly.labelAtStart, "更多", "图标抵达前「更多」文字不该提前变成工作台名称");
    assert.ok(fly.targetRect && fly.targetRect.width > 0, "侧栏「更多」icon 应可见");
    // 等扫光出现并采样完回弹阶段，验证「更多 → 工作台名称」、回弹与扫光同时开始
    await page.waitForFunction(() => {
      const timing = window.__navTiming;
      return timing?.sweepAt !== null && performance.now() - timing.sweepAt > 260;
    }, { timeout: 3000 });
    const timing = await page.evaluate(() => window.__navTiming);
    assert.ok(timing.landedAt !== null && timing.sweepAt !== null, "应同时记录到落地与扫光出现");
    assert.ok(timing.sweepAt - timing.landedAt >= 0 && timing.sweepAt - timing.landedAt <= 120,
      `描边扫光应与落地回弹同时开始（间隔 ${Math.round(timing.sweepAt - timing.landedAt)}ms）`);
    assert.equal(timing.labelAtLanding, "卡片编辑台", "回弹开始时「更多」文字应换成工作台名称");
    assert.equal(timing.labelDuringSweep, "卡片编辑台", "扫光期间「更多」应显示工作台名称");
    assert.ok(timing.peak > fly.targetRect.width * 1.15,
      `落地应有回弹放大（峰值 ${timing.peak.toFixed(1)}px vs 更多 icon ${fly.targetRect.width}px）`);
    assert.ok(await page.$("[data-workbench-nav-sweep]"), "回弹进行中描边扫光应同时进行");
    const sweep = await page.evaluate(async () => {
      const overlay = document.querySelector("[data-workbench-nav-sweep]");
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      const beam = overlay?.querySelector("[data-workbench-nav-sweep-beam]");
      const strokeRef = beam?.getAttribute("stroke") ?? "";
      const gradId = strokeRef.match(/^url\(#(.+)\)$/)?.[1] ?? "";
      const gradient = gradId ? document.getElementById(gradId) : null;
      const stops = Array.from(gradient?.querySelectorAll("stop") ?? []).map(stop => ({
        offset: stop.getAttribute("offset") ?? "",
        color: stop.getAttribute("stop-color") ?? "",
        opacity: stop.getAttribute("stop-opacity") ?? "",
      }));
      const firstD = window.__navTiming?.firstD ?? "";
      const firstGrad = window.__navTiming?.firstGrad ?? [];
      const secondD = beam?.getAttribute("d") ?? "";
      const secondGrad = gradient ? ["x1", "y1", "x2", "y2"].map(key => gradient.getAttribute(key) ?? "") : [];
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const thirdD = document.querySelector("[data-workbench-nav-sweep-beam]")?.getAttribute("d") ?? secondD;
      const thirdGrad = gradient ? ["x1", "y1", "x2", "y2"].map(key => gradient.getAttribute(key) ?? "") : [];
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = trigger?.querySelector("span img");
      const overlayStyle = overlay ? getComputedStyle(overlay) : null;
      const beamStyle = beam ? getComputedStyle(beam) : null;
      return {
        firstD,
        secondD,
        thirdD,
        firstGrad,
        secondGrad,
        thirdGrad,
        stops,
        label: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
        beamCount: overlay?.querySelectorAll("[data-workbench-nav-sweep-beam]").length ?? 0,
        segmentCount: overlay?.querySelectorAll("[data-workbench-nav-sweep-segment]").length ?? 0,
        strokeWidth: beam?.getAttribute("stroke-width") ?? "",
        stroke: strokeRef,
        beamFill: beam?.getAttribute("fill") ?? "",
        beamFilter: beamStyle?.filter ?? "",
        beamShadow: beamStyle?.boxShadow ?? "",
        haloCount: overlay?.querySelectorAll("[data-workbench-nav-sweep-halo]").length ?? 0,
        overlayBg: overlayStyle?.backgroundImage ?? "",
        scrollTop: document.querySelector(".sidebar-scroll")?.scrollTop ?? -1,
        moreActive: trigger?.hasAttribute("data-active") ?? false,
        moreExpanded: trigger?.getAttribute("aria-expanded") ?? "",
        moreBold: trigger ? getComputedStyle(trigger.querySelector("span:last-child")).fontWeight : "",
        selectedRows: document.querySelectorAll("[data-nav-workbench][data-selected]").length,
        flyerRect: flyer?.getBoundingClientRect().toJSON(),
        targetRect: target?.getBoundingClientRect().toJSON(),
        targetVisibility: target?.style.visibility ?? "",
        overlay: overlay?.getBoundingClientRect().toJSON(),
        trigger: trigger?.getBoundingClientRect().toJSON(),
      };
    });
    assert.ok(sweep.scrollTop <= 1, "飞行和扫光期间侧栏应保持回顶状态，落点不能随滚动漂移");
    assert.equal(sweep.label, "卡片编辑台", "扫光期间「更多」导航项应显示工作台名称");
    assert.equal(sweep.moreActive, false, "描边扫光还没结束时「更多」不该显示选中底色");
    assert.equal(sweep.moreBold, "400", "描边扫光还没结束时「更多」不该加粗选中");
    assert.equal(sweep.selectedRows, 0, "描边扫光还没结束时新工作台不该显示选中底色");
    assert.equal(sweep.beamCount, 1, "描边应由一条连续路径绘制，避免分段接缝抖动");
    assert.equal(sweep.segmentCount, 0, "不应再用 12 段独立 dash 拼接");
    assert.equal(sweep.strokeWidth, "1", "渐变描边应为 1px");
    assert.match(sweep.stroke, /^url\(#workbench-nav-sweep-grad-\d+\)$/, "描边应引用绿→蓝线性渐变");
    assert.equal(sweep.beamFill, "none", "描边只画线，不填充整圈");
    assert.equal(sweep.beamFilter, "none", "不该给描边加模糊柔光");
    assert.equal(sweep.beamShadow, "none", "不该给描边加发光阴影");
    assert.equal(sweep.haloCount, 0, "不该叠加柔光光晕层");
    assert.equal(sweep.overlayBg, "none", "不该给整个边框铺渐变底色");
    assert.deepEqual(sweep.stops.map(s => s.offset), ["0", "0.2", "0.8", "1"], "渐变分布应与 Figma 11273:70013 一致");
    assert.match(sweep.stops[0].color, /56, 227, 138/, "渐变尾端应为绿色");
    assert.equal(sweep.stops[0].opacity, "0", "绿色尾端应渐隐");
    assert.equal(sweep.stops[1].opacity, "1");
    assert.equal(sweep.stops[2].opacity, "1");
    assert.match(sweep.stops[3].color, /30, 99, 245/, "渐变头端应为蓝色");
    assert.equal(sweep.stops[3].opacity, "0", "蓝色头端应渐隐");
    assert.notEqual(sweep.secondD, sweep.firstD, "渐变描边应沿路径持续流动");
    assert.notEqual(sweep.thirdD, sweep.secondD, "渐变描边应沿路径持续流动");
    assert.notEqual(sweep.thirdGrad.join(","), sweep.secondGrad.join(","), "渐变方向应随描边一起移动");
    assert.equal(sweep.firstGrad[1], "0.5", "扫光应从顶边起点开始，而不是从左侧起跑");
    assert.ok(Math.abs(sweep.overlay.left - sweep.trigger.left) <= 2
      && Math.abs(sweep.overlay.top - sweep.trigger.top) <= 2
      && Math.abs(sweep.overlay.width - sweep.trigger.width) <= 2, "扫光应沿着侧栏「更多」导航项边缘");
    // 工作台 icon 应与「更多」icon 等大、中心精确落在它上面并替换显示，扫光期间还不消失
    assert.ok(Math.abs(sweep.flyerRect.width - sweep.targetRect.width) <= 2,
      `落地图标应与「更多」icon 等大（${sweep.flyerRect.width} vs ${sweep.targetRect.width}）`);
    assert.equal(sweep.targetVisibility, "hidden", "飞入的图标到位后应替换「更多」icon");
    const flyerX = sweep.flyerRect.left + sweep.flyerRect.width / 2;
    const flyerY = sweep.flyerRect.top + sweep.flyerRect.height / 2;
    const targetX = sweep.targetRect.left + sweep.targetRect.width / 2;
    const targetY = sweep.targetRect.top + sweep.targetRect.height / 2;
    assert.ok(Math.abs(flyerX - targetX) <= 3 && Math.abs(flyerY - targetY) <= 3,
      `飞入图标应停在「更多」icon 上（${flyerX},${flyerY} vs ${targetX},${targetY}）`);
    await page.waitForFunction(() => !document.querySelector("[data-workbench-nav-fly]")
      && !document.querySelector("[data-workbench-nav-sweep]")
      && document.querySelector("[data-sidebar-more-trigger] span img")?.style.visibility !== "hidden", { timeout: 3000 });
    // 扫光沿圆角绕行后停在左侧边缘（x≈0.5, y≈8.2），且持续时间约 550ms
    const sweepEnd = await page.evaluate(() => {
      window.__sweepObserver?.disconnect();
      const times = window.__sweepTimes ?? [];
      return {
        d: window.__sweepLastD ?? "",
        duration: times.length > 1 ? times[times.length - 1] - times[0] : 0,
      };
    });
    const endNumbers = (sweepEnd.d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const endX = endNumbers[endNumbers.length - 2];
    const endY = endNumbers[endNumbers.length - 1];
    assert.ok(sweepEnd.d.includes("A 7.5 7.5 0 0 1"),
      "渐变描边应沿圆角路径弯曲，而非一根刚性直条");
    assert.ok(Math.abs(endX - 0.5) <= 1.2 && Math.abs(endY - 8.22) <= 2,
      `扫光应沿圆角绕行后停在左侧边缘（终点 ${endX},${endY}）`);
    assert.ok(sweepEnd.duration > 300 && sweepEnd.duration < 900,
      `扫光应持续约 550ms（实际 ${Math.round(sweepEnd.duration)}ms）`);
    // 扫光结束当帧仍保持工作台名称，再过约 400ms 才变回「更多」
    const revert = await page.evaluate(() => new Promise(resolve => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      const labelEl = trigger?.querySelector("span:last-child");
      const initial = labelEl?.textContent?.trim() ?? "";
      const started = performance.now();
      const tick = () => {
        const label = labelEl?.textContent?.trim() ?? "";
        if (label !== initial) {
          resolve({ initial, label, elapsed: performance.now() - started });
          return;
        }
        if (performance.now() - started > 1500) {
          resolve({ initial, label, elapsed: -1, timeout: true });
          return;
        }
        requestAnimationFrame(tick);
      };
      tick();
    }));
    assert.equal(revert.initial, "卡片编辑台", "扫光结束当帧文字仍应保持工作台名称");
    assert.equal(revert.label, "更多", "延时后文字应变回「更多」");
    assert.ok(!revert.timeout && revert.elapsed >= 220 && revert.elapsed <= 900,
      `扫光结束后应再停约 400ms 才变回「更多」（实际 ${Math.round(revert.elapsed)}ms）`);
    // 动效结束后只高亮「更多」行，不默认展开浮层
    const moreSelected = await page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      return {
        active: trigger?.hasAttribute("data-active") ?? false,
        bold: getComputedStyle(trigger?.querySelector("span:last-child") ?? trigger).fontWeight,
        label: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
        expanded: trigger?.getAttribute("aria-expanded") ?? "",
        panel: document.querySelector("[data-sidebar-more-nav]"),
      };
    });
    assert.ok(moreSelected.active, "动效结束后「更多」应被自动选中");
    assert.equal(moreSelected.label, "更多", "描边动画结束后文字应从工作台名称变回「更多」");
    assert.equal(moreSelected.bold, "500", "选中态「更多」文字应加粗");
    assert.equal(moreSelected.expanded, "false", "动效结束后不该默认展开「更多」浮层");
    assert.equal(moreSelected.panel, null, "动效结束后不该默认展开看板浮层");
    // hover「更多」展开浮层时，刚挂进来的工作台应是选中态
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector("[data-sidebar-more-nav]", { timeout: 3000 });
    const selectedWorkbench = await page.evaluate(() => {
      const node = document.querySelector("[data-nav-workbench][data-selected]");
      return {
        text: node?.textContent ?? "",
        bg: node ? getComputedStyle(node).backgroundColor : "",
        bold: node ? getComputedStyle(node.querySelector("span")).fontWeight : "",
      };
    });
    assert.ok(selectedWorkbench.text.includes("卡片编辑台"), "hover「更多」时新挂入的工作台应被选中");
    assert.equal(selectedWorkbench.bg, "rgba(24, 24, 24, 0.05)", "选中的工作台行应有高亮底色");
    assert.equal(selectedWorkbench.bold, "500", "选中的工作台行文字应加粗");
    await page.evaluate(() => document.querySelector("[data-test-scroll-spacer]")?.remove());
    // 添加到导航后不再弹「已添加到导航菜单「更多」中 / 自定义导航」toast
    const toastAfterAdd = await page.evaluate(() => document.body.innerText.includes("已添加到导航菜单"));
    assert.equal(toastAfterAdd, false, "添加到导航后不应再弹出「已添加到导航菜单」toast");
    await openCardMore(page);
    const navLabel = await page.$eval('[data-workbench-card-more-item="navigation"]', node => (node.textContent || "").trim());
    assert.equal(navLabel, "取消导航", "已加入导航后菜单应显示「取消导航」");

    // 取消工作台导航：任务回到原位置，行高 0→40px 撑开（下方任务往下落）+ 名称透明度 0%→100%，错帧并行
    await startTaskMotionSampler(page, { target: TASK_TITLE, lower: LOWER_TASK_TITLE });
    await page.click('[data-workbench-card-more-item="navigation"]');
    const enterFrames = await collectTaskMotion(page);
    const enterPresent = enterFrames.filter(frame => frame.target);
    assert.ok(enterPresent.length >= 8, `应采样到任务行展开过程（${enterPresent.length} 帧）`);
    const enterFirst = enterPresent[0];
    const enterLast = enterPresent[enterPresent.length - 1];
    assert.ok(enterFirst.target.height <= 16, `任务回到列表应从行高 0 开始撑开（首帧 ${enterFirst.target.height.toFixed(1)}px）`);
    assert.ok(enterFirst.target.titleOpacity <= 0.15, `首帧任务名应接近透明（${enterFirst.target.titleOpacity}）`);
    assert.ok(enterLast.target.height >= 39.5 && enterLast.target.titleOpacity >= 0.99, "结束后行高应为 40px、名称应完全不透明");
    const enterRowFrame = enterPresent.find(frame => frame.target.anim === "sidebar-task-row-enter");
    assert.ok(enterRowFrame, "行高应使用 sidebar-task-row-enter 动画");
    assert.equal(cssMs(enterRowFrame.target.delay), 0, "行高展开不应延迟");
    assert.equal(cssMs(enterRowFrame.target.duration), 400, "行高展开应为 400ms");
    const enterTitleFrame = enterPresent.find(frame => frame.target.title?.anim === "sidebar-task-title-enter");
    assert.ok(enterTitleFrame, "任务名应使用 sidebar-task-title-enter 动画");
    assert.equal(cssMs(enterTitleFrame.target.title.delay), 80, "任务名淡入应延迟 80ms 错帧");
    assert.equal(cssMs(enterTitleFrame.target.title.duration), 400, "任务名淡入应为 400ms");
    const enterRowStart = enterPresent.find(frame => frame.target.height > 0.5);
    const enterTitleStart = enterPresent.find(frame => (frame.target.titleOpacity ?? 0) > 0.02);
    assert.ok(enterRowStart && enterTitleStart, "应采样到行高与名称的开始时刻");
    assert.ok(enterTitleStart.t - enterRowStart.t >= 40,
      `名称淡入应晚于行高展开约 80ms（实际 ${Math.round(enterTitleStart.t - enterRowStart.t)}ms）`);
    const enterParallel = enterPresent.find(frame => frame.target.height > 2 && frame.target.height < 38
      && frame.target.titleOpacity > 0.05 && frame.target.titleOpacity < 0.95);
    assert.ok(enterParallel, "行高与名称应同时在动画中（并行错帧，而非一个执行完再执行下一个）");
    const enterAnimated = enterPresent.filter(frame => frame.target.anim !== "none");
    const enterTotal = enterAnimated[enterAnimated.length - 1].t - enterAnimated[0].t;
    assert.ok(enterTotal >= 340 && enterTotal <= 680, `整段进入动画应约 480ms（400ms + 80ms 错帧，实测 ${Math.round(enterTotal)}ms）`);
    const enterLowerBefore = enterFrames.find(frame => !frame.target && frame.lowerTop != null)?.lowerTop;
    const enterLowerAfter = [...enterFrames].reverse().find(frame => frame.lowerTop != null)?.lowerTop;
    assert.ok(enterLowerBefore != null && enterLowerAfter != null, "应采样到下方任务的位置");
    assert.ok(enterLowerAfter - enterLowerBefore >= 36 && enterLowerAfter - enterLowerBefore <= 44,
      `下方任务应随任务回到原位置往下落 40px（实际 ${(enterLowerAfter - enterLowerBefore).toFixed(1)}px）`);
    assert.equal(await page.evaluate(() => document.querySelectorAll("[data-sidebar-task-enter]").length), 0,
      "进入动画结束后应清理临时动画标记");

    // 删除任务：名称 100%→0% 淡出 + 行高 40→0 收起（下方任务往上挪），错帧并行；ghost 动画后移除
    const rowHandle = await page.evaluateHandle(title => {
      const rows = [...document.querySelectorAll('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row]')];
      return rows.find(row => (row.querySelector("p")?.textContent || "").trim() === title) ?? null;
    }, TASK_TITLE);
    assert.ok(rowHandle.asElement(), "应能定位待删除任务行");
    await rowHandle.asElement().hover();
    await page.waitForSelector('button[aria-label="任务更多操作"]', { timeout: 4000 });
    assert.ok(await clickAria(page, "任务更多操作"), "应能打开任务操作菜单");
    assert.ok(await clickText(page, "删除"), "应能点删除");
    await page.waitForFunction(() => document.body.innerText.includes("确定删除此任务？"), { timeout: 4000 });

    await startTaskMotionSampler(page, { target: TASK_TITLE, lower: LOWER_TASK_TITLE });
    assert.ok(await clickText(page, "确定"), "应能确认删除");
    const exitFrames = await collectTaskMotion(page);
    const ghostFrames = exitFrames.filter(frame => frame.ghost);
    assert.ok(ghostFrames.length >= 8, `应采样到删除退出动画（${ghostFrames.length} 帧）`);
    const firstGhost = ghostFrames[0];
    const lastGhost = ghostFrames[ghostFrames.length - 1];
    assert.equal(firstGhost.ghost.text, TASK_TITLE, "退出中的 ghost 行应是被删除任务的名称");
    assert.equal(firstGhost.ghost.domText, "", "ghost 标题只做视觉残影，不应进入 DOM 文本");
    assert.ok(firstGhost.ghost.titleOpacity >= 0.85, `删除开始时任务名应从接近 100% 不透明开始淡出（${firstGhost.ghost.titleOpacity}）`);
    assert.ok(firstGhost.ghost.row.height >= 38, `行收起前应先保持 40px 高度（${firstGhost.ghost.row.height}）`);
    assert.ok(lastGhost.ghost.titleOpacity <= 0.05 && lastGhost.ghost.row.height <= 2,
      "退出结束时名称应完全透明、行高应收到 0");
    assert.equal(firstGhost.ghost.ariaHidden, "true", "退出中的 ghost 行应对读屏隐藏");
    assert.equal(firstGhost.ghost.pointerEvents, "none", "退出中的 ghost 行不应拦截交互");
    const exitTitleFrame = ghostFrames.find(frame => frame.ghost.title?.anim === "sidebar-task-title-exit");
    assert.ok(exitTitleFrame, "任务名应使用 sidebar-task-title-exit 动画");
    assert.equal(cssMs(exitTitleFrame.ghost.title.delay), 0, "任务名淡出不应延迟");
    assert.equal(cssMs(exitTitleFrame.ghost.title.duration), 400, "任务名淡出应为 400ms");
    const exitRowFrame = ghostFrames.find(frame => frame.ghost.row.anim === "sidebar-task-row-exit");
    assert.ok(exitRowFrame, "行高应使用 sidebar-task-row-exit 动画");
    assert.equal(cssMs(exitRowFrame.ghost.row.delay), 80, "行高收起应延迟 80ms 错帧");
    assert.equal(cssMs(exitRowFrame.ghost.row.duration), 400, "行高收起应为 400ms");
    const exitTitleDrop = ghostFrames.find(frame => frame.ghost.titleOpacity < 0.95);
    const exitRowDrop = ghostFrames.find(frame => frame.ghost.row.height < 39.5);
    assert.ok(exitTitleDrop && exitRowDrop, "应采样到名称与行高的开始变化时刻");
    assert.ok(exitRowDrop.t - exitTitleDrop.t >= 40,
      `行高收起应晚于名称淡出约 80ms（实际 ${Math.round(exitRowDrop.t - exitTitleDrop.t)}ms）`);
    const exitParallel = ghostFrames.find(frame => frame.ghost.titleOpacity < 0.9 && frame.ghost.titleOpacity > 0.05
      && frame.ghost.row.height < 39 && frame.ghost.row.height > 1.5);
    assert.ok(exitParallel, "名称淡出与行高收起应同时在动画中（并行错帧）");
    const ghostDuration = lastGhost.t - firstGhost.t;
    assert.ok(ghostDuration >= 380 && ghostDuration <= 700, `ghost 退出应约 480ms 后移除（实测 ${Math.round(ghostDuration)}ms）`);
    const exitLowerBefore = exitFrames.find(frame => frame.lowerTop != null)?.lowerTop;
    const exitLowerAfter = [...exitFrames].reverse().find(frame => frame.lowerTop != null)?.lowerTop;
    assert.ok(exitLowerBefore != null && exitLowerAfter != null, "应采样到下方任务的位置");
    assert.ok(exitLowerBefore - exitLowerAfter >= 36 && exitLowerBefore - exitLowerAfter <= 44,
      `下方任务应随任务删除往上挪 40px（实际 ${(exitLowerBefore - exitLowerAfter).toFixed(1)}px）`);
    const afterDelete = await page.evaluate((lowerTitle) => {
      const rows = [...document.querySelectorAll('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row]')];
      const lower = rows.find(row => (row.querySelector("p")?.textContent || "").trim() === lowerTitle) ?? null;
      return {
        ghosts: document.querySelectorAll("[data-sidebar-task-ghost]").length,
        rows: rows.map(row => (row.querySelector("p")?.textContent || "").trim()),
        lowerHeight: lower ? lower.getBoundingClientRect().height : 0,
      };
    }, LOWER_TASK_TITLE);
    assert.equal(afterDelete.ghosts, 0, "退出动画结束后应移除 ghost 行");
    assert.equal(afterDelete.rows.length, initialTitles.length - 1, "任务列表应恰好少掉被删除的这一条");
    assert.ok(!afterDelete.rows.includes(TASK_TITLE), "被删除的任务应从任务列表消失");
    assert.ok(afterDelete.rows.includes(LOWER_TASK_TITLE), "下方任务应保留在列表中");
    assert.ok(Math.abs(afterDelete.lowerHeight - 40) <= 1, "下方任务最终应保持 40px 行高");

    assert.deepEqual(mock.errors, [], "不该有 JS 报错");
  });
});

test("侧栏收起后添加到导航：纯 icon 飞向顶栏展开按钮，显示 500ms 后与目标 icon 交叉淡出", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await buildWorkbenchCard(page, mock);
    await page.click('[aria-label="收起侧边栏"]');
    await page.waitForFunction(() => {
      const shell = document.querySelector(".sidebar-shell");
      return shell && shell.getBoundingClientRect().width === 0
        && document.querySelector("[data-sidebar-expand-trigger] img");
    }, { timeout: 4000 });
    await openCardMore(page);
    // 收起态不应触发边框扫光
    await page.evaluate(() => {
      window.__sawSweep = false;
      window.__sweepWatch?.disconnect();
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element && (node.matches("[data-workbench-nav-sweep]") || node.querySelector("[data-workbench-nav-sweep]"))) {
              window.__sawSweep = true;
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      window.__sweepWatch = observer;
    });
    await page.click('[data-workbench-card-more-item="navigation"]');
    await page.waitForSelector("[data-workbench-nav-fly]", { timeout: 3000 });
    const start = await page.evaluate(() => {
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = document.querySelector("[data-sidebar-expand-trigger] img");
      return {
        tag: flyer?.tagName ?? "",
        icon: flyer?.getAttribute("src") ?? "",
        targetSrc: target?.getAttribute("data-icon-source") ?? target?.getAttribute("src") ?? "",
        targetOpacity: target ? getComputedStyle(target).opacity : "",
      };
    });
    assert.equal(start.tag, "IMG", "飞出的应是纯工作台 icon，不带白色容器");
    assert.match(start.icon, /workbench-icon-app\.svg/, "飞出的应是当前卡片上的图标");
    assert.match(start.targetSrc, /0c886\.svg/, "侧栏收起后应飞向顶栏的展开侧边栏 icon");
    assert.equal(start.targetOpacity, "1", "工作台 icon 抵达前，展开按钮 icon 不应提前隐藏");

    // 飞行 + 回弹结束后才替换目标 icon（opacity 0）
    await page.waitForFunction(() => {
      const target = document.querySelector("[data-sidebar-expand-trigger] img");
      return target?.style.opacity === "0" && document.querySelector("[data-workbench-nav-fly]");
    }, { timeout: 3000 });
    const landed = await page.evaluate(() => {
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = document.querySelector("[data-sidebar-expand-trigger] img");
      return {
        flyerRect: flyer?.getBoundingClientRect().toJSON(),
        targetRect: target?.getBoundingClientRect().toJSON(),
        flyerOpacity: flyer ? getComputedStyle(flyer).opacity : "",
        targetOpacity: target ? getComputedStyle(target).opacity : "",
      };
    });
    const flyerX = landed.flyerRect.left + landed.flyerRect.width / 2;
    const flyerY = landed.flyerRect.top + landed.flyerRect.height / 2;
    const targetX = landed.targetRect.left + landed.targetRect.width / 2;
    const targetY = landed.targetRect.top + landed.targetRect.height / 2;
    assert.ok(Math.abs(flyerX - targetX) <= 3 && Math.abs(flyerY - targetY) <= 3,
      `飞入 icon 应停在顶栏展开按钮 icon 上（${flyerX},${flyerY} vs ${targetX},${targetY}）`);
    assert.ok(Math.abs(landed.flyerRect.width - landed.targetRect.width) <= 2, "落地 icon 应与目标 icon 等大");
    assert.equal(landed.flyerOpacity, "1", "抵达后工作台 icon 应完全显示");
    assert.equal(landed.targetOpacity, "0", "目标 icon 应被临时顶替为 0%");

    // 记录停留与淡出：前 350ms 内仍保持 100% 显示，随后 flyer 100%→0% 且目标 icon 0%→100%
    const handoff = await page.evaluate(() => new Promise(resolve => {
      const samples = [];
      const started = performance.now();
      const tick = () => {
        const flyer = document.querySelector("[data-workbench-nav-fly]");
        const target = document.querySelector("[data-sidebar-expand-trigger] img");
        samples.push({
          t: performance.now() - started,
          flyer: flyer ? parseFloat(getComputedStyle(flyer).opacity) : null,
          target: target ? parseFloat(getComputedStyle(target).opacity) : null,
        });
        if (!flyer) resolve({ samples, elapsed: performance.now() - started });
        else if (performance.now() - started > 2000) resolve({ samples, elapsed: performance.now() - started, timeout: true });
        else requestAnimationFrame(tick);
      };
      tick();
    }));
    assert.ok(!handoff.timeout, "交叉淡出应在 2 秒内完成");
    const early = handoff.samples.filter(s => s.t <= 320);
    assert.ok(early.length > 0 && early.every(s => s.flyer === 1 && s.target === 0),
      "工作台 icon 抵达后应先完整显示约 500ms");
    assert.ok(handoff.samples.some(s => s.flyer !== null && s.flyer > 0 && s.flyer < 1
      && s.target !== null && s.target > 0 && s.target < 1),
    "淡出时新 icon 应从 100% 降到 0%，同时原 icon 从 0% 升到 100%");
    const finalOpacity = await page.evaluate(() => {
      const target = document.querySelector("[data-sidebar-expand-trigger] img");
      return {
        opacity: target ? getComputedStyle(target).opacity : "",
        inline: target?.style.opacity ?? "",
      };
    });
    assert.equal(finalOpacity.opacity, "1", "动效结束后目标 icon 应恢复为 100% 可见");
    assert.equal(finalOpacity.inline, "", "动效结束后不应残留内联 opacity");
    const sawSweep = await page.evaluate(() => {
      window.__sweepWatch?.disconnect();
      return window.__sawSweep;
    });
    assert.equal(sawSweep, false, "侧栏收起时只播放飞行弹性动画，不应触发边框扫光");

    // 第二段：点开侧边栏后不飞行，工作台 icon 直接顶替「更多」icon、换名并立即扫光
    await page.click('[aria-label="展开侧边栏"]');
    await page.waitForFunction(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      return trigger?.querySelector("span:last-child")?.textContent?.trim() === "项目管理台"
        && Boolean(document.querySelector("[data-workbench-nav-sweep]"));
    }, { timeout: 4000 });
    const secondSweep = await page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      const overlay = document.querySelector("[data-workbench-nav-sweep]");
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = trigger?.querySelector("span img");
      return {
        flyerTag: flyer?.tagName ?? "",
        flyerIcon: flyer?.getAttribute("src") ?? "",
        flyerRect: flyer?.getBoundingClientRect().toJSON(),
        targetRect: target?.getBoundingClientRect().toJSON(),
        label: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
        shellWidth: document.querySelector(".sidebar-shell")?.getBoundingClientRect().width ?? 0,
        overlayLeft: overlay?.getBoundingClientRect().left ?? -1,
        triggerLeft: trigger?.getBoundingClientRect().left ?? -2,
        targetVisibility: target?.style.visibility ?? "",
      };
    });
    assert.ok(secondSweep.shellWidth > 100, "应先展开侧栏再开始第二段");
    assert.equal(secondSweep.flyerTag, "IMG", "第二段应直接显示纯工作台 icon");
    assert.match(secondSweep.flyerIcon, /workbench-icon-app\.svg/, "第二段顶替的是当前工作台 icon");
    assert.equal(secondSweep.targetVisibility, "hidden", "第二段开始即隐藏原「更多」icon");
    const secondFlyerX = secondSweep.flyerRect.left + secondSweep.flyerRect.width / 2;
    const secondFlyerY = secondSweep.flyerRect.top + secondSweep.flyerRect.height / 2;
    const secondTargetX = secondSweep.targetRect.left + secondSweep.targetRect.width / 2;
    const secondTargetY = secondSweep.targetRect.top + secondSweep.targetRect.height / 2;
    assert.ok(Math.abs(secondFlyerX - secondTargetX) <= 3 && Math.abs(secondFlyerY - secondTargetY) <= 3,
      "第二段不飞行：工作台 icon 应直接出现在「更多」icon 上");
    assert.ok(Math.abs(secondSweep.overlayLeft - secondSweep.triggerLeft) <= 2,
      "第二段扫光应沿侧栏「更多」项边缘");

    await page.waitForFunction(() => !document.querySelector("[data-workbench-nav-fly]")
      && !document.querySelector("[data-workbench-nav-sweep]"), { timeout: 4000 });
    const afterSweep = await page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      return {
        label: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
        targetVisibility: trigger?.querySelector("span img")?.style.visibility ?? "",
      };
    });
    assert.equal(afterSweep.label, "项目管理台", "第二段扫光结束当帧文字仍保持工作台名称");
    assert.notEqual(afterSweep.targetVisibility, "hidden", "第二段扫光结束后应恢复「更多」原 icon");
    await page.waitForFunction(() => document.querySelector("[data-sidebar-more-trigger] span:last-child")?.textContent?.trim() === "更多", { timeout: 2000 });
    const secondDone = await page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      return {
        active: trigger?.hasAttribute("data-active") ?? false,
        label: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
      };
    });
    assert.equal(secondDone.label, "更多", "第二段扫光结束约 400ms 后文字应恢复成「更多」");
    assert.ok(secondDone.active, "第二段结束后「更多」应处于选中态");
    assert.deepEqual(mock.errors, [], "不该有 JS 报错");
  });
});

test("窄屏汉堡菜单：添加到导航时 icon 飞向顶栏「展开导航」按钮，淡出后目标 icon 复原", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await buildWorkbenchCard(page, mock);
    // 窄屏（<640）生成工作台后先展示铺满页，点返回回到对话再操作回答里的卡片
    await page.waitForSelector("[data-workbench-compact-back]", { timeout: 4000 });
    await page.click("[data-workbench-compact-back]");
    await page.waitForFunction(() => {
      const chat = document.querySelector(".chat-pane");
      return chat && getComputedStyle(chat).display !== "none"
        && Math.round(chat.getBoundingClientRect().width) === window.innerWidth;
    }, { timeout: 4000 });
    await sleep(450);
    await openCardMore(page);
    await page.evaluate(() => {
      window.__sawSweep = false;
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element && (node.matches("[data-workbench-nav-sweep]") || node.querySelector("[data-workbench-nav-sweep]"))) {
              window.__sawSweep = true;
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      window.__sweepWatch = observer;
    });
    await page.click('[data-workbench-card-more-item="navigation"]');
    await page.waitForSelector("[data-workbench-nav-fly]", { timeout: 3000 });
    const start = await page.evaluate(() => {
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = document.querySelector('button[aria-label="展开导航"] img');
      return {
        tag: flyer?.tagName ?? "",
        targetSrc: target?.getAttribute("data-icon-source") ?? target?.getAttribute("src") ?? "",
        targetOpacity: target ? getComputedStyle(target).opacity : "",
      };
    });
    assert.equal(start.tag, "IMG", "飞出的应是纯工作台 icon，不带白色容器");
    assert.match(start.targetSrc, /81b0c\.svg/, "窄屏应飞向顶栏汉堡菜单「展开导航」icon");
    assert.equal(start.targetOpacity, "1", "工作台 icon 抵达前，汉堡 icon 不应提前隐藏");

    // 落地后：工作台 icon 停在与汉堡 icon 同一位置、等大，汉堡 icon 临时置 0
    await page.waitForFunction(() => {
      const target = document.querySelector('button[aria-label="展开导航"] img');
      return target?.style.opacity === "0" && document.querySelector("[data-workbench-nav-fly]");
    }, { timeout: 3000 });
    const landed = await page.evaluate(() => {
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = document.querySelector('button[aria-label="展开导航"] img');
      return {
        flyerRect: flyer?.getBoundingClientRect().toJSON(),
        targetRect: target?.getBoundingClientRect().toJSON(),
      };
    });
    const flyerX = landed.flyerRect.left + landed.flyerRect.width / 2;
    const flyerY = landed.flyerRect.top + landed.flyerRect.height / 2;
    const targetX = landed.targetRect.left + landed.targetRect.width / 2;
    const targetY = landed.targetRect.top + landed.targetRect.height / 2;
    assert.ok(Math.abs(flyerX - targetX) <= 3 && Math.abs(flyerY - targetY) <= 3,
      `飞入 icon 应停在汉堡菜单 icon 上（${flyerX},${flyerY} vs ${targetX},${targetY}）`);
    assert.ok(Math.abs(landed.flyerRect.width - landed.targetRect.width) <= 2, "落地 icon 应与汉堡 icon 等大");

    // 等待显示 500ms 后交叉淡出并清理
    await page.waitForFunction(() => !document.querySelector("[data-workbench-nav-fly]"), { timeout: 3000 });
    const end = await page.evaluate(() => {
      const target = document.querySelector('button[aria-label="展开导航"] img');
      window.__sweepWatch?.disconnect();
      return {
        opacity: target ? getComputedStyle(target).opacity : "",
        inline: target?.style.opacity ?? "",
        sawSweep: window.__sawSweep,
      };
    });
    assert.equal(end.opacity, "1", "动效结束后汉堡 icon 应恢复为 100% 可见");
    assert.equal(end.inline, "", "动效结束后不应残留内联 opacity");
    assert.equal(end.sawSweep, false, "汉堡菜单场景只播放飞行弹性动画，不应触发边框扫光");

    // 第二段：点开汉堡抽屉后，工作台 icon 飞入侧栏「更多」，换名 + 扫光 + 延时恢复
    await page.click('button[aria-label="展开导航"]');
    await page.waitForFunction(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      return trigger?.querySelector("span:last-child")?.textContent?.trim() === "项目管理台"
        && Boolean(document.querySelector("[data-workbench-nav-sweep]"));
    }, { timeout: 4000 });
    const secondSweep = await page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      const overlay = document.querySelector("[data-workbench-nav-sweep]");
      const flyer = document.querySelector("[data-workbench-nav-fly]");
      const target = trigger?.querySelector("span img");
      return {
        flyerTag: flyer?.tagName ?? "",
        flyerIcon: flyer?.getAttribute("src") ?? "",
        flyerRect: flyer?.getBoundingClientRect().toJSON(),
        targetRect: target?.getBoundingClientRect().toJSON(),
        label: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
        targetVisibility: target?.style.visibility ?? "",
        overlayLeft: overlay?.getBoundingClientRect().left ?? -1,
        triggerLeft: trigger?.getBoundingClientRect().left ?? -2,
      };
    });
    assert.equal(secondSweep.flyerTag, "IMG", "第二段应直接显示纯工作台 icon");
    assert.match(secondSweep.flyerIcon, /workbench-icon-app\.svg/, "第二段顶替的是当前工作台 icon");
    assert.equal(secondSweep.label, "项目管理台", "抽屉侧栏「更多」行应临时显示工作台名称");
    assert.equal(secondSweep.targetVisibility, "hidden", "第二段开始即隐藏原「更多」icon");
    const secondFlyerX = secondSweep.flyerRect.left + secondSweep.flyerRect.width / 2;
    const secondFlyerY = secondSweep.flyerRect.top + secondSweep.flyerRect.height / 2;
    const secondTargetX = secondSweep.targetRect.left + secondSweep.targetRect.width / 2;
    const secondTargetY = secondSweep.targetRect.top + secondSweep.targetRect.height / 2;
    assert.ok(Math.abs(secondFlyerX - secondTargetX) <= 3 && Math.abs(secondFlyerY - secondTargetY) <= 3,
      "第二段不飞行：工作台 icon 应直接出现在「更多」icon 上");
    assert.ok(Math.abs(secondSweep.overlayLeft - secondSweep.triggerLeft) <= 2,
      "抽屉内扫光应沿「更多」导航项边缘");
    await page.waitForFunction(() => !document.querySelector("[data-workbench-nav-fly]")
      && !document.querySelector("[data-workbench-nav-sweep]"), { timeout: 4000 });
    await page.waitForFunction(() => document.querySelector("[data-sidebar-more-trigger] span:last-child")?.textContent?.trim() === "更多", { timeout: 2000 });
    const secondDone = await page.evaluate(() => {
      const trigger = document.querySelector("[data-sidebar-more-trigger]");
      return {
        label: trigger?.querySelector("span:last-child")?.textContent?.trim() ?? "",
        active: trigger?.hasAttribute("data-active") ?? false,
      };
    });
    assert.equal(secondDone.label, "更多", "第二段结束后文字应恢复成「更多」");
    assert.ok(secondDone.active, "第二段结束后「更多」应处于选中态");
    assert.deepEqual(mock.errors, [], "不该有 JS 报错");
  });
});

test("卡片更多 → 删除：确认后卡片留在原位转成「已删除」状态，不再可点", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await buildWorkbenchCard(page, mock);
    const normalTitleWeight = await page.evaluate(() => {
      const card = document.querySelector("[data-workbench-card]");
      const title = [...card.querySelectorAll("span")].find(node => (node.textContent || "").trim() === "项目管理台");
      return title ? getComputedStyle(title).fontWeight : "";
    });
    assert.equal(normalTitleWeight, "400", "工作台卡片名称不加粗");
    await openCardMore(page);
    await page.click('[data-workbench-card-more-item="delete"]');
    await page.waitForSelector('[role="dialog"]', { timeout: 4000 });
    assert.ok((await page.$eval('[role="dialog"]', node => node.textContent || "")).includes("确定删除？"));
    await page.click("[data-workbench-card-delete-confirm]");
    await page.waitForFunction(() => Boolean(document.querySelector("[data-workbench-card][data-workbench-deleted]")), { timeout: 4000 });
    assert.equal(await page.$eval("[data-workbench-card][data-workbench-deleted] [data-workbench-card-icon]",el=>getComputedStyle(el).opacity),"0.3");
    const deletedState = await page.evaluate(() => {
      const card = document.querySelector("[data-workbench-card]");
      if (!card) return null;
      const spans = card.querySelectorAll("span");
      const title = [...spans].find(node => (node.textContent || "").trim() === "项目管理台");
      const subtitle = [...spans].find(node => (node.textContent || "").trim() === "已删除");
      return {
        role: card.getAttribute("role") ?? "",
        ariaDisabled: card.getAttribute("aria-disabled") ?? "",
        tabIndex: card.tabIndex,
        cursor: getComputedStyle(card).cursor,
        titleColor: title ? getComputedStyle(title).color : "",
        titleDecoration: title ? getComputedStyle(title).textDecorationLine : "",
        titleWeight: title ? getComputedStyle(title).fontWeight : "",
        subtitle: subtitle?.textContent?.trim() ?? "",
        hasMore: Boolean(card.querySelector("[data-workbench-card-more]")),
      };
    });
    assert.ok(deletedState, "删除后卡片应保留在原位");
    assert.equal(deletedState.role, "", "已删除卡片不再是可点击按钮");
    assert.equal(deletedState.ariaDisabled, "true", "已删除卡片应标记 aria-disabled");
    assert.equal(deletedState.tabIndex, -1, "已删除卡片不再参与键盘聚焦");
    assert.equal(deletedState.cursor, "default", "已删除卡片显示默认光标");
    assert.equal(deletedState.titleWeight, "400", "工作台卡片名称不加粗");
    assert.equal(deletedState.titleColor, "rgba(24, 24, 24, 0.26)", "已删除卡片标题降到 26% 黑");
    assert.equal(deletedState.titleDecoration, "line-through");
    assert.equal(deletedState.subtitle, "已删除", "副标题换成「已删除」");
    assert.equal(deletedState.hasMore, false, "已删除卡片不再显示「更多」");
    // 点击已删除卡片不应重新打开面板
    await page.click("[data-workbench-card]");
    await sleep(300);
    assert.equal(await page.$("[data-workbench-panel-fullscreen]"), null, "点击已删除卡片不应展开工作台");
    assert.deepEqual(mock.errors, [], "不该有 JS 报错");
  });
});

