import assert from "node:assert/strict";
import { test } from "node:test";
import { automationTriggered } from "./execution-mode.ts";
import { DEMO_AUTOMATION_TASKS } from "../mode-data.ts";

// 执行方式只读判定：任务触发过 → 详情栏「每次执行都新建任务」复选框只读。

test("没跑过的任务不锁：可自由切换执行方式", () => {
  assert.equal(automationTriggered({}), false, "刚创建、没有任何记录");
  assert.equal(automationTriggered({ triggered: false, records: [] }), false);
  // 「未执行」是没跑起来，不算触发过
  assert.equal(automationTriggered({
    records: [{ id: "run-1", time: "10:00", status: "未执行", text: "任务已暂停，尚未执行。" }],
  }), false);
});

test("跑过就锁：成功 / 失败都算触发过", () => {
  assert.equal(automationTriggered({
    records: [{ id: "run-1", time: "09:30", status: "成功", text: "日报", duration: "2m36s" }],
  }), true);
  assert.equal(automationTriggered({
    records: [{ id: "run-1", time: "08:31", status: "失败", text: "接口超时", duration: "1m05s" }],
  }), true);
  // 真实模式不写成功记录：靠任务上的标记判定
  assert.equal(automationTriggered({ triggered: true }), true);
});

test("演示种子：跑过的任务锁、只暂停没跑过的不锁", () => {
  const byId = new Map(DEMO_AUTOMATION_TASKS.map(task => [task.id, task]));
  assert.equal(automationTriggered(byId.get("demo-automation-1")), true, "每日早报跑过");
  assert.equal(automationTriggered(byId.get("demo-automation-4")), true, "每次执行都新建任务的那条也跑过");
  assert.equal(automationTriggered(byId.get("demo-automation-5")), true, "已结束的那条（仅一次）跑过一轮");
  assert.equal(automationTriggered(byId.get("demo-automation-6")), true, "已结束的那条（到结束时间）也跑过");
  assert.equal(automationTriggered(byId.get("demo-automation-3")), false, "竞品监控只有一条「未执行」");
});
