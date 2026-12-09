// 回归：工作台生成动效（Ripple 点阵球）在面板刚弹出的头几秒不能停帧。
//
// 背景：面板展开过渡期 IntersectionObserver 可能先报一次 isIntersecting=false 且不再回调，
// 引擎信了它就停在第一帧，只能等 1.5s watchdog 自纠——用户看到「球卡一两秒」。
// 修复后 IO 报 false 的当下就用真实几何位置复核。这里用引擎快照的 frames 数
// 连续采样验证：加载窗口内帧数必须持续增长（任意 1s 间隔内都应有新帧）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickAria, sendMessage, waitForPause, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const DOC = {
  name: "项目管理工作台",
  purpose: "盯住项目进度与风险。",
  modules: [
    { title: "项目概览", items: ["进行中项目数"], source: "项目资料" },
    { title: "进度看板", items: [], blocks: [{ type: "table", columns: ["阶段", "任务数"], rows: [["需求", "12"]] }] },
  ],
};

test("生成动效：面板弹出后球持续画帧，无 1 秒以上的停顿", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    assert.ok(await clickAria(page, "启用构建工作台"), "应能进入构建工作台模式");
    mock.hold({ summary: "正在编排工作台页面", title: "工作台构建" });
    assert.ok(await sendMessage(page, "帮我搭建一个项目管理工作台"));
    const session = await mock.waitForSession();
    await waitForPause(page);
    await page.waitForSelector("[data-workbench-loading]", { timeout: 8000 });
    await page.waitForFunction(() => Boolean(window.__wbRipple), { timeout: 4000 });

    // 连续 4 秒、每 250ms 采一次引擎帧数：任意相邻两次采样之间帧数都必须增长。
    // 若回归旧 bug（IO 误报 false 停帧 + watchdog 1.5s 才救回），会出现约 1.5s 的平台期。
    const samples = await page.evaluate(async () => {
      const engine = window.__wbRipple;
      const out = [];
      for (let i = 0; i < 16; i++) {
        out.push(engine.snapshot().frames);
        await new Promise(done => setTimeout(done, 250));
      }
      return out;
    });
    const stalled = samples.findIndex((frames, i) => i > 0 && frames === samples[i - 1]);
    assert.equal(stalled, -1, `球在面板弹出初期停帧了：帧数采样 ${JSON.stringify(samples)}`);

    // 结束后正常切到真页面
    assert.equal(session.workbenchBuild(DOC), true, "应能模拟 workbench.build");
    await page.waitForSelector("[data-workbench-renderer]", { timeout: 8000 });
    assert.deepEqual(mock.errors, [], "不该有 JS 报错");
  });
});
