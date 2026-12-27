// Real chart ink must agree with its CSS plot width after each frame's layout
// and ResizeObserver delivery, including intermediate widths during a pane motion.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

test("工作台图表在响应式布局过渡的每次绘制后同步真实宽度", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    const observerWarnings = [];
    page.on("console", message => {
      if (/ResizeObserver loop|flushSync was called from inside a lifecycle/i.test(message.text())) {
        observerWarnings.push(message.text());
      }
    });
    await page.waitForSelector('[data-sidebar-nav-item="wb:artifact-demo-preview"] button');
    await page.click('[data-sidebar-nav-item="wb:artifact-demo-preview"] button');
    await page.waitForSelector('[data-workbench-chart="line"]');
    await page.click('[data-workbench-fullscreen="on"]');
    await page.waitForFunction(() => !document.querySelector("[data-workbench-panel-fullscreen]"));

    const measurements = [];
    const deliveries = [];
    for (const width of [1440, 820, 600]) {
      await page.evaluate(() => {
        window.__plotFrameSamples = [];
        window.__plotDeliverySamples = [];
        window.__plotFramesDone = false;
        const kinds = ["area", "line"];
        const deliveredWidths = new Map();
        const containers = new Map(kinds.map(kind => [
          document.querySelector(`[data-workbench-chart="${kind}"] svg`).parentElement, kind,
        ]));
        let count = 0;
        let active = null;
        function measure(kind) {
          const svg = document.querySelector(`[data-workbench-chart="${kind}"] svg`);
          const path = svg?.querySelector('path[stroke-width="2"], polyline');
          const hits = [...(svg?.querySelectorAll('rect[fill="transparent"]') ?? [])];
          const lastHit = hits.at(-1);
          if (!svg || !path || !lastHit) return null;
          const width = svg.getBoundingClientRect().width;
          const inset = Math.min(width / 2, Math.max(4, 4 * width / 240));
          const endpoint = path.getPointAtLength(path.getTotalLength()).x;
          const hitWidth = Number(lastHit.getAttribute("x")) + Number(lastHit.getAttribute("width"));
          return { kind, width, endpoint, expected: width - inset, hitWidth };
        }
        function accept(frame, sample) {
          if (!frame || frame !== active || !frame.pending.delete(sample.kind)) return;
          window.__plotFrameSamples.push(sample);
          if (frame.pending.size) return;
          active = null;
          if (++count < 30) requestAnimationFrame(frameStart);
          else {
            observer.disconnect();
            window.__plotFramesDone = true;
          }
        }

        // Observe the same actual layout containers after the running chart's
        // observer is registered. Every delivered size is checked immediately.
        const observer = new ResizeObserver(entries => {
          for (const entry of entries) {
            const sample = measure(containers.get(entry.target));
            if (!sample) continue;
            deliveredWidths.set(sample.kind, sample.width);
            window.__plotDeliverySamples.push(sample);
            accept(active, sample);
          }
        });
        for (const container of containers.keys()) observer.observe(container);

        function sampleStable(frame) {
          if (active !== frame) return;
          for (const kind of frame.pending) {
            const sample = measure(kind);
            // A timer after rAF may run after the next layout is requested,
            // before ResizeObserver has delivered that new size. Don't measure
            // the previous ink against an undelivered width: accept that frame
            // at its observer delivery, or when the layout matches the last
            // delivery again (a coalesced/unpainted width).
            if (sample && deliveredWidths.get(kind) === sample.width) accept(frame, sample);
          }
          if (active === frame) requestAnimationFrame(() => setTimeout(() => sampleStable(frame), 0));
        }
        function frameStart() {
          const frame = { pending: new Set(kinds) };
          active = frame;
          setTimeout(() => sampleStable(frame), 0);
        }
        requestAnimationFrame(frameStart);
      });
      await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
      await page.waitForFunction(() => window.__plotFramesDone);
      const { frames, native } = await page.evaluate(() => ({
        frames: window.__plotFrameSamples, native: window.__plotDeliverySamples,
      }));
      assert.equal(frames.length, 60, "每次真实尺寸变化均采样两张图的30次绘制机会");
      assert.deepEqual([...new Set(native.map(frame => frame.kind))].sort(), ["area", "line"], "真实交付覆盖两张图");
      measurements.push(...frames);
      deliveries.push(...native);
    }

    assert.ok(new Set(measurements.map(frame => frame.width)).size > 4, "覆盖真实过渡宽度，而非只检查静止终态");
    assert.ok(new Set(deliveries.map(frame => frame.width)).size > 4, "观察器实际交付过渡尺寸");
    const wrong = [...measurements, ...deliveries].filter(frame =>
      Math.abs(frame.endpoint - frame.expected) >= .15 || Math.abs(frame.hitWidth - frame.width) >= .15);
    assert.deepEqual(wrong, [], "绘制后真实曲线末端及命中区必须与当前SVG尺寸同步");
    assert.deepEqual(observerWarnings, []);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true });
});
