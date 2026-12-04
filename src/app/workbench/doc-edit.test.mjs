// P2-0：工作台编辑的纯逻辑。
// 重点不是「能改字」，而是「改完存进去、读回来还是同一份结构」——
// 否则用户每次保存后再打开都会看到「未保存」或内容漂移。
import test from "node:test";
import assert from "node:assert/strict";

import { cloneDoc, normalizeDoc, sameDoc } from "./doc-edit.ts";
import { docFromOps, renderOperations, workbenchOperations } from "./operations.ts";

const DOC = {
  name: "项目管理工作台",
  purpose: "盯住项目进度与风险。",
  modules: [
    { title: "项目概览", items: ["进行中项目数", "延期任务数"], source: "项目资料" },
    { title: "进度看板", items: [], blocks: [{ type: "table", columns: ["阶段", "任务数"], rows: [["需求", "12"], ["开发", "8"]] }] },
    { title: "行情", items: [], metrics: [{ label: "上证指数", value: "3320.42", note: "12月03日" }] },
  ],
};

test("编辑后的结构存成 ops 再读回来，完全一致（保存→刷新不会漂移）", () => {
  const edited = cloneDoc(DOC);
  edited.name = "销售工作台";
  edited.purpose = "盯销售进度。";
  edited.modules[0].title = "销售概览";
  edited.modules[0].items = ["本月签约额", "回款率"];
  edited.modules[1].blocks[0].rows[0][1] = "20";
  edited.modules[2].metrics[0].value = "3350.10";

  const normalized = normalizeDoc(edited);
  const roundTrip = docFromOps(workbenchOperations(normalized), normalized.name);
  assert.deepEqual(roundTrip, normalized, "归一化后的 doc 经 ops 往返必须无损");
});

test("normalizeDoc 清掉输入过程中的空壳，但不动有内容的部分", () => {
  const doc = {
    name: "  工作台  ",
    purpose: "  ",
    modules: [
      { title: " 模块 A ", items: ["甲", "  ", "乙"], source: "  " },
      {
        title: "表格",
        items: [],
        blocks: [{
          type: "table",
          columns: ["阶段", "  "],
          rows: [["需求", "12"], ["", ""], ["开发"]],
        }],
      },
      { title: "空模块", items: [] },
    ],
  };
  const normalized = normalizeDoc(doc);
  assert.equal(normalized.name, "工作台");
  assert.equal(normalized.purpose, undefined, "空白用途不落库");
  assert.deepEqual(normalized.modules.map(module => module.title), ["模块 A", "表格"], "没有内容的模块被丢掉");
  assert.deepEqual(normalized.modules[0].items, ["甲", "乙"]);
  assert.equal(normalized.modules[0].source, undefined);
  // 表头空着补占位名，空行丢掉，缺的单元格补空串，列数对齐
  assert.deepEqual(normalized.modules[1].blocks[0].columns, ["阶段", "列2"]);
  assert.deepEqual(normalized.modules[1].blocks[0].rows, [["需求", "12"], ["开发", ""]]);
});

test("清空模块标题不丢数据：补占位名而不是整张卡消失", () => {
  const normalized = normalizeDoc({ name: "工作台", modules: [{ title: "   ", items: ["字段"] }] });
  assert.equal(normalized.modules[0].title, "未命名模块");
  assert.deepEqual(normalized.modules[0].items, ["字段"]);
});

test("指标 / 表格 / 列表都套用渲染侧上限，避免存进画不出来的数据", () => {
  const many = Array.from({ length: 10 }, (_, index) => `行${index}`);
  const normalized = normalizeDoc({
    name: "上限",
    modules: [{
      title: "模块",
      items: [],
      metrics: Array.from({ length: 12 }, (_, index) => ({ label: `指标${index}`, value: String(index) })),
      blocks: [
        { type: "table", columns: ["一", "二", "三", "四", "五", "六"], rows: many.map(item => [item, item]) },
        { type: "table", columns: ["另", "一张"], rows: [["x", "y"]] },
        { type: "fields", items: ["多余块会被丢掉"] },
      ],
    }],
  });
  const module = normalized.modules[0];
  assert.equal(module.metrics.length, 8);
  assert.equal(module.blocks.length, 2, "每个模块最多两个展示块");
  assert.equal(module.blocks[0].columns.length, 5, "表格最多五列");
  assert.equal(module.blocks[0].rows.length, 6, "表格最多六行");
});

test("多版本 ops 渲染时只取最后一版，历史不喂给 surface", () => {
  const v1 = workbenchOperations({ ...DOC, name: "旧标题" });
  const v2 = workbenchOperations({ ...DOC, name: "新标题" });
  const all = [...v1, ...v2];
  const render = renderOperations(all);
  assert.equal(render.length, v2.length, "只回放当前版本");
  assert.deepEqual(render, v2, "取的是最后一条 createSurface 之后的部分");
  assert.deepEqual(renderOperations(v1), v1, "只有一版时原样返回");
});

test("sameDoc 判断未保存修改：改一个字就会变，原样克隆不会", () => {
  const draft = cloneDoc(DOC);
  assert.equal(sameDoc(draft, DOC), true, "克隆出来还没改，算已保存状态");
  draft.modules[1].blocks[0].rows[1][0] = "测试";
  assert.equal(sameDoc(draft, DOC), false, "改了表格单元格要变成未保存");
  assert.deepEqual(cloneDoc(DOC).modules[0].items, DOC.modules[0].items, "克隆的内容要和原来一致");
  assert.notStrictEqual(cloneDoc(DOC), DOC, "克隆必须是新对象，不能改到已保存的那份");
});
