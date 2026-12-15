import assert from "node:assert/strict";
import { test } from "node:test";
import { countExecutedRuns, repeatMinTimes, repeatRunCount } from "./repeat-progress.ts";

const records = [
  { id: "1", time: "09:00", status: "成功", text: "" },
  { id: "2", time: "09:01", status: "失败", text: "" },
  { id: "3", time: "09:02", status: "未执行", text: "" },
];
const config = mode => ({ mode, date: { year: 2026, month: 12, day: 8 }, time: "09:00", repeatTimes: 10 });

test("执行次数只统计成功 / 失败，未执行不计数", () => {
  assert.equal(countExecutedRuns(records), 2);
  assert.equal(countExecutedRuns([]), 0);
  assert.equal(countExecutedRuns(undefined), 0);
});

test("重复模式下按基线计算运行次数：2/10、切换后 0/10、之后新增执行 +1", () => {
  assert.equal(repeatRunCount(config("重复"), 0, records), 2);
  assert.equal(repeatRunCount(config("重复"), 2, records), 0, "从永不/指定时间切到重复：之前 2 次不计");
  assert.equal(repeatRunCount(config("重复"), 2, [...records, { id: "4", time: "09:03", status: "成功", text: "" }]), 1);
  assert.equal(repeatRunCount(config("永不"), 0, records), 0, "非重复模式不显示运行次数");
});

test("次数下限 = 运行次数 + 1，2/2 时下限为 3", () => {
  assert.equal(repeatMinTimes(0), 1);
  assert.equal(repeatMinTimes(2), 3);
});
