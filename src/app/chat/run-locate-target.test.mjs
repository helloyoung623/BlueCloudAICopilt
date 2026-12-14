import assert from "node:assert/strict";
import { test } from "node:test";
import { pickRunResultIndex } from "./run-locate-target.ts";

const rows = [
  { index: 0, isUser: true, isResult: false, text: "每周五下午汇总本周经营数据并输出复盘报告。" },
  { index: 1, isUser: false, isResult: false, text: "正在执行自动化任务" },
  { index: 2, isUser: false, isResult: true, text: "本周经营复盘 周活跃用户 1.24 万" },
  { index: 3, isUser: true, isResult: false, text: "再补一份竞品清单" },
  { index: 4, isUser: false, isResult: false, text: "正在执行自动化任务" },
  { index: 5, isUser: false, isResult: true, text: "竞品监控清单 竞品 A 更新" },
];

test("记录落点指到用户提问时，定位顺延到该轮的 AI 结果", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 0 }), 2);
});

test("记录落点指到执行过程时，也顺延到后面的结果", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 4, resultText: "竞品监控清单" }), 5);
});

test("记录落点本身是 AI 结果时原样使用", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 5 }), 5);
});

test("索引漂移后按结果正文找到 AI 消息，不会停在同正文的提问上", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 99, resultText: "本周经营复盘 周活跃用户 1.24 万" }), 2);
});

test("老记录正文是任务指令时，按提问找到它后面的 AI 回复", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 3, resultText: "每周五下午汇总本周经营数据" }), 5);
});

test("只有提问没有结果时不定位到提问", () => {
  const onlyUser = [{ index: 0, isUser: true, isResult: false, text: "每周五下午汇总本周经营数据" }];
  assert.equal(pickRunResultIndex(onlyUser, { messageIndex: 0, resultText: "每周五下午汇总本周经营数据" }), null);
});
