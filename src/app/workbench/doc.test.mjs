// SSE 里工作台结构的读取：字段白名单 + 展示形态（blocks）的兜底校验。
// 这里最容易出的问题是「服务端加了字段、前端悄悄丢掉」——blocks 就这么白做过一轮。
import test from "node:test";
import assert from "node:assert/strict";

import { readWorkbenchDoc } from "./doc.ts";

test("readWorkbenchDoc 保留模型挑的展示块", () => {
  const doc = readWorkbenchDoc({
    name: "项目管理工作台",
    purpose: "盯进度和风险",
    modules: [
      { title: "任务清单", items: [], blocks: [{ type: "table", columns: ["任务", "状态"], rows: [["登录改版", "进行中"]] }] },
      { title: "进度", items: ["本周完成率"], blocks: [{ type: "progress", bars: [{ label: "开发完成", value: 62 }] }] },
    ],
  });
  assert.equal(doc.modules.length, 2, "只有展示块的模块不能被当成空模块删掉");
  assert.deepEqual(doc.modules[0].blocks, [{ type: "table", columns: ["任务", "状态"], rows: [["登录改版", "进行中"]] }]);
  assert.deepEqual(doc.modules[1].blocks, [{ type: "progress", bars: [{ label: "开发完成", value: 62 }] }]);
  assert.deepEqual(doc.modules[1].items, ["本周完成率"], "字段照旧保留，面板可以两者都画");
});

test("readWorkbenchDoc 把脏的展示块丢掉，而不是画出半截", () => {
  const doc = readWorkbenchDoc({
    name: "风险工作台",
    modules: [
      {
        title: "风险",
        items: [],
        blocks: [
          { type: "table", columns: ["只有一列"], rows: [["x"]] },
          { type: "chart", data: [1, 2] },
          { type: "list", entries: [{ title: "供应商延期", status: "risk" }, { title: "", status: "ok" }, { meta: "没标题" }] },
        ],
      },
    ],
  });
  assert.deepEqual(doc.modules[0].blocks, [
    { type: "list", entries: [{ title: "供应商延期", status: "risk" }] },
  ], "单列表格、未知形态、没标题的条目都不画；每个模块最多两块");
});

test("readWorkbenchDoc 兼容旧结构（没有 blocks 只有字段和指标）", () => {
  const doc = readWorkbenchDoc({
    name: "行情",
    modules: [{ title: "指数", items: ["上证指数"], metrics: [{ label: "上证指数", value: "3320.42", note: "12月03日 15:00" }] }],
  });
  assert.equal(doc.modules[0].blocks, undefined);
  assert.equal(doc.modules[0].metrics[0].value, "3320.42");
});

test("readWorkbenchDoc 结构坏到没有可用模块时整体放弃", () => {
  assert.equal(readWorkbenchDoc({ name: "空", modules: [{ title: "没有内容" }] }), null);
  assert.equal(readWorkbenchDoc({ modules: [{ title: "有内容", items: ["甲"] }] }), null, "没有名称也放弃");
  assert.equal(readWorkbenchDoc("不是对象"), null);
});
