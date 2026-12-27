import assert from "node:assert/strict";
import { test } from "node:test";
import { createReportReadyCache } from "./report-ready-cache.ts";
import { startAgentStream } from "./agent-stream.ts";
import { GenerationRunController } from "./generation-runs.ts";

test("本轮文件按保存顺序收取，收尾后的保存不再创建缓存，其他轮次互不影响", () => {
  const a = createReportReadyCache();
  const b = createReportReadyCache();
  a.remember("docx");
  b.remember("pdf");
  a.remember("md");
  assert.deepEqual(a.take(), ["docx", "md"]);
  a.remember("late");
  assert.deepEqual(a.take(), []);
  assert.deepEqual(b.take(), ["pdf"]);
});

for (const end of ["run.end", "run.error", "run.paused", "body-only", "disconnect", "reject", "cancel", "delete", "superseded", "scope-changed"]) {
  test(`报告缓存：${end} 后不再保留临时记录`, async () => {
    const cache = createReportReadyCache();
    const controller = new GenerationRunController();
    controller.begin(1, 1);
    let emit, finish, fail, current = true, settled = 0, completed = [];
    const stream = async options => {
      emit = options.onEvent;
      await new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    };
    startAgentStream({
      controller, conversationId: 1, runId: 1, messages: [], stream,
      scopeCurrent: () => current,
      callbacks: {
        onEvent: event => { if (event.type === "run.end") completed = cache.take(); },
        onBodyOnly() {}, onFailed() {}, onError() {},
        onSettled: () => { settled += 1; cache.close(); },
      },
    });
    cache.remember("early");
    switch (end) {
      case "run.end": case "run.error": case "run.paused": emit({ type: end, data: {} }); break;
      case "body-only": emit({ type: "answer.end", data: {} }); break;
      case "reject": fail(new Error("offline")); break;
      case "cancel": controller.stop(1); break;
      case "delete": controller.forget(1); break;
      case "superseded": controller.begin(1, 2); break;
      case "scope-changed": current = false; emit({type:"message.delta",data:{text:"late"}}); break;
    }
    if (["run.end","run.error","run.paused","cancel","delete","scope-changed"].includes(end)) {
      assert.equal(settled, 1, "终止事件在连接尚开放时也同步释放");
    }
    if (end !== "reject") finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, 1);
    cache.remember("late");
    assert.deepEqual(cache.take(), []);
    assert.deepEqual(completed, end === "run.end" ? ["early"] : []);
  });
}
