// P1-2：工作台成为独立 Artifact 的桥接层。
// 新消息只存 artifactId；旧消息仍带 doc。两种结构都要能打开同一份工作台。
import test from "node:test";
import assert from "node:assert/strict";

import { LocalArtifactStore, opsOf } from "./artifact.ts";
import { createArtifactFromDoc, migrateLegacyCard, readArtifactDoc, saveDocToArtifact } from "./artifact-bridge.ts";
import { workbenchOperations, docFromOps } from "./operations.ts";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  };
}

const DOC = {
  name: "项目管理工作台",
  purpose: "盯住项目进度与风险。",
  modules: [
    { title: "项目概览", items: ["进行中项目数"], source: "项目资料" },
    { title: "进度看板", items: [], blocks: [{ type: "table", columns: ["阶段", "任务数"], rows: [["需求", "12"]] }] },
    { title: "行情", items: [], metrics: [{ label: "上证指数", value: "3320.42", note: "12月03日" }] },
  ],
};

test("AI 创建工作台 → 独立 Artifact → 操作日志可回放成同一份结构", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  const artifact = await createArtifactFromDoc(store, DOC);
  assert.equal(artifact.title, DOC.name);
  assert.equal(artifact.currentVersion, 1);
  assert.deepEqual(opsOf(artifact), workbenchOperations(DOC));

  // 不依赖原始消息：只给 id 就能读回结构（含块、指标、来源）
  const restored = await readArtifactDoc(store, artifact.id);
  assert.ok(restored);
  assert.deepEqual(restored.doc.modules.map(module => module.title), ["项目概览", "进度看板", "行情"]);
  assert.equal(restored.doc.modules[0].source, "项目资料");
  assert.deepEqual(restored.doc.modules[1].blocks[0].rows, [["需求", "12"]]);
  assert.equal(restored.doc.modules[2].metrics[0].value, "3320.42");
});

test("刷新后换 store 实例仍能按 id 重开，修改保存生成新版本", async () => {
  const storage = memoryStorage();
  const created = await createArtifactFromDoc(new LocalArtifactStore(storage), DOC);

  // 模拟刷新：新实例共享同一份 localStorage
  const reopened = new LocalArtifactStore(storage);
  const before = await readArtifactDoc(reopened, created.id);
  assert.equal(before.doc.name, DOC.name);

  const changed = { ...DOC, modules: [{ title: "新模块", items: ["新字段"] }] };
  const saved = await saveDocToArtifact(reopened, created.id, changed);
  assert.equal(saved.currentVersion, 2, "保存修改应生成新版本");
  assert.equal(saved.versions.length, 2, "历史版本不能丢");
  assert.deepEqual(saved.versions[0].ops, workbenchOperations(DOC), "旧版本 ops 不能被改写");

  const after = await readArtifactDoc(new LocalArtifactStore(storage), created.id);
  assert.deepEqual(after.doc.modules.map(module => module.title), ["新模块"], "保存后重开要看到修改后的内容");
});

test("重命名只改元数据：不改版本、不改 ops", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  const artifact = await createArtifactFromDoc(store, DOC);
  const opsBefore = opsOf(artifact);
  const renamed = await store.updateMeta(artifact.id, { title: "销售工作台" });
  assert.equal(renamed.title, "销售工作台");
  assert.equal(renamed.currentVersion, 1);
  assert.deepEqual(opsOf(renamed), opsBefore);
  assert.equal((await readArtifactDoc(store, artifact.id)).doc.name, "销售工作台");
});

test("旧消息 doc-only 惰性迁移；迁移失败仍可继续用旧 doc 显示", async () => {
  const store = new LocalArtifactStore(memoryStorage());
  const legacyCard = { name: DOC.name, date: "2026.12.04", doc: DOC };
  const migrated = await migrateLegacyCard(store, legacyCard);
  assert.ok(migrated, "旧卡片点击时应能补建 Artifact");
  assert.equal((await readArtifactDoc(store, migrated.id)).doc.modules.length, DOC.modules.length);

  const broken = {
    create: async () => { throw new Error("storage down"); },
  };
  assert.equal(await migrateLegacyCard(broken, legacyCard), null, "迁移失败不能抛给 UI");
  assert.equal(await migrateLegacyCard(store, { ...legacyCard, artifactId: "already" }), null, "已有 id 不重复迁移");
});

test("ops → doc 是纯函数，脏操作不会伪造出工作台", () => {
  assert.equal(docFromOps([]), null);
  assert.equal(docFromOps([{ version: "1.0", createSurface: { catalogId: "other", components: [] } }]), null);
  const roundTrip = docFromOps(workbenchOperations(DOC), DOC.name);
  assert.equal(roundTrip.name, DOC.name);
  assert.equal(roundTrip.modules.length, DOC.modules.length);
});
