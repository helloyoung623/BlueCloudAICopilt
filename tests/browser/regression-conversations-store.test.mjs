// 会话 store ↔ React 桥接：真实挂载（StrictMode）下驱动 store，断言已提交的 DOM 与 store 一致。
import assert from "node:assert/strict";
import { test } from "node:test";
import { probeSnapshot, probeSettle, ids, texts, createOpenProbe } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
}, { probe: true });
const openProbe = createOpenProbe(() => app);

test("store→React：首帧提交后 UI 与 store 完全一致，StrictMode 重放 effect 不写重复数据", async () => {
  await openProbe(browser, async ({ page }) => {
    const first = await probeSnapshot(page);
    assert.deepEqual(first.rendered, first.stored, "首帧 DOM 必须等于 store 的同步状态");
    assert.deepEqual(ids(first.stored), [100], "挂载期 effect 只写入一条（StrictMode 会跑两遍 effect）");
    assert.ok(first.mountEffectRuns >= 2, `StrictMode 应重放挂载 effect，实际 ${first.mountEffectRuns} 次`);
    assert.ok(first.renders > first.commits, "StrictMode 下渲染调用次数应多于提交次数");
  });
});

test("store→React：同一任务内的多次 dispatch 合成一次提交，且不丢更新", async () => {
  await openProbe(browser, async ({ page }) => {
    const before = await probeSnapshot(page);
    await page.evaluate(() => window.__probe.batchAdd(5));
    await probeSettle(page);
    const after = await probeSnapshot(page);

    assert.deepEqual(after.rendered, after.stored, "批处理提交后 DOM 必须等于 store");
    assert.equal(after.stored.conversations.filter((item) => item.id >= 200 && item.id < 300).length, 5, "5 次写入都要落地");
    assert.equal(after.commits - before.commits, 1, `5 次同步 dispatch 应只提交 1 次，实际 ${after.commits - before.commits} 次`);
  });
});

test("store→React：低优先级更新后紧跟同步更新，旧快照不能盖回去", async () => {
  await openProbe(browser, async ({ page }) => {
    await page.evaluate(() => window.__probe.transitionThenSync(301, 302));
    await page.waitForFunction(
      () => {
        const raw = document.getElementById("view")?.dataset.json ?? "";
        return raw.includes('"id":301') && raw.includes('"id":302');
      },
      { timeout: 8000 },
    );
    await probeSettle(page);
    const after = await probeSnapshot(page);
    assert.deepEqual(after.rendered, after.stored, "过渡更新与同步更新交错后，DOM 仍应等于 store");
    assert.ok(ids(after.stored).includes(301) && ids(after.stored).includes(302), "两次更新都要保留");
  });
});

test("store→React：删除会话后迟到的写入被丢弃，不会把会话写回来", async () => {
  await openProbe(browser, async ({ page }) => {
    await page.evaluate(() => {
      window.__probe.addConversation(400, "待删除");
      window.__probe.select(400);
      window.__probe.appendMessage(400, "删除前的消息");
    });
    await probeSettle(page);

    await page.evaluate(() => {
      window.__probe.deleteConversation(400);
      window.__probe.appendMessage(400, "删除后迟到的消息");
    });
    await probeSettle(page);
    const after = await probeSnapshot(page);

    assert.deepEqual(after.rendered, after.stored, "删除 + 迟到写入后 DOM 仍应等于 store");
    assert.equal(ids(after.stored).includes(400), false, "会话应已被删除");
    assert.equal(texts(after.stored).includes("删除后迟到的消息"), false, "迟到写入不能重建会话");
    assert.equal(JSON.stringify(after.rendered).includes("删除后迟到的消息"), false, "DOM 里也不能出现迟到内容");
  });
});

test("store→React：新建/选中/写入/删除/再写入交错在同一批里也不分叉", async () => {
  await openProbe(browser, async ({ page }) => {
    await page.evaluate(() => {
      window.__probe.addConversation(500, "交错");
      window.__probe.select(500);
      window.__probe.appendMessage(500, "A");
      window.__probe.deleteConversation(500);
      window.__probe.appendMessage(500, "B");
    });
    await probeSettle(page);
    const after = await probeSnapshot(page);

    assert.deepEqual(after.rendered, after.stored, "交错更新后 DOM 应等于 store");
    assert.equal(ids(after.stored).includes(500), false);
    assert.equal(texts(after.stored).includes("B"), false);
  });
});

test("store→React：30 个宏任务逐条写入（模拟流式）后仍无丢失、无撕裂", async () => {
  await openProbe(browser, async ({ page }) => {
    const before = await probeSnapshot(page);
    await page.evaluate(async () => {
      window.__probe.addConversation(600, "流式");
      window.__probe.select(600);
      for (let i = 0; i < 30; i += 1) {
        window.__probe.appendMessage(600, `chunk-${i}`);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
    await probeSettle(page);
    const after = await probeSnapshot(page);

    assert.deepEqual(after.rendered, after.stored, "逐条提交后 DOM 应等于 store");
    const messages = after.stored.conversations.find((item) => item.id === 600)?.messages ?? [];
    assert.equal(messages.length, 30, `30 次写入应全部落地，实际 ${messages.length} 条`);
    assert.equal(messages.at(-1), "chunk-29", "最后一条必须是最新写入");
    assert.ok(after.commits - before.commits >= 30, "每条宏任务更新都应产生一次提交（说明不是靠攒批）");
  });
});
