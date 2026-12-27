import assert from "node:assert/strict";
import { test } from "node:test";
import { collectMaterials } from "../chat/materials.ts";
import { detectIntent } from "../../../server/intent.mjs";
import { homeSuggestions } from "./project-suggestions.ts";
import { selectSuggestions } from "./suggestion-selection.ts";

const local = { id: "a", name: "样本.md", status: "enabled", blob: new Blob(["sample"]) };
const cloud = { id: "b", name: "表格.csv", status: "enabled", size: 6, cloudContent: true, url: "" };
const project = (...sources) => ({ id: 7, files: { sources, artifacts: [local] } });
const group = (sources, demo = true, ready = false) =>
  homeSuggestions("default", 0, demo, project(...sources), ready);
const ids = items => items.map(s => s.id);

test("未选或已归档回到原组；项目三场景三主题，连续三轮不重复", () => {
  for (const mode of ["default", "ppt", "workbench"]) {
    const seen = new Set();
    for (let i = 0; i < 3; i++) {
      const base = selectSuggestions(mode, i, true);
      for (const unavailable of [undefined, { ...project(local), archived: true }]) {
        assert.deepEqual(homeSuggestions(mode, i, true, unavailable, false), base);
      }
      const empty = homeSuggestions(mode, i, true, project(), false);
      const available = homeSuggestions(mode, i, true, project(local), false);
      assert.deepEqual(ids(available), ids(empty));
      assert.equal(new Set(empty.map(s => s.topic)).size, 3);
      assert.deepEqual(homeSuggestions(mode, i, true, { id: 8 }, false), empty);
      if (mode !== "default") assert.deepEqual(available, empty);
      for (const item of empty) {
        seen.add(item.id);
        assert.doesNotMatch(item.zh, /项目资料|邮件卡片|附件/);
        assert.equal(detectIntent(item.zh).mode, mode === "default" ? "chat" : mode);
        if (mode === "workbench") assert.equal(detectIntent(item.en).mode, mode);
        if (mode === "ppt") assert.match(item.en, /deck|slides/);
      }
    }
    assert.equal(seen.size, 9);
  }
});

test("材料候选仅用元数据，不读正文、项目名称或指令，严守账号和整组来源限制", () => {
  const safe = group([]);
  const unread = { ...local, blob: new Blob(["test"]) };
  unread.blob.arrayBuffer = unread.blob.text = () => assert.fail("不应读取正文");
  const selected = homeSuggestions("default", 0, true, {
    ...project(unread), get name() { assert.fail(); }, get instruction() { assert.fail(); },
  }, false);
  assert.match(selected[0].zh, /全部项目资料/);
  assert.equal(selected[0].en, safe[0].en);
  assert.deepEqual(group([local, { ...local, status: "disabled" }, { ...local, isFolder: true }]), selected);
  for (const patch of [
    { status: "disabled" }, { isFolder: true }, { contentMissing: true }, { contentPending: true },
    { name: "文件.pdf" }, { blob: undefined, url: "sample" }, { blob: new Blob([]) },
    { blob: new Blob(["x".repeat(12001)]) }, { size: 123 },
  ]) assert.deepEqual(group([{ ...local, ...patch }]), safe);
  assert.deepEqual(group([local, local]), safe);
  assert.deepEqual(group([local, { ...local, id: "z", name: "x.pdf" }]), safe);
  assert.deepEqual(group(Array.from({ length: 11 }, (_, id) => ({ ...local, id: String(id) }))), safe);
  assert.deepEqual(group([cloud]), safe);
  assert.deepEqual(group([local], false, true), safe);
  assert.deepEqual(group([cloud], false, false), safe);
  assert.deepEqual(group([cloud], false, true), selected);
  assert.deepEqual(group([1, 2, 3].map(id => ({ ...cloud, id: String(id), size: 8100 })), false, true), safe);
});

test("逐条通过现有发送链路收集模拟材料，英文模板和无来源模板不触发读取", async () => {
  for (const demo of [true, false]) {
    const chosen = project(demo ? local : cloud);
    const collect = question => collectMaterials({
      question, project: chosen, projectId: chosen.id, attachments: [], demo, owner: demo ? null : "fixture",
      current: () => true, signal: new AbortController().signal, token: "fixture",
      download: async id => {
        assert.equal(demo, false);
        assert.equal(id, cloud.id);
        return new Blob(["sample"]);
      },
    });
    for (let i = 0; i < 3; i++) {
      const items = homeSuggestions("default", i, demo, chosen, !demo);
      const result = await collect(items[0].zh);
      assert.deepEqual(result.entries.map(entry => entry.text), ["sample"]);
      for (const item of items) assert.equal(await collect(item.en), undefined);
      for (const item of homeSuggestions("default", i, demo, project(), !demo)) {
        assert.equal(await collect(item.zh), undefined);
      }
    }
  }
});

test("工作台项目推荐仅描述已支持的展示，不承诺筛选、勾选或修改流程", () => {
  for (let round = 0; round < 3; round++) {
    for (const suggestion of homeSuggestions("workbench", round, false, project(cloud), true)) {
      assert.doesNotMatch(suggestion.zh, /可调整|可勾选|筛选|可分派|可登记|可标记/);
      assert.doesNotMatch(suggestion.en, /adjustable|checkbox|filter|assign tasks|record decisions|mark blockers/i);
      assert.match(suggestion.zh, /看板|仪表盘/);
      assert.match(suggestion.en, /dashboard/);
    }
  }
});
