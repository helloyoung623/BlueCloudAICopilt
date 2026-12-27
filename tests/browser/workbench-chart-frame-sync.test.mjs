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
    for (const width of [1440, 820, 600]) {
      await page.evaluate(() => {
        window.__plotFrameSamples = [];
        window.__plotFramesDone = false;
        let count = 0;
        const frame = () => {
          // The rAF callback itself is before ResizeObserver delivery. Sample in
          // the next task after that rendering opportunity, not during pre-layout.
          setTimeout(() => {
            for (const kind of ["area", "line"]) {
              const svg = document.querySelector(`[data-workbench-chart="${kind}"] svg`);
              const path = svg?.querySelector('path[stroke-width="2"], polyline');
              const hits = [...(svg?.querySelectorAll('rect[fill="transparent"]') ?? [])];
              const lastHit = hits.at(-1);
              if (!svg || !path || !lastHit) continue;
              const width = svg.getBoundingClientRect().width;
              const inset = Math.min(width / 2, Math.max(4, 4 * width / 240));
              const endpoint = path.getPointAtLength(path.getTotalLength()).x;
              const hitWidth = Number(lastHit.getAttribute("x")) + Number(lastHit.getAttribute("width"));
              window.__plotFrameSamples.push({ kind, width, endpoint, expected: width - inset, hitWidth });
            }
            if (++count < 30) requestAnimationFrame(frame);
            else window.__plotFramesDone = true;
          }, 0);
        };
        requestAnimationFrame(frame);
      });
      await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
      await page.waitForFunction(() => window.__plotFramesDone);
      const frames = await page.evaluate(() => window.__plotFrameSamples);
      assert.equal(frames.length, 60, "每次真实尺寸变化均采样两张图的30次绘制机会");
      measurements.push(...frames);
    }

    assert.ok(new Set(measurements.map(frame => frame.width)).size > 4, "覆盖真实过渡宽度，而非只检查静止终态");
    const wrong = measurements.filter(frame =>
      Math.abs(frame.endpoint - frame.expected) >= .15 || Math.abs(frame.hitWidth - frame.width) >= .15);
    assert.deepEqual(wrong, [], "绘制后真实曲线末端及命中区必须与当前SVG尺寸同步");
    assert.deepEqual(observerWarnings, []);
    assert.deepEqual(errors, []);
  }, { isolated: true, skipSplash: true });
});
