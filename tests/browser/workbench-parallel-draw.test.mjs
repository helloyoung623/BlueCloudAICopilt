// Real component trees, real Chrome animations, mocked same-origin streaming only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickAria, sendMessage, waitForPause, withPage, sleep } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { buildProjectBoardSpec } from "../../server/project-board-spec.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });
const spec = buildProjectBoardSpec();
const doc = { name: spec.title, purpose: spec.purpose, modules: [] };
const overlays = "[data-module-draw], [data-workbench-cursor], [data-ink-pending], [data-ink-drawing], [data-shell-pending]";
// Wait for the actual composer rather than the fixture's additional fixed sleep.
const readyOptions = { isolated: true, skipSplash: true, ready: page => page.waitForSelector(CHAT_TEXTAREA) };

async function start(page, mock) {
  assert.ok(await clickAria(page, "启用构建工作台"));
  mock.hold({ summary: "正在编排工作台页面", title: "工作台构建" });
  assert.ok(await sendMessage(page, "帮我搭建一个项目看板"));
  const session = await mock.waitForSession();
  await waitForPause(page);
  session.startWorkbench();
  await page.waitForSelector("[data-workbench-loading] canvas");
  return session;
}
function finish(session) {
  session.finishWorkbench(spec.title);
  session.workbenchBuild(doc, spec);
  session.beginAnswer("<p>项目看板已完成。</p>");
  session.finish();
}

test("丰富工作台的多个真实容器并行起框，随后二十多个独立子元素同步绘制，缩放与手动滚动不打断", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await page.setViewport({ width: 2560, height: 1600 });
    const session = await start(page, mock);
    // 配置宽视口，确保实际组件在同一屏中，不凭空创建闲置指针。
    session.workbenchPreview({ title: spec.title, spec });
    await page.waitForFunction(() => {
      const frames = document.querySelectorAll("[data-module-draw]").length;
      return frames >= 2 && frames <= 4 && document.querySelectorAll("[data-shell-pending]").length >= 8;
    });
    const frames = await page.$$eval("[data-module-draw]", nodes => nodes.map(frame => ({
      lane: frame.dataset.drawingLane,
      cursor: getComputedStyle(frame, "::after").backgroundImage,
      color: getComputedStyle(frame).borderColor,
      pending: frame.parentElement.hasAttribute("data-shell-pending"),
    })));
    assert.ok(frames.length >= 2 && frames.length <= 4);
    assert.ok(frames.every(frame => frame.pending), "真实卡片外观尚未显示，只露出正在绘制的框");
    assert.equal(new Set(frames.map(frame => frame.lane)).size, frames.length);
    assert.equal(new Set(frames.map(frame => frame.cursor)).size, frames.length);
    // A real delayed main-thread frame must not spend the whole stroke unseen.
    // This is a brief deterministic load on the actual renderer, not a fake clock.
    const paced = await page.evaluate(async () => {
      const animation = document.querySelector("[data-module-draw]").getAnimations()[0];
      const before = Number(animation.currentTime);
      const wall = performance.now();
      while (performance.now() - wall < 220) { /* simulate a delayed paint */ }
      await new Promise(requestAnimationFrame);
      return { wall: performance.now() - wall, advance: Number(animation.currentTime) - before };
    });
    assert.ok(paced.wall >= 220 && paced.advance <= 100,
      `慢帧不能把实际笔触直接跳过：${JSON.stringify(paced)}`);
    await page.waitForFunction(() => {
      const frame = document.querySelector("[data-module-draw]");
      const ink = document.querySelector("[data-ink-drawing]");
      return frame && ink && frame.closest("[data-workbench-chart]") !== ink.closest("[data-workbench-chart]");
    });
    const overlap = await page.evaluate(() => ({
      frame: document.querySelector("[data-module-draw]").closest("[data-workbench-chart]").dataset.workbenchChart,
      content: document.querySelector("[data-ink-drawing]").closest("[data-workbench-chart]").dataset.workbenchChart,
    }));
    assert.notEqual(overlap.frame, overlap.content, "另一个真实容器起框时，已经完成框的区域正在填入实际内容");
    const measured = await page.waitForFunction(() => {
      const drawing = [...document.querySelectorAll("[data-ink-drawing]")];
      const active = [...document.querySelectorAll("[data-workbench-cursor]")].filter(cursor => getComputedStyle(cursor).opacity === "1");
      const charts = new Set(drawing.map(node => node.closest("[data-workbench-chart]")?.dataset.workbenchChart)).size;
      const previous = window.__drawPeak ?? { count: 0, charts: 0, matching: 0 };
      window.__drawPeak = {
        count: Math.max(previous.count, drawing.length),
        charts: Math.max(previous.charts, charts),
        matching: Math.max(previous.matching, charts >= 6 && active.length >= drawing.length ? drawing.length : 0),
      };
      if (drawing.length < 20 || charts < 6 || active.length < drawing.length) return false;
      // Capture the same frame as the passing condition; a second evaluation
      // could otherwise measure after an unrelated stroke naturally finished.
      return {
        count: drawing.length,
        active: active.length,
        charts,
        ink: drawing.every(node => {
          const frames = node.getAnimations().flatMap(animation => animation.effect?.getKeyframes() ?? []);
          return frames.some(frame => frame.clipPath || frame.strokeDasharray || frame.strokeDashoffset);
        }),
      };
    }, { timeout: 8000 }).catch(async error => {
      console.error("并行绘制未达到验收峰值", await page.evaluate(() => window.__drawPeak));
      throw error;
    });
    const ink = await measured.jsonValue();
    console.log("并行绘制真实峰值", ink);
    assert.ok(ink.count >= 20 && ink.active >= ink.count && ink.charts >= 6 && ink.ink);
    await page.setViewport({ width: 1300, height: 780 });
    await page.waitForFunction(() => { const root = document.querySelector("[data-workbench-loading]:has([data-workbench-renderer])"); return root && root.scrollHeight > root.clientHeight + 350; });
    await page.evaluate(() => {
      const surface = document.querySelector("[data-workbench-loading]:has([data-workbench-renderer])");
      surface.dispatchEvent(new WheelEvent("wheel", { deltaY: 400 }));
      surface.scrollTop = Math.min(350, surface.scrollHeight - surface.clientHeight);
      window.__drawScroll = surface.scrollTop;
    });
    finish(session);
    await page.waitForFunction(selector => !document.querySelector(selector), { timeout: 15000 }, overlays);
    await page.waitForSelector('[data-process-phase="closed"]');
    await sleep(800);
    const final = await page.evaluate(() => ({
      charts: document.querySelectorAll("[data-workbench-chart]").length,
      texts: [...document.querySelectorAll("[data-workbench-chart] header")].map(node => node.textContent),
      clipped: [...document.querySelectorAll("[data-workbench-chart] [data-chart-ink]")].some(node => getComputedStyle(node).clipPath !== "none"),
      scroll: document.querySelector(".workbench-surface > div")?.scrollTop,
      originalScroll: window.__drawScroll,
    }));
    assert.equal(final.charts, 9);
    assert.equal(final.clipped, false);
    assert.deepEqual(final.texts, spec.nodes.filter(node => node.component === "ChartBlock").map(node => node.props.title));
    assert.ok(final.originalScroll > 0 && Math.abs(final.scroll - final.originalScroll) < 80, "用户主动滚动后不把视口拖回顶端");
    assert.deepEqual(errors, []);
    assert.deepEqual(mock.errors, []);
  }, readyOptions);
});

test("并行画笔正在工作时停止生成，会清除所有画笔及临时内容；减少动态效果时不创建画笔", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await start(page, mock);
    session.workbenchPreview({ title: spec.title, spec });
    await page.waitForFunction(() => document.querySelectorAll("[data-module-draw]").length >= 2);
    assert.ok(await clickAria(page, "暂停生成"));
    await page.waitForSelector("[data-workbench-empty]");
    assert.equal(await page.$(overlays), null);
    assert.deepEqual(errors, []);
  }, readyOptions);
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    const session = await start(page, mock);
    session.workbenchPreview({ title: spec.title, spec });
    await page.waitForSelector("[data-workbench-chart]");
    assert.equal(await page.$(overlays), null);
    finish(session);
    await page.waitForSelector('[data-process-phase="closed"]');
    assert.equal(await page.$(overlays), null);
    assert.equal(await page.$$eval("[data-workbench-chart]", nodes => nodes.length), 9);
    assert.deepEqual(errors, []);
  }, readyOptions);
});

test("真实柱状图多光标并行逐柱生长、折线沿 SVG 路径描绘，卡片文字按字形逐字书写", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await start(page, mock);
    const firstThree = buildProjectBoardSpec(3);
    await page.evaluate(() => {
      window.__strokeProof = {};
      const observe = () => {
        const proof = window.__strokeProof;
        const header = document.querySelector('[data-workbench-chart="bars"] header[data-ink-drawing]');
        const titleFrames = header?.getAnimations()[0]?.effect?.getKeyframes();
        if (titleFrames?.length > 4) proof.text = {frames: titleFrames.length, stepped: titleFrames.some(frame => frame.easing.includes("steps")), polygon: titleFrames.every(frame => frame.clipPath.startsWith("polygon"))};
        const line = document.querySelector('[data-workbench-chart="line"] path[stroke-width="2"][data-ink-drawing]');
        const lineAnimation = line?.getAnimations()[0];
        if (lineAnimation) {
          const k = lineAnimation.effect.getKeyframes();
          const progress = lineAnimation.effect.getComputedTiming().progress;
          const cursor = document.querySelector(`[data-workbench-cursor][data-drawing-lane="${line.getAttribute("data-ink-drawing")}"]`);
          if (progress > .15 && progress < .85 && cursor) {
            const p = line.getPointAtLength(line.getTotalLength() * progress);
            const tip = new DOMPoint(p.x, p.y).matrixTransform(line.getScreenCTM());
            const box = cursor.getBoundingClientRect();
            const distance = Math.hypot(tip.x - (box.left + 2), tip.y - (box.top + 2));
            if (!proof.line || distance < proof.line.distance) proof.line = {
              dash: k.every(frame => frame.strokeDashoffset !== undefined), distance,
            };
          }
        }
        const svg = document.querySelector('[data-workbench-chart="bars"] svg');
        const bars = [...(svg?.querySelectorAll('rect[fill]:not([fill=transparent])') ?? [])];
        const active = bars.filter(bar => bar.hasAttribute("data-ink-drawing"));
        if (active.length) {
          proof.maxBars = Math.max(proof.maxBars ?? 0, active.length);
          if (active.length >= 4) {
            proof.distinctLanes = new Set(active.map(bar => bar.getAttribute("data-ink-drawing"))).size;
            proof.activeIndices = active.map(bar => bars.indexOf(bar));
          }
          for (const bar of active) {
            const index = bars.indexOf(bar);
            const animation = bar.getAnimations()[0];
            const frames = animation?.effect?.getKeyframes();
            const cursor = document.querySelector(`[data-workbench-cursor][data-drawing-lane="${bar.getAttribute("data-ink-drawing")}"]`);
            if (frames?.length && cursor) {
              proof.bars ??= {};
              proof.bars[index] ??= {
                lane: bar.getAttribute("data-ink-drawing"),
                grows: frames[0].clipPath.includes("100%") && frames.at(-1).clipPath.includes("-1px"),
                remaining: bars.filter(node => node.hasAttribute("data-ink-pending")).length,
              };
              const progress = animation.effect.getComputedTiming().progress;
              if (progress > .15 && progress < .85) {
                const b = bar.getBoundingClientRect();
                const c = cursor.getBoundingClientRect();
                const distance = Math.hypot(b.left + b.width / 2 - (c.left + 2), b.bottom - b.height * progress - (c.top + 2));
                proof.barTips ??= {};
                const lane = bar.getAttribute("data-ink-drawing");
                proof.barTips[lane] = Math.min(proof.barTips[lane] ?? Infinity, distance);
              }
            }
          }
        }
        if (!proof.bars?.[1] || !proof.bars?.[5] || !proof.distinctLanes || Object.keys(proof.barTips ?? {}).length < 4 || !proof.line || !proof.text) requestAnimationFrame(observe);
      };
      requestAnimationFrame(observe);
    });
    session.workbenchPreview({ title: firstThree.title, spec: firstThree });
    await page.waitForFunction(() => window.__strokeProof.bars?.[1] && window.__strokeProof.bars?.[5] && window.__strokeProof.distinctLanes && Object.keys(window.__strokeProof.barTips ?? {}).length >= 4 && window.__strokeProof.line && window.__strokeProof.text, { timeout: 12000 });
    const proof = await page.evaluate(() => window.__strokeProof);
    console.log("实际笔触证据", proof);
    assert.equal(proof.maxBars, 4, "20根真实柱形由四只光标同时绘制");
    assert.equal(proof.distinctLanes, 4);
    assert.ok(proof.bars[0].grows && proof.bars[0].remaining >= 16 && proof.bars[1].grows && proof.bars[5].grows);
    assert.equal(proof.bars[0].lane, proof.bars[1].lane, "区段内同一画笔移动到下一根柱子");
    assert.notEqual(proof.bars[0].lane, proof.bars[5].lane, "不同区段使用独立画笔");
    assert.ok(Object.values(proof.barTips).every(distance => distance < 25), "四只光标分别跟随各自真实柱形的生长端点");
    assert.ok(proof.text.stepped && proof.text.polygon && proof.text.frames > 4);
    assert.ok(proof.line.dash && proof.line.distance < 30, "指尖在真实曲线路径上，而不是随意横扫");
    // Stop mid-creation; this is a real pending generation, not a completed page replay.
    assert.ok(await clickAria(page, "暂停生成"));
    await page.waitForSelector("[data-workbench-empty]");
    assert.equal(await page.$(overlays), null);
    assert.deepEqual(errors, []);
  }, readyOptions);
});
